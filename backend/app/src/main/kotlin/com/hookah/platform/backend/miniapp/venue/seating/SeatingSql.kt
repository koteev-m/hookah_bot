package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.miniapp.venue.DutyAccess
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.miniapp.venue.checkBookingStart
import com.hookah.platform.backend.miniapp.venue.requireAvailable
import com.hookah.platform.backend.miniapp.venue.toScheduleWindow
import com.hookah.platform.backend.telegram.db.VenueBookingHours
import java.sql.Connection
import java.sql.ResultSet
import java.sql.Statement
import java.sql.Timestamp
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

internal val tableBookingReserves =
    """
    (status IN ('PENDING','CONFIRMED','CHANGED') OR (status='SEATED' AND EXISTS (
        SELECT 1 FROM visits v WHERE v.booking_id=bookings.id AND v.operational_arrived_at IS NOT NULL
          AND v.operational_ended_at IS NULL AND v.table_session_id IS NULL)))
    """.trimIndent()

internal fun Connection.write(
    sql: String,
    vararg args: Any?,
): Int =
    prepareStatement(sql).use { s ->
        args.forEachIndexed { i, value -> s.setObject(i + 1, if (value is Instant) Timestamp.from(value) else value) }
        s.executeUpdate()
    }

internal fun Connection.insert(
    sql: String,
    vararg args: Any?,
): Long =
    prepareStatement(sql, Statement.RETURN_GENERATED_KEYS).use { s ->
        args.forEachIndexed { i, value -> s.setObject(i + 1, if (value is Instant) Timestamp.from(value) else value) }
        s.executeUpdate()
        s.generatedKeys.use { rs ->
            check(rs.next())
            rs.getLong(1)
        }
    }

internal fun <T> Connection.rows(
    sql: String,
    vararg args: Any?,
    map: (ResultSet) -> T,
): List<T> =
    prepareStatement(sql).use { s ->
        args.forEachIndexed { i, value -> s.setObject(i + 1, if (value is Instant) Timestamp.from(value) else value) }
        s.executeQuery().use { rs -> buildList { while (rs.next()) add(map(rs)) } }
    }

internal fun ResultSet.longOrNull(key: String): Long? = getLong(key).let { if (wasNull()) null else it }

internal fun ResultSet.intOrNull(key: String): Int? = getInt(key).let { if (wasNull()) null else it }

internal fun ResultSet.instant(key: String): Instant? = getTimestamp(key)?.toInstant()

internal fun conflict(message: String): Nothing = throw SeatingConflictException(message)

internal fun invalid(message: String): Nothing = throw InvalidInputException(message)

/** Canonical order: venue -> seating rules -> membership/booking -> sorted tables -> session -> tab -> order. */
internal fun lockSeatingRules(
    c: Connection,
    venue: Long,
): SeatingRules {
    lockSeatingVenue(c, venue)
    val pg = c.metaData.databaseProductName == "PostgreSQL"
    if (pg) {
        c.write("INSERT INTO venue_seating_rules(venue_id) VALUES (?) ON CONFLICT DO NOTHING", venue)
    } else if (c.rows(
            "SELECT venue_id FROM venue_seating_rules WHERE venue_id = ?",
            venue,
        ) { it.getLong(1) }.isEmpty()
    ) {
        c.write("INSERT INTO venue_seating_rules(venue_id) VALUES (?)", venue)
    }
    return c.rows("SELECT * FROM venue_seating_rules WHERE venue_id = ? FOR UPDATE", venue, map = ::rulesRow)
        .singleOrNull() ?: throw NotFoundException()
}

internal fun rulesRow(rs: ResultSet) =
    SeatingRules(
        rs.getLong("revision"),
        rs.getBoolean("use_plan"),
        rs.getBoolean("guest_table_choice"),
        rs.getBoolean("limit_duration"),
        rs.getInt("duration_minutes"),
        rs.getInt("buffer_minutes"),
    )

internal fun readSeatingRules(
    c: Connection,
    venue: Long,
): SeatingRules =
    c.rows("SELECT * FROM venue_seating_rules WHERE venue_id = ?", venue, map = ::rulesRow)
        .singleOrNull() ?: SeatingRules()

