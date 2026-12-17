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
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepository
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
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
                        c.write("INSERT INTO users(telegram_user_id) VALUES (?)", other)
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
                        c.write("INSERT INTO users(telegram_user_id) VALUES (?)", neighbor)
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
