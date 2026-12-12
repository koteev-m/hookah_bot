package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_ACK_AUDIT_ACTION
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_AUDIT_SOURCE_TELEGRAM_STAFF_CHAT
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_AUDIT_SOURCE_VENUE_MINIAPP
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_DONE_AUDIT_ACTION
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.sql.Connection
import java.sql.ResultSet
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset

data class StaffCallHistoryCursor(
    val time: Instant,
    val id: Long,
) {
    override fun toString(): String = "$time|$id"

    companion object {
        fun parse(value: String): StaffCallHistoryCursor? {
            val (time, id) = value.split('|', limit = 2).takeIf { it.size == 2 } ?: return null
            val instant = runCatching { Instant.parse(time) }.getOrNull() ?: return null
            val positiveId = id.toLongOrNull()?.takeIf { it > 0 } ?: return null
            return StaffCallHistoryCursor(instant, positiveId)
        }
    }
}

enum class StaffCallFinishKind {
    OPERATOR,
    ORDER_CLOSED,
}

data class StaffCallHistoryItem(
    val id: Long,
    val tableNumber: Int,
    val reason: String,
    val status: String,
    val createdAt: Instant,
    val acknowledgedAt: Instant?,
    val completedAt: Instant?,
    val cancelledAt: Instant?,
    val finishKind: StaffCallFinishKind?,
    val acknowledgedBy: String?,
    val completedBy: String?,
)

data class StaffCallHistoryPage(
    val items: List<StaffCallHistoryItem>,
    val nextCursor: StaffCallHistoryCursor?,
)

internal data class HistoryRow(
    val item: StaffCallHistoryItem,
    val sortAt: Instant,
    val ackSource: String?,
    val doneSource: String?,
)

internal val staffCallHistoryWindow = Duration.ofDays(7)

internal fun Connection.readStaffCallHistory(
    venueId: Long,
    now: Instant,
    limit: Int,
    before: StaffCallHistoryCursor?,
): StaffCallHistoryPage {
    val since = now.minus(staffCallHistoryWindow)
    if (before != null && before.time < since) return StaffCallHistoryPage(emptyList(), null)

    val rows =
        prepareStatement(
            """
            SELECT history.*
            FROM (
                SELECT sc.id, vt.table_number, sc.reason, sc.status, sc.created_at,
                       sc.acknowledged_at, sc.acknowledged_channel, sc.completed_at, sc.completion_kind,
                       sc.completion_channel, sc.cancelled_at, sc.cancellation_kind,
                       COALESCE(CASE WHEN sc.status = 'DONE' THEN sc.completed_at ELSE sc.cancelled_at END,
                                sc.created_at) AS sort_at
                FROM staff_calls sc
                JOIN venue_tables vt ON vt.id = sc.table_id AND vt.venue_id = sc.venue_id
                WHERE sc.venue_id = ? AND sc.status IN ('DONE', 'CANCELLED')
            ) history
            WHERE sort_at >= ? AND sort_at <= ?
              AND (sort_at < ? OR (sort_at = ? AND id < ?))
            ORDER BY sort_at DESC, id DESC
            LIMIT ?
            """.trimIndent(),
        ).use { statement ->
            val upper = before?.time?.coerceAtMost(now) ?: now
            statement.setLong(1, venueId)
            statement.setObject(2, since.atOffset(ZoneOffset.UTC))
            statement.setObject(3, now.atOffset(ZoneOffset.UTC))
            statement.setObject(4, upper.atOffset(ZoneOffset.UTC))
            statement.setObject(5, upper.atOffset(ZoneOffset.UTC))
            statement.setLong(6, before?.id?.takeIf { before.time <= now } ?: Long.MAX_VALUE)
            statement.setInt(7, limit + 1)
            statement.executeQuery().use { rs -> buildList { while (rs.next()) add(rs.historyRow()) } }
        }
    val page = rows.take(limit)
    return StaffCallHistoryPage(
        items = withStaffCallActors(venueId, page),
        nextCursor =
            page.lastOrNull()?.takeIf { rows.size > limit }?.let {
                StaffCallHistoryCursor(
                    it.sortAt,
                    it.item.id,
                )
            },
    )
}

