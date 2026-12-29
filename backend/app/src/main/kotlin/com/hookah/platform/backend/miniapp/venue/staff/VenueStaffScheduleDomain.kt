package com.hookah.platform.backend.miniapp.venue.staff

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.StaffShiftInvalidIntervalException
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit

enum class StaffScheduleLifecycle {
    SCHEDULED,
    ACTIVE,
    COMPLETED,
    CANCELED,
}

enum class StaffScheduleConfirmationState {
    SCHEDULED,
    ACTIVE,
    INVALID_INTERVAL,
}

enum class StaffScheduleAllowedAction {
    UPDATE,
    CANCEL,
    RESTORE,
}

enum class StaffScheduleBatchOperation {
    CREATE,
    RESTORE,
}

enum class StaffScheduleIntervalState {
    VALID,
    INCOMPLETE,
    INVALID,
}

data class StaffScheduleResolvedInterval(
    val startsAt: Instant,
    val endsAt: Instant,
    val endsNextDay: Boolean,
)

data class StaffScheduleIntervalResolution(
    val state: StaffScheduleIntervalState,
    val interval: StaffScheduleResolvedInterval? = null,
)

data class ScheduleDecision(val at: Instant, val shifted: Boolean, val after: Int)

data class VenueStaffScheduledShift(
    val profile: VenueStaffProfile,
    val shift: VenueStaffShift,
    val opensWindow: Boolean? = null,
    val lateAssignment: Instant? = null,
    val decision: ScheduleDecision? = null,
    val restriction: String? = null,
    val activeProfile: Boolean = true,
)

data class StaffScheduleBatchAssignment(
    val staffProfileId: Long,
    val shiftDate: LocalDate,
    val startsAt: LocalTime,
    val endsAt: LocalTime,
    val operation: StaffScheduleBatchOperation,
    val expectedUpdatedAt: Instant? = null,
    val expectedProfileUpdatedAt: Instant? = null,
)

fun resolveStaffScheduleInterval(
    shiftDate: LocalDate,
    startsAt: LocalTime?,
    endsAt: LocalTime?,
    zoneId: ZoneId,
): StaffScheduleIntervalResolution {
    if (startsAt == null || endsAt == null) {
        return StaffScheduleIntervalResolution(StaffScheduleIntervalState.INCOMPLETE)
    }
    val endsNextDay = !endsAt.isAfter(startsAt)
    val startLocal = LocalDateTime.of(shiftDate, startsAt)
    val endLocal = LocalDateTime.of(if (endsNextDay) shiftDate.plusDays(1) else shiftDate, endsAt)
    val startInstant =
        resolveEarlierValidInstant(startLocal, zoneId)
            ?: return StaffScheduleIntervalResolution(StaffScheduleIntervalState.INVALID)
    val endInstant =
        resolveEarlierValidInstant(endLocal, zoneId)
            ?: return StaffScheduleIntervalResolution(StaffScheduleIntervalState.INVALID)
    val duration = Duration.between(startInstant, endInstant)
    if (duration.isZero || duration.isNegative || duration > MAX_STAFF_SHIFT_DURATION) {
        return StaffScheduleIntervalResolution(StaffScheduleIntervalState.INVALID)
    }
    return StaffScheduleIntervalResolution(
        state = StaffScheduleIntervalState.VALID,
        interval =
            StaffScheduleResolvedInterval(
                startsAt = startInstant,
                endsAt = endInstant,
                endsNextDay = endsNextDay,
            ),
    )
}

fun computeStaffScheduleLifecycle(
    storedStatus: String,
    interval: StaffScheduleResolvedInterval,
    now: Instant,
): StaffScheduleLifecycle =
    when {
        storedStatus.equals(STAFF_SHIFT_CANCELED_STATUS, ignoreCase = true) -> StaffScheduleLifecycle.CANCELED
        now.isBefore(interval.startsAt) -> StaffScheduleLifecycle.SCHEDULED
        now.isBefore(interval.endsAt) -> StaffScheduleLifecycle.ACTIVE
        else -> StaffScheduleLifecycle.COMPLETED
    }

fun staffScheduleConfirmationState(lifecycle: StaffScheduleLifecycle): StaffScheduleConfirmationState? =
    when (lifecycle) {
        StaffScheduleLifecycle.SCHEDULED -> StaffScheduleConfirmationState.SCHEDULED
        StaffScheduleLifecycle.ACTIVE -> StaffScheduleConfirmationState.ACTIVE
        StaffScheduleLifecycle.COMPLETED,
        StaffScheduleLifecycle.CANCELED,
        -> null
    }

