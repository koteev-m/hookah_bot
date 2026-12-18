package com.hookah.platform.backend.miniapp.session

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.UnauthorizedException
import com.hookah.platform.backend.miniapp.api.StaffLogoutRequest
import com.hookah.platform.backend.miniapp.api.StaffRefreshRequest
import com.hookah.platform.backend.miniapp.api.StaffSessionDto
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.security.SecureRandom
import java.sql.Connection
import java.sql.SQLException
import java.time.Clock
import java.time.Instant
import java.util.Base64
import java.util.HexFormat
import java.util.UUID
import javax.sql.DataSource

private const val ABSOLUTE_SECONDS = 24 * 60 * 60L
private const val ABSENT_SECONDS = 4 * 60 * 60L
private const val ACCESS_SECONDS = 10 * 60L
private val random = SecureRandom()
private val encoder = Base64.getUrlEncoder().withoutPadding()

private fun digest(value: String): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))

private fun proofHash(proof: String): String {
    if (proof.length != 43 ||
        runCatching { encoder.encodeToString(Base64.getUrlDecoder().decode(proof)) }.getOrNull() != proof
    ) {
        throw UnauthorizedException()
    }
    return digest(proof)
}

private fun String.matchesHash(other: String?): Boolean =
    other != null && MessageDigest.isEqual(toByteArray(), other.toByteArray())

// A new grant after removal must never revive credentials from the previous grant.
internal fun revokeStaffSessions(
    connection: Connection,
    userId: Long,
) {
    connection.write("UPDATE staff_work_sessions SET revoked = TRUE WHERE user_id = ? AND NOT revoked", userId)
}

