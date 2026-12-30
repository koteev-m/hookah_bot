package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.analytics.AnalyticsChannel
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.OrderChanges
import com.hookah.platform.backend.miniapp.venue.DutyAccess
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.seating.lockSeatingVenue
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.telegram.BillPaymentMethod
import com.hookah.platform.backend.telegram.StaffCallReason
import com.hookah.platform.backend.telegram.billPaymentMethodLabel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.Locale
import javax.sql.DataSource

private val ACTIVE_STAFF_CALL_WINDOW: Duration = Duration.ofHours(24)

// Only the authorized venue queue must retain the way to finish an expired QR obligation.
private val blockingQrCall =
    """
    OR EXISTS (
        SELECT 1 FROM table_sessions s
        WHERE s.id = sc.table_session_id AND s.venue_id = sc.venue_id AND s.table_id = sc.table_id
          AND s.status = 'ACTIVE' AND s.ended_at IS NULL AND s.expires_at <= CURRENT_TIMESTAMP
          AND NOT EXISTS (SELECT 1 FROM table_seatings x WHERE x.table_session_id = s.id)
    )
    """.trimIndent()

class StaffCallRepository(
    private val dataSource: DataSource?,
    private val checkpoint: (String, Connection) -> Unit = { _, _ -> },
    clock: Clock? = null,
    private val changes: OrderChanges? = null,
) {
    private val serviceClock = clock ?: Clock.systemUTC()
    private val useDatabaseClock = clock == null

    private fun Connection.transitionTime(): Instant {
        // PostgreSQL timestamps the audit on a separate transaction. Do not compare it with a JVM clock.
        if (!useDatabaseClock || metaData.databaseProductName != "PostgreSQL") return serviceClock.instant()
        return createStatement().use { statement ->
            statement.executeQuery("SELECT clock_timestamp()").use { rs ->
                check(rs.next())
                rs.getTimestamp(1).toInstant()
            }
        }
    }

    private inline fun <T> DataSource.readQueue(
        venueId: Long,
        viewerId: Long?,
        read: (Connection, VenueRole?) -> T,
    ): T =
        connection.use { connection ->
            // Bot and assistant reads never request staff identities.
            if (viewerId == null) return@use read(connection, null)
            connection.transactionIsolation = Connection.TRANSACTION_REPEATABLE_READ
            connection.isReadOnly = true
            connection.autoCommit = false
            try {
                checkpoint("BEFORE_QUEUE_ACCESS", connection)
                val membership = VenueAccessRepository.findVenueMembership(connection, viewerId, venueId)
                val role = VenueRoleMapping.fromDb(membership?.role) ?: throw ForbiddenException()
                if (VenuePermission.ORDER_QUEUE_VIEW !in VenuePermissions.forRole(role)) throw ForbiddenException()
                read(connection, role)
            } finally {
                connection.rollback()
            }
        }

    suspend fun listHistory(
        venueId: Long,
        userId: Long,
        limit: Int,
        before: StaffCallHistoryCursor?,
    ): StaffCallHistoryPage {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.readQueue(venueId, userId) { connection, role ->
                    if (role != VenueRole.OWNER && role != VenueRole.MANAGER) throw ForbiddenException()
                    connection.readStaffCallHistory(venueId, connection.transitionTime(), limit, before)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listActiveByVenue(
        venueId: Long,
        limit: Int,
        callId: Long? = null,
        viewerId: Long? = null,
        before: StaffCallHistoryCursor? = null,
    ): List<StaffCallQueueItem> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val activeSince = Instant.now().minus(ACTIVE_STAFF_CALL_WINDOW)
        return withContext(Dispatchers.IO) {
            try {
                ds.readQueue(venueId, viewerId) { connection, viewer ->
                    connection.prepareStatement(
                        """
                        SELECT sc.id,
                               sc.table_id,
                               vt.table_number,
                               sc.reason,
                               sc.comment,
                               sc.status,
                               sc.created_at,
                               sc.acknowledged_at, sc.acknowledged_channel,
                               sc.completed_at, sc.completion_kind, sc.completion_channel,
                               sc.cancelled_at, sc.cancellation_kind,
                               sc.order_id,
                               sc.tab_id,
                               sc.payment_method,
                               o.display_number,
                               t.type AS tab_type,
                               u.guest_display_name
                        FROM staff_calls sc
                        JOIN venue_tables vt ON vt.id = sc.table_id AND vt.venue_id = sc.venue_id
                        LEFT JOIN orders o ON o.id = sc.order_id
                        LEFT JOIN tab t ON t.id = sc.tab_id
                        LEFT JOIN users u ON u.telegram_user_id = sc.created_by_user_id
                        WHERE sc.venue_id = ?
                          AND ((? IS NULL AND sc.status IN ('NEW', 'ACK')
                            AND (sc.created_at >= ? ${if (viewer == null) "" else blockingQrCall}))
                            OR sc.id = ?)
                          ${if (before == null) "" else "AND (sc.created_at < ? OR (sc.created_at = ? AND sc.id < ?))"}
                        ORDER BY sc.created_at DESC, sc.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setObject(2, callId, java.sql.Types.BIGINT)
                        statement.setTimestamp(3, Timestamp.from(activeSince))
                        statement.setObject(4, callId, java.sql.Types.BIGINT)
                        if (before != null) {
                            statement.setTimestamp(5, Timestamp.from(before.time))
                            statement.setTimestamp(6, Timestamp.from(before.time))
                            statement.setLong(7, before.id)
                        }
                        statement.setInt(if (before == null) 5 else 8, limit)
                        val calls = mutableListOf<StaffCallQueueItem>()
                        val rows = mutableListOf<HistoryRow>()
                        statement.executeQuery().use { rs ->
                            while (rs.next()) {
                                calls.add(rs.toStaffCallQueueItem())
                                if (viewer != null && calls.last().status != "NEW") rows.add(rs.historyRow())
                            }
                        }
                        if (rows.isEmpty()) return@withContext calls
                        val facts = rows.associate { it.item.id to it.item }.toMutableMap()
                        if (viewer == VenueRole.OWNER || viewer == VenueRole.MANAGER) {
                            val since = connection.transitionTime().minus(staffCallHistoryWindow)
                            val recent = rows.filter { it.sortAt >= since }
                            connection.withStaffCallActors(venueId, recent).associateByTo(facts) { it.id }
                        }
                        calls.map { it.copy(transitions = facts[it.id]) }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listByGuestTableSession(
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        userId: Long,
        limit: Int,
    ): List<StaffCallQueueItem> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val activeSince = Instant.now().minus(ACTIVE_STAFF_CALL_WINDOW)
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT sc.id,
                               sc.table_id,
                               vt.table_number,
                               sc.reason,
                               sc.comment,
                               sc.status,
                               sc.created_at,
                               sc.order_id,
                               sc.tab_id,
                               sc.payment_method,
                               o.display_number,
                               t.type AS tab_type,
                               u.guest_display_name
                        FROM staff_calls sc
                        JOIN venue_tables vt ON vt.id = sc.table_id
                        LEFT JOIN orders o ON o.id = sc.order_id
                        LEFT JOIN tab t ON t.id = sc.tab_id
                        LEFT JOIN users u ON u.telegram_user_id = sc.created_by_user_id
                        WHERE sc.venue_id = ?
                          AND sc.table_id = ?
                          AND sc.table_session_id = ?
                          AND sc.created_by_user_id = ?
                          AND sc.status IN ('NEW', 'ACK', 'DONE', 'CANCELLED')
                          AND sc.created_at >= ?
                        ORDER BY sc.created_at DESC, sc.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setLong(2, tableId)
                        statement.setLong(3, tableSessionId)
                        statement.setLong(4, userId)
                        statement.setTimestamp(5, Timestamp.from(activeSince))
                        statement.setInt(6, limit)
                        statement.executeQuery().use { rs ->
                            val result = mutableListOf<StaffCallQueueItem>()
                            while (rs.next()) {
                                result.add(rs.toStaffCallQueueItem())
                            }
                            result
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun createStaffCall(
        venueId: Long,
        tableId: Long,
        createdByUserId: Long?,
        reason: StaffCallReason,
        comment: String?,
        tableSessionId: Long? = null,
        orderId: Long? = null,
    ): Long? {
        val ds = dataSource ?: return null
        if (tableSessionId != null) {
            return createGuestStaffCall(venueId, tableId, tableSessionId, createdByUserId, reason, comment, orderId).id
        }
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                val sql =
                    """
                    INSERT INTO staff_calls (
                        venue_id, table_id, table_session_id, created_by_user_id, reason, comment, status, order_id, status_history_complete
                    )
                    VALUES (?, ?, ?, ?, ?, ?, 'NEW', ?, TRUE)
                    RETURNING id
                    """.trimIndent()
                connection.prepareStatement(sql).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, tableId)
                    statement.setNull(3, java.sql.Types.BIGINT)
                    if (createdByUserId != null) {
                        statement.setLong(4, createdByUserId)
                    } else {
                        statement.setNull(4, java.sql.Types.BIGINT)
                    }
                    statement.setString(5, reason.name)
                    statement.setString(6, comment)
                    if (orderId != null) {
                        statement.setLong(7, orderId)
                    } else {
                        statement.setNull(7, java.sql.Types.BIGINT)
                    }
                    statement.executeQuery().use { rs -> if (rs.next()) rs.getLong(1) else null }
                }
            }
        }
    }

    suspend fun createGuestStaffCall(
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        createdByUserId: Long?,
        reason: StaffCallReason,
        comment: String?,
        orderId: Long? = null,
    ): CreatedStaffCall {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    createGuestStaffCall(
                        connection = connection,
                        venueId = venueId,
                        tableId = tableId,
                        tableSessionId = tableSessionId,
                        createdByUserId = createdByUserId,
                        reason = reason,
                        comment = comment,
                        orderId = orderId,
                    )
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun createGuestStaffCall(
        connection: java.sql.Connection,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        createdByUserId: Long?,
        reason: StaffCallReason,
        comment: String?,
        orderId: Long? = null,
    ): CreatedStaffCall {
        return callTransaction(connection) {
            lockActiveCallContext(connection, venueId, tableId, tableSessionId)
            insertGuestStaffCall(
                connection,
                venueId,
                tableId,
                tableSessionId,
                createdByUserId,
                reason,
                comment,
                orderId,
            )
        }
    }

    private fun insertGuestStaffCall(
        connection: Connection,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        createdByUserId: Long?,
        reason: StaffCallReason,
        comment: String?,
        orderId: Long?,
    ): CreatedStaffCall {
        val isH2 = connection.metaData.databaseProductName.contains("H2", ignoreCase = true)
        if (createdByUserId != null) {
            ensureUserExists(connection, createdByUserId, isH2)
        }
        val returningClause = if (isH2) "" else " RETURNING id, created_at"
        val sql =
            """
            INSERT INTO staff_calls (
                venue_id, table_id, table_session_id, created_by_user_id, reason, comment, status, order_id, status_history_complete
            )
            VALUES (?, ?, ?, ?, ?, ?, 'NEW', ?, TRUE)$returningClause
            """.trimIndent()
        val statement =
            if (isH2) {
                connection.prepareStatement(sql, java.sql.Statement.RETURN_GENERATED_KEYS)
            } else {
                connection.prepareStatement(sql)
            }
        return statement.use {
            it.setLong(1, venueId)
            it.setLong(2, tableId)
            it.setLong(3, tableSessionId)
            if (createdByUserId != null) {
                it.setLong(4, createdByUserId)
            } else {
                it.setNull(4, java.sql.Types.BIGINT)
            }
            it.setString(5, reason.name)
            it.setString(6, comment)
            if (orderId != null) {
                it.setLong(7, orderId)
            } else {
                it.setNull(7, java.sql.Types.BIGINT)
            }
            if (isH2) {
                it.executeUpdate()
                it.generatedKeys.use { keys ->
                    if (!keys.next()) {
                        throw DatabaseUnavailableException()
                    }
                    val id = keys.getLong(1)
                    CreatedStaffCall(id = id, createdAt = loadStaffCallCreatedAt(connection, id))
                }
            } else {
                it.executeQuery().use { rs ->
                    if (!rs.next()) {
                        throw DatabaseUnavailableException()
                    }
                    CreatedStaffCall(id = rs.getLong("id"), createdAt = rs.getTimestamp("created_at").toInstant())
                }
            }
        }
    }

    private fun <T> callTransaction(
        connection: Connection,
        operation: () -> T,
    ): T {
        val ownsTransaction = connection.autoCommit
        if (ownsTransaction) connection.autoCommit = false
        try {
            return operation().also {
                checkpoint("BEFORE_COMMIT", connection)
                if (ownsTransaction) connection.commit()
            }
        } catch (e: Exception) {
            if (ownsTransaction) connection.rollback()
            throw e
        } finally {
            if (ownsTransaction) connection.autoCommit = true
        }
    }

    private fun lockActiveCallContext(
        connection: Connection,
        venueId: Long,
        tableId: Long,
        sessionId: Long,
    ) {
        checkpoint("BEFORE_LOCK", connection)
        // Caller-owned order/Platform transactions already hold these same venue/table/session locks.
        lockSeatingVenue(connection, venueId)
        if (connection.rows(
                "SELECT id FROM venue_tables WHERE venue_id = ? AND id = ? AND is_active = TRUE FOR UPDATE",
                venueId,
                tableId,
            ) { it.getLong(1) }.isEmpty()
        ) {
            throw NotFoundException()
        }
        if (connection.rows(
                """
                SELECT id FROM table_sessions WHERE id = ? AND venue_id = ? AND table_id = ?
                AND status = 'ACTIVE' AND ended_at IS NULL AND expires_at > ? FOR UPDATE
                """.trimIndent(),
                sessionId,
                venueId,
                tableId,
                serviceClock.instant(),
            ) { it.getLong(1) }.isEmpty()
        ) {
            throw NotFoundException()
        }
        checkpoint("LOCKED", connection)
    }

    suspend fun countActiveOrderActivity(
        venueId: Long,
        orderId: Long,
    ): Int {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    countActiveOrderActivity(connection, venueId, orderId)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal fun countActiveOrderActivity(
        connection: java.sql.Connection,
        venueId: Long,
        orderId: Long,
    ): Int {
        return connection.prepareStatement(
            """
            SELECT COUNT(*) AS count
            FROM staff_calls
            WHERE venue_id = ?
              AND order_id = ?
              AND status IN ('NEW', 'ACK')
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, orderId)
            statement.executeQuery().use { rs -> if (rs.next()) rs.getInt("count") else 0 }
        }
    }

    suspend fun listOrderActivity(
        venueId: Long,
        orderId: Long,
        includeStaffCallId: Long? = null,
        limit: Int = 5,
    ): List<StaffOrderActivityItem> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT sc.id,
                               sc.reason,
                               sc.comment,
                               sc.status,
                               sc.created_at,
                               sc.tab_id,
                               sc.payment_method,
                               t.type AS tab_type,
                               u.guest_display_name
                        FROM staff_calls sc
                        LEFT JOIN tab t ON t.id = sc.tab_id
                        LEFT JOIN users u ON u.telegram_user_id = sc.created_by_user_id
                        WHERE sc.venue_id = ?
                          AND sc.order_id = ?
                          AND (
                              sc.status IN ('NEW', 'ACK')
                              OR (? IS NOT NULL AND sc.id = ?)
                          )
                        ORDER BY
                          CASE WHEN sc.status IN ('NEW', 'ACK') THEN 0 ELSE 1 END,
                          sc.created_at DESC,
                          sc.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setLong(2, orderId)
                        if (includeStaffCallId != null) {
                            statement.setLong(3, includeStaffCallId)
                            statement.setLong(4, includeStaffCallId)
                        } else {
                            statement.setNull(3, java.sql.Types.BIGINT)
                            statement.setNull(4, java.sql.Types.BIGINT)
                        }
                        statement.setInt(5, limit)
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(rs.toStaffOrderActivityItem())
                                }
                            }
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun completeActiveBillRequestsForOrder(
        venueId: Long,
        orderId: Long,
    ): List<CompletedStaffCallStatusUpdate> =
        resolveActiveCallsForClosedOrder(
            venueId = venueId,
            orderId = orderId,
            billOnly = true,
        )

    suspend fun resolveActiveCallsForClosedOrder(
        venueId: Long,
        orderId: Long,
    ): List<CompletedStaffCallStatusUpdate> =
        resolveActiveCallsForClosedOrder(
            venueId = venueId,
            orderId = orderId,
            billOnly = false,
        )

    private suspend fun resolveActiveCallsForClosedOrder(
        venueId: Long,
        orderId: Long,
        billOnly: Boolean,
    ): List<CompletedStaffCallStatusUpdate> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        checkpoint("BEFORE_LOCK", connection)
                        lockSeatingVenue(connection, venueId)
                        checkpoint("LOCKED", connection)
                        val forUpdateClause =
                            if (connection.metaData.databaseProductName.contains("H2", ignoreCase = true)) {
                                "FOR UPDATE"
                            } else {
                                "FOR UPDATE OF sc"
                            }
                        val tableSessionId =
                            connection.prepareStatement(
                                """
                                SELECT table_session_id
                                FROM orders
                                WHERE id = ?
                                  AND venue_id = ?
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setLong(1, orderId)
                                statement.setLong(2, venueId)
                                statement.executeQuery().use { rs ->
                                    if (rs.next()) {
                                        rs.getNullableLong("table_session_id")
                                    } else {
                                        null
                                    }
                                }
                            }
                        val affectedTables = mutableSetOf<Long>()
                        val activeCalls =
                            connection.prepareStatement(
                                """
                                SELECT sc.id,
                                       sc.table_id,
                                       sc.status,
                                       sc.reason,
                                       sc.comment,
                                       sc.order_id,
                                       sc.tab_id,
                                       sc.payment_method,
                                       o.display_number,
                                       t.type AS tab_type,
                                       vt.table_number,
                                       u.guest_display_name
                                FROM staff_calls sc
                                JOIN venue_tables vt ON vt.id = sc.table_id
                                LEFT JOIN orders o ON o.id = sc.order_id
                                LEFT JOIN tab t ON t.id = sc.tab_id
                                LEFT JOIN users u ON u.telegram_user_id = sc.created_by_user_id
                                WHERE sc.venue_id = ?
                                  AND sc.status IN ('NEW', 'ACK')
                                  AND (
                                      sc.order_id = ?
                                      OR (
                                          ? = FALSE
                                          AND ? IS NOT NULL
                                          AND sc.table_session_id = ?
                                          AND (
                                              sc.order_id IS NULL
                                              OR NOT EXISTS (
                                                  SELECT 1
                                                  FROM orders linked_active_order
                                                  WHERE linked_active_order.id = sc.order_id
                                                    AND linked_active_order.venue_id = sc.venue_id
                                                    AND linked_active_order.status = 'ACTIVE'
                                              )
                                          )
                                          AND NOT EXISTS (
                                              SELECT 1
                                              FROM orders other_active_order
                                              WHERE other_active_order.venue_id = sc.venue_id
                                                AND other_active_order.table_session_id = sc.table_session_id
                                                AND other_active_order.status = 'ACTIVE'
                                                AND other_active_order.id <> ?
                                          )
                                      )
                                  )
                                  AND (? = FALSE OR sc.reason = 'BILL')
                                ORDER BY sc.created_at DESC, sc.id DESC
                                $forUpdateClause
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setLong(1, venueId)
                                statement.setLong(2, orderId)
                                statement.setBoolean(3, billOnly)
                                if (tableSessionId != null) {
                                    statement.setLong(4, tableSessionId)
                                    statement.setLong(5, tableSessionId)
                                } else {
                                    statement.setNull(4, java.sql.Types.BIGINT)
                                    statement.setNull(5, java.sql.Types.BIGINT)
                                }
                                statement.setLong(6, orderId)
                                statement.setBoolean(7, billOnly)
                                statement.executeQuery().use { rs ->
                                    buildList {
                                        while (rs.next()) {
                                            affectedTables += rs.getLong("table_id")
                                            val fromStatus =
                                                StaffCallStatus.fromDb(rs.getString("status"))
                                                    ?: StaffCallStatus.NEW
                                            val reason =
                                                runCatching { StaffCallReason.valueOf(rs.getString("reason")) }
                                                    .getOrDefault(StaffCallReason.OTHER)
                                            val nextStatus =
                                                if (reason == StaffCallReason.BILL) {
                                                    StaffCallStatus.DONE
                                                } else {
                                                    StaffCallStatus.CANCELLED
                                                }
                                            add(
                                                CompletedStaffCallStatusUpdate(
                                                    fromStatus = fromStatus,
                                                    result =
                                                        StaffCallStatusUpdateResult(
                                                            staffCallId = rs.getLong("id"),
                                                            status = nextStatus,
                                                            applied = true,
                                                            tableNumber = rs.getInt("table_number"),
                                                            reason = reason,
                                                            comment = rs.getString("comment"),
                                                            orderId = rs.getNullableLong("order_id"),
                                                            tabId = rs.getNullableLong("tab_id"),
                                                            paymentMethod =
                                                                rs.getString("payment_method")
                                                                    ?.toBillPaymentMethod(),
                                                            orderDisplayLabel =
                                                                orderDisplayLabel(
                                                                    displayNumber =
                                                                        rs.getNullableInt("display_number"),
                                                                    orderId = rs.getNullableLong("order_id"),
                                                                ),
                                                            tabDisplayLabel = tabDisplayLabel(rs.getString("tab_type")),
                                                            guestDisplayName = rs.getString("guest_display_name"),
                                                        ),
                                                ),
                                            )
                                        }
                                    }
                                }
                            }
                        if (activeCalls.isEmpty()) {
                            connection.commit()
                            return@use emptyList()
                        }
                        activeCalls.forEach { completion ->
                            val updated =
                                connection.prepareStatement(
                                    """
                                    UPDATE staff_calls
                                    SET status = ?
                                    WHERE id = ?
                                      AND venue_id = ?
                                      AND status IN ('NEW', 'ACK')
                                    """.trimIndent(),
                                ).use { statement ->
                                    statement.setString(1, completion.result.status.dbValue)
                                    statement.setLong(2, completion.result.staffCallId)
                                    statement.setLong(3, venueId)
                                    statement.executeUpdate()
                                }
                            if (updated != 1) {
                                runCatching { connection.rollback() }
                                throw DatabaseUnavailableException()
                            }
                            recordCallTiming(
                                connection,
                                completion.result.staffCallId,
                                completion.result.status,
                                "ORDER_CLOSED",
                                AnalyticsChannel.UNKNOWN,
                            )
                        }
                        checkpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        affectedTables.forEach { changes?.committed(venueId, it, callsOnly = true) }
                        activeCalls
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun createGuestBillRequest(
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        tabId: Long,
        orderId: Long,
        createdByUserId: Long,
        paymentMethod: BillPaymentMethod,
    ): CreatedGuestBillRequest {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        val created =
                            createGuestBillRequest(
                                connection = connection,
                                venueId = venueId,
                                tableId = tableId,
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                orderId = orderId,
                                createdByUserId = createdByUserId,
                                paymentMethod = paymentMethod,
                            )
                        connection.commit()
                        created
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun createGuestBillRequest(
        connection: java.sql.Connection,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        tabId: Long,
        orderId: Long,
        createdByUserId: Long,
        paymentMethod: BillPaymentMethod,
    ): CreatedGuestBillRequest {
        val isH2 = connection.metaData.databaseProductName.contains("H2", ignoreCase = true)
        lockActiveCallContext(connection, venueId, tableId, tableSessionId)
        ensureUserExists(connection, createdByUserId, isH2)
        val existing =
            connection.prepareStatement(
                """
                SELECT id, created_at, status, payment_method
                FROM staff_calls
                WHERE venue_id = ?
                  AND table_session_id = ?
                  AND tab_id = ?
                  AND order_id = ?
                  AND reason = 'BILL'
                  AND status IN ('NEW', 'ACK')
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, tableSessionId)
                statement.setLong(3, tabId)
                statement.setLong(4, orderId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        CreatedGuestBillRequest(
                            id = rs.getLong("id"),
                            createdAt = rs.getTimestamp("created_at").toInstant(),
                            status = StaffCallStatus.fromDb(rs.getString("status")) ?: StaffCallStatus.NEW,
                            paymentMethod = rs.getString("payment_method")?.toBillPaymentMethod() ?: paymentMethod,
                            alreadyActive = true,
                        )
                    } else {
                        null
                    }
                }
            }
        if (existing != null) {
            return existing
        }
        return if (isH2) {
            insertGuestBillRequestH2(
                connection = connection,
                venueId = venueId,
                tableId = tableId,
                tableSessionId = tableSessionId,
                tabId = tabId,
                orderId = orderId,
                createdByUserId = createdByUserId,
                paymentMethod = paymentMethod,
            )
        } else {
            insertGuestBillRequestPostgres(
                connection = connection,
                venueId = venueId,
                tableId = tableId,
                tableSessionId = tableSessionId,
                tabId = tabId,
                orderId = orderId,
                createdByUserId = createdByUserId,
                paymentMethod = paymentMethod,
            )
        }
    }

    private fun loadStaffCallCreatedAt(
        connection: java.sql.Connection,
        staffCallId: Long,
    ): Instant =
        connection.prepareStatement("SELECT created_at FROM staff_calls WHERE id = ?").use { select ->
            select.setLong(1, staffCallId)
            select.executeQuery().use { rs ->
                if (rs.next()) {
                    rs.getTimestamp("created_at")?.toInstant() ?: Instant.now()
                } else {
                    Instant.now()
                }
            }
        }

    private fun insertGuestBillRequestPostgres(
        connection: java.sql.Connection,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        tabId: Long,
        orderId: Long,
        createdByUserId: Long,
        paymentMethod: BillPaymentMethod,
    ): CreatedGuestBillRequest {
        val sql =
            """
            INSERT INTO staff_calls (
                venue_id, table_id, table_session_id, created_by_user_id, reason, comment, status,
                order_id, tab_id, payment_method, status_history_complete
            )
            VALUES (?, ?, ?, ?, 'BILL', NULL, 'NEW', ?, ?, ?, TRUE)
            RETURNING id, created_at
            """.trimIndent()
        return connection.prepareStatement(sql).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableId)
            statement.setLong(3, tableSessionId)
            statement.setLong(4, createdByUserId)
            statement.setLong(5, orderId)
            statement.setLong(6, tabId)
            statement.setString(7, paymentMethod.name)
            statement.executeQuery().use { rs ->
                if (rs.next()) {
                    CreatedGuestBillRequest(
                        id = rs.getLong("id"),
                        createdAt = rs.getTimestamp("created_at").toInstant(),
                        status = StaffCallStatus.NEW,
                        paymentMethod = paymentMethod,
                        alreadyActive = false,
                    )
                } else {
                    throw DatabaseUnavailableException()
                }
            }
        }
    }

    private fun insertGuestBillRequestH2(
        connection: java.sql.Connection,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        tabId: Long,
        orderId: Long,
        createdByUserId: Long,
        paymentMethod: BillPaymentMethod,
    ): CreatedGuestBillRequest {
        val sql =
            """
            INSERT INTO staff_calls (
                venue_id, table_id, table_session_id, created_by_user_id, reason, comment, status,
                order_id, tab_id, payment_method, status_history_complete
            )
            VALUES (?, ?, ?, ?, 'BILL', NULL, 'NEW', ?, ?, ?, TRUE)
            """.trimIndent()
        return connection.prepareStatement(sql, Statement.RETURN_GENERATED_KEYS).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableId)
            statement.setLong(3, tableSessionId)
            statement.setLong(4, createdByUserId)
            statement.setLong(5, orderId)
            statement.setLong(6, tabId)
            statement.setString(7, paymentMethod.name)
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                if (!keys.next()) {
                    throw DatabaseUnavailableException()
                }
                val id = keys.getLong(1)
                val createdAt =
                    connection.prepareStatement("SELECT created_at FROM staff_calls WHERE id = ?").use { select ->
                        select.setLong(1, id)
                        select.executeQuery().use { rs ->
                            if (rs.next()) {
                                rs.getTimestamp("created_at")?.toInstant() ?: Instant.now()
                            } else {
                                Instant.now()
                            }
                        }
                    }
                CreatedGuestBillRequest(
                    id = id,
                    createdAt = createdAt,
                    status = StaffCallStatus.NEW,
                    paymentMethod = paymentMethod,
                    alreadyActive = false,
                )
            }
        }
    }

    private fun ensureUserExists(
        connection: java.sql.Connection,
        userId: Long,
        isH2: Boolean,
    ) {
        val sql =
            if (isH2) {
                """
                MERGE INTO users (telegram_user_id)
                KEY (telegram_user_id)
                VALUES (?)
                """.trimIndent()
            } else {
                """
                INSERT INTO users (telegram_user_id)
                VALUES (?)
                ON CONFLICT (telegram_user_id) DO NOTHING
                """.trimIndent()
            }
        connection.prepareStatement(sql).use { statement ->
            statement.setLong(1, userId)
            statement.executeUpdate()
        }
    }

    private fun recordCallTiming(
        connection: Connection,
        callId: Long,
        status: StaffCallStatus,
        kind: String,
        channel: AnalyticsChannel,
    ) {
        val now = connection.transitionTime().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
        val assignments =
            when (status) {
                StaffCallStatus.ACK -> "acknowledged_at = ?, acknowledged_channel = ?"
                StaffCallStatus.DONE -> "completed_at = ?, completion_kind = ?, completion_channel = ?"
                StaffCallStatus.CANCELLED -> "cancelled_at = ?, cancellation_kind = ?"
                StaffCallStatus.NEW -> error("Creation is not a handling transition")
            }
        connection.prepareStatement("UPDATE staff_calls SET $assignments WHERE id = ?").use {
            it.setObject(1, now)
            it.setString(2, if (status == StaffCallStatus.ACK) channel.name else kind)
            if (status == StaffCallStatus.DONE) {
                it.setString(3, channel.name)
                it.setLong(4, callId)
            } else {
                it.setLong(3, callId)
            }
            check(it.executeUpdate() == 1)
        }
    }

    suspend fun ackStaffCall(
        venueId: Long,
        staffCallId: Long,
        actorUserId: Long,
        channel: AnalyticsChannel = AnalyticsChannel.UNKNOWN,
        staffChatId: Long? = null,
    ): StaffCallStatusUpdateResult? =
        updateStaffCallStatus(
            venueId = venueId,
            staffCallId = staffCallId,
            expectedCurrentStatus = StaffCallStatus.NEW,
            nextStatus = StaffCallStatus.ACK,
            actorUserId = actorUserId,
            channel = channel,
            staffChatId = staffChatId,
        )

    suspend fun doneStaffCall(
        venueId: Long,
        staffCallId: Long,
        actorUserId: Long,
        channel: AnalyticsChannel = AnalyticsChannel.UNKNOWN,
        staffChatId: Long? = null,
    ): StaffCallStatusUpdateResult? =
        updateStaffCallStatus(
            venueId = venueId,
            staffCallId = staffCallId,
            expectedCurrentStatus = StaffCallStatus.ACK,
            nextStatus = StaffCallStatus.DONE,
            actorUserId = actorUserId,
            channel = channel,
            staffChatId = staffChatId,
        )

    private fun Connection.requireStaffCallChatAuthority(
        venueId: Long,
        actorUserId: Long,
        chatId: Long,
    ) {
        if (chatId >= 0) throw ForbiddenException()
        val lock = if (metaData.databaseProductName == "PostgreSQL") "FOR SHARE OF vm" else "FOR UPDATE"
        val role =
            prepareStatement(
                """
                SELECT vm.role FROM venue_members vm
                JOIN venues v ON v.id = vm.venue_id
                WHERE vm.venue_id = ? AND vm.user_id = ? AND v.staff_chat_id = ? AND v.status <> 'DELETED'
                $lock
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, actorUserId)
                statement.setLong(3, chatId)
                statement.executeQuery().use { rs -> if (rs.next()) VenueRoleMapping.fromDb(rs.getString(1)) else null }
            }
        if (role == null || VenuePermission.ORDER_STATUS_UPDATE !in VenuePermissions.forRole(role) ||
            !DutyAccess.read(this, actorUserId, venueId).canWork
        ) {
            throw ForbiddenException()
        }
    }

    private suspend fun updateStaffCallStatus(
        venueId: Long,
        staffCallId: Long,
        expectedCurrentStatus: StaffCallStatus,
        nextStatus: StaffCallStatus,
        actorUserId: Long,
        channel: AnalyticsChannel = AnalyticsChannel.UNKNOWN,
        staffChatId: Long? = null,
    ): StaffCallStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        checkpoint("BEFORE_LOCK", connection)
                        lockSeatingVenue(connection, venueId)
                        checkpoint("LOCKED", connection)
                        if (staffChatId != null) {
                            connection.requireStaffCallChatAuthority(venueId, actorUserId, staffChatId)
                        } else if (channel == AnalyticsChannel.MINIAPP) {
                            DutyAccess.read(connection, actorUserId, venueId).requireOperational()
                        }
                        val forUpdateClause =
                            if (connection.metaData.databaseProductName.contains("H2", ignoreCase = true)) {
                                "FOR UPDATE"
                            } else {
                                "FOR UPDATE OF sc"
                            }
                        val (current, tableId) =
                            connection.prepareStatement(
                                """
                                SELECT sc.table_id,
                                       sc.status,
                                       sc.reason,
                                       sc.comment,
                                       sc.order_id,
                                       sc.tab_id,
                                       sc.payment_method,
                                       o.display_number,
                                       t.type AS tab_type,
                                       vt.table_number,
                                       u.guest_display_name
                                FROM staff_calls sc
                                JOIN venue_tables vt ON vt.id = sc.table_id
                                LEFT JOIN orders o ON o.id = sc.order_id
                                LEFT JOIN tab t ON t.id = sc.tab_id
                                LEFT JOIN users u ON u.telegram_user_id = sc.created_by_user_id
                                WHERE sc.id = ?
                                  AND sc.venue_id = ?
                                $forUpdateClause
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setLong(1, staffCallId)
                                statement.setLong(2, venueId)
                                statement.executeQuery().use { rs ->
                                    if (!rs.next()) {
                                        return@use null
                                    }
                                    val status = StaffCallStatus.fromDb(rs.getString("status")) ?: return@use null
                                    val reason =
                                        runCatching { StaffCallReason.valueOf(rs.getString("reason")) }
                                            .getOrDefault(StaffCallReason.OTHER)
                                    StaffCallStatusUpdateResult(
                                        staffCallId = staffCallId,
                                        status = status,
                                        applied = false,
                                        tableNumber = rs.getInt("table_number"),
                                        reason = reason,
                                        comment = rs.getString("comment"),
                                        orderId = rs.getNullableLong("order_id"),
                                        tabId = rs.getNullableLong("tab_id"),
                                        paymentMethod = rs.getString("payment_method")?.toBillPaymentMethod(),
                                        orderDisplayLabel =
                                            orderDisplayLabel(
                                                displayNumber = rs.getNullableInt("display_number"),
                                                orderId = rs.getNullableLong("order_id"),
                                            ),
                                        tabDisplayLabel = tabDisplayLabel(rs.getString("tab_type")),
                                        guestDisplayName = rs.getString("guest_display_name"),
                                    ) to rs.getLong("table_id")
                                }
                            } ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        if (current.status != expectedCurrentStatus) {
                            runCatching { connection.rollback() }
                            return@use current
                        }
                        val updated =
                            connection.prepareStatement(
                                """
                                UPDATE staff_calls
                                SET status = ?
                                WHERE id = ?
                                  AND venue_id = ?
                                  AND status = ?
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setString(1, nextStatus.dbValue)
                                statement.setLong(2, staffCallId)
                                statement.setLong(3, venueId)
                                statement.setString(4, expectedCurrentStatus.dbValue)
                                statement.executeUpdate()
                            }
                        if (updated != 1) {
                            runCatching { connection.rollback() }
                            return@use current
                        }
                        recordCallTiming(connection, staffCallId, nextStatus, "OPERATOR", channel)
                        checkpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, tableId, callsOnly = true)
                        current.copy(status = nextStatus, applied = true)
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }
}

