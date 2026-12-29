package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.miniapp.venue.seating.instant
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffScheduledShift
import com.hookah.platform.backend.miniapp.venue.staff.resolveStaffScheduleInterval
import com.hookah.platform.backend.web.accountName
import kotlinx.serialization.Serializable
import java.sql.Connection
import java.time.Duration
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

// Positive keys identify schedule slots. Negative ones represent an actual-only report.
private const val ENTRY_KEY = "COALESCE(shift_id,-COALESCE(extra_id,id))"

internal fun openCases(
    c: Connection,
    venue: Long,
): Set<Long> =
    c.rows(
        "SELECT $ENTRY_KEY FROM staff_time_events WHERE venue_id=? " +
            "AND kind IN ('REPORT','RESOLVE') GROUP BY $ENTRY_KEY " +
            "HAVING MAX(CASE WHEN kind='REPORT' THEN id ELSE 0 END)>MAX(CASE WHEN kind='RESOLVE' THEN id ELSE 0 END)",
        venue,
    ) { it.getLong(1) }.toSet()

private data class Times(val start: Instant?, val end: Instant?, val absent: Boolean = false)

private data class Event(
    val id: Long,
    val key: Long,
    val subject: Long,
    val subjectName: String,
    val actor: Long,
    val actorName: String,
    val kind: String,
    val at: Instant,
    val reason: String,
    val previous: Times,
    val value: Times,
)

private data class Slot(
    val key: Long,
    val subject: Long,
    val name: String,
    val plan: Times,
    val canceled: Boolean,
    val stopped: Boolean,
    val updated: Instant,
)

@Serializable
internal data class TimeChange(
    val kind: String,
    val actor: String,
    val at: String,
    val reason: String,
    val start: String?,
    val end: String?,
    val absent: Boolean,
    val previousStart: String?,
    val previousEnd: String?,
    val previousAbsent: Boolean,
)

@Serializable
internal data class TimeRecord(
    val shiftId: Long,
    val version: String,
    val name: String,
    val mine: Boolean,
    val unscheduled: Boolean,
    val originalStart: String,
    val originalEnd: String,
    val planStart: String,
    val planEnd: String,
    val status: String,
    val actualStart: String?,
    val actualEnd: String?,
    val absent: Boolean,
    val stopped: Boolean,
    val canStop: Boolean,
    val canReport: Boolean,
    val canCorrect: Boolean,
    val canResolve: Boolean,
    val lateAssignment: Boolean,
    val resolveBlockedReason: String?,
    val firstAction: String?,
    val lastAction: String?,
    val history: List<TimeChange>,
)

@Serializable
data class TimeNotice(val message: String, val at: String)

internal fun timeNotice(
    kind: String,
    at: Instant,
): TimeNotice {
    val message =
        when (kind) {
            "RESOLVE" -> "Расхождение рассмотрено"
            "CORRECT" -> "Уточнено рабочее время"
            "STOP" -> "Рабочий доступ прекращён"
            "ASSIGN" -> "Назначена смена"
            "CANCEL" -> "Смена отменена"
            else -> "Изменён график"
        }
    return TimeNotice(message, at.toString())
}

private fun label(
    c: Connection,
    venue: Long,
    user: Long,
): String =
    c.rows(
        "SELECT first_name,last_name, (SELECT MIN(display_name) FROM staff_profiles " +
            "WHERE venue_id=? AND linked_user_id=? " +
            "HAVING COUNT(*)=1) AS profile FROM users WHERE telegram_user_id=?",
        venue, user, user,
    ) {
        accountName(listOfNotNull(it.getString("profile")))
            ?: accountName(listOfNotNull(it.getString(1), it.getString(2)))
    }.singleOrNull()?.take(180) ?: "Сотрудник"

private fun appendEvent(
    c: Connection,
    venue: Long,
    key: Long,
    subject: Long,
    actor: Long,
    kind: String,
    reason: String,
    old: Times?,
    value: Times,
    at: Instant,
) {
    c.write(
        """
        INSERT INTO staff_time_events(venue_id,shift_id,extra_id,subject_id,actor_id,actor_name,subject_name,
            kind,occurred_at,reason,previous_start,previous_end,previous_absent,value_start,value_end,absent)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """.trimIndent(),
        venue,
        key.takeIf {
            it > 0
        },
        key.takeIf { it < 0 }?.let { -it }, subject, actor, label(c, venue, actor), label(c, venue, subject),
        kind, at, reason, old?.start, old?.end, old?.absent ?: false, value.start, value.end, value.absent,
    )
}

