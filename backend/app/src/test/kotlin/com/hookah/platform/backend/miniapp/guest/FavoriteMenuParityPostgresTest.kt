package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.media.FakeInfoStorage
import com.hookah.platform.backend.moduleWithOverrides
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
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.imageio.ImageIO
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import java.net.http.HttpClient as LoopbackHttp

class FavoriteMenuParityPostgresTest {
    private val messages = ConcurrentLinkedQueue<JsonObject>()
    private val unexpectedRequests = ConcurrentLinkedQueue<String>()
    private val messageId = AtomicInteger(7000)
    private val updateId = AtomicInteger()

    @Test
    fun `guest menu item favorites are shared across the profile and Telegram Bot`() =
        runBlocking {
            assumeTrue(System.getenv("RUN_FAVORITE_MENU_BROWSER") == "1", "Requires built Mini App and Chromium")
            val miniapp =
                generateSequence(Path.of("").toAbsolutePath()) { it.parent }
                    .map { it.resolve("miniapp") }.first { Files.exists(it.resolve("package.json")) }
            check(Files.exists(miniapp.resolve("dist/index.html"))) { "Build Mini App first" }
            val database = PostgresTestEnv.createDatabase()
            PostgresTestEnv.createDataSource(database).use { ds ->
                val schema =
                    "SELECT version FROM flyway_schema_history WHERE success ORDER BY installed_rank DESC LIMIT 1"
                assertEquals("156", ds.scalar(schema))
                seed(ds)
                val config =
                    PostgresTestEnv.buildConfig(database).apply {
                        put("miniapp.staticDir", miniapp.resolve("dist").toString())
                        put("telegram.enabled", "true")
                        put("telegram.token", BOT_TOKEN)
                        put("telegram.mode", "webhook")
                        put("telegram.webhookSecretToken", WEBHOOK_SECRET)
                        put("telegram.staffChatLinkSecretPepper", "favorite-menu-fixture")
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
                                    venueInfoMediaStorage = FakeInfoStorage(),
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
                    http.expect(200, "/health")
                    verifyFavorites(ds, http, miniapp, port)
                    assertTrue(unexpectedRequests.isEmpty(), unexpectedRequests.toString())
                } finally {
                    server.stop(100, 1000)
                }
            }
        }

    private suspend fun verifyFavorites(
        ds: DataSource,
        http: Loopback,
        miniapp: Path,
        port: Int,
    ) {
        val oldPhoto = http.uploadPhoto(0x1f66db)
        http.expect(401, FAVORITES)
        http.expect(404, "$FAVORITES/301?venueId=102", GUEST, "POST")
        runBrowser(miniapp, port, "add")
        val saved = "SELECT created_at::text FROM guest_favorite_items WHERE user_id=$GUEST AND menu_item_id=301"
        val firstSaved = ds.scalar(saved)
        assertTrue(firstSaved.isNotEmpty())
        assertTrue(http.items(OTHER_GUEST).isEmpty())
        http.expect(200, "$FAVORITES/301", OTHER_GUEST, "DELETE")
        assertEquals(firstSaved, ds.scalar(saved))

        http.message(GUEST, "/start $TABLE")
        awaitMessage(GUEST, "стол")
        http.message(GUEST, "⭐ Любимое")
        awaitMessage(GUEST, "Выберите позицию.").also {
            assertTrue(it.toString().contains("Чай с фото"))
        }
        http.callback(GUEST, "fav_i_del:301")
        awaitMessage(GUEST, "Убрали позицию из любимых.")
        assertTrue(http.items(GUEST).isEmpty())
        runBrowser(miniapp, port, "empty")

        http.callback(GUEST, "fav_i_add:301")
        awaitMessage(GUEST, "Добавили позицию в любимые.")
        val retained = ds.scalar(saved)
        assertTrue(retained.isNotEmpty())
        assertEquals(oldPhoto, http.items(GUEST).single().jsonObject.getValue("photoId").jsonPrimitive.content)
        val newPhoto = http.uploadPhoto(0xdb661f, oldPhoto)
        assertNotEquals(oldPhoto, newPhoto)
        ds.execute("UPDATE menu_items SET name='Обновлённый чай', price_minor=21900 WHERE id=301")
        http.expect(404, "$PHOTO/$oldPhoto", GUEST)
        val session = ds.scalar("SELECT id FROM table_sessions WHERE table_id=401 AND status='ACTIVE'")
        runBrowser(miniapp, port, "open", session)

        ds.execute("UPDATE menu_items SET is_available=false WHERE id=301")
        assertTrue(http.items(GUEST).isEmpty())
        http.expect(404, "$FAVORITES/301?venueId=101", GUEST, "POST")
        http.expect(404, "$PHOTO/$newPhoto", GUEST)
        assertEquals(retained, ds.scalar(saved))
        runBrowser(miniapp, port, "empty")

        ds.execute("UPDATE menu_items SET is_available=true WHERE id=301")
        ds.execute("UPDATE venue_subscriptions SET status='SUSPENDED_BY_PLATFORM' WHERE venue_id=101")
        assertTrue(http.items(GUEST).isEmpty())
        assertEquals(retained, ds.scalar(saved))
        ds.execute("UPDATE venue_subscriptions SET status='PAST_DUE' WHERE venue_id=101")
        val item = http.items(GUEST).single().jsonObject
        assertEquals("Обновлённый чай", item.getValue("name").jsonPrimitive.content)
        assertEquals("21900", item.getValue("priceMinor").jsonPrimitive.content)
        assertEquals(newPhoto, item.getValue("photoId").jsonPrimitive.content)
        http.expect(200, "$FAVORITES/303?venueId=102", GUEST, "POST")
        runBrowser(miniapp, port, "cross", session)
        http.expect(200, "$FAVORITES/303", GUEST, "DELETE")
        runBrowser(miniapp, port, "remove")
        assertEquals("0", ds.scalar("SELECT COUNT(*) FROM guest_favorite_items"))
        assertEquals("0", ds.scalar("SELECT COUNT(*) FROM orders"))
        assertEquals("0", ds.scalar("SELECT COUNT(*) FROM order_batches"))
    }

