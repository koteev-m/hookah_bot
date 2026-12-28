package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.DutyRequiredException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.seating.instant
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleResolvedInterval
import com.hookah.platform.backend.miniapp.venue.staff.resolveStaffScheduleInterval
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import kotlinx.serialization.Serializable
import java.sql.Connection
import java.sql.ResultSet
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

internal const val RESET_MEMBER_DUTY =
    "duty_policy='SHIFT', duty_version=?, duty_telegram_subject=NULL, duty_telegram_since=NULL"

@Serializable
data class DutySummary(
    val mode: String,
    val active: Boolean,
    val canWork: Boolean,
    val canRead: Boolean,
    val alerts: Boolean,
    val version: String,
    val since: String?,
    val until: String?,
    val start: String,
    val zone: String,
    val nextStart: String?,
    val nextEnd: String?,
    val openDisputes: Int,
    val noticeVersion: String,
    val latestNotice: TimeNotice?,
    val unattended: Boolean,
    val permanent: Boolean,
    val beforeMinutes: Int,
    val afterMinutes: Int,
)

internal const val DUTY_COLUMNS = """
    v.duty_epoch, v.duty_before_minutes, v.duty_after_minutes, m.venue_id, m.user_id, m.role, m.created_at,
    m.duty_policy, m.duty_version, s.timezone, s.team_schedule_module_enabled
"""
internal const val DUTY_FROM = """
    FROM venue_members m JOIN venues v ON v.id=m.venue_id JOIN users u ON u.telegram_user_id=m.user_id
    LEFT JOIN venue_settings s ON s.venue_id=m.venue_id
    WHERE COALESCE(v.status, 'DRAFT') <> 'DELETED'
"""

// Shared by authorization and schedule readback. A later edit must not move the original assignment floor.
internal const val LATE_ASSIGNMENT_SQL =
    "(SELECT MAX(e.occurred_at) FROM staff_time_events e " +
        "WHERE e.venue_id=ss.venue_id AND e.shift_id=ss.id AND e.subject_id=ss.duty_subject_id " +
        "AND e.kind='ASSIGN' AND e.occurred_at>=e.value_start)"

internal data class DutySlot(
    val id: Long,
    val plan: StaffScheduleResolvedInterval,
    val updated: Instant,
    val lateAssignment: Instant?,
) {
    fun opensAt(before: Int): Instant {
        val buffered = plan.startsAt.minusSeconds(before * 60L)
        return maxOf(buffered, lateAssignment ?: buffered)
    }
}

internal fun ResultSet.interval(zone: ZoneId) =
    resolveStaffScheduleInterval(
        getObject("shift_date", LocalDate::class.java),
        getObject("starts_at", LocalTime::class.java),
        getObject("ends_at", LocalTime::class.java),
        zone,
    ).interval

