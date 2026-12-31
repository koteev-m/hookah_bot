package com.hookah.platform.backend.web

import com.eatthepath.otp.TimeBasedOneTimePasswordGenerator
import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.UnauthorizedException
import com.hookah.platform.backend.identity.BROWSER_USER_ID_BASE
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.miniapp.auth.buildDataCheckString
import com.hookah.platform.backend.miniapp.auth.calculateTelegramInitDataHash
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.DutyAccess
import com.hookah.platform.backend.miniapp.venue.DutyCommand
import com.hookah.platform.backend.miniapp.venue.PersonalDuties
import com.hookah.platform.backend.miniapp.venue.dashboard.dashboardCall
import com.hookah.platform.backend.miniapp.venue.dashboard.dashboardOrder
import com.hookah.platform.backend.miniapp.venue.dutyFixture
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.support.SupportAssigneeScope
import com.hookah.platform.backend.support.SupportMessageSource
import com.hookah.platform.backend.support.SupportThreadCategory
import com.hookah.platform.backend.support.SupportThreadCreatedSource
import com.hookah.platform.backend.support.SupportThreadRepository
import com.hookah.platform.backend.support.SupportTicketCreateInput
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.test.PostgresTestEnv
import com.hookah.platform.backend.test.seedBookingCalendar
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
import java.sql.Connection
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
import kotlin.test.assertFailsWith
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
    val config: BrowserConfig,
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

    suspend fun bookingPost(
        path: String,
        actor: Device,
        body: String = "{}",
        jwt: String = actor.token,
    ): HttpResponse =
        client.post("/api/$path") {
            header("X-HT-Web", "1")
            header(HttpHeaders.Origin, ORIGIN)
            header(HttpHeaders.Cookie, actor.cookie)
            header("X-HT-Device", actor.id)
            bearerAuth(jwt)
            contentType(ContentType.Application.Json)
            setBody(body)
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

private class CodeInbox(private val sms: Boolean = false) {
    private val proof = opaque()
    private var sent = ""
    val providers =
        IdentityProviders(
            ORIGIN,
            mapOf("postmark" to "fixture", "sender" to "qa@example.test", "sms" to "synthetic"),
        ) { request ->
            check(request.uri().host == if (sms) "sms.ru" else "api.postmarkapp.com")
            val subscriber = java.net.http.HttpResponse.BodySubscribers.ofString(Charsets.UTF_8)
            val processor =
                object : java.util.concurrent.Flow.Subscriber<java.nio.ByteBuffer> {
                    override fun onSubscribe(subscription: java.util.concurrent.Flow.Subscription) =
                        subscriber.onSubscribe(subscription)

                    override fun onNext(item: java.nio.ByteBuffer) = subscriber.onNext(listOf(item))

                    override fun onError(error: Throwable) = subscriber.onError(error)

                    override fun onComplete() = subscriber.onComplete()
                }
            request.bodyPublisher().get().subscribe(processor)
            val data = subscriber.body.toCompletableFuture().get()
            val message = if (sms) java.net.URLDecoder.decode(data.substringAfter("msg="), Charsets.UTF_8) else data
            sent = checkNotNull(Regex("[0-9]{8}").find(message)).value
            if (sms) {
                Json.parseToJsonElement("""{"status":"OK","sms":{"12025550125":{"status":"OK"}}}""").jsonObject
            } else {
                json("ErrorCode" to "0")
            }
        }

    fun payload(via: String) =
        json(
            "via" to via,
            "method" to if (sms) "PHONE" else "EMAIL",
            "destination" to if (sms) "+12025550125" else "guest@example.test",
            "initialProof" to proof,
        )

    suspend fun start(
        f: WebFixture,
        via: String,
        actor: Device? = null,
    ) = f.post("web/identity/start", payload(via), actor).read()

    fun confirmation(start: JsonObject) =
        json("challenge" to start.value("challenge"), "initialProof" to proof, "code" to sent)
}

private fun browserFixture(
    providers: IdentityProviders? = null,
    allowedSubject: Long? = null,
    block: suspend WebFixture.() -> Unit,
) = testApplication {
    val database = PostgresTestEnv.createDatabase()
    val clock = WebClock()
    val secret = opaque()
    environment {
        config =
            PostgresTestEnv.buildConfig(database).apply {
                put("telegram.token", "synthetic-bot")
                if (allowedSubject == null) {
                    put("telegram.trafficPolicy", "PRODUCT")
                } else {
                    put("telegram.trafficPolicy", "ALLOWLIST")
                    put("telegram.allowedUserIds", allowedSubject.toString())
                    put("telegram.allowedChatIds", allowedSubject.toString())
                }
                put("venue.staffInviteSecretPepper", "test-invite-secret")
                put("api.browser.origin", ORIGIN)
                put("cors.allowedHosts", ORIGIN)
                put("api.browser.secret", secret)
            }
    }
    application {
        moduleWithOverrides(
            ModuleOverrides(staffSessionClock = clock, staffScheduleClock = clock, identityProviders = providers),
        )
    }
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
        val config =
            io.ktor.server.config.MapApplicationConfig(
                "api.browser.origin" to ORIGIN,
                "api.browser.secret" to secret,
            )
        WebFixture(client, db, clock, venue, other, checkNotNull(BrowserConfig.from(config))).block()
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
    fun `linked booking uses the allowed Telegram subject but keeps the browser account as its only owner`() =
        browserFixture(allowedSubject = 31) {
            val domainUser = BROWSER_USER_ID_BASE + 31
            db.connection.use { c ->
                c.addBrowserAccount(domainUser, opaque())
                c.write("UPDATE users SET telegram_subject=31 WHERE telegram_user_id=?", domainUser)
                c.write(
                    "INSERT INTO venue_subscriptions(venue_id,status,paid_start) VALUES (?,'ACTIVE',CURRENT_TIMESTAMP)",
                    venue,
                )
                seedBookingCalendar(c, venue)
            }
            val web = telegram(31)
            val mini = post("telegram", json("initData" to signed(31))).read()
            assertEquals(domainUser, web.user)
            assertEquals("31", web.data.value("telegramUserId"))
            val date = LocalDate.now(ZoneOffset.UTC).plusDays(1)
            val booking =
                client.post("/api/guest/booking/create") {
                    bearerAuth(mini.value("token"))
                    contentType(ContentType.Application.Json)
                    setBody(
                        """{"venueId":$venue,"partySize":2,"scheduledLocalDate":"$date",""" +
                            """"scheduledLocalTime":"19:00","requestId":"${UUID.randomUUID()}"}""",
                    )
                }.read()
            val mine = get("guest/bookings", web).read().getValue("items").jsonArray.single().jsonObject
            assertEquals(booking.value("bookingId"), mine.value("bookingId"))
            val context = "guest/support/booking-threads/${booking.value("bookingId")}"
            val thread = bookingPost(context, web).read().getValue("thread").jsonObject.value("threadId")
            val reply = json("message" to "Please confirm", "clientMessageId" to UUID.randomUUID().toString())
            val sent = bookingPost("guest/support/threads/$thread/messages", web, reply.toString()).read()
            assertEquals("true", sent.value("queued"))
            val message = sent.getValue("message").jsonObject.value("messageId")
            db.connection.use { c ->
                val recipient =
                    c.rows(
                        "SELECT chat_id FROM telegram_outbox WHERE dedupe_key=?",
                        "booking-thread-message:$message:guest-ack",
                    ) { it.getLong(1) }.single()
                assertEquals(31L, recipient)
                assertEquals(domainUser, c.rows("SELECT user_id FROM bookings") { it.getLong(1) }.single())
                c.write("UPDATE users SET telegram_subject=32 WHERE telegram_user_id=?", domainUser)
            }
            assertEquals(403, get("guest/bookings", web).status.value)
        }

    @Test
    fun `personal booking credentials cannot read or reply to a support ticket even with its own thread id`() =
        browserFixture {
            val account = finish(begin("GUEST")).device()
            val support = SupportThreadRepository(db)
            val ticket =
                support.createTicket(
                    SupportTicketCreateInput(
                        guestUserId = account.user,
                        category = SupportThreadCategory.OTHER,
                        title = "Service",
                        message = "Private question",
                        assigneeScope = SupportAssigneeScope.PLATFORM,
                        createdSource = SupportThreadCreatedSource.GUEST_MINIAPP,
                        messageSource = SupportMessageSource.GUEST_MINIAPP,
                    ),
                )
            val id = ticket.thread.id
            val path = "guest/support/threads/$id"
            val body = json("message" to "Text", "clientMessageId" to UUID.randomUUID().toString())
            assertEquals(403, get("$path?surface=SUPPORT", account).status.value)
            assertEquals(404, get("$path?surface=CONVERSATIONS", account).status.value)
            assertEquals(404, bookingPost("$path/messages", account, body.toString()).status.value)
            assertEquals(403, bookingPost("$path/resolve", account).status.value)
            assertEquals(403, bookingPost("$path/reopen", account).status.value)
            assertEquals(ticket.messages, support.getGuestThread(account.user, id)?.messages)
        }

    @Test
    fun `personal booking and its chat work without Telegram and never grant general guest or venue access`() {
        val inbox = CodeInbox()
        browserFixture(inbox.providers) {
            val email = inbox.start(this, "REGISTER")
            val guest = post("web/identity/finish", inbox.confirmation(email)).device()
            val bookings = "guest/bookings"
            val create = "guest/booking/create"
            val support = "guest/support"
            val date = LocalDate.now(ZoneOffset.UTC).plusDays(2)

            assertEquals("true", guest.data.value("guestOnly"))
            assertEquals(403, get(bookings, guest).status.value)
            assertEquals(403, bookingPost(create, guest).status.value)
            val strong = finish(begin("GUEST", d = guest), d = guest).device()
            assertEquals(guest.user, strong.user)
            assertFalse("telegramUserId" in strong.data)
            assertEquals("false", strong.data.value("hasVenue"))
            assertEquals(403, get("venue/me", strong).status.value)
            assertEquals(403, get("guest/catalog", strong).status.value)
            assertEquals(403, get("$support/threads?surface=CONVERSATIONS", strong).status.value)
            assertEquals(403, bookingPost("$support/venue-chats", strong).status.value)
            assertEquals(403, bookingPost("$support/threads", strong).status.value)
            val owner = telegram()
            val work = open(owner).value("token")
            assertEquals(401, get(bookings, owner, strong.token).status.value)
            assertEquals(403, get(bookings, owner, work).status.value)
            db.connection.use { c ->
                c.write(
                    "INSERT INTO venue_subscriptions(venue_id,status,paid_start) VALUES (?,'ACTIVE',CURRENT_TIMESTAMP)",
                    venue,
                )
                seedBookingCalendar(c, venue)
            }
            val available = "guest/venues/$venue/table-availability?localStart=${date}T19:00&partySize=2"
            assertEquals(200, get(available, strong).status.value)
            val body =
                """{"venueId":$venue,"scheduledLocalDate":"$date","scheduledLocalTime":"19:00",""" +
                    """"partySize":2,"requestId":"${UUID.randomUUID()}"}"""
            val created = bookingPost(create, strong, body).read()
            assertEquals(created, bookingPost(create, strong, body).read())
            val booking = created.value("bookingId")
            assertEquals("true", created.value("openPeriodAgreed"))
            val item = get(bookings, strong).read().getValue("items").jsonArray.single().jsonObject
            assertEquals(booking, item.value("bookingId"))
            assertEquals("true", item.value("openPeriodAgreed"))
            assertTrue(get(bookings, owner).read().getValue("items").jsonArray.isEmpty())
            val openChat = "$support/booking-threads/$booking"
            assertEquals(404, bookingPost(openChat, owner).status.value)
            val detail = bookingPost(openChat, strong).read()
            val thread = detail.getValue("thread").jsonObject.value("threadId")
            val chat = "$support/threads/$thread"
            val lookup = "$support/booking-threads?bookingIds=$booking"

            fun text(value: String) =
                json("message" to value, "clientMessageId" to UUID.randomUUID().toString()).toString()
            val message = text("A quiet table")
            assertEquals(404, get(lookup, owner).status.value)
            assertEquals(404, get("$chat?surface=CONVERSATIONS", owner).status.value)
            assertEquals(403, get("$chat?surface=SUPPORT", strong).status.value)
            assertEquals(404, bookingPost("$chat/messages", owner, message).status.value)
            assertEquals(403, bookingPost("$chat/resolve", strong).status.value)
            val venueChat = SupportThreadRepository(db).createOrFindVenueChat(venue, strong.user, "Other conversation")
            val otherThread = "$support/threads/${venueChat.thread.id}"
            assertEquals(404, get("$otherThread?surface=CONVERSATIONS", strong).status.value)
            assertEquals(404, bookingPost("$otherThread/messages", strong, message).status.value)
            val sent = bookingPost("$chat/messages", strong, message).read()
            // SupportMessageCreateResponse omits the default false flag on the wire.
            assertEquals(null, sent["queued"])
            val repeated = bookingPost("$chat/messages", strong, message).read()
            assertEquals(sent["message"], repeated["message"])
            assertEquals(null, repeated["queued"])
            val response = text("Welcome")
            val staffChat = "venue/$venue/support/threads/$thread/messages"
            assertEquals(null, bookingPost(staffChat, owner, response, work).read()["queued"])
            val viaQueue = "venue/bookings/$booking/message?venueId=$venue"
            val second = text("Table ready")
            assertEquals("false", bookingPost(viaQueue, owner, second, work).read().value("queued"))

            suspend fun unread() =
                get(lookup, strong).read().getValue("items").jsonArray.single().jsonObject
                    .getValue("thread").jsonObject.value("unreadCount")

            assertEquals("2", unread())
            val received = get("$chat?surface=CONVERSATIONS", strong).read()
            assertEquals(
                listOf("A quiet table", "Welcome", "Table ready"),
                received.getValue("messages").jsonArray.map { it.jsonObject.value("text") },
            )
            assertEquals("0", unread())
            db.connection.use { c ->
                assertEquals(
                    0,
                    c.rows("SELECT COUNT(*) FROM telegram_outbox WHERE chat_id=?", strong.user) {
                        it.getInt(1)
                    }.single(),
                )
                assertEquals(
                    0,
                    c.rows("SELECT COUNT(*) FROM support_thread_reads WHERE thread_id=?", venueChat.thread.id) {
                        it.getInt(1)
                    }.single(),
                )
            }
            post("web/logout", device = strong).read()
            assertEquals(401, get(bookings, strong).status.value)
        }
    }

    @Test
    fun `personal display name comes from the authenticated profile only and has no identifier fallback`() =
        browserFixture {
            val a = telegram()
            val b = telegram(8)
            db.connection.use { c ->
                c.write("UPDATE users SET first_name='  Ирина  ', last_name='Лесная' WHERE telegram_user_id=7")
                c.write("UPDATE users SET first_name='ID 4503599627370496', username='x' WHERE telegram_user_id=8")
            }
            assertEquals("Ирина Лесная", post("web/session", device = a).read().value("displayName"))
            assertFalse("displayName" in post("web/session", device = b).read())
            db.connection.use { it.write("UPDATE users SET guest_display_name='Ира' WHERE telegram_user_id=7") }
            assertEquals("Ира", post("web/session", device = a).read().value("displayName"))
            db.connection.use {
                it.write(
                    "UPDATE users SET first_name=NULL,last_name=NULL,guest_display_name=NULL WHERE telegram_user_id=7",
                )
            }
            assertFalse("displayName" in post("web/session", device = a).read())
        }

    @Test
    fun `phone login reuses the Telegram account and cannot open a shift`() {
        val sms = CodeInbox(sms = true)
        browserFixture(sms.providers) {
            val owner = telegram()
            val link = sms.confirmation(sms.start(this, "LINK", owner))
            post("web/identity/finish", link, owner).read()
            clock.second += 61
            val d = post("web/identity/finish", sms.confirmation(sms.start(this, "LOGIN"))).device()
            assertEquals(owner.user, d.user)
            assertEquals(403, post("web/work", json("initialProof" to opaque()), d).status.value)
            assertEquals(403, get("venue/me", d).status.value)
            post("web/logout", device = d).read()
            assertEquals(200, post("web/session", device = owner).status.value)
        }
    }

    @Test
    fun `temporary visit claim serializes verified participants without touching roles or money`() =
        browserFixture {
            val provider = BrowserStore(db, config, clock)
            val bridge = GuestVisitBridge(provider, TelegramTrafficPolicy.product())
            val actor = telegram()
            val other = telegram(8)

            fun device(d: Device) = BrowserDevice(d.id, config.digest("device", d.cookie.substringAfter('=')))
            db.connection.use { c ->
                c.write("CREATE TABLE fixture_visit(participant_id BIGINT PRIMARY KEY, owner BIGINT)")
                c.write("INSERT INTO fixture_visit(participant_id) VALUES (13)")
            }
            val adapter =
                object : GuestVisitAdapter {
                    override fun lockCurrent(connection: Connection): LockedParticipant? {
                        val sql = "SELECT owner FROM fixture_visit WHERE participant_id=13 FOR UPDATE"
                        return connection.rows(sql) {
                            LockedParticipant(venue, 21, 13, it.getString(1)?.toLong()?.let(::UserId))
                        }.singleOrNull()
                    }

                    override fun attach(
                        connection: Connection,
                        participant: LockedParticipant,
                        owner: UserId,
                    ): Boolean {
                        val sql = "UPDATE fixture_visit SET owner=? WHERE participant_id=? AND owner IS NULL"
                        return connection.write(sql, owner.value, participant.participantId) == 1
                    }
                }
            val selection = VisitSelection(venue, 21, 13)
            assertFailsWith<WebDenied> { bridge.attach(device(actor), adapter, selection, false) }
            val staleSelections =
                listOf(
                    selection.copy(venueId = this.other),
                    selection.copy(visitId = 22),
                    selection.copy(participantId = 14),
                )
            for (stale in staleSelections) {
                assertFailsWith<WebDenied> { bridge.attach(device(actor), adapter, stale, true) }
            }
            val ids =
                coroutineScope {
                    List(2) { async { bridge.attach(device(actor), adapter, selection, true) } }.awaitAll()
                }
            assertEquals(listOf(UserId(7), UserId(7)), ids)
            assertFailsWith<WebDenied> { bridge.attach(device(other), adapter, selection, true) }
            post("web/logout", device = actor).read()
            assertFailsWith<UnauthorizedException> { bridge.attach(device(actor), adapter, selection, true) }
            db.connection.use { c ->
                assertEquals(3, c.rows("SELECT count(*) FROM venue_members") { it.getInt(1) }.single())
                assertEquals(0, c.rows("SELECT count(*) FROM orders") { it.getInt(1) }.single())
            }
        }

    @Test
    fun `signed OIDC profile id selects the established Telegram account but grants only a guest session`() {
        val keys = java.security.KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val publicKey = keys.public as java.security.interfaces.RSAPublicKey
        val algorithm =
            com.auth0.jwt.algorithms.Algorithm.RSA256(
                publicKey,
                keys.private as java.security.interfaces.RSAPrivateKey,
            )

        fun b64(n: java.math.BigInteger) =
            java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(
                n.toByteArray(),
            )
        val key =
            json("kty" to "RSA", "kid" to "test", "n" to b64(publicKey.modulus), "e" to b64(publicKey.publicExponent))
        var nonce = "wrong"
        val settings = mapOf("telegramId" to "123", "telegramSecret" to "example")
        val providers =
            IdentityProviders(ORIGIN, settings) { req ->
                when (req.uri().path) {
                    "/token" -> {
                        val jwt =
                            com.auth0.jwt.JWT.create().withKeyId("test")
                                .withIssuer("https://oauth.telegram.org").withAudience("123")
                                .withClaim("nonce", nonce).withSubject("unrelated-oidc-sub")
                                .withClaim("id", 7L).withIssuedAt(Instant.now())
                                .withExpiresAt(Instant.now().plusSeconds(300)).sign(algorithm)
                        json("id_token" to jwt)
                    }
                    "/.well-known/jwks.json" ->
                        JsonObject(
                            mapOf("keys" to kotlinx.serialization.json.JsonArray(listOf(key))),
                        )
                    else -> error("unexpected request")
                }
            }
        browserFixture(providers) {
            val proof = opaque()
            val request = json("initialProof" to proof, "method" to "TELEGRAM", "via" to "LOGIN")

            suspend fun complete(match: Boolean): HttpResponse {
                val start = post("web/identity/start", request).read()
                if (match) nonce = start.value("redirect").substringAfter("&nonce=")
                val data = json("initialProof" to proof, "challenge" to start.value("challenge"), "code" to "test-code")
                return post("web/identity/finish", data)
            }
            assertEquals(503, complete(false).status.value)
            val actor = complete(true).device()
            assertEquals(7L, actor.user)
            assertEquals("true", actor.data.value("guestOnly"))
            assertEquals(403, get("venue/me", actor).status.value)
        }
    }

    @Test
    fun `removing and reattaching a contact invalidates the outstanding login`() {
        val provider = CodeInbox()
        browserFixture(provider.providers) {
            val a = telegram()
            val b = telegram(8)
            val link = provider.confirmation(provider.start(this, "LINK", a))
            post("web/identity/finish", link, a).read()
            clock.second += 61
            val issued = provider.confirmation(provider.start(this, "LOGIN"))
            post("web/identity/remove", json("method" to "EMAIL"), a).read()
            clock.second += 61
            val other = provider.confirmation(provider.start(this, "LINK", b))
            post("web/identity/finish", other, b).read()
            assertEquals(401, post("web/identity/finish", issued).status.value)
            clock.second += 61
            val fresh = provider.confirmation(provider.start(this, "LOGIN"))
            assertEquals(b.user, post("web/identity/finish", fresh).device().user)
        }
    }

    @Test
    fun `Yandex PKCE rejects missing subject and uses distinct login attempts without global subject quota`() {
        var valid = false
        val providers =
            IdentityProviders(ORIGIN, mapOf("yandexId" to "fixture", "yandexSecret" to "test-secret")) { req ->
                when (req.uri().host) {
                    "oauth.yandex.ru" -> {
                        check(req.method() == "POST")
                        json("access_token" to "stub")
                    }
                    "login.yandex.ru" -> {
                        check(req.headers().firstValue("Authorization").get() == "OAuth stub")
                        if (valid) {
                            json("client_id" to "fixture", "psuid" to "random.example")
                        } else {
                            Json.parseToJsonElement("""{"client_id":"fixture","psuid":null}""").jsonObject
                        }
                    }
                    else -> error("unexpected destination")
                }
            }
        browserFixture(providers) {
            suspend fun attempt(): JsonObject {
                val proof = opaque()
                val request = json("method" to "YANDEX", "via" to "REGISTER", "initialProof" to proof)
                val start = post("web/identity/start", request).read()
                val url = start.value("redirect")
                assertTrue(url.startsWith("https://oauth.yandex.ru/authorize?"))
                assertTrue(url.contains("code_challenge_method=S256"))
                assertFalse(url.contains(proof) || url.contains("test-secret"))
                return json("initialProof" to proof, "code" to "synthetic", "challenge" to start.value("challenge"))
            }
            repeat(10) { attempt() }
            assertEquals(503, post("web/identity/finish", attempt()).status.value)
            valid = true
            val actor = post("web/identity/finish", attempt()).device()
            val repeated = post("web/identity/finish", attempt()).device()
            assertEquals(actor.user, repeated.user)
            assertEquals("true", actor.data.value("guestOnly"))
        }
    }

    @Test
    fun `telephone delivery and Telegram OIDC require separate configured transports`() {
        val settings = mapOf("sms" to "synthetic", "telegramId" to "123", "telegramSecret" to "example")
        val providers =
            IdentityProviders(ORIGIN, settings) { req ->
                check(req.uri().toString() == "https://sms.ru/sms/send" && req.method() == "POST")
                Json.parseToJsonElement("""{"status":"OK","sms":{"12025550125":{"status":"OK"}}}""").jsonObject
            }
        browserFixture(providers) {
            val methods = post("web/identity/options").read().getValue("methods").jsonArray
            assertEquals(setOf("PHONE", "TELEGRAM"), methods.map { it.jsonPrimitive.content }.toSet())

            fun start(destination: String) =
                json(
                    "method" to "PHONE",
                    "destination" to destination,
                    "via" to "LOGIN",
                    "initialProof" to opaque(),
                )
            assertEquals(400, post("web/identity/start", start("12025")).status.value)
            post("web/identity/start", start("+12025550125")).read()
            val payload = json("method" to "TELEGRAM", "via" to "LOGIN", "initialProof" to opaque())
            val start = post("web/identity/start", payload).read()
            assertTrue(start.value("redirect").startsWith("https://oauth.telegram.org/auth?"))
            assertTrue(start.value("redirect").contains("nonce="))
        }
    }

    @Test
    fun `verified OTP can access the same profile but never a role invitation or devices`() {
        val provider = CodeInbox()
        browserFixture(provider.providers) {
            val owner = telegram()
            val link = provider.start(this, "LINK", owner)
            val linked = provider.confirmation(link)
            assertEquals(401, post("web/identity/finish", linked, telegram(8)).status.value)
            clock.second += 61
            val second = provider.confirmation(provider.start(this, "LINK", owner))
            post("web/identity/finish", second, owner).read()
            assertEquals(409, post("web/identity/finish", second, owner).status.value)
            clock.second += 61
            val finish = provider.confirmation(provider.start(this, "LOGIN"))
            val requests = coroutineScope { List(2) { async { post("web/identity/finish", finish) } }.awaitAll() }
            assertEquals(listOf(200, 409), requests.map { it.status.value }.sorted())
            val guest = requests.single { it.status.value == 200 }.device()
            assertEquals(owner.user, guest.user)
            assertEquals("true", guest.data.value("guestOnly"))
            assertEquals("false", guest.data.value("hasVenue"))
            assertEquals("false", post("web/identity/profile", device = guest).read().value("canEnroll"))
            assertEquals(403, get("venue/$venue/stats", guest).status.value)
            assertEquals(403, get("platform/me", guest).status.value)
            assertEquals(403, post("web/work", json("initialProof" to opaque()), guest).status.value)
            assertEquals(403, post("web/devices", device = guest).status.value)
            assertEquals(403, post("web/logout-all", device = guest).status.value)
            assertEquals(
                403,
                post("web/setup/start", json("via" to "SESSION", "method" to "PASSKEY"), guest).status.value,
            )
            assertEquals(
                401,
                post("web/setup/start", json("via" to "GUEST", "method" to "PASSKEY"), guest).status.value,
            )
            post("web/identity/remove", json("method" to "EMAIL"), owner).read()
            assertEquals(401, post("web/session", device = guest).status.value)
            assertEquals(200, get("venue/me", owner).status.value)
        }
    }

    @Test
    fun `first guest credential belongs to the original profile only and cannot be reset by email`() {
        val inbox = CodeInbox()
        browserFixture(inbox.providers) {
            val start = inbox.start(this, "REGISTER")
            val guest = post("web/identity/finish", inbox.confirmation(start)).device()
            val profile = post("web/identity/profile", device = guest).read()
            assertEquals("true", profile.value("canEnroll"))
            assertEquals("[]", profile.getValue("orders").toString())
            val setup = begin("GUEST", d = guest)
            val strong = finish(setup, d = guest).device()
            assertEquals(guest.user, strong.user)
            assertEquals(guest.id, strong.id)
            assertEquals("false", strong.data.value("guestOnly"))
            assertEquals(10, strong.codes.size)
            assertEquals(401, post("web/session", device = guest).status.value)
            assertEquals(409, post("web/work", json("initialProof" to opaque()), strong).status.value)
            clock.second += 61
            val again = post("web/identity/finish", inbox.confirmation(inbox.start(this, "LOGIN"))).device()
            assertEquals("false", post("web/identity/profile", device = again).read().value("canEnroll"))
            assertEquals(
                401,
                post("web/setup/start", json("via" to "GUEST", "method" to "PASSKEY"), again).status.value,
            )
            post("web/logout", device = again).read()
            assertEquals(200, post("web/devices", device = strong).status.value)
        }
    }

    @Test
    fun `one time proofs expire and never switch a signed in account`() {
        val provider = CodeInbox()
        browserFixture(provider.providers) {
            val start = provider.start(this, "REGISTER")
            val valid = provider.confirmation(start)
            val wrong = JsonObject(valid + ("initialProof" to JsonPrimitive(opaque())))
            assertEquals(401, post("web/identity/finish", wrong).status.value)
            assertEquals(409, post("web/identity/finish", valid).status.value)
            assertEquals(429, post("web/identity/start", provider.payload("REGISTER")).status.value)
            clock.second += 61
            val lost = provider.confirmation(provider.start(this, "REGISTER"))
            clock.second += 301
            assertEquals(409, post("web/identity/finish", lost).status.value)
            val replay = provider.confirmation(provider.start(this, "REGISTER"))
            val actor = telegram()
            assertEquals(409, post("web/identity/finish", replay, actor).status.value)
            assertEquals(200, post("web/session", device = actor).status.value)
        }
    }

    @Test
    fun `telegram attachment requires the initiating device and both proofs and cannot merge profiles`() =
        browserFixture {
            val guest = finish(begin("GUEST")).device()
            val discovery = post("web/identity/profile", device = guest).read()
            assertEquals("false", discovery.value("telegram"))
            val store = BrowserStore(db, config, clock, botName = "fixture_bot", reservedOwner = 100L)
            val raw = guest.cookie.substringAfter('=')
            val device = BrowserDevice(guest.id, config.digest("device", raw))

            fun create() =
                db.connection.use { c ->
                    store.startBinding(
                        c,
                        c.personal(device, clock.second),
                    ).value("attempt")
                }

            fun submit(
                attempt: String,
                subject: Long,
            ): JsonObject {
                val reply = db.connection.use { c -> store.confirmTelegramLink(c, attempt, subject) }
                val code = Regex("[0-9]{8}").find(reply)?.value ?: error("no confirmation")
                return json("attempt" to attempt, "code" to code)
            }
            val expired = create()
            val old = submit(expired, 31L)
            clock.second += 181
            assertEquals(409, post("web/identity/bind", old, guest).status.value)
            val conflict = submit(create(), 7L)
            assertEquals(
                "PROFILES_SEPARATE",
                Json.parseToJsonElement(
                    post("web/identity/bind", conflict, guest).bodyAsText(),
                ).jsonObject.value("code"),
            )
            val attempt = create()
            val code = submit(attempt, 31L)
            assertEquals(401, post("web/identity/bind", code, telegram(8)).status.value)
            val race =
                coroutineScope { List(2) { async { post("web/identity/bind", code, guest).status.value } }.awaitAll() }
            assertEquals(listOf(200, 409), race.sorted())
            val actor = telegram(31)
            assertEquals(guest.user, actor.user)
            assertEquals("31", actor.data.value("telegramUserId"))
            val app = post("telegram", json("initData" to signed(31))).read()
            assertEquals(guest.user, app.getValue("user").jsonObject.value("userId").toLong())
            assertEquals("31", app.getValue("user").jsonObject.value("telegramUserId"))
            assertFalse(app["staffSession"] is JsonObject)
            db.connection.use { c ->
                assertEquals(
                    0,
                    c.rows("SELECT count(*) FROM users WHERE telegram_user_id=31") { it.getInt(1) }.single(),
                )
                assertEquals(3, c.rows("SELECT count(*) FROM venue_members") { it.getInt(1) }.single())
            }
        }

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
    fun `adding password via either channel preserves the registered key and profile`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            val (issued, key) = link.registration()
            link.send("finish", payload = link.body(issued, key)).read()

            suspend fun byKey(): Device {
                val start = post("web/passkey/start").read()
                val assertion = key.assertion(start.getValue("publicKey").jsonObject.value("challenge"), count = 0)
                val fields = json("challenge" to start.value("challenge"))
                val body = JsonObject(fields + ("credential" to Json.parseToJsonElement(assertion)))
                return post("web/passkey/finish", body).device()
            }
            val first = byKey()
            val original = post("web/devices", device = first).read().getValue("passkeyIds")
            assertEquals(1, original.jsonArray.size)
            for (inTelegram in listOf(true, false)) {
                val editor = if (inTelegram) telegram() else byKey()
                val other = byKey()
                val start = begin("SESSION", d = editor)
                assertEquals(first.user, finish(start, d = editor).read().value("userId").toLong())
                assertEquals(401, post("web/session", device = other).status.value)
                assertEquals(original, post("web/devices", device = editor).read().getValue("passkeyIds"))
                clock.second += 31
                assertEquals(first.user, login(start).device().user)
                assertEquals(first.user, byKey().user)
            }
        }

    @Test
    fun `personal duty crosses the web and Telegram boundary and cannot close the cash shift`() =
        browserFixture {
            db.connection.use { c ->
                c.write("UPDATE venue_members SET role='STAFF' WHERE venue_id=? AND user_id=8", venue)
                c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,8,'STAFF')", other)
                val table = c.insert("INSERT INTO venue_tables(venue_id,table_number) VALUES (?,5)", venue)
                c.dashboardOrder(venue, table)
                c.dashboardCall(venue, table)
                c.write(
                    "INSERT INTO venue_accounting_shifts (venue_id,status,open_slot,timezone,opened_at) " +
                        "VALUES (?,'OPEN',1,'UTC',CURRENT_TIMESTAMP)",
                    venue,
                )
            }
            val owner = telegram()
            val boss = open(owner).value("token")
            val worker = telegram(8)
            val web = open(worker).value("token")
            val launch =
                post(
                    "telegram",
                    JsonObject(
                        json("initData" to signed(8), "staffInitialProof" to opaque()) +
                            ("staffSession" to JsonPrimitive(true)),
                    ),
                ).read()
            val mini = launch.getValue("staffSession").jsonObject.value("token")
            val duty = "venue/$venue/duty"
            val dash = "venue/$venue/dashboard"
            val queue = "venue/orders/queue?venueId=$venue"

            suspend fun state(jwt: String) =
                if (jwt == mini) {
                    client.get("/api/$duty") { bearerAuth(jwt) }.read()
                } else {
                    get(duty, if (jwt == boss) owner else worker, jwt).read()
                }

            suspend fun change(
                jwt: String,
                action: String,
                version: String,
                preview: String = "",
            ) = client.post("/api/$duty") {
                if (jwt != mini) {
                    val d = if (jwt == boss) owner else worker
                    header("X-HT-Web", "1")
                    header(HttpHeaders.Origin, ORIGIN)
                    header(HttpHeaders.Cookie, d.cookie)
                    header("X-HT-Device", d.id)
                }
                bearerAuth(jwt)
                contentType(ContentType.Application.Json)
                setBody(
                    json(
                        "action" to action,
                        "mode" to "SHIFT",
                        "version" to version,
                        "previewVersion" to preview,
                    ).toString(),
                )
            }

            assertEquals("FREE", state(mini).value("mode"))
            assertEquals(200, get(queue, worker, web).status.value)
            assertEquals(403, change(mini, "MODE", state(mini).value("version")).status.value)
            val free = state(boss)
            assertEquals(409, change(boss, "MODE", free.value("version")).status.value)
            val preview = free.getValue("modePreview").jsonObject.value("version")
            assertEquals("SHIFT", change(boss, "MODE", free.value("version"), preview).read().value("mode"))
            assertEquals(403, get(duty, worker).status.value)
            assertEquals(403, get(dash, worker, web).status.value)
            assertEquals(403, get(queue, worker, web).status.value)
            assertEquals(403, get("venue/$venue/accounting", worker, web).status.value)
            assertEquals(403, get("venue/$venue/staff-calls", worker, web).status.value)
            assertEquals(200, get("venue/$other/dashboard", worker, web).status.value)
            val today = LocalDate.now(clock)
            assertEquals(200, get("venue/$venue/staff/shifts/me?from=$today&to=$today", worker).status.value)
            val off = state(web)
            assertEquals("OFF", off.value("start"))
            assertFalse("orders" in off)
            assertEquals(0, off.getValue("team").jsonArray.size)
            val v = off.value("version")
            assertEquals(v, state(mini).value("version"))
            assertEquals(403, change(mini, "START", v).status.value)
            val slot = db.connection.use { it.dutyFixture(venue, 8, clock.instant()) }
            val on = state(mini)
            assertEquals("true", on.value("alerts"))
            assertEquals(on.value("version"), state(web).value("version"))
            assertEquals(200, get(queue, worker, web).status.value)
            assertEquals(403, get("venue/$venue/stats", worker, web).status.value)
            val record = state(boss).getValue("records").jsonArray.single().jsonObject

            suspend fun stop() =
                client.post("/api/$duty") {
                    header("X-HT-Web", "1")
                    header(HttpHeaders.Origin, ORIGIN)
                    header(HttpHeaders.Cookie, owner.cookie)
                    header("X-HT-Device", owner.id)
                    bearerAuth(boss)
                    contentType(ContentType.Application.Json)
                    setBody(
                        """{"action":"STOP","shiftId":$slot,"version":"${record.value(
                            "version",
                        )}","reason":"Ушёл раньше"}""",
                    )
                }
            val concurrent = coroutineScope { List(2) { async { stop().status.value } }.awaitAll() }
            assertEquals(listOf(200, 409), concurrent.sorted())
            assertEquals("false", state(mini).value("canWork"))
            assertEquals(403, get(dash, worker, web).status.value)
            assertEquals(403, change(web, "EXTEND", on.value("version")).status.value)
            val blocked =
                client.post("/api/venue/$venue/accounting/commands") {
                    bearerAuth(mini)
                    contentType(ContentType.Application.Json)
                    setBody("{}")
                }
            assertEquals(403, blocked.status.value)
            assertEquals(403, client.get("/api/$dash") { bearerAuth(mini) }.status.value)
            val again = state(web)
            assertEquals("false", state(mini).value("active"))
            assertEquals(200, post("web/logout", device = worker).status.value)
            assertEquals(401, get(dash, worker, web).status.value)
            assertEquals(again.value("version"), state(mini).value("version"))
            db.connection.use { c ->
                for ((table, status) in listOf(
                    "orders" to "ACTIVE",
                    "staff_calls" to "NEW",
                    "venue_accounting_shifts" to "OPEN",
                )) {
                    assertEquals(
                        1,
                        c.rows("SELECT count(*) FROM $table WHERE venue_id=? AND status=?", venue, status) {
                            it.getInt(1)
                        }.single(),
                    )
                }
                c.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=8", venue)
            }
            assertTrue(client.get("/api/$dash") { bearerAuth(mini) }.status.value in 401..403)
            db.connection.use { c ->
                c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,8,'STAFF')", venue)
            }
            assertFalse(db.connection.use { DutyAccess.read(it, 8, venue, clock.instant()).canRead })
        }

    @Test
    fun `manager personal stats and work reads follow the owner policy across active devices`() =
        browserFixture {
            val manager = telegram(8)
            val token = open(manager).value("token")
            val duty = PersonalDuties(db, AuditLogRepository(db), clock)

            suspend fun policy(value: String) {
                val v = duty.details(8, venue).value("version")
                duty.details(7, venue, DutyCommand("POLICY", v, userId = 8, policy = value))
            }
            val owner = duty.details(7, venue)
            val preview = owner.getValue("modePreview").jsonObject.value("version")
            duty.details(
                7,
                venue,
                DutyCommand("MODE", owner.value("version"), mode = "SHIFT", previewVersion = preview),
            )
            val stats = "venue/$venue/stats"
            val dash = "venue/$venue/dashboard"
            assertEquals(403, get(stats, manager).status.value)
            assertEquals(403, get(dash, manager, token).status.value)
            policy("VIEW")
            assertEquals(200, get(stats, manager).status.value)
            val view = get(dash, manager, token).read()
            assertEquals("false", view.getValue("duty").jsonObject.value("alerts"))
            assertEquals("false", view.getValue("duty").jsonObject.value("canWork"))
            assertEquals(200, get("venue/orders/queue?venueId=$venue", manager, token).status.value)
            assertEquals(403, get("venue/tables/qr-package?venueId=$venue", manager, token).status.value)
            for (route in listOf(
                "orders/1/status?venueId=$venue",
                "$venue/staff/shifts",
                "$venue/staff-calls/1/ack",
                "$venue/hall/commands",
            )) {
                val result =
                    client.post("/api/venue/$route") {
                        header(HttpHeaders.Cookie, manager.cookie)
                        header("X-HT-Device", manager.id)
                        header("X-HT-Web", "1")
                        header(HttpHeaders.Origin, ORIGIN)
                        bearerAuth(token)
                        contentType(ContentType.Application.Json)
                        setBody("{}")
                    }
                assertEquals(403, result.status.value, route)
            }
            policy("ALWAYS")
            val access = get("venue/$venue/duty", manager, token).read()
            assertEquals("true", access.value("canWork"))
            assertEquals("false", access.value("active"))
            assertEquals("false", access.value("alerts"))
            policy("SHIFT")
            assertEquals(403, get(dash, manager, token).status.value)
            val stale =
                client.post("/api/venue/$venue/duty") {
                    header(HttpHeaders.Cookie, manager.cookie)
                    header("X-HT-Device", manager.id)
                    header("X-HT-Web", "1")
                    header(HttpHeaders.Origin, ORIGIN)
                    bearerAuth(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"action":"APPROVE","userId":9,"version":"old"}""")
                }
            assertEquals(403, stale.status.value)
            assertTrue(stale.bodyAsText().contains("DUTY_REQUIRED"))
            assertEquals(200, get("venue/$venue/duty", manager, token).status.value)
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
    fun `synced passkey survives repeated sign in and trusted discovery without granting a new work session`() =
        browserFixture {
            val link = Link(this)
            link.pair()
            val (issued, key) = link.registration()
            link.send("finish", payload = link.body(issued, key)).read()

            suspend fun signIn(
                trusted: Boolean,
                confirm: Device? = null,
            ): Device {
                val mode = JsonObject(mapOf("confirm" to JsonPrimitive(confirm != null)))
                val start = post("web/passkey/start", mode, confirm).read()
                val assertion = key.assertion(start.getValue("publicKey").jsonObject.value("challenge"), count = 0)
                val body =
                    JsonObject(
                        mode + json("challenge" to start.value("challenge")) +
                            ("trusted" to JsonPrimitive(trusted)) +
                            ("credential" to Json.parseToJsonElement(assertion)),
                    )
                val result = post("web/passkey/finish", body, confirm)
                val device = result.device()
                assertEquals(7L, device.user)
                val expectedTrust = confirm?.data?.value("trusted")?.toBoolean() ?: trusted
                val cookie = assertNotNull(result.headers[HttpHeaders.SetCookie])
                assertEquals(expectedTrust, cookie.contains("Max-Age=7776000"))
                if (!expectedTrust) assertFalse(cookie.contains("Max-Age"))
                assertEquals(expectedTrust.toString(), device.data.value("trusted"))
                assertEquals(409, post("web/passkey/finish", body, confirm).status.value)
                return device
            }

            val shared = signIn(false)
            assertEquals(clock.second + 86400, shared.data.value("expiresAt").toLong())
            val personal = signIn(true)
            val first = open(personal)
            assertEquals(409, post("web/work", json("initialProof" to opaque()), personal).status.value)
            clock.second += 301
            assertEquals(200, get("venue/$venue/dashboard", personal, first.value("token")).status.value)
            clock.second += 86400
            assertEquals(401, post("web/session", device = shared, headerId = null).status.value)
            val resumed = post("web/session", device = personal, headerId = null).device()
            assertEquals(personal.id, resumed.id)
            assertEquals(clock.second + TRUST_SECONDS, resumed.data.value("expiresAt").toLong())
            assertEquals(403, post("web/work", json("initialProof" to opaque()), resumed).status.value)
            assertEquals(401, rotate(first, resumed).status.value)
            val fresh = signIn(false, resumed)
            assertEquals(personal.id, fresh.id)
            assertEquals(401, post("web/session", device = resumed).status.value)
            val second = open(fresh)
            val phone = signIn(false)
            assertEquals(200, post("web/devices/revoke", json("deviceId" to fresh.id), phone).status.value)
            assertEquals(401, post("web/session", device = fresh, headerId = null).status.value)
            assertEquals(401, rotate(second, fresh).status.value)
            assertEquals(200, post("web/logout", device = phone).status.value)
            assertEquals(401, post("web/session", device = phone).status.value)
            assertEquals(7L, signIn(true).user)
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
