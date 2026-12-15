package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.SeatingConflictException
import com.hookah.platform.backend.miniapp.guest.api.ActiveOrderResponse
import com.hookah.platform.backend.miniapp.guest.api.AddBatchItemDto
import com.hookah.platform.backend.miniapp.guest.api.AddBatchRequest
import com.hookah.platform.backend.miniapp.guest.api.AddBatchResponse
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewRequest
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewResponse
import com.hookah.platform.backend.miniapp.guest.api.CreateSharedTabRequest
import com.hookah.platform.backend.miniapp.guest.api.GuestBillRequestRequest
import com.hookah.platform.backend.miniapp.guest.api.GuestBillRequestResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabsResponse
import com.hookah.platform.backend.miniapp.guest.api.TableResolveResponse
import com.hookah.platform.backend.miniapp.guest.api.TableRestoreResponse
import com.hookah.platform.backend.miniapp.guest.api.TableSessionEndRequest
import com.hookah.platform.backend.miniapp.guest.api.TableSessionEndResponse
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.guest.db.TableSessionRepository
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.VenueStaffCallActionResponse
import com.hookah.platform.backend.miniapp.venue.VenueStaffCallsResponse
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingReport
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingState
import com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderDetailResponse
import com.hookah.platform.backend.miniapp.venue.orders.OrderStatusResponse
import com.hookah.platform.backend.miniapp.venue.orders.OrdersQueueResponse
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
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class QrVisitAcceptancePostgresTest {
    @Test
    fun `expiry skips in flight writers and never closes seats calls or unsettled bills`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val repo = TableSessionRepository(ds)
                val hall = SeatingRepository(ds, clock = seatingClock)
                hall.command(venue, STAFF, cmd("SEAT").copy(tableId = tables.first(), partySize = 2))
                val seated = hall.state(venue, STAFF).tables.first().seating!!.tableSessionId
                val now = seatingClock.instant()
                val ttl = Duration.ofHours(2)
                val empty = repo.resolveActiveSession(venue, tables[1], ttl, now.minus(ttl)).id
                val tabs = GuestTabsRepository(ds)
                tabs.ensurePersonalTab(venue, empty, 1003)
                val busy = repo.resolveActiveSession(venue, tables[2], ttl, now.minus(ttl)).id
                ds.connection.use { c ->
                    c.write("UPDATE table_sessions SET expires_at=? WHERE id=?", now, seated)
                    c.autoCommit = false
                    c.rows("SELECT id FROM table_sessions WHERE id=? FOR UPDATE", busy) { it.getLong(1) }
                    c.write(
                        "INSERT INTO staff_calls " +
                            "(venue_id,table_id,table_session_id,created_by_user_id,reason,status) " +
                            "VALUES (?,?,?,1003,'COME','NEW')",
                        venue,
                        tables[2],
                        busy,
                    )
                    // The empty personal tab does not keep an expired QR session alive.
                    val cleanup = async { repo.closeExpiredSessions(now) }
                    try {
                        assertEquals(1, withTimeout(10_000) { cleanup.await() })
                        c.commit()
                    } finally {
                        c.rollback()
                    }
                    c.autoCommit = true

                    suspend fun state() = hall.state(venue, STAFF).tables.single { it.id == tables[2] }.state
                    assertEquals("RECONCILE", state())
                    assertEquals(0, repo.closeExpiredSessions(now))
                    val source = assertNotNull(hall.state(venue, STAFF).tables.first().seating)
                    val move = cmd("MOVE").copy(id = source.id, revision = source.revision, tableId = tables[2])
                    assertFailsWith<SeatingConflictException> { hall.command(venue, STAFF, move) }
                    c.write("UPDATE staff_calls SET status='ACK' WHERE table_session_id=?", busy)
                    assertEquals("RECONCILE", state())
                    assertEquals(0, repo.closeExpiredSessions(now))
                    c.write("UPDATE staff_calls SET status='DONE' WHERE table_session_id=?", busy)
                    assertEquals(1, repo.closeExpiredSessions(now))
                    assertEquals("FREE", state())
                    val split = repo.resolveActiveSession(venue, tables[2], ttl, now.minus(ttl))
                    val tab = tabs.ensurePersonalTab(venue, split.id, 1003)
                    val order =
                        c.insert(
                            "INSERT INTO orders(venue_id,table_id,table_session_id,status) VALUES (?,?,?,'CLOSED')",
                            venue,
                            tables[2],
                            split.id,
                        )
                    c.write("INSERT INTO order_tab_settlement_locks(order_id,tab_id) VALUES (?,?)", order, tab.id)
                    assertEquals(0, repo.closeExpiredSessions(now))
                    assertEquals("RECONCILE", state())
                    assertEquals(
                        listOf(seated, split.id),
                        c.rows("SELECT id FROM table_sessions WHERE ended_at IS NULL AND status='ACTIVE' ORDER BY id") {
                            it.getLong(1)
                        },
                    )
                    assertEquals(
                        listOf(empty, busy),
                        c.rows("SELECT id FROM table_sessions WHERE ended_at=? AND status='ENDED' ORDER BY id", now) {
                            it.getLong(1)
                        },
                    )
                }
            }
        }

    @Test
    fun `QR provisions personal before preview and isolates two bills within one unseated order`() =
        qrCheckout(confirmSeating = true)

    @Test
    fun `staff finish an expired QR order without recording a fictional seating and the next guest starts fresh`() =
        qrCheckout(confirmSeating = false)

    private fun qrCheckout(confirmSeating: Boolean) =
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
                val menu =
                    ds.connection.use { c ->
                        c.write("INSERT INTO users(telegram_user_id) VALUES (?)", other)
                        c.write("UPDATE venues SET staff_chat_id=-601 WHERE id=?", venue)
                        c.write(
                            "INSERT INTO venue_subscriptions(venue_id,status,paid_start) VALUES (?,'ACTIVE',now())",
                            venue,
                        )
                        c.write("UPDATE table_tokens SET token='acceptance-qr' WHERE table_id=? AND is_active", table)
                        val category = c.insert("INSERT INTO menu_categories(venue_id,name) VALUES (?,'Tea')", venue)
                        listOf("Green", "Black").map { name ->
                            c.insert(
                                "INSERT INTO menu_items(venue_id,category_id,name,price_minor) VALUES (?,?,?,100)",
                                venue,
                                category,
                                name,
                            )
                        }
                    }

                suspend fun request(
                    path: String,
                    actor: Long = guest,
                    body: String? = null,
                    expected: HttpStatusCode = HttpStatusCode.OK,
                ): String {
                    val jwt = auth.issueToken(actor).token
                    val response =
                        if (body == null) {
                            client.get("/api/$path") { bearerAuth(jwt) }
                        } else {
                            client.post("/api/$path") {
                                bearerAuth(jwt)
                                contentType(ContentType.Application.Json)
                                setBody(body)
                            }
                        }
                    if (path.endsWith("/hall") || path.contains("/dashboard?")) {
                        assertTrue("no-store" in response.headers["Cache-Control"].orEmpty())
                    }
                    return response.bodyAsText().also { assertEquals(expected, response.status, "$path: $it") }
                }

                suspend fun hall() =
                    seatingJson.decodeFromString<HallState>(request("venue/$venue/hall", STAFF)).tables.single {
                        it.id == table
                    }

                assertEquals("FREE", hall().state)
                // An unseated ACK can outlive both the QR TTL and the normal 24-hour queue window.
                val sessions = TableSessionRepository(ds)
                val old =
                    sessions.resolveActiveSession(
                        venue,
                        table,
                        Duration.ofHours(2),
                        java.time.Instant.now().minus(Duration.ofHours(27)),
                    )
                val ack =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO staff_calls " +
                                "(venue_id,table_id,table_session_id,created_by_user_id,reason,status,created_at) " +
                                "VALUES (?,?,?,1003,'COME','ACK',now()-interval '26 hours')",
                            venue,
                            table,
                            old.id,
                        )
                    }
                assertEquals(0, sessions.closeExpiredSessions())
                assertEquals("RECONCILE", hall().state)
                val calls = "venue/$venue/staff-calls"
                request(calls, guest, expected = HttpStatusCode.Forbidden)
                val hallCommands = "venue/$venue/hall/commands"
                val endOld = cmd("END_QR").copy(tableId = table, id = old.id)
                request(hallCommands, STAFF, seatingJson.encodeToString(endOld), HttpStatusCode.Conflict)
                val oldCall = Json.decodeFromString<VenueStaffCallsResponse>(request(calls, STAFF)).items.single()
                assertEquals(ack, oldCall.id)
                assertEquals("ACK", oldCall.status)
                val done = request("$calls/$ack/done", STAFF, "{}")
                assertTrue(Json.decodeFromString<VenueStaffCallActionResponse>(done).applied)
                assertTrue(Json.decodeFromString<VenueStaffCallsResponse>(request(calls, STAFF)).items.isEmpty())
                assertEquals(1, sessions.closeExpiredSessions())
                assertEquals("FREE", hall().state)
                val resolve = "guest/table/resolve?tableToken=acceptance-qr"
                val scan = "$resolve&resolveMode=create"
                val first = Json.decodeFromString<TableResolveResponse>(request(scan))
                val session = first.tableSessionId
                val generation = assertNotNull(first.visitGeneration)
                val exact = "tableToken=acceptance-qr&tableSessionId=$session"
                val tabs = "guest/tabs?table_session_id=$session"
                val restore = "guest/table/restore"

                suspend fun accounts(actor: Long) = Json.decodeFromString<GuestTabsResponse>(request(tabs, actor)).tabs

                fun activity() =
                    ds.connection.use { c ->
                        c.rows("SELECT last_activity_at,expires_at FROM table_sessions WHERE id=?", session) {
                            it.getTimestamp(1) to it.getTimestamp(2)
                        }.single()
                    }

                val personal = accounts(guest).single()
                assertEquals("PERSONAL", personal.type)
                assertTrue(personal.canAddItems)
                assertEquals(guest, personal.ownerUserId)
                assertEquals(session, personal.tableSessionId)
                assertEquals(session, Json.decodeFromString<TableResolveResponse>(request(scan)).tableSessionId)
                val before = activity()
                assertEquals(personal, accounts(guest).single())
                for (suffix in listOf("", "?scope=active-visits", "?$exact")) {
                    val self = Json.decodeFromString<TableRestoreResponse>(request(restore + suffix))
                    assertEquals(personal.id, self.context?.tabId)
                    assertNull(Json.decodeFromString<TableRestoreResponse>(request(restore + suffix, other)).context)
                }
                val verify = "$resolve&tableSessionId=$session&verifyOnly=true"
                request(verify, other, expected = HttpStatusCode.Forbidden)
                // A stale membership alone must never grant access to someone else's PERSONAL tab.
                ds.connection.use { c ->
                    c.write("INSERT INTO tab_member(tab_id,user_id,role) VALUES (?,?,'MEMBER')", personal.id, other)
                    assertNull(Json.decodeFromString<TableRestoreResponse>(request(restore, other)).context)
                    request(verify, other, expected = HttpStatusCode.Forbidden)
                    c.write("DELETE FROM tab_member WHERE tab_id=? AND user_id=?", personal.id, other)
                }
                request(verify)
                request("guest/staff-call/status?$exact")
                request("guest/order/active?$exact&tabId=${personal.id}")
                val items = listOf(AddBatchItemDto(itemId = menu[0], qty = 1))
                val cart =
                    CartPreviewRequest(
                        "acceptance-qr",
                        session,
                        personal.id,
                        items,
                        expectedVisitGeneration = generation,
                    )
                val preview =
                    Json.decodeFromString<CartPreviewResponse>(
                        request("guest/order/preview", body = Json.encodeToString(cart)),
                    ).preview
                assertEquals(100L, preview.finalPayableTotalMinor)
                assertEquals(before, activity())

                suspend fun send(
                    draft: CartPreviewRequest,
                    key: String,
                    fingerprint: String,
                ): AddBatchResponse =
                    Json.decodeFromString(
                        request(
                            "guest/order/add-batch",
                            body =
                                Json.encodeToString(
                                    AddBatchRequest(
                                        "acceptance-qr",
                                        session,
                                        draft.tabId,
                                        key,
                                        draft.items,
                                        expectedVisitGeneration = generation,
                                        previewFingerprint = fingerprint,
                                    ),
                                ),
                        ),
                    )

                val one = send(cart, "personal-qr", preview.pricingFingerprint)
                val shared =
                    Json.decodeFromString<GuestTabResponse>(
                        request(
                            "guest/tabs/shared",
                            body = Json.encodeToString(CreateSharedTabRequest(session, generation)),
                        ),
                    ).tab
                val groupCart =
                    cart.copy(tabId = shared.id, items = listOf(items.single().copy(itemId = menu[1], qty = 2)))
                val groupPreview =
                    Json.decodeFromString<CartPreviewResponse>(
                        request("guest/order/preview", body = Json.encodeToString(groupCart)),
                    ).preview
                val two = send(groupCart, "shared-qr", groupPreview.pricingFingerprint)
                assertTrue(one.submitted && two.submitted)
                assertEquals(one.orderId, two.orderId)
                assertNotEquals(one.batchId, two.batchId)
                val dashboard =
                    Json.decodeFromString<VenueDashboardSnapshot>(
                        request("venue/$venue/dashboard?monitoringVersion=3", STAFF),
                    )
                assertTrue(dashboard.attentionComplete)
                assertEquals(1L, dashboard.activeOrders)
                val sends = dashboard.attention.filter { it.orderId == one.orderId }
                assertEquals(2, sends.size)
                assertEquals(setOf(one.batchId, two.batchId), sends.map { it.batchId }.toSet())
                assertEquals(setOf(table), sends.map { it.tableId }.toSet())
                val state = hall()
                assertEquals("RECONCILE", state.state)
                assertNull(state.seating)
                val queue =
                    Json.decodeFromString<OrdersQueueResponse>(
                        request("venue/orders/queue?venueId=$venue", STAFF),
                    )
                assertEquals(setOf(one.orderId), queue.items.map { it.orderId }.toSet())
                ds.connection.use { c ->
                    assertEquals(
                        listOf(one.orderId),
                        c.rows(
                            "SELECT id FROM orders WHERE venue_id=? AND table_id=? AND table_session_id=?",
                            venue,
                            table,
                            session,
                        ) { it.getLong(1) },
                    )
                }

                val second = Json.decodeFromString<TableResolveResponse>(request(scan, other))
                assertEquals(session, second.tableSessionId)
                val otherTab = accounts(other).single()
                assertNotEquals(personal.id, otherTab.id)
                val restored = Json.decodeFromString<TableRestoreResponse>(request(restore, other))
                assertEquals(otherTab.id, restored.context?.tabId)
                for ((index, tab) in listOf(personal, shared).withIndex()) {
                    val path = "guest/order/active?$exact&tabId=${tab.id}"
                    val order = assertNotNull(Json.decodeFromString<ActiveOrderResponse>(request(path)).order)
                    assertEquals(tab.id, order.tabId)
                    assertEquals(one.orderId, order.orderId)
                    assertEquals(listOf(one, two)[index].batchId, order.batches.single().batchId)
                    assertEquals(menu[index], order.batches.single().items.single().itemId)
                    assertEquals((index + 1) * 100L, order.finalPayableTotalMinor)
                    request(path, other, expected = HttpStatusCode.Forbidden)
                }
                request("guest/order/preview", other, Json.encodeToString(groupCart), HttpStatusCode.Forbidden)
                val billPath = "guest/order/bill-request"
                val bill = GuestBillRequestRequest("acceptance-qr", session, shared.id, "CARD", generation, one.orderId)
                val body = Json.encodeToString(bill)
                val beforeBill = activity()
                request(billPath, other, body, HttpStatusCode.Forbidden)
                request(
                    billPath,
                    guest,
                    Json.encodeToString(bill.copy(expectedOrderId = one.orderId + 1)),
                    HttpStatusCode.Conflict,
                )
                assertEquals(beforeBill, activity())
                val sent = Json.decodeFromString<GuestBillRequestResponse>(request(billPath, guest, body))
                val retry = Json.decodeFromString<GuestBillRequestResponse>(request(billPath, guest, body))
                assertTrue(!sent.alreadyActive && retry.alreadyActive)
                assertEquals(sent.staffCallId, retry.staffCallId)
                val implicit = "guest/order/active?tableToken=acceptance-qr"
                assertNull(Json.decodeFromString<ActiveOrderResponse>(request(implicit, other)).order)
                assertEquals(personal.id, Json.decodeFromString<ActiveOrderResponse>(request(implicit)).order?.tabId)
                val options = "guest/table/extension-options?$exact&tabId=${personal.id}"
                request(options)
                val end = Json.encodeToString(TableSessionEndRequest("acceptance-qr", session, generation))
                val blocked = request("guest/table/session/end", guest, end)
                assertEquals("ACTIVE_ORDER", Json.decodeFromString<TableSessionEndResponse>(blocked).blockedReason)
                // A stale edge to another actor's personal bill cannot confer rights or create obligations.
                ds.connection.use { c ->
                    c.write("INSERT INTO tab_member(tab_id,user_id,role) VALUES (?,?,'MEMBER')", personal.id, other)
                    request(options, other, expected = HttpStatusCode.Forbidden)
                    val quit = request("guest/table/session/end", other, end)
                    assertTrue(Json.decodeFromString<TableSessionEndResponse>(quit).ended)
                    assertNull(Json.decodeFromString<TableRestoreResponse>(request(restore, other)).context)
                    val remaining = Json.decodeFromString<ActiveOrderResponse>(request(implicit))
                    assertEquals(personal.id, remaining.order?.tabId)
                    c.write("DELETE FROM tab_member WHERE tab_id=? AND user_id=?", shared.id, guest)
                    request("guest/order/preview", guest, Json.encodeToString(groupCart), HttpStatusCode.Forbidden)
                    request("guest/order/active?$exact&tabId=${shared.id}", guest, expected = HttpStatusCode.Forbidden)
                    assertEquals(personal.id, accounts(guest).single().id)
                    c.write("DELETE FROM tab_member WHERE tab_id=? AND user_id=?", personal.id, guest)
                    assertNull(Json.decodeFromString<ActiveOrderResponse>(request(implicit)).order)
                    assertNull(Json.decodeFromString<TableRestoreResponse>(request(restore)).context)
                    val batches = c.rows("SELECT id FROM order_batches WHERE order_id=?", one.orderId) { it.getLong(1) }
                    assertEquals(setOf(one.batchId, two.batchId), batches.toSet())
                }
                // Another actor retains an authorized session right up to TTL even with no own batches.
                request(scan, STAFF)
                val live = Json.decodeFromString<TableRestoreResponse>(request(restore, STAFF))
                assertEquals(session, live.context?.tableSessionId)
                ds.connection.use { c ->
                    c.write("UPDATE table_sessions SET expires_at=now()-interval '1 second' WHERE id=?", session)
                }
                assertEquals(0, TableSessionRepository(ds).closeExpiredSessions())
                assertNull(Json.decodeFromString<TableRestoreResponse>(request(restore, STAFF)).context)
                assertEquals("RECONCILE", hall().state)

                suspend fun finishExpiredOrder() {
                    // Expiry denies passive guest access, but staff can still serve the same order and bill.
                    val call = Json.decodeFromString<VenueStaffCallsResponse>(request(calls, STAFF)).items.single()
                    assertEquals(sent.staffCallId, call.id)
                    assertEquals(shared.id, call.tabId)
                    assertEquals(one.orderId, call.orderId)
                    assertEquals("CARD", call.paymentMethod)
                    for (step in listOf("ack", "done")) {
                        val action = request("$calls/${call.id}/$step", STAFF, "{}")
                        assertTrue(Json.decodeFromString<VenueStaffCallActionResponse>(action).applied)
                    }
                    val pending =
                        Json.decodeFromString<OrdersQueueResponse>(request("venue/orders/queue?venueId=$venue", STAFF))
                    assertEquals(setOf(one.orderId), pending.items.map { it.orderId }.toSet())
                    val path = "venue/orders/${one.orderId}"
                    val orderJson = request("$path?venueId=$venue", STAFF)
                    val detail = Json.decodeFromString<OrderDetailResponse>(orderJson).order
                    assertEquals(setOf(personal.id, shared.id), detail.batches.map { it.tabId }.toSet())
                    val overview = request("venue/$venue/hall", STAFF)
                    val work = seatingJson.decodeFromString<HallState>(overview).unseatedWork.single()
                    assertEquals(session, work.sessionId)
                    assertEquals(listOf(one.orderId), work.activeOrderIds)
                    val tabPath = "venue/table-sessions/$session/tabs?venueId=$venue"
                    request(tabPath, guest, expected = HttpStatusCode.Forbidden)
                    val accountsJson = request(tabPath, STAFF)
                    assertTrue(accountsJson.contains("\"tabId\":${personal.id}"))
                    assertTrue(accountsJson.contains("\"tabId\":${shared.id}"))
                    val endCurrent = seatingJson.encodeToString(cmd("END_QR").copy(tableId = table, id = session))
                    request(hallCommands, STAFF, endCurrent, HttpStatusCode.Conflict)
                    for (batch in detail.batches) {
                        for ((before, status) in listOf("new" to "accepted", "accepted" to "delivered")) {
                            val change =
                                """{"batchId":${batch.batchId},"expectedTabId":${batch.tabId},""" +
                                    """"expectedStatus":"$before","nextStatus":"$status"}"""
                            val result = request("$path/status?venueId=$venue", STAFF, change)
                            val updated = Json.decodeFromString<OrderStatusResponse>(result)
                            assertEquals(batch.batchId, updated.batchId)
                            assertEquals(status, updated.status)
                        }
                    }
                    assertNull(Json.decodeFromString<TableRestoreResponse>(request(restore, STAFF)).context)
                    assertNull(hall().seating)
                    if (confirmSeating) {
                        val seat =
                            cmd("SEAT").copy(
                                tableId = table,
                                partySize = 2,
                                reconcileLegacySession = true,
                                expectedSessionId = session,
                            )
                        val stale = seat.copy(expectedSessionId = old.id)
                        request(hallCommands, STAFF, seatingJson.encodeToString(stale), HttpStatusCode.Conflict)
                        request(hallCommands, STAFF, seatingJson.encodeToString(seat))
                        request(hallCommands, STAFF, endCurrent, HttpStatusCode.Conflict)
                        val seated = assertNotNull(hall().seating)
                        assertEquals(session, seated.tableSessionId)
                        val change =
                            cmd("PARTY_SIZE").copy(
                                id = seated.id,
                                revision = seated.revision,
                                tableId = table,
                                partySize = 4,
                            )
                        request(hallCommands, guest, seatingJson.encodeToString(change), HttpStatusCode.Forbidden)
                        val tooMany = seatingJson.encodeToString(change.copy(partySize = 5))
                        request(hallCommands, STAFF, tooMany, HttpStatusCode.Conflict)
                        val saved = request(hallCommands, STAFF, seatingJson.encodeToString(change))
                        assertEquals(saved, request(hallCommands, STAFF, seatingJson.encodeToString(change)))
                        val staleParty = change.copy(requestId = cmd("PARTY_SIZE").requestId, partySize = 1)
                        request(hallCommands, STAFF, seatingJson.encodeToString(staleParty), HttpStatusCode.Conflict)
                        assertEquals(seated.copy(partySize = 4, revision = seated.revision + 1), hall().seating)
                    }

                    suspend fun shift(): AccountingReport {
                        val state = request("venue/$venue/accounting", OWNER)
                        return seatingJson.decodeFromString<AccountingState>(state).current!!
                    }

                    val report = shift()
                    val sale = report.sales.single()
                    assertEquals("order:${one.orderId}", sale.id)
                    assertEquals(300L, sale.payable)
                    val freeze =
                        AccountingCommand(
                            requestId = "qr-freeze-shared-after-expiry",
                            action = "FREEZE_TAB",
                            shiftId = report.shiftId,
                            saleId = sale.id,
                            tabId = shared.id,
                            expectedTabVersion = 0,
                            expectedTabPayableMinor = 200,
                        )
                    val commands = "venue/$venue/accounting/commands"
                    request(commands, OWNER, seatingJson.encodeToString(freeze))
                    val payment =
                        freeze.copy(
                            requestId = "qr-pay-shared-after-expiry",
                            action = "PAY",
                            expectedTabVersion = 1,
                            expectedTabPayableMinor = null,
                            paymentMethod = "CARD",
                            amountMinor = 200,
                        )
                    request(commands, OWNER, seatingJson.encodeToString(payment))
                    val settled = shift().sales.single()
                    assertEquals(200L, settled.paid)
                    assertEquals(shared.id, settled.tabSettlements.single().tabId)
                    assertTrue(settled.tabSettlements.single().closed && !settled.orderClosed)
                    if (confirmSeating) {
                        assertEquals(session, hall().seating?.tableSessionId)
                    } else {
                        assertNull(hall().seating)
                        request(hallCommands, STAFF, endCurrent, HttpStatusCode.Conflict)
                        val freezeOther =
                            freeze.copy(
                                requestId = "personal-freeze-qr-expired",
                                tabId = personal.id,
                                expectedTabPayableMinor = 100,
                            )
                        val payOther =
                            payment.copy(requestId = "personal-pay-qr-expired", tabId = personal.id, amountMinor = 100)
                        request(commands, OWNER, seatingJson.encodeToString(freezeOther))
                        request(commands, OWNER, seatingJson.encodeToString(payOther))
                        val close = """{"expectedBatchIds":[${one.batchId},${two.batchId}]}"""
                        request("$path/close?venueId=$venue", STAFF, close)
                        request(hallCommands, STAFF, endCurrent)
                        assertEquals("FREE", hall().state)
                        assertEquals(300L, shift().sales.single().paid)
                        request(tabPath, STAFF, expected = HttpStatusCode.NotFound)
                        val next = Json.decodeFromString<TableResolveResponse>(request(scan, other))
                        assertNotEquals(session, next.tableSessionId)
                        assertNull(Json.decodeFromString<ActiveOrderResponse>(request(implicit, other)).order)
                        request(hallCommands, STAFF, endCurrent)
                        val fresh = Json.decodeFromString<TableRestoreResponse>(request(restore, other))
                        assertEquals(next.tableSessionId, fresh.context?.tableSessionId)
                    }
                }
                finishExpiredOrder()
            }
        }
}