internal fun recordAssignment(
    c: Connection,
    actor: Long,
    old: VenueStaffScheduledShift?,
    new: VenueStaffScheduledShift,
    zone: ZoneId,
) {
    val slot = new.shift

    fun times(row: VenueStaffScheduledShift) =
        row.shift.let {
            resolveStaffScheduleInterval(it.shiftDate, it.startsAt, it.endsAt, zone).interval?.let {
                    plan ->
                Times(plan.startsAt, plan.endsAt)
            }
        }
    val current = times(new) ?: return
    val subject = new.profile.linkedUserId ?: return
    if (old == null) {
        c.write("UPDATE staff_shifts SET duty_subject_id=? WHERE venue_id=? AND id=?", subject, slot.venueId, slot.id)
    } else {
        val saved =
            c.rows(
                "SELECT duty_subject_id FROM staff_shifts WHERE venue_id=? AND id=?",
                slot.venueId,
                slot.id,
            ) {
                it.getObject(1)
            }.single()
        if (saved != null && saved != subject) throw StaffShiftConfirmationStaleException()
        if (saved == null) {
            c.write(
                "UPDATE staff_shifts SET duty_subject_id=? WHERE venue_id=? AND id=?",
                subject,
                slot.venueId,
                slot.id,
            )
        }
    }
    val kind =
        when {
            slot.status == "canceled" -> "CANCEL"
            old == null || old.shift.status == "canceled" -> "ASSIGN"
            else -> "CHANGE"
        }
    if (kind == "CHANGE" && old?.let { times(it) } == current) return
    val reason =
        when (kind) {
            "CANCEL" -> "Смена отменена"
            "ASSIGN" ->
                when {
                    old != null -> "Смена восстановлена"
                    slot.updatedAt >= checkNotNull(current.start) -> "Уже начавшаяся смена внесена в график"
                    else -> "Назначена смена"
                }
            else -> "Изменён график"
        }
    appendEvent(c, slot.venueId, slot.id, subject, actor, kind, reason, old?.let { times(it) }, current, slot.updatedAt)
}

internal fun retireAssignments(
    c: Connection,
    venue: Long,
    user: Long,
    actor: Long,
) {
    val day = Instant.now().atZone(DutyAccess.read(c, user, venue).zone).toLocalDate()
    c.write(
        "UPDATE staff_today_visibility SET is_visible=FALSE,updated_by_user_id=?,updated_at=CURRENT_TIMESTAMP " +
            "WHERE venue_id=? AND visibility_date>=? AND is_visible AND staff_profile_id IN " +
            "(SELECT id FROM staff_profiles WHERE venue_id=? AND linked_user_id=?)",
        actor,
        venue,
        day,
        venue,
        user,
    )
    c.write(
        "UPDATE staff_shifts SET duty_stopped_at=CURRENT_TIMESTAMP WHERE venue_id=? AND duty_subject_id=? " +
            "AND duty_stopped_at IS NULL AND shift_date>=CURRENT_DATE-2",
        venue,
        user,
    )
}