    private fun seed(ds: DataSource) =
        ds.execute(
            """
            INSERT INTO venues(id,name,city,address,status) OVERRIDING SYSTEM VALUE VALUES
                (101,'Чайная тестового меню','Город','Адрес','PUBLISHED'),
                (102,'Другое заведение','Город','Другой адрес','PUBLISHED');
            INSERT INTO users(telegram_user_id, telegram_subject) VALUES ($OWNER,$OWNER),($GUEST,$GUEST),($OTHER_GUEST,$OTHER_GUEST);
            INSERT INTO venue_members(venue_id,user_id,role) VALUES (101,$OWNER,'OWNER');
            INSERT INTO venue_subscriptions(venue_id,status) VALUES (101,'ACTIVE'),(102,'ACTIVE');
            INSERT INTO menu_categories(id,venue_id,name) OVERRIDING SYSTEM VALUE VALUES (201,101,'Чай'),(202,102,'Чай');
            INSERT INTO menu_items(id,venue_id,category_id,name,price_minor,description)
                OVERRIDING SYSTEM VALUE VALUES
                (301,101,201,'Чай с фото',15000,'Листовой чай'),
                (302,101,201,'Чай без фото',10000,NULL),
                (303,102,202,'Чай другого заведения',10000,NULL);
            INSERT INTO menu_item_options(venue_id,item_id,name,price_delta_minor) VALUES (101,301,'Лимон',500);
            INSERT INTO venue_tables(id,venue_id,table_number) OVERRIDING SYSTEM VALUE VALUES (401,101,7);
            INSERT INTO table_tokens(table_id,token) VALUES (401,'$TABLE');
            """.trimIndent(),
        )

    private fun runBrowser(
        miniapp: Path,
        port: Int,
        phase: String,
        session: String = "",
    ) {
        val process =
            ProcessBuilder("node", "e2e/fixtures/favorite-menu-live.cjs", port.toString(), phase, session)
                .directory(miniapp.toFile()).inheritIO().start()
        try {
            check(process.waitFor(70, TimeUnit.SECONDS)) { "Chromium favorites phase $phase timed out" }
            assertEquals(0, process.exitValue(), "Chromium favorites phase $phase")
        } finally {
            if (process.isAlive) process.destroyForcibly()
        }
    }

    private fun syntheticTelegram(json: Json): HttpClient =
        HttpClient(
            MockEngine { request ->
                val method = request.url.encodedPath.removePrefix("/bot$BOT_TOKEN/")
                try {
                    check(request.url.host == "api.telegram.org")
                    val body = json.parseToJsonElement((request.body as TextContent).text).jsonObject
                    val result =
                        when (method) {
                            "answerCallbackQuery" -> "true"
                            "sendMessage", "editMessageText" -> {
                                check(body.getValue("chat_id").jsonPrimitive.content.toLong() == GUEST)
                                messages.add(body)
                                """{"message_id":${messageId.incrementAndGet()}}"""
                            }
                            else -> error("Unexpected Telegram method $method")
                        }
                    respond(
                        """{"ok":true,"result":$result}""",
                        headers = headersOf(HttpHeaders.ContentType, "application/json"),
                    )
                } catch (error: Exception) {
                    unexpectedRequests.add(method)
                    throw error
                }
            },
        ) {
            install(ContentNegotiation) { json(json) }
        }

