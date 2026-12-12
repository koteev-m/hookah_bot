package com.hookah.platform.backend.ai

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class VenueAssistantPostgresHttpTest {
    @Test
    fun `assistant uses current venue membership and never returns foreign data`() =
        testApplication {
            val db = PostgresTestEnv.createDatabase()
            val config =
                MapApplicationConfig(
                    "app.env" to "test",
                    "api.session.jwtSecret" to "test-secret",
                    "db.jdbcUrl" to db.jdbcUrl,
                    "db.user" to db.user,
                    "db.password" to db.password,
                    "telegram.enabled" to "false",
                    "telegram.platformOwnerId" to "99",
                    "ai.enabled" to "true",
                    "ai.provider" to "fake",
                )
            environment { this.config = config }
            application { module() }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))

            suspend fun ask(
                user: Long,
                role: String = "OWNER",
                venue: Int = 101,
                action: String = "SHIFT",
                expected: Long = user,
            ) = client.post("/api/venue/$venue/assistant") {
                if (user > 0) header(HttpHeaders.Authorization, "Bearer ${tokens.issueToken(user).token}")
                contentType(ContentType.Application.Json)
                setBody("""{"expectedUserId":$expected,"expectedRole":"$role","action":"$action"}""")
            }
            PostgresTestEnv.createDataSource(db).use { ds ->
                fun sql(query: String) = ds.connection.use { c -> c.createStatement().use { it.executeUpdate(query) } }
                sql(
                    "INSERT INTO venues(id,name,status) OVERRIDING SYSTEM VALUE VALUES " +
                        "(101,'private name','PUBLISHED'),(102,'Other','PUBLISHED')",
                )
                sql("INSERT INTO users(telegram_user_id) VALUES (7),(8),(9),(10),(99)")
                sql(
                    "INSERT INTO venue_members(venue_id,user_id,role) VALUES " +
                        "(101,7,'OWNER'),(101,8,'MANAGER'),(101,9,'STAFF')",
                )
                sql("INSERT INTO venue_settings(venue_id,timezone) VALUES (101,'Europe/Moscow')")
                assertEquals(HttpStatusCode.Unauthorized, ask(0).status)
                for (user in listOf(9L, 10L, 99L)) assertEquals(HttpStatusCode.Forbidden, ask(user).status)
                assertEquals(HttpStatusCode.Forbidden, ask(7, venue = 102).status)
                assertEquals(HttpStatusCode.Forbidden, ask(7, expected = 8).status)
                assertEquals(HttpStatusCode.Forbidden, ask(8).status)
                assertEquals(HttpStatusCode.BadRequest, ask(7, action = "PUBLISH").status)
                for ((actor, role) in listOf(7L to "OWNER", 8L to "MANAGER")) {
                    val response = ask(actor, role)
                    val body = response.bodyAsText()
                    assertEquals(HttpStatusCode.OK, response.status, body)
                    assertTrue(response.headers[HttpHeaders.CacheControl].orEmpty().contains("no-store"))
                    assertTrue("Открытой смены нет" in body && "Europe/Moscow" in body, body)
                    assertFalse("private name" in body)
                }
                sql("UPDATE venue_settings SET notify_orders_enabled=FALSE WHERE venue_id=101")
                val operations = ask(7, action = "OPERATIONS").bodyAsText()
                assertTrue("NOTIFICATIONS" in operations && "Отключены уведомления: заказы" in operations, operations)
                assertTrue("Нет активных столов" in operations && "Чат персонала не привязан" in operations)
                assertFalse("private name" in operations)
                val manager = ask(8, "MANAGER", action = "OPERATIONS").bodyAsText()
                assertTrue("Чат персонала не привязан" in manager)
                assertFalse("NOTIFICATIONS" in manager || "Отключены уведомления" in manager)
                sql("DELETE FROM venue_members WHERE user_id=8 AND venue_id=101")
                assertEquals(HttpStatusCode.Forbidden, ask(8, "MANAGER").status)
            }
        }
}
