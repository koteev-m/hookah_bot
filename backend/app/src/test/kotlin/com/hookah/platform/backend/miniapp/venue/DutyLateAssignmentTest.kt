package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.DutyManagerLimitException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.StaffShiftCanceledConflictException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.api.StaffShiftDateConflictException
import com.hookah.platform.backend.api.StaffShiftImmutableException
import com.hookah.platform.backend.api.StaffShiftTodayOverrideException
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleBatchAssignment
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleBatchOperation
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleConfirmationState
import com.hookah.platform.backend.miniapp.venue.staff.StaffShiftWrite
import com.hookah.platform.backend.miniapp.venue.staff.StaffTodayShiftMutationResult
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffShift
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Clock
import java.time.LocalTime
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DutyLateAssignmentTest {
    @Test
    fun h2() = exercise(h2Seating())

    @Test
    fun postgres() = exercise(PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()))

    private fun JsonObject.value(key: String) = getValue(key).jsonPrimitive.content

    @Test
    fun manualTodayH2() = manualToday(h2Seating())

    @Test
    fun manualTodayPostgres() = manualToday(PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()))

    private fun manualToday(source: HikariDataSource) =
        source.use { ds ->
            runBlocking<Unit> {
                val f = DutyDayFixture.setup(ds)
                ds.connection.use {
                    it.write(
                        "UPDATE staff_profiles SET published_at=CURRENT_TIMESTAMP, is_guest_visible=TRUE WHERE id=?",
                        f.profile,
                    )
                }
                val start = LocalTime.of(5, 50)
                val end = LocalTime.of(6, 5)
                var day = f.day

                suspend fun mark(): VenueStaffShift {
                    val input = StaffShiftWrite(null, null, "active", true, true)
                    val result =
                        f.profiles.upsertTodayShift(
                            f.venue,
                            f.profile,
                            day,
                            OWNER,
                            VenueRole.OWNER,
                            input,
                            f.audit,
                            Clock.fixed(f.now, f.zone),
                        )
                    return (result as StaffTodayShiftMutationResult.Success).shift
                }

                suspend fun create(batch: Boolean): VenueStaffShift {
                    val clock = Clock.fixed(f.now, ZoneOffset.UTC)
                    if (!batch) {
                        return checkNotNull(
                            f.profiles.createScheduledShift(
                                f.venue, f.profile, day, start, end, OWNER, clock, f.zone, f.audit,
                            ),
                        ).shift
                    }
                    val item =
                        StaffScheduleBatchAssignment(f.profile, day, start, end, StaffScheduleBatchOperation.CREATE)
                    return f.profiles.mutateScheduledShiftsBatch(
                        f.venue,
                        listOf(item),
                        OWNER,
                        clock,
                        f.zone,
                        f.audit,
                    ).single().shift
                }

                for (mode in listOf("FREE", "SHIFT")) {
                    f.mode(mode)
                    for ((before, after) in listOf(0 to 0, 30 to 60)) {
                        ds.connection.use {
                            it.write(
                                "UPDATE venues SET duty_before_minutes=?, duty_after_minutes=? WHERE id=?",
                                before,
                                after,
                                f.venue,
                            )
                        }
                        for (minutes in listOf(30, 15, 5, 4, 1, 0, -1)) {
                            day = day.plusDays(1)
                            val planned = day.atTime(start).atZone(f.zone).toInstant()
                            f.now = planned.minusSeconds(minutes * 60L)
                            val original = mark()
                            assertEquals(
                                0,
                                ds.connection.use { c ->
                                    c.rows(
                                        "SELECT COUNT(*) FROM staff_shifts WHERE staff_profile_id=? AND shift_date=?",
                                        f.profile,
                                        day,
                                    ) { it.getInt(1) }.single()
                                },
                            )
                            val batch = minutes % 2 == 0
                            val saved = create(batch)
                            assertEquals(original, mark())
                            assertEquals(f.now, saved.updatedAt)
                            assertTrue(!saved.isGuestVisible && !saved.manuallyMarkedActive)
                            val guest = f.profiles.listPublicTodayStaff(f.venue, day).single()
                            assertEquals("active", guest.shiftStatus)
                            assertNull(guest.startsAt)
                            assertNull(guest.endsAt)
                            assertEquals(start, saved.startsAt)
                            assertEquals(end, saved.endsAt)
                            if (minutes > 0) {
                                assertFailsWith<StaffShiftDateConflictException> { create(!batch) }
                            } else {
                                assertFailsWith<StaffShiftImmutableException> { create(!batch) }
                            }
                            val state = f.state(STAFF)
                            assertEquals(mode, state.value("mode"))
                            assertEquals((mode == "FREE" || minutes <= before).toString(), state.value("canWork"))
                            val row = f.row(STAFF, saved.id)
                            assertEquals("PLANNED", row.value("status"))
                            assertEquals("null", row.value("actualStart"))
                            assertEquals("ASSIGN", row.getValue("history").jsonArray.single().jsonObject.value("kind"))
                            assertEquals(planned.toString(), row.value("planStart"))
                            assertEquals(planned.plusSeconds(900).toString(), row.value("planEnd"))
                            ds.connection.use { c ->
                                assertEquals(
                                    listOf("STAFF_SHIFT_CREATED"),
                                    c.rows(
                                        "SELECT action FROM audit_log WHERE entity_type='staff_shift' " +
                                            "AND entity_id=? ORDER BY id",
                                        saved.id,
                                    ) { it.getString(1) },
                                )
                            }
                        }
                    }
                }

                fun legacy(canceled: Boolean): Long {
                    day = day.plusDays(1)
                    f.now = day.atStartOfDay(f.zone).toInstant()
                    return ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,status," +
                                "manually_marked_active,is_guest_visible,created_by_user_id) VALUES(?,?,?,?,?,?,?)",
                            f.venue,
                            f.profile,
                            day,
                            if (canceled) "canceled" else "active",
                            !canceled,
                            !canceled,
                            OWNER,
                        )
                    }
                }
                for (canceled in listOf(false, true)) {
                    val id = legacy(canceled)
                    ds.connection.use { it.write("UPDATE staff_shifts SET legacy_today_only=TRUE WHERE id=?", id) }
                    assertTrue(id != create(canceled).id)
                    assertTrue(f.profiles.listPublicTodayStaff(f.venue, day).isEmpty())
                }
                val protected =
                    listOf("starts_at=TIME '05:00:00'", "duty_stopped_at=CURRENT_TIMESTAMP", "duty_subject_id=$STAFF")
                for (field in protected) {
                    val id = legacy(false)
                    ds.connection.use { it.write("UPDATE staff_shifts SET $field WHERE id=?", id) }
                    assertFailsWith<StaffShiftTodayOverrideException> { create(true) }
                }
                val stopped = legacy(false)
                ds.connection.use {
                    it.write(
                        "INSERT INTO staff_time_events(venue_id,shift_id,subject_id,actor_id,actor_name," +
                            "subject_name,kind,reason) VALUES (?,?,?,?,'Владелец','Сотрудник','STOP','Стоп')",
                        f.venue,
                        stopped,
                        STAFF,
                        OWNER,
                    )
                }
                assertFailsWith<StaffShiftTodayOverrideException> { create(true) }
            }
        }

    private fun exercise(source: HikariDataSource) =
        source.use { ds ->
            runBlocking<Unit> {
                val f = DutyDayFixture.setup(ds)
                f.mode("FREE")
                val other = seedSeating(ds).first
                val manager = 1003L
                val foreignProfile =
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')",
                            other,
                            manager,
                        )
                        c.insert(
                            "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                                "VALUES (?,?,'Другая команда',?)",
                            other,
                            STAFF,
                            OWNER,
                        )
                    }
                val unassigned =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                                "VALUES (?,?,'Без членства',?)",
                            f.venue,
                            manager,
                            OWNER,
                        )
                    }
                val tomorrow = f.day.plusDays(1)
                val start = f.day.atTime(22, 0).atZone(f.zone).toInstant()
                val end = tomorrow.atTime(3, 0).atZone(f.zone).toInstant()
                val recorded = end.minusSeconds(1800)

                fun clock() = Clock.fixed(f.now, ZoneOffset.UTC)

                suspend fun assign(
                    actor: Long = OWNER,
                    profile: Long = f.profile,
                ) = f.profiles.createScheduledShift(
                    f.venue, profile, f.day, LocalTime.of(22, 0), LocalTime.of(3, 0),
                    actor, clock(), f.zone, f.audit,
                )

                f.now = end
                assertFailsWith<InvalidInputException> { assign() }
                f.now = end.plusSeconds(1)
                assertFailsWith<InvalidInputException> { assign() }
                f.now = recorded
                assertFailsWith<ForbiddenException> { assign(STAFF) }
                assertFailsWith<ForbiddenException> { assign(manager) }
                assertNull(assign(profile = foreignProfile))
                assertFailsWith<InvalidInputException> { assign(profile = unassigned) }
                assertFailsWith<StaffShiftConfirmationStaleException> {
                    f.profiles.createScheduledShift(
                        f.venue, f.profile, f.day, LocalTime.of(22, 0), LocalTime.of(3, 0),
                        OWNER, clock(), ZoneOffset.UTC, f.audit,
                    )
                }
                val shift = checkNotNull(assign()).shift
                assertEquals(OWNER, shift.createdByUserId)
                assertEquals(recorded, shift.updatedAt)
                assertFailsWith<StaffShiftImmutableException> { assign() }
                val free = f.state(STAFF)
                assertEquals("FREE", free.value("mode"))
                assertEquals("false", free.value("active"))
                assertEquals("null", free.value("since"))
                val row = f.row(STAFF, shift.id)
                assertEquals("true", row.value("lateAssignment"))
                assertEquals("PLANNED", row.value("status"))
                assertEquals("null", row.value("actualStart"))
                assertEquals(start.toString(), row.value("originalStart"))
                assertEquals(end.toString(), row.value("originalEnd"))
                val assignment = row.getValue("history").jsonArray.single().jsonObject
                assertEquals("ASSIGN", assignment.value("kind"))
                assertEquals(recorded.toString(), assignment.value("at"))
                assertEquals(start.toString(), assignment.value("start"))
                assertEquals(end.toString(), assignment.value("end"))
                assertEquals(
                    listOf(OWNER to STAFF),
                    ds.connection.use { c ->
                        c.rows(
                            "SELECT actor_id,subject_id FROM staff_time_events WHERE venue_id=? AND shift_id=?",
                            f.venue,
                            shift.id,
                        ) { it.getLong(1) to it.getLong(2) }
                    },
                )
                f.mode("SHIFT")
                assertEquals(recorded.toString(), f.state(STAFF).value("since"))
                f.now = recorded.minusSeconds(1)
                assertEquals("false", f.state(STAFF).value("canWork"))
                f.now = end
                f.mode("FREE")
                assertEquals("PRELIMINARY", f.row(STAFF, shift.id).value("status"))
                f.entry(STAFF, shift.id, "REPORT", "22:00", "03:00")
                val blocked = f.row(OWNER, shift.id)
                assertEquals("DISPUTED", blocked.value("status"))
                assertEquals("false", blocked.value("canResolve"))
                assertTrue(blocked.value("resolveBlockedReason").contains("нет независимого руководителя"))
                for (action in listOf("RESOLVE", "CORRECT")) {
                    assertFailsWith<ForbiddenException> { f.entry(OWNER, shift.id, action, "22:00", "03:00") }
                }
                assertEquals("1", f.state(OWNER).value("openDisputes"))

                // An unrelated report remains actionable while the original author is the sole approver.
                val extra =
                    DutyCommand(
                        "OFF_PLAN",
                        f.version(STAFF),
                        reason = "Помощь",
                        actualStart = "2030-01-07T09:00",
                        actualEnd = "2030-01-07T10:00",
                    )
                f.repo().details(STAFF, f.venue, extra)
                val separate =
                    f.state(OWNER).getValue("records").jsonArray.map { it.jsonObject }.single {
                        it.value("unscheduled") == "true"
                    }
                assertEquals("true", separate.value("canResolve"))
                f.repo().details(
                    OWNER,
                    f.venue,
                    extra.copy(
                        action = "RESOLVE",
                        version = separate.value("version"),
                        shiftId = separate.value("shiftId").toLong(),
                    ),
                )
                assertEquals("1", f.state(OWNER).value("openDisputes"))
                ds.connection.use {
                    it.write(
                        "INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')",
                        f.venue,
                        manager,
                    )
                }
                assertEquals("false", f.row(OWNER, shift.id).value("canResolve"))
                assertEquals("true", f.row(manager, shift.id).value("canResolve"))
                f.entry(manager, shift.id, "RESOLVE", "22:00", "03:00")
                assertEquals("CONFIRMED", f.row(STAFF, shift.id).value("status"))
                assertEquals("0", f.state(OWNER).value("openDisputes"))
                assertFailsWith<DutyManagerLimitException> { assign(manager, unassigned) }

                val planned = f.plan(tomorrow)
                val canceled =
                    checkNotNull(
                        f.profiles.cancelScheduledShift(
                            f.venue,
                            planned.id,
                            planned.updatedAt,
                            StaffScheduleConfirmationState.SCHEDULED,
                            OWNER,
                            clock(),
                            f.zone,
                            f.audit,
                        ),
                    ).shift
                f.now = tomorrow.atTime(12, 0).atZone(f.zone).toInstant()
                val denial =
                    assertFailsWith<StaffShiftCanceledConflictException> {
                        f.profiles.createScheduledShift(
                            f.venue, f.profile, tomorrow, LocalTime.NOON, LocalTime.MIDNIGHT,
                            manager, clock(), f.zone, f.audit,
                        )
                    }
                assertTrue(denial.message.orEmpty().contains("табель"))
                assertTrue("«Восстановить»" !in denial.message.orEmpty())
                assertFailsWith<StaffShiftImmutableException> {
                    f.profiles.restoreScheduledShift(
                        f.venue, canceled.id, null, null, canceled.updatedAt, manager, clock(), f.zone, f.audit,
                    )
                }
                assertEquals("CANCELED", f.row(STAFF, canceled.id).value("status"))
            }
        }
}
