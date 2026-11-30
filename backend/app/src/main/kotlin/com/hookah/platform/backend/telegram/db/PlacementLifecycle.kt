package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.PlacementStateConflictException
import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import javax.sql.DataSource

internal enum class PlacementKind(val table: String, val auditEntity: String) {
    PROMOTION("promotion_placements", "promotion_placement"),
    VENUE("promotion_venue_placements", "promotion_venue_placement"),
}

internal enum class PlacementBucket { PENDING, ACTIVE, FINISHED }

internal enum class PlacementAction(val target: PromotionPlacementStatus, val auditAction: String) {
    APPROVE(PromotionPlacementStatus.ACTIVE, "PLACEMENT_APPROVED"),
    REJECT(PromotionPlacementStatus.REJECTED, "PLACEMENT_REJECTED"),
    PAUSE(PromotionPlacementStatus.PAUSED, "PLACEMENT_PAUSED"),
    ARCHIVE(PromotionPlacementStatus.ARCHIVED, "PLACEMENT_ARCHIVED"),
}

internal fun PromotionPlacementStatus.managementBucket(
    endsAt: Instant?,
    now: Instant,
): PlacementBucket =
    when (this) {
        PromotionPlacementStatus.PENDING -> PlacementBucket.PENDING
        PromotionPlacementStatus.APPROVED, PromotionPlacementStatus.ACTIVE ->
            if (endsAt != null && endsAt < now) PlacementBucket.FINISHED else PlacementBucket.ACTIVE
        else -> PlacementBucket.FINISHED
    }

internal fun PlacementBucket.allowedActions(): List<PlacementAction> =
    when (this) {
        PlacementBucket.PENDING -> PlacementAction.entries
        PlacementBucket.ACTIVE -> listOf(PlacementAction.PAUSE, PlacementAction.ARCHIVE)
        PlacementBucket.FINISHED -> emptyList()
    }

internal data class PlacementState(
    val id: Long,
    val venueId: Long,
    val surface: PromotionPlacementSurface,
    val status: PromotionPlacementStatus,
    val startsAt: Instant?,
    val endsAt: Instant?,
    val rejectedReason: String?,
)

internal fun PromotionPlacement.state(): PlacementState =
    PlacementState(id, venueId, surface, status, startsAt, endsAt, rejectedReason)

internal fun PromotionVenuePlacement.state(): PlacementState =
    PlacementState(id, venueId, surface, status, startsAt, endsAt, rejectedReason)

internal data class PlacementDecision(
    val action: PlacementAction,
    val actor: Long?,
    val startsAt: Instant? = null,
    val endsAt: Instant? = null,
    val rejectedReason: String? = null,
    val priority: Int? = null,
    val approval: PlacementApproval? = null,
) {
    fun isExactReplay(state: PlacementState): Boolean =
        state.status == action.target &&
            when (action) {
                PlacementAction.APPROVE ->
                    startsAt?.truncatedTo(ChronoUnit.MICROS) == state.startsAt &&
                        endsAt?.truncatedTo(ChronoUnit.MICROS) == state.endsAt
                PlacementAction.REJECT -> rejectedReason == state.rejectedReason
                else -> true
            }
}

internal sealed interface PlacementApproval {
    data class Preset(val days: Long) : PlacementApproval

    data class Dates(val startDate: LocalDate?, val endDate: LocalDate) : PlacementApproval
}

internal fun placementDayEnd(
    endDate: LocalDate,
    zone: ZoneId,
): Instant = endDate.plusDays(1).atStartOfDay(zone).toInstant().minusMillis(1)

internal fun placementPresetPeriod(
    kind: PlacementKind,
    days: Long,
    zone: ZoneId,
    now: Instant,
    originalStart: Instant? = null,
): Pair<Instant, Instant> =
    when (kind) {
        PlacementKind.PROMOTION -> {
            val start = originalStart ?: now
            start to start.plus(days, ChronoUnit.DAYS)
        }
        PlacementKind.VENUE -> {
            val startDate = originalStart?.atZone(zone)?.toLocalDate() ?: now.atZone(zone).toLocalDate().plusDays(1)
            startDate.atStartOfDay(zone).toInstant() to placementDayEnd(startDate.plusDays(days - 1), zone)
        }
    }

internal fun Connection.placementZone(venueId: Long): ZoneId =
    prepareStatement("SELECT timezone FROM venue_settings WHERE venue_id = ?").use { query ->
        query.setLong(1, venueId)
        val timezone = query.executeQuery().use { if (it.next()) it.getString(1) else null }
        timezone?.let { runCatching { ZoneId.of(it) }.getOrNull() }
            ?: ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE)
    }

private fun PlacementDecision.resolveApproval(
    kind: PlacementKind,
    zone: ZoneId,
    state: PlacementState,
    now: Instant,
): PlacementDecision {
    val replayStart = state.startsAt.takeIf { state.status == PromotionPlacementStatus.ACTIVE }
    val (start, end) =
        when (val period = approval) {
            is PlacementApproval.Preset -> placementPresetPeriod(kind, period.days, zone, now, replayStart)
            is PlacementApproval.Dates -> {
                val start = period.startDate?.atStartOfDay(zone)?.toInstant() ?: replayStart ?: now
                start to placementDayEnd(period.endDate, zone)
            }
            null -> return this
        }
    return copy(startsAt = start.truncatedTo(ChronoUnit.MICROS), endsAt = end.truncatedTo(ChronoUnit.MICROS))
}

internal data class PlacementMutation<T>(val value: T, val changed: Boolean)

