package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.analytics.AnalyticsChannel
import com.hookah.platform.backend.api.DutyManagerLimitException
import com.hookah.platform.backend.api.DutyRequiredException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.miniapp.venue.menu.MenuItemAvailabilitySource
import com.hookah.platform.backend.miniapp.venue.menu.MenuOptionAvailabilitySource
import com.hookah.platform.backend.miniapp.venue.menu.VenueMenuRepository
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffProfileWrite
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleBatchAssignment
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleBatchOperation
import com.hookah.platform.backend.miniapp.venue.staff.StaffScheduleConfirmationState
import com.hookah.platform.backend.miniapp.venue.staff.StaffShiftWrite
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffModuleSettingsRepository
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffModuleSettingsWrite
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffMutationSource
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffProfileRepository
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.sql.Connection
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

internal fun Connection.dutyFixture(
    venue: Long,
    user: Long,
    now: Instant,
    version: String = "one",
): Long {
    val local = now.atZone(ZoneOffset.UTC).minusMinutes(20)
    write("UPDATE venue_settings SET timezone='UTC', team_schedule_module_enabled=TRUE WHERE venue_id=?", venue)
    write("UPDATE venue_members SET duty_version=? WHERE venue_id=? AND user_id=?", version, venue, user)
    val profile =
        insert(
            "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) VALUES (?,?,'Анна',?)",
            venue,
            user,
            user,
        )
    return insert(
        "INSERT INTO staff_shifts(venue_id,staff_profile_id,duty_subject_id,shift_date," +
            "starts_at,ends_at,status,created_by_user_id,is_guest_visible) " +
            "VALUES (?,?,?,?,?,?,'scheduled',?,FALSE)",
        venue,
        profile,
        user,
        local.toLocalDate(),
        local.toLocalTime(),
        local.plusHours(2).toLocalTime(),
        user,
    )
}

internal fun Connection.stopFixture(
    venue: Long,
    user: Long,
) = write(
    "UPDATE staff_shifts SET duty_stopped_at=CURRENT_TIMESTAMP WHERE venue_id=? AND duty_subject_id=?",
    venue,
    user,
)

class PersonalDutyTest {
    @Test
    fun h2() = exercise(h2Seating())

