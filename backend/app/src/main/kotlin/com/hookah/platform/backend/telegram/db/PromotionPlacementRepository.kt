package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.miniapp.subscription.SubscriptionStatus
import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Instant
import java.util.Locale
import javax.sql.DataSource

enum class PromotionPlacementSurface(val dbValue: String) {
    GLOBAL_PROMOTIONS_TOP("GLOBAL_PROMOTIONS_TOP"),
    VENUE_PROMOTIONS_TOP("VENUE_PROMOTIONS_TOP"),
    ;

    companion object {
        fun fromDb(value: String?): PromotionPlacementSurface? {
            val normalized = value?.trim()?.uppercase(Locale.ROOT) ?: return null
            return entries.firstOrNull { it.dbValue == normalized }
        }
    }
}

enum class PromotionPlacementStatus(val dbValue: String) {
    PENDING("PENDING"),
    APPROVED("APPROVED"),
    ACTIVE("ACTIVE"),
    PAUSED("PAUSED"),
    REJECTED("REJECTED"),
    ARCHIVED("ARCHIVED"),
    ;

    companion object {
        fun fromDb(value: String?): PromotionPlacementStatus? {
            val normalized = value?.trim()?.uppercase(Locale.ROOT) ?: return null
            return entries.firstOrNull { it.dbValue == normalized }
        }
    }
}

data class PromotionPlacement(
    val id: Long,
    val promotionId: Long,
    val venueId: Long,
    val venueName: String,
    val venueCity: String?,
    val venueAddress: String?,
    val promotionTitle: String,
    val promotionDescription: String,
    val promotionTemplateType: VenuePromotionTemplateType,
    val promotionStatus: VenuePromotionStatus,
    val surface: PromotionPlacementSurface,
    val status: PromotionPlacementStatus,
    val startsAt: Instant?,
    val endsAt: Instant?,
    val priority: Int,
    val requestedByUserId: Long,
    val approvedByUserId: Long?,
    val approvedAt: Instant?,
    val rejectedReason: String?,
    val createdAt: Instant,
    val updatedAt: Instant,
    val primaryImageFileId: String?,
)

