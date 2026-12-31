package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.miniapp.OrderChanges
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitRepository
import com.hookah.platform.backend.miniapp.guest.db.pendingQrWork
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.TransactionalAuditLogWriter
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.sql.Connection
import java.sql.ResultSet
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource

internal val seatingJson =
    Json {
        encodeDefaults = true
        explicitNulls = true
    }

internal fun seatingDigest(bytes: ByteArray): String =
    MessageDigest.getInstance(
        "SHA-256",
    ).digest(bytes).joinToString("") {
        "%02x".format(it)
    }

internal data class StoredOperation<T>(val result: T, val replayed: Boolean)

// The caller holds lockSeatingRules. The mutation and its receipt commit on this connection together.
internal inline fun <reified T> seatingOperation(
    c: Connection,
    venue: Long,
    actor: Long,
    requestId: String,
    payload: String,
    execute: () -> T,
): StoredOperation<T> {
    if (runCatching {
            UUID.fromString(requestId).toString()
        }.getOrNull() != requestId
    ) {
        invalid("Нужен ключ повторной операции.")
    }
    val hash = seatingDigest(payload.toByteArray())
    val prior =
        c.rows(
            """
            SELECT fingerprint, result_json FROM seating_operations WHERE venue_id = ? AND actor_user_id = ? AND
            request_id = ?
            """.trimIndent(),
            venue,
            actor,
            requestId,
        ) { it.getString(1) to it.getString(2) }.singleOrNull()
    if (prior != null) {
        if (hash != prior.first) {
            throw SeatingConflictException(
                "Этот ключ уже использован для другого действия. Проверьте результат предыдущей операции.",
                buildJsonObject { put("reason", "IDEMPOTENCY_PAYLOAD_MISMATCH") },
            )
        }
        return StoredOperation(seatingJson.decodeFromString<T>(prior.second), replayed = true)
    }
    val result = execute()
    c.write(
        """
        INSERT INTO seating_operations(venue_id, actor_user_id, request_id, fingerprint, result_json) VALUES
        (?, ?, ?, ?, ?)
        """.trimIndent(),
        venue,
        actor,
        requestId,
        hash,
        seatingJson.encodeToString(result),
    )
    return StoredOperation(result, replayed = false)
}

