package com.hookah.platform.backend.miniapp.venue.seating

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OperationalVisitHttpPostgresTest {
    @Test
    fun `HTTP arrival keeps the same visit through later seating move and release`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database)
            environment { this.config = config }
            application { moduleWithOverrides(ModuleOverrides(seatingClock = seatingClock)) }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)
            val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))
            PostgresTestEnv.createDataSource(database).use { ds ->
                val (venue, tables) = seedSeating(ds)
                val (otherVenue, _) = seedSeating(ds)
                val hall = "/api/venue/$venue/hall"
                ds.connection.use { c ->
                    c.write(
                        "INSERT INTO venue_subscriptions(venue_id,status,paid_start) " +
                            "VALUES (?, 'ACTIVE', CURRENT_TIMESTAMP)",
                        venue,
                    )
                    c.write("UPDATE venue_tables SET capacity=NULL WHERE venue_id=?", venue)
                }

                suspend fun read(): HallState {
                    val response = client.get(hall) { bearerAuth(tokens.issueToken(STAFF).token) }
                    assertEquals(HttpStatusCode.OK, response.status, response.bodyAsText())
                    return seatingJson.decodeFromString(response.bodyAsText())
                }

                suspend fun send(
                    command: SeatingCommand,
                    status: HttpStatusCode = HttpStatusCode.OK,
                    actor: Long = STAFF,
                    tenant: Long = venue,
                ): SeatingResult? {
                    val response =
                        client.post("/api/venue/$tenant/hall/commands") {
                            bearerAuth(tokens.issueToken(actor).token)
                            contentType(ContentType.Application.Json)
                            setBody(seatingJson.encodeToString(command))
                        }
                    assertEquals(status, response.status, response.bodyAsText())
                    return if (status == HttpStatusCode.OK) {
                        seatingJson.decodeFromString(
                            response.bodyAsText(),
                        )
                    } else {
                        null
                    }
                }

                suspend fun confirm(
                    time: String,
                    tableId: Long? = null,
                ): Long {
                    val created =
                        client.post("/api/guest/booking/create") {
                            bearerAuth(tokens.issueToken(1003).token)
                            contentType(ContentType.Application.Json)
                            setBody(
                                """
                                {"venueId":$venue,"scheduledLocalDate":"2030-01-07","scheduledLocalTime":"$time","partySize":2}
                                """.trimIndent(),
                            )
                        }
                    assertEquals(HttpStatusCode.OK, created.status, created.bodyAsText())
                    val id =
                        Json.parseToJsonElement(created.bodyAsText())
                            .jsonObject.getValue("bookingId").jsonPrimitive.content.toLong()
                    if (tableId != null) {
                        send(cmd("ASSIGN_BOOKING_TABLE").copy(id = id, revision = 0, tableId = tableId), actor = OWNER)
                    }
                    val confirmation =
                        client.post("/api/venue/bookings/$id/confirm?venueId=$venue") {
                            bearerAuth(tokens.issueToken(OWNER).token)
                        }
                    assertEquals(HttpStatusCode.OK, confirmation.status, confirmation.bodyAsText())
                    return id
                }

                val booking = confirm("20:00")
                val expected = fullRow(ds, "bookings", booking)
                val command = cmd("ARRIVE").copy(bookingId = booking)
                send(command, HttpStatusCode.Forbidden, actor = 1003)
                val arrived =
                    coroutineScope {
                        List(2) { async { assertNotNull(send(command)).id } }.map { it.await() }
                    }
                assertEquals(arrived[0], arrived[1])
                val visit = read().visits.single()
                assertEquals(arrived[0], visit.id)
                assertEquals(booking, visit.bookingId)
                assertNull(visit.seating)
                assertNull(visit.activeOrderId)
                assertTrue(read().tables.all { it.seating == null })
                send(cmd("LEAVE_VISIT").copy(id = visit.id), HttpStatusCode.Conflict, tenant = otherVenue)
                val seating =
                    cmd("SEAT").copy(
                        bookingId = booking,
                        tableId = tables[0],
                        revision = read().bookings.single().revision,
                    )
                val seat = assertNotNull(send(seating))
                assertEquals(seat, send(seating))
                assertEquals(visit.arrivedAt, read().visits.single().arrivedAt)
                assertEquals(visit.id, read().visits.single().seating?.visitId)
                val moved =
                    assertNotNull(send(cmd("MOVE").copy(id = seat.id, revision = seat.revision, tableId = tables[2])))
                assertEquals(tables[2], read().visits.single().seating?.tableId)
                val preservedFields =
                    setOf("scheduled_at", "agreed_end_at", "party_size", "open_period_agreed", "display_date")
                assertEquals(
                    expected.filterKeys {
                        it in preservedFields
                    },
                    fullRow(ds, "bookings", booking).filterKeys { it in preservedFields },
                )
                val leave = cmd("RELEASE").copy(id = moved.id, revision = moved.revision)
                assertEquals(send(leave), send(leave))
                assertTrue(read().visits.isEmpty())

                val waiting = confirm("20:15")
                val waitingArrival =
                    client.post("/api/venue/bookings/$waiting/seat?venueId=$venue") {
                        bearerAuth(tokens.issueToken(STAFF).token)
                    }
                assertEquals(HttpStatusCode.OK, waitingArrival.status, waitingArrival.bodyAsText())
                val waitingVisit = read().visits.single { it.bookingId == waiting }
                val leaveWithoutTable = cmd("LEAVE_VISIT").copy(id = waitingVisit.id)
                assertEquals(send(leaveWithoutTable), send(leaveWithoutTable))
                assertTrue(read().visits.isEmpty())

                val reserved = confirm("21:00", tables[1])
                send(cmd("SEAT").copy(tableId = tables[1], partySize = 2))
                val reservedVisit = assertNotNull(send(cmd("ARRIVE").copy(bookingId = reserved)))
                val reservedCard = read().visits.single { it.id == reservedVisit.id }
                assertEquals(tables[1], reservedCard.reservedTableId)
                assertNull(reservedCard.seating)
                val nowBooking = read().bookings.single { it.id == reserved }
                send(
                    cmd("SEAT").copy(bookingId = reserved, revision = nowBooking.revision, tableId = tables[2]),
                    HttpStatusCode.Conflict,
                )
                send(
                    cmd("SEAT").copy(bookingId = reserved, revision = nowBooking.revision, tableId = tables[1]),
                    HttpStatusCode.Conflict,
                )
                val newBooking = confirm("21:15")
                send(
                    cmd("ASSIGN_BOOKING_TABLE").copy(id = newBooking, revision = 1, tableId = tables[1]),
                    HttpStatusCode.Conflict,
                    OWNER,
                )
                assertEquals(reservedCard, read().visits.single { it.id == reservedVisit.id })
                ds.connection.use { c ->
                    assertEquals(
                        0,
                        c.rows("SELECT COUNT(*) FROM orders WHERE venue_id=?", venue) { it.getInt(1) }.single(),
                    )
                    assertEquals(
                        0,
                        c.rows("SELECT COUNT(*) FROM tab WHERE venue_id=?", venue) { it.getInt(1) }.single(),
                    )
                }
            }
        }
}
