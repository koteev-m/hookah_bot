package com.hookah.platform.backend.ai

import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import io.ktor.client.HttpClient
import io.ktor.client.engine.java.Java
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertIs

class OpenAiAssistantClientTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `fake provider remains default`() {
        val config = AiAssistantConfig.from(MapApplicationConfig())
        val httpClient = HttpClient(Java)
        try {
            val client = createAiAssistantClient(config, httpClient, json)

            assertEquals(AiAssistantConfig.PROVIDER_FAKE, config.normalizedProvider)
            assertFalse(config.writeActionsEnabled)
            assertIs<FakeAiAssistantClient>(client)
        } finally {
            httpClient.close()
        }
    }

    @Test
    fun `openai provider is selected when configured`() {
        val config =
            AiAssistantConfig.from(
                MapApplicationConfig(
                    "ai.enabled" to "true",
                    "ai.provider" to "openai",
                    "ai.apiKey" to "test-key",
                    "ai.model" to "test-model",
                ),
            )
        val httpClient = HttpClient(Java)
        try {
            val client = createAiAssistantClient(config, httpClient, json)

            assertEquals(AiAssistantConfig.PROVIDER_OPENAI, config.normalizedProvider)
            assertIs<OpenAiAssistantClient>(client)
        } finally {
            httpClient.close()
        }
    }

    @Test
    fun `invalid provider parameters disable only the assistant`() {
        for ((provider, key, model) in listOf(
            Triple("openai", "", "test-model"),
            Triple("openai", "test-key", ""),
            Triple("unknown", "test-key", "test-model"),
        )) {
            val config =
                AiAssistantConfig.from(
                    MapApplicationConfig(
                        "ai.enabled" to "true",
                        "ai.provider" to provider,
                        "ai.apiKey" to key,
                        "ai.model" to model,
                    ),
                )
            assertFalse(config.enabled)
            HttpClient(Java).use { assertIs<FakeAiAssistantClient>(createAiAssistantClient(config, it, json)) }
        }
    }

    @Test
    fun `openai client builds responses api request`() =
        runBlocking {
            val transport = RecordingTransport()
            val client =
                OpenAiAssistantClient(
                    apiKey = "test-key",
                    model = "test-model",
                    timeoutMs = 5_000,
                    endpoint = "https://api.openai.test/v1/responses",
                    transport = transport,
                )

            val response =
                client.complete(
                    AiAssistantCompletionRequest(
                        systemPromptVersion = "ai-test",
                        toolName = AiAssistantService.TOOL_SUMMARY_PROMOTION,
                        sanitizedPrompt = "Сводка без секретов",
                        maxOutputTokens = 321,
                    ),
                )

            assertEquals("Готовая сводка.", response.text)
            assertEquals("https://api.openai.test/v1/responses", transport.endpoint)
            assertEquals("test-key", transport.apiKey)
            assertEquals(5_000, transport.timeoutMs)
            val payload = transport.payload
            assertEquals("test-model", payload["model"]?.jsonPrimitive?.contentOrNull)
            assertEquals("Сводка без секретов", payload["input"]?.jsonPrimitive?.contentOrNull)
            assertEquals(321, payload["max_output_tokens"]?.jsonPrimitive?.int)
            assertEquals("false", payload["store"]?.jsonPrimitive?.contentOrNull)
            assertEquals(AiAssistantUsage(15, 20, 35), response.usage)
            assertTrue(payload["instructions"]?.jsonPrimitive?.contentOrNull?.contains("только финальным") == true)
            assertFalse(payload.containsKey("tools"))
            assertFalse(payload.containsKey("stream"))
        }

    @Test
    fun `incomplete draft preserves usage without delivering partial text`() =
        runBlocking {
            val transport = RecordingTransport(status = "incomplete")
            val client = OpenAiAssistantClient("test-key", "test-model", 5_000, transport = transport)
            val failure =
                assertFailsWith<AiAssistantProviderException> {
                    client.complete(AiAssistantCompletionRequest("version", "draft", "themes", 100))
                }
            assertEquals(AiAssistantUsage(15, 20, 35), failure.usage)
            assertFalse(failure.message.orEmpty().contains("Готовая сводка"))
        }

    @Test
    fun `transport bounds successful bodies and never returns HTTP error body`() =
        runBlocking {
            for ((status, body, message) in listOf(
                Triple(HttpStatusCode.OK, "x".repeat(256 * 1024 + 1), "size limit"),
                Triple(HttpStatusCode.BadGateway, "sensitive upstream response", "HTTP 502"),
            )) {
                HttpClient(MockEngine { respond(body, status) }).use { httpClient ->
                    val failure =
                        assertFailsWith<AiAssistantProviderException> {
                            KtorOpenAiResponsesTransport(httpClient, json).postResponses(
                                "https://api.openai.test/v1/responses",
                                "test-key",
                                JsonObject(emptyMap()),
                                5_000,
                            )
                        }
                    assertTrue(failure.message.orEmpty().contains(message))
                    assertFalse(failure.message.orEmpty().contains("sensitive upstream response"))
                }
            }
        }

    @Test
    fun `provider failure returns safe user message`() =
        runBlocking {
            val client =
                OpenAiAssistantClient(
                    apiKey = "test-key",
                    model = "test-model",
                    timeoutMs = 5_000,
                    transport = FailingTransport(),
                )
            val service =
                AiAssistantService(
                    config =
                        AiAssistantConfig(
                            enabled = true,
                            provider = "openai",
                            apiKey = "test-key",
                            model = "test-model",
                        ),
                    client = client,
                    toolRegistry = mockk(relaxed = true),
                    contextAssembler = AiContextAssembler(),
                    venueAccessRepository =
                        mockk {
                            coEvery { findVenueMembership(200, 10) } returns
                                VenueAccessRepository.VenueMembership(10, "OWNER")
                        },
                    venueSettingsRepository = mockk(),
                )

            val answer =
                service.draftText(
                    AiDraftTextCommand(
                        principal = AiAssistantPrincipal(userId = 200L, role = AiAssistantRole.OWNER),
                        venueId = 10L,
                        type = AiDraftTextType.PROMOTION_TEXT,
                        brief = "акция на кальян",
                    ),
                )

            assertEquals("Не удалось подготовить черновик, попробуйте позже.", answer.text)
        }

    private class RecordingTransport(private val status: String = "completed") : OpenAiResponsesTransport {
        lateinit var endpoint: String
        lateinit var apiKey: String
        lateinit var payload: JsonObject
        var timeoutMs: Long = 0

        override suspend fun postResponses(
            endpoint: String,
            apiKey: String,
            payload: JsonObject,
            timeoutMs: Long,
        ): JsonObject {
            this.endpoint = endpoint
            this.apiKey = apiKey
            this.payload = payload
            this.timeoutMs = timeoutMs
            return buildJsonObject {
                put("status", status)
                put("output_text", "Готовая сводка.")
                put(
                    "usage",
                    buildJsonObject {
                        put("input_tokens", 15)
                        put("output_tokens", 20)
                        put("total_tokens", 35)
                    },
                )
            }
        }
    }

    private class FailingTransport : OpenAiResponsesTransport {
        override suspend fun postResponses(
            endpoint: String,
            apiKey: String,
            payload: JsonObject,
            timeoutMs: Long,
        ): JsonObject = throw AiAssistantProviderException("provider failed")
    }
}
