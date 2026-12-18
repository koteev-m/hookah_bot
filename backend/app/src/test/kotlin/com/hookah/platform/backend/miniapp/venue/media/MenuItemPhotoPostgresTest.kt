package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.VenueInfoMediaConflictException
import com.hookah.platform.backend.api.VenueInfoMediaUnavailableException
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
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
import java.sql.DriverManager
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.imageio.ImageIO
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import java.net.http.HttpClient as LoopbackHttp

class MenuItemPhotoPostgresTest {
    private val guestPhotos = ConcurrentLinkedQueue<Unit>()
    private val telegramMessages = ConcurrentLinkedQueue<JsonObject>()
    private val update = AtomicInteger()
    private val replacementPng = png(0xdb661f)

    @Test
    fun `upload races deletion and cleanup preserve committed authority`() =
        runBlocking {
            PostgresTestEnv.createDataSource(database()).use { ds ->
                seed(ds)
                val clock = MediaClock()
                val storage = FakeInfoStorage()
                val repository = MenuItemPhotoRepository(ds, AuditLogRepository(ds), clock)
                val photos = MenuItemPhotoService(repository, storage, MiniAppAbuseProtection())
                val item = MenuPhotoScope(101, 301)
                val ownerRequest = UUID.randomUUID()
                val first = photos.upload(item, OWNER, ownerRequest, null, "image/png") { png(0x1f66db) }
                assertEquals(first, photos.upload(item, OWNER, ownerRequest, null, "image/png") { png(0x1f66db) })
                assertEquals(1, storage.puts)
                storage.failPut = true
                assertFailsWith<VenueInfoMediaUnavailableException> {
                    photos.upload(item, MANAGER, UUID.randomUUID(), first, "image/png") { replacementPng }
                }
                photos.cleanup()
                assertEquals(first, photos.guestId(item))
                assertEquals(1, storage.objects.size)
                storage.failPut = false

                val readEntered = CompletableDeferred<Unit>()
                val readRelease = CompletableDeferred<Unit>()
                val reads = AtomicInteger()
                storage.beforeGet = {
                    if (reads.incrementAndGet() == 2) readEntered.complete(Unit)
                    readRelease.await()
                }
                val staleDelivery = async { runCatching { photos.guestBytes(item, first) } }
                val staleThumbnail = async { runCatching { photos.guestPhoto(item, first, thumbnail = true) } }
                withTimeout(5_000) { readEntered.await() }

                val second = photos.upload(item, MANAGER, UUID.randomUUID(), first, "image/png") { replacementPng }
                assertNotEquals(first, second)
                readRelease.complete(Unit)
                assertTrue(staleDelivery.await().exceptionOrNull() is NotFoundException)
                assertTrue(staleThumbnail.await().exceptionOrNull() is NotFoundException)
                assertFailsWith<NotFoundException> { photos.guestPhoto(item, first, thumbnail = true) }
                storage.beforeGet = {}
                val oldKey = "venue-info/$first.png"
                val activeKey = "venue-info/$second.png"
                clock.now = clock.now.plusSeconds(7 * 86400 - 1)
                photos.cleanup()
                assertTrue(oldKey in storage.objects.keys)
                clock.now = clock.now.plusSeconds(1)
                storage.pretendDelete = true
                photos.cleanup()
                assertTrue(oldKey in storage.objects.keys)
                storage.pretendDelete = false
                clock.now = clock.now.plusSeconds(61)
                photos.cleanup()
                assertFalse(oldKey in storage.objects.keys)
                assertContentEquals(storage.objects.getValue(activeKey), photos.guestBytes(item, second).bytes)

                storage.entered = CompletableDeferred()
                storage.release = CompletableDeferred()
                val staleUpload =
                    async {
                        runCatching {
                            photos.upload(
                                item,
                                OWNER,
                                UUID.randomUUID(),
                                second,
                                "image/png",
                            ) { png(0x1f66db) }
                        }
                    }
                withTimeout(5_000) { storage.entered!!.await() }
                photos.delete(item, MANAGER, second)
                assertNull(photos.guestId(item))
                storage.release!!.complete(Unit)
                assertTrue(staleUpload.await().exceptionOrNull() is VenueInfoMediaConflictException)
                photos.cleanup()
                assertEquals(setOf(activeKey), storage.objects.keys)
                clock.now = clock.now.plusSeconds(7 * 86400)
                photos.cleanup()
                assertTrue(storage.objects.isEmpty())
                storage.objects[oldKey] = byteArrayOf(1) // Late PUT after an acknowledged DELETE.
                clock.now = clock.now.plusSeconds(86400)
                photos.cleanup()
                assertTrue(storage.objects.isEmpty())
                val waiting = CompletableDeferred<Unit>()
                val finish = CompletableDeferred<Unit>()
                storage.entered = waiting
                storage.release = finish
                val initial =
                    async {
                        photos.upload(item, OWNER, UUID.randomUUID(), null, "image/png") { png(0x1f66db) }
                    }
                withTimeout(5_000) { waiting.await() }
                assertFailsWith<VenueInfoMediaConflictException> {
                    photos.upload(item, MANAGER, UUID.randomUUID(), null, "image/png") { replacementPng }
                }
                finish.complete(Unit)
                val initialId = initial.await()
                photos.delete(item, MANAGER, initialId)
                assertNull(photos.guestId(item))
                val audits = ds.scalar("SELECT count(*)::text FROM audit_log WHERE action LIKE 'MENU_ITEM_PHOTO_%'")
                assertEquals("5", audits)
            }
        }

