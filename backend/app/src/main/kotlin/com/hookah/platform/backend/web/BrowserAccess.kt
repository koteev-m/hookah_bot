package com.hookah.platform.backend.web

import com.hookah.platform.backend.miniapp.auth.verifiedBrowserLaunch
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseConfig
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.MiniAppRateLimitPolicy
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.security.receiveBoundedJson
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.session.StaffWorkSessions
import com.hookah.platform.backend.miniapp.session.launchHash
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffRepository
import com.hookah.platform.backend.platform.VenueOwnerAccountRepository
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.config.ApplicationConfig
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import io.ktor.util.AttributeKey
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.time.Duration
import java.time.Instant

internal fun accountName(parts: List<String>): String? =
    parts.map { it.replace(Regex("[\\p{Cc}\\p{Cf}]"), " ").trim() }
        .filter { part -> part.any(Char::isLetter) && '@' !in part && !Regex("\\d{7,}").containsMatchIn(part) }
        .joinToString(" ")
        .takeIf { it.isNotBlank() }

internal val browserWork = AttributeKey<Boolean>("BrowserWork")

@Serializable
internal class BrowserRequest(
    val login: String = "",
    val password: String = "",
    val totp: String = "",
    val initData: String = "",
    val trusted: Boolean = false,
    val confirm: Boolean = false,
    val challenge: String = "",
    val credential: JsonObject? = null,
    val method: String = "",
    val via: String = "",
    val inviteCode: String = "",
    val recoveryCode: String = "",
    val deviceId: String = "",
    val keyId: String = "",
    val initialProof: String = "",
    val attempt: String = "",
    val code: String = "",
    val destination: String = "",
)

// Login traffic must not spend the budget for ending access.
private val revocations = setOf("logout", "logout-all", "devices/revoke")

internal fun Route.browserRoutes(auth: BrowserAccess) {
    val limits =
        MiniAppAbuseProtection(
            MiniAppAbuseConfig(authPreSource = MiniAppRateLimitPolicy(60, Duration.ofMinutes(1))),
        )
    val revokeSources =
        MiniAppAbuseProtection(
            MiniAppAbuseConfig(authPreSource = MiniAppRateLimitPolicy(60, Duration.ofMinutes(1))),
        )
    val handoffStatus =
        MiniAppAbuseProtection(
            MiniAppAbuseConfig(authPreSource = MiniAppRateLimitPolicy(180, Duration.ofMinutes(1))),
        )
    val subjects =
        MiniAppAbuseProtection(
            MiniAppAbuseConfig(authPreSource = MiniAppRateLimitPolicy(10, Duration.ofMinutes(5))),
        )
    val deliveries =
        MiniAppAbuseProtection(
            MiniAppAbuseConfig(authPreSource = MiniAppRateLimitPolicy(5, Duration.ofMinutes(10))),
        )
    val operations =
        listOf(
            "identity/options", "identity/profile", "identity/start", "identity/finish",
            "identity/telegram", "identity/bind", "identity/remove",
            "session", "telegram", "password", "passkey/start", "passkey/finish", "setup/start", "setup/finish",
            "handoff/create", "handoff/status", "handoff/approve", "handoff/cancel", "handoff/prepare",
            "handoff/claim", "handoff/check", "handoff/start", "handoff/finish",
            "invites/accept", "devices", "devices/revoke", "logout", "logout-all", "codes", "passkey/remove", "work",
        )
    for (action in operations) {
        post("/api/auth/web/$action") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            auth.store.config.checkSource(call)
            val source = call.request.local.remoteHost
            if (action == "handoff/status" || action == "handoff/check") {
                enforceMiniAppRateLimit(call, handoffStatus.tryAuthPreValidation(source))
            } else if (action in revocations) {
                enforceMiniAppRateLimit(call, revokeSources.tryAuthPreValidation(source))
            } else {
                enforceMiniAppRateLimit(call, limits.tryAuthPreValidation(source))
            }
            val request = call.receiveBoundedJson<BrowserRequest>(Json, 65536)
            try {
                if (action == "identity/start" && request.method in setOf("PHONE", "EMAIL")) {
                    enforceMiniAppRateLimit(call, deliveries.tryAuthPreValidation(source))
                }
                val subject =
                    when (action) {
                        "identity/start" ->
                            if (request.method in setOf("EMAIL", "PHONE")) {
                                val recipient = request.destination.trim().lowercase()
                                auth.store.config.digest("delivery", request.method + recipient)
                            } else {
                                null
                            }
                        "identity/bind" -> auth.store.config.digest("bind-rate", request.attempt)
                        "password" -> "login:" + loginName(request.login)
                        "setup/start" ->
                            when (request.via) {
                                "INVITE" -> "invite:" + request.inviteCode.trim().uppercase()
                                "RECOVERY" -> "recovery:" + request.recoveryCode
                                else -> null
                            }
                        "invites/accept" -> "invite:" + request.inviteCode.trim().uppercase()
                        else -> null
                    }
                if (subject != null) enforceMiniAppRateLimit(call, subjects.tryAuthPreValidation(subject))
                auth.handle(call, action, request)
            } catch (e: WebDenied) {
                call.respond(HttpStatusCode.fromValue(e.status), mapOf("code" to e.code))
            }
        }
    }
}

