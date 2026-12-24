package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestMenuRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.guest.db.TableSessionRepository
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.db.ChatContextRepository
import com.hookah.platform.backend.telegram.db.DialogStateRepository
import com.hookah.platform.backend.telegram.db.IdempotencyRepository
import com.hookah.platform.backend.telegram.db.LinkAndBindResult
import com.hookah.platform.backend.telegram.db.LinkCodeResult
import com.hookah.platform.backend.telegram.db.OrdersRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.StaffChatLinkCodeRepository
import com.hookah.platform.backend.telegram.db.StaffChatStatus
import com.hookah.platform.backend.telegram.db.TableTokenRepository
import com.hookah.platform.backend.telegram.db.UserRepository
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.db.VenueBookingHoursRepository
import com.hookah.platform.backend.telegram.db.VenueMenuSectionImagesRepository
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.telegram.db.VenueShort
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.server.config.MapApplicationConfig
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import java.sql.Connection
import java.time.Duration
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TelegramBotRouterLinkCommandTest {
    private val apiClient: TelegramApiClient = mockk(relaxed = true)
    private val outboxEnqueuer: TelegramOutboxEnqueuer = mockk(relaxed = true)
    private val idempotencyRepository: IdempotencyRepository = mockk()
    private val userRepository: UserRepository = telegramUsers()
    private val tableTokenRepository: TableTokenRepository = mockk()
    private val chatContextRepository: ChatContextRepository = mockk()
    private val dialogStateRepository: DialogStateRepository = mockk(relaxed = true)
    private val ordersRepository: OrdersRepository = mockk()
    private val staffCallRepository: StaffCallRepository = mockk()
    private val staffChatLinkCodeRepository: StaffChatLinkCodeRepository = mockk()
    private val guestBookingRepository: GuestBookingRepository = mockk(relaxed = true)
    private val venueRepository: VenueRepository = mockk()
    private val venueBookingHoursRepository: VenueBookingHoursRepository = mockk(relaxed = true)
    private val venueMenuSectionImagesRepository: VenueMenuSectionImagesRepository = mockk(relaxed = true)
    private val venueAccessRepository: VenueAccessRepository = mockk()
    private val subscriptionRepository: SubscriptionRepository = mockk()
    private val guestMenuRepository: GuestMenuRepository = mockk()
    private val tableSessionRepository: TableSessionRepository = mockk(relaxed = true)
    private val guestTabsRepository: GuestTabsRepository = mockk(relaxed = true)
    private val router = createRouter()

    private fun createRouter(
        botUsername: String? = "TestBot",
        trafficPolicy: TelegramTrafficPolicy = TelegramTrafficPolicy.unrestricted(),
        maintenancePolicy: StagingMaintenancePolicy = StagingMaintenancePolicy.off(),
        requireStaffChatAdmin: Boolean = false,
        limiter: TelegramProductAbuseLimiter = TelegramProductAbuseLimiter(),
        updates: IdempotencyRepository = idempotencyRepository,
        users: UserRepository = userRepository,
        telegramLink: ((Connection, String, Long) -> String)? = null,
    ): TelegramBotRouter =
        TelegramBotRouter(
            trafficPolicy = trafficPolicy,
            productAbuseLimiter = limiter,
            maintenancePolicy = maintenancePolicy,
            config =
                TelegramBotConfig(
                    enabled = true,
                    token = "test",
                    mode = TelegramBotConfig.Mode.LONG_POLLING,
                    webhookPath = "/",
                    webhookSecretToken = null,
                    webAppPublicUrl = null,
                    botUsername = botUsername,
                    platformOwnerId = null,
                    longPollingTimeoutSeconds = 25,
                    staffChatLinkTtlSeconds = 900,
                    staffChatLinkSecretPepper = "pepper",
                    requireStaffChatAdmin = requireStaffChatAdmin,
                ),
            apiClient = apiClient,
            outboxEnqueuer = outboxEnqueuer,
            idempotencyRepository = updates,
            userRepository = users,
            telegramLink = telegramLink,
            tableTokenRepository = tableTokenRepository,
            chatContextRepository = chatContextRepository,
            dialogStateRepository = dialogStateRepository,
            ordersRepository = ordersRepository,
            staffCallRepository = staffCallRepository,
            staffChatLinkCodeRepository = staffChatLinkCodeRepository,
            guestBookingRepository = guestBookingRepository,
            venueRepository = venueRepository,
            venueBookingHoursRepository = venueBookingHoursRepository,
            venueMenuSectionImagesRepository = venueMenuSectionImagesRepository,
            venueAccessRepository = venueAccessRepository,
            subscriptionRepository = subscriptionRepository,
            guestMenuRepository = guestMenuRepository,
            tableSessionRepository = tableSessionRepository,
            guestTabsRepository = guestTabsRepository,
            tableSessionTtl = Duration.ofHours(2),
            json = Json { ignoreUnknownKeys = true },
            scope = CoroutineScope(Dispatchers.Unconfined),
        )

    @Test
    fun `private first contact reserves no user and subsequent group role uses the linked actor`(): Unit =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val actor = (1L shl 52) + 13
                val token = "a".repeat(43)
                var confirmations = 0
                val router =
                    createRouter(
                        trafficPolicy = TelegramTrafficPolicy.product(),
                        requireStaffChatAdmin = true,
                        updates = IdempotencyRepository(ds),
                        users = UserRepository(ds),
                        telegramLink = { c, attempt, subject ->
                            assertEquals(false, c.autoCommit)
                            assertEquals(token, attempt)
                            assertEquals(200L, subject)
                            confirmations++
                            "Подтвердите в браузере"
                        },
                    )
                val message = Message(1L, Chat(200, "private"), User(200), "/start bind_$token")
                router.process(TelegramUpdate(1, message.copy(chat = Chat(201, "private"))))
                router.process(TelegramUpdate(2, message.copy(chat = Chat(-700, "group"))))
                assertEquals(0, confirmations)
                repeat(2) { router.process(TelegramUpdate(3, message)) }
                assertEquals(1, confirmations)
                coVerify(exactly = 1) { apiClient.sendMessage(200L, "Подтвердите в браузере") }
                ds.connection.use { c ->
                    assertEquals(0, c.rows("SELECT COUNT(*) FROM users") { it.getInt(1) }.single())
                    c.write("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (?, 200)", actor)
                }
                coEvery { apiClient.getChatMember(-700, 200) } returns ChatMember(User(200), "administrator")
                coEvery { venueRepository.findVenueByStaffChatId(-700) } returns VenueShort(10, "Venue", -700)
                coEvery { venueAccessRepository.hasVenueAdminOrOwner(actor, 10) } returns true
                coEvery { venueAccessRepository.findVenueMembership(actor, 10) } returns
                    VenueAccessRepository.VenueMembership(10L, "MANAGER")
                val group = message.copy(chat = Chat(-700, "group"), text = "/link_test")
                router.process(TelegramUpdate(4, group))
                coVerify(exactly = 1) { apiClient.getChatMember(-700, 200) }
                coVerify(exactly = 2) { venueAccessRepository.hasVenueAdminOrOwner(actor, 10) }
                ds.connection.use { c ->
                    assertEquals(listOf(actor), c.rows("SELECT telegram_user_id FROM users") { it.getLong(1) })
                }
            }
        }

    @BeforeEach
    fun setup() {
        venueAccessRepository.stubFreeBotDuty()
        coEvery { idempotencyRepository.tryAcquire(any(), any(), any(), any()) } returns true
    }

    @Test
    fun `polling retains the failed link until database recovery without bypassing the rate limit`(): Unit =
        runBlocking {
            val policy = TelegramTrafficPolicy.product()
            val limiter = TelegramProductAbuseLimiter(nowMillis = { 1L })
            val router = createRouter(trafficPolicy = policy, limiter = limiter)
            val update =
                TelegramUpdate(
                    updateId = 520L,
                    message = Message(1L, chat = Chat(-700L, "group"), fromUser = User(200L), text = "/link ABCD234"),
                )
            val changed = update.copy(message = requireNotNull(update.message).copy(text = "/link GHJK234"))
            kotlin.test.assertNotEquals(limiter.deliveryFingerprint(update), limiter.deliveryFingerprint(changed))
            var attempts = 0
            coEvery { idempotencyRepository.tryAcquire(520L, -700L, 1L, any()) } coAnswers {
                if (++attempts <= 6) throw DatabaseUnavailableException()
                false // The retry finds the update already committed.
            }
            val poller =
                TelegramLongPollingWorker(
                    getUpdates = { _, _ -> emptyList() },
                    getWebhookUrl = { "" },
                    processUpdate = router::process,
                    trafficPolicy = policy,
                    timeoutSeconds = 1,
                    errorDelayMillis = 1,
                    scope = this,
                )
            repeat(6) {
                poller.processBatch(listOf(update))
                assertNull(poller.currentOffset())
            }
            assertEquals(6, attempts)
            poller.processBatch(listOf(update))
            assertEquals(7, attempts)
            assertEquals(521L, poller.currentOffset())
            repeat(5) { index ->
                val other = update.copy(updateId = 521L + index)
                assertEquals(TelegramProductAbuseLimiter.Decision.Allowed, limiter.evaluate(other))
            }
            val denied = limiter.evaluate(update.copy(updateId = 526))
            kotlin.test.assertIs<TelegramProductAbuseLimiter.Decision.Denied>(denied)
        }

    @Test
    fun `link command requires group chat`() =
        runBlocking {
            val update =
                TelegramUpdate(
                    updateId = 1,
                    message =
                        Message(
                            messageId = 10,
                            chat = Chat(id = 200, type = "private"),
                            fromUser = User(id = 300),
                            text = "/link ABC",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(200, "Эту команду нужно отправить в групповом чате персонала.", any())
            }
        }

    @Test
    fun `link command without code returns usage`() =
        runBlocking {
            val update =
                TelegramUpdate(
                    updateId = 2,
                    message =
                        Message(
                            messageId = 11,
                            chat = Chat(id = -500, type = "group"),
                            fromUser = User(id = 300),
                            text = "/link",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    -500,
                    "Использование: /link <код>. Код генерируется в режиме заведения.",
                    any(),
                )
            }
        }

    @Test
    fun `link command with bot mention is parsed`() =
        runBlocking {
            coEvery {
                staffChatLinkCodeRepository.linkAndBindWithCode(
                    "GHJK234",
                    any(),
                    any(),
                    any(),
                    any(),
                    any(),
                )
            } returns LinkAndBindResult.InvalidOrExpired

            val update =
                TelegramUpdate(
                    updateId = 3,
                    message =
                        Message(
                            messageId = 12,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link@TestBot ghjk234",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    -700,
                    "Код недействителен или истёк. Сгенерируйте новый в режиме заведения.",
                    any(),
                )
            }
            coVerify { staffChatLinkCodeRepository.linkAndBindWithCode("GHJK234", any(), any(), any(), any(), any()) }
        }

    @Test
    fun `link command is idempotent for same venue`() =
        runBlocking {
            coEvery {
                staffChatLinkCodeRepository.linkAndBindWithCode(any(), any(), any(), any(), any(), any())
            } returns LinkAndBindResult.AlreadyBoundSameChat(42L, "Venue")

            val update =
                TelegramUpdate(
                    updateId = 4,
                    message =
                        Message(
                            messageId = 13,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link SAMEVENUE",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueVenueSendMessage(
                    42L,
                    -700L,
                    "Этот чат уже привязан к заведению Venue.",
                    any(),
                )
            }
        }

    @Test
    fun `link command uppercases code`() =
        runBlocking {
            coEvery {
                staffChatLinkCodeRepository.linkAndBindWithCode("GHJK234", any(), any(), any(), any(), any())
            } returns LinkAndBindResult.Success(venueId = 1L, venueName = "Venue")

            val update =
                TelegramUpdate(
                    updateId = 5,
                    message =
                        Message(
                            messageId = 14,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link ghjk234",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueVenueSendMessage(
                    1L,
                    -700L,
                    "✅ Чат привязан к заведению Venue. Сюда поступают уведомления по настройкам заведения.",
                    any(),
                )
            }
        }

    @Test
    fun `link command authorizes manager role`() =
        runBlocking {
            val connection: Connection = mockk()
            every { venueAccessRepository.hasVenueAdminOrOwner(connection, 300L, 10L) } returns true
            coEvery {
                staffChatLinkCodeRepository.linkAndBindWithCode(
                    "GHJK234",
                    300L,
                    -700L,
                    18L,
                    any(),
                    any(),
                )
            } coAnswers {
                @Suppress("UNCHECKED_CAST")
                val authorize = invocation.args[4] as suspend (Connection, Long) -> Boolean
                if (authorize(connection, 10L)) {
                    LinkAndBindResult.Success(venueId = 10L, venueName = "Venue")
                } else {
                    LinkAndBindResult.Unauthorized(venueId = 10L)
                }
            }

            val update =
                TelegramUpdate(
                    updateId = 9,
                    message =
                        Message(
                            messageId = 18,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link ghjk234",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueVenueSendMessage(
                    10L,
                    -700L,
                    "✅ Чат привязан к заведению Venue. Сюда поступают уведомления по настройкам заведения.",
                    any(),
                )
            }
        }

    @Test
    fun `product mode lets an authorized actor use a one time code for only the intended staff chat`() =
        runBlocking {
            val productRouter = createRouter(trafficPolicy = TelegramTrafficPolicy.product())
            val connection: Connection = mockk()
            every { venueAccessRepository.hasVenueAdminOrOwner(connection, 300L, 10L) } returns true
            coEvery {
                staffChatLinkCodeRepository.linkAndBindWithCode(
                    "GHJK234",
                    300L,
                    -700L,
                    118L,
                    any(),
                    any(),
                )
            } coAnswers {
                @Suppress("UNCHECKED_CAST")
                val authorize = invocation.args[4] as suspend (Connection, Long) -> Boolean

                @Suppress("UNCHECKED_CAST")
                val bind =
                    invocation.args[5] as suspend (
                        Connection,
                        Long,
                    ) -> com.hookah.platform.backend.telegram.db.BindResult
                if (!authorize(connection, 10L)) {
                    LinkAndBindResult.Unauthorized(venueId = 10L)
                } else {
                    bind(connection, 10L)
                    LinkAndBindResult.Success(venueId = 10L, venueName = "Venue")
                }
            }
            every { venueRepository.bindStaffChatInTransaction(connection, 10L, -700L, 300L) } returns
                com.hookah.platform.backend.telegram.db.BindResult.Success(10L, "Venue")

            productRouter.process(
                TelegramUpdate(
                    updateId = 109,
                    message =
                        Message(
                            messageId = 118,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link ghjk234",
                        ),
                ),
            )

            coVerify(exactly = 1) {
                staffChatLinkCodeRepository.linkAndBindWithCode("GHJK234", 300L, -700L, 118L, any(), any())
            }
            coVerify(exactly = 1) {
                outboxEnqueuer.enqueueVenueSendMessage(
                    10L,
                    -700L,
                    "✅ Чат привязан к заведению Venue. Сюда поступают уведомления по настройкам заведения.",
                    any(),
                )
            }
        }

    @Test
    fun `maintenance admits exact staff group while product role and link authority remain required`() =
        runBlocking {
            val maintenancePolicy =
                StagingMaintenancePolicy.from(
                    MapApplicationConfig(
                        "staging.maintenance.mode" to "V126_SMOKE",
                        "staging.maintenance.allowedUserIds" to "300",
                        "staging.maintenance.allowedChatIds" to "300,-700",
                    ),
                    "staging",
                )
            val maintenanceRouter =
                createRouter(
                    trafficPolicy = TelegramTrafficPolicy.product(),
                    maintenancePolicy = maintenancePolicy,
                )
            val connection: Connection = mockk()
            every { venueAccessRepository.hasVenueAdminOrOwner(connection, 300L, 10L) } returns true
            coEvery {
                staffChatLinkCodeRepository.linkAndBindWithCode(
                    "GHJK234",
                    300L,
                    -700L,
                    218L,
                    any(),
                    any(),
                )
            } coAnswers {
                @Suppress("UNCHECKED_CAST")
                val authorize = invocation.args[4] as suspend (Connection, Long) -> Boolean

                @Suppress("UNCHECKED_CAST")
                val bind =
                    invocation.args[5] as suspend (
                        Connection,
                        Long,
                    ) -> com.hookah.platform.backend.telegram.db.BindResult
                if (!authorize(connection, 10L)) {
                    LinkAndBindResult.Unauthorized(venueId = 10L)
                } else {
                    bind(connection, 10L)
                    LinkAndBindResult.Success(venueId = 10L, venueName = "Venue")
                }
            }
            every { venueRepository.bindStaffChatInTransaction(connection, 10L, -700L, 300L) } returns
                com.hookah.platform.backend.telegram.db.BindResult.Success(10L, "Venue")

            maintenanceRouter.process(
                TelegramUpdate(
                    updateId = 209,
                    message =
                        Message(
                            messageId = 218,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link ghjk234",
                        ),
                ),
            )
            maintenanceRouter.process(
                TelegramUpdate(
                    updateId = 210,
                    message =
                        Message(
                            messageId = 219,
                            chat = Chat(id = -701, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link ghjk234",
                        ),
                ),
            )

            coVerify(exactly = 1) {
                staffChatLinkCodeRepository.linkAndBindWithCode("GHJK234", 300L, -700L, 218L, any(), any())
            }
            coVerify(exactly = 1) {
                outboxEnqueuer.enqueueVenueSendMessage(10L, -700L, any(), any())
            }
            coVerify(exactly = 0) { idempotencyRepository.tryAcquire(210L, -701L, 219L, any()) }
        }

    @Test
    fun `product mode leaves unrelated group text state free`() =
        runBlocking {
            val productRouter = createRouter(trafficPolicy = TelegramTrafficPolicy.product())

            productRouter.process(
                TelegramUpdate(
                    updateId = 110,
                    message =
                        Message(
                            messageId = 119,
                            chat = Chat(id = -701, type = "supergroup"),
                            fromUser = User(id = 301),
                            text = "unrelated message",
                        ),
                ),
            )

            coVerify(exactly = 0) { idempotencyRepository.tryAcquire(110L, -701L, 119L, any()) }
            coVerify(exactly = 0) { userRepository.upsert(any()) }
            coVerify(exactly = 0) { outboxEnqueuer.enqueueSendMessage(any(), any(), any()) }
        }

    @Test
    fun `product mode rejects malformed link syntax before provider idempotency or repository work`() =
        runBlocking {
            val productRouter =
                createRouter(
                    trafficPolicy = TelegramTrafficPolicy.product(),
                    requireStaffChatAdmin = true,
                )
            val invalidCommands =
                listOf(
                    "/link",
                    "/link ABCD2345 EXTRA",
                    "/link ABCD-EFGH",
                    "/link код",
                    "/link ${"A".repeat(65)}",
                )

            invalidCommands.forEachIndexed { index, command ->
                productRouter.process(
                    TelegramUpdate(
                        updateId = 200L + index,
                        message =
                            Message(
                                messageId = 300L + index,
                                chat = Chat(id = -900L - index, type = "supergroup"),
                                fromUser = User(id = 400L + index),
                                text = command,
                            ),
                    ),
                )
            }

            coVerify(exactly = 0) { idempotencyRepository.tryAcquire(any(), any(), any(), any()) }
            coVerify(exactly = 0) { apiClient.getChatMember(any(), any()) }
            coVerify(exactly = 0) {
                staffChatLinkCodeRepository.linkAndBindWithCode(any(), any(), any(), any(), any(), any())
            }
            coVerify(exactly = 0) { venueRepository.findVenueByStaffChatId(any()) }
            coVerify(exactly = 0) { outboxEnqueuer.enqueueSendMessage(any(), any(), any()) }
        }

    @Test
    fun `link command rejects overly long code`() =
        runBlocking {
            val longCode = "A".repeat(80)
            val update =
                TelegramUpdate(
                    updateId = 6,
                    message =
                        Message(
                            messageId = 15,
                            chat = Chat(id = -700, type = "supergroup"),
                            fromUser = User(id = 300),
                            text = "/link $longCode",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    -700,
                    "Код недействителен или истёк. Сгенерируйте новый в режиме заведения.",
                    any(),
                )
            }
            coVerify(
                exactly = 0,
            ) { staffChatLinkCodeRepository.linkAndBindWithCode(any(), any(), any(), any(), any(), any()) }
        }

    @Test
    fun `link command rejects code with invalid characters`() =
        runBlocking {
            val update =
                TelegramUpdate(
                    updateId = 7,
                    message =
                        Message(
                            messageId = 16,
                            chat = Chat(id = -701, type = "group"),
                            fromUser = User(id = 301),
                            text = "/link ABCO1",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    -701,
                    "Код недействителен или истёк. Сгенерируйте новый в режиме заведения.",
                    any(),
                )
            }
            coVerify(
                exactly = 0,
            ) { staffChatLinkCodeRepository.linkAndBindWithCode(any(), any(), any(), any(), any(), any()) }
        }

    @Test
    fun `link command rejects unicode code`() =
        runBlocking {
            val update =
                TelegramUpdate(
                    updateId = 8,
                    message =
                        Message(
                            messageId = 17,
                            chat = Chat(id = -702, type = "group"),
                            fromUser = User(id = 302),
                            text = "/link ßßß",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    -702,
                    "Код недействителен или истёк. Сгенерируйте новый в режиме заведения.",
                    any(),
                )
            }
            coVerify(
                exactly = 0,
            ) { staffChatLinkCodeRepository.linkAndBindWithCode(any(), any(), any(), any(), any(), any()) }
        }

    @Test
    fun `ordinary group text does not render private role menu`() =
        runBlocking {
            val update =
                TelegramUpdate(
                    updateId = 80,
                    message =
                        Message(
                            messageId = 180,
                            chat = Chat(id = -708, type = "supergroup"),
                            fromUser = User(id = 308),
                            text = "что делать дальше",
                        ),
                )

            router.process(update)

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    -708,
                    "Команды управления доступны в личном чате с ботом.",
                    match { it is ReplyKeyboardRemove },
                )
            }
            coVerify(exactly = 0) {
                outboxEnqueuer.enqueueSendMessage(-708, "Используйте меню ниже.", any())
            }
        }

    @Test
    fun `owner can open staff chat section from bot menu`() =
        runBlocking {
            coEvery { venueAccessRepository.listVenueMemberships(300L) } returns
                listOf(VenueAccessRepository.VenueMembership(venueId = 10L, role = "OWNER"))
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "OWNER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = null)
            coEvery { venueRepository.findStaffChatStatus(10L) } returns
                StaffChatStatus(
                    venueId = 10L,
                    staffChatId = null,
                    linkedAt = null,
                    linkedByUserId = null,
                    unlinkedAt = null,
                    unlinkedByUserId = null,
                )

            router.process(
                TelegramUpdate(
                    updateId = 20,
                    message =
                        Message(
                            messageId = 30,
                            chat = Chat(id = 200, type = "private"),
                            fromUser = User(id = 300),
                            text = "💬 Чат персонала",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    match {
                        it.contains("💬 Чат персонала") &&
                            it.contains("Статус: ❌ чат не подключён") &&
                            it.contains("Сотрудники могут пропускать заказы")
                    },
                    match {
                        it is InlineKeyboardMarkup &&
                            it.inlineKeyboard.flatten().any { button ->
                                button.text == "🔗 Сгенерировать код подключения"
                            }
                    },
                )
            }
        }

    @Test
    fun `manager can open staff chat section from bot menu`() =
        runBlocking {
            coEvery { venueAccessRepository.listVenueMemberships(300L) } returns
                listOf(VenueAccessRepository.VenueMembership(venueId = 10L, role = "MANAGER"))
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "MANAGER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = null)
            coEvery { venueRepository.findStaffChatStatus(10L) } returns
                StaffChatStatus(
                    venueId = 10L,
                    staffChatId = null,
                    linkedAt = null,
                    linkedByUserId = null,
                    unlinkedAt = null,
                    unlinkedByUserId = null,
                )

            router.process(
                TelegramUpdate(
                    updateId = 21,
                    message =
                        Message(
                            messageId = 31,
                            chat = Chat(id = 200, type = "private"),
                            fromUser = User(id = 300),
                            text = "💬 Чат персонала",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    match { it.contains("💬 Чат персонала") && it.contains("Статус: ❌ чат не подключён") },
                    match {
                        it is InlineKeyboardMarkup &&
                            it.inlineKeyboard.flatten().any { button ->
                                button.text == "🔗 Сгенерировать код подключения"
                            }
                    },
                )
            }
        }

    @Test
    fun `staff cannot open staff chat section from bot menu`() =
        runBlocking {
            coEvery { venueAccessRepository.listVenueMemberships(300L) } returns
                listOf(VenueAccessRepository.VenueMembership(venueId = 10L, role = "STAFF"))

            router.process(
                TelegramUpdate(
                    updateId = 22,
                    message =
                        Message(
                            messageId = 32,
                            chat = Chat(id = 200, type = "private"),
                            fromUser = User(id = 300),
                            text = "💬 Чат персонала",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    "Раздел «Чат персонала» доступен владельцу или менеджеру.",
                    any(),
                )
            }
        }

    @Test
    fun `owner can generate staff chat link code from bot flow`() =
        runBlocking {
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "OWNER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = null)
            coEvery { staffChatLinkCodeRepository.createLinkCode(10L, 300L) } returns
                LinkCodeResult(
                    code = "ABCDEFGHJK",
                    expiresAt = Instant.parse("2026-04-29T12:00:00Z"),
                    ttlSeconds = 900,
                )

            router.process(
                TelegramUpdate(
                    updateId = 23,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-generate",
                            from = User(id = 300),
                            message = Message(messageId = 33, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_generate:10",
                        ),
                ),
            )

            coVerify { staffChatLinkCodeRepository.createLinkCode(10L, 300L) }
            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    match {
                        it.contains("🔗 Код подключения чата персонала") &&
                            it.contains("Код подключения:") &&
                            it.contains("<code>ABCDEFGHJK</code>") &&
                            it.contains("Команда для группы — скопируйте целиком:") &&
                            it.contains("<code>/link@TestBot ABCDEFGHJK</code>") &&
                            it.contains("Команда проверки:") &&
                            it.contains("<code>/link_test@TestBot</code>")
                    },
                    any(),
                    "HTML",
                )
            }
            coVerify { outboxEnqueuer.enqueueSendMessage(200, "/link@TestBot ABCDEFGHJK", null, null) }
        }

    @Test
    fun `manager can generate staff chat link code from bot flow`() =
        runBlocking {
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "MANAGER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = null)
            coEvery { staffChatLinkCodeRepository.createLinkCode(10L, 300L) } returns
                LinkCodeResult(
                    code = "ABCDEFGHJK",
                    expiresAt = Instant.parse("2026-04-29T12:00:00Z"),
                    ttlSeconds = 900,
                )

            router.process(
                TelegramUpdate(
                    updateId = 24,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-manager-generate",
                            from = User(id = 300),
                            message = Message(messageId = 34, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_generate:10",
                        ),
                ),
            )

            coVerify { staffChatLinkCodeRepository.createLinkCode(10L, 300L) }
            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    match {
                        it.contains("🔗 Код подключения чата персонала") &&
                            it.contains("<code>/link@TestBot ABCDEFGHJK</code>") &&
                            it.contains("<code>/link_test@TestBot</code>")
                    },
                    any(),
                    "HTML",
                )
            }
            coVerify { outboxEnqueuer.enqueueSendMessage(200, "/link@TestBot ABCDEFGHJK", null, null) }
        }

    @Test
    fun `staff chat link instruction falls back to plain commands without bot username`() =
        runBlocking {
            val routerWithoutUsername = createRouter(botUsername = null)
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "OWNER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = null)
            coEvery { staffChatLinkCodeRepository.createLinkCode(10L, 300L) } returns
                LinkCodeResult(
                    code = "ABCDEFGHJK",
                    expiresAt = Instant.parse("2026-04-29T12:00:00Z"),
                    ttlSeconds = 900,
                )

            routerWithoutUsername.process(
                TelegramUpdate(
                    updateId = 240,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-generate-no-username",
                            from = User(id = 300),
                            message = Message(messageId = 340, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_generate:10",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    match {
                        it.contains("Команда для группы — скопируйте целиком:") &&
                            it.contains("<code>/link ABCDEFGHJK</code>") &&
                            it.contains("Команда проверки:") &&
                            it.contains("<code>/link_test</code>") &&
                            !it.contains("/link@TestBot")
                    },
                    any(),
                    "HTML",
                )
            }
            coVerify { outboxEnqueuer.enqueueSendMessage(200, "/link ABCDEFGHJK", null, null) }
        }

    @Test
    fun `legacy admin can generate staff chat link code from bot flow`() =
        runBlocking {
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "ADMIN")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = null)
            coEvery { staffChatLinkCodeRepository.createLinkCode(10L, 300L) } returns
                LinkCodeResult(
                    code = "ABCDEFGHJK",
                    expiresAt = Instant.parse("2026-04-29T12:00:00Z"),
                    ttlSeconds = 900,
                )

            router.process(
                TelegramUpdate(
                    updateId = 25,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-admin-generate",
                            from = User(id = 300),
                            message = Message(messageId = 35, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_generate:10",
                        ),
                ),
            )

            coVerify { staffChatLinkCodeRepository.createLinkCode(10L, 300L) }
        }

    @Test
    fun `staff cannot generate staff chat link code from direct callback`() =
        runBlocking {
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "STAFF")

            router.process(
                TelegramUpdate(
                    updateId = 26,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-staff-generate",
                            from = User(id = 300),
                            message = Message(messageId = 36, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_generate:10",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    "Раздел «Чат персонала» доступен владельцу или менеджеру.",
                    any(),
                )
            }
            coVerify(exactly = 0) { staffChatLinkCodeRepository.createLinkCode(any(), any()) }
        }

    @Test
    fun `manager staff chat status shows linked chat title and metadata`() =
        runBlocking {
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "MANAGER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = -100L)
            coEvery { apiClient.getChat(-100L) } returns Chat(id = -100L, type = "supergroup", title = "Venue Staff")
            coEvery { venueRepository.findStaffChatStatus(10L) } returns
                StaffChatStatus(
                    venueId = 10L,
                    staffChatId = -100L,
                    linkedAt = Instant.parse("2026-04-29T10:00:00Z"),
                    linkedByUserId = 300L,
                    unlinkedAt = null,
                    unlinkedByUserId = null,
                )

            router.process(
                TelegramUpdate(
                    updateId = 23,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-status",
                            from = User(id = 300),
                            message = Message(messageId = 33, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_status:10",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueSendMessage(
                    200,
                    match {
                        it.contains("Статус: ✅ чат подключён") &&
                            it.contains("Чат: Venue Staff") &&
                            it.contains("Chat ID: -100") &&
                            it.contains("Подключён: 2026-04-29T10:00:00Z") &&
                            it.contains("Кем: Telegram user id 300")
                    },
                    match {
                        it is InlineKeyboardMarkup &&
                            it.inlineKeyboard.flatten().any { button -> button.text == "🧪 Отправить тест" }
                    },
                )
            }
        }

    @Test
    fun `owner can send staff chat test notification from bot flow`() =
        runBlocking {
            coEvery { venueAccessRepository.findVenueMembership(300L, 10L) } returns
                VenueAccessRepository.VenueMembership(venueId = 10L, role = "OWNER")
            coEvery { venueRepository.findVenueById(10L) } returns VenueShort(10L, "Venue", staffChatId = -100L)
            coEvery { venueRepository.findStaffChatStatus(10L) } returns
                StaffChatStatus(
                    venueId = 10L,
                    staffChatId = -100L,
                    linkedAt = Instant.parse("2026-04-29T10:00:00Z"),
                    linkedByUserId = 300L,
                    unlinkedAt = null,
                    unlinkedByUserId = null,
                )

            router.process(
                TelegramUpdate(
                    updateId = 24,
                    callbackQuery =
                        CallbackQuery(
                            id = "cb-test",
                            from = User(id = 300),
                            message = Message(messageId = 34, chat = Chat(id = 200, type = "private")),
                            data = "venue_staff_chat_test:10",
                        ),
                ),
            )

            coVerify {
                outboxEnqueuer.enqueueVenueSendMessage(
                    10L,
                    -100L,
                    match { it.contains("✅ Тестовое уведомление. Чат привязан к Venue.") },
                    any(),
                )
            }
            coVerify { outboxEnqueuer.enqueueSendMessage(200, "✅ Тест отправлен в чат персонала.", any()) }
        }
}
