package com.hookah.platform.backend.test

import java.sql.Connection
import java.time.LocalTime
import java.time.ZoneId

// Non-schedule suites use both fixed service dates and expiry examples around the current time.
// Keep the last hour before the daily boundary away from the rolling examples (now +/- 2h).
internal fun seedBookingCalendar(
    connection: Connection,
    venueId: Long,
    boundary: LocalTime = LocalTime.MIDNIGHT,
) {
    connection.prepareStatement(
        "INSERT INTO venue_booking_hours (venue_id, weekday, opens_at, closes_at, is_closed) " +
            "VALUES (?, ?, ?, ?, FALSE)",
    ).use { statement ->
        for (day in 1..7) {
            statement.setLong(1, venueId)
            statement.setInt(2, day)
            statement.setObject(3, boundary)
            statement.setObject(4, boundary)
            statement.addBatch()
        }
        statement.executeBatch()
    }
}

internal fun rollingBookingBoundary(): LocalTime =
    LocalTime.now(ZoneId.of("Europe/Moscow")).plusHours(12).withMinute(0).withSecond(0).withNano(0)
