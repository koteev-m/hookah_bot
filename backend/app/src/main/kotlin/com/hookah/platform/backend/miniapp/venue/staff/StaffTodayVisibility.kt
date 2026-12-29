package com.hookah.platform.backend.miniapp.venue.staff

import com.hookah.platform.backend.api.StaffShiftStaleException
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import java.sql.Connection
import java.time.Instant
import java.time.LocalDate
import java.time.temporal.ChronoUnit

// The legacy Today response is a projection of the decision, never a schedule row.
internal const val TODAY_COLUMNS = """
    ss.id AS shift_id, ss.venue_id AS shift_venue_id, ss.staff_profile_id,
    ss.visibility_date AS shift_date, CAST(NULL AS TIME) AS starts_at, CAST(NULL AS TIME) AS ends_at,
    CASE WHEN ss.is_visible THEN 'active' ELSE 'canceled' END AS shift_status,
    ss.is_visible AS shift_is_guest_visible, ss.is_visible AS manually_marked_active,
    ss.updated_by_user_id AS shift_created_by_user_id, ss.updated_by_user_id AS shift_updated_by_user_id,
    ss.created_at AS shift_created_at, ss.updated_at AS shift_updated_at
"""

internal fun Connection.saveTodayVisibility(
    venue: Long,
    profile: Long,
    day: LocalDate,
    visible: Boolean,
    actor: Long,
    now: Instant,
    checkVersion: Boolean,
    expected: Instant?,
): Boolean {
    // Caller holds the venue and profile locks, including when there is no decision yet.
    val previous =
        rows(
            "SELECT is_visible, updated_at FROM staff_today_visibility " +
                "WHERE venue_id=? AND staff_profile_id=? AND visibility_date=? FOR UPDATE",
            venue,
            profile,
            day,
        ) { it.getBoolean(1) to it.getTimestamp(2).toInstant() }.singleOrNull()
    if (previous?.first == visible) return false
    if (checkVersion && previous?.second != expected) throw StaffShiftStaleException()
    if (previous == null) {
        val at = now.truncatedTo(ChronoUnit.MILLIS)
        write(
            "INSERT INTO staff_today_visibility " +
                "(venue_id,staff_profile_id,visibility_date,is_visible,updated_by_user_id,created_at,updated_at) " +
                "VALUES (?,?,?,?,?,?,?)",
            venue,
            profile,
            day,
            visible,
            actor,
            at,
            at,
        )
    } else {
        write(
            "UPDATE staff_today_visibility SET is_visible=?, updated_by_user_id=?, updated_at=? " +
                "WHERE venue_id=? AND staff_profile_id=? AND visibility_date=?",
            visible,
            actor,
            nextStaffShiftUpdatedAt(now, previous.second),
            venue,
            profile,
            day,
        )
    }
    return true
}

internal fun clearTodayVisibility(
    c: Connection,
    venue: Long,
    profile: Long,
    actor: Long,
    day: LocalDate,
) {
    c.write(
        "UPDATE staff_today_visibility SET is_visible=FALSE, updated_by_user_id=?, updated_at=CURRENT_TIMESTAMP " +
            "WHERE venue_id=? AND staff_profile_id=? AND visibility_date>=? AND is_visible",
        actor,
        venue,
        profile,
        day,
    )
}
