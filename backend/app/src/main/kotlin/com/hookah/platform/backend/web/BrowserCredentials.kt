package com.hookah.platform.backend.web

import com.eatthepath.otp.TimeBasedOneTimePasswordGenerator
import com.hookah.platform.backend.api.ForbiddenException
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.server.application.ApplicationCall
import io.ktor.server.config.ApplicationConfig
import io.ktor.server.request.httpMethod
import io.ktor.server.response.header
import org.apache.commons.codec.binary.Base32
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import java.util.HexFormat
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

internal const val TRUST_SECONDS = 90 * 86400L
internal const val COOKIE = "__Host-ht-device"
internal const val WEB_DEVICE = "X-HT-Device"
private val random = SecureRandom()
private val b64 = Base64.getUrlEncoder().withoutPadding()
private val decoder = Base64.getUrlDecoder()

internal fun randomBytes(size: Int) = ByteArray(size).also(random::nextBytes)

internal fun opaque(size: Int = 32): String = b64.encodeToString(randomBytes(size))

// Above Telegram's 52 significant bits, still exactly representable by a JS Number.
// The users PK, not a comparison with an address, arbitrates any collision.
internal fun newBrowserUserId(): Long = random.nextLong(1L shl 52, 1L shl 53)

internal class WebDenied(val code: String, val status: Int = 401) : RuntimeException(code)

internal fun reject(): Nothing = throw WebDenied("INVALID_CREDENTIALS")

internal fun invalid(): Nothing = throw WebDenied("INVALID_INPUT", 400)

internal fun conflict(): Nothing = throw WebDenied("SETUP_CONFLICT", 409)

internal class BrowserDevice(val id: String, val hash: String)

internal class BrowserConfig private constructor(val origin: String, private val key: ByteArray) {
    val passkeys = Passkeys(origin, URI(origin).host)

    fun digest(
        kind: String,
        value: String,
    ): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return HexFormat.of().formatHex(mac.doFinal("$kind:$value".toByteArray()))
    }

    fun encrypt(
        user: Long,
        secret: ByteArray,
    ): String {
        val nonce = randomBytes(12)
        val cipher = totpCipher(user, nonce, Cipher.ENCRYPT_MODE)
        return b64.encodeToString(nonce + cipher.doFinal(secret))
    }

    fun decrypt(
        user: Long,
        encrypted: String,
    ): ByteArray {
        val blob = decoder.decode(encrypted)
        return totpCipher(user, blob.copyOfRange(0, 12), Cipher.DECRYPT_MODE).doFinal(blob, 12, blob.size - 12)
    }

    private fun totpCipher(
        user: Long,
        nonce: ByteArray,
        mode: Int,
    ): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            val derived = HexFormat.of().parseHex(digest("encryption", "TOTP-v1"))
            init(mode, SecretKeySpec(derived, "AES"), GCMParameterSpec(128, nonce))
            updateAAD("totp:$user".toByteArray())
        }

    fun sameOrigin(call: ApplicationCall): Boolean {
        val headers = call.request.headers
        val source = headers.getAll(HttpHeaders.Origin)
        return headers.getAll("X-HT-Web") == listOf("1") &&
            (source == listOf(origin) || (source == null && call.request.httpMethod == HttpMethod.Get)) &&
            (headers["Sec-Fetch-Site"] ?: "same-origin") == "same-origin"
    }

    fun device(
        call: ApplicationCall,
        discover: Boolean = false,
    ): BrowserDevice? {
        if (!sameOrigin(call)) return null
        val value = call.request.cookies[COOKIE]?.takeIf { it.length == 43 } ?: return null
        val id = if (discover) "" else call.request.headers[WEB_DEVICE]?.takeIf { it.length == 36 } ?: return null
        return BrowserDevice(id, digest("device", value))
    }

    fun checkSource(call: ApplicationCall) {
        if (!sameOrigin(call)) throw ForbiddenException()
    }

    companion object {
        fun from(config: ApplicationConfig): BrowserConfig? {
            val origin = config.propertyOrNull("api.browser.origin")?.getString() ?: return null
            val uri = URI(origin)
            require(
                uri.scheme == "https" && uri.host != null && uri.host == uri.host.lowercase() &&
                    origin == "https://" + uri.host + (if (uri.port == -1) "" else ":${uri.port}") &&
                    (uri.port == -1 || (uri.port in 1..65535 && uri.port != 443)),
            ) { "Invalid browser origin" }
            val raw = config.propertyOrNull("api.browser.secret")?.getString() ?: error("Missing WEB_AUTH_SECRET")
            val bytes = decoder.decode(raw)
            require(bytes.size == 32 && b64.encodeToString(bytes) == raw) { "Invalid WEB_AUTH_SECRET" }
            return BrowserConfig(origin, bytes)
        }
    }
}

internal fun ApplicationCall.deviceCookie(
    token: String,
    trusted: Boolean,
) {
    val expiry =
        when {
            token.isEmpty() -> "; Max-Age=0"
            trusted -> "; Max-Age=$TRUST_SECONDS"
            else -> ""
        }
    response.header(HttpHeaders.SetCookie, "$COOKIE=$token; Path=/; Secure; HttpOnly; SameSite=Strict$expiry")
}

internal fun loginName(value: String): String =
    value.trim().lowercase(Locale.ROOT).takeIf { it.matches(Regex("[a-z0-9][a-z0-9_.-]{3,63}")) } ?: invalid()

internal object Passwords {
    private val generator = TimeBasedOneTimePasswordGenerator()

    private fun derive(
        password: String,
        salt: ByteArray,
    ): ByteArray {
        if (password.length !in 1..256) invalid()
        val spec = PBEKeySpec(password.toCharArray(), salt, 600_000, 256)
        return try {
            SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        } finally {
            spec.clearPassword()
        }
    }

    fun create(password: String): String {
        if (password.length !in 12..256 || password.isBlank()) invalid()
        val salt = randomBytes(16)
        return b64.encodeToString(salt + derive(password, salt))
    }

    fun verify(
        password: String,
        stored: String?,
    ) {
        val blob = stored?.let(decoder::decode) ?: ByteArray(48)
        val actual = derive(password, blob.copyOfRange(0, 16))
        if (!MessageDigest.isEqual(actual, blob.copyOfRange(16, 48)) || stored == null) reject()
    }

    fun uri(
        login: String,
        secret: ByteArray,
    ): String =
        "otpauth://totp/Hookah_Tootah:$login?secret=" + Base32().encodeToString(secret) +
            "&issuer=Hookah_Tootah&algorithm=SHA1&digits=6&period=30"

    fun step(
        secret: ByteArray,
        code: String,
        now: Long,
        last: Long = -1,
    ): Long {
        if (!code.matches(Regex("[0-9]{6}"))) reject()
        val key = SecretKeySpec(secret, generator.algorithm)
        return (now / 30 + 1 downTo now / 30 - 1).firstOrNull { step ->
            val expected = generator.generateOneTimePasswordString(key, Instant.ofEpochSecond(step * 30), Locale.ROOT)
            MessageDigest.isEqual(expected.toByteArray(), code.toByteArray()) && step > last
        } ?: reject()
    }
}
