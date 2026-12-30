package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.api.SubscriptionBlockedException
import com.hookah.platform.backend.api.UnauthorizedException
import com.hookah.platform.backend.api.VisitGenerationChangedException
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.miniapp.TABLE_HEADER
import com.hookah.platform.backend.miniapp.guest.api.TableResolveResponse
import com.hookah.platform.backend.miniapp.guest.db.GuestOrderTransactionCoordinator
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.guest.db.TableSessionRepository
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.security.receiveBoundedJson
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.seating.authorizeSeating
import com.hookah.platform.backend.miniapp.venue.seating.conflict
import com.hookah.platform.backend.miniapp.venue.seating.lockSeatingVenue
import com.hookah.platform.backend.miniapp.venue.seating.longOrNull
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.TableContext
import com.hookah.platform.backend.web.GuestVisitAdapter
import com.hookah.platform.backend.web.LockedParticipant
import com.hookah.platform.backend.web.newBrowserUserId
import com.hookah.platform.backend.web.opaque
import io.ktor.http.HttpMethod
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import io.ktor.util.AttributeKey
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import java.security.SecureRandom
import java.sql.Connection
import java.time.Instant
import java.util.HexFormat

private const val CODE_SECONDS = 300L
private val digits = SecureRandom()
private val granted = AttributeKey<BrowserGrant>("confirmed-browser-visit")
private val reads = setOf("tabs", "staff-call/status", "order/active", "order-changes")
private val commands =
    setOf(
        "order/preview", "order/add-batch", "order/bill-request", "staff-call", "table/session/end",
        "tabs/personal", "tabs/shared", "tabs/share-preview", "tabs/share", "tabs/transfer-preview",
        "tabs/join-transfer", "tabs/transfer-requests", "tabs/transfer-decision", "tabs/join-target", "tabs/join",
    )
private val invite = Regex("tabs/[1-9][0-9]*/invite")

private fun digest(value: String): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))

private fun expired(): Nothing =
    conflict(
        "Проверьте код и текущую посадку. Если код истёк, попросите гостя получить новый.",
    )

private data class Seat(val table: TableContext, val session: Long, val seating: Long, val movement: Long)

@Serializable
private data class Challenge(val key: String, val code: String, val seconds: Long)

@Serializable
private data class Reconnect(val pointer: String? = null, val code: String? = null)

@Serializable
private data class Approval(val tableId: Long, val sessionId: Long, val code: String)

@Serializable
private data class Access(val actor: Long, val token: String, val table: TableResolveResponse, val submitted: Boolean?)

// A command can wait for the body or a database connection while a party moves away and back.
// Check the original permission under the domain transaction's physical session lock.
internal data class BrowserGrant(
    val actor: Long,
    val session: Long,
    val token: String,
    val movement: Long,
    val version: Long,
) {
    fun verify(connection: Connection) {
        val live =
            connection.rows(
                "SELECT 1 FROM table_browser_visits b JOIN table_seatings s ON s.id=b.seating_id " +
                    "JOIN table_tokens t ON t.table_id=s.table_id AND t.token=b.table_token AND t.is_active=TRUE " +
                    "WHERE b.actor_id=? AND b.table_session_id=? AND b.table_token=? AND b.movement_id=? " +
                    "AND b.access_version=? AND b.next_token IS NULL AND s.released_at IS NULL " +
                    "AND s.table_session_id=b.table_session_id AND NOT EXISTS " +
                    "(SELECT 1 FROM table_seating_moves m WHERE m.seating_id=b.seating_id AND m.id>b.movement_id)",
                actor,
                session,
                token,
                movement,
                version,
            ) { true }.singleOrNull()
        if (live != true) throw VisitGenerationChangedException()
    }
}

internal fun ApplicationCall.verifyBrowserGrant(connection: Connection) {
    attributes.getOrNull(granted)?.verify(connection)
}

internal fun ApplicationCall.browserSeatToken(): String? = attributes.getOrNull(granted)?.token

internal fun ApplicationCall.checkBrowserSeat(
    session: Long?,
    token: String? = null,
) {
    val scope = attributes.getOrNull(granted) ?: return
    if (scope.session != session || token != null && scope.token != token) throw ForbiddenException()
}