internal class StaffWorkSessions(
    private val source: DataSource?,
    private val tokens: SessionTokenService,
    private val clock: Clock,
) {
    private data class Session(
        val id: String,
        val user: Long,
        val memberships: String,
        val current: String,
        val previous: String?,
        val created: Long,
        val lastContact: Long,
        val issued: Long,
        val jwtId: String,
        val revoked: Boolean = false,
        val monitorOnly: Boolean = false,
    ) {
        val absoluteExpiry get() = created + ABSOLUTE_SECONDS

        fun requireActive(now: Long) {
            if (revoked || now < created || now >= absoluteExpiry || now >= lastContact + ABSENT_SECONDS) {
                throw UnauthorizedException()
            }
        }
    }

    suspend fun open(
        user: Long,
        signedLaunch: String,
        initialProof: String?,
    ): StaffSessionDto? =
        transaction { connection ->
            val scope = memberships(connection, user) ?: return@transaction null
            // Serialize first use of a signed launch, including concurrently opened copies.
            val lockUser = "SELECT telegram_user_id FROM users WHERE telegram_user_id = ? FOR UPDATE"
            connection.rows(lockUser, user) { it.getLong(1) }
            val launch = digest(signedLaunch)
            val existing =
                connection.rows("SELECT session_id FROM staff_work_sessions WHERE launch_hash = ?", launch) {
                    it.getString(1)
                }.singleOrNull()
            val now = clock.instant().epochSecond
            if (existing != null) {
                val row = lock(connection, existing)
                if (initialProof == null || row.revoked || row.previous != null || row.user != user ||
                    row.memberships != scope || !proofHash(initialProof).matchesHash(row.current)
                ) {
                    return@transaction null
                }
                row.requireActive(now)
                return@transaction issue(row, initialProof)
            }
            val proof = initialProof ?: encoder.encodeToString(ByteArray(32).also(random::nextBytes))
            val row =
                Session(
                    UUID.randomUUID().toString(), user, scope, proofHash(proof), null, now, now, now,
                    UUID.randomUUID().toString(),
                )
            connection.write("DELETE FROM staff_work_sessions WHERE created_epoch <= ?", now - ABSOLUTE_SECONDS)
            connection.write(
                """
                INSERT INTO staff_work_sessions
                    (session_id, user_id, launch_hash, membership_hash, proof_hash, created_epoch,
                     last_contact_epoch, issued_epoch, jwt_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
                row.id, row.user, launch, row.memberships, row.current, now, now, now, row.jwtId,
            )
            issue(row, proof)
        }

    suspend fun authorize(
        id: String,
        user: Long,
        monitorRead: Boolean,
        foreground: Boolean,
    ) {
        transaction { connection ->
            val row = lock(connection, id)
            val now = clock.instant().epochSecond
            if (row.user != user) throw UnauthorizedException()
            row.requireActive(now)
            checkMemberships(connection, row)
            if (row.monitorOnly && !monitorRead) throw ForbiddenException()
            if (foreground && now > row.lastContact) {
                connection.write("UPDATE staff_work_sessions SET last_contact_epoch = ? WHERE session_id = ?", now, id)
            }
        }
    }

    suspend fun rotate(
        request: StaffRefreshRequest,
        verifyActor: (Long) -> Unit,
    ): StaffSessionDto {
        val proof = proofHash(request.refreshToken)
        val next = proofHash(request.nextRefreshToken)
        if (next.matchesHash(proof)) throw UnauthorizedException()
        return transaction { connection ->
            val row = lock(connection, request.sessionId)
            val now = clock.instant().epochSecond
            row.requireActive(now)
            val retry = proof.matchesHash(row.previous) && next.matchesHash(row.current)
            if (!retry && (!proof.matchesHash(row.current) || next.matchesHash(row.previous))) {
                throw UnauthorizedException()
            }
            verifyActor(row.user)
            checkMemberships(connection, row)
            // Lost response: only the holder of BOTH the consumed and replacement proofs can
            // recover this rotation. The old proof alone cannot mint or revoke credentials.
            if (retry && now < row.issued + ACCESS_SECONDS - 90) {
                return@transaction issue(row, request.nextRefreshToken)
            }
            val updated =
                row.copy(current = next, previous = proof, issued = now, jwtId = UUID.randomUUID().toString())
            connection.write(
                """
                UPDATE staff_work_sessions SET proof_hash = ?, previous_hash = ?, issued_epoch = ?, jwt_id = ?
                WHERE session_id = ?
                """.trimIndent(),
                updated.current,
                updated.previous,
                updated.issued,
                updated.jwtId,
                row.id,
            )
            issue(updated, request.nextRefreshToken)
        }
    }

    suspend fun restrict(
        request: StaffLogoutRequest,
        monitorOnly: Boolean,
    ) {
        val proof = proofHash(request.refreshToken)
        val pending = request.nextRefreshToken?.let(::proofHash)
        transaction { connection ->
            val row = lock(connection, request.sessionId)
            val completed = proof.matchesHash(row.previous) && row.current.matchesHash(pending)
            if (!completed && !proof.matchesHash(row.current)) throw UnauthorizedException()
            if (monitorOnly) {
                row.requireActive(clock.instant().epochSecond)
                checkMemberships(connection, row)
                connection.write("UPDATE staff_work_sessions SET monitor_only = TRUE WHERE session_id = ?", row.id)
            } else {
                connection.write("UPDATE staff_work_sessions SET revoked = TRUE WHERE session_id = ?", row.id)
            }
        }
    }

    private fun issue(
        row: Session,
        proof: String,
    ): StaffSessionDto {
        val issued =
            tokens.staffToken(
                row.user,
                row.id,
                Instant.ofEpochSecond(row.issued),
                Instant.ofEpochSecond(minOf(row.issued + ACCESS_SECONDS, row.absoluteExpiry)),
                row.jwtId,
            )
        return StaffSessionDto(
            issued.token,
            issued.expiresAtEpochSeconds,
            row.user,
            row.id,
            proof,
            row.absoluteExpiry,
            row.monitorOnly,
        )
    }

    private fun memberships(
        connection: Connection,
        user: Long,
    ): String? {
        val grants =
            connection.rows(
                """
                SELECT m.venue_id, m.role, m.created_at FROM venue_members m JOIN venues v ON v.id = m.venue_id
                JOIN users u ON u.telegram_user_id = m.user_id AND u.telegram_subject = m.user_id
                WHERE m.user_id = ? AND COALESCE(v.status, 'DRAFT') <> 'DELETED'
                ORDER BY m.venue_id
                """.trimIndent(),
                user,
            ) { rs ->
                VenueRoleMapping.fromDb(rs.getString("role"))?.let { role ->
                    "${rs.getLong("venue_id")}:${role.name}:${rs.getTimestamp("created_at").toInstant()}"
                }
            }.filterNotNull()
        return if (grants.isEmpty()) null else digest(grants.joinToString("|"))
    }

    private fun checkMemberships(
        connection: Connection,
        row: Session,
    ) {
        if (row.memberships != memberships(connection, row.user)) {
            connection.write("UPDATE staff_work_sessions SET revoked = TRUE WHERE session_id = ?", row.id)
            // Preserve invalidation even if a previously removed grant is subsequently restored.
            connection.commit()
            throw ForbiddenException()
        }
    }

    private fun lock(
        connection: Connection,
        id: String,
    ): Session {
        if (id.length != 36) throw UnauthorizedException()
        return connection.rows(
            "SELECT * FROM staff_work_sessions WHERE session_id = ? FOR UPDATE",
            id,
        ) { rs ->
            Session(
                id, rs.getLong("user_id"), rs.getString("membership_hash"),
                rs.getString("proof_hash"), rs.getString("previous_hash"),
                rs.getLong("created_epoch"), rs.getLong("last_contact_epoch"),
                rs.getLong("issued_epoch"), rs.getString("jwt_id"), rs.getBoolean("revoked"),
                rs.getBoolean("monitor_only"),
            )
        }.singleOrNull() ?: throw UnauthorizedException()
    }

    private suspend fun <T> transaction(block: (Connection) -> T): T =
        withContext(Dispatchers.IO) {
            val dataSource = source ?: throw DatabaseUnavailableException()
            try {
                dataSource.connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        val result = block(connection)
                        connection.commit()
                        result
                    } catch (failure: Throwable) {
                        connection.rollback()
                        throw failure
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
}
