package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.analytics.AnalyticsEventRepository
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingReport
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingState
import com.hookah.platform.backend.miniapp.venue.dutyFixture
import com.hookah.platform.backend.miniapp.venue.orders.OrderDetailResponse
import com.hookah.platform.backend.miniapp.venue.orders.OrdersQueueResponse
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.miniapp.venue.stopFixture
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.db.OrderBatchItemInput
import com.hookah.platform.backend.telegram.db.OrdersRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import io.mockk.every
import io.mockk.mockkObject
import io.mockk.unmockkObject
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class StaffVisitOrdersHttpPostgresTest {
    @Test
    fun `failed staff handoff rolls back acceptance and a create only submission stays new on replay`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venue, _) = seedSeating(ds)
                val seating = SeatingRepository(ds, clock = seatingClock)
                val visit = seating.command(venue, STAFF, cmd("ARRIVE_WALK_IN").copy(partySize = 1)).id
                val item =
                    ds.connection.use { c ->
                        val category =
                            c.insert("INSERT INTO menu_categories(venue_id,name,sort_order) VALUES (?,'Tea',0)", venue)
                        c.insert(
                            "INSERT INTO menu_items(venue_id,category_id,name,price_minor) VALUES (?,?,'Tea',100)",
                            venue,
                            category,
                        )
                    }
                val analytics = AnalyticsEventRepository(ds)
                val orders = OrdersRepository(ds, analytics)
                val workflow = VenueOrdersRepository(ds, analytics)

                suspend fun submit(failHandoff: Boolean = false) =
                    seating.transaction { c ->
                        orders.submitStaffVisitOrder(
                            c, venue, visit, STAFF, "same-key", listOf(OrderBatchItemInput(itemId = item, qty = 1)),
                            AuditLogRepository(ds), workflow, tabId = null, openTableBillForSession = null,
                        ) { _, batch, _ ->
                            if (failHandoff) {
                                val status =
                                    c.rows("SELECT status FROM order_batches WHERE id=?", batch) { it.getString(1) }
                                assertEquals(listOf("ACCEPTED"), status)
                                error("Synthetic staff handoff failure")
                            }
                        }
                    }

                assertEquals(
                    "Synthetic staff handoff failure",
                    assertFailsWith<IllegalStateException> { submit(failHandoff = true) }.message,
                )
                ds.connection.use { c ->
                    assertTrue(c.rows("SELECT id FROM orders") { it.getLong(1) }.isEmpty())
                    assertTrue(c.rows("SELECT batch_id FROM staff_order_submissions") { it.getLong(1) }.isEmpty())
                }
                // All current roles with seating access also have status permission. Simulate a narrower policy.
                val createOnly = VenuePermissions.forRole(VenueRole.STAFF) - VenuePermission.ORDER_STATUS_UPDATE
                mockkObject(VenuePermissions)
                val receipt =
                    try {
                        every { VenuePermissions.forRole(VenueRole.STAFF) } returns createOnly
                        submit()
                    } finally {
                        unmockkObject(VenuePermissions)
                    }
                assertEquals(receipt, submit())
                ds.connection.use { c ->
                    assertEquals(listOf("NEW"), c.rows("SELECT status FROM order_batches") { it.getString(1) })
                    assertTrue(c.rows("SELECT batch_id FROM order_batch_status_facts") { it.getLong(1) }.isEmpty())
                    assertTrue(c.rows("SELECT id FROM order_audit_log") { it.getLong(1) }.isEmpty())
                    assertEquals(
                        listOf(receipt.second),
                        c.rows("SELECT entity_id FROM audit_log WHERE action='STAFF_ORDER_SUBMITTED'") {
                            it.getLong(1)
                        },
                    )
                    assertEquals(
                        listOf("batch_created"),
                        c.rows("SELECT event_type FROM analytics_events WHERE batch_id IS NOT NULL") {
                            it.getString(1)
                        },
                    )
                }
            }
        }

    @Test
    fun `walk in staff and QR batches keep one order through seating move and payment`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(seatingClock = seatingClock, enableCheckoutOutboxInTests = true),
                )
            }
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (otherVenue, _) = seedSeating(ds)
                val menuItem =
                    ds.connection.use { c ->
                        c.write("UPDATE venues SET staff_chat_id=-601 WHERE id=?", venue)
                        c.write("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (1004,1004)")
                        c.write(
                            "INSERT INTO venue_subscriptions(venue_id,status,paid_start) " +
                                "VALUES (?, 'ACTIVE', CURRENT_TIMESTAMP)",
                            venue,
                        )
                        c.write(
                            "UPDATE table_tokens SET token='staff-test-qr' WHERE table_id=? AND is_active",
                            tables[0],
                        )
                        val category =
                            c.insert("INSERT INTO menu_categories(venue_id,name,sort_order) VALUES (?,'Tea',0)", venue)
                        c.insert(
                            "INSERT INTO menu_items(venue_id,category_id,name,price_minor) VALUES (?,?,'Tea',100)",
                            venue,
                            category,
                        )
                    }

                suspend fun request(
                    path: String,
                    body: String? = null,
                    user: Long = STAFF,
                    expected: HttpStatusCode = HttpStatusCode.OK,
                ): String {
                    val response =
                        if (body == null) {
                            client.get(path) { bearerAuth(tokens.issueToken(user).token) }
                        } else {
                            client.post(path) {
                                bearerAuth(tokens.issueToken(user).token)
                                contentType(ContentType.Application.Json)
                                setBody(body)
                            }
                        }
                    return response.bodyAsText().also { assertEquals(expected, response.status, "$path: $it") }
                }

                suspend fun hall(command: SeatingCommand): SeatingResult =
                    seatingJson.decodeFromString(
                        request("/api/venue/$venue/hall/commands", seatingJson.encodeToString(command)),
                    )

                suspend fun accounting() =
                    seatingJson.decodeFromString<AccountingState>(
                        request("/api/venue/$venue/accounting", user = OWNER),
                    ).current!!

                val arrived = hall(cmd("ARRIVE_WALK_IN").copy(partySize = 2))

                fun path(tenant: Long = venue) = "/api/venue/visits/${arrived.id}/order-submissions?venueId=$tenant"

                fun payload(
                    key: String,
                    qty: Int,
                    tabId: Long? = null,
                ): String {
                    val target = if (tabId == null) "" else ""","tabId":$tabId"""
                    return """{"requestId":"$key","items":[{"itemId":$menuItem,"qty":$qty}]$target}"""
                }

                val original = payload("first", 2)
                request(path(), original, user = 1003L, expected = HttpStatusCode.Forbidden)
                request(path(otherVenue), original, expected = HttpStatusCode.NotFound)
                val first =
                    coroutineScope {
                        val requests = List(2) { async { request(path(), original) } }
                        requests.map { it.await() }.also { assertEquals(it.first(), it.last()) }.first()
                    }
                val orderId = id(first, "orderId")
                assertEquals(
                    accounting().shiftId,
                    id(
                        Json.parseToJsonElement(request("/api/venue/orders/$orderId?venueId=$venue"))
                            .jsonObject.getValue("order").toString(),
                        "accountingShiftId",
                    ),
                )
                request(path(), payload("first", 1), expected = HttpStatusCode.Conflict)
                val initial = accounting().sales.single()
                assertNull(initial.tableId)
                assertEquals("order:$orderId", initial.id)
                assertEquals(200L, initial.payable)
                assertTrue(request("/api/venue/orders/queue?venueId=$venue&status=accepted").contains("Без стола"))
                assertTrue(!request("/api/venue/orders/queue?venueId=$venue").contains("Без стола"))
                ds.connection.use { c -> c.write("UPDATE menu_items SET is_available=FALSE WHERE id=?", menuItem) }
                val staleMenu = request(path(), payload("stopped", 1), expected = HttpStatusCode.BadRequest)
                assertTrue(staleMenu.contains("Some items are unavailable"))
                assertEquals(200L, accounting().sales.single().payable)
                ds.connection.use { c -> c.write("UPDATE menu_items SET is_available=TRUE WHERE id=?", menuItem) }
                assertEquals(orderId, id(request(path(), payload("addon", 1)), "orderId"))
                val blocked =
                    request(
                        "/api/venue/$venue/hall/commands",
                        seatingJson.encodeToString(cmd("LEAVE_VISIT").copy(id = arrived.id)),
                        expected = HttpStatusCode.Conflict,
                    )
                assertTrue(blocked.contains("Сначала завершите активный заказ"))

                val seated = hall(cmd("SEAT").copy(id = arrived.id, tableId = tables[0]))
                val hallState = seatingJson.decodeFromString<HallState>(request("/api/venue/$venue/hall"))
                val session = hallState.visits.single().seating!!.tableSessionId
                assertEquals(orderId, hallState.visits.single().activeOrderId)
                val tab =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) " +
                                "VALUES (?,?,'PERSONAL',1003)",
                            venue,
                            session,
                        ).also { c.write("INSERT INTO tab_member(tab_id,user_id,role) VALUES (?,1003,'OWNER')", it) }
                    }
                val qr =
                    """{"expectedVisitGeneration":"0","tableToken":"staff-test-qr",
                    "tableSessionId":$session,"tabId":$tab,
                    "idempotencyKey":"guest-qr","items":[{"itemId":$menuItem,"qty":1}]}"""
                val guestResponse = request("/api/guest/order/add-batch", qr, user = 1003L)
                val sharedTab =
                    Json.parseToJsonElement(
                        request(
                            "/api/guest/tabs/shared",
                            """{"tableSessionId":$session,"expectedVisitGeneration":"0",
                                "requestId":"shared-privacy-0001"}""",
                            user = 1003L,
                        ),
                    ).jsonObject.getValue("tab").jsonObject.getValue("id").toString()
                val sharedCart =
                    qr.replace("\"tabId\":$tab", "\"tabId\":$sharedTab")
                        .replace("guest-qr", "guest-shared")
                val sharedPreview = sharedCart.replace("\"idempotencyKey\":\"guest-shared\",", "")
                for ((endpoint, cart) in listOf("preview" to sharedPreview, "add-batch" to sharedCart)) {
                    val rejection =
                        request("/api/guest/order/$endpoint", cart, user = 1003L, expected = HttpStatusCode.Conflict)
                    assertTrue(rejection.contains("ACCOUNTING_CONFLICT"))
                    assertTrue(rejection.contains("Этот счёт сейчас недоступен для заказа."))
                    assertTrue(!rejection.contains("позиции без счёта"))
                }
                assertEquals(orderId, id(guestResponse, "orderId"))
                val guestOrderPath =
                    "/api/guest/order/active?tableToken=staff-test-qr&tableSessionId=$session&tabId=$tab"
                request(guestOrderPath, user = 1004L, expected = HttpStatusCode.Forbidden)
                val active = request(guestOrderPath, user = 1003L)
                val guestOrder = Json.parseToJsonElement(active).jsonObject.getValue("order").jsonObject
                assertEquals(1, guestOrder.getValue("batches").let { it as kotlinx.serialization.json.JsonArray }.size)

                val targeted = payload("targeted", 1, tab)
                val targetReceipt = request(path(), targeted)
                assertEquals(orderId, id(targetReceipt, "orderId"))
                assertEquals(targetReceipt, request(path(), targeted))
                request(path(), payload("targeted", 1), expected = HttpStatusCode.Conflict)
                request(path(otherVenue), targeted, expected = HttpStatusCode.NotFound)
                request(path(), targeted, user = 1003L, expected = HttpStatusCode.Forbidden)
                request(
                    path(),
                    targeted.replace("\"qty\":1", "\"qty\":1,\"preferenceNote\":\"staff-only\""),
                    expected = HttpStatusCode.BadRequest,
                )
                request(
                    path(),
                    payload("unknown-tab", 1, Long.MAX_VALUE),
                    expected = HttpStatusCode.NotFound,
                )
                val targetBatch = id(targetReceipt, "batchId")
                val afterTarget =
                    Json.parseToJsonElement(request(guestOrderPath, user = 1003L))
                        .jsonObject.getValue("order").jsonObject
                val visibleBatches = afterTarget.getValue("batches") as kotlinx.serialization.json.JsonArray
                assertEquals(200L, id(afterTarget.toString(), "finalPayableTotalMinor"))
                assertEquals(
                    mapOf(id(guestResponse, "batchId") to "NEW", targetBatch to "ACCEPTED"),
                    visibleBatches.associate {
                        id(it.toString(), "batchId") to it.jsonObject.getValue("status").jsonPrimitive.content
                    },
                )
                assertTrue(visibleBatches.none { "authorUserId" in it.jsonObject || "actorUserId" in it.jsonObject })
                request(guestOrderPath, user = 1004L, expected = HttpStatusCode.Forbidden)
                ds.connection.use { c ->
                    assertEquals(
                        listOf(1003L),
                        c.rows("SELECT user_id FROM tab_member WHERE tab_id=?", tab) { it.getLong(1) },
                    )
                    assertEquals(
                        listOf(STAFF),
                        c.rows(
                            """
                            SELECT s.actor_user_id FROM staff_order_submissions s
                            JOIN audit_log a ON a.entity_id=s.batch_id AND a.actor_user_id=s.actor_user_id
                            JOIN order_batches b ON b.id=s.batch_id
                            WHERE a.action='STAFF_ORDER_SUBMITTED' AND a.entity_type='order_batch'
                              AND b.id=? AND b.tab_id=? AND b.author_user_id IS NULL AND b.source='STAFF'
                              AND b.first_accepted_at IS NOT NULL AND b.first_delivered_at IS NULL
                            """.trimIndent(),
                            targetBatch,
                            tab,
                        ) { it.getLong(1) },
                    )
                    assertEquals(
                        listOf("batch_created", "batch_status_changed"),
                        c.rows(
                            "SELECT event_type FROM analytics_events WHERE batch_id=? ORDER BY id",
                            targetBatch,
                        ) { it.getString(1) },
                    )
                }

                hall(cmd("MOVE").copy(id = seated.id, revision = seated.revision, tableId = tables[2]))
                val sale = accounting().sales.single()
                assertEquals(initial.id, sale.id)
                assertEquals(tables[2], sale.tableId)
                assertEquals(listOf("MINIAPP", "STAFF", "STAFF", "STAFF"), sale.lines.map { it.source }.sorted())
                assertEquals(500L, sale.payable)
                val orderPath = "/api/venue/orders/$orderId"
                val detail = Json.decodeFromString<OrderDetailResponse>(request("$orderPath?venueId=$venue")).order
                val ids = detail.batches.map { it.batchId }
                assertEquals(4, ids.size)
                for (batch in detail.batches) {
                    val statusPath = "$orderPath/status?venueId=$venue"
                    if (batch.batchId == id(guestResponse, "batchId")) {
                        assertEquals("MINIAPP", batch.source)
                        assertEquals("new", batch.status)
                        request(statusPath, transition(batch.batchId, batch.tabId, "new", "accepted"))
                    } else {
                        assertEquals("STAFF", batch.source)
                        assertEquals("accepted", batch.status)
                    }
                    request(statusPath, transition(batch.batchId, batch.tabId, "accepted", "delivered"))
                }
                assertEquals(targetReceipt, request(path(), targeted))
                val serviceClose = """{"expectedBatchIds":$ids,"expectedSessionId":$session}"""
                request("$orderPath/close?venueId=$venue", serviceClose, expected = HttpStatusCode.Conflict)
                request("$orderPath/close?venueId=$venue", """{"expectedBatchIds":$ids}""")
                val settledVisit =
                    seatingJson.decodeFromString<HallState>(request("/api/venue/$venue/hall")).visits.single()
                assertNull(settledVisit.activeOrderId)
                assertEquals(orderId, settledVisit.latestClosedOrderId)
                assertEquals(tables[2], settledVisit.seating?.tableId)
                val otherHall =
                    seatingJson.decodeFromString<HallState>(request("/api/venue/$otherVenue/hall"))
                assertTrue(otherHall.visits.isEmpty())
                val shift = accounting()
                val payment =
                    AccountingCommand(
                        requestId = "pay-staff-and-qr",
                        action = "PAY",
                        shiftId = shift.shiftId,
                        saleId = sale.id,
                        expectedVersion = shift.sales.single().version,
                        paymentMethod = "CASH",
                        amountMinor = 500,
                    )
                repeat(2) {
                    request("/api/venue/$venue/accounting/commands", seatingJson.encodeToString(payment), user = OWNER)
                }
                val paid = accounting()
                assertEquals(1, paid.sales.size)
                assertEquals(500L, paid.sales.single().paid)
                assertEquals(1, paid.sales.single().payments.size)
                ds.connection.use { c ->
                    assertEquals(
                        2,
                        c.rows(
                            "SELECT COUNT(*) FROM order_batches " +
                                "WHERE source='STAFF' AND author_user_id IS NULL AND tab_id IS NULL",
                        ) { it.getInt(1) }.single(),
                    )
                    assertEquals(
                        3,
                        c.rows(
                            "SELECT COUNT(*) FROM audit_log WHERE action='STAFF_ORDER_SUBMITTED'",
                        ) { it.getInt(1) }.single(),
                    )
                }
                val walkIn = hall(cmd("ARRIVE_WALK_IN").copy(partySize = 1))
                val unseatedReceipt =
                    request(
                        "/api/venue/visits/${walkIn.id}/order-submissions?venueId=$venue",
                        payload("unseated", 1),
                    )
                val unseated = id(unseatedReceipt, "orderId")
                val unseatedPath = "/api/venue/orders/$unseated"
                for (status in listOf("cooking", "delivering", "delivered")) {
                    request("$unseatedPath/status?venueId=$venue", """{"nextStatus":"$status"}""")
                }
                request("$unseatedPath/close?venueId=$venue", "{}")
                val withoutTable = accounting().sales.single { it.id == "order:$unseated" }
                assertNull(withoutTable.tableId)
                val cash =
                    payment.copy(
                        requestId = "pay-only-staff-without-table",
                        saleId = withoutTable.id,
                        amountMinor = 100,
                        expectedVersion = withoutTable.version,
                    )
                val hallPath = "/api/venue/$venue/hall"
                val beforeSeat =
                    seatingJson.decodeFromString<HallState>(request(hallPath)).visits.single { it.id == walkIn.id }
                assertNull(beforeSeat.seating)
                assertEquals(unseated, beforeSeat.latestClosedOrderId)
                val lateSeat = hall(cmd("SEAT").copy(id = walkIn.id, tableId = tables[0]))
                val afterSeat =
                    seatingJson.decodeFromString<HallState>(request(hallPath)).visits.single { it.id == walkIn.id }
                assertEquals(tables[0], afterSeat.seating?.tableId)
                assertEquals(unseated, afterSeat.latestClosedOrderId)
                assertNull(accounting().sales.single { it.id == withoutTable.id }.tableId)
                // The order was closed before seating. Its table stays null but the visit still owes the balance.
                val departure =
                    cmd("RELEASE").copy(
                        id = lateSeat.id,
                        revision = lateSeat.revision,
                        expectedSessionId = requireNotNull(afterSeat.seating).tableSessionId,
                    )
                val unpaid =
                    request(
                        "$hallPath/commands",
                        seatingJson.encodeToString(departure),
                        expected = HttpStatusCode.Conflict,
                    )
                assertTrue(unpaid.contains("неоплаченный счёт"))
                request("/api/venue/$venue/accounting/commands", seatingJson.encodeToString(cash), user = OWNER)
                hall(departure)
                request(
                    "/api/venue/visits/${walkIn.id}/order-submissions?venueId=$venue",
                    payload("after-leaving", 1),
                    expected = HttpStatusCode.NotFound,
                )
                assertEquals(
                    unseatedReceipt,
                    request("/api/venue/visits/${walkIn.id}/order-submissions?venueId=$venue", payload("unseated", 1)),
                )
                val finalReport = accounting()
                assertEquals(2, finalReport.sales.size)
                assertEquals(600L, finalReport.totals.paidMinor)
                ds.connection.use { c ->
                    assertEquals(
                        5,
                        c.rows(
                            "SELECT COUNT(*) FROM telegram_outbox WHERE method='guestCheckoutStaff'",
                        ) { it.getInt(1) }.single(),
                    )
                }

                verifySplitVisit(
                    client, tokens, ds, venue, tables[0], menuItem, finalReport.shiftId, payment,
                    ::request, ::hall, ::accounting, ::payload,
                )
                ds.connection.use { c -> c.write("UPDATE venues SET status='DELETED' WHERE id=?", venue) }
                request(path(), original, expected = HttpStatusCode.Forbidden)
            }
        }

    private suspend fun verifyDutyCutoff(
        ds: DataSource,
        venue: Long,
        splitSaleId: String,
        splitOrderPath: String,
        partial: AccountingCommand,
        accounting: suspend () -> AccountingReport,
        send: suspend (String, String?, Long, HttpStatusCode) -> String,
    ) {
        val paidOnce = accounting()
        assertEquals(100L, paidOnce.sales.single { it.id == splitSaleId }.paid)
        ds.connection.use { c ->
            c.write("UPDATE venues SET duty_epoch='schedule' WHERE id=?", venue)
            c.dutyFixture(venue, STAFF, Instant.now())
        }
        val openOrder = send("$splitOrderPath?venueId=$venue", null, STAFF, HttpStatusCode.OK)
        ds.connection.use { it.stopFixture(venue, STAFF) }
        send("$splitOrderPath?venueId=$venue", null, STAFF, HttpStatusCode.Forbidden)
        send(
            "/api/venue/$venue/accounting/commands",
            seatingJson.encodeToString(partial),
            STAFF,
            HttpStatusCode.Forbidden,
        )
        val protectedReport = accounting()
        assertEquals(paidOnce.shiftId, protectedReport.shiftId)
        assertEquals(paidOnce.totals, protectedReport.totals)
        assertEquals(paidOnce.sales, protectedReport.sales)
        ds.connection.use { it.write("UPDATE venues SET duty_epoch=NULL WHERE id=?", venue) }
        assertEquals(openOrder, send("$splitOrderPath?venueId=$venue", null, STAFF, HttpStatusCode.OK))
    }

    private fun transition(
        batchId: Long,
        tabId: Long?,
        from: String,
        to: String,
    ) = """{"batchId":$batchId,"expectedTabId":$tabId,"expectedStatus":"$from","nextStatus":"$to"}"""

    private suspend fun verifySplitVisit(
        client: HttpClient,
        tokens: SessionTokenService,
        ds: DataSource,
        venue: Long,
        table: Long,
        menuItem: Long,
        shiftId: Long,
        payment: AccountingCommand,
        send: suspend (String, String?, Long, HttpStatusCode) -> String,
        hall: suspend (SeatingCommand) -> SeatingResult,
        accounting: suspend () -> AccountingReport,
        payload: (String, Int, Long?) -> String,
    ) {
        suspend fun request(
            path: String,
            body: String? = null,
            user: Long = STAFF,
            expected: HttpStatusCode = HttpStatusCode.OK,
        ): String = send(path, body, user, expected)

        val hallPath = "/api/venue/$venue/hall"
        val splitVisit = hall(cmd("ARRIVE_WALK_IN").copy(partySize = 2))
        hall(cmd("SEAT").copy(id = splitVisit.id, tableId = table))
        val splitSession =
            seatingJson.decodeFromString<HallState>(request(hallPath))
                .visits.single { it.id == splitVisit.id }.seating!!.tableSessionId
        val accounts =
            ds.connection.use { c ->
                val anonymous =
                    c.insert(
                        "INSERT INTO tab(venue_id,table_session_id,type) VALUES (?,?,'ANONYMOUS')",
                        venue,
                        splitSession,
                    )
                val personal =
                    c.insert(
                        "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) VALUES (?,?,'PERSONAL',?)",
                        venue,
                        splitSession,
                        STAFF,
                    )
                c.write("INSERT INTO tab_member(tab_id,user_id,role) VALUES (?,?,'OWNER')", personal, STAFF)
                listOf(anonymous, personal)
            }
        val splitPath = "/api/venue/visits/${splitVisit.id}/order-submissions?venueId=$venue"
        // The same employee uses two different entry points. Only the venue command may accept its own batch.
        val qr =
            """{"expectedVisitGeneration":"0","tableToken":"staff-test-qr",
            "tableSessionId":$splitSession,"tabId":${accounts[1]},
            "idempotencyKey":"employee-as-guest","items":[{"itemId":$menuItem,"qty":1}]}"""
        val manual = payload("split-first", 2, accounts[0])
        val (first, guest) =
            coroutineScope {
                val guestRequest = async { request("/api/guest/order/add-batch", qr) }
                val submits = List(2) { async { request(splitPath, manual) } }
                val receipt = submits.first().await()
                assertEquals(receipt, submits.last().await())
                receipt to guestRequest.await()
            }
        val splitOrder = id(first, "orderId")
        val firstBatch = id(first, "batchId")
        assertEquals(splitOrder, id(guest, "orderId"))
        val later = id(guest, "batchId")
        val splitOrderPath = "/api/venue/orders/$splitOrder"
        val statusPath = "$splitOrderPath/status?venueId=$venue"
        val closePath = "$splitOrderPath/close?venueId=$venue"

        suspend fun detail() =
            Json.decodeFromString<OrderDetailResponse>(request("$splitOrderPath?venueId=$venue")).order

        val before = detail()
        assertTrue(before.supportsBatchActions)
        assertEquals("Europe/Moscow", before.timezone)
        assertEquals(2, before.batches.size)
        val original = before.batches.single { it.batchId == firstBatch }
        assertEquals("Гость 1", original.tabDisplayLabel)
        assertEquals("STAFF" to "accepted", original.source to original.status)
        val fromQr = before.batches.single { it.batchId == later }
        assertEquals("MINIAPP" to "new", fromQr.source to fromQr.status)
        assertEquals("Личный счёт 1", fromQr.tabDisplayLabel)
        assertEquals(first, request(splitPath, manual))
        ds.connection.use { c ->
            assertEquals(
                listOf(STAFF),
                c.rows(
                    "SELECT actor_user_id FROM order_audit_log WHERE order_id=? AND actor_role='STAFF' " +
                        "AND action='BATCH_STATUS_CHANGE' AND from_status='new' AND to_status='accepted'",
                    splitOrder,
                ) { it.getLong(1) },
            )
            assertEquals(
                listOf(firstBatch),
                c.rows(
                    "SELECT batch_id FROM order_batch_status_facts WHERE order_id=? AND from_status='NEW' " +
                        "AND to_status='ACCEPTED' AND transition_sequence=1",
                    splitOrder,
                ) { it.getLong(1) },
            )
        }
        request(
            statusPath,
            transition(original.batchId, accounts[1], "accepted", "delivered"),
            expected = HttpStatusCode.Conflict,
        )
        val accept = transition(original.batchId, original.tabId, "new", "accepted")
        request(statusPath, accept, expected = HttpStatusCode.Conflict)
        val delivery = transition(original.batchId, original.tabId, "accepted", "delivered")
        val outcomes =
            coroutineScope {
                List(2) {
                    async {
                        client.post(statusPath) {
                            bearerAuth(tokens.issueToken(STAFF).token)
                            contentType(ContentType.Application.Json)
                            setBody(delivery)
                        }.status
                    }
                }.map { it.await() }
            }
        assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), outcomes.toSet())
        val served = detail()
        assertEquals(
            mapOf(firstBatch to "delivered", later to "new"),
            served.batches.associate { it.batchId to it.status },
        )
        assertTrue(served.hasUnsettledSplitBill)
        request(statusPath, """{"nextStatus":"accepted"}""", expected = HttpStatusCode.Conflict)
        request(closePath, """{"expectedBatchIds":[$firstBatch]}""", expected = HttpStatusCode.Conflict)
        val rejectPath = "$splitOrderPath/reject?venueId=$venue"
        val refusal =
            """{"batchId":$later,"expectedTabId":${accounts[1]},"expectedStatus":"new","reasonCode":"NO_STOCK"}"""
        request(rejectPath, refusal, expected = HttpStatusCode.Forbidden)
        request(rejectPath, refusal, user = OWNER)
        request(rejectPath, refusal, user = OWNER, expected = HttpStatusCode.Conflict)
        val rejected = detail()
        assertEquals("delivered", rejected.status)
        assertEquals(200L, rejected.bill.finalPayableTotalMinor)
        assertEquals("NO_STOCK", rejected.batches.single { it.batchId == later }.rejectedReasonCode)
        ds.connection.use { c ->
            val facts =
                c.rows(
                    "SELECT batch_id,to_status FROM order_batch_status_facts WHERE order_id=? ORDER BY batch_id," +
                        "transition_sequence",
                    splitOrder,
                ) { it.getLong(1) to it.getString(2) }
            assertEquals(
                listOf(firstBatch to "ACCEPTED", firstBatch to "DELIVERED", later to "REJECTED").sortedBy { it.first },
                facts,
            )
        }
        request(closePath, """{"expectedBatchIds":[$firstBatch,$later]}""", expected = HttpStatusCode.Conflict)
        val splitSaleId = "order:$splitOrder"
        val freeze =
            AccountingCommand(
                requestId = "freeze-first-account",
                action = "FREEZE_TAB",
                shiftId = shiftId,
                saleId = splitSaleId,
                tabId = accounts[0],
                expectedTabVersion = 0,
                expectedTabPayableMinor = 200,
                expectedTabLines =
                    accounting().sales.single { it.id == splitSaleId }.lines.filter {
                        it.tabId == accounts[0]
                    },
            )

        suspend fun settle(
            command: AccountingCommand,
            expected: HttpStatusCode = HttpStatusCode.OK,
        ) {
            request(
                "/api/venue/$venue/accounting/commands",
                seatingJson.encodeToString(command),
                user = OWNER,
                expected = expected,
            )
        }

        settle(freeze)
        request(splitPath, payload("frozen-target", 1, accounts[0]), expected = HttpStatusCode.Conflict)
        request(splitPath, payload("unallocated", 1, null), expected = HttpStatusCode.Conflict)
        settle(
            payment.copy(requestId = "forbid-whole-order-payment", saleId = splitSaleId),
            HttpStatusCode.Conflict,
        )
        val partial =
            freeze.copy(
                requestId = "partial-first-account",
                action = "PAY",
                expectedTabVersion = 1,
                expectedTabPayableMinor = null,
                expectedTabLines = null,
                paymentMethod = "CASH",
                amountMinor = 100,
            )
        coroutineScope {
            val retries = List(2) { async { settle(partial) } }
            retries.forEach { it.await() }
        }
        verifyDutyCutoff(ds, venue, splitSaleId, splitOrderPath, partial, accounting, send)
        val queue =
            Json.decodeFromString<OrdersQueueResponse>(
                request("/api/venue/orders/queue?venueId=$venue&status=all"),
            )
        val row = queue.items.single { it.orderId == splitOrder }
        assertEquals(200L, row.orderTotalMinor)
        assertEquals(rejected.bill.currency, row.currency)
        assertEquals(detail().bill.finalPayableTotalMinor, row.orderTotalMinor)
        val complete = partial.copy(requestId = "complete-first-account", expectedTabVersion = 2)
        val concurrentPayments =
            coroutineScope {
                listOf(complete, complete.copy(requestId = "parallel-first-account")).map { command ->
                    async {
                        client.post("/api/venue/$venue/accounting/commands") {
                            bearerAuth(tokens.issueToken(OWNER).token)
                            contentType(ContentType.Application.Json)
                            setBody(seatingJson.encodeToString(command))
                        }.status
                    }
                }.map { it.await() }
            }
        assertEquals(setOf(HttpStatusCode.OK, HttpStatusCode.Conflict), concurrentPayments.toSet())
        val paidTab = accounting().sales.single { it.id == splitSaleId }.tabSettlements.single()
        assertTrue(paidTab.closed)
        assertEquals(0L, paidTab.remainingMinor)
        val other = request(splitPath, payload("split-other", 1, accounts[1]))
        assertEquals(splitOrder, id(other, "orderId"))
        val otherBatch = id(other, "batchId")
        val splitSale = accounting().sales.single { it.id == splitSaleId }
        assertEquals(300L, splitSale.payable)
        assertEquals(200L, splitSale.paid)
        assertTrue(!splitSale.orderClosed)
        assertEquals("accepted", detail().batches.single { it.batchId == otherBatch }.status)
        request(statusPath, transition(otherBatch, accounts[1], "accepted", "delivered"))
        settle(
            freeze.copy(
                requestId = "freeze-other-account",
                tabId = accounts[1],
                expectedTabPayableMinor = 100,
                expectedTabLines = splitSale.lines.filter { it.tabId == accounts[1] },
            ),
        )
        settle(partial.copy(requestId = "pay-other-account", tabId = accounts[1]))
        settle(
            partial.copy(
                requestId = "correct-first-account",
                action = "VOID_PAYMENT",
                expectedTabVersion = 3,
                paymentMethod = null,
                amountMinor = null,
                paymentId = partial.requestId,
                reason = "Исправление тестовой записи",
            ),
        )
        val afterCorrection = accounting().sales.single { it.id == splitSaleId }
        assertEquals(200L, afterCorrection.paid)
        assertEquals(100L, afterCorrection.tabSettlements.single { it.tabId == accounts[0] }.remainingMinor)
        assertEquals(0L, afterCorrection.tabSettlements.single { it.tabId == accounts[1] }.remainingMinor)
        request(splitPath, payload("void-stays-frozen", 1, accounts[0]), expected = HttpStatusCode.NotFound)

        val firstAccount = afterCorrection.tabSettlements.single { it.tabId == accounts[0] }
        settle(
            partial.copy(requestId = "settle-after-correction", expectedTabVersion = firstAccount.version),
        )
        val fullyPaid = accounting().sales.single { it.id == splitSaleId }
        assertEquals(300L, fullyPaid.paid)
        assertTrue(fullyPaid.tabSettlements.all { it.closed && it.remainingMinor == 0L })
        assertTrue(!fullyPaid.orderClosed)
        assertTrue(!detail().hasUnsettledSplitBill)
        request(closePath, """{"expectedBatchIds":[$firstBatch,$later]}""", expected = HttpStatusCode.Conflict)
        request(closePath, """{"expectedBatchIds":[$firstBatch,$later,$otherBatch]}""")
        val paidVisit =
            seatingJson.decodeFromString<HallState>(request(hallPath)).visits.single { it.id == splitVisit.id }
        val paidSeating = requireNotNull(paidVisit.seating)
        assertEquals(splitOrder, paidVisit.latestClosedOrderId)
        assertNull(paidVisit.activeOrderId)
        assertEquals(table, paidSeating.tableId)

        val release = cmd("RELEASE").copy(id = paidSeating.id, revision = paidSeating.revision)
        settle(
            partial.copy(
                requestId = "correct-closed-account",
                action = "VOID_PAYMENT",
                expectedTabVersion = fullyPaid.tabSettlements.single { it.tabId == accounts[0] }.version,
                paymentId = "settle-after-correction",
                paymentMethod = null,
                amountMinor = null,
                reason = "Исправление оплаты закрытого заказа",
            ),
        )
        val refused =
            request("$hallPath/commands", seatingJson.encodeToString(release), expected = HttpStatusCode.Conflict)
        assertTrue(refused.contains("Сначала оплатите остаток по отдельным счетам посещения."))
        val corrected =
            accounting().sales.single { it.id == splitSaleId }.tabSettlements.single { it.tabId == accounts[0] }
        settle(partial.copy(requestId = "repay-closed-account", expectedTabVersion = corrected.version))
        hall(release)
        val released = seatingJson.decodeFromString<HallState>(request(hallPath))
        assertTrue(released.visits.none { it.id == splitVisit.id })
        assertEquals("FREE", released.tables.single { it.id == table }.state)
        request(splitPath, payload("after-split-release", 1, accounts[1]), expected = HttpStatusCode.NotFound)

        // A fresh physical seating can start with a staff order before anyone scans a QR.
        val fresh = hall(cmd("ARRIVE_WALK_IN").copy(partySize = 2))
        val currentSeat = hall(cmd("SEAT").copy(id = fresh.id, tableId = table))
        val session =
            seatingJson.decodeFromString<HallState>(request(hallPath))
                .visits.single { it.id == fresh.id }.seating!!.tableSessionId
        val path = "/api/venue/visits/${fresh.id}/order-submissions?venueId=$venue"

        fun start(
            key: String,
            scope: Long,
        ) = payload(key, 1, null).dropLast(1) + ""","openTableBillForSession":$scope}"""

        request(path, start("auto", splitSession), expected = HttpStatusCode.Conflict)
        val receipt = request(path, start("auto", session))
        assertEquals(receipt, request(path, start("auto", session)))
        request(path, start("concurrent", session), expected = HttpStatusCode.Conflict)
        val id = id(receipt, "orderId")
        val orderPath = "/api/venue/orders/$id"
        val order = Json.decodeFromString<OrderDetailResponse>(request("$orderPath?venueId=$venue")).order
        val batch = order.batches.single()
        val target = requireNotNull(batch.tabId)
        assertEquals("Стол", batch.tabDisplayLabel)
        assertEquals("ANONYMOUS", batch.tabType)
        val status = "$orderPath/status?venueId=$venue"
        assertEquals("accepted", batch.status)
        request(status, transition(batch.batchId, target, "accepted", "delivered"))
        val sale = accounting().sales.single { it.orderId == id }
        assertEquals(target, sale.lines.single().tabId)
        settle(
            freeze.copy(
                requestId = "staff-auto-freeze",
                saleId = sale.id,
                tabId = target,
                expectedTabPayableMinor = 100,
                expectedTabLines = sale.lines,
            ),
        )
        settle(partial.copy(requestId = "staff-auto-payment", saleId = sale.id, tabId = target))
        val close = """{"expectedBatchIds":[${batch.batchId}],"expectedSessionId":$session}"""
        request("$orderPath/close?venueId=$venue", close)
        hall(cmd("RELEASE").copy(id = currentSeat.id, revision = currentSeat.revision, expectedSessionId = session))
        val total = accounting().sales.single { it.orderId == id }
        assertTrue(total.orderClosed)
        assertEquals(100L, total.paid)
        assertEquals(target, total.payments.single().tabId)
    }

    private fun id(
        response: String,
        field: String,
    ) = Json.parseToJsonElement(response).jsonObject.getValue(field).jsonPrimitive.content.toLong()
}
