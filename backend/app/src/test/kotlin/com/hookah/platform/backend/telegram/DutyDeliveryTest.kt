package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.miniapp.venue.DutyCommand
import com.hookah.platform.backend.miniapp.venue.DutyDayFixture
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleConfirmationState
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class DutyDeliveryTest {
    @Test
    fun h2() = exercise(h2Seating(), TelegramTrafficPolicy.unrestricted())

    @Test
    fun postgres() =
        exercise(
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()),
            TelegramTrafficPolicy.product(),
        )

    private fun exercise(
        source: HikariDataSource,
        policy: TelegramTrafficPolicy,
    ) = source.use { ds ->
        runBlocking<Unit> {
            val f = DutyDayFixture.setup(ds)
            val outbox = TelegramOutboxRepository(ds, policy)
            val delivered = mutableListOf<Pair<Long, String>>()
            val api = mockk<TelegramApiClient>()
            var lost = false
            var limited = false
            var reclaim = false
            var nextAttempt = 0
            coEvery { api.dispatchOutbox(any(), any(), any()) } coAnswers {
                val chat = firstArg<Long>()
                val body = thirdArg<JsonObject>()
                assertEquals("sendMessage", secondArg<String>())
                assertEquals(chat.toString(), body.getValue("chat_id").jsonPrimitive.content)
                val text = body.getValue("text").jsonPrimitive.content
                assertTrue(text.startsWith("Synthetic hall\n"))
                assertTrue("Личное пояснение" !in text)
                if (reclaim) {
                    val next = outbox.claimBatch(1, f.now.plusSeconds(40), Duration.ofSeconds(30)).single()
                    assertTrue(next.reminderDispatchStarted)
                    nextAttempt = next.attempts
                }
                if (limited) {
                    TelegramCallResult.Failure(429, "Retry", 1)
                } else {
                    delivered.add(chat to text)
                    if (lost) error("Response lost")
                    TelegramCallResult.Success(JsonNull)
                }
            }
            val worker =
                TelegramOutboxWorker(
                    outbox,
                    { api },
                    Json,
                    TelegramRateLimiter {},
                    TelegramOutboxConfig(),
                    this,
                    nowProvider = { f.now },
                    dutyNotifications = true,
                )

            suspend fun tick() {
                f.now = f.now.plusSeconds(61)
                worker.processOnce()
            }

            suspend fun expect(
                chat: Long,
                text: String,
            ) {
                tick()
                assertEquals(1, delivered.size)
                val (actual, body) = delivered.removeAt(0)
                assertEquals(chat, actual)
                assertTrue(text in body, body)
                tick()
                assertTrue(delivered.isEmpty())
            }
            val slot = f.plan()
            tick()
            assertTrue(delivered.isEmpty())
            assertTrue(f.state(STAFF).getValue("notices").jsonArray.isNotEmpty())
            val key = f.version(STAFF)
            val subscribe = DutyCommand("NOTIFY", f.consentVersion(STAFF), enabled = true)
            assertFailsWith<ForbiddenException> { f.repo(false).details(STAFF, f.venue, subscribe) }
            assertFailsWith<ForbiddenException> { f.repo().details(STAFF, f.venue, subscribe.copy(userId = OWNER)) }
            f.notify(STAFF, true)
            f.notify(OWNER, true)
            assertEquals(key, f.version(STAFF))
            assertFailsWith<StaffShiftConfirmationStaleException> { f.repo().details(STAFF, f.venue, subscribe) }
            tick()
            assertTrue(delivered.isEmpty())

            val next = f.plan(f.day.plusDays(1))
            coroutineScope { repeat(2) { launch { outbox.dutyDelivery.prepare(f.now) } } }
            expect(STAFF, "Назначена смена")
            val changed =
                checkNotNull(
                    f.profiles.updateScheduledShift(
                        f.venue, next.id, next.shiftDate,
                        LocalTime.of(
                            13,
                            0,
                        ),
                        LocalTime.MIDNIGHT, next.updatedAt, OWNER,
                        Clock.fixed(f.now, f.zone), f.zone, f.audit,
                    ),
                ).shift
            expect(STAFF, "Изменён график")
            f.profiles.cancelScheduledShift(
                f.venue,
                changed.id,
                changed.updatedAt,
                StaffScheduleConfirmationState.SCHEDULED,
                OWNER,
                Clock.fixed(f.now, f.zone),
                f.zone,
                f.audit,
            )
            expect(STAFF, "Смена отменена")

            val pending = f.plan(f.day.plusDays(2))
            outbox.dutyDelivery.prepare(f.now)
            f.now = f.now.plusSeconds(1)
            f.profiles.cancelScheduledShift(
                f.venue,
                pending.id,
                pending.updatedAt,
                StaffScheduleConfirmationState.SCHEDULED,
                OWNER,
                Clock.fixed(f.now, f.zone),
                f.zone,
                f.audit,
            )
            expect(STAFF, "Смена отменена")
            f.plan(f.day.plusDays(3))
            outbox.dutyDelivery.prepare(f.now)
            f.notify(STAFF, false)
            tick()
            f.notify(STAFF, true)
            tick()
            assertTrue(delivered.isEmpty())
            f.now = Instant.parse("2030-01-08T22:01:00Z")
            val manager = 1003L
            ds.connection.use { c ->
                c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')", f.venue, manager)
            }

            suspend fun policyForManager(value: String) {
                f.repo().details(OWNER, f.venue, DutyCommand("POLICY", f.version(manager), manager, policy = value))
            }
            policyForManager("ALWAYS")
            f.entry(manager, slot.id, "CORRECT", "12:15", "00:00")
            expect(STAFF, "Уточнено рабочее время")
            f.entry(STAFF, slot.id, "REPORT", "12:15", "00:40")
            expect(OWNER, "новое расхождение")
            f.entry(OWNER, slot.id, "RESOLVE", "12:15", "00:40")
            expect(STAFF, "Расхождение рассмотрено")
            f.entry(STAFF, slot.id, "REPORT", "12:20", "00:45")
            outbox.dutyDelivery.prepare(f.now)
            f.entry(manager, slot.id, "RESOLVE", "12:20", "00:45")
            policyForManager("SHIFT")
            expect(STAFF, "Расхождение рассмотрено")

            fun call() {
                ds.connection.use { c ->
                    c.write(
                        "INSERT INTO staff_calls(venue_id,table_id,reason,status) VALUES (?,?,'COME','NEW')",
                        f.venue,
                        f.table,
                    )
                }
            }
            call()
            expect(OWNER, "Ждут заказы или вызовы")
            f.notify(OWNER, false)
            tick()
            f.notify(OWNER, true)
            tick()

            fun allowCalls(enabled: Boolean) {
                ds.connection.use { c ->
                    c.write("UPDATE venue_settings SET notify_staff_calls_enabled=? WHERE venue_id=?", enabled, f.venue)
                }
            }
            allowCalls(false)
            tick()
            allowCalls(true)
            tick()
            assertTrue(delivered.isEmpty())
            ds.connection.use { it.write("UPDATE staff_calls SET status='DONE' WHERE venue_id=?", f.venue) }
            tick()
            call()
            expect(OWNER, "Ждут заказы или вызовы")
            ds.connection.use { it.write("UPDATE staff_calls SET status='DONE' WHERE venue_id=?", f.venue) }
            tick()
            ds.connection.use { c ->
                val visit =
                    c.insert(
                        "INSERT INTO table_sessions(venue_id,table_id,started_at,last_activity_at,expires_at,status) " +
                            "VALUES (?,?,?,?,?,'ACTIVE')",
                        f.venue,
                        f.table,
                        f.now,
                        f.now,
                        f.now.plusSeconds(7200),
                    )
                val order =
                    c.insert(
                        "INSERT INTO orders(venue_id,table_id,table_session_id,status) VALUES (?,?,?,'ACTIVE')",
                        f.venue,
                        f.table,
                        visit,
                    )
                c.write("UPDATE venue_settings SET notify_orders_enabled=FALSE WHERE venue_id=?", f.venue)
                c.write("INSERT INTO order_batches(order_id,source,status) VALUES (?,'MINIAPP','NEW')", order)
            }
            tick()
            assertTrue(delivered.isEmpty())
            ds.connection.use { c ->
                c.write("UPDATE venue_settings SET notify_orders_enabled=TRUE WHERE venue_id=?", f.venue)
            }
            expect(OWNER, "Ждут заказы или вызовы")
            f.plan(f.day.plusDays(4))
            limited = true
            tick()
            limited = false
            expect(STAFF, "Назначена смена")
            f.plan(f.day.plusDays(5))
            lost = true
            expect(STAFF, "Назначена смена")
            lost = false
            f.plan(f.day.plusDays(6))
            reclaim = true
            limited = true
            tick()
            assertEquals(2, nextAttempt)
            ds.connection.use { c ->
                val markers =
                    c.rows(
                        "SELECT attempts FROM telegram_outbox WHERE status='SENDING' AND processed_at IS NOT NULL",
                    ) { it.getInt(1) }
                assertEquals(listOf(nextAttempt), markers)
            }
            reclaim = false
            limited = false
            repeat(2) { tick() }
            assertTrue(delivered.isEmpty())
            f.plan(f.day.plusDays(7))
            outbox.dutyDelivery.prepare(f.now)
            f.now = f.now.plusSeconds(86401)
            tick()
            assertTrue(delivered.isEmpty())
            val other = DutyDayFixture.setup(ds)
            other.now = f.now
            other.plan(other.day.plusDays(3))
            tick()
            assertTrue(delivered.isEmpty())
            f.plan(f.day.plusDays(8))
            outbox.dutyDelivery.prepare(f.now)
            ds.connection.use { c ->
                c.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=?", f.venue, STAFF)
            }
            tick()
            ds.connection.use { c ->
                c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'STAFF')", f.venue, STAFF)
            }
            assertEquals("false", f.state(STAFF).getValue("telegramEnabled").jsonPrimitive.content)
            tick()
            assertTrue(delivered.isEmpty())
        }
    }
}
