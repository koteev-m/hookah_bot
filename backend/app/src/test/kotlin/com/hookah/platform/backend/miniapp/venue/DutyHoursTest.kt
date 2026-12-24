package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.seating.OWNER
import com.hookah.platform.backend.miniapp.venue.seating.STAFF
import com.hookah.platform.backend.miniapp.venue.seating.h2Seating
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.seedSeating
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffProfileRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import com.zaxxer.hikari.HikariDataSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

internal class DutyDayFixture(val ds: HikariDataSource, val venue: Long, val profile: Long, val table: Long) {
    val audit = AuditLogRepository(ds)
    val profiles = VenueStaffProfileRepository(ds)
    val zone = ZoneId.of("Europe/Moscow")
    val day = LocalDate.of(2030, 1, 8)
    var now: Instant = day.atTime(8, 0).atZone(zone).toInstant()

    fun repo(telegram: Boolean = true) = PersonalDuties(ds, audit, Clock.fixed(now, zone)) { telegram }

    suspend fun state(user: Long) = repo().details(user, venue)

    suspend fun version(user: Long) = state(user).getValue("version").jsonPrimitive.content

    suspend fun consentVersion(user: Long) = state(user).getValue("telegramVersion").jsonPrimitive.content

    suspend fun notify(
        user: Long,
        on: Boolean,
    ) = repo().details(
        user,
        venue,
        DutyCommand("NOTIFY", consentVersion(user), enabled = on),
    )

    suspend fun plan(date: LocalDate = day) =
        checkNotNull(
            profiles.createScheduledShift(
                venue, profile, date, LocalTime.NOON, LocalTime.MIDNIGHT, OWNER, now, zone, audit,
            ),
        ).shift

    suspend fun row(
        user: Long,
        shift: Long,
    ) = state(user).getValue("records").jsonArray.map { it.jsonObject }.single {
        it.getValue("shiftId").jsonPrimitive.content == shift.toString()
    }

    suspend fun entry(
        user: Long,
        shift: Long,
        action: String,
        start: String,
        end: String,
    ) = repo().details(
        user,
        venue,
        DutyCommand(
            action,
            row(user, shift).getValue("version").jsonPrimitive.content,
            shiftId = shift,
            reason = "Личное пояснение",
            actualStart = "2030-01-08T$start",
            actualEnd = "2030-01-09T$end",
        ),
    )

    companion object {
        suspend fun setup(ds: HikariDataSource): DutyDayFixture {
            val (venue, tables) = seedSeating(ds)
            val profile =
                ds.connection.use { c ->
                    c.write("UPDATE venue_settings SET team_schedule_module_enabled=TRUE WHERE venue_id=?", venue)
                    c.insert(
                        "INSERT INTO staff_profiles(venue_id,linked_user_id,display_name,created_by_user_id) " +
                            "VALUES (?,?,'Сотрудник',?)",
                        venue,
                        STAFF,
                        OWNER,
                    )
                }
            val f = DutyDayFixture(ds, venue, profile, tables.first())
            f.repo().details(OWNER, venue, DutyCommand("MODE", f.version(OWNER), mode = "SHIFT"))
            return f
        }
    }
}

class DutyHoursTest {
    @Test
    fun h2() = day(h2Seating())

    @Test
    fun postgres() = day(PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()))

    private fun JsonObject.value(key: String) = getValue(key).jsonPrimitive.content

    private fun day(source: HikariDataSource) =
        source.use { ds ->
            runBlocking<Unit> {
                val f = DutyDayFixture.setup(ds)
                val manager = 1003L
                ds.connection.use {
                    it.write(
                        "INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,?,'MANAGER')",
                        f.venue,
                        manager,
                    )
                }
                f.repo().details(OWNER, f.venue, DutyCommand("POLICY", f.version(manager), manager, policy = "ALWAYS"))
                val id = f.plan().id

                fun minutes(
                    row: JsonObject,
                    prefix: String,
                ) = Duration.between(
                    Instant.parse(row.value(prefix + "Start")),
                    Instant.parse(row.value(prefix + "End")),
                ).toMinutes()

                f.now = Instant.parse("2030-01-08T08:29:59Z")
                assertEquals("false", f.state(STAFF).value("canWork"))
                f.now = f.now.plusSeconds(1)
                assertEquals("true", f.state(STAFF).value("canWork"))
                assertEquals("2030-01-08T22:00:00Z", f.state(STAFF).value("until"))
                f.now = Instant.parse("2030-01-08T21:59:59Z")
                assertEquals("true", f.state(STAFF).value("canWork"))
                f.now = f.now.plusSeconds(1)
                assertEquals("false", f.state(STAFF).value("canWork"))
                val preliminary = f.row(STAFF, id)
                assertEquals("PRELIMINARY", preliminary.value("status"))
                assertEquals(720L, minutes(preliminary, "plan"))
                assertEquals("null", preliminary.value("actualStart"))
                f.entry(manager, id, "CORRECT", "11:45", "00:00")
                assertEquals(735L, minutes(f.row(STAFF, id), "actual"))
                f.entry(manager, id, "CORRECT", "12:00", "00:30")
                assertEquals(750L, minutes(f.row(STAFF, id), "actual"))
                f.entry(STAFF, id, "REPORT", "12:20", "00:40")
                assertEquals("DISPUTED", f.row(OWNER, id).value("status"))
                assertFailsWith<ForbiddenException> { f.entry(manager, id, "RESOLVE", "12:20", "00:40") }
                f.entry(OWNER, id, "RESOLVE", "12:20", "00:40")
                val final = f.row(STAFF, id)
                assertEquals("CONFIRMED", final.value("status"))
                assertEquals(740L, minutes(final, "actual"))
                assertEquals(720L, minutes(final, "plan"))
                assertEquals(5, final.getValue("history").jsonArray.size)
                for ((boundary, delta) in listOf("Start" to 20L, "End" to 40L)) {
                    val plan = Instant.parse(final.value("plan" + boundary))
                    val actual = Instant.parse(final.value("actual" + boundary))
                    assertEquals(delta, Duration.between(plan, actual).toMinutes())
                }
                assertEquals("false", f.state(STAFF).value("canWork"))
            }
        }
}
