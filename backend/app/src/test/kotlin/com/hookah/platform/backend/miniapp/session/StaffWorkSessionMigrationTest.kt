package com.hookah.platform.backend.miniapp.session

import com.hookah.platform.backend.identity.TelegramUserId
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.User
import com.hookah.platform.backend.telegram.db.UserRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import kotlinx.coroutines.runBlocking
import org.flywaydb.core.Flyway
import org.h2.jdbcx.JdbcDataSource
import java.sql.Connection
import java.sql.SQLException
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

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

        val target = Flyway.configure().dataSource(source).locations(location).target(targetVersion).load()
        assertEquals(listOf("V${targetVersion}__staff_work_sessions.sql"), target.info().pending().map { it.script })
        assertEquals(1, target.migrate().migrationsExecuted)
        target.validate()
        assertEquals(targetVersion, target.info().current().version.version)
        assertEquals(history, target.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) })
        source.connection.use { connection ->
            assertEquals(before, snapshot(connection))
            assertEquals(0, connection.rows("SELECT COUNT(*) FROM staff_work_sessions") { it.getInt(1) }.single())
            connection.write("INSERT INTO venue_members(venue_id,user_id,role) SELECT id,7,'OWNER' FROM venues")
            connection.write(
                "INSERT INTO staff_work_sessions(session_id,user_id,launch_hash,membership_hash,proof_hash," +
                    "created_epoch,last_contact_epoch,issued_epoch,jwt_id) VALUES ('s',7,'a','b','c',10,10,10,'j')",
            )
        }
        val expected = targetVersion.toInt() + 1
        val identity = Flyway.configure().dataSource(source).locations(location).target(expected.toString()).load()
        val originalHistory = target.info().applied().map { Triple(it.version, it.script, it.checksum) }
        assertEquals(listOf("V${expected}__user_identity.sql"), identity.info().pending().map { it.script })
        assertEquals(1, identity.migrate().migrationsExecuted)
        identity.validate()
        assertEquals(expected.toString(), identity.info().current().version.version)
        val migratedHistory = identity.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) }
        assertEquals(originalHistory, migratedHistory)
        assertEquals(0, identity.migrate().migrationsExecuted)
        source.connection.use { connection ->
            assertEquals(before, snapshot(connection))
            assertEquals(
                listOf(7L, 8L),
                connection.rows("SELECT telegram_subject FROM users ORDER BY telegram_user_id") { it.getLong(1) },
            )
            assertEquals(
                listOf(7L),
                connection.rows(
                    "SELECT m.user_id FROM venue_members m JOIN staff_work_sessions s ON s.user_id=m.user_id " +
                        "WHERE m.role='OWNER' AND s.session_id='s' AND s.jwt_id='j'",
                ) { it.getLong(1) },
            )
            connection.write("INSERT INTO users(telegram_user_id,first_name) VALUES (9,'Internal'),(10,'Other')")
            assertFailsWith<SQLException> {
                connection.write("UPDATE users SET telegram_subject=10 WHERE telegram_user_id=9")
            }
            assertFailsWith<SQLException> {
                connection.write("UPDATE users SET telegram_subject=7 WHERE telegram_user_id=9")
            }
        }
        val users = UserRepository(source)
        runBlocking {
            assertEquals(UserId(7), users.resolveTelegram(TelegramUserId(7))?.userId)
            assertEquals(8L, users.telegramIdentity(UserId(8))?.privateChat()?.value)
            assertNull(users.upsert(User(id = 9, firstName = "Collision")))
            assertNull(users.resolveTelegram(TelegramUserId(9)))
            assertNull(users.telegramIdentity(UserId(9)))
            assertNull(users.findTelegramUserContact(9))
            assertEquals(UserId(11), users.upsert(User(id = 11))?.userId)
            assertEquals(UserId(11), users.upsert(User(id = 11))?.userId)
        }
        source.connection.use { connection ->
            val name = connection.rows("SELECT first_name FROM users WHERE telegram_user_id=9") { it.getString(1) }
            assertEquals("Internal", name.single())
        }
        val identityHistory = identity.info().applied().map { Triple(it.version, it.script, it.checksum) }
        val browser = Flyway.configure().dataSource(source).locations(location).target((expected + 1).toString()).load()
        assertEquals(listOf("V${expected + 1}__browser_access.sql"), browser.info().pending().map { it.script })
        assertEquals(1, browser.migrate().migrationsExecuted)
        browser.validate()
        assertEquals((expected + 1).toString(), browser.info().current().version.version)
        assertEquals(
            identityHistory,
            browser.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) },
        )
        assertEquals(0, browser.migrate().migrationsExecuted)
        source.connection.use { connection ->
            assertEquals(before, snapshot(connection))
            verifyBrowserUpgrade(connection)
            connection.write("INSERT INTO browser_accounts(user_id,user_handle) VALUES (7,'original')")
            connection.write(
                "INSERT INTO browser_sessions(device_id,user_id,token_hash,trusted,created_epoch,last_seen_epoch," +
                    "expires_epoch,verified_until,verification_id) VALUES ('existing',7,'token',true,1,1,5,3,'v')",
            )
            connection.write(
                "INSERT INTO browser_passkeys(credential_id,user_id,public_key_cose,signature_count," +
                    "backup_eligible,created_epoch) VALUES ('credential',7,'public',5,true,1)",
            )
        }
        val accessHistory = browser.info().applied().map { Triple(it.version, it.script, it.checksum) }
        val unified = Flyway.configure().dataSource(source).locations(location).target((expected + 2).toString()).load()
        assertEquals(listOf("V${expected + 2}__unified_account.sql"), unified.info().pending().map { it.script })
        assertEquals(1, unified.migrate().migrationsExecuted)
        unified.validate()
        assertEquals(
            accessHistory,
            unified.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) },
        )
        assertEquals(0, unified.migrate().migrationsExecuted)
        source.connection.use { c ->
            assertEquals(before, snapshot(c))
            verifyBrowserUpgrade(c, populated = true)
            assertEquals(
                listOf("original"),
                c.rows(
                    "SELECT a.user_handle FROM browser_accounts a JOIN browser_sessions s ON s.user_id=a.user_id " +
                        "JOIN browser_passkeys p ON p.user_id=a.user_id WHERE s.device_id='existing' " +
                        "AND NOT s.guest_only AND s.trusted AND s.token_hash='token' " +
                        "AND p.credential_id='credential' AND p.signature_count=5",
                ) { it.getString(1) },
            )
            assertEquals(0, c.rows("SELECT COUNT(*) FROM browser_identities") { it.getInt(1) }.single())
            val web = 4503599627370511L
            c.write("INSERT INTO users(telegram_user_id,telegram_subject) VALUES (?,12)", web)
            assertEquals(UserId(web), runBlocking { users.resolveTelegram(TelegramUserId(12)) }?.userId)
            assertFailsWith<SQLException> { c.write("UPDATE users SET telegram_subject=13 WHERE telegram_user_id=9") }
            assertFailsWith<SQLException> {
                c.write(
                    "UPDATE users SET telegram_subject=7 WHERE telegram_user_id=?",
                    web,
                )
            }
        }
        val historyBeforeVisits = unified.info().applied().map { Triple(it.version, it.script, it.checksum) }
        val visits = Flyway.configure().dataSource(source).locations(location).target((expected + 3).toString()).load()
        assertEquals(listOf("V${expected + 3}__table_browser_visits.sql"), visits.info().pending().map { it.script })
        assertEquals(1, visits.migrate().migrationsExecuted)
        visits.validate()
        assertEquals(
            historyBeforeVisits,
            visits.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) },
        )
        assertEquals(0, visits.migrate().migrationsExecuted)
        val historyBeforeDuty = visits.info().applied().map { Triple(it.version, it.script, it.checksum) }
        val duty = Flyway.configure().dataSource(source).locations(location).target((expected + 4).toString()).load()
        assertEquals(listOf("V${expected + 4}__personal_duty.sql"), duty.info().pending().map { it.script })
        assertEquals(1, duty.migrate().migrationsExecuted)
        duty.validate()
        assertEquals(
            historyBeforeDuty,
            duty.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) },
        )
        assertEquals(0, duty.migrate().migrationsExecuted)
        val beforeVisibility = duty.info().applied().map { Triple(it.version, it.script, it.checksum) }
        source.connection.use { c ->
            val profile =
                c.insert(
                    "INSERT INTO staff_profiles(venue_id,display_name,created_by_user_id," +
                        "is_guest_visible,published_at) " +
                        "SELECT id,'Test',7,TRUE,CURRENT_TIMESTAMP FROM venues",
                )
            c.write(
                "INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,status,manually_marked_active," +
                    "is_guest_visible,created_by_user_id) " +
                    "SELECT id,?,DATE '2030-01-01','active',TRUE,TRUE,7 FROM venues",
                profile,
            )
            c.write(
                "INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,status,manually_marked_active," +
                    "is_guest_visible,created_by_user_id) " +
                    "SELECT id,?,DATE '2030-01-02','canceled',FALSE,FALSE,7 FROM venues",
                profile,
            )
        }
        val visibility = Flyway.configure().dataSource(source).locations(location).load()
        val script = "V${expected + 5}__staff_today_visibility.sql"
        assertEquals(listOf(script), visibility.info().pending().map { it.script })
        assertEquals(1, visibility.migrate().migrationsExecuted)
        visibility.validate()
        val retained = visibility.info().applied().dropLast(1).map { Triple(it.version, it.script, it.checksum) }
        assertEquals(beforeVisibility, retained)
        assertEquals(0, visibility.migrate().migrationsExecuted)
        source.connection.use { c ->
            assertEquals(
                listOf(true, false),
                c.rows("SELECT is_visible FROM staff_today_visibility ORDER BY visibility_date") { it.getBoolean(1) },
            )
            assertEquals(
                2,
                c.rows("SELECT COUNT(*) FROM staff_shifts WHERE legacy_today_only") { it.getInt(1) }.single(),
            )
        }
        source.connection.use { c ->
            assertEquals(
                0,
                c.rows("SELECT COUNT(*) FROM venues WHERE duty_epoch IS NOT NULL") { it.getInt(1) }.single(),
            )
            assertEquals(
                0,
                c.rows(
                    "SELECT COUNT(*) FROM venue_members WHERE duty_version IS NOT NULL OR duty_policy <> 'SHIFT'",
                ) { it.getInt(1) }.single(),
            )
        }
        source.connection.use { c ->
            assertEquals(before, snapshot(c))
            assertEquals(0, c.rows("SELECT COUNT(*) FROM table_browser_visits") { it.getInt(1) }.single())
            assertEquals(
                listOf(4503599627370511L),
                c.rows("SELECT telegram_user_id FROM users WHERE telegram_subject=12") { it.getLong(1) },
            )
            assertEquals(
                listOf("token"),
                c.rows("SELECT token_hash FROM browser_sessions WHERE NOT guest_only") { it.getString(1) },
            )
        }
    }

    private fun verifyBrowserUpgrade(
        connection: Connection,
        populated: Boolean = false,
    ) {
        assertEquals(
            listOf(7L to 7L, 8L to 8L, 9L to null, 10L to null, 11L to 11L),
            connection.rows("SELECT telegram_user_id,telegram_subject FROM users ORDER BY telegram_user_id") {
                it.getLong(1) to it.getString(2)?.toLong()
            },
        )
        assertEquals(
            listOf(7L),
            connection.rows(
                "SELECT m.user_id FROM venue_members m JOIN staff_work_sessions s ON s.user_id=m.user_id " +
                    "WHERE m.role='OWNER' AND s.session_id='s' AND s.jwt_id='j' AND s.browser_device_id IS NULL " +
                    "AND NOT s.revoked AND NOT s.monitor_only AND NOT s.browser_logged_out",
            ) { it.getLong(1) },
        )
        val tables =
            listOf(
                "browser_accounts",
                "browser_passkeys",
                "browser_recovery_codes",
                "browser_sessions",
                "browser_challenges",
            )
        for (table in tables) {
            val seeded = table in setOf("browser_accounts", "browser_sessions", "browser_passkeys")
            val count = if (populated && seeded) 1 else 0
            assertEquals(count, connection.rows("SELECT COUNT(*) FROM $table") { it.getInt(1) }.single(), table)
        }
        assertFailsWith<SQLException> {
            connection.write("UPDATE staff_work_sessions SET browser_device_id='unknown' WHERE session_id='s'")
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
