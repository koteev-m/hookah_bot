package com.hookah.platform.backend.miniapp.venue.orders

import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.guest.db.SHARE_ACTION
import com.hookah.platform.backend.miniapp.guest.db.SplitBillTabRequest
import com.hookah.platform.backend.miniapp.guest.db.createSplitBillTab
import com.hookah.platform.backend.miniapp.guest.db.pendingQrWork
import com.hookah.platform.backend.miniapp.guest.db.splitBillWritableProjection
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.seating.SeatingRepository
import com.hookah.platform.backend.miniapp.venue.seating.authorizeSeating
import com.hookah.platform.backend.miniapp.venue.seating.lockSeatingContext
import com.hookah.platform.backend.miniapp.venue.seating.lockSeatingVenue
import com.hookah.platform.backend.miniapp.venue.seating.rows
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.sql.Connection

@Serializable
private data class AnonymousTabRequest(val requestId: String, val label: String? = null)

@Serializable
private data class VenueVisitTab(
    val tabId: Long,
    val type: String,
    val label: String,
    val status: String,
    val canAddItems: Boolean,
    val transferredToShared: Boolean = false,
    val sharedWithoutItems: Boolean = false,
)

@Serializable
private data class VenueVisitTabs(val tabs: List<VenueVisitTab>)

internal fun Route.venueVisitTabsRoutes(
    seating: SeatingRepository,
    audit: AuditLogRepository,
) {
    get("/visits/{visitId}/tabs") {
        val venueId = call.requireVenueId()
        val actor = call.requireUserId()
        val visitId = call.parameters["visitId"]?.toLongOrNull() ?: throw NotFoundException()
        val tabs =
            seating.transaction { connection ->
                authorizeSeating(connection, venueId, actor)
                val sessionId = connection.activeSeatingSession(venueId, visitId)
                connection.staffTabs(venueId, sessionId)
            }
        call.respond(VenueVisitTabs(tabs))
    }
    get("/table-sessions/{sessionId}/tabs") {
        val venueId = call.requireVenueId()
        val actor = call.requireUserId()
        val sessionId = call.parameters["sessionId"]?.toLongOrNull() ?: throw NotFoundException()
        val tabs =
            seating.transaction { connection ->
                authorizeSeating(connection, venueId, actor)
                connection.rows(
                    """
                    SELECT s.id FROM table_sessions s JOIN venues v ON v.id=s.venue_id
                    WHERE s.venue_id=? AND s.id=? AND s.status='ACTIVE' AND s.ended_at IS NULL
                      AND v.status<>'DELETED' AND (s.expires_at>CURRENT_TIMESTAMP OR ($pendingQrWork))
                      AND NOT EXISTS (SELECT 1 FROM table_seatings x WHERE x.table_session_id=s.id)
                    """.trimIndent(),
                    venueId,
                    sessionId,
                ) { it.getLong(1) }.singleOrNull() ?: throw NotFoundException()
                connection.staffTabs(venueId, sessionId)
            }
        call.respond(VenueVisitTabs(tabs))
    }
    post("/visits/{visitId}/tabs") {
        val venueId = call.requireVenueId()
        val actor = call.requireUserId()
        val visitId = call.parameters["visitId"]?.toLongOrNull() ?: throw NotFoundException()
        val body = call.receive<AnonymousTabRequest>()
        val request = SplitBillTabRequest.parse(body.requestId, body.label)
        val account =
            seating.transaction { connection ->
                lockSeatingVenue(connection, venueId)
                authorizeSeating(connection, venueId, actor)
                val sessionId = connection.activeSeatingSession(venueId, visitId)
                lockSeatingContext(connection, sessionId)
                connection.createStaffTab(venueId, sessionId, actor, visitId, request, audit)
            }
        call.respond(
            VenueVisitTab(account.id, account.type, checkNotNull(account.label), account.status, account.canAddItems),
        )
    }
}

internal fun Connection.createStaffTab(
    venue: Long,
    session: Long,
    actor: Long,
    visit: Long,
    request: SplitBillTabRequest,
    audit: AuditLogRepository,
) = createSplitBillTab(venue, session, actor, 0L, "ANONYMOUS", request) { tabId ->
    audit.appendJson(
        this,
        actor,
        "ANONYMOUS_TAB_CREATED",
        "tab",
        tabId,
        buildJsonObject {
            put("venueId", venue)
            put("visitId", visit)
        },
    )
}

internal fun Connection.activeSeatingSession(
    venueId: Long,
    visitId: Long,
): Long =
    rows(
        """
        SELECT s.table_session_id FROM visits v
        JOIN table_seatings s ON s.venue_id=v.venue_id AND s.visit_id=v.id
        JOIN table_sessions ts ON ts.id=s.table_session_id AND ts.venue_id=s.venue_id AND ts.table_id=s.table_id
        JOIN venues venue ON venue.id=v.venue_id
        WHERE v.venue_id=? AND v.id=? AND v.operational_ended_at IS NULL
          AND venue.status<>'DELETED' AND s.released_at IS NULL AND ts.status='ACTIVE' AND ts.ended_at IS NULL
          AND ts.expires_at > CURRENT_TIMESTAMP
        """.trimIndent(),
        venueId,
        visitId,
    ) { it.getLong(1) }.singleOrNull() ?: throw NotFoundException()

private fun Connection.staffTabs(
    venueId: Long,
    sessionId: Long,
): List<VenueVisitTab> {
    val ordinal = mutableMapOf<String, Int>()
    return rows(
        """
        SELECT id, type, status, split_bill_label, $splitBillWritableProjection,
            (SELECT a.payload_json FROM audit_log a WHERE a.entity_type='tab' AND a.entity_id=t.id
                AND t.type='PERSONAL' AND t.status='CLOSED'
                AND a.actor_user_id=t.owner_user_id AND a.action=? LIMIT 1) AS share_receipt
        FROM tab t
        WHERE venue_id=? AND table_session_id=?
          AND (type<>'PERSONAL' OR owner_user_id IS NOT NULL)
        ORDER BY id
        """.trimIndent(),
        SHARE_ACTION,
        venueId,
        sessionId,
    ) {
        val hadItems =
            it.getString("share_receipt")?.let { receipt ->
                Json.parseToJsonElement(receipt).jsonObject["hadItems"]?.jsonPrimitive?.content != "false"
            }
        val type = it.getString("type")
        val number = (ordinal[type] ?: 0) + 1
        ordinal[type] = number
        val base =
            when (type) {
                "ANONYMOUS" -> "Гость"
                "SHARED" -> "Общий счёт"
                else -> "Личный счёт"
            }
        VenueVisitTab(
            it.getLong("id"),
            type,
            it.getString("split_bill_label") ?: "$base $number",
            it.getString("status"),
            it.getString("status") == "ACTIVE" && it.getBoolean("split_bill_writable"),
            transferredToShared = hadItems == true,
            sharedWithoutItems = hadItems == false,
        )
    }
}
