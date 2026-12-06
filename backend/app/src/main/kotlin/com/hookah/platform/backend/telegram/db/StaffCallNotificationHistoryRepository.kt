package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_ACK_AUDIT_ACTION
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_AUDIT_SOURCE_TELEGRAM_STAFF_CHAT
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_DONE_AUDIT_ACTION
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import javax.sql.DataSource

internal const val STAFF_CALL_OUTBOX_PREFIX = "staff-call-notification:"
internal const val STAFF_CALL_NOTIFICATION_SKIPPED = "STAFF_CALL_NOTIFICATION_POLICY_SKIP"
internal const val STAFF_CALL_TELEGRAM_NO_CHANGE = "STAFF_CALL_TELEGRAM_NO_CHANGE"
internal const val STAFF_CALL_CLAIM_OFFSET = -1_000_000_000_000L
private const val PAGE_SIZE = 20
private val WINDOW = Duration.ofDays(7)
private val telegramRejection = Regex("Telegram API error code (4[0-9]{2})")

internal fun staffCallOutboxKey(
    venueId: Long,
    callId: Long,
): String = "$STAFF_CALL_OUTBOX_PREFIX$venueId:$callId"

@Serializable
data class StaffCallNotificationPage(
    val items: List<StaffCallNotificationEntry>,
    val nextBefore: Long? = null,
)

@Serializable
data class StaffCallNotificationEntry(
    val callId: Long,
    val kind: String,
    val createdAt: String,
    val deliveryStatus: StaffCallDeliveryStatus,
    val deliveryAt: String? = null,
    val errorCategory: StaffCallDeliveryError? = null,
    val callback: StaffCallCallbackFact? = null,
)

@Serializable
data class StaffCallCallbackFact(
    val status: String,
    val occurredAt: String,
)

@Serializable
enum class StaffCallDeliveryStatus {
    QUEUED,
    RETRY_PENDING,
    TELEGRAM_ACCEPTED,
    FAILED,
    POLICY_SKIPPED,
    UNKNOWN,
}

@Serializable
enum class StaffCallDeliveryError {
    RATE_LIMIT,
    TELEGRAM_REJECTED,
    LOCAL_VALIDATION,
    CHAT_AUTHORITY,
    TRANSPORT_UNCERTAIN,
}

private data class Delivery(
    val status: StaffCallDeliveryStatus,
    val error: StaffCallDeliveryError? = null,
)

