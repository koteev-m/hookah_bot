package com.hookah.platform.backend.miniapp.venue.accounting

import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull

class AccountingSaleHistoryPostgresTest {
    @Test
    fun `sale history pages are private to the exact venue shift and sale and the current commercial role`() =
        testApplication {
            val database = PostgresTestEnv.createDatabase()
            val config = PostgresTestEnv.buildConfig(database).apply { put("billing.subscriptionJob.enabled", "false") }
            environment { this.config = config }
            application { module() }
            PostgresTestEnv.createDataSource(database).use { ds ->
                seedAccounting(ds)
                val repo = AccountingRepository(ds)
                var report = repo.execute(1, 103, manual(1).copy(shiftId = null))
                val saleId = report.sales.single().id
                repeat(20) { index ->
                    val action = if (index % 2 == 0) "DISPUTE" else "RESOLVE"
                    report =
                        repo.execute(
                            1,
                            103,
                            command(action, report.shiftId, report.sales.single()).copy(reason = "private text"),
                        )
                }
                val tokens = SessionTokenService(SessionTokenConfig.from(config, "test"))

                suspend fun history(
                    venueId: Int,
                    userId: Long?,
                    beforeId: String? = null,
                    selectedSale: String = saleId,
                    shiftId: Long = report.shiftId,
                ) = client.get("/api/venue/$venueId/accounting/$shiftId/sale-history") {
                    parameter("saleId", selectedSale)
                    if (beforeId != null) parameter("beforeId", beforeId)
                    if (userId != null) header(HttpHeaders.Authorization, "Bearer ${tokens.issueToken(userId).token}")
                }

                val response = history(1, 101)
                assertEquals(HttpStatusCode.OK, response.status)
                val raw = response.bodyAsText()
                assertFalse(raw.contains("private text"))
                val payload = Json.parseToJsonElement(raw).jsonObject
                assertEquals(
                    setOf("id", "action", "recordedAt", "before", "after"),
                    payload.getValue("events").jsonArray.first().jsonObject.keys,
                )
                val first = Json.decodeFromString<AccountingSaleHistory>(raw)
                assertEquals(20, first.events.size)
                assertEquals(first.events.last().id, first.nextBeforeId)
                assertEquals(listOf("RESOLVE", "DISPUTE"), first.events.take(2).map { it.action })
                val next =
                    Json.decodeFromString<AccountingSaleHistory>(
                        history(1, 102, first.nextBeforeId).bodyAsText(),
                    )
                assertEquals("CREATE", next.events.single().action)
                assertNull(next.nextBeforeId)
                assertNull(next.events.single().before)
                assertEquals(AccountingEventBalance(10000, 0), next.events.single().after)
                assertEquals(HttpStatusCode.Unauthorized, history(1, null).status)
                assertEquals(HttpStatusCode.Forbidden, history(1, 103).status)
                assertEquals(HttpStatusCode.Forbidden, history(1, 201).status)
                assertEquals(HttpStatusCode.NotFound, history(2, 201).status)
                val otherSale = history(1, 101, selectedSale = "order:99")
                assertEquals(HttpStatusCode.OK, otherSale.status)
                assertEquals(emptyList(), Json.decodeFromString<AccountingSaleHistory>(otherSale.bodyAsText()).events)
                ds.connection.use { c ->
                    c.createStatement().use {
                        it.executeUpdate(
                            "DELETE FROM venue_members WHERE venue_id=1 AND user_id=102",
                        )
                    }
                }
                assertEquals(HttpStatusCode.Forbidden, history(1, 102).status)
            }
        }
}
