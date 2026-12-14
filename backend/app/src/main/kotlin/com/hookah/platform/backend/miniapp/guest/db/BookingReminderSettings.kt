package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.sql.SQLException
import java.time.LocalTime
import java.util.UUID
import javax.sql.DataSource

internal val REMINDER_QUIET_WINDOW_START: LocalTime = LocalTime.of(10, 0)
internal val REMINDER_QUIET_WINDOW_END: LocalTime = LocalTime.of(22, 0)

internal data class ReminderPreference(val enabled: Boolean, val revision: String)

private const val FEATURE = "bookingRemindersM7c"
private const val ENABLED = "features -> '$FEATURE' -> 'enabled' = 'true'::jsonb"

// Keep the venue fence before booking and reminder locks. Opt-out waits for any in-flight transport.
internal fun Connection.lockEnabledReminderRevision(bookingId: Long): String? {
    if (metaData.databaseProductName != "PostgreSQL") return null
    return rows(
        """
        SELECT COALESCE(features -> '$FEATURE' ->> 'revision', '0')
        FROM venues WHERE id = (SELECT venue_id FROM bookings WHERE id = ?)
          AND status <> 'DELETED' AND $ENABLED FOR KEY SHARE
        """.trimIndent(),
        bookingId,
    ) { it.getString(1) }.singleOrNull()
}

internal fun Connection.lockReminderPermission(bookingId: Long): Boolean =
    lockEnabledReminderRevision(bookingId) != null

internal class BookingReminderSettings(private val dataSource: DataSource?) {
    suspend fun access(
        venueId: Long,
        actor: Long,
        change: ReminderPreference? = null,
    ): ReminderPreference? = withAccess(venueId, actor, change) { _, preference -> preference }

    // Read the response under the same venue and membership locks, including on a no-op PUT.
    suspend fun <T> withAccess(
        venueId: Long,
        actor: Long,
        change: ReminderPreference?,
        read: (Connection, ReminderPreference) -> T,
    ): T? =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            try {
                ds.connection.use { c ->
                    // H2 fixtures have no venues.features. They may exercise planning but cannot opt in or send.
                    if (c.metaData.databaseProductName != "PostgreSQL") throw DatabaseUnavailableException()
                    c.autoCommit = false
                    try {
                        val lock = if (change == null) "FOR SHARE" else "FOR UPDATE"
                        val previous =
                            c.rows(
                                """
                                SELECT $ENABLED, features -> '$FEATURE' ->> 'revision', jsonb_typeof(features)
                                FROM venues WHERE id = ? AND status <> 'DELETED' $lock
                                """.trimIndent(),
                                venueId,
                            ) {
                                if (it.getString(3) != "object") throw DatabaseUnavailableException()
                                ReminderPreference(it.getBoolean(1), it.getString(2) ?: "0")
                            }.singleOrNull() ?: throw ForbiddenException()
                        val role =
                            c.rows(
                                "SELECT role FROM venue_members WHERE venue_id = ? AND user_id = ? FOR SHARE",
                                venueId,
                                actor,
                            ) { VenueRoleMapping.fromDb(it.getString(1)) }.singleOrNull()
                        if (role != VenueRole.OWNER && !(role == VenueRole.MANAGER && change == null)) {
                            throw ForbiddenException()
                        }
                        if (change == null || change.enabled == previous.enabled) return@withContext read(c, previous)
                        if (change.revision != previous.revision) return@withContext null
                        val saved = ReminderPreference(change.enabled, UUID.randomUUID().toString())
                        c.write(
                            """
                            UPDATE venues SET features = jsonb_set(features, '{$FEATURE}',
                                jsonb_build_object('enabled', ?::boolean, 'revision', ?::text)),
                                updated_at = CURRENT_TIMESTAMP WHERE id = ?
                            """.trimIndent(),
                            saved.enabled,
                            saved.revision,
                            venueId,
                        )
                        // Never resurrect old plans on first opt-in or re-enable. Keep terminal evidence intact.
                        c.write(
                            """
                            UPDATE booking_reminders br SET status = 'CANCELED', updated_at = CURRENT_TIMESTAMP
                            WHERE policy_version = 'M7C' AND status IN ('PENDING', 'QUEUED')
                              AND booking_id IN (SELECT id FROM bookings WHERE venue_id = ?)
                              AND NOT EXISTS (SELECT 1 FROM telegram_outbox o
                                  WHERE o.dedupe_key = CONCAT('$BOOKING_REMINDER_OUTBOX_PREFIX', br.id)
                                    AND o.status IN ('SENT', 'FAILED'))
                            """.trimIndent(),
                            venueId,
                        )
                        AuditLogRepository(ds).appendJson(
                            c,
                            actor,
                            "BOOKING_REMINDERS_CHANGED",
                            "VENUE",
                            venueId,
                            buildJsonObject {
                                put("venueId", venueId)
                                put("enabled", saved.enabled)
                            },
                        )
                        val result = read(c, saved)
                        c.commit()
                        result
                    } finally {
                        c.rollback()
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
}
