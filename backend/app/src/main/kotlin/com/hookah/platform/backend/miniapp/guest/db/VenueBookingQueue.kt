package com.hookah.platform.backend.miniapp.guest.db

import java.time.Instant

internal enum class VenueBookingSection(val statuses: Set<BookingStatus>) {
    REQUESTS(setOf(BookingStatus.PENDING, BookingStatus.CHANGED)),
    EXPECTED(setOf(BookingStatus.CONFIRMED)),
    HISTORY(setOf(BookingStatus.SEATED, BookingStatus.CANCELED, BookingStatus.NO_SHOW, BookingStatus.EXPIRED)),
}

internal data class VenueBookingCursor(val priority: Int, val time: Instant, val id: Long)

internal data class VenueBookingQueue(
    val section: VenueBookingSection,
    val outcome: BookingStatus?,
    val from: Instant?,
    val until: Instant?,
    val unreadBy: Long?,
    val asOf: Instant,
    val holdMinutes: Int,
    val limit: Int,
    val after: VenueBookingCursor?,
)

internal data class VenueBookingQueueRow(val booking: BookingRecord, val cursor: VenueBookingCursor)

internal data class VenueBookingPage(val rows: List<VenueBookingQueueRow>, val pendingCount: Long?)
