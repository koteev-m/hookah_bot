package com.hookah.platform.backend.web

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.UnauthorizedException
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.header
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.sql.Connection
import java.sql.SQLException
import java.time.Clock
import java.util.UUID
import javax.sql.DataSource

internal const val CHALLENGE_SECONDS = 300L

@Serializable
internal class Ceremony(
    val via: String,
    val method: String,
    val user: Long = 0,
    val handle: String = "",
    val binding: String = "",
    val login: String? = null,
    val passwordHash: String? = null,
    val secret: String? = null,
    val state: String? = null,
)

internal class PersonalSession(
    val id: String,
    val user: Long,
    val handle: String,
    val trusted: Boolean,
    val expiry: Long,
    val verifiedUntil: Long,
    val verification: String,
    val guestOnly: Boolean = false,
) {
    fun requireRecent(now: Long) {
        if (guestOnly || now >= verifiedUntil) throw WebDenied("CONFIRM_REQUIRED", 403)
    }
}

internal fun Connection.hasVenue(user: Long): Boolean {
    val allowed =
        rows(
            """
            SELECT 1 FROM venue_members m JOIN venues v ON v.id = m.venue_id
            WHERE m.user_id = ? AND COALESCE(v.status, 'DRAFT') <> 'DELETED'
            AND m.role IN ('STAFF','OWNER','MANAGER','ADMIN') LIMIT 1
            """.trimIndent(),
            user,
        ) { true }
    return allowed.isNotEmpty()
}

internal fun Connection.requireVenueActor(user: Long) {
    if (!hasVenue(user)) throw ForbiddenException()
}

internal fun Connection.personal(
    device: BrowserDevice?,
    now: Long,
    lock: Boolean = false,
    allowGuest: Boolean = false,
): PersonalSession {
    if (device == null) throw UnauthorizedException()
    val sql =
        """
        SELECT s.*, a.user_handle FROM browser_sessions s JOIN browser_accounts a ON a.user_id=s.user_id
        WHERE token_hash=? AND expires_epoch>?
        """.trimIndent() + if (lock) " FOR UPDATE" else ""
    val row =
        rows(sql, device.hash, now) {
            PersonalSession(
                it.getString("device_id"), it.getLong("user_id"), it.getString("user_handle"),
                it.getBoolean("trusted"), it.getLong("expires_epoch"), it.getLong("verified_until"),
                it.getString("verification_id"), it.getBoolean("guest_only"),
            )
        }.singleOrNull() ?: throw UnauthorizedException()
    if (row.guestOnly && !allowGuest) throw ForbiddenException()
    if (device.id.isNotEmpty() && row.id != device.id) throw UnauthorizedException()
    return row
}

private val personalVenueRead = Regex("/api/venue/[1-9][0-9]*/(stats|staff/shifts/me)")
private val tableRead =
    Regex("/api/guest/venues/[1-9][0-9]*/(table-availability|hall/[1-9][0-9]*/plans/[a-f0-9-]{36})")
private val tableCreate = Regex("/api/guest/venues/[1-9][0-9]*/table-bookings")
private val bookingAction = Regex("/api/guest/booking/(create|update|confirm|cancel)")
private val bookingThreadOpen = Regex("/api/guest/support/booking-threads/[1-9][0-9]*")
private val bookingThreadRead = Regex("/api/guest/support/threads/[1-9][0-9]*")
private val bookingThreadReply = Regex("/api/guest/support/threads/[1-9][0-9]*/messages")

// Authorize the route only. Booking ownership and the booking-only thread type are checked by the handlers.
private fun ApplicationCall.personalBookingRequest(path: String): Boolean =
    when (request.httpMethod) {
        HttpMethod.Get ->
            path == "/api/guest/bookings" || path == "/api/guest/bookings/archive" ||
                path == "/api/guest/booking" || path == "/api/guest/support/booking-threads" ||
                tableRead.matches(path) || bookingThreadRead.matches(path)
        HttpMethod.Post ->
            bookingAction.matches(path) || tableCreate.matches(path) ||
                bookingThreadOpen.matches(path) || bookingThreadReply.matches(path)
        else -> false
    }

