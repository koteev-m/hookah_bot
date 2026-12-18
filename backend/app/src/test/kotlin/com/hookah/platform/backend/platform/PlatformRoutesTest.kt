package com.hookah.platform.backend.platform

import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.assertApiErrorEnvelope
import com.hookah.platform.backend.test.seedH2TelegramActor
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.sql.DriverManager
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class PlatformRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val appEnv = "test"

    @Test
    fun `non owner cannot access platform me`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-non-owner")
            val config = buildConfig(jdbcUrl, platformOwnerId = 101L)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = 202L)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `maintenance admission does not grant platform authority`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-maintenance-non-owner")
            val allowedNonOwnerId = 202L
            val config =
                buildConfig(
                    jdbcUrl,
                    platformOwnerId = 101L,
                    maintenanceAllowedUserId = allowedNonOwnerId,
                )

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = allowedNonOwnerId)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `owner can access platform me`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-owner")
            val ownerId = 303L
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerId)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = ownerId)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(PlatformMeResponse.serializer(), response.bodyAsText())
            assertEquals(true, payload.ok)
            assertEquals(ownerId, payload.ownerUserId)
        }

    @Test
    fun `owner can access platform me with telegram owner id and empty platform owner user id`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-owner-telegram-id")
            val ownerId = 368302658L
            val config =
                buildConfig(
                    jdbcUrl = jdbcUrl,
                    platformOwnerId = null,
                    telegramPlatformOwnerId = ownerId,
                    includeEmptyPlatformOwnerUserId = true,
                )

            environment { this.config = config }
            application { module() }

            client.get("/health")

            seedUser(jdbcUrl, ownerId, "Platform", "Owner")
            val token = issueToken(config, userId = ownerId)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(PlatformMeResponse.serializer(), response.bodyAsText())
            assertEquals(true, payload.ok)
            assertEquals(ownerId, payload.ownerUserId)
        }

    @Test
    fun `telegram owner id has priority over platform owner user id`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-owner-priority")
            val ownerId = 8080L
            val legacyOwnerId = 9090L
            val config =
                buildConfig(
                    jdbcUrl = jdbcUrl,
                    platformOwnerId = legacyOwnerId,
                    telegramPlatformOwnerId = ownerId,
                )

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val legacyToken = issueToken(config, userId = legacyOwnerId)
            val denied =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $legacyToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, denied.status)

            val ownerToken = issueToken(config, userId = ownerId)
            val allowed =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                }
            assertEquals(HttpStatusCode.OK, allowed.status)
        }

    @Test
    fun `platform owner user id remains backward compatible`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-owner-user-id-compat")
            val ownerId = 5151L
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerId)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = ownerId)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
        }

    @Test
    fun `legacy owner telegram id remains backward compatible`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-owner-legacy-env")
            val ownerId = 6161L
            val config =
                buildConfig(
                    jdbcUrl = jdbcUrl,
                    platformOwnerId = null,
                    legacyOwnerTelegramId = ownerId,
                )

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = ownerId)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
        }

    @Test
    fun `missing owner config cannot access platform me`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-missing-owner")
            val config = buildConfig(jdbcUrl, platformOwnerId = null)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = 404L)
            val response =
                client.get("/api/platform/me") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `non owner cannot list platform users`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-users-rbac")
            val config = buildConfig(jdbcUrl, platformOwnerId = 505L)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val token = issueToken(config, userId = 606L)
            val response =
                client.get("/api/platform/users") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `owner can list platform users`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-users-owner")
            val ownerId = 707L
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerId)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            seedUser(jdbcUrl, ownerId, "Platform", "Owner")
            seedUser(jdbcUrl, 9001L, "first", "User")
            seedUser(jdbcUrl, 9002L, "second", "User")
            val token = issueToken(config, userId = ownerId)
            val response =
                client.get("/api/platform/users?limit=10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(PlatformUserListResponse.serializer(), response.bodyAsText())
            assertTrue(payload.users.isNotEmpty())
            assertEquals(9002L, payload.users.first().userId)
        }

    @Test
    fun `owner searches platform users by name or username with optional at sign`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("platform-users-search")
            val ownerId = 707L
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerId)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            seedUser(jdbcUrl, 9001L, "Alex", "River")
            seedUser(jdbcUrl, 9002L, "Maria", "Stone")
            val token = issueToken(config, userId = ownerId)
            val queries =
                mapOf(
                    "  aLeX  " to listOf(9001L),
                    "tOnE" to listOf(9002L),
                    "USER9001" to listOf(9001L),
                    "  @UsEr9001  " to listOf(9001L),
                    "@" to emptyList(),
                    "unknown" to emptyList(),
                )

            for ((query, expected) in queries) {
                val response =
                    client.get("/api/platform/users") {
                        parameter("q", query)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    }
                assertEquals(HttpStatusCode.OK, response.status, "Query: $query")
                val payload = json.decodeFromString(PlatformUserListResponse.serializer(), response.bodyAsText())
                assertEquals(expected, payload.users.map { it.userId }, "Query: $query")
            }
        }

    private fun buildJdbcUrl(prefix: String): String {
        val dbName = "$prefix-${UUID.randomUUID()}"
        return "jdbc:h2:mem:$dbName;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
    }

    private fun buildConfig(
        jdbcUrl: String,
        platformOwnerId: Long?,
        telegramPlatformOwnerId: Long? = null,
        legacyOwnerTelegramId: Long? = null,
        includeEmptyPlatformOwnerUserId: Boolean = false,
        maintenanceAllowedUserId: Long? = null,
    ): MapApplicationConfig {
        val values =
            mutableListOf(
                "app.env" to appEnv,
                "api.session.jwtSecret" to "test-secret",
                "db.jdbcUrl" to jdbcUrl,
                "db.user" to "sa",
                "db.password" to "",
                "venue.staffInviteSecretPepper" to "invite-pepper",
            )

        if (telegramPlatformOwnerId != null) {
            values.add("telegram.platformOwnerId" to telegramPlatformOwnerId.toString())
        }
        if (platformOwnerId != null) {
            values.add("platform.ownerUserId" to platformOwnerId.toString())
        } else if (includeEmptyPlatformOwnerUserId) {
            values.add("platform.ownerUserId" to "")
        }
        if (legacyOwnerTelegramId != null) {
            values.add("platform.legacyOwnerTelegramId" to legacyOwnerTelegramId.toString())
        }
        if (maintenanceAllowedUserId != null) {
            values.add("telegram.trafficPolicy" to "PRODUCT")
            values.add("staging.maintenance.mode" to "V126_SMOKE")
            values.add("staging.maintenance.allowedUserIds" to maintenanceAllowedUserId.toString())
            values.add("staging.maintenance.allowedChatIds" to maintenanceAllowedUserId.toString())
        }

        return MapApplicationConfig(*values.toTypedArray())
    }

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long,
    ): String {
        val service = SessionTokenService(SessionTokenConfig.from(config, appEnv))
        seedH2TelegramActor(config, userId)
        return service.issueToken(userId).token
    }

    private fun seedUser(
        jdbcUrl: String,
        userId: Long,
        firstName: String,
        lastName: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO users (telegram_user_id, username, first_name, last_name, created_at, updated_at, telegram_subject)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(5, userId)
                statement.setString(2, "user$userId")
                statement.setString(3, firstName)
                statement.setString(4, lastName)
                statement.executeUpdate()
            }
        }
    }

    @Serializable
    private data class PlatformMeResponse(
        val ok: Boolean,
        val ownerUserId: Long,
    )

    @Serializable
    private data class PlatformUserListResponse(
        val users: List<PlatformUserDto>,
    )

    @Serializable
    private data class PlatformUserDto(
        val userId: Long,
        val username: String?,
        val displayName: String,
        val lastSeenAt: String,
    )
}
