package com.hookah.platform.backend.platform

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import java.sql.Connection
import java.sql.DriverManager
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PlatformVenueHistoryPostgresTest {
    @Test
    fun `platform history scopes evidence by venue and continues by audit id after a new write`() =
        testApplication {
            val db = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(db).apply { put("platform.ownerUserId", "1001") }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            environment { this.config = config }
            application { module() }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)

            DriverManager.getConnection(db.jdbcUrl, db.user, db.password).use { dbConnection ->
                val venue = dbConnection.insertId("INSERT INTO venues (name, status) VALUES ('History A', 'DRAFT')")
                val other = dbConnection.insertId("INSERT INTO venues (name, status) VALUES ('History B', 'DRAFT')")
                val empty = dbConnection.insertId("INSERT INTO venues (name, status) VALUES ('History C', 'DRAFT')")
                for (user in 1001L..1005L) {
                    dbConnection.execute(
                        "INSERT INTO users (telegram_user_id, telegram_subject, first_name) " +
                            "VALUES ($user,$user, 'private-name')",
                    )
                }
                for ((role, user) in listOf("OWNER" to 1002, "MANAGER" to 1003, "STAFF" to 1004)) {
                    dbConnection.execute(
                        "INSERT INTO venue_members (venue_id, user_id, role) VALUES ($venue, $user, '$role')",
                    )
                }

                val created = dbConnection.audit("VENUE_CREATE", "venue", venue, """{"status":"DRAFT"}""")
                repeat(17) {
                    dbConnection.audit(
                        "VENUE_STATUS_CHANGE",
                        "venue",
                        venue,
                        """{"fromStatus":"DRAFT","toStatus":"PUBLISHED"}""",
                    )
                }
                val malformed =
                    dbConnection.audit("VENUE_OWNER_ASSIGN", "venue", venue, """{"venueId":$venue,"userId":"1002"}""")
                val assigned =
                    dbConnection.audit(
                        "VENUE_OWNER_ASSIGN",
                        "venue",
                        venue,
                        """{"userId":1002,"role":"OWNER","phone":"private-data"}""",
                    )
                val revoked = dbConnection.audit("VENUE_OWNER_REVOKE", "venue", venue, """{"revokedUserId":1002}""")
                repeat(22) {
                    dbConnection.audit(
                        "VENUE_STAFF_ROLE_CHANGED",
                        "venue",
                        venue,
                        """{"oldRole":"MANAGER","newRole":"STAFF","reason":"OWNER"}""",
                        1003,
                    )
                }
                val memberRemoved =
                    dbConnection.audit("VENUE_STAFF_MEMBER_REMOVED", "venue", venue, """{"oldRole":"OWNER"}""", 1002)
                val memberDemoted =
                    dbConnection.audit(
                        "VENUE_STAFF_ROLE_CHANGED",
                        "venue",
                        venue,
                        """{"oldRole":"OWNER","newRole":"MANAGER"}""",
                        1002,
                    )
                val invited =
                    dbConnection.audit(
                        "VENUE_OWNER_INVITE_CREATE",
                        "venue",
                        venue,
                        """{"inviteHandle":"private-data"}""",
                    )
                val accepted =
                    listOf(
                        false to false,
                        true to true,
                        true to false,
                    ).map { (member, roleChanged) ->
                        dbConnection.audit(
                            "VENUE_OWNER_INVITE_ACCEPT",
                            "venue",
                            venue,
                            """{"alreadyMember":$member,"roleChanged":$roleChanged,
                               "inviteHandle":"private-data","userId":1005}""",
                            target = 1002,
                            actor = 1002,
                        )
                    }
                val originalInvoice = dbConnection.invoice(venue, "VOID")
                val replacement = dbConnection.invoice(venue, "OPEN")
                val foreignReplacement = dbConnection.invoice(other, "OPEN")
                dbConnection.correction(originalInvoice, replacement, 1001)
                val corrected =
                    dbConnection.audit(
                        "BILLING_INVOICE_CORRECTED",
                        "billing_invoice",
                        originalInvoice,
                        """{"venueId":$venue,"newStatus":"VOID","previousStatus":"OPEN",
                           "reason":"private-data","replacementInvoiceId":$replacement}""",
                    )
                val withoutReplacement = dbConnection.invoice(venue, "VOID", "2026-11-01", "2026-12-01")
                dbConnection.correction(withoutReplacement, null, 1001)
                val voidOnly =
                    dbConnection.audit(
                        "BILLING_INVOICE_CORRECTED",
                        "billing_invoice",
                        withoutReplacement,
                        """{"venueId":$venue,"newStatus":"VOID","replacementInvoiceId":null}""",
                    )
                val contradictory =
                    dbConnection.audit(
                        "BILLING_INVOICE_CORRECTED",
                        "billing_invoice",
                        originalInvoice,
                        """{"venueId":$venue,"newStatus":"VOID","replacementInvoiceId":null}""",
                    )
                val unverified =
                    dbConnection.audit(
                        "BILLING_INVOICE_CORRECTED",
                        "billing_invoice",
                        originalInvoice,
                        """{"venueId":$venue,"replacementInvoiceId":$foreignReplacement,"previousStatus":"PAID"}""",
                    )
                dbConnection.audit(
                    "BILLING_INVOICE_CORRECTED",
                    "billing_invoice",
                    foreignReplacement,
                    """{"venueId":$venue}""",
                )
                dbConnection.audit("VENUE_OWNER_ASSIGN", "venue", other, """{"venueId":$venue,"userId":1002}""")
                dbConnection.audit("VENUE_STATUS_CHANGE", "booking", venue, """{"toStatus":"PUBLISHED"}""")
                dbConnection.audit("BOOKING_CHAT_MESSAGE", "venue", venue, """{"text":"private-data"}""")

                val endpoint = "/api/platform/venues/$venue/history"
                assertEquals(HttpStatusCode.Unauthorized, client.get(endpoint).status)
                for (user in 1002L..1005L) {
                    val denied = client.get(endpoint) { bearerAuth(tokens.issueToken(user).token) }
                    assertEquals(HttpStatusCode.Forbidden, denied.status)
                }
                val token = tokens.issueToken(1001).token
                val firstResponse = client.get(endpoint) { bearerAuth(token) }
                assertEquals(HttpStatusCode.OK, firstResponse.status, firstResponse.bodyAsText())
                assertEquals("private, no-store", firstResponse.headers[HttpHeaders.CacheControl])
                val firstBody = firstResponse.bodyAsText()
                val privateFields =
                    listOf("private-data", "private-name", "inviteHandle", "reason", "payload", "previousRole", "phone")
                for (forbidden in privateFields) {
                    assertFalse(firstBody.contains(forbidden), "Unexpected field or value $forbidden")
                }
                val first = Json.decodeFromString<PlatformVenueHistoryResponse>(firstBody)
                assertEquals(20, first.entries.size)
                assertEquals(first.entries.last().id, first.nextBeforeId)
                val expectedStart =
                    listOf(unverified, contradictory, voidOnly, corrected) + accepted.reversed() +
                        listOf(invited, memberDemoted, memberRemoved, revoked, assigned, malformed)
                assertEquals(expectedStart, first.entries.take(expectedStart.size).map { it.id })
                val correction = first.entries.first { it.id == corrected }
                assertEquals(originalInvoice.toString(), correction.invoiceId)
                assertEquals(replacement.toString(), correction.replacementInvoiceId)
                assertEquals("VOID", correction.invoiceStatus?.name)
                assertEquals(null, first.entries.first { it.id == unverified }.replacementInvoiceId)
                assertEquals(null, first.entries.first { it.id == unverified }.previousInvoiceStatus)
                assertEquals(false, first.entries.first { it.id == voidOnly }.replacementRecorded)
                assertEquals(null, first.entries.first { it.id == contradictory }.replacementRecorded)
                assertEquals(false, first.entries.first { it.id == memberDemoted }.gainedOwnerAccess)
                assertEquals("1002", first.entries.first { it.id == memberRemoved }.targetUserId)
                for ((id, result) in accepted.zip(InviteAcceptanceOutcome.entries)) {
                    val event = first.entries.first { it.id == id }
                    assertEquals("1002", event.actorUserId)
                    assertEquals("1002", event.targetUserId)
                    assertEquals(result, event.inviteOutcome)
                }
                assertEquals(null, first.entries.first { it.id == malformed }.targetUserId)

                dbConnection.audit("VENUE_STATUS_CHANGE", "venue", venue, """{"toStatus":"HIDDEN"}""")
                val next = client.get("$endpoint?beforeId=${first.nextBeforeId}") { bearerAuth(token) }
                assertEquals(HttpStatusCode.OK, next.status)
                val second = Json.decodeFromString<PlatformVenueHistoryResponse>(next.bodyAsText())
                assertEquals(created, second.entries.last().id)
                assertEquals(null, second.nextBeforeId)
                assertEquals(31, (first.entries + second.entries).map { it.id }.toSet().size)
                val foreign = client.get("/api/platform/venues/$other/history") { bearerAuth(token) }
                val foreignEntries = Json.decodeFromString<PlatformVenueHistoryResponse>(foreign.bodyAsText()).entries
                assertTrue(foreignEntries.none { it.id == corrected })
                val emptyHistory = client.get("/api/platform/venues/$empty/history") { bearerAuth(token) }
                val emptyPage = Json.decodeFromString<PlatformVenueHistoryResponse>(emptyHistory.bodyAsText())
                val emptyEntries = emptyPage.entries
                assertTrue(emptyEntries.isEmpty())
                assertEquals(HttpStatusCode.BadRequest, client.get("$endpoint?beforeId=0") { bearerAuth(token) }.status)
                val missing = client.get("/api/platform/venues/9999999/history") { bearerAuth(token) }
                assertEquals(HttpStatusCode.NotFound, missing.status)
            }
        }

    private fun Connection.insertId(sql: String): Long =
        createStatement().use { statement ->
            statement.executeQuery("$sql RETURNING id").use {
                check(it.next())
                it.getLong(1)
            }
        }

    private fun Connection.execute(sql: String) {
        createStatement().use { it.executeUpdate(sql) }
    }

    private fun Connection.audit(
        action: String,
        entity: String,
        entityId: Long,
        payload: String,
        target: Long? = null,
        actor: Long = 1001,
    ): String =
        prepareStatement(
            """
            INSERT INTO audit_log (action, entity_type, entity_id, payload_json, actor_user_id, target_user_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, TIMESTAMP '2026-10-20 11:00:00') RETURNING id
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, action)
            statement.setString(2, entity)
            statement.setLong(3, entityId)
            statement.setString(4, payload)
            statement.setLong(5, actor)
            statement.setObject(6, target)
            statement.executeQuery().use {
                check(it.next())
                it.getString(1)
            }
        }

    private fun Connection.invoice(
        venueId: Long,
        state: String,
        start: String = "2026-10-01",
        end: String = "2026-11-01",
    ): Long =
        insertId(
            """
            INSERT INTO billing_invoices (venue_id, period_start, period_end, due_at, amount_minor, currency, description, provider, status)
            VALUES ($venueId, DATE '$start', DATE '$end', TIMESTAMP '$start 00:00:00', 10000, 'RUB', 'private-data', 'MANUAL', '$state')
            """.trimIndent(),
        )

    private fun Connection.correction(
        invoiceId: Long,
        replacementId: Long?,
        actor: Long,
    ) {
        prepareStatement(
            """
            INSERT INTO billing_invoice_corrections (operation_key, invoice_id, actor_user_id, request_fingerprint, replacement_invoice_id)
            VALUES (?, ?, ?, 'private-data', ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setObject(1, UUID.randomUUID())
            statement.setLong(2, invoiceId)
            statement.setLong(3, actor)
            statement.setObject(4, replacementId)
            statement.executeUpdate()
        }
    }
}