internal class DutyLedger(private val c: Connection, private val actor: DutyAccess, private val now: Instant) {
    private val venue = actor.venueId
    private val user = actor.userId
    private val today = now.atZone(actor.zone).toLocalDate()
    private val first = today.minusDays(30)
    private val last = today.plusDays(14)
    private val open = openCases(c, venue)
    private val approvers by lazy {
        c.rows(
            "SELECT $DUTY_COLUMNS $DUTY_FROM AND m.venue_id=? AND m.role IN ('OWNER','MANAGER','ADMIN')",
            venue,
        ) { DutyAccess.from(it, now) }.filter { it.canApprove }.map { it.userId }
    }
    private val filter = if (actor.canApprove) "" else " AND duty_subject_id=?"
    private val params = if (actor.canApprove) arrayOf<Any>(venue) else arrayOf<Any>(venue, user)
    private val events by lazy {
        c.rows(
            "SELECT *, $ENTRY_KEY AS record_key FROM staff_time_events WHERE venue_id=? " +
                (if (actor.canApprove) "" else " AND subject_id=?") + " ORDER BY id",
            *params,
        ) { r ->
            Event(
                r.getLong("id"), r.getLong("record_key"), r.getLong("subject_id"), r.getString("subject_name"),
                r.getLong(
                    "actor_id",
                ),
                r.getString("actor_name"), r.getString("kind"), checkNotNull(r.instant("occurred_at")),
                r.getString(
                    "reason",
                ),
                Times(r.instant("previous_start"), r.instant("previous_end"), r.getBoolean("previous_absent")),
                Times(r.instant("value_start"), r.instant("value_end"), r.getBoolean("absent")),
            )
        }
    }
    private val grouped by lazy { events.groupBy { it.key } }
    private val retained by lazy {
        val since = first.atStartOfDay(actor.zone).toInstant()
        open + events.filter { it.at >= since && it.kind in setOf("CORRECT", "RESOLVE") }.map { it.key }
    }
    private val slots by lazy {
        val oldOpen = retained.filter { it > 0 }
        val older = if (oldOpen.isEmpty()) "" else " OR ss.id IN (" + oldOpen.joinToString(",") { "?" } + ")"
        val plans =
            c.rows(
                "SELECT ss.*,p.display_name,p.linked_user_id FROM staff_shifts ss " +
                    "JOIN staff_profiles p ON p.id=ss.staff_profile_id " +
                    "AND p.venue_id=ss.venue_id WHERE ss.venue_id=?$filter AND ss.duty_subject_id IS NOT NULL " +
                    "AND NOT ss.manually_marked_active AND (ss.shift_date BETWEEN ? AND ?$older)",
                *params,
                first,
                last,
                *oldOpen.toTypedArray(),
            ) { r ->
                val id = r.getLong("id")
                val subject = r.getLong("duty_subject_id")
                val name =
                    if (subject == r.getLong("linked_user_id")) {
                        accountName(
                            listOfNotNull(r.getString("display_name")),
                        )
                    } else {
                        null
                    }
                r.interval(actor.zone)?.let {
                    Slot(
                        id,
                        subject,
                        name ?: grouped[id]?.firstOrNull()?.subjectName ?: "Сотрудник",
                        Times(it.startsAt, it.endsAt),
                        r.getString("status") == "canceled",
                        r.instant("duty_stopped_at") != null,
                        checkNotNull(r.instant("updated_at")),
                    )
                }
            }.filterNotNull()
        val extras =
            grouped.filterKeys { it < 0 }.mapNotNull { (key, history) ->
                val e = history.first()
                if (key !in retained && checkNotNull(e.value.start).atZone(actor.zone).toLocalDate() < first) {
                    null
                } else {
                    Slot(key, e.subject, e.subjectName, e.value, false, false, e.at)
                }
            }
        (plans + extras).sortedByDescending { it.plan.start }
    }
    private val activity by lazy {
        val after = first.minusDays(1).atStartOfDay(actor.zone).toInstant()
        c.rows(
            "SELECT a.actor_user_id,a.created_at FROM order_audit_log a JOIN orders o ON o.id=a.order_id " +
                "WHERE o.venue_id=? AND a.created_at>=? AND a.actor_role IN ('OWNER','MANAGER','STAFF') " +
                (if (actor.canApprove) "" else "AND a.actor_user_id=? ") + "ORDER BY a.created_at",
            venue,
            after,
            *params.drop(1).toTypedArray(),
        ) { it.getLong(1) to checkNotNull(it.instant("created_at")) }.groupBy({ it.first }, { it.second })
    }

    fun notices(): List<TimeNotice> =
        events.asReversed().asSequence().filter { it.subject == user && it.actor != user }
            .distinctBy { it.key to (if (it.kind in setOf("CHANGE", "ASSIGN", "CANCEL")) "PLAN" else it.kind) }.take(
                12,
            ).map {
                val text = timeNotice(it.kind, it.at).message
                val date = (it.value.start ?: it.previous.start)?.atZone(actor.zone)?.toLocalDate()
                TimeNotice(if (date == null) text else "$text · $date", it.at.toString())
            }.toList()

