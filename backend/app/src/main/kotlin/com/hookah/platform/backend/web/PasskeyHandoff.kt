package com.hookah.platform.backend.web

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.auth.parseInitData
import com.hookah.platform.backend.miniapp.auth.verifiedBrowserLaunch
import com.hookah.platform.backend.miniapp.session.launchHash
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.config.ApplicationConfig
import io.ktor.server.response.header
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.SecureRandom
import java.sql.Connection
import java.time.Instant

private const val BINDING = "__Host-ht-connect"
private const val TTL = 180L
private val attemptId = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
private val cookieFormat = Regex("[A-Za-z0-9_-]{43}")
private val issuerActions = setOf("create", "status", "approve", "cancel")

private fun denied(
    code: String,
    status: Int = 409,
): Nothing = throw WebDenied("HANDOFF_$code", status)

@Serializable
private class Attempt(
    val user: Long,
    val subject: Long,
    val launch: String,
    val grants: String,
    val handle: String,
    val expires: Long,
    var state: String = "WAITING",
    var recipient: String? = null,
    var session: String? = null,
    var browser: String? = null,
    var code: String? = null,
    var challenge: String? = null,
    var options: String? = null,
    var publicKey: String? = null,
    var completion: String? = null,
) {
    val terminal get() = state == "DONE" || state == "CANCELLED"

    fun receipt(codes: List<String> = emptyList()) =
        buildJsonObject {
            put("state", state)
            put("expiresAt", expires)
            if (!terminal) {
                browser?.let { put("browser", it) }
                code?.let { put("code", it) }
            }
            if (codes.isNotEmpty()) put("recoveryCodes", buildJsonArray { codes.forEach { add(JsonPrimitive(it)) } })
        }

    fun clearChallenge() {
        challenge = null
        options = null
        publicKey = null
    }
}

/**
 * An issuer's signed launch and an independent HttpOnly browser nonce are both required.
 * The public attempt selector is never accepted as either. No personal session is issued here.
 */
