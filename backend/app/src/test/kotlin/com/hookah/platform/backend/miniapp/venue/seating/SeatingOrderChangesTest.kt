package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.miniapp.OrderChanges
import com.hookah.platform.backend.miniapp.WatchedBill
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class SeatingOrderChangesTest {
    @Test
    fun onlyCommittedChangesReachTheAffectedTablesAndStaff() =
        runBlocking<Unit> {
            h2Seating().use { ds ->
                val (venue, tables) = seedSeating(ds)
                val changes = OrderChanges(waitMs = 1000)
                val repo = SeatingRepository(ds, clock = seatingClock, changes = changes)
                val (source, target) = tables
                val seat = cmd("SEAT").copy(tableId = source, partySize = 2)
                val first =
                    observe(changes, venue, tables, setOf(source)) {
                        repo.command(venue, STAFF, seat)
                    }
                val party = cmd("PARTY_SIZE").copy(id = first.id, revision = 0, tableId = source, partySize = 3)
                val extend = cmd("EXTEND").copy(id = first.id, revision = 1, localEnd = "2030-01-07T20:30")
                observe(changes, venue, tables, emptySet()) {
                    repo.command(venue, STAFF, party)
                    repo.command(venue, STAFF, extend)
                }
                val move = cmd("MOVE").copy(id = first.id, revision = 2, tableId = target)
                observe(changes, venue, tables, emptySet(), staff = false) {
                    val fail =
                        SeatingRepository(ds, clock = seatingClock, changes = changes) { phase, _ ->
                            if (phase == "BEFORE_COMMIT") error("Rollback")
                        }
                    assertFailsWith<IllegalStateException> { fail.command(venue, STAFF, move) }
                }
                val moved =
                    observe(changes, venue, tables, setOf(source, target)) {
                        repo.command(venue, STAFF, move)
                    }
                observe(changes, venue, tables, emptySet(), staff = false) {
                    assertEquals(moved, repo.command(venue, STAFF, move))
                }
                // RELEASE does not need a table hint. Route from the authoritative seating after MOVE.
                observe(changes, venue, tables, setOf(target)) {
                    repo.command(venue, STAFF, cmd("RELEASE").copy(id = moved.id, revision = moved.revision))
                }
            }
        }

    @Test
    fun endingAnUnseatedQrVisitOnlyRechecksItsOwnReaders() =
        runBlocking<Unit> {
            h2Seating().use { ds ->
                val (venue, tables) = seedSeating(ds)
                val changes = OrderChanges(waitMs = 1000)
                val repo = SeatingRepository(ds, clock = seatingClock, changes = changes)
                val table = tables.last()
                val now = seatingClock.instant()
                val session =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO table_sessions(venue_id,table_id,started_at," +
                                "last_activity_at,expires_at,status) " +
                                "VALUES (?,?,?,?,?,'ACTIVE')",
                            venue,
                            table,
                            now,
                            now,
                            now.plusSeconds(3600),
                        )
                    }
                observe(changes, venue, tables, setOf(table)) {
                    repo.command(venue, STAFF, cmd("END_QR").copy(id = session, tableId = table))
                }
            }
        }

    private suspend fun <T> observe(
        changes: OrderChanges,
        venue: Long,
        tables: List<Long>,
        affected: Set<Long>,
        staff: Boolean = true,
        write: suspend () -> T,
    ): T =
        coroutineScope {
            val start = changes.staffRevision(venue)
            val other = changes.staffRevision(venue + 1)
            val before = changes.revision("before")
            val after = changes.revision("after")
            val readers =
                (tables + tables.first()).flatMapIndexed { i, table ->
                    val scope = if (i == tables.size) venue + 1 else venue
                    listOf(true, false).map { calls ->
                        async(start = CoroutineStart.UNDISPATCHED) {
                            var reads = 0
                            changes.watch(table, scope, before, {}, table, calls) {
                                WatchedBill(if (++reads == 1) before else after)
                            }
                            val expected = if (scope == venue && table in affected) 2 else 1
                            assertEquals(expected, reads, "venue=$scope table=$table calls=$calls")
                        }
                    }
                }
            val result = write()
            assertEquals(staff, changes.staffRevision(venue) != start)
            assertEquals(other, changes.staffRevision(venue + 1))
            readers.forEach { it.await() }
            result
        }
}