    @Test
    fun `thumbnail checks the original and rechecks visibility on cache hits and conditional reads`() =
        runBlocking {
            PostgresTestEnv.createDataSource(database()).use { ds ->
                seed(ds)
                val storage = FakeInfoStorage()
                val repository = MenuItemPhotoRepository(ds, AuditLogRepository(ds), MediaClock())
                val photos = MenuItemPhotoService(repository, storage, MiniAppAbuseProtection())
                val item = MenuPhotoScope(101, 301)
                val id = photos.upload(item, OWNER, UUID.randomUUID(), null, "image/png") { replacementPng }
                val key = storage.objects.keys.single()
                val source = storage.objects.getValue(key)
                val reads = AtomicInteger()
                storage.beforeGet = { reads.incrementAndGet() }
                storage.objects[key] = source.copyOf(source.size - 1)
                assertFailsWith<VenueInfoMediaUnavailableException> { photos.guestPhoto(item, id, thumbnail = true) }
                storage.objects[key] = source.copyOf().apply { this[0] = 0 }
                assertFailsWith<VenueInfoMediaUnavailableException> { photos.guestPhoto(item, id, thumbnail = true) }
                storage.objects[key] = source
                val thumb = photos.guestPhoto(item, id, thumbnail = true)
                assertEquals(3, reads.get())
                for (match in listOf(false, true)) {
                    assertFailsWith<NotFoundException> {
                        photos.guestPhoto(item, id, thumbnail = true) { etag ->
                            assertEquals(thumb.etag, etag)
                            ds.execute("UPDATE menu_categories SET is_active=false WHERE id=201")
                            match
                        }
                    }
                    ds.execute("UPDATE menu_categories SET is_active=true WHERE id=201")
                }
                assertNull(photos.guestPhoto(item, id, thumbnail = true) { it == thumb.etag }.file)
                assertEquals(3, reads.get())
                assertEquals(1, storage.puts)
            }
        }

