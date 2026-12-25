package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.module
import com.hookah.platform.backend.moduleWithOverrides
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TelegramTrafficPolicyStartupTest {
    @Test
    fun `staging version observes only completed worker requests including empty polls and recovers after failure`() =
        testApplication {
            val polls = Channel<CompletableDeferred<String>>(Channel.UNLIMITED)
            val headers = headersOf(HttpHeaders.ContentType, "application/json")
            environment {
                config =
                    MapApplicationConfig(
                        "app.env" to "staging",
                        "app.version" to "fixture-revision",
                        "telegram.enabled" to "true",
                        "telegram.token" to "fixture",
                        "telegram.trafficPolicy" to "PRODUCT",
                        "telegram.staffChatLinkSecretPepper" to "fixture-pepper",
                        "api.session.jwtSecret" to "startup-test-secret",
                        "venue.staffInviteSecretPepper" to "startup-invite-secret",
                    )
            }
            application {
                moduleWithOverrides(
                    ModuleOverrides(
                        telegramCommandMenuConfigurator = {},
                        telegramHttpClientFactory = { codec ->
                            HttpClient(
                                MockEngine { request ->
                                    val body =
                                        when (request.url.encodedPath.substringAfterLast('/')) {
                                            "getWebhookInfo" -> """{"ok":true,"result":{"url":""}}"""
                                            "getUpdates" -> {
                                                assertEquals("25", request.url.parameters["timeout"])
                                                val reply = CompletableDeferred<String>()
                                                polls.send(reply)
                                                reply.await()
                                            }
                                            else -> error("Unexpected bot operation")
                                        }
                                    respond(body, headers = headers)
                                },
                            ) { install(ContentNegotiation) { json(codec) } }
                        },
                    ),
                )
            }
            startApplication()

            suspend fun pollingState(probe: Boolean = false): String {
                val response = client.get("/version") { if (probe) header("X-Hookah-Recovery-Probe", "1") }
                assertEquals(HttpStatusCode.OK, response.status)
                assertEquals("no-store", response.headers[HttpHeaders.CacheControl])
                val fields = Json.parseToJsonElement(response.bodyAsText()).jsonObject
                assertEquals(setOf("service", "env", "version", "time", "polling"), fields.keys)
                assertEquals("backend", fields.getValue("service").jsonPrimitive.content)
                assertEquals("staging", fields.getValue("env").jsonPrimitive.content)
                assertEquals("fixture-revision", fields.getValue("version").jsonPrimitive.content)
                assertTrue(polls.tryReceive().isFailure)
                return fields.getValue("polling").jsonPrimitive.content
            }

            withTimeout(10_000) {
                val first = polls.receive()
                assertEquals("degraded", pollingState())
                first.complete("""{"ok":true,"result":[]}""")
                val second = polls.receive()
                assertEquals("running", pollingState())
                assertEquals("running", pollingState(probe = true))
                second.complete("""{"ok":false,"error_code":409}""")
                val third = polls.receive()
                assertEquals("degraded", pollingState())
                third.complete("""{"ok":true,"result":[]}""")
                val fourth = polls.receive()
                assertEquals("running", pollingState())
                fourth.cancel()
                while (pollingState() == "running") delay(10)
                assertEquals("degraded", pollingState())
            }
        }

    @Test
    fun `only disabled staging reports disabled and webhook never claims to be polling`() {
        val cases =
            listOf(
                Triple("false", "long_polling", "disabled"),
                Triple("true", "webhook", "degraded"),
                Triple("true", "long_polling", "degraded"),
            )
        for ((enabled, mode, expected) in cases) {
            testApplication {
                environment {
                    config =
                        MapApplicationConfig(
                            "app.env" to "staging",
                            "telegram.enabled" to enabled,
                            "telegram.mode" to mode,
                            "telegram.token" to if (mode == "webhook") "fixture" else "",
                            "telegram.webhookSecretToken" to "fixture",
                            "telegram.trafficPolicy" to "PRODUCT",
                            "telegram.staffChatLinkSecretPepper" to "fixture-pepper",
                            "api.session.jwtSecret" to "startup-test-secret",
                            "venue.staffInviteSecretPepper" to "startup-invite-secret",
                        )
                }
                application {
                    moduleWithOverrides(
                        ModuleOverrides(
                            telegramCommandMenuConfigurator = {},
                            telegramHttpClientFactory = {
                                HttpClient(MockEngine { error("Unexpected bot operation") })
                            },
                        ),
                    )
                }
                val body = Json.parseToJsonElement(client.get("/version").bodyAsText()).jsonObject
                assertEquals(expected, body.getValue("polling").jsonPrimitive.content)
            }
        }
    }

    @Test
    fun `staging application fails closed on invalid policy before database initialization`() {
        val invalidPolicies =
            listOf(
                emptyMap(),
                mapOf("telegram.trafficPolicy" to ""),
                mapOf("telegram.trafficPolicy" to "UNRESTRICTED"),
                mapOf("telegram.trafficPolicy" to "unknown-policy"),
                mapOf(
                    "telegram.trafficPolicy" to "ALLOWLIST",
                    "telegram.allowedUserIds" to "",
                    "telegram.allowedChatIds" to "101",
                ),
                mapOf(
                    "telegram.trafficPolicy" to "ALLOWLIST",
                    "telegram.allowedUserIds" to "101",
                    "telegram.allowedChatIds" to "",
                ),
                mapOf(
                    "telegram.trafficPolicy" to "ALLOWLIST",
                    "telegram.allowedUserIds" to "711111111111111111,711111111111111111",
                    "telegram.allowedChatIds" to "711111111111111111",
                ),
                mapOf(
                    "telegram.trafficPolicy" to "PRODUCT",
                    "telegram.allowedUserIds" to "711111111111111111",
                ),
                mapOf(
                    "telegram.trafficPolicy" to "PRODUCT",
                    "telegram.allowedChatIds" to "-1002222222222",
                ),
            )

        invalidPolicies.forEach { policyConfig ->
            val error =
                assertFailsWith<IllegalStateException> {
                    testApplication {
                        environment {
                            config =
                                MapApplicationConfig(
                                    "app.env" to "staging",
                                    "db.jdbcUrl" to "jdbc:must-not-be-opened",
                                    *policyConfig.map { (key, value) -> key to value }.toTypedArray(),
                                )
                        }
                        application { module() }
                        startApplication()
                    }
                }

            assertContains(error.message.orEmpty(), "telegram.")
            assertFalse(error.message.orEmpty().contains("jdbc:must-not-be-opened"))
            assertFalse(error.message.orEmpty().contains("711111111111111111"))
            assertFalse(error.message.orEmpty().contains("-1002222222222"))
        }
    }

    @Test
    fun `staging application accepts product policy without static identities`() {
        var started = false

        testApplication {
            environment {
                config =
                    MapApplicationConfig(
                        "app.env" to "staging",
                        "telegram.trafficPolicy" to "PRODUCT",
                        "api.session.jwtSecret" to "startup-test-secret",
                        "venue.staffInviteSecretPepper" to "startup-invite-secret",
                    )
            }
            application {
                module()
                started = true
            }
            startApplication()
        }

        assertTrue(started)
    }

    @Test
    fun `staging product rejects missing blank and normalized placeholder pepper before database initialization`() {
        val invalidPeppers =
            listOf<String?>(
                null,
                "",
                " \t ",
                " CHANGE-ME ",
                "Please Change Me",
                " PLEASE_SET_WHEN_ENABLED ",
                "set when enabled",
                "replace me",
                "replace-with-secret",
                " DEV_INVITE_PEPPER ",
                "local dev pepper",
                "EXAMPLE",
                "example secret",
                "example_invite_pepper",
                "example value",
                "placeholder",
                "placeholder secret",
                "placeholder invite pepper",
                "invite-secret-placeholder",
                "your secret",
                "your_secret_here",
                "your pepper",
                "your pepper here",
            )

        invalidPeppers.forEach { pepper ->
            val properties =
                mutableListOf(
                    "app.env" to "staging",
                    "telegram.trafficPolicy" to "PRODUCT",
                    "api.session.jwtSecret" to "startup-test-secret",
                    "db.jdbcUrl" to "jdbc:must-not-be-opened",
                )
            pepper?.let { properties += "venue.staffInviteSecretPepper" to it }

            val error =
                assertFailsWith<IllegalStateException> {
                    testApplication {
                        environment {
                            config = MapApplicationConfig(*properties.toTypedArray())
                        }
                        application { module() }
                        startApplication()
                    }
                }

            assertContains(error.message.orEmpty(), "staff invite pepper")
            assertFalse(error.message.orEmpty().contains("jdbc:must-not-be-opened"))
            pepper
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?.let { assertFalse(error.message.orEmpty().contains(it, ignoreCase = true)) }
        }
    }

    @Test
    fun `staging allowlist preserves development invite pepper fallback`() {
        var started = false

        testApplication {
            environment {
                config =
                    MapApplicationConfig(
                        "app.env" to "staging",
                        "telegram.trafficPolicy" to "ALLOWLIST",
                        "telegram.allowedUserIds" to "101",
                        "telegram.allowedChatIds" to "101",
                        "api.session.jwtSecret" to "startup-test-secret",
                    )
            }
            application {
                module()
                started = true
            }
            startApplication()
        }

        assertTrue(started)
    }
}
