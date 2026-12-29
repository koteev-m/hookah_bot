package com.hookah.platform.backend.platform

import com.hookah.platform.backend.miniapp.session.revokeStaffSessions
import com.hookah.platform.backend.miniapp.venue.RESET_MEMBER_DUTY
import com.hookah.platform.backend.miniapp.venue.staff.invalidateStaffPhotosForMember
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.slf4j.LoggerFactory
import java.sql.Connection
import java.sql.SQLException
import java.time.Instant
import javax.sql.DataSource

class PlatformVenueMemberRepository(private val dataSource: DataSource?) {
    private val logger = LoggerFactory.getLogger(PlatformVenueMemberRepository::class.java)

    suspend fun assignOwner(
        venueId: Long,
        userId: Long,
        role: String,
        invitedByUserId: Long?,
        venueOwnerAccountRepository: VenueOwnerAccountRepository? = null,
        enforceQuota: Boolean = false,
    ): PlatformOwnerAssignmentResult {
        val ds = dataSource ?: return PlatformOwnerAssignmentResult.DatabaseError
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val initialAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        if (!venueExists(connection, venueId)) {
                            return@use rollbackAndReturn(connection) { PlatformOwnerAssignmentResult.NotFound }
                        }
                        if (enforceQuota) {
                            val quotaRepository =
                                venueOwnerAccountRepository
                                    ?: return@use rollbackAndReturn(connection) {
                                        PlatformOwnerAssignmentResult.DatabaseError
                                    }
                            when (
                                val preparation =
                                    quotaRepository.prepareOwnerAssignmentInTransaction(
                                        connection = connection,
                                        venueId = venueId,
                                        ownerUserId = userId,
                                        defaultLimit = 1,
                                        updatedByUserId = invitedByUserId,
                                    )
                            ) {
                                is OwnerAccountAssignmentPreparationResult.Success -> Unit
                                is OwnerAccountAssignmentPreparationResult.QuotaExceeded ->
                                    return@use rollbackAndReturn(connection) {
                                        PlatformOwnerAssignmentResult.QuotaExceeded(preparation.summary)
                                    }
                                OwnerAccountAssignmentPreparationResult.OwnerAccountMismatch ->
                                    return@use rollbackAndReturn(connection) {
                                        PlatformOwnerAssignmentResult.OwnerAccountMismatch
                                    }
                                OwnerAccountAssignmentPreparationResult.NotFound ->
                                    return@use rollbackAndReturn(connection) {
                                        PlatformOwnerAssignmentResult.NotFound
                                    }
                                OwnerAccountAssignmentPreparationResult.DatabaseError ->
                                    return@use rollbackAndReturn(connection) {
                                        PlatformOwnerAssignmentResult.DatabaseError
                                    }
                            }
                        }
                        val existing = loadMember(connection, venueId, userId)
                        if (existing != null) {
                            val updatedRole = ensureRole(connection, venueId, userId, role, existing.role)
                            connection.commit()
                            return@use PlatformOwnerAssignmentResult.Success(
                                member = existing.copy(role = updatedRole),
                                alreadyMember = true,
                            )
                        }
                        val createdAt = Instant.now()
                        val inserted = insertMember(connection, venueId, userId, role, invitedByUserId, createdAt)
                        if (inserted == null) {
                            val after = loadMember(connection, venueId, userId)
                            if (after != null) {
                                val updatedRole = ensureRole(connection, venueId, userId, role, after.role)
                                connection.commit()
                                return@use PlatformOwnerAssignmentResult.Success(
                                    member = after.copy(role = updatedRole),
                                    alreadyMember = true,
                                )
                            }
                            return@use rollbackAndReturn(connection) { PlatformOwnerAssignmentResult.DatabaseError }
                        }
                        connection.commit()
                        PlatformOwnerAssignmentResult.Success(member = inserted, alreadyMember = false)
                    } catch (e: CancellationException) {
                        rollbackBestEffort(connection)
                        throw e
                    } catch (e: Exception) {
                        rollbackBestEffort(connection)
                        logger.warn(
                            "Failed to assign venue owner error_type={}",
                            e::class.simpleName ?: "unknown",
                        )
                        PlatformOwnerAssignmentResult.DatabaseError
                    } finally {
                        runCatching { connection.autoCommit = initialAutoCommit }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                PlatformOwnerAssignmentResult.DatabaseError
            }
        }
    }

    suspend fun revokeOwner(
        venueId: Long,
        userId: Long,
        actorUserId: Long,
    ): PlatformOwnerRevokeResult {
        val ds = dataSource ?: return PlatformOwnerRevokeResult.DatabaseError
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val initialAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        if (!venueExists(
                                connection,
                                venueId,
                            )
                        ) {
                            return@use rollbackAndReturn(connection) { PlatformOwnerRevokeResult.NotFound }
                        }
                        val members = loadMembersForOwnerRevoke(connection, venueId, userId)
                        val currentMember =
                            members.firstOrNull { it.userId == userId }
                                ?: return@use rollbackAndReturn(connection) {
                                    PlatformOwnerRevokeResult.NotFound
                                }
                        if (!currentMember.role.equals("OWNER", ignoreCase = true)) {
                            return@use rollbackAndReturn(connection) { PlatformOwnerRevokeResult.NotOwner }
                        }
                        val ownersCount = members.count { it.role.equals("OWNER", ignoreCase = true) }
                        if (ownersCount <= 1) {
                            return@use rollbackAndReturn(connection) { PlatformOwnerRevokeResult.LastOwner }
                        }
                        com.hookah.platform.backend.miniapp.venue.retireAssignments(
                            connection,
                            venueId,
                            userId,
                            actorUserId,
                        )
                        connection.prepareStatement(
                            """
                            DELETE FROM venue_members
                            WHERE venue_id = ? AND user_id = ? AND UPPER(role) = 'OWNER'
                            """.trimIndent(),
                        ).use { statement ->
                            statement.setLong(1, venueId)
                            statement.setLong(2, userId)
                            if (statement.executeUpdate() == 0) {
                                return@use rollbackAndReturn(connection) {
                                    PlatformOwnerRevokeResult.NotFound
                                }
                            }
                        }
                        revokeStaffSessions(connection, userId)
                        invalidateStaffPhotosForMember(connection, venueId, userId)
                        connection.commit()
                        PlatformOwnerRevokeResult.Success(
                            revokedMember = currentMember,
                            remainingOwnersCount = ownersCount - 1,
                        )
                    } catch (e: CancellationException) {
                        rollbackBestEffort(connection)
                        throw e
                    } catch (e: Exception) {
                        rollbackBestEffort(connection)
                        logger.warn(
                            "Failed to revoke venue owner error_type={}",
                            e::class.simpleName ?: "unknown",
                        )
                        PlatformOwnerRevokeResult.DatabaseError
                    } finally {
                        runCatching { connection.autoCommit = initialAutoCommit }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: SQLException) {
                PlatformOwnerRevokeResult.DatabaseError
            }
        }
    }

    private fun venueExists(
        connection: Connection,
        venueId: Long,
    ): Boolean {
        return connection.prepareStatement("SELECT 1 FROM venues WHERE id = ? FOR UPDATE").use { statement ->
            statement.setLong(1, venueId)
            statement.executeQuery().use { rs -> rs.next() }
        }
    }

    private fun loadMember(
        connection: Connection,
        venueId: Long,
        userId: Long,
    ): PlatformVenueMember? {
        return connection.prepareStatement(
            """
            SELECT role, created_at, invited_by_user_id
            FROM venue_members
            WHERE venue_id = ? AND user_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, userId)
            statement.executeQuery().use { rs ->
                if (rs.next()) {
                    PlatformVenueMember(
                        venueId = venueId,
                        userId = userId,
                        role = rs.getString("role"),
                        createdAt = rs.getTimestamp("created_at").toInstant(),
                        invitedByUserId = rs.getLong("invited_by_user_id").takeIf { !rs.wasNull() },
                    )
                } else {
                    null
                }
            }
        }
    }

    private fun loadMembersForOwnerRevoke(
        connection: Connection,
        venueId: Long,
        userId: Long,
    ): List<PlatformVenueMember> {
        return connection.prepareStatement(
            """
            SELECT user_id, role, created_at, invited_by_user_id
            FROM venue_members
            WHERE venue_id = ? AND (user_id = ? OR UPPER(role) = 'OWNER')
            ORDER BY user_id
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, userId)
            statement.executeQuery().use { rs ->
                val members = mutableListOf<PlatformVenueMember>()
                while (rs.next()) {
                    members.add(
                        PlatformVenueMember(
                            venueId = venueId,
                            userId = rs.getLong("user_id"),
                            role = rs.getString("role"),
                            createdAt = rs.getTimestamp("created_at").toInstant(),
                            invitedByUserId = rs.getLong("invited_by_user_id").takeIf { !rs.wasNull() },
                        ),
                    )
                }
                members
            }
        }
    }

    private fun ensureRole(
        connection: Connection,
        venueId: Long,
        userId: Long,
        targetRole: String,
        currentRole: String,
    ): String {
        if (currentRole.equals(targetRole, ignoreCase = true)) return currentRole
        updateRole(connection, venueId, userId, targetRole)
        return targetRole
    }

    private fun updateRole(
        connection: Connection,
        venueId: Long,
        userId: Long,
        role: String,
    ) {
        connection.prepareStatement(
            """
            UPDATE venue_members
            SET role = ?, $RESET_MEMBER_DUTY
            WHERE venue_id = ? AND user_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, role)
            statement.setString(2, java.util.UUID.randomUUID().toString())
            statement.setLong(3, venueId)
            statement.setLong(4, userId)
            statement.executeUpdate()
            revokeStaffSessions(connection, userId)
            invalidateStaffPhotosForMember(connection, venueId, userId)
        }
    }

    private fun insertMember(
        connection: Connection,
        venueId: Long,
        userId: Long,
        role: String,
        invitedByUserId: Long?,
        createdAt: Instant,
    ): PlatformVenueMember? {
        return try {
            connection.prepareStatement(
                """
                INSERT INTO venue_members (venue_id, user_id, role, created_at, invited_by_user_id)
                VALUES (?, ?, ?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, userId)
                statement.setString(3, role)
                statement.setTimestamp(4, java.sql.Timestamp.from(createdAt))
                if (invitedByUserId != null) {
                    statement.setLong(5, invitedByUserId)
                } else {
                    statement.setNull(5, java.sql.Types.BIGINT)
                }
                statement.executeUpdate()
            }
            PlatformVenueMember(
                venueId = venueId,
                userId = userId,
                role = role,
                createdAt = createdAt,
                invitedByUserId = invitedByUserId,
            )
        } catch (e: SQLException) {
            logger.debug("Failed to insert venue owner membership error_type={}", e::class.simpleName ?: "unknown")
            null
        }
    }

    private fun rollbackBestEffort(connection: Connection) {
        runCatching { connection.rollback() }
    }

    private fun <T> rollbackAndReturn(
        connection: Connection,
        block: () -> T,
    ): T {
        runCatching { connection.rollback() }
        return block()
    }
}

data class PlatformVenueMember(
    val venueId: Long,
    val userId: Long,
    val role: String,
    val createdAt: Instant,
    val invitedByUserId: Long?,
)

sealed interface PlatformOwnerAssignmentResult {
    data class Success(val member: PlatformVenueMember, val alreadyMember: Boolean) : PlatformOwnerAssignmentResult

    data class QuotaExceeded(val summary: VenueOwnerQuotaSummary) : PlatformOwnerAssignmentResult

    data object OwnerAccountMismatch : PlatformOwnerAssignmentResult

    data object NotFound : PlatformOwnerAssignmentResult

    data object DatabaseError : PlatformOwnerAssignmentResult
}

sealed interface PlatformOwnerRevokeResult {
    data class Success(
        val revokedMember: PlatformVenueMember,
        val remainingOwnersCount: Int,
    ) : PlatformOwnerRevokeResult

    data object NotFound : PlatformOwnerRevokeResult

    data object NotOwner : PlatformOwnerRevokeResult

    data object LastOwner : PlatformOwnerRevokeResult

    data object DatabaseError : PlatformOwnerRevokeResult
}
