package com.hookah.platform.backend.miniapp.session

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.auth.buildDataCheckString
import com.hookah.platform.backend.miniapp.auth.calculateTelegramInitDataHash
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.server.engine.EngineConnectorBuilder
import io.ktor.server.engine.applicationEnvironment
import io.ktor.server.engine.embeddedServer
import io.ktor.server.netty.Netty
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertTrue

class StaffWorkSessionLiveTest {
    @Test
    fun `loopback browser handoff with synthetic signed Telegram launches and controllable work clock`() {
        val live = System.getenv("HT_STAFF_SESSION_LIVE_DIR")?.let { Path.of(it) } ?: return
        Files.createDirectories(live)
        val offset = live.resolve("offset")
        val clock =
            object : Clock() {
                override fun instant(): Instant =
                    Instant.now().plusSeconds(if (Files.exists(offset)) Files.readString(offset).trim().toLong() else 0)

                override fun getZone(): ZoneId = ZoneOffset.UTC

                override fun withZone(zone: ZoneId): Clock = this
            }
        val db = PostgresTestEnv.createDatabase()
        val bot = UUID.randomUUID().toString()
        val settings =
            PostgresTestEnv.buildConfig(db).apply {
                put("telegram.token", bot)
                put("telegram.trafficPolicy", "PRODUCT")
                put("billing.subscriptionJob.enabled", "false")
            }
        PostgresTestEnv.createDataSource(db).use { source ->
            source.connection.use { c ->
                c.createStatement().use { statement ->
                    statement.executeUpdate(
                        """
                        INSERT INTO venues(id,name,city,address,status) OVERRIDING SYSTEM VALUE
                        VALUES (101,'Смена','Москва','Локальный зал','PUBLISHED');
                        INSERT INTO users(telegram_user_id,telegram_subject) VALUES (8101,8101),(8102,8102);
                        INSERT INTO venue_members(venue_id,user_id,role) VALUES (101,8101,'OWNER');
                        INSERT INTO venue_subscriptions(venue_id,status) VALUES (101,'ACTIVE');
                        INSERT INTO venue_settings(venue_id,timezone) VALUES (101,'Europe/Moscow');
                        INSERT INTO venue_booking_hours(venue_id,weekday,opens_at,closes_at,is_closed)
                        SELECT 101, day, TIME '00:00:00', TIME '00:00:00', FALSE FROM generate_series(1,7) AS day;
                        INSERT INTO venue_tables(id,venue_id,table_number) OVERRIDING SYSTEM VALUE VALUES (201,101,4);
                        INSERT INTO table_tokens(token,table_id) VALUES ('staff-session-fixture',201);
                        INSERT INTO table_sessions(id,venue_id,table_id,status,started_at,last_activity_at,expires_at)
                        OVERRIDING SYSTEM VALUE VALUES (301,101,201,'ACTIVE',now(),now(),now()+interval '1 hour');
                        INSERT INTO tab(id,venue_id,table_session_id,type,owner_user_id,status)
                        OVERRIDING SYSTEM VALUE VALUES (401,101,301,'PERSONAL',8102,'ACTIVE');
                        INSERT INTO tab_member(tab_id,user_id,role) VALUES (401,8102,'OWNER');
                        INSERT INTO menu_categories(id,venue_id,name)
                        OVERRIDING SYSTEM VALUE VALUES (501,101,'Напитки');
                        INSERT INTO menu_items(id,venue_id,category_id,name,price_minor)
                        OVERRIDING SYSTEM VALUE VALUES (601,101,501,'Чай',100000);
                        """.trimIndent(),
                    )
                }
            }
            val server =
                embeddedServer(Netty, environment = applicationEnvironment { config = settings }, configure = {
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
                }, module = {
                    moduleWithOverrides(
                        ModuleOverrides(
                            staffSessionClock = clock,
                            miniAppAbuseProtection = MiniAppAbuseProtection(nowMillis = clock::millis),
                        ),
                    )
                }).start(false)
            try {
                val port = runBlocking { server.engine.resolvedConnectors().single().port }
                val ready = live.resolve("ready.json")

                fun publish() {
                    Files.writeString(
                        ready,
                        buildJsonObject {
                            put("url", "http://127.0.0.1:$port")
                            put("ownerInitData", launch(8101, bot))
                            put("guestInitData", launch(8102, bot))
                            put("venueId", 101)
                            put("tableId", 201)
                        }.toString(),
                    )
                }
                publish()
                val until = System.nanoTime() + 1200_000_000_000L
                while (!Files.exists(live.resolve("stop")) && System.nanoTime() < until) {
                    if (Files.deleteIfExists(live.resolve("fresh"))) publish()
                    if (Files.deleteIfExists(live.resolve("revoke"))) {
                        source.connection.use { it.write("DELETE FROM venue_members WHERE user_id = 8101") }
                        Files.writeString(live.resolve("revoked"), "ok")
                    }
                    Thread.sleep(100)
                }
                assertTrue(Files.exists(live.resolve("stop")))
            } finally {
                Files.deleteIfExists(live.resolve("ready.json"))
                server.stop(100, 1500)
            }
        }
    }

    private fun launch(
        user: Long,
        key: String,
    ): String {
        val fields =
            linkedMapOf(
                "user" to """{"id":$user,"first_name":"Fixture"}""",
                "auth_date" to Instant.now().epochSecond.toString(),
                "query_id" to UUID.randomUUID().toString(),
            )
        fields["hash"] = calculateTelegramInitDataHash(key, buildDataCheckString(fields))
        return fields.entries.joinToString("&") { (key, value) ->
            "$key=${URLEncoder.encode(value, StandardCharsets.UTF_8)}"
        }
    }
}
