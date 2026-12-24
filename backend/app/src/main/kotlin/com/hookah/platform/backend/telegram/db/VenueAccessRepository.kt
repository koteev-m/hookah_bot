package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.miniapp.venue.DutyAccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import javax.sql.DataSource

class VenueAccessRepository(private val dataSource: DataSource?) {
    suspend fun duty(
        userId: Long,
        venueId: Long,
    ): DutyAccess =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw com.hookah.platform.backend.api.DatabaseUnavailableException()
            ds.connection.use { duty(it, userId, venueId) }
        }

    fun duty(
        connection: Connection,
        userId: Long,
        venueId: Long,
    ): DutyAccess =
        DutyAccess.read(
            connection,
            userId,
            venueId,
        )

    data class VenueMembership(
        val venueId: Long,
        val role: String,
        val venueName: String? = null,
        val venueCity: String? = null,
        val venueStatus: String? = null,
    )

    data class VenueMemberSummary(
        val userId: Long,
        val role: String,
        val username: String?,
        val firstName: String?,
        val lastName: String?,
    )

    suspend fun hasVenueRole(userId: Long): Boolean {
        val ds = dataSource ?: return false
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                connection.prepareStatement(
                    """
                    SELECT 1
                    FROM venue_members vm
                    JOIN venues v ON v.id = vm.venue_id
                    WHERE vm.user_id = ?
                      AND COALESCE(v.status, 'DRAFT') <> 'DELETED'
                    LIMIT 1
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, userId)
                    statement.executeQuery().use { rs -> rs.next() }
                }
            }
        }
    }

    suspend fun hasVenueAdminOrOwner(
        userId: Long,
        venueId: Long,
    ): Boolean {
        val ds = dataSource ?: return false
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection -> hasVenueAdminOrOwner(connection, userId, venueId) }
        }
    }

    suspend fun hasVenueOwner(
        userId: Long,
        venueId: Long,
    ): Boolean {
        val ds = dataSource ?: return false
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection -> hasVenueOwner(connection, userId, venueId) }
        }
    }

    fun hasVenueOwner(
        connection: Connection,
        userId: Long,
        venueId: Long,
    ): Boolean {
        return connection.prepareStatement(
            """
            SELECT 1
            FROM venue_members vm
            JOIN venues v ON v.id = vm.venue_id
            WHERE vm.user_id = ? AND vm.venue_id = ? AND vm.role = 'OWNER'
              AND COALESCE(v.status, 'DRAFT') <> 'DELETED'
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, venueId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    fun hasVenueAdminOrOwner(
        connection: Connection,
        userId: Long,
        venueId: Long,
    ): Boolean {
        return connection.prepareStatement(
            """
            SELECT 1
            FROM venue_members vm
            JOIN venues v ON v.id = vm.venue_id
            WHERE vm.user_id = ? AND vm.venue_id = ? AND vm.role IN ('OWNER', 'ADMIN', 'MANAGER')
              AND COALESCE(v.status, 'DRAFT') <> 'DELETED'
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, venueId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    suspend fun listVenueMemberships(userId: Long): List<VenueMembership> {
        val ds = dataSource ?: return emptyList()
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                connection.prepareStatement(
                    """
                    SELECT vm.venue_id,
                           vm.role,
                           v.name AS venue_name,
                           v.city AS venue_city,
                           v.status AS venue_status
                    FROM venue_members vm
                    JOIN venues v ON v.id = vm.venue_id
                    WHERE vm.user_id = ?
                      AND COALESCE(v.status, 'DRAFT') <> 'DELETED'
                    ORDER BY vm.venue_id
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, userId)
                    statement.executeQuery().use { rs ->
                        val result = mutableListOf<VenueMembership>()
                        while (rs.next()) {
                            result.add(
                                VenueMembership(
                                    venueId = rs.getLong("venue_id"),
                                    role = rs.getString("role"),
                                    venueName = rs.getString("venue_name"),
                                    venueCity = rs.getString("venue_city"),
                                    venueStatus = rs.getString("venue_status"),
                                ),
                            )
                        }
                        result
                    }
                }
            }
        }
    }

    suspend fun findVenueMembership(
        userId: Long,
        venueId: Long,
    ): VenueMembership? = findVenueMembership(userId, venueId, includeDeleted = false)

    suspend fun findVenueMembershipIncludingDeleted(
        userId: Long,
        venueId: Long,
    ): VenueMembership? = findVenueMembership(userId, venueId, includeDeleted = true)

    private suspend fun findVenueMembership(
        userId: Long,
        venueId: Long,
        includeDeleted: Boolean,
    ): VenueMembership? {
        val ds = dataSource ?: return null
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection -> findVenueMembership(connection, userId, venueId, includeDeleted) }
        }
    }

    suspend fun listVenueMembers(venueId: Long): List<VenueMemberSummary> {
        val ds = dataSource ?: return emptyList()
        return withContext(Dispatchers.IO) {
            ds.connection.use { connection ->
                connection.prepareStatement(
                    """
                    SELECT vm.user_id,
                           vm.role,
                           u.username,
                           u.first_name,
                           u.last_name
                    FROM venue_members vm
                    LEFT JOIN users u ON u.telegram_user_id = vm.user_id
                    WHERE vm.venue_id = ?
                    ORDER BY CASE
                                 WHEN vm.role = 'OWNER' THEN 0
                                 WHEN vm.role = 'ADMIN' THEN 1
                                 WHEN vm.role = 'MANAGER' THEN 2
                                 WHEN vm.role = 'STAFF' THEN 3
                                 ELSE 4
                             END,
                             vm.created_at,
                             vm.user_id
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.executeQuery().use { rs ->
                        val result = mutableListOf<VenueMemberSummary>()
                        while (rs.next()) {
                            result.add(
                                VenueMemberSummary(
                                    userId = rs.getLong("user_id"),
                                    role = rs.getString("role"),
                                    username = rs.getString("username"),
                                    firstName = rs.getString("first_name"),
                                    lastName = rs.getString("last_name"),
                                ),
                            )
                        }
                        result
                    }
                }
            }
        }
    }

    companion object {
        internal fun findVenueMembership(
            connection: Connection,
            userId: Long,
            venueId: Long,
            includeDeleted: Boolean = false,
        ): VenueMembership? {
            val deletedFilter = if (includeDeleted) "" else "AND COALESCE(v.status, 'DRAFT') <> 'DELETED'"
            return connection.prepareStatement(
                """
                SELECT vm.venue_id,
                       vm.role,
                       v.name AS venue_name,
                       v.city AS venue_city,
                       v.status AS venue_status
                FROM venue_members vm
                JOIN venues v ON v.id = vm.venue_id
                WHERE vm.user_id = ? AND vm.venue_id = ?
                  $deletedFilter
                LIMIT 1
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, venueId)
                statement.executeQuery().use { rs ->
                    if (!rs.next()) return null
                    VenueMembership(
                        venueId = rs.getLong("venue_id"),
                        role = rs.getString("role"),
                        venueName = rs.getString("venue_name"),
                        venueCity = rs.getString("venue_city"),
                        venueStatus = rs.getString("venue_status"),
                    )
                }
            }
        }
    }
}
