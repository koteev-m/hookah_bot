package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.analytics.AnalyticsChannel
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_AUDIT_SOURCE_TELEGRAM_STAFF_CHAT
import com.hookah.platform.backend.miniapp.venue.appendStaffCallStatusAuditBestEffort
import com.hookah.platform.backend.miniapp.venue.dashboard.dashboardOrder
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.module
import com.hookah.platform.backend.telegram.db.BindResult
import com.hookah.platform.backend.telegram.db.STAFF_CALL_CLAIM_OFFSET
import com.hookah.platform.backend.telegram.db.STAFF_CALL_TELEGRAM_NO_CHANGE
import com.hookah.platform.backend.telegram.db.StaffCallDeliveryError
import com.hookah.platform.backend.telegram.db.StaffCallDeliveryStatus
import com.hookah.platform.backend.telegram.db.StaffCallNotificationHistoryRepository
import com.hookah.platform.backend.telegram.db.StaffCallNotificationPage
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.StaffCallStatus
import com.hookah.platform.backend.telegram.db.StaffChatNotificationClaim
import com.hookah.platform.backend.telegram.db.StaffChatNotificationRepository
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import com.hookah.platform.backend.telegram.db.UnlinkResult
import com.hookah.platform.backend.telegram.db.VenueNotificationSetting
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.telegram.db.staffCallOutboxKey
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import org.slf4j.LoggerFactory
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class StaffCallNotificationHistoryTest {
    @Test
    fun `delivery history observes real claims policy and outbox worker without leaking message data`() =
        runBlocking<Unit> {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venueId, tables) = seedSeating(ds)
                val chat = -99117L
                val venues = VenueRepository(ds)
                assertTrue(venues.bindStaffChat(venueId, chat, OWNER) is BindResult.Success)
                val policy = TelegramTrafficPolicy.product()
                val notifications = StaffChatNotificationRepository(ds, policy)
                val settings = VenueSettingsRepository(ds)
                val notifier =
                    StaffChatNotifier(
                        venues,
                        notifications,
                        settings,
                        { true },
                        policy,
                        scope = CoroutineScope(Dispatchers.Unconfined),
                    )
                val diagnostics = StaffCallNotificationHistoryRepository(ds)
                val api = mockk<TelegramApiClient>()
                var now = Instant.now().plusSeconds(2)
                val worker =
                    TelegramOutboxWorker(
                        repository = TelegramOutboxRepository(ds, policy),
                        apiClientProvider = { api },
                        json = Json,
                        rateLimiter = TelegramRateLimiter { },
                        config = TelegramOutboxConfig(batchSize = 1, maxConcurrency = 1, maxAttempts = 2),
                        scope = CoroutineScope(Dispatchers.Unconfined),
                        nowProvider = { now },
                    )

                fun call(reason: String = "COALS"): Long =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO staff_calls(venue_id,table_id,created_by_user_id,reason,status,comment) " +
                                "VALUES (?,?,1003,?,'NEW','private guest comment')",
                            venueId,
                            tables.first(),
                            reason,
                        )
                    }

                suspend fun entry(id: Long) = diagnostics.page(venueId, OWNER, null).items.single { it.callId == id }

                suspend fun notify(id: Long) =
                    notifier.notifyStaffCallNow(
                        StaffCallNotification(venueId, id, "1", StaffCallReason.COALS, null, null),
                    )

                val legacy = call()
                assertEquals(StaffCallDeliveryStatus.UNKNOWN, entry(legacy).deliveryStatus)
                settings.setNotification(venueId, VenueNotificationSetting.STAFF_CALLS, false)
                val skipped = call()
                assertEquals(StaffChatNotificationResult.SKIPPED_DISABLED, notify(skipped))
                assertEquals(StaffCallDeliveryStatus.POLICY_SKIPPED, entry(skipped).deliveryStatus)
                coVerify(exactly = 0) { api.dispatchOutbox(any(), any(), any()) }

                settings.setNotification(venueId, VenueNotificationSetting.STAFF_CALLS, true)
                val sent = call()
                assertEquals(StaffChatNotificationResult.SENT_OR_QUEUED, notify(sent))
                assertEquals(StaffChatNotificationResult.SKIPPED_DUPLICATE, notify(sent))
                assertEquals(StaffCallDeliveryStatus.QUEUED, entry(sent).deliveryStatus)
                coEvery { api.dispatchOutbox(chat, "sendMessage", any()) } returnsMany
                    listOf(
                        TelegramCallResult.Failure(429, "raw Telegram response", 3),
                        TelegramCallResult.Success(JsonNull),
                    )
                worker.processOnce()
                assertEquals(StaffCallDeliveryStatus.RETRY_PENDING, entry(sent).deliveryStatus)
                assertEquals(StaffCallDeliveryError.RATE_LIMIT, entry(sent).errorCategory)
                worker.processOnce()
                coVerify(exactly = 1) { api.dispatchOutbox(chat, "sendMessage", any()) }
                now = now.plusSeconds(4)
                worker.processOnce()
                assertEquals(StaffCallDeliveryStatus.TELEGRAM_ACCEPTED, entry(sent).deliveryStatus)
                assertNull(entry(sent).callback)

                val repo = StaffCallRepository(ds)
                val audit = AuditLogRepository(ds)

                // The callback path uses this same state transition and audits only an applied result.
                suspend fun ack() =
                    assertNotNull(
                        repo.ackStaffCall(venueId, sent, STAFF, AnalyticsChannel.TELEGRAM, staffChatId = chat),
                    )
                val applied = ack()
                val replay = ack()
                assertTrue(applied.applied)
                assertFalse(replay.applied)
                for (result in listOf(applied, replay)) {
                    appendStaffCallStatusAuditBestEffort(
                        audit,
                        STAFF,
                        venueId,
                        STAFF_CALL_AUDIT_SOURCE_TELEGRAM_STAFF_CHAT,
                        StaffCallStatus.NEW,
                        result,
                        LoggerFactory.getLogger(javaClass),
                    )
                }
                assertEquals("ACK_APPLIED", entry(sent).callback?.status)
                assertEquals(StaffCallDeliveryStatus.TELEGRAM_ACCEPTED, entry(sent).deliveryStatus)

                val bill = call("BILL")
                notifier.notifyBillRequestNow(
                    StaffBillRequestNotification(
                        venueId, bill, "1", 52L, "Заказ №52", "Общий", 0, "RUB", BillPaymentMethod.CARD,
                    ),
                )
                coEvery { api.dispatchOutbox(chat, "sendMessage", any()) } returns
                    TelegramCallResult.Failure(403, "raw private token", null)
                worker.processOnce()
                assertEquals("BILL_REQUEST", entry(bill).kind)
                assertEquals(StaffCallDeliveryStatus.FAILED, entry(bill).deliveryStatus)
                assertEquals(StaffCallDeliveryError.TELEGRAM_REJECTED, entry(bill).errorCategory)

                val uncertain = call()
                notify(uncertain)
                coEvery { api.dispatchOutbox(chat, "sendMessage", any()) } returns
                    TelegramCallResult.Failure(null, null, null)
                worker.processOnce()
                now = now.plusSeconds(10)
                worker.processOnce()
                assertEquals(StaffCallDeliveryStatus.UNKNOWN, entry(uncertain).deliveryStatus)

                val unchanged = call("BILL")
                val orderId = ds.connection.use { it.dashboardOrder(venueId, tables.first()) }
                assertTrue(notifications.upsertOrderMessage(orderId, venueId, chat, 55))
                assertEquals(
                    StaffChatNotificationClaim.CLAIMED,
                    notifications.tryClaimAndEnqueueOrderMessage(
                        notificationKey = STAFF_CALL_CLAIM_OFFSET - unchanged,
                        orderId = orderId,
                        venueId = venueId,
                        chatId = chat,
                        method = "editMessageText",
                        payloadJson = """{"chat_id":$chat,"message_id":55,"text":"card"}""",
                        staffCallId = unchanged,
                    ),
                )
                coEvery { api.dispatchOutbox(chat, "editMessageText", any()) } returns
                    TelegramCallResult.Failure(400, "Bad Request: message is not modified", null)
                worker.processOnce()
                assertEquals(StaffCallDeliveryStatus.UNKNOWN, entry(unchanged).deliveryStatus)
                coVerify(exactly = 1) { api.dispatchOutbox(chat, "editMessageText", any()) }

                val pending = call()
                notify(pending)
                assertTrue(venues.unlinkStaffChatByVenueId(venueId, OWNER) is UnlinkResult.Success)
                assertTrue(venues.bindStaffChat(venueId, chat - 1, OWNER) is BindResult.Success)
                assertFailsWith<ForbiddenException> {
                    repo.ackStaffCall(venueId, pending, STAFF, AnalyticsChannel.TELEGRAM, staffChatId = chat)
                }
                assertFailsWith<ForbiddenException> {
                    repo.ackStaffCall(venueId, pending, STAFF, AnalyticsChannel.TELEGRAM, staffChatId = STAFF)
                }
                ds.connection.use {
                    it.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=?", venueId, STAFF)
                }
                assertFailsWith<ForbiddenException> {
                    repo.ackStaffCall(venueId, pending, STAFF, AnalyticsChannel.TELEGRAM, staffChatId = chat - 1)
                }
                assertNull(entry(pending).callback)
                assertEquals(StaffCallDeliveryStatus.POLICY_SKIPPED, entry(pending).deliveryStatus)
                assertEquals(StaffCallDeliveryStatus.TELEGRAM_ACCEPTED, entry(sent).deliveryStatus)
                assertEquals(StaffCallDeliveryStatus.UNKNOWN, entry(uncertain).deliveryStatus)
                val data = Json.encodeToString(diagnostics.page(venueId, OWNER, null))
                val privateFields =
                    listOf(chat.toString(), "raw private token", "private guest comment", "payload", "chatId")
                assertFalse(privateFields.any { it in data })
                assertFailsWith<ForbiddenException> { diagnostics.page(venueId, STAFF, null) }
            }
        }

    @Test
    fun `fallback does not hide confirmed acceptance or an uncertain original edit`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val callId =
                    ds.connection.use { c ->
                        val call =
                            c.insert(
                                "INSERT INTO staff_calls(venue_id,table_id,reason,status) VALUES (?,?,'BILL','NEW')",
                                venue,
                                tables.first(),
                            )
                        c.write(
                            "INSERT INTO telegram_staff_chat_notifications(batch_id,chat_id) VALUES (?,-99117)",
                            STAFF_CALL_CLAIM_OFFSET - call,
                        )
                        val source =
                            c.insert(
                                "INSERT INTO telegram_outbox " +
                                    "(chat_id,method,payload_json,dedupe_key,status,attempts,last_error) " +
                                    "VALUES (-99117,'editMessageText','{}',?,'FAILED',2,'Telegram API error code 400')",
                                staffCallOutboxKey(venue, call),
                            )
                        c.write(
                            "INSERT INTO telegram_outbox " +
                                "(chat_id,method,payload_json,dedupe_key,status,attempts,last_error) " +
                                "VALUES (-99117,'sendMessage','{}',?,'FAILED',1,'Telegram API error code 403')",
                            TelegramOutboxRepository.STAFF_ORDER_FALLBACK_DEDUPE_PREFIX + source,
                        )
                        call
                    }
                val history = StaffCallNotificationHistoryRepository(ds)

                suspend fun delivery() = history.page(venue, OWNER, null).items.single().deliveryStatus

                assertEquals(StaffCallDeliveryStatus.UNKNOWN, delivery())
                ds.connection.use {
                    it.write("UPDATE telegram_outbox SET attempts = 1 WHERE method = 'editMessageText'")
                    it.write(
                        "UPDATE telegram_outbox SET attempts = 0, " +
                            "last_error = 'Telegram recipient authority revoked' " +
                            "WHERE method = 'sendMessage'",
                    )
                }
                assertEquals(StaffCallDeliveryStatus.UNKNOWN, delivery())
                ds.connection.use {
                    it.write(
                        "UPDATE telegram_outbox SET status='SENT',last_error=NULL WHERE dedupe_key=?",
                        staffCallOutboxKey(venue, callId),
                    )
                }
                assertEquals(StaffCallDeliveryStatus.TELEGRAM_ACCEPTED, delivery())
                ds.connection.use {
                    it.write(
                        "UPDATE telegram_outbox SET last_error=? WHERE dedupe_key=?",
                        STAFF_CALL_TELEGRAM_NO_CHANGE,
                        staffCallOutboxKey(venue, callId),
                    )
                }
                assertEquals(StaffCallDeliveryStatus.UNKNOWN, delivery())
            }
        }

    @Test
    fun `history endpoint enforces current owner membership tenant isolation and bounded pages`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database).apply { put("platform.ownerUserId", "1003") }
            environment { this.config = config }
            application { module() }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            PostgresTestEnv.createDataSource(database, migrate = false).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (foreign, _) = seedSeating(ds)
                ds.connection.use { c ->
                    c.write("DELETE FROM venue_members WHERE venue_id = ? AND user_id = ?", foreign, OWNER)
                    c.write("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (8888,8888)")
                    repeat(21) {
                        c.insert(
                            "INSERT INTO staff_calls(venue_id,table_id,reason,status) VALUES (?,?,'COME','NEW')",
                            venue,
                            tables.first(),
                        )
                    }
                    c.insert(
                        "INSERT INTO staff_calls(venue_id,table_id,reason,status,created_at) " +
                            "VALUES (?,?,'COME','DONE',CURRENT_TIMESTAMP - INTERVAL '8 days')",
                        venue,
                        tables.first(),
                    )
                }
                val jwt = SessionTokenService(SessionTokenConfig.from(config, "test"))
                val ownerToken = jwt.issueToken(OWNER).token

                suspend fun read(
                    id: Long,
                    token: String,
                    query: String = "",
                ) = client.get("/api/venue/$id/staff-chat/notification-history$query") { bearerAuth(token) }

                val response = read(venue, ownerToken)
                assertEquals(HttpStatusCode.OK, response.status)
                assertEquals("private, no-store", response.headers[HttpHeaders.CacheControl])
                val page = Json.decodeFromString<StaffCallNotificationPage>(response.bodyAsText())
                assertEquals(20, page.items.size)
                assertTrue(page.items.all { it.deliveryStatus == StaffCallDeliveryStatus.UNKNOWN })
                val next = read(venue, ownerToken, "?before=${assertNotNull(page.nextBefore)}")
                val last = Json.decodeFromString<StaffCallNotificationPage>(next.bodyAsText())
                assertEquals(1, last.items.size)
                assertTrue(last.items.single().callId < page.items.last().callId)
                assertNull(last.nextBefore)
                assertEquals(HttpStatusCode.Forbidden, read(foreign, ownerToken).status)
                val platform = client.get("/api/platform/me") { bearerAuth(jwt.issueToken(1003L).token) }
                assertEquals(HttpStatusCode.OK, platform.status)
                for (userId in listOf(STAFF, 1003L, 8888L)) {
                    assertEquals(HttpStatusCode.Forbidden, read(venue, jwt.issueToken(userId).token).status)
                }
                ds.connection.use {
                    it.write("UPDATE venue_members SET role='MANAGER' WHERE venue_id=? AND user_id=?", venue, OWNER)
                }
                assertEquals(HttpStatusCode.Forbidden, read(venue, ownerToken).status)
                ds.connection.use { it.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=?", venue, OWNER) }
                assertEquals(HttpStatusCode.Forbidden, read(venue, ownerToken).status)
            }
        }
}
