package com.hookah.platform.backend.platform

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.VenuePublicationRequirement
import com.hookah.platform.backend.miniapp.venue.exec
import com.hookah.platform.backend.miniapp.venue.readyPublicationVenue
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestDatabase
import com.hookah.platform.backend.test.PostgresTestEnv
import com.hookah.platform.backend.test.migrateH2OnboardingFixture
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import org.h2.jdbcx.JdbcDataSource
import java.sql.Connection
import java.sql.DriverManager
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PlatformPipelineTest {
    @Test
    fun postgres() = verify(PostgresTestEnv.createDatabase())

    @Test
    fun h2() {
        val url = "jdbc:h2:mem:${UUID.randomUUID()};MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1"
        migrateH2OnboardingFixture(
            JdbcDataSource().apply {
                setURL(url)
                user = "sa"
                password = ""
            },
        )
        verify(PostgresTestDatabase("public", url, "sa", ""))
    }

    private fun verify(db: PostgresTestDatabase) =
        testApplication {
            val config =
                PostgresTestEnv.buildConfig(db).apply {
                    put("platform.ownerUserId", "1001")
                    put("billing.subscription.intervalSeconds", "0")
                }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            environment { this.config = config }
            application { module() }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            DriverManager.getConnection(db.jdbcUrl, db.user, db.password).use { it.seed() }
            val path = "/api/platform/pipeline"
            assertEquals(HttpStatusCode.Unauthorized, client.get("$path?section=venues").status)
            for (actor in listOf(1002L, 1003L, 1004L)) {
                val denied = client.get("$path?section=venues") { bearerAuth(tokens.issueToken(actor).token) }
                assertEquals(HttpStatusCode.Forbidden, denied.status)
            }
            val token = tokens.issueToken(1001).token
            for (query in listOf("filter=paid", "beforeId=0", "q=x&q=y", "extra=1", "q=${"x".repeat(101)}")) {
                val invalid = client.get("$path?section=applications&$query") { bearerAuth(token) }
                assertEquals(HttpStatusCode.BadRequest, invalid.status)
            }

            suspend fun read(query: String): PipelinePage {
                val response = client.get("$path?section=$query") { bearerAuth(token) }
                assertEquals(HttpStatusCode.OK, response.status, response.bodyAsText())
                assertTrue(response.headers[HttpHeaders.CacheControl].orEmpty().contains("no-store"))
                assertFalse("private-" in response.bodyAsText())
                return Json.decodeFromString<PipelinePage>(response.bodyAsText())
            }

            val first = read("applications")
            assertEquals(25L, first.counts["all"])
            assertEquals(21L, first.counts["pending"])
            assertEquals(1L, first.counts["linked"])
            assertEquals(2L, first.counts["approved"])
            assertEquals(1L, first.counts["unlinked"])
            val waiting = read("applications&filter=unlinked").rows.single()
            assertNull(waiting.venue)
            assertEquals("APPROVED", waiting.application?.status)
            assertEquals(20, first.rows.size)
            val next = read("applications&beforeId=${first.beforeId}")
            assertEquals(25, (first.rows + next.rows).distinctBy { it.id }.size)
            assertNull(next.beforeId)
            val linked = read("applications&filter=linked").rows.single()
            assertEquals("APPROVED", linked.application?.status)
            val venue = requireNotNull(linked.venue)
            assertEquals(7001L, venue.id)
            assertEquals(listOf(1002L, 1005L), venue.owners.map { it.userId }.sorted())
            assertEquals(emptyList(), venue.missing)
            assertEquals("past_due", venue.subscription)
            assertEquals(true, venue.availability?.available)
            assertEquals(1L, venue.confirmed)
            assertEquals("2020-01-31T23:45:00Z", venue.lastPaidAt)
            assertEquals(3L, venue.reconcile)
            assertEquals(1L, venue.overdue)
            assertEquals(venue, read("venues&filter=paid").rows.single().venue)
            assertEquals(venue, read("applications&q=7001").rows.single().venue)
            val search = read("venues&q=%25")
            assertEquals(1L, search.counts["all"])
            val active = requireNotNull(search.rows.single().venue)
            assertEquals("active", active.subscription)
            assertEquals(0L, active.confirmed)
            assertTrue(VenuePublicationRequirement.MENU in active.missing)
            assertEquals(false, active.availability?.available)
            val missing = requireNotNull(read("venues&q=7003").rows.single().venue)
            assertNull(missing.subscription)
            assertNull(missing.availability)
            assertTrue(missing.owners.isEmpty())
            val alerts = read("venues&filter=attention")
            assertEquals(setOf(7001L, 7003L, 7004L), alerts.rows.map { it.id }.toSet())
            assertTrue(alerts.rows.single { it.id == 7004L }.venue!!.trialExpired)
            assertEquals(1L, alerts.counts["trial"])
            assertTrue(read("venues&q=7006").rows.isEmpty())
            DriverManager.getConnection(db.jdbcUrl, db.user, db.password).use { connection ->
                connection.createStatement().use { statement ->
                    statement.executeQuery("SELECT COUNT(*) FROM venue_subscriptions WHERE venue_id = 7003").use {
                        assertTrue(it.next())
                        assertEquals(0, it.getInt(1))
                    }
                }
            }
        }

    private fun Connection.seed() {
        exec(
            "INSERT INTO users (telegram_user_id, telegram_subject) " +
                "VALUES (1001,1001), (1002,1002), (1003,1003), (1004,1004), (1005,1005)",
        )
        exec(
            """
            INSERT INTO venues (id, name, status) OVERRIDING SYSTEM VALUE VALUES
              (7001, 'Renamed', 'PUBLISHED'), (7002, '100%', 'DRAFT'), (7003, 'No data', 'PUBLISHED'),
              (7004, 'Old', 'DRAFT'), (7005, 'New', 'DRAFT'), (7006, 'Deleted', 'DELETED')
            """.trimIndent(),
        )
        readyPublicationVenue(this, 7001)
        exec(
            """
            INSERT INTO venue_members (venue_id, user_id, role) VALUES
              (7001, 1002, 'OWNER'), (7001, 1003, 'STAFF'), (7001, 1005, 'OWNER'),
              (7002, 1002, 'OWNER'), (7004, 1002, 'OWNER'), (7005, 1002, 'OWNER')
            """.trimIndent(),
        )
        exec(
            """
            INSERT INTO venue_subscriptions (venue_id, status, trial_end) VALUES
              (7001, 'PAST_DUE', NULL), (7002, 'ACTIVE', NULL),
              (7004, 'TRIAL', TIMESTAMP '2000-01-01 00:00:00'), (7005, 'TRIAL', TIMESTAMP '2099-01-01 00:00:00')
            """.trimIndent(),
        )
        val prefix =
            "INSERT INTO venue_connection_requests " +
                "(telegram_user_id, venue_name, city, contact, status, linked_venue_id)"
        exec("$prefix VALUES (1003, 'Next', 'City', 'private-contact', 'APPROVED', NULL)")
        exec("$prefix VALUES (1004, 'Original', 'City', 'private-contact', 'APPROVED', 7001)")
        exec("$prefix VALUES (1004, 'Other', 'City', 'private-contact', 'REJECTED', NULL)")
        exec("$prefix VALUES (1004, 'Other', 'City', 'private-contact', 'CANCELLED', NULL)")
        repeat(21) {
            exec("INSERT INTO users (telegram_user_id, telegram_subject) VALUES (90$it,90$it)")
            exec("$prefix VALUES (90$it, 'New', 'Other', 'private-contact', 'PENDING', NULL)")
        }
        for (n in 1..5) {
            val state = if (n == 5) "OPEN" else "PAID"
            val paid = if (n == 5) "NULL" else "TIMESTAMP '2020-01-31 23:45:00'"
            exec(
                """
                INSERT INTO billing_invoices
                (id, venue_id, period_start, period_end, due_at, amount_minor, currency,
                 description, provider, status, paid_at)
                OVERRIDING SYSTEM VALUE VALUES
                ($n, 7001, DATE '2020-0$n-01', DATE '2020-0$n-28', TIMESTAMP '2020-0$n-10 00:00:00',
                 500, 'RUB', 'private-note', 'manual', '$state', $paid)
                """.trimIndent(),
            )
        }
        exec(
            """
            INSERT INTO billing_payments
            (invoice_id, provider, provider_event_id, amount_minor, currency, status, occurred_at) VALUES
            (1, 'manual', 'manual:1', 500, 'RUB', 'SUCCEEDED', TIMESTAMP '2020-01-31 23:45:00'),
            (2, 'manual', 'manual:2', 501, 'RUB', 'SUCCEEDED', TIMESTAMP '2020-01-31 23:45:00'),
            (3, 'manual', 'manual:3', 500, 'RUB', 'SUCCEEDED', TIMESTAMP '2020-01-31 23:45:00'),
            (3, 'manual', 'private-event', 500, 'RUB', 'SUCCEEDED', TIMESTAMP '2020-01-31 23:45:00')
            """.trimIndent(),
        )
    }
}
