package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestAttendanceConfirmationStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.guest.db.ReminderPreference
import com.hookah.platform.backend.telegram.InlineKeyboardMarkup
import com.hookah.platform.backend.telegram.TelegramApiClient
import com.hookah.platform.backend.telegram.TelegramCallResult
import com.hookah.platform.backend.telegram.TelegramOutboxConfig
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueueOutcome
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueuer
import com.hookah.platform.backend.telegram.TelegramOutboxWorker
import com.hookah.platform.backend.telegram.TelegramRateLimiter
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.hookah.platform.backend.test.seedBookingCalendar
import io.ktor.server.config.MapApplicationConfig
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.flywaydb.core.Flyway
import org.h2.jdbcx.JdbcDataSource
import java.sql.Connection
import java.sql.DriverManager
import java.sql.Statement
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BookingReminderWorkerTest {
    private val unrestrictedScope = TelegramTrafficPolicy.unrestricted().outboundClaimScope

    @Test
    fun `runOnce queues one M7c reminder with final transactional copy`() =
        runBlocking {
            val jdbcUrl = migratedJdbcUrl("booking-reminder-worker")
            val fixture = seedVenueAndUser(jdbcUrl)
            val repository = GuestBookingRepository(dataSource(jdbcUrl))
            val outboxEnqueuer = mockk<TelegramOutboxEnqueuer>()
            val venueSettingsRepository = mockk<VenueSettingsRepository>()
            val zoneId = ZoneId.of("Europe/Moscow")
            val serviceDate = LocalDate.of(2030, 5, 10)
            val scheduledAt = LocalDateTime.of(serviceDate, LocalTime.of(20, 0)).atZone(zoneId).toInstant()
            val now = LocalDateTime.of(2030, 5, 5, 12, 0).atZone(zoneId).toInstant()
            val reminderAt = LocalDateTime.of(2030, 5, 9, 20, 0).atZone(zoneId).toInstant()
            val booking =
                repository.create(
                    venueId = fixture.venueId,
                    userId = fixture.userId,
                    scheduledAt = scheduledAt,
                    partySize = 2,
                    comment = null,
                    venueZoneId = zoneId,
                    serviceDate = serviceDate,
                )
            repository.updateByVenue(booking.id, fixture.venueId, BookingStatus.CONFIRMED)
            repository.scheduleRemindersForBooking(booking.id, now = now, venueZoneId = zoneId)
            coEvery { venueSettingsRepository.resolveZoneId(fixture.venueId, any()) } returns zoneId
            coEvery {
                outboxEnqueuer.enqueueSendMessage(any(), any(), any(), any(), any())
            } returns TelegramOutboxEnqueueOutcome.ENQUEUED
            val worker =
                BookingReminderWorker(
                    repository = repository,
                    outboxEnqueuer = outboxEnqueuer,
                    outboundClaimScope = unrestrictedScope,
                    venueSettingsRepository = venueSettingsRepository,
                    interval = Duration.ofSeconds(60),
                    batchSize = 100,
                    scope = CoroutineScope(Dispatchers.Unconfined),
                    nowProvider = { reminderAt },
                )

            assertEquals(1, worker.runOnce().queuedCount)
            assertEquals(0, worker.runOnce().queuedCount)
            coVerify(exactly = 1) {
                outboxEnqueuer.enqueueSendMessage(
                    fixture.userId,
                    match { text ->
                        text.contains("Напоминаем о брони") &&
                            text.contains("Место: Booking Venue") &&
                            text.contains("Бронь №1 · 10.05.2030, 20:00") &&
                            !text.contains("Дата и время:") &&
                            text.contains("Гостей: 2") &&
                            text.contains("Держим стол до 20:30.")
                    },
                    match { markup ->
                        markup is InlineKeyboardMarkup &&
                            markup.inlineKeyboard.flatten().any {
                                it.callbackData?.startsWith("br_ok:${booking.id}:") == true
                            } &&
                            markup.inlineKeyboard.flatten().any {
                                it.callbackData?.startsWith("br_cancel:${booking.id}:") == true
                            } &&
                            markup.inlineKeyboard.flatten().any {
                                it.callbackData?.startsWith("br_reschedule:${booking.id}:") == true
                            } &&
                            markup.inlineKeyboard.flatten().none { it.callbackData == "br_msg:${booking.id}" }
                    },
                    null,
                    match { it?.startsWith("booking-reminder:") == true },
                )
            }
            assertEquals("QUEUED", reminderStatus(jdbcUrl, booking.id))
        }

    @Test
    fun `traffic policy skip leaves reminder unchanged and does not starve later allowed reminder`() =
        runBlocking {
            val jdbcUrl = migratedJdbcUrl("booking-reminder-policy-skip")
            val fixture = seedVenueAndUser(jdbcUrl)
            val allowedUserId = fixture.userId + 1
            insertUser(jdbcUrl, allowedUserId)
            val repository = GuestBookingRepository(dataSource(jdbcUrl))
            val venueSettingsRepository = mockk<VenueSettingsRepository>()
            val zoneId = ZoneId.of("Europe/Moscow")
            val serviceDate = LocalDate.of(2030, 5, 10)
            val scheduledAt = LocalDateTime.of(serviceDate, LocalTime.of(20, 0)).atZone(zoneId).toInstant()
            val now = LocalDateTime.of(2030, 5, 5, 12, 0).atZone(zoneId).toInstant()
            val reminderAt = LocalDateTime.of(2030, 5, 9, 20, 0).atZone(zoneId).toInstant()
            val deniedBooking =
                repository.create(
                    venueId = fixture.venueId,
                    userId = fixture.userId,
                    scheduledAt = scheduledAt,
                    partySize = 2,
                    comment = null,
                    venueZoneId = zoneId,
                    serviceDate = serviceDate,
                )
            val allowedBooking =
                repository.create(
                    venueId = fixture.venueId,
                    userId = allowedUserId,
                    scheduledAt = scheduledAt,
                    partySize = 3,
                    comment = null,
                    venueZoneId = zoneId,
                    serviceDate = serviceDate,
                )
            listOf(deniedBooking, allowedBooking).forEach { booking ->
                repository.updateByVenue(booking.id, fixture.venueId, BookingStatus.CONFIRMED)
                repository.scheduleRemindersForBooking(booking.id, now = now, venueZoneId = zoneId)
            }
            val deniedBefore = reminderSnapshot(jdbcUrl, deniedBooking.id)
            val allowedBefore = reminderSnapshot(jdbcUrl, allowedBooking.id)
            assertEquals(true, deniedBefore.id < allowedBefore.id)
            val trafficPolicy =
                TelegramTrafficPolicy.from(
                    MapApplicationConfig(
                        "telegram.trafficPolicy" to "ALLOWLIST",
                        "telegram.allowedUserIds" to allowedUserId.toString(),
                        "telegram.allowedChatIds" to allowedUserId.toString(),
                    ),
                    appEnv = "staging",
                )
            val outboxEnqueuer =
                TelegramOutboxEnqueuer(
                    TelegramOutboxRepository(dataSource(jdbcUrl), trafficPolicy),
                    Json { ignoreUnknownKeys = true },
                    trafficPolicy,
                )
            coEvery { venueSettingsRepository.resolveZoneId(fixture.venueId, any()) } returns zoneId
            val worker =
                BookingReminderWorker(
                    repository = repository,
                    outboxEnqueuer = outboxEnqueuer,
                    outboundClaimScope = trafficPolicy.outboundClaimScope,
                    venueSettingsRepository = venueSettingsRepository,
                    interval = Duration.ofSeconds(60),
                    batchSize = 1,
                    scope = CoroutineScope(Dispatchers.Unconfined),
                    nowProvider = { reminderAt },
                )

            val result = worker.runOnce()

            assertEquals(1, result.queuedCount)
            assertEquals(0, result.failedCount)
            assertEquals(deniedBefore, reminderSnapshot(jdbcUrl, deniedBooking.id))
            assertEquals("QUEUED", reminderStatus(jdbcUrl, allowedBooking.id))
            assertEquals(0, outboxCount(jdbcUrl, fixture.userId))
            val allowedOutbox = outboxEnvelope(jdbcUrl, allowedUserId)
            assertEquals("NEW", allowedOutbox.status)
            assertEquals("sendMessage", allowedOutbox.method)
            assertEquals(allowedUserId, allowedOutbox.payloadChatId)
            assertEquals(true, allowedOutbox.dedupeKey.startsWith("booking-reminder:"))

            val groupOnlyPolicy =
                TelegramTrafficPolicy.from(
                    MapApplicationConfig(
                        "telegram.trafficPolicy" to "ALLOWLIST",
                        "telegram.allowedUserIds" to fixture.userId.toString(),
                        "telegram.allowedChatIds" to "-100123",
                    ),
                    appEnv = "staging",
                )
            assertEquals(
                emptyList(),
                repository.pickDueReminders(
                    now = reminderAt,
                    limit = 1,
                    outboundClaimScope = groupOnlyPolicy.outboundClaimScope,
                ),
            )
            assertEquals(deniedBefore, reminderSnapshot(jdbcUrl, deniedBooking.id))
        }

    @Test
    fun `enqueue exception remains a failed reminder delivery`() =
        runBlocking {
            val jdbcUrl = migratedJdbcUrl("booking-reminder-enqueue-error")
            val fixture = seedVenueAndUser(jdbcUrl)
            val repository = GuestBookingRepository(dataSource(jdbcUrl))
            val outboxEnqueuer = mockk<TelegramOutboxEnqueuer>()
            val venueSettingsRepository = mockk<VenueSettingsRepository>()
            val zoneId = ZoneId.of("Europe/Moscow")
            val serviceDate = LocalDate.of(2030, 5, 10)
            val scheduledAt = LocalDateTime.of(serviceDate, LocalTime.of(20, 0)).atZone(zoneId).toInstant()
            val now = LocalDateTime.of(2030, 5, 5, 12, 0).atZone(zoneId).toInstant()
            val reminderAt = LocalDateTime.of(2030, 5, 9, 20, 0).atZone(zoneId).toInstant()
            val booking =
                repository.create(
                    venueId = fixture.venueId,
                    userId = fixture.userId,
                    scheduledAt = scheduledAt,
                    partySize = 2,
                    comment = null,
                    venueZoneId = zoneId,
                    serviceDate = serviceDate,
                )
            repository.updateByVenue(booking.id, fixture.venueId, BookingStatus.CONFIRMED)
            repository.scheduleRemindersForBooking(booking.id, now = now, venueZoneId = zoneId)
            coEvery { venueSettingsRepository.resolveZoneId(fixture.venueId, any()) } returns zoneId
            coEvery {
                outboxEnqueuer.enqueueSendMessage(any(), any(), any(), any(), any())
            } throws IllegalStateException("enqueue failed")
            val worker =
                BookingReminderWorker(
                    repository = repository,
                    outboxEnqueuer = outboxEnqueuer,
                    outboundClaimScope = unrestrictedScope,
                    venueSettingsRepository = venueSettingsRepository,
                    interval = Duration.ofSeconds(60),
                    batchSize = 100,
                    scope = CoroutineScope(Dispatchers.Unconfined),
                    nowProvider = { reminderAt },
                )

            val result = worker.runOnce()

            assertEquals(0, result.queuedCount)
            assertEquals(1, result.failedCount)
            assertEquals("FAILED", reminderStatus(jdbcUrl, booking.id))
        }

    @Test
    fun `postgres dispatch fences stale reminders and preserves acceptance and response history`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                val fixture = ds.connection.use(::seedVenueAndUser)
                val bookings = GuestBookingRepository(ds)
                val policy = TelegramTrafficPolicy.unrestricted()
                val outbox = TelegramOutboxRepository(ds, policy, bookingRemindersEnabled = true)
                ds.connection.use { c ->
                    c.createStatement().use {
                        it.executeUpdate("INSERT INTO users (telegram_user_id) VALUES (777)")
                        val membership = "INSERT INTO venue_members (venue_id, user_id, role) VALUES "
                        it.executeUpdate(membership + "(${fixture.venueId}, 777, 'OWNER')")
                    }
                }

                suspend fun toggle(enabled: Boolean) {
                    val current = checkNotNull(bookings.reminderSettings.access(fixture.venueId, 777))
                    val change = ReminderPreference(enabled, current.revision)
                    assertEquals(enabled, bookings.reminderSettings.access(fixture.venueId, 777, change)?.enabled)
                }

                val json = Json { ignoreUnknownKeys = true }
                val enqueuer = TelegramOutboxEnqueuer(outbox, json, policy)
                val client = mockk<TelegramApiClient>()
                val zone = ZoneId.of("Europe/Moscow")
                val start = Instant.parse("2030-05-10T17:00:00Z")
                var now = start.minus(Duration.ofHours(3))
                val scope = CoroutineScope(Dispatchers.Unconfined)
                val scheduler =
                    BookingReminderWorker(
                        bookings,
                        enqueuer,
                        policy.outboundClaimScope,
                        VenueSettingsRepository(ds),
                        Duration.ofSeconds(60),
                        100,
                        scope,
                        { now },
                    )
                val sender =
                    TelegramOutboxWorker(
                        outbox,
                        { client },
                        json,
                        TelegramRateLimiter { },
                        TelegramOutboxConfig(),
                        scope,
                        { now },
                    )

                suspend fun createQueued(): Long {
                    val booking = bookings.create(fixture.venueId, fixture.userId, start, 2, null, zone)
                    val event =
                        checkNotNull(bookings.updateByVenue(booking.id, fixture.venueId, BookingStatus.CONFIRMED))
                    bookings.scheduleRemindersForBooking(booking.id, start.minus(Duration.ofDays(2)), zone, event)
                    assertEquals(1, scheduler.runOnce().queuedCount)
                    return booking.id
                }

                suspend fun states(id: Long) =
                    bookings.listReminderHistory(fixture.venueId, listOf(id)).getValue(id).map { it.status }

                fun editPartySize(id: Long) {
                    ds.connection.use { connection ->
                        connection.prepareStatement(
                            "UPDATE bookings SET party_size = 4, seating_revision = seating_revision + 1 " +
                                "WHERE id = ? AND party_size = 2",
                        ).use {
                            it.setLong(1, id)
                            assertEquals(1, it.executeUpdate())
                        }
                    }
                }

                val off = bookings.create(fixture.venueId, fixture.userId, start, 2, null, zone)
                val missed = checkNotNull(bookings.updateByVenue(off.id, fixture.venueId, BookingStatus.CONFIRMED))
                val initial = bookings.scheduleRemindersForBooking(off.id, start.minus(Duration.ofDays(2)), zone)
                assertEquals(0, initial.pendingCount)
                toggle(true)
                // The scheduling callback for this confirmation arrives only after opt-in.
                val anchor = start.minus(Duration.ofDays(2))
                val latePlan = bookings.scheduleRemindersForBooking(off.id, anchor, zone, missed)
                assertEquals(0, latePlan.pendingCount)
                val moved =
                    checkNotNull(
                        bookings.updateByVenue(off.id, fixture.venueId, BookingStatus.CHANGED, start.plusSeconds(3600)),
                    )
                toggle(false)
                toggle(true)
                assertEquals(0, bookings.scheduleRemindersForBooking(off.id, anchor, zone, moved).pendingCount)
                assertTrue(bookings.listReminderHistory(fixture.venueId, listOf(off.id)).isEmpty())
                assertEquals(0, scheduler.runOnce().queuedCount)
                val disabled = createQueued()
                toggle(false)
                toggle(true)
                sender.processOnce()
                assertEquals(listOf("CANCELED"), states(disabled))
                val globallyOff = createQueued()
                TelegramOutboxWorker(
                    TelegramOutboxRepository(ds, policy),
                    { client },
                    json,
                    TelegramRateLimiter { },
                    TelegramOutboxConfig(),
                    scope,
                    { now },
                ).processOnce()
                assertEquals(listOf("CANCELED"), states(globallyOff))
                val canceled = createQueued()
                editPartySize(canceled)
                assertEquals(listOf("QUEUED"), states(canceled))
                bookings.cancelByGuest(canceled, fixture.venueId, fixture.userId)
                sender.processOnce()
                assertEquals(listOf("CANCELED"), states(canceled))

                val bookingId = createQueued()
                val oldReminder =
                    ds.connection.use { connection ->
                        connection.createStatement().use { statement ->
                            statement.executeQuery("SELECT MAX(id) FROM booking_reminders").use { rs ->
                                check(rs.next())
                                rs.getLong(1)
                            }
                        }
                    }
                val changed = start.plus(Duration.ofHours(1))
                bookings.updateByVenue(bookingId, fixture.venueId, BookingStatus.CHANGED, scheduledAt = changed)
                assertNull(
                    bookings.cancelByGuest(
                        bookingId,
                        fixture.venueId,
                        fixture.userId,
                        expectedReminderId = oldReminder,
                    ),
                )
                assertNull(
                    bookings.updateByGuest(
                        bookingId,
                        fixture.venueId,
                        fixture.userId,
                        start,
                        2,
                        null,
                        expectedReminderId = oldReminder,
                    ),
                )
                sender.processOnce()
                coVerify(exactly = 0) { client.dispatchOutbox(any(), any(), any()) }
                bookings.scheduleRemindersForBooking(bookingId, changed.minus(Duration.ofDays(2)), zone)
                assertEquals(1, scheduler.runOnce().queuedCount)
                val currentReminder =
                    ds.connection.use { connection ->
                        connection.createStatement().use { statement ->
                            statement.executeQuery("SELECT MAX(id) FROM booking_reminders").use { rs ->
                                check(rs.next())
                                rs.getLong(1)
                            }
                        }
                    }
                ds.connection.use { connection ->
                    connection.prepareStatement("UPDATE booking_reminders SET status = 'PENDING' WHERE id = ?").use {
                        it.setLong(1, currentReminder)
                        it.executeUpdate()
                    }
                }
                assertEquals(0, bookings.scheduleRemindersForBooking(bookingId, now, zone).pendingCount)
                assertEquals(listOf("QUEUED", "CANCELED"), states(bookingId))
                editPartySize(bookingId)
                coEvery { client.dispatchOutbox(fixture.userId, "sendMessage", any()) } returns
                    TelegramCallResult.Success(null)
                sender.processOnce()
                sender.processOnce()
                assertEquals(listOf("ACCEPTED", "CANCELED"), states(bookingId))
                assertEquals(emptyMap(), bookings.listReminderHistory(fixture.venueId + 1, listOf(bookingId)))
                assertEquals(
                    GuestAttendanceConfirmationStatus.STALE,
                    bookings.confirmGuestAttendanceFromReminder(bookingId, fixture.userId, oldReminder, now).status,
                )
                assertEquals(
                    GuestAttendanceConfirmationStatus.APPLIED,
                    bookings.confirmGuestAttendanceFromReminder(bookingId, fixture.userId, currentReminder, now).status,
                )
                assertEquals(
                    GuestAttendanceConfirmationStatus.ALREADY_CONFIRMED,
                    bookings.confirmGuestAttendanceFromReminder(bookingId, fixture.userId, currentReminder, now).status,
                )
                var auditCount = 0
                ds.connection.use { connection ->
                    connection.createStatement().use { statement ->
                        val query = "SELECT COUNT(*) FROM audit_log WHERE action = 'BOOKING_ATTENDANCE_CONFIRMED'"
                        statement.executeQuery(query).use { rs ->
                            check(rs.next())
                            auditCount = rs.getInt(1)
                        }
                    }
                }
                assertEquals(1, auditCount)

                val interrupted = createQueued()
                val claim = outbox.claimBatch(1, now, Duration.ofSeconds(1)).single()
                ds.connection.use { connection ->
                    connection.prepareStatement("UPDATE telegram_outbox SET processed_at = ? WHERE id = ?").use {
                        it.setTimestamp(1, Timestamp.from(now))
                        it.setLong(2, claim.id)
                        it.executeUpdate()
                    }
                }
                now = now.plusSeconds(2)
                sender.processOnce()
                coVerify(exactly = 1) {
                    client.dispatchOutbox(
                        fixture.userId,
                        "sendMessage",
                        match {
                            val text = it.jsonObject.getValue("text").jsonPrimitive.content
                            "br_cancel:$bookingId:$currentReminder" in it.toString() &&
                                "Гостей: 4" in text && "Гостей: 2" !in text
                        },
                    )
                }
                coVerify(exactly = 1) { client.dispatchOutbox(any(), any(), any()) }
                assertEquals(listOf("UNKNOWN"), states(interrupted))
                bookings.updateByVenue(interrupted, fixture.venueId, BookingStatus.CHANGED, scheduledAt = changed)
                assertEquals(0, bookings.scheduleRemindersForBooking(interrupted, now, zone).pendingCount)

                val bounced = createQueued()
                coEvery { client.dispatchOutbox(fixture.userId, "sendMessage", any()) } returns
                    TelegramCallResult.Failure(403, "Forbidden", null)
                sender.processOnce()
                assertEquals(listOf("DELIVERY_FAILED"), states(bounced))

                val delayed = createQueued()
                val limited = createQueued()
                coEvery { client.dispatchOutbox(fixture.userId, "sendMessage", any()) } returns
                    TelegramCallResult.Failure(429, "Too many requests", 10)
                sender.processOnce()
                assertEquals(listOf("RETRYING"), states(delayed))
                assertEquals(listOf("RETRYING"), states(limited))
                val fresh = createQueued()
                ds.connection.use { c ->
                    c.createStatement().use {
                        it.executeUpdate(
                            "INSERT INTO venue_settings (venue_id, timezone) " +
                                "VALUES (${fixture.venueId}, 'Asia/Tokyo') " +
                                "ON CONFLICT (venue_id) DO UPDATE SET timezone = 'Asia/Tokyo'",
                        )
                    }
                }
                now = now.plusSeconds(120)
                sender.processOnce()
                sender.processOnce()
                assertEquals(listOf("SKIPPED"), states(delayed))
                assertEquals(listOf("SKIPPED"), states(limited))
                assertEquals(listOf("SKIPPED"), states(fresh))
                coVerify(exactly = 4) { client.dispatchOutbox(any(), any(), any()) }
                ds.connection.use { c ->
                    c.createStatement().use {
                        val reset = "UPDATE venue_settings SET timezone = 'Europe/Moscow' WHERE venue_id = "
                        it.executeUpdate(reset + fixture.venueId)
                    }
                }

                val expired = createQueued()
                now = start
                sender.processOnce()
                assertEquals(listOf("CANCELED"), states(expired))
                coVerify(exactly = 4) { client.dispatchOutbox(any(), any(), any()) }
                now = start.minus(Duration.ofHours(3))

                val retry = createQueued()
                coEvery { client.dispatchOutbox(fixture.userId, "sendMessage", any()) } returns
                    TelegramCallResult.Failure(429, "Too many requests", 10)
                sender.processOnce()
                assertEquals(listOf("RETRYING"), states(retry))
                bookings.updateByVenue(retry, fixture.venueId, BookingStatus.CHANGED, scheduledAt = changed)
                assertEquals(1, bookings.scheduleRemindersForBooking(retry, now, zone).pendingCount)
                assertEquals(listOf("PENDING", "CANCELED"), states(retry))
            }
        }

    private fun migratedJdbcUrl(prefix: String): String {
        val jdbcUrl =
            "jdbc:h2:mem:$prefix-${UUID.randomUUID()};MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;" +
                "DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
        Flyway.configure()
            .dataSource(jdbcUrl, "sa", "")
            .locations("classpath:db/migration/h2")
            .load()
            .migrate()
        return jdbcUrl
    }

    private fun dataSource(jdbcUrl: String): JdbcDataSource =
        JdbcDataSource().apply {
            setURL(jdbcUrl)
            user = "sa"
            password = ""
        }

    private fun seedVenueAndUser(jdbcUrl: String): BookingFixture =
        DriverManager.getConnection(jdbcUrl, "sa", "").use(::seedVenueAndUser)

    private fun seedVenueAndUser(connection: Connection): BookingFixture {
        val venueId =
            connection.prepareStatement(
                """
                INSERT INTO venues (name, city, address, status)
                VALUES ('Booking Venue', 'City', 'Address', 'PUBLISHED')
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.executeUpdate()
                statement.generatedKeys.use { keys ->
                    keys.next()
                    keys.getLong(1)
                }
            }
        val userId = 424242L
        connection.prepareStatement(
            """
            INSERT INTO users (telegram_user_id, telegram_subject, username, first_name, updated_at)
            VALUES (?, ?, 'guest', 'Guest', CURRENT_TIMESTAMP)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(2, userId)
            statement.executeUpdate()
        }
        seedBookingCalendar(connection, venueId)
        return BookingFixture(venueId = venueId, userId = userId)
    }

    private fun insertUser(
        jdbcUrl: String,
        userId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO users (telegram_user_id, telegram_subject, username, first_name, updated_at)
                VALUES (?, ?, 'allowed_guest', 'Allowed Guest', CURRENT_TIMESTAMP)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, userId)
                statement.executeUpdate()
            }
        }
    }

    private fun reminderSnapshot(
        jdbcUrl: String,
        bookingId: Long,
    ): ReminderDeliverySnapshot =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT id, booking_id, kind, scheduled_for, status, attempts, dedupe_key,
                       sent_at, last_error, created_at, updated_at, policy_version
                FROM booking_reminders
                WHERE booking_id = ?
                  AND policy_version = 'M7C'
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { rs ->
                    check(rs.next())
                    ReminderDeliverySnapshot(
                        id = rs.getLong("id"),
                        bookingId = rs.getLong("booking_id"),
                        kind = rs.getString("kind"),
                        scheduledFor = rs.getTimestamp("scheduled_for").toInstant(),
                        status = rs.getString("status"),
                        attempts = rs.getInt("attempts"),
                        dedupeKey = rs.getString("dedupe_key"),
                        sentAt = rs.getTimestamp("sent_at")?.toInstant(),
                        lastError = rs.getString("last_error"),
                        createdAt = rs.getTimestamp("created_at").toInstant(),
                        updatedAt = rs.getTimestamp("updated_at").toInstant(),
                        policyVersion = rs.getString("policy_version"),
                    )
                }
            }
        }

    private fun reminderStatus(
        jdbcUrl: String,
        bookingId: Long,
    ): String =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT status
                FROM booking_reminders
                WHERE booking_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getString("status")
                }
            }
        }

    private fun outboxCount(
        jdbcUrl: String,
        chatId: Long,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("SELECT COUNT(*) FROM telegram_outbox WHERE chat_id = ?").use { statement ->
                statement.setLong(1, chatId)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun outboxEnvelope(
        jdbcUrl: String,
        chatId: Long,
    ): OutboxEnvelope =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT method, payload_json, status, dedupe_key
                FROM telegram_outbox
                WHERE chat_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, chatId)
                statement.executeQuery().use { rs ->
                    check(rs.next())
                    val payload = Json.parseToJsonElement(rs.getString("payload_json")).jsonObject
                    OutboxEnvelope(
                        method = rs.getString("method"),
                        payloadChatId = payload.getValue("chat_id").jsonPrimitive.content.toLong(),
                        status = rs.getString("status"),
                        dedupeKey = rs.getString("dedupe_key"),
                    )
                }
            }
        }

    private data class BookingFixture(
        val venueId: Long,
        val userId: Long,
    )

    private data class ReminderDeliverySnapshot(
        val id: Long,
        val bookingId: Long,
        val kind: String,
        val scheduledFor: Instant,
        val status: String,
        val attempts: Int,
        val dedupeKey: String,
        val sentAt: Instant?,
        val lastError: String?,
        val createdAt: Instant,
        val updatedAt: Instant,
        val policyVersion: String,
    )

    private data class OutboxEnvelope(
        val method: String,
        val payloadChatId: Long,
        val status: String,
        val dedupeKey: String,
    )
}
