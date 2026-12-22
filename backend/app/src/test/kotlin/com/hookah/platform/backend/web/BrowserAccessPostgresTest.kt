package com.hookah.platform.backend.web

import com.eatthepath.otp.TimeBasedOneTimePasswordGenerator
import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.auth.buildDataCheckString
import com.hookah.platform.backend.miniapp.auth.calculateTelegramInitDataHash
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.apache.commons.codec.binary.Base32
import java.net.URLEncoder
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID
import javax.crypto.spec.SecretKeySpec
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

private const val ORIGIN = "https://venue.example"
private const val PASSWORD = "synthetic passphrase 2030"

private class WebClock : Clock() {
    var second = Instant.now().epochSecond + 3

    override fun instant(): Instant = Instant.ofEpochSecond(second)

    override fun getZone(): ZoneId = ZoneOffset.UTC

    override fun withZone(zone: ZoneId): Clock = this
}

private fun json(vararg values: Pair<String, String>) =
    JsonObject(
        values.associate {
            it.first to JsonPrimitive(it.second)
        },
    )

private fun JsonObject.value(key: String) = getValue(key).jsonPrimitive.content

private suspend fun HttpResponse.read(): JsonObject {
    assertEquals(200, status.value)
    return Json.parseToJsonElement(bodyAsText()).jsonObject
}

private class Device(val cookie: String, val data: JsonObject) {
    val id = data.value("deviceId")
    val token = data.value("token")
    val user = data.value("userId").toLong()
    val codes get() = data.getValue("recoveryCodes").jsonArray.map { it.jsonPrimitive.content }
}

private suspend fun HttpResponse.device(): Device {
    val body = read()
    val cookie = assertNotNull(headers[HttpHeaders.SetCookie])
    assertTrue(cookie.startsWith("__Host-ht-device="))
    for (flag in listOf("HttpOnly", "Secure", "SameSite=Strict", "Path=/")) assertTrue(cookie.contains(flag))
    assertTrue(headers[HttpHeaders.CacheControl].orEmpty().contains("no-store"))
    assertFalse(body.toString().contains(cookie.substringBefore(';').substringAfter('=')))
    return Device(cookie.substringBefore(';'), body)
}

private class WebFixture(
    val client: HttpClient,
    val db: DataSource,
    val clock: WebClock,
    val venue: Long,
    val other: Long,
) {
    suspend fun post(
        action: String,
        data: JsonObject = json(),
        device: Device? = null,
        origin: String = ORIGIN,
        headerId: String? = device?.id,
    ): HttpResponse =
        client.post("/api/auth/$action") {
            contentType(ContentType.Application.Json)
            header("X-HT-Web", "1")
            header(HttpHeaders.Origin, origin)
            if (device != null) header(HttpHeaders.Cookie, device.cookie)
            if (headerId != null) header("X-HT-Device", headerId)
            setBody(data.toString())
        }

    suspend fun get(
        url: String,
        d: Device,
        jwt: String = d.token,
    ): HttpResponse =
        client.get("/api/$url") {
            header("X-HT-Web", "1")
            header(HttpHeaders.Cookie, d.cookie)
            header("X-HT-Device", d.id)
            bearerAuth(jwt)
        }

    fun signed(
        user: Long,
        age: Long = 0,
    ): String {
        val fields =
            linkedMapOf(
                "user" to """{"id":$user,"first_name":"Fixture"}""",
                "auth_date" to (Instant.now().epochSecond - age).toString(),
                "query_id" to UUID.randomUUID().toString(),
            )
        fields["hash"] = calculateTelegramInitDataHash("synthetic-bot", buildDataCheckString(fields))
        return fields.entries.joinToString("&") { (key, value) -> "$key=${URLEncoder.encode(value, Charsets.UTF_8)}" }
    }

    suspend fun telegram(user: Long = 7) = post("web/telegram", json("initData" to signed(user))).device()

    suspend fun invite(
        role: String = "STAFF",
        target: Long = venue,
    ): String =
        checkNotNull(
            StaffInviteRepository(db, "test-invite-secret").createInvite(target, 7, role, 300, AuditLogRepository(db)),
        ).code

    fun otp(start: JsonObject): String {
        val raw = start.value("otpauth").substringAfter("secret=").substringBefore("&")
        val generator = TimeBasedOneTimePasswordGenerator()
        val key = SecretKeySpec(Base32().decode(raw), generator.algorithm)
        return generator.generateOneTimePasswordString(key, clock.instant())
    }

    suspend fun begin(
        via: String,
        proof: String = "",
        d: Device? = null,
        name: String = "test-login",
    ): JsonObject =
        post(
            "web/setup/start",
            json(
                "via" to via,
                "method" to "PASSWORD",
                "inviteCode" to proof,
                "recoveryCode" to proof,
                "login" to name,
                "password" to PASSWORD,
            ),
            d,
        ).read()

    suspend fun finish(
        start: JsonObject,
        proof: String = "",
        d: Device? = null,
    ): HttpResponse =
        post(
            "web/setup/finish",
            json(
                "challenge" to start.value("challenge"),
                "totp" to otp(start),
                "inviteCode" to proof,
                "recoveryCode" to proof,
            ),
            d,
        )

    suspend fun login(
        start: JsonObject,
        name: String = "test-login",
        trusted: Boolean = false,
    ): HttpResponse =
        post(
            "web/password",
            JsonObject(
                json("login" to name, "password" to PASSWORD, "totp" to otp(start)) +
                    ("trusted" to JsonPrimitive(trusted)),
            ),
        )

    suspend fun open(d: Device): JsonObject = post("web/work", json("initialProof" to opaque()), d).read()

    suspend fun rotate(
        work: JsonObject,
        d: Device?,
    ): HttpResponse =
        post(
            "staff/refresh",
            json(
                "sessionId" to work.value("sessionId"),
                "refreshToken" to work.value("refreshToken"),
                "nextRefreshToken" to opaque(),
            ),
            d,
        )
}

