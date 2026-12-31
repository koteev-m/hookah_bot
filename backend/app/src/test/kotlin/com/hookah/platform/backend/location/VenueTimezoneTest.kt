package com.hookah.platform.backend.location

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.VenueTimezoneChangeConflictException
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.platform.PlatformVenueRepository
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.hookah.platform.backend.test.seedBookingCalendar
import kotlinx.coroutines.runBlocking
import org.flywaydb.core.Flyway
import org.h2.jdbcx.JdbcDataSource
import org.junit.jupiter.api.Test
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class VenueTimezoneTest {
    @Test
    fun `catalogue resolves Russian cities and capitals of other supported countries`() {
        val samples =
            mapOf(
                "Россия, Москва" to "Europe/Moscow",
                "Россия, Калининград" to "Europe/Kaliningrad",
                "Россия, Самара" to "Europe/Samara",
                "Россия, Екатеринбург" to "Asia/Yekaterinburg",
                "Россия, Томск" to "Asia/Tomsk",
                "Россия, Новосибирск" to "Asia/Novosibirsk",
                "Россия, Владивосток" to "Asia/Vladivostok",
                "Россия, Барнаул" to "Asia/Barnaul",
                "Россия, Иннополис" to "Europe/Moscow",
                "Россия, Магадан" to "Asia/Magadan",
                "Россия, Анадырь" to "Asia/Anadyr",
                "Россия, Усть-Нера" to "Asia/Ust-Nera",
                "Казахстан, Алматы" to "Asia/Almaty",
                "Беларусь, Минск" to "Europe/Minsk",
                "Армения, Ереван" to "Asia/Yerevan",
                "Грузия, Тбилиси" to "Asia/Tbilisi",
                "Узбекистан, Ташкент" to "Asia/Tashkent",
                "ОАЭ, Дубай" to "Asia/Dubai",
                "Турция, Стамбул" to "Europe/Istanbul",
            )
        samples.forEach { (name, expected) ->
            assertEquals(expected, VenueGeography.fromText(name).zoneId.id, name)
        }
    }

    @Test
    fun `unknown cities fail and homonyms require the applicable region`() {
        val unknown = assertFailsWith<InvalidInputException> { VenueGeography.resolve("RU", "Томскополис") }
        assertTrue(unknown.message.contains("Город не найден"))
        assertFailsWith<InvalidInputException> { VenueGeography.resolve("BY", "Томск") }
        assertFailsWith<InvalidInputException> { VenueGeography.fromText("Курчатов") }
        assertEquals("Asia/Almaty", VenueGeography.fromText("Казахстан, Курчатов").zoneId.id)
        assertEquals("Europe/Moscow", VenueGeography.fromText("Россия, Курчатов").zoneId.id)
        val ambiguous = assertFailsWith<InvalidInputException> { VenueGeography.resolve("RU", "Советск") }
        assertTrue(ambiguous.message.contains("регион"))
        assertTrue(ambiguous.message.contains("Калининградская область"))
        assertEquals("Europe/Kaliningrad", VenueGeography.resolve("RU", "Советск, Калининградская область").zoneId.id)
        assertEquals("Europe/Kirov", VenueGeography.resolve("RU", "Советск, Кировская область").zoneId.id)
        assertFailsWith<InvalidInputException> { VenueGeography.resolve("RU", "Советск, Томская область") }
    }

    @Test
    fun `text map routes include the chosen region for a homonym`() {
        val url =
            buildYandexVenueRouteUrl(
                VenueLocationDisplay(
                    name = "Test",
                    countryCode = "RU",
                    city = "Советск",
                    address = "Улица, 1",
                    region = "Калининградская область",
                ),
            )
        assertTrue(URLDecoder.decode(url, StandardCharsets.UTF_8).contains("Калининградская область, Советск"))
    }

    @Test
    fun `creation and both edit paths save locality with its timezone and preserve operational history`() {
        runBlocking {
            val dataSource = dataSource()
            val platform = PlatformVenueRepository(dataSource)
            val publicCard = VenueRepository(dataSource)
            val settings = VenueSettingsRepository(dataSource)
            val venueId = platform.createVenue("Test", "Россия, Томск", "Address").id
            val otherVenueId = platform.createVenue("Another venue", "Россия, Москва", null).id
            assertEquals("Asia/Tomsk", settings.find(venueId)?.timezone)
            assertEquals("RU", publicCard.findPublicCardSettings(venueId)?.countryCode)
            assertEquals(
                "Tomsk address, Москва",
                platform.updateVenueAddress(venueId, "Tomsk address, Москва")?.address,
            )
            assertEquals("Asia/Tomsk", settings.find(venueId)?.timezone)

            suspend fun save(
                city: String? = null,
                preserveAddress: Boolean = false,
                structuredAddress: Boolean = false,
            ) = publicCard.updatePublicCardSettings(
                venueId = venueId,
                city = city,
                address = "Address",
                countryCode = "RU",
                formattedAddress = "Томск, Address".takeIf { structuredAddress },
                latitude = 56.49.takeIf { structuredAddress },
                longitude = 84.95.takeIf { structuredAddress },
                guestContact = "new contact",
                cardDescription = "new description",
                actorId = 1L,
                preserveAddress = preserveAddress,
            )

            val originalAddress = save(structuredAddress = true)
            assertEquals(56.49, originalAddress?.latitude)
            platform.updateVenueAddress(venueId, "Address")
            assertEquals(originalAddress, publicCard.findPublicCardSettings(venueId))
            assertFailsWith<InvalidInputException> { save("Владивосток", preserveAddress = true) }
            assertEquals(originalAddress, publicCard.findPublicCardSettings(venueId))
            assertEquals("Asia/Tomsk", settings.find(venueId)?.timezone)

            assertEquals("Владивосток", save("Владивосток")?.city)
            assertEquals("Asia/Vladivostok", settings.find(venueId)?.timezone)
            assertEquals("Самара", platform.updateVenueCity(venueId, "Самара")?.city)
            assertEquals("Europe/Samara", settings.find(venueId)?.timezone)
            assertFailsWith<InvalidInputException> { save("Конечно не город") }
            assertEquals("Самара", publicCard.findPublicCardSettings(venueId)?.city)
            assertEquals("Europe/Samara", settings.find(venueId)?.timezone)

            val resolvedCard = save("Советск, Калининградская область")
            assertEquals("Советск", resolvedCard?.city)
            assertEquals("Калининградская область", resolvedCard?.region)
            assertEquals("Europe/Kaliningrad", settings.find(venueId)?.timezone)
            dataSource.connection.use { c ->
                seedBookingCalendar(c, venueId)
                c.createStatement().use { it.executeUpdate("INSERT INTO users (telegram_user_id) VALUES (1)") }
            }
            val booking =
                GuestBookingRepository(dataSource).create(
                    venueId = venueId,
                    userId = 1L,
                    scheduledAt = Instant.parse("2030-01-10T22:30:00Z"),
                    partySize = 2,
                    comment = null,
                    venueZoneId = settings.resolveZoneId(venueId),
                )
            assertEquals(LocalDate.of(2030, 1, 11), booking.displayDate)
            assertFailsWith<VenueTimezoneChangeConflictException> { save("Томск") }
            assertFailsWith<VenueTimezoneChangeConflictException> { platform.updateVenueCity(venueId, "Томск") }
            assertEquals(resolvedCard, publicCard.findPublicCardSettings(venueId))
            assertEquals("Europe/Kaliningrad", settings.find(venueId)?.timezone)
            assertEquals(booking, GuestBookingRepository(dataSource).listByUser(venueId, 1L).single())

            assertEquals(resolvedCard, save())
            assertEquals("Зеленоградск", save("Зеленоградск")?.city)
            assertEquals("Europe/Kaliningrad", settings.find(venueId)?.timezone)
            assertEquals("Europe/Moscow", settings.find(otherVenueId)?.timezone)
        }
    }

    @Test
    fun `postgres upgrade preserves existing periods and rejects a cross zone edit atomically`() {
        runBlocking {
            val database = PostgresTestEnv.createDatabase()
            PostgresTestEnv.createDataSource(database, migrate = false).use { dataSource ->
                val flyway = Flyway.configure().dataSource(dataSource).locations("classpath:db/migration/postgresql")
                flyway.target("147").load().migrate()
                val venueId =
                    dataSource.connection.use { c ->
                        c.createStatement().use { s ->
                            val id =
                                s.executeQuery(
                                    "INSERT INTO venues (name, city, status) " +
                                        "VALUES ('Legacy', 'Томск', 'DRAFT') RETURNING id",
                                ).use { row ->
                                    check(row.next())
                                    row.getLong(1)
                                }
                            s.executeUpdate(
                                "INSERT INTO venue_settings (venue_id, timezone) VALUES ($id, 'Asia/Tomsk')",
                            )
                            s.executeUpdate(
                                """
                                INSERT INTO venue_accounting_shifts (venue_id, status, open_slot, timezone, opened_at)
                                VALUES ($id, 'OPEN', 1, 'Asia/Tomsk', TIMESTAMPTZ '2030-01-10 20:00:00+00')
                                """.trimIndent(),
                            )
                            id
                        }
                    }
                val upgraded =
                    Flyway.configure()
                        .dataSource(dataSource)
                        .locations("classpath:db/migration/postgresql")
                        .load()
                assertEquals(
                    listOf(
                        "V148__venue_location_region.sql",
                        "V149__menu_item_photos.sql",
                        "V150__venue_branding.sql",
                        "V151__billing_invoice_corrections.sql",
                        "V152__suspension_provenance.sql",
                        "V153__open_table_reservations.sql",
                        "V154__operational_visits.sql",
                        "V155__staff_visit_orders.sql",
                        "V156__split_bill_accounts.sql",
                        "V157__guest_tab_transfer_requests.sql",
                        "V158__staff_work_sessions.sql",
                        "V159__user_identity.sql",
                        "V160__browser_access.sql",
                        "V161__unified_account.sql",
                        "V162__table_browser_visits.sql",
                        "V163__personal_duty.sql",
                        "V164__staff_today_visibility.sql",
                    ),
                    upgraded.info().pending().map { it.script },
                )
                assertEquals(17, upgraded.migrate().migrationsExecuted)
                assertEquals("164", upgraded.info().current().version.version)
                assertEquals("Asia/Tomsk", VenueSettingsRepository(dataSource).find(venueId)?.timezone)
                val publicCard = VenueRepository(dataSource)
                val original = publicCard.findPublicCardSettings(venueId)
                val response =
                    assertFailsWith<VenueTimezoneChangeConflictException> {
                        PlatformVenueRepository(dataSource).updateVenueCity(venueId, "Владивосток")
                    }
                assertTrue(response.message.contains("поддержки"))
                assertEquals(original, publicCard.findPublicCardSettings(venueId))
                dataSource.connection.use { c ->
                    c.createStatement().use { s ->
                        s.executeQuery(
                            "SELECT timezone, opened_at FROM venue_accounting_shifts WHERE venue_id = $venueId",
                        ).use {
                            assertTrue(it.next())
                            assertEquals("Asia/Tomsk", it.getString(1))
                            assertEquals(Instant.parse("2030-01-10T20:00:00Z"), it.getTimestamp(2).toInstant())
                        }
                    }
                }
                val created = PlatformVenueRepository(dataSource).createVenue("New", "Беларусь, Минск", null)
                assertEquals("Europe/Minsk", VenueSettingsRepository(dataSource).find(created.id)?.timezone)
                assertEquals("BY", publicCard.findPublicCardSettings(created.id)?.countryCode)
            }
        }
    }

    private fun dataSource(): JdbcDataSource =
        JdbcDataSource().apply {
            setURL(
                "jdbc:h2:mem:venue-timezone-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
            )
            user = "sa"
            Flyway.configure().dataSource(this).locations("classpath:db/migration/h2").load().migrate()
        }
}