internal class PasskeyHandoff(
    private val store: BrowserStore,
    private val app: ApplicationConfig,
    private val policy: TelegramTrafficPolicy,
) {
    // Not a setting or persisted key. A restarted backend (including a restore) cannot
    // resolve an in-flight grant. Ordinary consumed Telegram launch markers survive.
    private val instance = opaque()
    private val random = SecureRandom()
    private val config = store.config
    private val now get() = store.now

    private fun completion(request: BrowserRequest) =
        config.digest("connect-result", request.challenge + ":" + request.credential.toString())

    private fun slot(user: Long) = config.digest("connect-slot:$instance", user.toString())

    fun revoke(
        c: Connection,
        user: Long,
    ) {
        c.write("DELETE FROM browser_challenges WHERE challenge_hash=?", slot(user))
    }

    suspend fun handle(
        call: ApplicationCall,
        action: String,
        request: BrowserRequest,
    ): JsonObject {
        val cookie = call.request.cookies[BINDING]?.takeIf { cookieFormat.matches(it) }
        if (action == "prepare") {
            val value = cookie ?: opaque()
            call.response.header(
                HttpHeaders.SetCookie,
                "$BINDING=$value; Max-Age=$TTL; Path=/; Secure; HttpOnly; SameSite=Strict",
            )
            return ok()
        }
        if (!attemptId.matches(request.attempt)) invalid()
        val key = config.digest("connect:$instance", request.attempt)
        val issuer =
            if (action in issuerActions) {
                val (subject, launch) = verifiedBrowserLaunch(app, request.initData)
                subject to launchHash(launch)
            } else {
                null
            }
        val binding = cookie?.let { config.digest("connect-cookie", it) }
        val device = config.device(call, discover = true)
        val browser = browserLabel(call.request.headers[HttpHeaders.UserAgent].orEmpty())
        // A rejected credential must consume the WebAuthn challenge, even though
        // the client can retry this approved attempt with *new* options.
        var failure: WebDenied? = null
        val result =
            store.transaction { c ->
                val current = load(c, key)
                if (action == "create" && current == null) {
                    val proof = checkNotNull(issuer)
                    val date = parseInitData(request.initData)["auth_date"]?.toLongOrNull() ?: reject()
                    // Use the Telegram validator's wall clock, not the independently injected session clock.
                    if (Instant.now().epochSecond - date > 120) denied("FRESH")
                    return@transaction create(c, key, proof.first, proof.second)
                }
                val link = current ?: denied("EXPIRED", 410)
                if (issuer != null) {
                    if (link.subject != issuer.first || link.launch != issuer.second) reject()
                } else {
                    if (link.recipient != null && link.recipient != binding) denied("TAKEN")
                    if (link.recipient == null && link.terminal) denied("EXPIRED", 410)
                    if (link.recipient == null && action !in listOf("claim", "check")) {
                        denied("STATE")
                    }
                    if (action != "check" && binding == null) denied("COOKIE")
                    val session = browserSession(c, device, link.user)
                    if (link.recipient != null && link.session != session) denied("ACCOUNT")
                    if (action == "claim" && link.recipient == null) {
                        link.session = session
                        link.recipient = binding
                        link.browser = browser
                        link.code = random.nextInt(1000000).toString().padStart(6, '0')
                        link.state = "MATCH"
                    }
                }
                if (link.terminal) {
                    if (action == "start") denied("STATE")
                    if (link.state == "DONE" && action == "finish" && link.completion != completion(request)) {
                        denied("OTHER_KEY")
                    }
                    return@transaction link.receipt()
                }
                if (action == "cancel") return@transaction close(c, key, link, "CANCELLED")
                val writing = action == "approve" || action == "finish" || action == "start"
                if (!valid(c, link, key, writing)) {
                    failure = WebDenied("HANDOFF_EXPIRED", 410)
                    return@transaction close(c, key, link, "CANCELLED")
                }
                when (action) {
                    "approve" -> {
                        if (link.state !in listOf("MATCH", "APPROVED") || request.code != link.code) denied("STATE")
                        link.state = "APPROVED"
                    }
                    "start" -> {
                        if (link.state != "APPROVED") denied("STATE")
                        if (link.challenge == null) {
                            val options = config.passkeys.beginRegistration(link.handle, emptyList())
                            link.challenge = opaque()
                            link.options = options.stateJson
                            link.publicKey = options.publicKeyJson
                            save(c, key, link)
                        }
                        return@transaction buildJsonObject {
                            put("challenge", checkNotNull(link.challenge))
                            put("publicKey", Json.parseToJsonElement(checkNotNull(link.publicKey)))
                        }
                    }
                    "finish" -> {
                        if (link.state != "APPROVED" || link.challenge != request.challenge) denied("STATE")
                        val credential =
                            config.passkeys.finishRegistration(
                                checkNotNull(link.options),
                                request.credential?.toString() ?: invalid(),
                                link.handle,
                            )
                        link.clearChallenge()
                        if (credential == null) {
                            failure = WebDenied("INVALID_CREDENTIALS")
                        } else {
                            if (link.expires <= now) denied("EXPIRED", 410)
                            link.completion = completion(request)
                            c.addPasskey(link.user, credential, now)
                            return@transaction close(c, key, link, "DONE", store.recoveryCodes(c, link.user))
                        }
                    }
                    "check", "status", "create" -> return@transaction link.receipt()
                    "claim" -> Unit
                    else -> invalid()
                }
                save(c, key, link)
                link.receipt()
            }
        failure?.let { throw it }
        return result
    }

    private fun load(
        c: Connection,
        key: String,
    ): Attempt? {
        val sql = "SELECT state_json FROM browser_challenges WHERE challenge_hash=? AND expires_epoch>? FOR UPDATE"
        return c.rows(sql, key, now) { Json.decodeFromString(Attempt.serializer(), it.getString(1)) }.singleOrNull()
    }

    private fun save(
        c: Connection,
        key: String,
        link: Attempt,
    ) {
        if (link.expires <= now) denied("EXPIRED", 410)
        val sql = "UPDATE browser_challenges SET state_json=? WHERE challenge_hash=?"
        if (c.write(sql, Json.encodeToString(Attempt.serializer(), link), key) != 1) denied("STATE")
    }

    private fun close(
        c: Connection,
        key: String,
        link: Attempt,
        state: String,
        codes: List<String> = emptyList(),
    ): JsonObject {
        link.state = state
        link.clearChallenge()
        link.code = null
        link.browser = null
        save(c, key, link)
        c.write("DELETE FROM browser_challenges WHERE challenge_hash=? AND state_json=?", slot(link.user), key)
        return link.receipt(codes)
    }

    private fun browserSession(
        c: Connection,
        device: BrowserDevice?,
        user: Long,
    ): String? {
        if (device == null) return null
        val sql = "SELECT device_id,user_id FROM browser_sessions WHERE token_hash=? AND expires_epoch>? FOR UPDATE"
        return c.rows(sql, device.hash, now) {
            if (it.getLong(2) != user) denied("ACCOUNT")
            it.getString(1)
        }.singleOrNull()
    }

    private fun grants(
        c: Connection,
        user: Long,
        lock: Boolean,
    ): String? {
        if (!policy.allowsMiniAppUser(c.subject(user) ?: return null)) return null
        val sql =
            """
            SELECT m.venue_id, m.role, m.created_at FROM venue_members m JOIN venues v ON m.venue_id=v.id
            WHERE m.user_id=? AND COALESCE(v.status,'DRAFT') <> 'DELETED'
            AND m.role IN ('OWNER','MANAGER','STAFF','ADMIN') ORDER BY m.venue_id
            """.trimIndent() + if (lock) " FOR UPDATE" else ""
        val rows =
            c.rows(sql, user) { "${it.getLong(1)}:${it.getString(2)}:${it.getTimestamp(3).toInstant()}" }
        // An empty set permits personal enrollment only. A change in either direction invalidates consent.
        return config.digest("connect-grants", rows.joinToString("|"))
    }

    private fun valid(
        c: Connection,
        link: Attempt,
        key: String,
        lock: Boolean,
    ): Boolean {
        val suffix = if (lock) " FOR UPDATE" else ""
        val account =
            "SELECT a.user_handle FROM browser_accounts a JOIN users u ON u.telegram_user_id=a.user_id " +
                "WHERE a.user_id=? AND u.telegram_subject=? AND a.login_name IS NULL" + suffix
        if (c.rows(account, link.user, link.subject) { it.getString(1) }.singleOrNull() != link.handle) return false
        val active = "SELECT state_json FROM browser_challenges WHERE challenge_hash=? AND expires_epoch>?" + suffix
        return c.rows(active, slot(link.user), now) { it.getString(1) }.singleOrNull() == key &&
            grants(c, link.user, lock) == link.grants && unprotected(c, link.user) && link.expires > now
    }

    private fun unprotected(
        c: Connection,
        user: Long,
    ): Boolean {
        val sql =
            "SELECT 1 FROM browser_accounts WHERE user_id=? AND login_name IS NULL " +
                "AND NOT EXISTS (SELECT 1 FROM browser_passkeys WHERE user_id=?) " +
                "AND NOT EXISTS (SELECT 1 FROM browser_recovery_codes WHERE user_id=?)"
        return c.rows(sql, user, user, user) { true }.isNotEmpty()
    }

    private fun create(
        c: Connection,
        key: String,
        subject: Long,
        launch: String,
    ): JsonObject {
        val user =
            c.rows("SELECT telegram_user_id FROM users WHERE telegram_subject=? FOR UPDATE", subject) {
                it.getLong(1)
            }.singleOrNull() ?: reject()
        val roles = grants(c, user, true) ?: throw ForbiddenException()
        c.write("DELETE FROM browser_challenges WHERE expires_epoch<=?", now)
        val used =
            "SELECT 1 FROM staff_work_sessions WHERE launch_hash=? UNION ALL " +
                "SELECT 1 FROM browser_challenges WHERE challenge_hash=?"
        if (c.rows(used, launch, launch) { true }.isNotEmpty()) denied("FRESH")
        val active = slot(user)
        if (c.rows("SELECT 1 FROM browser_challenges WHERE challenge_hash=?", active) { true }.isNotEmpty()) {
            denied("BUSY")
        }
        val handle =
            c.rows("SELECT user_handle FROM browser_accounts WHERE user_id=? FOR UPDATE", user) {
                it.getString(1)
            }.singleOrNull() ?: opaque().also {
                c.write("INSERT INTO browser_accounts(user_id,user_handle) VALUES (?,?)", user, it)
            }
        if (!unprotected(c, user)) denied("PROTECTED")
        val link = Attempt(user, subject, launch, roles, handle, now + TTL)
        val insert = "INSERT INTO browser_challenges(challenge_hash,expires_epoch,state_json) VALUES (?,?,?)"
        c.write(insert, launch, now + 86400, "{}")
        c.write(insert, active, link.expires, key)
        c.write(insert, key, link.expires, Json.encodeToString(Attempt.serializer(), link))
        return link.receipt()
    }

    // The user agent is only a hint. Never store arbitrary request strings.
    private fun browserLabel(ua: String): String {
        val platform =
            when {
                "iPhone" in ua -> "iPhone"
                "iPad" in ua -> "iPad"
                "Android" in ua -> "Android"
                "Windows" in ua -> "Windows"
                "Macintosh" in ua -> "macOS"
                else -> "Устройство"
            }
        val browser =
            when {
                "YaBrowser/" in ua -> "Яндекс Браузер"
                "Edg" in ua -> "Edge"
                "Firefox/" in ua || "FxiOS/" in ua -> "Firefox"
                "Chrome/" in ua || "CriOS/" in ua -> "Chrome"
                "Safari/" in ua -> "Safari"
                else -> "Браузер"
            }
        return "$browser · $platform"
    }
}