    private suspend fun awaitMessage(
        actor: Long,
        text: String,
    ): JsonObject {
        val seen = mutableListOf<String>()
        return try {
            withTimeout(10_000) {
                var matching: JsonObject? = null
                while (matching == null) {
                    val m = messages.poll()
                    if (m == null) {
                        delay(25)
                    } else if (m["chat_id"]?.jsonPrimitive?.content == actor.toString()) {
                        if (m.toString().contains(text, ignoreCase = true)) {
                            matching = m
                        } else {
                            seen.add(m["text"]?.jsonPrimitive?.content.orEmpty())
                        }
                    }
                }
                matching
            }
        } catch (error: kotlinx.coroutines.TimeoutCancellationException) {
            throw AssertionError("Telegram did not send $text, saw $seen", error)
        }
    }

    private inner class Loopback(
        private val port: Int,
        private val sessions: SessionTokenService,
    ) {
        private val client = LoopbackHttp.newHttpClient()

        fun expect(
            status: Int,
            path: String,
            actor: Long? = null,
            method: String = "GET",
            body: String? = null,
        ): String {
            val request = request(path, actor)
            if (body != null) request.header("Content-Type", "application/json")
            if (path == "/telegram/webhook") request.header("X-Telegram-Bot-Api-Secret-Token", WEBHOOK_SECRET)
            val payload = body?.let(HttpRequest.BodyPublishers::ofString) ?: HttpRequest.BodyPublishers.noBody()
            return send(status, request.method(method, payload).build())
        }

        fun items(actor: Long) =
            Json.parseToJsonElement(expect(200, FAVORITES, actor)).jsonObject.getValue("items").jsonArray

        fun uploadPhoto(
            rgb: Int,
            previous: String? = null,
        ): String {
            val image = BufferedImage(20, 20, BufferedImage.TYPE_INT_RGB)
            for (x in 0 until image.width) {
                for (y in 0 until image.height) image.setRGB(x, y, rgb)
            }
            val bytes =
                ByteArrayOutputStream().use { stream ->
                    check(ImageIO.write(image, "png", stream))
                    stream.toByteArray()
                }
            val request =
                request("/api/venue/menu/items/301/photo?venueId=101", OWNER)
                    .header("Content-Type", "image/png")
                    .header("X-Media-Request-Id", UUID.randomUUID().toString())
            previous?.let { request.header("X-Media-Previous-Id", it) }
            val response = send(200, request.PUT(HttpRequest.BodyPublishers.ofByteArray(bytes)).build())
            return Json.parseToJsonElement(response).jsonObject.getValue("photoId").jsonPrimitive.content
        }

        private fun request(
            path: String,
            actor: Long?,
        ): HttpRequest.Builder {
            val request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:$port$path"))
            actor?.let { request.header("Authorization", "Bearer ${sessions.issueToken(it).token}") }
            return request
        }

        private fun send(
            status: Int,
            request: HttpRequest,
        ): String {
            val response = client.send(request, HttpResponse.BodyHandlers.ofString())
            assertEquals(status, response.statusCode(), "${request.method()} ${request.uri()}: ${response.body()}")
            return response.body()
        }

        fun callback(
            actor: Long,
            data: String,
        ) = telegram(actor) { id, message ->
            """
            "callback_query":{"id":"favorite-item-fixture-$id","chat_instance":"fixture",
            "from":{"id":$actor},"message":{$message},"data":${Json.encodeToString(data)}}
            """.trimIndent()
        }

        fun message(
            actor: Long,
            text: String,
        ) = telegram(actor) { _, message ->
            """"message":{$message,"from":{"id":$actor},"text":${Json.encodeToString(text)}}"""
        }

        private fun telegram(
            actor: Long,
            payload: (Int, String) -> String,
        ) {
            val id = updateId.incrementAndGet()
            val message = """"message_id":$id,"chat":{"id":$actor,"type":"private"}"""
            expect(200, "/telegram/webhook", method = "POST", body = """{"update_id":$id,${payload(id, message)}}""")
        }
    }

    private fun DataSource.scalar(sql: String): String =
        connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(sql).use { rows ->
                    check(rows.next())
                    rows.getString(1).orEmpty()
                }
            }
        }

    private fun DataSource.execute(sql: String) {
        connection.use { connection ->
            connection.createStatement().use { it.execute(sql) }
        }
    }

    private companion object {
        const val OWNER = 8701L
        const val GUEST = 8702L
        const val OTHER_GUEST = 8703L
        const val BOT_TOKEN = "123456:favorite-menu-fixture"
        const val WEBHOOK_SECRET = "favorite-menu-fixture"
        const val TABLE = "favorite-menu-fixture-table"
        const val FAVORITES = "/api/guest/favorites/items"
        const val PHOTO = "/api/guest/venue/101/menu/items/301/photo"
    }
}
