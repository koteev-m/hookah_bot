package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.booking.resolveBookingDisplayZoneId
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.miniapp.guest.buildReminderText
import com.hookah.platform.backend.miniapp.guest.db.BOOKING_REMINDER_OUTBOX_PREFIX
import com.hookah.platform.backend.miniapp.guest.db.REMINDER_QUIET_WINDOW_END
import com.hookah.platform.backend.miniapp.guest.db.REMINDER_QUIET_WINDOW_START
import com.hookah.platform.backend.miniapp.guest.db.lockReminderPermission
import com.hookah.platform.backend.miniapp.guest.db.reminderDeadline
import com.hookah.platform.backend.miniapp.guest.db.reminderMatchesAnchor
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.GUEST_CHECKOUT_STAFF_METHOD
import com.hookah.platform.backend.telegram.STAFF_PRIVATE_REPLY
import com.hookah.platform.backend.telegram.StaffPrivateReply
import com.hookah.platform.backend.telegram.StaffReplyGrant
import com.hookah.platform.backend.telegram.StaffReplyScope
import com.hookah.platform.backend.telegram.TelegramCallResult
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.slf4j.LoggerFactory
import java.sql.Connection
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import javax.sql.DataSource

enum class TelegramOutboxStatus {
    NEW,
    SENDING,
    SENT,
    FAILED,
}

data class TelegramOutboxMessage(
    val id: Long,
    val chatId: Long,
    val method: String,
    val payloadJson: String,
    val attempts: Int,
    val staffLiveOrderId: Long? = null,
    val staffOrderRadar: Boolean = false,
    val staffOrderFallback: Boolean = false,
    val bookingReminderId: Long? = null,
    val reminderDispatchStarted: Boolean = false,
    val staffCallNotification: Boolean = false,
)

