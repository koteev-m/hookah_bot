package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.runBlocking
import org.flywaydb.core.Flyway
import java.sql.SQLException
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class SeatingMigrationTest {
    @Test
    fun `H2 forward migration preserves legacy QR bookings sessions visits and closed financial snapshot`() {
        HikariDataSource(
            HikariConfig().apply {
                jdbcUrl = "jdbc:h2:mem:seating_forward_${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
                username = "sa"
                password = ""
            },
        ).use { verifyForward(it, "h2", "132") }
    }

    @Test
    fun `PostgreSQL forward migration preserves legacy QR bookings sessions visits and closed financial snapshot`() {
        PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase(), migrate = false).use {
            verifyForward(it, "postgresql", "131")
        }
    }

    @Test
    fun `H2 enables open reservations over V153 without altering history`() =
        runBlocking {
            HikariDataSource(
                HikariConfig().apply {
                    jdbcUrl = "jdbc:h2:mem:open_reservation_${UUID.randomUUID()};MODE=PostgreSQL;" +
                        "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
                    username = "sa"
                },
            ).use { verifyOpenReservations(it, "h2", "153", "154") }
        }

    @Test
    fun `PostgreSQL enables open reservations over V152 without altering history`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase(), migrate = false).use {
                verifyOpenReservations(it, "postgresql", "152", "153")
            }
        }

    @Test
    fun `H2 operational visits upgrade leaves historical attendance unclassified`() =
        runBlocking {
            HikariDataSource(
                HikariConfig().apply {
                    jdbcUrl = "jdbc:h2:mem:operational_visit_${UUID.randomUUID()};MODE=PostgreSQL;" +
                        "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
                    username = "sa"
                },
            ).use { verifyOperationalVisits(it, "h2", "154", "155") }
        }

    @Test
    fun `PostgreSQL operational visits upgrade leaves historical attendance unclassified`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase(), migrate = false).use {
                verifyOperationalVisits(it, "postgresql", "153", "154")
            }
        }

    @Test
    fun `H2 keeps prior order and allows off table service`() =
        runBlocking {
            HikariDataSource(
                HikariConfig().apply {
                    jdbcUrl = "jdbc:h2:mem:staff_order_${UUID.randomUUID()};MODE=PostgreSQL;" +
                        "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
                    username = "sa"
                    password = ""
                },
            ).use { verifyStaffOrders(it, "h2", "155", "156") }
        }

    @Test
    fun `PostgreSQL keeps prior order and allows off table service`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase(), migrate = false).use {
                verifyStaffOrders(it, "postgresql", "154", "155")
            }
        }

    private suspend fun verifyStaffOrders(
        ds: HikariDataSource,
        dialect: String,
        previous: String,
        next: String,
    ) {
        fun config() = Flyway.configure().dataSource(ds).locations("classpath:db/migration/$dialect")
        val old = config().target(previous).load()
        old.migrate()

        fun history(flyway: Flyway) = flyway.info().applied().map { Triple(it.version, it.script, it.checksum) }
        val before = history(old)
        val (venue, table) = seedSeating(ds, legacyUserSchema = true)
        val (other, _) = seedSeating(ds, legacyUserSchema = true)
        ds.connection.use { c ->
            val session =
                c.insert(
                    """
                    INSERT INTO table_sessions(venue_id,table_id,started_at,last_activity_at,expires_at,status)
                    VALUES (?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,TIMESTAMP '2030-01-30 00:00:00','ACTIVE')
                    """.trimIndent(),
                    venue,
                    table.first(),
                )
            val order =
                c.insert(
                    """
                    INSERT INTO orders(venue_id,table_id,table_session_id,status,display_number,display_date)
                    VALUES (?,?,?,'ACTIVE',1,DATE '2030-01-01')
                    """.trimIndent(),
                    venue,
                    table.first(),
                    session,
                )
            val current = config().target(next).load()
            assertEquals(listOf(next), current.info().pending().map { it.version.version })
            assertEquals(1, current.migrate().migrationsExecuted)
            current.validate()
            assertEquals(before, history(current).dropLast(1))
            assertEquals(next, current.info().current().version.version)
            assertEquals(
                Triple(table.first(), session, null),
                c.rows("SELECT * FROM orders WHERE id=?", order) {
                    Triple(
                        it.getLong("table_id"),
                        it.getLong("table_session_id"),
                        it.longOrNull("operational_visit_id"),
                    )
                }.single(),
            )
            val visit =
                c.insert(
                    """
                    INSERT INTO visits(venue_id,source,occurred_at,operational_arrived_at,operational_party_size)
                    VALUES (?,'WALK_IN',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,2)
                    """.trimIndent(),
                    venue,
                )

            fun offTable(
                tenant: Long,
                number: Int,
            ) = c.insert(
                """
                INSERT INTO orders(venue_id,operational_visit_id,status,display_number,display_date)
                VALUES (?,?,'ACTIVE',?,DATE '2030-01-01')
                """.trimIndent(),
                tenant,
                visit,
                number,
            )
            assertFailsWith<SQLException> { offTable(other, 1) }
            val offTable = offTable(venue, 2)
            assertFailsWith<SQLException> { offTable(venue, 3) }
            c.write("UPDATE orders SET status='CLOSED' WHERE id=?", offTable)
            offTable(venue, 3)
        }
    }

    private suspend fun verifyOperationalVisits(
        ds: HikariDataSource,
        dialect: String,
        previous: String,
        next: String,
    ) {
        val config = { Flyway.configure().dataSource(ds).locations("classpath:db/migration/$dialect") }
        val earlier = config().target(previous).load()
        earlier.migrate()

        fun history(flyway: Flyway) = flyway.info().applied().map { Triple(it.version, it.script, it.checksum) }

        val before = history(earlier)
        val (venue, _) = seedSeating(ds, legacyUserSchema = true)
        ds.connection.use { c ->
            val id =
                c.insert(
                    "INSERT INTO visits(venue_id,user_id,source,occurred_at) " +
                        "VALUES (?,1003,'BOOKING_SEATED',CURRENT_TIMESTAMP)",
                    venue,
                )
            val current = config().target(next).load()
            assertEquals(1, current.migrate().migrationsExecuted)
            current.validate()
            assertEquals(before, history(current).dropLast(1))
            assertEquals(next, current.info().current().version.version)
            assertEquals(
                Triple("BOOKING_SEATED", null, null),
                c.rows(
                    "SELECT source,operational_arrived_at,operational_ended_at FROM visits WHERE id=?",
                    id,
                ) { Triple(it.getString(1), it.getObject(2), it.getObject(3)) }.single(),
            )
            assertFailsWith<SQLException> {
                c.write("UPDATE visits SET operational_ended_at=CURRENT_TIMESTAMP WHERE id=?", id)
            }
            config().load().migrate()
            assertEquals(emptyList(), SeatingRepository(ds, clock = seatingClock).state(venue, STAFF).visits)
        }
    }

    private suspend fun verifyOpenReservations(
        ds: HikariDataSource,
        dialect: String,
        previous: String,
        next: String,
    ) {
        val config = { Flyway.configure().dataSource(ds).locations("classpath:db/migration/$dialect") }
        val before = config().target(previous).load()
        before.migrate()

        fun history(flyway: Flyway) =
            flyway.info().applied().map { listOf(it.version, it.script, it.checksum, it.installedRank) }

        val existingHistory = history(before)
        assertEquals(previous.toInt(), existingHistory.size)
        val (venue, tables) = seedSeating(ds, legacyUserSchema = true)
        val finite = "TIMESTAMP '2030-01-10 20:00:00'"
        val start = "TIMESTAMP '2030-01-10 18:00:00'"

        fun insert(
            table: Long?,
            end: String,
            number: Int,
        ): Long =
            ds.connection.use { c ->
                c.insert(
                    """
                    INSERT INTO bookings(venue_id, user_id, table_id, scheduled_at, agreed_end_at, party_size, status,
                    display_date, display_number) VALUES (?, 1003, ?, $start, $end, 2, 'CONFIRMED', DATE '2030-01-10', ?)
                    """.trimIndent(),
                    venue,
                    table,
                    number,
                )
            }
        val historicalIds = listOf(insert(tables.first(), finite, 1), insert(null, "NULL", 2))

        fun rows() =
            ds.connection.use { c ->
                c.rows("SELECT * FROM bookings ORDER BY id") { rs ->
                    (1..rs.metaData.columnCount)
                        .filter { rs.metaData.getColumnLabel(it) != "open_period_agreed" }
                        .map { rs.getString(it) }
                }
            }
        val historicalRows = rows()
        assertEquals(historicalIds.size, historicalRows.size)
        assertFailsWith<SQLException> { insert(tables.first(), "NULL", 3) }
        val current = config().target(next).load()
        current.migrate()
        current.validate()
        assertEquals(existingHistory, history(current).dropLast(1))
        assertEquals(next, current.info().current().version.version)
        assertEquals("V${next}__open_table_reservations.sql", current.info().current().script)
        assertEquals(historicalRows, rows())
        ds.connection.use { c ->
            val historicalMarkers = c.rows("SELECT open_period_agreed FROM bookings ORDER BY id") { it.getBoolean(1) }
            assertEquals(listOf(false, false), historicalMarkers)
        }
        assertFailsWith<SQLException> { insert(tables.first(), start, 3) }
        assertFailsWith<SQLException> { insert(tables.first(), "TIMESTAMP '2030-01-10 17:59:59'", 3) }
        val openId = insert(tables.last(), "NULL", 3)
        ds.connection.use { c ->
            val storedTable = c.rows("SELECT table_id FROM bookings WHERE id = ?", openId) { it.getLong(1) }.single()
            assertEquals(tables.last(), storedTable)
            assertFailsWith<SQLException> {
                c.write(
                    "ALTER TABLE bookings ADD CONSTRAINT booking_table_interval CHECK " +
                        "(table_id IS NULL OR (agreed_end_at IS NOT NULL AND agreed_end_at > scheduled_at))",
                )
            }
        }
        assertEquals(historicalRows, rows().dropLast(1))
        current.validate()
    }

    private fun verifyForward(
        ds: HikariDataSource,
        dialect: String,
        previous: String,
    ) {
        Flyway.configure().dataSource(ds).locations("classpath:db/migration/$dialect").target(previous).load().migrate()
        val snapshot = "{\"syntheticClosedReport\":true,\"paidMinor\":12345}"
        val values =
            ds.connection.use { c ->
                c.write("INSERT INTO users(telegram_user_id) VALUES (2101)")
                val venue =
                    c.insert(
                        """
                        INSERT INTO venues(name, city, address, status) VALUES ('Migration venue','Test','Test','PUBLISHED')
                        """.trimIndent(),
                    )
                val table =
                    c.insert(
                        "INSERT INTO venue_tables(venue_id,table_number,is_active) VALUES (?,3,TRUE)",
                        venue,
                    )
                c.write(
                    "INSERT INTO table_tokens(table_id,token,is_active) VALUES (?,'synthetic-migration-qr',TRUE)",
                    table,
                )
                val booking =
                    c.insert(
                        """
                        INSERT INTO bookings(venue_id, user_id, scheduled_at, party_size, status, display_date,
                        display_number) VALUES (?, 2101, CURRENT_TIMESTAMP, 2,'SEATED', CURRENT_DATE, 1)
                        """.trimIndent(),
                        venue,
                    )
                val session =
                    c.insert(
                        """
                        INSERT INTO table_sessions(venue_id, table_id, started_at, last_activity_at, expires_at, ended_at,
                        status) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
                        CURRENT_TIMESTAMP,'ENDED')
                        """.trimIndent(),
                        venue,
                        table,
                    )
                val shift =
                    c.insert(
                        """
                        INSERT INTO venue_accounting_shifts(venue_id, status, timezone, opened_at, closed_at, final_report)
                        VALUES (?,'CLOSED','Europe/Moscow', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)
                        """.trimIndent(),
                        venue,
                        snapshot,
                    )
                val order =
                    c.insert(
                        """
                        INSERT INTO orders(venue_id, table_id, table_session_id, status, accounting_shift_id) VALUES (?, ?,
                        ?,'CLOSED', ?)
                        """.trimIndent(),
                        venue,
                        table,
                        session,
                        shift,
                    )
                val visit =
                    c.insert(
                        """
                        INSERT INTO visits(venue_id, user_id, booking_id, table_session_id, order_id, source, occurred_at)
                        VALUES (?, 2101, ?, ?, ?,'MERGED', CURRENT_TIMESTAMP)
                        """.trimIndent(),
                        venue,
                        booking,
                        session,
                        order,
                    )
                listOf(venue, table, booking, session, shift, order, visit)
            }
        Flyway.configure().dataSource(ds).locations("classpath:db/migration/$dialect").load().migrate()
        Flyway.configure().dataSource(ds).locations("classpath:db/migration/$dialect").load().validate()
        ds.connection.use { c ->
            assertEquals(
                "synthetic-migration-qr",
                c.rows(
                    "SELECT token FROM table_tokens WHERE table_id = ?",
                    values[1],
                ) {
                    it.getString(1)
                }.single(),
            )
            val table =
                c.rows("SELECT table_number,capacity,hall_id FROM venue_tables WHERE id = ?", values[1]) {
                    Triple(it.getInt(1), it.intOrNull("capacity"), it.longOrNull("hall_id"))
                }.single()
            assertEquals(3, table.first)
            assertNull(table.second)
            assertNull(table.third)
            val booking =
                c.rows(
                    "SELECT user_id,table_id,agreed_end_at,offline_guest_name FROM bookings WHERE id = ?",
                    values[2],
                ) {
                    listOf(it.getObject(1), it.getObject(2), it.getObject(3), it.getObject(4))
                }.single()
            assertEquals(2101L, (booking[0] as Number).toLong())
            assertEquals(listOf(null, null, null), booking.drop(1))
            assertEquals(
                snapshot,
                c.rows("SELECT final_report FROM venue_accounting_shifts WHERE id = ?", values[4]) {
                    it.getString(1)
                }.single(),
            )
            assertEquals(
                values[5],
                c.rows("SELECT order_id FROM visits WHERE id = ?", values[6]) { it.getLong(1) }.single(),
            )
            assertEquals(
                values[3],
                c.rows("SELECT table_session_id FROM orders WHERE id = ?", values[5]) {
                    it.getLong(1)
                }.single(),
            )
            assertEquals(0, c.rows("SELECT COUNT(*) FROM table_seatings") { it.getInt(1) }.single())
        }
    }
}