internal class BrowserTableVisits(
    private val transactions: GuestOrderTransactionCoordinator,
    private val sessions: TableSessionRepository,
    private val tabs: GuestTabsRepository,
    private val subscriptions: SubscriptionRepository,
    private val tokens: SessionTokenService,
) {
    private fun seat(
        c: Connection,
        venue: Long,
        tableId: Long,
        token: String,
    ): Seat {
        val table = transactions.lockPublishedTable(c, token, venue, tableId)
        if (subscriptions.getSubscriptionStatus(c, venue, forUpdate = true).isBlockedForGuest()) {
            throw SubscriptionBlockedException()
        }
        val session = sessions.findActiveSessionForUpdate(c, venue, tableId, Instant.now()) ?: expired()
        val seating =
            c.rows(
                "SELECT id FROM table_seatings WHERE venue_id=? AND table_id=? AND table_session_id=? " +
                    "AND released_at IS NULL FOR UPDATE",
                venue, tableId, session,
            ) { it.getLong(1) }.singleOrNull() ?: expired()
        val movement =
            c.rows("SELECT COALESCE(MAX(id),0) FROM table_seating_moves WHERE seating_id=?", seating) {
                it.getLong(1)
            }.single()
        return Seat(table, session, seating, movement)
    }

    private fun nextCode(
        c: Connection,
        session: Long,
    ): String {
        val used =
            c.rows("SELECT code_digest FROM table_browser_visits WHERE table_session_id=?", session) {
                it.getString(1)
            }
        return generateSequence { digits.nextInt(1_000_000).toString().padStart(6, '0') }
            .take(32).firstOrNull { digest(it) !in used } ?: expired()
    }

    private suspend fun begin(table: TableContext): Challenge =
        transactions.execute { c ->
            val seat = seat(c, table.venueId, table.tableId, table.tableToken)
            val now = Instant.now().epochSecond
            c.write(
                "DELETE FROM table_browser_visits WHERE actor_id IS NULL AND requested_epoch<=?",
                now - CODE_SECONDS,
            )
            val waiting =
                c.rows(
                    "SELECT COUNT(*) FROM table_browser_visits WHERE table_session_id=? AND actor_id IS NULL",
                    seat.session,
                ) { it.getInt(1) }.single()
            if (waiting >= 32) expired()
            val key = opaque()
            val code = nextCode(c, seat.session)
            c.write(
                "INSERT INTO table_browser_visits(key_digest,code_digest,table_token,table_session_id,seating_id," +
                    "movement_id,requested_epoch) VALUES (?,?,?,?,?,?,?)",
                digest(key),
                digest(code),
                table.tableToken,
                seat.session,
                seat.seating,
                seat.movement,
                now,
            )
            Challenge(key, code, CODE_SECONDS)
        }

    private suspend fun approve(
        venue: Long,
        staff: Long,
        request: Approval,
    ) {
        transactions.execute { c ->
            lockSeatingVenue(c, venue)
            authorizeSeating(c, venue, staff)
            val hash = digest(request.code)
            val token =
                c.rows(
                    "SELECT COALESCE(b.next_token,b.table_token) FROM table_browser_visits b " +
                        "JOIN table_seatings s ON s.id=b.seating_id " +
                        "WHERE s.venue_id=? AND s.table_id=? AND b.table_session_id=? AND b.code_digest=?",
                    venue, request.tableId, request.sessionId, hash,
                ) { it.getString(1) }.singleOrNull() ?: expired()
            val seat = seat(c, venue, request.tableId, token)
            if (seat.session != request.sessionId) expired()
            val now = Instant.now().epochSecond
            val pending =
                c.rows(
                    "SELECT actor_id,next_token FROM table_browser_visits WHERE table_session_id=? AND seating_id=? " +
                        "AND code_digest=? AND movement_id=? AND requested_epoch>? FOR UPDATE",
                    seat.session, seat.seating, hash, seat.movement, now - CODE_SECONDS,
                ) { it.longOrNull("actor_id") to it.getString("next_token") }.singleOrNull() ?: expired()
            if (pending.first != null) {
                val actor = checkNotNull(pending.first)
                checkMembership(c, seat, actor)
                if (pending.second != null) {
                    check(
                        c.write(
                            "UPDATE table_browser_visits SET table_token=next_token,next_token=NULL,approved_by=?," +
                                "approved_epoch=?,access_version=access_version+1 WHERE actor_id=? AND next_token=?",
                            staff, now, actor, token,
                        ) == 1,
                    )
                }
                return@execute
            }
            // INSERT, never upsert. A collision must never grant access to an existing identity.
            val actor = newBrowserUserId()
            c.write("INSERT INTO users(telegram_user_id) VALUES (?)", actor)
            tabs.ensurePersonalTab(c, venue, seat.session, actor)
            check(
                c.write(
                    "UPDATE table_browser_visits SET actor_id=?,approved_by=?,approved_epoch=? " +
                        "WHERE table_session_id=? AND code_digest=? AND actor_id IS NULL",
                    actor, staff, now, seat.session, hash,
                ) == 1,
            )
        }
    }

    // The physical seating can move, or the operator may replace its sticker. The original
    // participant needs a fresh staff approval before using the new pointer. Never use a QR to
    // look up another browser's account. A different company always has a different seating.
    private suspend fun reconnect(
        key: String,
        issue: Boolean,
    ): Reconnect =
        transactions.execute { c ->
            val hash = digest(key)
            val link =
                c.rows(
                    "SELECT s.venue_id,s.table_id,t.token,b.actor_id FROM table_browser_visits b " +
                        "JOIN table_seatings s ON s.id=b.seating_id AND s.table_session_id=b.table_session_id " +
                        "JOIN table_tokens t ON t.table_id=s.table_id AND t.is_active=TRUE " +
                        "WHERE b.key_digest=? AND b.actor_id IS NOT NULL AND s.released_at IS NULL",
                    hash,
                ) { Location(it.getLong(1), it.getLong(2), it.getString(3), it.getLong(4)) }.singleOrNull() ?: expired()
            val current = seat(c, link.venue, link.table, link.token)
            val actor = link.actor
            checkMembership(c, current, actor)
            val original =
                c.rows(
                    "SELECT table_token,movement_id,next_token FROM table_browser_visits " +
                        "WHERE key_digest=? AND actor_id=? " +
                        "AND seating_id=? AND table_session_id=? FOR UPDATE",
                    hash, actor, current.seating, current.session,
                ) { it.getString(1) == link.token && it.getLong(2) == current.movement && it.getString(3) == null }
                    .singleOrNull() ?: expired()
            if (original) return@execute Reconnect(pointer = link.token)
            if (!issue) return@execute Reconnect()
            val code = nextCode(c, current.session)
            c.write(
                "UPDATE table_browser_visits SET " +
                    "next_token=?,movement_id=?,code_digest=?,requested_epoch=? WHERE key_digest=?",
                link.token,
                current.movement,
                digest(code),
                Instant.now().epochSecond,
                hash,
            )
            Reconnect(code = code)
        }

    private data class Location(val venue: Long, val table: Long, val token: String, val actor: Long)

    // Only the accepted device can attach its own participant. Keep order authors, bills and perks immutable.
    fun adapter(key: String): GuestVisitAdapter =
        object : GuestVisitAdapter {
            override fun lockCurrent(connection: Connection): LockedParticipant? {
                val link =
                    connection.rows(
                        "SELECT s.venue_id,s.table_id,b.table_token,s.id FROM table_browser_visits b " +
                            "JOIN table_seatings s ON s.id=b.seating_id WHERE b.key_digest=? " +
                            "AND b.actor_id IS NOT NULL " +
                            "AND s.released_at IS NULL",
                        digest(key),
                    ) {
                        Row(it.getLong(1), it.getLong(2), it.getString(3), it.getLong(4))
                    }.singleOrNull() ?: return null
                val current =
                    try {
                        seat(connection, link.venue, link.table, link.token)
                    } catch (_: NotFoundException) {
                        return null
                    } catch (_: SeatingConflictException) {
                        return null
                    }
                if (current.seating != link.seating) return null
                val participant =
                    connection.rows(
                        "SELECT s.visit_id,b.actor_id,b.owner_id FROM table_browser_visits b " +
                            "JOIN table_seatings s ON s.id=b.seating_id JOIN visits v ON v.id=s.visit_id " +
                            "WHERE b.key_digest=? AND b.seating_id=? AND b.table_session_id=? " +
                            "AND b.movement_id=? AND b.next_token IS NULL AND b.table_token=? " +
                            "AND v.venue_id=s.venue_id AND v.table_session_id=b.table_session_id " +
                            "AND v.operational_ended_at IS NULL AND s.released_at IS NULL FOR UPDATE",
                        digest(key), current.seating, current.session, current.movement, link.token,
                    ) {
                        LockedParticipant(
                            link.venue, it.getLong(1), it.getLong(2), it.longOrNull("owner_id")?.let(::UserId),
                        )
                    }.singleOrNull() ?: return null
                if (sessions.hasUserExit(connection, participant.participantId, current.session) ||
                    !sessions.hasActiveUserTabMembership(
                        connection, participant.participantId, link.venue, current.session,
                    )
                ) {
                    return null
                }
                return participant
            }

            override fun attach(
                connection: Connection,
                participant: LockedParticipant,
                owner: UserId,
            ): Boolean =
                connection.write(
                    "UPDATE table_browser_visits SET owner_id=? WHERE key_digest=? AND actor_id=? AND owner_id IS NULL",
                    owner.value, digest(key), participant.participantId,
                ) == 1
        }

    private fun checkMembership(
        c: Connection,
        seat: Seat,
        actor: Long,
    ) {
        if (sessions.hasUserExit(c, actor, seat.session) ||
            !sessions.hasActiveUserTabMembership(c, actor, seat.table.venueId, seat.session)
        ) {
            throw UnauthorizedException()
        }
    }

    private suspend fun check(
        table: TableContext,
        key: String,
        checkout: String?,
    ): Access? =
        transactions.execute { c ->
            val seat = seat(c, table.venueId, table.tableId, table.tableToken)
            val row =
                c.rows(
                    "SELECT actor_id,requested_epoch,access_version FROM table_browser_visits WHERE key_digest=? " +
                        "AND table_session_id=? AND table_token=? AND seating_id=? AND " +
                        "movement_id=? AND next_token IS NULL",
                    digest(key), seat.session, table.tableToken, seat.seating, seat.movement,
                ) {
                    Triple(it.longOrNull("actor_id"), it.getLong("requested_epoch"), it.getLong("access_version"))
                }.singleOrNull() ?: expired()
            val actor = row.first
            if (actor == null) {
                if (Instant.now().epochSecond >= row.second + CODE_SECONDS) expired()
                return@execute null
            }
            checkMembership(c, seat, actor)
            Access(
                actor,
                tokens.visitToken(actor, seat.session, row.third).token,
                TableResolveResponse(
                    venueId = table.venueId, venueName = table.venueName, tableId = table.tableId,
                    tableNumber = table.tableNumber.toString(), tableSessionId = seat.session,
                    tableSessionStatus = "ACTIVE", tableSessionActive = true, tableSessionInactiveReason = null,
                    venueStatus = "PUBLISHED", available = true, unavailableReason = null,
                    visitGeneration = sessions.visitGeneration(c, actor, seat.session).toString(),
                ),
                // The original pointer cannot write after a move. Reconcile only this actor's
                // operation while holding the same seating and session locks as checkout.
                checkout?.let {
                    c.rows(
                        "SELECT batch_id FROM guest_batch_idempotency WHERE venue_id=? AND table_session_id=? " +
                            "AND user_id=? AND idempotency_key=?",
                        table.venueId, seat.session, actor, it,
                    ) { row -> row.longOrNull("batch_id") != null }.singleOrNull() ?: false
                },
            )
        }

    suspend fun authorize(
        call: ApplicationCall,
        actor: Long,
        binding: String,
    ) {
        val session = binding.substringBefore('.').toLongOrNull() ?: throw UnauthorizedException()
        val version = binding.substringAfter('.', "").toLongOrNull() ?: throw UnauthorizedException()
        val path = call.request.path()
        val action = path.removePrefix("/api/guest/")
        val read = call.request.httpMethod == HttpMethod.Get
        if (path == action ||
            !(
                read && action in reads ||
                    call.request.httpMethod == HttpMethod.Post && (action in commands || invite.matches(action))
            )
        ) {
            throw ForbiddenException()
        }
        val active =
            transactions.execute { c ->
                val (venue, table, token, seating) =
                    c.rows(
                        "SELECT s.venue_id,s.table_id,b.table_token,s.id FROM table_browser_visits b " +
                            "JOIN table_seatings s ON s.id=b.seating_id " +
                            "WHERE b.actor_id=? AND b.table_session_id=? AND " +
                            "b.access_version=? AND s.released_at IS NULL",
                        actor, session, version,
                    ) { Row(it.getLong(1), it.getLong(2), it.getString(3), it.getLong(4)) }.singleOrNull()
                        ?: throw UnauthorizedException()
                val seat = seat(c, venue, table, token)
                if (session != seat.session || seating != seat.seating) throw UnauthorizedException()
                val valid =
                    c.rows(
                        "SELECT 1 FROM table_browser_visits WHERE actor_id=? AND movement_id=? AND access_version=? " +
                            "AND table_token=? AND next_token IS NULL",
                        actor,
                        seat.movement,
                        version,
                        token,
                    ) { true }.singleOrNull()
                if (valid != true) throw UnauthorizedException()
                if (action != "table/session/end") checkMembership(c, seat, actor)
                seat
            }
        call.attributes.put(granted, BrowserGrant(actor, session, active.table.tableToken, active.movement, version))
        if (read) {
            val query = call.request.queryParameters
            if (action == "tabs") {
                call.checkBrowserSeat(query["table_session_id"]?.toLongOrNull())
            } else {
                val token = call.request.headers[TABLE_HEADER] ?: query["tableToken"]
                call.checkBrowserSeat(query["tableSessionId"]?.toLongOrNull(), token ?: "")
            }
        }
        call.response.header("Cache-Control", "private, no-store")
    }

    private data class Row(val venue: Long, val table: Long, val token: String, val seating: Long)

    fun installPublic(
        route: Route,
        resolve: suspend (String) -> TableContext?,
        maintenance: Boolean,
    ) {
        val starts = MiniAppAbuseProtection()
        val checks = MiniAppAbuseProtection()

        suspend fun ApplicationCall.table(): TableContext {
            response.header("Cache-Control", "private, no-store")
            if (maintenance || !request.queryParameters.isEmpty()) throw NotFoundException()
            val pointer = request.headers.getAll("X-Table-Token")?.singleOrNull() ?: throw NotFoundException()
            return resolve(pointer) ?: throw NotFoundException()
        }
        route.post("/api/public/table/visit") {
            enforceMiniAppRateLimit(call, starts.tryAuthPreValidation(call.request.local.remoteHost))
            call.respond(begin(call.table()))
        }
        for (step in listOf("locate", "reconnect")) {
            route.post("/api/public/table/visit/$step") {
                call.response.header("Cache-Control", "private, no-store")
                if (maintenance || !call.request.queryParameters.isEmpty()) throw NotFoundException()
                enforceMiniAppRateLimit(call, starts.tryAuthPreValidation(call.request.local.remoteHost))
                val key =
                    call.request.headers.getAll("X-Visit-Key")?.singleOrNull()?.takeIf { it.length == 43 }
                        ?: throw UnauthorizedException()
                call.respond(reconnect(key, step == "reconnect"))
            }
        }
        route.post("/api/public/table/visit/check") {
            enforceMiniAppRateLimit(call, checks.tryAuthPreValidation(call.request.local.remoteHost))
            val key =
                call.request.headers.getAll("X-Visit-Key")?.singleOrNull()?.takeIf { it.length == 43 }
                    ?: throw UnauthorizedException()
            val checkout = call.request.headers.getAll("X-Visit-Checkout")?.singleOrNull()
            if (checkout != null && checkout.length !in 1..128) throw NotFoundException()
            val access = check(call.table(), key, checkout)
            if (access == null) call.respond(mapOf("pending" to true)) else call.respond(access)
        }
    }

    fun installStaff(route: Route) {
        val approvals = MiniAppAbuseProtection()
        route.post("/venue/{venueId}/hall/browser-guest") {
            call.response.header("Cache-Control", "private, no-store")
            val user = call.requireUserId()
            val request = call.receiveBoundedJson<Approval>(Json, 512)
            if (!request.code.matches(Regex("[0-9]{6}"))) expired()
            enforceMiniAppRateLimit(call, approvals.tryInviteAccept(user, request.code))
            approve(call.requireVenueId(), user, request)
            call.respond(mapOf("confirmed" to true))
        }
    }
}
