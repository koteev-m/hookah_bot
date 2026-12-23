package com.hookah.platform.backend.web

import com.auth0.jwt.JWT
import com.auth0.jwt.algorithms.Algorithm
import io.ktor.server.config.ApplicationConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.math.BigInteger
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.interfaces.RSAPublicKey
import java.security.spec.RSAPublicKeySpec
import java.time.Duration
import java.time.Instant
import java.util.Base64

private const val TELEGRAM = "https://oauth.telegram.org"
private const val YANDEX = "https://oauth.yandex.ru"

private fun form(vararg args: Pair<String, String>) =
    args.joinToString("&") { (key, value) -> key + "=" + URLEncoder.encode(value, Charsets.UTF_8) }

private fun JsonObject.text(key: String) =
    getValue(key).jsonPrimitive.let {
        if (!it.isString) unavailable()
        it.content
    }

private fun unavailable(): Nothing = throw WebDenied("PROVIDER_UNAVAILABLE", 503)

internal fun interface IdentityHttp {
    fun send(request: HttpRequest): JsonObject
}

private object Remote : IdentityHttp {
    private val client by lazy {
        HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).followRedirects(HttpClient.Redirect.NEVER).build()
    }

    override fun send(request: HttpRequest): JsonObject {
        val result = client.send(request, HttpResponse.BodyHandlers.ofString())
        if (result.statusCode() != 200 || result.body().length > 65536) unavailable()
        return Json.parseToJsonElement(result.body()).jsonObject
    }
}

