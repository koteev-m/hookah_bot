package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.billing.OwnerBillingOverviewResponse
import com.hookah.platform.backend.miniapp.guest.api.ActiveOrderResponse
import com.hookah.platform.backend.miniapp.guest.api.AddBatchItemDto
import com.hookah.platform.backend.miniapp.guest.api.AddBatchRecalculationResponse
import com.hookah.platform.backend.miniapp.guest.api.AddBatchRequest
import com.hookah.platform.backend.miniapp.guest.api.AddBatchResponse
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewDto
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewRequest
import com.hookah.platform.backend.miniapp.guest.api.CartPreviewResponse
import com.hookah.platform.backend.miniapp.guest.api.GiftDecisionDto
import com.hookah.platform.backend.miniapp.guest.api.GuestBillRequestRequest
import com.hookah.platform.backend.miniapp.guest.api.GuestBillRequestResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabsResponse
import com.hookah.platform.backend.miniapp.guest.api.MenuResponse
import com.hookah.platform.backend.miniapp.guest.api.StaffCallRequest
import com.hookah.platform.backend.miniapp.guest.db.GuestOrderContextCheckpoint
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.miniapp.venue.menu.MENU_ITEM_PRICE_CHANGED_AUDIT_ACTION
import com.hookah.platform.backend.miniapp.venue.menu.MENU_ITEM_RENAMED_AUDIT_ACTION
import com.hookah.platform.backend.miniapp.venue.menu.MenuItemAvailabilitySource
import com.hookah.platform.backend.miniapp.venue.menu.MenuOptionDeleteSource
import com.hookah.platform.backend.miniapp.venue.menu.VenueMenuRepository
import com.hookah.platform.backend.miniapp.venue.orders.OrderWorkflowStatus
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.module
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.platform.PlatformMarkInvoicePaidRequest
import com.hookah.platform.backend.promotions.GiftDecisionCartItem
import com.hookah.platform.backend.promotions.GiftDecisionCartScope
import com.hookah.platform.backend.promotions.GiftDecisionCommand
import com.hookah.platform.backend.promotions.GiftDecisionOfferIdentity
import com.hookah.platform.backend.promotions.GiftDecisionOfferType
import com.hookah.platform.backend.promotions.GiftDecisionScopeTokenService
import com.hookah.platform.backend.promotions.MiniAppGiftDecisionAdapter
import com.hookah.platform.backend.promotions.PromotionGiftDecisionAction
import com.hookah.platform.backend.promotions.PromotionGiftOfferStatus
import com.hookah.platform.backend.promotions.TelegramGiftDecisionAdapter
import com.hookah.platform.backend.telegram.NewBatchNotification
import com.hookah.platform.backend.telegram.StaffBillRequestNotification
import com.hookah.platform.backend.telegram.StaffChatNotificationResult
import com.hookah.platform.backend.telegram.StaffChatNotifier
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.telegram.db.GiftDecisionRequiredException
import com.hookah.platform.backend.telegram.db.GuestOrderWriteCheckpoint
import com.hookah.platform.backend.telegram.db.OrderBatchItemInput
import com.hookah.platform.backend.telegram.db.OrdersRepository
import com.hookah.platform.backend.telegram.db.PromotionApplicationRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.StaffChatNotificationRepository
import com.hookah.platform.backend.telegram.db.VenueNotificationSetting
import com.hookah.platform.backend.telegram.db.VenuePromotionRuleRepository
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.test.assertApiErrorEnvelope
import com.hookah.platform.backend.test.seedH2TelegramActor
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.h2.jdbcx.JdbcDataSource
import java.sql.DriverManager
import java.sql.SQLException
import java.sql.Statement
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.UUID
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail

class GuestOrderRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val appEnv = "test"
    private val persistenceSnapshotTables =
        listOf(
            "table_sessions",
            "guest_table_session_exits",
            "tab",
            "tab_member",
            "telegram_chat_context",
            "telegram_dialog_state",
            "orders",
            "order_batches",
            "order_batch_items",
            "order_batch_item_options",
            "order_service_charges",
            "order_promotion_applications",
            "order_batch_item_promotion_adjustments",
            "order_promotion_reward_items",
            "staff_calls",
            "guest_batch_idempotency",
            "analytics_events",
            "telegram_outbox",
        )

    private data class ExpectedCartMenuIssue(
        val cartLineRef: String,
        val itemId: Long,
        val optionId: Long?,
        val selectionKind: String,
        val reason: String,
    )

    @Test
    fun `cart preview database failure remains generic database unavailable`() {
        runBlocking {
            val dataSource = mockk<DataSource>()
            every { dataSource.connection } throws SQLException("database offline")

            assertFailsWith<DatabaseUnavailableException> {
                OrdersRepository(dataSource).previewGuestOrderBatch(
                    venueId = 1L,
                    userId = TELEGRAM_USER_ID,
                    items =
                        listOf(
                            OrderBatchItemInput(
                                cartLineRef = "db-error-line",
                                itemId = 1L,
                                qty = 1,
                            ),
                        ),
                )
            }
        }
    }

    @Test
    fun `active returns null when no active order`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-none")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 4)
            seedTableToken(jdbcUrl, tableId, "active-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val response =
                client.get(
                    "/api/guest/order/active?tableToken=active-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(ActiveOrderResponse.serializer(), response.bodyAsText())
            assertNull(payload.order)
        }

    @Test
    fun `add-batch exact replay returns same batch and changed payload conflicts without writes`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-add")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 8)
            seedTableToken(jdbcUrl, tableId, "batch-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Tea")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "batch-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-batch-token-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 2)),
                    comment = "First batch",
                )
            val firstResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val firstPayload = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            assertEquals(HttpStatusCode.OK, firstResponse.status)
            val committedSnapshot = persistenceSnapshot(jdbcUrl)

            val secondResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val secondPayload = json.decodeFromString(AddBatchResponse.serializer(), secondResponse.bodyAsText())

            assertEquals(HttpStatusCode.OK, secondResponse.status)
            assertEquals(firstPayload.orderId, secondPayload.orderId)
            assertEquals(firstPayload.batchId, secondPayload.batchId)
            assertEquals(committedSnapshot, persistenceSnapshot(jdbcUrl))

            val mismatchSnapshot = persistenceSnapshot(jdbcUrl)
            val mismatchResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            request.copy(
                                comment = "Second batch",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 5)),
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.Conflict, mismatchResponse.status)
            val mismatchError =
                assertApiErrorEnvelope(
                    mismatchResponse,
                    ApiErrorCodes.ORDER_IDEMPOTENCY_PAYLOAD_MISMATCH,
                )
            assertEquals(
                "Этот ключ отправки уже связан с другим составом. " +
                    "Проверьте активный заказ или повторите исходную отправку.",
                mismatchError.error.message,
            )
            assertEquals(mismatchSnapshot, persistenceSnapshot(jdbcUrl))

            val activeResponse =
                client.get(
                    "/api/guest/order/active?tableToken=batch-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, activeResponse.status)
            val activePayload = json.decodeFromString(ActiveOrderResponse.serializer(), activeResponse.bodyAsText())
            val order = activePayload.order
            assertNotNull(order)
            assertEquals(1, order.displayNumber)
            assertNotNull(order.displayDate)
            assertEquals(tableSessionId, order.tableSessionId)
            assertEquals(personalTabId, order.tabId)
            assertEquals(1, order.batches.size)
            val activeItem = order.batches.first().items.first()
            assertEquals(itemId, activeItem.itemId)
            assertEquals("Tea", activeItem.name)
            assertEquals(200L, activeItem.lineGrossMinor)
            assertEquals(200L, order.grossTotalMinor)
            assertEquals(200L, order.finalPayableTotalMinor)
            assertEquals(1, countRows(jdbcUrl, "orders"))
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(1, countRows(jdbcUrl, "guest_batch_idempotency"))
            assertEquals(1, countAnalyticsEvents(jdbcUrl, "batch_created", venueId))
            DriverManager.getConnection(jdbcUrl, "sa", "").use { c ->
                c.createStatement().use { statement ->
                    statement.executeQuery(
                        "SELECT payload_json FROM analytics_events WHERE event_type = 'batch_created'",
                    )
                        .use { rs ->
                            assertTrue(rs.next())
                            val event = json.parseToJsonElement(rs.getString(1)).jsonObject
                            assertEquals("2", event.getValue("contractVersion").jsonPrimitive.content)
                            assertEquals("MINIAPP", event.getValue("channel").jsonPrimitive.content)
                            assertEquals(
                                "order_batch_created",
                                event.getValue("canonicalEventType").jsonPrimitive.content,
                            )
                            assertNotNull(event["occurredAt"])
                            assertFalse(rs.next())
                        }
                    statement.executeQuery("SELECT status_history_complete, first_accepted_at FROM order_batches")
                        .use { rs ->
                            assertTrue(rs.next())
                            assertTrue(rs.getBoolean(1))
                            assertEquals(null, rs.getTimestamp(2))
                        }
                }
            }
        }

    @Test
    fun `legacy replay with lost selected option id is unverifiable without writes`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-legacy-lost-option-replay")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 9)
            val tableToken = "legacy-lost-option-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Legacy option item")
            val optionId = seedMenuOption(jdbcUrl, venueId, itemId, "Legacy deleted option")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val idempotencyKey = "legacy-lost-option-replay-key"
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = tableToken,
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = idempotencyKey,
                    items =
                        listOf(
                            AddBatchItemDto(
                                itemId = itemId,
                                qty = 2,
                                selectedOptionId = optionId,
                                preferenceNote = "поменьше льда",
                            ),
                        ),
                    comment = "Legacy replay",
                )

            val createdResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            assertEquals(HttpStatusCode.OK, createdResponse.status)
            val created = json.decodeFromString(AddBatchResponse.serializer(), createdResponse.bodyAsText())

            deleteRow(jdbcUrl, "menu_item_options", optionId)
            assertNull(assertNotNull(fetchSelectedOptionSnapshot(jdbcUrl, created.batchId)).optionId)
            clearGuestBatchRequestFingerprint(jdbcUrl, tableSessionId, idempotencyKey)
            val beforeReplay = persistenceSnapshot(jdbcUrl)

            val replayResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.Conflict, replayResponse.status)
            val replayError =
                assertApiErrorEnvelope(
                    replayResponse,
                    ApiErrorCodes.ORDER_IDEMPOTENCY_REPLAY_UNVERIFIABLE,
                )
            assertEquals(
                "Не удалось безопасно повторить старую отправку. " +
                    "Проверьте активный заказ. Исходная отправка сохранена.",
                replayError.error.message,
            )
            assertEquals(beforeReplay, persistenceSnapshot(jdbcUrl))
        }

    @Test
    fun `platform owner payload mismatch returns conflict without writes or notification`() =
        testApplication {
            val ownerUserId = 9_900_137L
            val jdbcUrl = buildJdbcUrl("guest-order-platform-idempotency-mismatch")
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerUserId)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<NewBatchNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } answers {
                notifications += invocation.args[0] as NewBatchNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 137)
            val tableToken = "platform-idempotency-mismatch-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Platform mismatch item")
            val optionId = seedMenuOption(jdbcUrl, venueId, itemId, "Platform mismatch option")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, ownerUserId)
            seedConfirmedPlatformGuestContext(
                tableSessionId = tableSessionId,
                jdbcUrl = jdbcUrl,
                chatId = 7_700_137L,
                userId = ownerUserId,
                venueId = venueId,
                tableId = tableId,
                tableToken = tableToken,
            )
            val token = issueToken(config, ownerUserId)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = tableToken,
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "platform-idempotency-mismatch-key",
                    items =
                        listOf(
                            AddBatchItemDto(
                                cartLineRef = "platform-mismatch-line",
                                itemId = itemId,
                                qty = 1,
                                selectedOptionId = optionId,
                                preferenceNote = "покрепче",
                            ),
                        ),
                    comment = "Platform baseline",
                )

            suspend fun submit(payload: AddBatchRequest): HttpResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), payload))
                }

            val createdResponse = submit(request)
            assertEquals(HttpStatusCode.OK, createdResponse.status)
            val created = json.decodeFromString(AddBatchResponse.serializer(), createdResponse.bodyAsText())
            assertEquals(1, notifications.size)
            assertEquals(created.batchId, notifications.single().batchId)
            notifications.clear()

            val beforeConflict = persistenceSnapshot(jdbcUrl)
            assertExpandedPlatformOrderSnapshot(beforeConflict, ownerUserId, tableToken)
            assertTrue(
                beforeConflict
                    .getValue("guest_batch_idempotency")
                    .single()
                    .contains("request_fingerprint=v1:"),
            )
            val mismatchResponse =
                submit(
                    request.copy(
                        items =
                            listOf(
                                AddBatchItemDto(
                                    cartLineRef = "platform-mismatch-line",
                                    itemId = itemId,
                                    qty = 3,
                                    selectedOptionId = optionId,
                                    preferenceNote = "покрепче",
                                ),
                            ),
                        comment = "Platform changed payload",
                    ),
                )

            assertEquals(HttpStatusCode.Conflict, mismatchResponse.status)
            val mismatchError =
                assertApiErrorEnvelope(
                    mismatchResponse,
                    ApiErrorCodes.ORDER_IDEMPOTENCY_PAYLOAD_MISMATCH,
                )
            assertEquals(
                "Этот ключ отправки уже связан с другим составом. " +
                    "Проверьте активный заказ или повторите исходную отправку.",
                mismatchError.error.message,
            )
            assertEquals(beforeConflict, persistenceSnapshot(jdbcUrl))
            assertTrue(notifications.isEmpty())
        }

    @Test
    fun `platform owner unverifiable legacy replay returns conflict without writes or notification`() =
        testApplication {
            val ownerUserId = 9_900_138L
            val jdbcUrl = buildJdbcUrl("guest-order-platform-legacy-unverifiable")
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerUserId)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<NewBatchNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } answers {
                notifications += invocation.args[0] as NewBatchNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 138)
            val tableToken = "platform-legacy-unverifiable-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Platform legacy item")
            val optionId = seedMenuOption(jdbcUrl, venueId, itemId, "Platform deleted option")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, ownerUserId)
            seedConfirmedPlatformGuestContext(
                tableSessionId = tableSessionId,
                jdbcUrl = jdbcUrl,
                chatId = 7_700_138L,
                userId = ownerUserId,
                venueId = venueId,
                tableId = tableId,
                tableToken = tableToken,
            )
            val token = issueToken(config, ownerUserId)
            val idempotencyKey = "platform-legacy-unverifiable-key"
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = tableToken,
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = idempotencyKey,
                    items =
                        listOf(
                            AddBatchItemDto(
                                cartLineRef = "platform-legacy-line",
                                itemId = itemId,
                                qty = 2,
                                selectedOptionId = optionId,
                                preferenceNote = "меньше льда",
                            ),
                        ),
                    comment = "Platform legacy replay",
                )

            suspend fun submit(): HttpResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            val createdResponse = submit()
            assertEquals(HttpStatusCode.OK, createdResponse.status)
            val created = json.decodeFromString(AddBatchResponse.serializer(), createdResponse.bodyAsText())
            assertEquals(1, notifications.size)
            assertEquals(created.batchId, notifications.single().batchId)
            notifications.clear()

            deleteRow(jdbcUrl, "menu_item_options", optionId)
            assertNull(assertNotNull(fetchSelectedOptionSnapshot(jdbcUrl, created.batchId)).optionId)
            clearGuestBatchRequestFingerprint(jdbcUrl, tableSessionId, idempotencyKey)
            val beforeReplay = persistenceSnapshot(jdbcUrl)
            assertExpandedPlatformOrderSnapshot(beforeReplay, ownerUserId, tableToken)
            assertTrue(
                beforeReplay
                    .getValue("guest_batch_idempotency")
                    .single()
                    .contains("request_fingerprint=<NULL>"),
            )
            assertTrue(
                beforeReplay
                    .getValue("order_batch_item_options")
                    .single()
                    .contains("menu_item_option_id=<NULL>"),
            )

            val replayResponse = submit()

            assertEquals(HttpStatusCode.Conflict, replayResponse.status)
            val replayError =
                assertApiErrorEnvelope(
                    replayResponse,
                    ApiErrorCodes.ORDER_IDEMPOTENCY_REPLAY_UNVERIFIABLE,
                )
            assertEquals(
                "Не удалось безопасно повторить старую отправку. " +
                    "Проверьте активный заказ. Исходная отправка сохранена.",
                replayError.error.message,
            )
            assertEquals(beforeReplay, persistenceSnapshot(jdbcUrl))
            assertTrue(notifications.isEmpty())
        }

    @Test
    fun `new visit at same table neither reuses nor exposes ended visit order`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-session-scope")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 15)
            seedTableToken(jdbcUrl, tableId, "session-scope-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val firstSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val firstTabId = seedPersonalTab(jdbcUrl, venueId, firstSessionId, TELEGRAM_USER_ID)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Session scoped item")

            val token = issueToken(config)
            val firstResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "session-scope-token",
                                tableSessionId = firstSessionId,
                                tabId = firstTabId,
                                idempotencyKey = "session-scope-1",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                                comment = "first session",
                            ),
                        ),
                    )
                }
            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.prepareStatement(
                    "UPDATE table_sessions SET status = 'ENDED', ended_at = CURRENT_TIMESTAMP WHERE id = ?",
                ).use { statement ->
                    statement.setLong(1, firstSessionId)
                    assertEquals(1, statement.executeUpdate())
                }
            }
            val secondSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val secondTabId = seedPersonalTab(jdbcUrl, venueId, secondSessionId, TELEGRAM_USER_ID)
            val secondResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "session-scope-token",
                                tableSessionId = secondSessionId,
                                tabId = secondTabId,
                                idempotencyKey = "session-scope-2",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                                comment = "second session",
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, firstResponse.status)
            assertEquals(HttpStatusCode.OK, secondResponse.status)
            val firstPayload = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            val secondPayload = json.decodeFromString(AddBatchResponse.serializer(), secondResponse.bodyAsText())
            assertTrue(firstPayload.orderId != secondPayload.orderId)
            assertEquals(firstSessionId, fetchOrderTableSessionId(jdbcUrl, firstPayload.orderId))
            assertEquals(secondSessionId, fetchOrderTableSessionId(jdbcUrl, secondPayload.orderId))

            val firstActiveResponse =
                client.get(
                    "/api/guest/order/active?tableToken=session-scope-token" +
                        "&tableSessionId=$firstSessionId&tabId=$firstTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val secondActiveResponse =
                client.get(
                    "/api/guest/order/active?tableToken=session-scope-token" +
                        "&tableSessionId=$secondSessionId&tabId=$secondTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.NotFound, firstActiveResponse.status)
            assertApiErrorEnvelope(firstActiveResponse, ApiErrorCodes.NOT_FOUND)
            assertEquals(HttpStatusCode.OK, secondActiveResponse.status)
            val secondActiveOrder =
                json.decodeFromString(ActiveOrderResponse.serializer(), secondActiveResponse.bodyAsText()).order
            assertEquals(secondPayload.orderId, secondActiveOrder?.orderId)
            assertEquals(secondSessionId, secondActiveOrder?.tableSessionId)
            assertEquals(secondTabId, secondActiveOrder?.tabId)
            assertEquals(2, countRows(jdbcUrl, "orders"))
            assertEquals(2, countRows(jdbcUrl, "order_batches"))
        }

    @Test
    fun `active explicit tab from another table session is forbidden`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-active-cross-session-tab")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 18)
            seedTableToken(jdbcUrl, tableId, "active-cross-session-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val firstSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val secondSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val firstTabId = seedPersonalTab(jdbcUrl, venueId, firstSessionId, TELEGRAM_USER_ID)
            val secondTabId = seedPersonalTab(jdbcUrl, venueId, secondSessionId, TELEGRAM_USER_ID)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Cross session item")
            val token = issueToken(config)

            val addResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "active-cross-session-token",
                                tableSessionId = firstSessionId,
                                tabId = firstTabId,
                                idempotencyKey = "active-cross-session-owner",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, addResponse.status)

            val response =
                client.get(
                    "/api/guest/order/active?tableToken=active-cross-session-token" +
                        "&tableSessionId=$firstSessionId&tabId=$secondTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `add-batch with different idempotency keys creates two batches`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-add-idem-two")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 11)
            seedTableToken(jdbcUrl, tableId, "batch-two-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Mocha")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val firstRequest =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "batch-two-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-batch-two-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = "First",
                )
            val secondRequest = firstRequest.copy(idempotencyKey = "idem-batch-two-2", comment = "Second")

            val firstResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), firstRequest))
                }
            val secondResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), secondRequest))
                }

            val firstPayload = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            val secondPayload = json.decodeFromString(AddBatchResponse.serializer(), secondResponse.bodyAsText())

            assertEquals(HttpStatusCode.OK, firstResponse.status)
            assertEquals(HttpStatusCode.OK, secondResponse.status)
            assertEquals(firstPayload.orderId, secondPayload.orderId)
            assertTrue(firstPayload.batchId != secondPayload.batchId)
        }

    @Test
    fun `add-batch notifies staff chat live message for first and additional batch`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-staff-chat-live")
            val config = buildConfig(jdbcUrl)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<NewBatchNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } answers {
                notifications += invocation.args[0] as NewBatchNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 12)
            seedTableToken(jdbcUrl, tableId, "staff-chat-live-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Live item", priceMinor = 1_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val firstRequest =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "staff-chat-live-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "staff-chat-live-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = "First",
                )
            val secondRequest =
                firstRequest.copy(
                    idempotencyKey = "staff-chat-live-2",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 2)),
                    comment = "Additional",
                )

            val firstResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), firstRequest))
                }
            val secondResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), secondRequest))
                }
            val firstPayload = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            val secondPayload = json.decodeFromString(AddBatchResponse.serializer(), secondResponse.bodyAsText())

            assertEquals(HttpStatusCode.OK, firstResponse.status)
            assertEquals(HttpStatusCode.OK, secondResponse.status)
            assertEquals(firstPayload.orderId, secondPayload.orderId)
            assertEquals(2, notifications.size)

            val firstNotification = notifications[0]
            val secondNotification = notifications[1]
            assertEquals(venueId, firstNotification.venueId)
            assertEquals(firstPayload.orderId, firstNotification.orderId)
            assertEquals(firstPayload.batchId, firstNotification.batchId)
            assertTrue(firstNotification.isFirstBatch)
            assertEquals(OrderWorkflowStatus.NEW, firstNotification.status)
            assertNotNull(firstNotification.updatedAt)
            assertEquals(firstPayload.pricing.finalPayableTotalMinor, firstNotification.totalPayableMinor)
            assertEquals(firstPayload.pricing.currency, firstNotification.totalCurrency)
            assertEquals(1_000, firstNotification.bill?.finalPayableTotalMinor)
            assertEquals(1, firstNotification.batches.size)
            assertEquals(firstPayload.batchId, firstNotification.batches.single().batchId)
            assertEquals("Основной заказ", firstNotification.batches.single().label)
            assertEquals(OrderWorkflowStatus.NEW, firstNotification.batches.single().status)

            assertEquals(venueId, secondNotification.venueId)
            assertEquals(secondPayload.orderId, secondNotification.orderId)
            assertEquals(secondPayload.batchId, secondNotification.batchId)
            assertTrue(!secondNotification.isFirstBatch)
            assertEquals(OrderWorkflowStatus.NEW, secondNotification.status)
            assertNotNull(secondNotification.updatedAt)
            assertEquals(secondPayload.pricing.finalPayableTotalMinor, secondNotification.totalPayableMinor)
            assertEquals(secondPayload.pricing.currency, secondNotification.totalCurrency)
            assertEquals(3_000, secondNotification.bill?.finalPayableTotalMinor)
            assertEquals(2, secondNotification.batches.size)
            assertEquals("Основной заказ", secondNotification.batches[0].label)
            assertEquals("Дозаказ №1", secondNotification.batches[1].label)
            assertEquals(secondPayload.batchId, secondNotification.batches[1].batchId)
            assertEquals(OrderWorkflowStatus.NEW, secondNotification.batches[1].status)
        }

    @Test
    fun `bill-request stores context notifies once and allows new request after done`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-bill-request")
            val config = buildConfig(jdbcUrl)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<StaffBillRequestNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } returns StaffChatNotificationResult.SENT_OR_QUEUED
            coEvery { staffChatNotifier.notifyBillRequestNow(any()) } answers {
                notifications += invocation.args[0] as StaffBillRequestNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 21)
            seedTableToken(jdbcUrl, tableId, "bill-request-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Bill item", priceMinor = 1_500)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val addResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "bill-request-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "bill-request-order-1",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 2)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, addResponse.status)
            val addPayload = json.decodeFromString(AddBatchResponse.serializer(), addResponse.bodyAsText())

            val billRequest =
                GuestBillRequestRequest(
                    expectedVisitGeneration = "0",
                    expectedOrderId = addPayload.orderId,
                    tableToken = "bill-request-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    paymentMethod = "CARD",
                )
            // A direct Bot reorder displayed for an earlier order must also fail at the SQL writer.
            val beforeReorder = persistenceSnapshot(jdbcUrl)
            val repository = OrdersRepository(h2DataSource(jdbcUrl))
            val stale =
                runCatching {
                    repository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "old-bot-reorder",
                        tabId = personalTabId,
                        comment = null,
                        items = listOf(OrderBatchItemInput(itemId = itemId, qty = 1)),
                        expectedOrderId = addPayload.orderId + 1,
                    )
                }.exceptionOrNull()
            assertTrue(stale is com.hookah.platform.backend.api.VisitGenerationChangedException)
            assertEquals(beforeReorder, persistenceSnapshot(jdbcUrl))
            val beforeWrongOrder = persistenceSnapshot(jdbcUrl)
            val wrongOrder =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            GuestBillRequestRequest.serializer(),
                            billRequest.copy(expectedOrderId = addPayload.orderId + 1),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.Conflict, wrongOrder.status)
            assertEquals(beforeWrongOrder, persistenceSnapshot(jdbcUrl))
            val firstResponse =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(GuestBillRequestRequest.serializer(), billRequest))
                }
            assertEquals(HttpStatusCode.OK, firstResponse.status)
            val firstPayload =
                json.decodeFromString(GuestBillRequestResponse.serializer(), firstResponse.bodyAsText())
            assertFalse(firstPayload.alreadyActive)
            assertEquals("CARD", firstPayload.paymentMethod)
            assertEquals("Картой на месте", firstPayload.paymentMethodLabel)
            assertEquals("Персонал получил запрос на счёт.", firstPayload.message)

            val duplicateResponse =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            GuestBillRequestRequest.serializer(),
                            billRequest.copy(paymentMethod = "CASH"),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, duplicateResponse.status)
            val duplicatePayload =
                json.decodeFromString(GuestBillRequestResponse.serializer(), duplicateResponse.bodyAsText())
            assertTrue(duplicatePayload.alreadyActive)
            assertEquals(firstPayload.staffCallId, duplicatePayload.staffCallId)
            assertEquals("CARD", duplicatePayload.paymentMethod)
            assertEquals("Запрос на счёт уже отправлен. Персонал скоро подойдёт.", duplicatePayload.message)
            assertEquals(1, notifications.size)
            assertEquals(1, countBillRequests(jdbcUrl, venueId, tableSessionId, personalTabId))

            val row = fetchBillRequestRow(jdbcUrl, firstPayload.staffCallId)
            assertEquals(addPayload.orderId, row.orderId)
            assertEquals(personalTabId, row.tabId)
            assertEquals("CARD", row.paymentMethod)
            assertEquals(addPayload.orderId, notifications.single().orderId)
            assertEquals("Заказ №1", notifications.single().orderDisplayLabel)
            assertEquals("Личный счёт", notifications.single().accountLabel)
            assertEquals(3_000, notifications.single().billTotalMinor)
            assertEquals("CARD", notifications.single().paymentMethod.name)

            markStaffCallDone(jdbcUrl, firstPayload.staffCallId)
            val nextResponse =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            GuestBillRequestRequest.serializer(),
                            billRequest.copy(paymentMethod = "CASH"),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, nextResponse.status)
            val nextPayload = json.decodeFromString(GuestBillRequestResponse.serializer(), nextResponse.bodyAsText())
            assertFalse(nextPayload.alreadyActive)
            assertTrue(nextPayload.staffCallId != firstPayload.staffCallId)
            assertEquals("CASH", nextPayload.paymentMethod)
            assertEquals(2, notifications.size)
            assertEquals(2, countBillRequests(jdbcUrl, venueId, tableSessionId, personalTabId))
        }

    @Test
    fun `bill-request rejects invalid payment method`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-bill-request-invalid-payment")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 22)
            seedTableToken(jdbcUrl, tableId, "bill-invalid-payment-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)

            val response =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        """
                        {
                          "expectedVisitGeneration": "0",
                          "tableToken": "bill-invalid-payment-token",
                          "tableSessionId": $tableSessionId,
                          "tabId": $personalTabId,
                          "expectedOrderId": 1,
                          "paymentMethod": "ONLINE"
                        }
                        """.trimIndent(),
                    )
                }

            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.INVALID_INPUT)
            assertEquals(0, countBillRequests(jdbcUrl, venueId, tableSessionId, personalTabId))
        }

    @Test
    fun `bill-request rejects another user tab`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-bill-request-foreign-tab")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 23)
            seedTableToken(jdbcUrl, tableId, "bill-foreign-tab-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val foreignTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, 987_654L)
            val token = issueToken(config)

            val response =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            GuestBillRequestRequest.serializer(),
                            GuestBillRequestRequest(
                                expectedVisitGeneration = "0",
                                expectedOrderId = 1L,
                                tableToken = "bill-foreign-tab-token",
                                tableSessionId = tableSessionId,
                                tabId = foreignTabId,
                                paymentMethod = "UNKNOWN",
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
            assertEquals(0, countBillRequests(jdbcUrl, venueId, tableSessionId, foreignTabId))
        }

    @Test
    fun `selected option snapshot survives hard delete and stale submit is rejected`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-selected-option")
            val config = buildConfig(jdbcUrl)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<NewBatchNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } answers {
                notifications += invocation.args[0] as NewBatchNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 31)
            seedTableToken(jdbcUrl, tableId, "selected-option-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Авторский кальян", priceMinor = 100_000)
            val optionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = itemId,
                    name = "Ягодный микс",
                    priceDeltaMinor = 30_000,
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)

            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "selected-option-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "selected-option-1",
                                items =
                                    listOf(
                                        AddBatchItemDto(
                                            itemId = itemId,
                                            qty = 2,
                                            selectedOptionId = optionId,
                                            preferenceNote = " поменьше холодка ",
                                        ),
                                    ),
                                comment = null,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText())
            val snapshot = fetchSelectedOptionSnapshot(jdbcUrl, payload.batchId)
            assertNotNull(snapshot)
            assertEquals(optionId, snapshot.optionId)
            assertEquals("Ягодный микс", snapshot.name)
            assertEquals(30_000L, snapshot.priceDeltaMinor)
            assertEquals("поменьше холодка", fetchPreferenceNote(jdbcUrl, payload.batchId))

            val activeResponse =
                client.get(
                    "/api/guest/order/active?tableToken=selected-option-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, activeResponse.status)
            val activePayload = json.decodeFromString(ActiveOrderResponse.serializer(), activeResponse.bodyAsText())
            val activeItem = assertNotNull(activePayload.order).batches.single().items.single()
            assertEquals(itemId, activeItem.itemId)
            assertEquals(2, activeItem.qty)
            assertEquals(130_000L, activeItem.priceMinor)
            assertEquals(260_000L, activeItem.lineGrossMinor)
            assertEquals(optionId, activeItem.selectedOption?.optionId)
            assertEquals("Ягодный микс", activeItem.selectedOption?.name)
            assertEquals(30_000L, activeItem.selectedOption?.priceDeltaMinor)
            assertEquals("поменьше холодка", activeItem.preferenceNote)
            assertEquals(260_000L, activePayload.order?.grossTotalMinor)
            assertEquals(260_000L, activePayload.order?.finalPayableTotalMinor)

            val venueDetail =
                VenueOrdersRepository(h2DataSource(jdbcUrl))
                    .loadOrderDetail(venueId = venueId, orderId = payload.orderId)
            val venueItem = assertNotNull(venueDetail).batches.single().items.single()
            assertEquals(130_000L, venueItem.priceMinor)
            assertEquals(optionId, venueItem.selectedOption?.optionId)
            assertEquals("Ягодный микс", venueItem.selectedOption?.name)
            assertEquals(30_000L, venueItem.selectedOption?.priceDeltaMinor)
            assertEquals("поменьше холодка", venueItem.preferenceNote)

            val notification = notifications.single()
            val notificationSummary = assertNotNull(notification.itemsSummary)
            assertTrue(notificationSummary.contains("Авторский кальян · Ягодный микс"), notificationSummary)
            assertTrue(notificationSummary.contains("пожелание: поменьше холодка"), notificationSummary)
            assertEquals(260_000L, notification.bill?.grossTotalMinor)
            assertEquals("Ягодный микс", notification.bill?.activeItems?.single()?.selectedOption?.name)
            assertEquals("поменьше холодка", notification.bill?.activeItems?.single()?.preferenceNote)

            val menuManager = 8_000_456L
            h2DataSource(jdbcUrl).connection.use { connection ->
                ensureUser(connection, menuManager)
                connection.prepareStatement(
                    "INSERT INTO venue_members (venue_id, user_id, role) VALUES (?, ?, 'MANAGER')",
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, menuManager)
                    statement.executeUpdate()
                }
            }
            assertTrue(
                VenueMenuRepository(h2DataSource(jdbcUrl)).deleteOption(
                    venueId = venueId,
                    optionId = optionId,
                    actorUserId = menuManager,
                    source = MenuOptionDeleteSource.VENUE_MINI_APP,
                ),
            )

            val deletedOptionSnapshot = assertNotNull(fetchSelectedOptionSnapshot(jdbcUrl, payload.batchId))
            assertNull(deletedOptionSnapshot.optionId)
            assertEquals("Ягодный микс", deletedOptionSnapshot.name)
            assertEquals(30_000L, deletedOptionSnapshot.priceDeltaMinor)

            val activeAfterDeleteResponse =
                client.get(
                    "/api/guest/order/active?tableToken=selected-option-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, activeAfterDeleteResponse.status)
            val activeAfterDelete =
                json.decodeFromString(ActiveOrderResponse.serializer(), activeAfterDeleteResponse.bodyAsText())
            val activeItemAfterDelete = assertNotNull(activeAfterDelete.order).batches.single().items.single()
            assertNull(activeItemAfterDelete.selectedOption?.optionId)
            assertEquals("Ягодный микс", activeItemAfterDelete.selectedOption?.name)
            assertEquals(30_000L, activeItemAfterDelete.selectedOption?.priceDeltaMinor)
            assertEquals(130_000L, activeItemAfterDelete.priceMinor)
            assertEquals(260_000L, activeItemAfterDelete.lineGrossMinor)

            val venueDetailAfterDelete =
                VenueOrdersRepository(h2DataSource(jdbcUrl))
                    .loadOrderDetail(venueId = venueId, orderId = payload.orderId)
            val venueItemAfterDelete = assertNotNull(venueDetailAfterDelete).batches.single().items.single()
            assertNull(venueItemAfterDelete.selectedOption?.optionId)
            assertEquals("Ягодный микс", venueItemAfterDelete.selectedOption?.name)
            assertEquals(30_000L, venueItemAfterDelete.selectedOption?.priceDeltaMinor)
            assertEquals(130_000L, venueItemAfterDelete.priceMinor)

            val staleSubmitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "selected-option-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "selected-option-deleted",
                                items =
                                    listOf(
                                        AddBatchItemDto(
                                            itemId = itemId,
                                            qty = 1,
                                            selectedOptionId = optionId,
                                        ),
                                    ),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.BadRequest, staleSubmitResponse.status)
            assertApiErrorEnvelope(staleSubmitResponse, ApiErrorCodes.INVALID_INPUT)
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(1, countRows(jdbcUrl, "order_batch_item_options"))
        }

    @Test
    fun `stale option price is ignored at submit while prior snapshot stays immutable`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-current-option-price")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 32)
            seedTableToken(jdbcUrl, tableId, "current-option-price-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Авторский кальян", priceMinor = 100_000)
            val optionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = itemId,
                    name = "Премиальная чаша",
                    priceDeltaMinor = 30_000,
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val items =
                listOf(
                    AddBatchItemDto(
                        itemId = itemId,
                        qty = 1,
                        selectedOptionId = optionId,
                    ),
                )

            val oldSubmitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "current-option-price-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "current-option-price-old",
                                items = items,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, oldSubmitResponse.status)
            val oldSubmit = json.decodeFromString(AddBatchResponse.serializer(), oldSubmitResponse.bodyAsText())
            assertEquals(30_000L, oldSubmit.pricing.items.single().selectedOptionDeltaMinor)
            assertEquals(130_000L, oldSubmit.pricing.items.single().priceMinor)
            val oldSnapshotBeforePriceEdit = assertNotNull(fetchSelectedOptionSnapshot(jdbcUrl, oldSubmit.batchId))
            assertEquals(
                SelectedOptionSnapshot(
                    optionId = optionId,
                    name = "Премиальная чаша",
                    priceDeltaMinor = 30_000,
                ),
                oldSnapshotBeforePriceEdit,
            )

            val stalePreviewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "current-option-price-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, stalePreviewResponse.status)
            val stalePreview =
                json.decodeFromString(CartPreviewResponse.serializer(), stalePreviewResponse.bodyAsText()).preview
            assertEquals(30_000L, stalePreview.items.single().selectedOptionDeltaMinor)
            assertEquals(130_000L, stalePreview.items.single().priceMinor)

            updateMenuOptionPrice(jdbcUrl, optionId, priceDeltaMinor = 70_000)

            val currentMenuResponse =
                client.get("/api/guest/venue/$venueId/menu") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, currentMenuResponse.status)
            val currentMenu = json.decodeFromString(MenuResponse.serializer(), currentMenuResponse.bodyAsText())
            val currentOption =
                currentMenu.categories
                    .flatMap { it.items }
                    .single { it.id == itemId }
                    .options
                    .single { it.id == optionId }
            assertEquals(70_000L, currentOption.priceDeltaMinor)

            val currentSubmitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        """
                        {
                          "expectedVisitGeneration": "0",
                          "tableToken": "current-option-price-token",
                          "tableSessionId": $tableSessionId,
                          "tabId": $personalTabId,
                          "idempotencyKey": "current-option-price-new",
                          "items": [
                            {
                              "itemId": $itemId,
                              "qty": 1,
                              "selectedOptionId": $optionId,
                              "priceDeltaMinor": 1
                            }
                          ],
                          "previewFingerprint": "${stalePreview.pricingFingerprint}"
                        }
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, currentSubmitResponse.status)
            val currentSubmit = json.decodeFromString(AddBatchResponse.serializer(), currentSubmitResponse.bodyAsText())
            assertTrue(currentSubmit.recalculated)
            assertEquals(100_000L, currentSubmit.pricing.items.single().baseUnitPriceMinor)
            assertEquals(70_000L, currentSubmit.pricing.items.single().selectedOptionDeltaMinor)
            assertEquals(170_000L, currentSubmit.pricing.items.single().priceMinor)

            assertEquals(oldSnapshotBeforePriceEdit, fetchSelectedOptionSnapshot(jdbcUrl, oldSubmit.batchId))
            assertEquals(
                SelectedOptionSnapshot(
                    optionId = optionId,
                    name = "Премиальная чаша",
                    priceDeltaMinor = 70_000,
                ),
                fetchSelectedOptionSnapshot(jdbcUrl, currentSubmit.batchId),
            )
            assertEquals(2, countRows(jdbcUrl, "order_batch_item_options"))

            val activeResponse =
                client.get(
                    "/api/guest/order/active?tableToken=current-option-price-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, activeResponse.status)
            val activeOrder =
                assertNotNull(
                    json.decodeFromString(ActiveOrderResponse.serializer(), activeResponse.bodyAsText()).order,
                )
            val oldOrderItem = activeOrder.batches.single { it.batchId == oldSubmit.batchId }.items.single()
            assertEquals(30_000L, oldOrderItem.selectedOption?.priceDeltaMinor)
            assertEquals(130_000L, oldOrderItem.priceMinor)
            val currentOrderItem = activeOrder.batches.single { it.batchId == currentSubmit.batchId }.items.single()
            assertEquals(70_000L, currentOrderItem.selectedOption?.priceDeltaMinor)
            assertEquals(170_000L, currentOrderItem.priceMinor)
        }

    @Test
    fun `add-batch rejects unavailable and foreign selected options`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-option-reject")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 32)
            seedTableToken(jdbcUrl, tableId, "option-reject-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян", priceMinor = 100_000)
            val otherItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Другой кальян", priceMinor = 100_000)
            val unavailableOptionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = itemId,
                    name = "Недоступный вкус",
                    isAvailable = false,
                )
            val foreignOptionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = otherItemId,
                    name = "Чужой вкус",
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)

            suspend fun postAddBatchRequest(request: AddBatchRequest) =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            val unavailableResponse =
                postAddBatchRequest(
                    request =
                        AddBatchRequest(
                            expectedVisitGeneration = "0",
                            tableToken = "option-reject-token",
                            tableSessionId = tableSessionId,
                            tabId = personalTabId,
                            idempotencyKey = "option-reject-unavailable",
                            items =
                                listOf(
                                    AddBatchItemDto(
                                        itemId = itemId,
                                        qty = 1,
                                        selectedOptionId = unavailableOptionId,
                                    ),
                                ),
                            comment = null,
                        ),
                )
            val foreignResponse =
                postAddBatchRequest(
                    request =
                        AddBatchRequest(
                            expectedVisitGeneration = "0",
                            tableToken = "option-reject-token",
                            tableSessionId = tableSessionId,
                            tabId = personalTabId,
                            idempotencyKey = "option-reject-foreign",
                            items =
                                listOf(
                                    AddBatchItemDto(
                                        itemId = itemId,
                                        qty = 1,
                                        selectedOptionId = foreignOptionId,
                                    ),
                                ),
                            comment = null,
                        ),
                )
            val tooLongNoteResponse =
                postAddBatchRequest(
                    request =
                        AddBatchRequest(
                            expectedVisitGeneration = "0",
                            tableToken = "option-reject-token",
                            tableSessionId = tableSessionId,
                            tabId = personalTabId,
                            idempotencyKey = "option-reject-too-long-note",
                            items =
                                listOf(
                                    AddBatchItemDto(
                                        itemId = itemId,
                                        qty = 1,
                                        preferenceNote = "а".repeat(201),
                                    ),
                                ),
                            comment = null,
                        ),
                )

            assertEquals(HttpStatusCode.BadRequest, unavailableResponse.status)
            assertApiErrorEnvelope(unavailableResponse, ApiErrorCodes.INVALID_INPUT)
            assertEquals(HttpStatusCode.BadRequest, foreignResponse.status)
            assertApiErrorEnvelope(foreignResponse, ApiErrorCodes.INVALID_INPUT)
            assertEquals(HttpStatusCode.BadRequest, tooLongNoteResponse.status)
            assertApiErrorEnvelope(tooLongNoteResponse, ApiErrorCodes.INVALID_INPUT)
            assertEquals(0, countRows(jdbcUrl, "order_batch_item_options"))

            setMenuOptionAvailability(jdbcUrl, unavailableOptionId, isAvailable = true)
            val reEnabledResponse =
                postAddBatchRequest(
                    request =
                        AddBatchRequest(
                            expectedVisitGeneration = "0",
                            tableToken = "option-reject-token",
                            tableSessionId = tableSessionId,
                            tabId = personalTabId,
                            idempotencyKey = "option-re-enabled-success",
                            items =
                                listOf(
                                    AddBatchItemDto(
                                        itemId = itemId,
                                        qty = 1,
                                        selectedOptionId = unavailableOptionId,
                                    ),
                                ),
                            comment = null,
                        ),
                )
            assertEquals(HttpStatusCode.OK, reEnabledResponse.status)
            assertEquals(1, countRows(jdbcUrl, "order_batch_item_options"))
        }

    @Test
    fun `cart preview rejects item and selected option that became unavailable without writes`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-stale-availability-preview")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 33)
            seedTableToken(jdbcUrl, tableId, "stale-availability-preview-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян", priceMinor = 100_000)
            val optionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = itemId,
                    name = "Ягодный микс",
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val request =
                CartPreviewRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "stale-availability-preview-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    items =
                        listOf(
                            AddBatchItemDto(
                                itemId = itemId,
                                qty = 1,
                                selectedOptionId = optionId,
                            ),
                        ),
                )

            suspend fun postPreview() =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(CartPreviewRequest.serializer(), request))
                }

            val availableResponse = postPreview()
            assertEquals(HttpStatusCode.OK, availableResponse.status)

            setMenuItemAvailability(jdbcUrl, itemId, isAvailable = false)
            val unavailableItemResponse = postPreview()
            assertEquals(HttpStatusCode.BadRequest, unavailableItemResponse.status)
            assertApiErrorEnvelope(unavailableItemResponse, ApiErrorCodes.INVALID_INPUT)

            setMenuItemAvailability(jdbcUrl, itemId, isAvailable = true)
            setMenuOptionAvailability(jdbcUrl, optionId, isAvailable = false)
            val unavailableOptionResponse = postPreview()
            assertEquals(HttpStatusCode.BadRequest, unavailableOptionResponse.status)
            assertApiErrorEnvelope(unavailableOptionResponse, ApiErrorCodes.INVALID_INPUT)

            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_item_options"))
        }

    @Test
    fun `cart preview returns all exact stale menu issues and recovers with current selections`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-cart-menu-selection-issues-preview")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 133)
            seedTableToken(jdbcUrl, tableId, "cart-menu-issues-preview-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val removedItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Удалённая вода")
            val unavailableItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Вода без газа")
            val removedOptionItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян с удалённым вариантом")
            val removedOptionId =
                seedMenuOption(jdbcUrl, venueId, removedOptionItemId, "Удалённый вариант")
            val replacementOptionId =
                seedMenuOption(jdbcUrl, venueId, removedOptionItemId, "Актуальный вариант", priceDeltaMinor = 50)
            val unavailableOptionItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян с недоступным вариантом")
            val unavailableOptionId =
                seedMenuOption(jdbcUrl, venueId, unavailableOptionItemId, "Недоступный вариант")
            val validItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Чай")
            val foreignOwnerItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Другой кальян")
            val foreignOptionId = seedMenuOption(jdbcUrl, venueId, foreignOwnerItemId, "Чужой вариант")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)

            deleteRow(jdbcUrl, "menu_item_options", removedOptionId)
            deleteRow(jdbcUrl, "menu_items", removedItemId)
            setMenuItemAvailability(jdbcUrl, unavailableItemId, isAvailable = false)
            setMenuOptionAvailability(jdbcUrl, unavailableOptionId, isAvailable = false)

            suspend fun preview(items: List<AddBatchItemDto>): HttpResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "cart-menu-issues-preview-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }

            val stalePreviewSnapshot = persistenceSnapshot(jdbcUrl)
            val allIssuesResponse =
                preview(
                    listOf(
                        AddBatchItemDto(cartLineRef = "removed-item", itemId = removedItemId, qty = 1),
                        AddBatchItemDto(cartLineRef = "unavailable-item", itemId = unavailableItemId, qty = 1),
                        AddBatchItemDto(
                            cartLineRef = "removed-option",
                            itemId = removedOptionItemId,
                            qty = 2,
                            selectedOptionId = removedOptionId,
                            preferenceNote = "покрепче",
                        ),
                        AddBatchItemDto(
                            cartLineRef = "unavailable-option",
                            itemId = unavailableOptionItemId,
                            qty = 1,
                            selectedOptionId = unavailableOptionId,
                        ),
                        AddBatchItemDto(cartLineRef = "valid-line", itemId = validItemId, qty = 1),
                    ),
                )
            assertCartMenuSelectionIssues(
                allIssuesResponse,
                listOf(
                    ExpectedCartMenuIssue("removed-item", removedItemId, null, "ITEM", "REMOVED"),
                    ExpectedCartMenuIssue("unavailable-item", unavailableItemId, null, "ITEM", "UNAVAILABLE"),
                    ExpectedCartMenuIssue("removed-option", removedOptionItemId, removedOptionId, "OPTION", "REMOVED"),
                    ExpectedCartMenuIssue(
                        "unavailable-option",
                        unavailableOptionItemId,
                        unavailableOptionId,
                        "OPTION",
                        "UNAVAILABLE",
                    ),
                ),
            )
            assertEquals(stalePreviewSnapshot, persistenceSnapshot(jdbcUrl))

            val foreignResponse =
                preview(
                    listOf(
                        AddBatchItemDto(
                            cartLineRef = "foreign-option",
                            itemId = unavailableOptionItemId,
                            qty = 1,
                            selectedOptionId = foreignOptionId,
                        ),
                    ),
                )
            assertEquals(HttpStatusCode.BadRequest, foreignResponse.status)
            assertApiErrorEnvelope(foreignResponse, ApiErrorCodes.INVALID_INPUT)
            assertNoCartMenuSelectionIssues(foreignResponse)

            val removedItemWithForeignOptionResponse =
                preview(
                    listOf(
                        AddBatchItemDto(
                            cartLineRef = "removed-item-foreign-option",
                            itemId = removedItemId,
                            qty = 1,
                            selectedOptionId = foreignOptionId,
                        ),
                    ),
                )
            assertEquals(HttpStatusCode.BadRequest, removedItemWithForeignOptionResponse.status)
            assertApiErrorEnvelope(removedItemWithForeignOptionResponse, ApiErrorCodes.INVALID_INPUT)
            assertNoCartMenuSelectionIssues(removedItemWithForeignOptionResponse)

            setMenuItemAvailability(jdbcUrl, unavailableItemId, isAvailable = true)
            val reEnabledItemResponse =
                preview(
                    listOf(
                        AddBatchItemDto(cartLineRef = "unavailable-item", itemId = unavailableItemId, qty = 1),
                    ),
                )
            assertEquals(HttpStatusCode.OK, reEnabledItemResponse.status)

            setMenuOptionAvailability(jdbcUrl, unavailableOptionId, isAvailable = true)
            val reEnabledOptionResponse =
                preview(
                    listOf(
                        AddBatchItemDto(
                            cartLineRef = "unavailable-option",
                            itemId = unavailableOptionItemId,
                            qty = 1,
                            selectedOptionId = unavailableOptionId,
                        ),
                    ),
                )
            assertEquals(HttpStatusCode.OK, reEnabledOptionResponse.status)

            val replacementResponse =
                preview(
                    listOf(
                        AddBatchItemDto(
                            cartLineRef = "replacement-option",
                            itemId = removedOptionItemId,
                            qty = 2,
                            selectedOptionId = replacementOptionId,
                            preferenceNote = "покрепче",
                        ),
                    ),
                )
            assertEquals(HttpStatusCode.OK, replacementResponse.status)
            val replacementPreview =
                json.decodeFromString(CartPreviewResponse.serializer(), replacementResponse.bodyAsText()).preview
            assertEquals(replacementOptionId, replacementPreview.items.single().selectedOption?.optionId)
            assertEquals(2, replacementPreview.items.single().qty)
            assertEquals("покрепче", replacementPreview.items.single().preferenceNote)

            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_item_options"))
        }

    @Test
    fun `submit rejects every exact stale menu state without writes and accepts corrected current cart`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-cart-menu-selection-issues-submit")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 134)
            seedTableToken(jdbcUrl, tableId, "cart-menu-issues-submit-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val removedItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Удалённая позиция")
            val unavailableItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Стоп-лист позиция")
            val removedOptionItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Удалённая option")
            val removedOptionId = seedMenuOption(jdbcUrl, venueId, removedOptionItemId, "Удалённый вариант")
            val unavailableOptionItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Стоп-лист option")
            val unavailableOptionId =
                seedMenuOption(jdbcUrl, venueId, unavailableOptionItemId, "Недоступный вариант")
            val correctedItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Текущая позиция", priceMinor = 123)
            val correctedOptionId =
                seedMenuOption(jdbcUrl, venueId, correctedItemId, "Текущий вариант", priceDeltaMinor = 7)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)

            deleteRow(jdbcUrl, "menu_item_options", removedOptionId)
            deleteRow(jdbcUrl, "menu_items", removedItemId)
            setMenuItemAvailability(jdbcUrl, unavailableItemId, isAvailable = false)
            setMenuOptionAvailability(jdbcUrl, unavailableOptionId, isAvailable = false)

            suspend fun submit(
                idempotencyKey: String,
                item: AddBatchItemDto,
            ): HttpResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "cart-menu-issues-submit-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = idempotencyKey,
                                items = listOf(item),
                            ),
                        ),
                    )
                }

            val staleSubmissions =
                listOf(
                    Triple(
                        "submit-removed-item",
                        AddBatchItemDto(cartLineRef = "removed-item", itemId = removedItemId, qty = 1),
                        ExpectedCartMenuIssue("removed-item", removedItemId, null, "ITEM", "REMOVED"),
                    ),
                    Triple(
                        "submit-unavailable-item",
                        AddBatchItemDto(cartLineRef = "unavailable-item", itemId = unavailableItemId, qty = 1),
                        ExpectedCartMenuIssue("unavailable-item", unavailableItemId, null, "ITEM", "UNAVAILABLE"),
                    ),
                    Triple(
                        "submit-removed-option",
                        AddBatchItemDto(
                            cartLineRef = "removed-option",
                            itemId = removedOptionItemId,
                            qty = 1,
                            selectedOptionId = removedOptionId,
                        ),
                        ExpectedCartMenuIssue(
                            "removed-option",
                            removedOptionItemId,
                            removedOptionId,
                            "OPTION",
                            "REMOVED",
                        ),
                    ),
                    Triple(
                        "submit-unavailable-option",
                        AddBatchItemDto(
                            cartLineRef = "unavailable-option",
                            itemId = unavailableOptionItemId,
                            qty = 1,
                            selectedOptionId = unavailableOptionId,
                        ),
                        ExpectedCartMenuIssue(
                            "unavailable-option",
                            unavailableOptionItemId,
                            unavailableOptionId,
                            "OPTION",
                            "UNAVAILABLE",
                        ),
                    ),
                )
            staleSubmissions.forEach { (idempotencyKey, item, issue) ->
                val before = persistenceSnapshot(jdbcUrl)
                assertCartMenuSelectionIssues(submit(idempotencyKey, item), listOf(issue), operationClosed = true)
                val after = persistenceSnapshot(jdbcUrl)
                assertEquals(before - "guest_batch_idempotency", after - "guest_batch_idempotency")
                val existingReceipts = before.getValue("guest_batch_idempotency").toSet()
                val receipt = after.getValue("guest_batch_idempotency") - existingReceipts
                assertEquals(existingReceipts.size + 1, after.getValue("guest_batch_idempotency").size)
                assertTrue(receipt.single().contains("idempotency_key=$idempotencyKey"))
                assertTrue(receipt.single().contains("batch_id=<NULL>"))
            }

            val correctedResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        """
                        {
                          "expectedVisitGeneration": "0",
                          "tableToken": "cart-menu-issues-submit-token",
                          "tableSessionId": $tableSessionId,
                          "tabId": $personalTabId,
                          "idempotencyKey": "submit-corrected-current-cart",
                          "selectionKind": "ITEM",
                          "reason": "REMOVED",
                          "details": { "issues": [] },
                          "items": [
                            {
                              "cartLineRef": "corrected-line",
                              "itemId": $correctedItemId,
                              "qty": 2,
                              "selectedOptionId": $correctedOptionId,
                              "selectionKind": "OPTION",
                              "reason": "UNAVAILABLE"
                            }
                          ]
                        }
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, correctedResponse.status)
            val corrected = json.decodeFromString(AddBatchResponse.serializer(), correctedResponse.bodyAsText())
            assertTrue(corrected.submitted)
            assertEquals(130L, corrected.pricing.items.single().priceMinor)
            assertEquals(260L, corrected.pricing.items.single().lineGrossMinor)
            assertEquals(correctedOptionId, corrected.pricing.items.single().selectedOption?.optionId)
            assertEquals(1, countRows(jdbcUrl, "orders"))
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(1, countRows(jdbcUrl, "order_batch_item_options"))
            val receipts = persistenceSnapshot(jdbcUrl).getValue("guest_batch_idempotency")
            assertEquals(staleSubmissions.size + 1, receipts.size)
            assertEquals(staleSubmissions.size, receipts.count { it.contains("batch_id=<NULL>") })
        }

    @Test
    fun `platform owner submit rejects all stale menu states without persistent writes`() =
        testApplication {
            val ownerUserId = 9_900_134L
            val jdbcUrl = buildJdbcUrl("guest-cart-menu-selection-issues-platform-submit")
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerUserId)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 135)
            val tableToken = "platform-cart-menu-issues-submit-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val removedItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Platform removed item")
            val unavailableItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Platform unavailable item")
            val removedOptionItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Platform removed option item")
            val removedOptionId =
                seedMenuOption(jdbcUrl, venueId, removedOptionItemId, "Platform removed option")
            val unavailableOptionItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Platform unavailable option item")
            val unavailableOptionId =
                seedMenuOption(jdbcUrl, venueId, unavailableOptionItemId, "Platform unavailable option")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, ownerUserId)
            seedConfirmedPlatformGuestContext(
                tableSessionId = tableSessionId,
                jdbcUrl = jdbcUrl,
                chatId = 7_700_135L,
                userId = ownerUserId,
                venueId = venueId,
                tableId = tableId,
                tableToken = tableToken,
            )
            val token = issueToken(config, ownerUserId)

            deleteRow(jdbcUrl, "menu_item_options", removedOptionId)
            deleteRow(jdbcUrl, "menu_items", removedItemId)
            setMenuItemAvailability(jdbcUrl, unavailableItemId, isAvailable = false)
            setMenuOptionAvailability(jdbcUrl, unavailableOptionId, isAvailable = false)

            suspend fun submit(
                idempotencyKey: String,
                item: AddBatchItemDto,
            ): HttpResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = tableToken,
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = idempotencyKey,
                                items = listOf(item),
                            ),
                        ),
                    )
                }

            suspend fun preview(item: AddBatchItemDto): HttpResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = tableToken,
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = listOf(item),
                            ),
                        ),
                    )
                }

            val staleSubmissions =
                listOf(
                    Triple(
                        "platform-submit-removed-item",
                        AddBatchItemDto(cartLineRef = "removed-item", itemId = removedItemId, qty = 1),
                        ExpectedCartMenuIssue("removed-item", removedItemId, null, "ITEM", "REMOVED"),
                    ),
                    Triple(
                        "platform-submit-unavailable-item",
                        AddBatchItemDto(cartLineRef = "unavailable-item", itemId = unavailableItemId, qty = 1),
                        ExpectedCartMenuIssue("unavailable-item", unavailableItemId, null, "ITEM", "UNAVAILABLE"),
                    ),
                    Triple(
                        "platform-submit-removed-option",
                        AddBatchItemDto(
                            cartLineRef = "removed-option",
                            itemId = removedOptionItemId,
                            qty = 1,
                            selectedOptionId = removedOptionId,
                        ),
                        ExpectedCartMenuIssue(
                            "removed-option",
                            removedOptionItemId,
                            removedOptionId,
                            "OPTION",
                            "REMOVED",
                        ),
                    ),
                    Triple(
                        "platform-submit-unavailable-option",
                        AddBatchItemDto(
                            cartLineRef = "unavailable-option",
                            itemId = unavailableOptionItemId,
                            qty = 1,
                            selectedOptionId = unavailableOptionId,
                        ),
                        ExpectedCartMenuIssue(
                            "unavailable-option",
                            unavailableOptionItemId,
                            unavailableOptionId,
                            "OPTION",
                            "UNAVAILABLE",
                        ),
                    ),
                )
            staleSubmissions.forEach { (idempotencyKey, item, issue) ->
                val beforePreview = persistenceSnapshot(jdbcUrl)
                assertCartMenuSelectionIssues(preview(item), listOf(issue))
                assertEquals(beforePreview, persistenceSnapshot(jdbcUrl))
                val before = persistenceSnapshot(jdbcUrl)
                assertCartMenuSelectionIssues(submit(idempotencyKey, item), listOf(issue), operationClosed = true)
                val after = persistenceSnapshot(jdbcUrl)
                assertEquals(before - "guest_batch_idempotency", after - "guest_batch_idempotency")
                val existingReceipts = before.getValue("guest_batch_idempotency").toSet()
                val receipt = after.getValue("guest_batch_idempotency") - existingReceipts
                assertEquals(existingReceipts.size + 1, after.getValue("guest_batch_idempotency").size)
                assertTrue(receipt.single().contains("idempotency_key=$idempotencyKey"))
                assertTrue(receipt.single().contains("batch_id=<NULL>"))
            }
        }

    @Test
    fun `a first batch on the only shared tab and its replay preserve the chosen bill`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("shared-only-checkout")
            val settings = buildConfig(jdbcUrl)
            environment { config = settings }
            application { module() }
            client.get("/health")
            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 8)
            seedTableToken(jdbcUrl, tableId, "shared-only")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val session = seedTableSession(jdbcUrl, venueId, tableId)
            val item = seedMenuItem(jdbcUrl, venueId, seedMenuCategory(jdbcUrl, venueId), "Tea")
            val shared = seedSharedTab(jdbcUrl, venueId, session, TELEGRAM_USER_ID)
            val token = issueToken(settings)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "shared-only",
                    tableSessionId = session,
                    tabId = shared,
                    idempotencyKey = "shared-only-first-batch",
                    items = listOf(AddBatchItemDto(itemId = item, qty = 1)),
                )
            assertEquals(1, countRows(jdbcUrl, "tab"))
            repeat(2) {
                val response =
                    client.post("/api/guest/order/add-batch") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                assertEquals(1, countRows(jdbcUrl, "tab"))
                assertEquals(1, countRows(jdbcUrl, "tab_member"))
                assertEquals(1, countRows(jdbcUrl, "order_batches"))
                assertEquals(1, countRows(jdbcUrl, "guest_batch_idempotency"))
            }
        }

    @Test
    fun `submit failure checkpoints roll back context tab order and idempotency writes`() {
        data class FailureCase(
            val name: String,
            val contextCheckpoint: GuestOrderContextCheckpoint? = null,
            val writeCheckpoint: GuestOrderWriteCheckpoint? = null,
        )

        val failures =
            listOf(
                FailureCase(
                    name = "after-session-touch",
                    contextCheckpoint = GuestOrderContextCheckpoint.AFTER_SESSION_TOUCH,
                ),
                FailureCase(
                    name = "after-selected-tab-authorization",
                    contextCheckpoint = GuestOrderContextCheckpoint.AFTER_TAB_AUTHORIZATION,
                ),
                FailureCase(
                    name = "after-order-batch-write",
                    writeCheckpoint = GuestOrderWriteCheckpoint.AFTER_ORDER_BATCH_WRITE,
                ),
                FailureCase(
                    name = "after-idempotency-write",
                    writeCheckpoint = GuestOrderWriteCheckpoint.AFTER_IDEMPOTENCY_WRITE,
                ),
            )

        failures.forEach { failure ->
            testApplication {
                val jdbcUrl = buildJdbcUrl("guest-order-rollback-${failure.name}")
                val config = buildConfig(jdbcUrl)

                environment { this.config = config }
                application {
                    moduleWithOverrides(
                        ModuleOverrides(
                            guestOrderContextCheckpoint = { checkpoint ->
                                if (checkpoint == failure.contextCheckpoint) {
                                    throw SQLException("Injected ${failure.name}")
                                }
                            },
                            guestOrderWriteCheckpoint = { checkpoint ->
                                if (checkpoint == failure.writeCheckpoint) {
                                    throw SQLException("Injected ${failure.name}")
                                }
                            },
                        ),
                    )
                }

                client.get("/health")

                val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
                val tableId = seedTable(jdbcUrl, venueId, 136)
                val tableToken = "rollback-${failure.name}-token"
                seedTableToken(jdbcUrl, tableId, tableToken)
                seedSubscription(jdbcUrl, venueId, "ACTIVE")
                val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
                val categoryId = seedMenuCategory(jdbcUrl, venueId)
                val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Rollback item")
                val sharedTabId = seedSharedTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
                val token = issueToken(config)
                val before = persistenceSnapshot(jdbcUrl)

                val response =
                    client.post("/api/guest/order/add-batch") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(
                            json.encodeToString(
                                AddBatchRequest.serializer(),
                                AddBatchRequest(
                                    expectedVisitGeneration = "0",
                                    tableToken = tableToken,
                                    tableSessionId = tableSessionId,
                                    tabId = sharedTabId,
                                    idempotencyKey = "rollback-${failure.name}",
                                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                                ),
                            ),
                        )
                    }

                assertEquals(HttpStatusCode.ServiceUnavailable, response.status)
                assertApiErrorEnvelope(response, ApiErrorCodes.DATABASE_UNAVAILABLE)
                assertEquals(before, persistenceSnapshot(jdbcUrl))
            }
        }
    }

    @Test
    fun `cart preview keeps same item with different selected options as separate lines`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-option-preview")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 33)
            seedTableToken(jdbcUrl, tableId, "option-preview-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян", priceMinor = 100_000)
            val mintOptionId = seedMenuOption(jdbcUrl, venueId, itemId, "Мята", priceDeltaMinor = 0)
            val berryOptionId = seedMenuOption(jdbcUrl, venueId, itemId, "Ягоды", priceDeltaMinor = 30_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)

            val response =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "option-preview-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items =
                                    listOf(
                                        AddBatchItemDto(
                                            itemId = itemId,
                                            qty = 1,
                                            selectedOptionId = mintOptionId,
                                            preferenceNote = "без мяты",
                                        ),
                                        AddBatchItemDto(
                                            itemId = itemId,
                                            qty = 1,
                                            selectedOptionId = mintOptionId,
                                            preferenceNote = " без мяты ",
                                        ),
                                        AddBatchItemDto(
                                            itemId = itemId,
                                            qty = 1,
                                            selectedOptionId = mintOptionId,
                                            preferenceNote = "покрепче",
                                        ),
                                        AddBatchItemDto(itemId = itemId, qty = 1, selectedOptionId = berryOptionId),
                                    ),
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val preview = json.decodeFromString(CartPreviewResponse.serializer(), response.bodyAsText()).preview
            assertEquals(3, preview.items.size)
            assertEquals(listOf("Мята", "Мята", "Ягоды"), preview.items.map { it.selectedOption?.name })
            assertEquals(listOf("без мяты", "покрепче", null), preview.items.map { it.preferenceNote })
            assertEquals(listOf(2, 1, 1), preview.items.map { it.qty })
            assertEquals(listOf(100_000L, 100_000L, 130_000L), preview.items.map { it.priceMinor })
            assertEquals(listOf(200_000L, 100_000L, 130_000L), preview.items.map { it.lineGrossMinor })
            assertEquals(430_000L, preview.grossTotalMinor)
            assertEquals(430_000L, preview.finalPayableTotalMinor)
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_item_options"))
        }

    @Test
    fun `add-batch enqueues linked staff chat sendMessage for first guest order`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-staff-chat-outbox")
            val config = buildConfig(jdbcUrl)
            val dataSource = h2DataSource(jdbcUrl)
            val trafficPolicy = TelegramTrafficPolicy.unrestricted()
            val staffChatNotifier =
                StaffChatNotifier(
                    venueRepository = VenueRepository(dataSource),
                    notificationRepository = StaffChatNotificationRepository(dataSource, trafficPolicy),
                    venueSettingsRepository = VenueSettingsRepository(dataSource),
                    isTelegramActive = { true },
                    trafficPolicy = trafficPolicy,
                    scope = CoroutineScope(Dispatchers.Default),
                    json = json,
                    venueMiniAppUrl = { venueId -> "https://mini.app/miniapp/?mode=venue&venueId=$venueId" },
                )

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            linkStaffChat(jdbcUrl, venueId, 777L)
            val tableId = seedTable(jdbcUrl, venueId, 14)
            seedTableToken(jdbcUrl, tableId, "staff-chat-outbox-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Outbox item", priceMinor = 1_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "staff-chat-outbox-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "staff-chat-outbox-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = "Outbox",
                )

            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val payload = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText())

            assertEquals(HttpStatusCode.OK, response.status)
            assertStaffChatOrderMessage(jdbcUrl, payload.orderId, chatId = 777L, messageId = null)
            val outboxRows = linkedStaffChatOutboxRows(jdbcUrl, payload.orderId)
            assertEquals(1, outboxRows.size)
            val outbox = outboxRows.single()
            assertEquals("sendMessage", outbox.method)
            assertEquals(payload.orderId, outbox.orderId)
            assertTrue(outbox.payloadJson.contains("✅ Принять"), outbox.payloadJson)
            assertTrue(outbox.payloadJson.contains("🔄 Обновить"), outbox.payloadJson)
            assertTrue(outbox.payloadJson.contains("📱 Открыть Mini App"), outbox.payloadJson)
            assertTrue(outbox.payloadJson.contains("\"url\":\"https://mini.app/miniapp/?mode=venue&venueId=$venueId\""))
            assertFalse(outbox.payloadJson.contains("\"web_app\""), outbox.payloadJson)
        }

    @Test
    fun `venue notification settings isolate tenants and leave guest operations in Venue queues`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-notification-parity")
            val config = buildConfig(jdbcUrl, platformOwnerId = 8_005L)
            val dataSource = h2DataSource(jdbcUrl)
            val repository = VenueSettingsRepository(dataSource)
            val trafficPolicy = TelegramTrafficPolicy.unrestricted()
            val notifier =
                StaffChatNotifier(
                    venueRepository = VenueRepository(dataSource),
                    notificationRepository = StaffChatNotificationRepository(dataSource, trafficPolicy),
                    venueSettingsRepository = repository,
                    isTelegramActive = { true },
                    trafficPolicy = trafficPolicy,
                    scope = CoroutineScope(Dispatchers.Default),
                    json = json,
                    venueOrdersRepository = VenueOrdersRepository(dataSource),
                    staffCallRepository = StaffCallRepository(dataSource),
                )
            environment { this.config = config }
            application { moduleWithOverrides(ModuleOverrides(staffChatNotifier = notifier)) }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val otherId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val ownerId = 8_001L
            val otherOwnerId = 8_002L
            val managerId = 8_003L
            val staffId = 8_004L
            val chatId = -700_001L
            linkStaffChat(jdbcUrl, venueId, chatId)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            dataSource.connection.use { connection ->
                val sql = "INSERT INTO venue_members (venue_id, user_id, role) VALUES (?, ?, ?)"
                connection.prepareStatement(sql).use { insert ->
                    val members =
                        listOf(
                            Triple(venueId, ownerId, "OWNER"),
                            Triple(otherId, otherOwnerId, "OWNER"),
                            Triple(venueId, managerId, "MANAGER"),
                            Triple(venueId, staffId, "STAFF"),
                        )
                    for ((id, userId, role) in members) {
                        ensureUser(connection, userId)
                        insert.setLong(1, id)
                        insert.setLong(2, userId)
                        insert.setString(3, role)
                        insert.executeUpdate()
                    }
                }
                connection.prepareStatement(
                    """
                    INSERT INTO venue_booking_hours (venue_id, weekday, opens_at, closes_at, is_closed)
                    VALUES (?, ?, TIME '00:00:00', TIME '00:00:00', FALSE)
                    """.trimIndent(),
                ).use { insert ->
                    insert.setLong(1, venueId)
                    for (weekday in 1..7) {
                        insert.setInt(2, weekday)
                        insert.addBatch()
                    }
                    insert.executeBatch()
                }
            }

            val settings = "/api/venue/$venueId/notification-settings"
            val owner = issueToken(config, ownerId)
            val guest = issueToken(config)

            suspend fun get(
                path: String,
                token: String = owner,
            ) = client.get(path) { headers { append(HttpHeaders.Authorization, "Bearer $token") } }

            suspend fun put(
                setting: String,
                body: String,
                token: String = owner,
            ) = client.put("$settings/$setting") {
                headers { append(HttpHeaders.Authorization, "Bearer $token") }
                contentType(ContentType.Application.Json)
                setBody(body)
            }

            suspend fun post(
                path: String,
                body: String,
            ) = client.post(path) {
                headers { append(HttpHeaders.Authorization, "Bearer $guest") }
                contentType(ContentType.Application.Json)
                setBody(body)
            }

            suspend fun HttpResponse.payload() =
                bodyAsText().let {
                    assertEquals(HttpStatusCode.OK, status, it)
                    json.parseToJsonElement(it).jsonObject
                }

            fun staffOutboxCount(): Int =
                dataSource.connection.use { connection ->
                    val sql = "SELECT COUNT(*) FROM telegram_outbox WHERE chat_id = ?"
                    connection.prepareStatement(sql).use { statement ->
                        statement.setLong(1, chatId)
                        statement.executeQuery().use { rows ->
                            check(rows.next())
                            rows.getInt(1)
                        }
                    }
                }

            assertEquals(HttpStatusCode.Unauthorized, client.get(settings).status)
            for (userId in listOf(otherOwnerId, managerId, staffId, 8_005L, TELEGRAM_USER_ID)) {
                val token = issueToken(config, userId)
                assertEquals(HttpStatusCode.Forbidden, get("$settings?venueId=$otherId", token).status)
                assertEquals(
                    HttpStatusCode.Forbidden,
                    put("orders?venueId=$otherId", """{"enabled":false}""", token).status,
                )
            }
            val defaults = get(settings).payload()
            assertEquals(setOf("orders", "staffCalls", "cancellations"), defaults.keys)
            assertTrue(defaults.values.all { it.jsonPrimitive.boolean })
            assertNull(repository.find(venueId))
            assertEquals(HttpStatusCode.BadRequest, put("orders", """{"enabled":"false"}""").status)
            assertEquals(HttpStatusCode.BadRequest, put("orders", """{"enabled":false,"venueId":$otherId}""").status)
            assertEquals(HttpStatusCode.BadRequest, put("unknown?setting=orders", """{"enabled":false}""").status)
            val firstSave = put("orders?venueId=$otherId&setting=staffCalls", """{"enabled":false}""").payload()
            assertFalse(firstSave.getValue("orders").jsonPrimitive.boolean)
            assertTrue(firstSave.getValue("staffCalls").jsonPrimitive.boolean)
            for (setting in defaults.keys) {
                assertFalse(put(setting, """{"enabled":false}""").payload().getValue(setting).jsonPrimitive.boolean)
            }
            val otherSettings =
                get("/api/venue/$otherId/notification-settings", issueToken(config, otherOwnerId)).payload()
            assertEquals(defaults, otherSettings)
            assertNull(repository.find(otherId))
            assertNull(repository.find(venueId)?.timezone)

            val tableId = seedTable(jdbcUrl, venueId, 14)
            seedTableToken(jdbcUrl, tableId, "notifications-table")
            val sessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, sessionId, TELEGRAM_USER_ID)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Temporary tea", priceMinor = 1_000)
            val order =
                post(
                    "/api/guest/order/add-batch",
                    json.encodeToString(
                        AddBatchRequest.serializer(),
                        AddBatchRequest(
                            expectedVisitGeneration = "0",
                            tableToken = "notifications-table",
                            tableSessionId = sessionId,
                            tabId = personalTabId,
                            idempotencyKey = "notifications-off",
                            items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                            comment = null,
                        ),
                    ),
                ).payload()
            val orderId = order.getValue("orderId").jsonPrimitive.content
            val call =
                post(
                    "/api/guest/staff-call",
                    json.encodeToString(
                        StaffCallRequest.serializer(),
                        StaffCallRequest(
                            tableToken = "notifications-table",
                            tableSessionId = sessionId,
                            reason = "COALS",
                            expectedVisitGeneration = "0",
                        ),
                    ),
                ).payload()
            val callId = call.getValue("staffCallId").jsonPrimitive.content
            assertEquals(0, staffOutboxCount())
            assertTrue(
                get("/api/venue/orders/queue?venueId=$venueId").payload().getValue("items").jsonArray.any {
                    it.jsonObject.getValue("orderId").jsonPrimitive.content == orderId
                },
            )
            assertTrue(
                get("/api/venue/$venueId/staff-calls").payload().getValue("items").jsonArray.any {
                    it.jsonObject.getValue("id").jsonPrimitive.content == callId
                },
            )

            val booking =
                post(
                    "/api/guest/booking/create",
                    """{"venueId":$venueId,"scheduledAt":"2038-01-10T18:30:00Z","partySize":2}""",
                ).payload()
            val bookingId = booking.getValue("bookingId").jsonPrimitive.content
            assertTrue(
                get("/api/venue/bookings?venueId=$venueId").payload().getValue("items").jsonArray.any {
                    it.jsonObject.getValue("bookingId").jsonPrimitive.content == bookingId
                },
            )
            assertEquals(1, staffOutboxCount())
            val canceled = post("/api/guest/booking/cancel?venueId=$venueId", """{"bookingId":$bookingId}""").payload()
            assertEquals("canceled", canceled.getValue("status").jsonPrimitive.content)
            assertEquals(1, staffOutboxCount())

            repository.setNotification(venueId, VenueNotificationSetting.ORDERS, true)
            val reloaded = get(settings).payload()
            assertTrue(reloaded.getValue("orders").jsonPrimitive.boolean)
            assertFalse(reloaded.getValue("staffCalls").jsonPrimitive.boolean)
            assertFalse(reloaded.getValue("cancellations").jsonPrimitive.boolean)
        }

    @Test
    fun `add-batch idempotency replay does not send duplicate staff notification`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-staff-chat-replay")
            val config = buildConfig(jdbcUrl)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<NewBatchNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } answers {
                notifications += invocation.args[0] as NewBatchNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 13)
            seedTableToken(jdbcUrl, tableId, "staff-chat-replay-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Replay item", priceMinor = 1_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "staff-chat-replay-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "staff-chat-replay-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = "Replay",
                )

            val firstResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val secondResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val firstPayload = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            val secondPayload = json.decodeFromString(AddBatchResponse.serializer(), secondResponse.bodyAsText())

            assertEquals(HttpStatusCode.OK, firstResponse.status)
            assertEquals(HttpStatusCode.OK, secondResponse.status)
            assertEquals(firstPayload.orderId, secondPayload.orderId)
            assertEquals(firstPayload.batchId, secondPayload.batchId)
            assertEquals(1, notifications.size)
            assertEquals(firstPayload.batchId, notifications.single().batchId)
            assertEquals(1_000, notifications.single().bill?.finalPayableTotalMinor)
        }

    @Test
    fun `user active summaries do not include other personal tab items`() =
        testApplication {
            val guestA = 10101L
            val guestB = 20202L
            val jdbcUrl = buildJdbcUrl("guest-order-summary-personal-tab-scope")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 13)
            seedTableToken(jdbcUrl, tableId, "summary-personal-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val guestAItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Guest A item")
            val guestBItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Guest B item")
            val guestATabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, guestA)
            val guestBTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, guestB)

            val guestAToken = issueToken(config, guestA)
            val guestBToken = issueToken(config, guestB)
            val guestAResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "summary-personal-token",
                                tableSessionId = tableSessionId,
                                tabId = guestATabId,
                                idempotencyKey = "summary-personal-a",
                                items = listOf(AddBatchItemDto(itemId = guestAItemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }
            val guestBResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestBToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "summary-personal-token",
                                tableSessionId = tableSessionId,
                                tabId = guestBTabId,
                                idempotencyKey = "summary-personal-b",
                                items = listOf(AddBatchItemDto(itemId = guestBItemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, guestAResponse.status)
            assertEquals(HttpStatusCode.OK, guestBResponse.status)

            val summaries =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = guestA, limit = 5)

            assertEquals(1, summaries.size)
            assertEquals(listOf("Guest A item"), summaries.single().items.map { it.itemName })
            assertTrue(summaries.single().items.none { it.itemId == guestBItemId })
        }

    @Test
    fun `user active summaries include shared tab items only for members`() =
        testApplication {
            val guestA = 30303L
            val guestB = 40404L
            val jdbcUrl = buildJdbcUrl("guest-order-summary-shared-tab-scope")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 14)
            seedTableToken(jdbcUrl, tableId, "summary-shared-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val sharedItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Shared tab item")
            val sharedTabId = seedSharedTab(jdbcUrl, venueId, tableSessionId, guestB)

            val guestBToken = issueToken(config, guestB)
            val addSharedResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestBToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "summary-shared-token",
                                tableSessionId = tableSessionId,
                                tabId = sharedTabId,
                                idempotencyKey = "summary-shared-b",
                                items = listOf(AddBatchItemDto(itemId = sharedItemId, qty = 2)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, addSharedResponse.status)

            val repository = OrdersRepository(h2DataSource(jdbcUrl))
            val beforeJoin = repository.listActiveOrderSummariesForUser(userId = guestA, limit = 5)
            assertTrue(beforeJoin.none { summary -> summary.items.any { item -> item.itemId == sharedItemId } })

            addTabMember(jdbcUrl, sharedTabId, guestA, role = "MEMBER")

            val afterJoin = repository.listActiveOrderSummariesForUser(userId = guestA, limit = 5)
            assertEquals(1, afterJoin.size)
            assertEquals(listOf("Shared tab item"), afterJoin.single().items.map { it.itemName })
            assertEquals("SHARED", afterJoin.single().tabType)
        }

    @Test
    fun `add-batch stores miniapp source`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-source")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 7)
            seedTableToken(jdbcUrl, tableId, "source-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Latte")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "source-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-source-token-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = "Source check",
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText())
            val source = fetchOrderBatchSource(jdbcUrl, payload.batchId)
            assertEquals("MINIAPP", source)
        }

    @Test
    fun `add-batch persists promotion ledger and active summary uses promo discount`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-ledger")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 17)
            seedTableToken(jdbcUrl, tableId, "promo-ledger-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, categoryId, "HOOKAH")
            val hookahItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Promo hookah", priceMinor = 100)
            val premiumHookahItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Premium promo hookah", priceMinor = 250)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedHappyHoursRule(jdbcUrl, venueId, TELEGRAM_USER_ID, discountPercent = 20, status = "ACTIVE")

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promo-ledger-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-promo-ledger",
                    items =
                        listOf(
                            AddBatchItemDto(itemId = hookahItemId, qty = 2),
                            AddBatchItemDto(itemId = premiumHookahItemId, qty = 3),
                        ),
                    comment = null,
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val replay =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, response.status)
            assertEquals(HttpStatusCode.OK, replay.status)
            val batchId = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText()).batchId
            val orderSummary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .single()
            assertEquals(40L, orderSummary.items.single { it.itemId == hookahItemId }.promoDiscountMinor)
            assertEquals(150L, orderSummary.items.single { it.itemId == premiumHookahItemId }.promoDiscountMinor)
            assertEquals(
                listOf("Счастливые часы" to 190L),
                orderSummary.promotionDiscounts.map { it.label to it.discountMinor },
            )
            val persistedAdjustments =
                PromotionApplicationRepository(h2DataSource(jdbcUrl))
                    .findAdjustmentsByBatch(batchId)
            assertEquals(1, persistedAdjustments.map { it.applicationId }.distinct().size)
            assertEquals(
                mapOf(
                    hookahItemId to (200L to 160L),
                    premiumHookahItemId to (750L to 600L),
                ),
                persistedAdjustments.associate { adjustment ->
                    adjustment.menuItemId to
                        (adjustment.originalAmountMinor to adjustment.finalAmountMinor)
                },
            )
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(2, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `cart preview returns promo discount without creating order and matches submit result`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-cart-preview-promo")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 18)
            seedTableToken(jdbcUrl, tableId, "cart-preview-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, categoryId, "HOOKAH")
            val hookahItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Preview hookah")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedHappyHoursRule(jdbcUrl, venueId, TELEGRAM_USER_ID, discountPercent = 20, status = "ACTIVE")
            val token = issueToken(config)
            val items = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 2))

            val previewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "cart-preview-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, previewResponse.status)
            val previewPayload = json.decodeFromString(CartPreviewResponse.serializer(), previewResponse.bodyAsText())
            val preview = previewPayload.preview
            assertEquals(200L, preview.grossTotalMinor)
            assertEquals(40L, preview.promoDiscountTotalMinor)
            assertEquals(0L, preview.loyaltyDiscountTotalMinor)
            assertEquals(160L, preview.finalPayableTotalMinor)
            assertEquals(listOf("Счастливые часы" to 40L), preview.discounts.map { it.label to it.discountMinor })
            assertEquals(200L, preview.items.single { it.itemId == hookahItemId }.lineGrossMinor)
            assertEquals(40L, preview.items.single { it.itemId == hookahItemId }.discountMinor)
            assertEquals(160L, preview.items.single { it.itemId == hookahItemId }.linePayableMinor)
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countPromotionApplications(jdbcUrl))
            assertEquals(0, countPromotionAdjustments(jdbcUrl))

            val submitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "cart-preview-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-cart-preview",
                                items = items,
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, submitResponse.status)

            val activeResponse =
                client.get(
                    "/api/guest/order/active?tableToken=cart-preview-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, activeResponse.status)
            val activePayload = json.decodeFromString(ActiveOrderResponse.serializer(), activeResponse.bodyAsText())
            val order = assertNotNull(activePayload.order)
            assertEquals(preview.grossTotalMinor, order.grossTotalMinor)
            assertEquals(preview.promoDiscountTotalMinor, order.promoDiscountTotalMinor)
            assertEquals(preview.loyaltyDiscountTotalMinor, order.loyaltyDiscountTotalMinor)
            assertEquals(preview.finalPayableTotalMinor, order.finalPayableTotalMinor)
            assertEquals(
                preview.discounts.map {
                    it.label to it.discountMinor
                },
                order.discounts.map { it.label to it.discountMinor },
            )
        }

    @Test
    fun `telegram and mini app use the same promotion pricing fixture for preview submit and replay`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-bot-miniapp-promotion-parity")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 47)
            seedTableToken(jdbcUrl, tableId, "promotion-parity-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId =
                seedMenuItem(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    categoryId = categoryId,
                    name = "Паритетный кальян",
                    priceMinor = 2_000,
                )
            val optionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = itemId,
                    name = "Премиальная чаша",
                    priceDeltaMinor = 500,
                )
            val promotion =
                seedHappyHoursItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    itemId = itemId,
                    title = "Паритетные часы",
                    discountPercent = 40,
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val apiItems =
                listOf(
                    AddBatchItemDto(
                        itemId = itemId,
                        qty = 2,
                        selectedOptionId = optionId,
                    ),
                )
            val repositoryItems =
                listOf(
                    OrderBatchItemInput(
                        itemId = itemId,
                        qty = 2,
                        selectedOptionId = optionId,
                    ),
                )
            val dataSource = h2DataSource(jdbcUrl)
            val sharedOrdersRepository =
                OrdersRepository(
                    dataSource = dataSource,
                    promotionApplicationRepository = PromotionApplicationRepository(dataSource),
                    venuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource),
                )

            val botPreview =
                assertNotNull(
                    sharedOrdersRepository.previewGuestOrderBatch(
                        venueId = venueId,
                        userId = TELEGRAM_USER_ID,
                        items = repositoryItems,
                        tableSessionId = tableSessionId,
                        tabId = personalTabId,
                        expectedVisitGeneration = 0,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                    ),
                )
            val miniPreviewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promotion-parity-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = apiItems,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, miniPreviewResponse.status)
            val miniPreview =
                json.decodeFromString(CartPreviewResponse.serializer(), miniPreviewResponse.bodyAsText()).preview

            assertEquals(5_000L, botPreview.grossTotalMinor)
            assertEquals(2_000L, botPreview.promoDiscountTotalMinor)
            assertEquals(3_000L, botPreview.finalPayableTotalMinor)
            assertEquals(botPreview.grossTotalMinor, miniPreview.grossTotalMinor)
            assertEquals(botPreview.promoDiscountTotalMinor, miniPreview.promoDiscountTotalMinor)
            assertEquals(botPreview.finalPayableTotalMinor, miniPreview.finalPayableTotalMinor)
            assertEquals(botPreview.pricingFingerprint, miniPreview.pricingFingerprint)
            assertEquals(
                botPreview.discounts.single().let {
                    listOf(
                        it.promotionId,
                        it.ruleId,
                        it.ruleVersion?.toLong(),
                        it.originalAmountMinor,
                        it.discountMinor,
                        it.finalAmountMinor,
                    )
                },
                miniPreview.discounts.single().let {
                    listOf(
                        it.promotionId,
                        it.ruleId,
                        it.ruleVersion?.toLong(),
                        it.originalAmountMinor,
                        it.discountMinor,
                        it.finalAmountMinor,
                    )
                },
            )
            assertEquals(promotion.ruleId, botPreview.items.single().promotionAdjustment?.ruleId)
            assertEquals(
                botPreview.items.single().promotionAdjustment?.ruleId,
                miniPreview.items.single().promotionAdjustment?.ruleId,
            )
            assertEquals(
                botPreview.items.single().selectedOption?.priceDeltaMinor,
                miniPreview.items.single().selectedOption?.priceDeltaMinor,
            )
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countPromotionApplications(jdbcUrl))

            val botSubmit =
                assertNotNull(
                    sharedOrdersRepository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "promotion-parity-bot-submit",
                        tabId = personalTabId,
                        comment = null,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        expectedPreviewFingerprint = botPreview.pricingFingerprint,
                    ),
                )
            val miniSubmitRequest =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promotion-parity-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "promotion-parity-mini-submit",
                    items = apiItems,
                    previewFingerprint = miniPreview.pricingFingerprint,
                )
            val miniSubmitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), miniSubmitRequest))
                }
            assertEquals(HttpStatusCode.OK, miniSubmitResponse.status)
            val miniSubmit =
                json.decodeFromString(AddBatchResponse.serializer(), miniSubmitResponse.bodyAsText())
            val botPricing = assertNotNull(botSubmit.pricing)

            assertFalse(botSubmit.recalculated)
            assertFalse(miniSubmit.recalculated)
            assertEquals(botPricing.grossTotalMinor, miniSubmit.pricing.grossTotalMinor)
            assertEquals(botPricing.promoDiscountTotalMinor, miniSubmit.pricing.promoDiscountTotalMinor)
            assertEquals(botPricing.finalPayableTotalMinor, miniSubmit.pricing.finalPayableTotalMinor)
            assertEquals(
                botSubmit.promotionDiscounts.single().ruleId,
                miniSubmit.pricing.discounts.single().ruleId,
            )
            assertEquals(
                botSubmit.promotionDiscounts.single().ruleVersion,
                miniSubmit.pricing.discounts.single().ruleVersion,
            )

            val botReplay =
                assertNotNull(
                    sharedOrdersRepository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "promotion-parity-bot-submit",
                        tabId = personalTabId,
                        comment = null,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        expectedPreviewFingerprint = botPreview.pricingFingerprint,
                    ),
                )
            val miniReplayResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), miniSubmitRequest))
                }
            assertEquals(HttpStatusCode.OK, miniReplayResponse.status)
            val miniReplay =
                json.decodeFromString(AddBatchResponse.serializer(), miniReplayResponse.bodyAsText())

            assertTrue(botReplay.idempotencyReplay)
            assertEquals(botSubmit.batchId, botReplay.batchId)
            assertEquals(miniSubmit.batchId, miniReplay.batchId)
            assertEquals(2, countPromotionApplications(jdbcUrl))
            assertEquals(2, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `promotion uses current selected option delta and persists immutable pricing snapshots`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-option-snapshot")
            val config = buildConfig(jdbcUrl)
            val staffChatNotifier: StaffChatNotifier = mockk()
            val notifications = mutableListOf<NewBatchNotification>()
            coEvery { staffChatNotifier.notifyNewBatchNow(any()) } answers {
                notifications += invocation.args[0] as NewBatchNotification
                StaffChatNotificationResult.SENT_OR_QUEUED
            }

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffChatNotifier = staffChatNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 41)
            seedTableToken(jdbcUrl, tableId, "promo-option-snapshot-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId =
                seedMenuItem(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    categoryId = categoryId,
                    name = "Авторский кальян",
                    priceMinor = 2_000,
                )
            val optionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = itemId,
                    name = "Премиальная чаша",
                    priceDeltaMinor = 500,
                )
            val promotion =
                seedHappyHoursItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    itemId = itemId,
                    title = "Счастливые часы на чашу",
                    discountPercent = 50,
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val items =
                listOf(
                    AddBatchItemDto(
                        itemId = itemId,
                        qty = 2,
                        selectedOptionId = optionId,
                    ),
                )

            val previewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-option-snapshot-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, previewResponse.status)
            val preview = json.decodeFromString(CartPreviewResponse.serializer(), previewResponse.bodyAsText()).preview
            assertEquals(5_000L, preview.grossTotalMinor)
            assertEquals(2_500L, preview.promoDiscountTotalMinor)
            assertEquals(2_500L, preview.finalPayableTotalMinor)
            val previewItem = preview.items.single()
            assertEquals(2_000L, previewItem.baseUnitPriceMinor)
            assertEquals(500L, previewItem.selectedOptionDeltaMinor)
            assertEquals(2_500L, previewItem.priceMinor)
            assertEquals(5_000L, previewItem.promotionAdjustment?.originalAmountMinor)
            assertEquals(2_500L, previewItem.promotionAdjustment?.discountMinor)
            assertEquals(2_500L, previewItem.promotionAdjustment?.finalAmountMinor)
            assertEquals(promotion.ruleId, previewItem.promotionAdjustment?.ruleId)

            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promo-option-snapshot-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-promo-option-snapshot",
                    items = items,
                    comment = null,
                    previewFingerprint = preview.pricingFingerprint,
                )
            val submitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, submitResponse.status)
            val submitted = json.decodeFromString(AddBatchResponse.serializer(), submitResponse.bodyAsText())
            assertFalse(submitted.recalculated)
            assertEquals(preview.pricingFingerprint, submitted.pricing.pricingFingerprint)
            val adjustmentsBeforeEdit =
                PromotionApplicationRepository(h2DataSource(jdbcUrl))
                    .findAdjustmentsByBatch(submitted.batchId)
            val adjustment = adjustmentsBeforeEdit.single()
            assertEquals("Счастливые часы на чашу", adjustment.titleSnapshot)
            assertEquals(1, adjustment.ruleVersion)
            assertEquals("Авторский кальян", adjustment.itemNameSnapshot)
            assertEquals(2_000L, adjustment.baseUnitPriceMinor)
            assertEquals(500L, adjustment.selectedOptionDeltaMinor)
            assertEquals(2, adjustment.quantity)
            assertEquals(5_000L, adjustment.originalAmountMinor)
            assertEquals(2_500L, adjustment.discountMinor)
            assertEquals(2_500L, adjustment.finalAmountMinor)
            assertEquals("Europe/Moscow", adjustment.venueTimezoneSnapshot)
            assertNotNull(adjustment.appliedAt)
            assertTrue(adjustment.scheduleSnapshotJson.orEmpty().contains("\"version\":1"))
            assertTrue(adjustment.scheduleSnapshotJson.orEmpty().contains("\"priority\":100"))
            assertTrue(adjustment.scheduleSnapshotJson.orEmpty().contains("\"stackable\":false"))
            assertTrue(adjustment.scheduleSnapshotJson.orEmpty().contains("\"conflictGroup\":null"))
            assertTrue(adjustment.scheduleSnapshotJson.orEmpty().contains("\"maxApplicationsPerItem\":1"))
            assertTrue(adjustment.targetSnapshotJson.orEmpty().contains("\"menuItemId\":$itemId"))
            val applicationBeforeEdit = fetchPromotionApplicationSnapshot(jdbcUrl, submitted.batchId)

            setMenuItemAvailability(jdbcUrl, itemId, isAvailable = false)
            setMenuOptionAvailability(jdbcUrl, optionId, isAvailable = false)
            val replayResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, replayResponse.status)
            val replay = json.decodeFromString(AddBatchResponse.serializer(), replayResponse.bodyAsText())
            assertFalse(replay.recalculated)
            assertEquals(submitted.batchId, replay.batchId)
            assertEquals(submitted.pricing.pricingFingerprint, replay.pricing.pricingFingerprint)
            assertEquals(submitted.pricing.grossTotalMinor, replay.pricing.grossTotalMinor)
            assertEquals(submitted.pricing.promoDiscountTotalMinor, replay.pricing.promoDiscountTotalMinor)
            assertEquals(submitted.pricing.finalPayableTotalMinor, replay.pricing.finalPayableTotalMinor)
            assertEquals(1, notifications.size)
            assertEquals(submitted.pricing.finalPayableTotalMinor, notifications.single().totalPayableMinor)
            assertEquals(submitted.pricing.currency, notifications.single().totalCurrency)
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))

            editPromotionRuleAndMenuAfterApplication(
                jdbcUrl = jdbcUrl,
                promotionId = promotion.promotionId,
                ruleId = promotion.ruleId,
                itemId = itemId,
                optionId = optionId,
            )

            val adjustmentsAfterEdit =
                PromotionApplicationRepository(h2DataSource(jdbcUrl))
                    .findAdjustmentsByBatch(submitted.batchId)
            assertEquals(adjustmentsBeforeEdit, adjustmentsAfterEdit)
            assertEquals(applicationBeforeEdit, fetchPromotionApplicationSnapshot(jdbcUrl, submitted.batchId))
            val activeOrderItem =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(TELEGRAM_USER_ID)
                    .single()
                    .items
                    .single()
            assertEquals("Авторский кальян", activeOrderItem.itemName)
            assertEquals(2_500L, activeOrderItem.priceMinor)
            assertEquals(2_500L, activeOrderItem.promoDiscountMinor)
            assertEquals("Премиальная чаша", activeOrderItem.selectedOption?.name)
            assertEquals(500L, activeOrderItem.selectedOption?.priceDeltaMinor)
        }

    @Test
    fun `audited menu rename and price use current values while prior order snapshots stay immutable`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-mixed-replay-snapshot")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 46)
            seedTableToken(jdbcUrl, tableId, "promo-mixed-replay-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val promotedItemId =
                seedMenuItem(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    categoryId = categoryId,
                    name = "Акционный кальян",
                    priceMinor = 2_000,
                )
            val regularItemId =
                seedMenuItem(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    categoryId = categoryId,
                    name = "Обычный чай",
                    priceMinor = 1_200,
                )
            seedHappyHoursItemRule(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                userId = TELEGRAM_USER_ID,
                itemId = promotedItemId,
                title = "Скидка на кальян",
                discountPercent = 50,
            )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promo-mixed-replay-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-promo-mixed-replay",
                    items =
                        listOf(
                            AddBatchItemDto(itemId = promotedItemId, qty = 1),
                            AddBatchItemDto(itemId = regularItemId, qty = 1),
                        ),
                    comment = null,
                )

            val submitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            assertEquals(HttpStatusCode.OK, submitResponse.status)
            val submitted = json.decodeFromString(AddBatchResponse.serializer(), submitResponse.bodyAsText())
            assertEquals(3_200L, submitted.pricing.grossTotalMinor)
            assertEquals(1_000L, submitted.pricing.promoDiscountTotalMinor)
            assertEquals(2_200L, submitted.pricing.finalPayableTotalMinor)

            val menuRepository = VenueMenuRepository(h2DataSource(jdbcUrl))
            assertNotNull(
                menuRepository.updateItem(
                    venueId = venueId,
                    itemId = promotedItemId,
                    categoryId = null,
                    name = "Новый кальян",
                    priceMinor = 9_000L,
                    currency = null,
                    isAvailable = null,
                    actorUserId = TELEGRAM_USER_ID,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                ),
            )
            assertNotNull(
                menuRepository.updateItem(
                    venueId = venueId,
                    itemId = regularItemId,
                    categoryId = null,
                    name = "Новый чай",
                    priceMinor = 8_000L,
                    currency = null,
                    isAvailable = null,
                    actorUserId = TELEGRAM_USER_ID,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                ),
            )
            assertEquals(2, countAuditActions(jdbcUrl, MENU_ITEM_RENAMED_AUDIT_ACTION))
            assertEquals(2, countAuditActions(jdbcUrl, MENU_ITEM_PRICE_CHANGED_AUDIT_ACTION))
            assertEquals(1, countAuditActions(jdbcUrl, "VENUE_ACCOUNTING_AUTO_OPEN"))
            assertEquals(5, countRows(jdbcUrl, "audit_log"))
            setMenuItemAvailability(jdbcUrl, promotedItemId, isAvailable = false)

            val currentMenuResponse =
                client.get("/api/guest/venue/$venueId/menu") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, currentMenuResponse.status)
            val currentMenuItem =
                json.decodeFromString(MenuResponse.serializer(), currentMenuResponse.bodyAsText())
                    .categories
                    .flatMap { it.items }
                    .single { it.id == regularItemId }
            assertEquals("Новый чай", currentMenuItem.name)
            assertEquals(8_000L, currentMenuItem.priceMinor)
            assertEquals("RUB", currentMenuItem.currency)

            val currentRequest =
                request.copy(
                    idempotencyKey = "idem-promo-mixed-current",
                    items = listOf(AddBatchItemDto(itemId = regularItemId, qty = 1)),
                )
            val currentResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), currentRequest))
                }
            assertEquals(HttpStatusCode.OK, currentResponse.status)
            val currentSubmit = json.decodeFromString(AddBatchResponse.serializer(), currentResponse.bodyAsText())
            val currentPricingItem = currentSubmit.pricing.items.single()
            assertEquals("Новый чай", currentPricingItem.name)
            assertEquals(8_000L, currentPricingItem.baseUnitPriceMinor)
            assertEquals(8_000L, currentPricingItem.priceMinor)
            assertEquals(0L, currentSubmit.pricing.promoDiscountTotalMinor)
            assertEquals(8_000L, currentSubmit.pricing.finalPayableTotalMinor)

            val replayResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            assertEquals(HttpStatusCode.OK, replayResponse.status)
            val replay = json.decodeFromString(AddBatchResponse.serializer(), replayResponse.bodyAsText())

            assertEquals(submitted.batchId, replay.batchId)
            assertEquals(1, countRows(jdbcUrl, "venue_accounting_shifts"))
            assertEquals(1, countAuditActions(jdbcUrl, "VENUE_ACCOUNTING_AUTO_OPEN"))
            assertEquals(submitted.pricing, replay.pricing)
            assertEquals(
                listOf("Акционный кальян", "Обычный чай"),
                replay.pricing.items.map { it.name },
            )
            assertEquals(listOf(2_000L, 1_200L), replay.pricing.items.map { it.baseUnitPriceMinor })

            val activeResponse =
                client.get(
                    "/api/guest/order/active?tableToken=promo-mixed-replay-token" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, activeResponse.status)
            val activeOrder =
                assertNotNull(
                    json.decodeFromString(ActiveOrderResponse.serializer(), activeResponse.bodyAsText()).order,
                )
            val historicalItems =
                activeOrder.batches
                    .single { it.batchId == submitted.batchId }
                    .items
                    .associateBy { it.itemId }
            assertEquals("Акционный кальян", historicalItems.getValue(promotedItemId).name)
            assertEquals(2_000L, historicalItems.getValue(promotedItemId).priceMinor)
            assertEquals("Обычный чай", historicalItems.getValue(regularItemId).name)
            assertEquals(1_200L, historicalItems.getValue(regularItemId).priceMinor)
            val currentOrderItem =
                activeOrder.batches
                    .single { it.batchId == currentSubmit.batchId }
                    .items
                    .single()
            assertEquals("Новый чай", currentOrderItem.name)
            assertEquals(8_000L, currentOrderItem.priceMinor)

            assertEquals(2, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `submit recalculates stale preview from current item price`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-stale-price")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 42)
            seedTableToken(jdbcUrl, tableId, "promo-stale-price-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян", priceMinor = 1_000)
            seedHappyHoursItemRule(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                userId = TELEGRAM_USER_ID,
                itemId = itemId,
                title = "Скидка 20%",
                discountPercent = 20,
            )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val items = listOf(AddBatchItemDto(itemId = itemId, qty = 2))

            val previewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-stale-price-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, previewResponse.status)
            val preview = json.decodeFromString(CartPreviewResponse.serializer(), previewResponse.bodyAsText()).preview
            assertEquals(2_000L, preview.grossTotalMinor)
            assertEquals(400L, preview.promoDiscountTotalMinor)

            updateMenuItemPrice(jdbcUrl, itemId, priceMinor = 1_500)

            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promo-stale-price-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-promo-stale-price",
                    items = items,
                    comment = null,
                    previewFingerprint = preview.pricingFingerprint,
                )
            val submitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, submitResponse.status)
            val submitted = json.decodeFromString(AddBatchResponse.serializer(), submitResponse.bodyAsText())
            assertTrue(submitted.recalculated)
            assertFalse(submitted.pricing.pricingFingerprint == preview.pricingFingerprint)
            assertEquals(3_000L, submitted.pricing.grossTotalMinor)
            assertEquals(600L, submitted.pricing.promoDiscountTotalMinor)
            assertEquals(2_400L, submitted.pricing.finalPayableTotalMinor)
            assertEquals(1_500L, submitted.pricing.items.single().baseUnitPriceMinor)
            assertEquals(3_000L, submitted.pricing.items.single().promotionAdjustment?.originalAmountMinor)
            assertEquals(600L, submitted.pricing.items.single().promotionAdjustment?.discountMinor)
            assertEquals(1, countRows(jdbcUrl, "orders"))
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `submit recalculates stale preview after venue window ends`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-stale-window")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 45)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян", priceMinor = 1_000)
            val promotion =
                seedHappyHoursItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    itemId = itemId,
                    title = "Обеденные часы",
                    discountPercent = 50,
                )
            replacePromotionWindows(
                jdbcUrl = jdbcUrl,
                ruleId = promotion.ruleId,
                weekday = 1,
                startsMinute = 12 * 60,
                endsMinute = 13 * 60,
            )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val dataSource = h2DataSource(jdbcUrl)
            val clock =
                MutableClock(
                    currentInstant = Instant.parse("2026-07-20T09:30:00Z"),
                )
            val ordersRepository =
                OrdersRepository(
                    dataSource = dataSource,
                    promotionApplicationRepository = PromotionApplicationRepository(dataSource),
                    venuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource),
                    clock = clock,
                )
            val venueZoneId = ZoneId.of("Europe/Moscow")
            val items = listOf(OrderBatchItemInput(itemId = itemId, qty = 1))

            val preview =
                assertNotNull(
                    ordersRepository.previewGuestOrderBatch(
                        venueId = venueId,
                        userId = TELEGRAM_USER_ID,
                        items = items,
                        venueZoneId = venueZoneId,
                    ),
                )
            assertEquals(1_000L, preview.grossTotalMinor)
            assertEquals(500L, preview.promoDiscountTotalMinor)
            assertEquals(500L, preview.finalPayableTotalMinor)
            assertEquals(promotion.ruleId, preview.items.single().promotionAdjustment?.ruleId)
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countPromotionApplications(jdbcUrl))

            clock.currentInstant = Instant.parse("2026-07-20T10:00:00Z")

            val submitted =
                assertNotNull(
                    ordersRepository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "idem-promo-stale-window",
                        tabId = personalTabId,
                        comment = null,
                        items = items,
                        venueZoneId = venueZoneId,
                        expectedPreviewFingerprint = preview.pricingFingerprint,
                    ),
                )

            val pricing = assertNotNull(submitted.pricing)
            assertTrue(submitted.recalculated)
            assertEquals(1_000L, pricing.grossTotalMinor)
            assertEquals(0L, pricing.promoDiscountTotalMinor)
            assertEquals(1_000L, pricing.finalPayableTotalMinor)
            assertNull(pricing.items.single().promotionAdjustment)
            assertFalse(pricing.pricingFingerprint == preview.pricingFingerprint)
            assertEquals(1, countRows(jdbcUrl, "orders"))
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countPromotionApplications(jdbcUrl))
            assertEquals(0, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `submit rejects cart when item became unavailable after preview without creating order`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-stale-availability")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 43)
            seedTableToken(jdbcUrl, tableId, "promo-stale-availability-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Кальян", priceMinor = 1_000)
            seedHappyHoursItemRule(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                userId = TELEGRAM_USER_ID,
                itemId = itemId,
                title = "Скидка 20%",
                discountPercent = 20,
            )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val items = listOf(AddBatchItemDto(itemId = itemId, qty = 1))

            val previewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-stale-availability-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, previewResponse.status)
            val preview = json.decodeFromString(CartPreviewResponse.serializer(), previewResponse.bodyAsText()).preview
            assertEquals(200L, preview.promoDiscountTotalMinor)

            setMenuItemAvailability(jdbcUrl, itemId, isAvailable = false)

            val submitResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-stale-availability-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-promo-stale-availability",
                                items = items,
                                comment = null,
                                previewFingerprint = preview.pricingFingerprint,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.BadRequest, submitResponse.status)
            assertApiErrorEnvelope(submitResponse, ApiErrorCodes.INVALID_INPUT)
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countPromotionApplications(jdbcUrl))
            assertEquals(0, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `different line promotions preserve mapping and fingerprint on idempotent replay`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-multi-line-replay")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 44)
            seedTableToken(jdbcUrl, tableId, "promo-multi-line-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val firstItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Первый кальян", priceMinor = 1_000)
            val secondItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Второй кальян", priceMinor = 2_000)
            val firstPromotion =
                seedHappyHoursItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    itemId = firstItemId,
                    title = "Первая акция",
                    discountPercent = 10,
                )
            val secondPromotion =
                seedHappyHoursItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    itemId = secondItemId,
                    title = "Вторая акция",
                    discountPercent = 25,
                )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val items =
                listOf(
                    AddBatchItemDto(itemId = firstItemId, qty = 2),
                    AddBatchItemDto(itemId = secondItemId, qty = 1),
                )

            val previewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-multi-line-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, previewResponse.status)
            val preview = json.decodeFromString(CartPreviewResponse.serializer(), previewResponse.bodyAsText()).preview
            assertEquals(
                mapOf(
                    firstItemId to firstPromotion.ruleId,
                    secondItemId to secondPromotion.ruleId,
                ),
                preview.items.associate { it.itemId to it.promotionAdjustment?.ruleId },
            )
            assertEquals(
                mapOf("Первая акция" to 200L, "Вторая акция" to 500L),
                preview.discounts.associate { it.label to it.discountMinor },
            )

            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promo-multi-line-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-promo-multi-line",
                    items = items,
                    comment = null,
                    previewFingerprint = preview.pricingFingerprint,
                )

            suspend fun submit() =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            val firstResponse = submit()
            val replayResponse = submit()

            assertEquals(HttpStatusCode.OK, firstResponse.status)
            assertEquals(HttpStatusCode.OK, replayResponse.status)
            val first = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            val replay = json.decodeFromString(AddBatchResponse.serializer(), replayResponse.bodyAsText())
            assertEquals(first.batchId, replay.batchId)
            assertFalse(first.recalculated)
            assertFalse(replay.recalculated)
            assertEquals(preview.pricingFingerprint, first.pricing.pricingFingerprint)
            assertEquals(first.pricing.pricingFingerprint, replay.pricing.pricingFingerprint)
            assertEquals(
                mapOf(
                    firstItemId to firstPromotion.ruleId,
                    secondItemId to secondPromotion.ruleId,
                ),
                first.pricing.items.associate { it.itemId to it.promotionAdjustment?.ruleId },
            )
            assertEquals(
                first.pricing.items.associate { it.itemId to it.promotionAdjustment?.ruleId },
                replay.pricing.items.associate { it.itemId to it.promotionAdjustment?.ruleId },
            )
            assertEquals(2, countPromotionApplications(jdbcUrl))
            assertEquals(2, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `exact replay keeps submitted promotions while the active bill omits excluded and canceled lines`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-filtered-replay")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 46)
            seedTableToken(jdbcUrl, tableId, "promo-filtered-replay-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, categoryId, "HOOKAH")
            val excludedItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Исключённый кальян", priceMinor = 1_000)
            val canceledItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Отменённый кальян", priceMinor = 2_000)
            val activeItemId =
                seedMenuItem(jdbcUrl, venueId, categoryId, "Активный кальян", priceMinor = 4_000)
            seedHappyHoursRule(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                userId = TELEGRAM_USER_ID,
                discountPercent = 50,
                status = "ACTIVE",
            )
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val token = issueToken(config)
            val items =
                listOf(
                    AddBatchItemDto(itemId = excludedItemId, qty = 1),
                    AddBatchItemDto(itemId = canceledItemId, qty = 1),
                    AddBatchItemDto(itemId = activeItemId, qty = 1),
                )

            val previewResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-filtered-replay-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = items,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, previewResponse.status)
            val preview = json.decodeFromString(CartPreviewResponse.serializer(), previewResponse.bodyAsText()).preview
            assertEquals(7_000L, preview.grossTotalMinor)
            assertEquals(3_500L, preview.promoDiscountTotalMinor)

            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "promo-filtered-replay-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-promo-filtered-replay",
                    items = items,
                    comment = null,
                    previewFingerprint = preview.pricingFingerprint,
                )

            suspend fun submit() =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            val firstResponse = submit()
            assertEquals(HttpStatusCode.OK, firstResponse.status)
            val first = json.decodeFromString(AddBatchResponse.serializer(), firstResponse.bodyAsText())
            val lineIds = fetchBatchItemIdsByMenuItem(jdbcUrl, first.batchId)
            assertFalse(first.recalculated)
            assertEquals(preview.pricingFingerprint, first.pricing.pricingFingerprint)
            assertEquals(items.map { it.itemId }, first.pricing.items.map { it.itemId })
            assertEquals(7_000L, first.pricing.grossTotalMinor)
            assertEquals(3_500L, first.pricing.promoDiscountTotalMinor)
            assertEquals(3_500L, first.pricing.finalPayableTotalMinor)
            val discount = first.pricing.discounts.single()
            assertEquals(7_000L, discount.originalAmountMinor)
            assertEquals(3_500L, discount.discountMinor)
            assertEquals(3_500L, discount.finalAmountMinor)
            assertEquals(lineIds.values.sorted(), discount.eligibleLineIds.sorted())

            excludeBatchItem(jdbcUrl, lineIds.getValue(excludedItemId))
            cancelBatchItem(jdbcUrl, lineIds.getValue(canceledItemId))

            suspend fun activeOrder() =
                client.get(
                    "/api/guest/order/active?tableToken=${request.tableToken}" +
                        "&tableSessionId=$tableSessionId&tabId=$personalTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }.let { response ->
                    assertEquals(HttpStatusCode.OK, response.status)
                    assertNotNull(json.decodeFromString(ActiveOrderResponse.serializer(), response.bodyAsText()).order)
                }

            val current = activeOrder()
            assertEquals(first.orderId, current.orderId)
            assertEquals(first.batchId, current.batches.single().batchId)
            assertEquals(activeItemId, current.batches.single().items.single().itemId)
            assertEquals(4_000L, current.grossTotalMinor)
            assertEquals(2_000L, current.promoDiscountTotalMinor)
            assertEquals(2_000L, current.discounts.single().discountMinor)
            assertEquals(2_000L, current.finalPayableTotalMinor)

            val beforeReplay = persistenceSnapshot(jdbcUrl)
            val replayResponse = submit()
            assertEquals(HttpStatusCode.OK, replayResponse.status)
            val replay = json.decodeFromString(AddBatchResponse.serializer(), replayResponse.bodyAsText())
            assertEquals(first, replay)
            assertEquals(beforeReplay, persistenceSnapshot(jdbcUrl))
            assertEquals(current, activeOrder())
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(3, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `add-batch inserts gift reward item with promotion ledger adjustment`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-gift-ledger")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 27)
            seedTableToken(jdbcUrl, tableId, "gift-ledger-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян обычный")
            val teaCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, teaCategoryId, "TEA")
            val teaItemId = seedMenuItem(jdbcUrl, venueId, teaCategoryId, "Чай")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = teaItemId,
                    status = "ACTIVE",
                )

            val token = issueToken(config)
            val requestItems = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 1))
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "gift-ledger-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-gift-ledger",
                    items = requestItems,
                    comment = null,
                    giftDecision =
                        giftRule.acceptFixedDecision(
                            giftRule.issueFixedDecisionScope(
                                config = config,
                                venueId = venueId,
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = requestItems,
                            ),
                        ),
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val replay =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, response.status)
            assertEquals(HttpStatusCode.OK, replay.status)
            val batchId = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText()).batchId
            val summary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .single()
            assertEquals(listOf(hookahItemId, teaItemId), summary.items.map { it.itemId })
            assertEquals(100L, summary.items.single { it.itemId == teaItemId }.promoDiscountMinor)
            assertTrue(summary.items.single { it.itemId == teaItemId }.isPromotionReward)
            assertEquals(
                listOf("Чай в подарок" to 100L),
                summary.promotionDiscounts.map { it.label to it.discountMinor },
            )
            assertEquals(2, countBatchItems(jdbcUrl, batchId))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
            assertEquals(1, countRows(jdbcUrl, "order_promotion_reward_items"))

            val otherUser = 95959L
            val otherTab = seedPersonalTab(jdbcUrl, venueId, tableSessionId, otherUser)
            val otherToken = issueToken(config, otherUser)
            val otherSubmit =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $otherToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                "gift-ledger-token",
                                tableSessionId,
                                otherTab,
                                "other-tab-no-gift",
                                listOf(AddBatchItemDto(itemId = teaItemId, qty = 1)),
                                expectedVisitGeneration = "0",
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, otherSubmit.status)
            val otherRead =
                client.get(
                    "/api/guest/order/active?tableToken=gift-ledger-token" +
                        "&tableSessionId=$tableSessionId&tabId=$otherTab",
                ) { headers { append(HttpHeaders.Authorization, "Bearer $otherToken") } }
            assertEquals(HttpStatusCode.OK, otherRead.status)
            val otherOrder =
                assertNotNull(
                    json.decodeFromString(ActiveOrderResponse.serializer(), otherRead.bodyAsText()).order,
                )
            assertEquals(100L, otherOrder.finalPayableTotalMinor)
            assertTrue(otherOrder.discounts.isEmpty())
            assertFalse(otherOrder.batches.single().items.single().isPromotionReward)
            val otherSummary =
                OrdersRepository(
                    h2DataSource(jdbcUrl),
                ).listActiveOrderSummariesForUser(otherUser).single()
            assertTrue(otherSummary.promotionDiscounts.isEmpty())
            assertFalse(otherSummary.items.single().isPromotionReward)
        }

    @Test
    fun `signed gift scope fails closed on legacy choice and skip inputs`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-gift-legacy-decision-rejected")
            val config = buildConfig(jdbcUrl, disableSubscriptionBillingWorker = false)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 51)
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId =
                seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян", priceMinor = 2_000L)
            val drinkCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, drinkCategoryId, "DRINK")
            val teaItemId = seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Чай", priceMinor = 300L)
            val juiceItemId = seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Сок", priceMinor = 500L)
            val tabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = teaItemId,
                    status = "ACTIVE",
                    rewardMode = "CHOICE_ITEMS",
                    rewardOptionMenuItemIds = listOf(teaItemId, juiceItemId),
                )
            val dataSource = h2DataSource(jdbcUrl)
            val repository =
                OrdersRepository(
                    dataSource = dataSource,
                    promotionApplicationRepository = PromotionApplicationRepository(dataSource),
                    venuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource),
                    giftDecisionScopeTokenService =
                        GiftDecisionScopeTokenService(
                            SessionTokenConfig.from(config, appEnv).jwtSecret,
                        ),
                )
            val items = listOf(OrderBatchItemInput(itemId = hookahItemId, qty = 1))

            val preview =
                assertNotNull(
                    repository.previewGuestOrderBatch(
                        venueId = venueId,
                        userId = TELEGRAM_USER_ID,
                        items = items,
                        tableSessionId = tableSessionId,
                        tabId = tabId,
                        selectedGiftChoices = mapOf(giftRule.ruleId to juiceItemId),
                    ),
                )
            assertEquals(PromotionGiftOfferStatus.GIFT_CHOICE_REQUIRED, preview.giftOffer.status)
            assertTrue(preview.giftDecisionStale)
            assertEquals(
                "Корзина изменилась. Проверьте подарок ещё раз.",
                preview.giftDecisionMessage,
            )
            assertNotNull(preview.decisionScopeToken)

            suspend fun rejectedLegacySubmit(
                idempotencyKey: String,
                selectedGiftChoices: Map<Long, Long> = emptyMap(),
                skippedGiftRuleIds: Set<Long> = emptySet(),
            ): GiftDecisionRequiredException? =
                try {
                    repository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = idempotencyKey,
                        tabId = tabId,
                        comment = null,
                        items = items,
                        selectedGiftChoices = selectedGiftChoices,
                        skippedGiftRuleIds = skippedGiftRuleIds,
                    )
                    null
                } catch (exception: GiftDecisionRequiredException) {
                    exception
                }

            assertNotNull(
                rejectedLegacySubmit(
                    idempotencyKey = "legacy-select-rejected",
                    selectedGiftChoices = mapOf(giftRule.ruleId to juiceItemId),
                ),
            )
            assertNotNull(
                rejectedLegacySubmit(
                    idempotencyKey = "legacy-skip-rejected",
                    skippedGiftRuleIds = setOf(giftRule.ruleId),
                ),
            )
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(0, countRows(jdbcUrl, "order_promotion_applications"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_item_promotion_adjustments"))
            assertEquals(0, countRows(jdbcUrl, "order_promotion_reward_items"))
            assertEquals(0, countRows(jdbcUrl, "guest_batch_idempotency"))
        }

    @Test
    fun `gift trigger requires current selected option and stale option persists nothing`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-gift-trigger-required-option")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 52)
            seedTableToken(jdbcUrl, tableId, "gift-trigger-required-option-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId =
                seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян с выбором", priceMinor = 2_000L)
            val optionId =
                seedMenuOption(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    itemId = hookahItemId,
                    name = "Средняя крепость",
                )
            val drinkCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, drinkCategoryId, "DRINK")
            val teaItemId = seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Чай", priceMinor = 300L)
            val tabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = teaItemId,
                    status = "ACTIVE",
                )
            val authToken = issueToken(config)

            suspend fun preview(items: List<AddBatchItemDto>): CartPreviewDto {
                val response =
                    client.post("/api/guest/order/preview") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
                        setBody(
                            json.encodeToString(
                                CartPreviewRequest.serializer(),
                                CartPreviewRequest(
                                    expectedVisitGeneration = "0",
                                    tableToken = "gift-trigger-required-option-token",
                                    tableSessionId = tableSessionId,
                                    tabId = tabId,
                                    items = items,
                                ),
                            ),
                        )
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.decodeFromString(CartPreviewResponse.serializer(), response.bodyAsText()).preview
            }

            val missingOptionItems = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 1))
            val missingOptionPreview = preview(missingOptionItems)
            assertEquals("NO_GIFT", missingOptionPreview.giftOffer.status)
            assertNull(missingOptionPreview.decisionScopeToken)

            val selectedOptionItems =
                listOf(
                    AddBatchItemDto(
                        itemId = hookahItemId,
                        qty = 1,
                        selectedOptionId = optionId,
                    ),
                )
            val offered = preview(selectedOptionItems)
            assertEquals("FIXED_GIFT_AVAILABLE", offered.giftOffer.status)
            val decision = giftRule.acceptFixedDecision(assertNotNull(offered.decisionScopeToken))

            val removedOptionResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "gift-trigger-required-option-token",
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                idempotencyKey = "gift-trigger-option-removed",
                                items = missingOptionItems,
                                giftDecision = decision,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, removedOptionResponse.status)
            val removedOption =
                json.decodeFromString(
                    AddBatchRecalculationResponse.serializer(),
                    removedOptionResponse.bodyAsText(),
                )
            assertFalse(removedOption.submitted)
            assertTrue(removedOption.operationClosed)
            assertEquals("NO_GIFT", removedOption.pricing.giftOffer.status)
            assertTrue(removedOption.pricing.giftDecisionStale)
            assertEquals(
                "Корзина изменилась. Проверьте подарок ещё раз.",
                removedOption.pricing.giftDecisionMessage,
            )

            setMenuOptionAvailability(jdbcUrl, optionId, isAvailable = false)
            val staleOptionResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "gift-trigger-required-option-token",
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                idempotencyKey = "gift-trigger-option-stale",
                                items = selectedOptionItems,
                                giftDecision = decision,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.BadRequest, staleOptionResponse.status)
            val staleError = assertApiErrorEnvelope(staleOptionResponse, ApiErrorCodes.INVALID_INPUT)
            assertEquals("true", staleError.error.details?.jsonObject?.get("operationClosed")?.jsonPrimitive?.content)
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(0, countRows(jdbcUrl, "order_promotion_applications"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_item_promotion_adjustments"))
            assertEquals(0, countRows(jdbcUrl, "order_promotion_reward_items"))
            assertEquals(2, countRows(jdbcUrl, "guest_batch_idempotency"))
        }

    @Test
    fun `fixed gift preview is mutation free and submit requires stateless accept with current price`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-fixed-gift-decision")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 41)
            seedTableToken(jdbcUrl, tableId, "fixed-gift-decision-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId =
                seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян", priceMinor = 2_000L)
            val teaCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, teaCategoryId, "TEA")
            val teaItemId =
                seedMenuItem(jdbcUrl, venueId, teaCategoryId, "Чай", priceMinor = 300L)
            val tabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = teaItemId,
                    status = "ACTIVE",
                )
            val token = issueToken(config)
            val previewRequest =
                CartPreviewRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "fixed-gift-decision-token",
                    tableSessionId = tableSessionId,
                    tabId = tabId,
                    items = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 2)),
                )

            suspend fun preview(request: CartPreviewRequest): CartPreviewResponse {
                val response =
                    client.post("/api/guest/order/preview") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(json.encodeToString(CartPreviewRequest.serializer(), request))
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.decodeFromString(CartPreviewResponse.serializer(), response.bodyAsText())
            }

            val offered = preview(previewRequest).preview
            assertEquals("FIXED_GIFT_AVAILABLE", offered.giftOffer.status)
            assertEquals(teaItemId, offered.giftOffer.fixedRewardItem?.menuItemId)
            assertTrue(offered.cartFingerprint.isNotBlank())
            assertNotNull(offered.decisionScopeExpiresAtEpochSeconds)
            assertEquals(listOf(hookahItemId), offered.items.map { it.itemId })
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_promotion_applications"))

            val unresolvedSubmit =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "fixed-gift-decision-token",
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                idempotencyKey = "fixed-gift-decision",
                                items = previewRequest.items,
                                previewFingerprint = offered.pricingFingerprint,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, unresolvedSubmit.status)
            val recalculation =
                json.decodeFromString(
                    AddBatchRecalculationResponse.serializer(),
                    unresolvedSubmit.bodyAsText(),
                )
            assertFalse(recalculation.submitted)
            assertTrue(recalculation.operationClosed)
            assertEquals("FIXED_GIFT_AVAILABLE", recalculation.pricing.giftOffer.status)
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countRows(jdbcUrl, "guest_batch_idempotency"))

            val decision = giftRule.acceptFixedDecision(assertNotNull(offered.decisionScopeToken))
            val acceptedPreview = preview(previewRequest.copy(giftDecision = decision)).preview
            assertEquals("GIFT_SELECTED", acceptedPreview.giftOffer.status)
            val previewGift = acceptedPreview.items.single { it.isPromotionReward }
            assertEquals(300L, previewGift.priceMinor)
            assertEquals(300L, previewGift.discountMinor)
            assertEquals(0L, previewGift.linePayableMinor)
            updateMenuItemPrice(jdbcUrl, teaItemId, 450L)

            val acceptedRequest =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "fixed-gift-decision-token",
                    tableSessionId = tableSessionId,
                    tabId = tabId,
                    idempotencyKey = "fixed-gift-decision-confirmed",
                    items = previewRequest.items,
                    previewFingerprint = acceptedPreview.pricingFingerprint,
                    giftDecision = decision,
                )

            suspend fun submit(): AddBatchResponse {
                val response =
                    client.post("/api/guest/order/add-batch") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(json.encodeToString(AddBatchRequest.serializer(), acceptedRequest))
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText())
            }

            val restoredDecision =
                json.decodeFromString(
                    GiftDecisionDto.serializer(),
                    json.encodeToString(GiftDecisionDto.serializer(), decision),
                )
            val restartedRepositoryDataSource = h2DataSource(jdbcUrl)
            val restartedRepository =
                OrdersRepository(
                    dataSource = restartedRepositoryDataSource,
                    promotionApplicationRepository = PromotionApplicationRepository(restartedRepositoryDataSource),
                    venuePromotionRuleRepository = VenuePromotionRuleRepository(restartedRepositoryDataSource),
                    giftDecisionScopeTokenService =
                        GiftDecisionScopeTokenService(
                            SessionTokenConfig.from(config, appEnv).jwtSecret,
                        ),
                )
            val submitted =
                assertNotNull(
                    restartedRepository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = acceptedRequest.idempotencyKey,
                        tabId = tabId,
                        comment = null,
                        items = listOf(OrderBatchItemInput(itemId = hookahItemId, qty = 2)),
                        giftDecisionCommand =
                            GiftDecisionCommand(
                                action = PromotionGiftDecisionAction.ACCEPT_FIXED,
                                decisionScopeToken = assertNotNull(restoredDecision.decisionScopeToken),
                            ),
                        expectedPreviewFingerprint = acceptedPreview.pricingFingerprint,
                    ),
                )
            val replay = submit()
            assertFalse(submitted.idempotencyReplay)
            assertTrue(submitted.recalculated)
            assertEquals(submitted.batchId, replay.batchId)
            val submittedPricing = assertNotNull(submitted.pricing)
            val persistedGift = submittedPricing.items.single { it.isPromotionReward }
            assertEquals(450L, persistedGift.priceMinor)
            assertEquals(450L, persistedGift.discountMinor)
            assertEquals(0L, persistedGift.linePayableMinor)
            assertEquals(PromotionGiftOfferStatus.GIFT_SELECTED, submittedPricing.giftOffer.status)
            assertEquals(2, countBatchItems(jdbcUrl, submitted.batchId))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
            assertEquals(1, countRows(jdbcUrl, "order_promotion_reward_items"))
            assertEquals(2, countRows(jdbcUrl, "guest_batch_idempotency"))

            editGiftRuleAndMenuAfterApplication(
                jdbcUrl = jdbcUrl,
                promotionId = giftRule.promotionId,
                ruleId = giftRule.ruleId,
                rewardItemId = teaItemId,
            )
            val immutableReplay = submit()
            val replayedGift = immutableReplay.pricing.items.single { it.isPromotionReward }
            assertEquals("Чай", replayedGift.name)
            assertEquals(450L, replayedGift.priceMinor)
            assertEquals("Чай к кальяну", immutableReplay.pricing.giftOffer.promotionTitle)
            assertEquals(1, immutableReplay.pricing.giftOffer.ruleVersion)

            val staleAfterPauseResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            acceptedRequest.copy(idempotencyKey = "fixed-gift-after-pause"),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, staleAfterPauseResponse.status)
            val staleAfterPause =
                json.decodeFromString(
                    AddBatchRecalculationResponse.serializer(),
                    staleAfterPauseResponse.bodyAsText(),
                )
            assertFalse(staleAfterPause.submitted)
            assertTrue(staleAfterPause.operationClosed)
            assertEquals("NO_GIFT", staleAfterPause.pricing.giftOffer.status)
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(2, countBatchItems(jdbcUrl, submitted.batchId))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countRows(jdbcUrl, "order_promotion_reward_items"))
            assertEquals(3, countRows(jdbcUrl, "guest_batch_idempotency"))
        }

    @Test
    fun `bot and mini app share one selectable gift scope and fresh repository submit path`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-gift-cross-surface")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 48)
            seedTableToken(jdbcUrl, tableId, "gift-cross-surface-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId =
                seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян для паритета", priceMinor = 2_000L)
            val drinkCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, drinkCategoryId, "DRINK")
            val teaItemId = seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Чай", priceMinor = 300L)
            val juiceItemId = seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Сок", priceMinor = 500L)
            val tabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = teaItemId,
                    status = "ACTIVE",
                    rewardMode = "CHOICE_ITEMS",
                    rewardOptionMenuItemIds = listOf(teaItemId, juiceItemId),
                )
            val sessionConfig = SessionTokenConfig.from(config, appEnv)
            val dataSource = h2DataSource(jdbcUrl)

            fun repository() =
                OrdersRepository(
                    dataSource = dataSource,
                    promotionApplicationRepository = PromotionApplicationRepository(dataSource),
                    venuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource),
                    giftDecisionScopeTokenService =
                        GiftDecisionScopeTokenService(sessionConfig.jwtSecret),
                )

            val comment = "  У окна\n без льда "
            val normalizedComment = "У окна\n без льда"
            val repositoryItems =
                listOf(
                    OrderBatchItemInput(
                        itemId = hookahItemId,
                        qty = 1,
                        preferenceNote = "средняя крепость",
                    ),
                )
            val apiItems =
                listOf(
                    AddBatchItemDto(
                        itemId = hookahItemId,
                        qty = 1,
                        preferenceNote = "средняя крепость",
                    ),
                )
            val botPreview =
                assertNotNull(
                    repository().previewGuestOrderBatch(
                        venueId = venueId,
                        userId = TELEGRAM_USER_ID,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        tableSessionId = tableSessionId,
                        tabId = tabId,
                        comment = normalizedComment,
                    ),
                )
            val authToken = issueToken(config)
            val miniOfferResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "gift-cross-surface-token",
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                items = apiItems,
                                comment = comment,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, miniOfferResponse.status)
            val miniOffer =
                json.decodeFromString(
                    CartPreviewResponse.serializer(),
                    miniOfferResponse.bodyAsText(),
                ).preview

            assertEquals("GIFT_CHOICE_REQUIRED", miniOffer.giftOffer.status)
            assertEquals(botPreview.giftOffer.status.name, miniOffer.giftOffer.status)
            assertEquals(hookahItemId, botPreview.giftOffer.triggerMenuItemId)
            assertEquals(hookahItemId, miniOffer.giftOffer.triggerMenuItemId)
            assertEquals(
                listOf(teaItemId, juiceItemId),
                botPreview.giftOffer.selectableRewardItems.map { it.menuItemId },
            )
            assertEquals(
                botPreview.giftOffer.selectableRewardItems.map { it.menuItemId },
                miniOffer.giftOffer.selectableRewardItems.map { it.menuItemId },
            )
            assertEquals(botPreview.cartFingerprint, miniOffer.cartFingerprint)
            val miniScopeToken = assertNotNull(miniOffer.decisionScopeToken)
            val verifiedMiniScope =
                GiftDecisionScopeTokenService(sessionConfig.jwtSecret).verify(
                    token = miniScopeToken,
                    expectedScope =
                        GiftDecisionCartScope(
                            expectedVisitGeneration = 0,
                            userId = TELEGRAM_USER_ID,
                            venueId = venueId,
                            tableSessionId = tableSessionId,
                            tabId = tabId,
                            comment = normalizedComment,
                            items =
                                listOf(
                                    GiftDecisionCartItem(
                                        menuItemId = hookahItemId,
                                        quantity = 1,
                                        note = "средняя крепость",
                                    ),
                                ),
                        ),
                )
            assertEquals(giftRule.promotionId, verifiedMiniScope.promotionId)
            assertEquals(giftRule.ruleId, verifiedMiniScope.ruleId)
            assertEquals(1, verifiedMiniScope.ruleVersion)
            assertEquals(GiftDecisionOfferType.SELECTABLE_ITEM.name, verifiedMiniScope.offerType)
            val botCommand =
                assertNotNull(
                    TelegramGiftDecisionAdapter.toCommand(
                        offer = botPreview.giftOffer,
                        action = PromotionGiftDecisionAction.SELECT_ITEM,
                        selectedMenuItemId = teaItemId,
                        decisionScopeToken = botPreview.decisionScopeToken,
                    ),
                )
            val verifiedBotScope =
                GiftDecisionScopeTokenService(sessionConfig.jwtSecret).verify(
                    token = botCommand.decisionScopeToken,
                    expectedScope =
                        GiftDecisionCartScope(
                            expectedVisitGeneration = 0,
                            userId = TELEGRAM_USER_ID,
                            venueId = venueId,
                            tableSessionId = tableSessionId,
                            tabId = tabId,
                            comment = normalizedComment,
                            items =
                                listOf(
                                    GiftDecisionCartItem(
                                        menuItemId = hookahItemId,
                                        quantity = 1,
                                        note = "средняя крепость",
                                    ),
                                ),
                        ),
                )
            assertEquals(verifiedBotScope.cartFingerprint, verifiedMiniScope.cartFingerprint)
            assertEquals(verifiedBotScope.ruleId, verifiedMiniScope.ruleId)
            assertEquals(verifiedBotScope.ruleVersion, verifiedMiniScope.ruleVersion)

            val miniDecision =
                GiftDecisionDto(
                    action = "SELECT_ITEM",
                    selectedMenuItemId = teaItemId,
                    decisionScopeToken = miniScopeToken,
                )
            val serializedDecision = json.encodeToString(GiftDecisionDto.serializer(), miniDecision)
            val restoredDecision = json.decodeFromString(GiftDecisionDto.serializer(), serializedDecision)
            val command =
                MiniAppGiftDecisionAdapter.toCommand(
                    action = PromotionGiftDecisionAction.SELECT_ITEM,
                    selectedMenuItemId = restoredDecision.selectedMenuItemId,
                    decisionScopeToken = assertNotNull(restoredDecision.decisionScopeToken),
                )
            assertEquals(botCommand.action, command.action)
            assertEquals(botCommand.selectedMenuItemId, command.selectedMenuItemId)
            val botSelected =
                assertNotNull(
                    repository().previewGuestOrderBatch(
                        venueId = venueId,
                        userId = TELEGRAM_USER_ID,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        tableSessionId = tableSessionId,
                        tabId = tabId,
                        comment = normalizedComment,
                        giftDecisionCommand = botCommand,
                    ),
                )
            val miniSelectedResponse =
                client.post("/api/guest/order/preview") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
                    setBody(
                        json.encodeToString(
                            CartPreviewRequest.serializer(),
                            CartPreviewRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "gift-cross-surface-token",
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                items = apiItems,
                                comment = comment,
                                giftDecision = miniDecision,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, miniSelectedResponse.status)
            val miniSelected =
                json.decodeFromString(
                    CartPreviewResponse.serializer(),
                    miniSelectedResponse.bodyAsText(),
                ).preview
            assertEquals("GIFT_SELECTED", miniSelected.giftOffer.status)
            assertEquals(botSelected.giftOffer.status.name, miniSelected.giftOffer.status)
            assertEquals(teaItemId, botSelected.giftOffer.selectedRewardItem?.menuItemId)
            assertEquals(teaItemId, miniSelected.giftOffer.selectedRewardItem?.menuItemId)
            val botGiftLine = botSelected.items.single { it.isPromotionReward }
            val miniGiftLine = miniSelected.items.single { it.isPromotionReward }
            assertEquals(300L, botGiftLine.lineGrossMinor)
            assertEquals(botGiftLine.lineGrossMinor, miniGiftLine.lineGrossMinor)
            assertEquals(300L, botGiftLine.discountMinor)
            assertEquals(botGiftLine.discountMinor, miniGiftLine.discountMinor)
            assertEquals(0L, botGiftLine.linePayableMinor)
            assertEquals(botGiftLine.linePayableMinor, miniGiftLine.linePayableMinor)

            val submitted =
                assertNotNull(
                    repository().createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "gift-cross-surface-submit",
                        tabId = tabId,
                        comment = normalizedComment,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        giftDecisionCommand = command,
                        expectedPreviewFingerprint = botSelected.pricingFingerprint,
                    ),
                )
            val submittedGift = submitted.items.single { it.isPromotionReward }
            val submittedTrigger = submitted.items.single { !it.isPromotionReward }
            assertEquals(teaItemId, submittedGift.itemId)
            assertEquals(300L, submittedGift.priceMinor)
            assertEquals(300L, submittedGift.promoDiscountMinor)
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
            assertEquals(1, countRows(jdbcUrl, "order_promotion_reward_items"))
            val application = fetchPromotionApplicationSnapshot(jdbcUrl, submitted.batchId)
            assertEquals(giftRule.promotionId, application.promotionId)
            assertEquals(giftRule.ruleId, application.ruleId)
            assertEquals(300L, application.originalTotalMinor)
            assertEquals(0L, application.finalTotalMinor)
            val rewardLink = fetchPromotionRewardLinkSnapshot(jdbcUrl, submitted.batchId)
            assertTrue(rewardLink.rewardLinkId > 0)
            assertTrue(rewardLink.adjustmentId > 0)
            assertEquals(application.applicationId, rewardLink.applicationId)
            assertEquals(assertNotNull(submittedTrigger.lineId), rewardLink.triggerBatchItemId)
            assertEquals(assertNotNull(submittedGift.lineId), rewardLink.rewardBatchItemId)
            assertEquals(teaItemId, rewardLink.rewardMenuItemId)
            assertEquals(1, rewardLink.rewardQty)
            assertEquals(application.applicationId, rewardLink.adjustmentApplicationId)
            assertEquals(rewardLink.rewardBatchItemId, rewardLink.adjustedBatchItemId)

            val skipTableId = seedTable(jdbcUrl, venueId, 49)
            val skipSessionId = seedTableSession(jdbcUrl, venueId, skipTableId)
            val skipTabId = seedPersonalTab(jdbcUrl, venueId, skipSessionId, TELEGRAM_USER_ID)
            val skipOffer =
                assertNotNull(
                    repository().previewGuestOrderBatch(
                        venueId = venueId,
                        userId = TELEGRAM_USER_ID,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        tableSessionId = skipSessionId,
                        tabId = skipTabId,
                        comment = normalizedComment,
                    ),
                )
            val serializedSkip =
                json.encodeToString(
                    GiftDecisionDto.serializer(),
                    GiftDecisionDto(
                        action = "SKIP",
                        decisionScopeToken = assertNotNull(skipOffer.decisionScopeToken),
                    ),
                )
            val restoredSkip = json.decodeFromString(GiftDecisionDto.serializer(), serializedSkip)
            val skipped =
                assertNotNull(
                    repository().createGuestOrderBatch(
                        tableId = skipTableId,
                        venueId = venueId,
                        tableSessionId = skipSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "gift-cross-surface-skip",
                        tabId = skipTabId,
                        comment = normalizedComment,
                        items = repositoryItems,
                        venueZoneId = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE),
                        giftDecisionCommand =
                            GiftDecisionCommand(
                                action = PromotionGiftDecisionAction.SKIP,
                                decisionScopeToken = assertNotNull(restoredSkip.decisionScopeToken),
                            ),
                    ),
                )
            assertEquals(PromotionGiftOfferStatus.GIFT_SKIPPED, skipped.pricing?.giftOffer?.status)
            assertEquals(listOf(hookahItemId), skipped.items.map { it.itemId })
            assertTrue(skipped.promotionDiscounts.isEmpty())
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
            assertEquals(1, countRows(jdbcUrl, "order_promotion_reward_items"))
        }

    @Test
    fun `removed gift trigger returns authoritative no-gift preview and rolls back submit`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-stale-gift-trigger")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 42)
            seedTableToken(jdbcUrl, tableId, "stale-gift-trigger-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян", priceMinor = 2_000L)
            val drinkCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, drinkCategoryId, "DRINK")
            val lemonadeItemId =
                seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Лимонад", priceMinor = 500L)
            val teaItemId =
                seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Чай", priceMinor = 300L)
            val tabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = teaItemId,
                    status = "ACTIVE",
                )
            val token = issueToken(config)
            val requestItems = listOf(AddBatchItemDto(itemId = lemonadeItemId, qty = 1))
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "stale-gift-trigger-token",
                    tableSessionId = tableSessionId,
                    tabId = tabId,
                    idempotencyKey = "stale-gift-trigger",
                    items = requestItems,
                    giftDecision =
                        giftRule.acceptFixedDecision(
                            giftRule.issueFixedDecisionScope(
                                config = config,
                                venueId = venueId,
                                tableSessionId = tableSessionId,
                                tabId = tabId,
                                items = requestItems,
                            ),
                        ),
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val recalculation =
                json.decodeFromString(
                    AddBatchRecalculationResponse.serializer(),
                    response.bodyAsText(),
                )
            assertFalse(recalculation.submitted)
            assertTrue(recalculation.operationClosed)
            assertEquals("NO_GIFT", recalculation.pricing.giftOffer.status)
            assertTrue(recalculation.pricing.giftDecisionStale)
            assertEquals(
                "Корзина изменилась. Проверьте подарок ещё раз.",
                recalculation.pricing.giftDecisionMessage,
            )
            assertEquals(listOf(lemonadeItemId), recalculation.pricing.items.map { it.itemId })
            assertEquals(0, countRows(jdbcUrl, "orders"))
            assertEquals(0, countRows(jdbcUrl, "order_batches"))
            assertEquals(0, countRows(jdbcUrl, "order_batch_items"))
            assertEquals(0, countRows(jdbcUrl, "order_promotion_applications"))
            assertEquals(1, countRows(jdbcUrl, "guest_batch_idempotency"))
        }

    @Test
    fun `add-batch applies loyalty redemption to cheapest eligible hookah and is idempotent`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-loyalty-redemption")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 47)
            seedTableToken(jdbcUrl, tableId, "loyalty-redemption-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val regularHookahId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян обычный", priceMinor = 2_000)
            val lightHookahId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян лёгкий", priceMinor = 1_500)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val programId = seedActiveLoyaltyProgramWithReward(jdbcUrl, venueId, TELEGRAM_USER_ID, rewardsAvailable = 1)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "loyalty-redemption-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-loyalty-redemption",
                    items =
                        listOf(
                            AddBatchItemDto(itemId = regularHookahId, qty = 1),
                            AddBatchItemDto(itemId = lightHookahId, qty = 1),
                        ),
                    comment = null,
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val replay =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, response.status)
            assertEquals(HttpStatusCode.OK, replay.status)
            val summary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .single()
            assertEquals(
                listOf("Лояльность: бесплатный кальян" to 1_500L),
                summary.promotionDiscounts.map {
                    it.label to it.discountMinor
                },
            )
            assertEquals(1_500L, summary.items.single { it.itemId == lightHookahId }.promoDiscountMinor)
            assertEquals(0L, summary.items.single { it.itemId == regularHookahId }.promoDiscountMinor)
            assertEquals(1, countRows(jdbcUrl, "loyalty_redemptions"))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
            assertEquals(0, fetchLoyaltyRewardsAvailable(jdbcUrl, programId, TELEGRAM_USER_ID))
            assertEquals(1, fetchLoyaltyLedgerCount(jdbcUrl, programId))
        }

    @Test
    fun `add-batch does not redeem loyalty for non eligible reward target`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-loyalty-non-eligible")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 48)
            seedTableToken(jdbcUrl, tableId, "loyalty-non-eligible-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val regularHookahId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян обычный", priceMinor = 2_000)
            val premiumHookahId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Премиум кальян", priceMinor = 3_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            val programId =
                seedActiveLoyaltyProgramWithReward(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardsAvailable = 1,
                    rewardMenuItemIds = listOf(premiumHookahId),
                )

            val token = issueToken(config)
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "loyalty-non-eligible-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-loyalty-non-eligible",
                                items = listOf(AddBatchItemDto(itemId = regularHookahId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            assertEquals(0, countRows(jdbcUrl, "loyalty_redemptions"))
            assertEquals(0, countPromotionApplications(jdbcUrl))
            assertEquals(1, fetchLoyaltyRewardsAvailable(jdbcUrl, programId, TELEGRAM_USER_ID))
        }

    @Test
    fun `add-batch loyalty free hookah wins over percent discount on same item`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-loyalty-wins-percent")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 49)
            seedTableToken(jdbcUrl, tableId, "loyalty-wins-percent-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян обычный", priceMinor = 2_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedActiveLoyaltyProgramWithReward(jdbcUrl, venueId, TELEGRAM_USER_ID, rewardsAvailable = 1)
            seedHappyHoursRule(jdbcUrl, venueId, TELEGRAM_USER_ID, discountPercent = 20, status = "ACTIVE")

            val token = issueToken(config)
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "loyalty-wins-percent-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-loyalty-wins-percent",
                                items = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val summary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .single()
            assertEquals(
                listOf("Лояльность: бесплатный кальян" to 2_000L),
                summary.promotionDiscounts.map {
                    it.label to it.discountMinor
                },
            )
            assertEquals(2_000L, summary.items.single().promoDiscountMinor)
            val finalPayableMinor =
                summary.items.single().priceMinor!! * summary.items.single().qty -
                    summary.items.single().promoDiscountMinor
            assertEquals(
                0L,
                finalPayableMinor,
            )
            assertEquals(1, countRows(jdbcUrl, "loyalty_redemptions"))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `add-batch loyalty applies to cheapest hookah and percent applies to other hookah`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-loyalty-cheapest-percent-other")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 50)
            seedTableToken(jdbcUrl, tableId, "loyalty-cheapest-percent-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val regularHookahId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян обычный", priceMinor = 2_000)
            val lightHookahId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян лёгкий", priceMinor = 1_000)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedActiveLoyaltyProgramWithReward(jdbcUrl, venueId, TELEGRAM_USER_ID, rewardsAvailable = 1)
            seedHappyHoursRule(jdbcUrl, venueId, TELEGRAM_USER_ID, discountPercent = 20, status = "ACTIVE")

            val token = issueToken(config)
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "loyalty-cheapest-percent-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-loyalty-cheapest-percent",
                                items =
                                    listOf(
                                        AddBatchItemDto(itemId = regularHookahId, qty = 1),
                                        AddBatchItemDto(itemId = lightHookahId, qty = 1),
                                    ),
                                comment = null,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val submitted = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText())
            val regularPricing = submitted.pricing.items.single { it.itemId == regularHookahId }
            val loyaltyPricing = submitted.pricing.items.single { it.itemId == lightHookahId }
            assertEquals(400L, regularPricing.promotionAdjustment?.discountMinor)
            assertEquals("Счастливые часы", regularPricing.promotionAdjustment?.promotionTitle)
            assertEquals(400L, regularPricing.discountMinor)
            assertNull(loyaltyPricing.promotionAdjustment)
            assertEquals(1_000L, loyaltyPricing.discountMinor)
            val summary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .single()
            assertEquals(
                setOf("Лояльность: бесплатный кальян" to 1_000L, "Счастливые часы" to 400L),
                summary.promotionDiscounts.map { it.label to it.discountMinor }.toSet(),
            )
            assertEquals(1_000L, summary.items.single { it.itemId == lightHookahId }.promoDiscountMinor)
            assertEquals(400L, summary.items.single { it.itemId == regularHookahId }.promoDiscountMinor)
            assertEquals(2, countPromotionApplications(jdbcUrl))
            assertEquals(2, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `add-batch persists only one promotion per line and keeps gift-only flow`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-stackability")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 37)
            seedTableToken(jdbcUrl, tableId, "stackability-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategoryId, "HOOKAH")
            val hookahItemId = seedMenuItem(jdbcUrl, venueId, hookahCategoryId, "Кальян", priceMinor = 2_000)
            val drinkCategoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, drinkCategoryId, "DRINK")
            val juiceItemId = seedMenuItem(jdbcUrl, venueId, drinkCategoryId, "Сок", priceMinor = 500)
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedHappyHoursRule(jdbcUrl, venueId, TELEGRAM_USER_ID, discountPercent = 10, status = "ACTIVE")
            val giftRule =
                seedGiftWithItemRule(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    userId = TELEGRAM_USER_ID,
                    rewardMenuItemId = juiceItemId,
                    status = "ACTIVE",
                )

            val token = issueToken(config)
            val giftItems = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 1))
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "stackability-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-stackability-best",
                    items = giftItems,
                    comment = null,
                    giftDecision =
                        giftRule.acceptFixedDecision(
                            giftRule.issueFixedDecisionScope(
                                config = config,
                                venueId = venueId,
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                items = giftItems,
                            ),
                        ),
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val firstSummary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .single()
            assertEquals(listOf(hookahItemId, juiceItemId), firstSummary.items.map { it.itemId })
            assertEquals(
                listOf("Сок в подарок" to 500L),
                firstSummary.promotionDiscounts.map { it.label to it.discountMinor },
            )
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))

            val giftOnlyStackableTableId = seedTable(jdbcUrl, venueId, 39)
            seedTableToken(jdbcUrl, giftOnlyStackableTableId, "stackability-token-gift-only")
            val giftOnlyStackableSessionId = seedTableSession(jdbcUrl, venueId, giftOnlyStackableTableId)
            val giftOnlyStackableTabId = seedPersonalTab(jdbcUrl, venueId, giftOnlyStackableSessionId, TELEGRAM_USER_ID)
            setGiftRulesStackableOnly(jdbcUrl)
            val giftOnlyStackableRequest =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "stackability-token-gift-only",
                    tableSessionId = giftOnlyStackableSessionId,
                    tabId = giftOnlyStackableTabId,
                    idempotencyKey = "idem-stackability-gift-only",
                    items = giftItems,
                    comment = null,
                    giftDecision =
                        giftRule.acceptFixedDecision(
                            giftRule.issueFixedDecisionScope(
                                config = config,
                                venueId = venueId,
                                tableSessionId = giftOnlyStackableSessionId,
                                tabId = giftOnlyStackableTabId,
                                items = giftItems,
                            ),
                        ),
                )
            val giftOnlyStackableResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), giftOnlyStackableRequest))
                }

            assertEquals(HttpStatusCode.OK, giftOnlyStackableResponse.status)
            val giftOnlyStackableSummary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .maxBy { it.orderId }
            assertEquals(
                listOf("Сок в подарок" to 500L),
                giftOnlyStackableSummary.promotionDiscounts.map {
                    it.label to it.discountMinor
                },
            )

            val stackableTableId = seedTable(jdbcUrl, venueId, 38)
            seedTableToken(jdbcUrl, stackableTableId, "stackability-token-2")
            val stackableSessionId = seedTableSession(jdbcUrl, venueId, stackableTableId)
            val stackableTabId = seedPersonalTab(jdbcUrl, venueId, stackableSessionId, TELEGRAM_USER_ID)
            setAllPromotionRulesStackable(jdbcUrl)
            val stackableRequest =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "stackability-token-2",
                    tableSessionId = stackableSessionId,
                    tabId = stackableTabId,
                    idempotencyKey = "idem-stackability-both",
                    items = giftItems,
                    comment = null,
                    giftDecision =
                        giftRule.acceptFixedDecision(
                            giftRule.issueFixedDecisionScope(
                                config = config,
                                venueId = venueId,
                                tableSessionId = stackableSessionId,
                                tabId = stackableTabId,
                                items = giftItems,
                            ),
                        ),
                )
            val stackableResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), stackableRequest))
                }

            assertEquals(HttpStatusCode.OK, stackableResponse.status)
            val secondSummary =
                OrdersRepository(h2DataSource(jdbcUrl))
                    .listActiveOrderSummariesForUser(userId = TELEGRAM_USER_ID, limit = 5)
                    .maxBy { it.orderId }
            assertEquals(
                listOf("Сок в подарок" to 500L),
                secondSummary.promotionDiscounts.map { it.label to it.discountMinor },
            )
        }

    @Test
    fun `add-batch does not persist promo ledger when rule is paused`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-paused")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 18)
            seedTableToken(jdbcUrl, tableId, "promo-paused-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, categoryId, "HOOKAH")
            val hookahItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Paused promo hookah")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedHappyHoursRule(jdbcUrl, venueId, TELEGRAM_USER_ID, discountPercent = 20, status = "PAUSED")

            val token = issueToken(config)
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-paused-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-promo-paused",
                                items = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            assertEquals(0, countPromotionApplications(jdbcUrl))
            assertEquals(0, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `add-batch does not persist promo ledger when parent promotion is archived`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-promo-parent-archived")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 19)
            seedTableToken(jdbcUrl, tableId, "promo-parent-archived-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, categoryId, "HOOKAH")
            val hookahItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Archived promo hookah")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedHappyHoursRule(
                jdbcUrl,
                venueId,
                TELEGRAM_USER_ID,
                discountPercent = 20,
                status = "ACTIVE",
                promotionStatus = "ARCHIVED",
            )

            val token = issueToken(config)
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "promo-parent-archived-token",
                                tableSessionId = tableSessionId,
                                tabId = personalTabId,
                                idempotencyKey = "idem-promo-parent-archived",
                                items = listOf(AddBatchItemDto(itemId = hookahItemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, response.status)
            assertEquals(0, countPromotionApplications(jdbcUrl))
            assertEquals(0, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `add-batch accepts missing comment`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-missing-comment")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 5)
            seedTableToken(jdbcUrl, tableId, "missing-comment-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Matcha")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val requestBody =
                """
                {
                  "expectedVisitGeneration": "0",
                  "tableToken": "missing-comment-token",
                  "tableSessionId": $tableSessionId,
                  "tabId": $personalTabId,
                  "idempotencyKey": "idem-missing-comment-token-1",
                  "items": [
                    {
                      "itemId": $itemId,
                      "qty": 1
                    }
                  ]
                }
                """.trimIndent()
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(requestBody)
                }

            assertEquals(HttpStatusCode.OK, response.status)
        }

    @Test
    fun `add-batch for paused venue returns not found`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-paused")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PAUSED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 9)
            seedTableToken(jdbcUrl, tableId, "paused-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Herbal Tea")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "paused-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-paused-token-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = null,
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.NotFound, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.NOT_FOUND)
        }

    @Test
    fun `add-batch on чужой tab returns forbidden`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-foreign-tab")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 12)
            seedTableToken(jdbcUrl, tableId, "foreign-tab-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Soda")
            val foreignTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, userId = 99999)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "foreign-tab-token",
                    tableSessionId = tableSessionId,
                    tabId = foreignTabId,
                    idempotencyKey = "idem-foreign-tab-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = null,
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `active explicit personal tab does not expose another guest tab`() =
        testApplication {
            val guestA = 50505L
            val guestB = 60606L
            val jdbcUrl = buildJdbcUrl("guest-order-active-foreign-personal")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 16)
            seedTableToken(jdbcUrl, tableId, "active-foreign-personal-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val guestBTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, guestB)

            val response =
                client.get(
                    "/api/guest/order/active?tableToken=active-foreign-personal-token" +
                        "&tableSessionId=$tableSessionId&tabId=$guestBTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer ${issueToken(config, guestA)}") }
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `active explicit shared tab requires membership and returns shared batches for member`() =
        testApplication {
            val guestA = 70707L
            val guestB = 80808L
            val jdbcUrl = buildJdbcUrl("guest-order-active-shared-member")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 17)
            seedTableToken(jdbcUrl, tableId, "active-shared-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val sharedItemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Shared active item")
            val sharedTabId = seedSharedTab(jdbcUrl, venueId, tableSessionId, guestB)
            val guestBToken = issueToken(config, guestB)

            val addResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestBToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = "active-shared-token",
                                tableSessionId = tableSessionId,
                                tabId = sharedTabId,
                                idempotencyKey = "active-shared-owner",
                                items = listOf(AddBatchItemDto(itemId = sharedItemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, addResponse.status)

            val guestAToken = issueToken(config, guestA)
            val beforeJoinResponse =
                client.get(
                    "/api/guest/order/active?tableToken=active-shared-token" +
                        "&tableSessionId=$tableSessionId&tabId=$sharedTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, beforeJoinResponse.status)
            assertApiErrorEnvelope(beforeJoinResponse, ApiErrorCodes.FORBIDDEN)

            addTabMember(jdbcUrl, sharedTabId, guestA, role = "MEMBER")

            val afterJoinResponse =
                client.get(
                    "/api/guest/order/active?tableToken=active-shared-token" +
                        "&tableSessionId=$tableSessionId&tabId=$sharedTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.OK, afterJoinResponse.status)
            val payload = json.decodeFromString(ActiveOrderResponse.serializer(), afterJoinResponse.bodyAsText())
            val order = payload.order
            assertNotNull(order)
            assertEquals(1, order.displayNumber)
            assertNotNull(order.displayDate)
            assertEquals(tableSessionId, order.tableSessionId)
            assertEquals(sharedTabId, order.tabId)
            assertEquals(1, order.batches.size)
            assertEquals(sharedItemId, order.batches.single().items.single().itemId)
        }

    @Test
    fun `invalid session and tab scopes reject active reads and appends without writes`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-invalid-scopes")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 19)
            val foreignTableId = seedTable(jdbcUrl, venueId, 20)
            val tableToken = "invalid-scopes-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val itemId = seedMenuItem(jdbcUrl, venueId, seedMenuCategory(jdbcUrl, venueId), "Scoped item")
            val token = issueToken(config)

            listOf("expired", "ended", "foreign-session", "wrong-session-tab", "closed-tab").forEach { case ->
                val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
                val tabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
                val request =
                    AddBatchRequest(
                        expectedVisitGeneration = "0",
                        tableToken = tableToken,
                        tableSessionId = tableSessionId,
                        tabId = tabId,
                        idempotencyKey = "scope-$case",
                        items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                        comment = null,
                    )
                val initial =
                    client.post("/api/guest/order/add-batch") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                    }
                assertEquals(HttpStatusCode.OK, initial.status, case)
                var requestedSessionId = tableSessionId
                var requestedTabId = tabId
                when (case) {
                    "expired", "ended", "closed-tab" ->
                        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                            val sql =
                                when (case) {
                                    "expired" ->
                                        "UPDATE table_sessions " +
                                            "SET expires_at = TIMESTAMP '2000-01-01 00:00:00' WHERE id = ?"
                                    "ended" ->
                                        "UPDATE table_sessions " +
                                            "SET status = 'ENDED', ended_at = CURRENT_TIMESTAMP WHERE id = ?"
                                    else -> "UPDATE tab SET status = 'CLOSED' WHERE id = ?"
                                }
                            connection.prepareStatement(sql).use { statement ->
                                statement.setLong(1, if (case == "closed-tab") tabId else tableSessionId)
                                assertEquals(1, statement.executeUpdate())
                            }
                        }
                    "foreign-session" -> {
                        requestedSessionId = seedTableSession(jdbcUrl, venueId, foreignTableId)
                        requestedTabId = seedPersonalTab(jdbcUrl, venueId, requestedSessionId, TELEGRAM_USER_ID)
                    }
                    "wrong-session-tab" -> {
                        val otherSessionId = seedTableSession(jdbcUrl, venueId, tableId)
                        requestedTabId = seedPersonalTab(jdbcUrl, venueId, otherSessionId, TELEGRAM_USER_ID)
                    }
                }
                val expected =
                    if (case in setOf("wrong-session-tab", "closed-tab")) {
                        HttpStatusCode.Forbidden
                    } else {
                        HttpStatusCode.NotFound
                    }
                val before = persistenceSnapshot(jdbcUrl)
                val read =
                    client.get(
                        "/api/guest/order/active?tableToken=$tableToken" +
                            "&tableSessionId=$requestedSessionId&tabId=$requestedTabId",
                    ) {
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    }
                assertEquals(expected, read.status, case)
                listOf(request.idempotencyKey, "new-$case").forEach { key ->
                    val append =
                        client.post("/api/guest/order/add-batch") {
                            contentType(ContentType.Application.Json)
                            headers { append(HttpHeaders.Authorization, "Bearer $token") }
                            setBody(
                                json.encodeToString(
                                    AddBatchRequest.serializer(),
                                    request.copy(
                                        tableSessionId = requestedSessionId,
                                        tabId = requestedTabId,
                                        idempotencyKey = key,
                                    ),
                                ),
                            )
                        }
                    assertEquals(expected, append.status, "$case / $key")
                }
                val bill =
                    client.post("/api/guest/order/bill-request") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(
                            json.encodeToString(
                                GuestBillRequestRequest.serializer(),
                                GuestBillRequestRequest(
                                    tableToken,
                                    requestedSessionId,
                                    requestedTabId,
                                    "CASH",
                                    "0",
                                    1L,
                                ),
                            ),
                        )
                    }
                assertEquals(expected, bill.status, case)
                assertEquals(before, persistenceSnapshot(jdbcUrl), case)
            }
        }

    @Test
    fun `exited shared tab member cannot read later batches or charges until explicit reentry`() =
        testApplication {
            val guestA = 71717L
            val guestB = 81818L
            val jdbcUrl = buildJdbcUrl("guest-order-exited-shared-member")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            DriverManager.getConnection(jdbcUrl, "sa", "").use(::ensureTelegramChatContextTable)
            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 17)
            val tableToken = "exited-shared-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Later shared item")
            val sharedTabId = seedSharedTab(jdbcUrl, venueId, tableSessionId, guestB)
            addTabMember(jdbcUrl, sharedTabId, guestA, role = "MEMBER")
            val guestAToken = issueToken(config, guestA)
            val guestBToken = issueToken(config, guestB)
            val exit =
                client.post("/api/guest/table/session/end") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                    setBody(
                        """{"expectedVisitGeneration":"0","tableToken":"$tableToken",
                            "tableSessionId":$tableSessionId}""",
                    )
                }
            assertEquals(HttpStatusCode.OK, exit.status)
            assertEquals("true", json.parseToJsonElement(exit.bodyAsText()).jsonObject.getValue("ended").toString())

            val submitted =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestBToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = tableToken,
                                tableSessionId = tableSessionId,
                                tabId = sharedTabId,
                                idempotencyKey = "after-member-exit",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, submitted.status)
            val batch = json.decodeFromString(AddBatchResponse.serializer(), submitted.bodyAsText())
            seedOrderServiceCharge(jdbcUrl, venueId, tableSessionId, batch.orderId, sharedTabId, "Later charge", 700)
            val activePath =
                "/api/guest/order/active?tableToken=$tableToken&tableSessionId=$tableSessionId&tabId=$sharedTabId"
            val beforeDenied = persistenceSnapshot(jdbcUrl)

            suspend fun extensionOptions() =
                client.get(
                    "/api/guest/table/extension-options?tableToken=$tableToken" +
                        "&tableSessionId=$tableSessionId&tabId=$sharedTabId",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }

            assertEquals(HttpStatusCode.Forbidden, extensionOptions().status)
            val denied =
                client.get(activePath) {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.NotFound, denied.status)
            assertApiErrorEnvelope(denied, ApiErrorCodes.NOT_FOUND)
            val legacyDenied =
                client.get("/api/guest/order/active?tableToken=$tableToken") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.NotFound, legacyDenied.status)
            val billDenied =
                client.post("/api/guest/order/bill-request") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                    setBody(
                        json.encodeToString(
                            GuestBillRequestRequest.serializer(),
                            GuestBillRequestRequest(
                                expectedVisitGeneration = "0",
                                expectedOrderId = batch.orderId,
                                tableToken = tableToken,
                                tableSessionId = tableSessionId,
                                tabId = sharedTabId,
                                paymentMethod = "CASH",
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.NotFound, billDenied.status)
            val appendDenied =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            AddBatchRequest(
                                expectedVisitGeneration = "0",
                                tableToken = tableToken,
                                tableSessionId = tableSessionId,
                                tabId = sharedTabId,
                                idempotencyKey = "exited-append",
                                items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                                comment = null,
                            ),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.NotFound, appendDenied.status)
            assertEquals(beforeDenied, persistenceSnapshot(jdbcUrl))
            val ownerRead =
                client.get(activePath) {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestBToken") }
                }
            assertEquals(HttpStatusCode.OK, ownerRead.status)
            val reentry =
                client.get("/api/guest/table/resolve?tableToken=$tableToken&resolveMode=create") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.OK, reentry.status)
            val challenge = json.parseToJsonElement(reentry.bodyAsText()).jsonObject
            assertEquals("TABLE_SESSION_EXITED", challenge.getValue("tableSessionInactiveReason").jsonPrimitive.content)
            val event = challenge.getValue("exitEventId").jsonPrimitive.content
            val confirmed =
                client.post("/api/guest/table/session/rejoin") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                    setBody("""{"tableToken":"$tableToken","tableSessionId":$tableSessionId,"exitEventId":"$event"}""")
                }
            assertEquals(HttpStatusCode.OK, confirmed.status)
            val tabs =
                client.get("/api/guest/tabs?table_session_id=$tableSessionId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.OK, tabs.status)
            val activeTabs = json.decodeFromString<GuestTabsResponse>(tabs.bodyAsText()).tabs
            assertEquals(2, activeTabs.size)
            assertEquals(sharedTabId, activeTabs.single { it.type == "SHARED" }.id)
            val personalTab = activeTabs.single { it.type == "PERSONAL" }
            assertEquals(guestA, personalTab.ownerUserId)
            assertEquals("ACTIVE", personalTab.status)
            val afterReentry =
                client.get(activePath) {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestAToken") }
                }
            assertEquals(HttpStatusCode.OK, afterReentry.status)
            assertEquals(HttpStatusCode.OK, extensionOptions().status)
            val order = json.decodeFromString(ActiveOrderResponse.serializer(), afterReentry.bodyAsText()).order
            assertEquals(itemId, assertNotNull(order).batches.single().items.single().itemId)
            assertEquals(listOf("Later charge"), order.serviceCharges.map { it.label })
            assertEquals(800L, order.finalPayableTotalMinor)
        }

    @Test
    fun `tab bills and user summaries isolate every monetary component`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-all-money-isolation")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 21)
            val tableToken = "all-money-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val sessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val hookahCategory = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, hookahCategory, "HOOKAH")
            val otherCategory = seedMenuCategory(jdbcUrl, venueId)
            val users = listOf(91919L, 92929L)
            val tabs = users.map { seedPersonalTab(jdbcUrl, venueId, sessionId, it) }
            val rewardItem = seedMenuItem(jdbcUrl, venueId, hookahCategory, "B loyalty reward", 100)
            seedActiveLoyaltyProgramWithReward(jdbcUrl, venueId, users[1], 1, listOf(rewardItem))
            seedHappyHoursRule(jdbcUrl, venueId, users[0], discountPercent = 20, status = "ACTIVE")
            val requests =
                users.mapIndexed { index, user ->
                    val promoItem = seedMenuItem(jdbcUrl, venueId, hookahCategory, "Promo $user", 1000)
                    val option = seedMenuOption(jdbcUrl, venueId, promoItem, "Option $user", 100)
                    val manualItem = seedMenuItem(jdbcUrl, venueId, otherCategory, "Manual $user", 600)
                    val excludedItem = seedMenuItem(jdbcUrl, venueId, hookahCategory, "Excluded $user", 400)
                    val canceledItem = seedMenuItem(jdbcUrl, venueId, hookahCategory, "Canceled $user", 500)
                    AddBatchRequest(
                        tableToken,
                        sessionId,
                        tabs[index],
                        "money-$user",
                        buildList {
                            add(AddBatchItemDto(itemId = promoItem, qty = index + 2, selectedOptionId = option))
                            add(AddBatchItemDto(itemId = manualItem, qty = 1))
                            add(AddBatchItemDto(itemId = excludedItem, qty = 1))
                            add(AddBatchItemDto(itemId = canceledItem, qty = 1))
                            if (index == 1) add(AddBatchItemDto(itemId = rewardItem, qty = 1))
                        },
                        comment = "Comment $user",
                        expectedVisitGeneration = "0",
                    )
                }
            val batches =
                requests.mapIndexed { index, request ->
                    val token = issueToken(config, users[index])
                    val response =
                        client.post("/api/guest/order/add-batch") {
                            contentType(ContentType.Application.Json)
                            headers { append(HttpHeaders.Authorization, "Bearer $token") }
                            setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                        }
                    assertEquals(HttpStatusCode.OK, response.status)
                    val batch = json.decodeFromString(AddBatchResponse.serializer(), response.bodyAsText())
                    val lines = fetchBatchItemIdsByMenuItem(jdbcUrl, batch.batchId)
                    excludeBatchItem(jdbcUrl, lines.getValue(request.items[2].itemId))
                    cancelBatchItem(jdbcUrl, lines.getValue(request.items[3].itemId))
                    DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                        connection.prepareStatement(
                            "UPDATE order_batch_items SET discount_percent = ? WHERE id = ?",
                        ).use {
                            it.setInt(1, (index + 1) * 10)
                            it.setLong(2, lines.getValue(request.items[1].itemId))
                            assertEquals(1, it.executeUpdate())
                        }
                    }
                    seedOrderServiceCharge(
                        jdbcUrl,
                        venueId,
                        sessionId,
                        batch.orderId,
                        tabs[index],
                        "Charge ${users[index]}",
                        if (index == 0) 500 else 900,
                    )
                    batch
                }
            assertEquals(1, batches.map { it.orderId }.distinct().size)
            val repository = OrdersRepository(h2DataSource(jdbcUrl))
            users.forEachIndexed { index, user ->
                val token = issueToken(config, user)
                val response =
                    client.get(
                        "/api/guest/order/active?tableToken=$tableToken&tableSessionId=$sessionId&tabId=${tabs[index]}",
                    ) { headers { append(HttpHeaders.Authorization, "Bearer $token") } }
                assertEquals(HttpStatusCode.OK, response.status)
                val order =
                    assertNotNull(json.decodeFromString(ActiveOrderResponse.serializer(), response.bodyAsText()).order)
                val expectedItems = requests[index].items.filterIndexed { i, _ -> i !in 2..3 }.map { it.itemId }
                assertEquals(listOf(batches[index].batchId), order.batches.map { it.batchId })
                assertEquals(expectedItems, order.batches.single().items.map { it.itemId })
                assertEquals("Comment $user", order.batches.single().comment)
                assertEquals("Option $user", order.batches.single().items.first().selectedOption?.name)
                assertEquals(listOf("Charge $user"), order.serviceCharges.map { it.label })
                assertEquals(if (index == 0) 3300L else 4900L, order.grossTotalMinor)
                assertEquals(if (index == 0) 60L else 120L, order.manualDiscountTotalMinor)
                assertEquals(if (index == 0) 440L else 660L, order.promoDiscountTotalMinor)
                assertEquals(if (index == 0) 0L else 100L, order.loyaltyDiscountTotalMinor)
                assertEquals(if (index == 0) 2800L else 4020L, order.finalPayableTotalMinor)
                assertEquals("RUB", order.currency)
                val summary = repository.listActiveOrderSummariesForUser(user).single()
                assertEquals(expectedItems, summary.items.map { it.itemId })
                assertEquals(
                    order.discounts.map { it.label to it.discountMinor },
                    summary.promotionDiscounts.map { it.label to it.discountMinor },
                )
            }
            val wholeOrder = assertNotNull(repository.findActiveOrderDetails(sessionId))
            assertEquals(2, wholeOrder.batches.size)
            assertEquals(
                setOf("Charge ${users[0]}", "Charge ${users[1]}"),
                wholeOrder.serviceCharges.map { it.label }.toSet(),
            )
            assertEquals(1200L, wholeOrder.promotionDiscounts.sumOf { it.discountMinor })
        }

    @Test
    fun `user order summaries reject exit revoked membership and inactive sessions`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-summary-authority")
            val config = buildConfig(jdbcUrl, guestAddBatchMaxRequests = 10)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val guestA = 93939L
            val guestB = 94949L
            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 22)
            val tableToken = "summary-authority-token"
            seedTableToken(jdbcUrl, tableId, tableToken)
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val sessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val tabId = seedSharedTab(jdbcUrl, venueId, sessionId, guestB)
            addTabMember(jdbcUrl, tabId, guestA, "MEMBER")
            val itemId = seedMenuItem(jdbcUrl, venueId, seedMenuCategory(jdbcUrl, venueId), "Shared summary")
            val token = issueToken(config, guestA)
            val request =
                AddBatchRequest(
                    tableToken,
                    sessionId,
                    tabId,
                    "summary-author",
                    listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    expectedVisitGeneration = "0",
                )
            val submitted =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            assertEquals(HttpStatusCode.OK, submitted.status)
            val repository = OrdersRepository(h2DataSource(jdbcUrl))
            assertEquals(1, repository.listActiveOrderSummariesForUser(guestA).size)
            val mutations =
                listOf(
                    "INSERT INTO guest_table_session_exits (user_id, table_session_id) VALUES ($guestA, $sessionId)" to
                        "DELETE FROM guest_table_session_exits WHERE user_id = $guestA",
                    "DELETE FROM tab_member WHERE tab_id = $tabId AND user_id = $guestA" to
                        "INSERT INTO tab_member (tab_id, user_id, role) VALUES ($tabId, $guestA, 'MEMBER')",
                    "UPDATE tab SET status = 'CLOSED' WHERE id = $tabId" to
                        "UPDATE tab SET status = 'ACTIVE' WHERE id = $tabId",
                    "UPDATE table_sessions SET status = 'ENDED' WHERE id = $sessionId" to
                        "UPDATE table_sessions SET status = 'ACTIVE' WHERE id = $sessionId",
                    "UPDATE table_sessions SET expires_at = TIMESTAMP '2000-01-01 00:00:00' WHERE id = $sessionId" to
                        "UPDATE table_sessions SET expires_at = TIMESTAMP '2099-01-01 00:00:00' WHERE id = $sessionId",
                )
            mutations.forEach { (deny, restore) ->
                DriverManager.getConnection(jdbcUrl, "sa", "").use { it.createStatement().executeUpdate(deny) }
                val before = persistenceSnapshot(jdbcUrl)
                assertTrue(repository.listActiveOrderSummariesForUser(guestA).isEmpty(), deny)
                val expected =
                    if (deny.startsWith("DELETE FROM tab_member") || deny.startsWith("UPDATE tab SET")) {
                        HttpStatusCode.Forbidden
                    } else {
                        HttpStatusCode.NotFound
                    }
                val read =
                    client.get(
                        "/api/guest/order/active?tableToken=$tableToken&tableSessionId=$sessionId&tabId=$tabId",
                    ) { headers { append(HttpHeaders.Authorization, "Bearer $token") } }
                assertEquals(expected, read.status, deny)
                if (deny.startsWith("DELETE FROM tab_member")) {
                    val preview =
                        client.post("/api/guest/order/preview") {
                            contentType(ContentType.Application.Json)
                            headers { append(HttpHeaders.Authorization, "Bearer $token") }
                            setBody(
                                json.encodeToString(
                                    CartPreviewRequest.serializer(),
                                    CartPreviewRequest(
                                        tableToken = tableToken,
                                        tableSessionId = sessionId,
                                        tabId = tabId,
                                        items = request.items,
                                        expectedVisitGeneration = "0",
                                    ),
                                ),
                            )
                        }
                    assertEquals(HttpStatusCode.Forbidden, preview.status)
                    assertApiErrorEnvelope(preview, ApiErrorCodes.FORBIDDEN)
                }
                val bill =
                    client.post("/api/guest/order/bill-request") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(
                            json.encodeToString(
                                GuestBillRequestRequest.serializer(),
                                GuestBillRequestRequest(tableToken, sessionId, tabId, "CASH", "0", 1L),
                            ),
                        )
                    }
                assertEquals(expected, bill.status, deny)
                val replay =
                    client.post("/api/guest/order/add-batch") {
                        contentType(ContentType.Application.Json)
                        headers { append(HttpHeaders.Authorization, "Bearer $token") }
                        setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                    }
                if (expected == HttpStatusCode.Forbidden) {
                    assertEquals(HttpStatusCode.OK, replay.status, replay.bodyAsText())
                    val originalBatchId = json.parseToJsonElement(submitted.bodyAsText()).jsonObject["batchId"]
                    assertEquals(originalBatchId, json.parseToJsonElement(replay.bodyAsText()).jsonObject["batchId"])
                } else {
                    assertEquals(expected, replay.status, deny)
                }
                assertEquals(before, persistenceSnapshot(jdbcUrl))
                DriverManager.getConnection(jdbcUrl, "sa", "").use { it.createStatement().executeUpdate(restore) }
                assertEquals(1, repository.listActiveOrderSummariesForUser(guestA).size, restore)
            }
        }

    @Test
    fun `blocked subscription rejects add-batch`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-blocked")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 2)
            seedTableToken(jdbcUrl, tableId, "blocked-token")
            seedSubscription(jdbcUrl, venueId, "SUSPENDED_BY_PLATFORM")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Coffee")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "blocked-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-blocked-token-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = null,
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.Locked, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.SERVICE_SUSPENDED)
        }

    @Test
    fun `mark paid keeps add-batch blocked until platform owner resumes with current coverage`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-mark-paid")
            val ownerId = 5151L
            val config = buildConfig(jdbcUrl, platformOwnerId = ownerId)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 6)
            seedTableToken(jdbcUrl, tableId, "paid-token")
            val expiredTrial = Instant.now().minus(1, ChronoUnit.DAYS)
            seedSubscription(jdbcUrl, venueId, "SUSPENDED_BY_PLATFORM", trialEnd = expiredTrial)
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Cappuccino")
            val invoiceId = seedInvoice(jdbcUrl, venueId, status = "PAST_DUE")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val guestToken = issueToken(config, TELEGRAM_USER_ID)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "paid-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-paid-token-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = "test",
                )

            suspend fun addBatch() =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            suspend fun assertBlocked() {
                val response = addBatch()
                assertEquals(HttpStatusCode.Locked, response.status)
                assertApiErrorEnvelope(response, ApiErrorCodes.SERVICE_SUSPENDED)
            }

            val ownerToken = issueToken(config, ownerId)
            val billingPath = "/api/platform/venues/$venueId/billing"

            suspend fun overview(): OwnerBillingOverviewResponse {
                val response =
                    client.get(billingPath) {
                        headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.decodeFromString<OwnerBillingOverviewResponse>(response.bodyAsText())
            }

            val stamp = assertNotNull(overview().lifecycleUpdatedAt)

            suspend fun resume(token: String) =
                client.post("$billingPath/resume-subscription") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    contentType(ContentType.Application.Json)
                    setBody("""{"reason":"Current coverage verified","expectedUpdatedAt":"$stamp"}""")
                }

            assertBlocked()
            val noCoverage = resume(ownerToken)
            assertEquals(HttpStatusCode.Conflict, noCoverage.status)
            assertApiErrorEnvelope(noCoverage, "SUBSCRIPTION_RESUME_CONFLICT")
            assertBlocked()

            val markPaidResponse =
                client.post("/api/platform/invoices/$invoiceId/mark-paid") {
                    headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                    contentType(ContentType.Application.Json)
                    setBody(
                        json.encodeToString(
                            PlatformMarkInvoicePaidRequest.serializer(),
                            PlatformMarkInvoicePaidRequest(),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, markPaidResponse.status)

            val paid = overview()
            assertEquals("PAID", paid.invoices.single { it.id == invoiceId }.status)
            assertEquals("suspended_by_platform", paid.subscriptionStatus)
            assertEquals(1, countAuditActions(jdbcUrl, "BILLING_MARK_PAID"))
            assertEquals(HttpStatusCode.Forbidden, resume(guestToken).status)
            assertEquals(0, countAuditActions(jdbcUrl, "BILLING_SUBSCRIPTION_RESUMED"))
            assertBlocked()

            val resumed = resume(ownerToken)
            assertEquals(HttpStatusCode.OK, resumed.status)
            val restored = json.decodeFromString<OwnerBillingOverviewResponse>(resumed.bodyAsText())
            assertEquals("active", restored.subscriptionStatus)
            assertEquals(1, countAuditActions(jdbcUrl, "BILLING_SUBSCRIPTION_RESUMED"))

            val unblockedResponse = addBatch()
            assertEquals(HttpStatusCode.OK, unblockedResponse.status)
            val payload = json.decodeFromString(AddBatchResponse.serializer(), unblockedResponse.bodyAsText())
            assertNotNull(payload.orderId)
        }

    @Test
    fun `add-batch rate limit blocks spam`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-rate-limit")
            val config =
                buildConfig(
                    jdbcUrl = jdbcUrl,
                    guestAddBatchMaxRequests = 1,
                    guestAddBatchWindowSeconds = 60,
                )

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 3)
            seedTableToken(jdbcUrl, tableId, "rate-limit-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Espresso")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "rate-limit-token",
                    tableSessionId = tableSessionId,
                    tabId = personalTabId,
                    idempotencyKey = "idem-rate-limit-token-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = null,
                )

            val firstResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }
            val secondResponse =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(
                        json.encodeToString(
                            AddBatchRequest.serializer(),
                            request.copy(idempotencyKey = "idem-rate-limit-token-2"),
                        ),
                    )
                }

            assertEquals(HttpStatusCode.OK, firstResponse.status)
            assertEquals(HttpStatusCode.TooManyRequests, secondResponse.status)
            assertApiErrorEnvelope(secondResponse, ApiErrorCodes.RATE_LIMITED)
        }

    @Test
    fun `repository replays existing batch but rejects new write after order scope closes`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-transactional-scope")
            val config = buildConfig(jdbcUrl, disableSubscriptionBillingWorker = false)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 31)
            val tableSessionId = seedTableSession(jdbcUrl, venueId, tableId)
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            setMenuCategoryType(jdbcUrl, categoryId, "HOOKAH")
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Scope guard hookah")
            val personalTabId = seedPersonalTab(jdbcUrl, venueId, tableSessionId, TELEGRAM_USER_ID)
            seedHappyHoursRule(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                userId = TELEGRAM_USER_ID,
                discountPercent = 20,
                status = "ACTIVE",
            )
            val dataSource = h2DataSource(jdbcUrl)
            val repository =
                OrdersRepository(
                    dataSource = dataSource,
                    promotionApplicationRepository = PromotionApplicationRepository(dataSource),
                    venuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource),
                )
            val items = listOf(OrderBatchItemInput(itemId = itemId, qty = 1))

            val created =
                assertNotNull(
                    repository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "transactional-scope-created",
                        tabId = personalTabId,
                        comment = null,
                        items = items,
                    ),
                )
            assertFalse(created.idempotencyReplay)
            assertEquals(1, countPromotionApplications(jdbcUrl))

            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.prepareStatement(
                    """
                    UPDATE table_sessions
                    SET status = 'ENDED',
                        ended_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, tableSessionId)
                    assertEquals(1, statement.executeUpdate())
                }
                connection.prepareStatement(
                    """
                    UPDATE tab
                    SET status = 'CLOSED'
                    WHERE id = ?
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, personalTabId)
                    assertEquals(1, statement.executeUpdate())
                }
            }

            val replay =
                assertNotNull(
                    repository.createGuestOrderBatch(
                        tableId = tableId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        userId = TELEGRAM_USER_ID,
                        idempotencyKey = "transactional-scope-created",
                        tabId = personalTabId,
                        comment = null,
                        items = items,
                    ),
                )
            assertTrue(replay.idempotencyReplay)
            assertEquals(created.batchId, replay.batchId)

            val rejected =
                repository.createGuestOrderBatch(
                    tableId = tableId,
                    venueId = venueId,
                    tableSessionId = tableSessionId,
                    userId = TELEGRAM_USER_ID,
                    idempotencyKey = "transactional-scope-rejected",
                    tabId = personalTabId,
                    comment = null,
                    items = items,
                )
            assertNull(rejected)
            assertEquals(1, countRows(jdbcUrl, "orders"))
            assertEquals(1, countRows(jdbcUrl, "order_batches"))
            assertEquals(1, countRows(jdbcUrl, "guest_batch_idempotency"))
            assertEquals(1, countPromotionApplications(jdbcUrl))
            assertEquals(1, countPromotionAdjustments(jdbcUrl))
        }

    @Test
    fun `expired session rejects add-batch`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-order-expired-session")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenue(jdbcUrl, VenueStatus.PUBLISHED.dbValue)
            val tableId = seedTable(jdbcUrl, venueId, 7)
            seedTableToken(jdbcUrl, tableId, "expired-session-token")
            seedSubscription(jdbcUrl, venueId, "ACTIVE")
            val categoryId = seedMenuCategory(jdbcUrl, venueId)
            val itemId = seedMenuItem(jdbcUrl, venueId, categoryId, "Latte")
            val expiredSessionId =
                seedTableSession(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    tableId = tableId,
                    expiresAt = Instant.now().minus(1, ChronoUnit.MINUTES),
                )

            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "expired-session-token",
                    tableSessionId = expiredSessionId,
                    tabId = 1,
                    idempotencyKey = "idem-expired-session-1",
                    items = listOf(AddBatchItemDto(itemId = itemId, qty = 1)),
                    comment = null,
                )

            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.NotFound, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.NOT_FOUND)
        }

    @Test
    fun `invalid table token rejects add-batch without resolver`() =
        testApplication {
            var resolveCalls = 0
            val config = buildConfig(buildJdbcUrl("validated-actor"))
            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(
                        tableTokenResolver = {
                            resolveCalls += 1
                            fail("tableTokenResolver must not be called for invalid tokens")
                        },
                    ),
                )
            }

            startApplication()
            val token = issueToken(config)
            val request =
                AddBatchRequest(
                    expectedVisitGeneration = "0",
                    tableToken = "bad token",
                    tableSessionId = 1,
                    tabId = 1,
                    idempotencyKey = "idem-invalid-token-1",
                    items = listOf(AddBatchItemDto(itemId = 1, qty = 1)),
                    comment = null,
                )
            val response =
                client.post("/api/guest/order/add-batch") {
                    contentType(ContentType.Application.Json)
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                    setBody(json.encodeToString(AddBatchRequest.serializer(), request))
                }

            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.INVALID_INPUT)
            assertEquals(0, resolveCalls)
        }

    private fun buildJdbcUrl(prefix: String): String {
        val dbName = "$prefix-${UUID.randomUUID()}"
        return "jdbc:h2:mem:$dbName;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
    }

    private fun persistenceSnapshot(jdbcUrl: String): Map<String, List<String>> {
        return DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val existingTables =
                buildSet {
                    connection.metaData.getTables(null, null, null, arrayOf("TABLE")).use { resultSet ->
                        while (resultSet.next()) {
                            resultSet.getString("TABLE_NAME")?.lowercase()?.let(::add)
                        }
                    }
                }
            persistenceSnapshotTables
                .filter { it in existingTables }
                .associateWith { table ->
                    connection.prepareStatement("SELECT * FROM $table").use { statement ->
                        statement.executeQuery().use { resultSet ->
                            val metadata = resultSet.metaData
                            buildList {
                                while (resultSet.next()) {
                                    add(
                                        (1..metadata.columnCount)
                                            .map { columnIndex ->
                                                val column = metadata.getColumnLabel(columnIndex).lowercase()
                                                "$column=${canonicalJdbcValue(resultSet.getObject(columnIndex))}"
                                            }
                                            .sorted()
                                            .joinToString(separator = "|"),
                                    )
                                }
                            }.sorted()
                        }
                    }
                }
        }
    }

    private fun assertExpandedPlatformOrderSnapshot(
        snapshot: Map<String, List<String>>,
        ownerUserId: Long,
        tableToken: String,
    ) {
        assertEquals(persistenceSnapshotTables.toSet(), snapshot.keys)
        val tableSession = snapshot.getValue("table_sessions").single()
        assertTrue(tableSession.contains("last_activity_at="))
        assertTrue(tableSession.contains("expires_at="))
        assertTrue(snapshot.getValue("guest_table_session_exits").isEmpty())
        assertEquals(1, snapshot.getValue("tab").size)
        assertEquals(1, snapshot.getValue("tab_member").size)
        val context = snapshot.getValue("telegram_chat_context").single()
        assertTrue(context.contains("user_id=$ownerUserId"))
        assertTrue(context.contains("table_token=$tableToken"))
        val dialog = snapshot.getValue("telegram_dialog_state").single()
        assertTrue(dialog.contains("state=BOT_MENU_CART_WAIT_COMMENT"))
        assertEquals(1, snapshot.getValue("orders").size)
        assertEquals(1, snapshot.getValue("order_batches").size)
        assertEquals(1, snapshot.getValue("order_batch_items").size)
        assertEquals(1, snapshot.getValue("order_batch_item_options").size)
        assertEquals(1, snapshot.getValue("guest_batch_idempotency").size)
        assertEquals(1, snapshot.getValue("analytics_events").size)
        assertTrue(snapshot.getValue("telegram_outbox").isEmpty())
    }

    private fun canonicalJdbcValue(value: Any?): String =
        when (value) {
            null -> "<NULL>"
            is ByteArray -> java.util.Base64.getEncoder().encodeToString(value)
            is Timestamp -> value.toInstant().toString()
            is java.sql.Date -> value.toLocalDate().toString()
            is java.sql.Time -> value.toLocalTime().toString()
            is java.time.OffsetDateTime -> value.toInstant().toString()
            is java.time.ZonedDateTime -> value.toInstant().toString()
            is java.time.Instant -> value.toString()
            is java.sql.Clob -> value.getSubString(1, value.length().toInt())
            is java.sql.Blob ->
                java.util.Base64
                    .getEncoder()
                    .encodeToString(value.getBytes(1, value.length().toInt()))
            else -> value.toString()
        }

    private fun buildConfig(
        jdbcUrl: String,
        platformOwnerId: Long? = null,
        guestAddBatchMaxRequests: Int? = null,
        guestAddBatchWindowSeconds: Long? = null,
        disableSubscriptionBillingWorker: Boolean = true,
    ): MapApplicationConfig {
        val entries =
            mutableListOf(
                "app.env" to appEnv,
                "api.session.jwtSecret" to "test-secret",
                "db.jdbcUrl" to jdbcUrl,
                "db.user" to "sa",
                "db.password" to "",
            )
        if (disableSubscriptionBillingWorker) {
            entries.add("billing.subscription.intervalSeconds" to "0")
        }
        if (platformOwnerId != null) {
            entries.add("platform.ownerUserId" to platformOwnerId.toString())
        }
        if (guestAddBatchMaxRequests != null) {
            entries.add("guest.rateLimit.addBatch.maxRequests" to guestAddBatchMaxRequests.toString())
        }
        if (guestAddBatchWindowSeconds != null) {
            entries.add("guest.rateLimit.addBatch.windowSeconds" to guestAddBatchWindowSeconds.toString())
        }
        return MapApplicationConfig(*entries.toTypedArray())
    }

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long = TELEGRAM_USER_ID,
    ): String {
        val service = SessionTokenService(SessionTokenConfig.from(config, appEnv))
        seedH2TelegramActor(config, userId)
        return service.issueToken(userId).token
    }

    private fun seedVenue(
        jdbcUrl: String,
        status: String,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO venues (name, city, address, status)
                VALUES (?, ?, ?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setString(1, "Venue")
                statement.setString(2, "City")
                statement.setString(3, "Address")
                statement.setString(4, status)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert venue")
    }

    private fun linkStaffChat(
        jdbcUrl: String,
        venueId: Long,
        staffChatId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE venues
                SET staff_chat_id = ?
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, staffChatId)
                statement.setLong(2, venueId)
                statement.executeUpdate()
            }
        }
    }

    private fun seedTable(
        jdbcUrl: String,
        venueId: Long,
        tableNumber: Int,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO venue_tables (venue_id, table_number)
                VALUES (?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setInt(2, tableNumber)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert table")
    }

    private fun seedTableToken(
        jdbcUrl: String,
        tableId: Long,
        token: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO table_tokens (token, table_id, is_active)
                VALUES (?, ?, true)
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, token)
                statement.setLong(2, tableId)
                statement.executeUpdate()
            }
        }
    }

    private fun ensureTelegramChatContextTable(connection: java.sql.Connection) {
        connection.createStatement().use { statement ->
            statement.execute(
                """
                CREATE TABLE IF NOT EXISTS telegram_chat_context (
                    table_session_id BIGINT REFERENCES table_sessions(id) ON DELETE SET NULL,
                    chat_id BIGINT PRIMARY KEY,
                    user_id BIGINT NOT NULL,
                    venue_id BIGINT NULL,
                    table_id BIGINT NULL,
                    table_token VARCHAR(64) NULL,
                    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    CONSTRAINT fk_test_chat_context_user
                        FOREIGN KEY (user_id) REFERENCES users(telegram_user_id) ON DELETE CASCADE,
                    CONSTRAINT fk_test_chat_context_venue
                        FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE SET NULL,
                    CONSTRAINT fk_test_chat_context_table
                        FOREIGN KEY (table_id) REFERENCES venue_tables(id) ON DELETE SET NULL
                )
                """.trimIndent(),
            )
        }
    }

    private fun seedConfirmedPlatformGuestContext(
        tableSessionId: Long,
        jdbcUrl: String,
        chatId: Long,
        userId: Long,
        venueId: Long,
        tableId: Long,
        tableToken: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureTelegramChatContextTable(connection)
            connection.prepareStatement(
                """
                INSERT INTO telegram_chat_context (
                    chat_id,
                    user_id,
                    venue_id,
                    table_id,
                    table_token,
                    updated_at,
                    table_session_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, chatId)
                statement.setLong(2, userId)
                statement.setLong(3, venueId)
                statement.setLong(4, tableId)
                statement.setString(5, tableToken)
                statement.setTimestamp(6, Timestamp.from(Instant.now()))
                statement.setLong(7, tableSessionId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                """
                INSERT INTO telegram_dialog_state (chat_id, state, payload, updated_at)
                VALUES (?, 'BOT_MENU_CART_WAIT_COMMENT', ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, chatId)
                statement.setString(2, "{\"cart\":\"keep\"}")
                statement.setTimestamp(3, Timestamp.from(Instant.now()))
                statement.executeUpdate()
            }
        }
    }

    private fun seedTableSession(
        jdbcUrl: String,
        venueId: Long,
        tableId: Long,
        expiresAt: Instant = Instant.now().plus(1, ChronoUnit.HOURS),
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO table_sessions (venue_id, table_id, started_at, last_activity_at, expires_at, status)
                VALUES (?, ?, ?, ?, ?, 'ACTIVE')
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                val now = Instant.now()
                statement.setLong(1, venueId)
                statement.setLong(2, tableId)
                statement.setTimestamp(3, Timestamp.from(now))
                statement.setTimestamp(4, Timestamp.from(now))
                statement.setTimestamp(5, Timestamp.from(expiresAt))
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert table session")
    }

    private fun seedPersonalTab(
        jdbcUrl: String,
        venueId: Long,
        tableSessionId: Long,
        userId: Long,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureUser(connection, userId)
            connection.prepareStatement(
                """
                INSERT INTO tab (venue_id, table_session_id, type, owner_user_id, status)
                VALUES (?, ?, 'PERSONAL', ?, 'ACTIVE')
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, tableSessionId)
                statement.setLong(3, userId)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        val tabId = rs.getLong(1)
                        connection.prepareStatement(
                            """
                            INSERT INTO tab_member (tab_id, user_id, role)
                            VALUES (?, ?, 'OWNER')
                            """.trimIndent(),
                        ).use { membership ->
                            membership.setLong(1, tabId)
                            membership.setLong(2, userId)
                            membership.executeUpdate()
                        }
                        return tabId
                    }
                }
            }
        }
        error("Failed to insert personal tab")
    }

    private fun seedSharedTab(
        jdbcUrl: String,
        venueId: Long,
        tableSessionId: Long,
        ownerUserId: Long,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureUser(connection, ownerUserId)
            connection.prepareStatement(
                """
                INSERT INTO tab (venue_id, table_session_id, type, owner_user_id, status)
                VALUES (?, ?, 'SHARED', ?, 'ACTIVE')
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, tableSessionId)
                statement.setLong(3, ownerUserId)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        val tabId = rs.getLong(1)
                        addTabMember(connection, tabId, ownerUserId, role = "OWNER")
                        return tabId
                    }
                }
            }
        }
        error("Failed to insert shared tab")
    }

    private fun addTabMember(
        jdbcUrl: String,
        tabId: Long,
        userId: Long,
        role: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            addTabMember(connection, tabId, userId, role)
        }
    }

    private fun addTabMember(
        connection: java.sql.Connection,
        tabId: Long,
        userId: Long,
        role: String,
    ) {
        ensureUser(connection, userId)
        connection.prepareStatement(
            """
            INSERT INTO tab_member (tab_id, user_id, role)
            VALUES (?, ?, ?)
            """.trimIndent(),
        ).use { membership ->
            membership.setLong(1, tabId)
            membership.setLong(2, userId)
            membership.setString(3, role)
            membership.executeUpdate()
        }
    }

    private fun h2DataSource(jdbcUrl: String): JdbcDataSource =
        JdbcDataSource().apply {
            setURL(jdbcUrl)
            user = "sa"
            password = ""
        }

    private fun assertStaffChatOrderMessage(
        jdbcUrl: String,
        orderId: Long,
        chatId: Long,
        messageId: Long?,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT chat_id, message_id
                FROM telegram_staff_chat_order_messages
                WHERE order_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.executeQuery().use { rs ->
                    assertTrue(rs.next(), "Expected staff chat order message row for order $orderId")
                    assertEquals(chatId, rs.getLong("chat_id"))
                    val actualMessageId = rs.getLong("message_id").takeIf { !rs.wasNull() }
                    assertEquals(messageId, actualMessageId)
                    assertFalse(rs.next(), "Expected one staff chat order message row for order $orderId")
                }
            }
        }
    }

    private fun linkedStaffChatOutboxRows(
        jdbcUrl: String,
        orderId: Long,
    ): List<LinkedStaffChatOutboxRow> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT o.method, o.payload_json, live.order_id
                FROM telegram_outbox o
                JOIN telegram_staff_chat_order_outbox_links live ON live.outbox_id = o.id
                WHERE live.order_id = ?
                ORDER BY o.id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.executeQuery().use { rs ->
                    val rows = mutableListOf<LinkedStaffChatOutboxRow>()
                    while (rs.next()) {
                        rows +=
                            LinkedStaffChatOutboxRow(
                                method = rs.getString("method"),
                                payloadJson = rs.getString("payload_json"),
                                orderId = rs.getLong("order_id"),
                            )
                    }
                    rows
                }
            }
        }

    private fun ensureUser(
        connection: java.sql.Connection,
        userId: Long,
    ) {
        val exists =
            connection.prepareStatement(
                """
                SELECT 1 FROM users WHERE telegram_user_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.executeQuery().use { it.next() }
            }
        if (exists) {
            return
        }
        connection.prepareStatement(
            """
            INSERT INTO users (telegram_user_id, telegram_subject)
            VALUES (?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, userId)
            statement.executeUpdate()
        }
    }

    private fun countAnalyticsEvents(
        jdbcUrl: String,
        eventType: String,
        venueId: Long,
    ): Int {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "SELECT COUNT(*) FROM analytics_events WHERE event_type = ? AND venue_id = ?",
            ).use { statement ->
                statement.setString(1, eventType)
                statement.setLong(2, venueId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        return rs.getInt(1)
                    }
                }
            }
        }
        return 0
    }

    private fun seedSubscription(
        jdbcUrl: String,
        venueId: Long,
        status: String,
        trialEnd: Instant = Instant.now().plus(14, ChronoUnit.DAYS),
    ) {
        val now = Instant.now()
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO venue_subscriptions (venue_id, status, trial_end, paid_start, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setString(2, status.uppercase())
                statement.setTimestamp(3, Timestamp.from(trialEnd))
                statement.setTimestamp(4, Timestamp.from(now))
                statement.setTimestamp(5, Timestamp.from(now))
                statement.executeUpdate()
            }
        }
    }

    private fun seedInvoice(
        jdbcUrl: String,
        venueId: Long,
        status: String,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO billing_invoices (
                    venue_id,
                    period_start,
                    period_end,
                    due_at,
                    amount_minor,
                    currency,
                    description,
                    provider,
                    provider_invoice_id,
                    payment_url,
                    status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                val today = LocalDate.now(ZoneOffset.UTC)
                statement.setLong(1, venueId)
                statement.setDate(2, java.sql.Date.valueOf(today))
                statement.setDate(3, java.sql.Date.valueOf(today.plusDays(30)))
                statement.setTimestamp(4, Timestamp.from(Instant.now().plusSeconds(86_400)))
                statement.setInt(5, 12000)
                statement.setString(6, "RUB")
                statement.setString(7, "Subscription")
                statement.setString(8, "FAKE")
                statement.setString(9, "fake-invoice-$venueId")
                statement.setString(10, "fake://invoice/fake-invoice-$venueId")
                statement.setString(11, status)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert invoice")
    }

    private fun seedOrderServiceCharge(
        jdbcUrl: String,
        venueId: Long,
        tableSessionId: Long,
        orderId: Long,
        tabId: Long,
        label: String,
        amount: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO order_service_charges (
                    order_id, venue_id, table_session_id, tab_id, source, label,
                    qty, unit_price_minor, total_minor, currency
                )
                VALUES (?, ?, ?, ?, 'SHIFT_EXTENSION', ?, 1, ?, ?, 'RUB')
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.setLong(2, venueId)
                statement.setLong(3, tableSessionId)
                statement.setLong(4, tabId)
                statement.setString(5, label)
                statement.setLong(6, amount)
                statement.setLong(7, amount)
                assertEquals(1, statement.executeUpdate())
            }
        }
    }

    private fun seedMenuCategory(
        jdbcUrl: String,
        venueId: Long,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO menu_categories (venue_id, name, sort_order)
                VALUES (?, ?, 0)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setString(2, "Category")
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert category")
    }

    private fun seedMenuItem(
        jdbcUrl: String,
        venueId: Long,
        categoryId: Long,
        name: String,
        priceMinor: Long = 100,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO menu_items (venue_id, category_id, name, price_minor, currency, is_available)
                VALUES (?, ?, ?, ?, 'RUB', true)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, categoryId)
                statement.setString(3, name)
                statement.setLong(4, priceMinor)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert item")
    }

    private fun seedMenuOption(
        jdbcUrl: String,
        venueId: Long,
        itemId: Long,
        name: String,
        priceDeltaMinor: Long = 0,
        isAvailable: Boolean = true,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO menu_item_options (
                    venue_id,
                    item_id,
                    name,
                    price_delta_minor,
                    is_available,
                    sort_order
                )
                VALUES (?, ?, ?, ?, ?, 0)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, itemId)
                statement.setString(3, name)
                statement.setLong(4, priceDeltaMinor)
                statement.setBoolean(5, isAvailable)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert menu option")
    }

    private fun fetchSelectedOptionSnapshot(
        jdbcUrl: String,
        batchId: Long,
    ): SelectedOptionSnapshot? {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT obio.menu_item_option_id,
                       obio.option_name_snapshot,
                       obio.price_delta_minor_snapshot
                FROM order_batch_item_options obio
                JOIN order_batch_items obi ON obi.id = obio.order_batch_item_id
                WHERE obi.order_batch_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    if (!rs.next()) {
                        return null
                    }
                    val optionId =
                        rs.getLong("menu_item_option_id").let { value ->
                            if (rs.wasNull()) null else value
                        }
                    return SelectedOptionSnapshot(
                        optionId = optionId,
                        name = rs.getString("option_name_snapshot"),
                        priceDeltaMinor = rs.getLong("price_delta_minor_snapshot"),
                    )
                }
            }
        }
    }

    private fun fetchPreferenceNote(
        jdbcUrl: String,
        batchId: Long,
    ): String? {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT preference_note
                FROM order_batch_items
                WHERE order_batch_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    return if (rs.next()) rs.getString("preference_note") else null
                }
            }
        }
    }

    private fun fetchBatchItemIdsByMenuItem(
        jdbcUrl: String,
        batchId: Long,
    ): Map<Long, Long> {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT menu_item_id, id
                FROM order_batch_items
                WHERE order_batch_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    return buildMap {
                        while (rs.next()) {
                            put(rs.getLong("menu_item_id"), rs.getLong("id"))
                        }
                    }
                }
            }
        }
    }

    private fun excludeBatchItem(
        jdbcUrl: String,
        batchItemId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "UPDATE order_batch_items SET is_excluded = TRUE WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, batchItemId)
                statement.executeUpdate()
            }
        }
    }

    private fun cancelBatchItem(
        jdbcUrl: String,
        batchItemId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "UPDATE order_batch_items SET item_status = 'CANCELED' WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, batchItemId)
                statement.executeUpdate()
            }
        }
    }

    private fun setMenuCategoryType(
        jdbcUrl: String,
        categoryId: Long,
        categoryType: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE menu_categories
                SET category_type = ?
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, categoryType)
                statement.setLong(2, categoryId)
                statement.executeUpdate()
            }
        }
    }

    private fun seedHappyHoursRule(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        discountPercent: Int,
        status: String,
        promotionStatus: String = "ACTIVE",
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureUser(connection, userId)
            val promotionId =
                connection.prepareStatement(
                    """
                    INSERT INTO venue_promotions (
                        venue_id,
                        title,
                        description,
                        terms,
                        status,
                        created_by_user_id,
                        template_type
                    )
                    VALUES (?, 'Счастливые часы', 'Скидка на кальяны', NULL, ?, ?, 'HAPPY_HOURS_PERCENT')
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setString(2, promotionStatus)
                    statement.setLong(3, userId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO promotion_rules (
                    promotion_id,
                    venue_id,
                    rule_type,
                    target_type,
                    target_value,
                    discount_percent,
                    starts_time,
                    ends_time,
                    days_of_week,
                    status,
                    priority,
                    created_by_user_id
                )
                VALUES (?, ?, 'HAPPY_HOURS_PERCENT', 'CATEGORY_TYPE', 'HOOKAH', ?, NULL, NULL, NULL, ?, 100, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, promotionId)
                statement.setLong(2, venueId)
                statement.setInt(3, discountPercent)
                statement.setString(4, status)
                statement.setLong(5, userId)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) {
                        return rs.getLong(1)
                    }
                }
            }
        }
        error("Failed to insert promotion rule")
    }

    private fun seedHappyHoursItemRule(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        itemId: Long,
        title: String,
        discountPercent: Int,
    ): SeededPromotionRule {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureUser(connection, userId)
            val promotionId =
                connection.prepareStatement(
                    """
                    INSERT INTO venue_promotions (
                        venue_id,
                        title,
                        description,
                        terms,
                        status,
                        created_by_user_id,
                        template_type
                    )
                    VALUES (?, ?, 'Скидка на позицию', NULL, 'ACTIVE', ?, 'HAPPY_HOURS_PERCENT')
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setString(2, title)
                    statement.setLong(3, userId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion")
                    }
                }
            val ruleId =
                connection.prepareStatement(
                    """
                    INSERT INTO promotion_rules (
                        promotion_id,
                        venue_id,
                        rule_type,
                        target_type,
                        target_value,
                        discount_percent,
                        starts_time,
                        ends_time,
                        days_of_week,
                        status,
                        priority,
                        created_by_user_id,
                        executable_target_type
                    )
                    VALUES (
                        ?,
                        ?,
                        'HAPPY_HOURS_PERCENT',
                        'CATEGORY_TYPE',
                        'OTHER',
                        ?,
                        NULL,
                        NULL,
                        NULL,
                        'ACTIVE',
                        100,
                        ?,
                        'MENU_ITEM'
                    )
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, promotionId)
                    statement.setLong(2, venueId)
                    statement.setInt(3, discountPercent)
                    statement.setLong(4, userId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion rule")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO promotion_rule_targets (rule_id, target_type, semantic_type, menu_item_id)
                VALUES (?, 'MENU_ITEM', NULL, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, ruleId)
                statement.setLong(2, itemId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                """
                INSERT INTO promotion_rule_weekday_windows (rule_id, weekday, starts_minute, ends_minute)
                VALUES (?, ?, 0, 1440)
                """.trimIndent(),
            ).use { statement ->
                (1..7).forEach { weekday ->
                    statement.setLong(1, ruleId)
                    statement.setInt(2, weekday)
                    statement.addBatch()
                }
                statement.executeBatch()
            }
            return SeededPromotionRule(promotionId = promotionId, ruleId = ruleId)
        }
    }

    private fun updateMenuItemPrice(
        jdbcUrl: String,
        itemId: Long,
        priceMinor: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("UPDATE menu_items SET price_minor = ? WHERE id = ?").use { statement ->
                statement.setLong(1, priceMinor)
                statement.setLong(2, itemId)
                statement.executeUpdate()
            }
        }
    }

    private fun updateMenuOptionPrice(
        jdbcUrl: String,
        optionId: Long,
        priceDeltaMinor: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection
                .prepareStatement("UPDATE menu_item_options SET price_delta_minor = ? WHERE id = ?")
                .use { statement ->
                    statement.setLong(1, priceDeltaMinor)
                    statement.setLong(2, optionId)
                    assertEquals(1, statement.executeUpdate())
                }
        }
    }

    private fun replacePromotionWindows(
        jdbcUrl: String,
        ruleId: Long,
        weekday: Int,
        startsMinute: Int,
        endsMinute: Int,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "DELETE FROM promotion_rule_weekday_windows WHERE rule_id = ?",
            ).use { statement ->
                statement.setLong(1, ruleId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                """
                INSERT INTO promotion_rule_weekday_windows (rule_id, weekday, starts_minute, ends_minute)
                VALUES (?, ?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, ruleId)
                statement.setInt(2, weekday)
                statement.setInt(3, startsMinute)
                statement.setInt(4, endsMinute)
                statement.executeUpdate()
            }
        }
    }

    private fun setMenuItemAvailability(
        jdbcUrl: String,
        itemId: Long,
        isAvailable: Boolean,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("UPDATE menu_items SET is_available = ? WHERE id = ?").use { statement ->
                statement.setBoolean(1, isAvailable)
                statement.setLong(2, itemId)
                statement.executeUpdate()
            }
        }
    }

    private fun setMenuOptionAvailability(
        jdbcUrl: String,
        optionId: Long,
        isAvailable: Boolean,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("UPDATE menu_item_options SET is_available = ? WHERE id = ?").use { statement ->
                statement.setBoolean(1, isAvailable)
                statement.setLong(2, optionId)
                statement.executeUpdate()
            }
        }
    }

    private fun deleteRow(
        jdbcUrl: String,
        tableName: String,
        id: Long,
    ) {
        require(tableName == "menu_items" || tableName == "menu_item_options")
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("DELETE FROM $tableName WHERE id = ?").use { statement ->
                statement.setLong(1, id)
                assertEquals(1, statement.executeUpdate())
            }
        }
    }

    private fun clearGuestBatchRequestFingerprint(
        jdbcUrl: String,
        tableSessionId: Long,
        idempotencyKey: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE guest_batch_idempotency
                SET request_fingerprint = NULL
                WHERE table_session_id = ?
                  AND idempotency_key = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, tableSessionId)
                statement.setString(2, idempotencyKey)
                assertEquals(1, statement.executeUpdate())
            }
        }
    }

    private suspend fun assertCartMenuSelectionIssues(
        response: HttpResponse,
        expected: List<ExpectedCartMenuIssue>,
        operationClosed: Boolean = false,
    ) {
        assertEquals(HttpStatusCode.Conflict, response.status)
        val root = json.parseToJsonElement(response.bodyAsText()).jsonObject
        val error = assertNotNull(root["error"]?.jsonObject)
        assertEquals(ApiErrorCodes.CART_MENU_SELECTION_UNAVAILABLE, error["code"]?.jsonPrimitive?.content)
        val details = assertNotNull(error["details"]?.jsonObject)
        assertEquals(if (operationClosed) "true" else null, details["operationClosed"]?.jsonPrimitive?.content)
        val issues = assertNotNull(details["issues"]?.jsonArray)
        val actual =
            issues.map { issueElement ->
                val issue = issueElement.jsonObject
                ExpectedCartMenuIssue(
                    cartLineRef = assertNotNull(issue["cartLineRef"]?.jsonPrimitive?.content),
                    itemId = assertNotNull(issue["itemId"]?.jsonPrimitive?.longOrNull),
                    optionId = issue["optionId"]?.jsonPrimitive?.longOrNull,
                    selectionKind = assertNotNull(issue["selectionKind"]?.jsonPrimitive?.content),
                    reason = assertNotNull(issue["reason"]?.jsonPrimitive?.content),
                )
            }
        assertEquals(expected, actual)
    }

    private suspend fun assertNoCartMenuSelectionIssues(response: HttpResponse) {
        val root = json.parseToJsonElement(response.bodyAsText()).jsonObject
        val error = assertNotNull(root["error"]?.jsonObject)
        val details = error["details"]
        assertTrue(details == null || !details.toString().contains("\"issues\""))
    }

    private fun editPromotionRuleAndMenuAfterApplication(
        jdbcUrl: String,
        promotionId: Long,
        ruleId: Long,
        itemId: Long,
        optionId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection
                .prepareStatement("UPDATE venue_promotions SET title = 'Изменённая акция' WHERE id = ?")
                .use { statement ->
                    statement.setLong(1, promotionId)
                    statement.executeUpdate()
                }
            connection.prepareStatement(
                "UPDATE promotion_rules SET version = version + 1, discount_percent = 10 WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, ruleId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                """
                UPDATE menu_items
                SET name = 'Переименованный кальян',
                    price_minor = 9000
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, itemId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                "UPDATE menu_item_options SET name = 'Другая чаша', price_delta_minor = 1000 WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, optionId)
                statement.executeUpdate()
            }
        }
    }

    private fun editGiftRuleAndMenuAfterApplication(
        jdbcUrl: String,
        promotionId: Long,
        ruleId: Long,
        rewardItemId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "UPDATE venue_promotions SET title = 'Изменённый подарок', status = 'PAUSED' WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, promotionId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                "UPDATE promotion_rules SET version = version + 1, status = 'PAUSED' WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, ruleId)
                statement.executeUpdate()
            }
            connection.prepareStatement(
                "UPDATE menu_items SET name = 'Переименованный чай', price_minor = 900 WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, rewardItemId)
                statement.executeUpdate()
            }
        }
    }

    private fun fetchPromotionApplicationSnapshot(
        jdbcUrl: String,
        batchId: Long,
    ): PromotionApplicationSnapshot =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT
                    id,
                    promotion_id,
                    rule_id,
                    title_snapshot,
                    rule_type,
                    target_type,
                    target_value,
                    discount_percent,
                    discount_total_minor,
                    rule_version,
                    schedule_snapshot_json,
                    target_snapshot_json,
                    original_total_minor,
                    final_total_minor,
                    venue_timezone_snapshot,
                    applied_at,
                    dedupe_key
                FROM order_promotion_applications
                WHERE batch_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    assertTrue(rs.next(), "Expected promotion application for batch $batchId")
                    PromotionApplicationSnapshot(
                        applicationId = rs.getLong("id"),
                        promotionId = rs.getLong("promotion_id"),
                        ruleId = rs.getLong("rule_id"),
                        title = rs.getString("title_snapshot"),
                        ruleType = rs.getString("rule_type"),
                        targetType = rs.getString("target_type"),
                        targetValue = rs.getString("target_value"),
                        discountPercent = rs.getInt("discount_percent"),
                        discountTotalMinor = rs.getLong("discount_total_minor"),
                        ruleVersion = rs.getInt("rule_version"),
                        scheduleSnapshotJson = rs.getString("schedule_snapshot_json"),
                        targetSnapshotJson = rs.getString("target_snapshot_json"),
                        originalTotalMinor = rs.getLong("original_total_minor"),
                        finalTotalMinor = rs.getLong("final_total_minor"),
                        venueTimezone = rs.getString("venue_timezone_snapshot"),
                        appliedAt = rs.getTimestamp("applied_at").toInstant(),
                        dedupeKey = rs.getString("dedupe_key"),
                    )
                }
            }
        }

    private fun fetchPromotionRewardLinkSnapshot(
        jdbcUrl: String,
        batchId: Long,
    ): PromotionRewardLinkSnapshot =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT
                    reward_link.id AS reward_link_id,
                    reward_link.application_id,
                    reward_link.trigger_order_batch_item_id,
                    reward_link.reward_order_batch_item_id,
                    reward_link.reward_menu_item_id,
                    reward_link.reward_qty,
                    adjustment.id AS adjustment_id,
                    adjustment.application_id AS adjustment_application_id,
                    adjustment.order_batch_item_id AS adjusted_batch_item_id
                FROM order_promotion_reward_items reward_link
                JOIN order_promotion_applications application
                  ON application.id = reward_link.application_id
                JOIN order_batch_item_promotion_adjustments adjustment
                  ON adjustment.application_id = reward_link.application_id
                 AND adjustment.order_batch_item_id = reward_link.reward_order_batch_item_id
                WHERE application.batch_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    assertTrue(rs.next(), "Expected promotion reward link for batch $batchId")
                    val snapshot =
                        PromotionRewardLinkSnapshot(
                            rewardLinkId = rs.getLong("reward_link_id"),
                            applicationId = rs.getLong("application_id"),
                            triggerBatchItemId = rs.getLong("trigger_order_batch_item_id"),
                            rewardBatchItemId = rs.getLong("reward_order_batch_item_id"),
                            rewardMenuItemId = rs.getLong("reward_menu_item_id"),
                            rewardQty = rs.getInt("reward_qty"),
                            adjustmentId = rs.getLong("adjustment_id"),
                            adjustmentApplicationId = rs.getLong("adjustment_application_id"),
                            adjustedBatchItemId = rs.getLong("adjusted_batch_item_id"),
                        )
                    assertFalse(rs.next(), "Expected exactly one promotion reward link for batch $batchId")
                    snapshot
                }
            }
        }

    private fun seedGiftWithItemRule(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        rewardMenuItemId: Long,
        status: String,
        promotionStatus: String = "ACTIVE",
        rewardMode: String = "FIXED_ITEM",
        rewardOptionMenuItemIds: List<Long> = emptyList(),
    ): SeededGiftRule {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureUser(connection, userId)
            val promotionId =
                connection.prepareStatement(
                    """
                    INSERT INTO venue_promotions (
                        venue_id,
                        title,
                        description,
                        terms,
                        status,
                        created_by_user_id,
                        template_type
                    )
                    VALUES (?, 'Чай к кальяну', 'Подарок к позиции', NULL, ?, ?, 'GIFT_WITH_ITEM')
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setString(2, promotionStatus)
                    statement.setLong(3, userId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion")
                    }
                }
            val ruleId =
                connection.prepareStatement(
                    """
                    INSERT INTO promotion_rules (
                        promotion_id,
                        venue_id,
                        rule_type,
                        target_type,
                        target_value,
                        discount_percent,
                        starts_time,
                        ends_time,
                        days_of_week,
                        status,
                        priority,
                        created_by_user_id
                    )
                    VALUES (?, ?, 'GIFT_WITH_ITEM', 'CATEGORY_TYPE', 'HOOKAH', NULL, NULL, NULL, NULL, ?, 100, ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, promotionId)
                    statement.setLong(2, venueId)
                    statement.setString(3, status)
                    statement.setLong(4, userId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion rule")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO promotion_rule_targets (rule_id, target_type, semantic_type, menu_item_id)
                VALUES (?, 'CATEGORY_TYPE', 'HOOKAH', NULL)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, ruleId)
                statement.executeUpdate()
            }
            val rewardId =
                connection.prepareStatement(
                    """
                    INSERT INTO promotion_rule_rewards (
                        rule_id,
                        reward_menu_item_id,
                        reward_qty,
                        max_rewards_per_batch,
                        reward_mode
                    )
                    VALUES (?, ?, 1, 1, ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, ruleId)
                    statement.setLong(2, rewardMenuItemId)
                    statement.setString(3, rewardMode)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion reward")
                    }
                }
            rewardOptionMenuItemIds.forEach { optionMenuItemId ->
                connection.prepareStatement(
                    """
                    INSERT INTO promotion_rule_reward_options (reward_id, menu_item_id)
                    VALUES (?, ?)
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, rewardId)
                    statement.setLong(2, optionMenuItemId)
                    statement.executeUpdate()
                }
            }
            return SeededGiftRule(
                promotionId = promotionId,
                ruleId = ruleId,
            )
        }
    }

    private data class SeededGiftRule(
        val promotionId: Long,
        val ruleId: Long,
    ) {
        fun acceptFixedDecision(decisionScopeToken: String): GiftDecisionDto =
            GiftDecisionDto(
                action = "ACCEPT_FIXED",
                decisionScopeToken = decisionScopeToken,
            )
    }

    private fun SeededGiftRule.issueFixedDecisionScope(
        config: MapApplicationConfig,
        venueId: Long,
        tableSessionId: Long,
        tabId: Long,
        items: List<AddBatchItemDto>,
        comment: String? = null,
        userId: Long = TELEGRAM_USER_ID,
    ): String {
        val sessionConfig = SessionTokenConfig.from(config, appEnv)
        return GiftDecisionScopeTokenService(sessionConfig.jwtSecret)
            .issue(
                scope =
                    GiftDecisionCartScope(
                        expectedVisitGeneration = 0,
                        userId = userId,
                        venueId = venueId,
                        tableSessionId = tableSessionId,
                        tabId = tabId,
                        comment = comment,
                        items =
                            items.map { item ->
                                GiftDecisionCartItem(
                                    menuItemId = item.itemId,
                                    quantity = item.qty,
                                    selectedOptionIds = listOfNotNull(item.selectedOptionId),
                                    note = item.preferenceNote,
                                )
                            },
                    ),
                offer =
                    GiftDecisionOfferIdentity(
                        promotionId = promotionId,
                        ruleId = ruleId,
                        ruleVersion = 1,
                        offerType = GiftDecisionOfferType.FIXED_ITEM,
                    ),
            ).token
    }

    private fun setGiftRulesStackableOnly(jdbcUrl: String) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE promotion_rules
                SET stackable = CASE WHEN rule_type = 'GIFT_WITH_ITEM' THEN TRUE ELSE FALSE END
                """.trimIndent(),
            ).use { statement ->
                statement.executeUpdate()
            }
        }
    }

    private fun setAllPromotionRulesStackable(jdbcUrl: String) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE promotion_rules
                SET stackable = TRUE
                """.trimIndent(),
            ).use { statement ->
                statement.executeUpdate()
            }
        }
    }

    private fun seedActiveLoyaltyProgramWithReward(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        rewardsAvailable: Int,
        rewardMenuItemIds: List<Long> = emptyList(),
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            ensureUser(connection, userId)
            val programId =
                connection.prepareStatement(
                    """
                    INSERT INTO loyalty_programs (
                        venue_id,
                        program_type,
                        status,
                        nth_value,
                        max_redemptions_per_visit,
                        created_by_user_id
                    )
                    VALUES (?, 'NTH_HOOKAH_FREE', 'ACTIVE', 6, 1, ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, userId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert loyalty program")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO loyalty_program_earn_targets (program_id, target_type, semantic_type)
                VALUES (?, 'CATEGORY_TYPE', 'HOOKAH')
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, programId)
                statement.executeUpdate()
            }
            if (rewardMenuItemIds.isEmpty()) {
                connection.prepareStatement(
                    """
                    INSERT INTO loyalty_program_reward_targets (program_id, target_type, semantic_type)
                    VALUES (?, 'CATEGORY_TYPE', 'HOOKAH')
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, programId)
                    statement.executeUpdate()
                }
            } else {
                connection.prepareStatement(
                    """
                    INSERT INTO loyalty_program_reward_targets (program_id, target_type, menu_item_id)
                    VALUES (?, 'MENU_ITEM', ?)
                    """.trimIndent(),
                ).use { statement ->
                    rewardMenuItemIds.distinct().forEach { itemId ->
                        statement.setLong(1, programId)
                        statement.setLong(2, itemId)
                        statement.addBatch()
                    }
                    statement.executeBatch()
                }
            }
            connection.prepareStatement(
                """
                INSERT INTO guest_loyalty_progress (
                    program_id,
                    venue_id,
                    user_id,
                    progress_count,
                    rewards_available,
                    rewards_reserved
                )
                VALUES (?, ?, ?, 0, ?, 0)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, programId)
                statement.setLong(2, venueId)
                statement.setLong(3, userId)
                statement.setInt(4, rewardsAvailable)
                statement.executeUpdate()
            }
            // Explicit legacy initial reward fixture, matching the cutover migration rather than fabricating payment.
            connection.createStatement().use { st ->
                st.executeUpdate(
                    "INSERT INTO loyalty_terms_versions " +
                        "(id,program_id,nth_value,origin) SELECT " +
                        "'test-legacy-' || " +
                        "id,id,nth_value,'LEGACY_CUTOVER' FROM " +
                        "loyalty_programs WHERE id=$programId",
                )
                st.executeUpdate(
                    "INSERT INTO loyalty_terms_targets " +
                        "(version_id,target_kind,target_type,semantic_" +
                        "type,menu_item_id,menu_item_name) SELECT " +
                        "'test-legacy-$programId','REWARD',t.target_ty" +
                        "pe,t.semantic_type,t.menu_item_id,mi.name " +
                        "FROM loyalty_program_reward_targets t LEFT " +
                        "JOIN menu_items mi ON mi.id=t.menu_item_id " +
                        "WHERE t.program_id=$programId",
                )
                st.executeUpdate(
                    "INSERT INTO loyalty_legacy_balances " +
                        "(program_id,user_id,terms_id,progress_initial" +
                        ",rewards_initial,rewards_remaining,reserved_i" +
                        "nitial) VALUES " +
                        "($programId,$userId,'test-legacy-$programId'," +
                        "0,$rewardsAvailable,$rewardsAvailable,0)",
                )
            }
            return programId
        }
    }

    private fun fetchLoyaltyRewardsAvailable(
        jdbcUrl: String,
        programId: Long,
        userId: Long,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT rewards_available
                FROM guest_loyalty_progress
                WHERE program_id = ? AND user_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, programId)
                statement.setLong(2, userId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) rs.getInt("rewards_available") else 0
                }
            }
        }

    private fun fetchLoyaltyLedgerCount(
        jdbcUrl: String,
        programId: Long,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("SELECT COUNT(*) FROM guest_loyalty_ledger WHERE program_id = ?").use {
                    statement ->
                statement.setLong(1, programId)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun countPromotionApplications(jdbcUrl: String): Int = countRows(jdbcUrl, "order_promotion_applications")

    private fun countPromotionAdjustments(jdbcUrl: String): Int =
        countRows(jdbcUrl, "order_batch_item_promotion_adjustments")

    private fun countBatchItems(
        jdbcUrl: String,
        batchId: Long,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("SELECT COUNT(*) FROM order_batch_items WHERE order_batch_id = ?").use {
                    statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun countRows(
        jdbcUrl: String,
        tableName: String,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("SELECT COUNT(*) FROM $tableName").use { statement ->
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun countAuditActions(
        jdbcUrl: String,
        action: String,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("SELECT COUNT(*) FROM audit_log WHERE action = ?").use { statement ->
                statement.setString(1, action)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun fetchOrderBatchSource(
        jdbcUrl: String,
        batchId: Long,
    ): String? {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT source
                FROM order_batches
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        return rs.getString("source")
                    }
                }
            }
        }
        return null
    }

    private fun fetchOrderTableSessionId(
        jdbcUrl: String,
        orderId: Long,
    ): Long? {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT table_session_id
                FROM orders
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        return rs.getLong("table_session_id")
                    }
                }
            }
        }
        return null
    }

    private fun countBillRequests(
        jdbcUrl: String,
        venueId: Long,
        tableSessionId: Long,
        tabId: Long,
    ): Int {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT COUNT(*)
                FROM staff_calls
                WHERE venue_id = ?
                  AND table_session_id = ?
                  AND tab_id = ?
                  AND reason = 'BILL'
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, tableSessionId)
                statement.setLong(3, tabId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        return rs.getInt(1)
                    }
                }
            }
        }
        return 0
    }

    private fun fetchBillRequestRow(
        jdbcUrl: String,
        staffCallId: Long,
    ): BillRequestRow {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT order_id, tab_id, payment_method
                FROM staff_calls
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, staffCallId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        return BillRequestRow(
                            orderId = rs.getLong("order_id"),
                            tabId = rs.getLong("tab_id"),
                            paymentMethod = rs.getString("payment_method"),
                        )
                    }
                }
            }
        }
        error("Missing staff call $staffCallId")
    }

    private fun markStaffCallDone(
        jdbcUrl: String,
        staffCallId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("UPDATE staff_calls SET status = 'DONE' WHERE id = ?").use { statement ->
                statement.setLong(1, staffCallId)
                statement.executeUpdate()
            }
        }
    }

    private companion object {
        const val TELEGRAM_USER_ID: Long = 456L
    }

    private data class BillRequestRow(
        val orderId: Long,
        val tabId: Long,
        val paymentMethod: String,
    )

    private data class LinkedStaffChatOutboxRow(
        val method: String,
        val payloadJson: String,
        val orderId: Long,
    )

    private data class SelectedOptionSnapshot(
        val optionId: Long?,
        val name: String,
        val priceDeltaMinor: Long,
    )

    private data class SeededPromotionRule(
        val promotionId: Long,
        val ruleId: Long,
    )

    private data class PromotionApplicationSnapshot(
        val applicationId: Long,
        val promotionId: Long,
        val ruleId: Long,
        val title: String,
        val ruleType: String,
        val targetType: String,
        val targetValue: String,
        val discountPercent: Int,
        val discountTotalMinor: Long,
        val ruleVersion: Int,
        val scheduleSnapshotJson: String,
        val targetSnapshotJson: String,
        val originalTotalMinor: Long,
        val finalTotalMinor: Long,
        val venueTimezone: String,
        val appliedAt: Instant,
        val dedupeKey: String,
    )

    private data class PromotionRewardLinkSnapshot(
        val rewardLinkId: Long,
        val applicationId: Long,
        val triggerBatchItemId: Long,
        val rewardBatchItemId: Long,
        val rewardMenuItemId: Long,
        val rewardQty: Int,
        val adjustmentId: Long,
        val adjustmentApplicationId: Long,
        val adjustedBatchItemId: Long,
    )

    private class MutableClock(
        var currentInstant: Instant,
        private val clockZone: ZoneId = ZoneOffset.UTC,
    ) : Clock() {
        override fun getZone(): ZoneId = clockZone

        override fun withZone(zone: ZoneId): Clock = MutableClock(currentInstant, zone)

        override fun instant(): Instant = currentInstant
    }
}
