package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestDatabase
import com.hookah.platform.backend.test.PostgresTestEnv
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
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import java.net.http.HttpClient as LoopbackHttp

class VenueNotificationParityPostgresTest {
    private val sent = ConcurrentLinkedQueue<Pair<String, JsonObject>>()
    private val unexpected = ConcurrentLinkedQueue<String>()
    private val telegramMessageId = AtomicLong(7000)

    @Test
    fun `V148 browser bot and outbox share effective venue notification preferences`() =
        runBlocking {
            assumeTrue(System.getenv("RUN_VENUE_NOTIFICATION_BROWSER") == "1", "Requires a built Mini App and Chromium")
            val miniapp =
                generateSequence(Path.of("").toAbsolutePath()) { it.parent }
                    .map { it.resolve("miniapp") }.first { Files.exists(it.resolve("package.json")) }
            check(Files.exists(miniapp.resolve("dist/index.html"))) { "Build the Mini App first" }
            val db = database()
            PostgresTestEnv.createDataSource(db, migrate = false).use { dataSource ->
                fun flyway() = Flyway.configure().dataSource(dataSource).locations("classpath:db/migration/postgresql")
                flyway().target("148").load().migrate()
                val config =
                    PostgresTestEnv.buildConfig(db).apply {
                        put("miniapp.staticDir", miniapp.resolve("dist").toString())
                        put("telegram.enabled", "true")
                        put("telegram.token", BOT_TOKEN)
                        put("telegram.mode", "webhook")
                        put("telegram.webhookSecretToken", WEBHOOK_SECRET)
                        put("telegram.staffChatLinkSecretPepper", "notification-fixture-pepper")
                        put("telegram.trafficPolicy", "PRODUCT")
                        put("telegram.outbox.pollIntervalMillis", "50")
                        put("telegram.outbox.perChatMinIntervalMillis", "0")
                        put("billing.subscription.intervalSeconds", "0")
                    }
                assertEquals(
                    "148",
                    dataSource.scalar(
                        "SELECT version FROM flyway_schema_history WHERE success ORDER BY installed_rank DESC LIMIT 1",
                    ),
                )
                // Keep the historical checkpoint, then install current identity and duty contracts.
                flyway().load().migrate()
                assertEquals(
                    "163",
                    dataSource.scalar(
                        "SELECT version FROM flyway_schema_history WHERE success AND script='V163__personal_duty.sql'",
                    ),
                )
                seed(dataSource)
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
                    http.expectStatus(200, "/health")
                    val duty = "/api/venue/101/duty"
                    val before = Json.parseToJsonElement(http.expectStatus(200, duty)).jsonObject
                    val revision = before.getValue("telegramVersion").jsonPrimitive.content
                    assertEquals("false", before.getValue("telegramEnabled").jsonPrimitive.content)
                    val enable = """{"action":"NOTIFY","version":"$revision","enabled":true}"""
                    val after = Json.parseToJsonElement(http.expectStatus(200, duty, OWNER, "POST", enable)).jsonObject
                    assertEquals("true", after.getValue("telegramEnabled").jsonPrimitive.content)
                    assertEquals(before.getValue("version"), after.getValue("version"))
                    http.expectStatus(409, duty, OWNER, "POST", enable)
                    val next = after.getValue("telegramVersion").jsonPrimitive.content
                    val disable = """{"action":"NOTIFY","version":"$next","enabled":false}"""
                    val off = Json.parseToJsonElement(http.expectStatus(200, duty, OWNER, "POST", disable)).jsonObject
                    assertEquals("false", off.getValue("telegramEnabled").jsonPrimitive.content)
                    runBrowser(miniapp, port, "save")
                    assertEquals("false,true,false", dataSource.settings())
                    assertEquals("0", dataSource.scalar("SELECT COUNT(*) FROM venue_settings WHERE venue_id=102"))
                    for (actor in listOf(8103L, 8104L, 8105L)) {
                        http.expectStatus(403, "$SETTINGS?venueId=102", actor = actor)
                        http.expectStatus(403, "$SETTINGS/orders", actor, "PUT", """{"enabled":true}""")
                    }
                    val disabledBatch = http.checkout("turned-off")
                    val orderId = disabledBatch.id("orderId")
                    val batchId = disabledBatch.id("batchId")
                    await {
                        dataSource.scalar(
                            "SELECT status FROM telegram_outbox WHERE dedupe_key='guest-checkout-staff:$batchId'",
                        ) == "SENT"
                    }
                    assertEquals(emptyList(), dataSource.staffMethods())
                    assertTrue(http.containsItem("/api/venue/orders/queue?venueId=101", "orderId", orderId))
                    val coalCall = http.staffCall("COALS").id("staffCallId")
                    assertTrue(http.containsItem("/api/venue/101/staff-calls", "id", coalCall))

                    val bill = http.bill(orderId)
                    assertEquals(bill.id("staffCallId"), http.bill(orderId).id("staffCallId"))
                    await { dataSource.staffMethods() == listOf("sendMessage", "sendMessage") }
                    assertEquals(null, dataSource.liveMessageId(orderId))
                    assertTrue(http.containsItem("/api/venue/101/staff-calls", "id", bill.id("staffCallId")))
                    http.closeStaffCall(bill.id("staffCallId"))
                    val booking = http.createBooking(1)
                    assertTrue(http.containsItem("/api/venue/bookings?venueId=101", "bookingId", booking))
                    http.cancelBooking(booking)
                    assertEquals("CANCELED", dataSource.scalar("SELECT status FROM bookings WHERE id=$booking"))
                    assertEquals(listOf("sendMessage", "sendMessage", "sendMessage"), dataSource.staffMethods())

                    http.bot(1, "venue_settings_notifications:101")
                    val offOrders =
                        awaitButton("Заказы и дозаказы", "venue_settings_toggle_orders:101:true")
                    val onCalls =
                        awaitButton(
                            "Вызовы персонала и запросы счёта",
                            "venue_settings_toggle_staff_calls:101:false",
                        )
                    http.bot(2, offOrders)
                    http.bot(3, onCalls)
                    http.bot(3, onCalls)
                    await { dataSource.settings() == "true,false,false" }
                    runBrowser(miniapp, port, "verify-bot")

                    val enabledBatch = http.checkout("first-visible")
                    val ask = http.staffCall("OTHER")
                    assertTrue(http.containsItem("/api/venue/101/staff-calls", "id", ask.id("staffCallId")))
                    val mutedBill = http.bill(orderId)
                    assertTrue(http.containsItem("/api/venue/101/staff-calls", "id", mutedBill.id("staffCallId")))
                    http.closeStaffCall(mutedBill.id("staffCallId"))
                    await { dataSource.liveMessageId(orderId) != null }
                    assertEquals(orderId, enabledBatch.id("orderId"))
                    val canonical = assertNotNull(dataSource.liveMessageId(orderId))
                    assertEquals(List(4) { "sendMessage" }, dataSource.staffMethods())
                    val addOn = http.checkout("one-add-on")
                    assertEquals(addOn.id("batchId"), http.checkout("one-add-on").id("batchId"))
                    await { dataSource.staffMethods().size == 6 }
                    assertEquals(
                        listOf("editMessageText", "sendMessage"),
                        dataSource.staffMethods().takeLast(2).sorted(),
                    )
                    await {
                        sent.any { (method, body) ->
                            method == "editMessageText" && body.id("message_id") == canonical.toLong()
                        }
                    }
                    await {
                        sent.any { (method, body) ->
                            val text = body.getValue("text").jsonPrimitive.content
                            method == "sendMessage" && body.id("chat_id") == STAFF_CHAT &&
                                text.contains("Дозаказ · новые позиции")
                        }
                    }
                    assertEquals(canonical, dataSource.liveMessageId(orderId))
                    assertEquals(
                        "3",
                        dataSource.scalar("SELECT COUNT(*) FROM order_batches WHERE order_id=$orderId"),
                    )

                    http.bot(4, "venue_settings_toggle_orders:101:false")
                    http.bot(5, "venue_settings_toggle_staff_calls:101:true")
                    await { dataSource.settings() == "false,true,false" }
                    val standaloneBill = http.bill(orderId)
                    assertEquals(standaloneBill.id("staffCallId"), http.bill(orderId).id("staffCallId"))
                    await { dataSource.staffMethods().size == 7 }
                    assertEquals("sendMessage", dataSource.staffMethods().last())
                    assertEquals(canonical, dataSource.liveMessageId(orderId))
                    http.closeStaffCall(standaloneBill.id("staffCallId"))

                    http.bot(6, "venue_settings_toggle_orders:101:true")
                    await { dataSource.settings() == "true,true,false" }
                    http.bill(orderId)
                    await { dataSource.staffMethods().size == 8 }
                    assertEquals("editMessageText", dataSource.staffMethods().last())

                    http.bot(7, "venue_settings_toggle_cancellations:101:true")
                    await { dataSource.settings() == "true,true,true" }
                    http.cancelBooking(http.createBooking(2))
                    await {
                        dataSource.scalar(
                            "SELECT COUNT(*) FROM telegram_outbox WHERE chat_id=$STAFF_CHAT AND status='SENT' " +
                                "AND method IN ('sendMessage','editMessageText')",
                        ) == "10"
                    }
                    assertEquals(10, sent.count { (_, body) -> body["chat_id"]?.jsonPrimitive?.long == STAFF_CHAT })
                    assertEquals("0", dataSource.scalar("SELECT COUNT(*) FROM telegram_outbox WHERE status='FAILED'"))
                    assertTrue(unexpected.isEmpty(), unexpected.joinToString())
                } finally {
                    server.stop(100, 1000)
                }
            }
        }

    private fun database(): PostgresTestDatabase {
        val suppliedPort = System.getenv("VENUE_NOTIFICATION_POSTGRES_PORT") ?: return PostgresTestEnv.createDatabase()
        val port = checkNotNull(suppliedPort.toIntOrNull())
        require(port in 1024..65535)
        val jdbcUrl = "jdbc:postgresql://127.0.0.1:$port/hookah_notify_acceptance"
        val schema = "test_${UUID.randomUUID().toString().replace("-", "")}"
        val user = "hookah_notify"
        DriverManager.getConnection(jdbcUrl, user, "").use { connection ->
            connection.createStatement().use { sql ->
                sql.execute("CREATE SCHEMA $schema")
            }
        }
        return PostgresTestDatabase(schema, "$jdbcUrl?currentSchema=$schema", user, "")
    }

    private fun seed(ds: DataSource) {
        ds.connection.use { connection ->
            connection.createStatement().use { sql ->
                sql.executeUpdate(
                    """
                    INSERT INTO venues(id,name,city,address,status,staff_chat_id) OVERRIDING SYSTEM VALUE VALUES
                    (101,'Notification fixture','City','Fixture','PUBLISHED',$STAFF_CHAT),
                    (102,'Other fixture','City','Fixture','PUBLISHED',NULL);
                    INSERT INTO users(telegram_user_id, telegram_subject) VALUES (8101,8101),(8102,8102),(8103,8103),(8104,8104),(8105,8105);
                    INSERT INTO venue_members(venue_id,user_id,role) VALUES
                    (101,8101,'OWNER'),(102,8101,'OWNER'),(101,8103,'MANAGER'),(101,8104,'STAFF'),(102,8105,'OWNER');
                    INSERT INTO venue_subscriptions(venue_id,status) VALUES (101,'ACTIVE');
                    INSERT INTO venue_booking_hours(venue_id,weekday,opens_at,closes_at,is_closed)
                    SELECT 101, day, TIME '00:00:00', TIME '00:00:00', FALSE FROM generate_series(1,7) AS day;
                    INSERT INTO venue_tables(id,venue_id,table_number) OVERRIDING SYSTEM VALUE VALUES (201,101,4);
                    INSERT INTO table_tokens(token,table_id) VALUES ('notification-fixture',201);
                    INSERT INTO table_sessions(id,venue_id,table_id,status,started_at,last_activity_at,expires_at)
                    OVERRIDING SYSTEM VALUE VALUES (301,101,201,'ACTIVE',now(),now(),now()+interval '1 hour');
                    INSERT INTO tab(id,venue_id,table_session_id,type,owner_user_id,status)
                    OVERRIDING SYSTEM VALUE VALUES (401,101,301,'PERSONAL',8102,'ACTIVE');
                    INSERT INTO tab_member(tab_id,user_id,role) VALUES (401,8102,'OWNER');
                    INSERT INTO menu_categories(id,venue_id,name) OVERRIDING SYSTEM VALUE VALUES (501,101,'Fixture');
                    INSERT INTO menu_items(id,venue_id,category_id,name,price_minor)
                    OVERRIDING SYSTEM VALUE VALUES (601,101,501,'Fixture tea',1000);
                    """.trimIndent(),
                )
            }
        }
    }

    private fun syntheticTelegram(json: Json): HttpClient =
        HttpClient(
            MockEngine { request ->
                try {
                    check(request.url.host == "api.telegram.org")
                    check(request.url.protocol.name == "https" && request.url.port == 443)
                    check(request.method == HttpMethod.Post)
                    check(request.url.parameters.isEmpty())
                    val method = request.url.encodedPath.removePrefix("/bot$BOT_TOKEN/")
                    check(method in setOf("answerCallbackQuery", "sendMessage", "editMessageText"))
                    val body = json.parseToJsonElement((request.body as TextContent).text).jsonObject
                    val result =
                        if (method == "answerCallbackQuery") {
                            val callbackId = body.getValue("callback_query_id").jsonPrimitive.content
                            check(callbackId.startsWith("notification-fixture-"))
                            "true"
                        } else {
                            check(body.id("chat_id") in setOf(OWNER, STAFF_CHAT))
                            sent.add(method to body)
                            val id = body["message_id"]?.jsonPrimitive?.long ?: telegramMessageId.incrementAndGet()
                            """{"message_id":$id}"""
                        }
                    respond(
                        """{"ok":true,"result":$result}""",
                        headers = headersOf(HttpHeaders.ContentType, "application/json"),
                    )
                } catch (error: Exception) {
                    unexpected.add(request.url.encodedPath)
                    throw error
                }
            },
        ) {
            install(ContentNegotiation) { json(json) }
        }

    private suspend fun awaitButton(
        label: String,
        data: String,
    ): String {
        await {
            sent.any { (_, body) ->
                body["reply_markup"]?.jsonObject?.get("inline_keyboard")?.jsonArray.orEmpty()
                    .flatMap { it.jsonArray }.map { it.jsonObject }.any {
                        it["text"]?.jsonPrimitive?.content?.contains(label) == true &&
                            it["callback_data"]?.jsonPrimitive?.content == data
                    }
            }
        }
        return data
    }

    private suspend fun await(predicate: () -> Boolean) =
        withTimeout(15_000) {
            while (!predicate()) delay(30)
        }

    private fun DataSource.settings(): String? =
        scalar(
            """
            SELECT CONCAT_WS(',', notify_orders_enabled::TEXT, notify_staff_calls_enabled::TEXT,
                   notify_cancellations_enabled::TEXT)
            FROM venue_settings WHERE venue_id=101
            """.trimIndent(),
        )

    private fun DataSource.liveMessageId(orderId: Long): String? =
        scalar("SELECT message_id FROM telegram_staff_chat_order_messages WHERE order_id=$orderId")

    private fun DataSource.staffMethods(): List<String> =
        connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(
                    "SELECT method FROM telegram_outbox WHERE chat_id=$STAFF_CHAT " +
                        "AND method IN ('sendMessage','editMessageText') ORDER BY id",
                ).use {
                    buildList { while (it.next()) add(it.getString(1)) }
                }
            }
        }

    private fun DataSource.scalar(sql: String): String? =
        connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(sql).use { if (it.next()) it.getString(1) else null }
            }
        }

    private fun runBrowser(
        miniapp: Path,
        port: Int,
        phase: String,
    ) {
        val process =
            ProcessBuilder("node", "e2e/fixtures/venue-notification-loopback.cjs", port.toString(), phase)
                .directory(miniapp.toFile()).inheritIO().start()
        try {
            assertTrue(process.waitFor(45, TimeUnit.SECONDS), "Chromium loopback timed out")
            assertEquals(0, process.exitValue(), "Chromium loopback failed in $phase")
        } finally {
            if (process.isAlive) process.destroyForcibly()
        }
    }

    private class Loopback(
        private val port: Int,
        private val sessions: SessionTokenService,
    ) {
        private val client = LoopbackHttp.newHttpClient()
        private val visit = """"tableToken":"notification-fixture","tableSessionId":301,"expectedVisitGeneration":"0""""

        fun expectStatus(
            status: Int,
            path: String,
            actor: Long = OWNER,
            method: String = "GET",
            body: String? = null,
        ): String {
            val request =
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:$port$path"))
                    .header("Authorization", "Bearer ${sessions.issueToken(actor).token}")
            if (body != null) request.header("Content-Type", "application/json")
            if (path == "/telegram/webhook") request.header("X-Telegram-Bot-Api-Secret-Token", WEBHOOK_SECRET)
            val publisher = body?.let(HttpRequest.BodyPublishers::ofString) ?: HttpRequest.BodyPublishers.noBody()
            request.method(method, publisher)
            val response = client.send(request.build(), HttpResponse.BodyHandlers.ofString())
            assertEquals(status, response.statusCode(), "$method $path: ${response.body()}")
            return response.body()
        }

        private fun guest(
            path: String,
            body: String,
        ): JsonObject = Json.parseToJsonElement(expectStatus(200, "/api/guest/$path", 8102, "POST", body)).jsonObject

        fun checkout(key: String): JsonObject =
            guest(
                "order/add-batch",
                """{$visit,"tabId":401,"idempotencyKey":"$key","items":[{"itemId":601,"qty":1}]}""",
            )

        fun staffCall(reason: String): JsonObject =
            guest("staff-call", """{$visit,"reason":"$reason","comment":"Synthetic fixture"}""")

        fun bill(orderId: Long): JsonObject =
            guest("order/bill-request", """{$visit,"tabId":401,"paymentMethod":"CASH","expectedOrderId":$orderId}""")

        fun containsItem(
            path: String,
            key: String,
            value: Long,
        ): Boolean =
            Json.parseToJsonElement(expectStatus(200, path)).jsonObject.getValue("items").jsonArray.any {
                it.jsonObject.id(key) == value
            }

        fun closeStaffCall(id: Long) {
            expectStatus(200, "/api/venue/101/staff-calls/$id/ack", method = "POST")
            expectStatus(200, "/api/venue/101/staff-calls/$id/done", method = "POST")
        }

        fun createBooking(days: Long): Long {
            val scheduled = Instant.now().plus(days, ChronoUnit.DAYS).truncatedTo(ChronoUnit.MINUTES)
            val booking = guest("booking/create", """{"venueId":101,"scheduledAt":"$scheduled","partySize":2}""")
            return booking.id("bookingId")
        }

        fun cancelBooking(id: Long) {
            val booking = guest("booking/cancel?venueId=101", """{"bookingId":$id}""")
            assertEquals("canceled", booking.getValue("status").jsonPrimitive.content)
        }

        fun bot(
            updateId: Int,
            data: String,
        ) {
            expectStatus(
                200,
                "/telegram/webhook",
                OWNER,
                "POST",
                """
                {"update_id":$updateId,"callback_query":{"id":"notification-fixture-$updateId",
                "chat_instance":"fixture","from":{"id":$OWNER},
                "message":{"message_id":7001,"chat":{"id":$OWNER,"type":"private"}},"data":"$data"}}
                """.trimIndent(),
            )
        }
    }

    private companion object {
        const val BOT_TOKEN = "123456:notification-fixture"
        const val WEBHOOK_SECRET = "notification-fixture"
        const val OWNER = 8101L
        const val STAFF_CHAT = -7_100_123L
        const val SETTINGS = "/api/venue/101/notification-settings"

        fun JsonObject.id(key: String): Long = getValue(key).jsonPrimitive.long
    }
}
