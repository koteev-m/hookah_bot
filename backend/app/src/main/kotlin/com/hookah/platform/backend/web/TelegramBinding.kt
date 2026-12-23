package com.hookah.platform.backend.web

import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.sql.Connection

private val lifetime = opaque()
private val selector = Regex("[a-zA-Z0-9_-]{32}")
private const val EXPIRED = "Ссылка недействительна. Начните подключение заново в своём браузере."

@Serializable
private class Binding(
    val user: Long,
    val verification: String,
    val subject: Long? = null,
    val proof: String? = null,
)

private fun BrowserStore.key(attempt: String) = config.digest("bind:$lifetime", attempt)

private fun BrowserStore.lockBinding(
    c: Connection,
    attempt: String,
): Binding? {
    if (!selector.matches(attempt)) return null
    val sql = "SELECT state_json FROM browser_challenges WHERE challenge_hash=? AND expires_epoch>? FOR UPDATE"
    return c.rows(
        sql,
        key(attempt),
        now,
    ) { Json.decodeFromString(Binding.serializer(), it.getString(1)) }.singleOrNull()
}

internal fun BrowserStore.startBinding(
    c: Connection,
    row: PersonalSession,
): JsonObject {
    val bot = botName?.removePrefix("@")?.takeIf { it.matches(Regex("[a-zA-Z0-9_]{5,32}")) } ?: invalid()
    if (row.user !in (1L shl 52) until (1L shl 53) || c.subject(row.user) != null) conflict()
    c.write("DELETE FROM browser_challenges WHERE expires_epoch<=?", now)
    val attempt = opaque(24)
    val expires = minOf(now + 180, row.verifiedUntil)
    c.write(
        "INSERT INTO browser_challenges(challenge_hash,expires_epoch,state_json) VALUES (?,?,?)",
        key(attempt),
        expires,
        Json.encodeToString(Binding.serializer(), Binding(row.user, row.verification)),
    )
    return buildJsonObject {
        put("attempt", attempt)
        put("url", "https://t.me/$bot?start=bind_$attempt")
        put("expires", expires)
    }
}

// Only called by the router for a private update from the corresponding Telegram sender.
internal fun BrowserStore.confirmTelegramLink(
    c: Connection,
    attempt: String,
    subject: Long,
): String {
    if (subject !in 1 until (1L shl 52) || subject == reservedOwner) return EXPIRED
    val link = lockBinding(c, attempt) ?: return EXPIRED
    if (link.subject != null) return EXPIRED
    val code = accountCode()
    val state = Binding(link.user, link.verification, subject, config.digest("bind-code:$attempt", code))
    c.write(
        "UPDATE browser_challenges SET state_json=? WHERE challenge_hash=?",
        Json.encodeToString(Binding.serializer(), state),
        key(attempt),
    )
    return "Подключение Telegram к аккаунту Hookah Tootah. Введите $code только в том браузере, " +
        "где вы сами начали подключение. Не передавайте код. Если это не вы, ничего не делайте."
}

// Returns an error after consuming the one-shot code. Never roll a failed guess back into a valid grant.
internal fun BrowserStore.finishBinding(
    c: Connection,
    row: PersonalSession,
    request: BrowserRequest,
    policy: TelegramTrafficPolicy,
): String? {
    val link = lockBinding(c, request.attempt) ?: return "CHALLENGE_EXPIRED"
    if (row.user != link.user || row.verification != link.verification) reject()
    val subject = link.subject ?: return "CHECK_TELEGRAM"
    val proof = checkNotNull(link.proof)
    c.write("DELETE FROM browser_challenges WHERE challenge_hash=?", key(request.attempt))
    val candidate = config.digest("bind-code:" + request.attempt, request.code)
    if (!MessageDigest.isEqual(proof.toByteArray(), candidate.toByteArray())) return "CODE_RESTART"
    if (subject == reservedOwner || !policy.allowsMiniAppUser(subject)) return "BIND_UNAVAILABLE"
    // Both proofs are valid. A second profile must remain independent, including staff roles and loyalty.
    if (c.rows("SELECT 1 FROM users WHERE telegram_user_id=? OR telegram_subject=? FOR UPDATE", subject, subject) {
            true
        }.isNotEmpty()
    ) {
        return "PROFILES_SEPARATE"
    }
    val changed =
        c.write(
            "UPDATE users SET telegram_subject=? WHERE telegram_user_id=? AND telegram_subject IS NULL",
            subject,
            row.user,
        )
    return if (changed == 1) null else "PROFILES_SEPARATE"
}