private fun browserFixture(block: suspend WebFixture.() -> Unit) =
    testApplication {
        val database = PostgresTestEnv.createDatabase()
        val clock = WebClock()
        environment {
            config =
                PostgresTestEnv.buildConfig(database).apply {
                    put("telegram.token", "synthetic-bot")
                    put("telegram.trafficPolicy", "PRODUCT")
                    put("venue.staffInviteSecretPepper", "test-invite-secret")
                    put("api.browser.origin", ORIGIN)
                    put("cors.allowedHosts", ORIGIN)
                    put("api.browser.secret", opaque())
                }
        }
        application { moduleWithOverrides(ModuleOverrides(staffSessionClock = clock, staffScheduleClock = clock)) }
        assertEquals(200, client.get("/health").status.value)
        PostgresTestEnv.createDataSource(database, migrate = false).use { db ->
            val (venue, other) =
                db.connection.use { c ->
                    val v = c.insert("INSERT INTO venues(name,status) VALUES ('Primary','PUBLISHED')")
                    val other = c.insert("INSERT INTO venues(name,status) VALUES ('Foreign','PUBLISHED')")
                    c.write("INSERT INTO users(telegram_user_id,telegram_subject) VALUES (7,7),(8,8),(9,NULL)")
                    c.write(
                        "INSERT INTO venue_members(venue_id,user_id,role) " +
                            "VALUES (?,7,'OWNER'),(?,8,'MANAGER'),(?,9,'OWNER')",
                        v,
                        v,
                        v,
                    )
                    c.write("INSERT INTO venue_settings(venue_id,timezone) VALUES (?, 'UTC'), (?, 'UTC')", v, other)
                    v to other
                }
            WebFixture(client, db, clock, venue, other).block()
        }
    }

private class Link(private val fixture: WebFixture, val raw: String = fixture.signed(7)) {
    val attempt = UUID.randomUUID().toString()
    var browser = ""

    suspend fun send(
        action: String,
        cookie: String = browser,
        payload: JsonObject = json(),
        proof: String = raw,
        origin: String = ORIGIN,
    ): HttpResponse =
        fixture.client.post("/api/auth/web/handoff/$action") {
            contentType(ContentType.Application.Json)
            header("X-HT-Web", "1")
            header(HttpHeaders.Origin, origin)
            if (cookie.isNotEmpty()) header(HttpHeaders.Cookie, cookie)
            val data =
                if (action in listOf("create", "approve", "cancel", "status")) {
                    json("attempt" to attempt, "initData" to proof)
                } else {
                    json("attempt" to attempt)
                }
            setBody(JsonObject(data + payload).toString())
        }

    suspend fun prepare(): String {
        val reply = send("prepare", "")
        assertEquals("true", reply.read().value("ok"))
        val cookie = assertNotNull(reply.headers[HttpHeaders.SetCookie])
        assertTrue(cookie.startsWith("__Host-ht-connect="))
        for (flag in listOf("HttpOnly", "Secure", "SameSite=Strict", "Path=/", "Max-Age=180")) {
            assertTrue(cookie.contains(flag))
        }
        return cookie.substringBefore(';')
    }

    suspend fun pair() {
        val initial = send("create").read()
        assertEquals("WAITING", initial.value("state"))
        assertEquals(initial, send("create").read())
        assertEquals(initial, send("check").read())
        browser = prepare()
        val claim = send("claim").read()
        assertEquals("MATCH", claim.value("state"))
        assertEquals(claim, send("status").read())
        assertEquals(claim, send("claim").read())
        assertEquals(409, send("start").status.value)
        assertEquals(409, send("approve", payload = json("code" to "incorrect")).status.value)
        val approve = json("code" to claim.value("code"))
        val state = send("approve", payload = approve).read()
        assertEquals("APPROVED", state.value("state"))
        assertEquals(state, send("approve", payload = approve).read())
        assertEquals(state, send("check").read())
    }

