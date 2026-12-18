package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.guest.api.ActiveOrderResponse
import com.hookah.platform.backend.miniapp.guest.api.AddBatchItemDto
import com.hookah.platform.backend.miniapp.guest.api.AddBatchRequest
import com.hookah.platform.backend.miniapp.guest.api.AddBatchResponse
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewRequest
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewResponse
import com.hookah.platform.backend.miniapp.guest.api.CreatePersonalTabRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateSharedTabRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateTabInviteRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateTabInviteResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabInviteTarget
import com.hookah.platform.backend.miniapp.guest.api.GuestTabResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabSharePreview
import com.hookah.platform.backend.miniapp.guest.api.GuestTabShareRequest
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferContext
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferDecision
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferJoined
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferList
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferPreview
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferScope
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferStart
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferView
import com.hookah.platform.backend.miniapp.guest.api.GuestTabsResponse
import com.hookah.platform.backend.miniapp.guest.api.JoinTabRequest
import com.hookah.platform.backend.miniapp.guest.api.TableResolveResponse
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.guest.db.TableSessionRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitRepository
import com.hookah.platform.backend.miniapp.guest.db.previewTabShare
import com.hookah.platform.backend.miniapp.guest.db.sharePersonalTab
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.session.StaffWorkSessions
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingPaymentInput
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingReport
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepository
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingState
import com.hookah.platform.backend.miniapp.venue.seating.HallState
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.cmd
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.seatingClock
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.db.LoyaltyProgramStatus
import com.hookah.platform.backend.telegram.db.LoyaltyRepository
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
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.time.Clock
import java.time.Duration
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class GuestTabSharingPostgresTest {
    @Test
    fun `QR personal sharing and merge preserve the order and require fresh consent to the exact bills`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(
                        seatingClock = seatingClock,
                        tableSessionCleanupEnabled = false,
                        enableCheckoutOutboxInTests = true,
                    ),
                )
            }
            val auth = SessionTokenService(SessionTokenConfig.from(config, "test"))
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val table = tables.first()
                val guest = 1003L
                val other = 1004L
                val item =
                    ds.connection.use { c ->
                        c.write("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (?,?)", other, other)
                        c.write("UPDATE venues SET staff_chat_id=-601 WHERE id=?", venue)
                        c.write(
                            "INSERT INTO venue_subscriptions(venue_id,status,paid_start) VALUES (?,'ACTIVE',now())",
                            venue,
                        )
                        c.write("UPDATE table_tokens SET token='sharing-qr' WHERE table_id=? AND is_active", table)
                        val category = c.insert("INSERT INTO menu_categories(venue_id,name) VALUES (?,'Tea')", venue)
                        c.insert(
                            "INSERT INTO menu_items(venue_id,category_id,name,price_minor) VALUES (?,?,'Tea',100)",
                            venue,
                            category,
                        )
                    }

                val loyalty = LoyaltyRepository(ds)
                val program = loyalty.createProgram(venue, 10, OWNER)
                loyalty.setProgramStatus(venue, program.id, LoyaltyProgramStatus.ACTIVE)

                suspend fun request(
                    path: String,
                    body: String? = null,
                    actor: Long = guest,
                    expected: HttpStatusCode = HttpStatusCode.OK,
                ): String {
                    val jwt = auth.issueToken(actor).token
                    val response =
                        if (body == null) {
                            client.get("/api/guest/$path") { bearerAuth(jwt) }
                        } else {
                            client.post("/api/guest/$path") {
                                bearerAuth(jwt)
                                contentType(ContentType.Application.Json)
                                setBody(body)
                            }
                        }
                    assertEquals(expected, response.status, path.substringBefore('?'))
                    return response.bodyAsText()
                }

                val scan = "table/resolve?tableToken=sharing-qr&resolveMode=create"
                val session = Json.decodeFromString<TableResolveResponse>(request(scan)).tableSessionId
                request(scan, actor = other)
                val tabs = "tabs?table_session_id=$session"
                val personal = Json.decodeFromString<GuestTabsResponse>(request(tabs)).tabs.single()
                assertFalse(personal.hasPersonalItems)
                val source = personal.id
                val foreign = Json.decodeFromString<GuestTabsResponse>(request(tabs, actor = other)).tabs.single().id
                val address = GuestTabShareRequest(session, "0", source)
                val forbidden = HttpStatusCode.Forbidden
                val conflict = HttpStatusCode.Conflict

                suspend fun preview(
                    input: GuestTabShareRequest,
                    expected: HttpStatusCode = HttpStatusCode.OK,
                ) = request("tabs/share-preview", Json.encodeToString(input), expected = expected)

                suspend fun confirm(
                    input: GuestTabShareRequest,
                    expected: HttpStatusCode = HttpStatusCode.OK,
                ) = request("tabs/share", Json.encodeToString(input), expected = expected)

                suspend fun checked(input: GuestTabShareRequest): GuestTabShareRequest {
                    val result = Json.decodeFromString<GuestTabSharePreview>(preview(input))
                    return input.copy(
                        expectedOrderId = result.orderId,
                        expectedVersion = result.version,
                        consent = true,
                    )
                }

                val cart =
                    CartPreviewRequest(
                        "sharing-qr",
                        session,
                        source,
                        listOf(AddBatchItemDto(itemId = item, qty = 1)),
                        expectedVisitGeneration = "0",
                    )

                suspend fun send(
                    tabId: Long,
                    key: String,
                ): AddBatchResponse {
                    val payload = Json.encodeToString(cart.copy(tabId = tabId))
                    val price = Json.decodeFromString<CartPreviewResponse>(request("order/preview", payload)).preview
                    val body =
                        AddBatchRequest(
                            "sharing-qr",
                            session,
                            tabId,
                            key,
                            cart.items,
                            expectedVisitGeneration = "0",
                            previewFingerprint = price.pricingFingerprint,
                        )
                    return Json.decodeFromString(request("order/add-batch", Json.encodeToString(body)))
                }

                val beforeOrder = checked(address)
                assertEquals(null, beforeOrder.expectedOrderId)
                preview(address.copy(personalTabId = foreign), forbidden)
                val otherAddress = Json.encodeToString(address.copy(personalTabId = foreign))
                val emptyBefore = request("tabs/share-preview", otherAddress, other)
                val first = send(source, "personal-before-share")
                val order = first.orderId
                assertEquals(emptyBefore, request("tabs/share-preview", otherAddress, other))
                confirm(beforeOrder, conflict)
                assertTrue(Json.decodeFromString<GuestTabsResponse>(request(tabs)).tabs.single().hasPersonalItems)
                val neighbor =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO order_batches(order_id,tab_id,source,status,author_user_id,guest_comment) " +
                                "VALUES (?,?,'CHAT','DELIVERED',?,'Synthetic')",
                            order,
                            foreign,
                            other,
                        )
                    }
                preview(address, conflict)
                ds.connection.use { c ->
                    c.write("UPDATE order_batches SET status='REJECTED' WHERE id=?", neighbor)
                }
                assertEquals(emptyBefore, request("tabs/share-preview", otherAddress, other))
                ds.connection.use { c ->
                    c.write("UPDATE order_batches SET status='DELIVERED' WHERE id=?", neighbor)
                }
                val separateOther =
                    Json.decodeFromString<GuestTabResponse>(
                        request(
                            "tabs/shared",
                            Json.encodeToString(CreateSharedTabRequest(session, "0", "neighbor-independent")),
                            other,
                        ),
                    ).tab
                request("order/preview", Json.encodeToString(cart.copy(tabId = separateOther.id)), other, conflict)
                ds.connection.use { c ->
                    c.write("UPDATE order_batches SET status='REJECTED' WHERE id=?", neighbor)
                    c.write(
                        "INSERT INTO order_batches(order_id,tab_id,source,status,author_user_id) " +
                            "VALUES (?,?,'CHAT','REJECTED',?)",
                        order,
                        source,
                        guest,
                    )
                }
                val stale = checked(address)
                confirm(stale.copy(consent = false), HttpStatusCode.BadRequest)
                confirm(stale.copy(expectedVisitGeneration = "1"), conflict)
                confirm(stale.copy(expectedOrderId = order + 1), conflict)
                request("tabs/share", Json.encodeToString(stale), other, forbidden)
                val staffBatch =
                    ds.connection.use { c ->
                        val batch =
                            c.insert(
                                "INSERT INTO order_batches(order_id,tab_id,source,status) " +
                                    "VALUES (?,?,'STAFF','DELIVERED')",
                                order,
                                source,
                            )
                        c.write(
                            "INSERT INTO order_batch_items(order_batch_id,menu_item_id,qty,item_name_snapshot," +
                                "base_unit_price_minor_snapshot,currency_snapshot,discount_percent) " +
                                "VALUES (?,?,2,'Staff tea',100,'RUB',10)",
                            batch,
                            item,
                        )
                        batch
                    }
                confirm(stale, conflict)
                assertEquals(1, Json.decodeFromString<GuestTabsResponse>(request(tabs)).tabs.size)
                val snapshot = Json.decodeFromString<GuestTabSharePreview>(preview(address))
                assertTrue(snapshot.includesStaffItems)
                assertEquals(280L, snapshot.totalMinor)
                assertEquals(20L, snapshot.personalItems.single { it.name == "Staff tea" }.discountMinor)
                assertFalse(snapshot.version == stale.expectedVersion)
                val current = checked(address)
                val shared =
                    coroutineScope {
                        val retries = List(2) { async { confirm(current) } }.map { it.await() }
                        assertEquals(retries.first(), retries.last())
                        Json.decodeFromString<GuestTabResponse>(retries.first()).tab
                    }
                assertNotEquals(source, shared.id)
                assertEquals(
                    listOf(shared.copy(memberCount = 1)),
                    Json.decodeFromString<GuestTabsResponse>(request(tabs)).tabs,
                )
                val exact = "order/active?tableToken=sharing-qr&tableSessionId=$session&tabId="
                request(exact + source, expected = forbidden)
                request(exact + shared.id, actor = other, expected = forbidden)
                request("order/preview", Json.encodeToString(cart), expected = forbidden)
                val old =
                    AddBatchRequest(
                        "sharing-qr",
                        session,
                        source,
                        "stale-tab",
                        cart.items,
                        expectedVisitGeneration = "0",
                    )
                request("order/add-batch", Json.encodeToString(old), expected = forbidden)
                val next =
                    Json.decodeFromString<GuestTabResponse>(
                        request("tabs/personal", Json.encodeToString(CreatePersonalTabRequest(session, "0"))),
                    ).tab
                assertNotEquals(source, next.id)
                val second = send(next.id, "next-before-merge")
                assertEquals(order, second.orderId)
                val merge = address.copy(personalTabId = next.id, sharedTabId = shared.id)
                val beforeJoin = checked(merge)
                preview(merge.copy(sharedTabId = null), conflict)
                preview(merge.copy(sharedTabId = separateOther.id), forbidden)
                val opened =
                    request("tabs/shared", Json.encodeToString(CreateSharedTabRequest(session, "0")))
                assertEquals(shared.id, Json.decodeFromString<GuestTabResponse>(opened).tab.id)
                val untouched = Json.decodeFromString<ActiveOrderResponse>(request(exact + next.id)).order
                assertEquals(100L, untouched?.finalPayableTotalMinor)

                suspend fun verifySeparateVisits(invite: JoinTabRequest) {
                    val neighbor = 1005L
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO users(telegram_user_id, telegram_subject) VALUES (?,?)",
                            neighbor,
                            neighbor,
                        )
                        c.write(
                            "UPDATE table_tokens SET token='other-qr' WHERE table_id=? AND is_active",
                            tables.last(),
                        )
                    }

                    suspend fun scanNeighbor(): Long =
                        Json.decodeFromString<TableResolveResponse>(
                            request("table/resolve?tableToken=other-qr&resolveMode=create", actor = neighbor),
                        ).tableSessionId

                    suspend fun rejectAt(
                        otherSession: Long,
                        invitation: JoinTabRequest,
                    ) {
                        val body = Json.encodeToString(invitation.copy(tableSessionId = otherSession))
                        for (route in listOf("tabs/join-target", "tabs/join")) {
                            request(route, body, neighbor, HttpStatusCode.NotFound)
                        }
                    }

                    val firstVisit = scanNeighbor()
                    rejectAt(firstVisit, invite)
                    val group =
                        Json.decodeFromString<GuestTabResponse>(
                            request(
                                "tabs/shared",
                                Json.encodeToString(CreateSharedTabRequest(firstVisit, "0")),
                                neighbor,
                            ),
                        ).tab
                    val ownInvite =
                        Json.decodeFromString<CreateTabInviteResponse>(
                            request(
                                "tabs/${group.id}/invite",
                                Json.encodeToString(CreateTabInviteRequest(firstVisit, expectedVisitGeneration = "0")),
                                neighbor,
                            ),
                        )
                    val old = JoinTabRequest(firstVisit, ownInvite.token, expectedVisitGeneration = "0")
                    val prior =
                        Json.decodeFromString<GuestTabInviteTarget>(
                            request("tabs/join-target", Json.encodeToString(old), neighbor),
                        )
                    ds.connection.use { c ->
                        c.write("UPDATE table_sessions SET status='CLOSED', ended_at=now() WHERE id=?", firstVisit)
                    }
                    val newVisit = scanNeighbor()
                    assertNotEquals(firstVisit, newVisit)
                    rejectAt(newVisit, old.copy(consent = true, inviteId = prior.inviteId, expectedTabId = group.id))
                }

                suspend fun verifyInvitation() {
                    val invite =
                        Json.decodeFromString<CreateTabInviteResponse>(
                            request(
                                "tabs/${shared.id}/invite",
                                Json.encodeToString(CreateTabInviteRequest(session, expectedVisitGeneration = "0")),
                            ),
                        )
                    val join = JoinTabRequest(session, invite.token, expectedVisitGeneration = "0")
                    val target =
                        Json.decodeFromString<GuestTabInviteTarget>(
                            request("tabs/join-target", Json.encodeToString(join), other),
                        )
                    val accepted = join.copy(consent = true, inviteId = target.inviteId, expectedTabId = shared.id)
                    verifySeparateVisits(accepted)
                    val consent = Json.encodeToString(accepted)
                    val before = Json.decodeFromString<GuestTabsResponse>(request(tabs, actor = other)).tabs
                    val wrongTarget = join.copy(consent = true, inviteId = target.inviteId, expectedTabId = next.id)
                    request("tabs/join", Json.encodeToString(wrongTarget), other, HttpStatusCode.NotFound)
                    assertEquals(before, Json.decodeFromString<GuestTabsResponse>(request(tabs, actor = other)).tabs)
                    coroutineScope {
                        val simultaneous = List(2) { async { request("tabs/join", consent, other) } }
                        simultaneous.forEach { it.await() }
                    }
                    repeat(2) {
                        request("tabs/join", consent, other)
                        val available = Json.decodeFromString<GuestTabsResponse>(request(tabs, actor = other)).tabs
                        assertEquals(
                            before.map { it.id }.sorted(),
                            available.filterNot { it.id == shared.id }.map { it.id }.sorted(),
                        )
                        assertEquals(2, available.single { it.id == shared.id }.memberCount)
                        val visible = request(exact + shared.id, actor = other)
                        val group = assertNotNull(Json.decodeFromString<ActiveOrderResponse>(visible).order)
                        assertEquals(280L, group.finalPayableTotalMinor)
                        assertEquals(setOf(first.batchId, staffBatch), group.batches.map { it.batchId }.toSet())
                        request(exact + next.id, actor = other, expected = forbidden)
                        request(exact + foreign, expected = forbidden)
                        val own = request(exact + next.id)
                        assertEquals(untouched, Json.decodeFromString<ActiveOrderResponse>(own).order)
                    }
                    ds.connection.use { c ->
                        c.write(
                            "UPDATE tab_invite SET expires_at=now() - interval '1 hour' WHERE id=?",
                            target.inviteId.toLong(),
                        )
                    }
                    request("tabs/join-target", Json.encodeToString(join), other, HttpStatusCode.NotFound)
                    request("tabs/join", consent, other, HttpStatusCode.NotFound)
                    request(exact + shared.id, actor = other)
                }

                verifyInvitation()
                confirm(beforeJoin, conflict)
                request(
                    "tabs/share-preview",
                    Json.encodeToString(merge.copy(personalTabId = foreign)),
                    other,
                    forbidden,
                )
                val joined = Json.decodeFromString<GuestTabSharePreview>(preview(merge))
                assertEquals(1, joined.otherMemberCount)
                assertEquals(380L, joined.totalMinor)
                val mergeConsent = checked(merge)
                val later = send(shared.id, "shared-after-preview")
                confirm(mergeConsent, conflict)
                val valid = checked(merge)
                confirm(valid.copy(sharedTabId = null), conflict)
                assertEquals(shared, Json.decodeFromString<GuestTabResponse>(confirm(valid)).tab)
                assertEquals(shared, Json.decodeFromString<GuestTabResponse>(confirm(valid)).tab)
                confirm(valid.copy(sharedTabId = null), conflict)
                val view = request(exact + shared.id, actor = other)
                val active = assertNotNull(Json.decodeFromString<ActiveOrderResponse>(view).order)
                assertEquals(order, active.orderId)
                assertEquals(480L, active.finalPayableTotalMinor)
                assertEquals(
                    setOf(first.batchId, staffBatch, second.batchId, later.batchId),
                    active.batches.map { it.batchId }.toSet(),
                )
                ds.connection.use { c ->
                    assertEquals(
                        listOf("STAFF", "DELIVERED", null, "2", "100", "10"),
                        c.rows(
                            "SELECT b.source,b.status,b.author_user_id,i.qty,i.base_unit_price_minor_snapshot," +
                                "i.discount_percent FROM order_batches b JOIN order_batch_items i " +
                                "ON i.order_batch_id=b.id WHERE b.id=?",
                            staffBatch,
                        ) { row -> (1..6).map { row.getString(it) } }.single(),
                    )
                    assertEquals(
                        2,
                        c.rows("SELECT count(*) FROM audit_log WHERE action='PERSONAL_TAB_SHARED'") {
                            it.getInt(1)
                        }.single(),
                    )
                    for (name in listOf("loyalty_redemptions", "loyalty_paid_units", "order_promotion_applications")) {
                        assertEquals(0, c.rows("SELECT count(*) FROM $name") { it.getInt(1) }.single())
                    }
                    assertEquals(3, c.rows("SELECT count(*) FROM guest_batch_idempotency") { it.getInt(1) }.single())
                    c.write(
                        "UPDATE order_batches SET status='DELIVERED' WHERE order_id=? AND status<>'REJECTED'",
                        order,
                    )
                    c.write(
                        "UPDATE order_batch_items SET fulfilled_at=now(),fulfilled_by_user_id=?," +
                            "loyalty_semantic_type_snapshot='HOOKAH' WHERE order_batch_id IN " +
                            "(SELECT id FROM order_batches WHERE order_id=?)",
                        OWNER,
                        order,
                    )
                }
                request(
                    "tabs/shared",
                    Json.encodeToString(CreateSharedTabRequest(session, "0", "independent-bill-001")),
                    expected = conflict,
                )
                val third =
                    Json.decodeFromString<GuestTabResponse>(
                        request("tabs/personal", Json.encodeToString(CreatePersonalTabRequest(session, "0"))),
                    ).tab
                send(third.id, "eligible-for-merge")
                val review = checked(merge.copy(personalTabId = third.id))
                // An earlier client could create two active shared bills. Neither is an implicit destination.
                val duplicate =
                    ds.connection.use { c ->
                        val id =
                            c.insert(
                                "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) VALUES (?,?,'SHARED',?)",
                                venue,
                                session,
                                guest,
                            )
                        c.write("INSERT INTO tab_member(tab_id,user_id,role) VALUES (?,?,'OWNER')", id, guest)
                        id
                    }
                preview(review.copy(sharedTabId = null), conflict)
                request("tabs/shared", Json.encodeToString(CreateSharedTabRequest(session, "0")), expected = conflict)
                val selection = review.copy(sharedTabId = duplicate)
                val explicit = Json.decodeFromString<GuestTabSharePreview>(preview(selection))
                assertEquals(100L, explicit.totalMinor)
                assertEquals(duplicate, explicit.sharedTabId)
                val accounting = AccountingRepository(ds)
                val shift = assertNotNull(accounting.state(venue, OWNER).current)
                val freeze =
                    AccountingCommand(
                        requestId = "freeze-shared-qr-account",
                        action = "FREEZE_TAB",
                        shiftId = shift.shiftId,
                        saleId = "order:$order",
                        tabId = shared.id,
                        expectedTabVersion = 0,
                        expectedTabPayableMinor = 480,
                        expectedTabLines = shift.sales.single().lines.filter { it.tabId == shared.id },
                    )
                accounting.execute(venue, OWNER, freeze)
                confirm(review, conflict)
                preview(review.copy(sharedTabId = null), conflict)
                request("tabs/shared", Json.encodeToString(CreateSharedTabRequest(session, "0")), expected = conflict)
                val partial =
                    freeze.copy(
                        requestId = "partial-shared-qr-account",
                        action = "PAY",
                        expectedTabVersion = 1,
                        expectedTabPayableMinor = null,
                        expectedTabLines = null,
                        paymentMethod = "CASH",
                        amountMinor = 100,
                    )
                val paid = accounting.execute(venue, OWNER, partial)
                assertEquals(100L, paid.sales.single().paid)
                confirm(review, conflict)
                assertTrue(Json.decodeFromString<GuestTabsResponse>(request(tabs)).tabs.any { it.id == third.id })
                accounting.execute(
                    venue,
                    OWNER,
                    partial.copy(requestId = "finish-shared-qr-account", expectedTabVersion = 2, amountMinor = 380),
                )
                confirm(review, conflict)
                ds.connection.use { c ->
                    // Three attributed guest units, no second accrual or credit for staff-entered items.
                    assertEquals(
                        listOf(first.batchId, second.batchId, later.batchId).sorted(),
                        c.rows("SELECT batch_id FROM loyalty_paid_units WHERE active ORDER BY batch_id") {
                            it.getLong(1)
                        },
                    )
                }
                verifyStaffHistory(ds, venue, tables[1], item)
                val original =
                    assertNotNull(Json.decodeFromString<ActiveOrderResponse>(request(exact + third.id)).order)
                assertEquals(100L, original.finalPayableTotalMinor)
            }
        }

    @Test
    fun `approved transfer preserves both guest authors and one sale through payment`() = transferScenario("APPROVE")

    @Test
    fun `declined transfer leaves the personal bill and common ordering available`() = transferScenario("DECLINE")

    @Test
    fun `withdrawn and expired requests cannot be applied`() = transferScenario("WITHDRAW")

    @Test
    fun `a frozen or changed source cannot be transferred`() = transferScenario("BLOCKED")

    @Test
    fun `legacy join with an existing personal order never creates a transfer`() = transferScenario("NO_TRANSFER")

    @Test
    fun `concurrent proposals and payment serialize with approval`() = transferScenario("RACE")

    @Test
    fun `platform guest context rotation revokes pending proposal visibility`() = transferScenario("PLATFORM")

    @Test
    fun `an isolated extension charge cannot be moved to an empty receiving bill`() = transferScenario("CHARGE")

    private fun transferScenario(outcome: String) =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            if (outcome == "PLATFORM") config.put("platform.ownerUserId", "1004")
            environment { this.config = config }
            application {
                moduleWithOverrides(ModuleOverrides(seatingClock = seatingClock, tableSessionCleanupEnabled = false))
            }
            val auth = SessionTokenService(SessionTokenConfig.from(config, "test"))
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val table = tables.first()
                val organizer = 1003L
                val friend = 1004L
                val third = 1005L
                val menu =
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO users(telegram_user_id,telegram_subject) VALUES (?,?),(?,?)",
                            friend,
                            friend,
                            third,
                            third,
                        )
                        c.write(
                            "INSERT INTO venue_subscriptions(venue_id,status,paid_start) VALUES (?,'ACTIVE',now())",
                            venue,
                        )
                        c.write("UPDATE table_tokens SET token='transfer-qr' WHERE table_id=? AND is_active", table)
                        val category = c.insert("INSERT INTO menu_categories(venue_id,name) VALUES (?,'Drinks')", venue)
                        listOf(
                            "Tea" to 330000L,
                            "Food" to (if (outcome == "APPROVE") 90000L else 170000L),
                            "Mors" to 20000L,
                            "Staff drink" to 70000L,
                        ).map { (name, price) ->
                            c.insert(
                                "INSERT INTO menu_items(venue_id,category_id,name,price_minor) VALUES (?,?,?,?)",
                                venue,
                                category,
                                name,
                                price,
                            )
                        }
                    }

                val (tea, food, mors) = menu
                val ownerWork =
                    assertNotNull(
                        StaffWorkSessions(ds, auth, Clock.systemUTC()).open(OWNER, "transfer-fixture-$outcome", null),
                    )

                suspend fun request(
                    path: String,
                    actor: Long,
                    body: String? = null,
                    status: HttpStatusCode = HttpStatusCode.OK,
                ): String {
                    val jwt =
                        if (path.startsWith("venue/")) {
                            assertEquals(OWNER, actor)
                            ownerWork.token
                        } else {
                            auth.issueToken(actor, generalOnly = true).token
                        }
                    val apiPath = if (path.startsWith("venue/")) "/api/$path" else "/api/guest/$path"
                    val response =
                        if (body == null) {
                            client.get(apiPath) { bearerAuth(jwt) }
                        } else {
                            client.post(apiPath) {
                                bearerAuth(jwt)
                                contentType(ContentType.Application.Json)
                                setBody(body)
                            }
                        }
                    val result = response.bodyAsText()
                    assertEquals(status, response.status, "$path: $result")
                    return result
                }

                val scan = "table/resolve?tableToken=transfer-qr&resolveMode=create"
                val session = Json.decodeFromString<TableResolveResponse>(request(scan, organizer)).tableSessionId
                if (outcome == "PLATFORM") {
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO telegram_chat_context(chat_id,user_id,venue_id,table_id,table_token," +
                                "table_session_id) " +
                                "VALUES (1004,1004,?,?,?,?)",
                            venue,
                            table,
                            "transfer-qr",
                            session,
                        )
                    }
                }
                request(scan, friend)
                request(scan, third)

                suspend fun tabs(actor: Long) =
                    Json.decodeFromString<GuestTabsResponse>(
                        request("tabs?table_session_id=$session", actor),
                    ).tabs
                val personal = tabs(organizer).single().id
                val friendTab = tabs(friend).single().id
                val scope = GuestTabTransferScope(session, "0")

                suspend fun order(
                    actor: Long,
                    tab: Long,
                    item: Long,
                    key: String,
                    comment: String? = null,
                ): AddBatchResponse {
                    val items = listOf(AddBatchItemDto(itemId = item, qty = 1))
                    val cart =
                        CartPreviewRequest(
                            "transfer-qr",
                            session,
                            tab,
                            items,
                            comment = comment,
                            expectedVisitGeneration = "0",
                        )
                    val preview =
                        Json.decodeFromString<CartPreviewResponse>(
                            request("order/preview", actor, Json.encodeToString(cart)),
                        )
                    return Json.decodeFromString(
                        request(
                            "order/add-batch",
                            actor,
                            Json.encodeToString(
                                AddBatchRequest(
                                    "transfer-qr",
                                    session,
                                    tab,
                                    key,
                                    items,
                                    comment = comment,
                                    expectedVisitGeneration = "0",
                                    previewFingerprint = preview.preview.pricingFingerprint,
                                ),
                            ),
                        ),
                    )
                }

                suspend fun active(
                    actor: Long,
                    tab: Long,
                ) = assertNotNull(
                    Json.decodeFromString<ActiveOrderResponse>(
                        request("order/active?tableToken=transfer-qr&tableSessionId=$session&tabId=$tab", actor),
                    ).order,
                )
                val first = order(organizer, personal, tea, "organizer-personal-order")
                val sharing = GuestTabShareRequest(session, "0", personal)
                val sharingPreview =
                    Json.decodeFromString<GuestTabSharePreview>(
                        request("tabs/share-preview", organizer, Json.encodeToString(sharing)),
                    )
                val shared =
                    Json.decodeFromString<GuestTabResponse>(
                        request(
                            "tabs/share",
                            organizer,
                            Json.encodeToString(
                                sharing.copy(
                                    expectedOrderId = sharingPreview.orderId,
                                    expectedVersion = sharingPreview.version,
                                    consent = true,
                                ),
                            ),
                        ),
                    ).tab.id
                val invite =
                    Json.decodeFromString<CreateTabInviteResponse>(
                        request(
                            "tabs/$shared/invite",
                            organizer,
                            Json.encodeToString(CreateTabInviteRequest(session, expectedVisitGeneration = "0")),
                        ),
                    )

                suspend fun context(actor: Long): GuestTabTransferContext {
                    val target =
                        Json.decodeFromString<GuestTabInviteTarget>(
                            request(
                                "tabs/join-target",
                                actor,
                                Json.encodeToString(
                                    JoinTabRequest(session, invite.token, expectedVisitGeneration = "0"),
                                ),
                            ),
                        )
                    return GuestTabTransferContext(session, "0", target.tabId, target.inviteId, invite.token)
                }

                suspend fun preview(
                    actor: Long,
                    ctx: GuestTabTransferContext,
                ) = Json.decodeFromString<GuestTabTransferPreview>(
                    request("tabs/transfer-preview", actor, Json.encodeToString(ctx)),
                )

                suspend fun requests(actor: Long) =
                    Json.decodeFromString<GuestTabTransferList>(
                        request("tabs/transfer-requests", actor, Json.encodeToString(scope)),
                    ).requests
                val thirdContext = context(third)
                assertEquals("EMPTY", preview(third, thirdContext).status)
                // Existing command is explicit membership only, even with the new storage installed.
                request(
                    "tabs/join",
                    third,
                    Json.encodeToString(
                        JoinTabRequest(
                            session,
                            invite.token,
                            true,
                            thirdContext.inviteId,
                            shared,
                            "0",
                        ),
                    ),
                )
                assertTrue(requests(third).isEmpty())

                val second = order(friend, friendTab, food, "friend-personal-order", "Private friend note")
                assertEquals(first.orderId, second.orderId)

                suspend fun hall() = Json.decodeFromString<HallState>(request("venue/$venue/hall", OWNER))
                val statusPath = "venue/orders/${first.orderId}/status?venueId=$venue"

                fun transition(
                    batch: Long,
                    tab: Long,
                    from: String,
                    to: String,
                ) = """{"batchId":$batch,"expectedTabId":$tab,"expectedStatus":"$from","nextStatus":"$to"}"""
                val staffBatch =
                    if (outcome == "APPROVE") {
                        val seat =
                            cmd("SEAT").copy(
                                tableId = table,
                                partySize = 3,
                                reconcileLegacySession = true,
                                expectedSessionId = session,
                            )
                        request("venue/$venue/hall/commands", OWNER, Json.encodeToString(seat))
                        val visit = hall().visits.single { it.seating?.tableSessionId == session }
                        val reply =
                            request(
                                "venue/visits/${visit.id}/order-submissions?venueId=$venue",
                                OWNER,
                                """{"requestId":"staff-source-before-transfer",
                                    "items":[{"itemId":${menu[3]},"qty":1}],"tabId":$friendTab}""",
                            )
                        val receipt = Json.parseToJsonElement(reply).jsonObject
                        assertEquals(first.orderId, receipt.getValue("orderId").jsonPrimitive.long)
                        receipt.getValue("batchId").jsonPrimitive.long
                    } else {
                        null
                    }
                val serviceCharge =
                    if (outcome == "APPROVE") {
                        request(statusPath, OWNER, transition(second.batchId, friendTab, "new", "accepted"))
                        request(statusPath, OWNER, transition(second.batchId, friendTab, "accepted", "delivered"))
                        ds.connection.use { c ->
                            c.insert(
                                "INSERT INTO order_service_charges(order_id,venue_id,table_session_id,tab_id," +
                                    "source,label,unit_price_minor,total_minor) " +
                                    "VALUES (?,?,?,?,'SHIFT_EXTENSION','Extension',10000,10000)",
                                first.orderId,
                                venue,
                                session,
                                friendTab,
                            )
                        }
                    } else {
                        null
                    }
                if (outcome == "CHARGE") {
                    val emptyTarget =
                        Json.decodeFromString<GuestTabResponse>(
                            request(
                                "tabs/shared",
                                third,
                                Json.encodeToString(CreateSharedTabRequest(session, "0", "third-empty-account")),
                            ),
                        ).tab.id
                    val emptyInvite =
                        Json.decodeFromString<CreateTabInviteResponse>(
                            request(
                                "tabs/$emptyTarget/invite",
                                third,
                                Json.encodeToString(CreateTabInviteRequest(session, expectedVisitGeneration = "0")),
                            ),
                        )
                    val emptyRef =
                        Json.decodeFromString<GuestTabInviteTarget>(
                            request(
                                "tabs/join-target",
                                friend,
                                Json.encodeToString(
                                    JoinTabRequest(session, emptyInvite.token, expectedVisitGeneration = "0"),
                                ),
                            ),
                        )
                    ds.connection.use { c ->
                        c.write("UPDATE order_batches SET status='REJECTED' WHERE id=?", second.batchId)
                        c.write(
                            "INSERT INTO order_service_charges(order_id,venue_id,table_session_id,tab_id," +
                                "source,label,unit_price_minor,total_minor) " +
                                "VALUES (?,?,?,?,'SHIFT_EXTENSION','Extension',170000,170000)",
                            first.orderId,
                            venue,
                            session,
                            friendTab,
                        )
                    }
                    val blocked =
                        preview(
                            friend,
                            GuestTabTransferContext(session, "0", emptyTarget, emptyRef.inviteId, emptyInvite.token),
                        )
                    assertEquals("BLOCKED", blocked.status)
                    assertEquals(true, blocked.canJoin)
                    assertTrue(blocked.reason.orEmpty().contains("сверки"))
                    assertTrue(requests(third).isEmpty())
                    ds.connection.use { c ->
                        assertEquals(
                            friendTab,
                            c.rows(
                                "SELECT tab_id FROM order_service_charges WHERE order_id=?",
                                first.orderId,
                            ) {
                                it.getLong(1)
                            }.single(),
                        )
                        assertEquals(
                            "ACTIVE",
                            c.rows("SELECT status FROM tab WHERE id=?", friendTab) { it.getString(1) }.single(),
                        )
                    }
                    return@use
                }
                val ctx = context(friend)
                val proposed = preview(friend, ctx)
                assertEquals("AVAILABLE", proposed.status)
                if (outcome == "APPROVE") {
                    val draft =
                        CartPreviewRequest(
                            "transfer-qr",
                            session,
                            friendTab,
                            listOf(AddBatchItemDto(itemId = mors, qty = 1)),
                            expectedVisitGeneration = "0",
                        )
                    val estimate =
                        Json.decodeFromString<CartPreviewResponse>(
                            request("order/preview", friend, Json.encodeToString(draft)),
                        )
                    assertEquals(20000L, estimate.preview.finalPayableTotalMinor)
                    assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                }
                if (outcome == "NO_TRANSFER") {
                    val (foreignVenue, foreignTables) = seedSeating(ds)
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO venue_subscriptions(venue_id,status,paid_start) VALUES (?,'ACTIVE',now())",
                            foreignVenue,
                        )
                        c.write(
                            "UPDATE table_tokens SET token='foreign-transfer-qr' WHERE table_id=? AND is_active",
                            foreignTables.first(),
                        )
                    }
                    val foreignSession =
                        Json.decodeFromString<TableResolveResponse>(
                            request("table/resolve?tableToken=foreign-transfer-qr&resolveMode=create", third),
                        ).tableSessionId
                    request(
                        "tabs/transfer-preview",
                        third,
                        Json.encodeToString(ctx.copy(tableSessionId = foreignSession)),
                        HttpStatusCode.NotFound,
                    )
                }
                assertEquals(170000L, proposed.totalMinor)
                assertEquals(listOf(friendTab), tabs(friend).map { it.id })
                assertTrue(requests(organizer).isEmpty())
                assertFalse(Json.encodeToString(proposed).contains("Private friend note"))
                if (outcome == "NO_TRANSFER") {
                    request(
                        "tabs/join",
                        friend,
                        Json.encodeToString(
                            JoinTabRequest(
                                session,
                                invite.token,
                                true,
                                ctx.inviteId,
                                shared,
                                "0",
                            ),
                        ),
                    )
                    assertTrue(requests(organizer).isEmpty())
                    assertEquals(setOf(friendTab, shared), tabs(friend).map { it.id }.toSet())
                    order(friend, shared, mors, "friend-no-transfer-order")
                    assertEquals(350000L, active(organizer, shared).finalPayableTotalMinor)
                    assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                    return@use
                }
                val start =
                    GuestTabTransferStart(
                        ctx,
                        friendTab,
                        second.orderId,
                        assertNotNull(proposed.sourceVersion),
                        "request-friend-transfer-001",
                        true,
                    )
                val joined =
                    Json.decodeFromString<GuestTabTransferJoined>(
                        request("tabs/join-transfer", friend, Json.encodeToString(start)),
                    )
                assertTrue(joined.joined)
                assertEquals("PENDING", joined.transfer.status)
                assertEquals(setOf(friendTab, shared), tabs(friend).map { it.id }.toSet())
                assertEquals(null, tabs(friend).single { it.id == shared }.ownerUserId)
                assertEquals(330000L, active(organizer, shared).finalPayableTotalMinor)
                assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                assertFalse(Json.encodeToString(active(organizer, shared)).contains("Private friend note"))
                assertTrue(requests(third).isEmpty())
                val id = joined.transfer.id
                request(
                    "tabs/transfer-decision",
                    third,
                    Json.encodeToString(GuestTabTransferDecision(scope, id, "APPROVE")),
                    HttpStatusCode.NotFound,
                )
                request(
                    "tabs/join-transfer",
                    friend,
                    Json.encodeToString(start.copy(requestId = "different-transfer-identifier")),
                    HttpStatusCode.Conflict,
                )
                val organizerView = requests(organizer).single()
                assertEquals(330000L, organizerView.sharedTotalMinor)
                assertEquals(500000L, organizerView.combinedTotalMinor)
                assertFalse(Json.encodeToString(organizerView).contains("Private friend note"))
                val approve = GuestTabTransferDecision(scope, id, "APPROVE", organizerView.expectedVersion)

                suspend fun decide(
                    actor: Long,
                    decision: GuestTabTransferDecision,
                ) = Json.decodeFromString<GuestTabTransferView>(
                    request("tabs/transfer-decision", actor, Json.encodeToString(decision)),
                )

                suspend fun verifyApprove() {
                    // A target edit with identical total changes the organizer's version.
                    ds.connection.use { c ->
                        c.write(
                            "UPDATE order_batch_items SET item_name_snapshot='Tea updated' WHERE order_batch_id=?",
                            first.batchId,
                        )
                        c.write("UPDATE tab_invite SET expires_at=now()-interval '1 hour' WHERE tab_id=?", shared)
                    }
                    assertEquals(
                        id,
                        Json.decodeFromString<GuestTabTransferJoined>(
                            request("tabs/join-transfer", friend, Json.encodeToString(start)),
                        ).transfer.id,
                    )
                    val refreshed = decide(organizer, approve)
                    assertEquals("PENDING", refreshed.status)
                    assertNotEquals(approve.expectedVersion, refreshed.expectedVersion)
                    val confirm = approve.copy(expectedVersion = refreshed.expectedVersion)
                    coroutineScope {
                        List(2) { async { decide(organizer, confirm) } }.forEach {
                            assertEquals("APPLIED", it.await().status)
                        }
                    }
                    assertEquals("APPLIED", decide(organizer, confirm).status)
                    assertEquals(listOf(shared), tabs(friend).map { it.id })
                    val combined = active(third, shared)
                    assertEquals(500000L, combined.finalPayableTotalMinor)
                    assertEquals(
                        setOf(first.batchId, second.batchId, assertNotNull(staffBatch)),
                        combined.batches.map { it.batchId }.toSet(),
                    )
                    assertEquals(
                        "accepted",
                        combined.batches.single { it.batchId == staffBatch }.status.lowercase(),
                    )
                    assertEquals("Сотрудник", combined.batches.single { it.batchId == staffBatch }.authorLabel)
                    assertEquals(
                        organizerView.requesterLabel,
                        combined.batches.single { it.batchId == second.batchId }.authorLabel,
                    )
                    assertTrue(Json.encodeToString(combined).contains("Private friend note"))
                    assertNotEquals(combined.batches[0].authorLabel, combined.batches[1].authorLabel)
                    val newBatch = order(friend, shared, mors, "friend-shared-late-order")
                    assertEquals(520000L, active(friend, shared).finalPayableTotalMinor)
                    val ids = setOf(first.batchId, second.batchId, newBatch.batchId, assertNotNull(staffBatch))
                    // The staff batch is already accepted. The old personal target is stale.
                    request(
                        statusPath,
                        OWNER,
                        transition(staffBatch, friendTab, "accepted", "delivered"),
                        HttpStatusCode.Conflict,
                    )
                    assertEquals(
                        "delivered",
                        combined.batches.single { it.batchId == second.batchId }.status.lowercase(),
                    )
                    for (batch in ids - second.batchId) {
                        if (batch != staffBatch) {
                            request(
                                statusPath,
                                OWNER,
                                transition(batch, shared, "new", "accepted"),
                            )
                        }
                        request(statusPath, OWNER, transition(batch, shared, "accepted", "delivered"))
                    }
                    ds.connection.use { c ->
                        assertEquals(
                            shared,
                            c.rows(
                                "SELECT tab_id FROM order_service_charges WHERE id=?",
                                serviceCharge,
                            ) { it.getLong(1) }.single(),
                        )
                        assertEquals(
                            1,
                            c.rows(
                                "SELECT count(*) FROM orders WHERE table_session_id=?",
                                session,
                            ) { it.getInt(1) }.single(),
                        )
                        assertEquals(
                            4,
                            c.rows(
                                "SELECT count(*) FROM order_batches WHERE order_id=?",
                                first.orderId,
                            ) { it.getInt(1) }.single(),
                        )
                        assertEquals(
                            ids,
                            c.rows(
                                "SELECT id FROM order_batches WHERE order_id=? AND tab_id=?",
                                first.orderId,
                                shared,
                            ) { it.getLong(1) }.toSet(),
                        )
                    }

                    suspend fun report() =
                        assertNotNull(
                            Json.decodeFromString<AccountingState>(request("venue/$venue/accounting", OWNER)).current,
                        )

                    suspend fun settle(command: AccountingCommand) =
                        Json.decodeFromString<AccountingReport>(
                            request("venue/$venue/accounting/commands", OWNER, Json.encodeToString(command)),
                        )
                    val shift = report()
                    val sale = shift.sales.single()
                    assertEquals(520000L, sale.payable)
                    val freeze =
                        AccountingCommand(
                            requestId = "freeze-after-transfer",
                            action = "FREEZE_TAB",
                            shiftId = shift.shiftId,
                            saleId = "order:${first.orderId}",
                            tabId = shared,
                            expectedTabVersion = 0,
                            expectedTabPayableMinor = 520000L,
                            expectedTabLines = sale.lines.filter { it.tabId == shared },
                        )
                    settle(freeze)
                    val partial =
                        freeze.copy(
                            requestId = "partial-after-transfer",
                            action = "PAY",
                            expectedTabVersion = 1,
                            expectedTabPayableMinor = null,
                            expectedTabLines = null,
                            paymentMethod = "CASH",
                            amountMinor = 20000L,
                        )
                    settle(partial)
                    val mixed =
                        partial.copy(
                            requestId = "mixed-after-transfer-001",
                            action = "PAY_SPLIT",
                            expectedTabVersion = 2,
                            paymentMethod = null,
                            amountMinor = null,
                            paymentComponents =
                                listOf(
                                    AccountingPaymentInput("CARD", 250000),
                                    AccountingPaymentInput("CASH", 250000),
                                ),
                        )
                    val paid = settle(mixed).sales.single()
                    assertEquals(520000L, paid.paid)
                    assertEquals(3, paid.payments.size)
                    assertTrue(paid.tabSettlements.single().closed)
                    assertEquals(paid, settle(mixed).sales.single())
                    val seat = assertNotNull(hall().tables.single { it.id == table }.seating)
                    val close = """{"expectedBatchIds":[${ids.joinToString(",")}],"expectedSessionId":$session}"""
                    request("venue/orders/${first.orderId}/close?venueId=$venue", OWNER, close)
                    val release =
                        cmd(
                            "RELEASE",
                        ).copy(id = seat.id, revision = seat.revision, expectedSessionId = session)
                    request("venue/$venue/hall/commands", OWNER, Json.encodeToString(release))
                    assertEquals("FREE", hall().tables.single { it.id == table }.state)
                    assertEquals(520000L, report().sales.single().paid)
                    val history = VisitRepository(ds)

                    suspend fun items(actor: Long): Set<String> {
                        val visit = assertNotNull(history.listGuestVisitHistory(actor).singleOrNull())
                        return assertNotNull(history.getGuestVisitDetail(actor, visit.visitId)).orders
                            .flatMap { it.items }.map { it.itemName }.toSet()
                    }
                    assertEquals(setOf("Food", "Staff drink", "Mors"), items(friend))
                    assertEquals(setOf("Tea updated"), items(organizer))
                    assertTrue(history.listGuestVisitHistory(third).isEmpty())
                    ds.connection.use { c ->
                        assertEquals(
                            "CLOSED",
                            c.rows(
                                "SELECT status FROM orders WHERE id=?",
                                first.orderId,
                            ) { it.getString(1) }.single(),
                        )
                        assertEquals(
                            1,
                            c.rows(
                                "SELECT count(*) FROM audit_log WHERE action='PERSONAL_TAB_SHARED' AND entity_id=?",
                                friendTab,
                            ) {
                                it.getInt(1)
                            }.single(),
                        )
                    }
                }

                suspend fun verifyDecline() {
                    assertEquals("DECLINED", decide(organizer, approve.copy(action = "DECLINE")).status)
                    assertEquals("DECLINED", decide(organizer, approve).status)
                    order(friend, shared, mors, "friend-shared-after-decline")
                    assertEquals(350000L, active(organizer, shared).finalPayableTotalMinor)
                    assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                }

                suspend fun verifyPlatform() {
                    // The peer cannot bypass a locked or revoked confirmed Platform Guest context.
                    ds.connection.use { blocker ->
                        blocker.autoCommit = false
                        blocker.rows(
                            "SELECT chat_id FROM telegram_chat_context WHERE user_id=? FOR UPDATE",
                            friend,
                        ) { it.getLong(1) }
                        request(
                            "tabs/transfer-requests",
                            organizer,
                            Json.encodeToString(scope),
                            HttpStatusCode.ServiceUnavailable,
                        )
                        blocker.rollback()
                    }
                    assertEquals("PENDING", requests(organizer).single().status)
                    ds.connection.use { c ->
                        c.autoCommit = false
                        c.write("UPDATE table_tokens SET is_active=FALSE,revoked_at=now() WHERE table_id=?", table)
                        c.write("INSERT INTO table_tokens(token,table_id) VALUES ('rotated-transfer-qr',?)", table)
                        c.commit()
                    }
                    val stale = decide(organizer, approve)
                    assertEquals("STALE", stale.status)
                    assertTrue(stale.personalItems.isEmpty())
                    assertEquals(null, stale.personalTotalMinor)
                    ds.connection.use { c ->
                        assertEquals(
                            friendTab,
                            c.rows(
                                "SELECT tab_id FROM order_batches WHERE id=?",
                                second.batchId,
                            ) {
                                it.getLong(1)
                            }.single(),
                        )
                    }
                }

                suspend fun verifyRace() {
                    // Ordinary delivery is permitted while the request waits. Renew source consent.
                    ds.connection.use { c ->
                        c.write("UPDATE order_batches SET status='DELIVERED' WHERE order_id=?", first.orderId)
                    }
                    assertEquals("STALE", decide(organizer, approve).status)
                    val memberContext = ctx.copy(inviteId = null, token = null)
                    val fresh =
                        start.copy(
                            context = memberContext,
                            sourceVersion = assertNotNull(preview(friend, memberContext).sourceVersion),
                            requestId = "concurrent-friend-transfer-002",
                        )
                    val offers =
                        coroutineScope {
                            listOf(fresh, fresh.copy(requestId = "concurrent-friend-transfer-003")).map { command ->
                                async {
                                    client.post("/api/guest/tabs/join-transfer") {
                                        bearerAuth(auth.issueToken(friend, generalOnly = true).token)
                                        contentType(ContentType.Application.Json)
                                        setBody(Json.encodeToString(command))
                                    }.status
                                }
                            }.map { it.await() }
                        }
                    assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), offers.toSet())
                    val current = requests(organizer).single { it.status == "PENDING" }
                    val accounting = AccountingRepository(ds)
                    val shift = assertNotNull(accounting.state(venue, OWNER).current)
                    val sale = shift.sales.single()
                    val freeze =
                        AccountingCommand(
                            requestId = "concurrent-freeze-friend",
                            action = "FREEZE_TAB",
                            shiftId = shift.shiftId,
                            saleId = sale.id,
                            tabId = friendTab,
                            expectedTabVersion = 0,
                            expectedTabPayableMinor = 170000L,
                            expectedTabLines = sale.lines.filter { it.tabId == friendTab },
                        )
                    val result =
                        coroutineScope {
                            val transfer =
                                async {
                                    decide(
                                        organizer,
                                        approve.copy(id = current.id, expectedVersion = current.expectedVersion),
                                    )
                                }
                            val payment =
                                async { runCatching { accounting.execute(venue, OWNER, freeze) }.isSuccess }
                            transfer.await() to payment.await()
                        }
                    if (result.second) {
                        assertEquals("BLOCKED", result.first.status)
                        assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                    } else {
                        assertEquals("APPLIED", result.first.status)
                        assertEquals(500000L, active(organizer, shared).finalPayableTotalMinor)
                    }
                }

                suspend fun verifyWithdraw() {
                    assertEquals("WITHDRAWN", decide(friend, approve.copy(action = "WITHDRAW")).status)
                    assertEquals("WITHDRAWN", decide(organizer, approve).status)
                    val memberContext = ctx.copy(inviteId = null, token = null)
                    val next = assertNotNull(preview(friend, memberContext).sourceVersion)
                    val again =
                        Json.decodeFromString<GuestTabTransferJoined>(
                            request(
                                "tabs/join-transfer",
                                friend,
                                Json.encodeToString(
                                    start.copy(
                                        context = memberContext,
                                        sourceVersion = next,
                                        requestId = "next-friend-transfer-002",
                                    ),
                                ),
                            ),
                        )
                    ds.connection.use { c ->
                        c.write(
                            "UPDATE guest_tab_transfer_requests SET expires_at=now()-interval '1 hour' WHERE id=?",
                            again.transfer.id,
                        )
                    }
                    assertEquals("EXPIRED", decide(organizer, approve.copy(id = again.transfer.id)).status)
                    val freshVersion = assertNotNull(preview(friend, memberContext).sourceVersion)
                    val forBill =
                        start.copy(
                            context = memberContext,
                            sourceVersion = freshVersion,
                            requestId = "legacy-bill-friend-transfer",
                        )
                    val blockedRequest =
                        Json.decodeFromString<GuestTabTransferJoined>(
                            request("tabs/join-transfer", friend, Json.encodeToString(forBill)),
                        )
                    val callId =
                        ds.connection.use { c ->
                            c.insert(
                                "INSERT INTO staff_calls(venue_id,table_id,table_session_id,created_by_user_id," +
                                    "reason,status,order_id) VALUES (?,?,?,?,'BILL','NEW',?)",
                                venue,
                                table,
                                session,
                                friend,
                                first.orderId,
                            )
                        }
                    assertEquals("BLOCKED", decide(organizer, approve.copy(id = blockedRequest.transfer.id)).status)
                    ds.connection.use { c -> c.write("UPDATE staff_calls SET status='DONE' WHERE id=?", callId) }
                    val revoked =
                        Json.decodeFromString<GuestTabTransferJoined>(
                            request(
                                "tabs/join-transfer",
                                friend,
                                Json.encodeToString(
                                    start.copy(
                                        context = memberContext,
                                        sourceVersion = freshVersion,
                                        requestId = "revoke-friend-transfer-005",
                                    ),
                                ),
                            ),
                        )
                    ds.connection.use { c ->
                        c.write("DELETE FROM tab_member WHERE tab_id=? AND user_id=?", shared, friend)
                    }
                    val lost = decide(organizer, approve.copy(id = revoked.transfer.id))
                    assertEquals("STALE", lost.status)
                    assertTrue(lost.personalItems.isEmpty())
                    assertEquals(null, lost.personalTotalMinor)
                    request(
                        "tabs/join",
                        friend,
                        Json.encodeToString(
                            JoinTabRequest(
                                session,
                                invite.token,
                                true,
                                ctx.inviteId,
                                shared,
                                "0",
                            ),
                        ),
                    )
                    assertEquals("STALE", decide(organizer, approve.copy(id = revoked.transfer.id)).status)
                    assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                }

                suspend fun verifyBlocked() {
                    ds.connection.use { c ->
                        c.write(
                            "UPDATE order_batch_items SET item_name_snapshot='Food changed' WHERE order_batch_id=?",
                            second.batchId,
                        )
                    }
                    assertEquals("STALE", decide(organizer, approve).status)
                    val memberContext = ctx.copy(inviteId = null, token = null)
                    val next = assertNotNull(preview(friend, memberContext).sourceVersion)
                    val again =
                        Json.decodeFromString<GuestTabTransferJoined>(
                            request(
                                "tabs/join-transfer",
                                friend,
                                Json.encodeToString(
                                    start.copy(
                                        context = memberContext,
                                        sourceVersion = next,
                                        requestId = "next-friend-transfer-003",
                                    ),
                                ),
                            ),
                        )
                    ds.connection.use { c ->
                        c.write("UPDATE order_batches SET status='DELIVERED' WHERE order_id=?", first.orderId)
                    }
                    val accounting = AccountingRepository(ds)
                    val shift = assertNotNull(accounting.state(venue, OWNER).current)
                    val split = shift.sales.single()
                    val fresh = requests(organizer).single { it.id == again.transfer.id }
                    // Delivery changed the proposed state; a stale request cannot execute.
                    assertEquals("STALE", fresh.status)
                    val last = assertNotNull(preview(friend, memberContext).sourceVersion)
                    val lastRequest =
                        Json.decodeFromString<GuestTabTransferJoined>(
                            request(
                                "tabs/join-transfer",
                                friend,
                                Json.encodeToString(
                                    start.copy(
                                        context = memberContext,
                                        sourceVersion = last,
                                        requestId = "last-friend-transfer-004",
                                    ),
                                ),
                            ),
                        )
                    val lastView = requests(organizer).single { it.id == lastRequest.transfer.id }
                    val freeze =
                        AccountingCommand(
                            requestId = "freeze-friend-before-merge",
                            action = "FREEZE_TAB",
                            shiftId = shift.shiftId,
                            saleId = split.id,
                            tabId = friendTab,
                            expectedTabVersion = 0,
                            expectedTabPayableMinor = 170000L,
                            expectedTabLines = split.lines.filter { it.tabId == friendTab },
                        )
                    accounting.execute(venue, OWNER, freeze)
                    assertEquals(
                        "BLOCKED",
                        decide(
                            organizer,
                            approve.copy(
                                id = lastView.id,
                                expectedVersion = lastView.expectedVersion,
                            ),
                        ).status,
                    )
                    assertEquals(170000L, active(friend, friendTab).finalPayableTotalMinor)
                }

                when (outcome) {
                    "APPROVE" -> verifyApprove()
                    "DECLINE" -> verifyDecline()
                    "PLATFORM" -> verifyPlatform()
                    "RACE" -> verifyRace()
                    "WITHDRAW" -> verifyWithdraw()
                    else -> verifyBlocked()
                }
            }
        }

    private suspend fun verifyStaffHistory(
        ds: DataSource,
        venue: Long,
        table: Long,
        item: Long,
    ) {
        val guest = 1004L
        val session = TableSessionRepository(ds).resolveActiveSession(venue, table, Duration.ofHours(1))
        val tabs = GuestTabsRepository(ds)
        val personal = tabs.ensurePersonalTab(venue, session.id, guest)
        val context = assertNotNull(tabs.findActiveTableSession(session.id))
        val order =
            ds.connection.use { c ->
                c.autoCommit = false
                val id =
                    c.insert(
                        "INSERT INTO orders(venue_id,table_id,table_session_id,status) VALUES (?,?,?,'ACTIVE')",
                        venue,
                        table,
                        session.id,
                    )

                fun staff(
                    tab: Long,
                    name: String,
                ) {
                    val batch =
                        c.insert(
                            "INSERT INTO order_batches(order_id,tab_id,source,status) VALUES (?,?,'STAFF','DELIVERED')",
                            id,
                            tab,
                        )
                    c.write(
                        "INSERT INTO order_batch_items(order_batch_id,menu_item_id,qty,item_name_snapshot," +
                            "base_unit_price_minor_snapshot,currency_snapshot) VALUES (?,?,1,?,100,'RUB')",
                        batch,
                        item,
                        name,
                    )
                }
                staff(personal.id, "Originally personal")
                val input = GuestTabShareRequest(session.id, "0", personal.id)
                val check = c.previewTabShare(context, guest, input)
                val shared =
                    c.sharePersonalTab(
                        context,
                        guest,
                        input.copy(expectedOrderId = id, expectedVersion = check.version, consent = true),
                    )
                staff(shared.id, "Never personal")
                c.write("UPDATE orders SET status='CLOSED' WHERE id=?", id)
                c.commit()
                id
            }
        val visits = VisitRepository(ds)
        val visit = visits.recordOrderClosedVisits(order).visitIds.single()
        val detail = assertNotNull(visits.getGuestVisitDetail(guest, visit))
        assertTrue(detail.orders.single().personalItemsTransferred)
        assertEquals(listOf("Originally personal"), detail.orders.single().items.map { it.itemName })
        assertEquals(null, visits.getGuestVisitDetail(1003, visit))
    }
}
