package com.hookah.platform.backend.billing

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestEnv
import com.hookah.platform.backend.venue.links.venuePayload
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.engine.EngineConnectorBuilder
import io.ktor.server.engine.applicationEnvironment
import io.ktor.server.engine.embeddedServer
import io.ktor.server.netty.Netty
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.sql.Timestamp
import java.time.Instant
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import java.net.http.HttpClient as LoopbackHttp

class VenueAvailabilityUxPostgresTest {
    private val sent = ConcurrentLinkedQueue<Pair<Long, String>>()
    private val unexpectedTelegramRequests = ConcurrentLinkedQueue<String>()
    private val messageIds = AtomicLong(7000)

    @Test
    fun `V148 browser bot and API distinguish publication guest access and billing by role`() =
        runBlocking {
            assumeTrue(System.getenv("RUN_BILLING_AVAILABILITY_BROWSER") == "1", "Requires built Mini App and Chromium")
            val miniapp =
                generateSequence(Path.of("").toAbsolutePath()) { it.parent }
                    .map { it.resolve("miniapp") }.first { Files.exists(it.resolve("package.json")) }
            check(Files.exists(miniapp.resolve("dist/index.html"))) { "Build Mini App first" }
            val database = PostgresTestEnv.createDatabase()
            PostgresTestEnv.createDataSource(database).use { dataSource ->
                assertEquals(
                    "148",
                    dataSource.scalar(
                        "SELECT version FROM flyway_schema_history WHERE success ORDER BY installed_rank DESC LIMIT 1",
                    ),
                )
                seed(dataSource)
                val before = dataSource.fingerprint()
                val config =
                    PostgresTestEnv.buildConfig(database).apply {
                        put("miniapp.staticDir", miniapp.resolve("dist").toString())
                        put("platform.ownerUserId", PLATFORM.toString())
                        put("telegram.platformOwnerId", PLATFORM.toString())
                        put("telegram.enabled", "true")
                        put("telegram.token", BOT_TOKEN)
                        put("telegram.mode", "webhook")
                        put("telegram.webhookSecretToken", WEBHOOK_SECRET)
                        put("telegram.staffChatLinkSecretPepper", "billing-access-fixture")
                        put("telegram.trafficPolicy", "PRODUCT")
                        put("telegram.outbox.pollIntervalMillis", "100")
                        put("telegram.outbox.perChatMinIntervalMillis", "0")
                        put("billing.provider", "fake")
                        put("billing.subscription.intervalSeconds", "0")
                        put("billing.subscription.timeZone", "Europe/Moscow")
                    }
                val server =
                    embeddedServer(
                        Netty,
                        environment = applicationEnvironment { this.config = config },
                        configure = {
                            connectors =
                                mutableListOf(
                                    EngineConnectorBuilder().apply {
                                        host = "127.0.0.1"
                                        port = 0
                                    },
                                )
                            connectionGroupSize = 1
                            workerGroupSize = 2
                            callGroupSize = 2
                        },
                        module = {
                            moduleWithOverrides(
                                ModuleOverrides(
                                    telegramHttpClientFactory = ::syntheticTelegram,
                                    telegramCommandMenuConfigurator = {},
                                    tableSessionCleanupEnabled = false,
                                ),
                            )
                        },
                    ).start(false)
                try {
                    val port = server.engine.resolvedConnectors().single().port
                    val http = Loopback(port, SessionTokenService(SessionTokenConfig.from(config, "test")))
                    http.request(200, "/health")
                    verifyAvailabilityMatrix(http)
                    verifyBoundary(http)
                    verifyBot(http)
                    runBrowser(miniapp, port)
                    assertEquals(before, dataSource.fingerprint())
                    assertTrue(unexpectedTelegramRequests.isEmpty(), unexpectedTelegramRequests.joinToString())
                } finally {
                    server.stop(100, 1000)
                }
            }
        }

