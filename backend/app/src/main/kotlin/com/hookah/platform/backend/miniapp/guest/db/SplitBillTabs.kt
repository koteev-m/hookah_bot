package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.AccountingConflictException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import java.sql.Connection

// The enclosing tab projection uses alias t. Historic orders cannot freeze their successor.
internal val splitBillWritableProjection =
    """
    NOT EXISTS (
        SELECT 1 FROM order_tab_settlement_locks s JOIN orders o ON o.id=s.order_id
        WHERE s.tab_id=t.id AND o.venue_id=t.venue_id AND o.table_session_id=t.table_session_id
          AND o.status='ACTIVE'
    ) AS split_bill_writable
    """.trimIndent()

internal data class SplitBillTabRequest(val id: String, val label: String?) {
    companion object {
        private val requestId = Regex("[A-Za-z0-9-]{16,80}")

        fun parse(
            id: String,
            label: String?,
        ): SplitBillTabRequest {
            if (!id.matches(requestId)) throw InvalidInputException("Недопустимый ключ операции.")
            val normalized = label?.trim()
            if (normalized != null && (normalized.length !in 1..60 || normalized.any { it.isISOControl() })) {
                throw InvalidInputException("Введите название счёта от 1 до 60 символов.")
            }
            return SplitBillTabRequest(id, normalized)
        }
    }
}

internal fun Connection.requireSeatedBillSession(
    venueId: Long,
    sessionId: Long,
) {
    val seated =
        rows(
            """
            SELECT v.id FROM table_seatings s
            JOIN visits v ON v.id=s.visit_id AND v.venue_id=s.venue_id
            JOIN table_sessions ts ON ts.id=s.table_session_id AND ts.venue_id=s.venue_id AND ts.table_id=s.table_id
            WHERE s.venue_id=? AND s.table_session_id=? AND s.released_at IS NULL
              AND v.operational_ended_at IS NULL AND ts.status='ACTIVE' AND ts.ended_at IS NULL
              AND ts.expires_at > CURRENT_TIMESTAMP
            """.trimIndent(),
            venueId,
            sessionId,
        ) { it.getLong(1) }.singleOrNull()
    if (seated == null) throw NotFoundException()
}

/** Caller takes the venue and physical session locks and checks scope before creation. */
internal fun Connection.createSplitBillTab(
    venueId: Long,
    sessionId: Long,
    actorUserId: Long,
    generation: Long,
    type: String,
    request: SplitBillTabRequest,
    onCreated: (Long) -> Unit = {},
): GuestTabModel {
    check(!autoCommit && type in setOf("SHARED", "ANONYMOUS"))
    val owner = actorUserId.takeIf { type == "SHARED" }
    val prior =
        rows(
            """
            SELECT t.id, t.status, t.split_bill_label, r.requested_label, $splitBillWritableProjection
            FROM split_bill_tab_requests r JOIN tab t ON t.id=r.tab_id
            WHERE t.venue_id=? AND t.table_session_id=r.table_session_id AND t.type=r.request_kind
              AND r.table_session_id=? AND r.actor_user_id=? AND r.request_kind=?
              AND r.visit_generation=? AND r.request_id=?
            """.trimIndent(),
            venueId,
            sessionId,
            actorUserId,
            type,
            generation,
            request.id,
        ) {
            if (it.getString("requested_label") != request.label) {
                throw AccountingConflictException("Ключ уже использован с другим названием счёта.")
            }
            GuestTabModel(
                it.getLong("id"),
                venueId,
                sessionId,
                type,
                owner,
                it.getString("status"),
                it.getString("split_bill_label"),
                it.getString("status") == "ACTIVE" && it.getBoolean("split_bill_writable"),
            )
        }.singleOrNull()
    if (prior != null) return prior

    val label =
        request.label ?: run {
            val count =
                rows(
                    "SELECT COUNT(*) FROM tab WHERE venue_id=? AND table_session_id=? AND type=?",
                    venueId,
                    sessionId,
                    type,
                ) {
                    it.getInt(1)
                }.single()
            val base = if (type == "SHARED") "Общий счёт" else "Гость"
            "$base ${count + 1}"
        }
    val tabId =
        insert(
            "INSERT INTO tab (venue_id,table_session_id,type,owner_user_id,split_bill_label) VALUES (?,?,?,?,?)",
            venueId,
            sessionId,
            type,
            owner,
            label,
        )
    if (owner != null) {
        write("INSERT INTO tab_member (tab_id,user_id,role) VALUES (?,?,'OWNER')", tabId, owner)
    }
    write(
        """
        INSERT INTO split_bill_tab_requests (
            table_session_id,actor_user_id,request_kind,visit_generation,request_id,requested_label,tab_id
        )
        VALUES (?,?,?,?,?,?,?)
        """.trimIndent(),
        sessionId,
        actorUserId,
        type,
        generation,
        request.id,
        request.label,
        tabId,
    )
    onCreated(tabId)
    return GuestTabModel(tabId, venueId, sessionId, type, owner, "ACTIVE", label)
}
