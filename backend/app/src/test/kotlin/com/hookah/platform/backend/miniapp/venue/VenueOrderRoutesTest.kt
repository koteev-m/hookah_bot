package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillActiveItemSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillDiscountSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillExcludedItemSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.OrderBillSnapshot
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.miniapp.venue.orders.toOrderBillSnapshot
import com.hookah.platform.backend.module
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.StaffBillUpdateChange
import com.hookah.platform.backend.telegram.StaffBillUpdateNotifier
import com.hookah.platform.backend.telegram.StaffBillUpdatedNotification
import com.hookah.platform.backend.telegram.StaffChatNotificationResult
import com.hookah.platform.backend.telegram.db.le
import com.hookah.platform.backend.telegram.db.li
import com.hookah.platform.backend.telegram.db.lq
import com.hookah.platform.backend.test.assertApiErrorEnvelope
import com.hookah.platform.backend.test.seedH2TelegramActor
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.h2.jdbcx.JdbcDataSource
import java.sql.DriverManager
import java.sql.Statement
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VenueOrderRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val appEnv = "test"

    @Test
    fun `review P2 management history exposes committed reasons only to own owner and manager`() =
        testApplication {
            val jdbc = buildJdbcUrl("loyalty-history-review")
            val config = buildConfig(jdbc)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "OWNER")
            val data = seedPaidLoyaltyHttp(jdbc, venue)
            val token = issueToken(config)
            val correctionReason = "Ошибка выдачи: внутренний комментарий <img src=x>"
            val cancellationReason = "Отменён невыданный бонус: внутренний комментарий"

            suspend fun post(
                action: String,
                reason: String,
                id: String = UUID.randomUUID().toString(),
                who: String = token,
            ) = client.post(
                "/api/venue/orders/${data.quote}/loyalty/${data.redemption}/$action?venueId=$venue",
            ) {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $who")
                    append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                }
                setBody("""{"requestId":"$id","reason":"$reason"}""")
            }
            val ds =
                JdbcDataSource().apply {
                    setURL(jdbc)
                    user = "sa"
                    password = ""
                }
            ds.connection.use { c ->
                c.le("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,9910003,'STAFF')", venue)
            }
            val staffToken = issueToken(config, 9910003)
            val confirm = UUID.randomUUID().toString()
            assertEquals(HttpStatusCode.OK, post("confirm-delivery", "", confirm, staffToken).status)
            val correct = UUID.randomUUID().toString()
            val cancel = UUID.randomUUID().toString()
            assertEquals(HttpStatusCode.OK, post("correct-delivery", correctionReason, correct).status)
            VenueOrdersRepository(ds).correctLoyaltyUnit(
                venue,
                data.source,
                data.unit,
                com.hookah.platform.backend.miniapp.venue.orders.OrderActionActor(TELEGRAM_USER_ID, VenueRole.OWNER),
                UUID.randomUUID().toString(),
                "Ошибочно учтена исходная единица",
            )
            assertEquals(HttpStatusCode.OK, post("cancel-compensation", cancellationReason, cancel).status)
            assertEquals(HttpStatusCode.OK, post("confirm-delivery", "", confirm, staffToken).status)
            assertEquals(HttpStatusCode.OK, post("correct-delivery", correctionReason, correct).status)
            assertEquals(HttpStatusCode.OK, post("cancel-compensation", cancellationReason, cancel).status)

            suspend fun get(
                v: Long = venue,
                who: String = token,
            ) = client.get("/api/venue/orders/${data.quote}?venueId=$v") {
                headers { append(HttpHeaders.Authorization, "Bearer $who") }
            }
            val before =
                ds.connection.use {
                        c ->
                    listOf("audit_log", "guest_loyalty_ledger").map {
                            t ->
                        c.lq("SELECT count(*) FROM $t") { it.getInt(1) }.single()
                    }
                }
            val owner = Json.parseToJsonElement(get().bodyAsText()).jsonObject.getValue("order").jsonObject
            val history = owner.getValue("loyaltyHistory").jsonArray
            assertEquals(3, history.size)
            assertEquals(
                setOf(correctionReason, cancellationReason),
                history.mapNotNull {
                    it.jsonObject["reason"]?.jsonPrimitive?.contentOrNull
                }.toSet(),
            )
            assertEquals(
                listOf("DELIVERY_CONFIRMED", "DELIVERY_CORRECTED", "COMPENSATION_CANCELED"),
                history.map { it.jsonObject.getValue("action").jsonPrimitive.content },
            )
            assertEquals(
                listOf("REWARD_APPLIED", "DELIVERY_MARK_CORRECTED", "UNISSUED_COMPENSATION_CANCELED"),
                history.map { it.jsonObject.getValue("result").jsonPrimitive.content },
            )
            assertEquals(
                listOf("9910003", TELEGRAM_USER_ID.toString(), TELEGRAM_USER_ID.toString()),
                history.map { it.jsonObject.getValue("actorUserId").jsonPrimitive.content },
            )
            assertNull(history.first().jsonObject["reason"]?.jsonPrimitive?.contentOrNull)
            val issuingStaff = get(who = staffToken)
            assertEquals(HttpStatusCode.OK, issuingStaff.status)
            assertFalse(
                "loyaltyHistory" in
                    Json.parseToJsonElement(issuingStaff.bodyAsText()).jsonObject
                        .getValue("order").jsonObject,
            )
            assertTrue(history.all { it.jsonObject.getValue("occurredAt").jsonPrimitive.content.isNotBlank() })
            assertTrue(VenueOrdersRepository(ds).loadAudit(venue, data.quote).isEmpty())
            repeat(2) {
                assertEquals(
                    history,
                    Json.parseToJsonElement(
                        get().bodyAsText(),
                    ).jsonObject.getValue("order").jsonObject.getValue("loyaltyHistory"),
                )
            }
            ds.connection.use {
                it.le("UPDATE venue_members SET role='ADMIN' WHERE venue_id=? AND user_id=?", venue, TELEGRAM_USER_ID)
            }
            assertEquals(
                history,
                Json.parseToJsonElement(
                    get().bodyAsText(),
                ).jsonObject.getValue("order").jsonObject.getValue("loyaltyHistory"),
            )
            ds.connection.use {
                it.le("UPDATE venue_members SET role='STAFF' WHERE venue_id=? AND user_id=?", venue, TELEGRAM_USER_ID)
            }
            val staff = get().bodyAsText()
            assertFalse("loyaltyHistory" in Json.parseToJsonElement(staff).jsonObject.getValue("order").jsonObject)
            assertFalse(staff.contains(correctionReason))
            assertFalse(staff.contains(cancellationReason))
            val guest = issueToken(config, 9910002)
            assertEquals(HttpStatusCode.Forbidden, get(who = guest).status)
            val guestBody =
                client.get("/api/guest/loyalty") {
                    headers { append(HttpHeaders.Authorization, "Bearer $guest") }
                }.bodyAsText()
            for (internal in listOf(
                "loyaltyHistory",
                correctionReason,
                cancellationReason,
                "actorUserId",
                "compensationCancellation",
            )) assertFalse(guestBody.contains(internal), internal)
            val foreign = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "OWNER")
            assertEquals(HttpStatusCode.NotFound, get(foreign).status)
            ds.connection.use {
                it.le(
                    "DELETE FROM venue_members WHERE venue_id=? AND user_id=?",
                    venue,
                    TELEGRAM_USER_ID,
                )
            }
            assertEquals(HttpStatusCode.Forbidden, get().status)
            assertEquals(
                before,
                ds.connection.use {
                        c ->
                    listOf("audit_log", "guest_loyalty_ledger").map {
                            t ->
                        c.lq("SELECT count(*) FROM $t") { it.getInt(1) }.single()
                    }
                },
            )
        }

    @Test
    fun `review P2 guest HTTP keeps used only program and scoped counts without private history`() =
        testApplication {
            val jdbc = buildJdbcUrl("loyalty-used-review")
            val config = buildConfig(jdbc)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "OWNER")
            val data = seedPaidLoyaltyHttp(jdbc, venue)
            val token = issueToken(config)
            val confirmed =
                client.post(
                    "/api/venue/orders/${data.quote}/loyalty/${data.redemption}/confirm-delivery?venueId=$venue",
                ) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"${UUID.randomUUID()}","reason":""}""")
                }
            ;assertEquals(HttpStatusCode.OK, confirmed.status)

            suspend fun guest(
                suffix: String = "",
                user: Long = 9910002,
            ) = client.get("/api/guest/loyalty$suffix") {
                headers { append(HttpHeaders.Authorization, "Bearer ${issueToken(config,user)}") }
            }
            val all = guest()
            val selected = guest("?venueId=$venue")
            assertEquals(HttpStatusCode.OK, all.status)
            assertEquals(HttpStatusCode.OK, selected.status)
            val item =
                Json.parseToJsonElement(
                    all.bodyAsText(),
                ).jsonObject.getValue("items").jsonArray.single().jsonObject
            assertEquals(
                listOf(
                    "0",
                    "0",
                    "0",
                    "1",
                ),
                listOf("progressCount", "rewardsAvailable", "rewardsReserved", "rewardsApplied").map {
                    item.getValue(it).jsonPrimitive.content
                },
            )
            assertEquals(
                item,
                Json.parseToJsonElement(selected.bodyAsText()).jsonObject.getValue("items").jsonArray.single(),
            )
            assertEquals(
                0,
                Json.parseToJsonElement(guest(user = 9910003).bodyAsText()).jsonObject.getValue("items").jsonArray.size,
            )
            for (internal in listOf(
                "loyaltyHistory",
                "actorUserId",
                "compensationCancellation",
                "venueFunded",
            )) assertFalse(item.toString().contains(internal), internal)
        }

    @Test
    fun `loyalty unit HTTP correction is manager only durable scoped and refuses a second intent`() =
        testApplication {
            val jdbc = buildJdbcUrl("loyalty-unit-http")
            val config = buildConfig(jdbc)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "OWNER")
            val data = seedPaidLoyaltyHttp(jdbc, venue)
            val token = issueToken(config)
            val request = UUID.randomUUID().toString()

            suspend fun submit(
                id: String = request,
                reason: String = "Исправлена одна ошибочная единица",
            ) = client.post(
                "/api/venue/orders/${data.source}/loyalty/unit" +
                    "s/${data.unit}/correct?venueId=$venue",
            ) {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $token")
                    append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                }
                setBody("""{"requestId":"$id","reason":"$reason"}""")
            }
            val first = submit()
            assertEquals(HttpStatusCode.OK, first.status)
            val firstBody = Json.parseToJsonElement(first.bodyAsText()).jsonObject
            assertEquals("false", firstBody.getValue("replayed").jsonPrimitive.content)
            val unit =
                firstBody.getValue("order").jsonObject.getValue("loyaltyUnits").jsonArray.first {
                    it.jsonObject.getValue("id").jsonPrimitive.content == data.unit.toString()
                }.jsonObject
            assertEquals("Исправлена одна ошибочная единица", unit.getValue("correctionReason").jsonPrimitive.content)
            assertEquals("false", unit.getValue("canCorrect").jsonPrimitive.content)
            assertEquals(
                "true",
                Json.parseToJsonElement(submit().bodyAsText()).jsonObject.getValue("replayed").jsonPrimitive.content,
            )
            assertEquals(HttpStatusCode.BadRequest, submit(reason = "Подмена причины").status)
            val conflict = submit(UUID.randomUUID().toString())
            assertEquals(HttpStatusCode.Conflict, conflict.status)
            assertTrue(conflict.bodyAsText().contains("уже скорректирована"))
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                c.le(
                    "UPDATE venue_members SET role='STAFF' WHERE " +
                        "venue_id=? AND user_id=?",
                    venue,
                    TELEGRAM_USER_ID,
                )
            }
            assertEquals(HttpStatusCode.Forbidden, submit().status)
            DriverManager.getConnection(jdbc, "sa", "").use {
                    c ->
                assertEquals(1, c.lq("SELECT count(*) FROM loyalty_unit_corrections") { it.getInt(1) }.single())
            }
        }

    @Test
    fun `loyalty management metadata stays out of staff and guest DTO while sponsored discount remains`() =
        testApplication {
            val jdbc = buildJdbcUrl("loyalty-private-http")
            val config = buildConfig(jdbc)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "OWNER")
            val data = seedPaidLoyaltyHttp(jdbc, venue)
            val token = issueToken(config)

            suspend fun getOrder(id: Long) =
                client.get("/api/venue/orders/$id?venueId=$venue") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val before =
                Json.parseToJsonElement(
                    getOrder(data.quote).bodyAsText(),
                ).jsonObject.getValue("order").jsonObject.getValue("bill")

            suspend fun overview(id: Long) =
                client.get("/api/venue/$id/loyalty") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            val foreign = overview(venue + 100)
            assertEquals(HttpStatusCode.Forbidden, foreign.status)
            val summary = overview(venue)
            for (response in listOf(foreign, summary, getOrder(data.quote))) {
                assertEquals("private, no-store", response.headers[HttpHeaders.CacheControl])
            }
            val reserved =
                Json.parseToJsonElement(summary.bodyAsText()).jsonObject
                    .getValue("programs").jsonArray.single().jsonObject
            assertEquals("1", reserved.getValue("reserved").jsonPrimitive.content)
            assertEquals("0", reserved.getValue("issued").jsonPrimitive.content)
            val secret = "СЛУЖЕБНЫЙ СЕКРЕТ только управляющему"
            val correction =
                client.post(
                    "/api/venue/orders/${data.source}/loyalty/unit" +
                        "s/${data.unit}/correct?venueId=$venue",
                ) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"${UUID.randomUUID()}","reason":"$secret"}""")
                }
            assertEquals(HttpStatusCode.OK, correction.status)
            assertTrue(getOrder(data.source).bodyAsText().contains(secret))
            val confirmed =
                client.post(
                    "/api/venue/orders/${data.quote}/loyalty/" +
                        "${data.redemption}/confirm-delivery?venueId=$venue",
                ) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"${UUID.randomUUID()}","reason":"Подтверждена фактическая выдача"}""")
                }
            assertEquals(HttpStatusCode.OK, confirmed.status, confirmed.bodyAsText())
            val manager =
                Json.parseToJsonElement(
                    getOrder(data.quote).bodyAsText(),
                ).jsonObject.getValue("order").jsonObject
            assertEquals(before, manager.getValue("bill"))
            val expense = manager.getValue("loyaltyExpenses").jsonArray.single().jsonObject
            assertEquals("RUB", expense.getValue("currency").jsonPrimitive.content)
            val body = overview(venue).bodyAsText()
            assertFalse(body.contains(secret))
            val program = Json.parseToJsonElement(body).jsonObject.getValue("programs").jsonArray.single().jsonObject
            assertEquals("0", program.getValue("reserved").jsonPrimitive.content)
            assertEquals("1", program.getValue("issued").jsonPrimitive.content)
            assertEquals(
                expense.getValue("amountMinor"),
                program.getValue("expenses").jsonArray.single().jsonObject.getValue("amountMinor"),
            )
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                c.le(
                    "UPDATE venue_members SET role='STAFF' WHERE " +
                        "venue_id=? AND user_id=?",
                    venue,
                    TELEGRAM_USER_ID,
                )
            }
            assertEquals(HttpStatusCode.Forbidden, overview(venue).status)
            val staffSource = getOrder(data.source).bodyAsText()
            assertFalse(staffSource.contains(secret))
            val staff =
                Json.parseToJsonElement(
                    getOrder(data.quote).bodyAsText(),
                ).jsonObject.getValue("order").jsonObject
            assertFalse("loyaltyUnits" in staff)
            assertFalse("loyaltyExpenses" in staff)
            val reward = staff.getValue("loyaltyRewards").jsonArray.single().jsonObject
            assertEquals("true", reward.getValue("venueFunded").jsonPrimitive.content)
            assertEquals("false", reward.getValue("correctionAllowed").jsonPrimitive.content)
            val guest =
                client.get("/api/guest/loyalty") {
                    headers { append(HttpHeaders.Authorization, "Bearer ${issueToken(config,9910002)}") }
                }
            assertEquals(HttpStatusCode.OK, guest.status)
            val guestText = guest.bodyAsText()
            for (privateValue in listOf(
                secret,
                "funding_basis",
                "venueFunded",
                "paid_unit_id",
                "correctionReason",
                "loyaltyExpenses",
                "paymentFact",
            )) assertFalse(guestText.contains(privateValue), privateValue)
            val other =
                client.get("/api/guest/loyalty") {
                    headers { append(HttpHeaders.Authorization, "Bearer ${issueToken(config,9910003)}") }
                }
            assertEquals(0, Json.parseToJsonElement(other.bodyAsText()).jsonObject.getValue("items").jsonArray.size)
        }

    @Test
    fun `loyalty compensation cancel HTTP denies staff and foreign scope before writes`() =
        testApplication {
            val jdbc = buildJdbcUrl("loyalty-cancel-http")
            val config = buildConfig(jdbc)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "OWNER")
            val data = seedPaidLoyaltyHttp(jdbc, venue)
            val token = issueToken(config)
            val request = UUID.randomUUID().toString()

            suspend fun cancel(v: Long = venue) =
                client.post(
                    "/api/venue/orders/${data.quote}/loyalty/" +
                        "${data.redemption}/cancel-compensation?venueI" +
                        "d=$v",
                ) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"$request","reason":"Гость не получил бонус и отказался от него"}""")
                }
            val correction =
                client.post(
                    "/api/venue/orders/${data.source}/loyalty/unit" +
                        "s/${data.unit}/correct?venueId=$venue",
                ) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"${UUID.randomUUID()}","reason":"Ошибка единицы"}""")
                }
            ;assertEquals(HttpStatusCode.OK, correction.status)
            val foreign = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "MANAGER")
            assertEquals(HttpStatusCode.Forbidden, cancel(foreign).status)
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                c.le(
                    "UPDATE venue_members SET role='STAFF' WHERE " +
                        "venue_id=? AND user_id=?",
                    venue,
                    TELEGRAM_USER_ID,
                )
            }
            assertEquals(HttpStatusCode.Forbidden, cancel().status)
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                assertEquals(
                    0,
                    c.lq(
                        "SELECT count(*) FROM " +
                            "loyalty_compensation_cancellations",
                    ) { it.getInt(1) }.single(),
                )
                ;c.le(
                    "UPDATE venue_members SET role='ADMIN' WHERE " +
                        "venue_id=? AND user_id=?",
                    venue,
                    TELEGRAM_USER_ID,
                )
            }
            assertEquals(HttpStatusCode.OK, cancel().status)
            assertEquals(
                "true",
                Json.parseToJsonElement(cancel().bodyAsText()).jsonObject.getValue("replayed").jsonPrimitive.content,
            )
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                c.le(
                    "DELETE FROM venue_members WHERE venue_id=? " +
                        "AND user_id=?",
                    venue,
                    TELEGRAM_USER_ID,
                )
            }
            assertEquals(HttpStatusCode.Forbidden, cancel().status)
        }

    private data class LoyaltyHttpSeed(val source: Long, val quote: Long, val unit: Long, val redemption: Long)

    private fun seedPaidLoyaltyHttp(
        jdbc: String,
        venue: Long,
    ): LoyaltyHttpSeed =
        runBlocking {
            val ds =
                JdbcDataSource().apply {
                    setURL(jdbc)
                    user = "sa"
                    password = ""
                }
            ds.connection.use { c ->
                c.le("INSERT INTO users(telegram_user_id, telegram_subject) VALUES (9910002,9910002),(9910003,9910003)")
            }
            val repo = com.hookah.platform.backend.telegram.db.LoyaltyRepository(ds)
            val program = repo.createProgram(venue, 3, TELEGRAM_USER_ID).id
            repo.setProgramStatus(venue, program, com.hookah.platform.backend.telegram.db.LoyaltyProgramStatus.ACTIVE)
            val accounting = com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepository(ds)
            val shift =
                accounting.execute(
                    venue,
                    TELEGRAM_USER_ID,
                    com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand(
                        UUID.randomUUID().toString(),
                        "OPEN",
                    ),
                ).shiftId
            val ids =
                ds.connection.use { c ->
                    val table = c.li("INSERT INTO venue_tables(venue_id,table_number) VALUES (?,1)", venue)
                    val session =
                        c.li(
                            "INSERT INTO " +
                                "table_sessions(venue_id,table_id,status,start" +
                                "ed_at,last_activity_at,expires_at) VALUES " +
                                "(?,?,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMES" +
                                "TAMP,TIMESTAMP '2099-01-01 00:00:00')",
                            venue,
                            table,
                        )
                    val category =
                        c.li(
                            "INSERT INTO " +
                                "menu_categories(venue_id,name,category_type) " +
                                "VALUES (?,'Hookahs','HOOKAH')",
                            venue,
                        )
                    val item =
                        c.li(
                            "INSERT INTO " +
                                "menu_items(venue_id,category_id,name,price_mi" +
                                "nor,currency) VALUES " +
                                "(?,?,'Hookah',1000,'RUB')",
                            venue,
                            category,
                        )

                    fun order(
                        qty: Int,
                        closed: Boolean,
                    ): List<Long> {
                        val order =
                            c.li(
                                "INSERT INTO " +
                                    "orders(venue_id,table_id,table_session_id,sta" +
                                    "tus,accounting_shift_id) VALUES (?,?,?,?,?)",
                                venue,
                                table,
                                session,
                                if (closed)"CLOSED" else "ACTIVE",
                                shift,
                            )
                        val batch =
                            c.li(
                                "INSERT INTO " +
                                    "order_batches(order_id,author_user_id,source," +
                                    "status) VALUES (?,9910002,'MINIAPP',?)",
                                order,
                                if (closed)"DELIVERED" else "ACCEPTED",
                            )
                        val line =
                            c.li(
                                "INSERT INTO " +
                                    "order_batch_items(order_batch_id,menu_item_id" +
                                    ",qty,base_unit_price_minor_snapshot,item_name" +
                                    "_snapshot,currency_snapshot,loyalty_semantic_" +
                                    "type_snapshot,fulfilled_at,fulfilled_by_user_" +
                                    "id) VALUES " +
                                    "(?,?,?,1000,'Hookah','RUB','HOOKAH',?,?)",
                                batch,
                                item,
                                qty,
                                if (closed)java.sql.Timestamp.from(Instant.parse("2026-10-01T10:00:00Z"))else null,
                                if (closed)TELEGRAM_USER_ID else null,
                            )
                        return listOf(order, batch, line)
                    }
                    listOf(order(2, true), order(3, false), listOf(item))
                }
            val source = accounting.state(venue, TELEGRAM_USER_ID).current!!.sales.single { it.orderId == ids[0][0] }
            accounting.execute(
                venue,
                TELEGRAM_USER_ID,
                com.hookah.platform.backend.miniapp.venue.accounting.AccountingCommand(
                    UUID.randomUUID().toString(),
                    "PAY",
                    shiftId = shift,
                    saleId = source.id,
                    expectedVersion = source.version,
                    paymentMethod = "CASH",
                    amountMinor = source.payable,
                ),
            )
            ds.connection.use {
                    c ->
                c.autoCommit = false
                repo.applyRedemptionForBatch(
                    c,
                    ids[1][0],
                    ids[1][1],
                    venue,
                    9910002,
                    listOf(
                        com.hookah.platform.backend.telegram.db.LoyaltyCheckoutItem(
                            ids[1][2],
                            ids[2][0],
                            "Hookah",
                            3,
                            1000,
                            "RUB",
                            com.hookah.platform.backend.miniapp.venue.menu.MenuSemanticType.HOOKAH,
                        ),
                    ),
                )
                c.commit()
            }
            ds.connection.use {
                    c ->
                LoyaltyHttpSeed(
                    ids[0][0],
                    ids[1][0],
                    c.lq("SELECT id FROM loyalty_paid_units ORDER BY id") {
                        it.getLong(1)
                    }.first(),
                    c.lq("SELECT id FROM loyalty_redemptions") { it.getLong(1) }.single(),
                )
            }
        }

    @Test
    fun `loyalty delivery correction denies staff and rechecks revoked membership`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("loyalty-delivery-permissions")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "STAFF")
            val token = issueToken(config)
            val path = "/api/venue/orders/999/loyalty/999/correct-delivery?venueId=$venue"

            suspend fun send() =
                client.post(path) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"${UUID.randomUUID()}","reason":"Ошибочная отметка"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, send().status)
            DriverManager.getConnection(jdbcUrl, "sa", "").use {
                    c ->
                c.createStatement().use {
                    it.executeUpdate("DELETE FROM venue_members WHERE venue_id=$venue AND user_id=$TELEGRAM_USER_ID")
                }
            }
            assertEquals(HttpStatusCode.Forbidden, send().status)
        }

    @Test
    fun `loyalty confirmation cannot target order in another venue`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("loyalty-delivery-foreign")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val own = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val foreign = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID + 1, "OWNER")
            val table = seedTable(jdbcUrl, foreign, 10)
            val order = seedOrder(jdbcUrl, foreign, table, "ACTIVE")
            val token = issueToken(config)
            val result =
                client.post("/api/venue/orders/$order/loyalty/999/confirm-delivery?venueId=$own") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"requestId":"${UUID.randomUUID()}","reason":"Подтверждена фактическая выдача"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, result.status)
        }

    @Test
    fun `manager can update status and audit is recorded`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-status")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 10)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now().minusSeconds(120))
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.post("/api/venue/orders/$orderId/status?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"nextStatus":"accepted"}""")
                }

            assertEquals(HttpStatusCode.OK, response.status)

            val auditResponse =
                client.get("/api/venue/orders/$orderId/audit?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, auditResponse.status)
            val audit = json.decodeFromString(OrderAuditResponse.serializer(), auditResponse.bodyAsText())
            assertTrue(audit.items.isNotEmpty())
            val entry = audit.items.first()
            assertEquals("BATCH_STATUS_CHANGE", entry.action)
            assertEquals("new", entry.fromStatus)
            assertEquals("accepted", entry.toStatus)
            assertEquals(1, countAnalyticsEvents(jdbcUrl, "batch_status_changed", venueId))
            DriverManager.getConnection(jdbcUrl, "sa", "").use { c ->
                c.createStatement().executeQuery(
                    "SELECT from_status, to_status, occurred_at, channel FROM order_batch_status_facts " +
                        "WHERE batch_id = $batchId",
                ).use { rs ->
                    assertTrue(rs.next())
                    assertEquals("NEW", rs.getString(1))
                    assertEquals("ACCEPTED", rs.getString(2))
                    assertNotNull(rs.getTimestamp(3))
                    assertEquals("MINIAPP", rs.getString(4))
                    assertFalse(rs.next())
                }
            }
        }

    @Test
    fun `invalid status transition returns error`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-invalid")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 1)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.post("/api/venue/orders/$orderId/status?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"nextStatus":"delivering"}""")
                }

            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.INVALID_INPUT)
        }

    @Test
    fun `mini app status updates notify guest and accepted order can be delivered`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-status-notify")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            seedUser(jdbcUrl, GUEST_USER_ID)
            val tableId = seedTable(jdbcUrl, venueId, 11)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId =
                seedBatch(
                    jdbcUrl = jdbcUrl,
                    orderId = orderId,
                    status = "NEW",
                    createdAt = Instant.now().minusSeconds(120),
                    authorUserId = GUEST_USER_ID,
                )
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val acceptResponse =
                client.post("/api/venue/orders/$orderId/status?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"nextStatus":"accepted"}""")
                }

            assertEquals(HttpStatusCode.OK, acceptResponse.status)
            val accepted = json.decodeFromString(OrderStatusResponse.serializer(), acceptResponse.bodyAsText())
            assertEquals("accepted", accepted.status)
            assertTrue(outboxPayloads(jdbcUrl, GUEST_USER_ID).any { it.contains("Ваш заказ принят") })

            val deliverResponse =
                client.post("/api/venue/orders/$orderId/status?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"nextStatus":"delivered"}""")
                }

            assertEquals(HttpStatusCode.OK, deliverResponse.status)
            val delivered = json.decodeFromString(OrderStatusResponse.serializer(), deliverResponse.bodyAsText())
            assertEquals("delivered", delivered.status)
            assertTrue(outboxPayloads(jdbcUrl, GUEST_USER_ID).any { it.contains("Ваш заказ доставлен") })
        }

    @Test
    fun `batch action uses the original guest and rejects foreign order stale status and ambiguous legacy input`() =
        testApplication {
            val jdbc = buildJdbcUrl("addressed-batch")
            val config = buildConfig(jdbc)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venue = seedVenueWithRole(jdbc, TELEGRAM_USER_ID, "MANAGER")
            seedUser(jdbc, GUEST_USER_ID)
            seedUser(jdbc, GUEST_USER_ID + 1)
            val table = seedTable(jdbc, venue, 11)
            val item = seedMenu(jdbc, venue)
            val order = seedOrder(jdbc, venue, table, "ACTIVE", displayNumber = 11)
            val other = seedOrder(jdbc, venue, table, "ACTIVE", displayNumber = 12)
            val first = seedBatch(jdbc, order, "NEW", Instant.now().minusSeconds(60), GUEST_USER_ID)
            val later = seedBatch(jdbc, order, "NEW", Instant.now(), GUEST_USER_ID + 1)
            val foreign = seedBatch(jdbc, other, "NEW", Instant.now(), GUEST_USER_ID + 1)
            for (batch in listOf(first, later, foreign)) seedBatchItem(jdbc, batch, item)
            val token = issueToken(config)

            suspend fun send(
                operation: String,
                body: String,
                expected: HttpStatusCode,
            ) {
                val result =
                    client.post("/api/venue/orders/$order/$operation?venueId=$venue") {
                        headers {
                            append(HttpHeaders.Authorization, "Bearer $token")
                            append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                        }
                        setBody(body)
                    }
                assertEquals(expected, result.status, result.bodyAsText())
            }

            fun accept(id: Long) = """{"batchId":$id,"expectedStatus":"new","nextStatus":"accepted"}"""

            send("status", accept(foreign), HttpStatusCode.NotFound)
            send("status", """{"nextStatus":"accepted"}""", HttpStatusCode.Conflict)
            send("reject", """{"reasonCode":"OTHER"}""", HttpStatusCode.Conflict)
            send("status", accept(first), HttpStatusCode.OK)
            send("status", accept(first), HttpStatusCode.Conflict)
            send("status", """{"nextStatus":"accepted"}""", HttpStatusCode.Conflict)
            send(
                "status",
                """{"batchId":$first,"expectedStatus":"accepted","nextStatus":"delivered"}""",
                HttpStatusCode.OK,
            )
            assertTrue(outboxPayloads(jdbc, GUEST_USER_ID).any { it.contains("Ваш заказ принят") })
            assertTrue(outboxPayloads(jdbc, GUEST_USER_ID).any { it.contains("Ваш заказ доставлен") })
            assertTrue(outboxPayloads(jdbc, GUEST_USER_ID + 1).isEmpty())
            val close = """{"expectedBatchIds":[$first,$later]}"""
            send("close", close, HttpStatusCode.Conflict)
            val refusal = """{"batchId":$later,"expectedStatus":"new","reasonCode":"NO_STOCK"}"""
            send("reject", refusal, HttpStatusCode.OK)
            send("reject", refusal, HttpStatusCode.Conflict)
            send("close", """{"expectedBatchIds":[$first]}""", HttpStatusCode.Conflict)
            assertEquals(3, countAnalyticsEvents(jdbc, "batch_status_changed", venue))
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                assertEquals("ACTIVE", c.lq("SELECT status FROM orders WHERE id=?", order) { it.getString(1) }.single())
                val states = c.lq("SELECT status FROM order_batches ORDER BY id") { it.getString(1) }
                assertEquals(listOf("DELIVERED", "REJECTED", "NEW"), states)
            }
            send("close", close, HttpStatusCode.OK)

            val legacy =
                client.post("/api/venue/orders/$other/reject?venueId=$venue") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonCode":"OTHER"}""")
                }
            assertEquals(HttpStatusCode.OK, legacy.status)
            DriverManager.getConnection(jdbc, "sa", "").use { c ->
                assertEquals("ACTIVE", c.lq("SELECT status FROM orders WHERE id=?", other) { it.getString(1) }.single())
                val state = c.lq("SELECT status FROM order_batches WHERE id=?", foreign) { it.getString(1) }.single()
                assertEquals("REJECTED", state)
            }
        }

    @Test
    fun `manager can close delivered order and guest is notified`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-status-close-notify")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            seedUser(jdbcUrl, GUEST_USER_ID)
            val tableId = seedTable(jdbcUrl, venueId, 12)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId =
                seedBatch(
                    jdbcUrl = jdbcUrl,
                    orderId = orderId,
                    status = "DELIVERED",
                    createdAt = Instant.now().minusSeconds(120),
                    authorUserId = GUEST_USER_ID,
                )
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.post("/api/venue/orders/$orderId/status?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"nextStatus":"closed"}""")
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val closed = json.decodeFromString(OrderStatusResponse.serializer(), response.bodyAsText())
            assertEquals("closed", closed.status)
            assertTrue(outboxPayloads(jdbcUrl, GUEST_USER_ID).any { it.contains("Счёт закрыт") })
        }

    @Test
    fun `manager can close delivered order through close endpoint`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-close-endpoint")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            seedUser(jdbcUrl, GUEST_USER_ID)
            val tableId = seedTable(jdbcUrl, venueId, 13)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId =
                seedBatch(
                    jdbcUrl = jdbcUrl,
                    orderId = orderId,
                    status = "DELIVERED",
                    createdAt = Instant.now().minusSeconds(120),
                    authorUserId = GUEST_USER_ID,
                )
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.post("/api/venue/orders/$orderId/close?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val closed = json.decodeFromString(OrderStatusResponse.serializer(), response.bodyAsText())
            assertEquals("closed", closed.status)
            assertTrue(outboxPayloads(jdbcUrl, GUEST_USER_ID).any { it.contains("Счёт закрыт") })

            val queueResponse =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=delivered&limit=10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, queueResponse.status)
            val queue = json.decodeFromString(OrdersQueueResponse.serializer(), queueResponse.bodyAsText())
            assertTrue(queue.items.none { it.batchId == batchId })
        }

    @Test
    fun `staff can close delivered order through close endpoint`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-close-staff")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "STAFF")
            val tableId = seedTable(jdbcUrl, venueId, 17)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "DELIVERED", Instant.now().minusSeconds(120))
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.post("/api/venue/orders/$orderId/close?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val closed = json.decodeFromString(OrderStatusResponse.serializer(), response.bodyAsText())
            assertEquals("closed", closed.status)

            val detailResponse =
                client.get("/api/venue/orders/$orderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, detailResponse.status)
            val detail = json.decodeFromString(OrderDetailResponse.serializer(), detailResponse.bodyAsText())
            assertEquals("closed", detail.order.status)
        }

    @Test
    fun `staff cannot reject orders`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-reject")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "STAFF")
            val tableId = seedTable(jdbcUrl, venueId, 2)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.post("/api/venue/orders/$orderId/reject?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonCode":"guest_request"}""")
                }

            assertEquals(HttpStatusCode.Forbidden, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `direct order and bill routes reject mismatched venue and revoked or platform-only authority`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-direct-denial")
            val platformOwner = 701L
            val config = buildConfig(jdbcUrl).apply { put("platform.ownerUserId", platformOwner.toString()) }
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val manager = TELEGRAM_USER_ID
            val foreignOwner = TELEGRAM_USER_ID + 1
            val venue = seedVenueWithRole(jdbcUrl, manager, "MANAGER")
            val foreignVenue = seedVenueWithRole(jdbcUrl, foreignOwner, "OWNER")
            val table = seedTable(jdbcUrl, foreignVenue, 7)
            val menuItem = seedMenu(jdbcUrl, foreignVenue, "Foreign bill item", 20_000)
            val order = seedOrder(jdbcUrl, foreignVenue, table, "ACTIVE")
            val batch = seedBatch(jdbcUrl, order, "DELIVERED", Instant.now())
            val item = seedBatchItem(jdbcUrl, batch, menuItem)
            val managerToken = issueToken(config, manager)
            val ownerToken = issueToken(config, foreignOwner)
            seedH2TelegramActor(config, platformOwner)
            val platformToken = issueToken(config, platformOwner)

            suspend fun read(
                token: String,
                targetVenue: Long,
                id: String = order.toString(),
            ) = client.get("/api/venue/orders/$id?venueId=$targetVenue") {
                headers { append(HttpHeaders.Authorization, "Bearer $token") }
            }

            suspend fun write(
                token: String,
                targetVenue: Long,
                action: String,
                body: String? = null,
            ) = client.post("/api/venue/orders/$order/$action?venueId=$targetVenue") {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $token")
                    if (body != null) append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                }
                if (body != null) setBody(body)
            }
            val original = read(ownerToken, foreignVenue)
            assertEquals(HttpStatusCode.OK, original.status)
            val before = json.decodeFromString(OrderDetailResponse.serializer(), original.bodyAsText()).order
            val queue = read(managerToken, venue, "queue")
            assertEquals(HttpStatusCode.OK, queue.status)
            for (denied in listOf(
                read(managerToken, venue),
                write(managerToken, venue, "close"),
                write(managerToken, venue, "items/$item/discount", """{"discountPercent":15}"""),
            )) {
                assertEquals(HttpStatusCode.NotFound, denied.status)
                assertApiErrorEnvelope(denied, ApiErrorCodes.NOT_FOUND)
            }
            for (token in listOf(managerToken, platformToken)) {
                val denied = read(token, foreignVenue)
                assertEquals(HttpStatusCode.Forbidden, denied.status)
                assertApiErrorEnvelope(denied, ApiErrorCodes.FORBIDDEN)
                assertEquals(HttpStatusCode.Forbidden, write(token, foreignVenue, "close").status)
            }
            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.createStatement().use { statement ->
                    assertEquals(
                        1,
                        statement.executeUpdate(
                            "DELETE FROM venue_members WHERE venue_id = $foreignVenue AND user_id = $foreignOwner",
                        ),
                    )
                }
            }
            assertEquals(HttpStatusCode.Forbidden, read(ownerToken, foreignVenue, "queue").status)
            assertEquals(HttpStatusCode.Forbidden, read(ownerToken, foreignVenue).status)
            assertEquals(HttpStatusCode.Forbidden, write(ownerToken, foreignVenue, "close").status)
            assertEquals(
                HttpStatusCode.Forbidden,
                write(ownerToken, foreignVenue, "items/$item/discount", """{"discountPercent":15}""").status,
            )
            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.createStatement().use { statement ->
                    for (name in listOf("order_audit_log", "telegram_outbox")) {
                        statement.executeQuery("SELECT COUNT(*) FROM $name").use {
                            assertTrue(it.next())
                            assertEquals(0, it.getInt(1), name)
                        }
                    }
                    statement.executeUpdate(
                        "INSERT INTO venue_members (venue_id, user_id, role) " +
                            "VALUES ($foreignVenue, $foreignOwner, 'OWNER')",
                    )
                }
            }
            val restored = read(ownerToken, foreignVenue)
            assertEquals(HttpStatusCode.OK, restored.status)
            val final = json.decodeFromString(OrderDetailResponse.serializer(), restored.bodyAsText()).order
            assertEquals(before.bill, final.bill)
            assertEquals(before.status, final.status)
        }

    @Test
    fun `queue pagination returns newest first`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-queue")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 5)
            seedMenu(jdbcUrl, venueId)
            val olderOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 41)
            val olderBatchId = seedBatch(jdbcUrl, olderOrderId, "NEW", Instant.now().minusSeconds(300))
            val newerOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 42)
            val newerBatchId = seedBatch(jdbcUrl, newerOrderId, "NEW", Instant.now().minusSeconds(10))
            seedBatchItem(jdbcUrl, olderBatchId)
            seedBatchItem(jdbcUrl, newerBatchId)
            val token = issueToken(config)

            val firstPage =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=new&limit=1") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, firstPage.status)
            val payload = json.decodeFromString(OrdersQueueResponse.serializer(), firstPage.bodyAsText())
            assertEquals(1, payload.items.size)
            assertEquals(newerOrderId, payload.items.first().orderId)
            assertEquals(newerBatchId, payload.items.first().batchId)
            assertEquals(42, payload.items.first().displayNumber)
            val cursor = payload.nextCursor
            assertNotNull(cursor)

            val secondPage =
                client.get(
                    "/api/venue/orders/queue?venueId=$venueId&status=new&limit=1&cursor=$cursor",
                ) {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, secondPage.status)
            val payload2 = json.decodeFromString(OrdersQueueResponse.serializer(), secondPage.bodyAsText())
            assertEquals(1, payload2.items.size)
            assertEquals(olderOrderId, payload2.items.first().orderId)
            assertEquals(olderBatchId, payload2.items.first().batchId)
        }

    @Test
    fun `queue lists active orders from different sessions at same table`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-queue-same-table-sessions")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 12)
            seedMenu(jdbcUrl, venueId)
            val firstOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val secondOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val firstBatchId = seedBatch(jdbcUrl, firstOrderId, "NEW", Instant.now().minusSeconds(60))
            val secondBatchId = seedBatch(jdbcUrl, secondOrderId, "NEW", Instant.now())
            seedBatchItem(jdbcUrl, firstBatchId)
            seedBatchItem(jdbcUrl, secondBatchId)
            val token = issueToken(config)

            val response =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=new&limit=10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(OrdersQueueResponse.serializer(), response.bodyAsText())
            val batchIds = payload.items.map { it.batchId }.toSet()
            assertEquals(setOf(firstBatchId, secondBatchId), batchIds)
        }

    @Test
    fun `order queue and detail expose pending shift extension summary`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-pending-shift-extension")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "STAFF")
            val tableId = seedTable(jdbcUrl, venueId, 33)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 330)
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now().minusSeconds(60))
            seedBatchItem(jdbcUrl, batchId)
            val requestId =
                seedPendingShiftExtensionRequest(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    tableId = tableId,
                    orderId = orderId,
                    durationMinutes = 60,
                    priceMinor = 300000,
                )
            val token = issueToken(config)

            val queueResponse =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=all&limit=10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, queueResponse.status)
            val queue = json.decodeFromString(OrdersQueueResponse.serializer(), queueResponse.bodyAsText())
            val queueExtension = assertNotNull(queue.items.single().pendingShiftExtension)
            assertEquals(requestId, queueExtension.requestId)
            assertEquals(orderId, queueExtension.orderId)
            assertEquals("33", queueExtension.tableLabel)
            assertEquals(60, queueExtension.durationMinutes)
            assertEquals(300000, queueExtension.priceMinor)
            assertEquals("RUB", queueExtension.currency)
            assertEquals("pending", queueExtension.status)

            val detailResponse =
                client.get("/api/venue/orders/$orderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, detailResponse.status)
            val detail = json.decodeFromString(OrderDetailResponse.serializer(), detailResponse.bodyAsText())
            val detailExtension = assertNotNull(detail.order.pendingShiftExtension)
            assertEquals(requestId, detailExtension.requestId)
            assertEquals(orderId, detailExtension.orderId)
            assertEquals("33", detailExtension.tableNumber)
            assertEquals(60, detailExtension.durationMinutes)
            assertEquals(300000, detailExtension.priceMinor)
        }

    @Test
    fun `queue all returns one card per order with multiple active batches`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-queue-all-one-card")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 18)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 77)
            val firstBatchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now().minusSeconds(60))
            val secondBatchId = seedBatch(jdbcUrl, orderId, "ACCEPTED", Instant.now())
            seedBatchItem(jdbcUrl, firstBatchId, qty = 2, discountPercent = 10)
            seedBatchItem(jdbcUrl, firstBatchId, isExcluded = true)
            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.prepareStatement(
                    """
                    INSERT INTO order_service_charges
                        (order_id, venue_id, table_session_id, source, label, unit_price_minor, total_minor)
                    SELECT id, venue_id, table_session_id, 'SHIFT_EXTENSION', 'Продление', 500, 500
                    FROM orders WHERE id = ?
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, orderId)
                    statement.executeUpdate()
                }
            }
            seedBatchItem(jdbcUrl, secondBatchId)
            val token = issueToken(config)

            val response =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=all&limit=10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(OrdersQueueResponse.serializer(), response.bodyAsText())
            assertEquals(1, payload.items.size)
            val item = payload.items.single()
            assertEquals(orderId, item.orderId)
            assertEquals(secondBatchId, item.batchId)
            assertEquals(77, item.displayNumber)
            assertEquals(2, item.activeBatchesCount)
            val detail =
                client.get("/api/venue/orders/$orderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val bill = json.decodeFromString(OrderDetailResponse.serializer(), detail.bodyAsText()).order.bill
            assertEquals(780L, item.orderTotalMinor)
            assertEquals(bill.finalPayableTotalMinor, item.orderTotalMinor)
            assertEquals(bill.currency, item.currency)
        }

    @Test
    fun `queue status filter returns one card per order with multiple matching batches`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-queue-status-one-card")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 19)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 78)
            val firstBatchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now().minusSeconds(60))
            val secondBatchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            seedBatchItem(jdbcUrl, firstBatchId)
            seedBatchItem(jdbcUrl, secondBatchId)
            val token = issueToken(config)

            val response =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=new&limit=10") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(OrdersQueueResponse.serializer(), response.bodyAsText())
            assertEquals(1, payload.items.size)
            val item = payload.items.single()
            assertEquals(orderId, item.orderId)
            assertEquals(secondBatchId, item.batchId)
            assertEquals(78, item.displayNumber)
            assertEquals(2, item.activeBatchesCount)
        }

    @Test
    fun `order detail returns batches and items`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-detail")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 3)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.get("/api/venue/orders/$orderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(OrderDetailResponse.serializer(), response.bodyAsText())
            assertEquals("new", payload.order.status)
            assertTrue(payload.order.batches.isNotEmpty())
            val firstBatch = payload.order.batches.first()
            assertEquals(batchId, firstBatch.batchId)
            assertTrue(firstBatch.items.isNotEmpty())
        }

    @Test
    fun `order detail returns full bill totals discounts and non payable items`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-detail-bill")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 9)
            val normalItemId = seedMenu(jdbcUrl, venueId, "Кальян обычный", 110_000)
            val loyaltyItemId = seedMenu(jdbcUrl, venueId, "Кальян бонусный", 50_000)
            val giftItemId = seedMenu(jdbcUrl, venueId, "Чай в подарок", 20_000)
            val excludedItemId = seedMenu(jdbcUrl, venueId, "Чай", 30_000)
            val canceledItemId = seedMenu(jdbcUrl, venueId, "Лимонад", 40_000)
            val rejectedItemId = seedMenu(jdbcUrl, venueId, "Закуска", 70_000)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 42)
            val personalTabId = seedTab(jdbcUrl, venueId, orderId, "PERSONAL", GUEST_USER_ID)
            val sharedTabId = seedTab(jdbcUrl, venueId, orderId, "SHARED", GUEST_USER_ID + 1)
            val activeBatchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now(), tabId = personalTabId)
            val normalBatchItemId =
                seedBatchItem(
                    jdbcUrl = jdbcUrl,
                    batchId = activeBatchId,
                    menuItemId = normalItemId,
                    discountPercent = 10,
                )
            val loyaltyBatchItemId =
                seedBatchItem(
                    jdbcUrl = jdbcUrl,
                    batchId = activeBatchId,
                    menuItemId = loyaltyItemId,
                )
            val giftBatchItemId =
                seedBatchItem(
                    jdbcUrl = jdbcUrl,
                    batchId = activeBatchId,
                    menuItemId = giftItemId,
                )
            seedBatchItem(
                jdbcUrl = jdbcUrl,
                batchId = activeBatchId,
                menuItemId = excludedItemId,
                isExcluded = true,
                excludedReasonText = "Не учитывать",
            )
            seedBatchItem(
                jdbcUrl = jdbcUrl,
                batchId = activeBatchId,
                menuItemId = canceledItemId,
                itemStatus = "CANCELED",
                canceledReasonText = "Нет в наличии",
            )
            val rejectedBatchId =
                seedBatch(jdbcUrl, orderId, "REJECTED", Instant.now().plusSeconds(1), tabId = sharedTabId)
            markBatchRejected(jdbcUrl, rejectedBatchId, "NO_STOCK", "Нет позиции")
            seedBatchItem(
                jdbcUrl = jdbcUrl,
                batchId = rejectedBatchId,
                menuItemId = rejectedItemId,
            )
            seedPromotionAdjustment(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                orderId = orderId,
                batchId = activeBatchId,
                batchItemId = normalBatchItemId,
                menuItemId = normalItemId,
                title = "Счастливые часы",
                ruleType = "HAPPY_HOURS_PERCENT",
                discountMinor = 11_000,
                discountPercent = 10,
                originalPriceMinor = 110_000,
            )
            seedPromotionAdjustment(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                orderId = orderId,
                batchId = activeBatchId,
                batchItemId = loyaltyBatchItemId,
                menuItemId = loyaltyItemId,
                title = "Лояльность: бесплатный кальян",
                ruleType = "LOYALTY_NTH_HOOKAH",
                discountMinor = 50_000,
                discountPercent = null,
                originalPriceMinor = 50_000,
            )
            seedPromotionAdjustment(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                orderId = orderId,
                batchId = activeBatchId,
                batchItemId = giftBatchItemId,
                menuItemId = giftItemId,
                title = "Подарок к кальяну",
                ruleType = "GIFT_WITH_ITEM",
                discountMinor = 20_000,
                discountPercent = null,
                originalPriceMinor = 20_000,
                rewardLabel = "Чай в подарок",
                triggerBatchItemId = normalBatchItemId,
            )
            val token = issueToken(config)

            val response =
                client.get("/api/venue/orders/$orderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(OrderDetailResponse.serializer(), response.bodyAsText())
            assertEquals(42, payload.order.displayNumber)
            val activeBatch = payload.order.batches.first { it.batchId == activeBatchId }
            assertEquals(personalTabId, activeBatch.tabId)
            assertEquals("PERSONAL", activeBatch.tabType)
            assertEquals("Личный счёт 1", activeBatch.tabDisplayLabel)
            val rejectedBatch = payload.order.batches.first { it.batchId == rejectedBatchId }
            assertEquals(sharedTabId, rejectedBatch.tabId)
            assertEquals("SHARED", rejectedBatch.tabType)
            assertEquals("Общий счёт 1", rejectedBatch.tabDisplayLabel)
            val bill = payload.order.bill
            assertEquals(180_000, bill.grossTotalMinor)
            assertEquals(11_000, bill.manualDiscountTotalMinor)
            assertEquals(31_000, bill.promoDiscountTotalMinor)
            assertEquals(50_000, bill.loyaltyDiscountTotalMinor)
            assertEquals(30_000, bill.excludedTotalMinor)
            assertEquals(40_000, bill.canceledTotalMinor)
            assertEquals(70_000, bill.rejectedTotalMinor)
            assertEquals(88_000, bill.finalPayableTotalMinor)
            assertEquals(
                setOf("Счастливые часы", "Чай в подарок"),
                bill.promoDiscounts.map { it.label }.toSet(),
            )
            assertEquals(listOf("Лояльность: бесплатный кальян"), bill.loyaltyDiscounts.map { it.label })
            assertEquals(setOf("excluded", "canceled", "rejected_batch"), bill.excludedItems.map { it.status }.toSet())
            val excludedByStatus = bill.excludedItems.associateBy { it.status }
            val excludedItem = assertNotNull(excludedByStatus["excluded"])
            assertEquals("Чай", excludedItem.name)
            assertEquals(30_000, excludedItem.lineGrossMinor)
            assertEquals("Не учитывать", excludedItem.reason)
            assertEquals("Личный счёт 1", excludedItem.tabDisplayLabel)
            val canceledItem = assertNotNull(excludedByStatus["canceled"])
            assertEquals("Лимонад", canceledItem.name)
            assertEquals(40_000, canceledItem.lineGrossMinor)
            assertEquals("Нет в наличии", canceledItem.reason)
            assertEquals("Личный счёт 1", canceledItem.tabDisplayLabel)
            val rejectedItem = assertNotNull(excludedByStatus["rejected_batch"])
            assertEquals("Закуска", rejectedItem.name)
            assertEquals(70_000, rejectedItem.lineGrossMinor)
            assertEquals("Нет позиции", rejectedItem.reason)
            assertEquals("Общий счёт 1", rejectedItem.tabDisplayLabel)
            val normalItem =
                activeBatch.items.first { it.itemId == normalItemId }
            assertEquals(110_000, normalItem.priceMinor)
            assertEquals("RUB", normalItem.currency)
            assertEquals(110_000, normalItem.lineGrossMinor)
            assertEquals(11_000, normalItem.manualDiscountMinor)
            assertEquals(11_000, normalItem.promoDiscountMinor)
            assertEquals(88_000, normalItem.linePayableMinor)
            assertEquals(10, normalItem.discountPercent)
            assertTrue(normalItem.hasActivePromotionReward)
            val loyaltyItem =
                activeBatch.items.first { it.itemId == loyaltyItemId }
            assertEquals(50_000, loyaltyItem.lineGrossMinor)
            assertEquals(0, loyaltyItem.manualDiscountMinor)
            assertEquals(50_000, loyaltyItem.promoDiscountMinor)
            assertEquals(0, loyaltyItem.linePayableMinor)
            val giftItem =
                activeBatch.items.first { it.itemId == giftItemId }
            assertEquals(20_000, giftItem.lineGrossMinor)
            assertEquals(20_000, giftItem.promoDiscountMinor)
            assertEquals(0, giftItem.linePayableMinor)
            assertTrue(giftItem.isPromotionReward)
            assertFalse(giftItem.hasActivePromotionReward)
        }

    @Test
    fun `manager can edit bill item discount exclusion and restore`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-bill-edit-manager")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 14)
            val itemId = seedMenu(jdbcUrl, venueId, "Кальян", 10_000)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            val batchItemId = seedBatchItem(jdbcUrl, batchId, itemId)
            val token = issueToken(config)

            val discountResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/discount?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"discountPercent":25}""")
                }

            assertEquals(HttpStatusCode.OK, discountResponse.status)
            val discounted =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    discountResponse.bodyAsText(),
                )
            val discountedItem = discounted.order.batches.single().items.single()
            assertEquals(25, discountedItem.discountPercent)
            assertEquals(2_500, discountedItem.manualDiscountMinor)
            assertEquals(7_500, discounted.order.bill.finalPayableTotalMinor)

            val excludeResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/exclude?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"Гость попросил убрать"}""")
                }

            assertEquals(HttpStatusCode.OK, excludeResponse.status)
            val excluded =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    excludeResponse.bodyAsText(),
                )
            assertEquals(0, excluded.order.bill.finalPayableTotalMinor)
            assertEquals(10_000, excluded.order.bill.excludedTotalMinor)
            val queue =
                client.get("/api/venue/orders/queue?venueId=$venueId&status=all") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val row = json.decodeFromString(OrdersQueueResponse.serializer(), queue.bodyAsText()).items.single()
            assertEquals(0L, row.orderTotalMinor)
            assertEquals(excluded.order.bill.currency, row.currency)
            val excludedItem = excluded.order.batches.single().items.single()
            assertTrue(excludedItem.isExcluded)
            assertEquals("Гость попросил убрать", excludedItem.excludedReasonText)

            val restoreResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/restore?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, restoreResponse.status)
            val restored =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    restoreResponse.bodyAsText(),
                )
            assertEquals(0, restored.order.bill.excludedTotalMinor)
            assertEquals(7_500, restored.order.bill.finalPayableTotalMinor)
            assertEquals(false, restored.order.batches.single().items.single().isExcluded)

            val removeDiscountResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/discount?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"discountPercent":0}""")
                }

            assertEquals(HttpStatusCode.OK, removeDiscountResponse.status)
            val withoutDiscount =
                json.decodeFromString(OrderBillItemAdjustmentResponse.serializer(), removeDiscountResponse.bodyAsText())
            assertEquals(10_000, withoutDiscount.order.bill.finalPayableTotalMinor)
            assertEquals(0, withoutDiscount.order.bill.manualDiscountTotalMinor)
            assertEquals(null, withoutDiscount.order.batches.single().items.single().discountPercent)
        }

    @Test
    fun `mini app full bill matches staff bill snapshot for discounts exclusions and restore`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-bill-channel-parity")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 15)
            val hookahItemId = seedMenu(jdbcUrl, venueId, "Авторский кальян", 120_000)
            val teaItemId = seedMenu(jdbcUrl, venueId, "Чайник", 40_000)
            val dessertItemId = seedMenu(jdbcUrl, venueId, "Десерт", 30_000)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 77)
            val batchId = seedBatch(jdbcUrl, orderId, "DELIVERED", Instant.parse("2026-06-04T12:00:00Z"))
            seedBatchItem(
                jdbcUrl = jdbcUrl,
                batchId = batchId,
                menuItemId = hookahItemId,
                discountPercent = 10,
            )
            val teaBatchItemId =
                seedBatchItem(
                    jdbcUrl = jdbcUrl,
                    batchId = batchId,
                    menuItemId = teaItemId,
                    qty = 2,
                )
            val dessertBatchItemId =
                seedBatchItem(
                    jdbcUrl = jdbcUrl,
                    batchId = batchId,
                    menuItemId = dessertItemId,
                )
            seedPromotionAdjustment(
                jdbcUrl = jdbcUrl,
                venueId = venueId,
                orderId = orderId,
                batchId = batchId,
                batchItemId = teaBatchItemId,
                menuItemId = teaItemId,
                title = "Чайная пара",
                ruleType = "HAPPY_HOURS_PERCENT",
                discountMinor = 20_000,
                discountPercent = 25,
                originalPriceMinor = 80_000,
            )
            val token = issueToken(config)

            val excludeResponse =
                client.post("/api/venue/orders/$orderId/items/$dessertBatchItemId/exclude?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"Гость отказался"}""")
                }

            assertEquals(HttpStatusCode.OK, excludeResponse.status)
            val excludedPayload =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    excludeResponse.bodyAsText(),
                )
            val excludedSnapshot = loadStaffBillSnapshot(jdbcUrl, venueId, orderId)
            assertMiniAppBillMatchesStaffSnapshot(excludedPayload.order, excludedSnapshot)
            assertEquals(200_000, excludedPayload.order.bill.grossTotalMinor)
            assertEquals(12_000, excludedPayload.order.bill.manualDiscountTotalMinor)
            assertEquals(20_000, excludedPayload.order.bill.promoDiscountTotalMinor)
            assertEquals(30_000, excludedPayload.order.bill.excludedTotalMinor)
            assertEquals(168_000, excludedPayload.order.bill.finalPayableTotalMinor)

            val restoreResponse =
                client.post("/api/venue/orders/$orderId/items/$dessertBatchItemId/restore?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, restoreResponse.status)
            val restoredPayload =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    restoreResponse.bodyAsText(),
                )
            val restoredSnapshot = loadStaffBillSnapshot(jdbcUrl, venueId, orderId)
            assertMiniAppBillMatchesStaffSnapshot(restoredPayload.order, restoredSnapshot)
            assertEquals(230_000, restoredPayload.order.bill.grossTotalMinor)
            assertEquals(0, restoredPayload.order.bill.excludedTotalMinor)
            assertEquals(198_000, restoredPayload.order.bill.finalPayableTotalMinor)
            assertTrue(restoredSnapshot.activeItems.any { item -> item.name == "Десерт" })
        }

    @Test
    fun `bill item adjustments do not leak to another order with same menu item`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-bill-edit-scoped")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 21)
            val itemId = seedMenu(jdbcUrl, venueId, "Кальян", 10_000)
            val firstOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 101)
            val firstBatchId = seedBatch(jdbcUrl, firstOrderId, "NEW", Instant.now().minusSeconds(60))
            val firstBatchItemId = seedBatchItem(jdbcUrl, firstBatchId, itemId)
            val secondOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 102)
            val secondBatchId = seedBatch(jdbcUrl, secondOrderId, "NEW", Instant.now())
            val secondBatchItemId = seedBatchItem(jdbcUrl, secondBatchId, itemId)
            val token = issueToken(config)

            val discountResponse =
                client.post("/api/venue/orders/$firstOrderId/items/$firstBatchItemId/discount?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"discountPercent":50}""")
                }
            assertEquals(HttpStatusCode.OK, discountResponse.status)

            val excludeResponse =
                client.post("/api/venue/orders/$firstOrderId/items/$firstBatchItemId/exclude?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"Тестовое исключение"}""")
                }
            assertEquals(HttpStatusCode.OK, excludeResponse.status)

            val secondDetailResponse =
                client.get("/api/venue/orders/$secondOrderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, secondDetailResponse.status)
            val secondDetail =
                json.decodeFromString(OrderDetailResponse.serializer(), secondDetailResponse.bodyAsText())
            assertEquals(10_000, secondDetail.order.bill.grossTotalMinor)
            assertEquals(0, secondDetail.order.bill.manualDiscountTotalMinor)
            assertEquals(0, secondDetail.order.bill.excludedTotalMinor)
            assertEquals(10_000, secondDetail.order.bill.finalPayableTotalMinor)
            val secondItem = secondDetail.order.batches.single().items.single { it.batchItemId == secondBatchItemId }
            assertEquals(false, secondItem.isExcluded)
            assertEquals(null, secondItem.excludedReasonText)
            assertEquals(null, secondItem.discountPercent)
            assertEquals(0, secondItem.manualDiscountMinor)
        }

    @Test
    fun `closing one order does not close another active order`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-close-scoped")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "STAFF")
            val tableId = seedTable(jdbcUrl, venueId, 22)
            seedMenu(jdbcUrl, venueId)
            val firstOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 201)
            val firstBatchId = seedBatch(jdbcUrl, firstOrderId, "DELIVERED", Instant.now().minusSeconds(60))
            seedBatchItem(jdbcUrl, firstBatchId)
            val secondOrderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 202)
            val secondBatchId = seedBatch(jdbcUrl, secondOrderId, "DELIVERED", Instant.now())
            seedBatchItem(jdbcUrl, secondBatchId)
            val token = issueToken(config)

            val closeResponse =
                client.post("/api/venue/orders/$firstOrderId/close?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.OK, closeResponse.status)

            val firstDetailResponse =
                client.get("/api/venue/orders/$firstOrderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            val secondDetailResponse =
                client.get("/api/venue/orders/$secondOrderId?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, firstDetailResponse.status)
            assertEquals(HttpStatusCode.OK, secondDetailResponse.status)
            val firstDetail =
                json.decodeFromString(OrderDetailResponse.serializer(), firstDetailResponse.bodyAsText())
            val secondDetail =
                json.decodeFromString(OrderDetailResponse.serializer(), secondDetailResponse.bodyAsText())
            assertEquals("closed", firstDetail.order.status)
            assertEquals("delivered", secondDetail.order.status)
        }

    @Test
    fun `owner can edit bill item`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-bill-edit-owner")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "OWNER")
            val tableId = seedTable(jdbcUrl, venueId, 15)
            val itemId = seedMenu(jdbcUrl, venueId, "Чай", 5_000)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            val batchItemId = seedBatchItem(jdbcUrl, batchId, itemId)
            val token = issueToken(config)

            val discountResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/discount?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"discountPercent":10}""")
                }

            assertEquals(HttpStatusCode.OK, discountResponse.status)
            val discounted =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    discountResponse.bodyAsText(),
                )
            assertEquals(4_500, discounted.order.bill.finalPayableTotalMinor)

            val excludeResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/exclude?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"Комплимент"}""")
                }

            assertEquals(HttpStatusCode.OK, excludeResponse.status)
            val excluded =
                json.decodeFromString(
                    OrderBillItemAdjustmentResponse.serializer(),
                    excludeResponse.bodyAsText(),
                )
            assertEquals(0, excluded.order.bill.finalPayableTotalMinor)
            assertEquals(5_000, excluded.order.bill.excludedTotalMinor)
        }

    @Test
    fun `bill item adjustments notify staff chat with current snapshots`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-bill-edit-staff-chat")
            val config = buildConfig(jdbcUrl)
            val staffBillUpdateNotifier = RecordingStaffBillUpdateNotifier()

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(staffBillUpdateNotifier = staffBillUpdateNotifier),
                )
            }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "OWNER")
            val tableId = seedTable(jdbcUrl, venueId, 15)
            val itemId = seedMenu(jdbcUrl, venueId, "Чай", 5_000)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE", displayNumber = 310)
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            val batchItemId = seedBatchItem(jdbcUrl, batchId, itemId)
            val token = issueToken(config)

            val discountResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/discount?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"discountPercent":10}""")
                }
            val excludeResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/exclude?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"Комплимент"}""")
                }
            val restoreResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/restore?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, discountResponse.status)
            assertEquals(HttpStatusCode.OK, excludeResponse.status)
            assertEquals(HttpStatusCode.OK, restoreResponse.status)
            val discountEvent =
                staffBillUpdateNotifier.events.single { event ->
                    event.change == StaffBillUpdateChange.MANUAL_DISCOUNT
                }
            val excludeEvent =
                staffBillUpdateNotifier.events.single { event ->
                    event.change == StaffBillUpdateChange.ITEM_EXCLUDED
                }
            val restoreEvent =
                staffBillUpdateNotifier.events.single { event ->
                    event.change == StaffBillUpdateChange.ITEM_RESTORED
                }
            assertEquals(
                listOf(
                    StaffBillUpdateChange.MANUAL_DISCOUNT,
                    StaffBillUpdateChange.ITEM_EXCLUDED,
                    StaffBillUpdateChange.ITEM_RESTORED,
                ),
                staffBillUpdateNotifier.events.map { event -> event.change },
            )
            assertEquals(310, discountEvent.displayNumber)
            assertEquals(4_500, discountEvent.bill.finalPayableTotalMinor)
            assertEquals(0, excludeEvent.bill.finalPayableTotalMinor)
            assertEquals(5_000, excludeEvent.bill.excludedTotalMinor)
            assertEquals(4_500, restoreEvent.bill.finalPayableTotalMinor)
            assertEquals(0, restoreEvent.bill.excludedTotalMinor)
        }

    @Test
    fun `staff cannot edit bill items`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-bill-edit-staff")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "STAFF")
            val tableId = seedTable(jdbcUrl, venueId, 16)
            val itemId = seedMenu(jdbcUrl, venueId, "Кальян", 10_000)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            val batchItemId = seedBatchItem(jdbcUrl, batchId, itemId)
            val token = issueToken(config)

            val discountResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/discount?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"discountPercent":10}""")
                }
            assertEquals(HttpStatusCode.Forbidden, discountResponse.status)
            assertApiErrorEnvelope(discountResponse, ApiErrorCodes.FORBIDDEN)

            val excludeResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/exclude?venueId=$venueId") {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $token")
                        append(HttpHeaders.ContentType, ContentType.Application.Json.toString())
                    }
                    setBody("""{"reasonText":"test"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, excludeResponse.status)
            assertApiErrorEnvelope(excludeResponse, ApiErrorCodes.FORBIDDEN)

            val restoreResponse =
                client.post("/api/venue/orders/$orderId/items/$batchItemId/restore?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }
            assertEquals(HttpStatusCode.Forbidden, restoreResponse.status)
            assertApiErrorEnvelope(restoreResponse, ApiErrorCodes.FORBIDDEN)
        }

    @Test
    fun `order audit returns empty list when no entries`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("orders-audit-empty")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }

            client.get("/health")

            val venueId = seedVenueWithRole(jdbcUrl, TELEGRAM_USER_ID, "MANAGER")
            val tableId = seedTable(jdbcUrl, venueId, 6)
            seedMenu(jdbcUrl, venueId)
            val orderId = seedOrder(jdbcUrl, venueId, tableId, "ACTIVE")
            val batchId = seedBatch(jdbcUrl, orderId, "NEW", Instant.now())
            seedBatchItem(jdbcUrl, batchId)
            val token = issueToken(config)

            val response =
                client.get("/api/venue/orders/$orderId/audit?venueId=$venueId") {
                    headers { append(HttpHeaders.Authorization, "Bearer $token") }
                }

            assertEquals(HttpStatusCode.OK, response.status)
            val payload = json.decodeFromString(OrderAuditResponse.serializer(), response.bodyAsText())
            assertTrue(payload.items.isEmpty())
        }

    private fun countAnalyticsEvents(
        jdbcUrl: String,
        eventType: String,
        venueId: Long,
    ): Int {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "SELECT COUNT(*) FROM analytics_events WHERE event_type = ? AND venue_id = ?",
            ).use { statement ->
                statement.setString(1, eventType)
                statement.setLong(2, venueId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        return rs.getInt(1)
                    }
                }
            }
        }
        return 0
    }

    private fun buildJdbcUrl(prefix: String): String {
        val dbName = "$prefix-${UUID.randomUUID()}"
        return "jdbc:h2:mem:$dbName;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
    }

    private fun buildConfig(jdbcUrl: String): MapApplicationConfig {
        return MapApplicationConfig(
            "app.env" to appEnv,
            "api.session.jwtSecret" to "test-secret",
            "db.jdbcUrl" to jdbcUrl,
            "db.user" to "sa",
            "db.password" to "",
        )
    }

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long = TELEGRAM_USER_ID,
    ): String {
        val service = SessionTokenService(SessionTokenConfig.from(config, appEnv))
        return service.issueToken(userId).token
    }

    private fun seedVenueWithRole(
        jdbcUrl: String,
        userId: Long,
        role: String,
    ): Long {
        seedUser(jdbcUrl, userId)
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val venueId =
                connection.prepareStatement(
                    """
                    INSERT INTO venues (name, city, address, status)
                    VALUES ('Venue', 'City', 'Address', ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setString(1, VenueStatus.PUBLISHED.dbValue)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert venue")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO venue_members (venue_id, user_id, role)
                VALUES (?, ?, ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, userId)
                statement.setString(3, role)
                statement.executeUpdate()
            }
            return venueId
        }
    }

    private fun seedUser(
        jdbcUrl: String,
        userId: Long,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                MERGE INTO users (telegram_user_id, username, first_name, last_name, telegram_subject)
                KEY (telegram_user_id)
                VALUES (?, 'user', 'Test', 'User', ?)
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, userId)
                statement.setLong(2, userId)
                statement.executeUpdate()
            }
        }
    }

    private fun seedTable(
        jdbcUrl: String,
        venueId: Long,
        tableNumber: Int,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            return connection.prepareStatement(
                """
                INSERT INTO venue_tables (venue_id, table_number, is_active)
                VALUES (?, ?, true)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setInt(2, tableNumber)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert table")
                }
            }
        }
    }

    private fun seedMenu(
        jdbcUrl: String,
        venueId: Long,
        itemName: String = "Item",
        priceMinor: Long = 100,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val categoryId =
                connection.prepareStatement(
                    """
                    INSERT INTO menu_categories (venue_id, name, sort_order)
                    VALUES (?, 'Category', 0)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert category")
                    }
                }
            return connection.prepareStatement(
                """
                INSERT INTO menu_items (venue_id, category_id, name, price_minor, currency, is_available)
                VALUES (?, ?, ?, ?, 'RUB', true)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, categoryId)
                statement.setString(3, itemName)
                statement.setLong(4, priceMinor)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert menu item")
                }
            }
        }
    }

    private fun seedOrder(
        jdbcUrl: String,
        venueId: Long,
        tableId: Long,
        status: String,
        displayNumber: Int = 1,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val now = Instant.now()
            val tableSessionId =
                connection.prepareStatement(
                    """
                    INSERT INTO table_sessions (
                        venue_id, table_id, started_at, last_activity_at, expires_at, ended_at, status
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, tableId)
                    statement.setTimestamp(3, Timestamp.from(now))
                    statement.setTimestamp(4, Timestamp.from(now))
                    statement.setTimestamp(5, Timestamp.from(now.plusSeconds(7200)))
                    if (status == "ACTIVE") {
                        statement.setNull(6, java.sql.Types.TIMESTAMP)
                        statement.setString(7, "ACTIVE")
                    } else {
                        statement.setTimestamp(6, Timestamp.from(now))
                        statement.setString(7, "ENDED")
                    }
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert table session")
                    }
                }
            return connection.prepareStatement(
                """
                INSERT INTO orders (venue_id, table_id, table_session_id, status, display_number, display_date)
                VALUES (?, ?, ?, ?, ?, CURRENT_DATE)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, tableId)
                statement.setLong(3, tableSessionId)
                statement.setString(4, status)
                statement.setInt(5, displayNumber)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert order")
                }
            }
        }
    }

    private fun seedPendingShiftExtensionRequest(
        jdbcUrl: String,
        venueId: Long,
        tableId: Long,
        orderId: Long,
        durationMinutes: Int,
        priceMinor: Long,
    ): Long {
        seedUser(jdbcUrl, GUEST_USER_ID)
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val tableSessionId =
                connection.prepareStatement(
                    "SELECT table_session_id FROM orders WHERE id = ? AND venue_id = ?",
                ).use { statement ->
                    statement.setLong(1, orderId)
                    statement.setLong(2, venueId)
                    statement.executeQuery().use { rs ->
                        if (rs.next()) rs.getLong("table_session_id") else error("Missing order session")
                    }
                }
            val tabId =
                connection.prepareStatement(
                    """
                    INSERT INTO tab (venue_id, table_session_id, type, owner_user_id, status)
                    VALUES (?, ?, 'PERSONAL', ?, 'ACTIVE')
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, tableSessionId)
                    statement.setLong(3, GUEST_USER_ID)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert tab")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO tab_member (tab_id, user_id, role)
                VALUES (?, ?, 'OWNER')
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, tabId)
                statement.setLong(2, GUEST_USER_ID)
                statement.executeUpdate()
            }
            val now = Instant.now()
            return connection.prepareStatement(
                """
                INSERT INTO shift_extension_requests (
                    venue_id,
                    table_session_id,
                    table_id,
                    tab_id,
                    order_id,
                    requested_by_user_id,
                    status,
                    duration_minutes,
                    price_minor,
                    currency,
                    current_orderable_until,
                    requested_until,
                    created_at,
                    updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 'RUB', ?, ?, ?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, tableSessionId)
                statement.setLong(3, tableId)
                statement.setLong(4, tabId)
                statement.setLong(5, orderId)
                statement.setLong(6, GUEST_USER_ID)
                statement.setInt(7, durationMinutes)
                statement.setLong(8, priceMinor)
                statement.setTimestamp(9, Timestamp.from(now.plusSeconds(3600)))
                statement.setTimestamp(
                    10,
                    Timestamp.from(now.plusSeconds(durationMinutes.toLong() * 60L + 3600L)),
                )
                statement.setTimestamp(11, Timestamp.from(now))
                statement.setTimestamp(12, Timestamp.from(now))
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert shift extension request")
                }
            }
        }
    }

    private fun seedBatch(
        jdbcUrl: String,
        orderId: Long,
        status: String,
        createdAt: Instant,
        authorUserId: Long? = null,
        tabId: Long? = null,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            return connection.prepareStatement(
                """
                INSERT INTO order_batches (
                    order_id, tab_id, created_at, updated_at, author_user_id, source, status, guest_comment
                ) VALUES (?, ?, ?, ?, ?, 'MINIAPP', ?, NULL)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                val ts = Timestamp.from(createdAt)
                statement.setLong(1, orderId)
                if (tabId == null) {
                    statement.setNull(2, java.sql.Types.BIGINT)
                } else {
                    statement.setLong(2, tabId)
                }
                statement.setTimestamp(3, ts)
                statement.setTimestamp(4, ts)
                if (authorUserId == null) {
                    statement.setNull(5, java.sql.Types.BIGINT)
                } else {
                    statement.setLong(5, authorUserId)
                }
                statement.setString(6, status)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert batch")
                }
            }
        }
    }

    private fun seedTab(
        jdbcUrl: String,
        venueId: Long,
        orderId: Long,
        type: String,
        ownerUserId: Long,
    ): Long {
        seedUser(jdbcUrl, ownerUserId)
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val tableSessionId =
                connection.prepareStatement(
                    "SELECT table_session_id FROM orders WHERE id = ? AND venue_id = ?",
                ).use { statement ->
                    statement.setLong(1, orderId)
                    statement.setLong(2, venueId)
                    statement.executeQuery().use { rs ->
                        if (rs.next()) rs.getLong("table_session_id") else error("Missing order session")
                    }
                }
            val tabId =
                connection.prepareStatement(
                    """
                    INSERT INTO tab (venue_id, table_session_id, type, owner_user_id, status)
                    VALUES (?, ?, ?, ?, 'ACTIVE')
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setLong(2, tableSessionId)
                    statement.setString(3, type)
                    statement.setLong(4, ownerUserId)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert tab")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO tab_member (tab_id, user_id, role)
                VALUES (?, ?, 'OWNER')
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, tabId)
                statement.setLong(2, ownerUserId)
                statement.executeUpdate()
            }
            return tabId
        }
    }

    private fun outboxPayloads(
        jdbcUrl: String,
        chatId: Long,
    ): List<String> {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            return connection.prepareStatement(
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
    }

    private fun seedBatchItem(
        jdbcUrl: String,
        batchId: Long,
        menuItemId: Long? = null,
        qty: Int = 1,
        isExcluded: Boolean = false,
        excludedReasonText: String? = null,
        discountPercent: Int? = null,
        itemStatus: String = "ACTIVE",
        canceledReasonText: String? = null,
    ): Long {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val resolvedMenuItemId =
                menuItemId
                    ?: connection.prepareStatement(
                        "SELECT id FROM menu_items LIMIT 1",
                    ).use { statement ->
                        statement.executeQuery().use { rs ->
                            if (rs.next()) rs.getLong(1) else error("Missing menu item")
                        }
                    }
            return connection.prepareStatement(
                """
                INSERT INTO order_batch_items (
                    order_batch_id, menu_item_id, qty, is_excluded, excluded_reason_text,
                    discount_percent, item_status, canceled_reason_text
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, batchId)
                statement.setLong(2, resolvedMenuItemId)
                statement.setInt(3, qty)
                statement.setBoolean(4, isExcluded)
                statement.setString(5, excludedReasonText)
                if (discountPercent == null) {
                    statement.setNull(6, java.sql.Types.INTEGER)
                } else {
                    statement.setInt(6, discountPercent)
                }
                statement.setString(7, itemStatus)
                statement.setString(8, canceledReasonText)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert batch item")
                }
            }
        }
    }

    private fun markBatchRejected(
        jdbcUrl: String,
        batchId: Long,
        reasonCode: String,
        reasonText: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE order_batches
                SET rejected_reason_code = ?, rejected_reason_text = ?
                WHERE id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, reasonCode)
                statement.setString(2, reasonText)
                statement.setLong(3, batchId)
                statement.executeUpdate()
            }
        }
    }

    private fun seedPromotionAdjustment(
        jdbcUrl: String,
        venueId: Long,
        orderId: Long,
        batchId: Long,
        batchItemId: Long,
        menuItemId: Long,
        title: String,
        ruleType: String,
        discountMinor: Long,
        discountPercent: Int?,
        originalPriceMinor: Long,
        rewardLabel: String? = null,
        triggerBatchItemId: Long? = null,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val promotionId =
                connection.prepareStatement(
                    """
                    INSERT INTO venue_promotions (
                        venue_id, title, description, status, created_by_user_id, template_type
                    )
                    VALUES (?, ?, ?, 'ACTIVE', ?, ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, venueId)
                    statement.setString(2, title)
                    statement.setString(3, title)
                    statement.setLong(4, TELEGRAM_USER_ID)
                    statement.setString(5, ruleType)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion")
                    }
                }
            val ruleId =
                connection.prepareStatement(
                    """
                    INSERT INTO promotion_rules (
                        promotion_id, venue_id, rule_type, target_type, target_value,
                        discount_percent, status, created_by_user_id
                    )
                    VALUES (?, ?, ?, 'CATEGORY_TYPE', 'HOOKAH', ?, 'ACTIVE', ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, promotionId)
                    statement.setLong(2, venueId)
                    statement.setString(3, ruleType)
                    if (discountPercent == null) {
                        statement.setNull(4, java.sql.Types.INTEGER)
                    } else {
                        statement.setInt(4, discountPercent)
                    }
                    statement.setLong(5, TELEGRAM_USER_ID)
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert rule")
                    }
                }
            val applicationId =
                connection.prepareStatement(
                    """
                    INSERT INTO order_promotion_applications (
                        order_id, batch_id, venue_id, user_id, promotion_id, rule_id,
                        title_snapshot, rule_type, target_type, target_value,
                        discount_percent, discount_total_minor, currency, dedupe_key
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CATEGORY_TYPE', 'HOOKAH', ?, ?, 'RUB', ?)
                    """.trimIndent(),
                    Statement.RETURN_GENERATED_KEYS,
                ).use { statement ->
                    statement.setLong(1, orderId)
                    statement.setLong(2, batchId)
                    statement.setLong(3, venueId)
                    statement.setLong(4, TELEGRAM_USER_ID)
                    statement.setLong(5, promotionId)
                    statement.setLong(6, ruleId)
                    statement.setString(7, title)
                    statement.setString(8, ruleType)
                    if (discountPercent == null) {
                        statement.setNull(9, java.sql.Types.INTEGER)
                    } else {
                        statement.setInt(9, discountPercent)
                    }
                    statement.setLong(10, discountMinor)
                    statement.setString(11, "test:$batchItemId:$ruleType")
                    statement.executeUpdate()
                    statement.generatedKeys.use { rs ->
                        if (rs.next()) rs.getLong(1) else error("Failed to insert promotion application")
                    }
                }
            connection.prepareStatement(
                """
                INSERT INTO order_batch_item_promotion_adjustments (
                    application_id, order_batch_item_id, menu_item_id, discount_minor,
                    discount_percent, original_price_minor, quantity, currency
                )
                VALUES (?, ?, ?, ?, ?, ?, 1, 'RUB')
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, applicationId)
                statement.setLong(2, batchItemId)
                statement.setLong(3, menuItemId)
                statement.setLong(4, discountMinor)
                statement.setInt(5, discountPercent ?: 100)
                statement.setLong(6, originalPriceMinor)
                statement.executeUpdate()
            }
            if (rewardLabel != null) {
                connection.prepareStatement(
                    """
                    INSERT INTO order_promotion_reward_items (
                        application_id,
                        trigger_order_batch_item_id,
                        reward_order_batch_item_id,
                        reward_menu_item_id,
                        reward_qty,
                        label_snapshot
                    )
                    VALUES (?, ?, ?, ?, 1, ?)
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, applicationId)
                    if (triggerBatchItemId == null) {
                        statement.setNull(2, java.sql.Types.BIGINT)
                    } else {
                        statement.setLong(2, triggerBatchItemId)
                    }
                    statement.setLong(3, batchItemId)
                    statement.setLong(4, menuItemId)
                    statement.setString(5, rewardLabel)
                    statement.executeUpdate()
                }
            }
        }
    }

    private fun loadStaffBillSnapshot(
        jdbcUrl: String,
        venueId: Long,
        orderId: Long,
    ): OrderBillSnapshot =
        runBlocking {
            VenueOrdersRepository(h2DataSource(jdbcUrl))
                .loadOrderDetail(venueId = venueId, orderId = orderId)
        }?.toOrderBillSnapshot()
            ?: error("Missing order detail for bill snapshot")

    private fun assertMiniAppBillMatchesStaffSnapshot(
        order: OrderDetailDto,
        snapshot: OrderBillSnapshot,
    ) {
        val bill = order.bill
        assertEquals(snapshot.grossTotalMinor, bill.grossTotalMinor)
        assertEquals(snapshot.manualDiscountTotalMinor, bill.manualDiscountTotalMinor)
        assertEquals(snapshot.promoDiscountTotalMinor, bill.promoDiscountTotalMinor)
        assertEquals(snapshot.loyaltyDiscountTotalMinor, bill.loyaltyDiscountTotalMinor)
        assertEquals(snapshot.excludedTotalMinor, bill.excludedTotalMinor)
        assertEquals(snapshot.canceledTotalMinor, bill.canceledTotalMinor)
        assertEquals(snapshot.rejectedTotalMinor, bill.rejectedTotalMinor)
        assertEquals(snapshot.finalPayableTotalMinor, bill.finalPayableTotalMinor)
        assertEquals(snapshot.currency, bill.currency)
        assertEquals(
            snapshot.promoDiscounts.map { discount -> discount.toAssertDto() },
            bill.promoDiscounts.map { discount -> discount.toAssertDto() },
        )
        assertEquals(
            snapshot.loyaltyDiscounts.map { discount -> discount.toAssertDto() },
            bill.loyaltyDiscounts.map { discount -> discount.toAssertDto() },
        )
        assertEquals(
            snapshot.excludedItems.map { item -> item.toAssertDto() },
            bill.excludedItems.map { item -> item.toAssertDto() },
        )
        assertEquals(
            snapshot.activeItems.map { item -> item.toAssertDto() },
            order.activeBillItems().map { item -> item.toAssertDto() },
        )
    }

    private fun h2DataSource(jdbcUrl: String): JdbcDataSource =
        JdbcDataSource().apply {
            setURL(jdbcUrl)
            user = "sa"
            password = ""
        }

    private fun OrderDetailDto.activeBillItems(): List<OrderBatchItemDto> =
        batches
            .flatMap { batch -> batch.items }
            .filter { item -> !item.isExcluded && item.itemStatus.equals("active", ignoreCase = true) }

    private fun OrderBillActiveItemSnapshot.toAssertDto(): BillActiveItemAssertDto =
        BillActiveItemAssertDto(
            batchItemId = batchItemId,
            itemId = itemId,
            name = name,
            qty = qty,
            lineGrossMinor = lineGrossMinor,
            manualDiscountMinor = manualDiscountMinor,
            promoDiscountMinor = promoDiscountMinor,
            linePayableMinor = linePayableMinor,
            currency = currency,
            discountPercent = discountPercent,
        )

    private fun OrderBatchItemDto.toAssertDto(): BillActiveItemAssertDto =
        BillActiveItemAssertDto(
            batchItemId = batchItemId,
            itemId = itemId,
            name = name,
            qty = qty,
            lineGrossMinor = lineGrossMinor,
            manualDiscountMinor = manualDiscountMinor,
            promoDiscountMinor = promoDiscountMinor,
            linePayableMinor = linePayableMinor,
            currency = currency,
            discountPercent = discountPercent,
        )

    private fun OrderBillDiscountSnapshot.toAssertDto(): BillDiscountAssertDto =
        BillDiscountAssertDto(
            label = label,
            discountMinor = discountMinor,
            currency = currency,
            ruleType = ruleType,
        )

    private fun OrderBillDiscountDto.toAssertDto(): BillDiscountAssertDto =
        BillDiscountAssertDto(
            label = label,
            discountMinor = discountMinor,
            currency = currency,
            ruleType = ruleType,
        )

    private fun OrderBillExcludedItemSnapshot.toAssertDto(): BillExcludedItemAssertDto =
        BillExcludedItemAssertDto(
            batchItemId = batchItemId,
            itemId = itemId,
            name = name,
            qty = qty,
            lineGrossMinor = lineGrossMinor,
            currency = currency,
            status = status,
            reason = reason,
        )

    private fun OrderBillExcludedItemDto.toAssertDto(): BillExcludedItemAssertDto =
        BillExcludedItemAssertDto(
            batchItemId = batchItemId,
            itemId = itemId,
            name = name,
            qty = qty,
            lineGrossMinor = lineGrossMinor,
            currency = currency,
            status = status,
            reason = reason,
        )

    private data class BillActiveItemAssertDto(
        val batchItemId: Long,
        val itemId: Long,
        val name: String,
        val qty: Int,
        val lineGrossMinor: Long,
        val manualDiscountMinor: Long,
        val promoDiscountMinor: Long,
        val linePayableMinor: Long,
        val currency: String?,
        val discountPercent: Int?,
    )

    private data class BillDiscountAssertDto(
        val label: String,
        val discountMinor: Long,
        val currency: String,
        val ruleType: String?,
    )

    private data class BillExcludedItemAssertDto(
        val batchItemId: Long,
        val itemId: Long,
        val name: String,
        val qty: Int,
        val lineGrossMinor: Long,
        val currency: String,
        val status: String,
        val reason: String?,
    )

    @Serializable
    private data class OrdersQueueResponse(
        val items: List<OrderQueueItemDto>,
        val nextCursor: String?,
    )

    @Serializable
    private data class OrderQueueItemDto(
        val orderId: Long = 0,
        val batchId: Long,
        val displayNumber: Int? = null,
        val activeBatchesCount: Int = 1,
        val orderTotalMinor: Long? = null,
        val currency: String? = null,
        val pendingShiftExtension: OrderPendingShiftExtensionDto? = null,
    )

    @Serializable
    private data class OrderDetailResponse(
        val order: OrderDetailDto,
    )

    @Serializable
    private data class OrderDetailDto(
        val displayNumber: Int? = null,
        val status: String,
        val bill: OrderBillDto,
        val batches: List<OrderBatchDto>,
        val pendingShiftExtension: OrderPendingShiftExtensionDto? = null,
    )

    @Serializable
    private data class OrderPendingShiftExtensionDto(
        val requestId: Long,
        val orderId: Long,
        val tableSessionId: Long,
        val tabId: Long,
        val tableId: Long,
        val tableNumber: String,
        val tableLabel: String,
        val durationMinutes: Int,
        val priceMinor: Long,
        val currency: String,
        val requestedAt: String,
        val status: String,
    )

    @Serializable
    private data class OrderBatchDto(
        val batchId: Long,
        val tabId: Long? = null,
        val tabType: String? = null,
        val tabDisplayLabel: String? = null,
        val promotionDiscounts: List<OrderBillDiscountDto> = emptyList(),
        val items: List<OrderBatchItemDto>,
    )

    @Serializable
    private data class OrderBatchItemDto(
        val batchItemId: Long = 0,
        val itemId: Long,
        val name: String = "",
        val qty: Int = 0,
        val priceMinor: Long? = null,
        val currency: String? = null,
        val lineGrossMinor: Long = 0,
        val manualDiscountMinor: Long = 0,
        val promoDiscountMinor: Long = 0,
        val isPromotionReward: Boolean = false,
        val hasActivePromotionReward: Boolean = false,
        val linePayableMinor: Long = 0,
        val isExcluded: Boolean = false,
        val excludedReasonText: String? = null,
        val discountPercent: Int? = null,
        val itemStatus: String = "active",
    )

    @Serializable
    private data class OrderBillDto(
        val grossTotalMinor: Long,
        val manualDiscountTotalMinor: Long,
        val promoDiscountTotalMinor: Long,
        val loyaltyDiscountTotalMinor: Long,
        val excludedTotalMinor: Long,
        val canceledTotalMinor: Long,
        val rejectedTotalMinor: Long,
        val finalPayableTotalMinor: Long,
        val currency: String = "RUB",
        val promoDiscounts: List<OrderBillDiscountDto> = emptyList(),
        val loyaltyDiscounts: List<OrderBillDiscountDto> = emptyList(),
        val excludedItems: List<OrderBillExcludedItemDto> = emptyList(),
    )

    @Serializable
    private data class OrderBillDiscountDto(
        val label: String,
        val discountMinor: Long = 0,
        val currency: String = "",
        val ruleType: String? = null,
    )

    @Serializable
    private data class OrderBillExcludedItemDto(
        val batchItemId: Long = 0,
        val itemId: Long = 0,
        val tabId: Long? = null,
        val tabType: String? = null,
        val tabDisplayLabel: String? = null,
        val status: String,
        val name: String,
        val qty: Int = 0,
        val lineGrossMinor: Long,
        val currency: String = "RUB",
        val reason: String? = null,
    )

    @Serializable
    private data class OrderAuditResponse(
        val items: List<OrderAuditEntryDto>,
    )

    @Serializable
    private data class OrderStatusResponse(
        val status: String,
    )

    @Serializable
    private data class OrderBillItemAdjustmentResponse(
        val order: OrderDetailDto,
    )

    @Serializable
    private data class OrderAuditEntryDto(
        val action: String,
        val fromStatus: String,
        val toStatus: String,
    )

    private class RecordingStaffBillUpdateNotifier : StaffBillUpdateNotifier {
        val events = mutableListOf<StaffBillUpdatedNotification>()

        override suspend fun notifyBillUpdatedNow(event: StaffBillUpdatedNotification): StaffChatNotificationResult {
            events += event
            return StaffChatNotificationResult.SENT_OR_QUEUED
        }
    }

    private companion object {
        const val TELEGRAM_USER_ID: Long = 909L
        const val GUEST_USER_ID: Long = 808L
    }
}