    private fun verifyAvailabilityMatrix(http: Loopback) {
        for (fixture in fixtures) {
            val venue = fixture.id
            val dashboard = http.json("/api/venue/$venue/dashboard?monitoringVersion=3", OWNER)
            val ownerBilling = http.json("/api/venue/$venue/subscription", OWNER)
            val platformBilling = http.json("/api/platform/venues/$venue/billing", PLATFORM)
            for (response in listOf(dashboard, ownerBilling, platformBilling)) {
                assertEquals(
                    fixture.publication,
                    response.getValue("venueStatus").jsonPrimitive.content,
                    "venue=$venue",
                )
                if (fixture.subscription == null) {
                    assertNull(response["guestAvailability"]?.takeUnless { it == JsonNull })
                    continue
                }
                val access = response.getValue("guestAvailability").jsonObject
                assertEquals(fixture.reason == null, access.getValue("available").jsonPrimitive.boolean, "venue=$venue")
                assertEquals(fixture.reason, access["reason"]?.jsonPrimitive?.contentOrNull, "venue=$venue")
            }
            val guestStatus =
                when (fixture.reason) {
                    "VENUE_NOT_AVAILABLE" -> 404
                    "SUBSCRIPTION_BLOCKED" -> 423
                    else -> 200
                }
            val read = http.request(guestStatus, "/api/guest/order/active?tableToken=billing-access-$venue", GUEST)
            assertFalse(
                read.contains("suspended_by_platform", ignoreCase = true),
                "Guest subscription leak venue=$venue",
            )
            assertFalse(read.contains("\"subscriptionStatus\""), "Guest subscription leak venue=$venue")
            assertFalse(read.contains("SUBSCRIPTION_BLOCKED"), "Guest restriction reason leak venue=$venue")
        }
    }

    private fun verifyBoundary(http: Loopback) {
        http.request(200, "/api/guest/venue-entry/${venuePayload(105)}", GUEST)
        for ((actor, reason) in listOf(OWNER to "SUBSCRIPTION", MANAGER to "GUEST_ACCESS_RESTRICTED")) {
            val link = http.json("/api/venue/104/public-link", actor)
            assertFalse(link["guestAvailable"]?.jsonPrimitive?.boolean ?: false)
            assertEquals(reason, link.getValue("guestUnavailableReason").jsonPrimitive.content)
        }
        http.request(403, "/api/venue/104/public-link", STAFF)
        for (actor in listOf(MANAGER, STAFF)) {
            val dashboard = http.json("/api/venue/104/dashboard?monitoringVersion=3", actor)
            val access = dashboard.getValue("guestAvailability").jsonObject
            assertFalse(access.getValue("available").jsonPrimitive.boolean)
            assertEquals("GUEST_ACCESS_RESTRICTED", access.getValue("reason").jsonPrimitive.content)
            assertEquals(null, dashboard["subscriptionStatus"]?.jsonPrimitive?.contentOrNull)
            assertFalse(dashboard.toString().contains("SUBSCRIPTION_BLOCKED"))
        }
        for (actor in listOf(GUEST, MANAGER, STAFF, PLATFORM, FOREIGN_OWNER)) {
            http.request(403, "/api/venue/104/subscription", actor)
            http.request(403, "/api/venue/104/subscription/checkout", actor, "POST", "{}")
        }
        for (actor in listOf(OWNER, GUEST, MANAGER, STAFF, FOREIGN_OWNER)) {
            http.request(403, "/api/platform/venues/104/billing", actor)
            http.request(403, "/api/platform/venues/104/billing/checkout", actor, "POST", "{}")
            http.request(403, "/api/platform/venues/104/billing/resume-subscription", actor, "POST", "{}")
            http.request(403, "/api/platform/invoices/1/mark-paid", actor, "POST", "{}")
        }
        http.request(403, "/api/venue/104/dashboard?monitoringVersion=3", FOREIGN_OWNER)
        for (venue in listOf(104, 105)) {
            val passive = http.json("/api/guest/table/resolve?tableToken=billing-access-$venue", GUEST)
            assertFalse(passive.getValue("available").jsonPrimitive.boolean)
            assertFalse(passive.containsKey("subscriptionStatus"))
            assertEquals("SERVICE_SUSPENDED", passive.getValue("unavailableReason").jsonPrimitive.content)
        }
        val quietGuest = http.request(404, "/api/guest/venue/104", GUEST)
        assertFalse(quietGuest.contains("subscriptionStatus"))
        http.request(
            423,
            "/api/guest/booking/create",
            GUEST,
            "POST",
            """{"venueId":104,"scheduledAt":"2038-01-10T18:30:00Z","partySize":2}""",
        )
    }

