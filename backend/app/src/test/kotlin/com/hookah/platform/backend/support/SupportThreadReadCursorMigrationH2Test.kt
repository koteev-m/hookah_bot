package com.hookah.platform.backend.support

import org.h2.jdbcx.JdbcDataSource
import java.util.UUID
import kotlin.test.Test

class SupportThreadReadCursorMigrationH2Test {
    @Test
    fun `legacy marker remains unbackfilled on H2`() {
        assertions().assertLegacyMarkerRemainsUnbackfilled()
    }

    @Test
    fun `cursor metadata index and migration head are exact on H2`() {
        assertions().assertExactMetadataIndexAndHead()
    }

    @Test
    fun `incompatible cursor column fails closed on H2`() {
        assertions().assertIncompatibleCursorColumnFailsClosed()
    }

    @Test
    fun `conflicting unread index follows H2 failure contract`() {
        assertions().assertConflictingUnreadIndexFollowsFailureContract()
    }

    @Test
    fun `reviewed following migrations reach current head without changing cursor contract`() {
        assertions().assertForwardMigrationReachesCurrentHead()
    }

    private fun assertions(): SupportThreadReadCursorMigrationAssertions =
        SupportThreadReadCursorMigrationAssertions(
            dataSource =
                JdbcDataSource().apply {
                    setURL(
                        "jdbc:h2:mem:support-thread-read-cursor-${UUID.randomUUID()};MODE=PostgreSQL;" +
                            "DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1",
                    )
                    user = "sa"
                    password = ""
                },
            location = "classpath:db/migration/h2",
            previousVersion = "126",
            expectedVersion = "127",
            expectedFollowingMigrations =
                mapOf(
                    "128" to "V128__staff_profile_photos.sql",
                    "129" to "V129__venue_info_media_objects.sql",
                    "130" to "V130__venue_public_addresses.sql",
                    "131" to "V131__backfill_venue_public_addresses.sql",
                    "132" to "V132__venue_accounting_shifts.sql",
                    "133" to "V133__halls_seating_table_booking.sql",
                    "134" to "V134__venue_dashboard_monitor_indexes.sql",
                    "135" to "V135__menu_featured.sql",
                    "136" to "V136__menu_featured_operations.sql",
                    "137" to "V137__loyalty_paid_lifecycle.sql",
                    "138" to "V138__loyalty_unit_corrections.sql",
                    "139" to "V139__analytics_transition_facts.sql",
                    "140" to "V140__order_closed_fact.sql",
                    "141" to "V141__accounting_create_result.sql",
                    "142" to "V142__guest_exit_event_id.sql",
                    "143" to "V143__telegram_chat_table_session.sql",
                    "144" to "V144__billing_courtesy_operation.sql",
                    "145" to "V145__guest_visit_generations.sql",
                    "146" to "V146__bot_prepared_checkouts.sql",
                    "147" to "V147__shift_extension_request_keys.sql",
                    "148" to "V148__shift_extension_terms_revision.sql",
                    "149" to "V149__venue_location_region.sql",
                    "150" to "V150__menu_item_photos.sql",
                    "151" to "V151__venue_branding.sql",
                    "152" to "V152__billing_invoice_corrections.sql",
                    "153" to "V153__suspension_provenance.sql",
                    "154" to "V154__open_table_reservations.sql",
                    "155" to "V155__operational_visits.sql",
                    "156" to "V156__staff_visit_orders.sql",
                    "157" to "V157__split_bill_accounts.sql",
                    "158" to "V158__guest_tab_transfer_requests.sql",
                    "159" to "V159__staff_work_sessions.sql",
                    "160" to "V160__user_identity.sql",
                    "161" to "V161__browser_access.sql",
                    "162" to "V162__unified_account.sql",
                    "163" to "V163__table_browser_visits.sql",
                    "164" to "V164__personal_duty.sql",
                    "165" to "V165__staff_today_visibility.sql",
                ),
            ddlFailureContract = MigrationDdlFailureContract.NON_TRANSACTIONAL,
        )
}