class PromotionPlacementRepository(
    private val dataSource: DataSource?,
    private val audit: TransactionalAuditLogWriter? = null,
) {
    suspend fun createRequest(
        promotionId: Long,
        venueId: Long,
        surface: PromotionPlacementSurface,
        requestedByUserId: Long,
        startsAt: Instant? = null,
        endsAt: Instant? = null,
    ): PromotionPlacement? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        validatePeriod(startsAt, endsAt)
        return withContext(Dispatchers.IO) {
            try {
                createPlacementRequest(ds, venueId) { connection ->
                    if (!isBannerPromotionForVenue(connection, venueId, promotionId)) {
                        return@createPlacementRequest null
                    }
                    val pending = pendingId(connection, venueId, promotionId, surface)
                    if (pending != null) return@createPlacementRequest selectPlacement(connection, pending)
                    val id =
                        connection.prepareStatement(
                            """
                            INSERT INTO promotion_placements (
                                promotion_id, venue_id, surface, status, starts_at, ends_at, requested_by_user_id
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            """.trimIndent(),
                            Statement.RETURN_GENERATED_KEYS,
                        ).use { statement ->
                            statement.setLong(1, promotionId)
                            statement.setLong(2, venueId)
                            statement.setString(3, surface.dbValue)
                            statement.setString(4, PromotionPlacementStatus.PENDING.dbValue)
                            setInstant(statement, 5, startsAt)
                            setInstant(statement, 6, endsAt)
                            statement.setLong(7, requestedByUserId)
                            statement.executeUpdate()
                            statement.generatedKeys.use { keys ->
                                if (!keys.next()) throw SQLException("No generated key for promotion placement")
                                keys.getLong(1)
                            }
                        }
                    val row = checkNotNull(selectPlacement(connection, id))
                    recordPlacementAudit(
                        audit,
                        connection,
                        requestedByUserId,
                        "PLACEMENT_REQUESTED",
                        PlacementKind.PROMOTION,
                        row.state(),
                    )
                    row
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal suspend fun listEligibleBanners(venueId: Long): List<Pair<Long, String>> =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT id, title FROM venue_promotions
                        WHERE venue_id = ? AND template_type = 'BANNER' AND status <> 'ARCHIVED'
                        ORDER BY updated_at DESC, id DESC LIMIT 100
                        """.trimIndent(),
                    ).use { query ->
                        query.setLong(1, venueId)
                        query.executeQuery().use { rows ->
                            buildList { while (rows.next()) add(rows.getLong(1) to rows.getString(2)) }
                        }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }

    suspend fun listPending(limit: Int = 20): List<PromotionPlacement> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${placementColumns()}
                        FROM promotion_placements pp
                        JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
                        JOIN venues v ON v.id = pp.venue_id
                        LEFT JOIN venue_promotion_media m ON m.id = (
                            SELECT m2.id
                            FROM venue_promotion_media m2
                            WHERE m2.promotion_id = p.id AND m2.media_type = ?
                            ORDER BY m2.sort_order ASC, m2.id ASC
                            LIMIT 1
                        )
                        WHERE pp.status = ?
                        ORDER BY pp.created_at ASC, pp.id ASC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, VenuePromotionMediaType.IMAGE.dbValue)
                        statement.setString(2, PromotionPlacementStatus.PENDING.dbValue)
                        statement.setInt(3, limit.coerceIn(1, 100))
                        statement.executeQuery().use { rs -> rs.toPlacements() }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listActiveForPlatformManagement(
        limit: Int = 20,
        now: Instant = Instant.now(),
    ): List<PromotionPlacement> = listByStatusForPlatformManagement(PromotionPlacementStatus.ACTIVE, limit, now)

    suspend fun listFinishedForPlatformManagement(
        limit: Int = 20,
        now: Instant = Instant.now(),
    ): List<PromotionPlacement> = listFinishedForManagement(venueId = null, now = now, limit = limit)

    suspend fun listForVenueManagement(
        venueId: Long,
        status: PromotionPlacementStatus,
        limit: Int = 20,
        now: Instant = Instant.now(),
    ): List<PromotionPlacement> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val statusFilter = if (status == PromotionPlacementStatus.ACTIVE) "IN (?, 'APPROVED')" else "= ?"
        val activePeriodFilter =
            if (status == PromotionPlacementStatus.ACTIVE) {
                "AND (pp.ends_at IS NULL OR pp.ends_at >= ?)"
            } else {
                ""
            }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${placementColumns()}
                        FROM promotion_placements pp
                        JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
                        JOIN venues v ON v.id = pp.venue_id
                        LEFT JOIN venue_promotion_media m ON m.id = (
                            SELECT m2.id
                            FROM venue_promotion_media m2
                            WHERE m2.promotion_id = p.id AND m2.media_type = ?
                            ORDER BY m2.sort_order ASC, m2.id ASC
                            LIMIT 1
                        )
                        WHERE pp.venue_id = ?
                          AND pp.status $statusFilter
                          $activePeriodFilter
                        ORDER BY pp.updated_at DESC, pp.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setString(index++, VenuePromotionMediaType.IMAGE.dbValue)
                        statement.setLong(index++, venueId)
                        statement.setString(index++, status.dbValue)
                        if (status == PromotionPlacementStatus.ACTIVE) {
                            statement.setTimestamp(index++, Timestamp.from(now))
                        }
                        statement.setInt(index, limit.coerceIn(1, 100))
                        statement.executeQuery().use { rs -> rs.toPlacements() }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listFinishedForVenueManagement(
        venueId: Long,
        limit: Int = 20,
        now: Instant = Instant.now(),
    ): List<PromotionPlacement> = listFinishedForManagement(venueId = venueId, now = now, limit = limit)

    suspend fun getForVenueManagement(
        venueId: Long,
        id: Long,
    ): PromotionPlacement? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${placementColumns()}
                        FROM promotion_placements pp
                        JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
                        JOIN venues v ON v.id = pp.venue_id
                        LEFT JOIN venue_promotion_media m ON m.id = (
                            SELECT m2.id
                            FROM venue_promotion_media m2
                            WHERE m2.promotion_id = p.id AND m2.media_type = ?
                            ORDER BY m2.sort_order ASC, m2.id ASC
                            LIMIT 1
                        )
                        WHERE pp.venue_id = ?
                          AND pp.id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, VenuePromotionMediaType.IMAGE.dbValue)
                        statement.setLong(2, venueId)
                        statement.setLong(3, id)
                        statement.executeQuery().use { rs -> if (rs.next()) rs.toPlacement() else null }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun getForPlatformManagement(id: Long): PromotionPlacement? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection -> selectPlacement(connection, id) }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun approve(
        id: Long,
        platformUserId: Long,
    ): PromotionPlacement? =
        botPlacementModeration { moderate(id, PlacementDecision(PlacementAction.APPROVE, platformUserId)) }

    suspend fun approveForPeriod(
        id: Long,
        platformUserId: Long,
        startsAt: Instant,
        endsAt: Instant,
    ): PromotionPlacement? =
        botPlacementModeration {
            moderate(id, PlacementDecision(PlacementAction.APPROVE, platformUserId, startsAt, endsAt))
        }

    suspend fun reject(
        id: Long,
        platformUserId: Long,
        reason: String? = null,
    ): PromotionPlacement? =
        botPlacementModeration {
            moderate(id, PlacementDecision(PlacementAction.REJECT, platformUserId, rejectedReason = reason?.trim()))
        }

    suspend fun pause(
        id: Long,
        platformUserId: Long? = null,
    ): PromotionPlacement? =
        botPlacementModeration { moderate(id, PlacementDecision(PlacementAction.PAUSE, platformUserId)) }

    suspend fun archive(
        id: Long,
        platformUserId: Long? = null,
    ): PromotionPlacement? =
        botPlacementModeration { moderate(id, PlacementDecision(PlacementAction.ARCHIVE, platformUserId)) }

    internal suspend fun moderate(
        id: Long,
        decision: PlacementDecision,
    ): PlacementMutation<PromotionPlacement>? {
        validatePeriod(decision.startsAt, decision.endsAt)
        return moderatePlacement(
            dataSource,
            PlacementKind.PROMOTION,
            id,
            decision,
            audit,
            ::selectPlacement,
            { it.state() },
            { _, _ -> },
        )
    }

    suspend fun listActiveForGlobalPromotions(
        now: Instant = Instant.now(),
        limit: Int = 5,
    ): List<PromotionPlacement> =
        listActiveForSurface(
            surface = PromotionPlacementSurface.GLOBAL_PROMOTIONS_TOP,
            venueId = null,
            now = now,
            limit = limit,
        )

    suspend fun listActiveForVenuePromotions(
        venueId: Long,
        now: Instant = Instant.now(),
        limit: Int = 5,
    ): List<PromotionPlacement> =
        listActiveForSurface(
            surface = PromotionPlacementSurface.VENUE_PROMOTIONS_TOP,
            venueId = venueId,
            now = now,
            limit = limit,
        )

    private suspend fun listActiveForSurface(
        surface: PromotionPlacementSurface,
        venueId: Long?,
        now: Instant,
        limit: Int,
    ): List<PromotionPlacement> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        val venueFilter = if (venueId == null) "" else "AND pp.venue_id = ?"
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${placementColumns()}
                        FROM promotion_placements pp
                        JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
                        JOIN venues v ON v.id = pp.venue_id
                        JOIN venue_promotion_media m ON m.id = (
                            SELECT m2.id
                            FROM venue_promotion_media m2
                            WHERE m2.promotion_id = p.id AND m2.media_type = ?
                            ORDER BY m2.sort_order ASC, m2.id ASC
                            LIMIT 1
                        )
                        LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                        WHERE pp.surface = ?
                          AND pp.status = ?
                          AND (pp.starts_at IS NULL OR pp.starts_at <= ?)
                          AND (pp.ends_at IS NULL OR pp.ends_at >= ?)
                          AND p.status = ?
                          AND p.template_type = ?
                          AND (p.starts_at IS NULL OR p.starts_at <= ?)
                          AND (p.ends_at IS NULL OR p.ends_at >= ?)
                          AND v.status = ?
                          AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                          $venueFilter
                        ORDER BY pp.priority ASC,
                                 CASE WHEN pp.starts_at IS NULL THEN 1 ELSE 0 END,
                                 pp.starts_at DESC,
                                 pp.created_at DESC,
                                 pp.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setString(index++, VenuePromotionMediaType.IMAGE.dbValue)
                        statement.setString(index++, surface.dbValue)
                        statement.setString(index++, PromotionPlacementStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                        statement.setString(index++, VenuePromotionTemplateType.BANNER.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setString(index++, VenueStatus.PUBLISHED.dbValue)
                        blockedStatuses.forEach { status -> statement.setString(index++, status) }
                        if (venueId != null) {
                            statement.setLong(index++, venueId)
                        }
                        statement.setInt(index, limit.coerceIn(1, 20))
                        statement.executeQuery().use { rs -> rs.toPlacements() }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private suspend fun listByStatusForPlatformManagement(
        status: PromotionPlacementStatus,
        limit: Int,
        now: Instant? = null,
    ): List<PromotionPlacement> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val statusFilter = if (status == PromotionPlacementStatus.ACTIVE) "IN (?, 'APPROVED')" else "= ?"
        val activePeriodFilter =
            if (status == PromotionPlacementStatus.ACTIVE && now != null) {
                "AND (pp.ends_at IS NULL OR pp.ends_at >= ?)"
            } else {
                ""
            }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${placementColumns()}
                        FROM promotion_placements pp
                        JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
                        JOIN venues v ON v.id = pp.venue_id
                        LEFT JOIN venue_promotion_media m ON m.id = (
                            SELECT m2.id
                            FROM venue_promotion_media m2
                            WHERE m2.promotion_id = p.id AND m2.media_type = ?
                            ORDER BY m2.sort_order ASC, m2.id ASC
                            LIMIT 1
                        )
                        WHERE pp.status $statusFilter
                        $activePeriodFilter
                        ORDER BY pp.updated_at DESC, pp.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setString(index++, VenuePromotionMediaType.IMAGE.dbValue)
                        statement.setString(index++, status.dbValue)
                        if (status == PromotionPlacementStatus.ACTIVE && now != null) {
                            statement.setTimestamp(index++, Timestamp.from(now))
                        }
                        statement.setInt(index, limit.coerceIn(1, 100))
                        statement.executeQuery().use { rs -> rs.toPlacements() }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private suspend fun listFinishedForManagement(
        venueId: Long?,
        now: Instant,
        limit: Int,
    ): List<PromotionPlacement> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val venueFilter = if (venueId == null) "" else "AND pp.venue_id = ?"
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${placementColumns()}
                        FROM promotion_placements pp
                        JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
                        JOIN venues v ON v.id = pp.venue_id
                        LEFT JOIN venue_promotion_media m ON m.id = (
                            SELECT m2.id
                            FROM venue_promotion_media m2
                            WHERE m2.promotion_id = p.id AND m2.media_type = ?
                            ORDER BY m2.sort_order ASC, m2.id ASC
                            LIMIT 1
                        )
                        WHERE (
                            pp.status IN (?, ?, ?)
                            OR (pp.status IN (?, 'APPROVED') AND pp.ends_at IS NOT NULL AND pp.ends_at < ?)
                        )
                        $venueFilter
                        ORDER BY pp.updated_at DESC, pp.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setString(index++, VenuePromotionMediaType.IMAGE.dbValue)
                        statement.setString(index++, PromotionPlacementStatus.ARCHIVED.dbValue)
                        statement.setString(index++, PromotionPlacementStatus.REJECTED.dbValue)
                        statement.setString(index++, PromotionPlacementStatus.PAUSED.dbValue)
                        statement.setString(index++, PromotionPlacementStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        if (venueId != null) {
                            statement.setLong(index++, venueId)
                        }
                        statement.setInt(index, limit.coerceIn(1, 100))
                        statement.executeQuery().use { rs -> rs.toPlacements() }
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun pendingId(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
        surface: PromotionPlacementSurface,
    ): Long? =
        connection.prepareStatement(
            """
            SELECT id FROM promotion_placements
            WHERE venue_id = ? AND promotion_id = ? AND surface = ? AND status = 'PENDING'
            ORDER BY id LIMIT 1
            """.trimIndent(),
        ).use { query ->
            query.setLong(1, venueId)
            query.setLong(2, promotionId)
            query.setString(3, surface.dbValue)
            query.executeQuery().use { if (it.next()) it.getLong(1) else null }
        }

    private fun isBannerPromotionForVenue(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1
            FROM venue_promotions
            WHERE venue_id = ?
              AND id = ?
              AND template_type = ?
              AND status <> 'ARCHIVED'
            LIMIT 1
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, promotionId)
            statement.setString(3, VenuePromotionTemplateType.BANNER.dbValue)
            statement.executeQuery().use { rs -> rs.next() }
        }

    private fun selectPlacement(
        connection: Connection,
        id: Long,
    ): PromotionPlacement? =
        connection.prepareStatement(
            """
            SELECT ${placementColumns()}
            FROM promotion_placements pp
            JOIN venue_promotions p ON p.id = pp.promotion_id AND p.venue_id = pp.venue_id
            JOIN venues v ON v.id = pp.venue_id
            LEFT JOIN venue_promotion_media m ON m.id = (
                SELECT m2.id
                FROM venue_promotion_media m2
                WHERE m2.promotion_id = p.id AND m2.media_type = ?
                ORDER BY m2.sort_order ASC, m2.id ASC
                LIMIT 1
            )
            WHERE pp.id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, VenuePromotionMediaType.IMAGE.dbValue)
            statement.setLong(2, id)
            statement.executeQuery().use { rs -> if (rs.next()) rs.toPlacement() else null }
        }

    private fun placementColumns(): String =
        """
        pp.id,
        pp.promotion_id,
        pp.venue_id,
        v.name AS venue_name,
        v.city AS venue_city,
        v.address AS venue_address,
        p.title AS promotion_title,
        p.description AS promotion_description,
        p.template_type AS promotion_template_type,
        p.status AS promotion_status,
        pp.surface,
        pp.status,
        pp.starts_at,
        pp.ends_at,
        pp.priority,
        pp.requested_by_user_id,
        pp.approved_by_user_id,
        pp.approved_at,
        pp.rejected_reason,
        pp.created_at,
        pp.updated_at,
        m.telegram_file_id AS primary_image_file_id
        """.trimIndent()

    private fun ResultSet.toPlacements(): List<PromotionPlacement> {
        val placements = mutableListOf<PromotionPlacement>()
        while (next()) {
            toPlacement()?.let { placements += it }
        }
        return placements
    }

    private fun ResultSet.toPlacement(): PromotionPlacement? {
        val surface = PromotionPlacementSurface.fromDb(getString("surface")) ?: return null
        val status = PromotionPlacementStatus.fromDb(getString("status")) ?: return null
        val promotionStatus = VenuePromotionStatus.fromDb(getString("promotion_status")) ?: return null
        val templateType = VenuePromotionTemplateType.fromDb(getString("promotion_template_type")) ?: return null
        val approvedUserId = getLong("approved_by_user_id").let { if (wasNull()) null else it }
        return PromotionPlacement(
            id = getLong("id"),
            promotionId = getLong("promotion_id"),
            venueId = getLong("venue_id"),
            venueName = getString("venue_name"),
            venueCity = getString("venue_city"),
            venueAddress = getString("venue_address"),
            promotionTitle = getString("promotion_title"),
            promotionDescription = getString("promotion_description"),
            promotionTemplateType = templateType,
            promotionStatus = promotionStatus,
            surface = surface,
            status = status,
            startsAt = getTimestamp("starts_at")?.toInstant(),
            endsAt = getTimestamp("ends_at")?.toInstant(),
            priority = getInt("priority"),
            requestedByUserId = getLong("requested_by_user_id"),
            approvedByUserId = approvedUserId,
            approvedAt = getTimestamp("approved_at")?.toInstant(),
            rejectedReason = getString("rejected_reason"),
            createdAt = getTimestamp("created_at").toInstant(),
            updatedAt = getTimestamp("updated_at").toInstant(),
            primaryImageFileId = getString("primary_image_file_id"),
        )
    }

    private fun validatePeriod(
        startsAt: Instant?,
        endsAt: Instant?,
    ) {
        require(startsAt == null || endsAt == null || startsAt < endsAt) {
            "placement start must be before end"
        }
    }

    private fun setInstant(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: Instant?,
    ) {
        if (value == null) {
            statement.setObject(index, null)
        } else {
            statement.setTimestamp(index, Timestamp.from(value))
        }
    }
}
