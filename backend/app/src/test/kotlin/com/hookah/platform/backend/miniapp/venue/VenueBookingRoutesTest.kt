package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.assertApiErrorEnvelope
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.sql.DriverManager
import java.sql.Timestamp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class VenueBookingRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `owner and manager can configure booking hold settings while staff is denied`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-booking-settings-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            val foreignVenueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, OWNER_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedUser(jdbcUrl, STAFF_ID)
            seedVenueMember(jdbcUrl, venueId, OWNER_ID, "OWNER")
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            seedVenueMember(jdbcUrl, venueId, STAFF_ID, "STAFF")

            val guestToken = issueToken(config, GUEST_ID)
            val ownerToken = issueToken(config, OWNER_ID)
            val managerToken = issueToken(config, MANAGER_ID)
            val staffToken = issueToken(config, STAFF_ID)

            val initialResponse =
                client.get("/api/venue/$venueId/booking-settings") {
                    headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                }
            assertEquals(HttpStatusCode.OK, initialResponse.status)
            val initialSettings = json.parseToJsonElement(initialResponse.bodyAsText()).jsonObject
            assertEquals("30", initialSettings.getValue("holdMinutes").jsonPrimitive.content)
            assertEquals("10", initialSettings.getValue("minHoldMinutes").jsonPrimitive.content)
            assertEquals("240", initialSettings.getValue("maxHoldMinutes").jsonPrimitive.content)

            val firstCreateResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"venueId":$venueId,"scheduledAt":"2030-01-10T18:30:00Z","partySize":2}""")
                }
            assertEquals(HttpStatusCode.OK, firstCreateResponse.status)
            val firstBookingId =
                json.parseToJsonElement(firstCreateResponse.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()

            val updateResponse =
                client.put("/api/venue/$venueId/booking-settings") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"holdMinutes":45}""")
                }
            assertEquals(HttpStatusCode.OK, updateResponse.status)
            assertEquals(
                "45",
                json.parseToJsonElement(updateResponse.bodyAsText())
                    .jsonObject
                    .getValue("holdMinutes")
                    .jsonPrimitive
                    .content,
            )

            val staffReadResponse =
                client.get("/api/venue/$venueId/booking-settings") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, staffReadResponse.status)
            val staffUpdateResponse =
                client.put("/api/venue/$venueId/booking-settings") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $staffToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"holdMinutes":60}""")
                }
            assertEquals(HttpStatusCode.Forbidden, staffUpdateResponse.status)
            val foreignReadResponse =
                client.get("/api/venue/$foreignVenueId/booking-settings") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, foreignReadResponse.status)
            val invalidUpdateResponse =
                client.put("/api/venue/$venueId/booking-settings") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"holdMinutes":9}""")
                }
            assertEquals(HttpStatusCode.BadRequest, invalidUpdateResponse.status)

            val listExistingResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, listExistingResponse.status)
            val existingItem =
                json.parseToJsonElement(listExistingResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals("10.01.2030, 22:00", existingItem.getValue("arrivalDeadlineAtDisplay").jsonPrimitive.content)

            val secondCreateResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"venueId":$venueId,"scheduledAt":"2030-01-10T19:00:00Z","partySize":2}""")
                }
            assertEquals(HttpStatusCode.OK, secondCreateResponse.status)
            val listAfterSecondCreateResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, listAfterSecondCreateResponse.status)
            val secondItem =
                json.parseToJsonElement(listAfterSecondCreateResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .map { it.jsonObject }
                    .single { item ->
                        item.getValue("scheduledAt").jsonPrimitive.content == "2030-01-10T19:00:00Z"
                    }
            assertEquals("10.01.2030, 22:45", secondItem.getValue("arrivalDeadlineAtDisplay").jsonPrimitive.content)

            val changeResponse =
                client.post("/api/venue/bookings/$firstBookingId/change?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"scheduledLocalDate":"2030-01-10","scheduledLocalTime":"22:30"}""")
                }
            assertEquals(HttpStatusCode.OK, changeResponse.status)
            val listAfterChangeResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, listAfterChangeResponse.status)
            val changedItem =
                json.parseToJsonElement(listAfterChangeResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .map { it.jsonObject }
                    .single { item ->
                        item.getValue("bookingId").jsonPrimitive.content == firstBookingId.toString()
                    }
            assertEquals("10.01.2030, 23:15", changedItem.getValue("arrivalDeadlineAtDisplay").jsonPrimitive.content)
        }

    @Test
    fun `owner and manager can configure schedule while staff and foreign venue are denied`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-schedule-settings-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            val foreignVenueId = seedVenue(jdbcUrl)
            seedUser(jdbcUrl, OWNER_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedUser(jdbcUrl, STAFF_ID)
            seedVenueMember(jdbcUrl, venueId, OWNER_ID, "OWNER")
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            seedVenueMember(jdbcUrl, venueId, STAFF_ID, "STAFF")

            val ownerToken = issueToken(config, OWNER_ID)
            val managerToken = issueToken(config, MANAGER_ID)
            val staffToken = issueToken(config, STAFF_ID)

            val initialResponse =
                client.get("/api/venue/$venueId/schedule") {
                    headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                }
            assertEquals(HttpStatusCode.OK, initialResponse.status)
            val initial = json.parseToJsonElement(initialResponse.bodyAsText()).jsonObject
            assertEquals("7", initial.getValue("weeklyHours").jsonArray.size.toString())

            val closedWeekdayResponse =
                client.put("/api/venue/$venueId/schedule/weekly/5") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"isClosed":true}""")
                }
            assertEquals(HttpStatusCode.OK, closedWeekdayResponse.status)
            val friday =
                json.parseToJsonElement(closedWeekdayResponse.bodyAsText())
                    .jsonObject
                    .getValue("weeklyHours")
                    .jsonArray
                    .map { it.jsonObject }
                    .single { it.getValue("weekday").jsonPrimitive.content == "5" }
            assertEquals("true", friday.getValue("isClosed").jsonPrimitive.content)

            val openOverrideResponse =
                client.put("/api/venue/$venueId/schedule/overrides/2030-01-10") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $ownerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"opensAt":"19:00","closesAt":"02:00","isClosed":false}""")
                }
            assertEquals(HttpStatusCode.OK, openOverrideResponse.status)
            val openOverrides =
                json.parseToJsonElement(openOverrideResponse.bodyAsText())
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
            assertEquals("2030-01-10", openOverrides.single().jsonObject.getValue("serviceDate").jsonPrimitive.content)

            val closedOverrideResponse =
                client.put("/api/venue/$venueId/schedule/overrides/2030-01-11") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"isClosed":true}""")
                }
            assertEquals(HttpStatusCode.OK, closedOverrideResponse.status)
            val closedOverride =
                json.parseToJsonElement(closedOverrideResponse.bodyAsText())
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
                    .map { it.jsonObject }
                    .single { it.getValue("serviceDate").jsonPrimitive.content == "2030-01-11" }
            assertEquals("true", closedOverride.getValue("isClosed").jsonPrimitive.content)

            val deleteOverrideResponse =
                client.delete("/api/venue/$venueId/schedule/overrides/2030-01-10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                }
            assertEquals(HttpStatusCode.OK, deleteOverrideResponse.status)
            val remainingOverrideDates =
                json.parseToJsonElement(deleteOverrideResponse.bodyAsText())
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
                    .map { it.jsonObject.getValue("serviceDate").jsonPrimitive.content }
            assertEquals(listOf("2030-01-11"), remainingOverrideDates)

            val closedRangeResponse =
                client.post("/api/venue/$venueId/schedule/override-ranges") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $ownerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """
                        {"fromDate":"2030-01-12","toDate":"2030-01-14","isClosed":true,"guestNote":"санитарный день"}
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, closedRangeResponse.status)
            val closedRangeOverrides =
                json.parseToJsonElement(closedRangeResponse.bodyAsText())
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
                    .map { it.jsonObject }
            assertEquals(
                listOf("2030-01-11", "2030-01-12", "2030-01-13", "2030-01-14"),
                closedRangeOverrides.map { it.getValue("serviceDate").jsonPrimitive.content },
            )
            val closedRangeItem =
                closedRangeOverrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-01-12" }
            assertEquals("true", closedRangeItem.getValue("isClosed").jsonPrimitive.content)
            assertEquals("санитарный день", closedRangeItem.getValue("guestNote").jsonPrimitive.content)

            val changedHoursRangeResponse =
                client.post("/api/venue/$venueId/schedule/override-ranges") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """
                        {
                            "fromDate":"2030-01-14",
                            "toDate":"2030-01-15",
                            "opensAt":"12:00",
                            "closesAt":"23:00",
                            "isClosed":false,
                            "guestNote":"праздничный график"
                        }
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, changedHoursRangeResponse.status)
            val changedHoursOverrides =
                json.parseToJsonElement(changedHoursRangeResponse.bodyAsText())
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
                    .map { it.jsonObject }
            val overwrittenDate =
                changedHoursOverrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-01-14" }
            assertEquals("false", overwrittenDate.getValue("isClosed").jsonPrimitive.content)
            assertEquals("12:00", overwrittenDate.getValue("opensAt").jsonPrimitive.content)
            assertEquals("23:00", overwrittenDate.getValue("closesAt").jsonPrimitive.content)
            assertEquals("праздничный график", overwrittenDate.getValue("guestNote").jsonPrimitive.content)

            val invalidRangeResponse =
                client.post("/api/venue/$venueId/schedule/override-ranges") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"fromDate":"2030-01-20","toDate":"2030-01-19","isClosed":true}""")
                }
            assertEquals(HttpStatusCode.BadRequest, invalidRangeResponse.status)

            val invalidTimeResponse =
                client.post("/api/venue/$venueId/schedule/override-ranges") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """
                        {"fromDate":"2030-01-16","toDate":"2030-01-16","opensAt":"99:00","closesAt":"23:00"}
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.BadRequest, invalidTimeResponse.status)

            val deleteRangeResponse =
                client.delete("/api/venue/$venueId/schedule/override-ranges/2030-01-14/2030-01-15") {
                    headers { append(HttpHeaders.Authorization, "Bearer $ownerToken") }
                }
            assertEquals(HttpStatusCode.OK, deleteRangeResponse.status)
            val afterRangeDeleteDates =
                json.parseToJsonElement(deleteRangeResponse.bodyAsText())
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
                    .map { it.jsonObject.getValue("serviceDate").jsonPrimitive.content }
            assertEquals(listOf("2030-01-11", "2030-01-12", "2030-01-13"), afterRangeDeleteDates)

            val staffReadResponse =
                client.get("/api/venue/$venueId/schedule") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, staffReadResponse.status)

            val staffWriteResponse =
                client.put("/api/venue/$venueId/schedule/weekly/1") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $staffToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"opensAt":"18:00","closesAt":"23:00","isClosed":false}""")
                }
            assertEquals(HttpStatusCode.Forbidden, staffWriteResponse.status)

            val staffRangeWriteResponse =
                client.post("/api/venue/$venueId/schedule/override-ranges") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $staffToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"fromDate":"2030-01-20","toDate":"2030-01-20","isClosed":true}""")
                }
            assertEquals(HttpStatusCode.Forbidden, staffRangeWriteResponse.status)

            val foreignReadResponse =
                client.get("/api/venue/$foreignVenueId/schedule") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, foreignReadResponse.status)
        }

    @Test
    fun `owner and manager can edit schedule exception ranges atomically`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-schedule-range-edit-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            val foreignVenueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, OWNER_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedUser(jdbcUrl, STAFF_ID)
            seedVenueMember(jdbcUrl, venueId, OWNER_ID, "OWNER")
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            seedVenueMember(jdbcUrl, venueId, STAFF_ID, "STAFF")

            val guestToken = issueToken(config, GUEST_ID)
            val ownerToken = issueToken(config, OWNER_ID)
            val managerToken = issueToken(config, MANAGER_ID)
            val staffToken = issueToken(config, STAFF_ID)

            fun dateOverrides(body: String) =
                json.parseToJsonElement(body)
                    .jsonObject
                    .getValue("dateOverrides")
                    .jsonArray
                    .map { it.jsonObject }

            suspend fun postRange(
                token: String,
                body: String,
            ) = client.post("/api/venue/$venueId/schedule/override-ranges") {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $token")
                    append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                }
                setBody(body)
            }.also { response -> assertEquals(HttpStatusCode.OK, response.status) }

            suspend fun putRange(
                token: String,
                originalFromDate: String,
                originalToDate: String,
                body: String,
            ) = client.put("/api/venue/$venueId/schedule/override-ranges/$originalFromDate/$originalToDate") {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $token")
                    append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                }
                setBody(body)
            }.also { response -> assertEquals(HttpStatusCode.OK, response.status) }

            suspend fun createGuestBooking(scheduledAt: String) =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"venueId":$venueId,"scheduledAt":"$scheduledAt","partySize":2}""")
                }

            postRange(
                ownerToken,
                """{"fromDate":"2030-02-01","toDate":"2030-02-01","isClosed":true,"guestNote":"ремонт"}""",
            )
            var overrides =
                dateOverrides(
                    putRange(
                        managerToken,
                        "2030-02-01",
                        "2030-02-01",
                        """{"fromDate":"2030-02-02","toDate":"2030-02-02","isClosed":true,"guestNote":"перенос"}""",
                    ).bodyAsText(),
                )
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-01" })
            assertEquals(
                "перенос",
                overrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-02" }
                    .getValue("guestNote")
                    .jsonPrimitive
                    .content,
            )

            overrides =
                dateOverrides(
                    putRange(
                        ownerToken,
                        "2030-02-02",
                        "2030-02-02",
                        """{"fromDate":"2030-02-03","toDate":"2030-02-04","isClosed":true,"guestNote":"два дня"}""",
                    ).bodyAsText(),
                )
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-02" })
            assertEquals(
                listOf("2030-02-03", "2030-02-04"),
                overrides
                    .filter { it.getValue("guestNote").jsonPrimitive.content == "два дня" }
                    .map { it.getValue("serviceDate").jsonPrimitive.content },
            )

            overrides =
                dateOverrides(
                    putRange(
                        managerToken,
                        "2030-02-03",
                        "2030-02-04",
                        """{"fromDate":"2030-02-05","toDate":"2030-02-05","isClosed":true,"guestNote":"один день"}""",
                    ).bodyAsText(),
                )
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-03" })
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-04" })
            assertEquals(
                "true",
                overrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-05" }
                    .getValue("isClosed")
                    .jsonPrimitive
                    .content,
            )

            postRange(
                ownerToken,
                """{"fromDate":"2030-02-06","toDate":"2030-02-06","opensAt":"12:00",""" +
                    """"closesAt":"23:00","isClosed":false,"guestNote":"особые часы"}""",
            )
            overrides =
                dateOverrides(
                    putRange(
                        managerToken,
                        "2030-02-06",
                        "2030-02-06",
                        """{"fromDate":"2030-02-07","toDate":"2030-02-07","opensAt":"13:00",""" +
                            """"closesAt":"22:00","isClosed":false,"guestNote":"перенос часов"}""",
                    ).bodyAsText(),
                )
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-06" })
            val movedSpecialHours =
                overrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-07" }
            assertEquals("13:00", movedSpecialHours.getValue("opensAt").jsonPrimitive.content)
            assertEquals("22:00", movedSpecialHours.getValue("closesAt").jsonPrimitive.content)
            assertEquals("перенос часов", movedSpecialHours.getValue("guestNote").jsonPrimitive.content)

            postRange(
                ownerToken,
                """{"fromDate":"2030-02-08","toDate":"2030-02-09","opensAt":"14:00",""" +
                    """"closesAt":"23:00","isClosed":false,"guestNote":"праздник"}""",
            )
            postRange(
                ownerToken,
                """{"fromDate":"2030-02-10","toDate":"2030-02-10","isClosed":true,"guestNote":"ярмарка"}""",
            )
            overrides =
                dateOverrides(
                    putRange(
                        managerToken,
                        "2030-02-08",
                        "2030-02-09",
                        """{"fromDate":"2030-02-10","toDate":"2030-02-11","opensAt":"16:00",""" +
                            """"closesAt":"02:00","isClosed":false,"guestNote":"ночной график"}""",
                    ).bodyAsText(),
                )
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-08" })
            assertFalse(overrides.any { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-09" })
            val overlappedDate =
                overrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-10" }
            assertEquals("false", overlappedDate.getValue("isClosed").jsonPrimitive.content)
            assertEquals("16:00", overlappedDate.getValue("opensAt").jsonPrimitive.content)
            assertEquals("ночной график", overlappedDate.getValue("guestNote").jsonPrimitive.content)
            assertEquals(
                "16:00",
                overrides.single { it.getValue("serviceDate").jsonPrimitive.content == "2030-02-11" }
                    .getValue("opensAt")
                    .jsonPrimitive
                    .content,
            )

            val staffEditResponse =
                client.put("/api/venue/$venueId/schedule/override-ranges/2030-02-05/2030-02-05") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $staffToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"fromDate":"2030-02-12","toDate":"2030-02-12","isClosed":true}""")
                }
            assertEquals(HttpStatusCode.Forbidden, staffEditResponse.status)

            val foreignEditResponse =
                client.put("/api/venue/$foreignVenueId/schedule/override-ranges/2030-02-05/2030-02-05") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"fromDate":"2030-02-12","toDate":"2030-02-12","isClosed":true}""")
                }
            assertEquals(HttpStatusCode.Forbidden, foreignEditResponse.status)

            assertEquals(HttpStatusCode.OK, createGuestBooking("2030-02-04T19:00:00Z").status)
            val editedClosedResponse = createGuestBooking("2030-02-05T19:00:00Z")
            assertEquals(HttpStatusCode.BadRequest, editedClosedResponse.status)
            assertTrue(
                editedClosedResponse
                    .bodyAsText()
                    .contains("На выбранную дату заведение не работает: один день."),
            )
            assertEquals(HttpStatusCode.OK, createGuestBooking("2030-02-10T14:00:00Z").status)
            val outsideEditedSpecialHoursResponse = createGuestBooking("2030-02-10T12:00:00Z")
            assertEquals(HttpStatusCode.BadRequest, outsideEditedSpecialHoursResponse.status)
            assertTrue(outsideEditedSpecialHoursResponse.bodyAsText().contains("работает с 16:00 до 02:00"))
        }

    @Test
    fun `venue can list and confirm active bookings`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-bookings-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")

            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)
            val createResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """
                        {"venueId":$venueId,"scheduledAt":"2030-01-10T18:30:00Z","partySize":4,"comment":"window"}
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val bookingId =
                json.parseToJsonElement(createResponse.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()

            val listResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, listResponse.status)
            val item =
                json.parseToJsonElement(listResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals(bookingId.toString(), item.getValue("bookingId").jsonPrimitive.content)
            assertEquals("pending", item.getValue("status").jsonPrimitive.content)
            assertEquals("window", item.getValue("comment").jsonPrimitive.content)
            assertEquals(
                "Бронь №1 · 10.01.2030, 21:30",
                item.getValue("displayLabel").jsonPrimitive.content,
            )
            assertEquals("10.01.2030, 21:30", item.getValue("scheduledAtDisplay").jsonPrimitive.content)
            assertEquals("2030-01-10", item.getValue("scheduledLocalDate").jsonPrimitive.content)
            assertEquals("21:30", item.getValue("scheduledLocalTime").jsonPrimitive.content)
            assertEquals("2030-01-10", item.getValue("serviceDate").jsonPrimitive.content)
            assertEquals("10.01.2030, 22:00", item.getValue("arrivalDeadlineAtDisplay").jsonPrimitive.content)

            val confirmResponse =
                client.post("/api/venue/bookings/$bookingId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, confirmResponse.status)
            val confirmMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(confirmMessage.contains("✅ Бронь №1 · 10.01.2030, 21:30 подтверждена"), confirmMessage)
            assertTrue(confirmMessage.contains("Заведение: Booking Venue"), confirmMessage)
            assertTrue(confirmMessage.contains("Время: 10.01.2030, 21:30"), confirmMessage)
            assertTrue(confirmMessage.contains("Гостей: 4"), confirmMessage)
            assertTrue(confirmMessage.contains("Держим до 22:00"), confirmMessage)
            assertFalse(confirmMessage.contains("UTC"), confirmMessage)
            assertEquals(0, bookingReminderCount(jdbcUrl, bookingId))

            val bookingMessageText = "На 19:00 все столы заняты. Можем предложить 20:30?"
            val bookingClientMessageId = UUID.randomUUID().toString()
            val messageResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody(bookingMessageText, bookingClientMessageId))
                }
            assertEquals(HttpStatusCode.OK, messageResponse.status)
            val guestMessagePayload = outboxPayloadJson(jdbcUrl, GUEST_ID).last()
            val guestMessage =
                json.parseToJsonElement(guestMessagePayload)
                    .jsonObject
                    .getValue("text")
                    .jsonPrimitive
                    .content
            assertTrue(
                guestMessage.contains("Сообщение по вашей брони №1 · 10.01.2030, 21:30 в «Booking Venue»"),
                guestMessage,
            )
            assertTrue(guestMessage.contains("На 19:00 все столы заняты. Можем предложить 20:30?"), guestMessage)
            assertFalse(guestMessage.contains("u$MANAGER_ID"), guestMessage)
            assertFalse(guestMessage.contains("@"), guestMessage)
            assertTrue(guestMessagePayload.contains("guest_booking_reply:$venueId:$bookingId"), guestMessagePayload)
            val messageResponseBody = json.parseToJsonElement(messageResponse.bodyAsText()).jsonObject
            assertEquals("true", messageResponseBody.getValue("queued").jsonPrimitive.content)
            val threadId =
                messageResponseBody
                    .getValue("thread")
                    .jsonObject
                    .getValue("threadId")
                    .jsonPrimitive
                    .content
                    .toLong()
            assertEquals(
                "BOOKING",
                messageResponseBody
                    .getValue("thread")
                    .jsonObject
                    .getValue("category")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(
                "BOOKING_THREAD",
                messageResponseBody
                    .getValue("thread")
                    .jsonObject
                    .getValue("threadType")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(
                "VENUE",
                messageResponseBody
                    .getValue("thread")
                    .jsonObject
                    .getValue("assigneeScope")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(
                "Бронь №1 · 10.01.2030, 21:30",
                messageResponseBody
                    .getValue("thread")
                    .jsonObject
                    .getValue("contextLabel")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(
                "На 19:00 все столы заняты. Можем предложить 20:30?",
                messageResponseBody
                    .getValue("thread")
                    .jsonObject
                    .getValue("lastMessagePreview")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(
                bookingMessageText,
                messageResponseBody.getValue("message").jsonObject.getValue("text").jsonPrimitive.content,
            )
            val messageId =
                messageResponseBody
                    .getValue("message")
                    .jsonObject
                    .getValue("messageId")
                    .jsonPrimitive
                    .content
                    .toLong()
            assertEquals(1, supportThreadCount(jdbcUrl, venueId, bookingId))
            assertEquals(
                listOf(bookingMessageText),
                supportMessageTexts(jdbcUrl, threadId),
            )
            val threadStateAfterMessage = supportThreadWriteState(jdbcUrl, threadId)
            val readsAfterMessage = supportThreadReadRows(jdbcUrl, threadId)
            val auditsAfterMessage = auditRowCount(jdbcUrl)
            val outboxAfterMessage = outboxPayloadJson(jdbcUrl, GUEST_ID)
            val replayResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody(bookingMessageText, bookingClientMessageId))
                }
            assertEquals(HttpStatusCode.OK, replayResponse.status)
            val replayBody = json.parseToJsonElement(replayResponse.bodyAsText()).jsonObject
            assertEquals("true", replayBody.getValue("queued").jsonPrimitive.content)
            assertEquals(
                messageId,
                replayBody
                    .getValue("message")
                    .jsonObject
                    .getValue("messageId")
                    .jsonPrimitive
                    .content
                    .toLong(),
            )
            assertEquals(threadStateAfterMessage, supportThreadWriteState(jdbcUrl, threadId))
            assertEquals(readsAfterMessage, supportThreadReadRows(jdbcUrl, threadId))
            assertEquals(auditsAfterMessage, auditRowCount(jdbcUrl))
            assertEquals(outboxAfterMessage, outboxPayloadJson(jdbcUrl, GUEST_ID))
            assertEquals(listOf(bookingMessageText), supportMessageTexts(jdbcUrl, threadId))

            val secondThreadMessageResponse =
                client.post("/api/venue/$venueId/support/threads/$threadId/messages") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody("Можем забронировать на 20:30."))
                }
            assertEquals(HttpStatusCode.OK, secondThreadMessageResponse.status)
            assertEquals(1, supportThreadCount(jdbcUrl, venueId, bookingId))
            assertEquals(
                listOf(
                    "На 19:00 все столы заняты. Можем предложить 20:30?",
                    "Можем забронировать на 20:30.",
                ),
                supportMessageTexts(jdbcUrl, threadId),
            )

            val guestThreadsResponse =
                client.get("/api/guest/support/threads?filter=active&surface=CONVERSATIONS") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                }
            assertEquals(HttpStatusCode.OK, guestThreadsResponse.status)
            val guestThreadItem =
                json.parseToJsonElement(guestThreadsResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals(threadId.toString(), guestThreadItem.getValue("threadId").jsonPrimitive.content)
            assertEquals("Booking Venue", guestThreadItem.getValue("venueName").jsonPrimitive.content)
            assertEquals(
                "Бронь №1 · 10.01.2030, 21:30",
                guestThreadItem.getValue("contextLabel").jsonPrimitive.content,
            )
            assertEquals(
                "Можем забронировать на 20:30.",
                guestThreadItem.getValue("lastMessagePreview").jsonPrimitive.content,
            )
            assertEquals("2", guestThreadItem.getValue("unreadCount").jsonPrimitive.content)

            val guestThreadDetailResponse =
                client.get("/api/guest/support/threads/$threadId?surface=CONVERSATIONS") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                }
            assertEquals(HttpStatusCode.OK, guestThreadDetailResponse.status)
            assertEquals(
                "0",
                json.parseToJsonElement(guestThreadDetailResponse.bodyAsText())
                    .jsonObject
                    .getValue("thread")
                    .jsonObject
                    .getValue("unreadCount")
                    .jsonPrimitive
                    .content,
            )

            val guestThreadsAfterReadResponse =
                client.get("/api/guest/support/threads?filter=active&surface=CONVERSATIONS") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                }
            assertEquals(HttpStatusCode.OK, guestThreadsAfterReadResponse.status)
            assertEquals(
                "0",
                json.parseToJsonElement(guestThreadsAfterReadResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
                    .getValue("unreadCount")
                    .jsonPrimitive
                    .content,
            )

            val guestReplyResponse =
                client.post("/api/guest/support/threads/$threadId/messages") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody("Да, 20:30 подходит."))
                }
            assertEquals(HttpStatusCode.OK, guestReplyResponse.status)
            assertEquals(
                listOf(
                    "На 19:00 все столы заняты. Можем предложить 20:30?",
                    "Можем забронировать на 20:30.",
                    "Да, 20:30 подходит.",
                ),
                supportMessageTexts(jdbcUrl, threadId),
            )

            val venueThreadsAfterGuestReplyResponse =
                client.get("/api/venue/$venueId/support/threads?filter=active") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, venueThreadsAfterGuestReplyResponse.status)
            val venueThreadItem =
                json.parseToJsonElement(venueThreadsAfterGuestReplyResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals("Name", venueThreadItem.getValue("guestDisplayName").jsonPrimitive.content)
            assertEquals("Да, 20:30 подходит.", venueThreadItem.getValue("lastMessagePreview").jsonPrimitive.content)
            assertEquals("1", venueThreadItem.getValue("unreadCount").jsonPrimitive.content)

            val venueThreadDetailResponse =
                client.get("/api/venue/$venueId/support/threads/$threadId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, venueThreadDetailResponse.status)
            assertEquals(
                "0",
                json.parseToJsonElement(venueThreadDetailResponse.bodyAsText())
                    .jsonObject
                    .getValue("thread")
                    .jsonObject
                    .getValue("unreadCount")
                    .jsonPrimitive
                    .content,
            )

            val guestResolveThreadResponse =
                client.post("/api/guest/support/threads/$threadId/resolve") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                }
            assertEquals(HttpStatusCode.OK, guestResolveThreadResponse.status)
            assertEquals(
                "RESOLVED",
                json.parseToJsonElement(guestResolveThreadResponse.bodyAsText())
                    .jsonObject
                    .getValue("thread")
                    .jsonObject
                    .getValue("status")
                    .jsonPrimitive
                    .content,
            )
            val guestActiveThreadsAfterResolveResponse =
                client.get("/api/guest/support/threads?filter=active&surface=CONVERSATIONS") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                }
            assertEquals(HttpStatusCode.OK, guestActiveThreadsAfterResolveResponse.status)
            assertTrue(
                json.parseToJsonElement(guestActiveThreadsAfterResolveResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .isEmpty(),
            )
            val guestResolvedThreadsResponse =
                client.get("/api/guest/support/threads?filter=resolved&surface=CONVERSATIONS") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guestToken") }
                }
            assertEquals(HttpStatusCode.OK, guestResolvedThreadsResponse.status)
            assertEquals(
                threadId.toString(),
                json.parseToJsonElement(guestResolvedThreadsResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
                    .getValue("threadId")
                    .jsonPrimitive
                    .content,
            )

            val venueReopenThreadResponse =
                client.post("/api/venue/$venueId/support/threads/$threadId/reopen") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, venueReopenThreadResponse.status)
            assertEquals(
                "IN_PROGRESS",
                json.parseToJsonElement(venueReopenThreadResponse.bodyAsText())
                    .jsonObject
                    .getValue("thread")
                    .jsonObject
                    .getValue("status")
                    .jsonPrimitive
                    .content,
            )

            val venueResolveThreadResponse =
                client.post("/api/venue/$venueId/support/threads/$threadId/resolve") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, venueResolveThreadResponse.status)
            val activeThreadsAfterResolveResponse =
                client.get("/api/venue/$venueId/support/threads?filter=active") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, activeThreadsAfterResolveResponse.status)
            assertTrue(
                json.parseToJsonElement(activeThreadsAfterResolveResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .isEmpty(),
            )
            val resolvedThreadsResponse =
                client.get("/api/venue/$venueId/support/threads?filter=resolved") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, resolvedThreadsResponse.status)
            assertEquals(
                threadId.toString(),
                json.parseToJsonElement(resolvedThreadsResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
                    .getValue("threadId")
                    .jsonPrimitive
                    .content,
            )

            val guestReplyToResolvedThreadResponse =
                client.post("/api/guest/support/threads/$threadId/messages") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody("Ещё актуально?"))
                }
            assertEquals(HttpStatusCode.OK, guestReplyToResolvedThreadResponse.status)
            assertEquals(
                "IN_PROGRESS",
                json.parseToJsonElement(guestReplyToResolvedThreadResponse.bodyAsText())
                    .jsonObject
                    .getValue("thread")
                    .jsonObject
                    .getValue("status")
                    .jsonPrimitive
                    .content,
            )
            val activeThreadsAfterResolvedReplyResponse =
                client.get("/api/venue/$venueId/support/threads?filter=active") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, activeThreadsAfterResolvedReplyResponse.status)
            assertEquals(
                threadId.toString(),
                json.parseToJsonElement(activeThreadsAfterResolvedReplyResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
                    .getValue("threadId")
                    .jsonPrimitive
                    .content,
            )

            val confirmedListResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, confirmedListResponse.status)
            val confirmedItem =
                json.parseToJsonElement(confirmedListResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals("confirmed", confirmedItem.getValue("status").jsonPrimitive.content)

            setGuestConfirmationAt(jdbcUrl, bookingId, "2030-01-10T18:05:00Z")
            val guestConfirmedListResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, guestConfirmedListResponse.status)
            val guestConfirmedItem =
                json.parseToJsonElement(guestConfirmedListResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals("confirmed", guestConfirmedItem.getValue("status").jsonPrimitive.content)
            assertEquals(
                "10.01.2030, 21:05",
                guestConfirmedItem.getValue("lastGuestConfirmationAt").jsonPrimitive.content,
            )

            val changeResponse =
                client.post("/api/venue/bookings/$bookingId/change?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """
                        {"scheduledLocalDate":"2030-01-10","scheduledLocalTime":"22:30","reasonText":"стол у окна"}
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, changeResponse.status)

            val changedListResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, changedListResponse.status)
            val changedItem =
                json.parseToJsonElement(changedListResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals("changed", changedItem.getValue("status").jsonPrimitive.content)
            assertEquals("2030-01-10T19:30:00Z", changedItem.getValue("scheduledAt").jsonPrimitive.content)

            val changeMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(changeMessage.contains("🕒 Бронь №1 · 10.01.2030, 22:30 перенесена"), changeMessage)
            assertTrue(changeMessage.contains("Заведение: Booking Venue"), changeMessage)
            assertTrue(changeMessage.contains("Новое время: 10.01.2030, 22:30"), changeMessage)
            assertTrue(changeMessage.contains("Гостей: 4"), changeMessage)
            assertTrue(changeMessage.contains("Держим до 23:00"), changeMessage)
            assertTrue(changeMessage.contains("Комментарий: стол у окна"), changeMessage)
            assertFalse(changeMessage.contains("UTC"), changeMessage)
            assertFalse(changeMessage.contains("2030-01-10T19:30:00Z"), changeMessage)

            val cancelResponse =
                client.post("/api/venue/bookings/$bookingId/cancel?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"зал закрыт"}""")
                }
            assertEquals(HttpStatusCode.OK, cancelResponse.status)

            val cancelMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(cancelMessage.contains("❌ Бронь №1 · 10.01.2030, 22:30 отменена"), cancelMessage)
            assertTrue(cancelMessage.contains("Заведение: Booking Venue"), cancelMessage)
            assertTrue(cancelMessage.contains("Время брони: 10.01.2030, 22:30"), cancelMessage)
            assertTrue(cancelMessage.contains("Причина: зал закрыт"), cancelMessage)
            assertFalse(cancelMessage.contains("UTC"), cancelMessage)

            val invalidTransitionResponse =
                client.post("/api/venue/bookings/$bookingId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.NotFound, invalidTransitionResponse.status)

            val secondCreateResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"venueId":$venueId,"scheduledAt":"2030-01-10T20:00:00Z","partySize":2}""")
                }
            assertEquals(HttpStatusCode.OK, secondCreateResponse.status)
            val secondBookingId =
                json.parseToJsonElement(secondCreateResponse.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()
            val blankCancelResponse =
                client.post("/api/venue/bookings/$secondBookingId/cancel?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"   "}""")
                }
            assertEquals(HttpStatusCode.OK, blankCancelResponse.status)
            val blankCancelMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(
                blankCancelMessage.contains("❌ Бронь №2 · 10.01.2030, 23:00 отменена"),
                blankCancelMessage,
            )
            assertTrue(blankCancelMessage.contains("Время брони: 10.01.2030, 23:00"), blankCancelMessage)
            assertFalse(blankCancelMessage.contains("Причина:"), blankCancelMessage)
            assertFalse(blankCancelMessage.contains("не указана"), blankCancelMessage)
        }

    @Test
    fun `direct venue booking reply denied by traffic policy creates no conversation state`() {
        val jdbcUrl =
            "jdbc:h2:mem:venue-booking-message-policy-${UUID.randomUUID()};MODE=PostgreSQL;" +
                "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
        val initiallyAllowedConfig = bookingTrafficPolicyConfig(jdbcUrl, GUEST_ID, MANAGER_ID)
        var venueId = 0L
        var bookingId = 0L

        testApplication {
            environment { config = initiallyAllowedConfig }
            application { module() }
            client.get("/health")

            venueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            val createResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer ${issueToken(initiallyAllowedConfig, GUEST_ID)}")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """{"venueId":$venueId,"scheduledAt":"2030-01-10T18:30:00Z","partySize":2}""",
                    )
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            bookingId =
                json.parseToJsonElement(createResponse.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()
        }

        val outboxBefore = tableRowCount(jdbcUrl, "telegram_outbox")
        val auditBefore = tableRowCount(jdbcUrl, "audit_log")
        val deniedConfig = bookingTrafficPolicyConfig(jdbcUrl, MANAGER_ID)
        testApplication {
            environment { config = deniedConfig }
            application { module() }

            val response =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer ${issueToken(deniedConfig, MANAGER_ID)}")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody("Must roll back"))
                }

            assertEquals(HttpStatusCode.ServiceUnavailable, response.status)
            val body = json.parseToJsonElement(response.bodyAsText()).jsonObject
            assertEquals(
                ApiErrorCodes.CONFIG_ERROR,
                body.getValue("error").jsonObject.getValue("code").jsonPrimitive.content,
            )
            val serialized = body.toString()
            assertFalse(serialized.contains("queued", ignoreCase = true))
            assertFalse(serialized.contains("ALLOWLIST", ignoreCase = true))
            assertFalse(serialized.contains(GUEST_ID.toString()))
            assertFalse(serialized.contains(MANAGER_ID.toString()))
        }

        assertEquals(0, supportThreadCount(jdbcUrl, venueId, bookingId))
        assertEquals(0, tableRowCount(jdbcUrl, "support_messages"))
        assertEquals(0, tableRowCount(jdbcUrl, "support_thread_reads"))
        assertEquals(outboxBefore, tableRowCount(jdbcUrl, "telegram_outbox"))
        assertEquals(auditBefore, tableRowCount(jdbcUrl, "audit_log"))
    }

    @Test
    fun `arrival terminal actions require confirmed booking and control visits`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-bookings-arrival-guard-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")

            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)

            suspend fun createBooking(scheduledAt: String): Long {
                val response =
                    client.post("/api/guest/booking/create") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $guestToken")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody("""{"venueId":$venueId,"scheduledAt":"$scheduledAt","partySize":2}""")
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.parseToJsonElement(response.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()
            }

            suspend fun confirmBooking(bookingId: Long) {
                val response =
                    client.post("/api/venue/bookings/$bookingId/confirm?venueId=$venueId") {
                        headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                    }
                assertEquals(HttpStatusCode.OK, response.status)
            }

            suspend fun changeBooking(
                bookingId: Long,
                date: String,
                time: String,
            ) {
                val response =
                    client.post("/api/venue/bookings/$bookingId/change?venueId=$venueId") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $managerToken")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody("""{"scheduledLocalDate":"$date","scheduledLocalTime":"$time"}""")
                    }
                assertEquals(HttpStatusCode.OK, response.status)
            }

            suspend fun cancelBooking(bookingId: Long) {
                val response =
                    client.post("/api/venue/bookings/$bookingId/cancel?venueId=$venueId") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $managerToken")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody("""{"reasonText":"не актуально"}""")
                    }
                assertEquals(HttpStatusCode.OK, response.status)
            }

            suspend fun postArrival(
                bookingId: Long,
                action: String,
            ) = client.post("/api/venue/bookings/$bookingId/$action?venueId=$venueId") {
                headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
            }

            suspend fun assertArrivalDeniedWithoutVisit(
                bookingId: Long,
                action: String,
            ) {
                val response = postArrival(bookingId, action)
                assertEquals(HttpStatusCode.NotFound, response.status)
                assertEquals(emptyList(), visitSourcesForBooking(jdbcUrl, bookingId))
            }

            val pendingId = createBooking("2030-01-10T18:30:00Z")
            assertArrivalDeniedWithoutVisit(pendingId, "seat")
            assertArrivalDeniedWithoutVisit(pendingId, "no-show")

            val changedId = createBooking("2030-01-11T18:30:00Z")
            changeBooking(changedId, "2030-01-11", "22:30")
            assertArrivalDeniedWithoutVisit(changedId, "seat")
            assertArrivalDeniedWithoutVisit(changedId, "no-show")

            val canceledId = createBooking("2030-01-12T18:30:00Z")
            cancelBooking(canceledId)
            assertArrivalDeniedWithoutVisit(canceledId, "seat")
            assertArrivalDeniedWithoutVisit(canceledId, "no-show")

            val expiredId = createBooking("2030-01-13T18:30:00Z")
            forceBookingStatus(jdbcUrl, expiredId, "EXPIRED")
            assertArrivalDeniedWithoutVisit(expiredId, "seat")
            assertArrivalDeniedWithoutVisit(expiredId, "no-show")

            val seatedId = createBooking("2030-01-14T18:30:00Z")
            confirmBooking(seatedId)
            val seatResponse = postArrival(seatedId, "seat")
            assertEquals(HttpStatusCode.OK, seatResponse.status)
            assertEquals(
                "seated",
                json.parseToJsonElement(seatResponse.bodyAsText())
                    .jsonObject
                    .getValue("status")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(listOf("BOOKING_SEATED"), visitSourcesForBooking(jdbcUrl, seatedId))

            val repeatSeatResponse = postArrival(seatedId, "seat")
            assertEquals(HttpStatusCode.NotFound, repeatSeatResponse.status)
            val seatedNoShowResponse = postArrival(seatedId, "no-show")
            assertEquals(HttpStatusCode.NotFound, seatedNoShowResponse.status)
            assertEquals(listOf("BOOKING_SEATED"), visitSourcesForBooking(jdbcUrl, seatedId))

            val noShowId = createBooking("2030-01-15T18:30:00Z")
            confirmBooking(noShowId)
            val noShowResponse = postArrival(noShowId, "no-show")
            assertEquals(HttpStatusCode.OK, noShowResponse.status)
            assertEquals(
                "no_show",
                json.parseToJsonElement(noShowResponse.bodyAsText())
                    .jsonObject
                    .getValue("status")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(emptyList(), visitSourcesForBooking(jdbcUrl, noShowId))

            val noShowSeatResponse = postArrival(noShowId, "seat")
            assertEquals(HttpStatusCode.NotFound, noShowSeatResponse.status)
            val repeatNoShowResponse = postArrival(noShowId, "no-show")
            assertEquals(HttpStatusCode.NotFound, repeatNoShowResponse.status)
            assertEquals(emptyList(), visitSourcesForBooking(jdbcUrl, noShowId))
        }

    @Test
    fun `staff can view and mark booking arrival but cannot manage booking`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-bookings-staff-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedUser(jdbcUrl, STAFF_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            seedVenueMember(jdbcUrl, venueId, STAFF_ID, "STAFF")

            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)
            val staffToken = issueToken(config, STAFF_ID)

            suspend fun createBooking(scheduledAt: String): Long {
                val response =
                    client.post("/api/guest/booking/create") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $guestToken")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody(
                            """
                            {"venueId":$venueId,"scheduledAt":"$scheduledAt","partySize":2,"comment":"staff smoke"}
                            """.trimIndent(),
                        )
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.parseToJsonElement(response.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()
            }

            val bookingId = createBooking("2030-01-10T18:30:00Z")
            val listResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.OK, listResponse.status)

            val confirmResponse =
                client.post("/api/venue/bookings/$bookingId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, confirmResponse.status)

            val cancelResponse =
                client.post("/api/venue/bookings/$bookingId/cancel?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, cancelResponse.status)

            val changeResponse =
                client.post("/api/venue/bookings/$bookingId/change?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $staffToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"scheduledAt":"2030-01-10T19:30:00Z"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, changeResponse.status)

            val messageResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $staffToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"message":"Можно уточнить время?"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, messageResponse.status)

            val resolveThreadResponse =
                client.post("/api/venue/$venueId/support/threads/1/resolve") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, resolveThreadResponse.status)

            val seatedId = createBooking("2030-01-11T18:30:00Z")
            val confirmSeatedResponse =
                client.post("/api/venue/bookings/$seatedId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, confirmSeatedResponse.status)
            val seatResponse =
                client.post("/api/venue/bookings/$seatedId/seat?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.OK, seatResponse.status)
            assertEquals(
                "seated",
                json.parseToJsonElement(seatResponse.bodyAsText()).jsonObject.getValue("status").jsonPrimitive.content,
            )

            val noShowId = createBooking("2030-01-12T18:30:00Z")
            val confirmNoShowResponse =
                client.post("/api/venue/bookings/$noShowId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, confirmNoShowResponse.status)
            val noShowResponse =
                client.post("/api/venue/bookings/$noShowId/no-show?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $staffToken") }
                }
            assertEquals(HttpStatusCode.OK, noShowResponse.status)
            assertEquals(
                "no_show",
                json.parseToJsonElement(
                    noShowResponse.bodyAsText(),
                ).jsonObject.getValue("status").jsonPrimitive.content,
            )

            suspend fun readBookings(
                query: String,
                token: String,
                targetVenueId: Long = venueId,
            ) = client.get("/api/venue/bookings?venueId=$targetVenueId&$query") {
                headers { append(HttpHeaders.Authorization, "Bearer $token") }
            }

            val history = readBookings("view=history", managerToken)
            assertEquals(HttpStatusCode.OK, history.status)
            assertEquals(
                setOf(seatedId.toString(), noShowId.toString()),
                json.parseToJsonElement(history.bodyAsText()).jsonObject.getValue("items").jsonArray.map {
                    it.jsonObject.getValue("bookingId").jsonPrimitive.content
                }.toSet(),
            )
            assertEquals(HttpStatusCode.Forbidden, readBookings("view=history", staffToken).status)
            assertEquals(HttpStatusCode.NotFound, readBookings("bookingId=$seatedId", staffToken).status)
            assertEquals(HttpStatusCode.OK, readBookings("bookingId=$bookingId", staffToken).status)
            assertEquals(HttpStatusCode.OK, readBookings("bookingId=$seatedId", managerToken).status)

            val otherVenueId = seedVenue(jdbcUrl)
            seedVenueMember(jdbcUrl, otherVenueId, MANAGER_ID, "MANAGER")
            val foreignBooking = readBookings("bookingId=$seatedId", managerToken, otherVenueId)
            assertEquals(HttpStatusCode.NotFound, foreignBooking.status)
        }

    @Test
    fun `issued venue JWT cannot change cancel or mark arrival after membership is revoked`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-bookings-revoked-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config = bookingTrafficPolicyConfig(jdbcUrl, GUEST_ID, MANAGER_ID)
            environment { this.config = config }
            application { module() }
            assertEquals(HttpStatusCode.OK, client.get("/health").status)

            val venueId = seedVenue(jdbcUrl)
            val otherVenueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            seedVenueMember(jdbcUrl, otherVenueId, MANAGER_ID, "MANAGER")
            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)

            suspend fun postAction(
                bookingId: Long,
                action: String,
                body: String? = null,
            ) = client.post("/api/venue/bookings/$bookingId/$action?venueId=$venueId") {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $managerToken")
                    if (body != null) append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                }
                if (body != null) setBody(body)
            }

            suspend fun assertAction(
                bookingId: Long,
                action: String,
                expectedStatus: String,
                body: String? = null,
            ) {
                val response = postAction(bookingId, action, body)
                assertEquals(HttpStatusCode.OK, response.status, action)
                assertEquals(
                    expectedStatus,
                    json.parseToJsonElement(response.bodyAsText()).jsonObject.getValue("status").jsonPrimitive.content,
                    action,
                )
            }

            suspend fun confirmedBooking(date: String): Long {
                val response =
                    client.post("/api/guest/booking/create") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $guestToken")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody("""{"venueId":$venueId,"scheduledAt":"${date}T18:30:00Z","partySize":2}""")
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                val bookingId =
                    json.parseToJsonElement(response.bodyAsText()).jsonObject
                        .getValue("bookingId").jsonPrimitive.content.toLong()
                assertAction(bookingId, "confirm", "confirmed")
                return bookingId
            }

            val changeBody = """{"scheduledAt":"2030-01-10T19:30:00Z"}"""
            val cancelBody = """{"reasonText":"не актуально"}"""
            val changeAndCancelId = confirmedBooking("2030-01-10")
            assertAction(changeAndCancelId, "change", "changed", changeBody)
            assertEquals(
                Instant.parse("2030-01-10T19:30:00Z"),
                persistedVenueBooking(jdbcUrl, changeAndCancelId).scheduledAt,
            )
            assertAction(changeAndCancelId, "confirm", "confirmed")
            assertAction(changeAndCancelId, "cancel", "canceled", cancelBody)
            assertEquals("CANCELED", persistedVenueBooking(jdbcUrl, changeAndCancelId).status)
            val seatedId = confirmedBooking("2030-01-11")
            assertAction(seatedId, "seat", "seated")
            assertEquals(listOf("BOOKING_SEATED"), visitSourcesForBooking(jdbcUrl, seatedId))
            val noShowId = confirmedBooking("2030-01-12")
            assertAction(noShowId, "no-show", "no_show")
            assertEquals("NO_SHOW", persistedVenueBooking(jdbcUrl, noShowId).status)

            val protectedId = confirmedBooking("2030-01-13")
            assertEquals("CONFIRMED", persistedVenueBooking(jdbcUrl, protectedId).status)
            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                val revokeMembership = "DELETE FROM venue_members WHERE venue_id = ? AND user_id = ?"
                connection.prepareStatement(revokeMembership).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, MANAGER_ID)
                    assertEquals(1, statement.executeUpdate())
                }
            }

            val otherVenueResponse =
                client.get("/api/venue/bookings?venueId=$otherVenueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, otherVenueResponse.status)
            val bookingBefore = bookingRowSnapshot(jdbcUrl, protectedId)
            val auditBefore = auditRowCount(jdbcUrl)
            val outboxBefore = tableRowCount(jdbcUrl, "telegram_outbox")
            val attempts = listOf("change" to changeBody, "cancel" to cancelBody, "seat" to null, "no-show" to null)
            for ((action, body) in attempts) {
                val response = postAction(protectedId, action, body)
                assertEquals(HttpStatusCode.Forbidden, response.status, action)
                assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
                assertEquals(bookingBefore, bookingRowSnapshot(jdbcUrl, protectedId), action)
                assertEquals(auditBefore, auditRowCount(jdbcUrl), action)
                assertEquals(outboxBefore, tableRowCount(jdbcUrl, "telegram_outbox"), action)
                assertTrue(visitSourcesForBooking(jdbcUrl, protectedId).isEmpty(), action)
            }
        }

    @Test
    fun `venue booking list is empty-safe and foreign venue access is denied`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-bookings-access-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenue(jdbcUrl)
            val foreignVenueId = seedVenue(jdbcUrl)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")

            val managerToken = issueToken(config, MANAGER_ID)
            val emptyListResponse =
                client.get("/api/venue/bookings?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.OK, emptyListResponse.status)
            assertTrue(
                json.parseToJsonElement(emptyListResponse.bodyAsText())
                    .jsonObject
                    .getValue("items")
                    .jsonArray
                    .isEmpty(),
            )

            val foreignListResponse =
                client.get("/api/venue/bookings?venueId=$foreignVenueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, foreignListResponse.status)

            val guestToken = issueToken(config, GUEST_ID)
            val createResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"venueId":$venueId,"scheduledAt":"2030-01-10T18:30:00Z","partySize":2}""")
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val bookingId =
                json.parseToJsonElement(createResponse.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()

            val foreignUpdateResponse =
                client.post("/api/venue/bookings/$bookingId/confirm?venueId=$foreignVenueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, foreignUpdateResponse.status)

            val foreignMessageResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$foreignVenueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"message":"Проверка"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, foreignMessageResponse.status)

            val validMessageResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(bookingMessageBody("Проверка связи"))
                }
            assertEquals(HttpStatusCode.OK, validMessageResponse.status)
            val threadId =
                json.parseToJsonElement(validMessageResponse.bodyAsText())
                    .jsonObject
                    .getValue("thread")
                    .jsonObject
                    .getValue("threadId")
                    .jsonPrimitive
                    .content
                    .toLong()
            val foreignResolveResponse =
                client.post("/api/venue/$foreignVenueId/support/threads/$threadId/resolve") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }
            assertEquals(HttpStatusCode.Forbidden, foreignResolveResponse.status)

            seedUser(jdbcUrl, STAFF_ID)
            val otherGuestToken = issueToken(config, STAFF_ID)
            val otherGuestResolveResponse =
                client.post("/api/guest/support/threads/$threadId/resolve") {
                    headers { append(HttpHeaders.Authorization, "Bearer $otherGuestToken") }
                }
            assertEquals(HttpStatusCode.NotFound, otherGuestResolveResponse.status)

            val blankMessageResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"message":"   "}""")
                }
            assertEquals(HttpStatusCode.BadRequest, blankMessageResponse.status)

            val longMessage = "x".repeat(1001)
            val longMessageResponse =
                client.post("/api/venue/bookings/$bookingId/message?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"message":"$longMessage"}""")
                }
            assertEquals(HttpStatusCode.BadRequest, longMessageResponse.status)
        }

    @Test
    fun `venue confirm uses Moscow fallback for reminder hold and label with UTC host`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-booking-reminder-fallback-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                    "booking.reminders.enabled" to "true",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venueId = seedVenue(jdbcUrl, timezone = null)
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")

            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)
            val createResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """{"venueId":$venueId,"scheduledAt":"2030-01-10T21:30:00Z","partySize":4}""",
                    )
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val bookingId =
                json.parseToJsonElement(createResponse.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()

            val confirmResponse =
                client.post("/api/venue/bookings/$bookingId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }

            assertEquals(HttpStatusCode.OK, confirmResponse.status)
            assertEquals(
                PersistedVenueBooking(
                    scheduledAt = Instant.parse("2030-01-10T21:30:00Z"),
                    displayDate = LocalDate.of(2030, 1, 11),
                    displayNumber = 1,
                    arrivalDeadlineAt = Instant.parse("2030-01-10T22:00:00Z"),
                    status = "CONFIRMED",
                ),
                persistedVenueBooking(jdbcUrl, bookingId),
            )
            assertEquals(
                PersistedReminder(
                    scheduledFor = Instant.parse("2030-01-09T19:00:00Z"),
                    status = "PENDING",
                ),
                m7cReminder(jdbcUrl, bookingId),
            )
            val confirmMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(confirmMessage.contains("✅ Бронь №1 · 11.01.2030, 00:30 подтверждена"), confirmMessage)
            assertTrue(confirmMessage.contains("Время: 11.01.2030, 00:30"), confirmMessage)
            assertTrue(confirmMessage.contains("Держим до 01:00"), confirmMessage)
        }

    @Test
    fun `venue change uses invalid timezone fallback for local time service date reminder and label`() =
        testApplication {
            val jdbcUrl =
                "jdbc:h2:mem:venue-booking-change-fallback-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                    "booking.reminders.enabled" to "true",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venueId = seedVenue(jdbcUrl, timezone = "Invalid/Booking_Zone")
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)

            suspend fun createBooking(scheduledAt: String): Long {
                val response =
                    client.post("/api/guest/booking/create") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $guestToken")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody("""{"venueId":$venueId,"scheduledAt":"$scheduledAt","partySize":4}""")
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.parseToJsonElement(response.bodyAsText())
                    .jsonObject
                    .getValue("bookingId")
                    .jsonPrimitive
                    .content
                    .toLong()
            }

            val bookingId = createBooking("2030-01-10T18:30:00Z")
            val targetDateBookingId = createBooking("2030-01-12T18:00:00Z")
            assertEquals(LocalDate.of(2030, 1, 12), persistedVenueBooking(jdbcUrl, targetDateBookingId).displayDate)

            val changeResponse =
                client.post("/api/venue/bookings/$bookingId/change?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $managerToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """
                        {"scheduledLocalDate":"2030-01-12","scheduledLocalTime":"00:30"}
                        """.trimIndent(),
                    )
                }

            assertEquals(HttpStatusCode.OK, changeResponse.status)
            assertEquals(
                "2030-01-11T21:30:00Z",
                json.parseToJsonElement(changeResponse.bodyAsText())
                    .jsonObject
                    .getValue("scheduledAt")
                    .jsonPrimitive
                    .content,
            )
            assertEquals(
                PersistedVenueBooking(
                    scheduledAt = Instant.parse("2030-01-11T21:30:00Z"),
                    displayDate = LocalDate.of(2030, 1, 12),
                    displayNumber = 2,
                    arrivalDeadlineAt = Instant.parse("2030-01-11T22:00:00Z"),
                    status = "CHANGED",
                ),
                persistedVenueBooking(jdbcUrl, bookingId),
            )
            assertEquals(
                PersistedReminder(
                    scheduledFor = Instant.parse("2030-01-10T19:00:00Z"),
                    status = "PENDING",
                ),
                m7cReminder(jdbcUrl, bookingId),
            )
            val changeMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(changeMessage.contains("🕒 Бронь №2 · 12.01.2030, 00:30 перенесена"), changeMessage)
            assertTrue(changeMessage.contains("Новое время: 12.01.2030, 00:30"), changeMessage)
            assertTrue(changeMessage.contains("Держим до 01:00"), changeMessage)
        }

    @Test
    fun `valid Honolulu timezone wins over UTC host for persisted deadline reminder and notification`() =
        testApplication {
            assertEquals("UTC", ZoneId.systemDefault().id)
            val jdbcUrl =
                "jdbc:h2:mem:venue-booking-reminder-honolulu-${UUID.randomUUID()};MODE=PostgreSQL;" +
                    "DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
            val config =
                MapApplicationConfig(
                    "ktor.environment" to "test",
                    "db.jdbcUrl" to jdbcUrl,
                    "db.user" to "sa",
                    "db.password" to "",
                    "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
                    "api.session.issuer" to "hookah",
                    "api.session.audience" to "miniapp",
                    "api.session.ttlSeconds" to "3600",
                    "billing.subscription.intervalSeconds" to "0",
                    "booking.reminders.enabled" to "true",
                )

            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venueId = seedVenue(jdbcUrl, timezone = "Pacific/Honolulu")
            seedSubscription(jdbcUrl, venueId)
            seedUser(jdbcUrl, GUEST_ID)
            seedUser(jdbcUrl, MANAGER_ID)
            seedVenueMember(jdbcUrl, venueId, MANAGER_ID, "MANAGER")
            val guestToken = issueToken(config, GUEST_ID)
            val managerToken = issueToken(config, MANAGER_ID)

            val createResponse =
                client.post("/api/guest/booking/create") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $guestToken")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody(
                        """{"venueId":$venueId,"scheduledAt":"2030-01-10T10:30:00Z","partySize":4}""",
                    )
                }

            assertEquals(HttpStatusCode.OK, createResponse.status)
            val created = json.parseToJsonElement(createResponse.bodyAsText()).jsonObject
            val bookingId = created.getValue("bookingId").jsonPrimitive.content.toLong()
            assertEquals("2030-01-10T00:30:00-10:00", created.getValue("scheduledAt").jsonPrimitive.content)
            assertEquals("Бронь №1 · 10.01.2030, 00:30", created.getValue("displayLabel").jsonPrimitive.content)
            assertEquals("2030-01-10", created.getValue("scheduledLocalDate").jsonPrimitive.content)
            assertEquals("00:30", created.getValue("scheduledLocalTime").jsonPrimitive.content)
            assertEquals(
                "2030-01-10T01:00:00-10:00",
                created.getValue("arrivalDeadlineAt").jsonPrimitive.content,
            )
            assertEquals("10.01.2030, 01:00", created.getValue("arrivalDeadlineAtDisplay").jsonPrimitive.content)

            val confirmResponse =
                client.post("/api/venue/bookings/$bookingId/confirm?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $managerToken") }
                }

            assertEquals(HttpStatusCode.OK, confirmResponse.status)
            assertEquals(
                PersistedVenueBooking(
                    scheduledAt = Instant.parse("2030-01-10T10:30:00Z"),
                    displayDate = LocalDate.of(2030, 1, 10),
                    displayNumber = 1,
                    arrivalDeadlineAt = Instant.parse("2030-01-10T11:00:00Z"),
                    status = "CONFIRMED",
                ),
                persistedVenueBooking(jdbcUrl, bookingId),
            )
            assertEquals(
                PersistedReminder(
                    scheduledFor = Instant.parse("2030-01-09T08:00:00Z"),
                    status = "PENDING",
                ),
                m7cReminder(jdbcUrl, bookingId),
            )
            val confirmMessage = outboxTexts(jdbcUrl, GUEST_ID).last()
            assertTrue(confirmMessage.contains("✅ Бронь №1 · 10.01.2030, 00:30 подтверждена"), confirmMessage)
            assertTrue(confirmMessage.contains("Время: 10.01.2030, 00:30"), confirmMessage)
            assertTrue(confirmMessage.contains("Держим до 01:00"), confirmMessage)
        }

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long,
    ): String {
        val tokenConfig =
            SessionTokenConfig(
                jwtSecret = config.property("api.session.jwtSecret").getString(),
                issuer = config.property("api.session.issuer").getString(),
                audience = config.property("api.session.audience").getString(),
                ttlSeconds = config.property("api.session.ttlSeconds").getString().toLong(),
            )
        return SessionTokenService(tokenConfig).issueToken(userId).token
    }

    private fun bookingTrafficPolicyConfig(
        jdbcUrl: String,
        vararg allowedIds: Long,
    ): MapApplicationConfig {
        val ids = allowedIds.joinToString(",")
        return MapApplicationConfig(
            "ktor.environment" to "test",
            "app.env" to "test",
            "db.jdbcUrl" to jdbcUrl,
            "db.user" to "sa",
            "db.password" to "",
            "api.session.jwtSecret" to "secret-secret-secret-secret-secret",
            "api.session.issuer" to "hookah",
            "api.session.audience" to "miniapp",
            "api.session.ttlSeconds" to "3600",
            "billing.subscription.intervalSeconds" to "0",
            "telegram.trafficPolicy" to "ALLOWLIST",
            "telegram.allowedUserIds" to ids,
            "telegram.allowedChatIds" to ids,
        )
    }

    private fun seedVenue(
        jdbcUrl: String,
        timezone: String? = "Europe/Moscow",
    ): Long =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val venueId =
                connection.prepareStatement(
                    """
                    INSERT INTO venues (name, city, address, status)
                    VALUES ('Booking Venue', 'City', 'Address', 'PUBLISHED')
                    """.trimIndent(),
                    java.sql.Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.executeUpdate()
                    statement.generatedKeys.use { keys ->
                        keys.next()
                        keys.getLong(1)
                    }
                }
            if (timezone != null) {
                connection.prepareStatement(
                    """
                    INSERT INTO venue_settings (venue_id, timezone)
                    VALUES (?, ?)
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setString(2, timezone)
                    statement.executeUpdate()
                }
            }
            seedDailyBookingHours(connection, venueId)
            venueId
        }

    private fun seedDailyBookingHours(
        connection: java.sql.Connection,
        venueId: Long,
    ) {
        connection.prepareStatement(
            """
            INSERT INTO venue_booking_hours (venue_id, weekday, opens_at, closes_at, is_closed)
            VALUES (?, ?, ?, ?, FALSE)
            """.trimIndent(),
        ).use { statement ->
            (1..7).forEach { weekday ->
                statement.setLong(1, venueId)
                statement.setInt(2, weekday)
                statement.setTime(3, java.sql.Time.valueOf("00:00:00"))
                statement.setTime(4, java.sql.Time.valueOf("00:00:00"))
                statement.addBatch()
            }
            statement.executeBatch()
        }
    }

    private fun seedSubscription(
        jdbcUrl: String,
        venueId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO venue_subscriptions (venue_id, status, trial_end, paid_start, updated_at)
                VALUES (?, 'ACTIVE', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.executeUpdate()
            }
        }
    }

    private fun seedUser(
        jdbcUrl: String,
        userId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO users (telegram_user_id, username, first_name, updated_at, telegram_subject)
                VALUES (?, ?, 'Name', CURRENT_TIMESTAMP, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(3, userId)
                statement.setString(2, "u$userId")
                statement.executeUpdate()
            }
        }
    }

    private fun seedVenueMember(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        role: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO venue_members (venue_id, user_id, role, created_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, userId)
                statement.setString(3, role)
                statement.executeUpdate()
            }
        }
    }

    private fun setGuestConfirmationAt(
        jdbcUrl: String,
        bookingId: Long,
        confirmedAt: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE bookings
                SET last_guest_confirmation_at = ?
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setTimestamp(1, Timestamp.from(Instant.parse(confirmedAt)))
                statement.setLong(2, bookingId)
                statement.executeUpdate()
            }
        }
    }

    private fun bookingReminderCount(
        jdbcUrl: String,
        bookingId: Long,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT COUNT(*)
                FROM booking_reminders
                WHERE booking_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun persistedVenueBooking(
        jdbcUrl: String,
        bookingId: Long,
    ): PersistedVenueBooking =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT scheduled_at, display_date, display_number, arrival_deadline_at, status
                FROM bookings
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { rs ->
                    assertTrue(rs.next())
                    PersistedVenueBooking(
                        scheduledAt = rs.getTimestamp("scheduled_at").toInstant(),
                        displayDate = rs.getDate("display_date").toLocalDate(),
                        displayNumber = rs.getInt("display_number"),
                        arrivalDeadlineAt = rs.getTimestamp("arrival_deadline_at").toInstant(),
                        status = rs.getString("status"),
                    )
                }
            }
        }

    private fun m7cReminder(
        jdbcUrl: String,
        bookingId: Long,
    ): PersistedReminder =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT scheduled_for, status
                FROM booking_reminders
                WHERE booking_id = ? AND policy_version = 'M7C'
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { rs ->
                    assertTrue(rs.next())
                    val reminder =
                        PersistedReminder(
                            scheduledFor = rs.getTimestamp("scheduled_for").toInstant(),
                            status = rs.getString("status"),
                        )
                    assertFalse(rs.next())
                    reminder
                }
            }
        }

    private fun visitSourcesForBooking(
        jdbcUrl: String,
        bookingId: Long,
    ): List<String> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT source
                FROM visits
                WHERE booking_id = ?
                ORDER BY id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { rs ->
                    val result = mutableListOf<String>()
                    while (rs.next()) {
                        result.add(rs.getString("source"))
                    }
                    result
                }
            }
        }

    private fun forceBookingStatus(
        jdbcUrl: String,
        bookingId: Long,
        status: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE bookings
                SET status = ?,
                    expired_at = CASE WHEN ? = 'EXPIRED' THEN CURRENT_TIMESTAMP ELSE expired_at END
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, status)
                statement.setString(2, status)
                statement.setLong(3, bookingId)
                statement.executeUpdate()
            }
        }
    }

    private fun outboxTexts(
        jdbcUrl: String,
        chatId: Long,
    ): List<String> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT payload_json
                FROM telegram_outbox
                WHERE chat_id = ?
                ORDER BY id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, chatId)
                statement.executeQuery().use { rs ->
                    val result = mutableListOf<String>()
                    while (rs.next()) {
                        val payload = json.parseToJsonElement(rs.getString("payload_json")).jsonObject
                        result.add(payload.getValue("text").jsonPrimitive.content)
                    }
                    result
                }
            }
        }

    private fun outboxPayloadJson(
        jdbcUrl: String,
        chatId: Long,
    ): List<String> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT payload_json
                FROM telegram_outbox
                WHERE chat_id = ?
                ORDER BY id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, chatId)
                statement.executeQuery().use { rs ->
                    val result = mutableListOf<String>()
                    while (rs.next()) {
                        result.add(rs.getString("payload_json"))
                    }
                    result
                }
            }
        }

    private fun supportThreadCount(
        jdbcUrl: String,
        venueId: Long,
        bookingId: Long,
    ): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT COUNT(*)
                FROM support_threads
                WHERE venue_id = ?
                  AND booking_id = ?
                  AND category = 'BOOKING'
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, bookingId)
                statement.executeQuery().use { rs ->
                    rs.next()
                    rs.getInt(1)
                }
            }
        }

    private fun supportMessageTexts(
        jdbcUrl: String,
        threadId: Long,
    ): List<String> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT text
                FROM support_messages
                WHERE thread_id = ?
                ORDER BY created_at, id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, threadId)
                statement.executeQuery().use { rs ->
                    val result = mutableListOf<String>()
                    while (rs.next()) {
                        result.add(rs.getString("text"))
                    }
                    result
                }
            }
        }

    private fun supportThreadWriteState(
        jdbcUrl: String,
        threadId: Long,
    ): Triple<String, String, String?> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "SELECT status, updated_at, last_message_at FROM support_threads WHERE id = ?",
            ).use { statement ->
                statement.setLong(1, threadId)
                statement.executeQuery().use { rows ->
                    assertTrue(rows.next())
                    Triple(
                        rows.getString("status"),
                        rows.getTimestamp("updated_at").toInstant().toString(),
                        rows.getTimestamp("last_message_at")?.toInstant()?.toString(),
                    )
                }
            }
        }

    private fun supportThreadReadRows(
        jdbcUrl: String,
        threadId: Long,
    ): List<Pair<Long, String>> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "SELECT user_id, last_read_at FROM support_thread_reads WHERE thread_id = ? ORDER BY user_id",
            ).use { statement ->
                statement.setLong(1, threadId)
                statement.executeQuery().use { rows ->
                    buildList {
                        while (rows.next()) {
                            add(
                                rows.getLong("user_id") to
                                    rows.getTimestamp("last_read_at").toInstant().toString(),
                            )
                        }
                    }
                }
            }
        }

    private fun bookingRowSnapshot(
        jdbcUrl: String,
        bookingId: Long,
    ): List<String?> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement("SELECT * FROM bookings WHERE id = ?").use { statement ->
                statement.setLong(1, bookingId)
                statement.executeQuery().use { row ->
                    assertTrue(row.next())
                    (1..row.metaData.columnCount).map { row.getString(it) }
                }
            }
        }

    private fun auditRowCount(jdbcUrl: String): Int =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery("SELECT COUNT(*) FROM audit_log").use { rows ->
                    assertTrue(rows.next())
                    rows.getInt(1)
                }
            }
        }

    private fun tableRowCount(
        jdbcUrl: String,
        tableName: String,
    ): Int {
        require(
            tableName in
                setOf(
                    "support_messages",
                    "support_thread_reads",
                    "telegram_outbox",
                    "audit_log",
                ),
        )
        return DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery("SELECT COUNT(*) FROM $tableName").use { rows ->
                    assertTrue(rows.next())
                    rows.getInt(1)
                }
            }
        }
    }

    private fun bookingMessageBody(
        message: String,
        clientMessageId: String = UUID.randomUUID().toString(),
    ): String =
        buildJsonObject {
            put("message", message)
            put("clientMessageId", clientMessageId)
        }.toString()

    private data class PersistedVenueBooking(
        val scheduledAt: Instant,
        val displayDate: LocalDate,
        val displayNumber: Int,
        val arrivalDeadlineAt: Instant,
        val status: String,
    )

    private data class PersistedReminder(
        val scheduledFor: Instant,
        val status: String,
    )

    companion object {
        private const val GUEST_ID = 424242L
        private const val OWNER_ID = 666666L
        private const val MANAGER_ID = 777777L
        private const val STAFF_ID = 888888L
    }
}
