package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.miniapp.guest.api.GuestFavoriteItemsResponse
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.assertApiErrorEnvelope
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.sql.Connection
import java.sql.DriverManager
import java.sql.Statement
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class GuestFavoritesRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `favorite venue routes are scoped to current user and idempotent`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-favorites-venues")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val fixture = seedFixture(jdbcUrl)
            val token = issueToken(config, GUEST_ONE)
            val otherToken = issueToken(config, GUEST_TWO)

            val postResponse =
                client.post("/api/guest/favorites/venues/${fixture.visibleVenueId}") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val secondPostResponse =
                client.post("/api/guest/favorites/venues/${fixture.visibleVenueId}") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, postResponse.status)
            assertEquals(HttpStatusCode.OK, secondPostResponse.status)

            val listResponse =
                client.get("/api/guest/favorites/venues") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val venues = json.parseToJsonElement(listResponse.bodyAsText()).jsonObject.getValue("venues").jsonArray
            assertEquals(1, venues.size)
            assertEquals(
                fixture.visibleVenueId,
                venues.first().jsonObject.getValue("venueId").jsonPrimitive.content.toLong(),
            )

            val otherUserListResponse =
                client.get("/api/guest/favorites/venues") {
                    headers { append(HttpHeaders.Authorization, "Bearer $otherToken") }
                }
            val otherUserVenues =
                json.parseToJsonElement(
                    otherUserListResponse.bodyAsText(),
                ).jsonObject.getValue("venues").jsonArray
            assertEquals(0, otherUserVenues.size)

            val deleteResponse =
                client.delete("/api/guest/favorites/venues/${fixture.visibleVenueId}") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val secondDeleteResponse =
                client.delete("/api/guest/favorites/venues/${fixture.visibleVenueId}") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, deleteResponse.status)
            assertEquals(HttpStatusCode.OK, secondDeleteResponse.status)

            val emptyResponse =
                client.get("/api/guest/favorites/venues") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val emptyVenues =
                json.parseToJsonElement(
                    emptyResponse.bodyAsText(),
                ).jsonObject.getValue("venues").jsonArray
            assertEquals(0, emptyVenues.size)
        }

    @Test
    fun `favorite venue routes require authentication`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-favorites-auth")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val fixture = seedFixture(jdbcUrl)

            val listResponse = client.get("/api/guest/favorites/venues")
            val addResponse = client.post("/api/guest/favorites/venues/${fixture.visibleVenueId}")
            val deleteResponse = client.delete("/api/guest/favorites/venues/${fixture.visibleVenueId}")

            listOf(listResponse, addResponse, deleteResponse).forEach { response ->
                assertEquals(HttpStatusCode.Unauthorized, response.status)
                assertApiErrorEnvelope(response, ApiErrorCodes.UNAUTHORIZED)
            }
        }

    @Test
    fun `favorite item routes validate venue and availability`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-favorites-items")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val fixture = seedFixture(jdbcUrl)
            val token = issueToken(config, GUEST_ONE)

            val addAvailable =
                client.post("/api/guest/favorites/items/${fixture.availableItemId}?venueId=${fixture.visibleVenueId}") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val addUnavailable =
                client.post(
                    "/api/guest/favorites/items/${fixture.unavailableItemId}?venueId=${fixture.visibleVenueId}",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, addAvailable.status)
            assertEquals(HttpStatusCode.NotFound, addUnavailable.status)
            assertApiErrorEnvelope(addUnavailable, ApiErrorCodes.NOT_FOUND)

            val listResponse =
                client.get("/api/guest/favorites/items?venueId=${fixture.visibleVenueId}") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val items = json.parseToJsonElement(listResponse.bodyAsText()).jsonObject.getValue("items").jsonArray
            assertEquals(1, items.size)
            assertEquals(
                fixture.availableItemId,
                items.first().jsonObject.getValue("itemId").jsonPrimitive.content.toLong(),
            )
        }

    @Test
    fun `item favorites page across venues with stable ties and isolate guests and item paths`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-favorites-item-pagination")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val fixture = seedFixture(jdbcUrl)
            val (otherVenueId, otherItemId) =
                DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                    val venue = insertVenue(connection, "Steam", VenueStatus.PUBLISHED.dbValue)
                    val category = insertCategory(connection, venue)
                    venue to insertItem(connection, venue, category, "Чай", available = true)
                }
            val token = issueToken(config, GUEST_ONE)
            val otherToken = issueToken(config, GUEST_TWO)
            val favorites = "/api/guest/favorites/items"
            val firstItem = fixture.availableItemId

            assertEquals(HttpStatusCode.Unauthorized, client.get(favorites).status)

            suspend fun add(
                item: Long,
                venue: Long,
            ) = client.post("$favorites/$item") {
                parameter("venueId", venue)
                headers { append(HttpHeaders.Authorization, "Bearer $token") }
            }
            assertEquals(HttpStatusCode.NotFound, add(otherItemId, fixture.visibleVenueId).status)
            assertEquals(HttpStatusCode.OK, add(firstItem, fixture.visibleVenueId).status)
            assertEquals(HttpStatusCode.OK, add(otherItemId, otherVenueId).status)
            assertEquals(HttpStatusCode.OK, add(otherItemId, otherVenueId).status)

            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.createStatement().use {
                    assertEquals(
                        2,
                        it.executeUpdate(
                            "UPDATE guest_favorite_items SET created_at = TIMESTAMP '2026-01-01 00:00:00'",
                        ),
                    )
                }
            }

            suspend fun page(
                auth: String = token,
                venueId: Long? = null,
                cursor: String? = null,
            ): GuestFavoriteItemsResponse {
                val response =
                    client.get(favorites) {
                        parameter("limit", 1)
                        venueId?.let { parameter("venueId", it) }
                        cursor?.let { parameter("cursor", it) }
                        headers { append(HttpHeaders.Authorization, "Bearer $auth") }
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.decodeFromString<GuestFavoriteItemsResponse>(response.bodyAsText())
            }

            val firstPage = page()
            assertEquals(otherItemId, firstPage.items.single().itemId)
            assertEquals("Steam", firstPage.items.single().venueName)
            val secondPage = page(cursor = requireNotNull(firstPage.nextCursor))
            assertEquals(firstItem, secondPage.items.single().itemId)
            assertEquals("Mix", secondPage.items.single().venueName)
            assertEquals(null, secondPage.nextCursor)
            assertEquals(secondPage, page(venueId = fixture.visibleVenueId))
            assertTrue(page(auth = otherToken).items.isEmpty())
            val invalidScope =
                client.get("$favorites?venueId=-1") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertApiErrorEnvelope(invalidScope, ApiErrorCodes.INVALID_INPUT)

            val otherGuestDelete =
                client.delete("$favorites/$firstItem") {
                    headers { append(HttpHeaders.Authorization, "Bearer $otherToken") }
                }
            assertEquals(HttpStatusCode.OK, otherGuestDelete.status)
            assertEquals(firstItem, page(venueId = fixture.visibleVenueId).items.single().itemId)
            val delete =
                client.delete("$favorites/$firstItem") {
                    parameter("itemId", otherItemId)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, delete.status)
            assertTrue(page(venueId = fixture.visibleVenueId).items.isEmpty())
            assertEquals(otherItemId, page().items.single().itemId)
        }

    private fun buildJdbcUrl(name: String): String =
        "jdbc:h2:mem:$name-${UUID.randomUUID()};MODE=PostgreSQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"

    private fun buildConfig(jdbcUrl: String): MapApplicationConfig =
        MapApplicationConfig(
            "ktor.environment" to "test",
            "db.jdbcUrl" to jdbcUrl,
            "db.user" to "sa",
            "db.password" to "",
            "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
            "api.session.issuer" to "hookah",
            "api.session.audience" to "miniapp",
            "api.session.ttlSeconds" to "3600",
        )

    private fun seedFixture(jdbcUrl: String): FavoritesRouteFixture =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            insertUser(connection, GUEST_ONE)
            insertUser(connection, GUEST_TWO)
            val visibleVenueId = insertVenue(connection, "Mix", VenueStatus.PUBLISHED.dbValue)
            val categoryId = insertCategory(connection, visibleVenueId)
            FavoritesRouteFixture(
                visibleVenueId = visibleVenueId,
                availableItemId = insertItem(connection, visibleVenueId, categoryId, "Кальян", available = true),
                unavailableItemId = insertItem(connection, visibleVenueId, categoryId, "Сок", available = false),
            )
        }

    private fun insertUser(
        connection: Connection,
        userId: Long,
    ) {
        connection.prepareStatement(
            "INSERT INTO users (telegram_user_id, username, first_name, telegram_subject) VALUES (?, ?, ?, ?)",
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(4, userId)
            statement.setString(2, "user$userId")
            statement.setString(3, "User $userId")
            statement.executeUpdate()
        }
    }

    private fun insertVenue(
        connection: Connection,
        name: String,
        status: String,
    ): Long =
        connection.prepareStatement(
            "INSERT INTO venues (name, city, address, status) VALUES (?, 'Москва', 'Тверская, 1', ?)",
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setString(1, name)
            statement.setString(2, status)
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                keys.next()
                keys.getLong(1)
            }
        }

    private fun insertCategory(
        connection: Connection,
        venueId: Long,
    ): Long =
        connection.prepareStatement(
            "INSERT INTO menu_categories (venue_id, name) VALUES (?, 'Кальяны')",
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                keys.next()
                keys.getLong(1)
            }
        }

    private fun insertItem(
        connection: Connection,
        venueId: Long,
        categoryId: Long,
        name: String,
        available: Boolean,
    ): Long =
        connection.prepareStatement(
            "INSERT INTO menu_items (venue_id, category_id, name, price_minor, currency, is_available) " +
                "VALUES (?, ?, ?, 1000, 'RUB', ?)",
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, categoryId)
            statement.setString(3, name)
            statement.setBoolean(4, available)
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                keys.next()
                keys.getLong(1)
            }
        }

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long,
    ): String {
        val tokenConfig =
            SessionTokenConfig(
                jwtSecret = config.property("api.session.jwtSecret").getString(),
                issuer = config.property("api.session.issuer").getString(),
                audience = config.property("api.session.audience").getString(),
                ttlSeconds = config.property("api.session.ttlSeconds").getString().toLong(),
            )
        return SessionTokenService(tokenConfig).issueToken(userId).token
    }

    private data class FavoritesRouteFixture(
        val visibleVenueId: Long,
        val availableItemId: Long,
        val unavailableItemId: Long,
    )

    private companion object {
        const val GUEST_ONE = 1001L
        const val GUEST_TWO = 1002L
    }
}