data class CreatedStaffCall(
    val id: Long,
    val createdAt: Instant,
)

data class CreatedGuestBillRequest(
    val id: Long,
    val createdAt: Instant,
    val status: StaffCallStatus,
    val paymentMethod: BillPaymentMethod,
    val alreadyActive: Boolean,
)

data class StaffCallQueueItem(
    val id: Long,
    val tableId: Long,
    val tableNumber: Int,
    val reason: String,
    val comment: String?,
    val status: String,
    val createdAt: Instant,
    val orderId: Long? = null,
    val tabId: Long? = null,
    val paymentMethod: BillPaymentMethod? = null,
    val paymentMethodLabel: String? = paymentMethod?.let { billPaymentMethodLabel(it) },
    val orderDisplayLabel: String? = null,
    val tabDisplayLabel: String? = null,
    val guestDisplayName: String? = null,
    val transitions: StaffCallHistoryItem? = null,
)

data class StaffOrderActivityItem(
    val staffCallId: Long,
    val reason: StaffCallReason,
    val comment: String?,
    val status: StaffCallStatus,
    val createdAt: Instant,
    val tabId: Long? = null,
    val paymentMethod: BillPaymentMethod? = null,
    val tabDisplayLabel: String? = null,
    val guestDisplayName: String? = null,
)

