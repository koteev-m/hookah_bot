package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.analytics.AnalyticsEventRecord
import com.hookah.platform.backend.analytics.AnalyticsEventRepository
import com.hookah.platform.backend.analytics.analyticsCorrelationPayload
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.VisitGenerationChangedException
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant
import javax.sql.DataSource

// Shared with the hall projection. The outer table_sessions alias is s.
internal val pendingQrWork =
    """
    EXISTS (
        SELECT 1 FROM staff_calls sc WHERE sc.table_session_id = s.id AND sc.status IN ('NEW', 'ACK')
    )
    OR EXISTS (
        SELECT 1 FROM orders o WHERE o.table_session_id = s.id AND (
            o.status = 'ACTIVE' OR EXISTS (
                SELECT 1 FROM order_tab_settlement_locks l WHERE l.order_id = o.id AND l.fully_paid = FALSE
            )
        )
    )
    """.trimIndent()

private val expiredWithoutObligations =
    """
    s.status = 'ACTIVE' AND s.ended_at IS NULL AND s.expires_at <= ?
    AND NOT EXISTS (
        SELECT 1 FROM table_seatings x WHERE x.table_session_id = s.id AND x.released_at IS NULL
    )
    AND NOT ($pendingQrWork)
    """.trimIndent()

enum class TableSessionStatus {
    ACTIVE,
    ENDED,
}

data class TableSessionRecord(
    val id: Long,
    val venueId: Long,
    val tableId: Long,
    val startedAt: Instant,
    val lastActivityAt: Instant,
    val expiresAt: Instant,
    val endedAt: Instant?,
    val status: TableSessionStatus,
)

enum class TableSessionEndBlockedReason {
    ACTIVE_ORDER,
    ACTIVE_STAFF_CALL,
}

data class EndUserTableSessionResult(
    val ended: Boolean,
    val tableSessionId: Long,
    val blockedReason: TableSessionEndBlockedReason?,
)