    suspend fun registration(): Pair<JsonObject, SyntheticPasskey> {
        val data = send("start").read()
        assertEquals(data, send("start").read())
        val options = data.getValue("publicKey").jsonObject
        val handle = options.getValue("user").jsonObject.value("id")
        val credential = SyntheticPasskey("venue.example", handle, ByteArray(16) { 13 })
        return data to credential
    }

    fun body(
        issued: JsonObject,
        key: SyntheticPasskey,
        flags: Int = 0x4d,
    ): JsonObject {
        val challenge = issued.getValue("publicKey").jsonObject.value("challenge")
        return JsonObject(
            json("challenge" to issued.value("challenge")) +
                ("credential" to Json.parseToJsonElement(key.attestation(challenge, flags))),
        )
    }
}

class BrowserAccessPostgresTest {
    @Test
    fun `revocation and both logout scopes keep a bounded budget independent of login traffic`() =
        browserFixture {
            val owner = post("web/telegram", json("initData" to signed(7))).device()
            val other = post("web/telegram", json("initData" to signed(8))).device()
            val work = open(owner)
            val start = begin("SESSION", d = owner)
            finish(start, d = owner).read()
            clock.second += 30
            val second = login(start).device()
            val secondWork = open(second)
            repeat(53) { assertEquals(401, post("web/session").status.value) }
            val limited = post("web/session")
            assertEquals(429, limited.status.value)
            assertNotNull(limited.headers[HttpHeaders.RetryAfter])
            val target = json("deviceId" to second.id)
            assertEquals(403, post("web/devices/revoke", target, owner, origin = "https://other.example").status.value)
            assertEquals(401, post("web/logout", device = other, headerId = owner.id).status.value)
            assertEquals(200, post("web/devices/revoke", target, owner).status.value)
            assertEquals(401, get("venue/me", second, secondWork.value("token")).status.value)
            assertEquals(200, post("web/logout-all", device = owner).status.value)
            assertEquals(401, get("venue/me", owner, work.value("token")).status.value)
            assertEquals(200, post("web/logout", device = other).status.value)
            assertEquals(401, get("venue/me", other).status.value)
            assertEquals(429, post("web/session").status.value)
        }

    @Test
    fun `revocation throttles repeat attempts per device and retains a source ceiling`() =
        browserFixture {
            val owner = post("web/telegram", json("initData" to signed(7))).device()
            val other = post("web/telegram", json("initData" to signed(8))).device()
            val start = begin("SESSION", d = owner)
            finish(start, d = owner).read()
            clock.second += 30
            val target = json("deviceId" to other.id)
            repeat(12) { assertEquals(200, post("web/devices/revoke", target, owner).status.value) }
            assertEquals(429, post("web/devices/revoke", target, owner).status.value)
            val confirmed =
                post(
                    "web/password",
                    JsonObject(
                        json("login" to "test-login", "password" to PASSWORD, "totp" to otp(start)) +
                            ("confirm" to JsonPrimitive(true)),
                    ),
                    owner,
                ).device()
            assertEquals(owner.id, confirmed.id)
            assertEquals(429, post("web/devices/revoke", target, confirmed).status.value)
            assertEquals(200, get("venue/me", other).status.value)
            assertEquals(200, post("web/logout", device = other).status.value)
            repeat(45) { assertEquals(401, post("web/logout").status.value) }
            assertEquals(429, post("web/logout").status.value)
            assertEquals(200, post("web/session", device = confirmed).status.value)
        }

