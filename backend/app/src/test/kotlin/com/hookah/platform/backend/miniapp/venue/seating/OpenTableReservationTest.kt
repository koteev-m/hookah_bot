package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import java.time.Clock
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OpenTableReservationTest {
    @Test
    fun `H2 guest holds an open table and venue confirms another open booking`() =
        runBlocking { h2Seating().use { verifyOpenGuestFlow(it, concurrent = false) } }

    @Test
    fun `PostgreSQL guest holds an open table and concurrent confirmations select one winner`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use {
                verifyOpenGuestFlow(it, concurrent = true)
            }
        }

    private suspend fun verifyOpenGuestFlow(
        ds: HikariDataSource,
        concurrent: Boolean,
    ) {
        val (venue, tables) = seedSeating(ds)
        val repo = SeatingRepository(ds, clock = seatingClock)
        val bookings = GuestBookingRepository(ds)
        prepareGuestChoice(ds, venue, tables)
        ds.connection.use { c ->
            c.write(
                "UPDATE venue_booking_hours SET opens_at = TIME '00:00', closes_at = TIME '00:00' WHERE venue_id = ?",
                venue,
            )
        }
        val rules = repo.state(venue, OWNER).rules
        repo.command(
            venue,
            OWNER,
            cmd("RULES").copy(revision = rules.revision, rules = rules.copy(limitDuration = false, bufferMinutes = 10)),
        )
        val public = repo.availability(venue, "2030-01-09T20:00", 2)
        assertTrue(public.enabled)
        assertNull(public.agreedEndAt)
        assertEquals(tables.size, public.tables.size)
        assertTrue(public.tables.all { it.state == "AVAILABLE" })
        val addressed = cmd("GUEST_BOOKING").copy(localStart = "2030-01-09T20:00", tableId = tables[0], partySize = 2)
        val guestReserved = repo.guestBooking(venue, 1003, addressed)
        assertEquals(guestReserved, repo.guestBooking(venue, 1003, addressed))
        assertEquals(tables[0], bookings.findByVenue(guestReserved.id, venue)?.tableId)
        assertNull(bookings.findByVenue(guestReserved.id, venue)?.agreedEndAt)
        val guestRecord = assertNotNull(bookings.findByVenue(guestReserved.id, venue))
        val beforeGuestEdit = sideEffectCounts(ds)
        assertFailsWith<SeatingConflictException> {
            bookings.updateByGuest(guestRecord.id, venue, 1003, guestRecord.scheduledAt, 5, null)
        }
        assertEquals(guestRecord, bookings.findByVenue(guestRecord.id, venue))
        assertEquals(beforeGuestEdit, sideEffectCounts(ds))
        assertEquals(
            BookingStatus.CONFIRMED,
            bookings.updateByVenue(guestReserved.id, venue, BookingStatus.CONFIRMED, actorUserId = OWNER)?.status,
        )
        for ((tableId, capacity) in listOf(tables[1] to null, tables[2] to 1)) {
            val table = repo.state(venue, OWNER).tables.single { it.id == tableId }
            repo.command(
                venue,
                OWNER,
                cmd("TABLE").copy(
                    id = table.id,
                    revision = table.revision,
                    number = table.number,
                    capacity = capacity,
                    hallId = table.hallId,
                    layout = table.layout,
                ),
            )
        }
        val guestAvailability = repo.availability(venue, "2030-01-09T20:00", 2)
        val guestReasons = guestAvailability.tables.associate { it.id to it.reason }
        assertEquals("Вместимость не настроена.", guestReasons[tables[1]])
        assertEquals("Недостаточно мест. Выберите более вместительный стол.", guestReasons[tables[2]])
        val beforeRejectedChoices = sideEffectCounts(ds)
        for (tableId in tables.drop(1)) {
            val error =
                assertFailsWith<SeatingConflictException> {
                    repo.guestBooking(
                        venue,
                        1003,
                        cmd("GUEST_BOOKING").copy(localStart = "2030-01-09T20:00", tableId = tableId, partySize = 2),
                    )
                }
            assertEquals(guestReasons[tableId], error.message)
        }
        assertEquals(beforeRejectedChoices, sideEffectCounts(ds))

        suspend fun request(
            start: String,
            table: Long? = null,
        ) = repo.guestBooking(
            venue,
            1003,
            cmd("GUEST_BOOKING").copy(localStart = start, tableId = table, partySize = 2),
        )
        assertFailsWith<SeatingConflictException> { request("2030-01-10T20:00", tables[0]) }
        val legacy = request("2030-01-11T20:00")
        ds.connection.use { c -> c.write("UPDATE bookings SET open_period_agreed = FALSE WHERE id = ?", legacy.id) }
        val rescheduled =
            assertNotNull(
                bookings.updateByVenue(
                    legacy.id,
                    venue,
                    BookingStatus.CHANGED,
                    localInstant("2030-01-11T21:00", java.time.ZoneId.of("Europe/Moscow")),
                    actorUserId = OWNER,
                ),
            )
        assertNull(rescheduled.agreedEndAt)
        val hosted1 = request("2030-01-09T20:00")
        val hosted2 = request("2030-01-10T20:00")

        suspend fun confirm(
            id: Long,
            table: Long,
        ) = bookings.updateByVenue(
            id,
            venue,
            BookingStatus.CONFIRMED,
            actorUserId = OWNER,
            tableId = table,
            seatingRevision = 0,
        )

        val before = sideEffectCounts(ds)
        assertFailsWith<SeatingConflictException> { confirm(hosted1.id, tables[0]) }
        assertEquals(before, sideEffectCounts(ds))
        assertNull(bookings.findByVenue(hosted1.id, venue)?.tableId)
        val winner =
            if (concurrent) {
                val outcomes =
                    coroutineScope {
                        listOf(hosted1.id, hosted2.id).map { id ->
                            async(Dispatchers.IO) { runCatching { confirm(id, tables[1]) } }
                        }.map { it.await() }
                    }
                assertEquals(1, outcomes.count { it.exceptionOrNull() is SeatingConflictException })
                assertNotNull(outcomes.single { it.isSuccess }.getOrThrow())
            } else {
                assertNotNull(confirm(hosted1.id, tables[1])).also {
                    assertFailsWith<SeatingConflictException> { confirm(hosted2.id, tables[1]) }
                }
            }
        assertEquals(BookingStatus.CONFIRMED, winner.status)
        assertEquals(tables[1], winner.tableId)
        assertNull(winner.agreedEndAt)
        val loser = listOf(hosted1.id, hosted2.id).single { it != winner.id }
        assertEquals(BookingStatus.PENDING, bookings.findByVenue(loser, venue)?.status)
        assertNull(bookings.findByVenue(loser, venue)?.tableId)
        ds.connection.use { c ->
            c.write(
                "UPDATE venue_booking_hours SET opens_at = TIME '21:00', closes_at = TIME '23:00' WHERE venue_id = ?",
                venue,
            )
        }
        val confirmRescheduled =
            bookings.updateByVenue(
                rescheduled.id,
                venue,
                BookingStatus.CONFIRMED,
                actorUserId = OWNER,
                tableId = tables[2],
                seatingRevision = 1,
            )
        assertEquals(BookingStatus.CONFIRMED, confirmRescheduled?.status)
        assertNull(confirmRescheduled?.agreedEndAt)
        val assign = cmd("ASSIGN_BOOKING_TABLE").copy(id = loser, revision = 0, tableId = tables[2])
        assertFailsWith<SeatingConflictException> { repo.command(venue, OWNER, assign) }
        bookings.updateByVenue(rescheduled.id, venue, BookingStatus.CANCELED, actorUserId = OWNER)
        repo.command(venue, OWNER, assign)
        val preserved = assertNotNull(bookings.findByVenue(loser, venue))
        assertNull(preserved.agreedEndAt)
        assertEquals(tables[2], preserved.tableId)
        assertEquals(BookingStatus.PENDING, preserved.status)
        val commentOnly =
            bookings.updateByGuest(
                preserved.id,
                venue,
                1003,
                preserved.scheduledAt,
                preserved.partySize,
                "Synthetic note",
            )
        assertEquals(tables[2], commentOnly?.tableId)
        assertEquals(preserved.partySize, commentOnly?.partySize)
        assertNull(commentOnly?.agreedEndAt)
        val committed = sideEffectCounts(ds)
        assertNull(confirm(winner.id, tables[1]))
        assertEquals(committed, sideEffectCounts(ds))
        val arrival = SeatingRepository(ds, clock = Clock.fixed(winner.scheduledAt, ZoneOffset.UTC))
        val seat = cmd("SEAT").copy(bookingId = winner.id, revision = 1, tableId = tables[1])
        assertEquals(arrival.command(venue, STAFF, seat), arrival.command(venue, STAFF, seat))
        val later = SeatingRepository(ds, clock = Clock.fixed(winner.scheduledAt.plusSeconds(86_400), ZoneOffset.UTC))
        val physical = assertNotNull(later.state(venue, OWNER).tables.single { it.id == tables[1] }.seating)
        assertNull(physical.agreedEndAt)
        assertEquals(winner.id, physical.bookingId)
    }
}
