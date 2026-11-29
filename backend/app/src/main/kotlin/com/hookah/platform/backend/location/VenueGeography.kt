package com.hookah.platform.backend.location

import com.hookah.platform.backend.api.InvalidInputException
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.text.Normalizer
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.GZIPInputStream

internal data class VenueLocality(
    val countryCode: String,
    val city: String,
    val region: String?,
    val zoneId: ZoneId,
)

internal object VenueGeography {
    const val INPUT_HINT = "Укажите страну и город: «Россия, Томск». Для одноимённых городов добавьте регион."
    private val countries =
        mapOf(
            "RU" to listOf("Россия", "РФ", "Russia"),
            "KZ" to listOf("Казахстан", "Kazakhstan"),
            "BY" to listOf("Беларусь", "Белоруссия", "Belarus"),
            "AM" to listOf("Армения", "Armenia"),
            "GE" to listOf("Грузия", "Georgia"),
            "UZ" to listOf("Узбекистан", "Uzbekistan"),
            "AE" to listOf("ОАЭ", "Эмираты", "UAE", "United Arab Emirates"),
            "TR" to listOf("Турция", "Turkey", "Türkiye"),
        )
    private val nonWord = Regex("""[^\p{L}\p{Nd}]+""")
    private val countryAliases = countries.flatMap { (code, names) -> (names + code).map { key(it) to code } }.toMap()
    private val index = ConcurrentHashMap<String, Map<String, Set<Candidate>>>()
    private val regions by lazy {
        read("regions") { lines ->
            lines.associate { line ->
                val fields = line.split('\t')
                (fields[0] to fields[1]) to Region(fields[2], fields.drop(3).toSet())
            }
        }
    }

    // Bot and onboarding accept a country prefix. Existing Russian city-only input
    // remains usable, and an edit inherits the venue's existing country.
    fun fromText(
        text: String?,
        defaultCountry: String? = null,
    ): VenueLocality {
        val parts = text.orEmpty().split(',', limit = 2)
        val first = countryAliases[key(parts.first())]
        if (first != null) return resolve(first, parts.getOrNull(1))
        if (defaultCountry != null) return resolve(defaultCountry, text)
        if (countries.keys.any { it != "RU" && matchesIn(it, parts.first()).isNotEmpty() }) {
            invalidLocation("Укажите страну перед названием города. Например: «Россия, Томск».")
        }
        return resolve("RU", text)
    }

    fun resolve(
        countryCode: String?,
        cityAndRegion: String?,
    ): VenueLocality {
        val country =
            countryCode?.uppercase(Locale.ROOT)?.takeIf(countries::containsKey)
                ?: invalidLocation("Выберите поддерживаемую страну и укажите город заведения.")
        val parts = cityAndRegion.orEmpty().split(',', limit = 2)
        val city =
            parts.first().trim().takeIf(String::isNotEmpty)
                ?: invalidLocation("Укажите город заведения. Для одноимённых городов добавьте регион после запятой.")
        val region = parts.getOrNull(1)?.trim()?.takeIf(String::isNotEmpty)
        val regionKey = region?.let(::key)
        val matches = matchesIn(country, city)
        if (matches.isEmpty()) {
            invalidLocation(
                "Город не найден в справочнике выбранной страны. Проверьте страну и официальное название города.",
            )
        }
        val candidates =
            matches.filter { regionKey == null || regionKey in regionFor(country, it.region)?.aliases.orEmpty() }
        val selected =
            candidates.singleOrNull() ?: run {
                val labels = matches.mapNotNull { regionFor(country, it.region)?.label }.distinct().sorted()
                val options = labels.take(5).joinToString(", ")
                val hint = if (options.isEmpty()) "" else " Найденные регионы: $options."
                if (candidates.isEmpty()) {
                    invalidLocation("Город не найден в указанном регионе. Проверьте регион после запятой.$hint")
                }
                if (regionKey != null && candidates.map { it.region }.distinct().size == 1) {
                    invalidLocation(
                        "В этом регионе есть несколько вариантов часового пояса для указанного города. " +
                            "Уточните официальное название или обратитесь в поддержку.",
                    )
                }
                invalidLocation("Найдено несколько одноимённых городов. Введите город и регион через запятую.$hint")
            }
        val confirmedRegion = region?.let { regionFor(country, selected.region)?.label ?: it }
        return VenueLocality(country, city, confirmedRegion, ZoneId.of(selected.zone))
    }

    fun sameText(
        first: String?,
        second: String?,
    ): Boolean = first.orEmpty().trim().equals(second.orEmpty().trim(), ignoreCase = true)

    private fun matchesIn(
        country: String,
        city: String,
    ): Set<Candidate> = index.computeIfAbsent(country, ::loadCountry)[key(city)].orEmpty()

    private fun invalidLocation(message: String): Nothing =
        throw InvalidInputException(message, buildJsonObject { put("field", "city") })

    private fun regionFor(
        country: String,
        code: String,
    ): Region? = regions[country to code]

    private fun loadCountry(country: String): Map<String, Set<Candidate>> =
        read(country) { lines ->
            buildMap<String, MutableSet<Candidate>> {
                lines.forEach { line ->
                    val (alias, region, zone) = line.split('\t')
                    getOrPut(alias, ::mutableSetOf).add(Candidate(region, zone))
                }
            }
        }

    private fun <T> read(
        name: String,
        block: (Sequence<String>) -> T,
    ): T {
        val resource = checkNotNull(javaClass.getResourceAsStream("/venue-geography/$name.tsv.gz"))
        return GZIPInputStream(resource).bufferedReader(Charsets.UTF_8).useLines(block)
    }

    private fun key(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase(Locale.ROOT)
            .replace('ё', 'е').replace(nonWord, " ").trim()

    private data class Region(val label: String, val aliases: Set<String>)

    private data class Candidate(val region: String, val zone: String)
}