internal class BrowserAccess(
    val store: BrowserStore,
    private val tokens: SessionTokenService,
    private val work: StaffWorkSessions,
    private val app: ApplicationConfig,
    private val policy: TelegramTrafficPolicy,
    invites: StaffInviteRepository,
    staff: VenueStaffRepository,
    owners: VenueOwnerAccountRepository,
    audit: AuditLogRepository,
) {
    private val revokeDevices =
        MiniAppAbuseProtection(
            MiniAppAbuseConfig(authPreSource = MiniAppRateLimitPolicy(12, Duration.ofMinutes(1))),
        )
    private val config = store.config
    private val now get() = store.now
    private val identities = AccountIdentities(store, policy)
    private val handoff = PasskeyHandoff(store, app, policy)
    private val setup = BrowserSetup(store, invites, staff, owners, audit, policy)

    suspend fun handle(
        call: ApplicationCall,
        action: String,
        request: BrowserRequest,
    ) {
        if (action.startsWith("handoff/")) {
            call.respond(handoff.handle(call, action.removePrefix("handoff/"), request))
            return
        }
        val device = config.device(call)
        val old = config.device(call, discover = true)
        when (action) {
            "identity/finish" -> {
                val result = identities.finish(request, device, old)
                if (result == null) call.respond(ok()) else signedIn(call, result)
            }
            "identity/options" -> call.respond(identities.options())
            "identity/profile" -> call.respond(identities.profile(device))
            "identity/start" -> call.respond(identities.start(request, device, old))
            "identity/telegram" -> call.respond(identities.telegram(device))
            "identity/bind" -> call.respond(identities.bind(device, request))
            "identity/remove" -> call.respond(identities.remove(device, request))
            "session" -> {
                val session =
                    store.transaction { c ->
                        val row = store.renew(c, if (call.request.headers[WEB_DEVICE] == null) old else device)
                        c.allowAccount(row.user, policy)
                        row
                    }
                if (session.trusted) call.deviceCookie(checkNotNull(call.request.cookies[COOKIE]), true)
                call.respond(describe(session))
            }
            "setup/start" -> call.respond(setup.start(request, device))
            "setup/finish" -> {
                val result = setup.finish(request, device, old)
                result.token?.let { call.deviceCookie(it, result.session.trusted) }
                call.respond(describe(result.session, result.codes))
            }
            "invites/accept" -> call.respond(setup.join(request, device))
            "work" -> {
                val user =
                    store.transaction { c ->
                        val row = c.personal(device, now)
                        c.allowAccount(row.user, policy)
                        row.user
                    }
                call.respond(
                    work.open(user, "", request.initialProof, device) ?: throw WebDenied("WORK_UNAVAILABLE", 409),
                )
            }
            "telegram" -> {
                val (user, launch) = verifiedBrowserLaunch(app, request.initData)
                val result =
                    store.transaction { c ->
                        val id =
                            c.rows(
                                "SELECT telegram_user_id FROM users WHERE telegram_subject=? FOR UPDATE",
                                user,
                            ) { it.getLong(1) }.singleOrNull() ?: reject()
                        c.allowAccount(id, policy)
                        val hash = launchHash(launch)
                        if (c.rows(
                                "SELECT 1 FROM staff_work_sessions WHERE launch_hash=?",
                                hash,
                            ) { true }.isNotEmpty()
                        ) {
                            conflict()
                        }
                        c.write("DELETE FROM browser_challenges WHERE expires_epoch<=?", now)
                        c.write(
                            "INSERT INTO browser_challenges(challenge_hash,expires_epoch,state_json) VALUES (?,?,?)",
                            hash,
                            now + 86400,
                            "{}",
                        )
                        if (c.rows("SELECT 1 FROM browser_accounts WHERE user_id=?", id) { true }.isEmpty()) {
                            c.write("INSERT INTO browser_accounts(user_id,user_handle) VALUES (?,?)", id, opaque())
                        }
                        authenticated(c, id, request, device, old)
                    }
                signedIn(call, result)
            }
            "password" -> {
                val login = loginName(request.login)
                val stored =
                    store.transaction { c ->
                        val lookup = "SELECT password_hash FROM browser_accounts WHERE login_name=?"
                        c.rows(lookup, login) { it.getString(1) }.singleOrNull()
                    }
                // Release the DB connection during PBKDF2, then lock and match the same credential.
                withContext(Dispatchers.Default) { Passwords.verify(request.password, stored) }
                val result =
                    store.transaction { c ->
                        val user = consumeTotp(c, login, stored ?: reject(), request.totp)
                        authenticated(c, user, request, device, old)
                    }
                signedIn(call, result)
            }
            "passkey/start" -> {
                val options = config.passkeys.beginAuthentication()
                val challenge =
                    store.transaction { c ->
                        val bound = if (request.confirm) c.personal(device, now).verification else ""
                        store.issueChallenge(
                            c,
                            Ceremony("LOGIN", "PASSKEY", binding = bound, state = options.stateJson),
                        )
                    }
                call.respond(optionsResponse(challenge, options))
            }
            "passkey/finish" -> {
                val ceremony = store.consume(request.challenge)
                if (ceremony.via != "LOGIN" || request.confirm != ceremony.binding.isNotEmpty()) reject()
                val result =
                    store.transaction { c ->
                        if (request.confirm && c.personal(device, now).verification != ceremony.binding) reject()
                        val user = passkey(c, request, ceremony)
                        authenticated(c, user, request, device, old)
                    }
                signedIn(call, result)
            }
            else -> {
                val result = store.transaction { c -> manage(c, device, action, request, call) }
                if (action == "logout" || action == "logout-all") call.deviceCookie("", false)
                call.respond(result)
            }
        }
    }

    private fun authenticated(
        c: Connection,
        user: Long,
        request: BrowserRequest,
        device: BrowserDevice?,
        old: BrowserDevice?,
    ): Pair<PersonalSession, String> {
        c.allowAccount(user, policy)
        return if (request.confirm) {
            store.confirm(c, device, user)
        } else {
            store.createSession(c, user, request.trusted, old)
        }
    }

    private fun consumeTotp(
        c: Connection,
        login: String,
        stored: String,
        code: String,
    ): Long {
        val sql = "SELECT * FROM browser_accounts WHERE login_name=? AND password_hash=? FOR UPDATE"
        val (id, step) =
            c.rows(sql, login, stored) {
                val user = it.getLong("user_id")
                val secret = config.decrypt(user, it.getString("totp_cipher"))
                user to Passwords.step(secret, code, now, it.getLong("last_step"))
            }.singleOrNull() ?: reject()
        c.write("UPDATE browser_accounts SET last_step=? WHERE user_id=?", step, id)
        return id
    }

    private fun passkey(
        c: Connection,
        request: BrowserRequest,
        ceremony: Ceremony,
    ): Long {
        val response = request.credential?.toString() ?: invalid()
        val id = config.passkeys.credentialId(response) ?: reject()
        val user =
            c.rows("SELECT user_id FROM browser_passkeys WHERE credential_id=?", id) {
                it.getLong(1)
            }.singleOrNull() ?: reject()
        c.rows("SELECT user_id FROM browser_accounts WHERE user_id=? FOR UPDATE", user) { it.getLong(1) }
        val key = c.passkeys(user).singleOrNull { it.id == id } ?: reject()
        val count = config.passkeys.finishAuthentication(checkNotNull(ceremony.state), response, key) ?: reject()
        c.write("UPDATE browser_passkeys SET signature_count=? WHERE credential_id=?", count, id)
        return user
    }

    private suspend fun signedIn(
        call: ApplicationCall,
        result: Pair<PersonalSession, String>,
    ) {
        val (row, token) = result
        call.deviceCookie(token, row.trusted)
        call.respond(describe(row))
    }

    private suspend fun describe(
        row: PersonalSession,
        codes: List<String> = emptyList(),
    ): JsonObject {
        val (subject, displayName, member) =
            store.transaction { c ->
                val sql =
                    "SELECT telegram_subject, first_name, last_name, guest_display_name " +
                        "FROM users WHERE telegram_user_id=?"
                val (id, name) =
                    c.rows(sql, row.user) {
                        val telegramId = it.getLong(1).takeUnless { _ -> it.wasNull() }
                        val parts = listOfNotNull(it.getString(2), it.getString(3))
                        telegramId to (accountName(listOfNotNull(it.getString(4))) ?: accountName(parts))
                    }.single()
                Triple(id, name, !row.guestOnly && c.hasVenue(row.user))
            }
        val jwt = tokens.personalToken(row.user, row.id, store.clock.instant(), Instant.ofEpochSecond(row.expiry))
        return buildJsonObject {
            put("userId", row.user)
            displayName?.let { put("displayName", it) }
            if (subject != null && !row.guestOnly) put("telegramUserId", subject)
            put("guestOnly", row.guestOnly)
            put("hasVenue", member)
            put("deviceId", row.id)
            put("trusted", row.trusted)
            put("expiresAt", row.expiry)
            put("confirmedUntil", row.verifiedUntil)
            put("token", jwt.token)
            put("tokenExpiresAt", jwt.expiresAtEpochSeconds)
            if (codes.isNotEmpty()) put("recoveryCodes", buildJsonArray { codes.forEach { add(JsonPrimitive(it)) } })
        }
    }

    private fun manage(
        c: Connection,
        device: BrowserDevice?,
        action: String,
        request: BrowserRequest,
        call: ApplicationCall,
    ): JsonObject {
        val row = c.personal(device, now, lock = true, allowGuest = action == "logout")
        if (action in revocations) {
            // Use the verified, stable device id even when reauthentication rotates its secret.
            enforceMiniAppRateLimit(call, revokeDevices.tryAuthPreValidation(row.id))
        }
        val user = row.user
        if (action == "logout") {
            c.write("DELETE FROM browser_sessions WHERE device_id=?", row.id)
            return ok()
        }
        c.allowAccount(user, policy)
        if (action == "devices") return devices(c, row)
        row.requireRecent(now)
        when (action) {
            "logout-all" -> {
                handoff.revoke(c, user)
                c.write("DELETE FROM browser_sessions WHERE user_id=?", user)
            }
            "devices/revoke" -> {
                if (row.id == request.deviceId) invalid()
                c.write("DELETE FROM browser_sessions WHERE device_id=? AND user_id=?", request.deviceId, user)
            }
            "passkey/remove" -> {
                val password =
                    c.rows("SELECT login_name FROM browser_accounts WHERE user_id=?", user) {
                        it.getString(1)
                    }.singleOrNull()
                val keys = c.passkeys(user)
                if (keys.none { it.id == request.keyId }) throw WebDenied("KEY_NOT_FOUND", 404)
                if (password == null && keys.size <= 1) throw WebDenied("LAST_METHOD", 409)
                c.write("DELETE FROM browser_passkeys WHERE credential_id=? AND user_id=?", request.keyId, user)
                c.write("DELETE FROM browser_sessions WHERE user_id=? AND device_id<>?", user, row.id)
            }
            "codes" -> {
                val exists =
                    c.rows(
                        "SELECT 1 FROM browser_accounts WHERE user_id=? AND login_name IS NOT NULL", user,
                    ) { true }.isNotEmpty() || c.passkeys(user).isNotEmpty()
                if (!exists) throw WebDenied("NO_METHOD", 409)
                val codes = store.recoveryCodes(c, user)
                return buildJsonObject {
                    put("recoveryCodes", buildJsonArray { codes.forEach { add(JsonPrimitive(it)) } })
                }
            }
            else -> invalid()
        }
        return ok()
    }

    private fun devices(
        c: Connection,
        row: PersonalSession,
    ): JsonObject {
        val items =
            c.rows(
                "SELECT * FROM browser_sessions WHERE user_id=? AND expires_epoch>? ORDER BY last_seen_epoch DESC",
                row.user,
                now,
            ) { rs ->
                buildJsonObject {
                    put("deviceId", rs.getString("device_id"))
                    put("current", rs.getString("device_id") == row.id)
                    put("createdAt", rs.getLong("created_epoch"))
                    put("lastSeen", rs.getLong("last_seen_epoch"))
                    put("expiresAt", rs.getLong("expires_epoch"))
                    put("trusted", rs.getBoolean("trusted"))
                }
            }
        val login =
            c.rows("SELECT login_name FROM browser_accounts WHERE user_id=?", row.user) {
                it.getString(1)
            }.singleOrNull()
        return buildJsonObject {
            put("devices", buildJsonArray { items.forEach { add(it) } })
            if (login != null) put("login", login)
            put("passkeyIds", buildJsonArray { c.passkeys(row.user).forEach { add(JsonPrimitive(it.id)) } })
        }
    }
}

internal fun ok(): JsonObject = buildJsonObject { put("ok", true) }

internal fun optionsResponse(
    challenge: String,
    options: PasskeyOptions,
): JsonObject =
    buildJsonObject {
        put("challenge", challenge)
        put("publicKey", Json.parseToJsonElement(options.publicKeyJson))
    }