/** Snapshot for one decision. Neither the work token nor any timesheet value grants access. */
class DutyAccess private constructor(
    val actorRole: VenueRole?,
    internal val venueId: Long,
    internal val userId: Long,
    internal val shifted: Boolean,
    internal val policy: String,
    private val revision: String,
    internal val zone: ZoneId,
    internal val scheduleEnabled: Boolean,
    internal val before: Int,
    internal val after: Int,
    private val slots: List<DutySlot>,
    now: Instant,
) {
    internal val nextPlan get() = slots.firstOrNull()?.plan
    internal val activeSlots = slots.filter { it.opensAt(before) <= now }
    internal val active = activeSlots.isNotEmpty()
    val since = activeSlots.minOfOrNull { it.opensAt(before) }
    internal val until = activeSlots.maxOfOrNull { it.plan.endsAt }?.plusSeconds(after * 60L)
    internal val version = revision + activeSlots.joinToString("") { "/${it.id}/${it.updated}" }
    private val manager get() = actorRole == VenueRole.MANAGER
    internal val permanent get() = actorRole == VenueRole.OWNER || manager && policy == "ALWAYS"
    val canWork get() = actorRole != null && (!shifted || active || permanent)
    val canRead get() = canWork || manager && policy == "VIEW"
    val alerts get() = actorRole != null && (!shifted || active)
    internal val canApprove get() = canWork && (manager || actorRole == VenueRole.OWNER)

    internal fun requireOperational(readOnly: Boolean = false) {
        if (actorRole == null) throw ForbiddenException()
        if (if (readOnly) !canRead else !canWork) throw DutyRequiredException()
    }

    internal fun permissions(): Set<VenuePermission> {
        val base = VenuePermissions.forRole(actorRole ?: throw ForbiddenException())
        if (canWork) return base
        if (manager && !canRead) return schedulePermissions
        return base.intersect(if (canRead) viewPermissions else schedulePermissions)
    }

    internal fun summary(
        c: Connection,
        now: Instant,
    ): DutySummary {
        val plan = nextPlan
        val last =
            c.rows(
                "SELECT id,kind,occurred_at FROM staff_time_events WHERE venue_id=? AND subject_id=? " +
                    "AND actor_id<>? ORDER BY id DESC LIMIT 1",
                venueId,
                userId,
                userId,
            ) { it.getString(1) to timeNotice(it.getString(2), checkNotNull(it.instant("occurred_at"))) }.firstOrNull()
        return DutySummary(
            if (shifted) "SHIFT" else "FREE", active, canWork, canRead, alerts, version,
            since?.toString(), until?.toString(),
            if (!shifted) {
                "FREE"
            } else if (active) {
                "ACTIVE"
            } else {
                "OFF"
            },
            zone.id,
            plan?.startsAt?.toString(), plan?.endsAt?.toString(),
            if (canApprove) openCases(c, venueId).size else 0, last?.first.orEmpty(), last?.second,
            shifted && actorRole == VenueRole.OWNER && unattended(c, now), permanent, before, after,
        )
    }

    internal fun unattended(
        c: Connection,
        now: Instant,
        calls: Boolean = true,
        orders: Boolean = true,
    ): Boolean {
        if (!shifted || actorRole != VenueRole.OWNER || (!calls && !orders)) return false
        val waiting =
            c.rows(
                "SELECT 1 WHERE (? AND EXISTS (SELECT 1 FROM staff_calls WHERE venue_id=? AND status='NEW')) " +
                    "OR (? AND EXISTS " +
                    "(SELECT 1 FROM orders o JOIN order_batches b ON b.order_id=o.id " +
                    "WHERE o.venue_id=? AND o.status='ACTIVE' AND b.status='NEW'))",
                calls,
                venueId,
                orders,
                venueId,
            ) { true }
        if (waiting.isEmpty()) return false
        return c.rows("SELECT user_id FROM venue_members WHERE venue_id=? AND role<>'OWNER'", venueId) { it.getLong(1) }
            .none { read(c, it, venueId, now).canWork }
    }

    companion object {
        private val schedulePermissions = setOf(VenuePermission.STAFF_SCHEDULE_VIEW_OWN)
        private val viewPermissions =
            schedulePermissions +
                setOf(
                    VenuePermission.ORDER_QUEUE_VIEW, VenuePermission.BOOKING_VIEW, VenuePermission.STAFF_SCHEDULE_VIEW,
                    VenuePermission.TABLE_VIEW, VenuePermission.MENU_VIEW, VenuePermission.SHIFT_EXTENSION_VIEW,
                )

        fun read(
            connection: Connection,
            userId: Long,
            venueId: Long,
            now: Instant = Instant.now(),
        ): DutyAccess =
            connection.rows(
                "SELECT $DUTY_COLUMNS $DUTY_FROM AND m.user_id=? AND m.venue_id=?", userId, venueId,
            ) { from(it, now) }.singleOrNull()
                ?: DutyAccess(null, venueId, userId, true, "SHIFT", "", ZoneId.of("UTC"), false, 0, 0, emptyList(), now)

        internal fun from(
            r: ResultSet,
            now: Instant,
            previewShift: Boolean = false,
        ): DutyAccess {
            val epoch = r.getString("duty_epoch")
            val shifted = epoch != null || previewShift
            val role = VenueRoleMapping.fromDb(r.getString("role"))
            val validZone =
                try {
                    r.getString("timezone")?.let { ZoneId.of(it) }
                } catch (_: DateTimeException) {
                    null
                }
            val zone = validZone ?: ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE)
            val venue = r.getLong("venue_id")
            val user = r.getLong("user_id")
            val revision = r.getString("duty_version") ?: r.instant("created_at").toString()
            val before = r.getInt("duty_before_minutes")
            val after = r.getInt("duty_after_minutes")
            val enabled = validZone != null && r.getBoolean("team_schedule_module_enabled")
            val slots =
                if (!shifted || !enabled) {
                    emptyList()
                } else {
                    val today = now.atZone(zone).toLocalDate()
                    r.statement.connection.rows(
                        """
                        SELECT ss.id,ss.shift_date,ss.starts_at,ss.ends_at,ss.updated_at,
                            $LATE_ASSIGNMENT_SQL AS late_assignment
                        FROM staff_shifts ss
                        JOIN staff_profiles p ON p.venue_id=ss.venue_id AND p.id=ss.staff_profile_id
                        WHERE ss.venue_id=? AND ss.duty_subject_id=? AND p.linked_user_id=ss.duty_subject_id
                        AND ss.shift_date BETWEEN ? AND ? AND ss.status IN ('scheduled','active')
                        AND ss.duty_stopped_at IS NULL AND NOT ss.manually_marked_active
                        ORDER BY ss.shift_date,ss.starts_at,ss.id
                        """.trimIndent(),
                        venue,
                        user,
                        today.minusDays(2),
                        today.plusDays(91),
                    ) { row ->
                        row.interval(zone)?.takeIf { it.endsAt.plusSeconds(after * 60L) > now }
                            ?.let {
                                DutySlot(
                                    row.getLong("id"),
                                    it,
                                    checkNotNull(row.instant("updated_at")),
                                    row.instant("late_assignment"),
                                )
                            }
                    }.filterNotNull()
                }
            return DutyAccess(
                role, venue, user, shifted, r.getString("duty_policy"),
                "$venue/$user/$role/$epoch/$revision/$zone/$enabled", zone, enabled, before, after, slots, now,
            )
        }
    }
}