    private suspend fun verifyBot(http: Loopback) {
        http.botCallback(1, OWNER, "owner_venue_hub:104")
        val owner = awaitMessage(OWNER, "Доступность для гостей")
        assertContainsUnavailable(owner)
        assertTrue(owner.contains("Подписка заблокирована платформой"))
        http.botCallback(2, MANAGER, "venue_select:104")
        http.botCallback(3, STAFF, "venue_select:104")
        for (actor in listOf(MANAGER, STAFF)) {
            val member = awaitMessage(actor, "Доступность для гостей")
            assertContainsUnavailable(member)
            assertTrue(member.contains("Обратитесь к владельцу"))
            assertFalse(member.contains("подписк", ignoreCase = true))
            assertFalse(member.contains("оплачено", ignoreCase = true))
        }
        http.botCallback(4, PLATFORM, "platform_venue_subscription:104")
        val platform = awaitMessage(PLATFORM, "Доступность для гостей")
        assertContainsUnavailable(platform)
        assertTrue(platform.contains("Подписка заблокирована платформой"))
        assertTrue(platform.contains("Начало платного периода: 01.09.2026"), platform)
        assertTrue(platform.contains("просрочен, до 10.09.2026"), platform)
        http.start(5, GUEST, "billing-access-104")
        val guest = awaitMessage(GUEST, "недоступ")
        assertFalse(guest.contains("подписк", ignoreCase = true))
        assertFalse(guest.contains("счёт", ignoreCase = true))
        http.botCallback(6, OWNER, "owner_venue_hub:105")
        val unconfirmed = awaitMessage(OWNER, "Доступность для гостей: Не подтверждена")
        assertTrue(unconfirmed.contains("Публикация: Опубликовано"))
    }

    private fun assertContainsUnavailable(text: String) {
        assertTrue(text.contains("Публикация: Опубликовано"), text)
        assertTrue(text.contains("Доступность для гостей: Недоступно"), text)
    }

    private suspend fun awaitMessage(
        actor: Long,
        text: String,
    ): String {
        val message =
            withTimeoutOrNull(10_000) {
                var match = sent.firstOrNull { it.first == actor && it.second.contains(text, ignoreCase = true) }
                while (match == null) {
                    delay(25)
                    match = sent.firstOrNull { it.first == actor && it.second.contains(text, ignoreCase = true) }
                }
                match.second
            }
        return checkNotNull(message) {
            "Missing synthetic Telegram response for $actor and $text: ${sent.filter { it.first == actor }}"
        }
    }

    private fun syntheticTelegram(json: Json): HttpClient =
        HttpClient(
            MockEngine { request ->
                try {
                    check(request.url.host == "api.telegram.org")
                    check(request.url.protocol.name == "https" && request.url.port == 443)
                    check(request.method == HttpMethod.Post && request.url.parameters.isEmpty())
                    val method = request.url.encodedPath.removePrefix("/bot$BOT_TOKEN/")
                    check(method in setOf("answerCallbackQuery", "sendMessage", "editMessageText"))
                    val body = json.parseToJsonElement((request.body as TextContent).text).jsonObject
                    val result =
                        if (method == "answerCallbackQuery") {
                            val callbackId = body.getValue("callback_query_id").jsonPrimitive.content
                            check(callbackId.startsWith("billing-access-"))
                            "true"
                        } else {
                            val chat = body.getValue("chat_id").jsonPrimitive.long
                            check(chat in setOf(OWNER, GUEST, MANAGER, STAFF, PLATFORM))
                            sent.add(chat to body.getValue("text").jsonPrimitive.content)
                            """{"message_id":${messageIds.incrementAndGet()}}"""
                        }
                    respond(
                        """{"ok":true,"result":$result}""",
                        headers = headersOf(HttpHeaders.ContentType, "application/json"),
                    )
                } catch (error: Exception) {
                    unexpectedTelegramRequests.add(request.url.encodedPath)
                    throw error
                }
            },
        ) {
            install(ContentNegotiation) { json(json) }
        }

