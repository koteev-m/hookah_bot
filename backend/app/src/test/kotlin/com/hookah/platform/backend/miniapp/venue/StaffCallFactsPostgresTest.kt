package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.dashboard.dashboardCall
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.tables.VenueTableRepository
import com.hookah.platform.backend.module
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import java.net.URLEncoder
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class StaffCallFactsPostgresTest {
    @Test
    fun `active queue keeps tied calls beyond the first page when an earlier row leaves the queue`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (other, foreign) = seedSeating(ds)
                val more = VenueTableRepository(ds).batchCreateTables(venue, (100..149).toList())
                val ids =
                    ds.connection.use { c ->
                        c.dashboardCall(other, foreign.first())
                        val tableIds = listOf(tables.first()) + more.map { it.tableId }
                        val calls = tableIds.map { c.dashboardCall(venue, it) }
                        c.write("UPDATE staff_calls SET created_at=CURRENT_TIMESTAMP WHERE venue_id=?", venue)
                        calls.sortedDescending()
                    }
                val path = "/api/venue/$venue/staff-calls"
                val token = tokens.issueToken(STAFF).token

                suspend fun page(query: String): VenueStaffCallsResponse {
                    val response = client.get(path + query) { bearerAuth(token) }
                    assertEquals(HttpStatusCode.OK, response.status)
                    assertEquals("private, no-store", response.headers[HttpHeaders.CacheControl])
                    return Json.decodeFromString(response.bodyAsText())
                }

                val first = page("?limit=50")
                assertEquals(ids.take(50), first.items.map { it.id })
                val cursor = URLEncoder.encode(assertNotNull(first.nextCursor), Charsets.UTF_8)
                val exact = page("?callId=${ids.last()}")
                assertNull(exact.nextCursor)
                assertEquals(ids.last(), exact.items.single().id)
                for (action in listOf("ack", "done")) {
                    val result = client.post("$path/${ids.first()}/$action") { bearerAuth(token) }
                    assertTrue(Json.decodeFromString<VenueStaffCallActionResponse>(result.bodyAsText()).applied)
                }
                val last = page("?limit=50&before=$cursor")
                assertNull(last.nextCursor)
                assertEquals(ids, (first.items + last.items).map { it.id })
                assertEquals(ids.drop(1), page("?limit=50").items.map { it.id })
                for (query in listOf("?before=invalid", "?before=$cursor&callId=1", "?before=$cursor&before=$cursor")) {
                    assertEquals(HttpStatusCode.BadRequest, client.get(path + query) { bearerAuth(token) }.status)
                }
                ds.connection.use { it.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=?", venue, STAFF) }
                assertEquals(HttpStatusCode.Forbidden, client.get("$path?before=$cursor") { bearerAuth(token) }.status)
            }
        }

    @Test
    fun `active and exact reads share actual transitions and never infer an ambiguous actor`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (other, otherTables) = seedSeating(ds)
                val foreign = ds.connection.use { it.dashboardCall(other, otherTables.first()) }
                val id =
                    ds.connection.use { c ->
                        c.write("UPDATE users SET first_name='Анна' WHERE telegram_user_id=?", STAFF)
                        c.write("UPDATE users SET first_name='Павел' WHERE telegram_user_id=?", OWNER)
                        c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,1003,'MANAGER')", venue)
                        c.dashboardCall(venue, tables.first())
                    }
                val path = "/api/venue/$venue/staff-calls"

                suspend fun calls(
                    actor: Long,
                    query: String = "",
                ): List<VenueStaffCallDto> {
                    val response = client.get(path + query) { bearerAuth(tokens.issueToken(actor).token) }
                    assertEquals(HttpStatusCode.OK, response.status, response.bodyAsText())
                    assertEquals("private, no-store", response.headers[HttpHeaders.CacheControl])
                    return Json.decodeFromString<VenueStaffCallsResponse>(response.bodyAsText()).items
                }

                suspend fun transition(
                    actor: Long,
                    action: String,
                ): Boolean {
                    val response = client.post("$path/$id/$action") { bearerAuth(tokens.issueToken(actor).token) }
                    assertEquals(HttpStatusCode.OK, response.status, response.bodyAsText())
                    return Json.decodeFromString<VenueStaffCallActionResponse>(response.bodyAsText()).applied
                }

                val exact = "?callId=$id"
                assertTrue(calls(OWNER, "?callId=$foreign").isEmpty())
                assertNull(calls(OWNER).single().acknowledgedAt)
                assertTrue(transition(STAFF, "ack"))
                val active = calls(OWNER).single()
                assertNotNull(active.acknowledgedAt)
                assertEquals("Анна", active.acknowledgedBy)
                assertEquals(active, calls(1003L, exact).single())
                // A different connection commits a demotion after admission, before the queue snapshot.
                val queue =
                    StaffCallRepository(ds, checkpoint = { point, _ ->
                        if (point == "BEFORE_QUEUE_ACCESS") {
                            ds.connection.use {
                                it.write(
                                    "UPDATE venue_members SET role='STAFF' WHERE venue_id=? AND user_id=1003",
                                    venue,
                                )
                            }
                        }
                    })
                val downgraded = queue.listActiveByVenue(venue, 20, id, viewerId = 1003L).single()
                assertNull(assertNotNull(downgraded.transitions).acknowledgedBy)
                assertNull(calls(1003L, exact).single().acknowledgedBy)
                ds.connection.use { it.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=1003", venue) }
                assertEquals(
                    HttpStatusCode.Forbidden,
                    client.get(path + exact) { bearerAuth(tokens.issueToken(1003L).token) }.status,
                )
                assertNull(calls(STAFF).single().acknowledgedBy)
                assertEquals(false, transition(OWNER, "ack"))
                assertEquals(active, calls(OWNER).single())
                assertTrue(transition(OWNER, "done"))
                assertTrue(calls(OWNER).isEmpty())
                val closed = calls(OWNER, exact).single()
                assertEquals("Павел", closed.completedBy)
                assertEquals("OPERATOR", closed.finishKind)
                assertEquals(active.acknowledgedAt, closed.acknowledgedAt)
                assertNull(calls(STAFF, exact).single().completedBy)
                val history = client.get("$path/history") { bearerAuth(tokens.issueToken(OWNER).token) }
                val row = Json.decodeFromString<VenueStaffCallHistoryResponse>(history.bodyAsText()).items.single()
                assertEquals(assertNotNull(closed.completedAt), row.completedAt)
                assertEquals(closed.acknowledgedBy, row.acknowledgedBy)
                assertEquals(closed.completedBy, row.completedBy)
                ds.connection.use { c ->
                    c.write(
                        """
                        INSERT INTO audit_log(actor_user_id, action, entity_type, entity_id, payload_json)
                        SELECT ?, action, entity_type, entity_id, payload_json FROM audit_log
                        WHERE entity_id=? AND action='STAFF_CALL_ACK'
                        """.trimIndent(),
                        OWNER,
                        venue,
                    )
                }
                assertNull(calls(OWNER, exact).single().acknowledgedBy)
                assertEquals("Павел", calls(OWNER, exact).single().completedBy)
            }
        }
}