    fun records() = slots.map { project(it) }

    private fun project(slot: Slot): TimeRecord {
        val history = grouped[slot.key].orEmpty()
        val initial =
            history.firstOrNull()?.let {
                if (it.previous.start != null) it.previous else it.value
            }?.takeIf { it.start != null } ?: slot.plan
        val confirmed = history.lastOrNull { it.kind == "CORRECT" || it.kind == "RESOLVE" }
        val actual = confirmed?.value
        val start = checkNotNull(slot.plan.start)
        val end = checkNotNull(slot.plan.end)
        val mine = user == slot.subject
        val disputed = slot.key in open
        val other = actor.canApprove && !mine
        val status =
            when {
                disputed -> "DISPUTED"
                actual != null -> "CONFIRMED"
                slot.canceled -> "CANCELED"
                end <= now -> "PRELIMINARY"
                else -> "PLANNED"
            }
        val eligible = start.minusSeconds(actor.before * 60L) <= now || slot.canceled
        val actions =
            activity[slot.subject].orEmpty().filter {
                it >= start.minusSeconds(actor.before * 60L) && it < end.plusSeconds(actor.after * 60L)
            }
        val live =
            slot.key > 0 && !slot.canceled && !slot.stopped && eligible &&
                now < end.plusSeconds(actor.after * 60L)
        val subject = if (other && live && actor.shifted) DutyAccess.read(c, slot.subject, venue, now) else null
        val mayStop =
            subject != null && !subject.permanent && subject.activeSlots.any { it.id == slot.key } &&
                (actor.actorRole == VenueRole.OWNER || subject.actorRole == VenueRole.STAFF)
        val revision = "${actor.version}/${slot.key}/${slot.updated}/${history.lastOrNull()?.id ?: 0}"
        val lateAuthors =
            history.filter { it.kind == "ASSIGN" && it.at >= checkNotNull(it.value.start) }.map { it.actor }
        val changedPlan =
            history.filter {
                it.kind in setOf("CHANGE", "CANCEL") && it.at >= checkNotNull(initial.start)
            }.map { it.actor }

        fun independent(reviewer: Long) =
            reviewer != slot.subject && reviewer != confirmed?.actor &&
                reviewer !in changedPlan && reviewer !in lateAuthors

        val canReview = actor.canApprove && disputed && independent(user)
        val blockedReason =
            when {
                !disputed || canReview -> null
                approvers.none(::independent) ->
                    "Сейчас нет независимого руководителя с правом рассмотреть спор. " +
                        "Спор останется открытым до независимой проверки."
                user in lateAuthors ->
                    "Вы внесли смену после начала. Передайте спор другому уполномоченному руководителю."
                else -> "Спор должен рассмотреть другой уполномоченный руководитель."
            }
        return TimeRecord(
            slot.key, revision + (subject?.version ?: ""), slot.name, mine, slot.key < 0,
            initial.start.toString(), initial.end.toString(), start.toString(), end.toString(), status,
            actual?.start?.toString(), actual?.end?.toString(), actual?.absent ?: false, slot.stopped,
            mayStop,
            mine && eligible && !disputed, other && eligible && !disputed,
            canReview, lateAuthors.isNotEmpty(), blockedReason,
            actions.firstOrNull()?.toString(), actions.lastOrNull()?.toString(),
            history.map { e ->
                TimeChange(
                    e.kind, e.actorName, e.at.toString(), e.reason, e.value.start?.toString(), e.value.end?.toString(),
                    e.value.absent, e.previous.start?.toString(), e.previous.end?.toString(), e.previous.absent,
                )
            },
        )
    }

    private fun actual(
        cmd: DutyCommand,
        report: Boolean,
    ): Times {
        if (cmd.absent) {
            if (report || cmd.actualStart != null || cmd.actualEnd != null) throw InvalidInputException()
            return Times(null, null, true)
        }

        fun parse(raw: String?): Instant {
            val date = raw?.let { runCatching { LocalDateTime.parse(it) }.getOrNull() } ?: throw InvalidInputException()
            val offset =
                actor.zone.rules.getValidOffsets(date).singleOrNull()
                    ?: throw InvalidInputException("Проверьте время заведения при переводе часов.")
            return date.toInstant(offset)
        }
        val start = parse(cmd.actualStart)
        val end = parse(cmd.actualEnd)
        if (end <= start || end > now || end > start.plusSeconds(86400)) {
            throw InvalidInputException(
                "Укажите уже отработанное время в пределах суток.",
            )
        }
        return Times(start, end)
    }

