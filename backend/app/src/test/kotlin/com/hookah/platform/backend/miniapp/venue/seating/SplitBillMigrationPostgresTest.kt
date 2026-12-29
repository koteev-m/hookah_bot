package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand
import com.hookah.platform.backend.test.PostgresTestEnv
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.flywaydb.core.Flyway
import java.sql.Connection
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SplitBillMigrationPostgresTest {
    @Test
    fun `legacy payment keeps its V155 command fingerprint input`() {
        val command =
            AccountingCommand(
                requestId = "confirmed-legacy-payment",
                action = "PAY",
                shiftId = 1,
                saleId = "order:2",
                expectedVersion = 3,
                paymentMethod = "CASH",
                amountMinor = 12500,
            )
        val v155 =
            """
            {"requestId":"confirmed-legacy-payment","action":"PAY","shiftId":1,"saleId":"order:2",
            "expectedVersion":3,"tableId":null,"lines":[],"reason":null,"paymentMethod":"CASH",
            "amountMinor":12500,"paymentId":null,"expectedReportHash":null,"acknowledgeUnpaid":false}
            """.trimIndent().replace("\n", "")
        assertEquals(v155, Json { encodeDefaults = true }.encodeToString(command))
    }

    @Test
    fun `V155 history survives V156 before the new accounting writer is enabled`() {
        val database = PostgresTestEnv.createDatabase()
        val before =
            PostgresTestEnv.createDataSource(database, migrate = false).use { predecessor ->
                flyway(predecessor).target("155").load().migrate()
                predecessor.connection.use { c ->
                    c.execute("SET application_name = 'split_bill_v155_fixture'")
                    val venue =
                        c.scalar("INSERT INTO venues (name, status) VALUES ('Split fixture', 'PUBLISHED') RETURNING id")
                    c.execute("INSERT INTO users (telegram_user_id) VALUES (1001)")
                    val table =
                        c.scalar("INSERT INTO venue_tables (venue_id, table_number) VALUES ($venue, 104) RETURNING id")
                    val session =
                        c.scalar(
                            "INSERT INTO table_sessions " +
                                "(venue_id,table_id,started_at,last_activity_at,expires_at,ended_at,status) " +
                                "VALUES ($venue,$table,now(),now(),now(),now(),'ENDED') RETURNING id",
                        )
                    val shift =
                        c.scalar(
                            "INSERT INTO venue_accounting_shifts (venue_id,status,open_slot,timezone,opened_at) " +
                                "VALUES ($venue,'OPEN',1,'UTC',now()) RETURNING id",
                        )
                    val order =
                        c.scalar(
                            "INSERT INTO orders (venue_id,table_id,table_session_id,status,accounting_shift_id) " +
                                "VALUES ($venue,$table,$session,'CLOSED',$shift) RETURNING id",
                        )
                    c.execute(
                        "INSERT INTO tab (venue_id,table_session_id,type,owner_user_id,status) " +
                            "VALUES ($venue,$session,'PERSONAL',1001,'CLOSED')",
                    )
                    c.execute("INSERT INTO order_batches (order_id,source,status) VALUES ($order,'STAFF','DELIVERED')")
                    c.execute(
                        """INSERT INTO venue_accounting_sales (id,shift_id,snapshot_json)
                           VALUES ('order:$order',$shift,'{"paidMinor":12500,"payableMinor":12500}')""",
                    )
                    c.execute(
                        """
                           INSERT INTO venue_accounting_events
                               (shift_id,sale_id,actor_user_id,created_at,action,old_json,new_json)
                           VALUES ($shift,'order:$order',1001,now(),'PAY',
                                   '{"paidMinor":0}','{"paidMinor":12500}')""",
                    )
                    c.history()
                }
            }

        PostgresTestEnv.createDataSource(database, migrate = false).use { successor ->
            successor.connection.use { c ->
                val activePredecessors =
                    c.scalar("SELECT count(*) FROM pg_stat_activity WHERE application_name='split_bill_v155_fixture'")
                assertEquals("0", activePredecessors)
            }
            val migration = flyway(successor).load()
            assertEquals(
                listOf(
                    "V156__split_bill_accounts.sql",
                    "V157__guest_tab_transfer_requests.sql",
                    "V158__staff_work_sessions.sql",
                    "V159__user_identity.sql",
                    "V160__browser_access.sql",
                    "V161__unified_account.sql",
                    "V162__table_browser_visits.sql",
                    "V163__personal_duty.sql",
                    "V164__staff_today_visibility.sql",
                ),
                migration.info().pending().map {
                    it.script
                },
            )
            assertEquals(9, migration.migrate().migrationsExecuted)
            migration.validate()
            successor.connection.use { c ->
                assertEquals(before, c.history())
                assertEquals("0", c.scalar("SELECT count(*) FROM venue_accounting_events WHERE tab_id IS NOT NULL"))
                assertEquals("0", c.scalar("SELECT count(*) FROM order_tab_settlement_locks"))
                assertEquals("0", c.scalar("SELECT count(*) FROM split_bill_tab_requests"))
                assertTrue(
                    c.scalar(
                        "INSERT INTO tab (venue_id,table_session_id,type,split_bill_label) " +
                            "SELECT venue_id,id,'ANONYMOUS','Guest 2' FROM table_sessions RETURNING id",
                    ).toLong() > 0,
                )
            }
        }
    }

    private fun flyway(dataSource: DataSource) =
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration/postgresql")

    private fun Connection.history() =
        listOf(
            scalar("SELECT to_jsonb(t) - 'split_bill_label' FROM tab t"),
            scalar("SELECT to_jsonb(e) - 'tab_id' FROM venue_accounting_events e"),
            scalar("SELECT to_jsonb(s) FROM venue_accounting_sales s"),
            scalar("SELECT to_jsonb(b) FROM order_batches b"),
            scalar("SELECT to_jsonb(o) FROM orders o"),
        )

    private fun Connection.execute(sql: String) = createStatement().use { it.execute(sql) }

    private fun Connection.scalar(sql: String): String =
        createStatement().use { statement ->
            statement.executeQuery(sql).use { rows ->
                check(rows.next())
                rows.getString(1)
            }
        }
}
