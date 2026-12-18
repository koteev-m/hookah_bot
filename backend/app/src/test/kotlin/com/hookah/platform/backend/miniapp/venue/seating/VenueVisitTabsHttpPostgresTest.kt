package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.guest.api.CreateSharedTabRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateTabInviteRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateTabInviteResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabDto
import com.hookah.platform.backend.miniapp.guest.api.GuestTabInviteTarget
import com.hookah.platform.backend.miniapp.guest.api.GuestTabResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabSharePreview
import com.hookah.platform.backend.miniapp.guest.api.GuestTabShareRequest
import com.hookah.platform.backend.miniapp.guest.api.GuestTabsResponse
import com.hookah.platform.backend.miniapp.guest.api.JoinTabRequest
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

class VenueVisitTabsHttpPostgresTest {
    @Test
    fun `seated visit supports independent shared and staff-only anonymous bills with durable replay`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application { moduleWithOverrides(ModuleOverrides(seatingClock = seatingClock)) }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (otherVenue, _) = seedSeating(ds)
                val guest = 1003L
                val otherGuest = 1004L
                ds.connection.use { c ->
                    c.write("INSERT INTO users(telegram_user_id,telegram_subject) VALUES (?,?)", otherGuest, otherGuest)
                    c.write(
                        "INSERT INTO venue_subscriptions(venue_id,status,paid_start) " +
                            "VALUES (?, 'ACTIVE', CURRENT_TIMESTAMP)",
                        venue,
                    )
                    c.write("UPDATE table_tokens SET token='split-bills-qr' WHERE table_id=? AND is_active", tables[0])
                }

                suspend fun request(
                    path: String,
                    actor: Long,
                    body: String? = null,
                    expected: HttpStatusCode = HttpStatusCode.OK,
                ): String {
                    val token = tokens.issueToken(actor).token
                    val response =
                        if (body == null) {
                            client.get(path) { bearerAuth(token) }
                        } else {
                            client.post(path) {
                                bearerAuth(token)
                                contentType(ContentType.Application.Json)
                                setBody(body)
                            }
                        }
                    return response.bodyAsText().also { assertEquals(expected, response.status, "$path: $it") }
                }

                suspend fun hall(command: SeatingCommand): SeatingResult =
                    seatingJson.decodeFromString(
                        request("/api/venue/$venue/hall/commands", STAFF, seatingJson.encodeToString(command)),
                    )

                val arrived = hall(cmd("ARRIVE_WALK_IN").copy(partySize = 3))
                val staffTabs = "/api/venue/visits/${arrived.id}/tabs?venueId=$venue"
                val anonymousRequest = """{"requestId":"anonymous-request-0001"}"""
                request(staffTabs, STAFF, anonymousRequest, HttpStatusCode.NotFound)
                hall(cmd("SEAT").copy(id = arrived.id, tableId = tables[0]))
                val state = seatingJson.decodeFromString<HallState>(request("/api/venue/$venue/hall", STAFF))
                val session = state.visits.single().seating!!.tableSessionId
                ds.connection.use { c ->
                    GuestTabsRepository(ds).ensurePersonalTab(c, venue, session, guest)
                    GuestTabsRepository(ds).ensurePersonalTab(c, venue, session, otherGuest)
                }

                val anonymous =
                    coroutineScope {
                        val first = async { request(staffTabs, STAFF, anonymousRequest) }
                        val second = async { request(staffTabs, STAFF, anonymousRequest) }
                        first.await().also { assertEquals(it, second.await()) }
                    }
                val anonymousTab = Json.parseToJsonElement(anonymous).jsonObject
                val anonymousId = anonymousTab.getValue("tabId").jsonPrimitive.content.toLong()
                assertEquals("ANONYMOUS", anonymousTab.getValue("type").jsonPrimitive.content)
                assertEquals("Гость 1", anonymousTab.getValue("label").jsonPrimitive.content)
                val staffVisible =
                    Json.parseToJsonElement(request(staffTabs, STAFF)).jsonObject.getValue("tabs").jsonArray
                assertEquals(
                    anonymousTab,
                    staffVisible.single {
                        it.jsonObject.getValue("type").jsonPrimitive.content == "ANONYMOUS"
                    }.jsonObject,
                )
                request(staffTabs, guest, expected = HttpStatusCode.Forbidden)
                request(staffTabs, guest, anonymousRequest, HttpStatusCode.Forbidden)
                request(
                    staffTabs.replace("venueId=$venue", "venueId=$otherVenue"),
                    STAFF,
                    expected = HttpStatusCode.NotFound,
                )
                request(
                    "/api/guest/order/active?tableToken=split-bills-qr&tableSessionId=$session&tabId=$anonymousId",
                    guest,
                    expected = HttpStatusCode.Forbidden,
                )
                request(
                    staffTabs,
                    STAFF,
                    """{"requestId":"anonymous-request-0001","label":"Иное"}""",
                    HttpStatusCode.Conflict,
                )

                suspend fun shared(
                    key: String,
                    actor: Long = guest,
                    label: String? = null,
                ): GuestTabDto =
                    Json.decodeFromString<GuestTabResponse>(
                        request(
                            "/api/guest/tabs/shared",
                            actor,
                            Json.encodeToString(CreateSharedTabRequest(session, "0", key, label)),
                        ),
                    ).tab