    @Test
    fun `Telegram holder explicitly enrolls and off-duty personal access remains narrow`() =
        browserFixture {
            val proof = json("initData" to signed(7))
            val owner = post("web/telegram", proof).device()
            assertEquals(409, post("web/telegram", proof).status.value)
            assertEquals(401, post("web/telegram", json("initData" to signed(9))).status.value)
            assertTrue(post("web/telegram", json("initData" to signed(7, 360))).status.value in 400..403)
            val start = begin("SESSION", d = owner)
            assertEquals(10, finish(start, d = owner).read().getValue("recoveryCodes").jsonArray.size)
            assertEquals(409, finish(start, d = owner).status.value)
            assertEquals(401, login(start).status.value)
            clock.second += 30
            val login = login(start, trusted = true)
            assertTrue(login.headers[HttpHeaders.SetCookie].orEmpty().contains("Max-Age=7776000"))
            val web = login.device()
            assertEquals(owner.user, web.user)
            assertEquals(7L, web.user)
            assertEquals(200, get("venue/$venue/stats", web).status.value)
            assertEquals(403, get("venue/$other/stats", web).status.value)
            assertEquals(403, get("venue/$venue/dashboard", web).status.value)
            assertEquals(403, get("platform/me", web).status.value)
            assertEquals(401, get("venue/me", owner, web.token).status.value)
            assertEquals(403, post("web/logout", device = web, origin = "https://other.example").status.value)
            assertEquals(401, post("web/logout", device = web, headerId = owner.id).status.value)
            val otherDevice = telegram(8)
            assertEquals(200, get("venue/$venue/stats", otherDevice).status.value)
            assertEquals(200, post("web/devices/revoke", json("deviceId" to otherDevice.id), web).status.value)
            assertEquals(200, post("web/session", device = otherDevice).status.value)
            assertEquals(2, post("web/devices", device = web).read().getValue("devices").jsonArray.size)
            assertEquals(200, post("web/devices/revoke", json("deviceId" to owner.id), web).status.value)
            assertEquals(401, post("web/session", device = owner).status.value)
            clock.second += 301
            assertEquals(403, post("web/work", json("initialProof" to opaque()), web).status.value)
            assertEquals(403, post("web/codes", device = web).status.value)
            val confirmed =
                post(
                    "web/password",
                    JsonObject(
                        json("login" to "test-login", "password" to PASSWORD, "totp" to otp(start)) +
                            ("confirm" to JsonPrimitive(true)),
                    ),
                    web,
                ).device()
            assertEquals(web.id, confirmed.id)
            assertEquals(401, post("web/session", device = web).status.value)
            assertEquals(200, post("web/codes", device = confirmed).status.value)
            clock.second += 89 * 86400L
            val renewed = post("web/session", device = confirmed, headerId = null).read()
            assertEquals(clock.second + TRUST_SECONDS, renewed.value("expiresAt").toLong())
            clock.second += TRUST_SECONDS
            assertEquals(401, post("web/session", device = confirmed).status.value)
        }

    @Test
    fun `authorized staff invite creates one independent actor and shows only their own future shift`() =
        browserFixture {
            val code = invite()
            val start = begin("INVITE", code)
            val actor = finish(start, code).device()
            assertTrue(actor.user in (1L shl 52) until (1L shl 53))
            assertEquals(401, post("web/telegram", json("initData" to signed(actor.user))).status.value)
            assertEquals(409, finish(start, code).status.value)
            val tomorrow = LocalDate.now(clock).plusDays(1)
            db.connection.use { c ->
                assertEquals(
                    null,
                    c.rows("SELECT telegram_subject FROM users WHERE telegram_user_id=?", actor.user) {
                        it.getObject(1)
                    }.single(),
                )
                val profile =
                    c.insert(
                        "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                            "VALUES (?,?,'Actor',7)",
                        venue,
                        actor.user,
                    )
                c.write(
                    "INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,starts_at," +
                        "ends_at,status,created_by_user_id) " +
                        "VALUES (?,?,?,TIME '12:00',TIME '17:00','scheduled',7)",
                    venue,
                    profile,
                    tomorrow,
                )
            }
            val schedule = get("venue/$venue/staff/shifts/me?from=$tomorrow&to=$tomorrow", actor).read()
            assertEquals(1, schedule.getValue("shifts").jsonArray.size)
            assertEquals(403, get("venue/$venue/stats", actor).status.value)
            db.connection.use {
                    c ->
                c.write("UPDATE venue_settings SET team_schedule_module_enabled=FALSE WHERE venue_id=?", venue)
            }
            val work = open(actor)
            assertEquals(actor.user, work.value("userId").toLong())
            assertEquals(clock.second + 600, work.value("expiresAtEpochSeconds").toLong())
            assertEquals(clock.second + 86400, work.value("absoluteExpiresAtEpochSeconds").toLong())
            assertEquals(200, get("venue/$venue/dashboard", actor, work.value("token")).status.value)
            assertEquals(403, get("venue/$other/dashboard", actor, work.value("token")).status.value)
            assertEquals(401, rotate(work, null).status.value)
            assertEquals(200, get("venue/orders/queue?venueId=$venue", actor, work.value("token")).status.value)
            val pending = begin("SESSION", d = actor)
            val rotated = rotate(work, actor).read()
            assertEquals(
                200,
                post(
                    "staff/monitor-only",
                    json(
                        "sessionId" to rotated.value("sessionId"),
                        "refreshToken" to rotated.value("refreshToken"),
                    ),
                    actor,
                ).status.value,
            )
            assertEquals(200, get("venue/$venue/dashboard", actor, work.value("token")).status.value)
            assertEquals(403, get("venue/orders/queue?venueId=$venue", actor, work.value("token")).status.value)
            assertEquals(403, post("web/codes", device = actor).status.value)
            assertEquals(403, finish(pending, d = actor).status.value)
            assertEquals(403, post("web/work", json("initialProof" to opaque()), actor).status.value)
            db.connection.use { it.write("DELETE FROM venue_members WHERE user_id=?", actor.user) }
            assertEquals(403, get("venue/me", actor, work.value("token")).status.value)
            assertEquals(403, get("venue/me", actor).status.value)
            assertEquals(200, post("web/logout", device = actor).status.value)
            assertEquals(401, rotate(rotated, actor).status.value)
        }

