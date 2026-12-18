package com.hookah.platform.backend.miniapp.venue.promotions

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
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import java.net.http.HttpClient as LoopbackHttp

class VenuePromotionOpenEndPostgresTest {
    private val telegramMessages = ConcurrentLinkedQueue<JsonObject>()
    private val updateId = AtomicInteger()
    private val messageId = AtomicInteger(7000)

    @Test
    fun `real Mini App and Telegram share open end periods and guest visibility`() =
        runBlocking {
            assumeTrue(System.getenv("RUN_VENUE_PROMOTION_BROWSER") == "1", "Requires a built Mini App and Chromium")
            val miniapp =
                generateSequence(Path.of("").toAbsolutePath()) { it.parent }
                    .map { it.resolve("miniapp") }.first { Files.exists(it.resolve("package.json")) }
            check(Files.exists(miniapp.resolve("dist/index.html"))) { "Build the Mini App first" }
            val db = database()
            PostgresTestEnv.createDataSource(db).use { dataSource ->
                seed(dataSource)
                val config =
                    PostgresTestEnv.buildConfig(db).apply {
                        put("miniapp.staticDir", miniapp.resolve("dist").toString())
                        put("telegram.enabled", "true")
                        put("telegram.token", BOT_TOKEN)
                        put("telegram.mode", "webhook")
                        put("telegram.webhookSecretToken", WEBHOOK_SECRET)
                        put("telegram.staffChatLinkSecretPepper", "promotion-fixture-pepper")
                        put("telegram.trafficPolicy", "PRODUCT")
                        put("telegram.outbox.pollIntervalMillis", "50")
                        put("telegram.outbox.perChatMinIntervalMillis", "0")
                        put("billing.subscription.intervalSeconds", "0")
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
                    http.expectStatus(200, "/health")
                    val now = LocalDateTime.now(ZoneId.of("Europe/Moscow")).withSecond(0).withNano(0)
                    val start = now.minusDays(1)
                    val end = now.plusDays(1)
                    val future = now.plusDays(2)
                    runBrowser(miniapp, port, "create", start, end, future)
                    val miniId = dataSource.promotionId("Акция из Mini App")
                    assertEquals("ACTIVE:true", dataSource.promotionState(miniId))
                    val finiteId = dataSource.promotionId("Срочная акция")
                    val finiteEnd = dataSource.scalar("SELECT ends_at::text FROM venue_promotions WHERE id=$finiteId")
                    check(finiteEnd.isNotBlank())
                    val futureId = dataSource.promotionId("Будущая бессрочная акция")
                    assertEquals("ACTIVE:true", dataSource.promotionState(futureId))
                    val precise = dataSource.promotionId("Акция с точным временем")
                    assertEquals("DRAFT:true", dataSource.promotionState(precise))
                    val exactStart =
                        dataSource.scalar(
                            "SELECT EXTRACT(EPOCH FROM starts_at)::bigint FROM venue_promotions WHERE id=$precise",
                        )
                    assertEquals(Instant.parse("2030-05-10T12:34:55Z").epochSecond.toString(), exactStart)

                    val guestOpen = http.callback("gp_o:$miniId:g", GUEST, "Акция из Mini App")
                    assertTrue(guestOpen.text().contains("без окончания"))
                    dataSource.setPromotionVenueSubscription("PAST_DUE")
                    assertTrue(http.expectStatus(200, "/api/guest/venue/101", GUEST).contains("Акция из Mini App"))
                    http.callback("gp_o:$miniId:g", GUEST, "Акция из Mini App")
                    dataSource.setPromotionVenueSubscription("SUSPENDED_BY_PLATFORM")
                    http.expectStatus(404, "/api/guest/venue/101", GUEST)
                    http.callback("gp_o:$miniId:g", GUEST, "Акция уже недоступна.")
                    assertEquals("ACTIVE:true", dataSource.promotionState(miniId))
                    dataSource.setPromotionVenueSubscription("ACTIVE")
                    assertTrue(http.expectStatus(200, "/api/guest/venue/101", GUEST).contains("Акция из Mini App"))
                    http.callback("gp_o:$miniId:g", GUEST, "Акция из Mini App")
                    http.callback("gp_o:$futureId:g", GUEST, "Акция уже недоступна.")
                    val guestFinite = http.callback("gp_o:$finiteId:g", GUEST, "Срочная акция")
                    assertFalse(guestFinite.text().contains("без окончания"))
                    val policyPath = "$PROMOTIONS/compatibility"
                    val stale = """{"mode":"EXCLUSIVE","revision":"0"}"""
                    http.expectStatus(409, policyPath, OWNER, "PUT", stale)
                    val policy = http.expectStatus(200, policyPath, MANAGER)
                    assertEquals("COMBINED", Json.parseToJsonElement(policy).jsonObject["mode"]?.jsonPrimitive?.content)
                    http.expectStatus(403, policyPath, MANAGER, "PUT", stale)
                    for (actor in listOf(STAFF, OTHER_OWNER, GUEST)) {
                        http.expectStatus(403, policyPath, actor)
                        http.expectStatus(403, policyPath, actor, "PUT", stale)
                        http.expectStatus(403, PROMOTIONS, actor = actor)
                        http.expectStatus(403, "$PROMOTIONS/$miniId", actor, "PUT", openPeriodBody())
                        http.expectStatus(403, "$PROMOTIONS/$miniId/status", actor, "POST", """{"status":"PAUSED"}""")
                    }
                    http.expectStatus(404, "/api/venue/102/promotions/$miniId", OTHER_OWNER, "PUT", openPeriodBody())
                    http.callback("vp_period:101:$miniId", STAFF, "доступен менеджеру или владельцу")
                    http.callback("vp_period:102:$miniId", OTHER_OWNER, "Акция не найдена.")
                    assertEquals("ACTIVE:true", dataSource.promotionState(miniId))

                    http.callback("vp_period:101:$miniId", OWNER, "Введите дату и время начала")
                    val startText = start.format(BOT_DATE)
                    http.message(startText, "Введите дату и время окончания")
                    http.message(startText, "Начало акции должно быть раньше окончания.")
                    http.message(end.format(BOT_DATE), "Период акции обновлён.")
                    assertEquals("ACTIVE:false", dataSource.promotionState(miniId))
                    http.callback("vp_period:101:$miniId", OWNER, "Введите дату и время начала")
                    val chooseEnd = http.message(startText, "Без даты окончания")
                    http.callback(chooseEnd.button("Без даты окончания"), OWNER, "Период акции обновлён.")
                    assertEquals("ACTIVE:true", dataSource.promotionState(miniId))
                    http.callback("vp_off:101:$miniId", OWNER, "Акция приостановлена.")
                    http.callback("gp_o:$miniId:g", GUEST, "Акция уже недоступна.")

                    http.callback("vp_tpl:101:TEXT_ONLY", OWNER, "Напишите название акции")
                    http.message("Акция из Telegram", "Напишите описание акции")
                    http.message("Подробности в заведении", "Напишите условия акции")
                    http.callback("vp_terms_skip:101", OWNER, "Введите дату и время начала")
                    val creationEnd = http.message(startText, "Без даты окончания")
                    val openEndButton = creationEnd.button("Без даты окончания")
                    http.callback(openEndButton, OWNER, "Акция создана как черновик.")
                    http.callback(openEndButton, OWNER, "Этот выбор устарел.")
                    val botId = dataSource.promotionId("Акция из Telegram")
                    assertEquals("DRAFT:true", dataSource.promotionState(botId))
                    http.callback("vp_on:101:$botId", OWNER, "Акция включена.")
                    runBrowser(miniapp, port, "verify-telegram", start, end, future)
                    assertEquals("PAUSED:true", dataSource.promotionState(botId))
                    http.callback("gp_o:$botId:g", GUEST, "Акция уже недоступна.")
                    assertEquals(
                        finiteEnd,
                        dataSource.scalar("SELECT ends_at::text FROM venue_promotions WHERE id=$finiteId"),
                    )
                    assertEquals("ACTIVE:false", dataSource.promotionState(finiteId))
                    assertEquals("0", dataSource.scalar("SELECT COUNT(*) FROM venue_promotions WHERE venue_id=102"))
                } finally {
                    server.stop(100, 1_000)
                }
            }
        }