class StaffCallNotificationHistoryRepository(
    private val dataSource: DataSource?,
    private val clock: Clock = Clock.systemUTC(),
) {
    suspend fun page(
        venueId: Long,
        userId: Long,
        before: Long?,
    ): StaffCallNotificationPage {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.transactionIsolation = Connection.TRANSACTION_REPEATABLE_READ
                    connection.isReadOnly = true
                    connection.autoCommit = false
                    try {
                        val role =
                            VenueRoleMapping.fromDb(
                                VenueAccessRepository.findVenueMembership(connection, userId, venueId)?.role,
                            )
                        if (role != VenueRole.OWNER) throw ForbiddenException()
                        if (VenuePermission.STAFF_CHAT_LINK !in VenuePermissions.forRole(role)) {
                            throw ForbiddenException()
                        }
                        connection.readPage(venueId, before)
                    } finally {
                        connection.rollback()
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun Connection.readPage(
        venueId: Long,
        before: Long?,
    ): StaffCallNotificationPage {
        val now = clock.instant()
        val rows =
            prepareStatement(
                """
                SELECT sc.id, sc.reason, sc.created_at, sc.acknowledged_at, sc.acknowledged_channel,
                       sc.completed_at, sc.completion_kind, sc.completion_channel,
                       (claim.batch_id IS NOT NULL) AS has_claim,
                       (SELECT MIN(CAST(a.created_at AS TIMESTAMP WITH TIME ZONE)) FROM audit_log a
                        WHERE a.entity_type = 'staff_call' AND a.entity_id = sc.id AND a.action = ?) AS skipped_at,
                       COALESCE(fallback.status, sent.status) AS delivery_status,
                       CASE WHEN fallback.id IS NULL THEN sent.last_error
                            ELSE fallback.last_error END AS delivery_error,
                       COALESCE(fallback.attempts, sent.attempts) AS attempts,
                       CASE WHEN fallback.id IS NULL THEN 0 ELSE sent.attempts END AS earlier_attempts,
                       CASE WHEN fallback.id IS NULL THEN sent.processed_at
                            ELSE fallback.processed_at END AS processed_at,
                       COALESCE(fallback.created_at, sent.created_at) AS queued_at,
                       CASE WHEN fallback.id IS NULL THEN sent.next_attempt_at
                            ELSE fallback.next_attempt_at END AS retry_at
                FROM staff_calls sc
                LEFT JOIN telegram_staff_chat_notifications claim ON claim.batch_id = ? - sc.id
                LEFT JOIN telegram_outbox sent
                    ON sent.dedupe_key = CONCAT(?, CAST(sc.id AS VARCHAR)) AND sent.chat_id = claim.chat_id
                LEFT JOIN telegram_outbox fallback
                    ON fallback.dedupe_key = CONCAT(?, CAST(sent.id AS VARCHAR)) AND fallback.chat_id = sent.chat_id
                    AND (sent.status <> 'SENT' OR sent.last_error IS NOT NULL)
                WHERE sc.venue_id = ? AND sc.created_at >= ? AND sc.created_at <= ? AND sc.id < ?
                ORDER BY sc.id DESC
                LIMIT ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, STAFF_CALL_NOTIFICATION_SKIPPED)
                statement.setLong(2, STAFF_CALL_CLAIM_OFFSET)
                statement.setString(3, "$STAFF_CALL_OUTBOX_PREFIX$venueId:")
                statement.setString(4, TelegramOutboxRepository.STAFF_ORDER_FALLBACK_DEDUPE_PREFIX)
                statement.setLong(5, venueId)
                statement.setObject(6, now.minus(WINDOW).atOffset(ZoneOffset.UTC))
                statement.setObject(7, now.atOffset(ZoneOffset.UTC))
                statement.setLong(8, before ?: Long.MAX_VALUE)
                statement.setInt(9, PAGE_SIZE + 1)
                statement.executeQuery().use {
                        rs ->
                    buildList { while (rs.next()) add(rs.readNotificationHistoryRow()) }
                }
            }
        val page = rows.take(PAGE_SIZE)
        val callback = readCallbacks(venueId, page)
        return StaffCallNotificationPage(
            items = page.map { row -> row.entry.copy(callback = callback[row.entry.callId]) },
            nextBefore = page.lastOrNull()?.entry?.callId?.takeIf { rows.size > PAGE_SIZE },
        )
    }
}

private data class NotificationHistoryRow(
    val entry: StaffCallNotificationEntry,
    val acknowledgedAt: Instant?,
    val completedAt: Instant?,
)

private fun ResultSet.instant(column: String): Instant? = getObject(column, OffsetDateTime::class.java)?.toInstant()

private fun ResultSet.readNotificationHistoryRow(): NotificationHistoryRow {
    val delivery = classifyDelivery()
    val deliveryAt =
        when (delivery.status) {
            StaffCallDeliveryStatus.POLICY_SKIPPED -> instant("processed_at") ?: instant("skipped_at")
            StaffCallDeliveryStatus.QUEUED -> instant("queued_at")
            StaffCallDeliveryStatus.RETRY_PENDING -> null
            else -> instant("processed_at")
        }
    return NotificationHistoryRow(
        entry =
            StaffCallNotificationEntry(
                callId = getLong("id"),
                kind = if (getString("reason") == "BILL") "BILL_REQUEST" else "STAFF_CALL",
                createdAt = checkNotNull(instant("created_at")).toString(),
                deliveryStatus = delivery.status,
                deliveryAt = deliveryAt?.toString(),
                errorCategory = delivery.error,
            ),
        acknowledgedAt = instant("acknowledged_at").takeIf { getString("acknowledged_channel") == "TELEGRAM" },
        completedAt =
            instant("completed_at").takeIf {
                getString("completion_channel") == "TELEGRAM" && getString("completion_kind") == "OPERATOR"
            },
    )
}

private fun ResultSet.classifyDelivery(): Delivery {
    val status = getString("delivery_status")
    val attempts = getInt("attempts")
    val earlierAttempts = getInt("earlier_attempts")
    val firstDefinitiveAttempt = earlierAttempts <= 1 && attempts <= 1
    val error = getString("delivery_error")
    val revokedBeforeAttempt = error == "Telegram recipient authority revoked" && attempts == 0
    val code = error?.let { telegramRejection.matchEntire(it)?.groupValues?.get(1)?.toInt() }
    val category =
        when (error) {
            "Telegram recipient authority revoked",
            "Telegram outbox recipient no longer authorized",
            "Telegram outbox dispatch denied by traffic policy",
            -> StaffCallDeliveryError.CHAT_AUTHORITY
            "Invalid Telegram outbox payload",
            "Telegram outbox envelope rejected locally",
            -> StaffCallDeliveryError.LOCAL_VALIDATION
            else ->
                when (code) {
                    429 -> StaffCallDeliveryError.RATE_LIMIT
                    null -> StaffCallDeliveryError.TRANSPORT_UNCERTAIN
                    else -> StaffCallDeliveryError.TELEGRAM_REJECTED
                }
        }
    val authoritySkip =
        category == StaffCallDeliveryError.CHAT_AUTHORITY && earlierAttempts == 0 && attempts <= 1 &&
            (error != "Telegram recipient authority revoked" || revokedBeforeAttempt)
    val definitiveFailure =
        firstDefinitiveAttempt && category != StaffCallDeliveryError.TRANSPORT_UNCERTAIN &&
            category != StaffCallDeliveryError.CHAT_AUTHORITY
    return when {
        status == null && !getBoolean("has_claim") && instant("skipped_at") != null ->
            Delivery(StaffCallDeliveryStatus.POLICY_SKIPPED)
        status == "SENT" && error == null -> Delivery(StaffCallDeliveryStatus.TELEGRAM_ACCEPTED)
        status == "NEW" && attempts == 0 -> Delivery(StaffCallDeliveryStatus.QUEUED)
        status == "NEW" && error != null && instant("retry_at") != null ->
            Delivery(
                StaffCallDeliveryStatus.RETRY_PENDING,
                category,
            )
        status == "FAILED" && authoritySkip ->
            Delivery(StaffCallDeliveryStatus.POLICY_SKIPPED, category)
        status == "FAILED" && definitiveFailure ->
            Delivery(StaffCallDeliveryStatus.FAILED, category)
        status == "FAILED" -> Delivery(StaffCallDeliveryStatus.UNKNOWN, StaffCallDeliveryError.TRANSPORT_UNCERTAIN)
        else -> Delivery(StaffCallDeliveryStatus.UNKNOWN)
    }
}

private fun Connection.readCallbacks(
    venueId: Long,
    page: List<NotificationHistoryRow>,
): Map<Long, StaffCallCallbackFact> {
    val withTransitions =
        page.filter {
            it.acknowledgedAt != null || it.completedAt != null
        }.associateBy { it.entry.callId }
    val transitions = withTransitions.values.flatMap { listOfNotNull(it.acknowledgedAt, it.completedAt) }
    val earliest = transitions.minOrNull() ?: return emptyMap()
    val facts = mutableMapOf<Long, StaffCallCallbackFact>()
    prepareStatement(
        """
        SELECT action, payload_json, CAST(created_at AS TIMESTAMP WITH TIME ZONE) AS audit_at
        FROM audit_log
        WHERE entity_type = 'venue' AND entity_id = ? AND created_at >= ? AND action IN (?, ?)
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
                if (field("venueId")?.longOrNull != venueId ||
                    field("source")?.content != STAFF_CALL_AUDIT_SOURCE_TELEGRAM_STAFF_CHAT
                ) {
                    continue
                }
                val id = field("staffCallId")?.longOrNull ?: continue
                val row = withTransitions[id] ?: continue
                val done = rs.getString("action") == STAFF_CALL_DONE_AUDIT_ACTION
                val occurredAt = (if (done) row.completedAt else row.acknowledgedAt) ?: continue
                if (field("fromStatus")?.content != (if (done) "ACK" else "NEW") ||
                    field("toStatus")?.content != (if (done) "DONE" else "ACK") ||
                    checkNotNull(rs.instant("audit_at")) < occurredAt
                ) {
                    continue
                }
                if (done || id !in facts) {
                    val status = if (done) "DONE_APPLIED" else "ACK_APPLIED"
                    facts[id] = StaffCallCallbackFact(status, occurredAt.toString())
                }
            }
        }
    }
    return facts
}