    @Test
    fun `one TOTP wins across concurrent devices and recovery revokes all earlier proofs`() =
        browserFixture {
            val code = invite("MANAGER")
            val start = begin("INVITE", code)
            val first = finish(start, code).device()
            val work = open(first)
            val recovery = first.codes.first()
            assertEquals(10, first.codes.toSet().size)
            clock.second += 30
            val attempts = coroutineScope { List(2) { async { login(start) } }.awaitAll() }
            assertEquals(listOf(200, 401), attempts.map { it.status.value }.sorted())
            val second = attempts.single { it.status.value == 200 }.device()
            val replacement = begin("RECOVERY", recovery, name = "recovered")
            val newDevice = finish(replacement, recovery).device()
            assertEquals(first.user, newDevice.user)
            assertFalse(newDevice.codes.any { it in first.codes })
            assertEquals(401, get("venue/me", first, work.value("token")).status.value)
            assertEquals(401, rotate(work, first).status.value)
            assertEquals(401, post("web/session", device = second).status.value)
            assertEquals(
                401,
                post(
                    "web/setup/start",
                    json(
                        "via" to "RECOVERY",
                        "method" to "PASSKEY",
                        "recoveryCode" to first.codes.last(),
                    ),
                ).status.value,
            )
            clock.second += 30
            assertEquals(401, login(start).status.value)
            val recovered = login(replacement, "recovered").device()
            assertEquals(first.user, recovered.user)
            val work2 = open(recovered)
            clock.second += 14400
            assertEquals(401, rotate(work2, recovered).status.value)
            assertEquals(200, post("web/session", device = recovered).status.value)
            assertEquals(200, post("web/logout-all", device = login(replacement, "recovered").device()).status.value)
            assertEquals(401, post("web/session", device = newDevice).status.value)
        }

    @Test
    fun `expired or revoked invitation and mismatched confirmation never create users`() =
        browserFixture {
            val code = invite()
            val start = begin("INVITE", code)
            val second = begin("INVITE", code)
            val third = begin("INVITE", code)
            assertEquals(401, finish(start, "ABCDEFGHJK").status.value)
            db.connection.use { it.write("UPDATE venue_staff_invites SET revoked_at=CURRENT_TIMESTAMP") }
            assertEquals(409, finish(second, code).status.value)
            clock.second += 300
            assertEquals(409, finish(third, code).status.value)
            db.connection.use {
                assertEquals(3L, it.rows("SELECT COUNT(*) FROM users") { rs -> rs.getLong(1) }.single())
                assertEquals(0L, it.rows("SELECT COUNT(*) FROM browser_accounts") { rs -> rs.getLong(1) }.single())
            }
        }

    @Test
    fun `one signed Telegram launch has at most one staff bootstrap across both channels`() =
        browserFixture {
            suspend fun legacy(raw: String): Boolean {
                val payload =
                    JsonObject(
                        json("initData" to raw, "staffInitialProof" to opaque()) +
                            ("staffSession" to JsonPrimitive(true)),
                    )
                return post("telegram", payload).read()["staffSession"] is JsonObject
            }
            val first = signed(7)
            assertTrue(legacy(first))
            assertEquals(409, post("web/telegram", json("initData" to first)).status.value)
            val second = signed(7)
            post("web/telegram", json("initData" to second)).device()
            assertFalse(legacy(second))
            val third = signed(7)
            val results =
                coroutineScope {
                    listOf(
                        async { legacy(third) },
                        async {
                            val result = post("web/telegram", json("initData" to third)).status.value
                            assertTrue(result == 200 || result == 409)
                            result == 200
                        },
                    ).awaitAll()
                }
            assertEquals(1, results.count { it })
        }

    @Test
    fun `fresh owner invitation creates a commercial owner but no platform privileges`() =
        browserFixture {
            val code = invite("OWNER", other)
            val start = begin("INVITE", code)
            val owner = finish(start, code).device()
            assertEquals(200, get("venue/$other/stats", owner).status.value)
            assertEquals(403, get("venue/$venue/stats", owner).status.value)
            assertEquals(403, get("platform/me", owner).status.value)
            db.connection.use { c ->
                assertEquals(
                    1,
                    c.rows("SELECT 1 FROM venues WHERE id=? AND owner_account_id IS NOT NULL", other) { true }.size,
                )
            }
            val work = open(owner)
            val next = invite("STAFF")
            clock.second += 301
            val legacy =
                client.post("/api/venue/staff/invites/accept") {
                    contentType(ContentType.Application.Json)
                    header(HttpHeaders.Cookie, owner.cookie)
                    header(HttpHeaders.Origin, ORIGIN)
                    header("X-HT-Web", "1")
                    header("X-HT-Device", owner.id)
                    bearerAuth(work.value("token"))
                    setBody(json("inviteCode" to next).toString())
                }
            assertEquals(403, legacy.status.value)
            assertEquals(403, post("web/invites/accept", json("inviteCode" to next), owner).status.value)
            val fresh = login(start).device()
            val membership = post("web/invites/accept", json("inviteCode" to next), fresh).read()
            assertEquals(venue, membership.value("venueId").toLong())
            assertEquals("STAFF", membership.value("role"))
            assertEquals(409, post("web/invites/accept", json("inviteCode" to next), fresh).status.value)
            assertEquals(403, get("venue/$venue/stats", fresh).status.value)
            assertEquals(200, get("venue/$other/stats", fresh).status.value)
        }