internal fun authorizeSeating(
    c: Connection,
    venue: Long,
    actor: Long,
    settings: Boolean = false,
    readOnly: Boolean = false,
): VenueRole {
    val role =
        c.rows("SELECT role FROM venue_members WHERE venue_id = ? AND user_id = ? FOR UPDATE", venue, actor) {
            it.getString(1)
        }.singleOrNull()
    if (role !in setOf("OWNER", "MANAGER", "ADMIN", "STAFF") || settings && role == "STAFF") throw ForbiddenException()
    DutyAccess.read(c, actor, venue).requireOperational(readOnly)
    return VenueRoleMapping.fromDb(role) ?: throw ForbiddenException()
}

internal fun seatingZone(
    c: Connection,
    venue: Long,
): ZoneId {
    val id = c.rows("SELECT timezone FROM venue_settings WHERE venue_id = ?", venue) { it.getString(1) }.singleOrNull()
    // Same documented venue default as booking display; never the server or browser timezone.
    return id?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneId.of("Europe/Moscow")
}

internal fun localInstant(
    value: String?,
    zone: ZoneId,
): Instant {
    val local =
        value?.let { runCatching { LocalDateTime.parse(it) }.getOrNull() }
            ?: invalid("Укажите дату и время в часовом поясе заведения.")
    val offsets = zone.rules.getValidOffsets(local)
    if (offsets.size != 1) invalid("Это время пропущено или повторяется при переводе часов. Выберите другое время.")
    return local.toInstant(offsets.single())
}

internal data class ServiceWindow(val date: LocalDate, val start: Instant, val end: Instant?, val boundary: Instant)

internal fun serviceWindow(
    c: Connection,
    venue: Long,
    start: Instant,
    zone: ZoneId,
): ServiceWindow =
    serviceWindowOrNull(c, venue, start, zone)
        ?: conflict("Настройте расписание бронирования или выберите время в рабочем интервале заведения.")

// SQL DATE and TIME here are venue calendar values. No conversion via a JVM or JDBC session zone.
private fun effectiveHours(
    c: Connection,
    venue: Long,
    date: LocalDate,
): VenueBookingHours? {
    fun ResultSet.hours() =
        VenueBookingHours(
            venue,
            date.dayOfWeek.value,
            getObject("opens_at", LocalTime::class.java),
            getObject("closes_at", LocalTime::class.java),
            getBoolean("is_closed"),
            getString("guest_note"),
        )
    return c.rows(
        """
        SELECT opens_at, closes_at, is_closed, guest_note FROM venue_booking_hours_overrides
        WHERE venue_id = ? AND service_date = ?
        """.trimIndent(),
        venue, date,
    ) { it.hours() }.singleOrNull() ?: c.rows(
        """
        SELECT opens_at, closes_at, is_closed, NULL AS guest_note FROM venue_booking_hours
        WHERE venue_id = ? AND weekday = ?
        """.trimIndent(),
        venue, date.dayOfWeek.value,
    ) { it.hours() }.singleOrNull()
}

// Called only after lockSeatingRules, on the same connection as the write.
internal fun requireGuestStart(
    c: Connection,
    venue: Long,
    start: Instant,
    zone: ZoneId,
    serviceDate: LocalDate? = null,
    botSlot: Boolean = false,
): ServiceWindow {
    val local = LocalDateTime.ofInstant(start, zone)
    val check = checkBookingStart(local, serviceDate) { effectiveHours(c, venue, it) }
    check.requireAvailable()
    if (botSlot) {
        // Telegram offers half-hour steps from opening. A new opening may invalidate a previewed slot.
        val first = checkNotNull(serviceDate).atTime(checkNotNull(check.hours).opensAt)
        if (java.time.Duration.between(first, local).toMinutes() % 30L != 0L) {
            conflict("Расписание изменилось. Выберите новое время из списка.")
        }
    }
    // The Bot selects a service date. An overlapping next shift must not replace that agreement.
    return checkNotNull(check.hours).windowAt(checkNotNull(check.serviceDate), start, zone)
        ?: conflict("Расписание изменилось. Выберите дату и время заново.")
}