    private fun seed(dataSource: DataSource) {
        dataSource.connection.use { connection ->
            connection.createStatement().use { sql ->
                sql.executeUpdate(
                    "INSERT INTO users(telegram_user_id, telegram_subject) " +
                        "VALUES ($OWNER,$OWNER),($GUEST,$GUEST),($MANAGER,$MANAGER),($STAFF,$STAFF)," +
                        "($PLATFORM,$PLATFORM),($FOREIGN_OWNER,$FOREIGN_OWNER)",
                )
                for (fixture in fixtures) {
                    val venue = fixture.id
                    val status = fixture.publication
                    sql.executeUpdate(
                        "INSERT INTO venues(id,name,city,address,status) OVERRIDING SYSTEM VALUE " +
                            "VALUES ($venue,'Fixture $venue','City','Fixture address','$status')",
                    )
                    sql.executeUpdate("INSERT INTO venue_members(venue_id,user_id,role) VALUES ($venue,$OWNER,'OWNER')")
                    if (fixture.subscription != null) {
                        sql.executeUpdate(
                            "INSERT INTO venue_subscriptions(venue_id,status,trial_end) " +
                                "VALUES ($venue,'${fixture.subscription}',NOW()+INTERVAL '30 days')",
                        )
                    }
                    sql.executeUpdate(
                        "INSERT INTO venue_tables(id,venue_id,table_number) " +
                            "OVERRIDING SYSTEM VALUE VALUES ($venue,$venue,1)",
                    )
                    sql.executeUpdate(
                        "INSERT INTO table_tokens(token,table_id) VALUES ('billing-access-$venue',$venue)",
                    )
                }
                sql.executeUpdate(
                    """
                    INSERT INTO venue_members(venue_id,user_id,role) VALUES
                        (104,$MANAGER,'MANAGER'),(104,$STAFF,'STAFF'),(107,$FOREIGN_OWNER,'OWNER');
                    INSERT INTO venue_subscription_settings(venue_id,paid_start_date,base_price_minor,updated_by_user_id)
                        VALUES (104,'2026-09-01',2500,$PLATFORM),(108,'2026-09-01',2500,$PLATFORM);
                    UPDATE venue_subscriptions SET paid_start = '2026-09-05' WHERE venue_id = 104;
                    """.trimIndent(),
                )
            }
            val invoiceSql =
                """
                INSERT INTO billing_invoices(venue_id,period_start,period_end,due_at,amount_minor,currency,
                    description,provider,status,created_at) VALUES
                    (104,'2026-09-01','2026-09-30',?,2500,'RUB','Synthetic debt','fake','PAST_DUE','2026-09-01')
                """.trimIndent()
            connection.prepareStatement(invoiceSql).use { statement ->
                // Match the production repository's binding for the timestamp without time zone.
                statement.setTimestamp(1, Timestamp.from(Instant.parse("2026-09-09T21:00:00Z")))
                statement.executeUpdate()
            }
        }
    }