internal fun <T> createPlacementRequest(
    dataSource: DataSource,
    venueId: Long,
    write: (Connection) -> T?,
): T? =
    dataSource.connection.use { connection ->
        connection.autoCommit = false
        try {
            val lock =
                if (connection.metaData.databaseProductName == "PostgreSQL") "FOR NO KEY UPDATE" else "FOR UPDATE"
            val sql = "SELECT id FROM venues WHERE id = ? AND status <> 'DELETED' $lock"
            val exists =
                connection.prepareStatement(sql).use { query ->
                    query.setLong(1, venueId)
                    query.executeQuery().use { it.next() }
                }
            val result = if (exists) write(connection) else null
            connection.commit()
            result
        } catch (error: Exception) {
            connection.rollback()
            throw error
        }
    }

internal suspend fun <T> moderatePlacement(
    dataSource: DataSource?,
    kind: PlacementKind,
    id: Long,
    decision: PlacementDecision,
    audit: TransactionalAuditLogWriter?,
    read: (Connection, Long) -> T?,
    state: (T) -> PlacementState,
    afterChange: (Connection, T) -> Unit,
): PlacementMutation<T>? =
    withContext(Dispatchers.IO) {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            ds.connection.use { connection ->
                connection.autoCommit = false
                try {
                    connection.prepareStatement("SELECT id FROM ${kind.table} WHERE id = ? FOR UPDATE").use { query ->
                        query.setLong(1, id)
                        query.executeQuery().use { if (!it.next()) return@withContext null }
                    }
                    val current = read(connection, id) ?: return@withContext null
                    val previous = state(current)
                    val now = Instant.now()
                    val resolved =
                        if (decision.approval != null) {
                            decision.resolveApproval(kind, connection.placementZone(previous.venueId), previous, now)
                        } else {
                            decision
                        }
                    if (resolved.isExactReplay(previous)) {
                        connection.commit()
                        return@withContext PlacementMutation(current, changed = false)
                    }
                    if (decision.action !in previous.status.managementBucket(previous.endsAt, now).allowedActions()) {
                        throw PlacementStateConflictException()
                    }
                    if (decision.approval != null && checkNotNull(resolved.endsAt) <= now) {
                        throw InvalidInputException("Дата окончания должна быть в будущем.")
                    }
                    connection.writePlacementDecision(kind, id, resolved)
                    val updated = checkNotNull(read(connection, id))
                    decision.actor?.let {
                        recordPlacementAudit(audit, connection, it, decision.action.auditAction, kind, state(updated))
                    }
                    afterChange(connection, updated)
                    connection.commit()
                    PlacementMutation(updated, changed = true)
                } catch (error: Exception) {
                    connection.rollback()
                    throw error
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

private fun Connection.writePlacementDecision(
    kind: PlacementKind,
    id: Long,
    decision: PlacementDecision,
) {
    val changes =
        if (decision.action == PlacementAction.APPROVE) {
            """
            status = ?, approved_by_user_id = ?, approved_at = CURRENT_TIMESTAMP, rejected_reason = NULL,
            starts_at = COALESCE(?, starts_at), ends_at = COALESCE(?, ends_at), priority = COALESCE(?, priority)
            """.trimIndent()
        } else {
            "status = ?, rejected_reason = ?"
        }
    prepareStatement(
        "UPDATE ${kind.table} SET $changes, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).use { statement ->
        statement.setString(1, decision.action.target.dbValue)
        if (decision.action == PlacementAction.APPROVE) {
            statement.setObject(2, decision.actor)
            statement.setTimestamp(3, decision.startsAt?.truncatedTo(ChronoUnit.MICROS)?.let(Timestamp::from))
            statement.setTimestamp(4, decision.endsAt?.truncatedTo(ChronoUnit.MICROS)?.let(Timestamp::from))
            statement.setObject(5, decision.priority)
            statement.setLong(6, id)
        } else {
            statement.setString(2, decision.rejectedReason)
            statement.setLong(3, id)
        }
        check(statement.executeUpdate() == 1)
    }
}

internal fun recordPlacementAudit(
    audit: TransactionalAuditLogWriter?,
    connection: Connection,
    actor: Long,
    action: String,
    kind: PlacementKind,
    row: PlacementState,
) {
    audit?.appendJson(
        connection,
        actor,
        action,
        kind.auditEntity,
        row.id,
        buildJsonObject {
            put("venueId", row.venueId)
            put("surface", row.surface.dbValue)
            put("status", row.status.dbValue)
            row.startsAt?.let { put("startsAt", it.toString()) }
            row.endsAt?.let { put("endsAt", it.toString()) }
        },
    )
}

internal suspend fun <T> botPlacementModeration(action: suspend () -> PlacementMutation<T>?): T? =
    try {
        action()?.takeIf { it.changed }?.value
    } catch (_: PlacementStateConflictException) {
        null
    }

private val placementDateFormatter = DateTimeFormatter.ofPattern("dd.MM.yyyy")

internal fun venueTopApprovalMessage(
    placement: PromotionVenuePlacement,
    zone: ZoneId,
): String {
    val start = placement.startsAt?.atZone(zone)?.toLocalDate()?.format(placementDateFormatter) ?: "сейчас"
    val end = placement.endsAt?.atZone(zone)?.toLocalDate()?.format(placementDateFormatter) ?: "без окончания"
    return "Заявка одобрена. Заведение будет в блоке «Рекомендуем» с $start по $end."
}

internal fun venueTopRejectionMessage(placement: PromotionVenuePlacement): String =
    buildString {
        append("Заявка отклонена.")
        placement.rejectedReason?.takeIf { it.isNotBlank() }?.let { append("\nПричина: ").append(it) }
    }
