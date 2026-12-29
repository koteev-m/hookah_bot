package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.test.PostgresTestEnv
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VenueInfoMediaMigrationPostgresTest {
    @Test fun `V128 preserves exact legacy references ids order visibility and old migration checksums`() {
        val database = PostgresTestEnv.createDatabase()
        PostgresTestEnv.createDataSource(database, false).use { ds ->
            val before =
                Flyway.configure().dataSource(
                    ds,
                ).locations("classpath:db/migration/postgresql").target("127").load()
            before.migrate()
            ds.connection.use { assertEquals("PostgreSQL", it.metaData.databaseProductName) }
            ds.connection.use { c ->
                c.createStatement().use { s ->
                    s.execute(
                        """
                        INSERT INTO venues(id,name,city,address,status)
                        OVERRIDING SYSTEM VALUE
                        VALUES (700,'Synthetic','Test','Test','DRAFT')
                        """,
                    )
                    s.execute(
                        """
                        INSERT INTO venue_info_sections(id,venue_id,title,section_type,sort_order,is_visible)
                        OVERRIDING SYSTEM VALUE
                        VALUES (701,700,'Rules','rules',70,FALSE)
                        """,
                    )
                    s.execute(
                        """
                        INSERT INTO venue_info_section_media(id,section_id,media_type,telegram_file_id,sort_order)
                        OVERRIDING SYSTEM VALUE
                        VALUES (702,701,'pdf','legacy-exact-File_ID_001',90)
                        """,
                    )
                }
            }
            val after =
                Flyway.configure().dataSource(ds).locations("classpath:db/migration/postgresql").target("128").load()
            assertEquals(1, after.migrate().migrationsExecuted)
            assertTrue(after.validateWithResult().validationSuccessful)
            ds.connection.use { c ->
                c.createStatement().use { s ->
                    s.executeQuery(
                        """
                        SELECT m.*,s.is_visible AS section_visible
                        FROM venue_info_section_media m
                        JOIN venue_info_sections s ON s.id=m.section_id
                        WHERE m.id=702
                        """,
                    ).use {
                            r ->
                        assertTrue(r.next())
                        assertEquals("legacy-exact-File_ID_001", r.getString("telegram_file_id"))
                        assertEquals(90, r.getInt("sort_order"))
                        assertFalse(r.getBoolean("section_visible"))
                        assertTrue(r.getBoolean("is_visible"))
                        assertEquals("READY", r.getString("status"))
                        assertEquals("TELEGRAM_FILE", r.getString("source_type"))
                        assertNull(r.getString("public_id"))
                        assertNull(r.getString("object_key"))
                    }
                    s.executeQuery("SELECT COUNT(*) FROM venue_info_media_cleanup").use {
                        it.next()
                        assertEquals(0, it.getInt(1))
                    }
                }
            }
            assertEquals("128", after.info().current().version.version)
            val current = Flyway.configure().dataSource(ds).locations("classpath:db/migration/postgresql").load()
            assertEquals(
                listOf(
                    "129" to "V129__venue_public_addresses.sql",
                    "130" to "V130__backfill_venue_public_addresses.sql",
                    "131" to "V131__venue_accounting_shifts.sql",
                    "132" to "V132__halls_seating_table_booking.sql",
                    "133" to "V133__venue_dashboard_monitor_indexes.sql",
                    "134" to "V134__menu_featured.sql",
                    "135" to "V135__menu_featured_operations.sql",
                    "136" to "V136__loyalty_paid_lifecycle.sql",
                    "137" to "V137__loyalty_unit_corrections.sql",
                    "138" to "V138__analytics_transition_facts.sql",
                    "139" to "V139__order_closed_fact.sql",
                    "140" to "V140__accounting_create_result.sql",
                    "141" to "V141__guest_exit_event_id.sql",
                    "142" to "V142__telegram_chat_table_session.sql",
                    "143" to "V143__billing_courtesy_operation.sql",
                    "144" to "V144__guest_visit_generations.sql",
                    "145" to "V145__bot_prepared_checkouts.sql",
                    "146" to "V146__shift_extension_request_keys.sql",
                    "147" to "V147__shift_extension_terms_revision.sql",
                    "148" to "V148__venue_location_region.sql",
                    "149" to "V149__menu_item_photos.sql",
                    "150" to "V150__venue_branding.sql",
                    "151" to "V151__billing_invoice_corrections.sql",
                    "152" to "V152__suspension_provenance.sql",
                    "153" to "V153__open_table_reservations.sql",
                    "154" to "V154__operational_visits.sql",
                    "155" to "V155__staff_visit_orders.sql",
                    "156" to "V156__split_bill_accounts.sql",
                    "157" to "V157__guest_tab_transfer_requests.sql",
                    "158" to "V158__staff_work_sessions.sql",
                    "159" to "V159__user_identity.sql",
                    "160" to "V160__browser_access.sql",
                    "161" to "V161__unified_account.sql",
                    "162" to "V162__table_browser_visits.sql",
                    "163" to "V163__personal_duty.sql",
                    "164" to "V164__staff_today_visibility.sql",
                ),
                current.info().pending().map { it.version.version to it.script },
            )
            assertEquals(36, current.migrate().migrationsExecuted)
            assertEquals("164", current.info().current().version.version)
            assertTrue(current.info().pending().isEmpty())
            current.validate()
            assertEquals(0, current.migrate().migrationsExecuted)
        }
    }
}
