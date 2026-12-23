package com.hookah.platform.backend.miniapp.session

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.api.StaffLogoutRequest
import com.hookah.platform.backend.miniapp.api.StaffRefreshRequest
import com.hookah.platform.backend.miniapp.api.StaffSessionDto
import com.hookah.platform.backend.miniapp.api.TelegramAuthRequest
import com.hookah.platform.backend.miniapp.api.TelegramAuthResponse
import com.hookah.platform.backend.miniapp.auth.buildDataCheckString
import com.hookah.platform.backend.miniapp.auth.calculateTelegramInitDataHash
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffMutationSource
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffRepository
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import java.util.UUID
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class StaffWorkSessionPostgresTest {
    @Test
    fun `linked browser actor keeps its grants and old Telegram proofs expire on a changed binding`() =
        fixture {
            val actor = (1L shl 52) + 23
            source.connection.use { c ->
                c.write("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (?, 101)", actor)
                c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')", venue, actor)
            }
            val launch = login(101)
            assertEquals(101L, launch.user.telegramUserId)
            assertEquals(actor, launch.user.userId)
            val work = checkNotNull(launch.staffSession)
            assertEquals(actor, work.userId)
            assertEquals(200, get(launch.token, "/api/guest/_ping"))
            assertEquals(200, get(work.token, dashboard))
            assertEquals(403, get(work.token, "/api/venue/$foreign/dashboard"))
            val renewed = renew(work)
            assertEquals(actor, renewed.userId)
            source.connection.use { c ->
                assertEquals(
                    0,
                    c.rows("SELECT COUNT(*) FROM users WHERE telegram_user_id=101") { it.getInt(1) }.single(),
                )
                c.write("UPDATE users SET telegram_subject=102 WHERE telegram_user_id=?", actor)
            }
            assertEquals(401, get(launch.token))
            assertEquals(403, get(renewed.token, dashboard))
            assertEquals(401, rotate(renewed).status.value)
        }

    @Test
    fun `unlinked internal owner cannot be claimed by numeric Telegram match or stale credentials`() =
        fixture {
            val before = login()
            val work = checkNotNull(before.staffSession)
            val legacy =
                SessionTokenService(SessionTokenConfig("test-secret", 3600, "hookah-platform", "hookah-miniapp"))
                    .issueToken(7, now = clock.instant()).token
            assertEquals(200, get(legacy, dashboard))
            source.connection.use {
                it.write("UPDATE users SET telegram_subject = NULL, first_name = 'Private' WHERE telegram_user_id = 7")
            }
            assertEquals(403, launch(7).status.value)
            assertEquals(401, get(legacy, dashboard))
            assertEquals(401, get(before.token, "/api/guest/_ping"))
            assertEquals(401, get(before.token))
            assertEquals(403, get(work.token, dashboard))
            assertEquals(401, rotate(work).status.value)
            assertNull(login(8).staffSession)
            source.connection.use { c ->
                val name = c.rows("SELECT first_name FROM users WHERE telegram_user_id = 7") { it.getString(1) }
                val count = c.rows("SELECT COUNT(*) FROM staff_work_sessions WHERE user_id = 7") { it.getInt(1) }
                assertEquals("Private", name.single())
                assertEquals(1, count.single())
            }
        }

    @Test
    fun `signed launch limits work scope without extending guest platform or legacy sessions`() =
        fixture {
            assertEquals(401, launch(age = 301).status.value)
            assertNull(login(8).staffSession)
            val general = login(staff = false)
            assertNull(general.staffSession)
            assertEquals(200, get(general.token, "/api/guest/_ping"))
            assertEquals(200, get(general.token))
            assertEquals(403, get(general.token, dashboard))
            val legacy = login(staff = null)
            assertNull(legacy.staffSession)
            assertEquals(403, get(legacy.token, dashboard))
            val both = login()
            assertEquals(403, get(both.token, dashboard))
            val work = checkNotNull(both.staffSession)
            assertEquals(7L, work.userId)
            assertEquals(clock.seconds + 600, work.expiresAtEpochSeconds)
            assertEquals(clock.seconds + 86400, work.absoluteExpiresAtEpochSeconds)
            assertEquals(200, get(work.token, dashboard))
            assertEquals(403, get(work.token, "/api/venue/$foreign/dashboard"))
            assertEquals(403, get(work.token, "/api/guest/_ping"))
            assertEquals(403, get(work.token, "/api/platform/me"))
            clock.seconds = work.expiresAtEpochSeconds
            assertEquals(401, get(work.token))
            assertEquals(200, get(renew(work).token))
            clock.seconds = both.expiresAtEpochSeconds
            assertEquals(401, get(both.token, "/api/guest/_ping"))
        }

    @Test
    fun `signed launch retry requires original proof and cannot resurrect a logged out session`() =
        fixture {
            val initial = proof()
            val init = signedLaunch(7, 0)

            suspend fun exchange(
                proof: String,
                launch: String = init,
            ): TelegramAuthResponse {
                val request = TelegramAuthRequest(launch, true, proof)
                return post("telegram", json.encodeToString(request)).read()
            }

            val copies = coroutineScope { List(2) { async { exchange(initial) } }.awaitAll() }
            val work = checkNotNull(copies.first().staffSession)
            assertTrue(work == copies.last().staffSession)
            assertNull(exchange(proof()).staffSession)
            val reordered = init.split("&").reversed().joinToString("&")
            assertTrue(work == exchange(initial, reordered).staffSession)
            val next = proof()
            val renewed = renew(work, next)
            assertNull(exchange(initial).staffSession)
            val logout = json.encodeToString(StaffLogoutRequest(work.sessionId, initial, next))
            repeat(2) {
                assertEquals(200, post("staff/logout", logout).status.value)
            }
            assertEquals(401, get(renewed.token))
            assertNull(exchange(initial).staffSession)
            assertNull(exchange(proof(), reordered).staffSession)
            assertEquals(200, get(work().token))
        }

    @Test
    fun `unattended lock immediately restricts existing JWT and cannot be undone by refresh`() =
        fixture {
            val owner = work()
            val queue = "/api/venue/orders/queue?venueId=$venue"
            assertEquals(200, get(owner.token, queue))
            val request = json.encodeToString(StaffLogoutRequest(owner.sessionId, owner.refreshToken))
            repeat(2) { assertEquals(200, post("staff/monitor-only", request).status.value) }
            assertEquals(403, get(owner.token, queue))
            assertEquals(200, get(owner.token, dashboard, active = true))
            val renewed = renew(owner)
            assertTrue(renewed.monitorOnly)
            assertEquals(403, get(renewed.token, queue))
            assertEquals(200, get(renewed.token, active = true))
            assertEquals(200, logout(renewed))
            assertEquals(401, get(renewed.token))
        }

    @Test
    fun `monitor permits dashboard events but forbids accounting writes`() =
        fixture {
            val owner = work()
            val request = json.encodeToString(StaffLogoutRequest(owner.sessionId, owner.refreshToken))
            val commandId = UUID.randomUUID().toString()

            suspend fun openShift(token: String): Int =
                client.post("/api/venue/$venue/accounting/commands") {
                    bearerAuth(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"action":"OPEN","requestId":"$commandId"}""")
                }.status.value

            fun shiftCount(): Int =
                source.connection.use {
                    it.rows("SELECT COUNT(*) FROM venue_accounting_shifts WHERE venue_id = ?", venue) { row ->
                        row.getInt(1)
                    }.single()
                }

            assertEquals(0, shiftCount())
            assertEquals(200, post("staff/monitor-only", request).status.value)
            assertEquals(403, openShift(owner.token))
            assertEquals(200, get(owner.token, dashboard, active = true))
            val renewed = renew(owner)
            assertTrue(renewed.monitorOnly)
            assertEquals(403, openShift(renewed.token))
            assertEquals(200, get(renewed.token, dashboard, active = true))
            assertEquals(0, shiftCount())
        }

    @Test
    fun `refresh serializes each session and only an exact lost-response retry succeeds`() =
        fixture {
            val first = work()
            val second = work()
            assertNotEquals(first.sessionId, second.sessionId)
            val same = proof()
            val copies = coroutineScope { List(2) { async { renew(first, same) } }.awaitAll() }
            assertTrue(copies[0] == copies[1])
            val current = copies.first()
            assertTrue(current.refreshToken == same)
            assertEquals(401, rotate(first).status.value)
            assertEquals(401, rotate(current, first.refreshToken).status.value)
            assertEquals(401, rotate(current, current.refreshToken).status.value)
            assertEquals(401, rotate(current, "short").status.value)
            assertEquals(401, rotate(current.copy(sessionId = second.sessionId)).status.value)
            val races = coroutineScope { List(2) { async { rotate(current) } }.awaitAll() }
            assertEquals(listOf(200, 401), races.map { it.status.value }.sorted())
            val winner = races.single { it.status == HttpStatusCode.OK }.read<StaffSessionDto>()
            assertEquals(401, rotate(first, same).status.value)
            val hashes =
                source.connection.use { c ->
                    val sql = "SELECT proof_hash, previous_hash FROM staff_work_sessions WHERE session_id = ?"
                    c.rows(sql, first.sessionId) {
                        listOf(it.getString(1), it.getString(2))
                    }.single()
                }
            assertTrue(hashes.all { it.length == 64 && it != same && it != winner.refreshToken })
            assertEquals(401, logout(current))
            assertEquals(200, logout(winner))
            assertEquals(200, logout(winner))
            for (credential in listOf(first, current, winner)) {
                assertEquals(401, get(credential.token))
            }
            assertEquals(401, rotate(winner).status.value)
            assertEquals(200, get(renew(second).token))
        }

    @Test
    fun `monitor stays authorized for a long shift with no clicks but never beyond 24 hours`() =
        fixture {
            val start = clock.seconds
            var current = work()
            for (elapsed in 525L until 86400L step 525) {
                clock.seconds = start + elapsed
                current = renew(current)
                val path = if (elapsed <= 5 * 3600) dashboard else "/api/venue/me"
                assertEquals(200, get(current.token, path, active = true))
                assertEquals(start + 86400, current.absoluteExpiresAtEpochSeconds)
            }
            assertEquals(start + 86400, current.expiresAtEpochSeconds)
            clock.seconds = start + 86400
            assertEquals(401, get(current.token))
            assertEquals(401, rotate(current).status.value)
        }

    @Test
    fun `sleep resumes before four hours but background refresh and reads cannot prevent expiry`() =
        fixture {
            val start = clock.seconds
            val active = work()
            val inactive = work()
            clock.seconds = start + 14399
            assertEquals(401, get(active.token))
            val resumed = renew(active)
            assertEquals(200, get(resumed.token, active = true))
            val background = renew(inactive)
            assertEquals(200, get(background.token))
            clock.seconds++
            assertEquals(401, get(background.token, active = true))
            assertEquals(401, rotate(background).status.value)
            assertEquals(200, get(resumed.token))
            clock.seconds += 14399
            assertEquals(401, rotate(resumed).status.value)
        }

    @Test
    fun `role change and removal revoke all devices without affecting another user`() =
        fixture {
            val owner = work()
            val staff = work(9)
            val another = work(9)
            val repository = VenueStaffRepository(source)
            val origin = VenueStaffMutationSource.VENUE_MINI_APP
            repository.updateRoleWithOwnerGuard(venue, 7, 9, VenueRole.STAFF, origin)
            for (credential in listOf(staff, another)) {
                assertEquals(401, get(credential.token))
                assertEquals(401, rotate(credential).status.value)
            }
            val replacement = work(9)
            assertEquals(200, get(replacement.token, dashboard))
            repository.removeMemberWithOwnerGuard(venue, 7, 9, origin)
            assertEquals(401, get(replacement.token))
            assertEquals(401, rotate(replacement).status.value)
            assertNull(login(9).staffSession)
            assertEquals(200, get(owner.token, dashboard))
            source.connection.use { it.write("DELETE FROM venue_members WHERE user_id = 7") }
            assertEquals(403, get(owner.token))
            assertEquals(401, rotate(owner).status.value)
        }

    private class TestClock : Clock() {
        var seconds = Instant.now().epochSecond + 5

        override fun instant(): Instant = Instant.ofEpochSecond(seconds)

        override fun getZone(): ZoneId = ZoneOffset.UTC

        override fun withZone(zone: ZoneId): Clock = this
    }

    private class Fixture(
        val client: HttpClient,
        val clock: TestClock,
        val source: DataSource,
        val venue: Long,
        val foreign: Long,
    ) {
        val dashboard = "/api/venue/$venue/dashboard"
        val json = Json { ignoreUnknownKeys = true }

        suspend fun launch(
            user: Long = 7,
            staff: Boolean? = true,
            age: Long = 0,
        ): HttpResponse = post("telegram", json.encodeToString(TelegramAuthRequest(signedLaunch(user, age), staff)))

        fun signedLaunch(
            user: Long,
            age: Long,
        ): String {
            val fields =
                linkedMapOf(
                    "user" to """{"id":$user,"first_name":"Fixture"}""",
                    "auth_date" to (Instant.now().epochSecond - age).toString(),
                    "query_id" to UUID.randomUUID().toString(),
                )
            fields["hash"] = calculateTelegramInitDataHash("test-bot-token", buildDataCheckString(fields))
            return fields.entries.joinToString("&") { (key, value) ->
                "$key=${URLEncoder.encode(value, StandardCharsets.UTF_8)}"
            }
        }

        suspend fun login(
            user: Long = 7,
            staff: Boolean? = true,
        ): TelegramAuthResponse = launch(user, staff).read()

        suspend fun work(user: Long = 7): StaffSessionDto = checkNotNull(login(user).staffSession)

        suspend fun get(
            token: String,
            path: String = "/api/venue/me",
            active: Boolean = false,
        ): Int =
            client.get(path) {
                bearerAuth(token)
                if (active) header("X-Staff-Foreground", "1")
            }.status.value

        suspend fun post(
            route: String,
            body: String,
        ): HttpResponse =
            client.post("/api/auth/$route") {
                contentType(ContentType.Application.Json)
                setBody(body)
            }

        fun proof(): String =
            Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32).also(SecureRandom()::nextBytes))

        suspend fun rotate(
            work: StaffSessionDto,
            next: String = proof(),
        ): HttpResponse =
            post("staff/refresh", json.encodeToString(StaffRefreshRequest(work.sessionId, work.refreshToken, next)))

        suspend fun renew(
            work: StaffSessionDto,
            next: String = proof(),
        ): StaffSessionDto = rotate(work, next).read()

        suspend fun logout(work: StaffSessionDto): Int {
            val body = json.encodeToString(StaffLogoutRequest(work.sessionId, work.refreshToken))
            return post("staff/logout", body).status.value
        }

        suspend inline fun <reified T> HttpResponse.read(): T {
            assertEquals(HttpStatusCode.OK, status)
            assertTrue(headers[HttpHeaders.CacheControl]?.contains("no-store") == true)
            return json.decodeFromString<T>(bodyAsText())
        }
    }

    private fun fixture(block: suspend Fixture.() -> Unit) =
        testApplication {
            val db = PostgresTestEnv.createDatabase()
            val clock = TestClock()
            environment {
                config =
                    PostgresTestEnv.buildConfig(db).apply {
                        put("telegram.token", "test-bot-token")
                        put("telegram.trafficPolicy", "PRODUCT")
                    }
            }
            application {
                moduleWithOverrides(
                    ModuleOverrides(
                        staffSessionClock = clock,
                        miniAppAbuseProtection = MiniAppAbuseProtection(nowMillis = clock::millis),
                    ),
                )
            }
            assertEquals(200, client.get("/health").status.value)
            PostgresTestEnv.createDataSource(db, migrate = false).use { ds ->
                ds.connection.use { c ->
                    val venue = c.insert("INSERT INTO venues(name,status) VALUES ('Work session','PUBLISHED')")
                    val foreign = c.insert("INSERT INTO venues(name,status) VALUES ('Other','PUBLISHED')")
                    c.write("INSERT INTO users(telegram_user_id,telegram_subject) VALUES (7,7),(8,8),(9,9)")
                    c.write(
                        "INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,7,'OWNER'),(?,9,'MANAGER')",
                        venue,
                        venue,
                    )
                    c.write(
                        "INSERT INTO venue_settings(venue_id,timezone) VALUES (?, 'UTC'), (?, 'UTC')",
                        venue,
                        foreign,
                    )
                    Fixture(client, clock, ds, venue, foreign).block()
                }
            }
        }
}