    // Serialised by the venue lock, including concurrent corrections of different records.
    private fun checkOverlap(
        subject: Long,
        key: Long,
        value: Times,
    ) {
        if (value.start == null || value.end == null) return
        for ((other, history) in grouped) {
            if (other == key || history.first().subject != subject) continue
            val confirmed = history.lastOrNull { it.kind == "CORRECT" || it.kind == "RESOLVE" }?.value ?: continue
            if (confirmed.start == null || confirmed.end == null) continue
            if (value.start < confirmed.end && value.end > confirmed.start) {
                throw InvalidInputException("Время пересекается с другой подтверждённой записью. Сверьте табель.")
            }
        }
    }

    fun change(cmd: DutyCommand): Long {
        val reason =
            cmd.reason?.trim()?.takeIf {
                it.length in 1..500
            } ?: throw InvalidInputException("Укажите причину, до 500 символов.")
        if (cmd.action == "OFF_PLAN") {
            val subject = cmd.userId ?: user
            if (actor.version != cmd.version) throw StaffShiftConfirmationStaleException()
            if (subject != user) {
                if (!actor.canApprove || DutyAccess.read(c, subject, venue, now).actorRole == null) {
                    throw ForbiddenException()
                }
            }
            val value = actual(cmd, true)
            if (checkNotNull(value.start).atZone(actor.zone).toLocalDate() < first) throw InvalidInputException()
            if (slots.any {
                    it.subject == subject && it.key < 0 && it.plan.start == value.start
                }
            ) {
                throw StaffShiftConfirmationStaleException()
            }
            if (subject != user) checkOverlap(subject, 0, value)
            val kind = if (subject == user) "REPORT" else "CORRECT"
            appendEvent(c, venue, 0, subject, user, kind, reason, null, value, now)
            return subject
        }
        val slot = slots.singleOrNull { it.key == cmd.shiftId } ?: throw ForbiddenException()
        val record = project(slot)
        if (record.version != cmd.version) throw StaffShiftConfirmationStaleException()
        val allowed =
            when (cmd.action) {
                "REPORT" -> record.canReport
                "CORRECT" -> record.canCorrect
                "RESOLVE" -> record.canResolve
                "STOP" -> record.canStop
                else -> false
            }
        if (!allowed) throw ForbiddenException()
        val previous =
            grouped[slot.key]?.lastOrNull { it.kind == "CORRECT" || it.kind == "RESOLVE" }?.value ?: slot.plan
        if (cmd.action == "STOP") {
            // A buffer can overlap the next shift. Stopping only one slot would leave access open.
            val current = DutyAccess.read(c, slot.subject, venue, now)
            for (granted in current.activeSlots) {
                check(
                    c.write(
                        "UPDATE staff_shifts SET duty_stopped_at=? WHERE venue_id=? AND id=? " +
                            "AND duty_stopped_at IS NULL",
                        now, venue, granted.id,
                    ) == 1,
                )
                val plan = Times(granted.plan.startsAt, granted.plan.endsAt)
                appendEvent(c, venue, granted.id, slot.subject, user, "STOP", reason, plan, Times(null, null), now)
            }
        } else {
            if (cmd.absent && now < checkNotNull(slot.plan.start)) {
                throw InvalidInputException("Невыход можно отметить только после начала смены.")
            }
            val value = actual(cmd, cmd.action == "REPORT")
            if (value.start != null && Duration.between(slot.plan.start, value.start).abs() > Duration.ofDays(1)) {
                throw InvalidInputException()
            }
            if (cmd.action != "REPORT") checkOverlap(slot.subject, slot.key, value)
            appendEvent(c, venue, slot.key, slot.subject, user, cmd.action, reason, previous, value, now)
        }
        return slot.subject
    }
}