internal class BrowserStore(
    private val dataSource: DataSource?,
    val config: BrowserConfig,
    val clock: Clock,
    val providers: IdentityProviders = IdentityProviders.none(),
    val botName: String? = null,
    val reservedOwner: Long? = null,
) {
    val now get() = clock.instant().epochSecond

    suspend fun <T> transaction(operation: (Connection) -> T): T =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            try {
                ds.connection.use { c ->
                    c.autoCommit = false
                    try {
                        operation(c).also { c.commit() }
                    } catch (failure: Throwable) {
                        c.rollback()
                        throw failure
                    }
                }
            } catch (e: SQLException) {
                if (e.sqlState == "23505") conflict()
                throw DatabaseUnavailableException()
            }
        }

    suspend fun authorizePersonalRequest(
        call: ApplicationCall,
        id: String,
        actor: Long,
        verifyActor: (Long) -> Unit,
    ) {
        val path = call.request.path()
        val booking = call.personalBookingRequest(path)
        val venueRead =
            call.request.httpMethod == HttpMethod.Get &&
                (path == "/api/venue/me" || personalVenueRead.matches(path))
        if (!booking && !venueRead) throw ForbiddenException()
        val device = config.device(call)
        transaction { c ->
            val session = c.personal(device, now)
            if (session.id != id || session.user != actor) throw UnauthorizedException()
            // Match the account's current admission subject without changing the domain owner.
            verifyActor(if (booking) c.subject(actor) ?: actor else actor)
            if (venueRead) c.requireVenueActor(actor)
        }
        if (booking && call.request.httpMethod == HttpMethod.Post) {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
        }
    }

    fun issueChallenge(
        c: Connection,
        ceremony: Ceremony,
    ): String {
        val challenge = opaque()
        c.write("DELETE FROM browser_challenges WHERE expires_epoch <= ?", now)
        c.write(
            "INSERT INTO browser_challenges (challenge_hash,expires_epoch,state_json) VALUES (?,?,?)",
            config.digest("challenge", challenge),
            now + CHALLENGE_SECONDS,
            Json.encodeToString(Ceremony.serializer(), ceremony),
        )
        return challenge
    }

    // Consume even on an invalid signature or OTP. No credential or role is granted in this transaction.
    suspend fun consume(challenge: String): Ceremony =
        transaction { c ->
            val key = config.digest("challenge", challenge)
            val state =
                c.rows(
                    "SELECT state_json FROM browser_challenges WHERE challenge_hash=? AND expires_epoch>? FOR UPDATE",
                    key, now,
                ) { it.getString(1) }.singleOrNull() ?: throw WebDenied("CHALLENGE_EXPIRED", 409)
            if (c.write("DELETE FROM browser_challenges WHERE challenge_hash=?", key) != 1) reject()
            Json.decodeFromString(Ceremony.serializer(), state)
        }

    fun createSession(
        c: Connection,
        user: Long,
        trusted: Boolean,
        old: BrowserDevice?,
        guestOnly: Boolean = false,
    ): Pair<PersonalSession, String> {
        val token = opaque()
        val current = now
        val id = UUID.randomUUID().toString()
        c.write("DELETE FROM browser_sessions WHERE expires_epoch<=?", current)
        if (old != null) c.write("DELETE FROM browser_sessions WHERE token_hash=?", old.hash)
        c.write(
            """
            INSERT INTO browser_sessions(device_id,user_id,token_hash,trusted,created_epoch,last_seen_epoch,
                expires_epoch,verified_until,verification_id,guest_only) VALUES (?,?,?,?,?,?,?,?,?,?)
            """.trimIndent(),
            id, user, config.digest("device", token), trusted, current, current,
            current + if (trusted) TRUST_SECONDS else 86400L,
            if (guestOnly) 0L else current + CHALLENGE_SECONDS, UUID.randomUUID().toString(), guestOnly,
        )
        return c.personal(BrowserDevice(id, config.digest("device", token)), current, allowGuest = true) to token
    }

    fun confirm(
        c: Connection,
        device: BrowserDevice?,
        user: Long,
    ): Pair<PersonalSession, String> {
        val session = c.personal(device, now, lock = true)
        if (session.user != user) reject()
        val token = opaque()
        val hash = config.digest("device", token)
        c.write(
            "UPDATE browser_sessions SET token_hash=?, verified_until=?, verification_id=? WHERE device_id=?",
            hash,
            now + CHALLENGE_SECONDS,
            UUID.randomUUID().toString(),
            session.id,
        )
        return c.personal(BrowserDevice(session.id, hash), now) to token
    }

    fun renew(
        c: Connection,
        device: BrowserDevice?,
    ): PersonalSession {
        val session = c.personal(device, now, lock = true, allowGuest = true)
        val current = now
        c.write(
            "UPDATE browser_sessions SET last_seen_epoch=?, expires_epoch=? WHERE device_id=?",
            current,
            if (session.trusted) current + TRUST_SECONDS else session.expiry,
            session.id,
        )
        return c.personal(device, current, allowGuest = true)
    }

    fun recoveryCodes(
        c: Connection,
        user: Long,
    ): List<String> {
        c.write("DELETE FROM browser_recovery_codes WHERE user_id=?", user)
        return List(10) {
            val raw = opaque(18)
            c.write(
                "INSERT INTO browser_recovery_codes(code_hash,user_id) VALUES (?,?)",
                config.digest("recovery", raw),
                user,
            )
            raw
        }
    }
}

internal fun Connection.passkeys(user: Long): List<PasskeyCredential> =
    rows(
        "SELECT k.*, a.user_handle FROM browser_passkeys k JOIN browser_accounts a ON a.user_id=k.user_id " +
            "WHERE k.user_id=? ORDER BY created_epoch, credential_id",
        user,
    ) {
        PasskeyCredential(
            it.getString("credential_id"),
            it.getString("user_handle"),
            it.getString("public_key_cose"),
            it.getLong("signature_count"),
            it.getBoolean("backup_eligible"),
        )
    }
