package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.sql.DriverManager
import java.sql.Statement
import java.sql.Types
import java.time.Instant
import java.time.OffsetDateTime
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VenueBookingQueueTest {
    @Test
    fun `H2 paginates booking sections before filtering limits and enforces scope`() {
        val url =
            "jdbc:h2:mem:venue-queue-${UUID.randomUUID()};MODE=PostgreSQL;" +
                "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
        exerciseQueue(url, "sa", "")
    }

    @Test
    fun `PostgreSQL paginates booking sections before filtering limits and enforces scope`() {
        val db = PostgresTestEnv.createDatabase()
        exerciseQueue(db.jdbcUrl, db.user, db.password)
    }

    private fun exerciseQueue(
        url: String,
        username: String,
        password: String,
    ) = testApplication {
        val config =
            MapApplicationConfig(
                "app.env" to "test",
                "ktor.environment" to "test",
                "db.jdbcUrl" to url,
                "db.user" to username,
                "db.password" to password,
                "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                "telegram.enabled" to "false",
                "billing.subscriptionJob.enabled" to "false",
            )
        environment { this.config = config }
        application { module() }
        assertEquals(HttpStatusCode.OK, client.get("/health").status)
        val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
        DriverManager.getConnection(url, username, password).use { db ->
            fun write(sql: String): Long =
                db.prepareStatement(sql, Statement.RETURN_GENERATED_KEYS).use { statement ->
                    statement.executeUpdate()
                    statement.generatedKeys.use { keys -> if (keys.next()) keys.getLong(1) else 0 }
                }

            val venue = write("INSERT INTO venues(name,status) VALUES ('Queue fixture','PUBLISHED')")
            val foreign = write("INSERT INTO venues(name,status) VALUES ('Foreign','PUBLISHED')")
            write("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (7,7),(8,8),(9,9),(10,10),(11,11)")
            write("INSERT INTO venue_settings(venue_id,timezone) VALUES ($venue,'America/New_York')")
            write(
                "INSERT INTO venue_members(venue_id,user_id,role) VALUES " +
                    "($venue,7,'OWNER'),($venue,9,'MANAGER'),($venue,10,'STAFF')",
            )

            suspend fun get(
                query: String,
                actor: Long = 7,
                expected: HttpStatusCode = HttpStatusCode.OK,
                venueId: Long = venue,
            ): JsonObject {
                val response =
                    client.get("/api/venue/bookings?venueId=$venueId&$query") {
                        header(HttpHeaders.Authorization, "Bearer ${tokens.issueToken(actor).token}")
                    }
                val body = response.bodyAsText()
                assertEquals(expected, response.status, "$query $body")
                if (expected == HttpStatusCode.OK) {
                    assertEquals("private, no-store", response.headers[HttpHeaders.CacheControl])
                }
                return Json.parseToJsonElement(body).jsonObject
            }

            var display = 0

            fun booking(
                status: String,
                at: String,
                venueId: Long = venue,
                deadline: String? = null,
            ): Long =
                db.prepareStatement(
                    """
                    INSERT INTO bookings(venue_id,user_id,scheduled_at,status,display_date,display_number,
                        arrival_deadline_at, updated_at)
                    VALUES (?,8,?,?,DATE '2030-01-10',?,?,TIMESTAMP '2030-01-10 18:00:00')
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setObject(2, OffsetDateTime.parse(at))
                    statement.setString(3, status)
                    statement.setInt(4, ++display)
                    if (deadline == null) {
                        statement.setNull(5, Types.TIMESTAMP_WITH_TIMEZONE)
                    } else {
                        statement.setObject(5, OffsetDateTime.parse(deadline))
                    }
                    statement.executeUpdate()
                    statement.generatedKeys.use { keys ->
                        assertTrue(keys.next())
                        keys.getLong(1)
                    }
                }

            val waiting = List(105) { booking("CONFIRMED", "2030-01-11T01:00:00Z") }
            val late = booking("CONFIRMED", "2020-01-10T04:30:00Z", deadline = "2020-01-10T05:00:00Z")
            val at2330 = booking("CONFIRMED", "2030-01-11T04:30:00Z")
            val midnight = booking("CONFIRMED", "2030-01-11T05:00:00Z")
            val at0200 = booking("CONFIRMED", "2030-01-11T07:00:00Z")
            val at0400 = booking("CONFIRMED", "2030-01-11T09:00:00Z")
            val requests = List(27) { booking("PENDING", "2030-01-11T15:00:00Z") }
            val changed = booking("CHANGED", "2030-01-11T00:00:00Z")
            val canceled = booking("CANCELED", "2030-01-11T01:00:00Z")
            write(
                "UPDATE bookings SET canceled_by_role='GUEST', " +
                    "cancel_reason_text='Сменились планы' WHERE id=$canceled",
            )
            val noShow = booking("NO_SHOW", "2030-01-11T01:00:00Z")
            val expired = booking("EXPIRED", "2030-01-11T01:00:00Z")
            val seated = List(103) { booking("SEATED", "2030-01-11T01:00:00Z") }
            val foreignBooking = booking("PENDING", "2030-01-11T15:00:00Z", venueId = foreign)
            val messageBooking = waiting.last()
            val thread =
                write(
                    "INSERT INTO support_threads(venue_id,guest_user_id,category,status,thread_type," +
                        "assignee_scope,created_source,title,booking_id) VALUES " +
                        "($venue,8,'BOOKING','OPEN','BOOKING_THREAD','VENUE'," +
                        "'BOOKING_FLOW','Fixture',$messageBooking)",
                )
            val message =
                write(
                    "INSERT INTO support_messages(thread_id,author_user_id,author_role,source,text) " +
                        "VALUES ($thread,8,'GUEST','GUEST_MINIAPP','Fixture')",
                )
            write(
                "INSERT INTO support_thread_reads(thread_id,user_id,last_read_message_id) " +
                    "VALUES ($thread,9,$message)",
            )

            suspend fun readAll(query: String): List<Long> {
                val ids = mutableListOf<Long>()
                var cursor: String? = null
                do {
                    val request = query + (cursor?.let { "&cursor=$it" } ?: "")
                    val result = get(request)
                    val nextIds = result.ids()
                    assertTrue(nextIds.size <= 24)
                    ids += nextIds
                    cursor = result.cursor()
                    assertTrue(ids.size < 240)
                } while (cursor != null)
                assertEquals(ids.distinct(), ids)
                return ids
            }

            val requestPage = get("section=requests&date=2030-01-11")
            assertEquals(27, requestPage.page().getValue("pendingCount").jsonPrimitive.content.toInt())
            assertFalse(changed in requestPage.ids())
            assertEquals(requests + changed, readAll("section=requests"))
            assertEquals(late, get("section=expected").ids().first())
            assertEquals(
                listOf(late) + waiting + listOf(at2330, midnight, at0200, at0400),
                readAll("section=expected"),
            )
            assertEquals(listOf(midnight, at0200, at0400), readAll("section=expected&date=2030-01-11"))
            val atTwo = get("bookingId=$at0200").getValue("items").jsonArray.single().jsonObject
            assertEquals("02:00", atTwo.getValue("scheduledLocalTime").jsonPrimitive.content)
            assertEquals("2030-01-10", atTwo.getValue("serviceDate").jsonPrimitive.content)
            assertEquals(seated.asReversed() + listOf(expired, noShow, canceled), readAll("section=history"))
            assertEquals(listOf(noShow), readAll("section=history&outcome=NO_SHOW"))
            val canceledDto = get("bookingId=$canceled").getValue("items").jsonArray.single().jsonObject
            assertEquals("Сменились планы", canceledDto.getValue("cancelReason").jsonPrimitive.content)
            assertEquals(listOf(messageBooking), get("section=expected&unread=1").ids())
            assertTrue(get("section=expected&unread=1", actor = 9).ids().isEmpty())
            assertEquals(listOf(requests.last()), get("bookingId=${requests.last()}").ids())
            get("bookingId=$foreignBooking", expected = HttpStatusCode.NotFound)
            get("section=expected", venueId = foreign, expected = HttpStatusCode.Forbidden)
            get("section=expected", actor = 11, expected = HttpStatusCode.Forbidden)
            get("section=history", actor = 10, expected = HttpStatusCode.Forbidden)
            get("bookingId=$noShow", actor = 10, expected = HttpStatusCode.NotFound)
            get("section=expected&unread=1", actor = 10, expected = HttpStatusCode.Forbidden)
            assertNull(get("section=requests", actor = 10).page()["pendingCount"])
            assertNotNull(Instant.parse(requestPage.page().getValue("asOf").jsonPrimitive.content))
            for (query in listOf(
                "section=requests&outcome=SEATED",
                "section=expected&date=bad",
                "section=requests&cursor=bad",
                "section=requests&view=history",
                "section=history&bookingId=$noShow",
                "section=requests&section=expected",
            )) {
                get(query, expected = HttpStatusCode.BadRequest)
            }
            val cursor = assertNotNull(get("section=requests").cursor())
            get("section=history&cursor=$cursor", expected = HttpStatusCode.BadRequest)
            write("UPDATE bookings SET status='CONFIRMED' WHERE id=${requests.last()}")
            val next = get("section=requests&cursor=$cursor")
            assertEquals(26, next.page().getValue("pendingCount").jsonPrimitive.content.toInt())
            assertFalse(requests.last() in next.ids())
            assertEquals(20, get("unused=1").ids().size)
            assertEquals(50, get("view=history").ids().size)
        }
    }

    private fun JsonObject.page() = getValue("page").jsonObject

    private fun JsonObject.ids() =
        getValue("items").jsonArray.map { it.jsonObject.getValue("bookingId").jsonPrimitive.long }

    private fun JsonObject.cursor() = page()["nextCursor"]?.jsonPrimitive?.content?.takeUnless { it == "null" }
}
