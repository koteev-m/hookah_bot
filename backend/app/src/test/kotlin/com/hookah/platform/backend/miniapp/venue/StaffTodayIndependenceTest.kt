package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.StaffShiftCanceledConflictException
import com.hookah.platform.backend.api.StaffShiftImmutableException
import com.hookah.platform.backend.api.StaffShiftStaleException
import com.hookah.platform.backend.miniapp.guest.GuestTodayStaffResolver
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleConfirmationState
import com.hookah.platform.backend.miniapp.venue.staff.StaffShiftWrite
import com.hookah.platform.backend.miniapp.venue.staff.StaffTodayShiftMutationResult
import com.hookah.platform.backend.miniapp.venue.staff.TodayStaffSource
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffModuleSettings
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffShift
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonPrimitive
import java.time.Clock
import java.time.Instant
import java.time.LocalTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class StaffTodayIndependenceTest {
    @Test
    fun h2() = verify(h2Seating())

    @Test
    fun postgres() = verify(PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()))

    private fun verify(source: HikariDataSource) =
        source.use { ds ->
            runBlocking<Unit> {
                val f = DutyDayFixture.setup(ds)
                val repo = f.profiles
                val guest = GuestTodayStaffResolver(repo)
                val day = f.day

                fun clock() = Clock.fixed(f.now, f.zone)

                fun at(time: String) = day.atTime(LocalTime.parse(time)).atZone(f.zone).toInstant()

                suspend fun show(
                    on: Boolean,
                    expected: Instant? = null,
                    revision: Instant? = null,
                ): VenueStaffShift {
                    val result =
                        repo.upsertTodayShift(
                            f.venue, f.profile, day, OWNER, VenueRole.OWNER,
                            StaffShiftWrite(null, null, if (on) "active" else "canceled", on, on),
                            f.audit, clock(), true, expected, revision,
                        )
                    return (result as StaffTodayShiftMutationResult.Success).shift
                }

                suspend fun visible(
                    source: TodayStaffSource,
                    instant: Instant = f.now,
                ): Boolean {
                    val settings = VenueStaffModuleSettings(true, true, source, f.now)
                    val person = guest.resolve(f.venue, instant, f.zone, settings).singleOrNull() ?: return false
                    assertEquals(f.profile, person.id)
                    assertNull(person.startsAt)
                    assertNull(person.endsAt)
                    return true
                }

                suspend fun cancel(plan: VenueStaffShift) =
                    checkNotNull(
                        repo.cancelScheduledShift(
                            f.venue,
                            plan.id,
                            plan.updatedAt,
                            StaffScheduleConfirmationState.SCHEDULED,
                            OWNER,
                            clock(),
                            f.zone,
                            f.audit,
                        ),
                    ).shift

                suspend fun restore(plan: VenueStaffShift) =
                    checkNotNull(
                        repo.restoreScheduledShift(
                            f.venue, plan.id, LocalTime.of(23, 0), LocalTime.of(4, 0),
                            plan.updatedAt, OWNER, clock(), f.zone, f.audit,
                        ),
                    ).shift

                fun publish(visible: Boolean) {
                    ds.connection.use { c ->
                        c.write(
                            "UPDATE staff_profiles SET published_at=CURRENT_TIMESTAMP, is_guest_visible=? WHERE id=?",
                            visible,
                            f.profile,
                        )
                    }
                }
                val manual = TodayStaffSource.MANUAL
                val schedule = TodayStaffSource.SCHEDULE
                f.mode("FREE")
                val staleProfile = Instant.parse("2001-01-01T00:00:00Z")
                assertFailsWith<StaffShiftStaleException> { show(true, revision = staleProfile) }
                val creating = async { f.plan() }
                val marking = async { show(true) }
                val plan = creating.await()
                val first = marking.await()
                assertEquals(first, show(true))
                assertFalse(visible(manual))
                publish(true)
                assertTrue(visible(manual))
                assertFalse(visible(schedule))
                val off = async { show(false, first.updatedAt) }
                val edited =
                    checkNotNull(
                        repo.updateScheduledShift(
                            f.venue, plan.id, day, LocalTime.of(13, 0), LocalTime.of(20, 0),
                            plan.updatedAt, OWNER, clock(), f.zone, f.audit,
                        ),
                    ).shift
                val hidden = off.await()
                assertFalse(visible(manual))
                assertFailsWith<StaffShiftStaleException> { show(true, first.updatedAt) }
                assertFailsWith<StaffShiftStaleException> { show(true, hidden.updatedAt, staleProfile) }
                val on = show(true, hidden.updatedAt)
                assertFailsWith<StaffShiftStaleException> { cancel(plan) }
                val canceled = cancel(edited)
                assertTrue(visible(manual))
                assertFailsWith<StaffShiftCanceledConflictException> { f.plan() }
                val restored = restore(canceled)
                assertEquals(plan.id, restored.id)
                assertEquals(plan.createdAt, restored.createdAt)
                assertFailsWith<StaffShiftStaleException> { restore(canceled) }
                assertTrue(visible(manual))
                assertFalse(visible(schedule, at("22:59")))
                assertTrue(visible(schedule, at("23:00")))
                val midnight = day.plusDays(1).atStartOfDay(f.zone).toInstant()
                assertTrue(visible(schedule, midnight))
                assertFalse(visible(manual, midnight))
                assertTrue(visible(schedule, midnight.plusSeconds(14399)))
                assertFalse(visible(schedule, midnight.plusSeconds(14400)))
                f.mode("SHIFT")
                f.now = at("22:55")
                val before = f.row(STAFF, plan.id)
                assertEquals("true", f.state(STAFF).getValue("canWork").jsonPrimitive.content)
                assertFalse(visible(schedule))
                assertTrue(visible(manual))
                show(false, on.updatedAt)
                assertFalse(visible(manual))
                assertEquals("true", f.state(STAFF).getValue("canWork").jsonPrimitive.content)
                assertEquals(before, f.row(STAFF, plan.id))
                publish(false)
                assertFalse(visible(schedule, midnight))
                val finalCancel = cancel(restored)
                ds.connection.use { c ->
                    assertEquals(
                        1,
                        c.rows("SELECT COUNT(*) FROM staff_today_visibility") { it.getInt(1) }.single(),
                    )
                    c.write("UPDATE staff_shifts SET duty_stopped_at=CURRENT_TIMESTAMP WHERE id=?", plan.id)
                }
                assertFailsWith<StaffShiftImmutableException> { restore(finalCancel) }
                val future = day.plusDays(1)
                var moving = f.plan(future)
                for (archived in listOf("active", "canceled")) {
                    val date = moving.shiftDate.plusDays(1)
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,status," +
                                "manually_marked_active,created_by_user_id,legacy_today_only) VALUES(?,?,?,?,?,?,TRUE)",
                            f.venue,
                            f.profile,
                            date,
                            archived,
                            archived == "active",
                            OWNER,
                        )
                    }
                    val changed =
                        checkNotNull(
                            repo.updateScheduledShift(
                                f.venue, moving.id, date, LocalTime.NOON, LocalTime.MIDNIGHT, moving.updatedAt,
                                OWNER, clock(), f.zone, f.audit,
                            ),
                        ).shift
                    assertEquals(moving.id, changed.id)
                    assertEquals(changed, repo.listScheduledShifts(f.venue, date, date).single().shift)
                    moving = changed
                }
                ds.connection.use { c ->
                    assertEquals(
                        2,
                        c.rows("SELECT count(*) FROM staff_shifts WHERE legacy_today_only") { it.getInt(1) }.single(),
                    )
                    c.write("DELETE FROM venue_members WHERE venue_id=? AND user_id=?", f.venue, STAFF)
                }
                assertFailsWith<InvalidInputException> { f.plan(day.plusDays(7)) }
                f.now = midnight
                assertFailsWith<StaffShiftStaleException> { show(true) }
            }
        }
}