enum class StaffCallStatus(
    val dbValue: String,
) {
    NEW("NEW"),
    ACK("ACK"),
    DONE("DONE"),
    CANCELLED("CANCELLED"),
    ;

    companion object {
        fun fromDb(raw: String?): StaffCallStatus? =
            values().firstOrNull { it.dbValue.equals(raw?.trim(), ignoreCase = true) }
    }
}

data class StaffCallStatusUpdateResult(
    val staffCallId: Long,
    val status: StaffCallStatus,
    val applied: Boolean,
    val tableNumber: Int,
    val reason: StaffCallReason,
    val comment: String?,
    val orderId: Long? = null,
    val tabId: Long? = null,
    val paymentMethod: BillPaymentMethod? = null,
    val orderDisplayLabel: String? = null,
    val tabDisplayLabel: String? = null,
    val guestDisplayName: String? = null,
)

data class CompletedStaffCallStatusUpdate(
    val fromStatus: StaffCallStatus,
    val result: StaffCallStatusUpdateResult,
)

private fun ResultSet.toStaffCallQueueItem(): StaffCallQueueItem {
    val orderId = getNullableLong("order_id")
    val tabType = getString("tab_type")
    val paymentMethod = getString("payment_method")?.toBillPaymentMethod()
    return StaffCallQueueItem(
        id = getLong("id"),
        tableId = getLong("table_id"),
        tableNumber = getInt("table_number"),
        reason = getString("reason"),
        comment = getString("comment"),
        status = getString("status"),
        createdAt = getTimestamp("created_at").toInstant(),
        orderId = orderId,
        tabId = getNullableLong("tab_id"),
        paymentMethod = paymentMethod,
        orderDisplayLabel =
            orderDisplayLabel(
                displayNumber = getNullableInt("display_number"),
                orderId = orderId,
            ),
        tabDisplayLabel = tabDisplayLabel(tabType),
        guestDisplayName = getString("guest_display_name"),
    )
}