                val first =
                    coroutineScope {
                        val one = async { shared("shared-request-0001", label = "Компания А") }
                        val two = async { shared("shared-request-0001", label = "Компания А") }
                        one.await().also { assertEquals(it, two.await()) }
                    }
                assertEquals("Компания А", first.label)
                request(
                    "/api/guest/tabs/shared",
                    guest,
                    Json.encodeToString(CreateSharedTabRequest(session, "0", "shared-request-0002")),
                    HttpStatusCode.Conflict,
                )
                assertEquals(first, shared("shared-request-0001", label = "Компания А"))
                request(
                    "/api/guest/tabs/shared",
                    guest,
                    Json.encodeToString(CreateSharedTabRequest(session, "0", "shared-request-0001", "Иное")),
                    HttpStatusCode.Conflict,
                )
                val otherSource =
                    Json.decodeFromString<GuestTabsResponse>(
                        request("/api/guest/tabs?table_session_id=$session", otherGuest),
                    ).tabs.single().id
                val address = GuestTabShareRequest(session, "0", otherSource)
                val preview =
                    Json.decodeFromString<GuestTabSharePreview>(
                        request("/api/guest/tabs/share-preview", otherGuest, Json.encodeToString(address)),
                    )
                assertEquals(null, preview.orderId)
                assertEquals(0L, preview.totalMinor)
                val confirmation = Json.encodeToString(address.copy(expectedVersion = preview.version, consent = true))

                suspend fun race(
                    path: String,
                    body: String,
                ): HttpStatusCode =
                    client.post("/api/guest/tabs/$path") {
                        bearerAuth(tokens.issueToken(otherGuest).token)
                        contentType(ContentType.Application.Json)
                        setBody(body)
                    }.status

                val outcomes =
                    coroutineScope {
                        val convert = async { race("share", confirmation) }
                        val create =
                            async {
                                val body = CreateSharedTabRequest(session, "0", "shared-request-0003")
                                race("shared", Json.encodeToString(body))
                            }
                        listOf(convert.await(), create.await())
                    }
                assertEquals(listOf(200, 409), outcomes.map { it.value }.sorted())
                val winner =
                    if (outcomes.first() == HttpStatusCode.OK) {
                        Json.decodeFromString<GuestTabResponse>(
                            request("/api/guest/tabs/share", otherGuest, confirmation),
                        ).tab
                    } else {
                        shared("shared-request-0003", otherGuest)
                    }
                val other =
                    Json.decodeFromString<GuestTabsResponse>(
                        request("/api/guest/tabs?table_session_id=$session", otherGuest),
                    ).tabs.single { it.type == "SHARED" }
                assertEquals(winner.id, other.id)
                assertNotEquals(first.id, other.id)
                val invite =
                    Json.decodeFromString<CreateTabInviteResponse>(
                        request(
                            "/api/guest/tabs/${other.id}/invite",
                            otherGuest,
                            Json.encodeToString(CreateTabInviteRequest(session, expectedVisitGeneration = "0")),
                        ),
                    )
                val target =
                    Json.decodeFromString<GuestTabInviteTarget>(
                        request(
                            "/api/guest/tabs/join-target",
                            guest,
                            Json.encodeToString(JoinTabRequest(session, invite.token, expectedVisitGeneration = "0")),
                        ),
                    )
                request(
                    "/api/guest/tabs/join",
                    guest,
                    Json.encodeToString(
                        JoinTabRequest(session, invite.token, true, target.inviteId, target.tabId, "0"),
                    ),
                )
                ds.connection.use { c ->
                    val orderId =
                        c.insert(
                            "INSERT INTO orders (venue_id,table_id,table_session_id,status) VALUES (?,?,?,'ACTIVE')",
                            venue,
                            tables[0],
                            session,
                        )
                    c.write(
                        "INSERT INTO order_tab_settlement_locks (order_id,tab_id) VALUES (?,?),(?,?)",
                        orderId,
                        other.id,
                        orderId,
                        anonymousId,
                    )
                }
                val visible =
                    Json.decodeFromString<GuestTabsResponse>(
                        request("/api/guest/tabs?table_session_id=$session", guest),
                    ).tabs
                assertEquals(
                    setOf(first.id, other.id),
                    visible.filter { it.type == "SHARED" }.map { it.id }.toSet(),
                )
                assertEquals(1, visible.count { it.type == "PERSONAL" })
                assertEquals(false, visible.any { it.id == anonymousId })
                assertEquals(true, visible.single { it.id == first.id }.canAddItems)
                assertEquals(false, visible.single { it.id == other.id }.canAddItems)
                assertEquals(2, visible.single { it.id == other.id }.memberCount)
                val frozen = Json.parseToJsonElement(request(staffTabs, STAFF, anonymousRequest)).jsonObject
                assertEquals("false", frozen.getValue("canAddItems").jsonPrimitive.content)
                ds.connection.use { c ->
                    assertEquals(
                        1,
                        c.rows("SELECT COUNT(*) FROM tab WHERE type='ANONYMOUS' AND owner_user_id IS NULL") {
                            it.getInt(1)
                        }.single(),
                    )
                    assertEquals(
                        1,
                        c.rows("SELECT COUNT(*) FROM audit_log WHERE action='ANONYMOUS_TAB_CREATED'") {
                            it.getInt(1)
                        }.single(),
                    )
                }
            }
        }
}