private fun VenueBookingHours.windowAt(
    date: LocalDate,
    start: Instant,
    zone: ZoneId,
): ServiceWindow? {
    val hours = toScheduleWindow(date) ?: return null
    val first = hours.opensAt.atZone(zone).toInstant()
    val boundary = hours.closesAt.atZone(zone).toInstant()
    if (start < first || start >= boundary) return null
    return ServiceWindow(date, first, boundary.takeUnless { opensAt == closesAt }, boundary)
}

private fun serviceWindowOrNull(
    c: Connection,
    venue: Long,
    start: Instant,
    zone: ZoneId,
): ServiceWindow? {
    val localDate = start.atZone(zone).toLocalDate()
    for (date in listOf(localDate, localDate.minusDays(1))) {
        effectiveHours(c, venue, date)?.windowAt(date, start, zone)?.let { return it }
    }
    return null
}

internal data class AgreedInterval(
    val start: Instant,
    val end: Instant?,
    val duration: Int?,
    val buffer: Int,
    val date: LocalDate,
    val openPeriodAgreed: Boolean = false,
)

internal fun reservationInterval(
    c: Connection,
    venue: Long,
    start: Instant,
    rules: SeatingRules,
    end: Instant? = null,
    explicitShort: Boolean = false,
    checkedWindow: ServiceWindow? = null,
    shiftedAgreement: Boolean = false,
): AgreedInterval {
    if (rules.limitDuration || (end != null && !shiftedAgreement)) {
        return agreedInterval(c, venue, start, end, rules, explicitShort, checkedWindow = checkedWindow)
    }
    // The calendar itself proves continuity up to this boundary. The 31-day limit is for explicit ends.
    val zone = seatingZone(c, venue)
    val window = checkedWindow ?: serviceWindow(c, venue, start, zone)
    val closing = window.end ?: continuationEnd(c, venue, window.boundary, zone)
    if (end != null) {
        if (end <= start) conflict("Окончание должно быть позже начала.")
        if (closing != null && end > closing) {
            conflict("Весь визит должен помещаться в рабочий интервал заведения. Выберите более раннее время.")
        }
    }
    val resolved = end ?: closing
    return AgreedInterval(start, resolved, null, rules.bufferMinutes, window.date, openPeriodAgreed = resolved == null)
}

private fun continuationEnd(
    c: Connection,
    venue: Long,
    firstBoundary: Instant,
    zone: ZoneId,
): Instant? {
    val overrides =
        c.rows(
            "SELECT service_date FROM venue_booking_hours_overrides " +
                "WHERE venue_id = ? AND service_date >= ? ORDER BY service_date",
            venue,
            java.sql.Date.valueOf(firstBoundary.atZone(zone).toLocalDate().minusDays(1)),
        ) { it.getDate(1).toLocalDate() }.toSortedSet()
    var boundary = firstBoundary
    var regularDays = 0
    while (true) {
        val local = boundary.atZone(zone)
        val date = local.toLocalDate()
        val next = serviceWindowOrNull(c, venue, boundary, zone) ?: return boundary
        if (next.boundary <= boundary) return boundary
        next.end?.let { return it }
        boundary = next.boundary
        regularDays = if (date in overrides || date.minusDays(1) in overrides) 0 else regularDays + 1
        if (regularDays >= 7) {
            val upcomingOverride = overrides.tailSet(date.plusDays(1)).firstOrNull() ?: return null
            val resume = upcomingOverride.minusDays(1).atTime(local.toLocalTime()).atZone(zone).toInstant()
            if (resume > boundary) boundary = resume
            regularDays = 0
        }
    }
}