    @Test
    fun postgres() = exercise(PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()))

    private fun JsonObject.field(key: String) = getValue(key).jsonPrimitive.content

    private fun exercise(source: HikariDataSource) {
        source.use { ds ->
            runBlocking {
                val (venue, tables) = seedSeating(ds)
                val manager = 1003L
                val audit = AuditLogRepository(ds)
                var now = Instant.parse("2030-01-07T18:00:00Z")

                fun clock() = Clock.fixed(now, ZoneOffset.UTC)

                fun repo() = PersonalDuties(ds, audit, clock())

                suspend fun state(user: Long = STAFF) = repo().details(user, venue)

                suspend fun apply(
                    actor: Long,
                    action: String,
                    member: Long? = null,
                    policy: String? = null,
                    mode: String? = null,
                ): JsonObject {
                    val current = state(member ?: actor)
                    val preview = current["modePreview"]?.jsonObject?.field("version")
                    val command =
                        DutyCommand(
                            action,
                            current.field("version"),
                            member,
                            mode,
                            policy,
                            previewVersion = preview.takeIf { action == "MODE" },
                        )
                    return repo().details(actor, venue, command)
                }
                ds.connection.use { c ->
                    c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')", venue, manager)
                }
                assertEquals("FREE", state().field("mode"))
                assertEquals("true", state().field("canWork"))
                val old = state().field("version")
                apply(OWNER, "MODE", mode = "SHIFT")
                assertEquals("OFF", state().field("start"))
                assertEquals("false", state().field("alerts"))
                assertFailsWith<DutyRequiredException> {
                    repo().details(STAFF, venue, DutyCommand("START", old))
                }
                val menu = VenueMenuRepository(ds)
                assertFailsWith<DutyRequiredException> {
                    menu.setItemAvailability(venue, 1L, false, STAFF, MenuItemAvailabilitySource.VENUE_MINI_APP)
                }
                assertFailsWith<DutyRequiredException> {
                    menu.setOptionAvailability(venue, 1L, false, STAFF, MenuOptionAvailabilitySource.VENUE_MINI_APP)
                }
                assertEquals("false", state(OWNER).field("unattended"))
                val testClock = now
                now = Instant.now()
                ds.connection.use {
                    it.write(
                        "INSERT INTO staff_calls(venue_id,table_id,reason,status) VALUES (?,?,'COME','NEW')",
                        venue,
                        tables.first(),
                    )
                }
                repeat(2) { assertEquals("true", state(OWNER).field("unattended")) }
                assertEquals("false", state().field("unattended"))
                ds.connection.use { it.dutyFixture(venue, STAFF, now) }
                assertEquals("false", state(OWNER).field("unattended"))
                val calls =
                    StaffCallRepository(ds, { checkpoint, _ ->
                        if (checkpoint == "BEFORE_LOCK") {
                            ds.connection.use { it.stopFixture(venue, STAFF) }
                        }
                    })
                assertFailsWith<DutyRequiredException> {
                    calls.ackStaffCall(venue, 1L, STAFF, AnalyticsChannel.MINIAPP)
                }
                assertEquals("true", state(OWNER).field("unattended"))
                now = testClock
                val managerProfile =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                                "VALUES (?,?,'Управляющий',?)",
                            venue,
                            manager,
                            OWNER,
                        )
                    }
                ds.connection.use { c ->
                    c.write("UPDATE venue_settings SET timezone='Europe/Moscow' WHERE venue_id=?", venue)
                    c.write("DELETE FROM staff_shifts WHERE venue_id=?", venue)
                    c.write("DELETE FROM staff_profiles WHERE linked_user_id=?", STAFF)
                }
                assertFailsWith<ForbiddenException> { apply(manager, "POLICY", manager, "ALWAYS") }
                apply(OWNER, "POLICY", manager, "ALWAYS")
                val profiles = VenueStaffProfileRepository(ds)
                val date = LocalDate.of(2030, 1, 14)
                val startTime = LocalTime.of(10, 0)
                val endTime = LocalTime.of(18, 0)
                assertFailsWith<DutyManagerLimitException> {
                    profiles.createScheduledShift(
                        venue, managerProfile, date, startTime, endTime, manager, clock(), ZoneOffset.UTC, audit,
                    )
                }
                val batch =
                    StaffScheduleBatchAssignment(
                        managerProfile,
                        date,
                        startTime,
                        endTime,
                        StaffScheduleBatchOperation.CREATE,
                    )
                assertFailsWith<DutyManagerLimitException> {
                    profiles.mutateScheduledShiftsBatch(
                        venue,
                        listOf(batch),
                        manager,
                        clock(),
                        ZoneOffset.UTC,
                        audit,
                    )
                }
                val modules = VenueStaffModuleSettingsRepository(ds)
                val config = modules.get(venue)
                assertFailsWith<DutyManagerLimitException> {
                    modules.update(
                        venue,
                        manager,
                        config.updatedAt,
                        VenueStaffModuleSettingsWrite(false, config.guestTeamVisible, config.todayStaffSource),
                        audit,
                    )
                }
                assertTrue(modules.get(venue).teamScheduleModuleEnabled)
                val staff =
                    ds.connection.use { c ->
                        c.insert(
                            "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                                "VALUES (?,?,'Алина',?)",
                            venue,
                            STAFF,
                            OWNER,
                        )
                    }
                val zone = ZoneId.of("Europe/Moscow")
                val day = LocalDate.parse("2030-01-08")
                val slot =
                    profiles.createScheduledShift(
                        venue, staff, day,
                        LocalTime.of(
                            18,
                            0,
                        ),
                        LocalTime.of(4, 0), manager, clock(), zone, audit,
                    )!!.shift
                assertEquals("2030-01-08T15:00:00Z", state().field("nextStart"))
                assertEquals("Алина", state().field("name"))
                assertEquals(1, state().getValue("notices").jsonArray.size)
                now = Instant.parse("2030-01-08T14:29:59Z")
                assertEquals("false", state().field("canWork"))
                now = now.plusSeconds(1)
                assertEquals("true", state().field("alerts"))
                assertEquals("2030-01-09T02:00:00Z", state().field("until"))
                val ownerState = state(OWNER)
                repo().details(
                    OWNER,
                    venue,
                    DutyCommand("BUFFER", ownerState.field("version"), beforeMinutes = 15, afterMinutes = 45),
                )
                assertEquals("false", state().field("canWork"))
                now = Instant.parse("2030-01-08T22:00:00Z")
                assertEquals("true", state().field("canWork"))
                ds.connection.use {
                    it.write(
                        "UPDATE venue_settings SET team_schedule_module_enabled=FALSE WHERE venue_id=?",
                        venue,
                    )
                }
                assertEquals("false", state().field("canWork"))
                ds.connection.use {
                    it.write(
                        "UPDATE venue_settings SET team_schedule_module_enabled=TRUE WHERE venue_id=?",
                        venue,
                    )
                }
                val extension =
                    profiles.updateScheduledShift(
                        venue, slot.id, day, slot.startsAt!!,
                        LocalTime.of(
                            5,
                            0,
                        ),
                        slot.updatedAt, manager, clock(), zone, audit,
                    )
                assertEquals(LocalTime.of(5, 0), extension!!.shift.endsAt)
                assertEquals("2030-01-09T02:45:00Z", state().field("until"))
                now = Instant.parse("2030-01-09T02:44:59Z")
                assertEquals("true", state().field("canWork"))
                now = now.plusSeconds(1)
                assertEquals("false", state().field("canWork"))

                suspend fun row(who: Long) =
                    state(who).getValue("records").jsonArray.first {
                        it.jsonObject.field("shiftId") == slot.id.toString()
                    }.jsonObject
                assertEquals("PRELIMINARY", row(STAFF).field("status"))
                assertEquals("2030-01-09T01:00:00Z", row(STAFF).field("originalEnd"))
                assertEquals("2030-01-09T02:00:00Z", row(STAFF).field("planEnd"))

                suspend fun command(
                    who: Long,
                    action: String,
                    start: String = "18:00",
                    end: String = "05:00",
                    absent: Boolean = false,
                ) = DutyCommand(
                    action,
                    row(who).field("version"),
                    shiftId = slot.id,
                    reason = "Уточнение",
                    actualStart = if (absent) null else "2030-01-08T$start",
                    actualEnd = if (absent) null else "2030-01-09T$end",
                    absent = absent,
                )
                val adjustment = command(manager, "CORRECT", "18:15", "04:30")
                val broken =
                    PersonalDuties(
                        ds,
                        { _, _, _, _, _, _, _ -> error("audit unavailable") },
                        Clock.fixed(now, ZoneOffset.UTC),
                    )
                assertFailsWith<IllegalStateException> { broken.details(manager, venue, adjustment) }
                assertEquals("PRELIMINARY", row(STAFF).field("status"))
                repo().details(manager, venue, adjustment)
                assertFailsWith<StaffShiftConfirmationStaleException> { repo().details(manager, venue, adjustment) }
                val report = command(STAFF, "REPORT", "17:55", "05:15")
                repo().details(STAFF, venue, report)
                assertEquals("1", state(OWNER).field("openDisputes"))
                assertEquals("DISPUTED", row(OWNER).field("status"))
                apply(OWNER, "MODE", mode = "FREE")
                val recordBefore = row(STAFF)
                profiles.upsertTodayShift(
                    venue,
                    staff,
                    now.atZone(zone).toLocalDate(),
                    manager,
                    VenueRole.MANAGER,
                    StaffShiftWrite(null, null, "active", true, true),
                    audit,
                    clock(),
                )
                assertEquals(recordBefore, row(STAFF))
                assertEquals("DISPUTED", row(OWNER).field("status"))
                apply(OWNER, "MODE", mode = "SHIFT")
                assertEquals("false", row(manager).field("canResolve"))
                assertFailsWith<ForbiddenException> { repo().details(manager, venue, command(manager, "RESOLVE")) }
                assertFailsWith<ForbiddenException> { repo().details(manager, venue, command(manager, "CORRECT")) }
                repo().details(OWNER, venue, command(OWNER, "RESOLVE", "17:55", "05:15"))
                assertEquals("0", state(OWNER).field("openDisputes"))
                assertEquals("CONFIRMED", row(STAFF).field("status"))
                val log = row(STAFF).getValue("history").jsonArray.map { it.jsonObject }
                assertEquals(listOf("ASSIGN", "CHANGE", "CORRECT", "REPORT", "RESOLVE"), log.map { it.field("kind") })
                assertEquals("2030-01-08T15:15:00Z", log.last().field("previousStart"))
                assertEquals("2030-01-08T14:55:00Z", log.last().field("start"))
                assertEquals("false", state().field("canWork"))
                val extra =
                    DutyCommand(
                        "OFF_PLAN",
                        state().field("version"),
                        reason = "Помощь",
                        actualStart = "2030-01-07T17:00",
                        actualEnd = "2030-01-07T20:00",
                    )
                assertFailsWith<InvalidInputException> {
                    repo().details(
                        manager,
                        venue,
                        extra.copy(
                            version = state(manager).field("version"),
                            userId = STAFF,
                            actualStart = "2030-01-08T23:00",
                            actualEnd = "2030-01-09T04:00",
                        ),
                    )
                }
                repo().details(STAFF, venue, extra)
                assertFailsWith<StaffShiftConfirmationStaleException> { repo().details(STAFF, venue, extra) }
                assertEquals("1", state(OWNER).field("openDisputes"))
                assertEquals("false", state().field("canWork"))
                val second =
                    profiles.createScheduledShift(
                        venue, staff,
                        day.plusDays(
                            1,
                        ),
                        LocalTime.of(5, 55), LocalTime.NOON, manager, clock(), zone, audit,
                    )!!.shift
                assertEquals("true", state().field("canWork"))

                suspend fun secondRow() = state(manager).getValue("records").jsonArray.first().jsonObject

                suspend fun changeSecond(action: String) =
                    repo().details(
                        manager,
                        venue,
                        DutyCommand(
                            action,
                            secondRow().field("version"),
                            shiftId = second.id,
                            reason = "Нет на месте",
                            absent = action == "CORRECT",
                        ),
                    )
                now = now.minusSeconds(10)
                assertEquals("true", state().field("active"))
                assertFailsWith<InvalidInputException> { changeSecond("CORRECT") }
                changeSecond("STOP")
                assertEquals(
                    2,
                    ds.connection.use { c ->
                        c.rows(
                            "SELECT COUNT(*) FROM staff_shifts WHERE duty_stopped_at IS NOT NULL",
                        ) { it.getInt(1) }.single()
                    },
                )
                assertEquals("false", state().field("canWork"))
                now = now.plusSeconds(3600)
                changeSecond("CORRECT")
                assertEquals("true", secondRow().field("absent"))
                assertEquals("false", state().field("canWork"))
                assertEquals("true", secondRow().field("stopped"))
                assertEquals(
                    1,
                    state().getValue("notices").jsonArray.count {
                        it.jsonObject.field("message").startsWith("Уточнено рабочее время · 2030-01-09")
                    },
                )
                val third =
                    profiles.createScheduledShift(
                        venue, staff, day.plusDays(2), LocalTime.NOON, LocalTime.of(20, 0),
                        manager, clock(), zone, audit,
                    )!!.shift
                for (other in listOf(null, OWNER)) {
                    assertFailsWith<InvalidInputException> {
                        profiles.updateProfile(venue, staff, OWNER, VenueRole.OWNER, false, audit) {
                            StaffProfileWrite(
                                other,
                                it.displayName,
                                it.roleLabel,
                                it.subtype,
                                it.photoRef,
                                it.bio,
                                it.tags,
                                it.isGuestVisible,
                            )
                        }
                    }
                }
                profiles.cancelScheduledShift(
                    venue,
                    third.id,
                    third.updatedAt,
                    StaffScheduleConfirmationState.SCHEDULED,
                    manager,
                    clock(),
                    zone,
                    audit,
                )
                assertEquals("CANCELED", secondRow().field("status"))
                assertFailsWith<InvalidInputException> {
                    repo().details(
                        manager,
                        venue,
                        DutyCommand(
                            "CORRECT",
                            secondRow().field("version"),
                            shiftId = third.id,
                            reason = "Не вышел",
                            absent = true,
                        ),
                    )
                }
                assertEquals(
                    "Смена отменена · 2030-01-10",
                    state().getValue("notices").jsonArray.first().jsonObject.field("message"),
                )
                now = now.plusSeconds(2L * 86400)
                val reportThird =
                    DutyCommand(
                        "REPORT",
                        state().getValue("records").jsonArray.first().jsonObject.field("version"),
                        shiftId = third.id,
                        reason = "Вышла",
                        actualStart = "2030-01-10T12:00",
                        actualEnd = "2030-01-10T20:00",
                    )
                repo().details(STAFF, venue, reportThird)
                now = now.plusSeconds(40L * 86400)
                assertEquals("DISPUTED", secondRow().field("status"))
                repo().details(
                    OWNER,
                    venue,
                    reportThird.copy(
                        action = "RESOLVE",
                        version = state(OWNER).getValue("records").jsonArray.first().jsonObject.field("version"),
                    ),
                )
                assertEquals("CONFIRMED", state().getValue("records").jsonArray.first().jsonObject.field("status"))
                val offRow =
                    state(OWNER).getValue("records").jsonArray.single {
                        it.jsonObject.field("unscheduled") == "true"
                    }.jsonObject
                repo().details(
                    OWNER,
                    venue,
                    extra.copy(
                        action = "RESOLVE",
                        version = offRow.field("version"),
                        shiftId = offRow.field("shiftId").toLong(),
                    ),
                )
                assertEquals("0", state(OWNER).field("openDisputes"))
                assertEquals(2, state().getValue("records").jsonArray.size)
                val staffRepo = VenueStaffRepository(ds)
                for (role in listOf(VenueRole.STAFF, VenueRole.MANAGER)) {
                    staffRepo.updateRoleWithOwnerGuard(
                        venue,
                        OWNER,
                        manager,
                        role,
                        VenueStaffMutationSource.VENUE_MINI_APP,
                    )
                    assertFalse(ds.connection.use { DutyAccess.read(it, manager, venue, now).canWork })
                }
                val originalModeKey = state(OWNER).field("version")
                apply(OWNER, "MODE", mode = "FREE")
                assertTrue(ds.connection.use { DutyAccess.read(it, STAFF, venue, now).canWork })
                apply(OWNER, "MODE", mode = "SHIFT")
                assertFailsWith<StaffShiftConfirmationStaleException> {
                    repo().details(OWNER, venue, DutyCommand("MODE", originalModeKey, mode = "FREE"))
                }
                assertEquals("false", state().field("canWork"))
            }
        }
    }
}