class TelegramOutboxRepository(
    private val dataSource: DataSource?,
    private val trafficPolicy: TelegramTrafficPolicy,
    private val maintenancePolicy: StagingMaintenancePolicy = StagingMaintenancePolicy.off(),
    private val bookingRemindersEnabled: Boolean = false,
) {
    private val logger = LoggerFactory.getLogger(TelegramOutboxRepository::class.java)

    internal val dutyDelivery = DutyDelivery(dataSource, ::allowsOutboundChat, ::enqueueLegacyOnConnection)

    internal suspend fun browserRecipient(userId: Long): Long? =
        UserRepository(dataSource).telegramIdentity(UserId(userId))?.privateChat()?.value

    suspend fun enqueue(
        chatId: Long,
        method: String,
        payloadJson: String,
        dedupeKey: String? = null,
    ): Boolean {
        if (!allowsOutboundChat(chatId)) return false
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val grant = coroutineContext[StaffReplyScope]?.grantFor(chatId, method)
                        if (!isProductGenericEnqueueRecipientAuthorized(connection, chatId) ||
                            (grant != null && !grant.permits(connection, chatId))
                        ) {
                            connection.rollback()
                            false
                        } else {
                            if (grant == null) {
                                enqueueLegacyOnConnection(connection, chatId, method, payloadJson, dedupeKey)
                            } else {
                                val payload = Json.decodeFromString(JsonObject.serializer(), payloadJson)
                                val reply = StaffPrivateReply(grant, method, payload)
                                enqueueLegacyOnConnection(
                                    connection,
                                    chatId,
                                    STAFF_PRIVATE_REPLY,
                                    Json.encodeToString(StaffPrivateReply.serializer(), reply),
                                    dedupeKey,
                                )
                            }
                            connection.commit()
                            true
                        }
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = true
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("enqueue", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("enqueue", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun enqueueForVenue(
        venueId: Long,
        chatId: Long,
        method: String,
        payloadJson: String,
        dedupeKey: String? = null,
    ): Boolean {
        if (!allowsOutboundChat(chatId)) return false
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        if (!isProductVenueStaffChatAuthorized(connection, venueId, chatId)) {
                            connection.rollback()
                            false
                        } else {
                            enqueueLegacyOnConnection(connection, chatId, method, payloadJson, dedupeKey)
                            connection.commit()
                            true
                        }
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = true
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("enqueue for venue", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("enqueue for venue", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    fun enqueueStrictBookingOnConnection(
        connection: Connection,
        chatId: Long,
        method: String,
        payloadJson: String,
        dedupeKey: String? = null,
    ): Boolean {
        if (!allowsOutboundChat(chatId)) return false
        if (!isProductGenericEnqueueRecipientAuthorized(connection, chatId)) return false
        return enqueueStrictBookingEnvelopeOnConnection(
            connection = connection,
            chatId = chatId,
            method = method,
            payloadJson = payloadJson,
            dedupeKey = dedupeKey,
        )
    }

    fun enqueueStrictVenueBookingOnConnection(
        connection: Connection,
        venueId: Long,
        chatId: Long,
        method: String,
        payloadJson: String,
        dedupeKey: String? = null,
    ): Boolean {
        if (!allowsOutboundChat(chatId)) return false
        if (!isProductStrictVenueStaffChatAuthorized(connection, venueId, chatId)) return false
        return enqueueStrictBookingEnvelopeOnConnection(
            connection = connection,
            chatId = chatId,
            method = method,
            payloadJson = payloadJson,
            dedupeKey = dedupeKey,
        )
    }

    private fun enqueueStrictBookingEnvelopeOnConnection(
        connection: Connection,
        chatId: Long,
        method: String,
        payloadJson: String,
        dedupeKey: String?,
    ): Boolean {
        val normalizedDedupeKey = normalizeDedupeKey(dedupeKey)
        if (normalizedDedupeKey != null) {
            findOutboxEnvelope(connection, normalizedDedupeKey)?.let { existing ->
                if (existing.matchesStrict(chatId, method, payloadJson)) return true
                throw outboxDedupeConflict()
            }
        }
        val sql =
            if (normalizedDedupeKey == null) {
                """
                INSERT INTO telegram_outbox (chat_id, method, payload_json)
                VALUES (?, ?, ?)
                """.trimIndent()
            } else {
                """
                INSERT INTO telegram_outbox (chat_id, method, payload_json, dedupe_key)
                VALUES (?, ?, ?, ?)
                """.trimIndent()
            }
        val savepoint =
            if (normalizedDedupeKey != null && !connection.autoCommit) {
                connection.setSavepoint()
            } else {
                null
            }
        try {
            connection.prepareStatement(sql).use { statement ->
                statement.setLong(1, chatId)
                statement.setString(2, method)
                statement.setString(3, payloadJson)
                if (normalizedDedupeKey != null) statement.setString(4, normalizedDedupeKey)
                statement.executeUpdate()
            }
        } catch (e: SQLException) {
            if (savepoint != null) {
                try {
                    connection.rollback(savepoint)
                } catch (rollbackFailure: SQLException) {
                    e.addSuppressed(rollbackFailure)
                    throw e
                }
            }
            if (normalizedDedupeKey != null && isUniqueViolation(e)) {
                findOutboxEnvelope(connection, normalizedDedupeKey)?.let { existing ->
                    if (existing.matchesStrict(chatId, method, payloadJson)) return true
                    throw outboxDedupeConflict()
                }
            }
            throw e
        } finally {
            if (savepoint != null) {
                runCatching { connection.releaseSavepoint(savepoint) }
            }
        }
        return true
    }

    internal fun enqueueGuestCheckoutStaffOnConnection(
        connection: Connection,
        venueId: Long,
        payloadJson: String,
        dedupeKey: String,
    ) {
        val chatId = currentStaffChat(connection, venueId) ?: return
        if (!allowsOutboundChat(chatId)) return
        enqueueStrictBookingEnvelopeOnConnection(
            connection,
            chatId,
            GUEST_CHECKOUT_STAFF_METHOD,
            payloadJson,
            dedupeKey,
        )
    }

    private fun currentStaffChat(
        connection: Connection,
        venueId: Long,
    ): Long? {
        val lock = if (connection.metaData.databaseProductName == "PostgreSQL") "FOR NO KEY UPDATE" else "FOR UPDATE"
        return connection.prepareStatement("SELECT staff_chat_id FROM venues WHERE id = ? $lock").use { statement ->
            statement.setLong(1, venueId)
            statement.executeQuery().use { rows ->
                if (rows.next()) rows.getLong(1).takeUnless { rows.wasNull() } else null
            }
        }
    }

    private fun enqueueLegacyOnConnection(
        connection: Connection,
        chatId: Long,
        method: String,
        payloadJson: String,
        dedupeKey: String?,
    ) {
        val normalizedDedupeKey = normalizeDedupeKey(dedupeKey)
        if (normalizedDedupeKey != null && findOutboxEnvelope(connection, normalizedDedupeKey) != null) return
        val sql =
            if (normalizedDedupeKey == null) {
                "INSERT INTO telegram_outbox (chat_id, method, payload_json) VALUES (?, ?, ?)"
            } else {
                "INSERT INTO telegram_outbox (chat_id, method, payload_json, dedupe_key) VALUES (?, ?, ?, ?)"
            }
        val savepoint =
            if (normalizedDedupeKey != null && !connection.autoCommit) {
                connection.setSavepoint()
            } else {
                null
            }
        try {
            connection.prepareStatement(sql).use { statement ->
                statement.setLong(1, chatId)
                statement.setString(2, method)
                statement.setString(3, payloadJson)
                if (normalizedDedupeKey != null) statement.setString(4, normalizedDedupeKey)
                statement.executeUpdate()
            }
        } catch (e: SQLException) {
            if (savepoint != null) {
                try {
                    connection.rollback(savepoint)
                } catch (rollbackFailure: SQLException) {
                    e.addSuppressed(rollbackFailure)
                    throw e
                }
            }
            if (normalizedDedupeKey != null && isUniqueViolation(e)) return
            throw e
        } finally {
            if (savepoint != null) {
                runCatching { connection.releaseSavepoint(savepoint) }
            }
        }
    }

    private fun findOutboxEnvelope(
        connection: Connection,
        dedupeKey: String,
    ): OutboxEnvelope? =
        connection.prepareStatement(
            """
            SELECT chat_id, method, payload_json
            FROM telegram_outbox
            WHERE dedupe_key = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, dedupeKey)
            statement.executeQuery().use { resultSet ->
                if (!resultSet.next()) {
                    null
                } else {
                    OutboxEnvelope(
                        chatId = resultSet.getLong("chat_id"),
                        method = resultSet.getString("method"),
                        payloadJson = resultSet.getString("payload_json"),
                    )
                }
            }
        }

    private fun normalizeDedupeKey(dedupeKey: String?): String? = dedupeKey?.trim()?.takeIf { it.isNotEmpty() }

    private fun outboxDedupeConflict(): SQLException =
        SQLException("Telegram outbox dedupe key belongs to a different envelope", "23505")

    private fun isUniqueViolation(exception: SQLException): Boolean {
        var current: SQLException? = exception
        while (current != null) {
            if (current.sqlState == "23505") return true
            current = current.nextException
        }
        return false
    }

    private data class OutboxEnvelope(
        val chatId: Long,
        val method: String,
        val payloadJson: String,
    ) {
        fun matchesStrict(
            expectedChatId: Long,
            expectedMethod: String,
            expectedPayloadJson: String,
        ): Boolean =
            chatId == expectedChatId &&
                method == expectedMethod &&
                canonicalJson(payloadJson) == canonicalJson(expectedPayloadJson)
    }

    companion object {
        const val STAFF_ORDER_RADAR_DEDUPE_PREFIX = "staff-order-radar:"
        internal const val STAFF_ORDER_FALLBACK_DEDUPE_PREFIX = "staff-order-fallback:"
        const val GUEST_ORDER_ENTRY_DEDUPE_PREFIX = "guest-qr-order-entry:"

        private val strictJson = Json { ignoreUnknownKeys = false }

        private fun canonicalJson(payloadJson: String): String =
            canonicalize(strictJson.parseToJsonElement(payloadJson)).toString()

        private fun canonicalize(element: JsonElement): JsonElement =
            when (element) {
                is JsonObject ->
                    JsonObject(
                        element.entries
                            .sortedBy { it.key }
                            .associate { (key, value) -> key to canonicalize(value) },
                    )
                is JsonArray -> JsonArray(element.map(::canonicalize))
                else -> element
            }
    }

    suspend fun claimBatch(
        limit: Int,
        now: Instant,
        visibilityTimeout: Duration,
    ): List<TelegramOutboxMessage> {
        val claimScope = trafficPolicy.outboundClaimScope
        val eligibleChatIds = claimScope.eligibleChatIds.sorted()
        val maintenanceEligibleChatIds = maintenancePolicy.outboundEligibleChatIds.sorted()
        if (!claimScope.unrestricted && !claimScope.productAuthoritative && eligibleChatIds.isEmpty()) {
            return emptyList()
        }
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val chatEligibilitySql =
                            when {
                                claimScope.unrestricted -> ""
                                claimScope.productAuthoritative ->
                                    """
                                    AND (
                                        (o.chat_id > 0 AND EXISTS (
                                            SELECT 1
                                            FROM users recipient_user
                                            WHERE recipient_user.telegram_subject = o.chat_id
                                        ))
                                        OR
                                        (o.chat_id < 0 AND EXISTS (
                                            SELECT 1
                                            FROM venues recipient_venue
                                            WHERE recipient_venue.staff_chat_id = o.chat_id
                                        ))
                                    )
                                    AND (
                                        NOT EXISTS (
                                            SELECT 1
                                            FROM telegram_staff_chat_order_outbox_links live_guard
                                            WHERE live_guard.outbox_id = o.id
                                        )
                                        OR EXISTS (
                                            SELECT 1
                                            FROM telegram_staff_chat_order_outbox_links live_guard
                                            JOIN telegram_staff_chat_order_messages live_message
                                              ON live_message.order_id = live_guard.order_id
                                            JOIN venues live_venue
                                              ON live_venue.id = live_message.venue_id
                                            WHERE live_guard.outbox_id = o.id
                                              AND live_message.chat_id = o.chat_id
                                              AND live_venue.staff_chat_id = o.chat_id
                                        )
                                    )
                                    """.trimIndent()
                                else -> "AND o.chat_id IN (${eligibleChatIds.joinToString(",") { "?" }})"
                            }
                        val maintenanceEligibilitySql =
                            if (maintenancePolicy.active) {
                                "AND o.chat_id IN (${maintenanceEligibleChatIds.joinToString(",") { "?" }})"
                            } else {
                                ""
                            }
                        // Serialize full-card delivery per order and destination. Radar has its own message identity.
                        val selectSql =
                            """
                            SELECT o.id,
                                   o.chat_id,
                                   o.method,
                                   o.payload_json,
                                   o.attempts,
                                   o.dedupe_key,
                                   o.processed_at,
                                   (
                                       SELECT live.order_id
                                       FROM telegram_staff_chat_order_outbox_links live
                                       WHERE live.outbox_id = o.id
                                   ) AS staff_live_order_id
                            FROM telegram_outbox o
                            WHERE o.status IN (?, ?)
                              AND o.chat_id <> 0
                              AND NOT EXISTS (
                                  SELECT 1 FROM users unbound
                                  WHERE o.chat_id > 0 AND unbound.telegram_user_id = o.chat_id
                                    AND (unbound.telegram_subject IS NULL OR unbound.telegram_subject <> o.chat_id)
                              )
                              AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?)
                              AND (
                                  o.dedupe_key IS NULL OR o.dedupe_key NOT LIKE '$GUEST_ORDER_ENTRY_DEDUPE_PREFIX%'
                                  OR NOT EXISTS (
                                      SELECT 1 FROM telegram_outbox earlier_guest_entry
                                      WHERE earlier_guest_entry.chat_id = o.chat_id
                                        AND earlier_guest_entry.id < o.id
                                        AND earlier_guest_entry.dedupe_key LIKE '$GUEST_ORDER_ENTRY_DEDUPE_PREFIX%'
                                        AND earlier_guest_entry.status IN ('NEW', 'SENDING')
                                  )
                              )
                              AND (
                                  COALESCE(o.dedupe_key, '') LIKE '$STAFF_ORDER_RADAR_DEDUPE_PREFIX%'
                                  OR NOT EXISTS (
                                      SELECT 1
                                      FROM telegram_staff_chat_order_outbox_links current_link
                                      JOIN telegram_staff_chat_order_outbox_links prior_link
                                        ON prior_link.order_id = current_link.order_id
                                      JOIN telegram_outbox earlier_card ON earlier_card.id = prior_link.outbox_id
                                      WHERE current_link.outbox_id = o.id
                                        AND earlier_card.chat_id = o.chat_id
                                        AND earlier_card.status IN ('NEW', 'SENDING')
                                        AND COALESCE(earlier_card.dedupe_key, '')
                                            NOT LIKE '$STAFF_ORDER_RADAR_DEDUPE_PREFIX%'
                                        AND (
                                            CASE WHEN earlier_card.dedupe_key
                                                LIKE '$STAFF_ORDER_FALLBACK_DEDUPE_PREFIX%'
                                                 THEN 0 ELSE 1 END, earlier_card.id
                                        ) < (
                                            CASE WHEN o.dedupe_key LIKE '$STAFF_ORDER_FALLBACK_DEDUPE_PREFIX%'
                                                 THEN 0 ELSE 1 END, o.id
                                        )
                                  )
                              )
                              AND (o.method <> 'venueInfo' OR NOT EXISTS (
                                  SELECT 1 FROM telegram_outbox earlier_info
                                  WHERE earlier_info.chat_id = o.chat_id AND earlier_info.id < o.id
                                    AND earlier_info.method = 'venueInfo'
                                    AND earlier_info.status IN ('NEW', 'SENDING')
                              ))
                              $chatEligibilitySql
                              $maintenanceEligibilitySql
                            ORDER BY o.created_at, o.id
                            LIMIT ?
                            FOR UPDATE SKIP LOCKED
                            """.trimIndent()
                        val items = mutableListOf<TelegramOutboxMessage>()
                        connection.prepareStatement(selectSql).use { statement ->
                            statement.setString(1, TelegramOutboxStatus.NEW.name)
                            statement.setString(2, TelegramOutboxStatus.SENDING.name)
                            statement.setTimestamp(3, Timestamp.from(now))
                            var parameterIndex = 4
                            eligibleChatIds
                                .takeIf { !claimScope.unrestricted && !claimScope.productAuthoritative }
                                ?.forEach { chatId ->
                                    statement.setLong(parameterIndex++, chatId)
                                }
                            maintenanceEligibleChatIds
                                .takeIf { maintenancePolicy.active }
                                ?.forEach { chatId ->
                                    statement.setLong(parameterIndex++, chatId)
                                }
                            statement.setInt(parameterIndex, limit)
                            statement.executeQuery().use { resultSet ->
                                while (resultSet.next()) {
                                    val id = resultSet.getLong("id")
                                    val chatId = resultSet.getLong("chat_id")
                                    val method = resultSet.getString("method")
                                    val payloadJson = resultSet.getString("payload_json")
                                    val attempts = resultSet.getInt("attempts") + 1
                                    val staffLiveOrderId =
                                        resultSet.getLong("staff_live_order_id").takeIf { !resultSet.wasNull() }
                                    val dedupeKey = resultSet.getString("dedupe_key")
                                    items.add(
                                        TelegramOutboxMessage(
                                            id = id,
                                            chatId = chatId,
                                            method = method,
                                            payloadJson = payloadJson,
                                            attempts = attempts,
                                            staffLiveOrderId = staffLiveOrderId,
                                            staffOrderRadar =
                                                dedupeKey?.startsWith(STAFF_ORDER_RADAR_DEDUPE_PREFIX) == true,
                                            staffOrderFallback =
                                                dedupeKey?.startsWith(STAFF_ORDER_FALLBACK_DEDUPE_PREFIX) == true,
                                            bookingReminderId =
                                                dedupeKey?.takeIf { it.startsWith(BOOKING_REMINDER_OUTBOX_PREFIX) }
                                                    ?.removePrefix(BOOKING_REMINDER_OUTBOX_PREFIX)?.toLongOrNull(),
                                            reminderDispatchStarted = resultSet.getTimestamp("processed_at") != null,
                                            staffCallNotification =
                                                dedupeKey?.startsWith(STAFF_CALL_OUTBOX_PREFIX) == true,
                                        ),
                                    )
                                }
                            }
                        }

                        val updateSql =
                            """
                            UPDATE telegram_outbox
                            SET status = ?, attempts = ?, last_error = NULL, next_attempt_at = ?
                            WHERE id = ?
                            """.trimIndent()
                        val lockUntil = now.plus(visibilityTimeout)
                        connection.prepareStatement(updateSql).use { statement ->
                            for (item in items) {
                                statement.setString(1, TelegramOutboxStatus.SENDING.name)
                                statement.setInt(2, item.attempts)
                                statement.setTimestamp(3, Timestamp.from(lockUntil))
                                statement.setLong(4, item.id)
                                statement.addBatch()
                            }
                            if (items.isNotEmpty()) {
                                statement.executeBatch()
                            }
                        }
                        connection.commit()
                        items
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = true
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("claimBatch", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("claimBatch", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    internal suspend fun permitsStaffReply(
        chatId: Long,
        grant: StaffReplyGrant,
    ): Boolean =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            ds.connection.use { grant.permits(it, chatId) }
        }

    suspend fun isRecipientAuthorized(
        chatId: Long,
        staffLiveOrderId: Long? = null,
    ): Boolean {
        if (!allowsOutboundChat(chatId)) return false
        if (!trafficPolicy.productMode && chatId < 0) return true
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    if (staffLiveOrderId != null && chatId < 0) {
                        isProductOrderStaffChatAuthorized(connection, staffLiveOrderId, chatId)
                    } else {
                        isProductRecipientAuthorized(connection, chatId)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("authorize recipient", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("authorize recipient", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    // A relink cancels NEW and SENDING envelopes in its transaction. Hold the claimed
    // row through the bounded Bot API call so a different worker/process also observes that fence.
    internal suspend fun <T> dispatchClaimedStaffMessage(
        message: TelegramOutboxMessage,
        send: suspend (canonicalMessageId: Long?) -> T,
    ): T? =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            ds.connection.use { connection ->
                connection.autoCommit = false
                try {
                    val active =
                        connection.prepareStatement(
                            "SELECT id FROM telegram_outbox WHERE id=? AND chat_id=? AND status='SENDING' " +
                                "AND attempts=? FOR UPDATE",
                        ).use {
                            it.setLong(1, message.id)
                            it.setLong(2, message.chatId)
                            it.setInt(3, message.attempts)
                            it.executeQuery().use { rows -> rows.next() }
                        }
                    if (!active) return@use null
                    val orderId = message.staffLiveOrderId
                    val canonicalId =
                        if (orderId != null && !message.staffOrderRadar && !message.staffOrderFallback) {
                            connection.prepareStatement(
                                """
                                SELECT message_id FROM telegram_staff_chat_order_messages WHERE order_id=? AND chat_id=?
                                """.trimIndent(),
                            ).use {
                                it.setLong(1, orderId)
                                it.setLong(2, message.chatId)
                                it.executeQuery().use { rows ->
                                    if (rows.next()) rows.getLong(1).takeUnless { rows.wasNull() } else null
                                }
                            }
                        } else {
                            null
                        }
                    send(canonicalId)
                } finally {
                    connection.rollback()
                }
            }
        }

    private data class ReminderTarget(val bookingId: Long, val visit: Instant, val zone: ZoneId, val text: String)

    // Booking writers take the parent lock before changing reminder state. Keep that fence
    // through the bounded Telegram call and persist acknowledged success before releasing it.
    internal suspend fun dispatchClaimedBookingReminder(
        message: TelegramOutboxMessage,
        now: () -> Instant,
        send: suspend (bookingId: Long, text: String) -> TelegramCallResult,
    ): TelegramCallResult? =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            val reminderId = checkNotNull(message.bookingReminderId)
            ds.connection.use { connection ->
                connection.autoCommit = false
                try {
                    val parent =
                        connection.rows("SELECT booking_id FROM booking_reminders WHERE id = ?", reminderId) {
                            it.getLong(1)
                        }.singleOrNull()
                    val eligible =
                        bookingRemindersEnabled && message.method == "sendMessage" &&
                            parent != null && connection.lockReminderPermission(parent)
                    val target =
                        if (eligible) {
                            connection.rows("SELECT id FROM bookings WHERE id = ? FOR UPDATE", parent) { it.getLong(1) }
                            connection.rows(
                                """
                                SELECT br.booking_id, br.dedupe_key, COALESCE(b.last_rescheduled_at, b.venue_confirmed_at) AS anchor_at,
                                       b.scheduled_at, b.display_number, b.party_size, b.arrival_deadline_at,
                                       (SELECT name FROM venues WHERE id = b.venue_id) AS venue_name,
                                       (SELECT hold_minutes FROM venue_booking_settings WHERE venue_id = b.venue_id) AS hold_minutes,
                                       (SELECT timezone FROM venue_settings WHERE venue_id = b.venue_id) AS timezone
                                FROM booking_reminders br JOIN bookings b ON b.id = br.booking_id
                                JOIN users recipient ON recipient.telegram_user_id = b.user_id
                                WHERE br.id = ? AND br.booking_id = ? AND br.policy_version = 'M7C'
                                  AND br.status IN ('PENDING', 'QUEUED') AND br.scheduled_for <= ?
                                  AND recipient.telegram_subject = ? AND b.status IN ('CONFIRMED', 'CHANGED')
                                FOR UPDATE
                                """.trimIndent(),
                                reminderId,
                                parent,
                                now(),
                                message.chatId,
                            ) { rows ->
                                val anchor = rows.getTimestamp("anchor_at")?.toInstant()
                                if (reminderMatchesAnchor(rows.getString("dedupe_key"), anchor)) {
                                    val id = rows.getLong("booking_id")
                                    val visit = rows.getTimestamp("scheduled_at").toInstant()
                                    val zone = resolveBookingDisplayZoneId(rows.getString("timezone"))
                                    val text =
                                        buildReminderText(
                                            id,
                                            rows.getInt("display_number").takeUnless { rows.wasNull() },
                                            visit,
                                            zone,
                                            rows.getString("venue_name"),
                                            rows.getInt("party_size").takeUnless { rows.wasNull() },
                                            rows.reminderDeadline(visit),
                                        )
                                    ReminderTarget(id, visit, zone, text)
                                } else {
                                    null
                                }
                            }.singleOrNull()
                        } else {
                            null
                        }
                    if (target != null && !markBookingReminderDispatchStarted(ds, message, now())) return@use null
                    val active =
                        connection.prepareStatement(
                            "SELECT id FROM telegram_outbox WHERE id = ? AND chat_id = ? " +
                                "AND status = 'SENDING' AND attempts = ? FOR UPDATE",
                        ).use {
                            it.setLong(1, message.id)
                            it.setLong(2, message.chatId)
                            it.setInt(3, message.attempts)
                            it.executeQuery().use { rows -> rows.next() }
                        }
                    if (!active) return@use null
                    // Recheck after rate limiting, lock waits and the independent attempt marker, including 429 retries.
                    val dispatchAt = now()
                    val stale = target == null || !dispatchAt.isBefore(target.visit)
                    val localTime = target?.let { dispatchAt.atZone(it.zone).toLocalTime() }
                    val quiet =
                        !stale && localTime != null &&
                            localTime !in REMINDER_QUIET_WINDOW_START..REMINDER_QUIET_WINDOW_END
                    val result = if (!stale && !quiet) send(target.bookingId, target.text) else null
                    if (result == null || result is TelegramCallResult.Success) {
                        val accepted = result is TelegramCallResult.Success
                        val processed = Timestamp.from(now())
                        connection.prepareStatement(
                            "UPDATE telegram_outbox SET status = ?, processed_at = ?, " +
                                "last_error = ?, next_attempt_at = NULL WHERE id = ?",
                        ).use {
                            it.setString(1, if (accepted) "SENT" else "FAILED")
                            it.setTimestamp(2, processed)
                            val reason = if (quiet) "BOOKING_REMINDER_QUIET_HOURS" else "BOOKING_REMINDER_STALE"
                            it.setString(3, if (accepted) null else reason)
                            it.setLong(4, message.id)
                            it.executeUpdate()
                        }
                        if (!accepted) {
                            connection.write(
                                "UPDATE booking_reminders SET status = ?, updated_at = ? WHERE id = ? " +
                                    "AND policy_version = 'M7C' AND status IN ('PENDING', 'QUEUED')",
                                if (quiet) "SKIPPED" else "CANCELED",
                                processed,
                                reminderId,
                            )
                        } else {
                            connection.prepareStatement(
                                "UPDATE booking_reminders SET status = 'SENT', sent_at = ?, " +
                                    "updated_at = ? WHERE id = ?",
                            ).use {
                                it.setTimestamp(1, processed)
                                it.setTimestamp(2, processed)
                                it.setLong(3, reminderId)
                                it.executeUpdate()
                            }
                        }
                        connection.commit()
                    } else if (result == TelegramCallResult.TrafficDenied ||
                        result is TelegramCallResult.Failure &&
                        (
                            result.errorCode != null ||
                                result.origin == TelegramCallResult.Failure.Origin.LOCAL_ENVELOPE_VALIDATION
                        )
                    ) {
                        // A definitive negative outcome permits a replacement for a changed schedule.
                        connection.prepareStatement("UPDATE telegram_outbox SET processed_at = NULL WHERE id = ?").use {
                            it.setLong(1, message.id)
                            it.executeUpdate()
                        }
                        connection.commit()
                    }
                    result
                } finally {
                    connection.rollback()
                }
            }
        }

    // Commit the start marker independently while the parent lock is held.
    private fun markBookingReminderDispatchStarted(
        ds: DataSource,
        message: TelegramOutboxMessage,
        now: Instant,
    ): Boolean =
        ds.connection.use { connection ->
            connection.prepareStatement(
                "UPDATE telegram_outbox SET processed_at = ? " +
                    "WHERE id = ? AND status = 'SENDING' AND attempts = ? AND processed_at IS NULL",
            ).use {
                it.setTimestamp(1, Timestamp.from(now))
                it.setLong(2, message.id)
                it.setInt(3, message.attempts)
                it.executeUpdate() == 1
            }
        }

    suspend fun releaseUnsent(message: TelegramOutboxMessage) {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                val sql =
                    """UPDATE telegram_outbox SET status = 'NEW', attempts = attempts - 1, next_attempt_at = NULL
                       WHERE id = ? AND status = 'SENDING' AND attempts = ?"""
                connection.prepareStatement(sql).use { statement ->
                    statement.setLong(1, message.id)
                    statement.setInt(2, message.attempts)
                    statement.executeUpdate()
                }
            }
        }
    }

    suspend fun markSent(
        id: Long,
        processedAt: Instant,
        staffCallNoChange: Boolean = false,
    ) {
        updateStatus(
            id = id,
            status = TelegramOutboxStatus.SENT,
            processedAt = processedAt,
            lastError = STAFF_CALL_TELEGRAM_NO_CHANGE.takeIf { staffCallNoChange },
            nextAttemptAt = null,
        )
    }

    suspend fun markFailed(
        id: Long,
        status: TelegramOutboxStatus,
        lastError: String?,
        processedAt: Instant?,
        nextAttemptAt: Instant?,
        expectedAttempts: Int? = null,
    ) {
        updateStatus(
            id = id,
            status = status,
            processedAt = processedAt,
            lastError = lastError,
            nextAttemptAt = nextAttemptAt,
            expectedAttempts = expectedAttempts,
        )
    }

    suspend fun queueDepth(): Long {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT COUNT(*) AS depth
                        FROM telegram_outbox
                        WHERE status != ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, TelegramOutboxStatus.SENT.name)
                        statement.executeQuery().use { resultSet ->
                            if (resultSet.next()) {
                                resultSet.getLong("depth")
                            } else {
                                0L
                            }
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("queueDepth", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("queueDepth", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun updateStaffChatOrderMessageId(
        orderId: Long,
        chatId: Long,
        messageId: Long,
    ) {
        if (!allowsOutboundChat(chatId)) return
        val ds = dataSource ?: throw DatabaseUnavailableException()
        withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    if (!isProductOrderStaffChatAuthorized(connection, orderId, chatId)) return@use
                    connection.prepareStatement(
                        """
                        UPDATE telegram_staff_chat_order_messages
                        SET message_id = ?, updated_at = CURRENT_TIMESTAMP
                        WHERE order_id = ? AND chat_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, messageId)
                        statement.setLong(2, orderId)
                        statement.setLong(3, chatId)
                        statement.executeUpdate()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("updateStaffChatOrderMessageId", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("updateStaffChatOrderMessageId", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun enqueueStaffChatOrderFallback(
        orderId: Long,
        chatId: Long,
        payloadJson: String,
        sourceEnvelopeId: Long,
    ) {
        if (!allowsOutboundChat(chatId)) return
        val ds = dataSource ?: throw DatabaseUnavailableException()
        withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        if (!isProductOrderStaffChatAuthorized(connection, orderId, chatId)) {
                            connection.rollback()
                            return@use
                        }
                        val active =
                            connection.prepareStatement(
                                "SELECT id FROM telegram_outbox WHERE id=? AND chat_id=? " +
                                    "AND status='SENDING' FOR UPDATE",
                            ).use {
                                it.setLong(1, sourceEnvelopeId)
                                it.setLong(2, chatId)
                                it.executeQuery().use { rows -> rows.next() }
                            }
                        val dedupeKey = "$STAFF_ORDER_FALLBACK_DEDUPE_PREFIX$sourceEnvelopeId"
                        if (!active || findOutboxEnvelope(connection, dedupeKey) != null) {
                            connection.rollback()
                            return@use
                        }
                        val outboxId =
                            connection.prepareStatement(
                                """
                                INSERT INTO telegram_outbox (chat_id, method, payload_json, dedupe_key)
                                VALUES (?, ?, ?, ?)
                                """.trimIndent(),
                                java.sql.Statement.RETURN_GENERATED_KEYS,
                            ).use { statement ->
                                statement.setLong(1, chatId)
                                statement.setString(2, "sendMessage")
                                statement.setString(3, payloadJson)
                                statement.setString(4, dedupeKey)
                                statement.executeUpdate()
                                statement.generatedKeys.use { keys ->
                                    if (keys.next()) {
                                        keys.getLong(1)
                                    } else {
                                        error("telegram_outbox id was not generated")
                                    }
                                }
                            }
                        connection.prepareStatement(
                            """
                            INSERT INTO telegram_staff_chat_order_outbox_links (outbox_id, order_id)
                            VALUES (?, ?)
                            """.trimIndent(),
                        ).use { statement ->
                            statement.setLong(1, outboxId)
                            statement.setLong(2, orderId)
                            statement.executeUpdate()
                        }
                        connection.commit()
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = true
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("enqueueStaffChatOrderFallback", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("enqueueStaffChatOrderFallback", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun isProductRecipientAuthorized(
        connection: Connection,
        chatId: Long,
    ): Boolean {
        if (!trafficPolicy.productMode) return connection.permitsTelegramAddress(chatId)
        val sql =
            if (chatId > 0) {
                "SELECT 1 FROM users WHERE telegram_subject = ? LIMIT 1 FOR SHARE"
            } else {
                "SELECT 1 FROM venues WHERE staff_chat_id = ? LIMIT 1 FOR SHARE"
            }
        return connection.prepareStatement(sql).use { statement ->
            statement.setLong(1, chatId)
            statement.executeQuery().use { resultSet -> resultSet.next() }
        }
    }

    private fun isProductGenericEnqueueRecipientAuthorized(
        connection: Connection,
        chatId: Long,
    ): Boolean {
        if (!trafficPolicy.productMode) return connection.permitsTelegramAddress(chatId)
        if (chatId <= 0) return false
        return connection.prepareStatement(
            "SELECT 1 FROM users WHERE telegram_subject = ? LIMIT 1 FOR SHARE",
        ).use { statement ->
            statement.setLong(1, chatId)
            statement.executeQuery().use { resultSet -> resultSet.next() }
        }
    }

    private fun isProductVenueStaffChatAuthorized(
        connection: Connection,
        venueId: Long,
        chatId: Long,
    ): Boolean {
        if (!trafficPolicy.productMode) return connection.permitsTelegramAddress(chatId)
        return connection.prepareStatement(
            """
            SELECT 1
            FROM venues
            WHERE id = ?
              AND staff_chat_id = ?
            LIMIT 1
            FOR SHARE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, chatId)
            statement.executeQuery().use { resultSet -> resultSet.next() }
        }
    }

    private fun isProductStrictVenueStaffChatAuthorized(
        connection: Connection,
        venueId: Long,
        chatId: Long,
    ): Boolean {
        if (!trafficPolicy.productMode) return connection.permitsTelegramAddress(chatId)
        return connection.prepareStatement(
            """
            SELECT 1
            FROM venues
            WHERE id = ?
              AND staff_chat_id = ?
            LIMIT 1
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, chatId)
            statement.executeQuery().use { resultSet -> resultSet.next() }
        }
    }

    private fun isProductOrderStaffChatAuthorized(
        connection: Connection,
        orderId: Long,
        chatId: Long,
    ): Boolean {
        if (!trafficPolicy.productMode) return connection.permitsTelegramAddress(chatId)
        return connection.prepareStatement(
            """
            SELECT 1
            FROM telegram_staff_chat_order_messages live_message
            JOIN venues live_venue ON live_venue.id = live_message.venue_id
            WHERE live_message.order_id = ?
              AND live_message.chat_id = ?
              AND live_venue.staff_chat_id = ?
            LIMIT 1
            FOR SHARE OF live_venue
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, orderId)
            statement.setLong(2, chatId)
            statement.setLong(3, chatId)
            statement.executeQuery().use { resultSet -> resultSet.next() }
        }
    }

    private suspend fun updateStatus(
        id: Long,
        status: TelegramOutboxStatus,
        processedAt: Instant?,
        lastError: String?,
        nextAttemptAt: Instant?,
        expectedAttempts: Int? = null,
    ) {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val sql =
                        """
                        UPDATE telegram_outbox
                        SET status = ?, processed_at = ?, last_error = ?, next_attempt_at = ?
                        WHERE id = ? AND status = 'SENDING'${if (expectedAttempts == null) "" else " AND attempts = ?"}
                        """.trimIndent()
                    connection.prepareStatement(sql).use { statement ->
                        statement.setString(1, status.name)
                        if (processedAt != null) {
                            statement.setTimestamp(2, Timestamp.from(processedAt))
                        } else {
                            statement.setNull(2, java.sql.Types.TIMESTAMP)
                        }
                        if (lastError != null) {
                            statement.setString(3, lastError)
                        } else {
                            statement.setNull(3, java.sql.Types.VARCHAR)
                        }
                        if (nextAttemptAt != null) {
                            statement.setTimestamp(4, Timestamp.from(nextAttemptAt))
                        } else {
                            statement.setNull(4, java.sql.Types.TIMESTAMP)
                        }
                        statement.setLong(5, id)
                        expectedAttempts?.let { statement.setInt(6, it) }
                        statement.executeUpdate()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                logFailure("updateStatus", e)
                throw DatabaseUnavailableException()
            } catch (e: Throwable) {
                logFailure("updateStatus", e)
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun logFailure(
        action: String,
        throwable: Throwable,
    ) {
        logger.warn(
            "Telegram outbox operation failed operation={} error_type={}",
            action,
            throwable::class.simpleName ?: "unknown",
        )
    }

    private fun allowsOutboundChat(chatId: Long): Boolean =
        trafficPolicy.allowsOutboundChat(chatId) && maintenancePolicy.allowsOutboundChat(chatId)
}