class TableSessionRepository(
    private val dataSource: DataSource?,
    private val analyticsEventRepository: AnalyticsEventRepository? = null,
) {
    suspend fun resolveActiveSession(
        venueId: Long,
        tableId: Long,
        ttl: Duration,
        now: Instant = Instant.now(),
    ): TableSessionRecord {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val session = resolveActiveSession(connection, venueId, tableId, ttl, now)
                        connection.commit()
                        session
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

    fun resolveActiveSession(
        connection: Connection,
        venueId: Long,
        tableId: Long,
        ttl: Duration,
        now: Instant,
    ): TableSessionRecord {
        com.hookah.platform.backend.miniapp.venue.seating.lockSeatingVenue(connection, venueId)
        if (!lockTable(connection, venueId, tableId)) {
            throw SQLException("Table is unavailable")
        }
        val nextExpiry = now.plus(ttl)
        val existingId = findActiveSessionForUpdate(connection, venueId, tableId, now)
        val sessionId =
            if (existingId != null) {
                connection.prepareStatement(
                    """
                    UPDATE table_sessions
                    SET last_activity_at = ?,
                        expires_at = CASE WHEN expires_at > ? THEN expires_at ELSE ? END
                    WHERE id = ?
                    """.trimIndent(),
                ).use { statement ->
                    statement.setTimestamp(1, Timestamp.from(now))
                    statement.setTimestamp(2, Timestamp.from(nextExpiry))
                    statement.setTimestamp(3, Timestamp.from(nextExpiry))
                    statement.setLong(4, existingId)
                    statement.executeUpdate()
                }
                existingId
            } else {
                val createdSessionId =
                    insertSession(
                        connection = connection,
                        venueId = venueId,
                        tableId = tableId,
                        now = now,
                        expiresAt = nextExpiry,
                    )
                analyticsEventRepository?.append(
                    connection = connection,
                    event =
                        AnalyticsEventRecord(
                            eventType = "table_session_started",
                            payload =
                                analyticsCorrelationPayload(
                                    venueId = venueId,
                                    tableId = tableId,
                                    tableSessionId = createdSessionId,
                                ),
                            venueId = venueId,
                            tableId = tableId,
                            tableSessionId = createdSessionId,
                            idempotencyKey = "table_session_started:$createdSessionId",
                        ),
                )
                createdSessionId
            }
        return loadById(connection, sessionId) ?: throw SQLException("Failed to load table session")
    }

    suspend fun touchActiveSession(
        tableSessionId: Long,
        venueId: Long,
        tableId: Long,
        ttl: Duration,
        now: Instant = Instant.now(),
    ): TableSessionRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    touchActiveSession(connection, tableSessionId, venueId, tableId, ttl, now)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun touchActiveSession(
        connection: Connection,
        tableSessionId: Long,
        venueId: Long,
        tableId: Long,
        ttl: Duration,
        now: Instant,
    ): TableSessionRecord? {
        val nextExpiry = now.plus(ttl)
        val updated =
            connection.prepareStatement(
                """
                UPDATE table_sessions
                SET last_activity_at = ?,
                    expires_at = CASE WHEN expires_at > ? THEN expires_at ELSE ? END
                WHERE id = ?
                  AND venue_id = ?
                  AND table_id = ?
                  AND status = 'ACTIVE'
                  AND ended_at IS NULL
                  AND expires_at > ?
                """.trimIndent(),
            ).use { statement ->
                statement.setTimestamp(1, Timestamp.from(now))
                statement.setTimestamp(2, Timestamp.from(nextExpiry))
                statement.setTimestamp(3, Timestamp.from(nextExpiry))
                statement.setLong(4, tableSessionId)
                statement.setLong(5, venueId)
                statement.setLong(6, tableId)
                statement.setTimestamp(7, Timestamp.from(now))
                statement.executeUpdate()
            }
        if (updated <= 0) {
            return null
        }
        return loadById(connection, tableSessionId)
    }

    suspend fun extendActiveSessionUntil(
        tableSessionId: Long,
        venueId: Long,
        extendUntil: Instant,
        now: Instant = Instant.now(),
    ): TableSessionRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val updated =
                        connection.prepareStatement(
                            """
                            UPDATE table_sessions
                            SET last_activity_at = ?,
                                expires_at = CASE WHEN expires_at > ? THEN expires_at ELSE ? END
                            WHERE id = ?
                              AND venue_id = ?
                              AND status = 'ACTIVE'
                              AND ended_at IS NULL
                              AND expires_at > ?
                            """.trimIndent(),
                        ).use { statement ->
                            statement.setTimestamp(1, Timestamp.from(now))
                            statement.setTimestamp(2, Timestamp.from(extendUntil))
                            statement.setTimestamp(3, Timestamp.from(extendUntil))
                            statement.setLong(4, tableSessionId)
                            statement.setLong(5, venueId)
                            statement.setTimestamp(6, Timestamp.from(now))
                            statement.executeUpdate()
                        }
                    if (updated <= 0) {
                        return@use null
                    }
                    loadById(connection, tableSessionId)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun closeExpiredSessions(now: Instant = Instant.now()): Int {
        val ds = dataSource ?: return 0
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val skip = if (connection.metaData.databaseProductName == "PostgreSQL") " SKIP LOCKED" else ""
                        val ids =
                            connection.rows(
                                "SELECT s.id FROM table_sessions s WHERE $expiredWithoutObligations " +
                                    "ORDER BY s.id LIMIT 256 FOR UPDATE$skip",
                                now,
                            ) { it.getLong(1) }
                        // A writer may have committed after the SELECT snapshot but before our session lock.
                        // Recheck obligations in a fresh READ COMMITTED statement while still holding that lock.
                        val closed =
                            if (ids.isEmpty()) {
                                0
                            } else {
                                connection.write(
                                    "UPDATE table_sessions s SET status = 'ENDED', ended_at = ? " +
                                        "WHERE $expiredWithoutObligations AND s.id IN (${ids.joinToString { "?" }})",
                                    now,
                                    now,
                                    *ids.toTypedArray(),
                                )
                            }
                        connection.commit()
                        closed
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun closeSession(
        tableSessionId: Long,
        venueId: Long,
        now: Instant = Instant.now(),
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        UPDATE table_sessions
                        SET status = 'ENDED',
                            ended_at = ?
                        WHERE id = ?
                          AND venue_id = ?
                          AND status = 'ACTIVE'
                          AND ended_at IS NULL
                          AND NOT EXISTS (SELECT 1 FROM table_seatings x WHERE x.table_session_id = table_sessions.id AND x.released_at IS NULL)
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setTimestamp(1, Timestamp.from(now))
                        statement.setLong(2, tableSessionId)
                        statement.setLong(3, venueId)
                        statement.executeUpdate() > 0
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun findActiveSessionForTable(
        tableSessionId: Long,
        venueId: Long,
        tableId: Long,
    ): TableSessionRecord? =
        findSessionForTable(tableSessionId, venueId, tableId)?.takeIf {
            it.status == TableSessionStatus.ACTIVE && it.endedAt == null && it.expiresAt > Instant.now()
        }

    suspend fun findSessionForTable(
        tableSessionId: Long,
        venueId: Long,
        tableId: Long,
    ): TableSessionRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    findSessionForTable(connection, tableSessionId, venueId, tableId)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun findSessionForTable(
        connection: Connection,
        tableSessionId: Long,
        venueId: Long,
        tableId: Long,
        forUpdate: Boolean = false,
    ): TableSessionRecord? {
        val lockClause = if (forUpdate) " FOR UPDATE" else ""
        return connection.prepareStatement(
            """
            SELECT id, venue_id, table_id, started_at, last_activity_at, expires_at, ended_at, status
            FROM table_sessions
            WHERE id = ?
              AND venue_id = ?
              AND table_id = ?$lockClause
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, tableSessionId)
            statement.setLong(2, venueId)
            statement.setLong(3, tableId)
            statement.executeQuery().use { rs -> if (rs.next()) rs.toRecord() else null }
        }
    }

    suspend fun endUserTableSession(
        userId: Long,
        tableToken: String,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        now: Instant = Instant.now(),
        expectedVisitGeneration: Long? = null,
        verifySeat: ((Connection) -> Unit)? = null,
    ): EndUserTableSessionResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        // Exit and rejoin serialize on the physical session, even between marker rows.
                        findSessionForTable(connection, tableSessionId, venueId, tableId, forUpdate = true)
                            ?: return@use null
                        verifySeat?.invoke(connection)
                        val activeUserContext =
                            isActiveUserTableContext(
                                connection = connection,
                                userId = userId,
                                tableToken = tableToken,
                                venueId = venueId,
                                tableId = tableId,
                                tableSessionId = tableSessionId,
                                now = now,
                            )
                        if (!activeUserContext) {
                            connection.rollback()
                            return@use null
                        }
                        checkVisitGeneration(connection, userId, tableSessionId, expectedVisitGeneration)
                        if (hasUserExit(connection, userId, tableSessionId)) {
                            connection.commit()
                            return@use EndUserTableSessionResult(true, tableSessionId, null)
                        }
                        val blockedReason =
                            when {
                                hasActiveUserOrderObligation(
                                    connection = connection,
                                    userId = userId,
                                    venueId = venueId,
                                    tableId = tableId,
                                    tableSessionId = tableSessionId,
                                ) -> TableSessionEndBlockedReason.ACTIVE_ORDER
                                hasActiveUserStaffCall(
                                    connection = connection,
                                    userId = userId,
                                    venueId = venueId,
                                    tableId = tableId,
                                    tableSessionId = tableSessionId,
                                ) -> TableSessionEndBlockedReason.ACTIVE_STAFF_CALL
                                else -> null
                            }
                        if (blockedReason != null) {
                            connection.rollback()
                            return@use EndUserTableSessionResult(
                                ended = false,
                                tableSessionId = tableSessionId,
                                blockedReason = blockedReason,
                            )
                        }
                        recordUserExit(connection, userId, tableSessionId, now)
                        connection.commit()
                        EndUserTableSessionResult(
                            ended = true,
                            tableSessionId = tableSessionId,
                            blockedReason = null,
                        )
                    } catch (e: VisitGenerationChangedException) {
                        connection.rollback()
                        throw e
                    } catch (e: SQLException) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = true
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun hasCommittedExit(
        userId: Long,
        token: String,
        sessionId: Long,
        generation: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT 1 FROM guest_table_session_exits e
                        JOIN table_sessions s ON s.id = e.table_session_id
                        JOIN table_tokens t ON t.table_id = s.table_id AND t.token = ?
                        LEFT JOIN guest_visit_generations g
                          ON g.user_id = e.user_id AND g.table_session_id = e.table_session_id
                        WHERE e.user_id = ? AND s.id = ? AND COALESCE(g.consumed_exit_event_id, 0) = ?
                        """.trimIndent(),
                    ).use {
                        it.setString(1, token)
                        it.setLong(2, userId)
                        it.setLong(3, sessionId)
                        it.setLong(4, generation)
                        it.executeQuery().use { rows -> rows.next() }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun currentQrExit(
        userId: Long,
        venueId: Long,
        tableId: Long,
        now: Instant = Instant.now(),
    ): Long? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT e.exit_event_id FROM guest_table_session_exits e
                        WHERE e.user_id = ? AND e.table_session_id = (
                            SELECT id FROM table_sessions WHERE venue_id = ? AND table_id = ?
                                AND status = 'ACTIVE' AND ended_at IS NULL AND expires_at > ?
                            ORDER BY id DESC LIMIT 1
                        )
                        """.trimIndent(),
                    ).use {
                        it.setLong(1, userId)
                        it.setLong(2, venueId)
                        it.setLong(3, tableId)
                        it.setTimestamp(4, Timestamp.from(now))
                        it.executeQuery().use { rows -> if (rows.next()) rows.getLong(1) else null }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun insertSession(
        connection: Connection,
        venueId: Long,
        tableId: Long,
        now: Instant,
        expiresAt: Instant,
    ): Long {
        return connection.prepareStatement(
            """
            INSERT INTO table_sessions (
                venue_id,
                table_id,
                started_at,
                last_activity_at,
                expires_at,
                ended_at,
                status
            )
            VALUES (?, ?, ?, ?, ?, NULL, 'ACTIVE')
            """.trimIndent(),
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableId)
            statement.setTimestamp(3, Timestamp.from(now))
            statement.setTimestamp(4, Timestamp.from(now))
            statement.setTimestamp(5, Timestamp.from(expiresAt))
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                if (keys.next()) {
                    keys.getLong(1)
                } else {
                    throw SQLException("Failed to create table session")
                }
            }
        }
    }

    private fun isActiveUserTableContext(
        connection: Connection,
        userId: Long,
        tableToken: String,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        now: Instant,
    ): Boolean {
        return connection.prepareStatement(
            """
            SELECT 1
            FROM table_sessions ts
            JOIN table_tokens tt ON tt.table_id = ts.table_id
            WHERE ts.id = ?
              AND ts.venue_id = ?
              AND ts.table_id = ?
              AND ts.status = 'ACTIVE'
              AND ts.ended_at IS NULL
              AND ts.expires_at > ?
              AND tt.token = ?
              AND tt.is_active = TRUE
              AND EXISTS (
                  SELECT 1
                  FROM tab t
                  JOIN tab_member tm ON tm.tab_id = t.id
                  WHERE t.venue_id = ts.venue_id
                    AND t.table_session_id = ts.id
                    AND t.status = 'ACTIVE'
                    AND $GUEST_TAB_VISIBILITY
                    AND tm.user_id = ?
              )
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, tableSessionId)
            statement.setLong(2, venueId)
            statement.setLong(3, tableId)
            statement.setTimestamp(4, Timestamp.from(now))
            statement.setString(5, tableToken)
            statement.setLong(6, userId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    fun hasActiveUserOrderObligation(
        connection: Connection,
        userId: Long,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
    ): Boolean {
        return connection.prepareStatement(
            """
            SELECT 1
            FROM orders o
            JOIN order_batches ob ON ob.order_id = o.id
            LEFT JOIN tab t
              ON t.id = ob.tab_id
             AND t.table_session_id = o.table_session_id
             AND t.venue_id = o.venue_id
             AND t.status = 'ACTIVE'
            LEFT JOIN tab_member tm
              ON tm.tab_id = t.id
             AND tm.user_id = ?
             AND $GUEST_TAB_VISIBILITY
            WHERE o.venue_id = ?
              AND o.table_id = ?
              AND o.table_session_id = ?
              AND o.status = 'ACTIVE'
              AND ob.status <> 'REJECTED'
              AND (
                  tm.user_id IS NOT NULL
                  OR ob.author_user_id = ?
              )
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, venueId)
            statement.setLong(3, tableId)
            statement.setLong(4, tableSessionId)
            statement.setLong(5, userId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    fun hasActiveUserStaffCall(
        connection: Connection,
        userId: Long,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
    ): Boolean {
        return connection.prepareStatement(
            """
            SELECT 1
            FROM staff_calls
            WHERE venue_id = ?
              AND table_id = ?
              AND table_session_id = ?
              AND created_by_user_id = ?
              AND status IN ('NEW', 'ACK')
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableId)
            statement.setLong(3, tableSessionId)
            statement.setLong(4, userId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    fun recordUserExit(
        connection: Connection,
        userId: Long,
        tableSessionId: Long,
        now: Instant,
    ) {
        // Callers serialize exit and rejoin on the same physical session row.
        if (hasUserExit(connection, userId, tableSessionId)) return
        connection.prepareStatement(
            """
            INSERT INTO guest_table_session_exits (user_id, table_session_id, exited_at)
            VALUES (?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, tableSessionId)
            statement.setTimestamp(3, Timestamp.from(now))
            statement.executeUpdate()
        }
    }

    fun findExitEventId(
        connection: Connection,
        userId: Long,
        tableSessionId: Long,
    ): Long? =
        connection.prepareStatement(
            "SELECT exit_event_id FROM guest_table_session_exits WHERE user_id = ? AND table_session_id = ?",
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, tableSessionId)
            statement.executeQuery().use { rows -> if (rows.next()) rows.getLong(1) else null }
        }

    fun checkVisitGeneration(
        connection: Connection,
        userId: Long,
        sessionId: Long,
        expected: Long?,
    ) {
        if (expected != null && visitGeneration(connection, userId, sessionId) != expected) {
            throw VisitGenerationChangedException()
        }
    }

    fun visitGeneration(
        connection: Connection,
        userId: Long,
        tableSessionId: Long,
    ): Long =
        connection.prepareStatement(
            "SELECT consumed_exit_event_id FROM guest_visit_generations WHERE user_id = ? AND table_session_id = ?",
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, tableSessionId)
            statement.executeQuery().use { rows -> if (rows.next()) rows.getLong(1) else 0L }
        }

    fun consumeExitEvent(
        connection: Connection,
        userId: Long,
        tableSessionId: Long,
        exitEventId: Long,
    ): Boolean {
        val consumed =
            connection.prepareStatement(
                "DELETE FROM guest_table_session_exits WHERE user_id = ? AND table_session_id = ? " +
                    "AND exit_event_id = ?",
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, tableSessionId)
                statement.setLong(3, exitEventId)
                statement.executeUpdate() == 1
            }

        if (!consumed) return false
        // Both callers hold the physical session lock. A rollback restores both the
        // exit challenge and the previous generation, including on the first rejoin.
        connection.prepareStatement(
            "DELETE FROM guest_visit_generations WHERE user_id = ? AND table_session_id = ?",
        ).use {
            it.setLong(1, userId)
            it.setLong(2, tableSessionId)
            it.executeUpdate()
        }
        connection.prepareStatement(
            "INSERT INTO guest_visit_generations (user_id, table_session_id, consumed_exit_event_id) VALUES (?, ?, ?)",
        ).use {
            it.setLong(1, userId)
            it.setLong(2, tableSessionId)
            it.setLong(3, exitEventId)
            it.executeUpdate()
        }
        return true
    }

    suspend fun hasUserExit(
        userId: Long,
        tableSessionId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    hasUserExit(connection, userId, tableSessionId)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun hasUserExit(
        connection: Connection,
        userId: Long,
        tableSessionId: Long,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1
            FROM guest_table_session_exits
            WHERE user_id = ?
              AND table_session_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, tableSessionId)
            statement.executeQuery().use { rs -> rs.next() }
        }

    fun hasActiveUserTabMembership(
        connection: Connection,
        userId: Long,
        venueId: Long,
        tableSessionId: Long,
        forUpdate: Boolean = false,
        tabId: Long? = null,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1
            FROM tab t
            JOIN tab_member tm ON tm.tab_id = t.id
            WHERE t.venue_id = ?
              AND t.table_session_id = ?
              AND t.status = 'ACTIVE'
              AND $GUEST_TAB_VISIBILITY
              AND tm.user_id = ?
              ${if (tabId != null) "AND t.id = ?" else ""}
            LIMIT 1
            ${if (forUpdate) "FOR UPDATE" else ""}
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableSessionId)
            statement.setLong(3, userId)
            tabId?.let { statement.setLong(4, it) }
            statement.executeQuery().use { rs -> rs.next() }
        }

    fun findActiveSessionForContext(
        connection: Connection,
        venueId: Long,
        tableId: Long,
        tableSessionId: Long,
        now: Instant,
        forUpdate: Boolean,
    ): TableSessionRecord? {
        val lockClause = if (forUpdate) " FOR UPDATE" else ""
        return connection.prepareStatement(
            """
            SELECT id, venue_id, table_id, started_at, last_activity_at, expires_at, ended_at, status
            FROM table_sessions
            WHERE venue_id = ?
              AND table_id = ?
              AND status = 'ACTIVE'
              AND ended_at IS NULL
              AND expires_at > ?
              AND id = ?$lockClause
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableId)
            statement.setTimestamp(3, Timestamp.from(now))
            statement.setLong(4, tableSessionId)
            statement.executeQuery().use { rs -> if (rs.next()) rs.toRecord() else null }
        }
    }

    fun findActiveUserSessionForTeardown(
        connection: Connection,
        userId: Long,
        venueId: Long,
        tableId: Long,
        expectedTableSessionId: Long?,
        now: Instant,
    ): TableSessionRecord? {
        val sessionFilter = if (expectedTableSessionId == null) "" else " AND ts.id = ?"
        return connection.prepareStatement(
            """
            SELECT ts.id,
                   ts.venue_id,
                   ts.table_id,
                   ts.started_at,
                   ts.last_activity_at,
                   ts.expires_at,
                   ts.ended_at,
                   ts.status
            FROM table_sessions ts
            WHERE ts.venue_id = ?
              AND ts.table_id = ?
              AND ts.status = 'ACTIVE'
              AND ts.ended_at IS NULL
              AND ts.expires_at > ?
              $sessionFilter
              AND EXISTS (
                  SELECT 1
                  FROM tab t
                  JOIN tab_member tm ON tm.tab_id = t.id
                  WHERE t.venue_id = ts.venue_id
                    AND t.table_session_id = ts.id
                    AND t.status = 'ACTIVE'
                    AND $GUEST_TAB_VISIBILITY
                    AND tm.user_id = ?
              )
            ORDER BY ts.started_at DESC, ts.id DESC
            LIMIT 1
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            var parameterIndex = 1
            statement.setLong(parameterIndex++, venueId)
            statement.setLong(parameterIndex++, tableId)
            statement.setTimestamp(parameterIndex++, Timestamp.from(now))
            expectedTableSessionId?.let { statement.setLong(parameterIndex++, it) }
            statement.setLong(parameterIndex, userId)
            statement.executeQuery().use { rs -> if (rs.next()) rs.toRecord() else null }
        }
    }

    private fun loadById(
        connection: Connection,
        id: Long,
    ): TableSessionRecord? {
        return connection.prepareStatement(
            """
            SELECT id, venue_id, table_id, started_at, last_activity_at, expires_at, ended_at, status
            FROM table_sessions
            WHERE id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, id)
            statement.executeQuery().use { rs -> if (rs.next()) rs.toRecord() else null }
        }
    }

    private fun lockTable(
        connection: Connection,
        venueId: Long,
        tableId: Long,
    ): Boolean {
        return connection.prepareStatement(
            "SELECT id FROM venue_tables WHERE id = ? AND venue_id = ? FOR UPDATE",
        ).use { statement ->
            statement.setLong(1, tableId)
            statement.setLong(2, venueId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    fun findActiveSessionForUpdate(
        connection: Connection,
        venueId: Long,
        tableId: Long,
        now: Instant,
    ): Long? {
        return connection.prepareStatement(
            """
            SELECT id
            FROM table_sessions
            WHERE venue_id = ?
              AND table_id = ?
              AND status = 'ACTIVE'
              AND ended_at IS NULL
              AND expires_at > ?
            ORDER BY id DESC
            LIMIT 1
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableId)
            statement.setTimestamp(3, Timestamp.from(now))
            statement.executeQuery().use { rs -> if (rs.next()) rs.getLong("id") else null }
        }
    }

    private fun java.sql.ResultSet.toRecord(): TableSessionRecord =
        TableSessionRecord(
            id = getLong("id"),
            venueId = getLong("venue_id"),
            tableId = getLong("table_id"),
            startedAt = getTimestamp("started_at").toInstant(),
            lastActivityAt = getTimestamp("last_activity_at").toInstant(),
            expiresAt = getTimestamp("expires_at").toInstant(),
            endedAt = getTimestamp("ended_at")?.toInstant(),
            status = TableSessionStatus.valueOf(getString("status")),
        )
}
