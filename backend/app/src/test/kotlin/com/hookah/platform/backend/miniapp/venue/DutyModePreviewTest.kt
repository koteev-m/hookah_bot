package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Clock
import java.time.LocalTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals

class DutyModePreviewTest {
    @Test
    fun h2() = exercise(h2Seating())

    @Test
    fun postgres() = exercise(PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()))

    private fun JsonObject.value(key: String) = getValue(key).jsonPrimitive.content

    private fun JsonObject.preview() = getValue("modePreview").jsonObject

    private fun JsonObject.person(user: Long) =
        preview().getValue("people").jsonArray.map { it.jsonObject }.single { it.value("userId") == user.toString() }

    private fun JsonObject.command() =
        DutyCommand(
            "MODE",
            value("version"),
            mode = preview().value("mode"),
            previewVersion = preview().value("version"),
        )

    private fun exercise(source: HikariDataSource) =
        source.use { ds ->
            runBlocking<Unit> {
                val f = DutyDayFixture.setup(ds)
                f.mode("FREE")
                val manager = 1003L
                val profile =
                    ds.connection.use { c ->
                        c.write(
                            "INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')",
                            f.venue,
                            manager,
                        )
                        c.insert(
                            "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                                "VALUES (?,?,'Ольга',?)",
                            f.venue,
                            manager,
                            OWNER,
                        )
                    }

                suspend fun stale(old: JsonObject) {
                    assertFailsWith<StaffShiftConfirmationStaleException> {
                        f.repo().details(OWNER, f.venue, old.command())
                    }
                    val fresh = f.state(OWNER)
                    assertEquals("FREE", fresh.value("mode"))
                    assertEquals(old.value("version"), fresh.value("version"))
                    assertEquals(old.preview().value("losingAccess"), fresh.preview().value("losingAccess"))
                    assertNotEquals(old.preview().value("version"), fresh.preview().value("version"))
                }

                val first = f.state(OWNER)
                assertEquals("SHIFT", first.preview().value("mode"))
                assertEquals("2", first.preview().value("losingAccess"))
                assertEquals("WORK", first.person(OWNER).value("after"))
                assertEquals("false", first.person(OWNER).value("alertsAfter"))
                assertEquals("Ольга", first.person(manager).value("name"))
                assertEquals("OFF", first.person(manager).value("after"))
                assertEquals("true", first.person(STAFF).value("linked"))
                for (user in listOf(STAFF, manager)) {
                    assertFalse("modePreview" in f.state(user))
                    assertFailsWith<ForbiddenException> { f.repo().details(user, f.venue, first.command()) }
                }
                assertFailsWith<StaffShiftConfirmationStaleException> {
                    f.repo().details(OWNER, f.venue, first.command().copy(previewVersion = null))
                }
                val other = seedSeating(ds).first
                val foreign = f.repo().details(OWNER, other).command()
                assertFailsWith<StaffShiftConfirmationStaleException> {
                    f.repo().details(OWNER, f.venue, first.command().copy(previewVersion = foreign.previewVersion))
                }
                assertEquals(first.preview(), f.state(OWNER).preview())

                ds.connection.use { it.write("UPDATE staff_profiles SET display_name='Вера' WHERE id=?", profile) }
                stale(first)
                val renamed = f.state(OWNER)
                ds.connection.use {
                    it.write(
                        "UPDATE venue_members SET duty_policy='VIEW' WHERE venue_id=? AND user_id=?",
                        f.venue,
                        manager,
                    )
                }
                stale(renamed)
                val view = f.state(OWNER)
                assertEquals("VIEW", view.person(manager).value("after"))
                ds.connection.use { it.write("UPDATE staff_profiles SET linked_user_id=NULL WHERE id=?", profile) }
                stale(view)
                assertEquals("false", f.state(OWNER).person(manager).value("linked"))
                ds.connection.use {
                    it.write("UPDATE staff_profiles SET linked_user_id=? WHERE id=?", manager, profile)
                }

                // At 11:30 one employee's buffer closes exactly when the other's opens.
                f.plan()
                f.profiles.createScheduledShift(
                    f.venue, profile, f.day, LocalTime.of(8, 0), LocalTime.of(10, 30),
                    OWNER, Clock.fixed(f.now, f.zone), f.zone, f.audit,
                )
                val boundary = f.day.atTime(11, 30).atZone(f.zone).toInstant()
                f.now = boundary.minusSeconds(1)
                val before = f.state(OWNER)
                assertEquals("1", before.preview().value("losingAccess"))
                assertEquals("WORK", before.person(manager).value("after"))
                assertEquals(boundary.toString(), before.person(manager).value("until"))
                assertEquals("OFF", before.person(STAFF).value("after"))
                assertEquals("2030-01-08T09:00:00Z", before.person(STAFF).value("nextStart"))
                f.now = boundary
                stale(before)
                val current = f.state(OWNER)
                assertEquals("VIEW", current.person(manager).value("after"))
                assertEquals("WORK", current.person(STAFF).value("after"))
                val applied = f.repo().details(OWNER, f.venue, current.command())
                assertEquals("SHIFT", applied.value("mode"))
                assertEquals("FREE", applied.preview().value("mode"))
                assertEquals("0", applied.preview().value("losingAccess"))
                assertEquals("VIEW", applied.person(manager).value("before"))
                assertEquals("true", f.state(STAFF).value("canWork"))
                assertEquals("true", f.state(manager).value("canRead"))
                assertEquals("false", f.state(manager).value("canWork"))
                assertFailsWith<StaffShiftConfirmationStaleException> {
                    f.repo().details(OWNER, f.venue, current.command())
                }
                ds.connection.use {
                    it.write("UPDATE venue_members SET role='MANAGER' WHERE venue_id=? AND user_id=?", f.venue, OWNER)
                }
                assertFailsWith<ForbiddenException> { f.repo().details(OWNER, f.venue, applied.command()) }
                assertEquals("SHIFT", f.state(STAFF).value("mode"))
            }
        }
}
