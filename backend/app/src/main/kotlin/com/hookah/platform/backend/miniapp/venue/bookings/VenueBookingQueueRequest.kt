package com.hookah.platform.backend.miniapp.venue.bookings

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.VenueBookingCursor
import com.hookah.platform.backend.miniapp.guest.db.VenueBookingQueue
import com.hookah.platform.backend.miniapp.guest.db.VenueBookingSection
import io.ktor.http.Parameters
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeParseException
import java.util.Base64

internal class VenueBookingQueueRequest(
    private val venueId: Long,
    private val userId: Long,
    private val zone: ZoneId,
    private val params: Parameters,
    canManage: Boolean,
) {
    private val options = setOf("section", "date", "outcome", "unread", "cursor")
    private val section =
        when (params["section"]) {
            "requests" -> VenueBookingSection.REQUESTS
            "expected" -> VenueBookingSection.EXPECTED
            "history" -> VenueBookingSection.HISTORY
            else -> invalidQueue()
        }
    private val outcome =
        params["outcome"]?.let { value ->
            BookingStatus.fromDb(value)?.takeIf { section == VenueBookingSection.HISTORY && it in section.statuses }
                ?: invalidQueue()
        }
    private val date =
        params["date"]?.let {
            try {
                LocalDate.parse(it).takeIf { date -> date.year in 1900..9998 } ?: invalidQueue()
            } catch (_: DateTimeParseException) {
                invalidQueue()
            }
        }
    private val unread = params["unread"]?.let { if (it == "1") true else invalidQueue() } ?: false
    private val scope = "$venueId:$userId:$zone:$section:$outcome:$date:$unread"

    init {
        val repeatedOption = options.any { params.getAll(it).orEmpty().size > 1 }
        if (params["view"] != null || params["bookingId"] != null || repeatedOption) {
            invalidQueue()
        }
        if (!canManage && (section == VenueBookingSection.HISTORY || unread)) throw ForbiddenException()
    }

    private val continuation = params["cursor"]?.let(::parseCursor)
    private val now = Instant.now()
    val asOf: Instant = continuation?.first ?: now
    val today: LocalDate = now.atZone(zone).toLocalDate()

    fun query(holdMinutes: Int) =
        VenueBookingQueue(
            section = section,
            outcome = outcome,
            from = date?.atStartOfDay(zone)?.toInstant(),
            until = date?.plusDays(1)?.atStartOfDay(zone)?.toInstant(),
            unreadBy = userId.takeIf { unread },
            asOf = asOf,
            holdMinutes = holdMinutes,
            limit = PAGE_SIZE,
            after = continuation?.second,
        )

    fun encode(cursor: VenueBookingCursor): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(
            "$scope|$asOf|${cursor.priority}|${cursor.time}|${cursor.id}".encodeToByteArray(),
        )

    private fun parseCursor(value: String): Pair<Instant, VenueBookingCursor> {
        if (value.length > 512) invalidQueue()
        try {
            val fields = String(Base64.getUrlDecoder().decode(value), Charsets.UTF_8).split('|')
            if (fields.size != 5 || fields[0] != scope) invalidQueue()
            val asOf = Instant.parse(fields[1]).takeIf { it in MIN_TIME..MAX_TIME } ?: invalidQueue()
            val priority = fields[2].toIntOrNull()?.takeIf { it in 0..1 } ?: invalidQueue()
            val time = Instant.parse(fields[3]).takeIf { it in MIN_TIME..MAX_TIME } ?: invalidQueue()
            val id = fields[4].toLongOrNull()?.takeIf { it > 0 } ?: invalidQueue()
            return asOf to VenueBookingCursor(priority, time, id)
        } catch (_: IllegalArgumentException) {
            invalidQueue()
        } catch (_: DateTimeParseException) {
            invalidQueue()
        }
    }

    companion object {
        const val PAGE_SIZE = 24
        private val MIN_TIME = Instant.parse("1900-01-01T00:00:00Z")
        private val MAX_TIME = Instant.parse("9999-01-01T00:00:00Z")

        fun invalidQueue(): Nothing = throw InvalidInputException("Invalid booking queue filters or cursor")
    }
}
