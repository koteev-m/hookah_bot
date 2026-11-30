package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection

const val VENUE_PROMOTION_CONFIGURATION_CHANGED_ACTION = "VENUE_PROMOTION_CONFIGURATION_CHANGED"

data class PromotionConfigurationActor(
    val userId: Long,
    val source: VenuePromotionLifecycleSource,
) {
    init {
        require(userId > 0)
    }
}

internal class PromotionConfigurationChanges {
    private val fields = linkedMapOf<String, Pair<Any?, Any?>?>()

    val isEmpty: Boolean get() = fields.isEmpty()

    fun value(
        name: String,
        old: Any?,
        new: Any?,
    ) {
        if (old != new) fields[name] = old to new
    }

    fun redacted(
        name: String,
        old: Any?,
        new: Any?,
    ) {
        if (old != new) fields[name] = null
    }

    fun payload(initialSetup: Boolean = false) =
        buildJsonObject {
            fields.forEach { (name, values) ->
                put(
                    name,
                    buildJsonObject {
                        if (values == null) {
                            put("changed", true)
                        } else {
                            put("old", (if (initialSetup) null else values.first).toAuditValue())
                            put("new", values.second.toAuditValue())
                        }
                    },
                )
            }
        }

    private fun Any?.toAuditValue() =
        when (this) {
            is Number -> JsonPrimitive(this)
            is Boolean -> JsonPrimitive(this)
            else -> JsonPrimitive(this?.toString())
        }
}

internal fun VenuePromotion.configurationChangesTo(new: VenuePromotion) =
    PromotionConfigurationChanges().apply {
        redacted("title", title, new.title)
        redacted("description", description, new.description)
        redacted("terms", terms, new.terms)
        value("startsAt", startsAt, new.startsAt)
        value("endsAt", endsAt, new.endsAt)
    }

internal class PromotionRuleConfigurationChange(
    private val old: VenuePromotionRule,
    private val new: VenuePromotionRule,
    private val initialSetup: Boolean = false,
) {
    private val fields =
        PromotionConfigurationChanges().apply {
            value("targetType", targetType(old), targetType(new))
            value("targetSemanticType", old.targetValue.name, new.targetValue.name)
            redacted("targetReferences", targets(old), targets(new))
            value("discountPercent", old.discountPercent, new.discountPercent)
            value("startsTime", old.startsTime, new.startsTime)
            value("endsTime", old.endsTime, new.endsTime)
            redacted("daysOfWeek", old.daysOfWeek, new.daysOfWeek)
            redacted("weekdayWindows", windows(old), windows(new))
            value("priority", old.priority, new.priority)
            value("maxApplicationsPerItem", old.maxApplicationsPerItem, new.maxApplicationsPerItem)
            value("stackable", old.stackable, new.stackable)
            redacted("conflictGroup", old.conflictGroup, new.conflictGroup)
            value("rewardMode", old.reward?.rewardMode?.name, new.reward?.rewardMode?.name)
            value("rewardQuantity", old.reward?.rewardQty, new.reward?.rewardQty)
            value("maxRewardsPerBatch", old.reward?.maxRewardsPerBatch, new.reward?.maxRewardsPerBatch)
            redacted("rewardItem", old.reward?.rewardMenuItemId, new.reward?.rewardMenuItemId)
            redacted(
                "rewardOptions",
                old.reward?.options?.map { it.menuItemId },
                new.reward?.options?.map { it.menuItemId },
            )
        }

    val isEmpty: Boolean get() = fields.isEmpty
    val ruleId: Long get() = old.id

    fun payload() =
        buildJsonObject {
            put("ruleId", ruleId)
            put("oldVersion", if (initialSetup) null else old.version)
            if (initialSetup) put("initialSetup", true)
            put("newVersion", new.version)
            put("fields", fields.payload(initialSetup))
        }

    // Legacy rules with no stored schedule already mean every day. Empty executable Happy Hours windows do not.
    private fun windows(rule: VenuePromotionRule): List<PromotionWeekdayWindow> =
        if (
            rule.weekdayWindows.isEmpty() && rule.startsTime == null &&
            rule.endsTime == null && rule.daysOfWeek == null &&
            rule.executableTargetType == null
        ) {
            (1..7).map { PromotionWeekdayWindow(it, 0, 1440) }
        } else {
            rule.weekdayWindows
        }

    private fun targetType(rule: VenuePromotionRule) = (rule.executableTargetType ?: rule.targetType).name

    private fun targets(rule: VenuePromotionRule) =
        rule.targets.map { listOf(it.targetType.name, it.semanticType?.name, it.menuItemId, it.menuCategoryId) }.toSet()
}

internal fun TransactionalAuditLogWriter.appendPromotionConfigurationAudit(
    connection: Connection,
    actor: PromotionConfigurationActor,
    venueId: Long,
    promotionId: Long?,
    fields: PromotionConfigurationChanges,
    rules: List<PromotionRuleConfigurationChange>,
) {
    if (fields.isEmpty && rules.isEmpty()) return
    appendJson(
        connection = connection,
        actorUserId = actor.userId,
        action = VENUE_PROMOTION_CONFIGURATION_CHANGED_ACTION,
        entityType = if (promotionId == null) "promotion_rule" else "venue_promotion",
        entityId = promotionId ?: rules.single().ruleId,
        payload =
            buildJsonObject {
                put("venueId", venueId)
                put("promotionId", promotionId)
                put("source", actor.source.name)
                put("fields", fields.payload())
                put("rules", buildJsonArray { rules.forEach { add(it.payload()) } })
            },
    )
}