    @Test
    fun `deleted venue cannot mint credentials and rejected removal keeps other devices`() =
        browserFixture {
            val code = invite()
            val start = begin("INVITE", code)
            db.connection.use { it.write("UPDATE venues SET status='DELETED' WHERE id=?", venue) }
            assertEquals(409, finish(start, code).status.value)
            db.connection.use { c ->
                assertEquals(0L, c.rows("SELECT COUNT(*) FROM browser_accounts") { it.getLong(1) }.single())
                assertEquals(3L, c.rows("SELECT COUNT(*) FROM users") { it.getLong(1) }.single())
                assertEquals(
                    1L,
                    c.rows("SELECT COUNT(*) FROM venue_staff_invites WHERE used_at IS NULL") { it.getLong(1) }.single(),
                )
                c.write("UPDATE venues SET status='PUBLISHED' WHERE id=?", venue)
            }
            val personal = finish(begin("INVITE", code), code).device()
            assertEquals(404, post("web/passkey/remove", json("keyId" to opaque()), personal).status.value)
            assertEquals(200, post("web/session", device = personal).status.value)
        }

    @Test
    fun `rehire keeps one personal identity and never revives revoked working credentials`() =
        browserFixture {
            val code = invite()
            val start = begin("INVITE", code)
            val first = finish(start, code).device()
            val work = open(first)
            clock.second += 30
            val beforeRemoval =
                JsonObject(
                    json("login" to "test-login", "password" to PASSWORD, "totp" to otp(start)) +
                        ("confirm" to JsonPrimitive(true)),
                )
            val user = post("web/password", beforeRemoval, first).device()
            val owner = telegram()
            val admin = open(owner)
            val removed =
                client.delete("/api/venue/$venue/staff/${user.user}") {
                    header(HttpHeaders.Cookie, owner.cookie)
                    header(HttpHeaders.Origin, ORIGIN)
                    header("X-HT-Web", "1")
                    header("X-HT-Device", owner.id)
                    bearerAuth(admin.value("token"))
                }
            assertEquals(200, removed.status.value)
            // Do not present the old work JWT until the exact same role has already been restored.
            clock.second += 30
            val again = login(start).device()
            assertEquals(user.user, again.user)
            assertEquals(403, get("venue/me", again).status.value)
            assertEquals(409, post("web/work", json("initialProof" to opaque()), again).status.value)
            val rehire = invite("STAFF", venue)
            assertEquals(200, post("web/invites/accept", json("inviteCode" to rehire), again).status.value)
            val current = open(again)
            assertEquals(200, get("venue/$venue/dashboard", again, current.value("token")).status.value)
            assertEquals(403, get("venue/$other/dashboard", again, current.value("token")).status.value)
            assertEquals(401, get("venue/me", user, work.value("token")).status.value)
            val leave = json("sessionId" to work.value("sessionId"), "refreshToken" to work.value("refreshToken"))
            assertEquals(200, post("staff/logout", leave, user).status.value)
            assertEquals(403, post("web/codes", device = user).status.value)
            clock.second += 30
            val confirmation =
                JsonObject(
                    json("login" to "test-login", "password" to PASSWORD, "totp" to otp(start)) +
                        ("confirm" to JsonPrimitive(true)),
                )
            val fresh = post("web/password", confirmation, user).device()
            assertEquals(200, post("staff/logout", leave, fresh).status.value)
            assertEquals(200, post("web/codes", device = fresh).status.value)
        }

    @Test
    fun `a simultaneous work retry cannot undo monitoring or deadlock the device lock`() =
        browserFixture {
            val owner = telegram()
            val request = json("initialProof" to opaque())
            val work = post("web/work", request, owner).read()
            val leave = json("sessionId" to work.value("sessionId"), "refreshToken" to work.value("refreshToken"))
            coroutineScope {
                val retry = async { post("web/work", request, owner) }
                val monitor = async { post("staff/monitor-only", leave, owner) }
                assertEquals(200, monitor.await().status.value)
                val response = retry.await()
                if (response.status.value == 200) {
                    assertEquals(work.value("sessionId"), response.read().value("sessionId"))
                } else {
                    assertEquals(403, response.status.value)
                }
            }
            assertEquals(403, get("venue/orders/queue?venueId=$venue", owner, work.value("token")).status.value)
            assertEquals(403, post("web/codes", device = owner).status.value)
        }