internal fun agreedInterval(
    c: Connection,
    venue: Long,
    start: Instant,
    end: Instant?,
    rules: SeatingRules,
    explicitShort: Boolean = false,
    allowOpenEnd: Boolean = false,
    preserveOpenEnd: Boolean = false,
    checkedWindow: ServiceWindow? = null,
): AgreedInterval {
    val zone = seatingZone(c, venue)
    val window = checkedWindow ?: serviceWindow(c, venue, start, zone)
    val standard = if (rules.limitDuration) start.plusSeconds(rules.durationMinutes * 60L) else window.end
    val resolved = if (preserveOpenEnd) end else end ?: standard
    if (resolved == null && !allowOpenEnd) {
        conflict(
            "При круглосуточной работе без лимита согласуйте окончание с заведением. " +
                "Обычная заявка не гарантирует стол.",
        )
    }
    if (resolved != null) {
        if (java.time.Duration.between(start, resolved).toDays() > 31) {
            invalid(
                "Согласованный визит не может превышать 31 день.",
            )
        }
        if (resolved <= start) invalid("Окончание должно быть позже начала.")
        if (standard != null && rules.limitDuration && resolved < standard && !explicitShort) {
            conflict("Для сокращённого визита явно укажите окончание и подтвердите, что гости предупреждены.")
        }
        if (window.end != null && resolved > window.end) {
            conflict(
                "Весь визит должен помещаться в рабочий интервал заведения.",
            )
        }
        if (window.end == null) {
            var cursor = window.boundary
            while (cursor < resolved) {
                val next = serviceWindow(c, venue, cursor, zone)
                if (next.boundary <= cursor) conflict("Не удалось проверить график визита.")
                if (next.end != null && resolved > next.end) conflict("Визит пересекает закрытое время.")
                cursor = next.boundary
            }
        }
    }
    return AgreedInterval(
        start,
        resolved,
        if (rules.limitDuration) rules.durationMinutes else null,
        rules.bufferMinutes,
        window.date,
        openPeriodAgreed = resolved == null,
    )
}

// Table-only changes and confirmation keep the agreement even if the calendar has changed.
internal fun savedBookingInterval(
    c: Connection,
    venue: Long,
    start: Instant,
    end: Instant?,
    open: Boolean,
    rules: SeatingRules,
): AgreedInterval {
    if (end == null && !open) {
        conflict("У этой записи нет сохранённого окончания. Для гарантии стола уточните условия брони.")
    }
    if (end != null && end <= start) conflict("Окончание должно быть позже начала.")
    return AgreedInterval(
        start,
        end,
        rules.durationMinutes.takeIf { rules.limitDuration },
        rules.bufferMinutes,
        start.atZone(seatingZone(c, venue)).toLocalDate(),
        openPeriodAgreed = end == null,
    )
}

internal fun hasAgreedOpenPeriod(
    c: Connection,
    bookingId: Long,
): Boolean = c.rows("SELECT open_period_agreed FROM bookings WHERE id = ?", bookingId) { it.getBoolean(1) }.single()

internal fun lockSeatingVenue(
    c: Connection,
    venue: Long,
) {
    val lock = if (c.metaData.databaseProductName == "PostgreSQL") "FOR NO KEY UPDATE" else "FOR UPDATE"
    if (c.rows("SELECT id FROM venues WHERE id = ? $lock", venue) { it.getLong(1) }.isEmpty()) throw NotFoundException()
}

internal fun lockSeatingContext(
    c: Connection,
    sessionId: Long,
) {
    // Context writers follow session -> tabs -> orders. An order closure can hold the order
    // while checking a visit FK to session/tab: exclude writers without blocking those KEY SHARE checks.
    val lock = if (c.metaData.databaseProductName == "PostgreSQL") "FOR NO KEY UPDATE" else "FOR UPDATE"
    c.rows("SELECT id FROM table_sessions WHERE id = ? $lock", sessionId) { it.getLong(1) }
    c.rows("SELECT id FROM tab WHERE table_session_id = ? ORDER BY id $lock", sessionId) { it.getLong(1) }
}

internal fun <T> seatingPolicyTransaction(
    ds: javax.sql.DataSource,
    venue: Long,
    block: (Connection) -> T,
): T =
    ds.connection.use { c ->
        c.autoCommit = false
        try {
            lockSeatingVenue(c, venue)
            block(c).also { c.commit() }
        } catch (e: Exception) {
            c.rollback()
            throw e
        }
    }
