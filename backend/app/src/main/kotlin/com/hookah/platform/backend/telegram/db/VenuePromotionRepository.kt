package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.location.lockVenueLocation
import com.hookah.platform.backend.miniapp.subscription.SubscriptionStatus
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.promotions.PromotionPolicySettings
import com.hookah.platform.backend.promotions.validatePromotionPeriod
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import javax.sql.DataSource

enum class VenuePromotionStatus(val dbValue: String) {
    DRAFT("DRAFT"),
    ACTIVE("ACTIVE"),
    PAUSED("PAUSED"),
    ARCHIVED("ARCHIVED"),
    ;

    companion object {
        fun fromDb(value: String?): VenuePromotionStatus? {
            val normalized = value?.trim()?.uppercase(Locale.ROOT) ?: return null
            return entries.firstOrNull { it.dbValue == normalized }
        }
    }
}

enum class VenuePromotionTemplateType(val dbValue: String) {
    TEXT_ONLY("TEXT_ONLY"),
    BANNER("BANNER"),
    HAPPY_HOURS_PERCENT("HAPPY_HOURS_PERCENT"),
    BIRTHDAY_DISCOUNT("BIRTHDAY_DISCOUNT"),
    COMBO("COMBO"),
    GIFT_WITH_ITEM("GIFT_WITH_ITEM"),
    NEW_GUEST_OFFER("NEW_GUEST_OFFER"),
    PROMO_CODE("PROMO_CODE"),
    LOYALTY_NTH_HOOKAH("LOYALTY_NTH_HOOKAH"),
    ;

    companion object {
        fun fromDb(value: String?): VenuePromotionTemplateType? {
            val normalized = value?.trim()?.uppercase(Locale.ROOT) ?: return null
            return entries.firstOrNull { it.dbValue == normalized }
        }
    }
}

data class VenuePromotion(
    val id: Long,
    val venueId: Long,
    val venueName: String,
    val title: String,
    val description: String,
    val terms: String?,
    val startsAt: Instant?,
    val endsAt: Instant?,
    val status: VenuePromotionStatus,
    val createdByUserId: Long,
    val createdAt: Instant,
    val updatedAt: Instant,
    val templateType: VenuePromotionTemplateType = VenuePromotionTemplateType.TEXT_ONLY,
)

data class PromotionPreview(
    val id: Long,
    val title: String,
    val templateType: VenuePromotionTemplateType,
    val startsAt: Instant?,
    val endsAt: Instant?,
)

data class PromotionVenueFeedItem(
    val venueId: Long,
    val venueName: String,
    val city: String?,
    val address: String?,
    val promotionsCount: Int,
    val previewPromotions: List<PromotionPreview>,
)

enum class VenuePromotionLifecycleSource {
    VENUE_MINI_APP,
    TELEGRAM_BOT,
}

enum class VenuePromotionLifecycleOutcome {
    APPLIED,
    NO_OP,
    STALE,
}

data class VenuePromotionLifecycleMutation(
    val promotion: VenuePromotion,
    val outcome: VenuePromotionLifecycleOutcome,
)

const val VENUE_PROMOTION_STATUS_CHANGED_ACTION = "VENUE_PROMOTION_STATUS_CHANGED"
const val VENUE_PROMOTION_ARCHIVED_ACTION = "VENUE_PROMOTION_ARCHIVED"
const val VENUE_PROMOTION_CREATED_ACTION = "VENUE_PROMOTION_CREATED"