    private fun database(): PostgresTestDatabase {
        val port = System.getenv("VENUE_PROMOTION_POSTGRES_PORT")?.toInt() ?: return PostgresTestEnv.createDatabase()
        require(port in 1024..65535)
        val url = "jdbc:postgresql://127.0.0.1:$port/hookah_promotion_acceptance"
        val schema = "test_${UUID.randomUUID().toString().replace("-", "")}"
        val user = "hookah_promotion"
        DriverManager.getConnection(url, user, "").use { connection ->
            connection.createStatement().use { it.execute("CREATE SCHEMA $schema") }
        }
        return PostgresTestDatabase(schema, "$url?currentSchema=$schema", user, "")
    }

    private fun seed(ds: DataSource) {
        ds.connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeUpdate(
                    """
                    INSERT INTO venues(id,name,city,address,status) OVERRIDING SYSTEM VALUE VALUES
                    (101,'Promotion fixture','City','Fixture A','PUBLISHED'),
                    (102,'Other fixture','City','Fixture B','PUBLISHED');
                    INSERT INTO users(telegram_user_id, telegram_subject) VALUES ($OWNER,$OWNER),($GUEST,$GUEST),($STAFF,$STAFF),($OTHER_OWNER,$OTHER_OWNER),($MANAGER,$MANAGER);
                    INSERT INTO venue_members(venue_id,user_id,role) VALUES
                    (101,$OWNER,'OWNER'),(101,$MANAGER,'MANAGER'),(101,$STAFF,'STAFF'),(102,$OTHER_OWNER,'OWNER');
                    INSERT INTO venue_subscriptions(venue_id,status) VALUES (101,'ACTIVE'),(102,'ACTIVE');
                    INSERT INTO venue_promotions
                        (venue_id,title,description,starts_at,ends_at,status,created_by_user_id)
                    VALUES (101,'Акция с точным временем','Fixture','2030-05-10 12:34:55+00',
                        '2030-05-10 13:34:55+00','DRAFT',$OWNER);
                    """.trimIndent(),
                )
            }
        }
    }

    private fun syntheticTelegram(json: Json): HttpClient =
        HttpClient(
            MockEngine { request ->
                check(request.url.host == "api.telegram.org")
                val method = request.url.encodedPath.removePrefix("/bot$BOT_TOKEN/")
                val body = json.parseToJsonElement((request.body as TextContent).text).jsonObject
                val result =
                    when (method) {
                        "answerCallbackQuery" -> "true"
                        "sendMessage" -> {
                            telegramMessages.add(body)
                            """{"message_id":${messageId.incrementAndGet()}}"""
                        }
                        else -> error("Unexpected Telegram method $method")
                    }
                respond(
                    """{"ok":true,"result":$result}""",
                    headers = headersOf(HttpHeaders.ContentType, "application/json"),
                )
            },
        ) {
            install(ContentNegotiation) { json(json) }
        }

    private fun runBrowser(
        miniapp: Path,
        port: Int,
        phase: String,
        start: LocalDateTime,
        end: LocalDateTime,
        future: LocalDateTime,
    ) {
        val process =
            ProcessBuilder(
                "node",
                "e2e/fixtures/venue-promotion-open-end-loopback.cjs",
                port.toString(),
                phase,
                start.toString(),
                end.toString(),
                future.toString(),
            ).directory(miniapp.toFile()).inheritIO().start()
        try {
            assertTrue(process.waitFor(55, TimeUnit.SECONDS), "Chromium loopback timed out in $phase")
            assertEquals(0, process.exitValue(), "Chromium loopback failed in $phase")
        } finally {
            if (process.isAlive) process.destroyForcibly()
        }
    }

    private inner class Loopback(
        private val port: Int,
        private val sessions: SessionTokenService,
    ) {
        private val client = LoopbackHttp.newHttpClient()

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
            val payload = body?.let(HttpRequest.BodyPublishers::ofString) ?: HttpRequest.BodyPublishers.noBody()
            request.method(method, payload)
            val response = client.send(request.build(), HttpResponse.BodyHandlers.ofString())
            assertEquals(status, response.statusCode(), "$method $path: ${response.body()}")
            return response.body()
        }

        suspend fun callback(
            data: String,
            actor: Long,
            expectedText: String,
        ): JsonObject =
            telegram(actor, expectedText) { id, message ->
                """
                "callback_query":{"id":"promotion-fixture-$id","chat_instance":"fixture",
                "from":{"id":$actor},"message":{$message},"data":${Json.encodeToString(data)}}
                """.trimIndent()
            }

        suspend fun message(
            text: String,
            expectedText: String,
        ): JsonObject =
            telegram(OWNER, expectedText) { _, message ->
                """"message":{$message,"from":{"id":$OWNER},"text":${Json.encodeToString(text)}}"""
            }

        private suspend fun telegram(
            actor: Long,
            expectedText: String,
            update: (Int, String) -> String,
        ): JsonObject {
            val id = updateId.incrementAndGet()
            val message = """"message_id":$id,"chat":{"id":$actor,"type":"private"}"""
            val seen = mutableListOf<String>()
            expectStatus(200, "/telegram/webhook", actor, "POST", """{"update_id":$id,${update(id, message)}}""")
            try {
                return withTimeout(8_000) {
                    var result: JsonObject? = null
                    while (result == null) {
                        val incoming = telegramMessages.poll()
                        if (incoming != null) {
                            seen.add(incoming.text())
                            if (incoming.getValue("chat_id").jsonPrimitive.content == "$actor" &&
                                expectedText in incoming.text()
                            ) {
                                result = incoming
                            }
                        } else {
                            delay(30)
                        }
                    }
                    result
                }
            } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
                throw AssertionError("Telegram did not send '$expectedText'; saw $seen", e)
            }
        }
    }

    private companion object {
        const val BOT_TOKEN = "123456:promotion-fixture"
        const val WEBHOOK_SECRET = "promotion-fixture"
        const val OWNER = 8101L
        const val GUEST = 8102L
        const val STAFF = 8103L
        const val OTHER_OWNER = 8104L
        const val MANAGER = 8105L
        const val PROMOTIONS = "/api/venue/101/promotions"
        val BOT_DATE: DateTimeFormatter = DateTimeFormatter.ofPattern("dd.MM.uuuu HH:mm")

        fun openPeriodBody() =
            """{"title":"Изменение","description":"Условия","startsAt":"2030-05-10T15:00","endsAt":null}"""

        fun DataSource.promotionId(title: String): Long =
            connection.use { connection ->
                val sql = "SELECT id FROM venue_promotions WHERE venue_id=101 AND title=?"
                connection.prepareStatement(sql).use { statement ->
                    statement.setString(1, title)
                    statement.executeQuery().use { rows ->
                        check(rows.next()) { "Promotion $title was not persisted" }
                        rows.getLong(1).also { check(!rows.next()) }
                    }
                }
            }

        fun DataSource.setPromotionVenueSubscription(status: String) {
            connection.use { connection ->
                val sql = "UPDATE venue_subscriptions SET status = ? WHERE venue_id = 101"
                connection.prepareStatement(sql).use { statement ->
                    statement.setString(1, status)
                    assertEquals(1, statement.executeUpdate())
                }
            }
        }

        fun DataSource.promotionState(id: Long): String =
            scalar("SELECT status || ':' || (ends_at IS NULL)::text FROM venue_promotions WHERE id=$id")

        fun DataSource.scalar(sql: String): String =
            connection.use { connection ->
                connection.createStatement().use { statement ->
                    statement.executeQuery(sql).use { rows ->
                        check(rows.next())
                        rows.getString(1).orEmpty()
                    }
                }
            }

        fun JsonObject.text(): String = getValue("text").jsonPrimitive.content

        fun JsonObject.button(label: String): String =
            getValue("reply_markup").jsonObject.getValue("inline_keyboard").jsonArray
                .flatMap { it.jsonArray }.map { it.jsonObject }
                .single { it.text() == label }.getValue("callback_data").jsonPrimitive.content
    }
}