    @Test
    fun `real Mini App and synthetic Telegram share photos across upload replace and delete`() =
        runBlocking {
            assumeTrue(System.getenv("RUN_MENU_PHOTO_BROWSER") == "1", "Requires a built Mini App and Chromium")
            val miniapp =
                generateSequence(Path.of("").toAbsolutePath()) { it.parent }
                    .map { it.resolve("miniapp") }.first { Files.exists(it.resolve("dist/index.html")) }
            val db = database()
            PostgresTestEnv.createDataSource(db).use { ds ->
                seed(ds)
                val fixtureStorage = FakeInfoStorage()
                val config =
                    PostgresTestEnv.buildConfig(db).apply {
                        put("miniapp.staticDir", miniapp.resolve("dist").toString())
                        put("telegram.enabled", "true")
                        put("telegram.token", BOT_TOKEN)
                        put("telegram.mode", "webhook")
                        put("telegram.webhookSecretToken", WEBHOOK_SECRET)
                        put("telegram.staffChatLinkSecretPepper", "menu-photo-fixture-pepper")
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
                                    venueInfoMediaStorage = fixtureStorage,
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
                    http.request(401, VENUE_MENU)
                    runBrowser(miniapp, port, "create")
                    val first = ds.scalar("SELECT id::text FROM menu_item_photos WHERE current_slot=1")
                    val firstGuest = "$GUEST_ITEM/$first"
                    val shiftCheck =
                        http.request(
                            200,
                            "/api/venue/menu/shift-check?venueId=101",
                            MANAGER,
                            "POST",
                            """{"items":[],"options":[]}""",
                        )
                    assertTrue("\"photoId\":\"$first\"" in shiftCheck.body().decodeToString())
                    val reads = AtomicInteger()
                    fixtureStorage.beforeGet = { reads.incrementAndGet() }
                    val thumbnail = "$firstGuest/thumbnail"
                    val fullTag = http.request(200, firstGuest, GUEST).photoTag()
                    val smallTag = http.request(200, thumbnail, GUEST).photoTag()
                    assertNotEquals(fullTag, smallTag)
                    assertEquals(smallTag, http.request(200, thumbnail, GUEST, ifNoneMatch = fullTag).photoTag())
                    for ((path, tag) in listOf(firstGuest to fullTag, thumbnail to smallTag)) {
                        val response = http.request(304, path, GUEST, ifNoneMatch = tag)
                        assertEquals(tag, response.photoTag())
                        assertTrue(response.body().isEmpty())
                    }
                    http.request(304, thumbnail, GUEST, ifNoneMatch = "\"other\", W/$smallTag")
                    assertEquals(2, reads.get())
                    fixtureStorage.beforeGet = {}
                    http.request(401, firstGuest)
                    http.request(401, thumbnail, ifNoneMatch = smallTag)
                    val wrongVenue = "/api/guest/venue/102/menu/items/301/photo/$first"
                    http.request(404, wrongVenue, GUEST)
                    http.request(404, "$wrongVenue/thumbnail", GUEST, ifNoneMatch = smallTag)
                    http.request(404, "$wrongVenue?venueId=101", GUEST)
                    http.request(404, "/api/guest/venue/101/menu/items/302/photo/$first", GUEST)
                    http.request(403, "/api/venue/menu/items/301/photo/$first?venueId=101", STAFF)
                    http.request(403, "/api/venue/menu/items/301/photo/$first?venueId=101", OTHER_OWNER)
                    http.request(404, "/api/venue/menu/items/301/photo/$first?venueId=102", OTHER_OWNER)
                    ds.execute("UPDATE menu_items SET is_available=false WHERE id=301")
                    http.request(404, firstGuest, GUEST)
                    http.request(404, firstGuest, GUEST, ifNoneMatch = fullTag)
                    http.request(404, thumbnail, GUEST, ifNoneMatch = smallTag)
                    ds.execute("UPDATE menu_items SET is_available=true WHERE id=301")
                    ds.execute("UPDATE venue_subscriptions SET status='SUSPENDED_BY_PLATFORM' WHERE venue_id=101")
                    http.request(404, firstGuest, GUEST)
                    http.request(404, thumbnail, GUEST, ifNoneMatch = "*")
                    ds.execute("UPDATE venue_subscriptions SET status='PAST_DUE' WHERE venue_id=101")
                    runBrowser(miniapp, port, "guest")

                    http.callback("mip_u:101:301", STAFF, "Управлять фото может")
                    http.callback("mip_u:102:301", OTHER_OWNER, "Позиция или фото больше недоступны")
                    http.callback("mip_u:101:301", MANAGER, "чтобы заменить фото")
                    http.photo(MANAGER, "Фото позиции сохранено")
                    val second = ds.scalar("SELECT id::text FROM menu_item_photos WHERE current_slot=1")
                    assertNotEquals(first, second)
                    http.request(404, firstGuest, GUEST)
                    http.request(404, thumbnail, GUEST, ifNoneMatch = smallTag)
                    val secondThumbnail = "$GUEST_ITEM/$second/thumbnail"
                    val secondTag = http.request(200, secondThumbnail, GUEST, ifNoneMatch = smallTag).photoTag()
                    assertNotEquals(smallTag, secondTag)
                    runBrowser(miniapp, port, "replaced", "219,102,31")

                    http.sendMessage(GUEST, "/start $TABLE_TOKEN")
                    http.sendMessage(GUEST, "🍽️ Открыть меню")
                    val categories = awaitMessage(GUEST, "Чай")
                    val category = categories.callbackContaining("Чай")
                    http.sendCallback(GUEST, category)
                    val items = awaitMessage(GUEST, "Чай с фото")
                    http.sendCallback(GUEST, items.callbackContaining("Чай с фото"))
                    withTimeout(8_000) { while (guestPhotos.poll() == null) delay(30) }

                    val confirmation = http.callback("mip_d:101:301", OWNER, "Оно сразу исчезнет")
                    http.callback(confirmation.callbackContaining("Удалить фото"), OWNER, "Фото удалено из меню")
                    http.request(404, "$GUEST_ITEM/$second", GUEST)
                    http.request(404, secondThumbnail, GUEST, ifNoneMatch = secondTag)
                    runBrowser(miniapp, port, "absent")
                    assertEquals(
                        "15000:Чай с фото:1",
                        ds.scalar(
                            """
                        SELECT price_minor||':'||name||':'||(SELECT count(*) FROM menu_item_options WHERE item_id=301)
                        FROM menu_items WHERE id=301
                        """,
                        ),
                    )
                    assertEquals("2", ds.scalar("SELECT count(*)::text FROM menu_item_photos WHERE status='DELETED'"))
                } finally {
                    server.stop(100, 1000)
                }
            }
        }