private fun ResultSet.toStaffOrderActivityItem(): StaffOrderActivityItem {
    val reason =
        runCatching { StaffCallReason.valueOf(getString("reason")) }
            .getOrDefault(StaffCallReason.OTHER)
    val status = StaffCallStatus.fromDb(getString("status")) ?: StaffCallStatus.NEW
    return StaffOrderActivityItem(
        staffCallId = getLong("id"),
        reason = reason,
        comment = getString("comment"),
        status = status,
        createdAt = getTimestamp("created_at").toInstant(),
        tabId = getNullableLong("tab_id"),
        paymentMethod = getString("payment_method")?.toBillPaymentMethod(),
        tabDisplayLabel = tabDisplayLabel(getString("tab_type")),
        guestDisplayName = getString("guest_display_name"),
    )
}

private fun ResultSet.getNullableLong(column: String): Long? {
    val value = getLong(column)
    return if (wasNull()) null else value
}

private fun ResultSet.getNullableInt(column: String): Int? {
    val value = getInt(column)
    return if (wasNull()) null else value
}

private fun String.toBillPaymentMethod(): BillPaymentMethod? =
    runCatching { BillPaymentMethod.valueOf(trim().uppercase(Locale.ROOT)) }.getOrNull()

private fun orderDisplayLabel(
    displayNumber: Int?,
    orderId: Long?,
): String? =
    when {
        displayNumber != null -> "Заказ №$displayNumber"
        orderId != null -> "Заказ #$orderId"
        else -> null
    }

private fun tabDisplayLabel(tabType: String?): String? =
    when (tabType?.uppercase(Locale.ROOT)) {
        "PERSONAL" -> "Личный счёт"
        "SHARED" -> "Общий счёт"
        else -> null
    }