// A transport can be substituted in tests. Neither host nor redirect URI comes from a client.
internal class IdentityProviders(
    private val origin: String,
    private val settings: Map<String, String>,
    private val http: IdentityHttp = Remote,
) {
    companion object {
        fun none() = IdentityProviders("", emptyMap())

        fun configured(
            app: ApplicationConfig,
            origin: String,
        ): IdentityProviders {
            val keys = listOf("sms", "postmark", "sender", "yandexId", "yandexSecret", "telegramId", "telegramSecret")
            val settings =
                keys.mapNotNull { key ->
                    app.propertyOrNull(
                        "api.browser.$key",
                    )?.getString()?.trim()?.takeIf { it.isNotBlank() }?.let { key to it }
                }.toMap()
            return IdentityProviders(origin, settings)
        }
    }

    val methods =
        buildSet {
            if ("sms" in settings) add("PHONE")
            if ("yandexId" in settings && "yandexSecret" in settings) add("YANDEX")
            if ("postmark" in settings && "sender" in settings) add("EMAIL")
            if ("telegramId" in settings && "telegramSecret" in settings) add("TELEGRAM")
        }

    private fun request(url: String) =
        HttpRequest.newBuilder(URI(url)).timeout(Duration.ofSeconds(7)).header("Accept", "application/json")

    private fun HttpRequest.Builder.postForm(data: String) =
        header("Content-Type", "application/x-www-form-urlencoded").POST(HttpRequest.BodyPublishers.ofString(data))

    private suspend fun <T> execute(operation: () -> T) =
        withContext(Dispatchers.IO) {
            try {
                operation()
            } catch (_: Exception) {
                // Never surface OAuth codes, credentials, provider diagnostics or addresses.
                unavailable()
            }
        }

    suspend fun deliver(
        method: String,
        to: String,
        code: String,
    ) = execute {
        val message = "Hookah Tootah · код $code. Никому его не сообщайте."
        if (method == "PHONE") {
            val number = to.removePrefix("+")
            val data = form("api_id" to settings.getValue("sms"), "to" to number, "msg" to message, "json" to "1")
            val reply = http.send(request("https://sms.ru/sms/send").postForm(data).build())
            check(
                reply.text("status") == "OK" &&
                    reply.getValue("sms").jsonObject.getValue(number).jsonObject.text("status") == "OK",
            )
        } else {
            check(method == "EMAIL")
            val data =
                buildJsonObject {
                    put("From", settings.getValue("sender"))
                    put("To", to)
                    put("Subject", "Код входа Hookah Tootah")
                    put("TextBody", message)
                }
            val req =
                request("https://api.postmarkapp.com/email")
                    .header("X-Postmark-Server-Token", settings.getValue("postmark"))
                    .header(
                        "Content-Type",
                        "application/json",
                    ).POST(HttpRequest.BodyPublishers.ofString(data.toString()))
            check(http.send(req.build()).getValue("ErrorCode").jsonPrimitive.content == "0")
        }
    }

    private val callback = origin + "/miniapp/web.html"

    private fun client(method: String) = settings.getValue(method.lowercase() + "Id")

    fun authorize(
        method: String,
        state: String,
        verifier: String,
        nonce: String,
    ): String {
        val challenge =
            Base64.getUrlEncoder().withoutPadding()
                .encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
        val common =
            form(
                "response_type" to "code",
                "client_id" to client(method),
                "redirect_uri" to callback,
                "state" to state,
                "code_challenge_method" to "S256",
                "code_challenge" to challenge,
            )
        return if (method == "YANDEX") {
            YANDEX + "/authorize?" + common + "&force_confirm=yes&scope=login%3Ainfo"
        } else {
            TELEGRAM + "/auth?" + common + "&scope=openid%20profile&nonce=" + nonce
        }
    }

    suspend fun exchange(
        method: String,
        code: String,
        verifier: String,
        nonce: String,
    ): String =
        execute {
            val id = client(method)
            val secret = settings.getValue(method.lowercase() + "Secret")
            val auth = Base64.getEncoder().encodeToString("$id:$secret".toByteArray())
            val base = if (method == "YANDEX") YANDEX else TELEGRAM
            val data =
                form(
                    "grant_type" to "authorization_code",
                    "code" to code,
                    "redirect_uri" to callback,
                    "code_verifier" to verifier,
                )
            val token = http.send(request("$base/token").header("Authorization", "Basic $auth").postForm(data).build())
            if (method == "YANDEX") {
                val profile =
                    http.send(
                        request(
                            "https://login.yandex.ru/info?format=json",
                        ).header("Authorization", "OAuth " + token.text("access_token")).build(),
                    )
                check(profile.text("client_id") == id)
                profile.text("psuid").also { check(it != "null" && it.matches(Regex("[A-Za-z0-9._-]{1,256}"))) }
            } else {
                val keys = http.send(request("$TELEGRAM/.well-known/jwks.json").build())
                telegramSubject(token.text("id_token"), keys, id, nonce)
            }
        }

    private fun telegramSubject(
        raw: String,
        keys: JsonObject,
        audience: String,
        nonce: String,
    ): String {
        val kid = requireNotNull(JWT.decode(raw).keyId)
        val key = keys.getValue("keys").jsonArray.map { it.jsonObject }.single { it.text("kid") == kid }
        check(key.text("kty") == "RSA")

        fun number(name: String) = BigInteger(1, Base64.getUrlDecoder().decode(key.text(name)))
        val publicKey =
            KeyFactory.getInstance(
                "RSA",
            ).generatePublic(RSAPublicKeySpec(number("n"), number("e"))) as RSAPublicKey
        val claims =
            JWT.require(Algorithm.RSA256(publicKey, null)).withIssuer(TELEGRAM).withAudience(audience)
                .withClaim("nonce", nonce).build().verify(raw)
        check(claims.subject.isNotBlank() && claims.expiresAt != null && claims.audience == listOf(audience))
        check(claims.issuedAt.toInstant() > Instant.now().minusSeconds(CHALLENGE_SECONDS))
        // Telegram's OIDC sub is not a Bot API user ID. The signed profile.id is.
        return claims.getClaim("id").asLong().also { check(it in 1 until (1L shl 52)) }.toString()
    }
}