    private fun syntheticTelegram(json: Json): HttpClient =
        HttpClient(
            MockEngine { request ->
                check(request.url.host == "api.telegram.org")
                val path = request.url.encodedPath
                if (path == "/file/bot$BOT_TOKEN/photos/fixture.png") {
                    return@MockEngine respond(replacementPng, headers = headersOf(HttpHeaders.ContentType, "image/png"))
                }
                val method = path.removePrefix("/bot$BOT_TOKEN/")
                val result =
                    when (method) {
                        "getFile" ->
                            """{"file_id":"synthetic-photo","file_path":"photos/fixture.png"}"""
                        "answerCallbackQuery" -> "true"
                        "sendPhoto" -> {
                            guestPhotos.add(Unit)
                            """{"message_id":9001}"""
                        }
                        "sendMessage", "editMessageText" -> {
                            telegramMessages.add(json.parseToJsonElement((request.body as TextContent).text).jsonObject)
                            """{"message_id":9000}"""
                        }
                        else -> error("Unexpected Telegram method $method")
                    }
                respond(
                    """{"ok":true,"result":$result}""",
                    headers = headersOf(HttpHeaders.ContentType, "application/json"),
                )
            },
        ) { install(ContentNegotiation) { json(json) } }

    private suspend fun awaitMessage(
        actor: Long,
        expected: String,
    ): JsonObject {
        val seen = mutableListOf<String>()
        try {
            return withTimeout(8_000) {
                var result: JsonObject? = null
                while (result == null) {
                    val m = telegramMessages.poll()
                    if (m == null) {
                        delay(30)
                    } else if (m["chat_id"]?.jsonPrimitive?.content == actor.toString()) {
                        seen.add(m.toString())
                        if (expected in m.toString()) result = m
                    }
                }
                result
            }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            throw AssertionError("Telegram did not send $expected for $actor, saw $seen", e)
        }
    }