internal fun ResultSet.historyRow(): HistoryRow {
    fun instant(column: String) = getObject(column, OffsetDateTime::class.java)?.toInstant()
    val status = getString("status")
    val createdAt = checkNotNull(instant("created_at"))
    val completedAt = instant("completed_at").takeIf { status == "DONE" }
    val cancelledAt = instant("cancelled_at").takeIf { status == "CANCELLED" }
    val finishKind =
        when {
            completedAt != null ->
                when (getString("completion_kind")) {
                    "OPERATOR" -> StaffCallFinishKind.OPERATOR
                    "ORDER_CLOSED" -> StaffCallFinishKind.ORDER_CLOSED
                    else -> null
                }
            cancelledAt != null && getString("cancellation_kind") == "ORDER_CLOSED" -> StaffCallFinishKind.ORDER_CLOSED
            else -> null
        }
    return HistoryRow(
        item =
            StaffCallHistoryItem(
                id = getLong("id"),
                tableNumber = getInt("table_number"),
                reason = getString("reason"),
                status = status,
                createdAt = createdAt,
                acknowledgedAt = instant("acknowledged_at"),
                completedAt = completedAt,
                cancelledAt = cancelledAt,
                finishKind = finishKind,
                acknowledgedBy = null,
                completedBy = null,
            ),
        sortAt = completedAt ?: cancelledAt ?: createdAt,
        ackSource = auditSource(getString("acknowledged_channel")),
        doneSource = auditSource(getString("completion_channel")).takeIf { finishKind == StaffCallFinishKind.OPERATOR },
    )
}

private fun auditSource(channel: String?): String? =
    when (channel) {
        "MINIAPP" -> STAFF_CALL_AUDIT_SOURCE_VENUE_MINIAPP
        "TELEGRAM" -> STAFF_CALL_AUDIT_SOURCE_TELEGRAM_STAFF_CHAT
        else -> null
    }

private data class ActorTransition(
    val occurredAt: Instant,
    val source: String,
    val from: String,
    val to: String,
)

internal fun Connection.withStaffCallActors(
    venueId: Long,
    rows: List<HistoryRow>,
): List<StaffCallHistoryItem> {
    val actors = historyActors(venueId, rows)
    return rows.map { (item) ->
        item.copy(
            acknowledgedBy = actors[item.id to STAFF_CALL_ACK_AUDIT_ACTION],
            completedBy = actors[item.id to STAFF_CALL_DONE_AUDIT_ACTION],
        )
    }
}

private fun Connection.historyActors(
    venueId: Long,
    rows: List<HistoryRow>,
): Map<Pair<Long, String>, String?> {
    val transitions =
        buildMap {
            for ((item, _, ack, done) in rows) {
                if (ack != null && item.acknowledgedAt != null) {
                    put(item.id to STAFF_CALL_ACK_AUDIT_ACTION, ActorTransition(item.acknowledgedAt, ack, "NEW", "ACK"))
                }
                if (done != null && item.completedAt != null) {
                    put(item.id to STAFF_CALL_DONE_AUDIT_ACTION, ActorTransition(item.completedAt, done, "ACK", "DONE"))
                }
            }
        }
    val earliest = transitions.values.minOfOrNull { it.occurredAt } ?: return emptyMap()
    val actors = mutableMapOf<Pair<Long, String>, String?>()
    prepareStatement(
        """
        SELECT a.action, a.payload_json, CAST(a.created_at AS TIMESTAMP WITH TIME ZONE) AS audit_at,
               u.first_name, u.last_name
        FROM audit_log a
        LEFT JOIN users u ON u.telegram_user_id = a.actor_user_id
        WHERE a.entity_type = 'venue' AND a.entity_id = ? AND a.created_at >= ?
          AND a.action IN (?, ?)
        """.trimIndent(),
    ).use { statement ->
        statement.setLong(1, venueId)
        statement.setObject(2, earliest.atOffset(ZoneOffset.UTC))
        statement.setString(3, STAFF_CALL_ACK_AUDIT_ACTION)
        statement.setString(4, STAFF_CALL_DONE_AUDIT_ACTION)
        statement.executeQuery().use { rs ->
            while (rs.next()) {
                val payload =
                    runCatching {
                        Json.parseToJsonElement(
                            rs.getString("payload_json"),
                        ) as? JsonObject
                    }.getOrNull()

                fun field(name: String) = payload?.get(name) as? JsonPrimitive
                val id = field("staffCallId")?.longOrNull ?: continue
                val key = id to rs.getString("action")
                val transition = transitions[key] ?: continue
                if (field("venueId")?.longOrNull != venueId ||
                    field("source")?.content != transition.source ||
                    field("fromStatus")?.content != transition.from ||
                    field("toStatus")?.content != transition.to ||
                    rs.getObject("audit_at", OffsetDateTime::class.java).toInstant() < transition.occurredAt
                ) {
                    continue
                }
                val name =
                    listOfNotNull(rs.getString("first_name"), rs.getString("last_name"))
                        .joinToString(" ").trim().take(120).ifBlank { null }
                actors[key] = if (key in actors) null else name
            }
        }
    }
    return actors
}
