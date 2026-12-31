package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.StaffChatNotifier
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.telegram.db.StaffChatNotificationRepository
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class BookingScheduleInterleavingPostgresTest {
    private fun scenario(block: suspend Scenario.() -> Unit) =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            PostgresTestEnv.createDataSource(database).use { ds ->
                application {
                    val policy = TelegramTrafficPolicy.unrestricted()
                    // Exercise the actual claim and outbox transaction. The Telegram worker stays disabled.
                    val notifier =
                        StaffChatNotifier(
                            VenueRepository(ds),
                            StaffChatNotificationRepository(ds, policy),
                            isTelegramActive = { true },
                            trafficPolicy = policy,
                            scope = this,
                        )
                    moduleWithOverrides(ModuleOverrides(seatingClock = seatingClock, staffChatNotifier = notifier))
                }
                assertEquals(HttpStatusCode.OK, client.get("/health").status)
                Scenario(client, ds, tokens).block()
            }
        }

    private class Scenario(
        val client: HttpClient,
        val ds: HikariDataSource,
        tokens: SessionTokenService,
    ) {
        val owner = tokens.issueToken(OWNER).token
        val manager = tokens.issueToken(STAFF).token
        val guest = tokens.issueToken(1003).token

        suspend fun venue(weekly: Boolean = false): Pair<Long, List<Long>> {
            val seeded = seedSeating(ds)
            val id = seeded.first
            ds.connection.use { c ->
                c.write(
                    "INSERT INTO venue_subscriptions(venue_id, status, paid_start) " +
                        "VALUES (?, 'ACTIVE', CURRENT_TIMESTAMP) ON CONFLICT (venue_id) DO UPDATE " +
                        "SET status = 'ACTIVE', trial_end = NULL, paid_start = EXCLUDED.paid_start",
                    id,
                )
                c.write(
                    "UPDATE venues SET staff_chat_id = ?, staff_chat_linked_at = CURRENT_TIMESTAMP WHERE id = ?",
                    -90000L - id,
                    id,
                )
                c.write("UPDATE venue_members SET role = 'MANAGER' WHERE venue_id = ? AND user_id = ?", id, STAFF)
                c.write(
                    "UPDATE venue_seating_rules SET limit_duration = FALSE, buffer_minutes = 10 WHERE venue_id = ?",
                    id,
                )
                if (!weekly) c.write("DELETE FROM venue_booking_hours WHERE venue_id = ?", id)
            }
            return seeded
        }

        suspend fun hours(
            id: Long,
            body: String = """{"opensAt":"18:00","closesAt":"23:00","isClosed":false}""",
            path: String = "overrides/2030-01-10",
            token: String = owner,
        ) = client.put("/api/venue/$id/schedule/$path") {
            bearerAuth(token)
            contentType(ContentType.Application.Json)
            setBody(body)
        }

        suspend fun remove(id: Long) =
            client.delete("/api/venue/$id/schedule/overrides/2030-01-10") { bearerAuth(owner) }

        suspend fun submit(
            id: Long,
            time: String = "20:00",
            date: String = "2030-01-10",
            booking: Long? = null,
            party: Int = 2,
            requestId: String? = null,
            actor: String = guest,
            comment: String? = null,
        ): HttpResponse {
            val action = if (booking == null) "create" else "update?venueId=$id"
            val key = if (booking == null) """"venueId":$id""" else """"bookingId":$booking"""
            return client.post("/api/guest/booking/$action") {
                bearerAuth(actor)
                contentType(ContentType.Application.Json)
                val operation = requestId?.let { ""","requestId":"$it"""" }.orEmpty()
                val note = comment?.let { ""","comment":"$it"""" }.orEmpty()
                setBody(
                    """{$key,"scheduledLocalDate":"$date","scheduledLocalTime":"$time",""" +
                        """"partySize":$party$operation$note}""",
                )
            }
        }

        suspend fun command(
            venue: Long,
            cmd: SeatingCommand,
        ) = client.post("/api/venue/$venue/hall/commands") {
            bearerAuth(owner)
            contentType(ContentType.Application.Json)
            setBody(seatingJson.encodeToString(cmd))
        }

        fun notices(venue: Long): Int =
            ds.connection.use { c ->
                c.rows("SELECT COUNT(*) FROM telegram_outbox WHERE chat_id = ?", -90000L - venue) {
                    it.getInt(1)
                }.single()
            }

        fun counts(): Map<String, Int> =
            ds.connection.use { c ->
                val tables =
                    listOf(
                        "bookings",
                        "booking_reminders",
                        "visits",
                        "audit_log",
                        "seating_operations",
                        "telegram_staff_chat_notifications",
                        "telegram_outbox",
                        "venue_booking_settings",
                    )
                tables.associateWith { table ->
                    c.rows("SELECT COUNT(*) FROM $table") { it.getInt(1) }.single()
                }
            }

        // Follow this connection's actual lock chain. Other test schemas cannot satisfy the barrier.
        private suspend fun waiter(blockingPid: Int): Int =
            withTimeout(10_000) {
                ds.connection.use { observer ->
                    var pid: Int? = null
                    while (pid == null) {
                        pid =
                            observer.rows(
                                """
                                SELECT pid FROM pg_stat_activity
                                WHERE datname = current_database() AND ? = ANY(pg_blocking_pids(pid))
                                """.trimIndent(),
                                blockingPid,
                            ) { it.getInt(1) }.singleOrNull()
                        if (pid == null) yield()
                    }
                    pid
                }
            }

        suspend fun ordered(
            venue: Long,
            first: suspend () -> HttpResponse,
            second: suspend () -> HttpResponse,
            independent: suspend () -> Unit = {},
        ) = coroutineScope {
            ds.connection.use { gate ->
                gate.autoCommit = false
                try {
                    val pid =
                        gate.rows("SELECT pg_backend_pid() FROM venues WHERE id = ? FOR NO KEY UPDATE", venue) {
                            it.getInt(1)
                        }.single()
                    val a = async { first() }
                    val waiting = waiter(pid)
                    val b = async { second() }
                    waiter(waiting)
                    independent()
                    gate.commit()
                    a.await() to b.await()
                } finally {
                    gate.rollback()
                }
            }
        }
    }

    private suspend fun HttpResponse.ok(): HttpResponse {
        assertEquals(HttpStatusCode.OK, status, bodyAsText())
        return this
    }

    private suspend fun HttpResponse.bookingId(): Long =
        Json.parseToJsonElement(ok().bodyAsText()).jsonObject.getValue("bookingId").jsonPrimitive.content.toLong()

    private suspend fun HttpResponse.rejected(code: String): String {
        assertEquals(HttpStatusCode.BadRequest, status, bodyAsText())
        val error = Json.parseToJsonElement(bodyAsText()).jsonObject.getValue("error").jsonObject
        assertEquals(code, error.getValue("code").jsonPrimitive.content)
        return error.getValue("message").jsonPrimitive.content
    }

    @Test
    fun `moving opening by fifteen minutes invalidates only a new bot slot and preserves its receipt`() =
        scenario {
            val (venue) = venue()
            hours(venue).ok()
            val repo = GuestBookingRepository(ds)
            val key = UUID.randomUUID().toString()
            val date = LocalDate.parse("2030-01-10")
            val at = Instant.parse("2030-01-10T17:00:00Z")

            suspend fun confirm(k: String) =
                repo.create(venue, 1003, at, 2, null, serviceDate = date, requestId = k, botSlot = true)

            val booking = confirm(key)
            hours(venue, """{"opensAt":"18:15","closesAt":"23:00"}""").ok()
            val before = counts()
            assertEquals(booking.copy(creationReplayed = true), confirm(key))
            assertEquals(booking.displayNumber, repo.botBookingNumber(venue, 1003, key))
            assertFailsWith<SeatingConflictException> { confirm(UUID.randomUUID().toString()) }
            assertEquals(before, counts())
            submit(venue, requestId = UUID.randomUUID().toString()).ok()
            println("Bot 18:00 -> 18:15 | 20:00 retry restored | new slot denied | Mini App allowed")
        }

    @Test
    fun `concurrent ordinary commands commit once and restore the receipt after confirmation and calendar removal`() =
        scenario {
            val (venue) = venue()
            hours(venue).ok()
            val key = UUID.randomUUID().toString()

            suspend fun send() = submit(venue, requestId = key, comment = "window")

            val before = counts()
            val (first, retry) = ordered(venue, { send() }, { send() })
            val id = first.bookingId()
            val receipt = first.bodyAsText()
            assertEquals(receipt, retry.ok().bodyAsText())
            assertEquals("1", fullRow(ds, "bookings", id)["display_number"])
            val created = counts()
            for (table in listOf(
                "bookings",
                "seating_operations",
                "audit_log",
                "telegram_staff_chat_notifications",
                "telegram_outbox",
            )) {
                assertEquals(before.getValue(table) + 1, created[table], table)
            }
            assertEquals(1, notices(venue))
            println("POST x2 concurrent | same receipt | id=$id | number=1 | bookings +1 | audit +1 | outbox +1")
            client.post("/api/venue/bookings/$id/confirm?venueId=$venue") { bearerAuth(owner) }.ok()
            remove(venue).ok()
            ds.connection.use { it.write("UPDATE venue_settings SET timezone = 'UTC' WHERE venue_id = ?", venue) }
            val confirmed = fullRow(ds, "bookings", id)
            val saved = counts()
            assertEquals(receipt, send().ok().bodyAsText())
            assertEquals(HttpStatusCode.Conflict, submit(venue, party = 3, requestId = key, comment = "window").status)
            assertEquals(HttpStatusCode.Conflict, submit(venue, requestId = key, comment = "hall").status)
            val changed = submit(venue, time = "20:30", requestId = key, comment = "window")
            assertEquals(HttpStatusCode.Conflict, changed.status)
            val error = Json.parseToJsonElement(changed.bodyAsText()).jsonObject.getValue("error").jsonObject
            assertEquals("SEATING_CONFLICT", error.getValue("code").jsonPrimitive.content)
            val reason = error.getValue("details").jsonObject.getValue("reason").jsonPrimitive.content
            assertEquals("IDEMPOTENCY_PAYLOAD_MISMATCH", reason)
            assertEquals(confirmed, fullRow(ds, "bookings", id))
            assertEquals(saved, counts())
            println("CONFIRM + DELETE -> retry 200 | original body | changes 409 | effects unchanged")
            ds.connection.use { c ->
                c.write("UPDATE venue_settings SET timezone = 'Europe/Moscow' WHERE venue_id = ?", venue)
            }
            hours(venue).ok()
            val another = submit(venue, requestId = UUID.randomUUID().toString(), comment = "window").bookingId()
            assertTrue(another != id)
            assertEquals("2", fullRow(ds, "bookings", another)["display_number"])
            assertEquals(2, notices(venue))
            println("Same fields, fresh key | id=$another | number=2 | staff notifications=2")
        }

    @Test
    fun `ordinary operation scopes venue and actor and checks current access even for replay`() =
        scenario {
            val (venue) = venue()
            val (other) = venue()
            hours(venue).ok()
            hours(other).ok()
            val key = UUID.randomUUID().toString()
            val id = submit(venue, requestId = key).bookingId()
            val second = submit(venue, requestId = key, actor = owner).bookingId()
            val third = submit(other, requestId = key).bookingId()
            assertEquals(3, setOf(id, second, third).size)
            assertEquals(2, notices(venue))
            assertEquals(1, notices(other))
            assertEquals(null, GuestBookingRepository(ds).botBookingNumber(venue, 1003, key))
            val saved = counts()
            assertEquals(HttpStatusCode.BadRequest, submit(venue, requestId = "invalid").status)
            ds.connection.use { it.write("UPDATE venues SET status = 'DRAFT' WHERE id = ?", venue) }
            assertEquals(HttpStatusCode.NotFound, submit(venue, requestId = key).status)
            assertEquals(saved, counts())
            assertEquals(third, submit(other, requestId = key).bookingId())
            println("Same key | independent actors and venues=3 | unpublished venue denied | effects unchanged")
        }

    @Test
    fun `ordinary rollback does not consume a key or number and keyless submissions remain independent`() =
        scenario {
            val (venue) = venue()
            val key = UUID.randomUUID().toString()
            val empty = counts()
            submit(venue, requestId = key).rejected("VENUE_SCHEDULE_NOT_CONFIGURED")
            assertEquals(empty, counts())
            hours(venue).ok()
            val repository =
                GuestBookingRepository(ds, checkpoint = { phase, _ ->
                    if (phase == "BEFORE_COMMIT") error("rollback receipt")
                })
            val before = counts()
            val failure =
                assertFailsWith<IllegalStateException> {
                    repository.create(venue, 1003, Instant.parse("2030-01-10T17:00:00Z"), 2, null, requestId = key)
                }
            assertEquals("rollback receipt", failure.message)
            assertEquals(before, counts())
            assertEquals(0, notices(venue))
            val id = submit(venue, requestId = key).bookingId()
            assertEquals("1", fullRow(ds, "bookings", id)["display_number"])
            assertEquals(1, notices(venue))
            assertTrue(submit(venue).bookingId() != submit(venue).bookingId())
            assertEquals(3, notices(venue))
            assertEquals(before.getValue("seating_operations") + 1, counts()["seating_operations"])
            println("Rollback before COMMIT | effects +0 | retry number=1 | two keyless POSTs independent")
        }

    @Test
    fun `last exception deleted first creates nothing and retry after restore starts at one`() =
        scenario {
            val (venue) = venue()
            hours(venue).ok()
            val before = counts()
            val (deleted, creation) = ordered(venue, { remove(venue) }, { submit(venue) })
            deleted.ok()
            val code = "VENUE_SCHEDULE_NOT_CONFIGURED"
            val message = creation.rejected(code)
            assertEquals("Заведение пока не настроило график бронирования.", message)
            assertEquals(message, submit(venue).rejected(code))
            assertEquals(before, counts())
            assertEquals(0, notices(venue))
            println("DELETE 200 -> POST 400 $code | bookings +0 | notifications +0 | effects unchanged")
            hours(venue).ok()
            val id = submit(venue).bookingId()
            assertEquals("1", fullRow(ds, "bookings", id)["display_number"])
            assertEquals(1, notices(venue))
        }

    @Test
    fun `booking first survives deletion confirmation table changes and lost reply across independent venues`() =
        scenario {
            val (venue, tables) = venue()
            val (other) = venue(weekly = true)
            hours(venue).ok()
            val (creation, deletion) =
                ordered(venue, { submit(venue) }, { remove(venue) }) {
                    withTimeout(10_000) { submit(other).ok() }
                }
            val id = creation.bookingId()
            deletion.ok()
            assertEquals(1, notices(venue))
            val before = fullRow(ds, "bookings", id)
            assertEquals("f", before["open_period_agreed"])
            assertEquals("10", before["buffer_minutes"])
            assertEquals("2", before["party_size"])
            assertEquals(null, before["duration_minutes"])
            val hall = "/api/venue/$venue/hall"
            client.post("/api/venue/bookings/$id/confirm?venueId=$venue") { bearerAuth(owner) }.ok()
            for (table in tables.take(2)) {
                val response = client.get("$hall/booking-availability/$id") { bearerAuth(owner) }.ok()
                val options = seatingJson.decodeFromString<TableAvailability>(response.bodyAsText())
                assertEquals("2030-01-10T20:00:00Z", options.agreedEndAt)
                val assign =
                    cmd("ASSIGN_BOOKING_TABLE").copy(id = id, revision = options.bookingRevision, tableId = table)
                command(venue, assign).ok()
                val saved = fullRow(ds, "bookings", id)
                val effects = counts()
                command(venue, assign).ok()
                assertEquals(saved, fullRow(ds, "bookings", id))
                assertEquals(effects, counts())
                assertEquals("$table", saved["table_id"])
                assertEquals("CONFIRMED", saved["status"])
                val terms =
                    listOf(
                        "id", "scheduled_at", "agreed_end_at", "duration_minutes", "buffer_minutes",
                        "party_size", "open_period_agreed", "display_date", "display_number", "created_at",
                    )
                for (key in terms) assertEquals(before.getValue(key), saved.getValue(key), key)
            }
            println("POST 200 -> DELETE 200 | independent 200 | confirm, assign, move, replay 200 | end 23:00 MSK")
        }

    @Test
    fun `weekly and range changes are authoritative for new times and failed edits keep history`() =
        scenario {
            val (venue) = venue(weekly = true)
            val id = submit(venue).bookingId()
            val before = fullRow(ds, "bookings", id)
            val effects = counts()
            val closed = """{"isClosed":true,"guestNote":"ремонт"}"""
            val (weekly, moved) =
                ordered(
                    venue,
                    { hours(venue, """{"isClosed":true}""", "weekly/4", manager) },
                    { submit(venue, time = "21:00", booking = id) },
                )
            weekly.ok()
            moved.rejected("VENUE_CLOSED_ON_SELECTED_DATE")
            assertEquals(before, fullRow(ds, "bookings", id))
            hours(venue).ok()
            val (range, changed) =
                ordered(
                    venue,
                    {
                        hours(
                            venue,
                            """{"fromDate":"2030-01-10","toDate":"2030-01-11","isClosed":true,"guestNote":"ремонт"}""",
                            "override-ranges/2030-01-10/2030-01-10",
                        )
                    },
                    { submit(venue, date = "2030-01-11", booking = id) },
                )
            range.ok()
            assertTrue(changed.rejected("VENUE_CLOSED_ON_SELECTED_DATE").contains("ремонт"))
            assertEquals(before, fullRow(ds, "bookings", id))
            assertEquals(effects, counts())
            assertEquals(1, notices(venue))
            val (a, b) = ordered(venue, { hours(venue, closed) }, { hours(venue, token = manager) })
            a.ok()
            b.ok()
            submit(venue, "22:01").rejected("VENUE_BOOKING_OUTSIDE_HOURS")
            assertEquals(id, submit(venue, party = 3, booking = id).bookingId())
            assertEquals(2, notices(venue))
            val edited = fullRow(ds, "bookings", id)
            assertEquals("3", edited["party_size"])
            assertEquals(before["agreed_end_at"], edited["agreed_end_at"])
            println("weekly, range -> edits 400 | original preserved | owner -> manager 200/200 | party 3")
        }

    @Test
    fun `duration changes and adjacent closed day bound the full interval including midnight`() =
        scenario {
            val (venue) = venue(weekly = true)
            ds.connection.use { c ->
                c.write(
                    "UPDATE venue_booking_hours SET opens_at = '00:00', closes_at = '00:00' WHERE venue_id = ?",
                    venue,
                )
            }
            val midnight = submit(venue, "00:00").bookingId()
            assertEquals("t", fullRow(ds, "bookings", midnight)["open_period_agreed"])
            val next = "overrides/2030-01-11"
            val (exception, finite) =
                ordered(venue, { hours(venue, """{"isClosed":true}""", next) }, { submit(venue) })
            exception.ok()
            val id = finite.bookingId()
            val repo = SeatingRepository(ds, clock = seatingClock)
            val rules = repo.state(venue, OWNER).rules
            val limit = cmd("RULES").copy(revision = rules.revision, rules = rules.copy(limitDuration = true))
            val before = counts()
            val (saved, overrun) = ordered(venue, { command(venue, limit) }, { submit(venue, "23:00") })
            saved.ok()
            assertEquals(HttpStatusCode.Conflict, overrun.status, overrun.bodyAsText())
            assertEquals(before.getValue("bookings"), counts().getValue("bookings"))
            assertEquals(2, notices(venue))
            val exact = submit(venue, "22:00").bookingId()
            val calendar = repo.state(venue, OWNER).bookings.associateBy { it.id }
            assertEquals("2030-01-10T21:00:00Z", calendar.getValue(id).agreedEndAt)
            assertEquals(calendar.getValue(id).agreedEndAt, calendar.getValue(exact).agreedEndAt)
            assertEquals("120", fullRow(ds, "bookings", exact)["duration_minutes"])
            assertEquals(null, calendar.getValue(midnight).agreedEndAt)
            assertTrue(calendar.getValue(midnight).openPeriodAgreed)
            println("00:00 24/7 open | next date closed -> end 00:00 | limit 120 min: 23:00 denied, 22:00 accepted")
        }

    @Test
    fun `unassigned venue choice and manual entry need hours and a committed command replays after deletion`() =
        scenario {
            val (venue) = venue()
            val manual = cmd("MANUAL_BOOKING").copy(localStart = "2030-01-10T19:00", name = "Test", partySize = 2)
            val before = counts()
            assertEquals(HttpStatusCode.Conflict, command(venue, manual).status)
            assertEquals(before, counts())
            ds.connection.use { c ->
                c.write(
                    "UPDATE venue_seating_rules SET use_plan = TRUE, guest_table_choice = TRUE WHERE venue_id = ?",
                    venue,
                )
            }
            val request = cmd("GUEST_BOOKING").copy(localStart = "2030-01-10T20:00", partySize = 2)

            suspend fun send() =
                client.post("/api/guest/venues/$venue/table-bookings") {
                    bearerAuth(guest)
                    contentType(ContentType.Application.Json)
                    setBody(seatingJson.encodeToString(request))
                }

            send().rejected("VENUE_SCHEDULE_NOT_CONFIGURED")
            assertEquals(before, counts())
            assertEquals(0, notices(venue))
            hours(venue).ok()
            val original = send().ok().bodyAsText()
            val saved = counts()
            assertEquals(before.getValue("bookings") + 1, saved.getValue("bookings"))
            val writes =
                listOf("audit_log", "seating_operations", "telegram_staff_chat_notifications", "telegram_outbox")
            for (table in writes) {
                assertEquals(before.getValue(table) + 1, saved.getValue(table), table)
            }
            remove(venue).ok()
            assertEquals(original, send().ok().bodyAsText())
            assertEquals(saved, counts())
            assertEquals(1, notices(venue))
            println("guest command replay after deletion | 1 booking, 1 operation, 1 audit, 1 outbox")
        }

    @Test
    fun `database timezone differs from venue and stale time zones cannot move the booking`() =
        scenario {
            val (venue) = venue()
            hours(venue, """{"opensAt":"18:00","closesAt":"02:00"}""").ok()
            val config =
                HikariConfig().apply {
                    jdbcUrl = ds.jdbcUrl
                    username = ds.username
                    password = ds.password
                    maximumPoolSize = 1
                    connectionInitSql = "SET TIME ZONE 'Pacific/Honolulu'"
                }
            HikariDataSource(config).use { isolated ->
                isolated.connection.use { c ->
                    assertEquals("Pacific/Honolulu", c.rows("SHOW TIME ZONE") { it.getString(1) }.single())
                }
                val bookings = GuestBookingRepository(isolated)
                val at = Instant.parse("2030-01-10T22:00:00Z")
                val b = bookings.create(venue, 1003, at, 2, null)
                assertEquals(Instant.parse("2030-01-10T23:00:00Z"), b.agreedEndAt)
                assertEquals("2030-01-10", b.displayDate.toString())
                val row = fullRow(ds, "bookings", b.id)
                assertFailsWith<SeatingConflictException> {
                    bookings.updateByGuest(b.id, venue, 1003, at.minusSeconds(3600), 3, null, ZoneId.of("UTC"))
                }
                assertEquals(row, fullRow(ds, "bookings", b.id))
                println("JVM=" + ZoneId.systemDefault() + " DB=Pacific/Honolulu venue=Europe/Moscow | overnight 02:00")
            }
        }

    @Test
    fun `a legacy booking without an agreement cannot gain a period from the current calendar`() =
        scenario {
            val (venue) = venue()
            hours(venue).ok()
            val id = submit(venue).bookingId()
            ds.connection.use { c ->
                c.write("UPDATE bookings SET agreed_end_at = NULL WHERE id = ?", id)
            }
            val before = fullRow(ds, "bookings", id)
            assertEquals("f", before["open_period_agreed"])
            assertEquals(null, before["duration_minutes"])
            val effects = counts()
            val moved = submit(venue, "19:00", booking = id)
            assertEquals(HttpStatusCode.Conflict, moved.status, moved.bodyAsText())
            assertTrue(moved.bodyAsText().contains("нет сохранённого окончания"))
            assertFailsWith<SeatingConflictException> {
                GuestBookingRepository(ds).updateByVenue(
                    id,
                    venue,
                    BookingStatus.CHANGED,
                    Instant.parse("2030-01-10T16:00:00Z"),
                    actorUserId = OWNER,
                )
            }
            assertEquals(before, fullRow(ds, "bookings", id))
            assertEquals(effects, counts())
            println("legacy without terms | move 409 | unchanged row and effects")
        }

    @Test
    fun `automatic closing beyond 31 days and overlapping service days use the checked shift`() =
        scenario {
            val (venue) = venue(weekly = true)
            ds.connection.use { c ->
                c.write(
                    "UPDATE venue_booking_hours SET opens_at = '00:00', closes_at = '00:00' WHERE venue_id = ?",
                    venue,
                )
            }
            hours(venue, """{"isClosed":true}""", "overrides/2030-02-19").ok()
            val long = submit(venue).bookingId()
            val repo = GuestBookingRepository(ds)
            val end = Instant.parse("2030-02-18T21:00:00Z")
            assertEquals(end, repo.findByVenue(long, venue)?.agreedEndAt)
            assertEquals(long, submit(venue, "19:00", booking = long).bookingId())
            assertEquals(end.minusSeconds(3600), repo.findByVenue(long, venue)?.agreedEndAt)
            val earlier = fullRow(ds, "bookings", long)
            val effects = counts()
            val late = submit(venue, "21:00", booking = long)
            assertEquals(HttpStatusCode.Conflict, late.status, late.bodyAsText())
            assertTrue(late.bodyAsText().contains("Выберите более раннее время"))
            val manual =
                cmd("MANUAL_BOOKING").copy(
                    localStart = "2030-01-10T20:00",
                    localEnd = "2030-02-19T00:00",
                    name = "Test",
                    partySize = 2,
                )
            assertTrue(command(venue, manual).rejected("INVALID_INPUT").contains("31 день"))
            assertEquals(earlier, fullRow(ds, "bookings", long))
            assertEquals(effects, counts())
            println("40 days | earlier 200 preserves length | later 409 unchanged | explicit 400")
            hours(venue, """{"opensAt":"18:00","closesAt":"02:00","isClosed":false}""").ok()
            val next = "overrides/2030-01-11"
            hours(venue, """{"opensAt":"00:00","closesAt":"04:00","isClosed":false}""", next).ok()
            val date = LocalDate.parse("2030-01-10")
            val start = Instant.parse("2030-01-10T21:30:00Z")
            val selected = repo.create(venue, 1003, start, 2, null, serviceDate = date)
            val closing = Instant.parse("2030-01-10T23:00:00Z")
            assertEquals(date, selected.displayDate)
            assertEquals(closing, selected.agreedEndAt)
            hours(venue, """{"opensAt":"00:00","closesAt":"01:00","isClosed":false}""", next).ok()
            val inferred = submit(venue, "00:30", "2030-01-11").bookingId()
            val overnight = repo.findByVenue(inferred, venue)
            assertEquals(date, overnight?.displayDate)
            assertEquals(closing, overnight?.agreedEndAt)
            println("40 days to closure | overlapping shifts 00:30 -> 02:00 | chosen and inferred service dates agree")
        }
}
