package com.hookah.platform.backend.location

import com.hookah.platform.backend.api.VenueTimezoneChangeConflictException
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import java.sql.Connection

internal data class StoredVenueLocation(
    val countryCode: String?,
    val city: String?,
    val region: String?,
    val status: String,
    val timezone: String?,
) {
    val cityAndRegion: String?
        get() = city?.let { listOfNotNull(it, region).joinToString(", ") }
}

// Shares the venue row lock with seating, table sessions and publication. Read the zone
// in a second statement so PostgreSQL sees settings committed by the prior lock holder.
internal fun Connection.lockVenueLocation(venueId: Long): StoredVenueLocation? {
    val lock = if (metaData.databaseProductName == "PostgreSQL") "FOR NO KEY UPDATE" else "FOR UPDATE"
    prepareStatement("SELECT id FROM venues WHERE id = ? AND status <> 'DELETED' $lock").use { statement ->
        statement.setLong(1, venueId)
        statement.executeQuery().use { if (!it.next()) return null }
    }
    return prepareStatement(
        """
        SELECT v.country_code, v.city, v.location_region, v.status, s.timezone
        FROM venues v LEFT JOIN venue_settings s ON s.venue_id = v.id
        WHERE v.id = ?
        """.trimIndent(),
    ).use { statement ->
        statement.setLong(1, venueId)
        statement.executeQuery().use { row ->
            if (!row.next()) return null
            StoredVenueLocation(
                row.getString("country_code"),
                row.getString("city"),
                row.getString("location_region"),
                row.getString("status"),
                row.getString("timezone"),
            )
        }
    }
}

internal fun Connection.applyVenueLocalityTimezone(
    venueId: Long,
    before: StoredVenueLocation,
    locality: VenueLocality,
) {
    if (before.timezone == locality.zoneId.id) return
    val currentZone = before.timezone?.takeIf(String::isNotBlank) ?: VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE
    // Published venues can have in-flight writes based on the previously advertised zone.
    // Existing venue-local dates and historical reports also depend on that zone.
    if (currentZone != locality.zoneId.id && (before.status != "DRAFT" || hasTimezoneDependentRecords(venueId))) {
        throw VenueTimezoneChangeConflictException()
    }
    writeVenueTimezone(venueId, locality)
}

private fun Connection.hasTimezoneDependentRecords(venueId: Long): Boolean {
    val tables =
        listOf(
            "bookings",
            "table_seatings",
            "table_sessions",
            "staff_shifts",
            "venue_promotions",
            "promotion_rules",
            "venue_accounting_shifts",
            "orders",
            "visits",
            "venue_booking_hours_overrides",
            "staff_profiles",
        )
    val conditions = tables.joinToString(" OR ") { "EXISTS (SELECT 1 FROM $it WHERE venue_id = ?)" }
    return prepareStatement("SELECT $conditions").use { statement ->
        tables.indices.forEach { statement.setLong(it + 1, venueId) }
        statement.executeQuery().use { it.next() && it.getBoolean(1) }
    }
}

internal fun Connection.initializeVenueLocality(
    venueId: Long,
    locality: VenueLocality,
) {
    prepareStatement("UPDATE venues SET country_code = ?, location_region = ? WHERE id = ?").use { statement ->
        statement.setString(1, locality.countryCode)
        statement.setString(2, locality.region)
        statement.setLong(3, venueId)
        statement.executeUpdate()
    }
    writeVenueTimezone(venueId, locality)
}

private fun Connection.writeVenueTimezone(
    venueId: Long,
    locality: VenueLocality,
) {
    val updated =
        prepareStatement(
            """
            UPDATE venue_settings
            SET timezone = ?, updated_at = GREATEST(CURRENT_TIMESTAMP, updated_at + INTERVAL '0.001' SECOND)
            WHERE venue_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, locality.zoneId.id)
            statement.setLong(2, venueId)
            statement.executeUpdate()
        }
    if (updated == 0) {
        prepareStatement("INSERT INTO venue_settings (venue_id, timezone) VALUES (?, ?)").use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, locality.zoneId.id)
            statement.executeUpdate()
        }
    }
}
