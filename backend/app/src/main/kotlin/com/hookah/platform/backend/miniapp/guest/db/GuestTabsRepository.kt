package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.SubscriptionBlockedException
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.telegram.db.TableTokenRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Instant
import javax.sql.DataSource

// Used with tab t and tab_member tm, after joining the authenticated actor to the same tab.
internal const val GUEST_TAB_VISIBILITY =
    "(t.type = 'SHARED' OR (t.type = 'PERSONAL' AND t.owner_user_id = tm.user_id))"

data class TableSessionContext(
    val id: Long,
    val venueId: Long,
    val tableId: Long,
)

data class GuestTabModel(
    val id: Long,
    val venueId: Long,
    val tableSessionId: Long,
    val type: String,
    val ownerUserId: Long?,
    val status: String,
    val label: String? = null,
    val canAddItems: Boolean = true,
    val hasPersonalItems: Boolean = false,
)

data class RestorableTableContext(
    val tableToken: String,
    val tabId: Long,
    val venueId: Long,
    val venueName: String,
    val tableId: Long,
    val tableSessionId: Long,
    val tableSessionStatus: String,
    val visitGeneration: Long = 0,
    val tableNumber: Int,
)

enum class CreateInviteResult {
    CREATED,
    FORBIDDEN,
    TOKEN_CONFLICT,
}

class GuestTabsRepository(private val dataSource: DataSource?) {
    private val sessions = TableSessionRepository(dataSource)
    private val tokens = TableTokenRepository(dataSource)
    private val subscriptions = SubscriptionRepository(dataSource)

    internal fun checkGeneration(
        connection: Connection,
        userId: Long,
        sessionId: Long,
        generation: Long,
    ) = sessions.checkVisitGeneration(connection, userId, sessionId, generation)

    internal fun touchParticipation(
        connection: Connection,
        session: TableSessionContext,
        ttl: java.time.Duration,
    ) {
        sessions.touchActiveSession(connection, session.id, session.venueId, session.tableId, ttl, Instant.now())
            ?: throw NotFoundException()
    }

