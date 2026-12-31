package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.VenueBookingOutsideHoursException
import com.hookah.platform.backend.api.VenueClosedOnSelectedDateException
import com.hookah.platform.backend.api.VenueScheduleNotConfiguredException
import com.hookah.platform.backend.telegram.db.VenueBookingHours
import com.hookah.platform.backend.telegram.db.VenueBookingHoursRepository
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val scheduleTimeFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

data class VenueScheduleWindow(
    val serviceDate: LocalDate,
    val opensAt: LocalDateTime,
    val closesAt: LocalDateTime,
)

enum class BookingStartAvailability {
    ALLOWED,
    NOT_CONFIGURED,
    CLOSED,
    OUTSIDE_HOURS,
}

data class BookingStartCheck(
    val availability: BookingStartAvailability,
    val serviceDate: LocalDate? = null,
    val hours: VenueBookingHours? = null,
)

fun formatScheduleTime(value: LocalTime): String = value.format(scheduleTimeFormatter)

fun parseScheduleTime(value: String?): LocalTime? {
    val normalized = value?.trim().orEmpty()
    if (normalized.isBlank()) return null
    return runCatching { LocalTime.parse(normalized, scheduleTimeFormatter) }.getOrNull()
}

fun VenueBookingHours.toScheduleWindow(serviceDate: LocalDate): VenueScheduleWindow? {
    if (isClosed) return null
    val opensAtDateTime = LocalDateTime.of(serviceDate, opensAt)
    val closesAtDateTime =
        if (!closesAt.isAfter(opensAt)) {
            LocalDateTime.of(serviceDate.plusDays(1), closesAt)
        } else {
            LocalDateTime.of(serviceDate, closesAt)
        }
    return VenueScheduleWindow(
        serviceDate = serviceDate,
        opensAt = opensAtDateTime,
        closesAt = closesAtDateTime,
    )
}

fun VenueBookingHours.containsBookingStart(
    serviceDate: LocalDate,
    scheduledLocalDateTime: LocalDateTime,
): Boolean {
    val window = toScheduleWindow(serviceDate) ?: return false
    val lastStart = window.closesAt.minusHours(1)
    return !scheduledLocalDateTime.isBefore(window.opensAt) && !scheduledLocalDateTime.isAfter(lastStart)
}

fun VenueBookingHours.containsOpenInstant(
    serviceDate: LocalDate,
    localDateTime: LocalDateTime,
): Boolean {
    val window = toScheduleWindow(serviceDate) ?: return false
    return !localDateTime.isBefore(window.opensAt) && localDateTime.isBefore(window.closesAt)
}

suspend fun VenueBookingHoursRepository.isBookingStartAllowed(
    venueId: Long,
    scheduledAt: Instant,
    zoneId: ZoneId,
): Boolean =
    checkBookingStartAvailability(
        venueId = venueId,
        scheduledAt = scheduledAt,
        zoneId = zoneId,
    ) == BookingStartAvailability.ALLOWED

suspend fun VenueBookingHoursRepository.checkBookingStartAvailability(
    venueId: Long,
    scheduledAt: Instant,
    zoneId: ZoneId,
): BookingStartAvailability {
    return checkBookingStart(
        venueId = venueId,
        scheduledAt = scheduledAt,
        zoneId = zoneId,
    ).availability
}

suspend fun VenueBookingHoursRepository.checkBookingStart(
    venueId: Long,
    scheduledAt: Instant,
    zoneId: ZoneId,
): BookingStartCheck {
    return checkBookingStart(LocalDateTime.ofInstant(scheduledAt, zoneId)) { findByVenueAndDate(venueId, it) }
}

internal inline fun checkBookingStart(
    scheduledLocalDateTime: LocalDateTime,
    serviceDate: LocalDate? = null,
    hours: (LocalDate) -> VenueBookingHours?,
): BookingStartCheck {
    val localDate = serviceDate ?: scheduledLocalDateTime.toLocalDate()
    val sameDateHours = hours(localDate)
    if (sameDateHours?.containsBookingStart(localDate, scheduledLocalDateTime) == true) {
        return BookingStartCheck(
            availability = BookingStartAvailability.ALLOWED,
            serviceDate = localDate,
            hours = sameDateHours,
        )
    }
    val previousDate = localDate.minusDays(1)
    val previousDateHours = if (serviceDate == null) hours(previousDate) else null
    if (previousDateHours?.containsBookingStart(previousDate, scheduledLocalDateTime) == true) {
        return BookingStartCheck(
            availability = BookingStartAvailability.ALLOWED,
            serviceDate = previousDate,
            hours = previousDateHours,
        )
    }
    return when {
        sameDateHours == null ->
            BookingStartCheck(
                availability = BookingStartAvailability.NOT_CONFIGURED,
                serviceDate = localDate,
            )
        sameDateHours.isClosed ->
            BookingStartCheck(
                availability = BookingStartAvailability.CLOSED,
                serviceDate = localDate,
                hours = sameDateHours,
            )
        else ->
            BookingStartCheck(
                availability = BookingStartAvailability.OUTSIDE_HOURS,
                serviceDate = localDate,
                hours = sameDateHours,
            )
    }
}

suspend fun VenueBookingHoursRepository.isOpenNow(
    venueId: Long,
    now: Instant,
    zoneId: ZoneId,
): Boolean {
    val localDateTime = LocalDateTime.ofInstant(now, zoneId)
    val localDate = localDateTime.toLocalDate()
    val sameDateHours = findByVenueAndDate(venueId, localDate)
    if (sameDateHours?.containsOpenInstant(localDate, localDateTime) == true) {
        return true
    }
    val previousDate = localDate.minusDays(1)
    val previousDateHours = findByVenueAndDate(venueId, previousDate)
    return previousDateHours?.containsOpenInstant(previousDate, localDateTime) == true
}

fun formatScheduleRange(
    opensAt: LocalTime,
    closesAt: LocalTime,
    isClosed: Boolean,
): String {
    if (isClosed) return "Закрыто"
    if (opensAt == closesAt) return "Круглосуточно"
    return "${formatScheduleTime(opensAt)}-${formatScheduleTime(closesAt)}"
}

internal fun BookingStartCheck.requireAvailable() {
    when (availability) {
        BookingStartAvailability.ALLOWED -> Unit
        BookingStartAvailability.NOT_CONFIGURED -> throw VenueScheduleNotConfiguredException()
        BookingStartAvailability.CLOSED ->
            throw VenueClosedOnSelectedDateException(
                reason = hours?.guestNote,
                details =
                    buildJsonObject {
                        this@requireAvailable.serviceDate?.let { put("serviceDate", it.toString()) }
                        this@requireAvailable.hours?.guestNote?.let { put("guestNote", it) }
                    },
            )
        BookingStartAvailability.OUTSIDE_HOURS -> {
            val hours =
                this.hours
                    ?: throw VenueScheduleNotConfiguredException()
            throw VenueBookingOutsideHoursException(
                opensAt = formatScheduleTime(hours.opensAt),
                closesAt = formatScheduleTime(hours.closesAt),
                details =
                    buildJsonObject {
                        this@requireAvailable.serviceDate?.let { put("serviceDate", it.toString()) }
                        put("opensAt", formatScheduleTime(hours.opensAt))
                        put("closesAt", formatScheduleTime(hours.closesAt))
                    },
            )
        }
    }
}
