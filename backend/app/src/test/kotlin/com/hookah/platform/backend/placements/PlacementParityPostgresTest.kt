package com.hookah.platform.backend.placements

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.db.PromotionPlacementRepository
import com.hookah.platform.backend.telegram.db.PromotionVenuePlacementRepository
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
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import java.net.http.HttpClient as LoopbackHttp

class PlacementParityPostgresTest {
    private val messages = ConcurrentLinkedQueue<JsonObject>()
    private val unexpectedRequests = ConcurrentLinkedQueue<String>()
    private val messageId = AtomicInteger(7000)
    private val updateId = AtomicInteger()

    @Test
    fun `Platform and Venue Mini App use the same manual placements as the Bot`() =
        runBlocking {
            assumeTrue(System.getenv("RUN_PLACEMENTS_BROWSER") == "1", "Requires built Mini App and Chromium")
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
                        put("platform.ownerUserId", PLATFORM.toString())
                        put("telegram.platformOwnerId", PLATFORM.toString())
                        put("telegram.enabled", "true")
                        put("telegram.token", BOT_TOKEN)
                        put("telegram.mode", "webhook")
                        put("telegram.webhookSecretToken", WEBHOOK_SECRET)
                        put("telegram.staffChatLinkSecretPepper", "placement-parity-fixture")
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
                    http.expect(200, "/health")
                    verifyPlacementParity(ds, http, miniapp, port)
                    assertTrue(unexpectedRequests.isEmpty(), unexpectedRequests.toString())
                } finally {
                    server.stop(100, 1000)
                }
            }
        }

    private suspend fun verifyPlacementParity(
        ds: DataSource,
        http: Loopback,
        miniapp: Path,
        port: Int,
    ) {
        val topRequest = """{"kind":"VENUE","surface":"GLOBAL_PROMOTIONS_TOP"}"""
        for (actor in listOf(STAFF, GUEST, OTHER_OWNER)) {
            http.expect(403, "/api/venue/101/placements", actor)
            http.expect(403, "/api/venue/101/placements", actor, "POST", topRequest)
            http.expect(403, "/api/platform/placements", actor)
        }
        http.expect(403, "/api/platform/placements", MANAGER)
        val promotion = ds.scalar("SELECT id FROM venue_promotions WHERE title='Редакционный баннер'")
        val bannerRequest = """{"kind":"PROMOTION","surface":"GLOBAL_PROMOTIONS_TOP","promotionId":$promotion}"""
        http.expect(404, "/api/venue/102/placements", OTHER_OWNER, "POST", bannerRequest)
        http.callback(OWNER, "vm_top_send:101")
        awaitMessage(OWNER, "Заявка отправлена.")
        assertEquals("1", ds.scalar("SELECT COUNT(*) FROM promotion_venue_placements WHERE status='PENDING'"))

        runBrowser(miniapp, port, "request")
        assertEquals(
            "GLOBAL_PROMOTIONS_TOP:PENDING,VENUE_PROMOTIONS_TOP:PENDING",
            ds.scalar("SELECT string_agg(surface || ':' || status, ',' ORDER BY surface) FROM promotion_placements"),
        )
        val globalId =
            ds.scalar("SELECT id FROM promotion_placements WHERE surface='GLOBAL_PROMOTIONS_TOP'").toLong()
        val moderate = "/api/platform/placements/PROMOTION/$globalId/moderate"
        val pause = """{"action":"PAUSE"}"""
        http.expect(403, moderate, OWNER, "POST", pause)
        http.callback(PLATFORM, "platform_place_approve_days:$globalId:7")
        awaitMessage(PLATFORM, "Размещение одобрено.")
        assertEquals("ACTIVE", ds.scalar("SELECT status FROM promotion_placements WHERE id=$globalId"))
        val bannerPlacements = PromotionPlacementRepository(ds)
        assertEquals(globalId, bannerPlacements.listActiveForGlobalPromotions().single().id)

        runBrowser(miniapp, port, "moderate")
        awaitMessage(OWNER, "Заявка одобрена.")
        assertEquals(
            "GLOBAL_PROMOTIONS_TOP:PAUSED,VENUE_PROMOTIONS_TOP:REJECTED",
            ds.scalar("SELECT string_agg(surface || ':' || status, ',' ORDER BY surface) FROM promotion_placements"),
        )
        val topSql = "SELECT status || ':' || approved_by_user_id || ':' || (ends_at > starts_at)"
        assertEquals("ACTIVE:$PLATFORM:true", ds.scalar("$topSql FROM promotion_venue_placements"))
        assertTrue(bannerPlacements.listActiveForGlobalPromotions().isEmpty())
        val venuePlacements = PromotionVenuePlacementRepository(ds)
        assertTrue(venuePlacements.listActiveForGlobalFeed().isEmpty())
        val startEpoch = "SELECT EXTRACT(EPOCH FROM starts_at)::bigint FROM promotion_venue_placements"
        val duringPlacement = Instant.ofEpochSecond(ds.scalar(startEpoch).toLong() + 60)
        assertEquals(101L, venuePlacements.listActiveForGlobalFeed(duringPlacement).single().venueId)
        val localStart = "starts_at AT TIME ZONE 'Asia/Yekaterinburg'"
        val localEnd = "ends_at AT TIME ZONE 'Asia/Yekaterinburg'"
        assertEquals("00:00:00", ds.scalar("SELECT ($localStart)::time::text FROM promotion_venue_placements"))
        assertEquals("23:59:59.999", ds.scalar("SELECT ($localEnd)::time::text FROM promotion_venue_placements"))
        val topId = ds.scalar("SELECT id FROM promotion_venue_placements")
        http.callback(OWNER, "vm_top_place_open:101:$topId:active")
        awaitMessage(OWNER, "Тип: Топ в Акциях")
        http.expect(200, moderate, PLATFORM, "POST", pause)
        val startDate = ds.scalar("SELECT ($localStart)::date::text FROM promotion_venue_placements")
        val endDate = ds.scalar("SELECT ($localEnd)::date::text FROM promotion_venue_placements")
        val topApproval = """{"action":"APPROVE","startDate":"$startDate","endDate":"$endDate"}"""
        http.expect(200, "/api/platform/placements/VENUE/$topId/moderate", PLATFORM, "POST", topApproval)
        runBrowser(miniapp, port, "top")
        val pendingTop = ds.scalar("SELECT id FROM promotion_venue_placements WHERE status='PENDING'")
        val pendingStatus = "SELECT status FROM promotion_venue_placements WHERE id=$pendingTop"
        val reject = """{"action":"REJECT"}"""
        val auditReject = "SELECT COUNT(*) FROM audit_log WHERE action='PLACEMENT_REJECTED'"
        ds.execute(
            "ALTER TABLE telegram_outbox ADD CONSTRAINT test_refuse_placement_notice " +
                "CHECK (payload_json NOT LIKE '%Заявка отклонена.%')",
        )
        try {
            http.expect(503, "/api/platform/placements/VENUE/$pendingTop/moderate", PLATFORM, "POST", reject)
            assertEquals("PENDING", ds.scalar(pendingStatus))
            assertEquals("1", ds.scalar(auditReject))
        } finally {
            ds.execute("ALTER TABLE telegram_outbox DROP CONSTRAINT test_refuse_placement_notice")
        }
        http.callback(PLATFORM, "platform_vtop_reject:$pendingTop")
        awaitMessage(OWNER, "Заявка отклонена.")
        assertEquals("REJECTED", ds.scalar(pendingStatus))
        val audits = "SELECT COUNT(*) FROM audit_log WHERE action"
        assertEquals("4", ds.scalar("$audits='PLACEMENT_REQUESTED'"))
        assertEquals("2", ds.scalar("$audits='PLACEMENT_APPROVED'"))
        assertEquals("1", ds.scalar("$audits='PLACEMENT_PAUSED'"))
        assertEquals("2", ds.scalar("$audits='PLACEMENT_REJECTED'"))
        val ownerNotices =
            "SELECT COUNT(*) FROM telegram_outbox WHERE chat_id=$OWNER AND payload_json LIKE '%Заявка одобрена.%'"
        assertEquals("1", ds.scalar(ownerNotices))
        assertEquals("0", ds.scalar("SELECT COUNT(*) FROM billing_invoices"))
    }

    private fun seed(ds: DataSource) {
        ds.connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeUpdate(
                    """
                    INSERT INTO venues(id,name,city,address,status) OVERRIDING SYSTEM VALUE VALUES
                        (101,'Редакционное тестовое заведение','Город','Адрес','PUBLISHED'),
                        (102,'Другое тестовое заведение','Город','Другой адрес','PUBLISHED');
                    INSERT INTO users(telegram_user_id, telegram_subject)
                        VALUES ($OWNER,$OWNER),($MANAGER,$MANAGER),($STAFF,$STAFF),($GUEST,$GUEST),($PLATFORM,$PLATFORM),($OTHER_OWNER,$OTHER_OWNER);
                    INSERT INTO venue_members(venue_id,user_id,role) VALUES
                        (101,$OWNER,'OWNER'),(101,$MANAGER,'MANAGER'),(101,$STAFF,'STAFF'),(102,$OTHER_OWNER,'OWNER');
                    INSERT INTO venue_subscriptions(venue_id,status) VALUES (101,'ACTIVE'),(102,'ACTIVE');
                    INSERT INTO venue_settings(venue_id,timezone) VALUES (101,'Asia/Yekaterinburg');
                    INSERT INTO venue_promotions
                        (venue_id,title,description,starts_at,ends_at,status,created_by_user_id,template_type)
                    VALUES
                        (101,'Редакционный баннер','Баннер кабинета',now()-interval '1 day',
                        now()+interval '30 days','ACTIVE',$OWNER,'BANNER'),
                        (101,'Текстовая акция','Не баннер',now()-interval '1 day',
                        now()+interval '30 days','ACTIVE',$OWNER,'TEXT_ONLY');
                    INSERT INTO venue_promotion_media(promotion_id,media_type,telegram_file_id)
                        SELECT id,'IMAGE','synthetic-placement-image' FROM venue_promotions
                        WHERE title='Редакционный баннер';
                    """.trimIndent(),
                )
            }
        }
    }

    private fun runBrowser(
        miniapp: Path,
        port: Int,
        phase: String,
    ) {
        val process =
            ProcessBuilder("node", "e2e/fixtures/placements-parity-loopback.cjs", port.toString(), phase)
                .directory(miniapp.toFile()).inheritIO().start()
        try {
            check(process.waitFor(70, TimeUnit.SECONDS)) { "Chromium placement phase $phase timed out" }
            assertEquals(0, process.exitValue(), "Chromium placement phase $phase")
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
                                check(body.getValue("chat_id").jsonPrimitive.content.toLong() in setOf(OWNER, PLATFORM))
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
    ) {
        withTimeout(10_000) {
            while (!messages.removeIf {
                    it["chat_id"]?.jsonPrimitive?.content == "$actor" &&
                        it["text"]?.jsonPrimitive?.content?.contains(text) == true
                }
            ) {
                delay(25)
            }
        }
    }

    private class Loopback(
        private val port: Int,
        private val sessions: SessionTokenService,
    ) {
        private val client = LoopbackHttp.newHttpClient()

        fun expect(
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
            val response = client.send(request.method(method, payload).build(), HttpResponse.BodyHandlers.ofString())
            assertEquals(status, response.statusCode(), "$method $path: ${response.body()}")
            return response.body()
        }
    }

    private fun Loopback.callback(
        actor: Long,
        data: String,
    ) {
        val id = updateId.incrementAndGet()
        val body =
            """
            {"update_id":$id,"callback_query":{"id":"placement-fixture-$id","chat_instance":"fixture",
            "from":{"id":$actor},"message":{"message_id":$id,"chat":{"id":$actor,"type":"private"}},
            "data":${Json.encodeToString(data)}}}
            """.trimIndent()
        expect(200, "/telegram/webhook", actor, "POST", body)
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
        const val OWNER = 8601L
        const val MANAGER = 8602L
        const val STAFF = 8603L
        const val GUEST = 8604L
        const val PLATFORM = 8605L
        const val OTHER_OWNER = 8606L
        const val BOT_TOKEN = "123456:placement-parity-fixture"
        const val WEBHOOK_SECRET = "placement-parity-fixture"
    }
}