    suspend fun findActiveTableSession(tableSessionId: Long): TableSessionContext? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT id, venue_id, table_id
                        FROM table_sessions
                        WHERE id = ?
                          AND status = 'ACTIVE'
                          AND ended_at IS NULL
                          AND expires_at > now()
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, tableSessionId)
                        statement.executeQuery().use { rs ->
                            if (rs.next()) {
                                TableSessionContext(
                                    id = rs.getLong("id"),
                                    venueId = rs.getLong("venue_id"),
                                    tableId = rs.getLong("table_id"),
                                )
                            } else {
                                null
                            }
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun findLatestRestorableTableContext(
        userId: Long,
        tableToken: String? = null,
        tableSessionId: Long? = null,
    ): RestorableTableContext? =
        restorableTableContexts(userId, tableToken, tableSessionId, allVisits = false).firstOrNull()

    suspend fun activeVisitContexts(userId: Long): List<RestorableTableContext> =
        restorableTableContexts(userId, null, null, allVisits = true)

    private suspend fun restorableTableContexts(
        userId: Long,
        tableToken: String?,
        tableSessionId: Long?,
        allVisits: Boolean,
    ): List<RestorableTableContext> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val tokenFilter = if (tableToken != null) "AND tt.token = ?" else ""
                    // A confirmed visit can outlive its last order. Discovery retains its order-based filter.
                    val sessionFilter =
                        if (tableSessionId != null) {
                            "AND ts.id = ?"
                        } else if (allVisits) {
                            ""
                        } else {
                            """
                            AND (
                                NOT EXISTS (
                                    SELECT 1
                                    FROM orders o_any
                                    WHERE o_any.table_session_id = ts.id
                                )
                                OR EXISTS (
                                    SELECT 1
                                    FROM orders o_active
                                    WHERE o_active.table_session_id = ts.id
                                      AND o_active.status = 'ACTIVE'
                                )
                            )
                            """.trimIndent()
                        }
                    connection.prepareStatement(
                        """
                        SELECT
                            tt.token,
                            t.id AS tab_id,
                            ts.venue_id,
                            v.name AS venue_name,
                            ts.table_id,
                            ts.id AS table_session_id,
                            ts.status AS table_session_status,
                            COALESCE(g.consumed_exit_event_id, 0) AS generation,
                            vt.table_number
                        FROM tab t
                        JOIN tab_member tm ON tm.tab_id = t.id
                        JOIN table_sessions ts ON ts.id = t.table_session_id AND ts.venue_id = t.venue_id
                        JOIN venue_tables vt ON vt.id = ts.table_id AND vt.venue_id = ts.venue_id
                        JOIN venues v ON v.id = ts.venue_id
                        JOIN table_tokens tt ON tt.table_id = vt.id
                        LEFT JOIN guest_visit_generations g ON g.user_id = tm.user_id AND g.table_session_id = ts.id
                        WHERE tm.user_id = ?
                          AND t.status = 'ACTIVE'
                          AND $GUEST_TAB_VISIBILITY
                          AND ts.status = 'ACTIVE'
                          AND ts.ended_at IS NULL
                          AND ts.expires_at > now()
                          AND vt.is_active = TRUE
                          AND tt.is_active = TRUE
                          $tokenFilter
                          AND NOT EXISTS (
                              SELECT 1
                              FROM guest_table_session_exits gtse
                              WHERE gtse.user_id = tm.user_id
                                AND gtse.table_session_id = ts.id
                          )
                          $sessionFilter
                        ORDER BY
                            COALESCE(
                                (
                                    SELECT MAX(o_recent.updated_at)
                                    FROM orders o_recent
                                    WHERE o_recent.table_session_id = ts.id
                                      AND o_recent.status = 'ACTIVE'
                                ),
                                ts.last_activity_at
                            ) DESC,
                            CASE
                                WHEN EXISTS (
                                    SELECT 1
                                    FROM orders o_tab
                                    JOIN order_batches ob_tab ON ob_tab.order_id = o_tab.id
                                    WHERE o_tab.table_session_id = ts.id
                                      AND o_tab.status = 'ACTIVE'
                                      AND ob_tab.tab_id = t.id
                                )
                                THEN 0
                                ELSE 1
                            END,
                            CASE WHEN t.type = 'PERSONAL' THEN 0 ELSE 1 END,
                            t.id DESC
                        ${if (allVisits) "" else "LIMIT 1"}
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        if (tableToken != null) {
                            statement.setString(2, tableToken)
                        }
                        if (tableSessionId != null) {
                            statement.setLong(if (tableToken == null) 2 else 3, tableSessionId)
                        }
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(
                                        RestorableTableContext(
                                            tableToken = rs.getString("token"),
                                            tabId = rs.getLong("tab_id"),
                                            venueId = rs.getLong("venue_id"),
                                            venueName = rs.getString("venue_name"),
                                            tableId = rs.getLong("table_id"),
                                            tableSessionId = rs.getLong("table_session_id"),
                                            tableSessionStatus = rs.getString("table_session_status"),
                                            tableNumber = rs.getInt("table_number"),
                                            visitGeneration = rs.getLong("generation"),
                                        ),
                                    )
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

    suspend fun ensurePersonalTab(
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): GuestTabModel {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val personalTab = ensurePersonalTab(connection, venueId, tableSessionId, userId)
                        connection.commit()
                        personalTab
                    } catch (e: SQLException) {
                        connection.rollback()
                        if (e.sqlState == "23505") {
                            findPersonalTabInNewConnection(ds, venueId, tableSessionId, userId)?.let { return@use it }
                        }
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

    fun ensurePersonalTab(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): GuestTabModel {
        val existing = findPersonalTabForUpdate(connection, venueId, tableSessionId, userId)
        if (existing != null) {
            ensureMember(connection, existing.id, userId, "OWNER")
            return existing
        }
        ensureUserExists(connection, userId)
        val tabId = insertTab(connection, venueId, tableSessionId, "PERSONAL", userId)
        ensureMember(connection, tabId, userId, "OWNER")
        return GuestTabModel(
            id = tabId,
            venueId = venueId,
            tableSessionId = tableSessionId,
            type = "PERSONAL",
            ownerUserId = userId,
            status = "ACTIVE",
        )
    }

    suspend fun listOrdinaryGuestTabs(
        session: TableSessionContext,
        userId: Long,
    ): List<GuestTabModel> {
        return withActiveOrdinarySession(session, userId) { connection ->
            listTabsForUser(connection, session.venueId, session.id, userId)
        }
    }

    suspend fun openOrdinaryPersonalTab(
        session: TableSessionContext,
        userId: Long,
        lifecycle: GuestTableContextLifecycleRepository,
    ): GuestTabModel =
        withActiveOrdinarySession(session, userId, lifecycle) { connection ->
            ordinaryPersonalTab(connection, session, userId)
        }

    internal fun ordinaryPersonalTab(
        connection: Connection,
        session: TableSessionContext,
        userId: Long,
    ): GuestTabModel {
        val memberships = listTabsForUser(connection, session.venueId, session.id, userId)
        val existing = findPersonalTabForUpdate(connection, session.venueId, session.id, userId)
        if (existing != null && memberships.none { it.id == existing.id }) throw ForbiddenException()
        return existing ?: ensurePersonalTab(connection, session.venueId, session.id, userId)
    }

    internal suspend fun <T> withActiveOrdinarySession(
        session: TableSessionContext,
        userId: Long,
        authorizePersonal: GuestTableContextLifecycleRepository? = null,
        generation: Long? = null,
        tableToken: String? = null,
        botChatId: Long? = null,
        operation: (Connection) -> T,
    ): T {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                connection.autoCommit = false
                try {
                    val bot =
                        if (botChatId != null) {
                            val bound =
                                authorizePersonal?.lockBotVisitForPersonalTab(
                                    connection,
                                    userId,
                                    session,
                                    botChatId,
                                )
                            if (bound != true) {
                                throw ForbiddenException()
                            }
                            true
                        } else if (authorizePersonal != null &&
                            !sessions.hasActiveUserTabMembership(connection, userId, session.venueId, session.id)
                        ) {
                            authorizePersonal.lockBotVisitForPersonalTab(connection, userId, session)
                        } else {
                            false
                        }
                    if (generation != null) {
                        val venue =
                            connection.rows(
                                "SELECT status FROM venues WHERE id = ? FOR UPDATE",
                                session.venueId,
                            ) {
                                it.getString(1)
                            }.singleOrNull()
                        if (venue != "PUBLISHED") throw NotFoundException()
                        if (tableToken != null) {
                            val state =
                                tokens.resolveForUpdate(
                                    connection,
                                    tableToken,
                                    session.venueId,
                                    session.tableId,
                                )
                            if (state == null || !state.tableActive || !state.tokenActive ||
                                state.venueStatus != VenueStatus.PUBLISHED
                            ) {
                                throw NotFoundException()
                            }
                        } else if (connection.rows(
                                "SELECT id FROM venue_tables WHERE id = ?" +
                                    " AND venue_id = ? AND is_active = TRUE FOR UPDATE",
                                session.tableId,
                                session.venueId,
                            ) { it.getLong(1) }.isEmpty()
                        ) {
                            throw NotFoundException()
                        }
                        if (subscriptions.getSubscriptionStatus(
                                connection,
                                session.venueId,
                                forUpdate = true,
                            ).isBlockedForGuest()
                        ) {
                            throw SubscriptionBlockedException()
                        }
                    }
                    val physical =
                        sessions.findSessionForTable(
                            connection,
                            session.id,
                            session.venueId,
                            session.tableId,
                            forUpdate = true,
                        )
                    val now = Instant.now()
                    if (physical == null || physical.status != TableSessionStatus.ACTIVE ||
                        physical.endedAt != null || physical.expiresAt <= now ||
                        sessions.hasUserExit(connection, userId, session.id)
                    ) {
                        throw ForbiddenException("Визит завершён. Отсканируйте QR стола заново.")
                    }
                    if ((generation != null || authorizePersonal != null) && !bot &&
                        !sessions.hasActiveUserTabMembership(
                            connection, userId, session.venueId, session.id, forUpdate = true,
                        )
                    ) {
                        throw ForbiddenException()
                    }
                    sessions.checkVisitGeneration(connection, userId, session.id, generation)
                    val result = operation(connection)
                    connection.commit()
                    result
                } catch (e: Exception) {
                    connection.rollback()
                    if (e is SQLException) throw DatabaseUnavailableException()
                    throw e
                }
            }
        }
    }

    suspend fun listTabsForUser(
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): List<GuestTabModel> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    listTabsForUser(connection, venueId, tableSessionId, userId)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun listTabsForUser(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): List<GuestTabModel> =
        connection.prepareStatement(
            """
            SELECT t.id, t.venue_id, t.table_session_id, t.type, t.owner_user_id, t.status, t.split_bill_label,
                   $splitBillWritableProjection,
                   (t.type='PERSONAL' AND tm.role='OWNER' AND EXISTS (
                       SELECT 1 FROM orders o
                       WHERE o.venue_id=t.venue_id AND o.table_session_id=t.table_session_id AND o.status='ACTIVE'
                         AND (EXISTS (
                             SELECT 1 FROM order_batches b JOIN order_batch_items i ON i.order_batch_id=b.id
                             WHERE b.order_id=o.id AND b.tab_id=t.id AND b.status NOT IN ('CLOSED','REJECTED')
                               AND i.item_status='ACTIVE' AND i.is_excluded=FALSE
                         ) OR EXISTS (
                             SELECT 1 FROM order_service_charges c WHERE c.order_id=o.id AND c.tab_id=t.id
                         ))
                   )) AS has_personal_items
            FROM tab t
            JOIN tab_member tm ON tm.tab_id = t.id
            WHERE t.venue_id = ?
              AND t.table_session_id = ?
              AND tm.user_id = ?
              AND t.status = 'ACTIVE'
              AND $GUEST_TAB_VISIBILITY
            ORDER BY t.id
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableSessionId)
            statement.setLong(3, userId)
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        add(mapTab(rs).copy(hasPersonalItems = rs.getBoolean("has_personal_items")))
                    }
                }
            }
        }

    suspend fun createSharedTab(
        venueId: Long,
        tableSessionId: Long,
        ownerUserId: Long,
    ): GuestTabModel {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val tab = createSharedTab(connection, venueId, tableSessionId, ownerUserId)
                        connection.commit()
                        tab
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

    fun createSharedTab(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        ownerUserId: Long,
    ): GuestTabModel {
        val existing = findSharedTabForOwnerForUpdate(connection, venueId, tableSessionId, ownerUserId)
        if (existing != null) {
            ensureMember(connection, existing.id, ownerUserId, "OWNER")
            return existing
        }
        ensureUserExists(connection, ownerUserId)
        val tabId = insertTab(connection, venueId, tableSessionId, "SHARED", ownerUserId)
        ensureMember(connection, tabId, ownerUserId, "OWNER")
        return GuestTabModel(
            id = tabId,
            venueId = venueId,
            tableSessionId = tableSessionId,
            type = "SHARED",
            ownerUserId = ownerUserId,
            status = "ACTIVE",
        )
    }

    suspend fun createInvite(
        tabId: Long,
        venueId: Long,
        tableSessionId: Long,
        createdBy: Long,
        token: String,
        expiresAt: Instant,
    ): CreateInviteResult {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val result =
                            createInvite(
                                connection = connection,
                                tabId = tabId,
                                venueId = venueId,
                                tableSessionId = tableSessionId,
                                createdBy = createdBy,
                                token = token,
                                expiresAt = expiresAt,
                            )
                        connection.commit()
                        result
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

    fun createInvite(
        connection: Connection,
        tabId: Long,
        venueId: Long,
        tableSessionId: Long,
        createdBy: Long,
        token: String,
        expiresAt: Instant,
    ): CreateInviteResult {
        if (!isOwnerMember(connection, tabId, venueId, tableSessionId, createdBy)) {
            return CreateInviteResult.FORBIDDEN
        }
        val savepoint = if (connection.autoCommit) null else connection.setSavepoint()
        return try {
            ensureUserExists(connection, createdBy)
            connection.prepareStatement(
                """
                INSERT INTO tab_invite (tab_id, token, expires_at, created_by)
                VALUES (?, ?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, tabId)
                statement.setString(2, token)
                statement.setTimestamp(3, Timestamp.from(expiresAt))
                statement.setLong(4, createdBy)
                statement.executeUpdate()
            }
            CreateInviteResult.CREATED
        } catch (e: SQLException) {
            if (!e.isDuplicateKeyViolation()) {
                throw e
            }
            savepoint?.let { connection.rollback(it) }
            CreateInviteResult.TOKEN_CONFLICT
        } finally {
            savepoint?.let { runCatching { connection.releaseSavepoint(it) } }
        }
    }

    suspend fun deleteExpiredInvites() {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    deleteExpiredInvites(connection)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun deleteExpiredInvites(connection: Connection) {
        connection.prepareStatement(
            """
            DELETE FROM tab_invite
            WHERE expires_at <= now()
            """.trimIndent(),
        ).use { statement ->
            statement.executeUpdate()
        }
    }

    suspend fun joinByInvite(
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
        token: String,
    ): GuestTabModel? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val tab = joinByInvite(connection, venueId, tableSessionId, userId, token)
                        connection.commit()
                        tab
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

    fun joinByInvite(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
        token: String,
        expectedInviteId: Long? = null,
        expectedTabId: Long? = null,
    ): GuestTabModel? {
        val (inviteId, tab) = findInviteForUpdate(connection, venueId, tableSessionId, token) ?: return null
        if ((expectedInviteId != null && expectedInviteId != inviteId) ||
            (expectedTabId != null && expectedTabId != tab.id)
        ) {
            return null
        }
        ensureUserExists(connection, userId)
        ensureMember(connection, tab.id, userId, "MEMBER")
        closeEmptyOwnedSharedTabsAfterJoin(
            connection = connection,
            venueId = venueId,
            tableSessionId = tableSessionId,
            userId = userId,
            joinedTabId = tab.id,
        )
        return tab
    }

    suspend fun isTabMember(
        tabId: Long,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    isTabMember(connection, tabId, venueId, tableSessionId, userId)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun isScopedSharedTab(
        connection: Connection,
        tabId: Long,
        venueId: Long,
        sessionId: Long,
    ): Boolean =
        connection.prepareStatement(
            "SELECT 1 FROM tab WHERE id = ? AND venue_id = ? AND table_session_id = ? AND type = 'SHARED'",
        ).use {
            it.setLong(1, tabId)
            it.setLong(2, venueId)
            it.setLong(3, sessionId)
            it.executeQuery().use { rows -> rows.next() }
        }

    fun isTabMember(
        connection: Connection,
        tabId: Long,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
        forUpdate: Boolean = false,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1
            FROM tab t
            JOIN tab_member tm ON tm.tab_id = t.id
            WHERE t.id = ?
              AND t.venue_id = ?
              AND t.table_session_id = ?
              AND t.status = 'ACTIVE'
              AND $GUEST_TAB_VISIBILITY
              AND tm.user_id = ?
              ${if (forUpdate) "FOR UPDATE" else ""}
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, tabId)
            statement.setLong(2, venueId)
            statement.setLong(3, tableSessionId)
            statement.setLong(4, userId)
            statement.executeQuery().use { it.next() }
        }

    private fun insertTab(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        type: String,
        ownerUserId: Long,
    ): Long {
        return connection.prepareStatement(
            """
            INSERT INTO tab (venue_id, table_session_id, type, owner_user_id, status)
            VALUES (?, ?, ?, ?, 'ACTIVE')
            """.trimIndent(),
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableSessionId)
            statement.setString(3, type)
            statement.setLong(4, ownerUserId)
            statement.executeUpdate()
            statement.generatedKeys.use { rs ->
                if (rs.next()) {
                    rs.getLong(1)
                } else {
                    throw SQLException("Failed to create tab")
                }
            }
        }
    }

    internal fun findPersonalTabForUpdate(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): GuestTabModel? {
        return connection.prepareStatement(
            """
            SELECT id, venue_id, table_session_id, type, owner_user_id, status, split_bill_label, $splitBillWritableProjection
            FROM tab t
            WHERE venue_id = ?
              AND table_session_id = ?
              AND type = 'PERSONAL'
              AND owner_user_id = ?
              AND status = 'ACTIVE'
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableSessionId)
            statement.setLong(3, userId)
            statement.executeQuery().use { rs -> if (rs.next()) mapTab(rs) else null }
        }
    }

    private fun findPersonalTabInNewConnection(
        dataSource: DataSource,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): GuestTabModel? {
        return dataSource.connection.use { connection ->
            findPersonalTabForUpdate(connection, venueId, tableSessionId, userId)
        }
    }

    private fun findSharedTabForOwnerForUpdate(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        ownerUserId: Long,
    ): GuestTabModel? {
        return connection.prepareStatement(
            """
            SELECT id, venue_id, table_session_id, type, owner_user_id, status, split_bill_label, $splitBillWritableProjection
            FROM tab t
            WHERE venue_id = ?
              AND table_session_id = ?
              AND type = 'SHARED'
              AND owner_user_id = ?
              AND status = 'ACTIVE'
              AND split_bill_label IS NULL
            ORDER BY id
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableSessionId)
            statement.setLong(3, ownerUserId)
            statement.executeQuery().use { rs -> if (rs.next()) mapTab(rs) else null }
        }
    }

    fun findInviteForUpdate(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        token: String,
    ): Pair<Long, GuestTabModel>? {
        return connection.prepareStatement(
            """
            SELECT ti.id AS invite_id, t.id, t.venue_id, t.table_session_id, t.type, t.owner_user_id, t.status,
                   t.split_bill_label, $splitBillWritableProjection
            FROM tab_invite ti
            JOIN tab t ON t.id = ti.tab_id
            WHERE ti.token = ?
              AND ti.expires_at > now()
              AND t.venue_id = ?
              AND t.table_session_id = ?
              AND t.type = 'SHARED'
              AND t.status = 'ACTIVE'
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, token)
            statement.setLong(2, venueId)
            statement.setLong(3, tableSessionId)
            statement.executeQuery().use { rs -> if (rs.next()) rs.getLong("invite_id") to mapTab(rs) else null }
        }
    }

    private fun closeEmptyOwnedSharedTabsAfterJoin(
        connection: Connection,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
        joinedTabId: Long,
    ) {
        connection.prepareStatement(
            """
            UPDATE tab
            SET status = 'CLOSED'
            WHERE venue_id = ?
              AND table_session_id = ?
              AND type = 'SHARED'
              AND status = 'ACTIVE'
              AND split_bill_label IS NULL
              AND owner_user_id = ?
              AND id <> ?
              AND NOT EXISTS (
                  SELECT 1
                  FROM order_batches ob
                  WHERE ob.tab_id = tab.id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM tab_member tm
                  WHERE tm.tab_id = tab.id
                    AND tm.user_id <> ?
              )
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, tableSessionId)
            statement.setLong(3, userId)
            statement.setLong(4, joinedTabId)
            statement.setLong(5, userId)
            statement.executeUpdate()
        }
    }

    private fun ensureMember(
        connection: Connection,
        tabId: Long,
        userId: Long,
        role: String,
    ) {
        val exists =
            connection.prepareStatement(
                """
                SELECT 1 FROM tab_member WHERE tab_id = ? AND user_id = ?
                """.trimIndent(),
            ).use { check ->
                check.setLong(1, tabId)
                check.setLong(2, userId)
                check.executeQuery().use { it.next() }
            }
        if (exists) {
            return
        }
        connection.prepareStatement(
            """
            INSERT INTO tab_member (tab_id, user_id, role)
            VALUES (?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, tabId)
            statement.setLong(2, userId)
            statement.setString(3, role)
            executeInsertIgnoringDuplicate(connection) { statement.executeUpdate() }
        }
    }

    private fun isOwnerMember(
        connection: Connection,
        tabId: Long,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): Boolean {
        return connection.prepareStatement(
            """
            SELECT 1
            FROM tab t
            JOIN tab_member tm ON tm.tab_id = t.id
            WHERE t.id = ?
              AND t.venue_id = ?
              AND t.table_session_id = ?
              AND t.type = 'SHARED'
              AND t.status = 'ACTIVE'
              AND tm.user_id = ?
              AND tm.role = 'OWNER'
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, tabId)
            statement.setLong(2, venueId)
            statement.setLong(3, tableSessionId)
            statement.setLong(4, userId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    private fun ensureUserExists(
        connection: Connection,
        userId: Long,
    ) {
        connection.prepareStatement(
            """
            SELECT 1 FROM users WHERE telegram_user_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.executeQuery().use { rs ->
                if (rs.next()) {
                    return
                }
            }
        }
        connection.prepareStatement(
            """
            INSERT INTO users (telegram_user_id)
            VALUES (?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            executeInsertIgnoringDuplicate(connection) { statement.executeUpdate() }
        }
    }

    private inline fun executeInsertIgnoringDuplicate(
        connection: Connection,
        crossinline execute: () -> Unit,
    ) {
        if (connection.autoCommit) {
            try {
                execute()
            } catch (e: SQLException) {
                if (!e.isDuplicateKeyViolation()) {
                    throw e
                }
            }
            return
        }

        val savepoint = connection.setSavepoint()
        try {
            execute()
        } catch (e: SQLException) {
            try {
                connection.rollback(savepoint)
            } catch (_: SQLException) {
                // no-op
            }
            if (!e.isDuplicateKeyViolation()) {
                throw e
            }
        } finally {
            try {
                connection.releaseSavepoint(savepoint)
            } catch (_: SQLException) {
                // no-op
            }
        }
    }

    private fun SQLException.isDuplicateKeyViolation(): Boolean {
        if (sqlState == "23505") {
            return true
        }
        return generateSequence(nextException) { it.nextException }.any { it.sqlState == "23505" }
    }

    private fun mapTab(rs: java.sql.ResultSet): GuestTabModel =
        GuestTabModel(
            id = rs.getLong("id"),
            venueId = rs.getLong("venue_id"),
            tableSessionId = rs.getLong("table_session_id"),
            type = rs.getString("type"),
            ownerUserId = rs.getLong("owner_user_id").takeIf { !rs.wasNull() },
            status = rs.getString("status"),
            label = rs.getString("split_bill_label"),
            canAddItems = rs.getString("status") == "ACTIVE" && rs.getBoolean("split_bill_writable"),
        )
}