    private fun DataSource.scalar(sql: String): String =
        connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(sql).use {
                    check(it.next())
                    it.getString(1)
                }
            }
        }

    private fun DataSource.fingerprint(): Map<String, String> =
        listOf(
            "venues", "venue_subscriptions", "billing_invoices", "billing_payments", "billing_adjustments",
            "orders", "bookings", "table_sessions", "audit_log",
        ).associateWith { table ->
            scalar(
                "SELECT md5(COALESCE(string_agg(row_to_json(t)::text, ',' ORDER BY row_to_json(t)::text), '')) " +
                    "FROM $table t",
            )
        }

    private fun runBrowser(
        miniapp: Path,
        port: Int,
    ) {
        val process =
            ProcessBuilder("node", "e2e/fixtures/billing-availability-loopback.cjs", port.toString())
                .directory(miniapp.toFile()).inheritIO().start()
        try {
            assertTrue(process.waitFor(60, TimeUnit.SECONDS), "Chromium availability fixture timed out")
            assertEquals(0, process.exitValue(), "Chromium did not confirm the real role views")
        } finally {
            if (process.isAlive) process.destroyForcibly()
        }
    }

    private class Loopback(
        private val port: Int,
        private val sessions: SessionTokenService,
    ) {
        private val client = LoopbackHttp.newHttpClient()

        fun request(
            status: Int,
            path: String,
            actor: Long? = null,
            method: String = "GET",
            body: String? = null,
        ): String {
            val request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:$port$path"))
            if (actor != null) request.header("Authorization", "Bearer ${sessions.issueToken(actor).token}")
            if (body != null) request.header("Content-Type", "application/json")
            if (path == "/telegram/webhook") request.header("X-Telegram-Bot-Api-Secret-Token", WEBHOOK_SECRET)
            val publisher = body?.let(HttpRequest.BodyPublishers::ofString) ?: HttpRequest.BodyPublishers.noBody()
            request.method(method, publisher)
            val response = client.send(request.build(), HttpResponse.BodyHandlers.ofString())
            assertEquals(status, response.statusCode(), "$method $path actor=$actor: ${response.body()}")
            return response.body()
        }

        fun json(
            path: String,
            actor: Long,
        ): JsonObject = Json.parseToJsonElement(request(200, path, actor)).jsonObject

        fun botCallback(
            update: Int,
            actor: Long,
            data: String,
        ) {
            request(
                200,
                "/telegram/webhook",
                method = "POST",
                body =
                    """
                    {"update_id":$update,"callback_query":{"id":"billing-access-$update","chat_instance":"fixture",
                    "from":{"id":$actor},
                    "message":{"message_id":7001,"chat":{"id":$actor,"type":"private"}},"data":"$data"}}
                    """.trimIndent(),
            )
        }

        fun start(
            update: Int,
            actor: Long,
            token: String,
        ) {
            request(
                200,
                "/telegram/webhook",
                method = "POST",
                body =
                    """
                    {"update_id":$update,"message":{"message_id":$update,"chat":{"id":$actor,"type":"private"},
                    "from":{"id":$actor},"text":"/start $token"}}
                    """.trimIndent(),
            )
        }
    }

    private data class Fixture(
        val id: Int,
        val publication: String,
        val subscription: String?,
        val reason: String? = null,
    )

    private companion object {
        const val OWNER = 8101L
        const val GUEST = 8102L
        const val MANAGER = 8103L
        const val STAFF = 8104L
        const val PLATFORM = 8105L
        const val FOREIGN_OWNER = 8106L
        const val BOT_TOKEN = "123456:billing-access-fixture"
        const val WEBHOOK_SECRET = "billing-access-fixture"

        val fixtures =
            listOf(
                Fixture(101, "PUBLISHED", "ACTIVE"),
                Fixture(102, "PUBLISHED", "TRIAL"),
                Fixture(103, "PUBLISHED", "PAST_DUE"),
                Fixture(104, "PUBLISHED", "SUSPENDED_BY_PLATFORM", "SUBSCRIPTION_BLOCKED"),
                Fixture(105, "PUBLISHED", null, "SUBSCRIPTION_BLOCKED"),
                Fixture(106, "DRAFT", "ACTIVE", "VENUE_NOT_AVAILABLE"),
                Fixture(107, "HIDDEN", "ACTIVE", "VENUE_NOT_AVAILABLE"),
                Fixture(108, "HIDDEN", "SUSPENDED_BY_PLATFORM", "VENUE_NOT_AVAILABLE"),
            )
    }
}
