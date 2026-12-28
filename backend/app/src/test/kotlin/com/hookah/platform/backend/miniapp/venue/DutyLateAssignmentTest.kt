package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.DutyManagerLimitException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.StaffShiftCanceledConflictException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.api.StaffShiftImmutableException
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleConfirmationState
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
                            f.venue, planned.id, planned.updatedAt, StaffScheduleConfirmationState.SCHEDULED,
                            OWNER, f.now, tomorrow, f.zone, f.audit,
                        ),
                    ).shift
                f.now = tomorrow.atTime(12, 0).atZone(f.zone).toInstant()
                assertFailsWith<StaffShiftCanceledConflictException> {
                    f.profiles.createScheduledShift(
                        f.venue, f.profile, tomorrow, LocalTime.NOON, LocalTime.MIDNIGHT,
                        manager, clock(), f.zone, f.audit,
                    )
                }
                assertFailsWith<StaffShiftImmutableException> {
                    f.profiles.restoreScheduledShift(
                        f.venue, canceled.id, null, null, canceled.updatedAt, manager, clock(), f.zone, f.audit,
                    )
                }
                assertEquals("CANCELED", f.row(STAFF, canceled.id).value("status"))
            }
        }
}
