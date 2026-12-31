package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.booking.defaultBookingDisplayZoneId
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.seating.SeatingRepository
import com.hookah.platform.backend.miniapp.venue.seating.ServiceWindow
import com.hookah.platform.backend.miniapp.venue.seating.authorizeSeating
import com.hookah.platform.backend.miniapp.venue.seating.conflict
import com.hookah.platform.backend.miniapp.venue.seating.hasAgreedOpenPeriod
import com.hookah.platform.backend.miniapp.venue.seating.localInstant
import com.hookah.platform.backend.miniapp.venue.seating.lockSeatingRules
import com.hookah.platform.backend.miniapp.venue.seating.readSeatingRules
import com.hookah.platform.backend.miniapp.venue.seating.requireGuestStart
import com.hookah.platform.backend.miniapp.venue.seating.reservationInterval
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.savedBookingInterval
import com.hookah.platform.backend.miniapp.venue.seating.seatingJson
import com.hookah.platform.backend.miniapp.venue.seating.seatingOperation
import com.hookah.platform.backend.miniapp.venue.seating.seatingZone
import com.hookah.platform.backend.telegram.TelegramOutboundClaimScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.Locale
import javax.sql.DataSource
import java.sql.Date as SqlDate

enum class BookingStatus {
    PENDING,
    CONFIRMED,
    CHANGED,
    CANCELED,
    EXPIRED,
    NO_SHOW,
    SEATED,

    ;

    fun toApi(): String = name.lowercase(Locale.ROOT)

    companion object {
        fun fromDb(value: String): BookingStatus? = entries.firstOrNull { it.name == value }
    }
}

data class BookingRecord(
    val id: Long,
    val venueId: Long,
    val userId: Long?,
    val scheduledAt: Instant,
    val partySize: Int?,
    val comment: String?,
    val status: BookingStatus,
    val displayNumber: Int? = null,
    val displayDate: LocalDate? = null,
    val cancelReasonText: String? = null,
    val canceledByRole: String? = null,
    val canceledByUserId: Long? = null,
    val arrivalDeadlineAt: Instant? = null,
    val seatedAt: Instant? = null,
    val noShowAt: Instant? = null,
    val expiredAt: Instant? = null,
    val lastGuestConfirmationAt: Instant? = null,
    val venueConfirmedAt: Instant? = null,
    val lastRescheduledAt: Instant? = null,
    val guestDisplayName: String? = null,
    val tableNumber: Int? = null,
    val tableId: Long? = null,
    val agreedEndAt: Instant? = null,
    val source: String = "GUEST",
    // Only a venue mutation can carry this opt-in across the commit boundary.
    internal val reminderRevision: String? = null,
    internal val creationReplayed: Boolean = false,
    internal val creationVenueName: String? = null,
    internal val creationZone: ZoneId? = null,
    val openPeriodAgreed: Boolean = false,
)

data class UserBookingSummaryRecord(
    val id: Long,
    val venueId: Long,
    val venueName: String,
    val scheduledAt: Instant,
    val partySize: Int?,
    val comment: String? = null,
    val status: BookingStatus,
    val displayNumber: Int? = null,
    val displayDate: LocalDate? = null,
    val arrivalDeadlineAt: Instant? = null,
    val lastGuestConfirmationAt: Instant? = null,
    val venueConfirmedAt: Instant? = null,
    val lastRescheduledAt: Instant? = null,
    val guestDisplayName: String? = null,
    val tableId: Long? = null,
    val tableNumber: Int? = null,
    val agreedEndAt: Instant? = null,
    val source: String = "GUEST",
    val openPeriodAgreed: Boolean = false,
    val canceledByRole: String? = null,
)

data class ExpireBookingsResult(
    val expiredCount: Int,
)

enum class BookingReminderKind {
    DAY_OF_VISIT,
    PRE_VISIT,
}

enum class BookingReminderStatus {
    PENDING,
    QUEUED,
    SENT,
    CANCELED,
    SKIPPED,
    FAILED,
}

internal const val BOOKING_REMINDER_OUTBOX_PREFIX = "booking-reminder:"

internal fun reminderMatchesAnchor(
    key: String,
    anchor: Instant?,
): Boolean {
    val parts = key.split(':')
    return anchor != null && parts.getOrNull(5)?.toLongOrNull() == anchor.epochSecond &&
        (parts.size == 6 || parts.getOrNull(6)?.toIntOrNull() == anchor.nano)
}

data class BookingReminderHistory(
    val status: String,
    val scheduledFor: Instant,
    val processedAt: Instant?,
    val current: Boolean,
    val bookingTime: Instant,
    val displayNumber: Int?,
)

enum class GuestAttendanceConfirmationStatus {
    APPLIED,
    ALREADY_CONFIRMED,
    STALE,
    NOT_ELIGIBLE,
    TERMINAL,
    NOT_FOUND,
}

data class GuestAttendanceConfirmationResult(
    val status: GuestAttendanceConfirmationStatus,
    val booking: BookingRecord? = null,
    val scheduleVersionEpochSeconds: Long? = booking?.attendanceScheduleVersionEpochSeconds(),
)

fun BookingRecord.attendanceScheduleVersionEpochSeconds(): Long =
    (lastRescheduledAt ?: venueConfirmedAt ?: scheduledAt).epochSecond

fun UserBookingSummaryRecord.attendanceScheduleVersionEpochSeconds(): Long =
    (lastRescheduledAt ?: venueConfirmedAt ?: scheduledAt).epochSecond

data class BookingReminderScheduleResult(
    val pendingCount: Int,
    val skippedCount: Int,
    val canceledCount: Int,
)

internal fun ResultSet.reminderDeadline(visit: Instant): Instant {
    getTimestamp("arrival_deadline_at")?.let { return it.toInstant() }
    val hold = getInt("hold_minutes").takeUnless { wasNull() } ?: GuestBookingRepository.DEFAULT_HOLD_MINUTES
    return visit.plus(Duration.ofMinutes(hold.toLong()))
}

data class BookingReminderDelivery(
    val reminderId: Long,
    val bookingId: Long,
    val kind: BookingReminderKind,
    val scheduledFor: Instant,
    val attempts: Int,
    val venueId: Long,
    val venueName: String,
    val userId: Long,
    val scheduledAt: Instant,
    val partySize: Int?,
    val displayNumber: Int?,
    val displayDate: LocalDate?,
    val arrivalDeadlineAt: Instant?,
)

// Keep the original public facts even if staff later move or cancel the booking.
// A matching request supplies its own comment. Do not duplicate it in the operation log.
@Serializable
private data class BookingReceipt(
    val id: Long,
    val start: String,
    val zone: String,
    val number: Int?,
    val date: String,
    val deadline: String,
    val end: String?,
    val venueName: String?,
    val bot: Boolean,
)

