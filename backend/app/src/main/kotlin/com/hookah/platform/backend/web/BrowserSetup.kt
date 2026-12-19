package com.hookah.platform.backend.web

import com.hookah.platform.backend.api.ApiException
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteAcceptResult
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteCodeFormat
import com.hookah.platform.backend.miniapp.venue.staff.StaffInvitePreviewResult
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffRepository
import com.hookah.platform.backend.platform.VenueOwnerAccountRepository
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.sql.SQLException

internal class Enrollment(val session: PersonalSession, val token: String?, val codes: List<String>)

internal class BrowserSetup(
    private val store: BrowserStore,
    private val invites: StaffInviteRepository,
    private val staff: VenueStaffRepository,
    private val owners: VenueOwnerAccountRepository,
    private val audit: AuditLogRepository,
    private val policy: TelegramTrafficPolicy,
) {
    private val config = store.config
    private val now get() = store.now

    private class Target(val user: Long, val handle: String, val binding: String)

    private fun permitted(user: Long) {
        if (!policy.allowsMiniAppUser(user)) throw ForbiddenException()
    }

    private fun inviteCode(request: BrowserRequest) =
        StaffInviteCodeFormat.normalizeCode(request.inviteCode) ?: invalid()

    private fun unavailable(): Nothing = throw WebDenied("INVITE_UNAVAILABLE", 409)

    private fun recent(
        c: Connection,
        device: BrowserDevice?,
    ): PersonalSession {
        val row = c.personal(device, now, lock = true)
        permitted(row.user)
        row.requireRecent(now)
        return row
    }

    private fun recovery(
        c: Connection,
        code: String,
        lock: Boolean,
    ): Target {
        val hash = config.digest("recovery", code)
        val sql =
            "SELECT a.user_id,a.user_handle FROM browser_accounts a JOIN browser_recovery_codes r " +
                "ON a.user_id=r.user_id WHERE r.code_hash=?" + if (lock) " FOR UPDATE" else ""
        return c.rows(sql, hash) { Target(it.getLong(1), it.getString(2), hash) }.singleOrNull() ?: reject()
    }

    private suspend fun target(
        request: BrowserRequest,
        device: BrowserDevice?,
    ): Target =
        when (request.via) {
            "SESSION" ->
                store.transaction { c ->
                    val row = recent(c, device)
                    Target(row.user, row.handle, row.verification)
                }
            "INVITE" -> {
                val code = inviteCode(request)
                when (invites.previewInvite(code)) {
                    StaffInvitePreviewResult.DatabaseError -> throw DatabaseUnavailableException()
                    StaffInvitePreviewResult.InvalidOrExpired -> unavailable()
                    is StaffInvitePreviewResult.Success ->
                        Target(
                            newBrowserUserId(),
                            opaque(),
                            config.digest("invite", code),
                        )
                }
            }
            "RECOVERY" -> store.transaction { c -> recovery(c, request.recoveryCode, false) }
            else -> invalid()
        }

    suspend fun start(
        request: BrowserRequest,
        device: BrowserDevice?,
    ): JsonObject {
        val target = target(request, device)
        val user = target.user
        permitted(user)
        return when (request.method) {
            "PASSWORD" -> {
                val name = loginName(request.login)
                val password = withContext(Dispatchers.Default) { Passwords.create(request.password) }
                val secret = randomBytes(20)
                val state =
                    Ceremony(
                        request.via,
                        request.method,
                        user,
                        target.handle,
                        target.binding,
                        name,
                        password,
                        config.encrypt(user, secret),
                    )
                val challenge = store.transaction { store.issueChallenge(it, state) }
                buildJsonObject {
                    put("challenge", challenge)
                    put("otpauth", Passwords.uri(name, secret))
                }
            }
            "PASSKEY" ->
                store.transaction { c ->
                    val existing = if (request.via == "SESSION") c.passkeys(user) else emptyList()
                    val options = config.passkeys.beginRegistration(target.handle, existing)
                    val state =
                        Ceremony(
                            request.via,
                            request.method,
                            user,
                            target.handle,
                            target.binding,
                            state = options.stateJson,
                        )
                    optionsResponse(store.issueChallenge(c, state), options)
                }
            else -> invalid()
        }
    }

    private fun saveMethod(
        c: Connection,
        state: Ceremony,
        request: BrowserRequest,
    ) {
        val user = state.user
        when (state.method) {
            "PASSWORD" -> {
                val cipher = checkNotNull(state.secret)
                val step = Passwords.step(config.decrypt(user, cipher), request.totp, now)
                if (c.write(
                        "UPDATE browser_accounts SET login_name=?, password_hash=?, totp_cipher=?, last_step=? " +
                            "WHERE user_id=?",
                        state.login, state.passwordHash, cipher, step, user,
                    ) != 1
                ) {
                    conflict()
                }
            }
            "PASSKEY" -> {
                val key =
                    config.passkeys.finishRegistration(
                        checkNotNull(state.state), request.credential?.toString() ?: invalid(), state.handle,
                    ) ?: reject()
                if (c.passkeys(user).size >= 10) conflict()
                c.write(
                    """
                    INSERT INTO browser_passkeys(credential_id,user_id,public_key_cose,signature_count,
                        backup_eligible,created_epoch) VALUES (?,?,?,?,?,?)
                    """.trimIndent(),
                    key.id,
                    user,
                    key.publicKeyCose,
                    key.signatureCount,
                    key.backupEligible,
                    now,
                )
            }
            else -> invalid()
        }
    }

    suspend fun finish(
        request: BrowserRequest,
        device: BrowserDevice?,
        old: BrowserDevice?,
    ): Enrollment {
        val state = store.consume(request.challenge)
        val user = state.user
        if (state.via == "LOGIN") reject()
        permitted(user)
        return when (state.via) {
            "INVITE" -> {
                val code = inviteCode(request)
                if (config.digest("invite", code) != state.binding) reject()
                lateinit var result: Enrollment
                accept(code, user) { c ->
                    c.write("INSERT INTO users(telegram_user_id) VALUES (?)", user)
                    c.write("INSERT INTO browser_accounts(user_id,user_handle) VALUES (?,?)", user, state.handle)
                    saveMethod(c, state, request)
                    val codes = store.recoveryCodes(c, user)
                    val (session, token) = store.createSession(c, user, request.trusted, old)
                    result = Enrollment(session, token, codes)
                }
                result
            }
            "SESSION" ->
                store.transaction { c ->
                    val session = recent(c, device)
                    if (session.user != user || session.verification != state.binding) reject()
                    saveMethod(c, state, request)
                    val first = c.rows("SELECT 1 FROM browser_recovery_codes WHERE user_id=?", user) { true }.isEmpty()
                    val codes = if (first) store.recoveryCodes(c, user) else emptyList()
                    if (state.method == "PASSWORD") {
                        c.write("DELETE FROM browser_sessions WHERE user_id=? AND device_id<>?", user, session.id)
                    }
                    Enrollment(session, null, codes)
                }
            "RECOVERY" ->
                store.transaction { c ->
                    val proof = recovery(c, request.recoveryCode, true)
                    if (proof.user != user || proof.binding != state.binding) reject()
                    c.write("DELETE FROM browser_sessions WHERE user_id=?", user)
                    c.write("DELETE FROM browser_passkeys WHERE user_id=?", user)
                    c.write(
                        "UPDATE browser_accounts SET login_name=NULL,password_hash=NULL," +
                            "totp_cipher=NULL,last_step=NULL " +
                            "WHERE user_id=?",
                        user,
                    )
                    saveMethod(c, state, request)
                    val codes = store.recoveryCodes(c, user)
                    val (session, token) = store.createSession(c, user, request.trusted, old)
                    Enrollment(session, token, codes)
                }
            else -> invalid()
        }
    }

    suspend fun join(
        request: BrowserRequest,
        device: BrowserDevice?,
    ): JsonObject {
        val actor = store.transaction { c -> recent(c, device) }
        val result =
            accept(inviteCode(request), actor.user) { c ->
                if (recent(c, device).verification != actor.verification) reject()
            }
        return buildJsonObject {
            put("venueId", result.member.venueId)
            put("role", result.member.role)
        }
    }

    private suspend fun accept(
        code: String,
        user: Long,
        prepare: (Connection) -> Unit,
    ): StaffInviteAcceptResult.Success {
        var denied: RuntimeException? = null
        val result =
            invites.acceptInvite(
                code = code,
                userId = user,
                auditLogWriter = audit,
                prepareMember = { connection, venue, role, inviter ->
                    try {
                        val grant = VenueRoleMapping.fromDb(role) ?: unavailable()
                        val active =
                            "SELECT 1 FROM venues WHERE id=? AND COALESCE(status, 'DRAFT') <> 'DELETED' FOR UPDATE"
                        if (connection.rows(active, venue) { true }.isEmpty()) unavailable()
                        prepare(connection)
                        grant != VenueRole.OWNER ||
                            owners.prepareOperationalOwnerInviteInTransaction(
                                connection, venue, user, 1, inviter,
                            )
                    } catch (failure: WebDenied) {
                        denied = failure
                        false
                    } catch (failure: ApiException) {
                        denied = failure
                        false
                    } catch (failure: SQLException) {
                        if (failure.sqlState == "23505") denied = WebDenied("SETUP_CONFLICT", 409)
                        false
                    }
                },
                createMember = { connection, venue, role, inviter ->
                    staff.createMemberInTransaction(connection, venue, user, role, inviter)
                },
            )
        denied?.let { throw it }
        return when (result) {
            StaffInviteAcceptResult.InvalidOrExpired -> unavailable()
            StaffInviteAcceptResult.DatabaseError -> throw DatabaseUnavailableException()
            is StaffInviteAcceptResult.Success -> result
        }
    }
}
