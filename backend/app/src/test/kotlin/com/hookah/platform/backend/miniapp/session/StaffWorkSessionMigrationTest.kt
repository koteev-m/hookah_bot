package com.hookah.platform.backend.miniapp.session

import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.test.PostgresTestEnv
import org.flywaydb.core.Flyway
import org.h2.jdbcx.JdbcDataSource
import java.sql.Connection
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals

class StaffWorkSessionMigrationTest {
    @Test
    fun `PostgreSQL V157 transfer and sale survive V158`() {
        val database = PostgresTestEnv.createDatabase()
        PostgresTestEnv.createDataSource(database, migrate = false).use {
            verifyMigration(it, "postgresql", "157", "158")
        }
    }

    @Test
    fun `H2 V158 transfer and sale survive V159`() {
        val dataSource =
            JdbcDataSource().apply {
                setURL(
                    "jdbc:h2:mem:staff-session-migration-${UUID.randomUUID()};MODE=PostgreSQL;" +
                        "DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1",
                )
                user = "sa"
                password = ""
            }
        verifyMigration(dataSource, "h2", "158", "159")
    }

    private fun verifyMigration(
        source: DataSource,
        dialect: String,
        previousVersion: String,
        targetVersion: String,
    ) {
        val location = "classpath:db/migration/$dialect"
        val previous = Flyway.configure().dataSource(source).locations(location).target(previousVersion).load()
        previous.migrate()
        val history = previous.info().applied().map { Triple(it.version, it.script, it.checksum) }
        assertEquals(previousVersion, previous.info().current().version.version)
        val before =
            source.connection.use { connection ->
                seed(connection)
                snapshot(connection)
            }

        val target = Flyway.configure().dataSource(source).locations(location).load()
        assertEquals(listOf("V${targetVersion}__staff_work_sessions.sql"), target.info().pending().map { it.script })
        assertEquals(1, target.migrate().migrationsExecuted)
        target.validate()
        assertEquals(targetVersion, target.info().current().version.version)
        assertEquals(history, target.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) })
        source.connection.use { connection ->
            assertEquals(before, snapshot(connection))
            assertEquals(0, connection.rows("SELECT COUNT(*) FROM staff_work_sessions") { it.getInt(1) }.single())
        }
    }

    private fun seed(connection: Connection) {
        val venue = connection.insert("INSERT INTO venues(name,status) VALUES ('Migration fixture','PUBLISHED')")
        connection.write("INSERT INTO users(telegram_user_id) VALUES (7),(8)")
        val table = connection.insert("INSERT INTO venue_tables(venue_id,table_number) VALUES (?,103)", venue)
        val session =
            connection.insert(
                "INSERT INTO table_sessions(venue_id,table_id,started_at,last_activity_at,expires_at,status) " +
                    "VALUES (?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'ACTIVE')",
                venue,
                table,
            )
        val shift =
            connection.insert(
                "INSERT INTO venue_accounting_shifts(venue_id,status,open_slot,timezone,opened_at) " +
                    "VALUES (?,'OPEN',1,'UTC',CURRENT_TIMESTAMP)",
                venue,
            )
        val order =
            connection.insert(
                "INSERT INTO orders(venue_id,table_id,table_session_id,status,accounting_shift_id) " +
                    "VALUES (?,?,?,'ACTIVE',?)",
                venue,
                table,
                session,
                shift,
            )
        val personal =
            connection.insert(
                "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) VALUES (?,?,'PERSONAL',7)",
                venue,
                session,
            )
        val shared =
            connection.insert(
                "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) VALUES (?,?,'SHARED',8)",
                venue,
                session,
            )
        connection.write(
            "INSERT INTO guest_tab_transfer_requests(table_session_id,order_id,personal_tab_id,shared_tab_id," +
                "requester_id,organizer_id,requester_generation,organizer_generation,request_id,source_version," +
                "rights_version,expires_at,status) VALUES (?,?,?,?,7,8,1,1,'transfer','source','rights',?,'PENDING')",
            session,
            order,
            personal,
            shared,
            Instant.parse("2099-01-01T00:00:00Z"),
        )
        connection.write(
            "INSERT INTO venue_accounting_sales(id,shift_id,snapshot_json) VALUES (?,?,?)",
            "order:$order",
            shift,
            """{"paidMinor":45000,"payableMinor":145000}""",
        )
    }

    private fun snapshot(connection: Connection): List<List<String>> {
        val transfers =
            connection.rows(
                "SELECT id,table_session_id,order_id,personal_tab_id,shared_tab_id,requester_id,organizer_id," +
                    "requester_generation,organizer_generation,request_id,source_version," +
                    "rights_version,expires_at,status " +
                    "FROM guest_tab_transfer_requests ORDER BY id",
            ) { row -> (1..14).map { row.getString(it) } }
        val sales =
            connection.rows("SELECT id,shift_id,snapshot_json FROM venue_accounting_sales ORDER BY id") { row ->
                (1..3).map { row.getString(it) }
            }
        assertEquals(1, transfers.size)
        assertEquals(1, sales.size)
        return transfers + sales
    }
}