class GuestBookingRepository(
    private val dataSource: DataSource?,
    private val visitRepository: VisitRepository? = null,
    private val checkpoint: (String, java.sql.Connection) -> Unit = { _, _ -> },
) {
    internal val reminderSettings = BookingReminderSettings(dataSource)

    internal data class ReminderSettingsSnapshot(
        val preference: ReminderPreference,
        val zone: ZoneId,
        val recent: List<Pair<Long, BookingReminderHistory>>,
    )

    internal suspend fun reminderSettingsSnapshot(
        venueId: Long,
        actor: Long,
        change: ReminderPreference?,
    ): ReminderSettingsSnapshot? =
        reminderSettings.withAccess(venueId, actor, change) { connection, preference ->
            ReminderSettingsSnapshot(
                preference,
                seatingZone(connection, venueId),
                reminderEvents(connection, venueId, null),
            )
        }

    suspend fun listReminderHistory(
        venueId: Long,
        bookingIds: List<Long>,
    ): Map<Long, List<BookingReminderHistory>> {
        if (bookingIds.isEmpty()) return emptyMap()
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { reminderEvents(it, venueId, bookingIds) }.groupBy({ it.first }, { it.second })
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private fun reminderEvents(
        connection: java.sql.Connection,
        venueId: Long,
        bookingIds: List<Long>?,
    ): List<Pair<Long, BookingReminderHistory>> {
        val filter = bookingIds?.let { ids -> "AND br.booking_id IN (${ids.joinToString(",") { "?" }})" }
        val limit = if (bookingIds == null) "LIMIT 5" else ""
        return connection.prepareStatement(
            """
            SELECT br.booking_id, b.scheduled_at, b.display_number,
                   br.dedupe_key, br.scheduled_for, br.sent_at, br.updated_at,
                   br.status AS reminder_status, o.status AS outbox_status, o.processed_at,
                   o.last_error AS outbox_error,
                   COALESCE(b.last_rescheduled_at, b.venue_confirmed_at) AS anchor_at
            FROM booking_reminders br
            JOIN bookings b ON b.id = br.booking_id
            LEFT JOIN telegram_outbox o ON o.dedupe_key = CONCAT('$BOOKING_REMINDER_OUTBOX_PREFIX', br.id)
            WHERE b.venue_id = ? AND br.policy_version = '$REMINDER_POLICY_M7C'
              ${filter.orEmpty()}
            ORDER BY br.id DESC $limit
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            bookingIds?.forEachIndexed { index, bookingId -> statement.setLong(index + 2, bookingId) }
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        val status = rs.getString("reminder_status")
                        val outbox = rs.getString("outbox_status")
                        val error = rs.getString("outbox_error")
                        val started = rs.getTimestamp("processed_at")
                        val pendingOutbox = outbox == "NEW" || outbox == "SENDING"
                        val state =
                            when {
                                status == "SENT" || outbox == "SENT" -> "ACCEPTED"
                                error == "BOOKING_REMINDER_STALE" -> "CANCELED"
                                error == "BOOKING_REMINDER_QUIET_HOURS" -> "SKIPPED"
                                error == "BOOKING_REMINDER_DELIVERY_UNKNOWN" -> "UNKNOWN"
                                pendingOutbox && started != null -> "UNKNOWN"
                                status == "CANCELED" -> "CANCELED"
                                outbox == "FAILED" -> "DELIVERY_FAILED"
                                outbox == "NEW" && error != null -> "RETRYING"
                                pendingOutbox -> "QUEUED"
                                status == "QUEUED" -> "UNKNOWN"
                                status == "FAILED" -> "ENQUEUE_FAILED"
                                else -> status
                            }
                        val processed =
                            rs.getTimestamp("sent_at") ?: started
                                ?: rs.getTimestamp("updated_at").takeIf { state != "PENDING" }
                        add(
                            rs.getLong("booking_id") to
                                BookingReminderHistory(
                                    status = state,
                                    scheduledFor = rs.getTimestamp("scheduled_for").toInstant(),
                                    processedAt = processed?.toInstant(),
                                    bookingTime = rs.getTimestamp("scheduled_at").toInstant(),
                                    displayNumber = rs.getInt("display_number").takeUnless { rs.wasNull() },
                                    current =
                                        reminderMatchesAnchor(
                                            rs.getString("dedupe_key"),
                                            rs.getTimestamp("anchor_at")?.toInstant(),
                                        ) && status != "CANCELED" && state != "CANCELED",
                                ),
                        )
                    }
                }
            }
        }
    }

    suspend fun getHoldMinutes(
        venueId: Long,
        initialize: Boolean = true,
    ): Int {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    if (initialize) {
                        getOrCreateHoldMinutes(connection, venueId)
                    } else {
                        findHoldMinutes(connection, venueId)?.takeIf(::isValidHoldMinutes) ?: DEFAULT_HOLD_MINUTES
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun guestTableChoiceEnabled(venueId: Long): Boolean =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            ds.connection.use { c -> readSeatingRules(c, venueId).let { it.usePlan && it.guestTableChoice } }
        }

    suspend fun findVenueName(venueId: Long): String? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    findVenueName(connection, venueId)
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    internal fun findVenueName(
        connection: java.sql.Connection,
        venueId: Long,
    ): String? =
        connection.prepareStatement(
            """
            SELECT name
            FROM venues
            WHERE id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.executeQuery().use { rs ->
                if (rs.next()) rs.getString("name") else null
            }
        }

    suspend fun updateHoldMinutes(
        venueId: Long,
        minutes: Int,
    ): Int {
        require(isValidHoldMinutes(minutes)) { "hold minutes must be between $MIN_HOLD_MINUTES and $MAX_HOLD_MINUTES" }
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        UPDATE venue_booking_settings
                        SET hold_minutes = ?,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE venue_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setInt(1, minutes)
                        statement.setLong(2, venueId)
                        val updated = statement.executeUpdate()
                        if (updated == 0) {
                            connection.prepareStatement(
                                """
                                INSERT INTO venue_booking_settings (venue_id, hold_minutes)
                                VALUES (?, ?)
                                """.trimIndent(),
                            ).use { insert ->
                                insert.setLong(1, venueId)
                                insert.setInt(2, minutes)
                                insert.executeUpdate()
                            }
                        }
                    }
                    minutes
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun create(
        venueId: Long,
        userId: Long,
        scheduledAt: Instant?,
        partySize: Int?,
        comment: String?,
        venueZoneId: ZoneId = defaultBookingDisplayZoneId(),
        serviceDate: LocalDate? = null,
        requestId: String? = null,
        localStart: String? = null,
        botSlot: Boolean = false,
    ): BookingRecord {
        require((scheduledAt == null) != (localStart == null))
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                bookingTransaction(ds, venueId) { connection ->
                    fun insert(): BookingRecord {
                        val seatingRules = readSeatingRules(connection, venueId)
                        val zone = seatingZone(connection, venueId)
                        if (zone != venueZoneId) {
                            conflict("Часовой пояс заведения изменился. Обновите экран и выберите время снова.")
                        }
                        val start = scheduledAt ?: localInstant(localStart, zone)
                        val window = requireGuestStart(connection, venueId, start, zone, serviceDate, botSlot)
                        val interval =
                            reservationInterval(connection, venueId, start, seatingRules, checkedWindow = window)
                        val displayDate = window.date
                        val displayNumber = nextDisplayNumber(connection, venueId, displayDate)
                        val holdMinutes = getOrCreateHoldMinutes(connection, venueId)
                        val arrivalDeadlineAt = bookingDeadline(start, holdMinutes)
                        val bookingId =
                            connection.prepareStatement(
                                """
                                INSERT INTO bookings (
                                    venue_id,
                                    user_id,
                                    scheduled_at,
                                    party_size,
                                    comment,
                                    status,
                                    display_date,
                                    display_number,
                                    arrival_deadline_at,
                                    agreed_end_at,
                                    duration_minutes,
                                    buffer_minutes,
                                    open_period_agreed
                                )
                                VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?)
                                """.trimIndent(),
                                Statement.RETURN_GENERATED_KEYS,
                            ).use { statement ->
                                statement.setLong(1, venueId)
                                statement.setLong(2, userId)
                                statement.setTimestamp(3, Timestamp.from(start))
                                if (partySize == null) {
                                    statement.setNull(4, java.sql.Types.INTEGER)
                                } else {
                                    statement.setInt(4, partySize)
                                }
                                statement.setString(5, comment)
                                statement.setDate(6, SqlDate.valueOf(displayDate))
                                statement.setInt(7, displayNumber)
                                statement.setTimestamp(8, Timestamp.from(arrivalDeadlineAt))
                                setNullableTimestamp(statement, 9, interval.end)
                                statement.setObject(10, interval.duration)
                                statement.setInt(11, interval.buffer)
                                statement.setBoolean(12, interval.openPeriodAgreed)
                                statement.executeUpdate()
                                statement.generatedKeys.use { keys ->
                                    if (keys.next()) keys.getLong(1) else throw DatabaseUnavailableException()
                                }
                            }
                        return loadById(connection, bookingId) ?: throw DatabaseUnavailableException()
                    }

                    if (requestId == null) return@bookingTransaction insert()
                    val payload =
                        seatingJson.encodeToString(
                            listOf(
                                "ordinary-booking-v1",
                                botSlot.toString(),
                                scheduledAt?.toString(),
                                localStart,
                                serviceDate?.toString(),
                                partySize?.toString(),
                                comment,
                            ),
                        )
                    val operation =
                        seatingOperation(connection, venueId, userId, requestId, payload) {
                            val created = insert()
                            AuditLogRepository(ds).appendJson(
                                connection,
                                userId,
                                "BOOKING_CREATED",
                                "BOOKING",
                                created.id,
                                buildJsonObject { put("venueId", venueId) },
                            )
                            BookingReceipt(
                                created.id,
                                created.scheduledAt.toString(),
                                venueZoneId.id,
                                created.displayNumber,
                                checkNotNull(created.displayDate).toString(),
                                checkNotNull(created.arrivalDeadlineAt).toString(),
                                created.agreedEndAt?.toString(),
                                findVenueName(connection, venueId),
                                bot = botSlot,
                            )
                        }
                    val saved = operation.result
                    BookingRecord(
                        id = saved.id,
                        venueId = venueId,
                        userId = userId,
                        scheduledAt = Instant.parse(saved.start),
                        partySize = partySize,
                        comment = comment,
                        status = BookingStatus.PENDING,
                        displayNumber = saved.number,
                        displayDate = LocalDate.parse(saved.date),
                        arrivalDeadlineAt = Instant.parse(saved.deadline),
                        agreedEndAt = saved.end?.let(Instant::parse),
                        // A keyed v1 receipt is written only after reservationInterval agreed the period.
                        // Legacy rows without a receipt use the explicit database flag instead.
                        openPeriodAgreed = saved.end == null,
                        creationReplayed = operation.replayed,
                        creationVenueName = saved.venueName,
                        creationZone = ZoneId.of(saved.zone),
                    )
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    // A delivered Telegram button may outlive its in-memory draft. It can only read its own receipt.
    internal suspend fun botBookingNumber(
        venueId: Long,
        userId: Long,
        requestId: String,
    ): Int? =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            try {
                ds.connection.use { c ->
                    val receipt =
                        c.rows(
                            "SELECT result_json FROM seating_operations WHERE venue_id = ? AND actor_user_id = ? " +
                                "AND request_id = ?",
                            venueId,
                            userId,
                            requestId,
                        ) { it.getString(1) }.singleOrNull() ?: return@use null
                    val fields = seatingJson.parseToJsonElement(receipt).jsonObject
                    if (fields["bot"]?.jsonPrimitive?.booleanOrNull == true) {
                        seatingJson.decodeFromString<BookingReceipt>(receipt).number
                    } else {
                        null
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }

    suspend fun updateByGuest(
        bookingId: Long,
        venueId: Long,
        userId: Long,
        scheduledAt: Instant,
        partySize: Int?,
        comment: String?,
        venueZoneId: ZoneId = defaultBookingDisplayZoneId(),
        serviceDate: LocalDate? = null,
        expectedReminderId: Long? = null,
        botSlot: Boolean = false,
    ): BookingRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                bookingTransaction(ds, venueId) { connection ->
                    connection.rows(
                        "SELECT id FROM bookings WHERE id = ? AND venue_id = ? FOR UPDATE",
                        bookingId,
                        venueId,
                    ) {
                        it.getLong(1)
                    }
                    val current = loadById(connection, bookingId) ?: return@bookingTransaction null
                    if (current.venueId != venueId || current.userId != userId || current.status !in ACTIVE_STATUSES) {
                        return@bookingTransaction null
                    }
                    if (expectedReminderId != null &&
                        findM7cReminderAnchorEpochSecond(connection, expectedReminderId, bookingId, userId) == null
                    ) {
                        return@bookingTransaction null
                    }
                    val zone = seatingZone(connection, venueId)
                    if (zone != venueZoneId) {
                        conflict("Часовой пояс заведения изменился. Обновите экран и выберите время снова.")
                    }
                    val changedTime = scheduledAt != current.scheduledAt
                    val window =
                        if (changedTime) {
                            requireGuestStart(connection, venueId, scheduledAt, zone, serviceDate, botSlot)
                        } else {
                            null
                        }
                    val displayDate = window?.date ?: current.displayDate ?: bookingDisplayDate(scheduledAt, zone)
                    val guestPartySize = partySize?.takeIf { changedTime || it > (current.partySize ?: 0) }
                    val agreement =
                        validateSeatingBookingChange(
                            connection,
                            current,
                            scheduledAt,
                            partySize,
                            guestPartySize,
                            window,
                        )
                    val displayNumber =
                        if (current.displayDate == displayDate && current.displayNumber != null) {
                            current.displayNumber
                        } else {
                            nextDisplayNumber(connection, venueId, displayDate)
                        }
                    val holdMinutes = getOrCreateHoldMinutes(connection, venueId)
                    val arrivalDeadlineAt = bookingDeadline(scheduledAt, holdMinutes)
                    val updated =
                        connection.prepareStatement(
                            """
                            UPDATE bookings
                            SET scheduled_at = ?,
                                agreed_end_at = ?,
                                open_period_agreed = ?,
                                party_size = ?,
                                comment = ?,
                                status = 'PENDING',
                                display_date = ?,
                                display_number = ?,
                                arrival_deadline_at = ?,
                                last_guest_confirmation_at = NULL,
                                venue_confirmed_at = NULL,
                                last_rescheduled_at = NULL,
                                seating_revision = seating_revision + 1,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ? AND venue_id = ? AND user_id = ? AND status IN ('PENDING', 'CHANGED', 'CONFIRMED')
                            """.trimIndent(),
                        ).use { statement ->
                            statement.setTimestamp(1, Timestamp.from(scheduledAt))
                            setNullableTimestamp(statement, 2, agreement.end)
                            statement.setBoolean(3, agreement.open)
                            if (partySize == null) {
                                statement.setNull(4, java.sql.Types.INTEGER)
                            } else {
                                statement.setInt(4, partySize)
                            }
                            statement.setString(5, comment)
                            statement.setDate(6, SqlDate.valueOf(displayDate))
                            statement.setInt(7, displayNumber)
                            statement.setTimestamp(8, Timestamp.from(arrivalDeadlineAt))
                            statement.setLong(9, bookingId)
                            statement.setLong(10, venueId)
                            statement.setLong(11, userId)
                            statement.executeUpdate()
                        }
                    if (updated <= 0) {
                        return@bookingTransaction null
                    }
                    cancelPendingReminders(connection, bookingId)
                    loadById(connection, bookingId)
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun findByVenue(
        bookingId: Long,
        venueId: Long,
    ): BookingRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT b.id, b.venue_id, b.user_id, b.scheduled_at, b.party_size, b.comment, b.status,
                               b.display_number, b.display_date, b.cancel_reason_text, b.canceled_by_role, b.canceled_by_user_id,
                               b.arrival_deadline_at, b.seated_at, b.no_show_at, b.expired_at,
                               b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at,
                               COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.id = ? AND b.venue_id = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, bookingId)
                        statement.setLong(2, venueId)
                        statement.executeQuery().use { rs ->
                            if (rs.next()) mapBooking(rs) else null
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun findActiveByGuest(
        bookingId: Long,
        venueId: Long,
        userId: Long,
    ): BookingRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT b.id, b.venue_id, b.user_id, b.scheduled_at, b.party_size, b.comment, b.status,
                               b.display_number, b.display_date, b.cancel_reason_text, b.canceled_by_role, b.canceled_by_user_id,
                               b.arrival_deadline_at, b.seated_at, b.no_show_at, b.expired_at,
                               b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at,
                               COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.id = ? AND b.venue_id = ? AND b.user_id = ?
                          AND b.status IN ('PENDING', 'CONFIRMED', 'CHANGED')
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, bookingId)
                        statement.setLong(2, venueId)
                        statement.setLong(3, userId)
                        statement.executeQuery().use { rs ->
                            if (!rs.next()) {
                                null
                            } else {
                                val booking = mapBooking(rs)
                                val holdMinutes = getOrCreateHoldMinutes(connection, venueId)
                                booking.takeIf {
                                    isActiveAt(
                                        it.scheduledAt,
                                        it.arrivalDeadlineAt,
                                        holdMinutes,
                                        Instant.now(),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun cancelByGuest(
        bookingId: Long,
        venueId: Long,
        userId: Long,
        expectedReminderId: Long? = null,
    ): BookingRecord? = updateStatus(bookingId, venueId, userId, BookingStatus.CANCELED, expectedReminderId)

    suspend fun updateByVenue(
        bookingId: Long,
        venueId: Long,
        nextStatus: BookingStatus,
        scheduledAt: Instant? = null,
        cancelReasonText: String? = null,
        canceledByRole: String? = null,
        canceledByUserId: Long? = null,
        venueZoneId: ZoneId = defaultBookingDisplayZoneId(),
        serviceDate: LocalDate? = null,
        actorUserId: Long? = null,
        tableId: Long? = null,
        seatingRevision: Long? = null,
    ): BookingRecord? {
        require(tableId == null || nextStatus == BookingStatus.CONFIRMED && scheduledAt == null)
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                bookingTransaction(ds, venueId) { connection ->
                    connection.rows(
                        "SELECT id FROM bookings WHERE id = ? AND venue_id = ? FOR UPDATE",
                        bookingId,
                        venueId,
                    ) {
                        it.getLong(1)
                    }
                    val current = loadById(connection, bookingId) ?: return@bookingTransaction null
                    if (current.venueId != venueId || current.status !in ACTIVE_STATUSES) return@bookingTransaction null
                    val effectiveStatus =
                        if (current.source == "STAFF" && nextStatus == BookingStatus.CHANGED) {
                            BookingStatus.CONFIRMED
                        } else {
                            nextStatus
                        }
                    actorUserId?.let { authorizeSeating(connection, venueId, it, true) }
                    if (nextStatus == BookingStatus.CONFIRMED) {
                        if (current.status == BookingStatus.CONFIRMED) return@bookingTransaction null
                        val rules = readSeatingRules(connection, venueId)
                        if (tableId != null) {
                            if (actorUserId == null) throw com.hookah.platform.backend.api.ForbiddenException()
                            SeatingRepository(ds).validateConfirmationTable(
                                connection,
                                venueId,
                                bookingId,
                                tableId,
                                seatingRevision,
                                rules,
                            )
                        } else if (current.tableId == null && rules.guestTableChoice && rules.usePlan) {
                            conflict("Выберите стол при подтверждении в Mini App: Бронирования → Подтвердить бронь.")
                        }
                    }
                    val agreement =
                        if (effectiveStatus in ACTIVE_STATUSES && tableId == null) {
                            validateSeatingBookingChange(
                                connection,
                                current,
                                scheduledAt ?: current.scheduledAt,
                                current.partySize,
                                venueReschedule = actorUserId != null && nextStatus == BookingStatus.CHANGED,
                            )
                        } else {
                            null
                        }
                    val now = Instant.now()
                    val updated =
                        if (scheduledAt == null) {
                            val deadlineFallback =
                                if (effectiveStatus in ACTIVE_STATUSES) {
                                    val holdMinutes = getOrCreateHoldMinutes(connection, venueId)
                                    current.arrivalDeadlineAt
                                        ?: bookingDeadline(current.scheduledAt, holdMinutes)
                                } else {
                                    current.arrivalDeadlineAt
                                }
                            connection.prepareStatement(
                                """
                                UPDATE bookings
                                SET status = ?,
                                    table_id = COALESCE(?, table_id),
                                    cancel_reason_text = ?,
                                    canceled_by_role = ?,
                                    canceled_by_user_id = ?,
                                    arrival_deadline_at = ?,
                                    venue_confirmed_at = CASE
                                        WHEN ? IN ('CONFIRMED', 'CHANGED') AND venue_confirmed_at IS NULL THEN ?
                                        ELSE venue_confirmed_at
                                    END,
                                    seating_revision = seating_revision + 1,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE id = ? AND venue_id = ? AND status IN ('PENDING', 'CONFIRMED', 'CHANGED')
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setString(1, effectiveStatus.name)
                                statement.setObject(2, tableId, java.sql.Types.BIGINT)
                                statement.setString(
                                    3,
                                    if (effectiveStatus == BookingStatus.CANCELED) cancelReasonText else null,
                                )
                                statement.setString(
                                    4,
                                    if (effectiveStatus == BookingStatus.CANCELED) canceledByRole else null,
                                )
                                if (effectiveStatus == BookingStatus.CANCELED && canceledByUserId != null) {
                                    statement.setLong(5, canceledByUserId)
                                } else {
                                    statement.setNull(5, java.sql.Types.BIGINT)
                                }
                                setNullableTimestamp(statement, 6, deadlineFallback)
                                statement.setString(7, effectiveStatus.name)
                                statement.setTimestamp(8, Timestamp.from(now))
                                statement.setLong(9, bookingId)
                                statement.setLong(10, venueId)
                                statement.executeUpdate()
                            }
                        } else {
                            val displayDate = serviceDate ?: bookingDisplayDate(scheduledAt, venueZoneId)
                            val displayNumber =
                                if (current.displayDate == displayDate && current.displayNumber != null) {
                                    current.displayNumber
                                } else {
                                    nextDisplayNumber(connection, venueId, displayDate)
                                }
                            val holdMinutes = getOrCreateHoldMinutes(connection, venueId)
                            val arrivalDeadlineAt = bookingDeadline(scheduledAt, holdMinutes)
                            connection.prepareStatement(
                                """
                                UPDATE bookings
                                SET status = ?,
                                    scheduled_at = ?,
                                    agreed_end_at = ?,
                                    open_period_agreed = ?,
                                    display_date = ?,
                                    display_number = ?,
                                    arrival_deadline_at = ?,
                                    seated_at = NULL,
                                    no_show_at = NULL,
                                    expired_at = NULL,
                                    last_guest_confirmation_at = NULL,
                                    venue_confirmed_at = COALESCE(venue_confirmed_at, ?),
                                    last_rescheduled_at = ?,
                                    cancel_reason_text = NULL,
                                    canceled_by_role = NULL,
                                    canceled_by_user_id = NULL,
                                    seating_revision = seating_revision + 1,
                                    updated_at = CURRENT_TIMESTAMP
                                WHERE id = ? AND venue_id = ? AND status IN ('PENDING', 'CONFIRMED', 'CHANGED')
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setString(1, effectiveStatus.name)
                                statement.setTimestamp(2, Timestamp.from(scheduledAt))
                                setNullableTimestamp(statement, 3, agreement?.end)
                                statement.setBoolean(4, agreement?.open == true)
                                statement.setDate(5, SqlDate.valueOf(displayDate))
                                statement.setInt(6, displayNumber)
                                statement.setTimestamp(7, Timestamp.from(arrivalDeadlineAt))
                                statement.setTimestamp(8, Timestamp.from(now))
                                statement.setTimestamp(9, Timestamp.from(now))
                                statement.setLong(10, bookingId)
                                statement.setLong(11, venueId)
                                statement.executeUpdate()
                            }
                        }
                    if (updated <= 0) {
                        return@bookingTransaction null
                    }
                    val changedTime = scheduledAt != null && scheduledAt != current.scheduledAt
                    if (effectiveStatus !in ACTIVE_STATUSES || changedTime) {
                        cancelPendingReminders(connection, bookingId)
                    }
                    val saved = loadById(connection, bookingId) ?: return@bookingTransaction null
                    if (saved.userId != null && saved.status in REMINDER_ELIGIBLE_STATUSES) {
                        saved.copy(reminderRevision = connection.lockEnabledReminderRevision(bookingId))
                    } else {
                        saved
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun markSeated(
        venueId: Long,
        bookingId: Long,
        actorUserId: Long? = null,
    ): BookingRecord? {
        val booking = findByVenue(bookingId, venueId) ?: return null
        if (booking.tableId != null) {
            val actor = actorUserId ?: throw com.hookah.platform.backend.api.ForbiddenException()
            SeatingRepository(dataSource).seatBookingArrival(venueId, actor, bookingId)
            return findByVenue(bookingId, venueId)
        }
        return updateTerminalLifecycleStatus(venueId, bookingId, BookingStatus.SEATED, "seated_at", actorUserId)
    }

    suspend fun markNoShow(
        venueId: Long,
        bookingId: Long,
        actorUserId: Long? = null,
    ): BookingRecord? =
        updateTerminalLifecycleStatus(
            venueId = venueId,
            bookingId = bookingId,
            nextStatus = BookingStatus.NO_SHOW,
            timestampColumn = "no_show_at",
            actorUserId = actorUserId,
        )

    suspend fun expireOverdue(now: Instant = Instant.now()): Int = expireOverdueBookings(now = now).expiredCount

    suspend fun expireOverdueBookings(
        now: Instant = Instant.now(),
        limit: Int = DEFAULT_EXPIRY_BATCH_SIZE,
    ): ExpireBookingsResult {
        require(limit > 0) { "limit must be > 0" }
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    val initialAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        val dueIds = selectOverdueBookingIdsForExpiry(connection, now, limit)
                        val updated =
                            if (dueIds.isEmpty()) {
                                0
                            } else {
                                expireBookingIds(connection, dueIds, now)
                            }
                        connection.commit()
                        ExpireBookingsResult(expiredCount = updated)
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = initialAutoCommit }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private fun selectOverdueBookingIdsForExpiry(
        connection: java.sql.Connection,
        now: Instant,
        limit: Int,
    ): List<Long> {
        val isH2 = connection.metaData.databaseProductName.contains("H2", ignoreCase = true)
        val effectiveDeadlineExpression =
            if (isH2) {
                "COALESCE(b.arrival_deadline_at, DATEADD('MINUTE', COALESCE(vbs.hold_minutes, 30), b.scheduled_at))"
            } else {
                "COALESCE(b.arrival_deadline_at, " +
                    "b.scheduled_at + (COALESCE(vbs.hold_minutes, 30) * INTERVAL '1 minute'))"
            }
        val forUpdateClause = if (isH2) "" else "FOR UPDATE OF b SKIP LOCKED"
        return connection.prepareStatement(
            """
            SELECT b.id
            FROM bookings b
            LEFT JOIN venue_booking_settings vbs ON vbs.venue_id = b.venue_id
            WHERE b.status IN ('PENDING', 'CONFIRMED', 'CHANGED')
              AND $effectiveDeadlineExpression < ?
            ORDER BY $effectiveDeadlineExpression ASC, b.id ASC
            LIMIT ?
            $forUpdateClause
            """.trimIndent(),
        ).use { statement ->
            statement.setTimestamp(1, Timestamp.from(now))
            statement.setInt(2, limit)
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        add(rs.getLong("id"))
                    }
                }
            }
        }
    }

    private fun expireBookingIds(
        connection: java.sql.Connection,
        bookingIds: List<Long>,
        now: Instant,
    ): Int {
        val placeholders = bookingIds.joinToString(",") { "?" }
        val updated =
            connection.prepareStatement(
                """
                UPDATE bookings
                SET status = 'EXPIRED',
                    expired_at = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE status IN ('PENDING', 'CONFIRMED', 'CHANGED')
                  AND id IN ($placeholders)
                """.trimIndent(),
            ).use { statement ->
                statement.setTimestamp(1, Timestamp.from(now))
                bookingIds.forEachIndexed { index, bookingId ->
                    statement.setLong(index + 2, bookingId)
                }
                statement.executeUpdate()
            }
        if (updated > 0) {
            cancelPendingReminders(connection, bookingIds)
        }
        return updated
    }

    suspend fun scheduleRemindersForBooking(
        bookingId: Long,
        now: Instant = Instant.now(),
        venueZoneId: ZoneId = defaultBookingDisplayZoneId(),
        trigger: BookingRecord? = null,
    ): BookingReminderScheduleResult {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    val initialAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        val result = scheduleRemindersForBooking(connection, bookingId, now, venueZoneId, trigger)
                        connection.commit()
                        result
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = initialAutoCommit }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    internal fun scheduleRemindersForBooking(
        connection: java.sql.Connection,
        bookingId: Long,
        now: Instant,
        venueZoneId: ZoneId,
        trigger: BookingRecord? = null,
    ): BookingReminderScheduleResult {
        val ignored = BookingReminderScheduleResult(0, 0, 0)
        if (connection.metaData.databaseProductName != "H2") {
            val revision = connection.lockEnabledReminderRevision(bookingId) ?: return ignored
            if (trigger != null && trigger.reminderRevision != revision) return ignored
        }
        connection.rows("SELECT id FROM bookings WHERE id = ? FOR UPDATE", bookingId) { it.getLong(1) }
        val booking =
            loadById(
                connection,
                bookingId,
            ) ?: return BookingReminderScheduleResult(
                0, 0, 0,
            )
        if (trigger != null &&
            (
                trigger.id != booking.id || trigger.venueId != booking.venueId || trigger.userId != booking.userId ||
                    trigger.status != booking.status || trigger.scheduledAt != booking.scheduledAt ||
                    trigger.venueConfirmedAt != booking.venueConfirmedAt ||
                    trigger.lastRescheduledAt != booking.lastRescheduledAt
            )
        ) {
            return ignored
        }
        if (booking.userId == null || booking.status !in REMINDER_ELIGIBLE_STATUSES) {
            val canceledCount = cancelUnsentM7cReminders(connection, bookingId)
            return BookingReminderScheduleResult(0, 0, canceledCount)
        }
        val anchor = booking.lastRescheduledAt ?: booking.venueConfirmedAt
        cancelStaleQueuedReminders(connection, booking.id, anchor)
        if (hasQueuedOrSentM7cReminder(connection, booking.id, anchor)) {
            return BookingReminderScheduleResult(0, 0, 0)
        }
        val plan = buildReminderPlan(booking, now, venueZoneId)
        val keepDedupeKey =
            plan?.let {
                reminderDedupeKey(
                    bookingId = booking.id,
                    kind = it.kind,
                    scheduledFor = it.scheduledFor,
                    anchorAt = it.anchorAt,
                )
            }
        val canceledCount =
            cancelUnsentM7cReminders(
                connection = connection,
                bookingId = bookingId,
                exceptDedupeKey = keepDedupeKey,
            )
        var pendingCount = 0
        var skippedCount = 0
        plan?.let {
            if (upsertReminder(connection, booking.id, plan)) {
                when (plan.status) {
                    BookingReminderStatus.PENDING -> pendingCount++
                    BookingReminderStatus.SKIPPED -> skippedCount++
                    else -> Unit
                }
            }
        }
        return BookingReminderScheduleResult(
            pendingCount = pendingCount,
            skippedCount = skippedCount,
            canceledCount = canceledCount,
        )
    }

    suspend fun cancelPendingReminders(bookingId: Long): Int {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    cancelPendingReminders(connection, bookingId)
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun pickDueReminders(
        now: Instant = Instant.now(),
        limit: Int = DEFAULT_REMINDER_BATCH_SIZE,
        outboundClaimScope: TelegramOutboundClaimScope,
    ): List<BookingReminderDelivery> {
        require(limit > 0) { "limit must be > 0" }
        val eligibleUserIds = outboundClaimScope.eligiblePositiveRecipientIds
        if (eligibleUserIds?.isEmpty() == true) return emptyList()
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    val initialAutoCommit = connection.autoCommit
                    connection.autoCommit = false
                    try {
                        val reminders = selectDueReminders(connection, now, limit, eligibleUserIds)
                        connection.commit()
                        reminders
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = initialAutoCommit }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun markReminderQueued(reminderId: Long): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        UPDATE booking_reminders
                        SET status = ?,
                            attempts = attempts + 1,
                            sent_at = NULL,
                            last_error = NULL,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                          AND status = ?
                          AND policy_version = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, BookingReminderStatus.QUEUED.name)
                        statement.setLong(2, reminderId)
                        statement.setString(3, BookingReminderStatus.PENDING.name)
                        statement.setString(4, REMINDER_POLICY_M7C)
                        statement.executeUpdate() > 0
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun markReminderFailed(
        reminderId: Long,
        lastError: String?,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        UPDATE booking_reminders
                        SET status = ?,
                            last_error = ?,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                          AND status = ?
                          AND policy_version = ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setString(1, BookingReminderStatus.FAILED.name)
                        statement.setString(2, lastError?.take(1000))
                        statement.setLong(3, reminderId)
                        statement.setString(4, BookingReminderStatus.PENDING.name)
                        statement.setString(5, REMINDER_POLICY_M7C)
                        statement.executeUpdate() > 0
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun markGuestConfirmed(
        bookingId: Long,
        userId: Long,
        now: Instant = Instant.now(),
    ): BookingRecord? {
        val result =
            confirmGuestAttendance(
                bookingId = bookingId,
                userId = userId,
                now = now,
                expectedScheduleVersionEpochSeconds = null,
            )
        return when (result.status) {
            GuestAttendanceConfirmationStatus.APPLIED,
            GuestAttendanceConfirmationStatus.ALREADY_CONFIRMED,
            -> result.booking
            GuestAttendanceConfirmationStatus.STALE,
            GuestAttendanceConfirmationStatus.NOT_ELIGIBLE,
            GuestAttendanceConfirmationStatus.TERMINAL,
            GuestAttendanceConfirmationStatus.NOT_FOUND,
            -> null
        }
    }

    suspend fun confirmGuestAttendanceFromReminder(
        bookingId: Long,
        userId: Long,
        reminderId: Long,
        now: Instant = Instant.now(),
    ): GuestAttendanceConfirmationResult {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                attendanceTransaction(ds) { connection ->
                    lockAttendanceBooking(connection, bookingId, userId)
                    val expectedScheduleVersion =
                        findM7cReminderAnchorEpochSecond(
                            connection = connection,
                            reminderId = reminderId,
                            bookingId = bookingId,
                            userId = userId,
                        ) ?: return@attendanceTransaction GuestAttendanceConfirmationResult(
                            GuestAttendanceConfirmationStatus.STALE,
                        )
                    confirmGuestAttendanceInConnection(
                        connection = connection,
                        bookingId = bookingId,
                        userId = userId,
                        now = now,
                        expectedScheduleVersionEpochSeconds = expectedScheduleVersion,
                        reminderId = reminderId,
                    )
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private fun confirmGuestAttendanceInConnection(
        connection: java.sql.Connection,
        bookingId: Long,
        userId: Long,
        now: Instant,
        expectedScheduleVersionEpochSeconds: Long?,
        reminderId: Long? = null,
    ): GuestAttendanceConfirmationResult {
        val schedulePredicate =
            if (expectedScheduleVersionEpochSeconds == null) {
                ""
            } else {
                """
                AND COALESCE(last_rescheduled_at, venue_confirmed_at, scheduled_at) >= ?
                AND COALESCE(last_rescheduled_at, venue_confirmed_at, scheduled_at) < ?
                """.trimIndent()
            }
        val updated =
            connection.prepareStatement(
                """
                UPDATE bookings
                SET last_guest_confirmation_at = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND user_id = ?
                  AND status IN ('CONFIRMED', 'CHANGED')
                  AND last_guest_confirmation_at IS NULL
                  $schedulePredicate
                """.trimIndent(),
            ).use { statement ->
                statement.setTimestamp(1, Timestamp.from(now))
                statement.setLong(2, bookingId)
                statement.setLong(3, userId)
                if (expectedScheduleVersionEpochSeconds != null) {
                    statement.setTimestamp(
                        4,
                        Timestamp.from(Instant.ofEpochSecond(expectedScheduleVersionEpochSeconds)),
                    )
                    statement.setTimestamp(
                        5,
                        Timestamp.from(Instant.ofEpochSecond(expectedScheduleVersionEpochSeconds + 1)),
                    )
                }
                statement.executeUpdate()
            }
        if (updated > 0) {
            val booking = checkNotNull(loadById(connection, bookingId))
            AuditLogRepository(dataSource).appendJson(
                connection,
                userId,
                "BOOKING_ATTENDANCE_CONFIRMED",
                "BOOKING",
                bookingId,
                buildJsonObject {
                    put("venueId", booking.venueId)
                    put("scheduledAt", booking.scheduledAt.toString())
                    put("confirmedAt", now.toString())
                    reminderId?.let { put("reminderId", it) }
                },
            )
            return GuestAttendanceConfirmationResult(
                status = GuestAttendanceConfirmationStatus.APPLIED,
                booking = booking,
            )
        }

        val current =
            loadById(connection, bookingId)
                ?: return GuestAttendanceConfirmationResult(
                    GuestAttendanceConfirmationStatus.NOT_FOUND,
                )
        if (current.userId != userId) {
            return GuestAttendanceConfirmationResult(GuestAttendanceConfirmationStatus.NOT_FOUND)
        }
        val eligibleStatuses = setOf(BookingStatus.CONFIRMED, BookingStatus.CHANGED)
        if (current.status !in eligibleStatuses) {
            val terminalStatuses =
                setOf(
                    BookingStatus.CANCELED,
                    BookingStatus.SEATED,
                    BookingStatus.NO_SHOW,
                    BookingStatus.EXPIRED,
                )
            val status =
                if (current.status in terminalStatuses) {
                    GuestAttendanceConfirmationStatus.TERMINAL
                } else {
                    GuestAttendanceConfirmationStatus.NOT_ELIGIBLE
                }
            return GuestAttendanceConfirmationResult(status = status, booking = current)
        }
        if (
            expectedScheduleVersionEpochSeconds != null &&
            current.attendanceScheduleVersionEpochSeconds() != expectedScheduleVersionEpochSeconds
        ) {
            return GuestAttendanceConfirmationResult(
                status = GuestAttendanceConfirmationStatus.STALE,
                booking = current,
            )
        }
        if (current.lastGuestConfirmationAt != null) {
            return GuestAttendanceConfirmationResult(
                status = GuestAttendanceConfirmationStatus.ALREADY_CONFIRMED,
                booking = current,
            )
        }
        return GuestAttendanceConfirmationResult(status = GuestAttendanceConfirmationStatus.STALE, booking = current)
    }

    suspend fun confirmGuestAttendance(
        bookingId: Long,
        userId: Long,
        now: Instant = Instant.now(),
        expectedScheduleVersionEpochSeconds: Long? = null,
    ): GuestAttendanceConfirmationResult {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                attendanceTransaction(ds) { connection ->
                    confirmGuestAttendanceInConnection(
                        connection = connection,
                        bookingId = bookingId,
                        userId = userId,
                        now = now,
                        expectedScheduleVersionEpochSeconds = expectedScheduleVersionEpochSeconds,
                    )
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private fun <T> attendanceTransaction(
        ds: DataSource,
        action: (java.sql.Connection) -> T,
    ): T =
        ds.connection.use { connection ->
            connection.autoCommit = false
            try {
                action(connection).also { connection.commit() }
            } catch (e: Exception) {
                connection.rollback()
                throw e
            }
        }

    private fun lockAttendanceBooking(
        connection: java.sql.Connection,
        bookingId: Long,
        userId: Long,
    ) {
        connection.rows("SELECT id FROM bookings WHERE id = ? AND user_id = ? FOR UPDATE", bookingId, userId) {
            it.getLong(1)
        }
    }

    suspend fun findActiveByReminder(
        bookingId: Long,
        userId: Long,
        reminderId: Long,
    ): BookingRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                attendanceTransaction(ds) { connection ->
                    lockAttendanceBooking(connection, bookingId, userId)
                    if (findM7cReminderAnchorEpochSecond(connection, reminderId, bookingId, userId) == null) {
                        return@attendanceTransaction null
                    }
                    loadById(connection, bookingId)?.takeIf { it.status in REMINDER_ELIGIBLE_STATUSES }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun findActiveByGuest(
        bookingId: Long,
        userId: Long,
    ): BookingRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT b.id, b.venue_id, b.user_id, b.scheduled_at, b.party_size, b.comment, b.status,
                               b.display_number, b.display_date, b.cancel_reason_text, b.canceled_by_role, b.canceled_by_user_id,
                               b.arrival_deadline_at, b.seated_at, b.no_show_at, b.expired_at,
                               b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at,
                               COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.id = ? AND b.user_id = ?
                          AND b.status IN ('PENDING', 'CONFIRMED', 'CHANGED')
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, bookingId)
                        statement.setLong(2, userId)
                        statement.executeQuery().use { rs ->
                            if (!rs.next()) {
                                null
                            } else {
                                val booking = mapBooking(rs)
                                val holdMinutes = getOrCreateHoldMinutes(connection, booking.venueId)
                                booking.takeIf {
                                    isActiveAt(it.scheduledAt, it.arrivalDeadlineAt, holdMinutes, Instant.now())
                                }
                            }
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun listByUser(
        venueId: Long,
        userId: Long,
        limit: Int = 20,
    ): List<BookingRecord> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT b.id, b.venue_id, b.user_id, b.scheduled_at, b.party_size, b.comment, b.status,
                               b.display_number, b.display_date, b.cancel_reason_text, b.canceled_by_role, b.canceled_by_user_id,
                               b.arrival_deadline_at, b.seated_at, b.no_show_at, b.expired_at,
                               b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at,
                               COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.venue_id = ? AND b.user_id = ?
                        ORDER BY b.created_at DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setLong(2, userId)
                        statement.setInt(3, limit)
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(mapBooking(rs))
                                }
                            }
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun listActiveByUser(
        userId: Long,
        limit: Int = 20,
    ): List<UserBookingSummaryRecord> = userSummaries(userId, limit, null)

    suspend fun findOwnSummary(
        userId: Long,
        bookingId: Long,
    ): UserBookingSummaryRecord? = userSummaries(userId, 1, bookingId).singleOrNull()

    private suspend fun userSummaries(
        userId: Long,
        limit: Int,
        bookingId: Long?,
    ): List<UserBookingSummaryRecord> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val filter = if (bookingId == null) "b.status IN ('PENDING', 'CONFIRMED', 'CHANGED')" else "b.id = ?"
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT b.id,
                               b.venue_id,
                               v.name AS venue_name,
                               b.scheduled_at,
                               b.party_size,
                               b.comment,
                               b.status, b.canceled_by_role,
                               b.display_number,
                               b.display_date,
                               b.arrival_deadline_at,
                               b.last_guest_confirmation_at,
                               b.venue_confirmed_at,
                               b.last_rescheduled_at,
                               COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        JOIN venues v ON v.id = b.venue_id
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.user_id = ?
                          AND $filter
                        ORDER BY b.scheduled_at ASC, b.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, userId)
                        if (bookingId != null) statement.setLong(2, bookingId)
                        statement.setInt(if (bookingId == null) 2 else 3, limit)
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) add(rs.toUserBookingSummary())
                            }
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    suspend fun listArchiveByUser(
        userId: Long,
        limit: Int,
        beforeId: Long?,
    ): List<UserBookingSummaryRecord> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    val cursorClause = if (beforeId == null) "" else "AND b.id < ?"
                    connection.prepareStatement(
                        """
                        SELECT b.id, b.venue_id, v.name AS venue_name, b.scheduled_at, b.party_size, b.comment,
                               b.status, b.canceled_by_role, b.display_number, b.display_date, b.arrival_deadline_at,
                               b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at, COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        JOIN venues v ON v.id = b.venue_id
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.user_id = ? AND b.status IN ('SEATED', 'CANCELED', 'EXPIRED', 'NO_SHOW')
                        $cursorClause
                        ORDER BY b.id DESC
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        var index = 1
                        statement.setLong(index++, userId)
                        if (beforeId != null) statement.setLong(index++, beforeId)
                        statement.setInt(index, limit)
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) add(rs.toUserBookingSummary())
                            }
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private fun ResultSet.toUserBookingSummary(): UserBookingSummaryRecord =
        UserBookingSummaryRecord(
            id = getLong("id"),
            venueId = getLong("venue_id"),
            venueName = getString("venue_name"),
            canceledByRole = getString("canceled_by_role"),
            scheduledAt = getTimestamp("scheduled_at").toInstant(),
            partySize = getInt("party_size").let { if (wasNull()) null else it },
            comment = getString("comment"),
            status =
                BookingStatus.fromDb(getString("status"))
                    ?: BookingStatus.PENDING,
            displayNumber =
                getInt("display_number").let { if (wasNull()) null else it },
            displayDate = getDate("display_date")?.toLocalDate(),
            arrivalDeadlineAt = getTimestamp("arrival_deadline_at")?.toInstant(),
            lastGuestConfirmationAt =
                getTimestamp("last_guest_confirmation_at")?.toInstant(),
            venueConfirmedAt = getTimestamp("venue_confirmed_at")?.toInstant(),
            lastRescheduledAt = getTimestamp("last_rescheduled_at")?.toInstant(),
            guestDisplayName = getString("guest_display_name"),
            tableId = getLong("table_id").let { if (wasNull()) null else it },
            tableNumber = getInt("seating_table_number").let { if (wasNull()) null else it },
            agreedEndAt = getTimestamp("agreed_end_at")?.toInstant(),
            source = getString("booking_source"),
            openPeriodAgreed = getBoolean("open_period_agreed"),
        )

    suspend fun listActiveByVenue(
        venueId: Long,
        limit: Int = 20,
    ): List<BookingRecord> = listVenueBookings(venueId, limit, completed = false)

    suspend fun listCompletedByVenue(venueId: Long): List<BookingRecord> =
        listVenueBookings(venueId, limit = 50, completed = true)

    internal suspend fun readVenueBookingQueue(
        venueId: Long,
        query: VenueBookingQueue,
        countPending: Boolean,
    ): VenueBookingPage {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val statuses = (query.outcome?.let(::setOf) ?: query.section.statuses).joinToString(", ") { "'${it.name}'" }
        val priority =
            when (query.section) {
                VenueBookingSection.REQUESTS -> "CASE WHEN b.status = 'PENDING' THEN 0 ELSE 1 END"
                VenueBookingSection.EXPECTED ->
                    """
                    CASE WHEN b.arrival_deadline_at < ?
                            OR (b.arrival_deadline_at IS NULL AND b.scheduled_at < ?)
                        THEN 0 ELSE 1 END
                    """.trimIndent()
                VenueBookingSection.HISTORY -> "0"
            }
        val history = query.section == VenueBookingSection.HISTORY
        val sortTime = if (history) "b.updated_at" else "b.scheduled_at"
        val direction = if (history) "DESC" else "ASC"
        val comparison = if (history) "<" else ">"
        val unread =
            """
            AND EXISTS (
                SELECT 1
                FROM support_threads st
                JOIN support_messages sm ON sm.thread_id = st.id
                LEFT JOIN support_thread_reads sr ON sr.thread_id = st.id AND sr.user_id = ?
                WHERE st.booking_id = b.id AND st.venue_id = b.venue_id AND st.guest_user_id = b.user_id
                  AND st.thread_type = 'BOOKING_THREAD'
                  AND sm.author_user_id IS DISTINCT FROM ?
                  AND (sr.last_read_message_id IS NULL OR sm.id > sr.last_read_message_id)
            )
            """.trimIndent()
        val cursorCondition =
            """
            WHERE priority > ? OR (priority = ? AND (sort_time $comparison ?
                OR (sort_time = ? AND id $comparison ?)))
            """.trimIndent()
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    val rows =
                        connection.prepareStatement(
                            """
                            SELECT * FROM (
                                SELECT b.*,
                                       COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name,
                                       t.table_number AS seating_table_number,
                                       $priority AS priority, $sortTime AS sort_time
                                FROM bookings b
                                LEFT JOIN users u ON u.telegram_user_id = b.user_id
                                LEFT JOIN venue_tables t ON t.id = b.table_id AND t.venue_id = b.venue_id
                                WHERE b.venue_id = ? AND b.status IN ($statuses)
                                ${if (query.from != null) "AND b.scheduled_at >= ?" else ""}
                                ${if (query.until != null) "AND b.scheduled_at < ?" else ""}
                                ${if (query.unreadBy != null) unread else ""}
                            ) ordered_bookings
                            ${if (query.after != null) cursorCondition else ""}
                            ORDER BY priority, sort_time $direction, id $direction
                            LIMIT ?
                            """.trimIndent(),
                        ).use { statement ->
                            var index = 1
                            if (query.section == VenueBookingSection.EXPECTED) {
                                statement.setTimestamp(index++, Timestamp.from(query.asOf))
                                val fallbackThreshold = query.asOf.minus(Duration.ofMinutes(query.holdMinutes.toLong()))
                                statement.setTimestamp(index++, Timestamp.from(fallbackThreshold))
                            }
                            statement.setLong(index++, venueId)
                            query.from?.let { statement.setTimestamp(index++, Timestamp.from(it)) }
                            query.until?.let { statement.setTimestamp(index++, Timestamp.from(it)) }
                            query.unreadBy?.let {
                                statement.setLong(index++, it)
                                statement.setLong(index++, it)
                            }
                            query.after?.let {
                                statement.setInt(index++, it.priority)
                                statement.setInt(index++, it.priority)
                                statement.setTimestamp(index++, Timestamp.from(it.time))
                                statement.setTimestamp(index++, Timestamp.from(it.time))
                                statement.setLong(index++, it.id)
                            }
                            statement.setInt(index, query.limit + 1)
                            statement.executeQuery().use { rs ->
                                buildList {
                                    while (rs.next()) {
                                        val booking = mapBooking(rs)
                                        val cursor =
                                            VenueBookingCursor(
                                                rs.getInt("priority"),
                                                rs.getTimestamp("sort_time").toInstant(),
                                                booking.id,
                                            )
                                        add(VenueBookingQueueRow(booking, cursor))
                                    }
                                }
                            }
                        }
                    val pendingCount =
                        if (countPending) {
                            connection.prepareStatement(
                                "SELECT COUNT(*) FROM bookings WHERE venue_id = ? AND status = 'PENDING'",
                            ).use { statement ->
                                statement.setLong(1, venueId)
                                statement.executeQuery().use { rs ->
                                    check(rs.next())
                                    rs.getLong(1)
                                }
                            }
                        } else {
                            null
                        }
                    VenueBookingPage(rows, pendingCount)
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private suspend fun listVenueBookings(
        venueId: Long,
        limit: Int,
        completed: Boolean,
    ): List<BookingRecord> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val statusFilter =
            if (completed) "'CANCELED', 'EXPIRED', 'SEATED', 'NO_SHOW'" else "'PENDING', 'CONFIRMED', 'CHANGED'"
        val order = if (completed) "b.updated_at DESC, b.id DESC" else "b.scheduled_at ASC, b.id DESC"
        try {
            return withContext(Dispatchers.IO) {
                ds.connection.use { connection ->
                    connection.prepareStatement(
                        """
                        SELECT b.id, b.venue_id, b.user_id, b.scheduled_at, b.party_size, b.comment, b.status,
                               b.display_number, b.display_date, b.cancel_reason_text, b.canceled_by_role, b.canceled_by_user_id,
                               b.arrival_deadline_at, b.seated_at, b.no_show_at, b.expired_at,
                               b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at,
                               COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
                        FROM bookings b
                        LEFT JOIN users u ON u.telegram_user_id = b.user_id
                        WHERE b.venue_id = ?
                          AND b.status IN ($statusFilter)
                        ORDER BY $order
                        LIMIT ?
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, venueId)
                        statement.setInt(2, limit)
                        statement.executeQuery().use { rs ->
                            buildList {
                                while (rs.next()) {
                                    add(mapBooking(rs))
                                }
                            }
                        }
                    }
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private suspend fun updateStatus(
        bookingId: Long,
        venueId: Long,
        userId: Long,
        nextStatus: BookingStatus,
        expectedReminderId: Long? = null,
    ): BookingRecord? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                bookingTransaction(ds, venueId) { connection ->
                    if (expectedReminderId != null) {
                        lockAttendanceBooking(connection, bookingId, userId)
                        val anchor = findM7cReminderAnchorEpochSecond(connection, expectedReminderId, bookingId, userId)
                        if (anchor == null) {
                            return@bookingTransaction null
                        }
                    }
                    val updated =
                        connection.prepareStatement(
                            """
                            UPDATE bookings
                            SET status = ?,
                                cancel_reason_text = NULL,
                                canceled_by_role = ?,
                                canceled_by_user_id = ?,
                                seating_revision = seating_revision + 1,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ? AND venue_id = ? AND user_id = ? AND status IN ('PENDING', 'CONFIRMED', 'CHANGED')
                            """.trimIndent(),
                        ).use { statement ->
                            statement.setString(1, nextStatus.name)
                            statement.setString(2, if (nextStatus == BookingStatus.CANCELED) "GUEST" else null)
                            if (nextStatus == BookingStatus.CANCELED) {
                                statement.setLong(3, userId)
                            } else {
                                statement.setNull(3, java.sql.Types.BIGINT)
                            }
                            statement.setLong(4, bookingId)
                            statement.setLong(5, venueId)
                            statement.setLong(6, userId)
                            statement.executeUpdate()
                        }
                    if (updated <= 0) return@bookingTransaction null
                    cancelPendingReminders(connection, bookingId)
                    loadById(connection, bookingId)
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    private suspend fun updateTerminalLifecycleStatus(
        venueId: Long,
        bookingId: Long,
        nextStatus: BookingStatus,
        timestampColumn: String,
        actorUserId: Long? = null,
    ): BookingRecord? {
        require(nextStatus in TERMINAL_STATUSES) { "nextStatus must be terminal" }
        require(timestampColumn == "seated_at" || timestampColumn == "no_show_at" || timestampColumn == "expired_at")
        val ds = dataSource ?: throw DatabaseUnavailableException()
        try {
            return withContext(Dispatchers.IO) {
                bookingTransaction(ds, venueId) { connection ->
                    actorUserId?.let { authorizeSeating(connection, venueId, it) }
                    if (nextStatus == BookingStatus.SEATED) {
                        val current = findByVenue(connection, bookingId, venueId) ?: return@bookingTransaction null
                        if (current.status != BookingStatus.CONFIRMED) return@bookingTransaction null
                        if (current.tableId != null) {
                            conflict(
                                "Стол уже назначен. Обновите бронь и повторите отметку прихода.",
                            )
                        }
                    }
                    val now = Instant.now()
                    val updated =
                        connection.prepareStatement(
                            """
                            UPDATE bookings
                            SET status = ?,
                                $timestampColumn = ?,
                                seating_revision = seating_revision + 1,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ? AND venue_id = ? AND status = 'CONFIRMED'
                            """.trimIndent(),
                        ).use { statement ->
                            statement.setString(1, nextStatus.name)
                            statement.setTimestamp(2, Timestamp.from(now))
                            statement.setLong(3, bookingId)
                            statement.setLong(4, venueId)
                            statement.executeUpdate()
                        }
                    if (updated <= 0) return@bookingTransaction null
                    cancelPendingReminders(connection, bookingId)
                    if (nextStatus == BookingStatus.SEATED) {
                        val visit =
                            checkNotNull(
                                (visitRepository ?: VisitRepository(ds)).recordBookingSeatedVisit(
                                    connection,
                                    bookingId,
                                    now,
                                    mergeSameServiceDate = false,
                                ),
                            )
                        connection.prepareStatement(
                            "UPDATE visits SET operational_arrived_at = ? WHERE id = ? " +
                                "AND operational_arrived_at IS NULL",
                        ).use { statement ->
                            statement.setTimestamp(1, Timestamp.from(now))
                            statement.setLong(2, visit.id)
                            statement.executeUpdate()
                        }
                    }
                    loadById(connection, bookingId)
                }
            }
        } catch (_: SQLException) {
            throw DatabaseUnavailableException()
        }
    }

    internal fun findByVenue(
        connection: java.sql.Connection,
        bookingId: Long,
        venueId: Long,
    ): BookingRecord? = loadById(connection, bookingId)?.takeIf { it.venueId == venueId }

    private fun loadById(
        connection: java.sql.Connection,
        bookingId: Long,
    ): BookingRecord? {
        return connection.prepareStatement(
            """
            SELECT b.id, b.venue_id, b.user_id, b.scheduled_at, b.party_size, b.comment, b.status,
                   b.display_number, b.display_date, b.cancel_reason_text, b.canceled_by_role, b.canceled_by_user_id,
                   b.arrival_deadline_at, b.seated_at, b.no_show_at, b.expired_at,
                   b.last_guest_confirmation_at, b.venue_confirmed_at, b.last_rescheduled_at,
                   COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_display_name, b.table_id, b.agreed_end_at, b.open_period_agreed, b.booking_source, (SELECT t.table_number FROM venue_tables t WHERE t.id = b.table_id) AS seating_table_number
            FROM bookings b
            LEFT JOIN users u ON u.telegram_user_id = b.user_id
            WHERE b.id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, bookingId)
            statement.executeQuery().use { rs -> if (rs.next()) mapBooking(rs) else null }
        }
    }

    private fun mapBooking(rs: java.sql.ResultSet): BookingRecord {
        return BookingRecord(
            id = rs.getLong("id"),
            venueId = rs.getLong("venue_id"),
            userId = rs.getLong("user_id").let { if (rs.wasNull()) null else it },
            scheduledAt = rs.getTimestamp("scheduled_at").toInstant(),
            partySize = rs.getInt("party_size").let { if (rs.wasNull()) null else it },
            comment = rs.getString("comment"),
            status = BookingStatus.fromDb(rs.getString("status")) ?: BookingStatus.PENDING,
            displayNumber = rs.getInt("display_number").let { if (rs.wasNull()) null else it },
            displayDate = rs.getDate("display_date")?.toLocalDate(),
            cancelReasonText = rs.getString("cancel_reason_text"),
            canceledByRole = rs.getString("canceled_by_role"),
            canceledByUserId = rs.getLong("canceled_by_user_id").let { if (rs.wasNull()) null else it },
            arrivalDeadlineAt = rs.getTimestamp("arrival_deadline_at")?.toInstant(),
            seatedAt = rs.getTimestamp("seated_at")?.toInstant(),
            noShowAt = rs.getTimestamp("no_show_at")?.toInstant(),
            expiredAt = rs.getTimestamp("expired_at")?.toInstant(),
            lastGuestConfirmationAt = rs.getTimestamp("last_guest_confirmation_at")?.toInstant(),
            venueConfirmedAt = rs.getTimestamp("venue_confirmed_at")?.toInstant(),
            lastRescheduledAt = rs.getTimestamp("last_rescheduled_at")?.toInstant(),
            guestDisplayName = rs.getString("guest_display_name"),
            tableNumber = rs.getInt("seating_table_number").let { if (rs.wasNull()) null else it },
            tableId = rs.getLong("table_id").let { if (rs.wasNull()) null else it },
            agreedEndAt = rs.getTimestamp("agreed_end_at")?.toInstant(),
            source = rs.getString("booking_source"),
            openPeriodAgreed = rs.getBoolean("open_period_agreed"),
        )
    }

    private fun <T> bookingTransaction(
        ds: DataSource,
        venueId: Long,
        operation: (java.sql.Connection) -> T,
    ): T =
        ds.connection.use { c ->
            c.autoCommit = false
            try {
                checkpoint("BEFORE_LOCK", c)
                lockSeatingRules(c, venueId)
                checkpoint("LOCKED", c)
                operation(c).also {
                    checkpoint("BEFORE_COMMIT", c)
                    c.commit()
                }
            } catch (e: Exception) {
                c.rollback()
                throw e
            }
        }

    private data class BookingTimeAgreement(val end: Instant?, val open: Boolean)

    private fun validateSeatingBookingChange(
        c: java.sql.Connection,
        booking: BookingRecord,
        start: Instant,
        partySize: Int?,
        guestPartySize: Int? = null,
        window: ServiceWindow? = null,
        venueReschedule: Boolean = false,
    ): BookingTimeAgreement {
        val rules = readSeatingRules(c, booking.venueId)
        val savedOpen = booking.agreedEndAt == null && hasAgreedOpenPeriod(c, booking.id)
        if (booking.tableId == null && start == booking.scheduledAt) {
            return BookingTimeAgreement(booking.agreedEndAt, savedOpen)
        }
        val end = booking.agreedEndAt?.plus(Duration.between(booking.scheduledAt, start))
        val snapshot =
            c.rows("SELECT duration_minutes, buffer_minutes FROM bookings WHERE id = ?", booking.id) { rs ->
                val duration = rs.getInt("duration_minutes").let { if (rs.wasNull()) null else it }
                rules.copy(
                    limitDuration = duration != null,
                    durationMinutes = duration ?: rules.durationMinutes,
                    bufferMinutes = rs.getInt("buffer_minutes"),
                )
            }.single()
        if (booking.tableId != null) {
            c.rows(
                "SELECT id FROM venue_tables WHERE id = ? AND venue_id = ? FOR UPDATE",
                booking.tableId,
                booking.venueId,
            ) { it.getLong(1) }
            if (end == null && !savedOpen) conflict("У этой записи нет сохранённого окончания.")
        }
        val interval =
            if (start == booking.scheduledAt) {
                savedBookingInterval(c, booking.venueId, start, end, savedOpen, snapshot)
            } else {
                reservationInterval(
                    c,
                    booking.venueId,
                    start,
                    snapshot,
                    end,
                    explicitShort = true,
                    checkedWindow = window,
                    shiftedAgreement = true,
                )
            }
        if (end == null && !savedOpen && !snapshot.limitDuration) {
            // An authorized venue reschedule can agree a new open period, never infer a legacy closing.
            if (!venueReschedule || rules.limitDuration || !interval.openPeriodAgreed) {
                conflict("У этой записи нет сохранённого окончания. Уточните условия брони у заведения.")
            }
        }
        if (savedOpen && interval.end != null) {
            conflict("Для нового времени открытый период недоступен. Выберите круглосуточный интервал.")
        }
        if (booking.tableId == null) return BookingTimeAgreement(interval.end, interval.openPeriodAgreed)
        if (partySize == null) conflict("Укажите число гостей для брони конкретного стола.")
        SeatingRepository(
            dataSource,
        ).availabilityReason(
            c,
            booking.venueId,
            booking.tableId,
            interval,
            booking.id,
            guestPartySize = guestPartySize,
        )?.let(::conflict)
        return BookingTimeAgreement(end, interval.openPeriodAgreed)
    }

    private data class ReminderPlan(
        val kind: BookingReminderKind,
        val scheduledFor: Instant,
        val status: BookingReminderStatus,
        val anchorAt: Instant?,
    )

    private fun buildReminderPlan(
        booking: BookingRecord,
        now: Instant,
        venueZoneId: ZoneId,
    ): ReminderPlan? {
        if (booking.userId == null || booking.status !in REMINDER_ELIGIBLE_STATUSES) return null
        val anchorAt =
            booking.lastRescheduledAt
                ?: booking.venueConfirmedAt
                ?: return skippedReminderPlan(now = now, anchorAt = null)
        val preferred =
            adaptiveReminderTarget(
                booking = booking,
                anchorAt = anchorAt,
                now = now,
                venueZoneId = venueZoneId,
                hoursBeforeVisit = 24,
                requiredAnchorGap = Duration.ofHours(6),
            )
        if (preferred != null) {
            return ReminderPlan(
                kind = BookingReminderKind.PRE_VISIT,
                scheduledFor = preferred,
                status = BookingReminderStatus.PENDING,
                anchorAt = anchorAt,
            )
        }
        val fallback =
            adaptiveReminderTarget(
                booking = booking,
                anchorAt = anchorAt,
                now = now,
                venueZoneId = venueZoneId,
                hoursBeforeVisit = 3,
                requiredAnchorGap = Duration.ofHours(2),
            )
        if (fallback != null) {
            return ReminderPlan(
                kind = BookingReminderKind.PRE_VISIT,
                scheduledFor = fallback,
                status = BookingReminderStatus.PENDING,
                anchorAt = anchorAt,
            )
        }
        return skippedReminderPlan(now = now, anchorAt = anchorAt)
    }

    private fun skippedReminderPlan(
        now: Instant,
        anchorAt: Instant?,
    ): ReminderPlan =
        ReminderPlan(
            kind = BookingReminderKind.PRE_VISIT,
            scheduledFor = now,
            status = BookingReminderStatus.SKIPPED,
            anchorAt = anchorAt,
        )

    private fun adaptiveReminderTarget(
        booking: BookingRecord,
        anchorAt: Instant,
        now: Instant,
        venueZoneId: ZoneId,
        hoursBeforeVisit: Long,
        requiredAnchorGap: Duration,
    ): Instant? {
        val scheduledLocal = LocalDateTime.ofInstant(booking.scheduledAt, venueZoneId)
        val originalTarget = scheduledLocal.minusHours(hoursBeforeVisit).atZone(venueZoneId)
        val adjustedTarget = adjustReminderToQuietWindow(originalTarget)
        val adjustedInstant = adjustedTarget.toInstant()
        if (!adjustedInstant.isAfter(now)) return null
        if (!adjustedInstant.isBefore(booking.scheduledAt)) return null
        if (anchorAt.plus(requiredAnchorGap).isAfter(adjustedInstant)) return null
        return adjustedInstant
    }

    private fun adjustReminderToQuietWindow(target: ZonedDateTime): ZonedDateTime {
        val localTime = target.toLocalTime()
        return when {
            localTime.isAfter(REMINDER_QUIET_WINDOW_END) ->
                ZonedDateTime.of(target.toLocalDate(), REMINDER_QUIET_WINDOW_END, target.zone)
            localTime.isBefore(REMINDER_QUIET_WINDOW_START) ->
                ZonedDateTime.of(target.toLocalDate().minusDays(1), REMINDER_QUIET_WINDOW_END, target.zone)
            else -> target
        }
    }

    private fun upsertReminder(
        connection: java.sql.Connection,
        bookingId: Long,
        plan: ReminderPlan,
    ): Boolean {
        val dedupeKey = reminderDedupeKey(bookingId, plan.kind, plan.scheduledFor, plan.anchorAt)
        val existing =
            connection.prepareStatement(
                """
                SELECT id, status
                FROM booking_reminders
                WHERE dedupe_key = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, dedupeKey)
                statement.executeQuery().use { rs ->
                    if (rs.next()) rs.getLong("id") to rs.getString("status") else null
                }
            }
        if (existing != null) {
            val (id, status) = existing
            if (status == BookingReminderStatus.QUEUED.name || status == BookingReminderStatus.SENT.name) return false
            if (status == plan.status.name) return false
            connection.prepareStatement(
                """
                UPDATE booking_reminders
                SET status = ?,
                    attempts = 0,
                    sent_at = NULL,
                    last_error = NULL,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, plan.status.name)
                statement.setLong(2, id)
                statement.executeUpdate()
            }
            return true
        }
        connection.prepareStatement(
            """
            INSERT INTO booking_reminders (booking_id, kind, scheduled_for, status, dedupe_key, policy_version)
            VALUES (?, ?, ?, ?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, bookingId)
            statement.setString(2, plan.kind.name)
            statement.setTimestamp(3, Timestamp.from(plan.scheduledFor))
            statement.setString(4, plan.status.name)
            statement.setString(5, dedupeKey)
            statement.setString(6, REMINDER_POLICY_M7C)
            statement.executeUpdate()
        }
        return true
    }

    private fun hasQueuedOrSentM7cReminder(
        connection: java.sql.Connection,
        bookingId: Long,
        anchor: Instant?,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT br.dedupe_key, br.status AS reminder_status, o.status AS outbox_status,
                   o.processed_at, o.last_error
            FROM booking_reminders br
            LEFT JOIN telegram_outbox o ON o.dedupe_key = CONCAT('$BOOKING_REMINDER_OUTBOX_PREFIX', br.id)
            WHERE br.booking_id = ?
              AND br.policy_version = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, bookingId)
            statement.setString(2, REMINDER_POLICY_M7C)
            statement.executeQuery().use { rs ->
                while (rs.next()) {
                    val status = rs.getString("reminder_status")
                    val outbox = rs.getString("outbox_status")
                    val ambiguous = rs.getString("last_error") == "BOOKING_REMINDER_DELIVERY_UNKNOWN"
                    if (status == "SENT" || outbox == "SENT" || ambiguous ||
                        (outbox in setOf("NEW", "SENDING") && rs.getTimestamp("processed_at") != null) ||
                        (
                            status in setOf("PENDING", "QUEUED") && outbox in setOf("NEW", "SENDING") &&
                                reminderMatchesAnchor(rs.getString("dedupe_key"), anchor)
                        )
                    ) {
                        return@use true
                    }
                }
                false
            }
        }

    private fun cancelStaleQueuedReminders(
        connection: java.sql.Connection,
        bookingId: Long,
        anchor: Instant?,
    ) {
        val staleIds =
            connection.rows(
                """
                SELECT br.id, br.dedupe_key FROM booking_reminders br
                LEFT JOIN telegram_outbox o ON o.dedupe_key = CONCAT('$BOOKING_REMINDER_OUTBOX_PREFIX', br.id)
                WHERE br.booking_id = ? AND br.policy_version = '$REMINDER_POLICY_M7C' AND br.status IN ('PENDING', 'QUEUED')
                  AND (o.status IS NULL OR o.status IN ('NEW', 'SENDING'))
                """.trimIndent(),
                bookingId,
            ) { it.getLong("id") to it.getString("dedupe_key") }
                .filterNot { reminderMatchesAnchor(it.second, anchor) }
        connection.prepareStatement(
            "UPDATE booking_reminders SET status = 'CANCELED', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        ).use {
            for ((id, _) in staleIds) {
                it.setLong(1, id)
                it.executeUpdate()
            }
        }
    }

    private fun cancelUnsentM7cReminders(
        connection: java.sql.Connection,
        bookingId: Long,
        exceptDedupeKey: String? = null,
    ): Int =
        connection.prepareStatement(
            """
            UPDATE booking_reminders
            SET status = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE booking_id = ?
              AND policy_version = ?
              AND status IN (?, ?, ?)
              AND (? IS NULL OR dedupe_key <> ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, BookingReminderStatus.CANCELED.name)
            statement.setLong(2, bookingId)
            statement.setString(3, REMINDER_POLICY_M7C)
            statement.setString(4, BookingReminderStatus.PENDING.name)
            statement.setString(5, BookingReminderStatus.FAILED.name)
            statement.setString(6, BookingReminderStatus.SKIPPED.name)
            statement.setString(7, exceptDedupeKey)
            statement.setString(8, exceptDedupeKey)
            statement.executeUpdate()
        }

    private fun selectDueReminders(
        connection: java.sql.Connection,
        now: Instant,
        limit: Int,
        eligibleUserIds: List<Long>?,
    ): List<BookingReminderDelivery> {
        val forUpdateClause =
            if (connection.metaData.databaseProductName.contains("H2", ignoreCase = true)) {
                ""
            } else {
                "FOR UPDATE OF br SKIP LOCKED"
            }
        val recipientPredicate =
            eligibleUserIds?.let { ids ->
                "AND recipient.telegram_subject IN (${ids.joinToString(",") { "?" }})"
            }.orEmpty()
        return connection.prepareStatement(
            """
            SELECT br.id AS reminder_id,
                   br.booking_id,
                   br.kind,
                   br.scheduled_for,
                   br.attempts,
                   b.venue_id,
                   recipient.telegram_subject AS user_id,
                   b.scheduled_at,
                   b.party_size,
                   b.display_number,
                   b.display_date,
                   b.arrival_deadline_at,
                   vbs.hold_minutes,
                   v.name AS venue_name
            FROM booking_reminders br
            JOIN bookings b ON b.id = br.booking_id
            JOIN users recipient ON recipient.telegram_user_id = b.user_id AND recipient.telegram_subject IS NOT NULL
            JOIN venues v ON v.id = b.venue_id
            LEFT JOIN venue_booking_settings vbs ON vbs.venue_id = b.venue_id
            WHERE br.policy_version = ?
              AND br.status = 'PENDING'
              AND br.scheduled_for <= ?
              AND b.status IN ('CONFIRMED', 'CHANGED')
              $recipientPredicate
            ORDER BY br.scheduled_for ASC, br.id ASC
            LIMIT ?
            $forUpdateClause
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, REMINDER_POLICY_M7C)
            statement.setTimestamp(2, Timestamp.from(now))
            var parameterIndex = 3
            eligibleUserIds?.forEach { userId ->
                statement.setLong(parameterIndex++, userId)
            }
            statement.setInt(parameterIndex, limit)
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        val scheduledAt = rs.getTimestamp("scheduled_at").toInstant()
                        val arrivalDeadlineAt = rs.reminderDeadline(scheduledAt)
                        add(
                            BookingReminderDelivery(
                                reminderId = rs.getLong("reminder_id"),
                                bookingId = rs.getLong("booking_id"),
                                kind = BookingReminderKind.valueOf(rs.getString("kind")),
                                scheduledFor = rs.getTimestamp("scheduled_for").toInstant(),
                                attempts = rs.getInt("attempts"),
                                venueId = rs.getLong("venue_id"),
                                venueName = rs.getString("venue_name"),
                                userId = rs.getLong("user_id"),
                                scheduledAt = scheduledAt,
                                partySize = rs.getInt("party_size").let { if (rs.wasNull()) null else it },
                                displayNumber = rs.getInt("display_number").let { if (rs.wasNull()) null else it },
                                displayDate = rs.getDate("display_date")?.toLocalDate(),
                                arrivalDeadlineAt = arrivalDeadlineAt,
                            ),
                        )
                    }
                }
            }
        }
    }

    internal fun cancelPendingReminders(
        connection: java.sql.Connection,
        bookingId: Long,
    ): Int = cancelPendingReminders(connection, listOf(bookingId))

    private fun cancelPendingReminders(
        connection: java.sql.Connection,
        bookingIds: List<Long>,
    ): Int {
        if (bookingIds.isEmpty()) return 0
        val placeholders = bookingIds.joinToString(",") { "?" }
        return connection.prepareStatement(
            """
            UPDATE booking_reminders
            SET status = 'CANCELED',
                updated_at = CURRENT_TIMESTAMP
            WHERE booking_id IN ($placeholders)
              AND (
                  (policy_version = '$REMINDER_POLICY_M7C' AND (
                    status IN ('PENDING', 'SKIPPED') OR (status = 'QUEUED' AND NOT EXISTS (
                      SELECT 1 FROM telegram_outbox o
                      WHERE o.dedupe_key = CONCAT('$BOOKING_REMINDER_OUTBOX_PREFIX', booking_reminders.id)
                        AND o.status IN ('SENT', 'FAILED')
                    ))
                  ))
                  OR (policy_version = 'LEGACY' AND status = 'PENDING')
              )
            """.trimIndent(),
        ).use { statement ->
            bookingIds.forEachIndexed { index, bookingId -> statement.setLong(index + 1, bookingId) }
            statement.executeUpdate()
        }
    }

    private fun reminderDedupeKey(
        bookingId: Long,
        kind: BookingReminderKind,
        scheduledFor: Instant,
        anchorAt: Instant?,
    ): String =
        buildString {
            append("booking:")
            append(bookingId)
            append(":m7c:")
            append(kind.name)
            append(':')
            append(scheduledFor.epochSecond)
            anchorAt?.let {
                append(':')
                append(it.epochSecond)
                append(':')
                append(it.nano)
            }
        }

    private fun findM7cReminderAnchorEpochSecond(
        connection: java.sql.Connection,
        reminderId: Long,
        bookingId: Long,
        userId: Long,
    ): Long? =
        connection.prepareStatement(
            """
            SELECT br.dedupe_key, COALESCE(b.last_rescheduled_at, b.venue_confirmed_at) AS anchor_at
            FROM booking_reminders br
            JOIN bookings b ON b.id = br.booking_id
            WHERE br.id = ?
              AND br.booking_id = ?
              AND b.user_id = ?
              AND br.policy_version = ?
              AND br.status IN ('QUEUED', 'SENT')
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, reminderId)
            statement.setLong(2, bookingId)
            statement.setLong(3, userId)
            statement.setString(4, REMINDER_POLICY_M7C)
            statement.executeQuery().use { rs ->
                if (rs.next()) {
                    val key = rs.getString("dedupe_key")
                    val anchor = rs.getTimestamp("anchor_at")?.toInstant()
                    if (reminderMatchesAnchor(key, anchor)) parseReminderAnchorEpochSecond(key) else null
                } else {
                    null
                }
            }
        }

    private fun parseReminderAnchorEpochSecond(dedupeKey: String?): Long? {
        val parts = dedupeKey?.split(':') ?: return null
        if (parts.size < 6) return null
        if (parts[0] != "booking" || parts[2] != "m7c") return null
        return parts[5].toLongOrNull()
    }

    private fun bookingDisplayDate(
        scheduledAt: Instant,
        venueZoneId: ZoneId,
    ): LocalDate = LocalDateTime.ofInstant(scheduledAt, venueZoneId).toLocalDate()

    private fun bookingDeadline(
        scheduledAt: Instant,
        holdMinutes: Int,
    ): Instant = scheduledAt.plus(Duration.ofMinutes(holdMinutes.toLong()))

    private fun getOrCreateHoldMinutes(
        connection: java.sql.Connection,
        venueId: Long,
    ): Int {
        findHoldMinutes(connection, venueId)
            ?.takeIf { isValidHoldMinutes(it) }
            ?.let { return it }
        runCatching {
            connection.prepareStatement(
                """
                INSERT INTO venue_booking_settings (venue_id, hold_minutes)
                VALUES (?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setInt(2, DEFAULT_HOLD_MINUTES)
                statement.executeUpdate()
            }
        }
        return findHoldMinutes(connection, venueId) ?: DEFAULT_HOLD_MINUTES
    }

    private fun findHoldMinutes(
        connection: java.sql.Connection,
        venueId: Long,
    ): Int? =
        connection.prepareStatement(
            """
            SELECT hold_minutes
            FROM venue_booking_settings
            WHERE venue_id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.executeQuery().use { rs ->
                if (rs.next()) rs.getInt("hold_minutes") else null
            }
        }

    private fun setNullableTimestamp(
        statement: java.sql.PreparedStatement,
        index: Int,
        value: Instant?,
    ) {
        if (value == null) {
            statement.setNull(index, java.sql.Types.TIMESTAMP_WITH_TIMEZONE)
        } else {
            statement.setTimestamp(index, Timestamp.from(value))
        }
    }

    private fun isActiveAt(
        scheduledAt: Instant,
        arrivalDeadlineAt: Instant?,
        holdMinutes: Int,
        now: Instant,
    ): Boolean = effectiveDeadlineAt(scheduledAt, arrivalDeadlineAt, holdMinutes) >= now

    private fun effectiveDeadlineAt(
        scheduledAt: Instant,
        arrivalDeadlineAt: Instant?,
        holdMinutes: Int,
    ): Instant = arrivalDeadlineAt ?: bookingDeadline(scheduledAt, holdMinutes)

    private fun isValidHoldMinutes(minutes: Int): Boolean = minutes in MIN_HOLD_MINUTES..MAX_HOLD_MINUTES

    private fun nextDisplayNumber(
        connection: java.sql.Connection,
        venueId: Long,
        displayDate: LocalDate,
    ): Int =
        connection.prepareStatement(
            """
            SELECT COALESCE(MAX(display_number), 0) + 1 AS next_number
            FROM bookings
            WHERE venue_id = ? AND display_date = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setDate(2, SqlDate.valueOf(displayDate))
            statement.executeQuery().use { rs ->
                if (rs.next()) rs.getInt("next_number") else 1
            }
        }

    companion object {
        const val DEFAULT_HOLD_MINUTES = 30
        const val DEFAULT_EXPIRY_BATCH_SIZE = 100
        const val DEFAULT_REMINDER_BATCH_SIZE = 100
        const val MIN_HOLD_MINUTES = 10
        const val MAX_HOLD_MINUTES = 240
        val ACTIVE_STATUSES = setOf(BookingStatus.PENDING, BookingStatus.CONFIRMED, BookingStatus.CHANGED)
        val TERMINAL_STATUSES =
            setOf(BookingStatus.CANCELED, BookingStatus.EXPIRED, BookingStatus.NO_SHOW, BookingStatus.SEATED)
        private const val REMINDER_POLICY_M7C = "M7C"
        private val REMINDER_ELIGIBLE_STATUSES = setOf(BookingStatus.CONFIRMED, BookingStatus.CHANGED)
    }
}
