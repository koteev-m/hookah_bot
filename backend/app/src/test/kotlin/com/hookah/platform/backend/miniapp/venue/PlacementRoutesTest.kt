package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.sql.DriverManager
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PlacementRoutesTest {
    @Test
    fun `placement requests and moderation are scoped audited and idempotent`() =
        testApplication {
            val jdbc =
                "jdbc:h2:mem:placement-${UUID.randomUUID()};" +
                    "MODE=PostgreSQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "app.env" to "test",
                    "api.session.jwtSecret" to "placement-fixture",
                    "db.jdbcUrl" to jdbc,
                    "db.user" to "sa",
                    "db.password" to "",
                    "telegram.enabled" to "false",
                    "platform.ownerUserId" to "9001",
                    "billing.subscription.intervalSeconds" to "0",
                )
            environment { this.config = config }
            application { module() }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            seed(jdbc)
            val sessions = SessionTokenService(SessionTokenConfig.from(config, "test"))
            val venue = "/api/venue/101/placements"
            val platform = "/api/platform/placements"

            suspend fun get(
                path: String,
                actor: Long,
            ): HttpResponse = client.get(path) { bearerAuth(sessions.issueToken(actor).token) }

            suspend fun post(
                path: String,
                actor: Long,
                body: String,
            ): HttpResponse =
                client.post(path) {
                    bearerAuth(sessions.issueToken(actor).token)
                    contentType(ContentType.Application.Json)
                    setBody(body)
                }

            fun banner(
                id: Long,
                surface: String = "GLOBAL_PROMOTIONS_TOP",
            ) = """{"kind":"PROMOTION","surface":"$surface","promotionId":$id}"""

            val top = """{"kind":"VENUE","surface":"GLOBAL_PROMOTIONS_TOP"}"""
            for (actor in listOf(8003L, 8004L, 8005L, 9001L)) {
                assertEquals(HttpStatusCode.Forbidden, get(venue, actor).status)
                assertEquals(HttpStatusCode.Forbidden, post(venue, actor, top).status)
            }
            for (actor in listOf(8001L, 8002L, 8003L, 8004L)) {
                assertEquals(HttpStatusCode.Forbidden, get(platform, actor).status)
                assertEquals(
                    HttpStatusCode.Forbidden,
                    post("$platform/VENUE/1/moderate", actor, """{"action":"ARCHIVE"}""").status,
                )
            }
            assertEquals(
                HttpStatusCode.Forbidden,
                post("/api/venue/102/placements?venueId=101", 8001, top).status,
            )
            val eligible = get(venue, 8002).json().getValue("eligiblePromotions").jsonArray
            assertEquals(listOf(201L), eligible.map { it.jsonObject.getValue("id").jsonPrimitive.long })
            for (ineligible in listOf(202L, 203L, 204L, 222L)) {
                assertEquals(HttpStatusCode.NotFound, post(venue, 8001, banner(ineligible)).status)
            }
            assertEquals(
                HttpStatusCode.BadRequest,
                post(venue, 8001, """{"kind":"VENUE","surface":"VENUE_PROMOTIONS_TOP"}""").status,
            )
            assertEquals(
                HttpStatusCode.BadRequest,
                post(venue, 8001, """{"kind":"VENUE","surface":"GLOBAL_PROMOTIONS_TOP","price":10}""").status,
            )

            val simultaneous =
                coroutineScope {
                    listOf(8001L, 8002L).map { actor ->
                        async { post(venue, actor, banner(201)).json() }
                    }.awaitAll()
                }
            assertEquals(1, simultaneous.map { it.id() }.toSet().size)
            val global = "$platform/PROMOTION/${simultaneous.first().id()}/moderate"
            val localId = post(venue, 8002, banner(201, "VENUE_PROMOTIONS_TOP")).json().id()
            val local = "$platform/PROMOTION/$localId/moderate"
            val venueRequest = post(venue, 8001, top).json()
            val topId = venueRequest.id()
            assertFalse(venueRequest.containsKey("requester"))
            assertEquals("Asia/Yekaterinburg", venueRequest.getValue("timezone").jsonPrimitive.content)
            assertEquals(topId, post(venue, 8002, top).json().id())
            val venueTop = "$platform/VENUE/$topId/moderate"
            val pending = get("$platform?bucket=PENDING", 9001).json().getValue("items").jsonArray
            assertEquals(3, pending.size)
            val applicant =
                pending.map { it.jsonObject }.single { it.getValue("kind").jsonPrimitive.content == "VENUE" }
                    .getValue("requester").jsonObject
            assertEquals("Fixture Owner", applicant.getValue("name").jsonPrimitive.content)
            assertEquals("venue_owner", applicant.getValue("username").jsonPrimitive.content)
            assertEquals("OWNER", applicant.getValue("role").jsonPrimitive.content)
            assertEquals(0, get("/api/venue/102/placements", 8004).json().getValue("items").jsonArray.size)
            assertEquals(
                HttpStatusCode.BadRequest,
                post(global, 9001, """{"action":"APPROVE","durationDays":2}""").status,
            )
            assertEquals(
                HttpStatusCode.BadRequest,
                post(global, 9001, """{"action":"APPROVE","endDate":"2000-01-01"}""").status,
            )
            assertEquals(
                HttpStatusCode.BadRequest,
                post(venueTop, 9001, """{"action":"APPROVE","startDate":"2038-03-12","endDate":"2038-03-12"}""").status,
            )

            val approval = """{"action":"APPROVE","durationDays":7}"""
            val approved = post(global, 9001, approval).json()
            assertEquals(approved, post(global, 9001, approval).json())
            assertEquals("ACTIVE", approved.getValue("status").jsonPrimitive.content)
            assertEquals(
                HttpStatusCode.Conflict,
                post(global, 9001, """{"action":"APPROVE","durationDays":30}""").status,
            )
            val rejected = post(local, 9001, """{"action":"REJECT"}""").json()
            assertEquals("REJECTED", rejected.getValue("status").jsonPrimitive.content)
            val paused = post(global, 9001, """{"action":"PAUSE"}""").json()
            assertEquals("PAUSED", paused.getValue("status").jsonPrimitive.content)

            val topResponse = post(venueTop, 9001, """{"action":"APPROVE","durationDays":1}""").json()
            assertTrue(topResponse.getValue("scheduled").jsonPrimitive.boolean)
            val zone = ZoneId.of("Asia/Yekaterinburg")
            val start = Instant.parse(topResponse.getValue("startsAt").jsonPrimitive.content)
            val end = Instant.parse(topResponse.getValue("endsAt").jsonPrimitive.content)
            assertEquals(LocalDate.now(zone).plusDays(1).atStartOfDay(zone).toInstant(), start)
            assertEquals(start.plusSeconds(24 * 60 * 60).minusMillis(1), end)
            assertEquals(topResponse, post(venueTop, 9001, """{"action":"APPROVE","durationDays":1}""").json())
            assertEquals(2, get("$platform?bucket=FINISHED", 9001).json().getValue("items").jsonArray.size)
            assertEquals("3", scalar(jdbc, "SELECT COUNT(*) FROM audit_log WHERE action='PLACEMENT_REQUESTED'"))
            assertEquals("2", scalar(jdbc, "SELECT COUNT(*) FROM audit_log WHERE action='PLACEMENT_APPROVED'"))
            assertEquals("1", scalar(jdbc, "SELECT COUNT(*) FROM audit_log WHERE action='PLACEMENT_PAUSED'"))
            assertEquals("1", scalar(jdbc, "SELECT COUNT(*) FROM audit_log WHERE action='PLACEMENT_REJECTED'"))
            assertEquals("1", scalar(jdbc, "SELECT COUNT(*) FROM telegram_outbox WHERE chat_id=8001"))
            val outbound = scalar(jdbc, "SELECT payload_json FROM telegram_outbox WHERE chat_id=8001")
            assertTrue(outbound.contains("Заявка одобрена"))
            assertFalse(outbound.contains("Оплатить"))
        }

    private suspend fun HttpResponse.json(): JsonObject {
        val body = bodyAsText()
        assertEquals(HttpStatusCode.OK, status, body)
        return Json.parseToJsonElement(body).jsonObject
    }

    private fun JsonObject.id(): Long = getValue("id").jsonPrimitive.long

    private fun scalar(
        jdbc: String,
        query: String,
    ): String =
        DriverManager.getConnection(jdbc, "sa", "").use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(query).use {
                    check(it.next())
                    it.getString(1)
                }
            }
        }

    private fun seed(jdbc: String) {
        val statements =
            listOf(
                "INSERT INTO users(telegram_user_id, telegram_subject) " +
                    "VALUES (8001,8001),(8002,8002),(8003,8003),(8004,8004),(8005,8005),(9001,9001)",
                "UPDATE users SET first_name='Fixture',last_name='Owner',username='venue_owner' " +
                    "WHERE telegram_user_id=8001",
                "INSERT INTO venues(id,name,status) OVERRIDING SYSTEM VALUE VALUES (101,'Fixture','PUBLISHED'), " +
                    "(102,'Foreign','PUBLISHED')",
                "INSERT INTO venue_members(venue_id,user_id,role) VALUES (101,8001,'OWNER')," +
                    "(101,8002,'MANAGER'),(101,8003,'STAFF'),(102,8004,'OWNER')",
                "INSERT INTO venue_settings(venue_id,timezone) VALUES (101,'Asia/Yekaterinburg')",
                """
                INSERT INTO venue_promotions(id,venue_id,title,description,template_type,status,created_by_user_id)
                OVERRIDING SYSTEM VALUE VALUES
                (201,101,'Banner','Fixture','BANNER','DRAFT',8001),
                (202,101,'Text','Fixture','TEXT_ONLY','ACTIVE',8001),
                (203,101,'Archived','Fixture','BANNER','ARCHIVED',8001),
                (204,102,'Foreign banner','Fixture','BANNER','ACTIVE',8004)
                """.trimIndent(),
            )
        DriverManager.getConnection(jdbc, "sa", "").use { connection ->
            connection.createStatement().use { statement -> statements.forEach { statement.executeUpdate(it) } }
        }
    }
}