    @Test
    fun `password attempts are bounded per normalized login and stale challenges are rejected`() =
        browserFixture {
            val owner = telegram()
            val setup = begin("SESSION", d = owner)
            clock.second += 300
            assertEquals(409, finish(setup, d = owner).status.value)
            repeat(10) { assertEquals(401, login(setup).status.value) }
            assertEquals(429, login(setup, " TEST-LOGIN ").status.value)
        }

    @Test
    fun `cancel before opening the link cannot be activated by a later click`() =
        browserFixture {
            val link = Link(this)
            link.send("create").read()
            link.send("cancel").read()
            assertEquals(410, link.send("check").status.value)
            assertEquals(410, link.send("claim", link.prepare()).status.value)
            assertEquals("CANCELLED", link.send("status").read().value("state"))
        }

    @Test
    fun `two launches compete for the same account and revocation cancels the winner`() =
        browserFixture {
            val links = listOf(Link(this), Link(this))
            val starts = coroutineScope { links.map { async { it.send("create") } }.awaitAll() }
            assertEquals(listOf(200, 409), starts.map { it.status.value }.sorted())
            val winner = links[starts.indexOfFirst { it.status.value == 200 }]
            winner.pair()
            val (data, key) = winner.registration()
            db.connection.use { it.write("DELETE FROM venue_members WHERE user_id=7") }
            assertEquals(410, winner.send("finish", payload = winner.body(data, key)).status.value)
            db.connection.use { c ->
                assertTrue(c.rows("SELECT 1 FROM browser_passkeys") { true }.isEmpty())
                assertTrue(c.rows("SELECT 1 FROM browser_recovery_codes") { true }.isEmpty())
            }
        }