    private inner class Loopback(private val port: Int, private val sessions: SessionTokenService) {
        private val http = LoopbackHttp.newHttpClient()

        fun request(
            expected: Int,
            path: String,
            actor: Long? = null,
            method: String = "GET",
            body: String? = null,
            ifNoneMatch: String? = null,
        ): HttpResponse<ByteArray> {
            val request = HttpRequest.newBuilder(URI("http://127.0.0.1:$port$path"))
            actor?.let { request.header("Authorization", "Bearer ${sessions.issueToken(it).token}") }
            ifNoneMatch?.let { request.header("If-None-Match", it) }
            body?.let { request.header("Content-Type", "application/json") }
            if (path == "/telegram/webhook") request.header("X-Telegram-Bot-Api-Secret-Token", WEBHOOK_SECRET)
            val payload = body?.let(HttpRequest.BodyPublishers::ofString) ?: HttpRequest.BodyPublishers.noBody()
            val response = http.send(request.method(method, payload).build(), HttpResponse.BodyHandlers.ofByteArray())
            assertEquals(expected, response.statusCode(), "$method $path: ${response.body().decodeToString()}")
            return response
        }

        fun sendCallback(
            actor: Long,
            data: String,
        ) = telegram(actor) { id, message ->
            """
            "callback_query":{"id":"photo-$id","chat_instance":"fixture","from":{"id":$actor},
            "message":{$message},"data":${Json.encodeToString(data)}}
            """
        }

        fun sendMessage(
            actor: Long,
            text: String,
        ) = telegram(actor) { _, message ->
            """"message":{$message,"from":{"id":$actor},"text":${Json.encodeToString(text)}}"""
        }

        suspend fun callback(
            data: String,
            actor: Long,
            expected: String,
        ): JsonObject {
            sendCallback(actor, data)
            return awaitMessage(actor, expected)
        }

        suspend fun photo(
            actor: Long,
            expected: String,
        ) {
            telegram(actor) { _, message ->
                """
                "message":{$message,"from":{"id":$actor},
                "photo":[{"file_id":"synthetic-photo","width":20,"height":20}]}
                """
            }
            awaitMessage(actor, expected)
        }

        private fun telegram(
            actor: Long,
            payload: (Int, String) -> String,
        ) {
            val id = update.incrementAndGet()
            val message = """"message_id":$id,"chat":{"id":$actor,"type":"private"}"""
            request(200, "/telegram/webhook", method = "POST", body = """{"update_id":$id,${payload(id, message)}}""")
        }
    }

    private class MediaClock(var now: Instant = Instant.parse("2030-01-01T00:00:00Z")) : Clock() {
        override fun instant() = now

        override fun getZone(): ZoneId = ZoneOffset.UTC

        override fun withZone(zone: ZoneId): Clock = fixed(now, zone)
    }

