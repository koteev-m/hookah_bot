package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.venue.orders.OrderBatchDetail
import com.hookah.platform.backend.miniapp.venue.orders.OrderBatchItemDetail
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillActiveItemSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillExcludedItemSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillSelectedOptionSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderDetail
import com.hookah.platform.backend.miniapp.venue.orders.OrderPendingShiftExtension
import com.hookah.platform.backend.miniapp.venue.orders.OrderWorkflowStatus
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.miniapp.venue.orders.toOrderBillSnapshot
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.StaffCallStatus
import com.hookah.platform.backend.telegram.db.StaffChatNotificationClaim
import com.hookah.platform.backend.telegram.db.StaffChatNotificationRepository
import com.hookah.platform.backend.telegram.db.StaffChatOrderMessage
import com.hookah.platform.backend.telegram.db.StaffOrderActivityItem
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.telegram.db.VenueSettings
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.telegram.db.VenueShort
import io.ktor.server.config.MapApplicationConfig
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import io.mockk.slot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.ZoneId
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class StaffChatNotifierTest {
    private val trafficPolicy = TelegramTrafficPolicy.unrestricted()
    private val venueRepository: VenueRepository = mockk()
    private val notificationRepository: StaffChatNotificationRepository = mockk()
    private val venueSettingsRepository: VenueSettingsRepository = mockk()
    private val notifier =
        StaffChatNotifier(
            venueRepository = venueRepository,
            notificationRepository = notificationRepository,
            venueSettingsRepository = venueSettingsRepository,
            isTelegramActive = { true },
            trafficPolicy = trafficPolicy,
            scope = CoroutineScope(Dispatchers.Unconfined),
        )

    @Test
    fun `disallowed staff chat is skipped before notification state or outbox`() =
        runBlocking {
            val restrictedPolicy =
                TelegramTrafficPolicy.from(
                    MapApplicationConfig(
                        "telegram.trafficPolicy" to "ALLOWLIST",
                        "telegram.allowedUserIds" to "101",
                        "telegram.allowedChatIds" to "101",
                    ),
                    appEnv = "staging",
                )
            val restrictedNotifier =
                StaffChatNotifier(
                    venueRepository = venueRepository,
                    notificationRepository = notificationRepository,
                    isTelegramActive = { true },
                    trafficPolicy = restrictedPolicy,
                    scope = CoroutineScope(Dispatchers.Unconfined),
                )
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(id = 1L, name = "Venue", staffChatId = -100999L)

            val result = restrictedNotifier.notifyTestMessageNow(1L)

            assertEquals(StaffChatNotificationResult.SKIPPED_TRAFFIC_POLICY, result)
            coVerify(exactly = 0) { notificationRepository.enqueue(any(), any(), any()) }
            coVerify(exactly = 0) {
                notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any())
            }
        }

    @Test
    fun `notifyNewBatch sends only once for same batch`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns
                VenueSettings(
                    venueId = 1L,
                    notifyOrdersEnabled = true,
                    notifyStaffCallsEnabled = true,
                    notifyCancellationsEnabled = true,
                    timezone = "Europe/Moscow",
                )
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            coEvery { notificationRepository.tryClaimAndEnqueue(10L, 777L, "sendMessage", any()) } returnsMany
                listOf(
                    StaffChatNotificationClaim.CLAIMED,
                    StaffChatNotificationClaim.ALREADY,
                )

            val event =
                NewBatchNotification(
                    venueId = 1L,
                    orderId = 2L,
                    batchId = 10L,
                    tableLabel = "1",
                    itemsSummary = "Tea x1",
                    comment = "Позвоните, пожалуйста",
                )

            val first = notifier.notifyNewBatchNow(event)
            val second = notifier.notifyNewBatchNow(event)

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, first)
            assertEquals(StaffChatNotificationResult.SKIPPED_DUPLICATE, second)
            coVerify(exactly = 2) { notificationRepository.tryClaimAndEnqueue(10L, 777L, "sendMessage", any()) }
        }

    @Test
    fun `accepted staff radar never offers acceptance of its batch or a neighbouring QR batch`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery { notificationRepository.findOrderMessage(2L) } returns StaffChatOrderMessage(2L, 1L, 777L, 55L)
            val card = slot<String>()
            val radar = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueueOrderMessage(
                    11L, 2L, 1L, 777L, "editMessageText", capture(card), capture(radar), checkoutHandoff = true,
                )
            } returns StaffChatNotificationClaim.CLAIMED
            val detail = orderDetail()
            val qr = detail.batches.single()
            val manual =
                qr.copy(
                    batchId = 11L,
                    source = "STAFF",
                    status = OrderWorkflowStatus.ACCEPTED,
                    authorUserId = null,
                    items = listOf(qr.items.single().copy(batchItemId = 101L)),
                )
            for (adjacent in listOf(false, true)) {
                val current =
                    detail.copy(
                        status = if (adjacent) OrderWorkflowStatus.NEW else OrderWorkflowStatus.ACCEPTED,
                        batches = if (adjacent) listOf(qr, manual) else listOf(manual),
                    )
                val event =
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 2L,
                        batchId = manual.batchId,
                        tableLabel = "7",
                        itemsSummary = "Чай",
                        comment = null,
                        status = current.status,
                        bill = current.toOrderBillSnapshot(),
                        batches = current.toStaffOrderBatchLiveBlocks(),
                        updatedAt = current.updatedAt,
                    )
                assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, notifier.notifyNewBatchNow(event, 777L))
                assertTrue("К выдаче" in radar.captured)
                assertFalse("Принять" in radar.captured || "новые позиции" in radar.captured)
                assertFalse("sc_ob_a:1:11" in card.captured)
                assertEquals(adjacent, "sc_ob_a:1:10" in card.captured)
                assertEquals(!adjacent, "sc_ob_d:1:11" in card.captured)
            }
        }

    @Test
    fun `notifyNewBatch uses display order number and adds inline accept action`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(57L, 777L, "sendMessage", capture(payloadSlot))
            } returns
                StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 19L,
                        batchId = 57L,
                        tableLabel = "7",
                        itemsSummary = "Darkside x2",
                        comment = "Без мяты",
                        displayNumber = 12,
                        isFirstBatch = true,
                        guestDisplayName = "Алексей",
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Новый заказ №12"), payload)
            assertFalse(payload.contains("Новый заказ к счёту"), payload)
            assertTrue(payload.contains("Стол: 7"), payload)
            assertTrue(payload.contains("Гость: Алексей"), payload)
            assertTrue(payload.contains("Состав:\\n• Darkside ×2"), payload)
            assertTrue(payload.contains("Комментарий: Без мяты"), payload)
            assertTrue(
                payload.contains("Если позиция закончилась или нужно изменить счёт — откройте детали заказа в боте."),
                payload,
            )
            assertFalse(payload.contains("партия"), payload)
            assertFalse(payload.contains("#57"), payload)
            assertFalse(payload.contains("Заказ: #19"), payload)
            assertTrue(payload.contains("\"inline_keyboard\""), payload)
            assertTrue(payload.contains("✅ Принять"), payload)
            assertTrue(payload.contains("sc_ob_a:1:57"), payload)
            assertFalse(payload.contains("\"keyboard\":[["), payload)
            assertFalse(payload.contains("\"remove_keyboard\":true"), payload)
        }

    @Test
    fun `notifyNewBatch labels subsequent batch as reorder`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(58L, 777L, "sendMessage", capture(payloadSlot))
            } returns
                StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 19L,
                        batchId = 58L,
                        tableLabel = "7",
                        itemsSummary = "Уголь x1",
                        comment = null,
                        displayNumber = 12,
                        isFirstBatch = false,
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Дозаказ к заказу №12"), payload)
            assertFalse(payload.contains("Новый заказ к счёту"), payload)
            assertFalse(payload.contains("партия"), payload)
        }

    @Test
    fun `notifyNewBatch labels replacement before accept as updated order`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(59L, 777L, "sendMessage", capture(payloadSlot))
            } returns
                StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 19L,
                        batchId = 59L,
                        tableLabel = "7",
                        itemsSummary = "Сок x1",
                        comment = null,
                        displayNumber = 12,
                        isFirstBatch = false,
                        isReplacementBeforeAccept = true,
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Заказ №12 обновлён"), payload)
            assertFalse(payload.contains("Дозаказ к заказу"), payload)
            assertFalse(payload.contains("Новый заказ к счёту"), payload)
        }

    @Test
    fun `notifyTestMessage queues diagnostic text without guest data`() =
        runBlocking {
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery { notificationRepository.enqueue(777L, "sendMessage", capture(payloadSlot)) } returns true

            val result = notifier.notifyTestMessageNow(1L)

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Тестовое сообщение"), payload)
            assertTrue(payload.contains("Чат персонала для «Mix» подключён и получает сообщения."), payload)
            assertFalse(payload.contains("Гость:"), payload)
            assertFalse(payload.contains("username"), payload)
            coVerify(exactly = 1) { notificationRepository.enqueue(777L, "sendMessage", any()) }
        }

    @Test
    fun `order notification text can render accepted and delivered state`() {
        val accepted =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Darkside x2",
                comment = null,
                displayNumber = 12,
                statusLine = "✅ Принял: @waiter",
                guestDisplayName = "Максим",
            )
        val delivered =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Darkside x2",
                comment = null,
                displayNumber = 12,
                statusLine = "✅ Доставлено: @waiter",
                guestDisplayName = "Максим",
            )

        assertTrue(accepted.contains("Новый заказ №12"), accepted)
        assertFalse(accepted.contains("Новый заказ к счёту"), accepted)
        assertTrue(accepted.contains("Гость: Максим"), accepted)
        assertTrue(accepted.contains("✅ Принял: @waiter"), accepted)
        assertTrue(delivered.contains("Гость: Максим"), delivered)
        assertTrue(delivered.contains("✅ Доставлено: @waiter"), delivered)
        assertFalse(delivered.contains("партия"), delivered)
    }

    @Test
    fun `order notification text renders items as bullet list with staff bot hint`() {
        val text =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Сок x1, Вода с газом x1, Кальян обычный x1",
                comment = null,
                displayNumber = 12,
                guestDisplayName = "Максим",
            )

        assertTrue(text.contains("Состав:\n• Сок ×1\n• Вода с газом ×1\n• Кальян обычный ×1"), text)
        assertFalse(text.contains("Состав: Сок"), text)
        assertTrue(
            text.contains("Если позиция закончилась или нужно изменить счёт — откройте детали заказа в боте."),
            text,
        )
    }

    @Test
    fun `order notification text shows applied promotion discount`() {
        val text =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Кальян обычный x2 — 2 000 ₽",
                comment = null,
                displayNumber = 12,
                guestDisplayName = "Максим",
                promotionDiscounts =
                    listOf(
                        NewBatchPromotionDiscount(
                            label = "Счастливые часы",
                            discountMinor = 40000L,
                            currency = "RUB",
                        ),
                    ),
                totalPayableMinor = 160000L,
                totalCurrency = "RUB",
            )

        assertTrue(text.contains("• Кальян обычный ×2 — 2 000 ₽"), text)
        assertTrue(text.contains("🎁 Счастливые часы: −400 ₽"), text)
        assertTrue(text.contains("Итого к оплате: 1 600 ₽"), text)
    }

    @Test
    fun `order notification text shows promotion breakdown with percent and gift names`() {
        val text =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Кальян обычный x1 — 2 000 ₽\nСок x1 — 500 ₽",
                comment = null,
                displayNumber = 12,
                guestDisplayName = "Максим",
                promotionDiscounts =
                    listOf(
                        NewBatchPromotionDiscount(
                            label = "Счастливые часы",
                            discountMinor = 20000L,
                            currency = "RUB",
                            ruleType = "HAPPY_HOURS_PERCENT",
                        ),
                        NewBatchPromotionDiscount(
                            label = "Сок в подарок",
                            discountMinor = 50000L,
                            currency = "RUB",
                            ruleType = "GIFT_WITH_ITEM",
                        ),
                    ),
                totalPayableMinor = 180000L,
                totalCurrency = "RUB",
            )

        assertTrue(text.contains("🎁 Акции:\n• Счастливые часы: −200 ₽\n• Сок в подарок: −500 ₽"), text)
        assertTrue(text.contains("Итого к оплате: 1 800 ₽"), text)
    }

    @Test
    fun `order notification text shows gift promotion discount`() {
        val text =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Кальян обычный x1 — 1 100 ₽\nЧай x1 — 300 ₽",
                comment = null,
                displayNumber = 12,
                guestDisplayName = "Максим",
                promotionDiscounts =
                    listOf(
                        NewBatchPromotionDiscount(
                            label = "Чай в подарок",
                            discountMinor = 30000L,
                            currency = "RUB",
                            ruleType = "GIFT_WITH_ITEM",
                        ),
                    ),
                totalPayableMinor = 110000L,
                totalCurrency = "RUB",
            )

        assertTrue(text.contains("• Кальян обычный ×1 — 1 100 ₽"), text)
        assertTrue(text.contains("• Чай ×1 — 300 ₽"), text)
        assertTrue(text.contains("🎁 Чай в подарок: −300 ₽"), text)
        assertTrue(text.contains("Итого к оплате: 1 100 ₽"), text)
    }

    @Test
    fun `order notification text shows loyalty redemption discount`() {
        val text =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Кальян обычный x1 — 2 000 ₽",
                comment = null,
                displayNumber = 12,
                guestDisplayName = "Максим",
                promotionDiscounts =
                    listOf(
                        NewBatchPromotionDiscount(
                            label = "Лояльность: бесплатный кальян",
                            discountMinor = 200000L,
                            currency = "RUB",
                            ruleType = "LOYALTY_NTH_HOOKAH",
                        ),
                    ),
                totalPayableMinor = 0L,
                totalCurrency = "RUB",
            )

        assertTrue(text.contains("• Кальян обычный ×1 — 2 000 ₽"), text)
        assertTrue(text.contains("🎁 Лояльность: бесплатный кальян: −2 000 ₽"), text)
        assertTrue(text.contains("Итого к оплате: 0 ₽"), text)
    }

    @Test
    fun `staff call updated text keeps guest name`() {
        val accepted =
            buildStaffCallNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                reason = StaffCallReason.COME,
                comment = null,
                statusLine = "✅ Принял вызов: @waiter",
                guestDisplayName = "Максим",
            )
        val done =
            buildStaffCallNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                reason = StaffCallReason.COME,
                comment = null,
                statusLine = "✅ Выполнено: @waiter",
                guestDisplayName = "Максим",
            )

        assertTrue(accepted.contains("Гость: Максим"), accepted)
        assertTrue(accepted.contains("✅ Принял вызов: @waiter"), accepted)
        assertTrue(done.contains("Гость: Максим"), done)
        assertTrue(done.contains("✅ Выполнено: @waiter"), done)
    }

    @Test
    fun `bill request notification text includes operational context and status`() {
        val accepted =
            buildStaffBillRequestNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                orderDisplayLabel = "Заказ №12",
                accountLabel = "Личный счёт",
                billTotalMinor = 3_000,
                billCurrency = "RUB",
                paymentMethod = BillPaymentMethod.CARD,
                statusLine = "✅ Принял запрос: @waiter",
                guestDisplayName = "Максим",
            )
        val done =
            buildStaffBillRequestNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                orderDisplayLabel = "Заказ №12",
                accountLabel = "Личный счёт",
                billTotalMinor = 3_000,
                billCurrency = "RUB",
                paymentMethod = BillPaymentMethod.CASH,
                statusLine = "✅ Выполнено: @waiter",
                guestDisplayName = "Максим",
            )

        assertTrue(accepted.contains("Запрос счёта"), accepted)
        assertTrue(accepted.contains("Заведение: Mix"), accepted)
        assertTrue(accepted.contains("Стол: 105"), accepted)
        assertTrue(accepted.contains("Гость: Максим"), accepted)
        assertTrue(accepted.contains("Заказ: Заказ №12"), accepted)
        assertTrue(accepted.contains("Счёт: Личный счёт"), accepted)
        assertTrue(accepted.contains("К оплате: 30 ₽"), accepted)
        assertTrue(accepted.contains("Оплата: Картой на месте"), accepted)
        assertTrue(accepted.contains("✅ Принял запрос: @waiter"), accepted)
        assertTrue(done.contains("Оплата: Наличными"), done)
        assertTrue(done.contains("✅ Выполнено: @waiter"), done)
    }

    @Test
    fun `staff-facing notifications fall back to guest label`() {
        val orderText =
            buildNewBatchNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                itemsSummary = "Darkside x2",
                comment = null,
                displayNumber = 12,
            )
        val callText =
            buildStaffCallNotificationText(
                venueName = "Mix",
                tableLabel = "105",
                reason = StaffCallReason.COME,
                comment = null,
            )
        val bookingText =
            buildBookingStaffNotificationText(
                venueName = "Mix",
                event = BookingStaffNotificationEvent.CREATED,
                displayNumber = 1,
                scheduledAtText = "03.04.2026 18:00",
                partySize = 2,
                comment = null,
            )

        assertTrue(orderText.contains("Гость: Гость"), orderText)
        assertTrue(callText.contains("Гость: Гость"), callText)
        assertTrue(bookingText.contains("Гость: Гость"), bookingText)
    }

    @Test
    fun `notifyBooking uses display booking number and hides raw booking id`() =
        runBlocking {
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(
                    -2_000_000_000_071L,
                    777L,
                    "sendMessage",
                    capture(payloadSlot),
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyBookingNow(
                    BookingStaffNotification(
                        venueId = 1L,
                        bookingId = 7L,
                        event = BookingStaffNotificationEvent.CREATED,
                        scheduledAt = Instant.parse("2026-04-03T15:00:00Z"),
                        scheduledAtText = "03.04.2026 18:00",
                        partySize = 3,
                        comment = "У окна",
                        displayNumber = 1,
                        guestDisplayName = "Мария",
                    ),
                    venueZoneId = ZoneId.of("Asia/Yekaterinburg"),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("📅 Новая бронь\\nБронь №1 · 03.04.2026, 20:00"), payload)
            assertTrue(payload.contains("Заведение: Mix"), payload)
            assertTrue(payload.contains("Гость: Мария"), payload)
            assertFalse(payload.contains("Дата и время:"), payload)
            assertTrue(payload.contains("Статус: Ожидает подтверждения"), payload)
            assertTrue(payload.contains("Гостей: 3"), payload)
            assertTrue(payload.contains("Комментарий: У окна"), payload)
            assertFalse(payload.contains("#7"), payload)
            assertFalse(payload.contains("bookingId"), payload)
            assertFalse(payload.contains("\"keyboard\":[["), payload)
            assertTrue(payload.contains("\"inline_keyboard\""), payload)
            assertTrue(payload.contains("✅ Подтвердить"), payload)
            assertTrue(payload.contains("staff_booking_confirm:1:7"), payload)
            assertFalse(payload.contains("✅ Гость пришёл"), payload)
            assertFalse(payload.contains("staff_booking_seated_ask:1:7"), payload)
            assertFalse(payload.contains("🚫 Не пришёл"), payload)
            assertFalse(payload.contains("staff_booking_noshow_ask:1:7"), payload)
            assertTrue(payload.contains("✉️ Написать гостю"), payload)
            assertTrue(payload.contains("staff_booking_message:1:7"), payload)
            assertTrue(payload.contains("❌ Отменить бронь"), payload)
            assertTrue(payload.contains("staff_booking_cancel_ask:1:7"), payload)
            coVerify(exactly = 0) { venueSettingsRepository.find(1L) }
        }

    @Test
    fun `notifyBooking renders arrival actions only for confirmed status`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(
                    -2_000_000_000_072L,
                    777L,
                    "sendMessage",
                    capture(payloadSlot),
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyBookingNow(
                    BookingStaffNotification(
                        venueId = 1L,
                        bookingId = 7L,
                        event = BookingStaffNotificationEvent.UPDATED,
                        status = BookingStatus.CONFIRMED,
                        scheduledAt = Instant.parse("2026-04-03T15:00:00Z"),
                        scheduledAtText = "03.04.2026 18:00",
                        partySize = 3,
                        comment = null,
                        displayNumber = 1,
                        guestDisplayName = "Мария",
                    ),
                    venueZoneId = ZoneId.of("Europe/Moscow"),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Статус: Подтверждена"), payload)
            assertFalse(payload.contains("✅ Подтвердить"), payload)
            assertTrue(payload.contains("✅ Гость пришёл"), payload)
            assertTrue(payload.contains("staff_booking_seated_ask:1:7"), payload)
            assertTrue(payload.contains("🚫 Не пришёл"), payload)
            assertTrue(payload.contains("staff_booking_noshow_ask:1:7"), payload)
            assertTrue(payload.contains("✉️ Написать гостю"), payload)
            assertTrue(payload.contains("❌ Отменить бронь"), payload)
        }

    @Test
    fun `notifyBooking hides confirm and arrival actions for changed status`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(
                    -2_000_000_000_072L,
                    777L,
                    "sendMessage",
                    capture(payloadSlot),
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyBookingNow(
                    BookingStaffNotification(
                        venueId = 1L,
                        bookingId = 7L,
                        event = BookingStaffNotificationEvent.UPDATED,
                        status = BookingStatus.CHANGED,
                        scheduledAt = Instant.parse("2026-04-03T15:00:00Z"),
                        scheduledAtText = "03.04.2026 18:00",
                        partySize = 3,
                        comment = null,
                        displayNumber = 1,
                        guestDisplayName = "Мария",
                    ),
                    venueZoneId = ZoneId.of("Europe/Moscow"),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Статус: Ожидаем ответ гостя по новому времени"), payload)
            assertFalse(payload.contains("✅ Подтвердить"), payload)
            assertFalse(payload.contains("staff_booking_confirm:1:7"), payload)
            assertFalse(payload.contains("✅ Гость пришёл"), payload)
            assertFalse(payload.contains("staff_booking_seated_ask:1:7"), payload)
            assertFalse(payload.contains("🚫 Не пришёл"), payload)
            assertFalse(payload.contains("staff_booking_noshow_ask:1:7"), payload)
            assertTrue(payload.contains("✉️ Написать гостю"), payload)
            assertTrue(payload.contains("❌ Отменить бронь"), payload)
        }

    @Test
    fun `notifyBooking distinguishes venue cancellation from guest cancellation`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueue(
                    -2_000_000_000_000L - (7L * 10L) - BookingStaffNotificationEvent.VENUE_CANCELLED.dedupeCode,
                    777L,
                    "sendMessage",
                    capture(payloadSlot),
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyBookingNow(
                    BookingStaffNotification(
                        venueId = 1L,
                        bookingId = 7L,
                        event = BookingStaffNotificationEvent.VENUE_CANCELLED,
                        scheduledAt = Instant.parse("2026-04-03T15:00:00Z"),
                        scheduledAtText = "03.04.2026 18:00",
                        partySize = 3,
                        comment = "У окна",
                        displayNumber = 1,
                        cancelReasonText = "Нет мест",
                        actorDisplayName = "@waiter",
                        guestDisplayName = "Мария",
                    ),
                    venueZoneId = ZoneId.of("Europe/Moscow"),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("❌ Бронь отменена заведением"), payload)
            assertTrue(payload.contains("Бронь №1 · 03.04.2026, 18:00"), payload)
            assertTrue(payload.contains("Отменил: @waiter"), payload)
            assertTrue(payload.contains("Гость: Мария"), payload)
            assertTrue(payload.contains("Причина: Нет мест"), payload)
            assertFalse(payload.contains("Гость отменил"), payload)
        }

    @Test
    fun `booking cancellation is skipped when the venue disables cancellation notifications`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns
                VenueSettings(
                    venueId = 1L,
                    notifyOrdersEnabled = true,
                    notifyStaffCallsEnabled = true,
                    notifyCancellationsEnabled = false,
                    timezone = "Europe/Moscow",
                )
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            coEvery {
                notificationRepository.tryClaimAndEnqueue(
                    -2_000_000_000_000L - (7L * 10L) - BookingStaffNotificationEvent.VENUE_CANCELLED.dedupeCode,
                    777L,
                    "sendMessage",
                    any(),
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyBookingNow(
                    BookingStaffNotification(
                        venueId = 1L,
                        bookingId = 7L,
                        event = BookingStaffNotificationEvent.VENUE_CANCELLED,
                        scheduledAt = Instant.parse("2026-04-03T15:00:00Z"),
                        scheduledAtText = "03.04.2026 18:00",
                        partySize = 3,
                        comment = "У окна",
                        displayNumber = 1,
                        cancelReasonText = "Нет мест",
                        actorDisplayName = "@waiter",
                        guestDisplayName = "Мария",
                    ),
                    venueZoneId = ZoneId.of("Europe/Moscow"),
                )

            assertEquals(StaffChatNotificationResult.SKIPPED_DISABLED, result)
            coVerify(exactly = 0) {
                notificationRepository.tryClaimAndEnqueue(
                    -2_000_000_000_000L - (7L * 10L) - BookingStaffNotificationEvent.VENUE_CANCELLED.dedupeCode,
                    777L,
                    "sendMessage",
                    any(),
                )
            }
        }

    @Test
    fun `notifyStaffCall uses readable reason and hides technical context`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueueForVenue(
                    notificationKey = -1_000_000_000_006L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "sendMessage",
                    payloadJson = capture(payloadSlot),
                    staffCallId = 6L,
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyStaffCallNow(
                    StaffCallNotification(
                        venueId = 1L,
                        staffCallId = 6L,
                        tableLabel = "105",
                        reason = StaffCallReason.COME,
                        comment = "Подойдите, пожалуйста",
                        tableSessionId = 21L,
                        orderId = 19L,
                        guestDisplayName = "Алексей",
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🛎 Вызов персонала"), payload)
            assertTrue(payload.contains("Mix · Стол 105"), payload)
            assertTrue(payload.contains("Гость: Алексей"), payload)
            assertTrue(payload.contains("Причина: Консультация"), payload)
            assertTrue(payload.contains("Комментарий: Подойдите, пожалуйста"), payload)
            assertTrue(payload.contains("\"inline_keyboard\""), payload)
            assertTrue(payload.contains("✅ Принять вызов"), payload)
            assertTrue(payload.contains("sc_call_ack:1:6"), payload)
            assertFalse(payload.contains("Вызов: #6"), payload)
            assertFalse(payload.contains("Вызов номер"), payload)
            assertFalse(payload.contains("tableSessionId"), payload)
            assertFalse(payload.contains("orderId"), payload)
            assertFalse(payload.contains("COME"), payload)
        }

    @Test
    fun `notifyStaffCall queues staff chat notification when linked chat and setting enabled`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns
                VenueSettings(
                    venueId = 1L,
                    notifyOrdersEnabled = true,
                    notifyStaffCallsEnabled = true,
                    notifyCancellationsEnabled = true,
                    timezone = "Europe/Moscow",
                )
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueueForVenue(
                    notificationKey = -1_000_000_000_008L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "sendMessage",
                    payloadJson = capture(payloadSlot),
                    staffCallId = 8L,
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyStaffCallNow(
                    StaffCallNotification(
                        venueId = 1L,
                        staffCallId = 8L,
                        tableLabel = "4",
                        reason = StaffCallReason.COALS,
                        comment = "Поменяйте угли",
                        tableSessionId = 77L,
                        guestDisplayName = "Мария",
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🛎 Вызов персонала"), payload)
            assertTrue(payload.contains("Mix · Стол 4"), payload)
            assertTrue(payload.contains("Гость: Мария"), payload)
            assertTrue(payload.contains("Причина: Заменить угли"), payload)
            assertTrue(payload.contains("Комментарий: Поменяйте угли"), payload)
            assertTrue(payload.contains("✅ Принять вызов"), payload)
            assertTrue(payload.contains("sc_call_ack:1:8"), payload)
            coVerify {
                notificationRepository.tryClaimAndEnqueueForVenue(
                    notificationKey = -1_000_000_000_008L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "sendMessage",
                    payloadJson = any(),
                    staffCallId = 8L,
                )
            }
        }

    @Test
    fun `notifyStaffCall formats relocation without exposing technical context`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Mix",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueueForVenue(
                    notificationKey = -1_000_000_000_007L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "sendMessage",
                    payloadJson = capture(payloadSlot),
                    staffCallId = 7L,
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyStaffCallNow(
                    StaffCallNotification(
                        venueId = 1L,
                        staffCallId = 7L,
                        tableLabel = "105",
                        reason = StaffCallReason.OTHER,
                        comment = "Смена стола. Текущий стол: №105. tableSessionId=21. orderId=19.",
                        tableSessionId = 21L,
                        orderId = 19L,
                        type = StaffCallNotificationType.RELOCATION,
                        guestDisplayName = "Алексей",
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🚪 Запрос смены стола"), payload)
            assertTrue(payload.contains("Mix · Стол 105"), payload)
            assertTrue(payload.contains("Гость: Алексей"), payload)
            assertTrue(payload.contains("Гость хочет сменить стол."), payload)
            assertTrue(payload.contains("✅ Принять вызов"), payload)
            assertTrue(payload.contains("sc_call_ack:1:7"), payload)
            assertFalse(payload.contains("Вызов: #7"), payload)
            assertFalse(payload.contains("Причина:"), payload)
            assertFalse(payload.contains("tableSessionId"), payload)
            assertFalse(payload.contains("orderId"), payload)
            assertFalse(payload.contains("#7"), payload)
        }

    @Test
    fun `notifyNewBatch returns skipped when telegram inactive`() =
        runBlocking {
            val inactiveNotifier =
                StaffChatNotifier(
                    venueRepository = venueRepository,
                    notificationRepository = notificationRepository,
                    isTelegramActive = { false },
                    trafficPolicy = trafficPolicy,
                    scope = CoroutineScope(Dispatchers.Unconfined),
                )

            val result =
                inactiveNotifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 2L,
                        batchId = 10L,
                        tableLabel = "1",
                        itemsSummary = "Tea x1",
                        comment = null,
                    ),
                )

            assertEquals(StaffChatNotificationResult.SKIPPED_INACTIVE, result)
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any()) }
        }

    @Test
    fun `notifyNewBatch returns skipped when staff chat is not linked`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = null,
                )

            val result =
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 2L,
                        batchId = 10L,
                        tableLabel = "1",
                        itemsSummary = "Tea x1",
                        comment = null,
                    ),
                )

            assertEquals(StaffChatNotificationResult.SKIPPED_NO_STAFF_CHAT, result)
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any()) }
        }

    @Test
    fun `bill request edits existing live order card with payment context`() =
        runBlocking {
            val venueOrdersRepository: VenueOrdersRepository = mockk()
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier =
                notifierWithActivity(
                    venueOrdersRepository = venueOrdersRepository,
                    staffCallRepository = staffCallRepository,
                )
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery { venueOrdersRepository.loadOrderDetail(1L, 2L) } returns orderDetail(tabId = 91L)
            coEvery {
                staffCallRepository.listOrderActivity(
                    venueId = 1L,
                    orderId = 2L,
                    includeStaffCallId = 6L,
                    limit = 5,
                )
            } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 6L,
                        reason = StaffCallReason.BILL,
                        comment = null,
                        status = StaffCallStatus.NEW,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                        tabId = 91L,
                        paymentMethod = BillPaymentMethod.CARD,
                        tabDisplayLabel = "Личный счёт",
                        guestDisplayName = "Максим",
                    ),
                )
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(orderId = 2L, venueId = 1L, chatId = 777L, messageId = 55L)
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueueOrderMessage(
                    notificationKey = -1_000_000_000_006L,
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "editMessageText",
                    payloadJson = capture(payloadSlot),
                    staffCallId = 6L,
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyBillRequestNow(
                    StaffBillRequestNotification(
                        venueId = 1L,
                        staffCallId = 6L,
                        tableLabel = "7",
                        orderId = 2L,
                        orderDisplayLabel = "Заказ №12",
                        accountLabel = "Личный счёт",
                        billTotalMinor = 3_000L,
                        billCurrency = "RUB",
                        paymentMethod = BillPaymentMethod.CARD,
                        guestDisplayName = "Максим",
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("\"message_id\":55"), payload)
            assertTrue(payload.contains("Оперативно"), payload)
            assertTrue(payload.contains("🧾 Запрос счёта: Личный счёт"), payload)
            assertTrue(payload.contains("💳 Картой на месте"), payload)
            assertTrue(payload.contains("к оплате 30 ₽"), payload)
            assertTrue(payload.contains("✅ Принял запрос счёта"), payload)
            assertTrue(payload.contains("sc_call_ack:1:6"), payload)
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any()) }
        }

    @Test
    fun `linked staff call edits existing live order card`() =
        runBlocking {
            val venueOrdersRepository: VenueOrdersRepository = mockk()
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier =
                notifierWithActivity(
                    venueOrdersRepository = venueOrdersRepository,
                    staffCallRepository = staffCallRepository,
                )
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery { venueOrdersRepository.loadOrderDetail(1L, 2L) } returns orderDetail(tabId = 91L)
            coEvery {
                staffCallRepository.listOrderActivity(1L, 2L, 8L, 5)
            } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 8L,
                        reason = StaffCallReason.COME,
                        comment = "Подойдите",
                        status = StaffCallStatus.NEW,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                        tabId = null,
                        guestDisplayName = "Максим",
                    ),
                )
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(orderId = 2L, venueId = 1L, chatId = 777L, messageId = 55L)
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.tryClaimAndEnqueueOrderMessage(
                    -1_000_000_000_008L,
                    2L,
                    1L,
                    777L,
                    "editMessageText",
                    capture(payloadSlot),
                    staffCallId = 8L,
                )
            } returns StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyStaffCallNow(
                    StaffCallNotification(
                        venueId = 1L,
                        staffCallId = 8L,
                        tableLabel = "7",
                        reason = StaffCallReason.COME,
                        comment = "Подойдите",
                        tableSessionId = 90L,
                        orderId = 2L,
                        guestDisplayName = "Максим",
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🚨 Новый вызов персонала: Консультация"), payload)
            assertTrue(payload.contains("Подойдите"), payload)
            assertTrue(payload.contains("✅ Принять вызов"), payload)
            assertTrue(payload.contains("sc_call_ack:1:8"), payload)
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any()) }
        }

    @Test
    fun `multiple active order activities omit ambiguous staff call buttons`() =
        runBlocking {
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier = notifierWithActivity(staffCallRepository = staffCallRepository)
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery {
                staffCallRepository.listOrderActivity(1L, 2L, null, 5)
            } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 6L,
                        reason = StaffCallReason.BILL,
                        comment = null,
                        status = StaffCallStatus.NEW,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                        tabId = 91L,
                        paymentMethod = BillPaymentMethod.CARD,
                        tabDisplayLabel = "Личный счёт",
                    ),
                    StaffOrderActivityItem(
                        staffCallId = 8L,
                        reason = StaffCallReason.COME,
                        comment = null,
                        status = StaffCallStatus.NEW,
                        createdAt = Instant.parse("2026-06-05T12:36:00Z"),
                    ),
                )
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(orderId = 2L, venueId = 1L, chatId = 777L, messageId = 55L)
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.enqueueOrderMessage(2L, 1L, 777L, "editMessageText", capture(payloadSlot))
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.STATUS_UPDATED,
                        status = OrderWorkflowStatus.NEW,
                        actionBatchId = 10L,
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 3_000,
                                finalPayableTotalMinor = 3_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            batchId = 10L,
                                            name = "Чай",
                                            lineGrossMinor = 3_000,
                                            linePayableMinor = 3_000,
                                        ),
                                    ),
                            ),
                        batches =
                            listOf(
                                StaffOrderBatchLiveBlock(
                                    batchId = 10L,
                                    label = "Основной заказ",
                                    status = OrderWorkflowStatus.NEW,
                                    comment = null,
                                    tabId = 91L,
                                ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🧾 Запрос счёта: Личный счёт"), payload)
            assertTrue(payload.contains("🚨 Новый вызов персонала: Консультация"), payload)
            assertFalse(payload.contains("sc_call_ack:1:6"), payload)
            assertFalse(payload.contains("sc_call_ack:1:8"), payload)
            assertTrue(payload.contains("sc_ob_a:1:10"), payload)
        }

    @Test
    fun `acked bill request omits done button when close bill action is available`() =
        runBlocking {
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier = notifierWithActivity(staffCallRepository = staffCallRepository)
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery {
                staffCallRepository.listOrderActivity(1L, 2L, null, 5)
            } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 6L,
                        reason = StaffCallReason.BILL,
                        comment = null,
                        status = StaffCallStatus.ACK,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                        tabId = 91L,
                        paymentMethod = BillPaymentMethod.CASH,
                        tabDisplayLabel = "Личный счёт",
                    ),
                )
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(orderId = 2L, venueId = 1L, chatId = 777L, messageId = 55L)
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.enqueueOrderMessage(2L, 1L, 777L, "editMessageText", capture(payloadSlot))
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.STATUS_UPDATED,
                        status = OrderWorkflowStatus.DELIVERED,
                        actionBatchId = 10L,
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 3_000,
                                finalPayableTotalMinor = 3_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            batchId = 10L,
                                            name = "Чай",
                                            lineGrossMinor = 3_000,
                                            linePayableMinor = 3_000,
                                        ),
                                    ),
                            ),
                        batches =
                            listOf(
                                StaffOrderBatchLiveBlock(
                                    batchId = 10L,
                                    label = "Основной заказ",
                                    status = OrderWorkflowStatus.DELIVERED,
                                    comment = null,
                                    tabId = 91L,
                                ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🧾 Запрос счёта: Личный счёт"), payload)
            assertTrue(payload.contains("💵 Наличными"), payload)
            assertTrue(payload.contains("🧾 Закрыть счёт"), payload)
            assertTrue(payload.contains("sc_oc_ask:1:2:a"), payload)
            assertFalse(payload.contains("sc_call_done:1:6"), payload)
            assertFalse(payload.contains("Счёт вынесен"), payload)
        }

    @Test
    fun `acked generic staff call keeps done button on live order card`() =
        runBlocking {
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier = notifierWithActivity(staffCallRepository = staffCallRepository)
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery {
                staffCallRepository.listOrderActivity(1L, 2L, null, 5)
            } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 8L,
                        reason = StaffCallReason.COME,
                        comment = "Подойдите",
                        status = StaffCallStatus.ACK,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                    ),
                )
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(orderId = 2L, venueId = 1L, chatId = 777L, messageId = 55L)
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.enqueueOrderMessage(2L, 1L, 777L, "editMessageText", capture(payloadSlot))
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.STATUS_UPDATED,
                        status = OrderWorkflowStatus.ACCEPTED,
                        actionBatchId = 10L,
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 3_000,
                                finalPayableTotalMinor = 3_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            batchId = 10L,
                                            name = "Чай",
                                            lineGrossMinor = 3_000,
                                            linePayableMinor = 3_000,
                                        ),
                                    ),
                            ),
                        batches =
                            listOf(
                                StaffOrderBatchLiveBlock(
                                    batchId = 10L,
                                    label = "Основной заказ",
                                    status = OrderWorkflowStatus.ACCEPTED,
                                    comment = null,
                                    tabId = 91L,
                                ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🛎️ Вызов в работе: Консультация"), payload)
            assertTrue(payload.contains("✅ Выполнено"), payload)
            assertTrue(payload.contains("sc_call_done:1:8"), payload)
        }

    @Test
    fun `staff call callback edits only the bound live order card`() =
        runBlocking {
            val venueOrdersRepository: VenueOrdersRepository = mockk()
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier = notifierWithActivity(venueOrdersRepository, staffCallRepository)
            coEvery { notificationRepository.findOrderMessage(2L) } returns StaffChatOrderMessage(2L, 1L, 777L, 55L)
            coEvery { venueOrdersRepository.loadOrderDetail(1L, 2L) } returns orderDetail(tabId = 91L)
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery { staffCallRepository.listOrderActivity(1L, 2L, 8L, 5) } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 8L,
                        reason = StaffCallReason.COME,
                        comment = null,
                        status = StaffCallStatus.ACK,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                    ),
                )
            val payload = slot<String>()
            coEvery {
                notificationRepository.enqueueOrderMessage(2L, 1L, 777L, "editMessageText", capture(payload))
            } returns true

            assertEquals(null, notifier.refreshOrderActivityCardNow(1L, 2L, 8L, expectedCardMessageId = 56L))
            coVerify(exactly = 0) { venueOrdersRepository.loadOrderDetail(1L, 2L) }
            coVerify(exactly = 0) { notificationRepository.enqueueOrderMessage(any(), any(), any(), any(), any()) }

            assertEquals(
                StaffChatNotificationResult.SENT_OR_QUEUED,
                notifier.refreshOrderActivityCardNow(1L, 2L, 8L, expectedCardMessageId = 55L),
            )
            assertTrue(payload.captured.contains("\"message_id\":55"), payload.captured)
            assertTrue(payload.captured.contains("Вызов в работе"), payload.captured)
            assertTrue(payload.captured.contains("sc_call_done:1:8"), payload.captured)
        }

    @Test
    fun `completed generic staff calls are omitted from live order activity section`() {
        val text =
            buildStaffOrderLiveMessageText(
                venueName = "Venue",
                tableLabel = "7",
                displayNumber = 12,
                status = OrderWorkflowStatus.ACCEPTED,
                bill =
                    billSnapshot(
                        grossTotalMinor = 3_000,
                        finalPayableTotalMinor = 3_000,
                        activeItems =
                            listOf(
                                activeItemSnapshot(
                                    name = "Чай",
                                    lineGrossMinor = 3_000,
                                    linePayableMinor = 3_000,
                                ),
                            ),
                    ),
                activities =
                    listOf(
                        StaffOrderActivityBlock(
                            staffCallId = 8L,
                            reason = StaffCallReason.COALS,
                            status = StaffCallStatus.DONE,
                            comment = "Уже заменили",
                            accountLabel = null,
                            paymentMethod = null,
                            billTotalMinor = null,
                            billCurrency = null,
                            guestDisplayName = "Максим",
                        ),
                        StaffOrderActivityBlock(
                            staffCallId = 9L,
                            reason = StaffCallReason.COME,
                            status = StaffCallStatus.CANCELLED,
                            comment = "Отменено",
                            accountLabel = null,
                            paymentMethod = null,
                            billTotalMinor = null,
                            billCurrency = null,
                            guestDisplayName = "Максим",
                        ),
                    ),
                updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
            )

        assertFalse(text.contains("Оперативно"), text)
        assertFalse(text.contains("Уже заменили"), text)
        assertFalse(text.contains("Отменено"), text)
        assertFalse(text.contains("✅ Выполнено: Заменить угли"), text)
    }

    @Test
    fun `new generic staff call after completed one shows new marker and ack button`() =
        runBlocking {
            val staffCallRepository: StaffCallRepository = mockk()
            val notifier = notifierWithActivity(staffCallRepository = staffCallRepository)
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery {
                staffCallRepository.listOrderActivity(1L, 2L, null, 5)
            } returns
                listOf(
                    StaffOrderActivityItem(
                        staffCallId = 7L,
                        reason = StaffCallReason.COALS,
                        comment = "Уже заменили",
                        status = StaffCallStatus.DONE,
                        createdAt = Instant.parse("2026-06-05T12:30:00Z"),
                    ),
                    StaffOrderActivityItem(
                        staffCallId = 8L,
                        reason = StaffCallReason.COME,
                        comment = "Подойдите",
                        status = StaffCallStatus.NEW,
                        createdAt = Instant.parse("2026-06-05T12:35:00Z"),
                    ),
                )
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(orderId = 2L, venueId = 1L, chatId = 777L, messageId = 55L)
            val payloadSlot = slot<String>()
            coEvery {
                notificationRepository.enqueueOrderMessage(2L, 1L, 777L, "editMessageText", capture(payloadSlot))
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.STATUS_UPDATED,
                        status = OrderWorkflowStatus.ACCEPTED,
                        actionBatchId = 10L,
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 3_000,
                                finalPayableTotalMinor = 3_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            batchId = 10L,
                                            name = "Чай",
                                            lineGrossMinor = 3_000,
                                            linePayableMinor = 3_000,
                                        ),
                                    ),
                            ),
                        batches =
                            listOf(
                                StaffOrderBatchLiveBlock(
                                    batchId = 10L,
                                    label = "Основной заказ",
                                    status = OrderWorkflowStatus.ACCEPTED,
                                    comment = null,
                                    tabId = 91L,
                                ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("🚨 Новый вызов персонала: Консультация"), payload)
            assertTrue(payload.contains("Подойдите"), payload)
            assertTrue(payload.contains("✅ Принять вызов"), payload)
            assertTrue(payload.contains("sc_call_ack:1:8"), payload)
            assertFalse(payload.contains("Уже заменили"), payload)
            assertFalse(payload.contains("sc_call_done:1:7"), payload)
        }

    @Test
    fun `bill update notification edits live staff chat message with current discounted total`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    messageId = 55L,
                )
            coEvery {
                notificationRepository.enqueueOrderMessage(
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "editMessageText",
                    payloadJson = capture(payloadSlot),
                )
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.MANUAL_DISCOUNT,
                        status = OrderWorkflowStatus.ACCEPTED,
                        actionBatchId = 10L,
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 20_000,
                                manualDiscountTotalMinor = 2_000,
                                finalPayableTotalMinor = 18_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            name = "Авторский кальян",
                                            lineGrossMinor = 20_000,
                                            manualDiscountMinor = 2_000,
                                            linePayableMinor = 18_000,
                                            discountPercent = 10,
                                        ),
                                    ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Заказ №12"), payload)
            assertTrue(payload.contains("\"message_id\":55"), payload)
            assertTrue(payload.contains("Стол: 7"), payload)
            assertTrue(payload.contains("Статус: принят"), payload)
            assertTrue(payload.contains("Изменение: скидка заведения"), payload)
            assertTrue(payload.contains("Авторский кальян ×1 — 180 ₽"), payload)
            assertTrue(payload.contains("Сумма до скидок: 200 ₽"), payload)
            assertTrue(payload.contains("Скидка заведения: −20 ₽"), payload)
            assertTrue(payload.contains("К оплате: 180 ₽"), payload)
            assertTrue(payload.contains("Обновлено: 05.06.2026 15:34"), payload)
            assertFalse(payload.contains("UTC"), payload)
            coVerify { notificationRepository.enqueueOrderMessage(2L, 1L, 777L, "editMessageText", any()) }
            coVerify(exactly = 0) { notificationRepository.enqueue(777L, "sendMessage", any()) }
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any()) }
        }

    @Test
    fun `bill update notification renders pending shift extension block and staff chat actions`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    messageId = 55L,
                )
            coEvery {
                notificationRepository.enqueueOrderMessage(
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "editMessageText",
                    payloadJson = capture(payloadSlot),
                )
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.SHIFT_EXTENSION_REQUESTED,
                        status = OrderWorkflowStatus.ACCEPTED,
                        actionBatchId = 10L,
                        pendingShiftExtension =
                            pendingShiftExtension(
                                requestId = 501L,
                                orderId = 2L,
                                tableSessionId = 90L,
                                tabId = 91L,
                            ),
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 20_000,
                                finalPayableTotalMinor = 20_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            name = "Авторский кальян",
                                            lineGrossMinor = 20_000,
                                            linePayableMinor = 20_000,
                                        ),
                                    ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("⏳ Запрос на продление работы заведения"), payload)
            assertTrue(payload.contains("На 1 час — 3 000 ₽"), payload)
            assertTrue(payload.contains("Гость ожидает подтверждения"), payload)
            assertTrue(payload.contains("✅ Подтвердить продление"), payload)
            assertTrue(payload.contains("❌ Отказать в продлении"), payload)
            assertTrue(payload.contains("sc_se_a:1:501"), payload)
            assertTrue(payload.contains("sc_se_r:1:501"), payload)
            assertTrue(payload.contains("Изменение: запрос на продление работы"), payload)
        }

    @Test
    fun `live order message separates main order and doporder blocks`() {
        val text =
            buildStaffOrderLiveMessageText(
                venueName = "Venue",
                tableLabel = "7",
                displayNumber = 12,
                status = OrderWorkflowStatus.NEW,
                bill =
                    billSnapshot(
                        grossTotalMinor = 30_000,
                        finalPayableTotalMinor = 30_000,
                        activeItems =
                            listOf(
                                activeItemSnapshot(
                                    batchId = 10L,
                                    batchLabel = "Основной заказ",
                                    name = "Авторский кальян",
                                    lineGrossMinor = 20_000,
                                    linePayableMinor = 20_000,
                                ),
                                activeItemSnapshot(
                                    batchId = 11L,
                                    batchLabel = "Дозаказ №1",
                                    name = "Чай",
                                    lineGrossMinor = 10_000,
                                    linePayableMinor = 10_000,
                                ),
                            ),
                    ),
                batches =
                    listOf(
                        StaffOrderBatchLiveBlock(
                            batchId = 10L,
                            label = "Основной заказ",
                            status = OrderWorkflowStatus.DELIVERED,
                            comment = "Без мяты",
                        ),
                        StaffOrderBatchLiveBlock(
                            batchId = 11L,
                            label = "Дозаказ №1",
                            status = OrderWorkflowStatus.NEW,
                            comment = null,
                        ),
                    ),
                updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
            )

        assertTrue(text.contains("Основной заказ — доставлен"), text)
        assertTrue(text.contains("Комментарий: Без мяты"), text)
        assertTrue(text.contains("Авторский кальян ×1 — 200 ₽"), text)
        assertTrue(text.contains("Дозаказ №1 — новый"), text)
        assertTrue(text.contains("🆕 Дозаказ №1 ожидает принятия"), text)
        assertTrue(text.contains("Чай ×1 — 100 ₽"), text)
        assertTrue(text.contains("К оплате: 300 ₽"), text)
    }

    @Test
    fun `live order message renders selected item option`() {
        val text =
            buildStaffOrderLiveMessageText(
                venueName = "Venue",
                tableLabel = "7",
                displayNumber = 12,
                status = OrderWorkflowStatus.NEW,
                bill =
                    billSnapshot(
                        grossTotalMinor = 130_000,
                        finalPayableTotalMinor = 130_000,
                        activeItems =
                            listOf(
                                activeItemSnapshot(
                                    name = "Авторский кальян",
                                    selectedOption =
                                        OrderBillSelectedOptionSnapshot(
                                            optionId = 301L,
                                            name = "Ягодный микс",
                                            priceDeltaMinor = 30_000,
                                        ),
                                    lineGrossMinor = 130_000,
                                    linePayableMinor = 130_000,
                                ),
                            ),
                    ),
                batches = emptyList(),
                updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
            )

        assertTrue(text.contains("Авторский кальян · Ягодный микс ×1 — 1 300 ₽"), text)
    }

    @Test
    fun `live order notification targets new doporder action when main order is delivered`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            val payloadSlot = slot<String>()
            coEvery { notificationRepository.findOrderMessage(2L) } returns
                StaffChatOrderMessage(
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    messageId = 55L,
                )
            coEvery {
                notificationRepository.enqueueOrderMessage(
                    orderId = 2L,
                    venueId = 1L,
                    chatId = 777L,
                    method = "editMessageText",
                    payloadJson = capture(payloadSlot),
                )
            } returns true

            val result =
                notifier.notifyBillUpdatedNow(
                    StaffBillUpdatedNotification(
                        venueId = 1L,
                        orderId = 2L,
                        displayNumber = 12,
                        tableLabel = "7",
                        change = StaffBillUpdateChange.STATUS_UPDATED,
                        status = OrderWorkflowStatus.NEW,
                        actionBatchId = 11L,
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        bill =
                            billSnapshot(
                                grossTotalMinor = 30_000,
                                finalPayableTotalMinor = 30_000,
                                activeItems =
                                    listOf(
                                        activeItemSnapshot(
                                            batchId = 10L,
                                            batchLabel = "Основной заказ",
                                            name = "Авторский кальян",
                                            lineGrossMinor = 20_000,
                                            linePayableMinor = 20_000,
                                        ),
                                        activeItemSnapshot(
                                            batchId = 11L,
                                            batchLabel = "Дозаказ №1",
                                            name = "Чай",
                                            lineGrossMinor = 10_000,
                                            linePayableMinor = 10_000,
                                        ),
                                    ),
                            ),
                        batches =
                            listOf(
                                StaffOrderBatchLiveBlock(
                                    batchId = 10L,
                                    label = "Основной заказ",
                                    status = OrderWorkflowStatus.DELIVERED,
                                    comment = null,
                                ),
                                StaffOrderBatchLiveBlock(
                                    batchId = 11L,
                                    label = "Дозаказ №1",
                                    status = OrderWorkflowStatus.NEW,
                                    comment = null,
                                ),
                            ),
                    ),
                )

            assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, result)
            val payload = payloadSlot.captured
            assertTrue(payload.contains("Основной заказ — доставлен"), payload)
            assertTrue(payload.contains("Дозаказ №1 — новый"), payload)
            assertTrue(payload.contains("✅ Принять дозаказ №1"), payload)
            assertTrue(payload.contains("sc_ob_a:1:11"), payload)
            assertFalse(payload.contains("✅ Принять основной заказ"), payload)
        }

    @Test
    fun `bill update notification describes exclusion and restore with current totals`() {
        val excludedText =
            buildStaffBillUpdatedNotificationText(
                venueName = "Venue",
                tableLabel = "3",
                displayNumber = 15,
                change = StaffBillUpdateChange.ITEM_EXCLUDED,
                bill =
                    billSnapshot(
                        grossTotalMinor = 0,
                        excludedTotalMinor = 5_000,
                        finalPayableTotalMinor = 0,
                        activeItems = emptyList(),
                        excludedItems =
                            listOf(
                                excludedItemSnapshot(
                                    name = "Чай",
                                    lineGrossMinor = 5_000,
                                    reason = "Комплимент",
                                ),
                            ),
                    ),
            )
        val restoredText =
            buildStaffBillUpdatedNotificationText(
                venueName = "Venue",
                tableLabel = "3",
                displayNumber = 15,
                change = StaffBillUpdateChange.ITEM_RESTORED,
                bill =
                    billSnapshot(
                        grossTotalMinor = 5_000,
                        finalPayableTotalMinor = 5_000,
                        activeItems =
                            listOf(
                                activeItemSnapshot(
                                    name = "Чай",
                                    lineGrossMinor = 5_000,
                                    linePayableMinor = 5_000,
                                ),
                            ),
                    ),
            )

        assertTrue(excludedText.contains("Изменение: позиция исключена"), excludedText)
        assertTrue(excludedText.contains("• нет активных позиций"), excludedText)
        assertTrue(excludedText.contains("Чай ×1 — 50 ₽; причина: Комплимент"), excludedText)
        assertTrue(excludedText.contains("Исключено: −50 ₽"), excludedText)
        assertTrue(excludedText.contains("К оплате: 0 ₽"), excludedText)
        assertTrue(restoredText.contains("Изменение: позиция восстановлена"), restoredText)
        assertTrue(restoredText.contains("Чай ×1 — 50 ₽"), restoredText)
        assertTrue(restoredText.contains("К оплате: 50 ₽"), restoredText)
    }

    @Test
    fun `notifyNewBatch skips linked chat when order notifications are disabled`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns
                VenueSettings(
                    venueId = 1L,
                    notifyOrdersEnabled = false,
                    notifyStaffCallsEnabled = true,
                    notifyCancellationsEnabled = true,
                    timezone = null,
                )
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            coEvery { notificationRepository.tryClaimAndEnqueue(10L, 777L, "sendMessage", any()) } returns
                StaffChatNotificationClaim.CLAIMED

            val result =
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 2L,
                        batchId = 10L,
                        tableLabel = "1",
                        itemsSummary = "Tea x1",
                        comment = null,
                    ),
                )

            assertEquals(StaffChatNotificationResult.SKIPPED_DISABLED, result)
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(10L, 777L, "sendMessage", any()) }
        }

    @Test
    fun `settings read failure queues neither a live order card nor a standalone call`() =
        runBlocking {
            coEvery { venueRepository.findVenueById(1L) } returns VenueShort(1L, "Venue", 777L)
            coEvery { venueSettingsRepository.find(1L) } throws DatabaseUnavailableException()

            assertEquals(
                StaffChatNotificationResult.FAILED_ENQUEUE,
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 2L,
                        batchId = 10L,
                        tableLabel = "1",
                        itemsSummary = null,
                        comment = null,
                        status = OrderWorkflowStatus.NEW,
                        bill = orderDetail(tabId = 91L).toOrderBillSnapshot(),
                        updatedAt = Instant.parse("2026-06-05T12:35:00Z"),
                    ),
                ),
            )
            assertEquals(
                StaffChatNotificationResult.FAILED_ENQUEUE,
                notifier.notifyStaffCallNow(
                    StaffCallNotification(
                        venueId = 1L,
                        staffCallId = 8L,
                        tableLabel = "7",
                        reason = StaffCallReason.COME,
                        comment = null,
                        tableSessionId = 90L,
                    ),
                ),
            )
            coVerify(exactly = 0) { notificationRepository.findOrderMessage(any()) }
            coVerify(exactly = 0) { notificationRepository.tryClaimAndEnqueue(any(), any(), any(), any()) }
        }

    @Test
    fun `notifyNewBatch returns failed enqueue when atomic claim and enqueue fails`() =
        runBlocking {
            coEvery { venueSettingsRepository.find(1L) } returns null
            coEvery { venueRepository.findVenueById(1L) } returns
                VenueShort(
                    id = 1L,
                    name = "Venue",
                    staffChatId = 777L,
                )
            coEvery { notificationRepository.tryClaimAndEnqueue(10L, 777L, "sendMessage", any()) } returns
                StaffChatNotificationClaim.ERROR

            val result =
                notifier.notifyNewBatchNow(
                    NewBatchNotification(
                        venueId = 1L,
                        orderId = 2L,
                        batchId = 10L,
                        tableLabel = "1",
                        itemsSummary = "Tea x1",
                        comment = null,
                    ),
                )

            assertEquals(StaffChatNotificationResult.FAILED_ENQUEUE, result)
        }

    private fun notifierWithActivity(
        venueOrdersRepository: VenueOrdersRepository? = null,
        staffCallRepository: StaffCallRepository? = null,
    ): StaffChatNotifier =
        StaffChatNotifier(
            venueRepository = venueRepository,
            notificationRepository = notificationRepository,
            venueSettingsRepository = venueSettingsRepository,
            isTelegramActive = { true },
            trafficPolicy = trafficPolicy,
            scope = CoroutineScope(Dispatchers.Unconfined),
            venueOrdersRepository = venueOrdersRepository,
            staffCallRepository = staffCallRepository,
        )

    private fun orderDetail(
        orderId: Long = 2L,
        tabId: Long = 91L,
    ): OrderDetail =
        OrderDetail(
            orderId = orderId,
            venueId = 1L,
            tableId = 11L,
            tableNumber = 7,
            status = OrderWorkflowStatus.NEW,
            createdAt = Instant.parse("2026-06-05T12:30:00Z"),
            updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
            displayNumber = 12,
            batches =
                listOf(
                    OrderBatchDetail(
                        batchId = 10L,
                        tabId = tabId,
                        tabType = "PERSONAL",
                        tabOwnerUserId = 501L,
                        status = OrderWorkflowStatus.NEW,
                        source = "MINIAPP",
                        comment = null,
                        createdAt = Instant.parse("2026-06-05T12:30:00Z"),
                        updatedAt = Instant.parse("2026-06-05T12:34:00Z"),
                        rejectedReasonCode = null,
                        rejectedReasonText = null,
                        authorUserId = 501L,
                        guestDisplayName = "Максим",
                        items =
                            listOf(
                                OrderBatchItemDetail(
                                    batchItemId = 100L,
                                    itemId = 200L,
                                    name = "Чай",
                                    qty = 2,
                                    priceMinor = 1_500L,
                                    currency = "RUB",
                                ),
                            ),
                    ),
                ),
        )

    private fun billSnapshot(
        grossTotalMinor: Long,
        manualDiscountTotalMinor: Long = 0,
        excludedTotalMinor: Long = 0,
        finalPayableTotalMinor: Long,
        activeItems: List<OrderBillActiveItemSnapshot>,
        excludedItems: List<OrderBillExcludedItemSnapshot> = emptyList(),
    ): OrderBillSnapshot =
        OrderBillSnapshot(
            grossTotalMinor = grossTotalMinor,
            manualDiscountTotalMinor = manualDiscountTotalMinor,
            promoDiscountTotalMinor = 0,
            loyaltyDiscountTotalMinor = 0,
            excludedTotalMinor = excludedTotalMinor,
            canceledTotalMinor = 0,
            rejectedTotalMinor = 0,
            finalPayableTotalMinor = finalPayableTotalMinor,
            currency = "RUB",
            activeItems = activeItems,
            promoDiscounts = emptyList(),
            loyaltyDiscounts = emptyList(),
            excludedItems = excludedItems,
        )

    private fun activeItemSnapshot(
        batchId: Long = 1L,
        batchLabel: String = "Основной заказ",
        name: String,
        selectedOption: OrderBillSelectedOptionSnapshot? = null,
        lineGrossMinor: Long,
        manualDiscountMinor: Long = 0,
        linePayableMinor: Long,
        discountPercent: Int? = null,
    ): OrderBillActiveItemSnapshot =
        OrderBillActiveItemSnapshot(
            batchId = batchId,
            batchLabel = batchLabel,
            batchItemId = 10L,
            itemId = 20L,
            name = name,
            qty = 1,
            selectedOption = selectedOption,
            lineGrossMinor = lineGrossMinor,
            manualDiscountMinor = manualDiscountMinor,
            promoDiscountMinor = 0,
            linePayableMinor = linePayableMinor,
            currency = "RUB",
            discountPercent = discountPercent,
        )

    private fun pendingShiftExtension(
        requestId: Long,
        orderId: Long,
        tableSessionId: Long,
        tabId: Long,
    ): OrderPendingShiftExtension =
        OrderPendingShiftExtension(
            requestId = requestId,
            orderId = orderId,
            tableSessionId = tableSessionId,
            tabId = tabId,
            tableId = 11L,
            tableNumber = 7,
            durationMinutes = 60,
            priceMinor = 300_000,
            currency = "RUB",
            requestedAt = Instant.parse("2026-06-05T12:30:00Z"),
            status = "pending",
        )

    private fun excludedItemSnapshot(
        name: String,
        lineGrossMinor: Long,
        reason: String,
    ): OrderBillExcludedItemSnapshot =
        OrderBillExcludedItemSnapshot(
            batchId = 1L,
            batchLabel = "Основной заказ",
            batchItemId = 10L,
            itemId = 20L,
            name = name,
            qty = 1,
            lineGrossMinor = lineGrossMinor,
            currency = "RUB",
            status = "excluded",
            reason = reason,
        )
}