class VenuePromotionRepository(
    private val dataSource: DataSource?,
    private val ruleRepository: VenuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource),
    private val auditLogWriter: TransactionalAuditLogWriter = AuditLogRepository(dataSource),
) {
    internal val compatibility = PromotionPolicySettings(dataSource, auditLogWriter)

    suspend fun createPromotion(
        venueId: Long,
        title: String,
        description: String,
        terms: String?,
        startsAt: Instant? = null,
        endsAt: Instant? = null,
        templateType: VenuePromotionTemplateType = VenuePromotionTemplateType.TEXT_ONLY,
        createdByUserId: Long,
        source: VenuePromotionLifecycleSource,
        expectedVenueZone: ZoneId? = null,
        afterInsert: ((Connection, Long) -> Unit)? = null,
    ): VenuePromotion {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        if (templateType == VenuePromotionTemplateType.TEXT_ONLY && (startsAt != null || endsAt != null)) {
            validatePromotionPeriod(templateType, startsAt, endsAt)
        }
        val normalizedTitle = requireText(title, "title")
        val normalizedDescription = requireText(description, "description")
        val normalizedTerms = terms?.trim()?.takeIf { it.isNotBlank() }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val originalAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        val location = connection.lockVenueLocation(venueId)
                        if (expectedVenueZone != null) {
                            val actualZone =
                                location?.timezone?.let { runCatching { ZoneId.of(it) }.getOrNull() }
                                    ?: ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE)
                            if (actualZone != expectedVenueZone) {
                                throw InvalidInputException(
                                    "Часовой пояс заведения изменился. Обновите экран и проверьте период акции.",
                                )
                            }
                        }
                        val id =
                            connection.prepareStatement(
                                """
                                INSERT INTO venue_promotions (
                                    venue_id, title, description, terms, starts_at, ends_at, status, template_type,
                                    created_by_user_id
                                )
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """.trimIndent(),
                                Statement.RETURN_GENERATED_KEYS,
                            ).use { statement ->
                                statement.setLong(1, venueId)
                                statement.setString(2, normalizedTitle)
                                statement.setString(3, normalizedDescription)
                                statement.setString(4, normalizedTerms)
                                setInstant(statement, 5, startsAt)
                                setInstant(statement, 6, endsAt)
                                statement.setString(7, VenuePromotionStatus.DRAFT.dbValue)
                                statement.setString(8, templateType.dbValue)
                                statement.setLong(9, createdByUserId)
                                statement.executeUpdate()
                                statement.generatedKeys.use { keys ->
                                    if (!keys.next()) {
                                        throw SQLException("No generated key for venue promotion")
                                    }
                                    keys.getLong(1)
                                }
                            }
                        afterInsert?.invoke(connection, id)
                        val created =
                            selectPromotion(connection, venueId = venueId, promotionId = id)
                                ?: throw SQLException("Created venue promotion not found")
                        val createdRuleStates =
                            loadPromotionRuleStates(
                                connection = connection,
                                venueId = venueId,
                                promotionId = id,
                            )
                        appendCreationAudit(
                            connection = connection,
                            actorUserId = createdByUserId,
                            source = source,
                            promotion = created,
                            ruleStates = createdRuleStates,
                        )
                        connection.commit()
                        created
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = originalAutoCommit
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun updatePromotion(
        venueId: Long,
        promotionId: Long,
        actor: PromotionConfigurationActor,
        title: String? = null,
        description: String? = null,
        terms: String? = null,
        clearTerms: Boolean = false,
        startsAt: Instant? = null,
        endsAt: Instant? = null,
        clearEndsAt: Boolean = false,
        editRule: ((Connection, VenuePromotion) -> Unit)? = null,
        afterUpdate: ((Connection, VenuePromotion) -> Unit)? = null,
    ): VenuePromotion? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        require(!clearEndsAt || endsAt == null)
        val updates = mutableListOf<String>()
        val values = mutableListOf<Any?>()
        title?.let {
            updates += "title = ?"
            values += requireText(it, "title")
        }
        description?.let {
            updates += "description = ?"
            values += requireText(it, "description")
        }
        if (clearTerms) {
            updates += "terms = ?"
            values += null
        } else if (terms != null) {
            updates += "terms = ?"
            values += terms.trim().takeIf { it.isNotBlank() }
        }
        startsAt?.let {
            updates += "starts_at = ?"
            values += it
        }
        if (clearEndsAt) {
            updates += "ends_at = NULL"
        } else if (endsAt != null) {
            updates += "ends_at = ?"
            values += endsAt
        }
        val updatesPeriod = startsAt != null || endsAt != null || clearEndsAt
        if (updates.isEmpty() && editRule == null && afterUpdate == null) {
            return getPromotionForManagement(venueId, promotionId)
        }
        if (updates.isNotEmpty()) {
            updates += "updated_at = CURRENT_TIMESTAMP"
        }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val originalAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        val old = selectPromotion(connection, venueId, promotionId, forUpdate = true)
                        if (old == null) {
                            connection.rollback()
                            return@use null
                        }
                        if (old.status == VenuePromotionStatus.ARCHIVED) {
                            throw InvalidInputException("Архивную акцию нельзя редактировать.")
                        }
                        val parentSavepoint = connection.setSavepoint()
                        val updated =
                            if (updates.isEmpty()) {
                                old
                            } else {
                                connection.prepareStatement(
                                    """
                                    UPDATE venue_promotions
                                    SET ${updates.joinToString(", ")}
                                    WHERE venue_id = ? AND id = ?
                                    """.trimIndent(),
                                ).use { statement ->
                                    values.forEachIndexed { index, value ->
                                        setStatementValue(statement, index + 1, value)
                                    }
                                    statement.setLong(values.size + 1, venueId)
                                    statement.setLong(values.size + 2, promotionId)
                                    statement.executeUpdate()
                                }
                                selectPromotion(connection, venueId, promotionId)
                                    ?: throw SQLException("Locked promotion disappeared during configuration edit")
                            }
                        val fields = old.configurationChangesTo(updated)
                        if (fields.isEmpty) connection.rollback(parentSavepoint)
                        connection.releaseSavepoint(parentSavepoint)
                        val result = if (fields.isEmpty) old else updated
                        if (
                            updatesPeriod &&
                            (clearEndsAt || result.templateType == VenuePromotionTemplateType.TEXT_ONLY)
                        ) {
                            validatePromotionPeriod(result.templateType, result.startsAt, result.endsAt)
                        }
                        val periodChanged = old.startsAt != result.startsAt || old.endsAt != result.endsAt
                        if (editRule == null && afterUpdate == null && periodChanged) {
                            lockPromotionRulesForUpdate(connection, venueId, promotionId)
                            connection.prepareStatement(
                                """
                                UPDATE promotion_rules
                                SET version = version + 1,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE venue_id = ? AND promotion_id = ?
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setLong(1, venueId)
                                statement.setLong(2, promotionId)
                                statement.executeUpdate()
                            }
                        }
                        val ruleChanges =
                            if (editRule == null) {
                                emptyList()
                            } else {
                                ruleRepository.editPromotionConfigurationRules(
                                    connection,
                                    venueId,
                                    promotionId,
                                    preserveVersionChange = !fields.isEmpty,
                                ) {
                                    editRule(connection, result)
                                }
                            }
                        afterUpdate?.invoke(connection, result)
                        auditLogWriter.appendPromotionConfigurationAudit(
                            connection,
                            actor,
                            venueId,
                            promotionId,
                            fields,
                            ruleChanges,
                        )
                        connection.commit()
                        result
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = originalAutoCommit
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun mutatePromotionLifecycle(
        venueId: Long,
        promotionId: Long,
        expectedStatus: VenuePromotionStatus,
        targetStatus: VenuePromotionStatus,
        actorUserId: Long,
        source: VenuePromotionLifecycleSource,
    ): VenuePromotionLifecycleMutation? {
        require(venueId > 0L) { "venueId must be positive" }
        require(promotionId > 0L) { "promotionId must be positive" }
        require(actorUserId > 0L) { "actorUserId must be positive" }
        require(
            targetStatus in
                setOf(
                    VenuePromotionStatus.ACTIVE,
                    VenuePromotionStatus.PAUSED,
                    VenuePromotionStatus.ARCHIVED,
                ),
        ) { "unsupported promotion lifecycle target" }
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val originalAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        val current =
                            selectPromotion(
                                connection = connection,
                                venueId = venueId,
                                promotionId = promotionId,
                                forUpdate = true,
                            )
                        if (current == null) {
                            connection.commit()
                            return@use null
                        }
                        if (current.status == targetStatus) {
                            connection.commit()
                            return@use VenuePromotionLifecycleMutation(
                                promotion = current,
                                outcome = VenuePromotionLifecycleOutcome.NO_OP,
                            )
                        }
                        if (current.status != expectedStatus) {
                            connection.commit()
                            return@use VenuePromotionLifecycleMutation(
                                promotion = current,
                                outcome = VenuePromotionLifecycleOutcome.STALE,
                            )
                        }
                        if (current.status == VenuePromotionStatus.ARCHIVED) {
                            throw InvalidInputException("Акция в архиве. Изменить статус нельзя.")
                        }

                        val oldRuleStates = lockAndLoadPromotionRuleStates(connection, venueId, promotionId)
                        val updated = updatePromotionStatus(connection, venueId, promotionId, targetStatus)
                        if (updated != 1) {
                            throw SQLException("Locked venue promotion disappeared during lifecycle mutation")
                        }
                        synchronizePromotionRuleStatuses(
                            connection = connection,
                            promotion = current,
                            targetStatus = targetStatus,
                            source = source,
                        )
                        val newRuleStates = loadPromotionRuleStates(connection, venueId, promotionId)
                        val result =
                            selectPromotion(connection, venueId = venueId, promotionId = promotionId)
                                ?: throw SQLException("Updated venue promotion not found")
                        appendLifecycleAudit(
                            connection = connection,
                            actorUserId = actorUserId,
                            source = source,
                            oldPromotion = current,
                            newPromotion = result,
                            oldRuleStates = oldRuleStates,
                            newRuleStates = newRuleStates,
                        )
                        connection.commit()
                        VenuePromotionLifecycleMutation(
                            promotion = result,
                            outcome = VenuePromotionLifecycleOutcome.APPLIED,
                        )
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    } finally {
                        connection.autoCommit = originalAutoCommit
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listVenuePromotionsForManagement(
        venueId: Long,
        limit: Int = 50,
    ): List<VenuePromotion> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${promotionColumns()}
                        FROM venue_promotions p
                        JOIN venues v ON v.id = p.venue_id
                        WHERE p.venue_id = ?
                          AND p.status <> ?
                          AND p.template_type <> ?
                        ORDER BY p.updated_at DESC, p.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setString(2, VenuePromotionStatus.ARCHIVED.dbValue)
                        statement.setString(3, VenuePromotionTemplateType.LOYALTY_NTH_HOOKAH.dbValue)
                        statement.setInt(4, limit.coerceIn(1, 100))
                        statement.executeQuery().use { rs -> rs.toPromotions() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listArchivedPromotionsForManagement(
        venueId: Long,
        limit: Int = 50,
    ): List<VenuePromotion> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${promotionColumns()}
                        FROM venue_promotions p
                        JOIN venues v ON v.id = p.venue_id
                        WHERE p.venue_id = ?
                          AND p.status = ?
                          AND p.template_type <> ?
                        ORDER BY p.updated_at DESC, p.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setString(2, VenuePromotionStatus.ARCHIVED.dbValue)
                        statement.setString(3, VenuePromotionTemplateType.LOYALTY_NTH_HOOKAH.dbValue)
                        statement.setInt(4, limit.coerceIn(1, 100))
                        statement.executeQuery().use { rs -> rs.toPromotions() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    internal suspend fun listPromotionTabsForManagement(
        venueId: Long,
        limitPerTab: Int,
    ): List<VenuePromotion> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    // A single statement keeps both tabs on the same snapshot during archiving.
                    connection.prepareStatement(
                        """
                        SELECT *
                        FROM (
                            SELECT ${promotionColumns()},
                                   ROW_NUMBER() OVER (
                                       PARTITION BY CASE WHEN p.status = ? THEN 1 ELSE 0 END
                                       ORDER BY p.updated_at DESC, p.id DESC
                                   ) AS tab_rank
                            FROM venue_promotions p
                            JOIN venues v ON v.id = p.venue_id
                            WHERE p.venue_id = ? AND p.template_type <> ?
                        ) AS promotion_tabs
                        WHERE tab_rank <= ?
                        ORDER BY updated_at DESC, id DESC
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, VenuePromotionStatus.ARCHIVED.dbValue)
                        statement.setLong(2, venueId)
                        statement.setString(3, VenuePromotionTemplateType.LOYALTY_NTH_HOOKAH.dbValue)
                        statement.setInt(4, limitPerTab.coerceIn(1, 100))
                        statement.executeQuery().use { it.toPromotions() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun getPromotionForManagement(
        venueId: Long,
        promotionId: Long,
    ): VenuePromotion? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection -> selectPromotion(connection, venueId, promotionId) }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listActivePromotionsForGuest(
        limit: Int = 20,
        now: Instant = Instant.now(),
        catalogOnly: Boolean = false,
    ): List<VenuePromotion> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        val catalogCondition = if (catalogOnly) "AND v.catalog_listed = TRUE" else ""
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${promotionColumns()}
                        FROM venue_promotions p
                        JOIN venues v ON v.id = p.venue_id
                        LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                        WHERE p.status = ?
                          AND (p.starts_at IS NULL OR p.starts_at <= ?)
                          AND (p.ends_at IS NULL OR p.ends_at >= ?)
                          AND v.status = ?
                          AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                          $catalogCondition
                        ORDER BY COALESCE(p.starts_at, p.created_at) DESC, p.updated_at DESC, p.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setString(index++, VenueStatus.PUBLISHED.dbValue)
                        blockedStatuses.forEach { status -> statement.setString(index++, status) }
                        statement.setInt(index, limit.coerceIn(1, 50))
                        statement.executeQuery().use { rs -> rs.toPromotions() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listPromotionVenuesForGuest(
        limit: Int = 5,
        offset: Int = 0,
        now: Instant = Instant.now(),
        excludePromotionIds: Set<Long> = emptySet(),
        excludeVenueIds: Set<Long> = emptySet(),
    ): List<PromotionVenueFeedItem> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        val excludedIds = excludePromotionIds.filter { it > 0L }.distinct().sorted()
        val excludedVenueIds = excludeVenueIds.filter { it > 0L }.distinct().sorted()
        val excludedPlaceholders = excludedIds.joinToString(",") { "?" }
        val excludedVenuePlaceholders = excludedVenueIds.joinToString(",") { "?" }
        val excludedClause =
            if (excludedIds.isEmpty()) {
                ""
            } else {
                "AND p.id NOT IN ($excludedPlaceholders)"
            }
        val excludedVenueClause =
            if (excludedVenueIds.isEmpty()) {
                ""
            } else {
                "AND v.id NOT IN ($excludedVenuePlaceholders)"
            }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        WITH active_promotions AS (
                            SELECT
                                p.id,
                                p.venue_id,
                                v.name AS venue_name,
                                v.city,
                                v.address,
                                p.title,
                                p.template_type,
                                p.starts_at,
                                p.ends_at,
                                p.created_at,
                                p.updated_at
                            FROM venue_promotions p
                            JOIN venues v ON v.id = p.venue_id
                            LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                            WHERE p.status = ?
                              AND (p.starts_at IS NULL OR p.starts_at <= ?)
                              AND (p.ends_at IS NULL OR p.ends_at >= ?)
                              AND v.status = ?
                              AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                              $excludedClause
                              $excludedVenueClause
                        ),
                        venue_page AS (
                            SELECT
                                venue_id,
                                venue_name,
                                city,
                                address,
                                COUNT(*) AS promotions_count,
                                MAX(COALESCE(starts_at, created_at)) AS latest_promotion_at,
                                MAX(updated_at) AS latest_updated_at
                            FROM active_promotions
                            GROUP BY venue_id, venue_name, city, address
                            ORDER BY latest_promotion_at DESC, latest_updated_at DESC, venue_id DESC
                            LIMIT ? OFFSET ?
                        ),
                        ranked_promotions AS (
                            SELECT
                                ap.*,
                                ROW_NUMBER() OVER (
                                    PARTITION BY ap.venue_id
                                    ORDER BY COALESCE(ap.starts_at, ap.created_at) DESC, ap.updated_at DESC, ap.id DESC
                                ) AS rn
                            FROM active_promotions ap
                            JOIN venue_page vp ON vp.venue_id = ap.venue_id
                        )
                        SELECT
                            vp.venue_id,
                            vp.venue_name,
                            vp.city,
                            vp.address,
                            vp.promotions_count,
                            vp.latest_promotion_at,
                            vp.latest_updated_at,
                            rp.id AS promotion_id,
                            rp.title AS promotion_title,
                            rp.template_type AS promotion_template_type,
                            rp.starts_at AS promotion_starts_at,
                            rp.ends_at AS promotion_ends_at,
                            rp.rn AS promotion_rank
                        FROM venue_page vp
                        LEFT JOIN ranked_promotions rp ON rp.venue_id = vp.venue_id AND rp.rn <= 3
                        ORDER BY vp.latest_promotion_at DESC, vp.latest_updated_at DESC, vp.venue_id DESC, rp.rn ASC
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setString(index++, VenueStatus.PUBLISHED.dbValue)
                        blockedStatuses.forEach { status -> statement.setString(index++, status) }
                        excludedIds.forEach { id -> statement.setLong(index++, id) }
                        excludedVenueIds.forEach { id -> statement.setLong(index++, id) }
                        statement.setInt(index++, limit.coerceIn(1, 20))
                        statement.setInt(index, offset.coerceAtLeast(0))
                        statement.executeQuery().use { rs -> rs.toPromotionVenueFeedItems() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listPromotionVenueFeedItemsByVenueIds(
        venueIds: List<Long>,
        now: Instant = Instant.now(),
        excludePromotionIds: Set<Long> = emptySet(),
    ): List<PromotionVenueFeedItem> {
        val normalizedVenueIds = venueIds.filter { it > 0L }.distinct()
        if (normalizedVenueIds.isEmpty()) return emptyList()
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        val excludedIds = excludePromotionIds.filter { it > 0L }.distinct().sorted()
        val excludedPlaceholders = excludedIds.joinToString(",") { "?" }
        val venuePlaceholders = normalizedVenueIds.joinToString(",") { "?" }
        val excludedClause =
            if (excludedIds.isEmpty()) {
                ""
            } else {
                "AND p.id NOT IN ($excludedPlaceholders)"
            }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val items =
                        connection.prepareStatement(
                            """
                            WITH active_promotions AS (
                                SELECT
                                    p.id,
                                    p.venue_id,
                                    v.name AS venue_name,
                                    v.city,
                                    v.address,
                                    p.title,
                                    p.template_type,
                                    p.starts_at,
                                    p.ends_at,
                                    p.created_at,
                                    p.updated_at
                                FROM venue_promotions p
                                JOIN venues v ON v.id = p.venue_id
                                LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                                WHERE p.status = ?
                                  AND (p.starts_at IS NULL OR p.starts_at <= ?)
                                  AND (p.ends_at IS NULL OR p.ends_at >= ?)
                                  AND v.status = ?
                                  AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                                  AND v.id IN ($venuePlaceholders)
                                  $excludedClause
                            ),
                            venue_page AS (
                                SELECT
                                    venue_id,
                                    venue_name,
                                    city,
                                    address,
                                    COUNT(*) AS promotions_count,
                                    MAX(COALESCE(starts_at, created_at)) AS latest_promotion_at,
                                    MAX(updated_at) AS latest_updated_at
                                FROM active_promotions
                                GROUP BY venue_id, venue_name, city, address
                            ),
                            ranked_promotions AS (
                                SELECT
                                    ap.*,
                                    ROW_NUMBER() OVER (
                                        PARTITION BY ap.venue_id
                                        ORDER BY COALESCE(ap.starts_at, ap.created_at) DESC, ap.updated_at DESC, ap.id DESC
                                    ) AS rn
                                FROM active_promotions ap
                                JOIN venue_page vp ON vp.venue_id = ap.venue_id
                            )
                            SELECT
                                vp.venue_id,
                                vp.venue_name,
                                vp.city,
                                vp.address,
                                vp.promotions_count,
                                vp.latest_promotion_at,
                                vp.latest_updated_at,
                                rp.id AS promotion_id,
                                rp.title AS promotion_title,
                                rp.template_type AS promotion_template_type,
                                rp.starts_at AS promotion_starts_at,
                                rp.ends_at AS promotion_ends_at,
                                rp.rn AS promotion_rank
                            FROM venue_page vp
                            LEFT JOIN ranked_promotions rp ON rp.venue_id = vp.venue_id AND rp.rn <= 3
                            ORDER BY vp.venue_id DESC, rp.rn ASC
                            """.trimIndent(),
                        ).use { statement ->
                            var index = 1
                            statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                            statement.setTimestamp(index++, Timestamp.from(now))
                            statement.setTimestamp(index++, Timestamp.from(now))
                            statement.setString(index++, VenueStatus.PUBLISHED.dbValue)
                            blockedStatuses.forEach { status -> statement.setString(index++, status) }
                            normalizedVenueIds.forEach { id -> statement.setLong(index++, id) }
                            excludedIds.forEach { id -> statement.setLong(index++, id) }
                            statement.executeQuery().use { rs -> rs.toPromotionVenueFeedItems() }
                        }
                    val byVenueId = items.associateBy { it.venueId }
                    normalizedVenueIds.mapNotNull { byVenueId[it] }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listActivePromotionsForVenue(
        venueId: Long,
        limit: Int = 20,
        now: Instant = Instant.now(),
    ): List<VenuePromotion> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${promotionColumns()}
                        FROM venue_promotions p
                        JOIN venues v ON v.id = p.venue_id
                        LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                        WHERE p.venue_id = ?
                          AND p.status = ?
                          AND (p.starts_at IS NULL OR p.starts_at <= ?)
                          AND (p.ends_at IS NULL OR p.ends_at >= ?)
                          AND v.status = ?
                          AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                        ORDER BY COALESCE(p.starts_at, p.created_at) DESC, p.updated_at DESC, p.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setLong(index++, venueId)
                        statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setString(index++, VenueStatus.PUBLISHED.dbValue)
                        blockedStatuses.forEach { status -> statement.setString(index++, status) }
                        statement.setInt(index, limit.coerceIn(1, 50))
                        statement.executeQuery().use { rs -> rs.toPromotions() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listActivePromotionsForPrivatePreview(
        venueId: Long,
        limit: Int = 20,
        now: Instant = Instant.now(),
    ): List<VenuePromotion> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${promotionColumns()}
                        FROM venue_promotions p
                        JOIN venues v ON v.id = p.venue_id
                        WHERE p.venue_id = ?
                          AND p.status = ?
                          AND (p.starts_at IS NULL OR p.starts_at <= ?)
                          AND (p.ends_at IS NULL OR p.ends_at >= ?)
                        ORDER BY COALESCE(p.starts_at, p.created_at) DESC, p.updated_at DESC, p.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setLong(index++, venueId)
                        statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setInt(index, limit.coerceIn(1, 50))
                        statement.executeQuery().use { rs -> rs.toPromotions() }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun getPromotionForGuest(
        promotionId: Long,
        now: Instant = Instant.now(),
    ): VenuePromotion? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val blockedStatuses = SubscriptionStatus.blockedDbValues
        val blockedPlaceholders = blockedStatuses.joinToString(",") { "?" }
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT ${promotionColumns()}
                        FROM venue_promotions p
                        JOIN venues v ON v.id = p.venue_id
                        LEFT JOIN venue_subscriptions vs ON vs.venue_id = v.id
                        WHERE p.id = ?
                          AND p.status = ?
                          AND (p.starts_at IS NULL OR p.starts_at <= ?)
                          AND (p.ends_at IS NULL OR p.ends_at >= ?)
                          AND v.status = ?
                          AND (vs.status IS NULL OR LOWER(vs.status) NOT IN ($blockedPlaceholders))
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setLong(index++, promotionId)
                        statement.setString(index++, VenuePromotionStatus.ACTIVE.dbValue)
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setTimestamp(index++, Timestamp.from(now))
                        statement.setString(index++, VenueStatus.PUBLISHED.dbValue)
                        blockedStatuses.forEach { status -> statement.setString(index++, status) }
                        statement.executeQuery().use { rs -> if (rs.next()) rs.toPromotion() else null }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private data class PromotionLifecycleRuleState(
        val ruleId: Long,
        val version: Int,
        val status: VenuePromotionStatus,
    )

    private fun updatePromotionStatus(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
        status: VenuePromotionStatus,
    ): Int =
        connection.prepareStatement(
            """
            UPDATE venue_promotions
            SET status = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE venue_id = ? AND id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, status.dbValue)
            statement.setLong(2, venueId)
            statement.setLong(3, promotionId)
            statement.executeUpdate()
        }

    private fun synchronizePromotionRuleStatuses(
        connection: Connection,
        promotion: VenuePromotion,
        targetStatus: VenuePromotionStatus,
        source: VenuePromotionLifecycleSource,
    ) {
        if (targetStatus == VenuePromotionStatus.ARCHIVED) {
            connection.prepareStatement(
                """
                UPDATE promotion_rules
                SET status = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE venue_id = ? AND promotion_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, VenuePromotionStatus.ARCHIVED.dbValue)
                statement.setLong(2, promotion.venueId)
                statement.setLong(3, promotion.id)
                statement.executeUpdate()
            }
            return
        }

        when (promotion.templateType) {
            VenuePromotionTemplateType.HAPPY_HOURS_PERCENT ->
                ruleRepository.synchronizeHappyHoursPromotionStatus(
                    connection = connection,
                    venueId = promotion.venueId,
                    promotionId = promotion.id,
                    status = targetStatus,
                )
            VenuePromotionTemplateType.GIFT_WITH_ITEM ->
                if (source == VenuePromotionLifecycleSource.VENUE_MINI_APP) {
                    ruleRepository.synchronizeGiftWithItemPromotionStatus(
                        connection = connection,
                        venueId = promotion.venueId,
                        promotionId = promotion.id,
                        status = targetStatus,
                    )
                }
            else -> Unit
        }
    }

    private fun lockAndLoadPromotionRuleStates(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
    ): List<PromotionLifecycleRuleState> =
        loadPromotionRuleStates(
            connection = connection,
            venueId = venueId,
            promotionId = promotionId,
            forUpdate = true,
        )

    private fun loadPromotionRuleStates(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
        forUpdate: Boolean = false,
    ): List<PromotionLifecycleRuleState> =
        connection.prepareStatement(
            """
            SELECT id, version, status
            FROM promotion_rules
            WHERE venue_id = ? AND promotion_id = ?
            ORDER BY id
            ${if (forUpdate) "FOR UPDATE" else ""}
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, promotionId)
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        add(
                            PromotionLifecycleRuleState(
                                ruleId = rs.getLong("id"),
                                version = rs.getInt("version"),
                                status =
                                    VenuePromotionStatus.fromDb(rs.getString("status"))
                                        ?: throw SQLException("Unknown promotion rule status"),
                            ),
                        )
                    }
                }
            }
        }

    private fun appendLifecycleAudit(
        connection: Connection,
        actorUserId: Long,
        source: VenuePromotionLifecycleSource,
        oldPromotion: VenuePromotion,
        newPromotion: VenuePromotion,
        oldRuleStates: List<PromotionLifecycleRuleState>,
        newRuleStates: List<PromotionLifecycleRuleState>,
    ) {
        val newRulesById = newRuleStates.associateBy { it.ruleId }
        if (newRulesById.keys != oldRuleStates.mapTo(linkedSetOf()) { it.ruleId }) {
            throw SQLException("Promotion rule set changed during lifecycle mutation")
        }
        val rulesPayload =
            buildJsonArray {
                oldRuleStates.forEach { oldRule ->
                    val newRule =
                        newRulesById[oldRule.ruleId]
                            ?: throw SQLException("Promotion rule disappeared during lifecycle mutation")
                    add(
                        buildJsonObject {
                            put("ruleId", oldRule.ruleId)
                            put("version", newRule.version)
                            put("oldStatus", oldRule.status.dbValue)
                            put("newStatus", newRule.status.dbValue)
                        },
                    )
                }
            }
        auditLogWriter.appendJson(
            connection = connection,
            actorUserId = actorUserId,
            action =
                if (newPromotion.status == VenuePromotionStatus.ARCHIVED) {
                    VENUE_PROMOTION_ARCHIVED_ACTION
                } else {
                    VENUE_PROMOTION_STATUS_CHANGED_ACTION
                },
            entityType = "venue_promotion",
            entityId = newPromotion.id,
            payload =
                buildJsonObject {
                    put("venueId", newPromotion.venueId)
                    put("promotionId", newPromotion.id)
                    put("templateType", newPromotion.templateType.dbValue)
                    put("oldStatus", oldPromotion.status.dbValue)
                    put("newStatus", newPromotion.status.dbValue)
                    put("source", source.name)
                    put("rules", rulesPayload)
                },
        )
    }

    private fun appendCreationAudit(
        connection: Connection,
        actorUserId: Long,
        source: VenuePromotionLifecycleSource,
        promotion: VenuePromotion,
        ruleStates: List<PromotionLifecycleRuleState>,
    ) {
        if (promotion.status != VenuePromotionStatus.DRAFT) {
            throw SQLException("Created promotion must be in DRAFT status")
        }
        val rulesPayload =
            buildJsonArray {
                ruleStates.forEach { rule ->
                    add(
                        buildJsonObject {
                            put("ruleId", rule.ruleId)
                            put("version", rule.version)
                            put("status", rule.status.dbValue)
                        },
                    )
                }
            }
        auditLogWriter.appendJson(
            connection = connection,
            actorUserId = actorUserId,
            action = VENUE_PROMOTION_CREATED_ACTION,
            entityType = "venue_promotion",
            entityId = promotion.id,
            payload =
                buildJsonObject {
                    put("venueId", promotion.venueId)
                    put("promotionId", promotion.id)
                    put("templateType", promotion.templateType.dbValue)
                    put("status", promotion.status.dbValue)
                    put("source", source.name)
                    put("rules", rulesPayload)
                },
        )
    }

    private fun selectPromotion(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
        forUpdate: Boolean = false,
    ): VenuePromotion? =
        connection.prepareStatement(
            """
            SELECT ${promotionColumns()}
            FROM venue_promotions p
            JOIN venues v ON v.id = p.venue_id
            WHERE p.venue_id = ? AND p.id = ?
            ${promotionLockClause(connection, forUpdate)}
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, promotionId)
            statement.executeQuery().use { rs -> if (rs.next()) rs.toPromotion() else null }
        }

    private fun promotionLockClause(
        connection: Connection,
        forUpdate: Boolean,
    ): String =
        when {
            !forUpdate -> ""
            connection.metaData.databaseProductName.equals("PostgreSQL", ignoreCase = true) -> "FOR UPDATE OF p"
            else -> "FOR UPDATE"
        }

    private fun lockPromotionRulesForUpdate(
        connection: Connection,
        venueId: Long,
        promotionId: Long,
    ) {
        connection.prepareStatement(
            """
            SELECT id
            FROM promotion_rules
            WHERE venue_id = ? AND promotion_id = ?
            ORDER BY id
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, promotionId)
            statement.executeQuery().use { rs ->
                while (rs.next()) {
                    rs.getLong("id")
                }
            }
        }
    }

    private fun promotionColumns(): String =
        """
        p.id,
        p.venue_id,
        v.name AS venue_name,
        p.title,
        p.description,
        p.terms,
        p.starts_at,
        p.ends_at,
        p.status,
        p.template_type,
        p.created_by_user_id,
        p.created_at,
        p.updated_at
        """.trimIndent()

    private fun ResultSet.toPromotions(): List<VenuePromotion> {
        val promotions = mutableListOf<VenuePromotion>()
        while (next()) {
            toPromotion()?.let { promotions.add(it) }
        }
        return promotions
    }

    private fun ResultSet.toPromotion(): VenuePromotion? {
        val status = VenuePromotionStatus.fromDb(getString("status")) ?: return null
        val templateType =
            VenuePromotionTemplateType.fromDb(getString("template_type"))
                ?: VenuePromotionTemplateType.TEXT_ONLY
        return VenuePromotion(
            id = getLong("id"),
            venueId = getLong("venue_id"),
            venueName = getString("venue_name"),
            title = getString("title"),
            description = getString("description"),
            terms = getString("terms"),
            startsAt = getTimestamp("starts_at")?.toInstant(),
            endsAt = getTimestamp("ends_at")?.toInstant(),
            status = status,
            createdByUserId = getLong("created_by_user_id"),
            createdAt = getTimestamp("created_at").toInstant(),
            updatedAt = getTimestamp("updated_at").toInstant(),
            templateType = templateType,
        )
    }

    private fun ResultSet.toPromotionVenueFeedItems(): List<PromotionVenueFeedItem> {
        val venues = linkedMapOf<Long, PromotionVenueFeedAccumulator>()
        while (next()) {
            val venueId = getLong("venue_id")
            val accumulator =
                venues.getOrPut(venueId) {
                    PromotionVenueFeedAccumulator(
                        venueId = venueId,
                        venueName = getString("venue_name"),
                        city = getString("city"),
                        address = getString("address"),
                        promotionsCount = getInt("promotions_count"),
                    )
                }
            val promotionId = getLong("promotion_id")
            if (!wasNull()) {
                val templateType =
                    VenuePromotionTemplateType.fromDb(getString("promotion_template_type"))
                        ?: VenuePromotionTemplateType.TEXT_ONLY
                accumulator.previewPromotions +=
                    PromotionPreview(
                        id = promotionId,
                        title = getString("promotion_title"),
                        templateType = templateType,
                        startsAt = getTimestamp("promotion_starts_at")?.toInstant(),
                        endsAt = getTimestamp("promotion_ends_at")?.toInstant(),
                    )
            }
        }
        return venues.values.map { it.toFeedItem() }
    }

    private data class PromotionVenueFeedAccumulator(
        val venueId: Long,
        val venueName: String,
        val city: String?,
        val address: String?,
        val promotionsCount: Int,
        val previewPromotions: MutableList<PromotionPreview> = mutableListOf(),
    ) {
        fun toFeedItem(): PromotionVenueFeedItem =
            PromotionVenueFeedItem(
                venueId = venueId,
                venueName = venueName,
                city = city,
                address = address,
                promotionsCount = promotionsCount,
                previewPromotions = previewPromotions.toList(),
            )
    }

    private fun requireText(
        value: String,
        name: String,
    ): String {
        val trimmed = value.trim()
        require(trimmed.isNotBlank()) { "$name must not be blank" }
        return trimmed
    }

    private fun setInstant(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: Instant?,
    ) {
        if (value == null) {
            statement.setTimestamp(index, null)
        } else {
            statement.setTimestamp(index, Timestamp.from(value))
        }
    }

    private fun setStatementValue(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: Any?,
    ) {
        when (value) {
            null -> statement.setObject(index, null)
            is String -> statement.setString(index, value)
            is Instant -> statement.setTimestamp(index, Timestamp.from(value))
            else -> statement.setObject(index, value)
        }
    }
}