fun invalidStaffScheduleAllowedActions(
    shift: VenueStaffShift,
    venueToday: LocalDate,
): Set<StaffScheduleAllowedAction> {
    if (shift.status.equals(STAFF_SHIFT_CANCELED_STATUS, ignoreCase = true)) {
        return emptySet()
    }
    return when {
        shift.shiftDate.isBefore(venueToday) -> emptySet()
        shift.shiftDate == venueToday -> setOf(StaffScheduleAllowedAction.CANCEL)
        shift.hasScheduleDefaults() -> setOf(StaffScheduleAllowedAction.UPDATE, StaffScheduleAllowedAction.CANCEL)
        else -> setOf(StaffScheduleAllowedAction.CANCEL)
    }
}

// Historical visibility flags are never permission to change a plan or to publish it.
fun VenueStaffShift.hasScheduleDefaults(): Boolean =
    !manuallyMarkedActive && status in setOf(STAFF_SHIFT_SCHEDULED_STATUS, "active")

internal fun VenueStaffScheduledShift.restoreRestriction(
    now: Instant,
    venueToday: LocalDate,
    zoneId: ZoneId,
): String? {
    restriction?.let { return it }
    if (shift.status != STAFF_SHIFT_CANCELED_STATUS || shift.manuallyMarkedActive) {
        return "Это не отменённая плановая смена. Проверьте график сотрудника."
    }
    if (shift.shiftDate.isAfter(venueToday.plusDays(STAFF_SCHEDULE_FUTURE_DAYS))) {
        return "До смены больше 90 дней. Вернитесь к ней позже."
    }
    val interval =
        resolveStaffScheduleInterval(shift.shiftDate, shift.startsAt, shift.endsAt, zoneId).interval
            ?: return "У записи нет корректного времени. Проверьте график и табель сотрудника."
    if (interval.startsAt <= now) {
        return "Время начала уже наступило. Проверьте табель или выберите другую дату."
    }
    return null
}

fun nextStaffShiftUpdatedAt(
    now: Instant,
    previous: Instant,
): Instant {
    val normalizedNow = now.truncatedTo(ChronoUnit.MILLIS)
    val minimumNext = previous.truncatedTo(ChronoUnit.MILLIS).plusMillis(1)
    return if (normalizedNow.isAfter(minimumNext)) normalizedNow else minimumNext
}

private fun resolveEarlierValidInstant(
    localDateTime: LocalDateTime,
    zoneId: ZoneId,
): Instant? {
    val offsets = zoneId.rules.getValidOffsets(localDateTime)
    val earlierOffset = offsets.firstOrNull() ?: return null
    return localDateTime.toInstant(earlierOffset)
}

const val STAFF_SHIFT_SCHEDULED_STATUS = "scheduled"
const val STAFF_SHIFT_CANCELED_STATUS = "canceled"

private val MAX_STAFF_SHIFT_DURATION: Duration = Duration.ofHours(24)

internal fun validateNewScheduleInterval(
    shiftDate: LocalDate,
    startsAt: LocalTime,
    endsAt: LocalTime,
    now: Instant,
    venueToday: LocalDate,
    zoneId: ZoneId,
    allowOngoing: Boolean = false,
): StaffScheduleResolvedInterval {
    if (shiftDate.isAfter(venueToday.plusDays(STAFF_SCHEDULE_FUTURE_DAYS))) {
        throw InvalidInputException("Смену можно запланировать не более чем на 90 дней вперёд.")
    }
    val interval =
        resolveStaffScheduleInterval(shiftDate, startsAt, endsAt, zoneId).interval
            ?: throw StaffShiftInvalidIntervalException()
    val ongoing = allowOngoing && interval.endsAt > now && shiftDate >= venueToday.minusDays(1)
    if (interval.startsAt <= now && !ongoing) {
        throw InvalidInputException(
            if (allowOngoing) {
                "Смена уже закончилась. Проверьте дату и время."
            } else {
                "Начало смены должно быть в будущем."
            },
        )
    }
    return interval
}

private const val STAFF_SCHEDULE_FUTURE_DAYS = 90L
