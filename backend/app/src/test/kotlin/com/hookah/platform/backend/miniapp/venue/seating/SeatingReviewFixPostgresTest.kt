package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitRepository
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.orders.OrderActionActor
import com.hookah.platform.backend.miniapp.venue.orders.OrderStatusUpdateResult
import com.hookah.platform.backend.miniapp.venue.orders.OrderWorkflowStatus
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueuer
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.sql.Connection
import java.sql.PreparedStatement
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SeatingReviewFixPostgresTest {
    private enum class GuestPeriod(val end: String?) {
        LIMITED("2030-01-10T19:00:00Z"),
        FINITE("2030-01-10T23:00:00Z"),
        OPEN(null),
        OVERNIGHT("2030-01-09T23:00:00Z"),
        OVERRIDE_ONLY("2030-01-10T20:00:00Z"),
        OPEN_SHIFT_CLOSURE("2030-01-10T21:00:00Z"),
    }

    @Test
    fun `guest HTTP booking keeps its terms through either assignment order and rejects overlapping changes`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application { moduleWithOverrides(ModuleOverrides(seatingClock = seatingClock)) }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            val guest = tokens.issueToken(1003).token
            val owner = tokens.issueToken(OWNER).token
            PostgresTestEnv.createDataSource(database).use { ds ->
                for (period in GuestPeriod.entries) for (assignFirst in listOf(false, true)) {
                    val trace = "$period assignFirst=$assignFirst"
                    val (venue, tables) = seedSeating(ds)
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO venue_subscriptions (venue_id, status, paid_start) " +
                                "VALUES (?, 'ACTIVE', CURRENT_TIMESTAMP) ON CONFLICT (venue_id) DO UPDATE " +
                                "SET status = 'ACTIVE', trial_end = NULL, paid_start = EXCLUDED.paid_start",
                            venue,
                        )
                        c.write("UPDATE venue_tables SET capacity = NULL WHERE venue_id = ?", venue)
                        c.write(
                            "UPDATE venue_seating_rules SET limit_duration = ? WHERE venue_id = ?",
                            period == GuestPeriod.LIMITED,
                            venue,
                        )
                        if (period == GuestPeriod.OPEN || period == GuestPeriod.OPEN_SHIFT_CLOSURE) {
                            c.write(
                                "UPDATE venue_booking_hours SET opens_at = TIME '00:00', closes_at = TIME '00:00' " +
                                    "WHERE venue_id = ?",
                                venue,
                            )
                        }
                        if (period == GuestPeriod.OVERRIDE_ONLY) {
                            c.write("DELETE FROM venue_booking_hours WHERE venue_id = ?", venue)
                            c.write(
                                """
                                INSERT INTO venue_booking_hours_overrides
                                    (venue_id, service_date, opens_at, closes_at, is_closed)
                                VALUES (?, DATE '2030-01-10', TIME '18:00', TIME '23:00', FALSE)
                                """.trimIndent(),
                                venue,
                            )
                        }
                        if (period == GuestPeriod.OPEN_SHIFT_CLOSURE) {
                            c.write(
                                """
                                INSERT INTO venue_booking_hours_overrides
                                    (venue_id, service_date, opens_at, closes_at, is_closed)
                                VALUES (?, DATE '2030-01-11', TIME '00:00', TIME '00:00', TRUE)
                                """.trimIndent(),
                                venue,
                            )
                        }
                    }

                    val hall = "/api/venue/$venue/hall"
                    val time = if (period == GuestPeriod.OVERNIGHT) "01:00" else "20:00"

                    suspend fun create(): Long {
                        val response =
                            client.post("/api/guest/booking/create") {
                                bearerAuth(guest)
                                contentType(ContentType.Application.Json)
                                setBody(
                                    """
                                    {"venueId":$venue,"scheduledLocalDate":"2030-01-10",
                                     "scheduledLocalTime":"$time","partySize":2}
                                    """.trimIndent(),
                                )
                            }
                        assertEquals(HttpStatusCode.OK, response.status, "$trace create")
                        return Json.parseToJsonElement(response.bodyAsText())
                            .jsonObject.getValue("bookingId").jsonPrimitive.content.toLong()
                    }

                    val id = create()

                    fun row() = fullRow(ds, "bookings", id)

                    fun terms() =
                        row().filterKeys {
                            it in
                                setOf(
                                    "scheduled_at", "display_date", "party_size", "agreed_end_at",
                                    "open_period_agreed", "duration_minutes", "buffer_minutes",
                                )
                        }

                    suspend fun reopen(): TableBookingDto {
                        val response = client.get(hall) { bearerAuth(owner) }
                        assertEquals(HttpStatusCode.OK, response.status, "$trace reopen")
                        return seatingJson.decodeFromString<HallState>(response.bodyAsText())
                            .bookings.single { it.id == id }
                    }

                    suspend fun assign(
                        booking: Long,
                        table: Long,
                        expected: HttpStatusCode = HttpStatusCode.OK,
                    ) {
                        val available = client.get("$hall/booking-availability/$booking") { bearerAuth(owner) }
                        assertEquals(HttpStatusCode.OK, available.status, "$trace availability")
                        val options = seatingJson.decodeFromString<TableAvailability>(available.bodyAsText())
                        assertEquals(period.end, options.agreedEndAt, trace)
                        val command =
                            cmd("ASSIGN_BOOKING_TABLE").copy(
                                id = booking,
                                revision = assertNotNull(options.bookingRevision),
                                tableId = table,
                            )
                        val response =
                            client.post("$hall/commands") {
                                bearerAuth(owner)
                                contentType(ContentType.Application.Json)
                                setBody(seatingJson.encodeToString(command))
                            }
                        assertEquals(expected, response.status, "$trace assign")
                    }

                    val saved = terms()
                    assertNull(row()["table_id"], trace)
                    assertEquals("PENDING", row()["status"], trace)
                    assertEquals(if (period == GuestPeriod.OPEN) "t" else "f", saved["open_period_agreed"], trace)
                    assertEquals(period.end, reopen().agreedEndAt, trace)
                    if (assignFirst) assign(id, tables[0])
                    val confirmed = client.post("/api/venue/bookings/$id/confirm?venueId=$venue") { bearerAuth(owner) }
                    assertEquals(HttpStatusCode.OK, confirmed.status, trace)
                    val afterConfirm = reopen()
                    assertEquals("CONFIRMED", afterConfirm.status, trace)
                    assertEquals(tables[0].takeIf { assignFirst }, afterConfirm.tableId, trace)
                    assertEquals(saved, terms(), trace)
                    if (!assignFirst) assign(id, tables[0])
                    assign(id, tables[1])
                    val changed = reopen()
                    assertEquals(tables[1], changed.tableId, trace)
                    assertEquals("CONFIRMED", changed.status, trace)
                    assertEquals(period.end, changed.agreedEndAt, trace)
                    assertEquals(saved, terms(), trace)

                    assign(create(), tables[2])
                    val beforeConflict = row()
                    val effects = sideEffectCounts(ds)
                    assign(id, tables[2], HttpStatusCode.Conflict)
                    assertEquals(beforeConflict, row(), trace)
                    assertEquals(effects, sideEffectCounts(ds), trace)
                }
            }
        }

    @Test
    fun `ordinary arrivals coexist with table guarantees and selection confirmation is atomic`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val repo = SeatingRepository(ds, clock = seatingClock)
                val bookings = GuestBookingRepository(ds, VisitRepository(ds))

                fun start(value: String) = localInstant(value, ZoneId.of("Europe/Moscow"))

                suspend fun request(value: String) = bookings.create(venue, 1003, start(value), 2, null)
                ds.connection.use { it.write("UPDATE venue_tables SET capacity = NULL WHERE venue_id = ?", venue) }
                val ordinary = request("2030-01-07T20:00")
                assertEquals(start("2030-01-07T22:00"), ordinary.agreedEndAt)
                assertNull(bookings.markSeated(venue, ordinary.id, STAFF))
                assertEquals(
                    BookingStatus.CONFIRMED,
                    bookings.updateByVenue(ordinary.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)?.status,
                )
                assertEquals(ordinary.agreedEndAt, bookings.findByVenue(ordinary.id, venue)?.agreedEndAt)
                assertEquals(BookingStatus.SEATED, bookings.markSeated(venue, ordinary.id, STAFF)?.status)
                assertNull(bookings.markSeated(venue, ordinary.id, STAFF))
                val counts =
                    ds.connection.use { c ->
                        listOf("visits", "table_seatings", "table_sessions", "orders", "tab").map { table ->
                            c.rows("SELECT COUNT(*) FROM $table") { it.getInt(1) }.single()
                        }
                    }
                assertEquals(listOf(1, 0, 0, 0, 0), counts)
                val sameDay = request("2030-01-07T21:00")
                bookings.updateByVenue(sameDay.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)
                assertEquals(BookingStatus.SEATED, bookings.markSeated(venue, sameDay.id, STAFF)?.status)
                val visitBookingIds =
                    ds.connection.use { c ->
                        c.rows("SELECT booking_id FROM visits ORDER BY booking_id") { it.getLong(1) }
                    }
                assertEquals(listOf(ordinary.id, sameDay.id), visitBookingIds)
                for (visit in repo.state(venue, STAFF).visits) {
                    repo.command(venue, STAFF, cmd("LEAVE_VISIT").copy(id = visit.id))
                }

                prepareGuestChoice(ds, venue, tables)
                val first =
                    repo.guestBooking(
                        venue,
                        1003,
                        cmd("GUEST_BOOKING").copy(localStart = "2030-01-09T20:00", partySize = 2),
                    )
                val second = request("2030-01-09T20:00")
                val publicTables = repo.availability(venue, "2030-01-09T20:00", 2)
                assertTrue(publicTables.enabled)
                assertEquals("AVAILABLE", publicTables.tables.first().state)
                assertFailsWith<SeatingConflictException> {
                    bookings.updateByVenue(first.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)
                }
                val addressed =
                    repo.guestBooking(
                        venue,
                        1003,
                        cmd("GUEST_BOOKING").copy(tableId = tables[1], localStart = "2030-01-09T20:00", partySize = 2),
                    )
                assertEquals(tables[1], bookings.findByVenue(addressed.id, venue)?.tableId)
                val concurrent =
                    coroutineScope {
                        listOf(first.id, second.id).map { bookingId ->
                            async(Dispatchers.IO) {
                                runCatching {
                                    bookings.updateByVenue(
                                        bookingId,
                                        venue,
                                        BookingStatus.CONFIRMED,
                                        actorUserId = OWNER,
                                        tableId = tables[0],
                                        seatingRevision = 0,
                                    )
                                }
                            }
                        }.map { it.await() }
                    }
                assertEquals(1, concurrent.count { it.getOrNull()?.status == BookingStatus.CONFIRMED })
                assertEquals(1, concurrent.count { it.exceptionOrNull() is SeatingConflictException })
                val winner = concurrent.single { it.isSuccess }.getOrThrow()!!
                val pending = listOf(first.id, second.id).single { it != winner.id }
                assertEquals(BookingStatus.PENDING, bookings.findByVenue(pending, venue)?.status)
                assertNull(bookings.findByVenue(pending, venue)?.tableId)
                val rules = repo.state(venue, OWNER).rules
                repo.command(
                    venue,
                    OWNER,
                    cmd("RULES").copy(
                        revision = rules.revision,
                        rules = rules.copy(usePlan = false, guestTableChoice = false),
                    ),
                )
                assertEquals(tables[0], bookings.findByVenue(winner.id, venue)?.tableId)
                assertEquals(tables[1], bookings.findByVenue(addressed.id, venue)?.tableId)
                val afterDisable = request("2030-01-10T20:00")
                bookings.updateByVenue(
                    afterDisable.id,
                    venue,
                    BookingStatus.CHANGED,
                    start("2030-01-10T21:00"),
                    actorUserId = OWNER,
                )
                assertNull(bookings.markSeated(venue, afterDisable.id, STAFF))
                bookings.updateByVenue(afterDisable.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)
                val attendance = bookings.markSeated(venue, afterDisable.id, STAFF)
                assertEquals(BookingStatus.SEATED, attendance?.status)
                assertNull(attendance?.tableId)
                val activeClock = java.time.Clock.fixed(winner.scheduledAt, java.time.ZoneOffset.UTC)
                val physical = SeatingRepository(ds, clock = activeClock)
                val seat = cmd("SEAT").copy(bookingId = winner.id, revision = 1, tableId = tables[0])
                assertEquals(physical.command(venue, STAFF, seat), physical.command(venue, STAFF, seat))
                assertEquals(1, physical.state(venue, OWNER).tables.count { it.seating != null })
            }
        }

    @Test
    fun `unlimited overnight uses service closing and open booking preserves its reservation`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val repo = SeatingRepository(ds, clock = seatingClock)
                val bookings = GuestBookingRepository(ds)
                val rule = repo.state(venue, OWNER).rules
                repo.command(
                    venue,
                    OWNER,
                    cmd("RULES").copy(
                        revision = rule.revision,
                        rules = rule.copy(limitDuration = false, bufferMinutes = 10),
                    ),
                )
                val overnight = bookings.create(venue, 1003, Instant.parse("2030-01-07T22:00:00Z"), 2, null)
                assertEquals(Instant.parse("2030-01-07T23:00:00Z"), overnight.agreedEndAt)
                ds.connection.use { c ->
                    c.write(
                        "UPDATE venue_booking_hours SET opens_at = TIME '00:00', closes_at = TIME '00:00' " +
                            "WHERE venue_id = ?",
                        venue,
                    )
                }
                val open = bookings.create(venue, 1003, Instant.parse("2030-01-08T17:00:00Z"), 2, null)
                val assign = cmd("ASSIGN_BOOKING_TABLE").copy(id = open.id, revision = 0, tableId = tables[0])
                assertNull(open.agreedEndAt)
                val later =
                    repo.command(
                        venue,
                        STAFF,
                        offline(tables[0], "2030-01-09T20:00").copy(localEnd = "2030-01-09T21:00"),
                    )
                val beforeDenial = sideEffectCounts(ds)
                assertFailsWith<SeatingConflictException> { repo.command(venue, OWNER, assign) }
                assertEquals(beforeDenial, sideEffectCounts(ds))
                assertEquals(open, bookings.findByVenue(open.id, venue))
                bookings.updateByVenue(later.id, venue, BookingStatus.CANCELED, actorUserId = OWNER)
                assertEquals(repo.command(venue, OWNER, assign), repo.command(venue, OWNER, assign))
                val assigned = assertNotNull(bookings.findByVenue(open.id, venue))
                assertEquals(tables[0], assigned.tableId)
                assertEquals(open.status, assigned.status)
                assertNull(assigned.agreedEndAt)
                val earlier = offline(tables[0], "2030-01-08T18:00").copy(localEnd = "2030-01-08T19:50")
                repo.command(venue, STAFF, earlier)
                assertFailsWith<SeatingConflictException> {
                    val overlapping = offline(tables[0], "2030-01-08T18:00").copy(localEnd = "2030-01-08T19:51")
                    repo.command(venue, STAFF, overlapping)
                }
                assertFailsWith<SeatingConflictException> {
                    repo.command(
                        venue,
                        STAFF,
                        offline(tables[0], "2030-01-09T20:00").copy(localEnd = "2030-01-09T21:00"),
                    )
                }
                assertEquals(
                    BookingStatus.CONFIRMED,
                    bookings.updateByVenue(open.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)?.status,
                )
                ds.connection.use { c ->
                    c.write(
                        """
                        INSERT INTO venue_booking_hours_overrides (venue_id, service_date, opens_at, closes_at, is_closed)
                        VALUES (?, DATE '2030-01-24', TIME '00:00', TIME '00:00', TRUE)
                        """.trimIndent(),
                        venue,
                    )
                }
                val approachingClosure = bookings.create(venue, 1003, Instant.parse("2030-01-12T17:00:00Z"), 2, null)
                assertEquals(Instant.parse("2030-01-23T21:00:00Z"), approachingClosure.agreedEndAt)
                setBuffer(repo, venue, 25)
                val current = repo.state(venue, OWNER).bookings.single { it.id == open.id }
                repo.command(
                    venue,
                    OWNER,
                    cmd("ASSIGN_BOOKING").copy(
                        id = open.id,
                        revision = current.revision,
                        tableId = tables[0],
                        localEnd = "2030-01-08T22:00",
                    ),
                )
                assertEquals(Instant.parse("2030-01-08T19:00:00Z"), bookings.findByVenue(open.id, venue)?.agreedEndAt)
                val savedBuffer =
                    ds.connection.use { c ->
                        c.rows("SELECT buffer_minutes FROM bookings WHERE id = ?", open.id) { it.getInt(1) }.single()
                    }
                assertEquals(10, savedBuffer)
            }
        }

    @Test
    fun `table only assignment preserves agreed booking and denies conflicts and foreign targets`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (otherVenue, otherTables) = seedSeating(ds)
                val repo = SeatingRepository(ds, clock = seatingClock)
                ds.connection.use { it.write("UPDATE venue_tables SET capacity = NULL WHERE venue_id = ?", venue) }
                setBuffer(repo, venue, 5)
                val booking =
                    repo.command(
                        venue,
                        STAFF,
                        offline(tables[0]).copy(
                            tableId = null,
                            localEnd = "2030-01-07T21:00",
                            shorterVisitAcknowledged = true,
                        ),
                    )
                repo.command(venue, STAFF, offline(tables[1]))
                setBuffer(repo, venue, 45, duration = 240)
                val before = fullRow(ds, "bookings", booking.id)
                val beforeEffects = sideEffectCounts(ds)
                val assign =
                    cmd("ASSIGN_BOOKING_TABLE").copy(id = booking.id, revision = booking.revision, tableId = tables[0])
                assertFailsWith<ForbiddenException> { repo.command(venue, STAFF, assign) }
                val foreignTable = assign.copy(tableId = otherTables[0])
                assertFailsWith<NotFoundException> { repo.command(otherVenue, OWNER, foreignTable) }
                assertFailsWith<NotFoundException> { repo.command(venue, OWNER, assign.copy(tableId = otherTables[0])) }
                assertFailsWith<InvalidInputException> { repo.command(venue, OWNER, assign.copy(partySize = 4)) }
                val reservedTable = assign.copy(tableId = tables[1])
                assertFailsWith<SeatingConflictException> { repo.command(venue, OWNER, reservedTable) }
                assertEquals(before, fullRow(ds, "bookings", booking.id))
                assertEquals(beforeEffects, sideEffectCounts(ds))

                val assigned = repo.command(venue, OWNER, assign)
                assertEquals(assigned, repo.command(venue, OWNER, assign))
                val movable =
                    cmd("ASSIGN_BOOKING_TABLE").copy(id = booking.id, revision = assigned.revision, tableId = tables[2])
                val moved = repo.command(venue, OWNER, movable)
                val after = fullRow(ds, "bookings", booking.id)
                assertEquals(tables[2].toString(), after["table_id"])
                assertEquals(moved.revision.toString(), after["seating_revision"])
                val mutableFields = listOf("table_id", "seating_revision", "updated_at")
                assertEquals(before - mutableFields, after - mutableFields)
                assertTrue(repo.state(venue, OWNER).tables.all { it.seating == null })
                val expectedEffects = beforeEffects.zip(listOf(2, 0, 2)).map { (count, delta) -> count + delta }
                assertEquals(expectedEffects, sideEffectCounts(ds))

                val bookings = GuestBookingRepository(ds)
                val assignedBooking = assertNotNull(bookings.findByVenue(booking.id, venue))
                val arrival =
                    SeatingRepository(
                        ds,
                        clock = java.time.Clock.fixed(assignedBooking.scheduledAt, java.time.ZoneOffset.UTC),
                    )
                val chosen = arrival.state(venue, OWNER).tables.single { it.id == tables[2] }
                arrival.command(
                    venue,
                    OWNER,
                    cmd("TABLE").copy(id = chosen.id, revision = chosen.revision, number = chosen.number, capacity = 1),
                )
                val revisedBooking =
                    assertNotNull(
                        bookings.updateByVenue(
                            booking.id,
                            venue,
                            BookingStatus.CHANGED,
                            assignedBooking.scheduledAt.plusSeconds(300),
                            actorUserId = OWNER,
                        ),
                    )
                assertEquals(BookingStatus.CONFIRMED, revisedBooking.status)
                assertEquals(chosen.id, revisedBooking.tableId)
                assertEquals(assignedBooking.partySize, revisedBooking.partySize)
                assertEquals(assignedBooking.agreedEndAt?.plusSeconds(300), revisedBooking.agreedEndAt)
                val updatedArrival =
                    SeatingRepository(
                        ds,
                        clock = java.time.Clock.fixed(revisedBooking.scheduledAt, java.time.ZoneOffset.UTC),
                    )
                val updatedRevision = moved.revision + 1
                val arrive = cmd("SEAT").copy(bookingId = booking.id, revision = updatedRevision, tableId = chosen.id)
                val seated = updatedArrival.command(venue, STAFF, arrive)
                assertEquals(seated, updatedArrival.command(venue, STAFF, arrive))
                val changedTable =
                    updatedArrival.command(
                        venue,
                        STAFF,
                        cmd("MOVE").copy(id = seated.id, revision = seated.revision, tableId = tables[0]),
                    )
                updatedArrival.command(
                    venue,
                    STAFF,
                    cmd("EXTEND").copy(id = seated.id, revision = changedTable.revision, localEnd = "2030-01-07T22:00"),
                )
                assertEquals(tables[0], bookings.findByVenue(booking.id, venue)?.tableId)

                val laterBooking = offline(tables[2], "2030-01-08T20:00").copy(tableId = null, partySize = 5)
                val unassigned = repo.command(venue, STAFF, laterBooking)
                val tooSmall = cmd("ASSIGN_BOOKING_TABLE").copy(id = unassigned.id, revision = 0, tableId = tables[2])
                ds.connection.use { it.write("UPDATE bookings SET agreed_end_at = NULL WHERE id = ?", unassigned.id) }
                val legacy = fullRow(ds, "bookings", unassigned.id)
                val agreementError = assertFailsWith<SeatingConflictException> { repo.command(venue, OWNER, tooSmall) }
                assertContains(agreementError.message.orEmpty(), "нет сохранённого окончания")
                assertEquals(legacy, fullRow(ds, "bookings", unassigned.id))
            }
        }

    @Test
    fun `MOVE and RELEASE versus closing use venue first with independent other venue progress`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                ds.maximumPoolSize = 10
                for (action in listOf("MOVE", "RELEASE")) for (closeFirst in listOf(true, false)) {
                    val (venue, tables) = seedSeating(ds)
                    val (otherVenue, otherTables) = seedSeating(ds)
                    val repo = SeatingRepository(ds, clock = seatingClock)
                    val seat = repo.command(venue, STAFF, cmd("SEAT").copy(tableId = tables[0], partySize = 2))
                    val session = repo.state(venue, STAFF).tables[0].seating!!.tableSessionId
                    val (order, tab, shift) =
                        ds.connection.use { c ->
                            val shift =
                                c.insert(
                                    "INSERT INTO venue_accounting_shifts(venue_id,status," +
                                        "open_slot,timezone,opened_at) " +
                                        "VALUES (?,'OPEN',1,'Europe/Moscow',?)",
                                    venue,
                                    seatingClock.instant(),
                                )
                            val tab =
                                c.insert(
                                    "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) " +
                                        "VALUES (?,?,'PERSONAL',1003)",
                                    venue,
                                    session,
                                )
                            val category =
                                c.insert(
                                    "INSERT INTO menu_categories(venue_id,name,sort_order) " +
                                        "VALUES (?,'Synthetic',0)",
                                    venue,
                                )
                            val item =
                                c.insert(
                                    "INSERT INTO menu_items(venue_id,category_id,name,price_minor) " +
                                        "VALUES (?,?,'Synthetic',100)",
                                    venue,
                                    category,
                                )
                            val order =
                                c.insert(
                                    "INSERT INTO orders(venue_id,table_id,table_session_id,status," +
                                        "accounting_shift_id) " +
                                        "VALUES (?,?,?,'ACTIVE',?)",
                                    venue,
                                    tables[0],
                                    session,
                                    shift,
                                )
                            val batch =
                                c.insert(
                                    "INSERT INTO order_batches(order_id,author_user_id,source,status) " +
                                        "VALUES (?,1003,'MINIAPP','DELIVERED')",
                                    order,
                                )
                            c.write(
                                "INSERT INTO order_batch_items(order_batch_id,menu_item_id,qty) " +
                                    "VALUES (?,?,1)",
                                batch,
                                item,
                            )
                            Triple(order, tab, shift)
                        }
                    val initialShift = fullRow(ds, "venue_accounting_shifts", shift)
                    val initialTab = fullRow(ds, "tab", tab)
                    val mutation =
                        cmd(
                            action,
                        ).copy(id = seat.id, revision = 0, tableId = if (action == "MOVE") tables[1] else null)

                    suspend fun operate(
                        close: Boolean,
                        source: DataSource,
                    ): Any? =
                        if (close) {
                            VenueOrdersRepository(
                                source,
                                visitRepository = VisitRepository(ds),
                            ).updateOrderStatus(
                                venue,
                                order,
                                OrderWorkflowStatus.CLOSED,
                                OrderActionActor(STAFF, VenueRole.STAFF),
                            )
                        } else {
                            SeatingRepository(source, clock = seatingClock).command(venue, STAFF, mutation)
                        }
                    val results =
                        controlledRace(ds, "R1 $action closeFirst=$closeFirst", { sql ->
                            if (closeFirst) {
                                sql == "SELECT status, updated_at, table_id FROM orders " +
                                    "WHERE id = ? AND venue_id = ? FOR UPDATE"
                            } else {
                                sql.contains("FROM orders WHERE table_session_id")
                            }
                        }, { operate(closeFirst, it) }, { operate(!closeFirst, it) }) {
                            withTimeout(
                                5000,
                            ) {
                                repo.command(
                                    otherVenue,
                                    STAFF,
                                    cmd("SEAT").copy(tableId = otherTables[0], partySize = 2),
                                )
                            }
                        }
                    val close = results[if (closeFirst) 0 else 1]
                    val hall = results[if (closeFirst) 1 else 0]
                    assertTrue(close.isSuccess, close.toString())
                    assertTrue((close.getOrThrow() as OrderStatusUpdateResult).applied)
                    if (action == "RELEASE" && !closeFirst) {
                        assertTrue(hall.exceptionOrNull() is SeatingConflictException, hall.toString())
                        assertNull(fullRow(ds, "table_seatings", seat.id)["released_at"])
                        assertEquals(initialTab, fullRow(ds, "tab", tab))
                        repo.command(venue, STAFF, mutation) // New valid state, not a deadlock retry.
                    } else {
                        assertTrue(hall.isSuccess, hall.toString())
                    }
                    assertEquals(initialShift, fullRow(ds, "venue_accounting_shifts", shift))
                    val finalOrder = fullRow(ds, "orders", order)
                    assertEquals("CLOSED", finalOrder["status"])
                    assertEquals(shift.toString(), finalOrder["accounting_shift_id"])
                    assertEquals(session.toString(), finalOrder["table_session_id"])
                    assertEquals(
                        (if (action == "MOVE" && !closeFirst) tables[1] else tables[0]).toString(),
                        finalOrder["table_id"],
                    )
                    assertEquals(session.toString(), fullRow(ds, "tab", tab)["table_session_id"])
                    assertEquals(
                        if (action == "MOVE") "ACTIVE" else "ENDED",
                        fullRow(ds, "table_sessions", session)["status"],
                    )
                    assertEquals(if (action == "MOVE") "ACTIVE" else "CLOSED", fullRow(ds, "tab", tab)["status"])
                    ds.connection.use { c ->
                        assertEquals(
                            1,
                            c.rows(
                                "SELECT COUNT(*) FROM orders WHERE table_session_id = ?",
                                session,
                            ) { it.getInt(1) }.single(),
                        )
                        assertEquals(
                            1,
                            c.rows("SELECT COUNT(*) FROM visits WHERE order_id = ? AND user_id = 1003", order) {
                                it.getInt(1)
                            }.single(),
                        )
                        assertEquals(
                            1,
                            c.rows(
                                "SELECT COUNT(*) FROM audit_log WHERE entity_id = ? AND action = ?",
                                venue,
                                "SEATING_$action",
                            ) {
                                it.getInt(1)
                            }.single(),
                        )
                        for (table in listOf(
                            "venue_accounting_sales",
                            "venue_accounting_events",
                            "billing_payments",
                        )) assertEquals(
                            0,
                            c.rows("SELECT COUNT(*) FROM $table") {
                                it.getInt(1)
                            }.single(),
                        )
                    }
                    val effects = sideEffectCounts(ds)
                    assertFalse(
                        VenueOrdersRepository(
                            ds,
                            visitRepository = VisitRepository(ds),
                        ).updateOrderStatus(
                            venue,
                            order,
                            OrderWorkflowStatus.CLOSED,
                            OrderActionActor(STAFF, VenueRole.STAFF),
                        )!!.applied,
                    )
                    repo.command(venue, STAFF, mutation)
                    assertEquals(effects, sideEffectCounts(ds))
                    println(
                        "FIX02_FINAL R1 action=$action closeFirst=$closeFirst order=$finalOrder seat=${fullRow(
                            ds,
                            "table_seatings",
                            seat.id,
                        )} session=${fullRow(ds, "table_sessions", session)} tab=${fullRow(ds, "tab", tab)}",
                    )
                }
            }
        }

    @Test
    fun `SEAT versus manual or guest UPDATE and CANCEL serialize both orders`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                ds.maximumPoolSize = 8
                for (guest in listOf(
                    false,
                    true,
                )) for (cancel in listOf(false, true)) for (seatFirst in listOf(false, true)) {
                    val (venue, tables) = seedSeating(ds)
                    val repo = SeatingRepository(ds, clock = seatingClock)
                    val b =
                        if (guest) {
                            prepareGuestChoice(ds, venue, tables)
                            repo.guestBooking(
                                venue,
                                1003,
                                cmd("GUEST_BOOKING").copy(
                                    tableId = tables[0],
                                    partySize = 2,
                                    localStart = "2030-01-07T20:00",
                                ),
                            ).also {
                                GuestBookingRepository(
                                    ds,
                                ).updateByVenue(it.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)
                            }
                        } else {
                            repo.command(venue, STAFF, offline(tables[0]))
                        }
                    val rev = if (guest) 1L else 0L
                    val seat = cmd("SEAT").copy(bookingId = b.id, revision = rev)
                    val update =
                        cmd("ASSIGN_BOOKING").copy(
                            id = b.id,
                            revision = rev,
                            tableId = tables[0],
                            localEnd = "2030-01-07T23:00",
                        )

                    suspend fun operate(
                        seating: Boolean,
                        source: DataSource,
                    ): Any? =
                        when {
                            seating -> SeatingRepository(source, clock = fixClock(20)).command(venue, STAFF, seat)
                            cancel && guest -> GuestBookingRepository(source).cancelByGuest(b.id, venue, 1003)
                            cancel ->
                                GuestBookingRepository(
                                    source,
                                ).updateByVenue(b.id, venue, BookingStatus.CANCELED, actorUserId = OWNER)
                            guest ->
                                GuestBookingRepository(source).updateByGuest(
                                    b.id,
                                    venue,
                                    1003,
                                    fixClock(21).instant(),
                                    3,
                                    "Synthetic",
                                    ZoneId.of("Europe/Moscow"),
                                )
                            else -> SeatingRepository(source, clock = seatingClock).command(venue, OWNER, update)
                        }
                    val results =
                        controlledRace(ds, "R3 guest=$guest cancel=$cancel seatFirst=$seatFirst", {
                            it.startsWith("SELECT id FROM venues")
                        }, { operate(seatFirst, it) }, { operate(!seatFirst, it) })
                    assertTrue(results[0].isSuccess, results.toString())
                    val final = fullRow(ds, "bookings", b.id)
                    if (seatFirst) {
                        if (!guest && !cancel) {
                            assertTrue(results[1].exceptionOrNull() is SeatingConflictException)
                        } else {
                            assertTrue(results[1].isSuccess)
                            assertNull(results[1].getOrThrow())
                        }
                        assertEquals("SEATED", final["status"])
                        assertNotNull(repo.state(venue, STAFF).tables[0].seating)
                    } else {
                        assertTrue(results[1].exceptionOrNull() is SeatingConflictException, results.toString())
                        assertNull(repo.state(venue, STAFF).tables[0].seating)
                        assertEquals(
                            if (cancel) {
                                "CANCELED"
                            } else if (guest) {
                                "PENDING"
                            } else {
                                "CONFIRMED"
                            },
                            final["status"],
                        )
                    }
                    println("FIX02_FINAL R3 guest=$guest cancel=$cancel seatFirst=$seatFirst booking=$final")
                }
            }
        }

    @Test
    fun `concurrent time changes queue only the winning guest notification`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                ds.maximumPoolSize = 8
                for (firstTime in listOf(21, 22)) {
                    val (venue, tables) = seedSeating(ds)
                    prepareGuestChoice(ds, venue, tables)
                    val repo = SeatingRepository(ds, clock = seatingClock)
                    val b =
                        repo.guestBooking(
                            venue,
                            1003,
                            cmd(
                                "GUEST_BOOKING",
                            ).copy(tableId = tables[0], partySize = 2, localStart = "2030-01-07T20:00"),
                        )
                    GuestBookingRepository(ds).updateByVenue(b.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)
                    val policy = TelegramTrafficPolicy.product()
                    val outbox = TelegramOutboxEnqueuer(TelegramOutboxRepository(ds, policy), seatingJson, policy)
                    val first =
                        cmd(
                            "ASSIGN_BOOKING",
                        ).copy(id = b.id, revision = 1, tableId = tables[0], localStart = "2030-01-07T$firstTime:00")
                    val second =
                        first.copy(
                            requestId = cmd("ASSIGN_BOOKING").requestId,
                            localStart = "2030-01-07T${43 - firstTime}:00",
                        )

                    suspend fun operate(
                        source: DataSource,
                        command: SeatingCommand,
                    ) = SeatingRepository(source, clock = seatingClock).command(venue, OWNER, command) { c, _ ->
                        outbox.enqueueBookingSendMessageInTransaction(
                            c,
                            1003,
                            "Synthetic ${command.localStart}",
                            dedupeKey = command.requestId,
                        )
                    }
                    val before = sideEffectCounts(ds)
                    val results =
                        controlledRace(ds, "R4 firstTime=$firstTime", {
                            it.startsWith("SELECT id FROM venues")
                        }, { operate(it, first) }, { operate(it, second) })
                    assertTrue(results[0].isSuccess)
                    assertTrue(results[1].exceptionOrNull() is SeatingConflictException)
                    assertEquals(results[0].getOrThrow(), operate(ds, first))
                    assertEquals(before[1] + 1, sideEffectCounts(ds)[1])
                    assertEquals(
                        fixClock(firstTime).instant().toString(),
                        repo.state(venue, STAFF).bookings.single().scheduledAt,
                    )
                    val bookings = GuestBookingRepository(ds)
                    val anchor = assertNotNull(bookings.findByVenue(b.id, venue)?.lastRescheduledAt)
                    val revision = repo.state(venue, STAFF).bookings.single().revision
                    val sameStart =
                        first.copy(
                            requestId = cmd("ASSIGN_BOOKING").requestId,
                            revision = revision,
                            partySize = 2,
                        )
                    operate(ds, sameStart)
                    assertEquals(anchor, bookings.findByVenue(b.id, venue)?.lastRescheduledAt)
                    assertEquals(before[1] + 1, sideEffectCounts(ds)[1])
                    println(
                        "FIX02_FINAL R4 firstTime=$firstTime booking=${fullRow(
                            ds,
                            "bookings",
                            b.id,
                        )} effects=${sideEffectCounts(ds)}",
                    )
                }
            }
        }

    private suspend fun controlledRace(
        ds: HikariDataSource,
        label: String,
        afterSql: (String) -> Boolean,
        first: suspend (DataSource) -> Any?,
        second: suspend (DataSource) -> Any?,
        during: suspend () -> Unit = {},
    ): List<Result<Any?>> =
        coroutineScope {
            val held = CountDownLatch(1)
            val release = CountDownLatch(1)
            val entered = CountDownLatch(1)
            val firstPid = AtomicInteger()
            val secondPid = AtomicInteger()
            val once = AtomicBoolean()

            fun observed(
                pid: AtomicInteger,
                holding: Boolean,
            ): DataSource =
                object : DataSource by ds {
                    override fun getConnection(): Connection {
                        val real = ds.connection
                        real.createStatement().use { it.execute("SET statement_timeout = '20s'") }
                        pid.set(real.rows("SELECT pg_backend_pid()") { it.getInt(1) }.single())
                        if (!holding) entered.countDown()
                        return Proxy.newProxyInstance(
                            Connection::class.java.classLoader,
                            arrayOf(Connection::class.java),
                        ) { _, method, args ->
                            try {
                                val value = method.invoke(real, *(args ?: emptyArray()))
                                if (holding && method.name == "prepareStatement" &&
                                    args?.firstOrNull() is String && value is PreparedStatement
                                ) {
                                    val sql = (args[0] as String).replace(Regex("\\s+"), " ").trim()
                                    Proxy.newProxyInstance(
                                        PreparedStatement::class.java.classLoader,
                                        arrayOf(PreparedStatement::class.java),
                                    ) { _, pm, pa ->
                                        try {
                                            val answer = pm.invoke(value, *(pa ?: emptyArray()))
                                            if (pm.name == "executeQuery" && afterSql(sql) &&
                                                once.compareAndSet(false, true)
                                            ) {
                                                held.countDown()
                                                check(release.await(20, TimeUnit.SECONDS))
                                            }
                                            answer
                                        } catch (e: InvocationTargetException) {
                                            throw e.targetException
                                        }
                                    }
                                } else {
                                    value
                                }
                            } catch (e: InvocationTargetException) {
                                throw e.targetException
                            }
                        } as Connection
                    }
                }
            val one = async(Dispatchers.IO) { runCatching { first(observed(firstPid, true)) } }
            assertTrue(held.await(20, TimeUnit.SECONDS), "First production lock: $label")
            val two = async(Dispatchers.IO) { runCatching { second(observed(secondPid, false)) } }
            try {
                assertTrue(entered.await(20, TimeUnit.SECONDS))
                assertNotEquals(firstPid.get(), secondPid.get())
                val waitingQuery =
                    withTimeout(8000) {
                        var query: String? = null
                        while (query == null) {
                            query =
                                ds.connection.use {
                                        c ->
                                    c.rows(
                                        "SELECT query FROM pg_stat_activity WHERE pid = ? " +
                                            "AND ? = ANY(pg_blocking_pids(pid))",
                                        secondPid.get(), firstPid.get(),
                                    ) {
                                        it.getString(1)
                                    }.singleOrNull()
                                }
                            if (query == null) delay(10)
                        }
                        query
                    }
                assertTrue(waitingQuery.contains("FROM venues"), waitingQuery)
                assertTrue(waitingQuery.contains("FOR NO KEY UPDATE"), waitingQuery)
                during()
                println(
                    "FIX02_LOCK $label firstPid=${firstPid.get()} secondPid=${secondPid.get()} " +
                        "blockedOn=$waitingQuery",
                )
            } finally {
                release.countDown()
            }
            listOf(one.await(), two.await()).also { println("FIX02_RESULTS $label $it") }
        }
}
