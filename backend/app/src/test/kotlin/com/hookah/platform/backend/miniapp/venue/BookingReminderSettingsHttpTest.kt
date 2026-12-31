package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestEnv
import com.hookah.platform.backend.test.seedBookingCalendar
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.sql.SQLException
import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class BookingReminderSettingsHttpTest {
    @Test
    fun `manager membership stays locked until the recent reminder read finishes`() =
        testApplication {
            val db = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(db)
            environment { this.config = config }
            application { module() }
            val token = SessionTokenService(SessionTokenConfig.from(config, "test")).issueToken(8).token

            suspend fun read() =
                client.get("/api/venue/101/booking-settings/reminders") {
                    header(HttpHeaders.Authorization, "Bearer $token")
                }

            PostgresTestEnv.createDataSource(db).use { ds ->
                val revoke = "DELETE FROM venue_members WHERE venue_id = 101 AND user_id = 8"
                ds.connection.use { blocker ->
                    blocker.createStatement().use { sql ->
                        sql.executeUpdate("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (8,8)")
                        sql.executeUpdate(
                            "INSERT INTO venues(id,name,status,features) OVERRIDING SYSTEM VALUE " +
                                "VALUES (101,'First','PUBLISHED','{}')",
                        )
                        sql.executeUpdate("INSERT INTO venue_members(venue_id,user_id,role) VALUES (101,8,'MANAGER')")
                        assertEquals(HttpStatusCode.OK, read().status)
                        blocker.autoCommit = false
                        sql.execute("LOCK TABLE booking_reminders IN ACCESS EXCLUSIVE MODE")
                        coroutineScope {
                            val pending = async { read() }
                            val revoked =
                                try {
                                    // Wait for this HTTP request to reach the history SELECT, not for a fixed delay.
                                    withTimeout(10_000) {
                                        val waiting =
                                            "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted " +
                                                "AND relation = 'booking_reminders'::regclass " +
                                                "AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))"
                                        while (!sql.executeQuery(waiting).use { it.next() && it.getBoolean(1) }) {
                                            delay(10)
                                        }
                                    }
                                    ds.connection.use { writer ->
                                        writer.createStatement().use { update ->
                                            update.execute("SET lock_timeout = '300ms'")
                                            try {
                                                update.executeUpdate(revoke) == 1
                                            } catch (e: SQLException) {
                                                assertEquals("55P03", e.sqlState)
                                                false
                                            } finally {
                                                update.execute("RESET lock_timeout")
                                            }
                                        }
                                    }
                                } finally {
                                    blocker.rollback()
                                }
                            assertEquals(HttpStatusCode.OK, pending.await().status)
                            assertFalse(revoked, "Role was revoked before history was read")
                        }
                        blocker.autoCommit = true
                        assertEquals(1, sql.executeUpdate(revoke))
                        assertEquals(HttpStatusCode.Forbidden, read().status)
                    }
                }
            }
        }

    @Test
    fun `venue preferences are owner controlled scoped audited and independent from worker configuration`() =
        testApplication {
            val db = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(db)
            environment { this.config = config }
            application { module() }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            val path = "/api/venue/101/booking-settings/reminders"

            suspend fun read(user: Long) =
                client.get(path) {
                    header(HttpHeaders.Authorization, "Bearer ${tokens.issueToken(user).token}")
                }

            suspend fun set(
                user: Long,
                enabled: Boolean,
                revision: String = "0",
            ) = client.put(path) {
                header(HttpHeaders.Authorization, "Bearer ${tokens.issueToken(user).token}")
                contentType(ContentType.Application.Json)
                setBody("""{"enabled":$enabled,"revision":"$revision"}""")
            }

            PostgresTestEnv.createDataSource(db).use { ds ->
                fun sql(query: String) = ds.connection.use { c -> c.createStatement().use { it.executeUpdate(query) } }
                sql("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (7,7),(8,8),(9,9),(10,10),(11,11)")
                sql(
                    """INSERT INTO venues(id,name,status,features) OVERRIDING SYSTEM VALUE
                        VALUES (101,'First','PUBLISHED','{"other":42}'), (102,'Second','PUBLISHED','{}')""",
                )
                sql(
                    """INSERT INTO venue_members(venue_id,user_id,role) VALUES
                        (101,7,'OWNER'),(101,8,'MANAGER'),(101,9,'STAFF'),(102,10,'OWNER')""",
                )
                assertEquals(HttpStatusCode.Unauthorized, client.get(path).status)
                for (user in listOf(9L, 10L, 11L)) {
                    assertEquals(HttpStatusCode.Forbidden, read(user).status)
                    assertEquals(HttpStatusCode.Forbidden, set(user, true).status)
                }
                assertEquals(HttpStatusCode.Forbidden, set(8, true).status)
                assertEquals("false", Json.parseToJsonElement(read(7).bodyAsText()).jsonObject["enabled"].toString())
                val saves = coroutineScope { List(2) { async { set(7, true) } }.awaitAll() }
                saves.forEach { assertEquals(HttpStatusCode.OK, it.status) }
                val result = read(8)
                assertEquals(HttpStatusCode.OK, result.status)
                assertEquals("private, no-store", result.headers[HttpHeaders.CacheControl])
                val body = Json.parseToJsonElement(result.bodyAsText()).jsonObject
                assertEquals("true", body["enabled"].toString())
                assertEquals("false", body["workerConfigured"].toString())
                val revision = body.getValue("revision").jsonPrimitive.content
                assertEquals(HttpStatusCode.Conflict, set(7, false).status)
                val zone = ZoneId.of("Europe/Moscow")
                ds.connection.use { c ->
                    seedBookingCalendar(c, 101)
                    seedBookingCalendar(c, 102)
                }
                val repo = GuestBookingRepository(ds)
                val at = Instant.parse("2030-05-10T17:00:00Z")
                val booking = repo.create(101, 11, at, 2, "private-note", zone)
                repo.updateByVenue(booking.id, 101, BookingStatus.CONFIRMED)
                val plan = repo.scheduleRemindersForBooking(booking.id, at.minusSeconds(172800), zone)
                assertEquals(1, plan.pendingCount)
                val manager = read(8).bodyAsText()
                assertFalse("private-note" in manager || "userId" in manager || "dedupe" in manager)
                assertTrue("PENDING" in manager)
                assertTrue("Бронь №1 · 10.05.2030, 20:00" in manager)
                val other = repo.create(102, 11, at, 2, null, zone)
                repo.updateByVenue(other.id, 102, BookingStatus.CONFIRMED)
                assertEquals(0, repo.scheduleRemindersForBooking(other.id, at.minusSeconds(172800), zone).pendingCount)
                val foreign =
                    client.get("/api/venue/102/booking-settings/reminders") {
                        header(HttpHeaders.Authorization, "Bearer ${tokens.issueToken(10).token}")
                    }
                val foreignState = Json.parseToJsonElement(foreign.bodyAsText()).jsonObject
                assertEquals(0, foreignState.getValue("recent").jsonArray.size)
                assertEquals(HttpStatusCode.OK, set(7, false, revision).status)
                assertTrue("CANCELED" in read(8).bodyAsText())
                assertEquals(HttpStatusCode.Conflict, set(7, true).status)
                sql("DELETE FROM venue_members WHERE venue_id = 101 AND user_id IN (7,8)")
                assertEquals(HttpStatusCode.Forbidden, read(8).status)
                assertEquals(HttpStatusCode.Forbidden, set(7, true).status)
                ds.connection.use { c ->
                    c.createStatement().use { s ->
                        s.executeQuery("SELECT features->>'other' FROM venues WHERE id = 101").use {
                            assertTrue(it.next())
                            assertEquals("42", it.getString(1))
                        }
                        val counts = "SELECT count(*) FROM audit_log WHERE action = 'BOOKING_REMINDERS_CHANGED'"
                        s.executeQuery(counts).use {
                            assertTrue(it.next())
                            assertEquals(2, it.getInt(1))
                        }
                    }
                }
            }
        }
}