class SeatingRepository(
    private val dataSource: DataSource?,
    private val audit: TransactionalAuditLogWriter = AuditLogRepository(dataSource),
    private val clock: Clock = Clock.systemUTC(),
    private val changes: OrderChanges? = null,
    private val checkpoint: (String, Connection) -> Unit = { _, _ -> },
) {
    internal suspend fun <T> transaction(block: (Connection) -> T): T =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            ds.connection.use { c ->
                c.autoCommit = false
                try {
                    block(c).also { c.commit() }
                } catch (e: Exception) {
                    c.rollback()
                    throw e
                }
            }
        }

    suspend fun state(
        venue: Long,
        actor: Long,
    ): HallState =
        transaction { c ->
            authorizeSeating(c, venue, actor, readOnly = true)
            state(c, venue)
        }

    internal fun state(
        c: Connection,
        venue: Long,
    ): HallState {
        val bookings = bookings(c, venue)
        val rules = readSeatingRules(c, venue)
        val seatings = currentSeatings(c, venue).associateBy { it.tableId }
        val visits = operationalVisits(c, venue, seatings.values.associateBy { it.visitId })
        val waiting = visits.filter { it.seating == null }.mapNotNull { it.bookingId }.toSet()
        val zone = seatingZone(c, venue)
        val now = clock.instant()
        val unseatedWork = unseatedWork(c, venue, now, now.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant())
        val tables =
            tables(c, venue).map { table ->
                val seat = seatings[table.id]
                val reconciliation = seat == null && unseatedWork.any { it.tableId == table.id }
                val next =
                    bookings
                        .filter { it.tableId == table.id && (it.status != "SEATED" || it.id in waiting) }
                        .minByOrNull { it.scheduledAt }
                val overdue = seat?.agreedEndAt?.let { Instant.parse(it) <= clock.instant() } == true
                val preparing = preparationUntil(c, venue, table.id, clock.instant(), null, rules.bufferMinutes)
                table.copy(
                    state =
                        when {
                            !table.active -> "DISABLED"
                            reconciliation -> "RECONCILE"
                            overdue -> "OVERDUE"
                            seat != null -> "OCCUPIED"
                            preparing != null -> "PREPARING"
                            else -> "FREE"
                        },
                    reason =
                        if (reconciliation) {
                            "Требует сверки. Проверьте посещение, заказы и вызовы стола."
                        } else if (overdue) {
                            "Согласованное время прошло. Подтвердите освобождение или продлите визит."
                        } else if (seat == null && preparing != null) {
                            preparationReason(c, venue, preparing)
                        } else {
                            null
                        },
                    seating = seat,
                    nextBooking = next,
                )
            }
        return HallState(
            venue,
            zone.id,
            readSeatingRules(c, venue),
            halls(c, venue),
            tables,
            bookings,
            bookings.count { it.tableId == null && it.status in reservingStatuses },
            visits = visits,
            unseatedWork = unseatedWork,
        )
    }

    // Staff only. No seating or guest identity is inferred from a QR scan.
    private fun unseatedWork(
        c: Connection,
        venue: Long,
        now: Instant,
        today: Instant,
    ): List<TableWork> {
        val sessions =
            c.rows(
                """
                SELECT s.id, s.table_id, s.status, s.ended_at, s.expires_at FROM table_sessions s
                JOIN venue_tables t ON t.id=s.table_id AND t.venue_id=s.venue_id
                WHERE s.venue_id=? AND NOT EXISTS (SELECT 1 FROM table_seatings x WHERE x.table_session_id=s.id)
                AND ((s.status='ACTIVE' AND s.ended_at IS NULL AND (s.expires_at > ? OR ($pendingQrWork)))
                    OR EXISTS (SELECT 1 FROM orders o WHERE o.table_session_id=s.id AND o.status='ACTIVE'))
                ORDER BY s.id
                """.trimIndent(),
                venue,
                now,
            ) { rs ->
                val session = rs.getLong("id")
                val table = rs.getLong("table_id")
                val orders =
                    c.rows(
                        """
                        SELECT o.id, o.status, (o.table_id=? AND o.created_at BETWEEN ? AND ?
                            AND EXISTS (SELECT 1 FROM order_batches b WHERE b.order_id=o.id AND b.source='MINIAPP'
                              AND b.status IN ('NEW','ACCEPTED','PREPARING','DELIVERING'))) AS current_qr
                        FROM orders o WHERE o.venue_id=? AND o.table_session_id=?
                          AND (o.status='ACTIVE' OR o.id=(SELECT MAX(id) FROM orders
                              WHERE table_session_id=o.table_session_id AND status='CLOSED')
                            OR EXISTS (SELECT 1 FROM order_tab_settlement_locks l
                              WHERE l.order_id=o.id AND l.fully_paid=FALSE))
                        ORDER BY o.id
                        """.trimIndent(),
                        table,
                        today,
                        now,
                        venue,
                        session,
                    ) { Triple(it.getLong(1), it.getString(2), it.getBoolean("current_qr")) }
                val active = rs.getString("status") == "ACTIVE" && rs.getObject("ended_at") == null
                val activeOrders = orders.filter { it.second == "ACTIVE" }.map { it.first }
                val calls = activeCalls(c, venue, session, activeOrders.singleOrNull())
                TableWork(
                    table,
                    session,
                    active,
                    activeOrders,
                    orders.filter { it.second == "CLOSED" }.map { it.first },
                    activeCallIds = calls.map { it.first },
                    billCallIds = calls.filter { it.second }.map { it.first },
                    // A protected expired session still needs service. Only label an unambiguous fresh QR submission.
                    currentQrOrder =
                        active && rs.instant("expires_at")?.isAfter(now) == true &&
                            activeOrders.size == 1 && orders.singleOrNull()?.third == true,
                )
            }
        val standalone =
            c.rows(
                "SELECT id, table_id FROM orders WHERE venue_id=? AND table_id IS NOT NULL " +
                    "AND table_session_id IS NULL AND status='ACTIVE' ORDER BY id",
                venue,
            ) { TableWork(it.getLong(2), null, false, listOf(it.getLong(1)), emptyList(), emptyList()) }
        return sessions + standalone
    }

    private fun activeCalls(
        c: Connection,
        venue: Long,
        session: Long,
        order: Long?,
    ): List<Pair<Long, Boolean>> =
        c.rows(
            "SELECT id, reason, order_id FROM staff_calls WHERE venue_id=? AND table_session_id=? " +
                "AND status IN ('NEW','ACK') ORDER BY id",
            venue,
            session,
        ) {
            val bill = order != null && it.getString("reason") == "BILL" && it.longOrNull("order_id") == order
            it.getLong("id") to bill
        }

    private fun operationalVisits(
        c: Connection,
        venue: Long,
        seats: Map<Long, SeatingDto>,
    ): List<OperationalVisit> =
        c.rows(
            """
            SELECT v.id, v.booking_id, b.display_number, COALESCE(b.offline_guest_name,u.guest_display_name) AS guest_name,
                   COALESCE(b.party_size,v.operational_party_size) AS party_size, b.table_id, COALESCE(v.operational_arrived_at,s.started_at) AS arrived_at,
                   (SELECT MIN(o.id) FROM orders o WHERE o.venue_id=v.venue_id
                    AND (o.operational_visit_id=v.id OR o.table_session_id=s.table_session_id) AND o.status='ACTIVE') AS order_id,
                   (SELECT MAX(o.id) FROM orders o WHERE o.venue_id=v.venue_id
                    AND (o.operational_visit_id=v.id OR o.table_session_id=s.table_session_id) AND o.status='CLOSED') AS closed_order_id
            FROM visits v LEFT JOIN bookings b ON b.id=v.booking_id AND b.venue_id=v.venue_id
            LEFT JOIN users u ON u.telegram_user_id=v.user_id
            LEFT JOIN table_seatings s ON s.visit_id=v.id AND s.venue_id=v.venue_id AND s.released_at IS NULL
            WHERE v.venue_id=? AND (s.id IS NOT NULL OR
                (v.operational_arrived_at IS NOT NULL AND v.operational_ended_at IS NULL))
            ORDER BY arrived_at, v.id
            """.trimIndent(),
            venue,
        ) { rs ->
            val id = rs.getLong("id")
            val seat = seats[id]
            val order = rs.longOrNull("order_id")
            val calls = seat?.let { activeCalls(c, venue, it.tableSessionId, order) }.orEmpty()
            OperationalVisit(
                id, rs.longOrNull("booking_id"), rs.intOrNull("display_number"), rs.getString("guest_name"),
                seat?.partySize ?: rs.intOrNull("party_size"), rs.instant("arrived_at")!!.toString(),
                rs.longOrNull("table_id"), seat, order,
                activeCallIds = calls.map { it.first },
                latestClosedOrderId = rs.longOrNull("closed_order_id"),
                billCallIds = calls.filter { it.second }.map { it.first },
            )
        }

    private fun arrive(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val bookingId = cmd.bookingId ?: throw NotFoundException()
        val now = clock.instant()
        val updated =
            c.write(
                """
                UPDATE bookings SET status='SEATED', seated_at=?, updated_at=CURRENT_TIMESTAMP,
                    seating_revision=seating_revision+1
                WHERE id=? AND venue_id=? AND status='CONFIRMED'
                """.trimIndent(),
                now,
                bookingId,
                venue,
            )
        if (updated != 1) conflict("Отметка прихода доступна только для подтверждённой брони.")
        GuestBookingRepository(dataSource).cancelPendingReminders(c, bookingId)
        val visit = checkNotNull(VisitRepository(dataSource).recordBookingSeatedVisit(c, bookingId, now, false))
        c.write("UPDATE visits SET operational_arrived_at=? WHERE id=? AND venue_id=?", now, visit.id, venue)
        return SeatingResult(visit.id)
    }

    private fun arriveWalkIn(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val now = clock.instant()
        val date = now.atZone(seatingZone(c, venue)).toLocalDate()
        return SeatingResult(
            c.insert(
                """
                INSERT INTO visits(venue_id, source, occurred_at, service_date, operational_arrived_at, operational_party_size)
                VALUES (?, 'WALK_IN', ?, ?, ?, ?)
                """.trimIndent(),
                venue,
                now,
                java.sql.Date.valueOf(date),
                now,
                party(cmd.partySize),
            ),
        )
    }

    private fun leaveUnseated(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val id = cmd.id ?: throw NotFoundException()
        if (c.rows(
                "SELECT id FROM orders WHERE venue_id=? AND operational_visit_id=? AND status='ACTIVE'",
                venue,
                id,
            ) { it.getLong(1) }.isNotEmpty()
        ) {
            conflict("Сначала завершите активный заказ этого посещения.")
        }
        val updated =
            c.write(
                """
                UPDATE visits SET operational_ended_at=?
                WHERE id=? AND venue_id=? AND operational_arrived_at IS NOT NULL
                    AND operational_ended_at IS NULL AND table_session_id IS NULL
                    AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.operational_visit_id=visits.id AND o.status='ACTIVE')
                """.trimIndent(),
                clock.instant(),
                id,
                venue,
            )
        if (updated != 1) conflict("Посещение уже завершено или требует освобождения стола.")
        return SeatingResult(id)
    }

    suspend fun availability(
        venue: Long,
        startValue: String?,
        party: Int,
    ): TableAvailability =
        transaction { c ->
            val rules = readSeatingRules(c, venue)
            val zone = seatingZone(c, venue)
            if (!rules.usePlan || !rules.guestTableChoice) {
                return@transaction TableAvailability(venue, zone.id, false, null, null, null, emptyList(), emptyList())
            }
            val start = localInstant(startValue, zone)
            val interval = reservationInterval(c, venue, start, rules)
            val publicTables =
                tables(c, venue).map { table ->
                    val prepared =
                        table.layout != null &&
                            halls(c, venue).any { hall ->
                                hall.id == table.hallId && hall.active && hall.planId != null
                            }
                    val reason =
                        if (!prepared) {
                            "Заведение уточняет схему и размещение этого стола."
                        } else {
                            availabilityReason(
                                c,
                                venue,
                                table.id,
                                interval,
                                guestPartySize = party,
                            )
                        }
                    table.copy(
                        state = if (reason == null) "AVAILABLE" else "UNAVAILABLE",
                        reason = reason,
                        seating = null,
                        nextBooking = null,
                        revision = 0,
                    )
                }
            TableAvailability(
                venue,
                zone.id,
                true,
                start.toString(),
                interval.end?.toString(),
                null,
                halls(c, venue).filter { it.active },
                publicTables.filter { it.active },
            )
        }

    suspend fun command(
        venue: Long,
        actor: Long,
        command: SeatingCommand,
        bookingTimeChanged: ((Connection, Long) -> Unit)? = null,
    ): SeatingResult = executeCommand(venue, actor, command, bookingTimeChanged)

    suspend fun bookingAvailability(
        venue: Long,
        actor: Long,
        bookingId: Long,
    ): TableAvailability =
        transaction { c ->
            authorizeSeating(c, venue, actor, true)
            val booking =
                bookings(c, venue).firstOrNull { it.id == bookingId && it.status in reservingStatuses }
                    ?: throw NotFoundException()
            val interval = bookingAssignmentInterval(c, venue, booking, readSeatingRules(c, venue))
            party(booking.partySize)
            val candidates =
                tables(c, venue).filter { it.active }.map { table ->
                    val reason = availabilityReason(c, venue, table.id, interval, booking.id)
                    table.copy(state = if (reason == null) "AVAILABLE" else "UNAVAILABLE", reason = reason)
                }
            TableAvailability(
                venue,
                seatingZone(c, venue).id,
                true,
                interval.start.toString(),
                interval.end?.toString(),
                null,
                halls(c, venue),
                candidates,
                booking.revision,
            )
        }

    internal suspend fun seatBookingArrival(
        venue: Long,
        actor: Long,
        bookingId: Long,
    ): SeatingResult =
        executeCommand(
            venue,
            actor,
            SeatingCommand(
                requestId = UUID.nameUUIDFromBytes("seat:$bookingId:$actor".toByteArray()).toString(),
                action = "SEAT",
                bookingId = bookingId,
            ),
            legacyBookingArrival = true,
        )

    private suspend fun executeCommand(
        venue: Long,
        actor: Long,
        command: SeatingCommand,
        bookingTimeChanged: ((Connection, Long) -> Unit)? = null,
        legacyBookingArrival: Boolean = false,
    ): SeatingResult =
        transaction { c ->
            checkpoint("BEFORE_LOCK", c)
            val settings = command.action in setOf("HALL", "TABLE", "RULES", "PLAN")
            val rules = lockSeatingRules(c, venue)
            authorizeSeating(c, venue, actor, settings)
            listOfNotNull(
                command.bookingId,
                command.id.takeIf { command.action in setOf("ASSIGN_BOOKING", "ASSIGN_BOOKING_TABLE") },
            ).distinct().sorted().forEach {
                    id ->
                c.rows("SELECT id FROM bookings WHERE id = ? AND venue_id = ? FOR UPDATE", id, venue) { it.getLong(1) }
            }
            checkpoint("LOCKED", c)
            var affected: Set<Long>? = null
            val outcome =
                idempotent(c, venue, actor, command) {
                    val tables = mutableSetOf<Long>()
                    val result =
                        when (command.action) {
                            "HALL" -> saveHall(c, venue, command)
                            "TABLE" -> saveTable(c, venue, command).also { tables += it.id }
                            "RULES" -> saveRules(c, venue, rules, command)
                            "MANUAL_BOOKING" -> createBooking(c, venue, null, actor, command, rules)
                            "ASSIGN_BOOKING", "ASSIGN_BOOKING_TABLE" ->
                                assignBooking(c, venue, actor, command, rules, bookingTimeChanged)
                            "ARRIVE" -> arrive(c, venue, command)
                            "ARRIVE_WALK_IN" -> arriveWalkIn(c, venue, command)
                            "LEAVE_VISIT" -> leaveUnseated(c, venue, command)
                            "SEAT" -> {
                                // Legacy arrival has no client version. Resolve it under the same booking lock;
                                // keep its original payload stable for exact replay of an already committed arrival.
                                val arrival =
                                    if (legacyBookingArrival) {
                                        val booking =
                                            bookings(c, venue).singleOrNull { it.id == command.bookingId }
                                                ?: throw NotFoundException()
                                        command.copy(revision = booking.revision)
                                    } else {
                                        command
                                    }
                                seat(c, venue, actor, arrival, rules, tables)
                            }
                            "EXTEND" -> extend(c, venue, command, rules)
                            "MOVE" -> move(c, venue, actor, command, rules, tables)
                            "PARTY_SIZE" -> changePartySize(c, venue, command)
                            "END_QR" -> endQr(c, venue, command, tables)
                            "RELEASE" -> release(c, venue, command, tables)
                            "PLAN" -> savePlan(c, venue, command)
                            else -> invalid("Неизвестная операция.")
                        }
                    audit.appendJson(
                        c,
                        actor,
                        "SEATING_${command.action}",
                        "venue",
                        venue,
                        buildJsonObject { put("id", result.id) },
                    )
                    checkpoint("BEFORE_COMMIT", c)
                    affected = tables
                    result
                }
            outcome to affected
        }.let { (result, tables) ->
            // A replay never enters the command block. An empty set only refreshes staff.
            if (tables != null) changes?.seatingCommitted(venue, tables)
            result
        }

    suspend fun guestBooking(
        venue: Long,
        actor: Long,
        command: SeatingCommand,
    ): SeatingResult =
        transaction { c ->
            checkpoint("BEFORE_LOCK", c)
            val rules = lockSeatingRules(c, venue)
            checkpoint("LOCKED", c)
            if (command.action != "GUEST_BOOKING") invalid("Неизвестная операция гостевого бронирования.")
            idempotent(c, venue, actor, command) {
                if (command.partySize == null || command.partySize !in 1..30) {
                    invalid("Количество гостей должно быть от 1 до 30.")
                }
                if (!rules.usePlan || !rules.guestTableChoice) {
                    conflict(
                        "Выбор стола выключен. Обновите форму и отправьте обычную заявку.",
                    )
                }
                val result = createBooking(c, venue, actor, actor, command, rules)
                audit.appendJson(
                    c,
                    actor,
                    "SEATING_GUEST_BOOKING",
                    "venue",
                    venue,
                    buildJsonObject { put("id", result.id) },
                )
                result
            }
        }

    private fun idempotent(
        c: Connection,
        venue: Long,
        actor: Long,
        command: SeatingCommand,
        execute: () -> SeatingResult,
    ): SeatingResult =
        seatingOperation(c, venue, actor, command.requestId, seatingJson.encodeToString(command), execute).result

    private fun saveHall(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val name =
            cmd.name?.trim()?.takeIf {
                it.isNotEmpty() && it.length <= 100
            } ?: invalid("Название зала: от 1 до 100 символов.")
        if (halls(c, venue).any { it.name == name && it.id != cmd.id }) {
            conflict("Зал с таким названием уже существует. Выберите другое название.")
        }
        if (cmd.id == null) {
            return SeatingResult(
                c.insert(
                    "INSERT INTO venue_halls(venue_id, name, is_active) VALUES (?,?,?)",
                    venue,
                    name,
                    cmd.active ?: true,
                ),
            )
        }
        val old = halls(c, venue).singleOrNull { it.id == cmd.id } ?: throw NotFoundException()
        revision(old.revision, cmd.revision)
        if (cmd.active == false) {
            tables(c, venue).filter { it.hallId == old.id }.forEach { table -> requireNoObligations(c, table.id) }
        }
        c.write(
            """
            UPDATE venue_halls SET name = ?, is_active = ?, revision = revision + 1 WHERE id = ? AND venue_id =
            ?
            """.trimIndent(),
            name,
            cmd.active ?: old.active,
            old.id,
            venue,
        )
        return SeatingResult(old.id, old.revision + 1)
    }

    private fun saveTable(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val table = lockTables(c, venue, listOf(cmd.id ?: throw NotFoundException())).single()
        revision(table.revision, cmd.revision)
        if (cmd.number == null || cmd.number <= 0) invalid("Укажите положительный номер стола.")
        if (cmd.capacity != null && cmd.capacity !in 1..1000) {
            invalid(
                "Вместимость: от 1 до 1000 гостей или неизвестна.",
            )
        }
        if (cmd.hallId != null &&
            halls(c, venue).none {
                it.id == cmd.hallId && it.active
            }
        ) {
            invalid("Выберите действующий зал своего заведения.")
        }
        if (cmd.active == false) requireNoObligations(c, table.id)
        if (tables(
                c,
                venue,
            ).any { it.id != table.id && it.number == cmd.number }
        ) {
            conflict("Этот номер стола уже занят.")
        }
        cmd.layout?.let { layout ->
            if (cmd.hallId == null ||
                listOf(layout.x, layout.y, layout.width, layout.height, layout.rotation).any {
                    !it.isFinite()
                } ||
                layout.width !in 0.02..1.0 || layout.height !in 0.02..1.0 ||
                layout.x !in 0.0..1.0 || layout.y !in 0.0..1.0 ||
                layout.rotation !in -360.0..360.0 || layout.shape !in setOf("RECTANGLE", "ELLIPSE")
            ) {
                invalid("Проверьте положение, размер и форму стола.")
            }
        }
        c.write(
            """
            UPDATE venue_tables SET table_number = ?, capacity = ?, hall_id = ?, is_active = ?, layout_x = ?,
            layout_y = ?, layout_width = ?, layout_height = ?, layout_rotation = ?, layout_shape = ?,
            seating_revision = seating_revision + 1 WHERE id = ? AND venue_id = ?
            """.trimIndent(),
            cmd.number,
            cmd.capacity,
            cmd.hallId,
            cmd.active ?: table.active,
            cmd.layout?.x,
            cmd.layout?.y,
            cmd.layout?.width,
            cmd.layout?.height,
            cmd.layout?.rotation ?: 0.0,
            cmd.layout?.shape ?: "RECTANGLE",
            table.id,
            venue,
        )
        return SeatingResult(table.id, table.revision + 1)
    }

    private fun saveRules(
        c: Connection,
        venue: Long,
        old: SeatingRules,
        cmd: SeatingCommand,
    ): SeatingResult {
        revision(old.revision, cmd.revision)
        val rules = cmd.rules ?: invalid("Укажите правила посадки.")
        if (rules.durationMinutes !in 15..1440 || rules.bufferMinutes !in 0..240) {
            invalid(
                "Длительность: 15–1440 минут; перерыв: 0–240 минут.",
            )
        }
        if (rules.guestTableChoice && rules.usePlan) {
            if ((!old.usePlan || !old.guestTableChoice) &&
                bookings(c, venue).any {
                    it.tableId == null && it.status in setOf("CONFIRMED", "SEATED")
                }
            ) {
                conflict("Назначьте столы подтверждённым броням перед включением гостевого выбора.")
            }
            val active = tables(c, venue).filter { it.active }
            val halls = halls(c, venue)
            if (active.isEmpty() ||
                active.any {
                    it.capacity == null || it.layout == null ||
                        halls.none {
                                h ->
                            h.id == it.hallId && h.active && h.planId != null
                        }
                }
            ) {
                conflict("Настройте вместимость, зал, изображение и маркеры всех действующих столов.")
            }
            if (c.rows("SELECT COUNT(*) FROM venue_booking_hours WHERE venue_id = ?", venue) {
                    it.getInt(1)
                }.single() == 0
            ) {
                conflict("Сначала настройте рабочее расписание заведения.")
            }
        }
        c.write(
            """
            UPDATE venue_seating_rules SET use_plan = ?, guest_table_choice = ?, limit_duration = ?,
            duration_minutes = ?, buffer_minutes = ?, revision = revision + 1 WHERE venue_id = ?
            """.trimIndent(),
            rules.usePlan,
            rules.guestTableChoice && rules.usePlan,
            rules.limitDuration,
            rules.durationMinutes,
            rules.bufferMinutes,
            venue,
        )
        return SeatingResult(venue, old.revision + 1)
    }

    private fun createBooking(
        c: Connection,
        venue: Long,
        guest: Long?,
        actor: Long,
        cmd: SeatingCommand,
        rules: SeatingRules,
    ): SeatingResult {
        val start = localInstant(cmd.localStart, seatingZone(c, venue))
        if (start <= clock.instant()) invalid("Выберите будущее время бронирования.")
        val party = party(cmd.partySize)
        val table = cmd.tableId
        if (guest == null && rules.guestTableChoice && table == null) {
            conflict("Назначьте доступный стол для подтверждённой брони.")
        }
        if (guest != null && table != null &&
            tables(c, venue).none {
                it.id == table && it.layout != null &&
                    halls(c, venue).any {
                            hall ->
                        hall.id == it.hallId && hall.active && hall.planId != null
                    }
            }
        ) {
            conflict("Схема стола изменилась. Обновите доступность.")
        }
        val end = cmd.localEnd?.let { localInstant(it, seatingZone(c, venue)) }
        if (guest != null && end != null) invalid("Гостевой интервал задаётся правилами заведения.")
        val window =
            if (guest != null && table == null) {
                requireGuestStart(c, venue, start, seatingZone(c, venue))
            } else {
                null
            }
        val interval = reservationInterval(c, venue, start, rules, end, cmd.shorterVisitAcknowledged, window)
        if (table != null) {
            lockTables(c, venue, listOf(table))
            availabilityReason(
                c,
                venue,
                table,
                interval,
                guestPartySize = party.takeIf { guest != null },
            )?.let(::conflict)
        }
        val name =
            if (guest == null) {
                cmd.name?.trim()?.takeIf {
                    it.isNotBlank() && it.length <= 100
                } ?: invalid("Укажите имя или обозначение гостя.")
            } else {
                null
            }
        if ((cmd.phone?.length ?: 0) > 40 || (cmd.comment?.length ?: 0) > 500) {
            invalid(
                "Телефон: до 40 символов; комментарий: до 500.",
            )
        }
        val hold =
            c.rows("SELECT hold_minutes FROM venue_booking_settings WHERE venue_id = ?", venue) {
                it.getInt(1)
            }.singleOrNull() ?: com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository.DEFAULT_HOLD_MINUTES
        val date = java.sql.Date.valueOf(interval.date)
        val number =
            c.rows(
                """
                SELECT COALESCE(MAX(display_number), 0) + 1 FROM bookings WHERE venue_id = ? AND display_date = ?
                """.trimIndent(),
                venue,
                date,
            ) {
                it.getInt(1)
            }.single()
        val id =
            c.insert(
                """
                INSERT INTO bookings(venue_id, user_id, scheduled_at, party_size, comment, status, display_date,
                display_number, arrival_deadline_at, table_id, agreed_end_at, duration_minutes, buffer_minutes,
                booking_source, created_by_user_id, offline_guest_name, offline_guest_phone, venue_confirmed_at,
                open_period_agreed)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
                venue,
                guest,
                start,
                party,
                cmd.comment?.trim(),
                if (guest == null) "CONFIRMED" else "PENDING",
                date,
                number,
                start.plusSeconds(
                    hold * 60L,
                ),
                table,
                interval.end,
                interval.duration,
                interval.buffer,
                if (guest == null) "STAFF" else "GUEST",
                actor,
                name,
                cmd.phone?.trim()?.takeIf {
                    it.isNotBlank()
                },
                if (guest == null) clock.instant() else null,
                interval.openPeriodAgreed,
            )
        return SeatingResult(id)
    }

    private fun assignBooking(
        c: Connection,
        venue: Long,
        actor: Long,
        cmd: SeatingCommand,
        rules: SeatingRules,
        bookingTimeChanged: ((Connection, Long) -> Unit)?,
    ): SeatingResult {
        authorizeSeating(c, venue, actor, true)
        val booking = bookings(c, venue).singleOrNull { it.id == cmd.id } ?: throw NotFoundException()
        revision(booking.revision, cmd.revision)
        if (booking.status !in reservingStatuses) conflict("Эта бронь уже завершена.")
        val table = cmd.tableId ?: invalid("Выберите стол.")
        if (cmd.action == "ASSIGN_BOOKING_TABLE") {
            if (cmd.localStart != null || cmd.localEnd != null || cmd.partySize != null) {
                invalid("При назначении стола условия брони не редактируются.")
            }
            validateAssignment(c, venue, booking, table, rules)
            if (table == booking.tableId) conflict("Этот стол уже назначен. Выберите другой стол.")
            c.write(
                "UPDATE bookings SET table_id = ?, seating_revision = seating_revision + 1, " +
                    "updated_at = CURRENT_TIMESTAMP WHERE id = ? AND venue_id = ?",
                table,
                booking.id,
                venue,
            )
            return SeatingResult(booking.id, booking.revision + 1)
        }
        lockTables(c, venue, listOfNotNull(table, booking.tableId))
        val start =
            cmd.localStart?.let { localInstant(it, seatingZone(c, venue)) } ?: Instant.parse(booking.scheduledAt)
        val end =
            cmd.localEnd?.let { localInstant(it, seatingZone(c, venue)) } ?: booking.agreedEndAt?.let { old ->
                Instant.parse(old).plus(Duration.between(Instant.parse(booking.scheduledAt), start))
            }
        val existingOpen = booking.agreedEndAt == null && booking.openPeriodAgreed
        if (end == null && !existingOpen) {
            conflict("У этой записи нет сохранённого окончания. Укажите согласованное окончание.")
        }
        val appliedRules =
            if (booking.agreedEndAt == null && !existingOpen) {
                rules
            } else {
                snapshotRules(
                    c,
                    "bookings",
                    booking.id,
                    rules,
                )
            }
        val interval =
            if (existingOpen && end == null && start == Instant.parse(booking.scheduledAt)) {
                savedBookingInterval(c, venue, start, null, true, appliedRules)
            } else {
                reservationInterval(
                    c,
                    venue,
                    start,
                    appliedRules,
                    end,
                    cmd.shorterVisitAcknowledged,
                    shiftedAgreement = cmd.localEnd == null,
                )
            }
        if (existingOpen && end == null && interval.end != null) {
            conflict(
                "Для нового времени открытый период недоступен. Выберите круглосуточный интервал.",
            )
        }
        availabilityReason(
            c,
            venue,
            table,
            interval,
            booking.id,
        )?.let(::conflict)
        val old =
            c.rows("SELECT arrival_deadline_at, display_date, display_number FROM bookings WHERE id = ?", booking.id) {
                Triple(
                    it.instant("arrival_deadline_at"),
                    it.getDate("display_date")?.toLocalDate(),
                    it.intOrNull("display_number"),
                )
            }.single()
        val date = java.sql.Date.valueOf(interval.date)
        val number =
            if (old.second == interval.date && old.third != null) {
                old.third
            } else {
                c.rows(
                    "SELECT COALESCE(MAX(display_number),0)+1 FROM bookings WHERE venue_id = ? AND display_date = ?",
                    venue,
                    date,
                ) {
                    it.getInt(1)
                }.single()
            }
        val changed = start != Instant.parse(booking.scheduledAt)
        c.write(
            """
            UPDATE bookings SET table_id = ?, party_size = ?, scheduled_at = ?, agreed_end_at = ?, duration_minutes = ?,
            buffer_minutes = ?, display_date = ?, display_number = ?, arrival_deadline_at = ?, status = ?,
            last_rescheduled_at = COALESCE(?, last_rescheduled_at), last_guest_confirmation_at = CASE WHEN ? THEN NULL ELSE
            last_guest_confirmation_at END, open_period_agreed = ?, seating_revision = seating_revision + 1, updated_at =
            CURRENT_TIMESTAMP WHERE id = ? AND venue_id = ?
            """.trimIndent(),
            table,
            party(
                cmd.partySize ?: booking.partySize,
            ),
            start, interval.end, interval.duration, interval.buffer, date, number,
            old.first?.plus(Duration.between(Instant.parse(booking.scheduledAt), start)),
            if (changed && booking.source == "GUEST") "CHANGED" else booking.status,
            if (changed) clock.instant() else null,
            changed,
            interval.openPeriodAgreed,
            booking.id,
            venue,
        )
        if (changed && booking.source == "GUEST") bookingTimeChanged?.invoke(c, booking.id)
        return SeatingResult(booking.id, booking.revision + 1)
    }

    internal fun validateConfirmationTable(
        c: Connection,
        venue: Long,
        bookingId: Long,
        table: Long,
        expectedRevision: Long?,
        rules: SeatingRules,
    ) {
        val booking = bookings(c, venue).firstOrNull { it.id == bookingId } ?: throw NotFoundException()
        revision(booking.revision, expectedRevision)
        validateAssignment(c, venue, booking, table, rules)
    }

    private fun validateAssignment(
        c: Connection,
        venue: Long,
        booking: TableBookingDto,
        table: Long,
        rules: SeatingRules,
    ) {
        lockTables(c, venue, listOfNotNull(table, booking.tableId))
        val interval = bookingAssignmentInterval(c, venue, booking, rules)
        party(booking.partySize)
        availabilityReason(c, venue, table, interval, booking.id)?.let(::conflict)
    }

    private fun bookingAssignmentInterval(
        c: Connection,
        venue: Long,
        booking: TableBookingDto,
        rules: SeatingRules,
    ): AgreedInterval {
        if (booking.partySize == null) conflict("Число гостей неизвестно. Уточните его в условиях этой брони.")
        val start = Instant.parse(booking.scheduledAt)
        val end = booking.agreedEndAt?.let(Instant::parse)
        val snapshot = snapshotRules(c, "bookings", booking.id, rules)
        return savedBookingInterval(c, venue, start, end, booking.openPeriodAgreed, snapshot)
    }

    private fun seat(
        c: Connection,
        venue: Long,
        actor: Long,
        cmd: SeatingCommand,
        rules: SeatingRules,
        affected: MutableSet<Long>,
    ): SeatingResult {
        cmd.bookingId?.let { id ->
            val currentRevision =
                c.rows(
                    "SELECT seating_revision FROM bookings WHERE id = ? AND venue_id = ?",
                    id, venue,
                ) { it.getLong(1) }.singleOrNull() ?: throw NotFoundException()
            revision(currentRevision, cmd.revision)
        }
        val booking =
            cmd.bookingId?.let {
                    id ->
                bookings(c, venue).singleOrNull { it.id == id } ?: throw NotFoundException()
            }
        val arrivedVisit =
            booking?.let {
                c.rows(
                    """
                    SELECT id FROM visits WHERE venue_id=? AND booking_id=? AND operational_arrived_at IS NOT NULL
                      AND operational_ended_at IS NULL AND table_session_id IS NULL FOR UPDATE
                    """.trimIndent(),
                    venue,
                    it.id,
                ) { rs -> rs.getLong(1) }.singleOrNull()
            }
        val walkIn =
            cmd.id?.takeIf { booking == null }?.let {
                c.rows(
                    """
                    SELECT id, operational_party_size FROM visits
                    WHERE venue_id=? AND id=? AND booking_id IS NULL AND table_session_id IS NULL
                        AND operational_arrived_at IS NOT NULL AND operational_ended_at IS NULL FOR UPDATE
                    """.trimIndent(),
                    venue, it,
                ) { rs -> rs.getLong(1) to rs.intOrNull("operational_party_size") }.singleOrNull()
                    ?: throw NotFoundException()
            }
        if (booking != null && booking.status != "CONFIRMED" && arrivedVisit == null) {
            conflict(
                "Посадка доступна только для подтверждённой брони.",
            )
        }
        if (booking != null) {
            val changesParty = cmd.partySize != null && cmd.partySize != booking.partySize
            val changesEnd =
                cmd.localEnd != null &&
                    localInstant(cmd.localEnd, seatingZone(c, venue)) != booking.agreedEndAt?.let(Instant::parse)
            if (changesParty || changesEnd) {
                conflict(
                    "Посадка сохраняет число гостей и окончание из брони. " +
                        "Сначала измените условия брони с владельцем или управляющим.",
                )
            }
        }
        val table = cmd.tableId ?: booking?.tableId ?: invalid("Выберите стол для посадки.")
        if (booking?.tableId != null && booking.tableId != table) {
            conflict("Сначала измените назначенный стол в брони.")
        }
        lockTables(c, venue, listOfNotNull(table, booking?.tableId))
        if ((arrivedVisit != null || walkIn != null) && cmd.reconcileLegacySession) {
            conflict("Для текущего посещения выберите стол без прежнего активного сеанса.")
        }
        val now = clock.instant()
        val end =
            if (booking?.agreedEndAt != null) {
                Instant.parse(booking.agreedEndAt)
            } else {
                cmd.localEnd?.let {
                    localInstant(it, seatingZone(c, venue))
                }
            }
        val appliedRules = if (booking == null) rules else snapshotRules(c, "bookings", booking.id, rules)
        val savedOpenPeriod =
            booking != null && end == null &&
                booking.openPeriodAgreed
        if (booking != null && end == null && !savedOpenPeriod) {
            conflict("У этой записи нет сохранённого окончания. Для посадки уточните условия брони.")
        }
        val interval =
            if (savedOpenPeriod) {
                savedBookingInterval(c, venue, now, null, true, appliedRules)
            } else {
                agreedInterval(
                    c,
                    venue,
                    now,
                    end,
                    appliedRules,
                    booking != null || cmd.shorterVisitAcknowledged,
                    allowOpenEnd = true,
                )
            }
        val party = party(booking?.partySize ?: walkIn?.second ?: cmd.partySize)
        val legacy =
            if (cmd.reconcileLegacySession) {
                c.rows(
                    """
                    SELECT s.id FROM table_sessions s WHERE s.venue_id = ? AND s.table_id = ? AND NOT EXISTS (SELECT 1
                    FROM table_seatings x WHERE x.table_session_id = s.id) AND s.status='ACTIVE' AND s.ended_at IS NULL
                    AND (s.expires_at > ? OR ($pendingQrWork)) ORDER BY s.id FOR UPDATE
                    """.trimIndent(),
                    venue,
                    table,
                    now,
                ) { it.getLong(1) }.let {
                        ids ->
                    if (ids.size != 1) {
                        conflict(
                            "Нельзя однозначно связать старые сеансы. Сначала завершите лишние активные " +
                                "заказы штатным действием.",
                        )
                    }
                    if (cmd.expectedSessionId != ids.single()) {
                        conflict("Обслуживание за столом изменилось. Откройте стол заново.")
                    }
                    ids.single()
                }
            } else {
                if (cmd.expectedSessionId != null) conflict("Сначала подтвердите, что это та же компания.")
                null
            }
        if (legacy != null && c.rows(
                """
                SELECT COUNT(*) FROM orders WHERE table_id = ? AND table_session_id IS NULL AND status = 'ACTIVE'
                """.trimIndent(),
                table,
            ) {
                it.getInt(1)
            }.single() > 0
        ) {
            conflict("Найден заказ без сеанса. Завершите его штатным действием перед сверкой посадки.")
        }
        availabilityReason(c, venue, table, interval, booking?.id, reconciledSession = legacy)?.let(::conflict)
        val session =
            legacy ?: c.insert(
                """
                INSERT INTO table_sessions(venue_id, table_id, started_at, last_activity_at, expires_at, status)
                VALUES (?, ?, ?, ?, ?,'ACTIVE')
                """.trimIndent(),
                venue, table, now, now, Instant.parse("9999-12-31T00:00:00Z"),
            )
        if (legacy != null) {
            c.write(
                "UPDATE table_sessions SET status = 'ACTIVE', ended_at = NULL, expires_at = ? WHERE id = ?",
                Instant.parse("9999-12-31T00:00:00Z"),
                legacy,
            )
        }
        val guest =
            booking?.let {
                c.rows("SELECT user_id FROM bookings WHERE id = ?", it.id) { r -> r.longOrNull("user_id") }.single()
            }
        if (booking != null) {
            c.write(
                """
                UPDATE bookings SET status='SEATED', seated_at=COALESCE(seated_at,?), table_id=?,
                    seating_revision=seating_revision+1 WHERE id=? AND venue_id=?
                """.trimIndent(),
                now,
                table,
                booking.id,
                venue,
            )
            GuestBookingRepository(dataSource).cancelPendingReminders(c, booking.id)
        }
        val existingVisit = legacy?.let { reconcileVisit(c, venue, it, booking?.id, guest) }
        if (existingVisit != null && booking != null) {
            c.write(
                """
                UPDATE visits SET booking_id = ?, source = 'MERGED'
                WHERE id = ? AND booking_id IS NULL
                """.trimIndent(),
                booking.id,
                existingVisit,
            )
        }
        val visit =
            arrivedVisit ?: walkIn?.first ?: existingVisit ?: c.insert(
                """
                INSERT INTO visits(venue_id, user_id, booking_id, table_session_id, source, occurred_at,
                service_date) VALUES (?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
                venue,
                guest,
                booking?.id,
                session,
                if (booking == null) "WALK_IN" else "BOOKING_SEATED",
                now,
                java.sql.Date.valueOf(interval.date),
            )
        c.write(
            """
            UPDATE visits SET table_session_id=?, operational_arrived_at=COALESCE(operational_arrived_at,?)
            WHERE id=? AND venue_id=?
            """.trimIndent(),
            session,
            now,
            visit,
            venue,
        )
        c.write(
            """
            UPDATE orders SET table_id=?, table_session_id=?
            WHERE venue_id=? AND operational_visit_id=? AND status='ACTIVE' AND table_session_id IS NULL
            """.trimIndent(),
            table,
            session,
            venue,
            visit,
        )
        val id =
            c.insert(
                """
                INSERT INTO table_seatings(venue_id, table_id, visit_id, booking_id, table_session_id, party_size,
                started_at, agreed_end_at, duration_minutes, buffer_minutes, created_by_user_id) VALUES (?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
                venue,
                table,
                visit,
                booking?.id,
                session,
                party,
                now,
                interval.end,
                interval.duration,
                interval.buffer,
                actor,
            )
        affected += table
        return SeatingResult(id)
    }

    private fun extend(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
        rules: SeatingRules,
    ): SeatingResult {
        val seat = requireSeating(c, venue, cmd)
        lockTables(c, venue, listOf(seat.tableId))
        val end = localInstant(cmd.localEnd, seatingZone(c, venue))
        val oldEnd = seat.agreedEndAt?.let(Instant::parse)
        if (oldEnd != null && end <= oldEnd || end <= clock.instant()) invalid("Укажите более позднее окончание.")
        val interval =
            agreedInterval(
                c,
                venue,
                Instant.parse(seat.startedAt),
                end,
                snapshotRules(c, "table_seatings", seat.id, rules),
                true,
            )
        val tableArrival =
            c.rows(
                "SELECT MAX(moved_at) AS arrived_at FROM table_seating_moves WHERE seating_id = ? AND to_table_id = ?",
                seat.id,
                seat.tableId,
            ) { it.instant("arrived_at") }.single() ?: interval.start
        // Keep the visit's original start and rule snapshots, but do not reoccupy the destination before MOVE.
        availabilityReason(
            c,
            venue,
            seat.tableId,
            interval.copy(start = maxOf(interval.start, tableArrival)),
            seat.bookingId,
            seat.id,
        )?.let(::conflict)
        c.write("UPDATE table_seatings SET agreed_end_at = ?, revision = revision + 1 WHERE id = ?", end, seat.id)
        if (seat.bookingId != null) {
            c.write(
                """
                UPDATE bookings SET agreed_end_at = ?, open_period_agreed = FALSE, seating_revision = seating_revision + 1
                WHERE id = ?
                """.trimIndent(),
                end,
                seat.bookingId,
            )
        }
        return SeatingResult(seat.id, seat.revision + 1)
    }

    private fun reconcileVisit(
        c: Connection,
        venue: Long,
        session: Long,
        booking: Long?,
        guest: Long?,
    ): Long? {
        val visits =
            c.rows(
                """
                SELECT id, user_id, booking_id, table_session_id FROM visits
                WHERE venue_id = ? AND (table_session_id = ? OR booking_id = ?) ORDER BY id FOR UPDATE
                """.trimIndent(),
                venue,
                session,
                booking,
            ) { rs ->
                LegacyVisit(
                    rs.getLong("id"),
                    rs.longOrNull("user_id"),
                    rs.longOrNull("booking_id"),
                    rs.longOrNull("table_session_id"),
                )
            }
        if (booking == null) {
            if (visits.size > 1) conflict("Требует сверки: в прежнем сеансе несколько визитов. История не изменена.")
            return visits.singleOrNull()?.id
        }
        val exact = visits.filter { it.booking == booking }
        if (exact.size == 1 && exact.single().session == session && exact.single().guest == guest) {
            return exact.single().id
        }
        // NULL guest identity cannot establish that two offline records describe the same person.
        val matching = visits.filter { it.session == session && it.guest == guest && it.booking == null }
        if (exact.isNotEmpty() || guest == null || matching.size != 1) {
            conflict("Требует сверки: связь гостя, брони и прежнего визита не подтверждена. История не изменена.")
        }
        return matching.single().id
    }

    private data class LegacyVisit(val id: Long, val guest: Long?, val booking: Long?, val session: Long?)

    private fun move(
        c: Connection,
        venue: Long,
        actor: Long,
        cmd: SeatingCommand,
        rules: SeatingRules,
        affected: MutableSet<Long>,
    ): SeatingResult {
        val seat = requireSeating(c, venue, cmd)
        val target = cmd.tableId ?: invalid("Выберите новый стол.")
        if (target == seat.tableId) invalid("Выберите другой стол.")
        lockTables(c, venue, listOf(seat.tableId, target))
        val now = clock.instant()
        val end = seat.agreedEndAt?.let(Instant::parse)
        if (end != null && end <= now) conflict("Сначала согласуйте новое окончание просроченного визита.")
        val interval =
            agreedInterval(
                c,
                venue,
                now,
                end,
                snapshotRules(c, "table_seatings", seat.id, rules),
                explicitShort = true,
                allowOpenEnd = true,
                preserveOpenEnd = end == null,
            )
        availabilityReason(c, venue, target, interval, seat.bookingId)?.let(::conflict)
        // Locks follow table -> session -> tab -> order; closed financial snapshots are never rewritten.
        lockSeatingContext(c, seat.tableSessionId)
        c.rows(
            "SELECT id FROM orders WHERE table_session_id = ? ORDER BY id FOR UPDATE",
            seat.tableSessionId,
        ) { it.getLong(1) }
        val calls =
            c.rows(
                """
                SELECT id, table_id FROM staff_calls WHERE venue_id = ? AND table_session_id = ?
                AND status IN ('NEW','ACK') ORDER BY id FOR UPDATE
                """.trimIndent(),
                venue,
                seat.tableSessionId,
            ) { it.getLong(1) to it.getLong(2) }
        for ((call, previousTable) in calls) {
            c.write("UPDATE staff_calls SET table_id = ? WHERE id = ?", target, call)
            audit.appendJson(
                c,
                actor,
                "STAFF_CALL_MOVED",
                "staff_call",
                call,
                buildJsonObject {
                    put("fromTableId", previousTable)
                    put("toTableId", target)
                    put("tableSessionId", seat.tableSessionId)
                },
            )
        }
        c.write("UPDATE table_sessions SET table_id = ? WHERE id = ?", target, seat.tableSessionId)
        c.write(
            "UPDATE orders SET table_id = ? WHERE table_session_id = ? AND status = 'ACTIVE'",
            target,
            seat.tableSessionId,
        )
        c.write("UPDATE table_seatings SET table_id = ?, revision = revision + 1 WHERE id = ?", target, seat.id)
        c.write(
            """
            INSERT INTO table_seating_moves(seating_id, from_table_id, to_table_id, actor_user_id, moved_at)
            VALUES (?, ?, ?, ?, ?)
            """.trimIndent(),
            seat.id,
            seat.tableId,
            target,
            actor,
            now,
        )
        if (seat.bookingId != null) {
            c.write(
                "UPDATE bookings SET table_id = ?, seating_revision = seating_revision + 1 WHERE id = ?",
                target,
                seat.bookingId,
            )
        }
        affected += seat.tableId
        affected += target
        return SeatingResult(seat.id, seat.revision + 1)
    }

    private fun changePartySize(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val seat = requireSeating(c, venue, cmd)
        if (cmd.tableId != seat.tableId) conflict("Гости уже пересели. Проверьте стол.")
        val table = lockTables(c, venue, listOf(seat.tableId)).single()
        val count = party(cmd.partySize)
        if (!table.active || table.hallId != null && halls(c, venue).none { it.id == table.hallId && it.active }) {
            conflict("Стол или зал отключён.")
        }
        if (table.capacity != null && count > table.capacity) {
            conflict("За столом мест: ${table.capacity}. Выберите более вместительный стол.")
        }
        val changed =
            c.write(
                "UPDATE table_seatings SET party_size=?, revision=revision+1 " +
                    "WHERE id=? AND venue_id=? AND released_at IS NULL AND revision=?",
                count,
                seat.id,
                venue,
                seat.revision,
            )
        if (changed != 1) conflict("Посадка изменилась. Проверьте число гостей.")
        return SeatingResult(seat.id, seat.revision + 1)
    }

    private fun endQr(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
        affected: MutableSet<Long>,
    ): SeatingResult {
        val table = cmd.tableId ?: throw NotFoundException()
        val session = cmd.id ?: throw NotFoundException()
        lockTables(c, venue, listOf(table))
        if (c.rows(
                """
                SELECT s.id FROM table_sessions s WHERE s.id=? AND s.table_id=? AND s.venue_id=?
                AND s.status='ACTIVE' AND s.ended_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM table_seatings x WHERE x.table_session_id=s.id)
                FOR UPDATE
                """.trimIndent(),
                session,
                table,
                venue,
            ) { it.getLong(1) }.isEmpty()
        ) {
            conflict("Посещение уже завершено или отмечена посадка. Обновите стол.")
        }
        lockSeatingContext(c, session)
        finishSession(c, venue, session, cmd.expectedSessionId)
        affected += table
        return SeatingResult(session)
    }

    private fun finishSession(
        c: Connection,
        venue: Long,
        session: Long,
        expectedSessionId: Long?,
    ) {
        if (expectedSessionId != null && session != expectedSessionId) {
            conflict("Посещение изменилось. Откройте стол заново.")
        }
        val orders =
            c.rows(
                "SELECT status FROM orders WHERE table_session_id = ? ORDER BY id FOR UPDATE",
                session,
            ) {
                it.getString(1)
            }
        if (orders.any {
                it == "ACTIVE"
            }
        ) {
            conflict(
                "Сначала завершите активный заказ штатным действием. Освобождение не " +
                    "является оплатой и не списывает долг.",
            )
        }
        if (expectedSessionId != null) AccountingRepository(dataSource).requireServiceSettled(c, venue, session)
        val hasSplitDebt =
            c.rows(
                """
                SELECT 1 FROM orders o JOIN order_tab_settlement_locks s ON s.order_id=o.id
                JOIN venue_accounting_shifts sh ON sh.id=o.accounting_shift_id AND sh.venue_id=o.venue_id
                WHERE o.venue_id=? AND o.table_session_id=? AND s.fully_paid=FALSE AND sh.status='OPEN'
                LIMIT 1
                """.trimIndent(),
                venue,
                session,
            ) { it.getInt(1) }.isNotEmpty()
        if (hasSplitDebt) conflict("Сначала оплатите остаток по отдельным счетам посещения.")
        val calls =
            c.rows(
                "SELECT COUNT(*) FROM staff_calls WHERE table_session_id = ? AND status IN ('NEW','ACK')",
                session,
            ) {
                it.getInt(1)
            }.single()
        if (calls > 0) conflict("Сначала завершите активные вызовы сотрудника.")
        val now = clock.instant()
        c.write("UPDATE table_sessions SET status = 'ENDED', ended_at = ? WHERE id = ?", now, session)
        c.write(
            "UPDATE tab SET status = 'CLOSED' WHERE table_session_id = ? AND status = 'ACTIVE'",
            session,
        )
        c.write(
            "DELETE FROM tab_invite WHERE tab_id IN (SELECT id FROM tab WHERE table_session_id = ?)",
            session,
        )
    }

    private fun release(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
        affected: MutableSet<Long>,
    ): SeatingResult {
        val seat = requireSeating(c, venue, cmd)
        lockTables(c, venue, listOf(seat.tableId))
        lockSeatingContext(c, seat.tableSessionId)
        finishSession(c, venue, seat.tableSessionId, cmd.expectedSessionId)
        val now = clock.instant()
        c.write("UPDATE table_seatings SET released_at = ?, revision = revision + 1 WHERE id = ?", now, seat.id)
        c.write(
            """
            UPDATE visits SET operational_arrived_at=COALESCE(operational_arrived_at,?), operational_ended_at=?
            WHERE id=? AND venue_id=?
            """.trimIndent(),
            Instant.parse(seat.startedAt),
            now,
            seat.visitId,
            venue,
        )
        affected += seat.tableId
        return SeatingResult(seat.id, seat.revision + 1)
    }

    private fun savePlan(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingResult {
        val hall = halls(c, venue).singleOrNull { it.id == cmd.id } ?: throw NotFoundException()
        revision(hall.revision, cmd.revision)
        if (!cmd.confirmPlanReplacement) invalid("Проверьте предпросмотр и подтвердите новую схему.")
        if (c.rows(
                """
                SELECT id FROM hall_plan_media WHERE id = ? AND hall_id = ? AND venue_id = ? AND status = 'READY'
                """.trimIndent(),
                cmd.planId,
                hall.id,
                venue,
            ) {
                it.getString(1)
            }.isEmpty()
        ) {
            throw NotFoundException()
        }
        c.write("UPDATE venue_halls SET plan_id = ?, revision = revision + 1 WHERE id = ?", cmd.planId, hall.id)
        // Replacement must never silently reuse the old image's geometry.
        c.write(
            """
            UPDATE venue_tables SET layout_x = NULL, layout_y = NULL, layout_width = NULL, layout_height = NULL,
            seating_revision = seating_revision + 1 WHERE hall_id = ?
            """.trimIndent(),
            hall.id,
        )
        c.write(
            """
            UPDATE venue_seating_rules SET guest_table_choice = FALSE, revision = revision + 1 WHERE venue_id =
            ?
            """.trimIndent(),
            venue,
        )
        return SeatingResult(hall.id, hall.revision + 1)
    }

    private fun preparationUntil(
        c: Connection,
        venue: Long,
        table: Long,
        start: Instant,
        end: Instant?,
        nextBuffer: Int,
    ): Instant? =
        c.rows(
            """
            SELECT released_at AS freed_at, buffer_minutes FROM table_seatings
            WHERE venue_id = ? AND table_id = ? AND released_at > ?
            UNION ALL
            SELECT m.moved_at AS freed_at, s.buffer_minutes FROM table_seating_moves m
            JOIN table_seatings s ON s.id = m.seating_id
            WHERE s.venue_id = ? AND m.from_table_id = ? AND m.moved_at > ?
            """.trimIndent(),
            venue,
            table,
            start.minusSeconds(240 * 60L),
            venue,
            table,
            start.minusSeconds(240 * 60L),
        ) { rs -> rs.instant("freed_at")!! to rs.getInt("buffer_minutes") }
            .mapNotNull { (freed, buffer) ->
                val until = freed.plusSeconds(maxOf(buffer, nextBuffer) * 60L)
                until.takeIf { start < until && (end == null || end > freed) }
            }.maxOrNull()

    private fun preparationReason(
        c: Connection,
        venue: Long,
        until: Instant,
    ): String =
        "Стол освобождён. Подготовка до ${until.atZone(seatingZone(c, venue)).toLocalDateTime()}. " +
            "Выберите более позднее время или другой стол."

    internal fun availabilityReason(
        c: Connection,
        venue: Long,
        tableId: Long,
        interval: AgreedInterval,
        skipBooking: Long? = null,
        skipSeating: Long? = null,
        reconciledSession: Long? = null,
        guestPartySize: Int? = null,
    ): String? {
        val table = tables(c, venue).singleOrNull { it.id == tableId } ?: return "Стол не найден в этом заведении."
        if (!table.active || table.hallId != null &&
            halls(c, venue).none {
                it.id == table.hallId && it.active
            }
        ) {
            return "Стол или зал отключён."
        }
        if (guestPartySize != null) {
            val capacity = table.capacity ?: return "Вместимость не настроена."
            if (guestPartySize > capacity) return "Недостаточно мест. Выберите более вместительный стол."
        }
        val end = interval.end ?: Instant.MAX
        val active = currentSeatings(c, venue).filter { it.tableId == tableId && it.id != skipSeating }
        for (seat in active) {
            val seatEnd = seat.agreedEndAt?.let(Instant::parse)
            if (seatEnd == null || seatEnd <= clock.instant() || interval.start <= clock.instant()) {
                return "Стол занят. Требуется подтверждённое освобождение или другой стол."
            }
            val previousBuffer = snapshotRules(c, "table_seatings", seat.id, SeatingRules()).bufferMinutes
            val buffer = maxOf(interval.buffer, previousBuffer) * 60L
            if (interval.start < seatEnd.plusSeconds(buffer) &&
                end > Instant.parse(seat.startedAt).minusSeconds(buffer)
            ) {
                return "Интервал пересекается с текущей посадкой и перерывом."
            }
        }
        preparationUntil(c, venue, tableId, interval.start, interval.end, interval.buffer)?.let {
            return preparationReason(c, venue, it)
        }
        if (active.isEmpty() && skipSeating == null && reconciledSession == null && needsReconciliation(c, tableId)) {
            return "Требует сверки: прежний сеанс или заказ ещё не завершён."
        }
        val reserved =
            c.rows(
                """
                SELECT id, scheduled_at, agreed_end_at, buffer_minutes FROM bookings WHERE venue_id = ? AND table_id
                = ? AND $tableBookingReserves
                """.trimIndent(),
                venue,
                tableId,
            ) {
                Triple(
                    it.getLong(1),
                    it.instant("scheduled_at")!!,
                    it.instant("agreed_end_at") to it.getInt("buffer_minutes"),
                )
            }
        for ((id, start, tail) in reserved) {
            if (id == skipBooking) continue
            val gap = maxOf(interval.buffer, tail.second) * 60L
            val reservedEnd = tail.first?.plusSeconds(gap) ?: Instant.MAX
            if (interval.start < reservedEnd && end > start.minusSeconds(gap)) {
                return "Стол зарезервирован на этот интервал. Выберите другой стол или другое время."
            }
        }
        return null
    }

    private fun requireSeating(
        c: Connection,
        venue: Long,
        cmd: SeatingCommand,
    ): SeatingDto {
        val seat =
            currentSeatings(c, venue).singleOrNull {
                it.id == cmd.id
            } ?: conflict("Посадка уже завершена или недоступна. Обновите список.")
        revision(seat.revision, cmd.revision)
        return seat
    }

    private fun lockTables(
        c: Connection,
        venue: Long,
        ids: List<Long>,
    ): List<HallTableDto> {
        ids.distinct().sorted().forEach { id ->
            if (c.rows("SELECT id FROM venue_tables WHERE venue_id = ? AND id = ? FOR UPDATE", venue, id) {
                    it.getLong(1)
                }.isEmpty()
            ) {
                throw NotFoundException()
            }
        }
        return tables(c, venue).filter { it.id in ids }
    }

    private fun requireNoObligations(
        c: Connection,
        table: Long,
    ) {
        if (c.rows("SELECT id FROM table_seatings WHERE table_id = ? AND released_at IS NULL", table) {
                it.getLong(1)
            }.isNotEmpty() ||
            c.rows(
                "SELECT id FROM bookings WHERE table_id = ? AND $tableBookingReserves",
                table,
            ) {
                it.getLong(1)
            }.isNotEmpty() || needsReconciliation(c, table)
        ) {
            conflict("Сначала разрешите посадки, сеансы и действующие брони. Отключение не отменяет обязательства.")
        }
    }

    private fun needsReconciliation(
        c: Connection,
        table: Long,
    ): Boolean =
        c.rows(
            """
            SELECT COUNT(*) FROM table_sessions s WHERE s.table_id = ?
            AND NOT EXISTS (SELECT 1 FROM table_seatings x WHERE x.table_session_id = s.id)
            AND (
                (s.status = 'ACTIVE' AND s.ended_at IS NULL AND (s.expires_at > ? OR ($pendingQrWork)))
                OR EXISTS (SELECT 1 FROM orders o WHERE o.table_session_id = s.id AND o.status = 'ACTIVE')
            )
            """.trimIndent(),
            table, clock.instant(),
        ) {
            it.getInt(1)
        }.single() > 0 || c.rows(
            """
            SELECT COUNT(*) FROM orders WHERE table_id = ? AND table_session_id IS NULL AND status = 'ACTIVE'
            """.trimIndent(),
            table,
        ) {
            it.getInt(1)
        }.single() > 0

    internal fun halls(
        c: Connection,
        venue: Long,
    ): List<HallDto> =
        c.rows(
            """
            SELECT h.*, m.width, m.height FROM venue_halls h LEFT JOIN hall_plan_media m ON m.id = h.plan_id
            WHERE h.venue_id = ? ORDER BY h.id
            """.trimIndent(),
            venue,
        ) {
            HallDto(
                it.getLong("id"),
                it.getString("name"),
                it.getBoolean("is_active"),
                it.getLong("revision"),
                it.getString("plan_id"),
                it.intOrNull("width"),
                it.intOrNull("height"),
            )
        }

    private fun tables(
        c: Connection,
        venue: Long,
    ): List<HallTableDto> =
        c.rows("SELECT * FROM venue_tables WHERE venue_id = ? ORDER BY table_number", venue) {
            HallTableDto(
                it.getLong("id"),
                it.getInt("table_number"),
                it.longOrNull("hall_id"),
                it.intOrNull("capacity"),
                it.getBoolean("is_active"),
                it.getLong("seating_revision"),
                if (it.getObject("layout_x") == null) {
                    null
                } else {
                    TableLayout(
                        it.getDouble("layout_x"),
                        it.getDouble("layout_y"),
                        it.getDouble("layout_width"),
                        it.getDouble("layout_height"),
                        it.getDouble("layout_rotation"),
                        it.getString("layout_shape"),
                    )
                },
                "FREE",
            )
        }

    internal fun bookings(
        c: Connection,
        venue: Long,
    ): List<TableBookingDto> =
        c.rows(
            """
            SELECT b.*, COALESCE(b.offline_guest_name, u.guest_display_name) AS guest_name FROM bookings b LEFT
            JOIN users u ON u.telegram_user_id = b.user_id WHERE b.venue_id = ? AND (b.status IN
            ('PENDING','CONFIRMED','CHANGED') OR b.status = 'SEATED' AND EXISTS (SELECT 1 FROM table_seatings x
            WHERE x.booking_id = b.id AND x.released_at IS NULL) OR b.status='SEATED' AND EXISTS (
                SELECT 1 FROM visits v WHERE v.booking_id=b.id AND v.operational_arrived_at IS NOT NULL
                  AND v.operational_ended_at IS NULL AND v.table_session_id IS NULL)) ORDER BY b.scheduled_at, b.id
            """.trimIndent(),
            venue,
        ) { bookingRow(it) }

    private fun bookingRow(rs: ResultSet) =
        TableBookingDto(
            rs.getLong(
                "id",
            ),
            rs.longOrNull(
                "table_id",
            ),
            rs.instant(
                "scheduled_at",
            )!!.toString(),
            rs.instant(
                "agreed_end_at",
            )?.toString(),
            rs.intOrNull(
                "party_size",
            ),
            rs.getString(
                "status",
            ),
            rs.getString(
                "booking_source",
            ),
            rs.getString(
                "guest_name",
            ),
            rs.getString(
                "offline_guest_phone",
            ),
            rs.getString("comment"), rs.longOrNull("created_by_user_id"), rs.getLong("seating_revision"),
            rs.intOrNull("display_number"),
            rs.getBoolean("open_period_agreed"),
        )

    private fun currentSeatings(
        c: Connection,
        venue: Long,
    ): List<SeatingDto> =
        c.rows("SELECT * FROM table_seatings WHERE venue_id = ? AND released_at IS NULL ORDER BY id", venue) {
            SeatingDto(
                it.getLong(
                    "id",
                ),
                it.getLong(
                    "table_id",
                ),
                it.getLong(
                    "visit_id",
                ),
                it.getLong(
                    "table_session_id",
                ),
                it.longOrNull(
                    "booking_id",
                ),
                it.getInt(
                    "party_size",
                ),
                it.instant("started_at")!!.toString(), it.instant("agreed_end_at")?.toString(), it.getLong("revision"),
            )
        }

    private fun snapshotRules(
        c: Connection,
        table: String,
        id: Long,
        fallback: SeatingRules,
    ): SeatingRules =
        c.rows(
            "SELECT duration_minutes, buffer_minutes FROM $table WHERE id = ?",
            id,
        ) { rs ->
            val duration = rs.intOrNull("duration_minutes")
            fallback.copy(
                limitDuration = duration != null,
                durationMinutes = duration ?: fallback.durationMinutes,
                bufferMinutes = rs.getInt("buffer_minutes"),
            )
        }.single()

    private fun revision(
        actual: Long,
        expected: Long?,
    ) {
        if (actual != expected) conflict("Состояние изменилось. Обновите данные; введённые значения сохранены.")
    }

    private fun party(value: Int?): Int = value?.takeIf { it in 1..1000 } ?: invalid("Количество гостей: от 1 до 1000.")

    companion object {
        private val reservingStatuses = setOf("PENDING", "CONFIRMED", "CHANGED")
    }
}