    @Test
    fun `one key and one recovery kit survive concurrent finishes and independent sign in`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            val (issued, key) = link.registration()
            val payload = link.body(issued, key)
            val results =
                coroutineScope {
                    List(2) { async { link.send("finish", payload = payload) } }.awaitAll()
                }
            val bodies = results.map { it.read() }
            for (reply in results) {
                assertTrue(reply.headers[HttpHeaders.SetCookie] == null)
                assertTrue(reply.headers[HttpHeaders.CacheControl].orEmpty().contains("no-store"))
            }
            assertTrue(bodies.all { it.value("state") == "DONE" && "token" !in it && "code" !in it })
            assertEquals(10, bodies.single { "recoveryCodes" in it }.getValue("recoveryCodes").jsonArray.size)
            val receipt = link.send("status").read()
            assertEquals(receipt, link.send("check").read())
            assertEquals(receipt, link.send("finish", payload = payload).read())
            assertEquals(receipt, link.send("cancel").read())
            assertEquals(setOf("expiresAt", "state"), receipt.keys)
            assertEquals(409, link.send("start").status.value)
            db.connection.use { c ->
                fun count(table: String) = c.rows("SELECT COUNT(*) FROM $table") { it.getInt(1) }.single()
                assertEquals(3, count("users"))
                assertEquals(1, count("browser_passkeys"))
                assertEquals(10, count("browser_recovery_codes"))
                assertEquals(0, count("browser_sessions"))
                assertEquals(0, count("staff_work_sessions"))
                assertEquals(3, count("venue_members"))
            }
            val login = post("web/passkey/start").read()
            val challenge = login.getValue("publicKey").jsonObject.value("challenge")
            val assertion = Json.parseToJsonElement(key.assertion(challenge, count = 1))
            val auth = JsonObject(json("challenge" to login.value("challenge")) + ("credential" to assertion))
            val personal = post("web/passkey/finish", auth).device()
            assertEquals(7L, personal.user)
            assertEquals("false", personal.data.value("trusted"))
            val replay = post("web/passkey/finish", auth)
            assertEquals(409, replay.status.value)
            assertTrue(replay.bodyAsText().contains("CHALLENGE_EXPIRED"))
            assertEquals(200, get("venue/me", personal).status.value)
            assertEquals(409, Link(this).send("create").status.value)
        }

    @Test
    fun `signed launch cannot authorize another browser or be reused for work or another attempt`() =
        browserFixture {
            val link = Link(this)
            assertEquals(403, link.send("create", origin = "https://other.example").status.value)
            assertEquals(409, Link(this, signed(7, 150)).send("create").status.value)
            assertEquals(401, Link(this, signed(9)).send("create").status.value)
            val initial = link.send("create").read()
            assertEquals(409, Link(this, link.raw).send("create").status.value)
            assertEquals(409, post("web/telegram", json("initData" to link.raw)).status.value)
            assertEquals(409, Link(this).send("create").status.value)
            assertEquals(401, link.send("status", proof = signed(8)).status.value)
            assertEquals(401, link.send("approve", proof = signed(7)).status.value)
            assertEquals(401, link.send("cancel", proof = signed(8)).status.value)
            assertEquals(409, link.send("claim").status.value)
            assertEquals(initial, link.send("status").read())
            val other = telegram(8)
            val first = link.prepare()
            assertEquals(409, link.send("claim", "$first; ${other.cookie}").status.value)
            val candidates = listOf(first, link.prepare())
            val replies = coroutineScope { candidates.map { async { link.send("claim", it) } }.awaitAll() }
            assertEquals(listOf(200, 409), replies.map { it.status.value }.sorted())
            val loser = candidates[replies.indexOfFirst { it.status.value == 409 }]
            val winner = candidates[replies.indexOfFirst { it.status.value == 200 }]
            val code = link.send("status").read().value("code")
            assertEquals(409, link.send("check", loser).status.value)
            link.send("approve", payload = json("code" to code)).read()
            assertEquals(409, link.send("start", loser, json("code" to code)).status.value)
            assertEquals(409, link.send("start", "$winner; ${other.cookie}").status.value)
            assertEquals(409, link.send("finish", loser).status.value)
            assertEquals("CANCELLED", link.send("cancel").read().value("state"))
            assertEquals(409, link.send("start", winner).status.value)
            assertEquals(409, Link(this, link.raw).send("create").status.value)
        }

    @Test
    fun `expiry during system dialog never refreshes the approval`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            clock.second += 179
            val (data, key) = link.registration()
            clock.second++
            assertEquals(410, link.send("finish", payload = link.body(data, key)).status.value)
            assertEquals(410, link.send("check").status.value)
            assertEquals(410, link.send("approve").status.value)
            assertEquals(409, link.send("create").status.value)
            assertEquals("WAITING", Link(this).send("create").read().value("state"))
        }

    @Test
    fun `invalid UV consumes options and a changed membership invalidates approval even at equal role`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            val (data, key) = link.registration()
            assertEquals(401, link.send("finish", payload = link.body(data, key, 0x49)).status.value)
            assertEquals(409, link.send("finish", payload = link.body(data, key)).status.value)
            val (retry, next) = link.registration()
            assertTrue(data.value("challenge") != retry.value("challenge"))
            db.connection.use { c ->
                c.write("UPDATE venue_members SET created_at=created_at+INTERVAL '1 minute' WHERE user_id=7")
            }
            assertEquals(410, link.send("finish", payload = link.body(retry, next)).status.value)
            assertEquals("CANCELLED", link.send("status").read().value("state"))
            db.connection.use { c -> assertTrue(c.rows("SELECT 1 FROM browser_passkeys") { true }.isEmpty()) }
        }

    @Test
    fun `existing credentials and logout all close outstanding authority`() =
        browserFixture {
            val actor = telegram()
            val pending = Link(this)
            pending.pair()
            post("web/logout-all", device = actor).read()
            assertEquals(410, pending.send("start").status.value)
            val other = telegram()
            val blocked = Link(this)
            blocked.pair()
            val (data, key) = blocked.registration()
            val start = begin("SESSION", d = other)
            finish(start, d = other).read()
            assertEquals(410, blocked.send("finish", payload = blocked.body(data, key)).status.value)
            val protected = Link(this).send("create")
            assertEquals(409, protected.status.value)
            assertTrue(protected.bodyAsText().contains("HANDOFF_PROTECTED"))
        }

    @Test
    fun `cancel and commit serialize without contradictory receipts`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            val (issued, key) = link.registration()
            val payload = link.body(issued, key)
            val result =
                coroutineScope {
                    listOf(
                        async { link.send("cancel").read() },
                        async { link.send("finish", payload = payload).read() },
                    ).awaitAll()
                }
            val end = link.send("status").read().value("state")
            assertTrue(result.all { it.value("state") == end })
            db.connection.use { c ->
                val count = c.rows("SELECT COUNT(*) FROM browser_passkeys") { it.getInt(1) }.single()
                assertEquals(if (end == "DONE") 1 else 0, count)
            }
        }

    @Test
    fun `two different credentials for the same options cannot both receive successful registration`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            val (data, key) = link.registration()
            val handle = data.getValue("publicKey").jsonObject.getValue("user").jsonObject.value("id")
            val other = SyntheticPasskey("venue.example", handle, ByteArray(16) { 55 })
            val attempts = listOf(link.body(data, key), link.body(data, other))
            val replies =
                coroutineScope {
                    attempts.map { async { link.send("finish", payload = it) } }.awaitAll()
                }
            assertEquals(listOf(200, 409), replies.map { it.status.value }.sorted())
            assertTrue(replies.single { it.status.value == 409 }.bodyAsText().contains("HANDOFF_OTHER_KEY"))
            val saved = replies.indexOfFirst { it.status.value == 200 }
            val receipt = link.send("finish", payload = attempts[saved]).read()
            assertEquals("DONE", receipt.value("state"))
            assertFalse("recoveryCodes" in receipt)
            db.connection.use { c ->
                val ids = c.rows("SELECT credential_id FROM browser_passkeys") { it.getString(1) }
                assertEquals(listOf(listOf(key, other)[saved].id), ids)
            }
        }
}