    private companion object {
        const val OWNER = 8411L
        const val GUEST = 8412L
        const val MANAGER = 8413L
        const val STAFF = 8414L
        const val OTHER_OWNER = 8415L
        const val TABLE_TOKEN = "menu-photo-fixture-table"
        const val BOT_TOKEN = "123456:menu-photo-fixture"
        const val WEBHOOK_SECRET = "menu-photo-fixture"
        const val VENUE_MENU = "/api/venue/menu?venueId=101"
        const val GUEST_ITEM = "/api/guest/venue/101/menu/items/301/photo"

        fun HttpResponse<ByteArray>.photoTag(): String {
            val cache = headers().firstValue("Cache-Control").orElse("")
            assertTrue("no-store" in cache && "private" in cache)
            assertEquals("nosniff", headers().firstValue("X-Content-Type-Options").orElse(""))
            val tag = headers().firstValue("ETag").orElse("")
            assertTrue(tag.matches(Regex("\"[a-f0-9]{64}\"")))
            return tag
        }

        fun database(): PostgresTestDatabase {
            val port = System.getenv("MENU_PHOTO_POSTGRES_PORT")?.toInt() ?: return PostgresTestEnv.createDatabase()
            require(port in 1024..65535)
            val url = "jdbc:postgresql://127.0.0.1:$port/hookah_menu_acceptance"
            val schema = "test_${UUID.randomUUID().toString().replace("-", "")}"
            val user = "hookah_menu"
            DriverManager.getConnection(url, user, "").use { c ->
                c.createStatement().use { it.execute("CREATE SCHEMA $schema") }
            }
            return PostgresTestDatabase(schema, "$url?currentSchema=$schema", user, "")
        }

        fun seed(ds: DataSource) =
            ds.execute(
                """
                INSERT INTO venues(id,name,city,address,status) OVERRIDING SYSTEM VALUE VALUES
                    (101,'Тестовое меню','City','Fixture A','PUBLISHED'),
                    (102,'Other','City','Fixture B','PUBLISHED');
                INSERT INTO users(telegram_user_id, telegram_subject) VALUES ($OWNER,$OWNER),($GUEST,$GUEST),($MANAGER,$MANAGER),($STAFF,$STAFF),($OTHER_OWNER,$OTHER_OWNER);
                INSERT INTO venue_members(venue_id,user_id,role) VALUES
                    (101,$OWNER,'OWNER'),(101,$MANAGER,'MANAGER'),(101,$STAFF,'STAFF'),(102,$OTHER_OWNER,'OWNER');
                INSERT INTO venue_subscriptions(venue_id,status) VALUES (101,'ACTIVE'),(102,'ACTIVE');
                INSERT INTO menu_categories(id,venue_id,name) OVERRIDING SYSTEM VALUE VALUES
                    (201,101,'Чай'),(202,102,'Other');
                INSERT INTO menu_items(id,venue_id,category_id,name,price_minor,description)
                    OVERRIDING SYSTEM VALUE VALUES
                    (301,101,201,'Чай с фото',15000,'Листовой чай'),
                    (302,101,201,'Чай без фото',10000,NULL),
                    (303,102,202,'Other',15000,NULL);
                INSERT INTO menu_item_options(venue_id,item_id,name,price_delta_minor)
                    VALUES (101,301,'Лимон',500);
                INSERT INTO venue_tables(id,venue_id,table_number) OVERRIDING SYSTEM VALUE VALUES (401,101,7);
                INSERT INTO table_tokens(table_id,token) VALUES (401,'$TABLE_TOKEN');
                """,
            )

        fun runBrowser(
            miniapp: Path,
            port: Int,
            phase: String,
            vararg options: String,
        ) {
            val command = listOf("node", "e2e/fixtures/menu-item-photo-live.cjs", port.toString(), phase) + options
            val process = ProcessBuilder(command).directory(miniapp.toFile()).inheritIO().start()
            try {
                assertTrue(process.waitFor(45, TimeUnit.SECONDS), "Chromium loopback timed out in $phase")
                assertEquals(0, process.exitValue(), "Chromium loopback failed in $phase")
            } finally {
                if (process.isAlive) process.destroyForcibly()
            }
        }

        fun png(rgb: Int): ByteArray {
            val image = BufferedImage(20, 20, BufferedImage.TYPE_INT_RGB)
            for (x in 0 until image.width) {
                for (y in 0 until image.height) image.setRGB(x, y, rgb)
            }
            return ByteArrayOutputStream().use { out ->
                check(ImageIO.write(image, "png", out))
                out.toByteArray()
            }
        }

        fun JsonObject.callbackContaining(label: String): String =
            getValue("reply_markup").jsonObject.getValue("inline_keyboard").jsonArray
                .flatMap { it.jsonArray }.map { it.jsonObject }
                .first { label in it.getValue("text").jsonPrimitive.content }
                .getValue("callback_data").jsonPrimitive.content

        fun DataSource.execute(sql: String) = connection.use { c -> c.createStatement().use { it.execute(sql) } }

        fun DataSource.scalar(sql: String) =
            connection.use { c ->
                c.createStatement().use { s ->
                    s.executeQuery(sql).use {
                        check(it.next())
                        it.getString(1)
                    }
                }
            }
    }
}
