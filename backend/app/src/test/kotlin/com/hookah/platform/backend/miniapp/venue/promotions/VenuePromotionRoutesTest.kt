package com.hookah.platform.backend.miniapp.venue.promotions

import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.miniapp.guest.api.VenueResponse
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.module
import com.hookah.platform.backend.telegram.db.VENUE_PROMOTION_CONFIGURATION_CHANGED_ACTION
import com.hookah.platform.backend.telegram.db.VenuePromotion
import com.hookah.platform.backend.telegram.db.VenuePromotionLifecycleMutation
import com.hookah.platform.backend.telegram.db.VenuePromotionLifecycleOutcome
import com.hookah.platform.backend.telegram.db.VenuePromotionLifecycleSource
import com.hookah.platform.backend.telegram.db.VenuePromotionRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionStatus
import com.hookah.platform.backend.telegram.db.VenuePromotionTemplateType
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
import io.ktor.http.contentType
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockkConstructor
import io.mockk.unmockkConstructor
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.sql.Connection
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

class VenuePromotionRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `owner manages informational promotion for own venue`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-owner")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val token = issueToken(config, OWNER_ID)
            val createResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        """
                        {
                          "title": " Счастливые часы ",
                          "description": " Информационное предложение ",
                          "terms": " До закрытия ",
                          "startsAt": "2030-05-10T18:00",
                          "endsAt": "2030-05-10T22:00",
                          "actorUserId": $FOREIGN_ID,
                          "source": "TELEGRAM_BOT"
                        }
                        """.trimIndent(),
                    )
                }

            assertEquals(HttpStatusCode.OK, createResponse.status)
            val created =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    createResponse.bodyAsText(),
                ).promotion
            assertEquals("Счастливые часы", created.title)
            assertEquals("Информационное предложение", created.description)
            assertEquals("До закрытия", created.terms)
            assertEquals("DRAFT", created.status)
            assertPromotionCreationAudit(
                row = loadPromotionCreationAudits(jdbcUrl).single(),
                actorUserId = OWNER_ID,
                venueId = venueId,
                promotionId = created.id,
                templateType = "TEXT_ONLY",
                source = "VENUE_MINI_APP",
            )

            val listResponse =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, listResponse.status)
            val list = json.decodeFromString(VenuePromotionListResponse.serializer(), listResponse.bodyAsText())
            assertEquals(venueId, list.venueId)
            assertTrue(list.timezone.isNotBlank())
            assertEquals(listOf(created.id), list.items.map { it.id })

            val updateResponse =
                client.put("/api/venue/$venueId/promotions/${created.id}") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        """
                        {
                          "title": "Вечерняя акция",
                          "description": "Обновлённое описание",
                          "terms": null,
                          "startsAt": "2030-05-10T19:00:00Z",
                          "endsAt": "2030-05-10T23:00:00Z"
                        }
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, updateResponse.status)
            val updated =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    updateResponse.bodyAsText(),
                ).promotion
            assertEquals("Вечерняя акция", updated.title)
            assertNull(updated.terms)

            val activateResponse =
                client.post("/api/venue/$venueId/promotions/${created.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        """
                        {
                          "status": "ACTIVE",
                          "actorUserId": $FOREIGN_ID,
                          "source": "TELEGRAM_BOT"
                        }
                        """.trimIndent(),
                    )
                }
            assertEquals(HttpStatusCode.OK, activateResponse.status)
            val activateBody = activateResponse.bodyAsText()
            assertEquals(setOf("promotion"), json.parseToJsonElement(activateBody).jsonObject.keys)
            assertEquals(
                "ACTIVE",
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    activateBody,
                ).promotion.status,
            )
            assertFalse(activateBody.contains("actorUserId"))
            assertFalse(activateBody.contains("VENUE_MINI_APP"))
            assertEquals(1, loadPromotionAudits(jdbcUrl).size)

            val repeatedActivateResponse =
                client.post("/api/venue/$venueId/promotions/${created.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.OK, repeatedActivateResponse.status)
            assertEquals(
                "ACTIVE",
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    repeatedActivateResponse.bodyAsText(),
                ).promotion.status,
            )
            assertEquals(1, loadPromotionAudits(jdbcUrl).size)

            val pauseResponse =
                client.post("/api/venue/$venueId/promotions/${created.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"PAUSED"}""")
                }
            assertEquals(HttpStatusCode.OK, pauseResponse.status)
            assertEquals(
                "PAUSED",
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    pauseResponse.bodyAsText(),
                ).promotion.status,
            )

            val archiveResponse =
                client.delete("/api/venue/$venueId/promotions/${created.id}") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, archiveResponse.status)
            assertEquals(
                "ARCHIVED",
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    archiveResponse.bodyAsText(),
                ).promotion.status,
            )

            val repeatedArchiveResponse =
                client.delete("/api/venue/$venueId/promotions/${created.id}") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, repeatedArchiveResponse.status)
            assertEquals(
                "ARCHIVED",
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    repeatedArchiveResponse.bodyAsText(),
                ).promotion.status,
            )

            val audits = loadPromotionAudits(jdbcUrl)
            assertEquals(
                listOf(
                    "VENUE_PROMOTION_STATUS_CHANGED",
                    "VENUE_PROMOTION_STATUS_CHANGED",
                    "VENUE_PROMOTION_ARCHIVED",
                ),
                audits.map { it.action },
            )
            assertPromotionAudit(
                row = audits[0],
                actorUserId = OWNER_ID,
                venueId = venueId,
                promotionId = created.id,
                templateType = "TEXT_ONLY",
                oldStatus = "DRAFT",
                newStatus = "ACTIVE",
                source = "VENUE_MINI_APP",
            )
            assertPromotionAudit(
                row = audits[1],
                actorUserId = OWNER_ID,
                venueId = venueId,
                promotionId = created.id,
                templateType = "TEXT_ONLY",
                oldStatus = "ACTIVE",
                newStatus = "PAUSED",
                source = "VENUE_MINI_APP",
            )
            assertPromotionAudit(
                row = audits[2],
                actorUserId = OWNER_ID,
                venueId = venueId,
                promotionId = created.id,
                templateType = "TEXT_ONLY",
                oldStatus = "PAUSED",
                newStatus = "ARCHIVED",
                source = "VENUE_MINI_APP",
            )
            assertTrue(audits.all { it.payload.getValue("rules").jsonArray.isEmpty() })

            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.prepareStatement(
                    "SELECT created_by_user_id, template_type FROM venue_promotions WHERE id = ?",
                ).use { statement ->
                    statement.setLong(1, created.id)
                    statement.executeQuery().use { rs ->
                        assertTrue(rs.next())
                        assertEquals(OWNER_ID, rs.getLong("created_by_user_id"))
                        assertEquals("TEXT_ONLY", rs.getString("template_type"))
                    }
                }
            }
        }

    @Test
    fun `stale status and archive return typed conflict without success audit`() {
        mockkConstructor(VenuePromotionRepository::class)
        try {
            testApplication {
                val jdbcUrl = buildJdbcUrl("venue-promotion-stale-routes")
                val config = buildConfig(jdbcUrl)
                environment { this.config = config }
                application { module() }
                val venueId = 1L
                val createdAt = Instant.parse("2026-08-06T09:00:00Z")
                val currentStatusPromotion =
                    VenuePromotion(
                        id = 9001L,
                        venueId = venueId,
                        venueName = "Venue $OWNER_ID",
                        title = "Статус изменён параллельно",
                        description = "Описание",
                        terms = null,
                        startsAt = Instant.parse("2030-05-10T18:00:00Z"),
                        endsAt = Instant.parse("2030-05-10T22:00:00Z"),
                        status = VenuePromotionStatus.DRAFT,
                        createdByUserId = OWNER_ID,
                        createdAt = createdAt,
                        updatedAt = createdAt,
                        templateType = VenuePromotionTemplateType.TEXT_ONLY,
                    )
                val currentArchivePromotion = currentStatusPromotion.copy(id = 9002L)

                coEvery {
                    anyConstructed<VenuePromotionRepository>()
                        .getPromotionForManagement(venueId, currentStatusPromotion.id)
                } returns currentStatusPromotion
                coEvery {
                    anyConstructed<VenuePromotionRepository>()
                        .getPromotionForManagement(venueId, currentArchivePromotion.id)
                } returns currentArchivePromotion
                coEvery {
                    anyConstructed<VenuePromotionRepository>().mutatePromotionLifecycle(
                        venueId = venueId,
                        promotionId = currentStatusPromotion.id,
                        expectedStatus = VenuePromotionStatus.DRAFT,
                        targetStatus = VenuePromotionStatus.ACTIVE,
                        actorUserId = OWNER_ID,
                        source = VenuePromotionLifecycleSource.VENUE_MINI_APP,
                    )
                } returns
                    VenuePromotionLifecycleMutation(
                        promotion = currentStatusPromotion.copy(status = VenuePromotionStatus.PAUSED),
                        outcome = VenuePromotionLifecycleOutcome.STALE,
                    )
                coEvery {
                    anyConstructed<VenuePromotionRepository>().mutatePromotionLifecycle(
                        venueId = venueId,
                        promotionId = currentArchivePromotion.id,
                        expectedStatus = VenuePromotionStatus.DRAFT,
                        targetStatus = VenuePromotionStatus.ARCHIVED,
                        actorUserId = OWNER_ID,
                        source = VenuePromotionLifecycleSource.VENUE_MINI_APP,
                    )
                } returns
                    VenuePromotionLifecycleMutation(
                        promotion = currentArchivePromotion.copy(status = VenuePromotionStatus.PAUSED),
                        outcome = VenuePromotionLifecycleOutcome.STALE,
                    )

                client.get("/health")
                assertEquals(venueId, seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER"))
                val token = issueToken(config, OWNER_ID)

                val statusResponse =
                    client.post("/api/venue/$venueId/promotions/${currentStatusPromotion.id}/status") {
                        authenticated(token)
                        contentType(ContentType.Application.Json)
                        setBody("""{"status":"ACTIVE"}""")
                    }
                assertEquals(HttpStatusCode.Conflict, statusResponse.status)
                val statusError =
                    assertApiErrorEnvelope(statusResponse, ApiErrorCodes.PROMOTION_LIFECYCLE_STALE)
                assertEquals(PROMOTION_LIFECYCLE_STALE_MESSAGE, statusError.error.message)
                assertNull(statusError.error.details)

                val archiveResponse =
                    client.delete("/api/venue/$venueId/promotions/${currentArchivePromotion.id}") {
                        authenticated(token)
                    }
                assertEquals(HttpStatusCode.Conflict, archiveResponse.status)
                val archiveError =
                    assertApiErrorEnvelope(archiveResponse, ApiErrorCodes.PROMOTION_LIFECYCLE_STALE)
                assertEquals(PROMOTION_LIFECYCLE_STALE_MESSAGE, archiveError.error.message)
                assertNull(archiveError.error.details)

                coVerify(exactly = 1) {
                    anyConstructed<VenuePromotionRepository>().mutatePromotionLifecycle(
                        venueId = venueId,
                        promotionId = currentStatusPromotion.id,
                        expectedStatus = VenuePromotionStatus.DRAFT,
                        targetStatus = VenuePromotionStatus.ACTIVE,
                        actorUserId = OWNER_ID,
                        source = VenuePromotionLifecycleSource.VENUE_MINI_APP,
                    )
                }
                coVerify(exactly = 1) {
                    anyConstructed<VenuePromotionRepository>().mutatePromotionLifecycle(
                        venueId = venueId,
                        promotionId = currentArchivePromotion.id,
                        expectedStatus = VenuePromotionStatus.DRAFT,
                        targetStatus = VenuePromotionStatus.ARCHIVED,
                        actorUserId = OWNER_ID,
                        source = VenuePromotionLifecycleSource.VENUE_MINI_APP,
                    )
                }
                assertTrue(loadPromotionAudits(jdbcUrl).isEmpty())
            }
        } finally {
            unmockkConstructor(VenuePromotionRepository::class)
        }
    }

    @Test
    fun `manager can manage promotions while staff and foreign venue user are denied`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-rbac")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, MANAGER_ID, "MANAGER")
            val foreignVenueId = seedVenueMembership(jdbcUrl, FOREIGN_ID, "OWNER")
            val categoryId = insertMenuCategory(jdbcUrl, venueId, "Кальяны")
            val itemId = insertMenuItem(jdbcUrl, venueId, categoryId, "Кальян")
            val managerToken = issueToken(config, MANAGER_ID)
            val createResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(managerToken)
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = itemId))
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val created =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    createResponse.bodyAsText(),
                ).promotion
            val promotionId = created.id
            assertEquals("HAPPY_HOURS_PERCENT", created.templateType)
            val createdRule = assertNotNull(created.rule)
            assertEquals(1, createdRule.version)
            assertPromotionCreationAudit(
                row = loadPromotionCreationAudits(jdbcUrl).single(),
                actorUserId = MANAGER_ID,
                venueId = venueId,
                promotionId = promotionId,
                templateType = "HAPPY_HOURS_PERCENT",
                source = "VENUE_MINI_APP",
                expectedRules =
                    listOf(
                        ExpectedCreationAuditRule(
                            ruleId = createdRule.id,
                            version = createdRule.version,
                            status = "DRAFT",
                        ),
                    ),
            )

            val updateResponse =
                client.put("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(managerToken)
                    contentType(ContentType.Application.Json)
                    setBody(
                        happyHoursBody(
                            title = "Менеджер обновил",
                            menuCategoryId = categoryId,
                            discountPercent = 35,
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, updateResponse.status)
            val updated =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    updateResponse.bodyAsText(),
                ).promotion
            assertEquals("Менеджер обновил", updated.title)
            val updatedRule = assertNotNull(updated.rule)
            assertEquals(2, updatedRule.version)
            assertEquals("MENU_CATEGORY", updatedRule.target?.type)
            assertEquals(categoryId, updatedRule.target?.menuCategoryId)

            val configurationAudit =
                loadPromotionAuditsByAction(jdbcUrl, VENUE_PROMOTION_CONFIGURATION_CHANGED_ACTION).single()
            assertEquals(MANAGER_ID, configurationAudit.actorUserId)
            assertEquals(promotionId, configurationAudit.entityId)
            assertEquals(venueId, configurationAudit.payload.getValue("venueId").jsonPrimitive.long)
            assertEquals("VENUE_MINI_APP", configurationAudit.payload.getValue("source").jsonPrimitive.content)
            assertEquals(
                """{"changed":true}""",
                configurationAudit.payload.getValue("fields").jsonObject.getValue("title").toString(),
            )

            val replay =
                client.put("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(managerToken)
                    contentType(ContentType.Application.Json)
                    setBody(
                        happyHoursBody(
                            title = "Менеджер обновил",
                            menuCategoryId = categoryId,
                            discountPercent = 35,
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, replay.status)
            val replayed = json.decodeFromString(VenuePromotionResponse.serializer(), replay.bodyAsText()).promotion
            assertEquals(2, replayed.rule?.version)

            val archiveResponse =
                client.delete("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(managerToken)
                }
            assertEquals(HttpStatusCode.OK, archiveResponse.status)
            assertEquals(
                "ARCHIVED",
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    archiveResponse.bodyAsText(),
                ).promotion.status,
            )
            val managerAudit = loadPromotionAudits(jdbcUrl).single()
            assertPromotionAudit(
                row = managerAudit,
                actorUserId = MANAGER_ID,
                venueId = venueId,
                promotionId = promotionId,
                templateType = "HAPPY_HOURS_PERCENT",
                oldStatus = "DRAFT",
                newStatus = "ARCHIVED",
                source = "VENUE_MINI_APP",
                expectedRules =
                    listOf(
                        ExpectedAuditRule(
                            ruleId = updatedRule.id,
                            version = updatedRule.version,
                            oldStatus = "DRAFT",
                            newStatus = "ARCHIVED",
                        ),
                    ),
            )
            val auditCountBeforeDenials = loadPromotionAudits(jdbcUrl).size
            val creationAuditCountBeforeDenials = loadPromotionCreationAudits(jdbcUrl).size

            updateMembershipRole(jdbcUrl, venueId, MANAGER_ID, "STAFF")
            val staffResponse =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(managerToken)
                }
            assertEquals(HttpStatusCode.Forbidden, staffResponse.status)
            assertApiErrorEnvelope(staffResponse, ApiErrorCodes.FORBIDDEN)

            val staffCreateResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(managerToken)
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = itemId))
                }
            assertEquals(HttpStatusCode.Forbidden, staffCreateResponse.status)
            assertApiErrorEnvelope(staffCreateResponse, ApiErrorCodes.FORBIDDEN)

            val staffUpdateResponse =
                client.put("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(managerToken)
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = itemId))
                }
            assertEquals(HttpStatusCode.Forbidden, staffUpdateResponse.status)
            assertApiErrorEnvelope(staffUpdateResponse, ApiErrorCodes.FORBIDDEN)

            val staffStatusResponse =
                client.post("/api/venue/$venueId/promotions/$promotionId/status") {
                    authenticated(managerToken)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, staffStatusResponse.status)
            assertApiErrorEnvelope(staffStatusResponse, ApiErrorCodes.FORBIDDEN)

            val staffArchiveResponse =
                client.delete("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(managerToken)
                }
            assertEquals(HttpStatusCode.Forbidden, staffArchiveResponse.status)
            assertApiErrorEnvelope(staffArchiveResponse, ApiErrorCodes.FORBIDDEN)

            val foreignResponse =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(issueToken(config, FOREIGN_ID))
                }
            assertEquals(HttpStatusCode.Forbidden, foreignResponse.status)
            assertApiErrorEnvelope(foreignResponse, ApiErrorCodes.FORBIDDEN)

            val foreignCreateResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(issueToken(config, FOREIGN_ID))
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = itemId))
                }
            assertEquals(HttpStatusCode.Forbidden, foreignCreateResponse.status)
            assertApiErrorEnvelope(foreignCreateResponse, ApiErrorCodes.FORBIDDEN)

            val foreignToken = issueToken(config, FOREIGN_ID)
            val foreignUpdateResponse =
                client.put("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(foreignToken)
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = itemId))
                }
            assertEquals(HttpStatusCode.Forbidden, foreignUpdateResponse.status)
            assertEquals(
                listOf(configurationAudit),
                loadPromotionAuditsByAction(jdbcUrl, VENUE_PROMOTION_CONFIGURATION_CHANGED_ACTION),
            )
            val foreignStatusResponse =
                client.post("/api/venue/$venueId/promotions/$promotionId/status") {
                    authenticated(foreignToken)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.Forbidden, foreignStatusResponse.status)
            assertApiErrorEnvelope(foreignStatusResponse, ApiErrorCodes.FORBIDDEN)

            val foreignArchiveResponse =
                client.delete("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(foreignToken)
                }
            assertEquals(HttpStatusCode.Forbidden, foreignArchiveResponse.status)
            assertApiErrorEnvelope(foreignArchiveResponse, ApiErrorCodes.FORBIDDEN)

            val crossVenuePromotionResponse =
                client.get("/api/venue/$foreignVenueId/promotions") {
                    authenticated(managerToken)
                }
            assertEquals(HttpStatusCode.Forbidden, crossVenuePromotionResponse.status)
            assertEquals(auditCountBeforeDenials, loadPromotionAudits(jdbcUrl).size)
            assertEquals(creationAuditCountBeforeDenials, loadPromotionCreationAudits(jdbcUrl).size)
        }

    @Test
    fun `creation audit failure returns safe service unavailable and rolls back parent and rule`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-creation-audit-failure")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val categoryId = insertMenuCategory(jdbcUrl, venueId, "Кальяны")
            val itemId = insertMenuItem(jdbcUrl, venueId, categoryId, "Кальян")
            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.createStatement().use { statement ->
                    statement.execute(
                        """
                        ALTER TABLE audit_log
                        ADD CONSTRAINT reject_promotion_creation_audit
                        CHECK (action <> 'VENUE_PROMOTION_CREATED')
                        """.trimIndent(),
                    )
                }
            }

            val response =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(issueToken(config, OWNER_ID))
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = itemId))
                }

            assertEquals(HttpStatusCode.ServiceUnavailable, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.DATABASE_UNAVAILABLE)
            assertEquals(0, countRows(jdbcUrl, "venue_promotions"))
            assertEquals(0, countRows(jdbcUrl, "promotion_rules"))
            assertTrue(loadPromotionCreationAudits(jdbcUrl).isEmpty())
        }

    @Test
    fun `audit failure returns safe error and rolls back status and archive route mutations`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-audit-failure")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val categoryId = insertMenuCategory(jdbcUrl, venueId, "Кальяны")
            val itemId = insertMenuItem(jdbcUrl, venueId, categoryId, "Кальян")
            val token = issueToken(config, OWNER_ID)

            suspend fun createHappyHours(title: String): VenuePromotionDto {
                val response =
                    client.post("/api/venue/$venueId/promotions") {
                        authenticated(token)
                        contentType(ContentType.Application.Json)
                        setBody(happyHoursBody(title = title, menuItemId = itemId))
                    }
                assertEquals(HttpStatusCode.OK, response.status)
                return json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    response.bodyAsText(),
                ).promotion
            }

            val statusPromotion = createHappyHours("Не активируется без аудита")
            val archivePromotion = createHappyHours("Не архивируется без аудита")
            val activateArchiveCandidate =
                client.post("/api/venue/$venueId/promotions/${archivePromotion.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.OK, activateArchiveCandidate.status)
            assertEquals(1, loadPromotionAudits(jdbcUrl).size)

            val statusStateBefore = loadPromotionLifecycleState(jdbcUrl, statusPromotion.id)
            val archiveStateBefore = loadPromotionLifecycleState(jdbcUrl, archivePromotion.id)
            assertEquals("DRAFT", statusStateBefore.parentStatus)
            assertEquals(listOf("DRAFT"), statusStateBefore.rules.map { it.status })
            assertEquals("ACTIVE", archiveStateBefore.parentStatus)
            assertEquals(listOf("ACTIVE"), archiveStateBefore.rules.map { it.status })

            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.createStatement().use { statement ->
                    statement.execute(
                        """
                        ALTER TABLE audit_log
                        ADD CONSTRAINT reject_promotion_lifecycle_audit
                        CHECK (
                          action <> 'VENUE_PROMOTION_ARCHIVED'
                          AND NOT (
                            action = 'VENUE_PROMOTION_STATUS_CHANGED'
                            AND entity_id = ${statusPromotion.id}
                          )
                        )
                        """.trimIndent(),
                    )
                }
            }

            val failedStatusResponse =
                client.post("/api/venue/$venueId/promotions/${statusPromotion.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.ServiceUnavailable, failedStatusResponse.status)
            assertApiErrorEnvelope(failedStatusResponse, ApiErrorCodes.DATABASE_UNAVAILABLE)
            assertEquals(statusStateBefore, loadPromotionLifecycleState(jdbcUrl, statusPromotion.id))

            val failedArchiveResponse =
                client.delete("/api/venue/$venueId/promotions/${archivePromotion.id}") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.ServiceUnavailable, failedArchiveResponse.status)
            assertApiErrorEnvelope(failedArchiveResponse, ApiErrorCodes.DATABASE_UNAVAILABLE)
            assertEquals(archiveStateBefore, loadPromotionLifecycleState(jdbcUrl, archivePromotion.id))

            val audits = loadPromotionAudits(jdbcUrl)
            assertEquals(1, audits.size)
            assertEquals(archivePromotion.id, audits.single().entityId)
            assertEquals("VENUE_PROMOTION_STATUS_CHANGED", audits.single().action)
        }

    @Test
    fun `promotion validation rejects blank and invalid period`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-validation")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val token = issueToken(config, OWNER_ID)

            val blankResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(validCreateBody(title = " ", description = " "))
                }
            assertEquals(HttpStatusCode.BadRequest, blankResponse.status)
            assertApiErrorEnvelope(blankResponse, ApiErrorCodes.INVALID_INPUT)

            val invalidPeriodResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        validCreateBody(
                            startsAt = "2030-05-10T22:00:00Z",
                            endsAt = "2030-05-10T22:00:00Z",
                        ),
                    )
                }
            assertEquals(HttpStatusCode.BadRequest, invalidPeriodResponse.status)
            assertApiErrorEnvelope(invalidPeriodResponse, ApiErrorCodes.INVALID_INPUT)
        }

    @Test
    fun `explicit null end can be added and cleared only for informational promotions`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-open-end")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")
            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val token = issueToken(config, OWNER_ID)
            val url = "/api/venue/$venueId/promotions"
            val openBody = validCreateBody(endsAt = null)

            suspend fun create(body: String) =
                client.post(url) {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(body)
                }

            val created = create(openBody)
            assertEquals(HttpStatusCode.OK, created.status)
            val promotion = json.decodeFromString<VenuePromotionResponse>(created.bodyAsText()).promotion
            assertEquals("2030-05-10T18:00:00Z", promotion.startsAt)
            assertNull(promotion.endsAt)
            val path = "$url/${promotion.id}"

            suspend fun update(body: String): VenuePromotionDto {
                val response =
                    client.put(path) {
                        authenticated(token)
                        contentType(ContentType.Application.Json)
                        setBody(body)
                    }
                assertEquals(HttpStatusCode.OK, response.status, response.bodyAsText())
                return json.decodeFromString<VenuePromotionResponse>(response.bodyAsText()).promotion
            }

            assertEquals("2030-05-10T22:00:00Z", update(validCreateBody()).endsAt)
            assertNull(update(openBody).endsAt)
            val activated =
                client.post("$path/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.OK, activated.status)
            assertEquals(
                "ACTIVE",
                json.decodeFromString<VenuePromotionResponse>(activated.bodyAsText()).promotion.status,
            )
            assertEquals(HttpStatusCode.BadRequest, create(openBody.substringBeforeLast(',') + "}").status)
            assertEquals(HttpStatusCode.BadRequest, create(validCreateBody(endsAt = "")).status)
            for (type in listOf("HAPPY_HOURS_PERCENT", "GIFT_WITH_ITEM")) {
                val response = create(openBody.replaceFirst("{", """{"templateType":"$type","""))
                assertEquals(HttpStatusCode.BadRequest, response.status)
                assertApiErrorEnvelope(response, ApiErrorCodes.INVALID_INPUT)
            }
        }

    @Test
    fun `invalid happy hours target is rejected without orphan promotion`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-invalid-target")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val foreignVenueId = seedVenueMembership(jdbcUrl, FOREIGN_ID, "OWNER")
            val foreignCategoryId = insertMenuCategory(jdbcUrl, foreignVenueId, "Чужая категория")
            val foreignItemId =
                insertMenuItem(
                    jdbcUrl = jdbcUrl,
                    venueId = foreignVenueId,
                    categoryId = foreignCategoryId,
                    name = "Чужая позиция",
                )
            val token = issueToken(config, OWNER_ID)

            val response =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(happyHoursBody(menuItemId = foreignItemId))
                }
            assertEquals(HttpStatusCode.BadRequest, response.status)
            assertApiErrorEnvelope(response, ApiErrorCodes.INVALID_INPUT)

            val listResponse =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, listResponse.status)
            assertTrue(
                json.decodeFromString(
                    VenuePromotionListResponse.serializer(),
                    listResponse.bodyAsText(),
                ).items.isEmpty(),
            )
        }

    @Test
    fun `invalid happy hours update rolls back parent and rule changes`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-update-rollback")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val categoryId = insertMenuCategory(jdbcUrl, venueId, "Кальяны")
            val itemId = insertMenuItem(jdbcUrl, venueId, categoryId, "Кальян")
            val foreignVenueId = seedVenueMembership(jdbcUrl, FOREIGN_ID, "OWNER")
            val foreignCategoryId = insertMenuCategory(jdbcUrl, foreignVenueId, "Чужая категория")
            val foreignItemId = insertMenuItem(jdbcUrl, foreignVenueId, foreignCategoryId, "Чужая позиция")
            val token = issueToken(config, OWNER_ID)

            val createResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        happyHoursBody(
                            title = "Исходная акция",
                            menuItemId = itemId,
                            discountPercent = 50,
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val promotionId =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    createResponse.bodyAsText(),
                ).promotion.id

            val updateResponse =
                client.put("/api/venue/$venueId/promotions/$promotionId") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        happyHoursBody(
                            title = "Не должна сохраниться",
                            menuItemId = foreignItemId,
                            discountPercent = 25,
                            windows =
                                """
                                [
                                  {"weekday":6,"startLocal":"14:00","endLocal":"17:00"}
                                ]
                                """.trimIndent(),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.BadRequest, updateResponse.status)
            assertApiErrorEnvelope(updateResponse, ApiErrorCodes.INVALID_INPUT)

            val listResponse =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, listResponse.status)
            val persisted =
                json.decodeFromString(
                    VenuePromotionListResponse.serializer(),
                    listResponse.bodyAsText(),
                ).items.single()
            assertEquals("Исходная акция", persisted.title)
            val persistedRule = assertNotNull(persisted.rule)
            assertEquals(1, persistedRule.version)
            assertEquals(50, persistedRule.discountPercent)
            assertEquals("MENU_ITEM", persistedRule.target?.type)
            assertEquals(itemId, persistedRule.target?.menuItemId)
            assertEquals(
                listOf(
                    VenuePromotionWeekdayWindowDto(weekday = 1, startLocal = "12:00", endLocal = "18:00"),
                    VenuePromotionWeekdayWindowDto(weekday = 5, startLocal = "12:00", endLocal = "16:00"),
                ),
                persistedRule.windows,
            )
        }

    @Test
    fun `owner creates updates and activates happy hours promotion`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-happy-hours")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val categoryId = insertMenuCategory(jdbcUrl, venueId, "Кальяны")
            val itemId = insertMenuItem(jdbcUrl, venueId, categoryId, "Кальян классический")
            val token = issueToken(config, OWNER_ID)

            val createResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        happyHoursBody(
                            title = "Счастливые часы",
                            menuItemId = itemId,
                            discountPercent = 50,
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val created =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    createResponse.bodyAsText(),
                ).promotion
            assertEquals("DRAFT", created.status)
            assertEquals("HAPPY_HOURS_PERCENT", created.templateType)
            val createdRule = assertNotNull(created.rule)
            assertEquals(1, createdRule.version)
            assertEquals(50, createdRule.discountPercent)
            assertEquals(
                listOf(
                    VenuePromotionWeekdayWindowDto(weekday = 1, startLocal = "12:00", endLocal = "18:00"),
                    VenuePromotionWeekdayWindowDto(weekday = 5, startLocal = "12:00", endLocal = "16:00"),
                ),
                createdRule.windows,
            )
            assertEquals("MENU_ITEM", createdRule.target?.type)
            assertEquals(itemId, createdRule.target?.menuItemId)
            assertTrue(createdRule.readyForActivation)

            val listResponse =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, listResponse.status)
            val list =
                json.decodeFromString(
                    VenuePromotionListResponse.serializer(),
                    listResponse.bodyAsText(),
                )
            assertEquals(listOf(created.id), list.items.map { it.id })
            assertEquals(listOf(categoryId), list.menuCategories.map { it.id })
            assertEquals(listOf(itemId), list.menuItems.map { it.id })

            val updateResponse =
                client.put("/api/venue/$venueId/promotions/${created.id}") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        happyHoursBody(
                            title = "Счастливые часы выходного дня",
                            menuCategoryId = categoryId,
                            discountPercent = 25,
                            windows =
                                """
                                [
                                  {"weekday":6,"startLocal":"14:00","endLocal":"17:00"},
                                  {"weekday":7,"startLocal":"14:00","endLocal":"17:00"}
                                ]
                                """.trimIndent(),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, updateResponse.status)
            val updated =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    updateResponse.bodyAsText(),
                ).promotion
            assertEquals("Счастливые часы выходного дня", updated.title)
            val updatedRule = assertNotNull(updated.rule)
            assertEquals(2, updatedRule.version)
            assertEquals(25, updatedRule.discountPercent)
            assertEquals("MENU_CATEGORY", updatedRule.target?.type)
            assertEquals(categoryId, updatedRule.target?.menuCategoryId)
            assertTrue(updatedRule.readyForActivation)

            val activateResponse =
                client.post("/api/venue/$venueId/promotions/${created.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.OK, activateResponse.status)
            val activated =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    activateResponse.bodyAsText(),
                ).promotion
            assertEquals("ACTIVE", activated.status)
            assertEquals("HAPPY_HOURS_PERCENT", activated.templateType)
            assertTrue(assertNotNull(activated.rule).readyForActivation)
        }

    @Test
    fun `owner creates updates and activates gift promotion`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-gift")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val triggerCategoryId = insertMenuCategory(jdbcUrl, venueId, "Кальяны")
            val triggerItemId =
                insertMenuItem(jdbcUrl, venueId, triggerCategoryId, "Кальян классический")
            val rewardCategoryId = insertMenuCategory(jdbcUrl, venueId, "Напитки")
            val teaId = insertMenuItem(jdbcUrl, venueId, rewardCategoryId, "Чай")
            val lemonadeId = insertMenuItem(jdbcUrl, venueId, rewardCategoryId, "Лимонад")
            val token = issueToken(config, OWNER_ID)

            val createResponse =
                client.post("/api/venue/$venueId/promotions") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        giftBody(
                            title = "Чай в подарок",
                            menuItemId = triggerItemId,
                            fixedMenuItemId = teaId,
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, createResponse.status)
            val created =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    createResponse.bodyAsText(),
                ).promotion
            assertEquals("DRAFT", created.status)
            assertEquals("GIFT_WITH_ITEM", created.templateType)
            val createdRule = assertNotNull(created.rule)
            assertEquals(1, createdRule.version)
            assertEquals("MENU_ITEM", createdRule.target?.type)
            assertEquals(triggerItemId, createdRule.target?.menuItemId)
            assertNull(createdRule.discountPercent)
            assertEquals("FIXED_ITEM", createdRule.reward?.mode)
            assertEquals(teaId, createdRule.reward?.fixedItem?.menuItemId)
            assertEquals("Чай", createdRule.reward?.fixedItem?.name)
            assertEquals(1, createdRule.reward?.maxRewardsPerBatch)
            assertTrue(createdRule.readyForActivation, createdRule.validationIssues.joinToString())
            val createdSummary = assertNotNull(createdRule.summary)
            assertEquals("Пн, Пт, 12:00–18:00", createdSummary.schedule)
            assertTrue(createdSummary.trigger.contains("Кальян классический"))
            assertTrue(createdSummary.reward.contains("Чай"))
            assertEquals("Максимум: 1 подарок на заказ", createdSummary.maximum)
            assertTrue(createdSummary.explanation.contains("автоматически"))

            val updateResponse =
                client.put("/api/venue/$venueId/promotions/${created.id}") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody(
                        giftBody(
                            title = "Напиток в подарок",
                            menuCategoryId = triggerCategoryId,
                            allowlistMenuItemIds = listOf(teaId, lemonadeId),
                        ),
                    )
                }
            assertEquals(HttpStatusCode.OK, updateResponse.status)
            val updated =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    updateResponse.bodyAsText(),
                ).promotion
            val updatedRule = assertNotNull(updated.rule)
            assertEquals(2, updatedRule.version)
            assertEquals("MENU_CATEGORY", updatedRule.target?.type)
            assertEquals(triggerCategoryId, updatedRule.target?.menuCategoryId)
            assertEquals("CHOICE_ITEMS", updatedRule.reward?.mode)
            assertNull(updatedRule.reward?.fixedItem)
            assertEquals(
                listOf(teaId, lemonadeId),
                updatedRule.reward?.allowlist?.map { it.menuItemId },
            )
            assertTrue(assertNotNull(updatedRule.summary).reward.contains("на выбор"))

            val activateResponse =
                client.post("/api/venue/$venueId/promotions/${created.id}/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.OK, activateResponse.status)
            val activated =
                json.decodeFromString(
                    VenuePromotionResponse.serializer(),
                    activateResponse.bodyAsText(),
                ).promotion
            assertEquals("ACTIVE", activated.status)
            assertTrue(assertNotNull(activated.rule).readyForActivation)

            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.prepareStatement(
                    """
                    SELECT r.status, prr.reward_mode, prr.reward_qty, prr.max_rewards_per_batch
                    FROM promotion_rules r
                    JOIN promotion_rule_rewards prr ON prr.rule_id = r.id
                    WHERE r.promotion_id = ?
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, created.id)
                    statement.executeQuery().use { rs ->
                        assertTrue(rs.next())
                        assertEquals("ACTIVE", rs.getString("status"))
                        assertEquals("CHOICE_ITEMS", rs.getString("reward_mode"))
                        assertEquals(1, rs.getInt("reward_qty"))
                        assertEquals(1, rs.getInt("max_rewards_per_batch"))
                    }
                }
            }
        }

    @Test
    fun `incomplete happy hours promotion cannot activate and remains draft`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-promotion-incomplete-happy-hours")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val token = issueToken(config, OWNER_ID)
            val now = Instant.now()
            val promotionId =
                insertPromotion(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    title = "Неполная акция",
                    status = "DRAFT",
                    startsAt = now.minusSeconds(3_600),
                    endsAt = now.plusSeconds(3_600),
                    templateType = "HAPPY_HOURS_PERCENT",
                )

            val listBeforeActivation =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, listBeforeActivation.status)
            val incomplete =
                json.decodeFromString(
                    VenuePromotionListResponse.serializer(),
                    listBeforeActivation.bodyAsText(),
                ).items.single()
            assertEquals(promotionId, incomplete.id)
            assertEquals("HAPPY_HOURS_PERCENT", incomplete.templateType)
            assertEquals("DRAFT", incomplete.status)
            assertNull(incomplete.rule)

            val statusResponse =
                client.post("/api/venue/$venueId/promotions/$promotionId/status") {
                    authenticated(token)
                    contentType(ContentType.Application.Json)
                    setBody("""{"status":"ACTIVE"}""")
                }
            assertEquals(HttpStatusCode.BadRequest, statusResponse.status)
            assertApiErrorEnvelope(statusResponse, ApiErrorCodes.INVALID_INPUT)

            val listAfterActivation =
                client.get("/api/venue/$venueId/promotions") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, listAfterActivation.status)
            assertEquals(
                "DRAFT",
                json.decodeFromString(
                    VenuePromotionListResponse.serializer(),
                    listAfterActivation.bodyAsText(),
                ).items.single().status,
            )
        }

    @Test
    fun `guest venue detail exposes only current active promotions for available venue`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("guest-venue-promotions")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val venueId = seedVenueMembership(jdbcUrl, OWNER_ID, "OWNER")
            val hiddenVenueId =
                DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                    insertVenue(connection, "Hidden", VenueStatus.HIDDEN)
                }
            val blockedVenueId =
                DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                    insertVenue(connection, "Blocked", VenueStatus.PUBLISHED)
                }
            seedSubscription(jdbcUrl, blockedVenueId, "SUSPENDED_BY_PLATFORM")
            val now = Instant.now()
            val visibleId =
                insertPromotion(
                    jdbcUrl = jdbcUrl,
                    venueId = venueId,
                    title = "Текущая акция",
                    status = "ACTIVE",
                    startsAt = now.minusSeconds(3_600),
                    endsAt = now.plusSeconds(3_600),
                )
            insertPromotion(jdbcUrl, venueId, "Черновик", "DRAFT", now.minusSeconds(3_600), now.plusSeconds(3_600))
            insertPromotion(jdbcUrl, venueId, "Пауза", "PAUSED", now.minusSeconds(3_600), now.plusSeconds(3_600))
            insertPromotion(jdbcUrl, venueId, "Архив", "ARCHIVED", now.minusSeconds(3_600), now.plusSeconds(3_600))
            insertPromotion(jdbcUrl, venueId, "Будущая", "ACTIVE", now.plusSeconds(3_600), now.plusSeconds(7_200))
            insertPromotion(jdbcUrl, venueId, "Истёкшая", "ACTIVE", now.minusSeconds(7_200), now.minusSeconds(3_600))
            insertPromotion(
                jdbcUrl,
                hiddenVenueId,
                "Скрытая",
                "ACTIVE",
                now.minusSeconds(3_600),
                now.plusSeconds(3_600),
            )
            insertPromotion(
                jdbcUrl,
                blockedVenueId,
                "Заблокированная",
                "ACTIVE",
                now.minusSeconds(3_600),
                now.plusSeconds(3_600),
            )
            val token = issueToken(config, OWNER_ID)

            val response =
                client.get("/api/guest/venue/$venueId") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.OK, response.status)
            val responseBody = response.bodyAsText()
            val venue = json.decodeFromString(VenueResponse.serializer(), responseBody).venue
            assertEquals(listOf(visibleId), venue.promotions.map { it.id })
            assertEquals("Текущая акция", venue.promotions.single().title)
            assertEquals("TEXT_ONLY", venue.promotions.single().templateType)
            assertFalse(venue.timezone.isNullOrBlank())
            assertFalse(responseBody.contains("createdBy"))
            assertFalse(responseBody.contains("\"templateType\""))

            val hiddenResponse =
                client.get("/api/guest/venue/$hiddenVenueId") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.NotFound, hiddenResponse.status)

            val blockedResponse =
                client.get("/api/guest/venue/$blockedVenueId") {
                    authenticated(token)
                }
            assertEquals(HttpStatusCode.NotFound, blockedResponse.status)
        }

    private data class PromotionAuditRow(
        val actorUserId: Long,
        val action: String,
        val entityType: String,
        val entityId: Long?,
        val payload: JsonObject,
    )

    private data class ExpectedAuditRule(
        val ruleId: Long,
        val version: Int,
        val oldStatus: String,
        val newStatus: String,
    )

    private data class ExpectedCreationAuditRule(
        val ruleId: Long,
        val version: Int,
        val status: String,
    )

    private data class PromotionRuleLifecycleDbState(
        val ruleId: Long,
        val version: Int,
        val status: String,
        val updatedAt: Instant,
    )

    private data class PromotionLifecycleDbState(
        val parentStatus: String,
        val parentUpdatedAt: Instant,
        val rules: List<PromotionRuleLifecycleDbState>,
    )

    private fun loadPromotionAudits(jdbcUrl: String): List<PromotionAuditRow> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT actor_user_id, action, entity_type, entity_id, payload_json
                FROM audit_log
                WHERE entity_type = 'venue_promotion'
                  AND action IN ('VENUE_PROMOTION_STATUS_CHANGED', 'VENUE_PROMOTION_ARCHIVED')
                ORDER BY id
                """.trimIndent(),
            ).use { statement ->
                statement.executeQuery().use { rs ->
                    buildList {
                        while (rs.next()) {
                            val entityId = rs.getLong("entity_id").let { if (rs.wasNull()) null else it }
                            add(
                                PromotionAuditRow(
                                    actorUserId = rs.getLong("actor_user_id"),
                                    action = rs.getString("action"),
                                    entityType = rs.getString("entity_type"),
                                    entityId = entityId,
                                    payload = json.parseToJsonElement(rs.getString("payload_json")).jsonObject,
                                ),
                            )
                        }
                    }
                }
            }
        }

    private fun loadPromotionCreationAudits(jdbcUrl: String): List<PromotionAuditRow> =
        loadPromotionAuditsByAction(jdbcUrl, "VENUE_PROMOTION_CREATED")

    private fun loadPromotionAuditsByAction(
        jdbcUrl: String,
        action: String,
    ): List<PromotionAuditRow> =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                SELECT actor_user_id, action, entity_type, entity_id, payload_json
                FROM audit_log
                WHERE entity_type = 'venue_promotion'
                  AND action = ?
                ORDER BY id
                """.trimIndent(),
            ).use { statement ->
                statement.setString(1, action)
                statement.executeQuery().use { rs ->
                    buildList {
                        while (rs.next()) {
                            add(
                                PromotionAuditRow(
                                    actorUserId = rs.getLong("actor_user_id"),
                                    action = rs.getString("action"),
                                    entityType = rs.getString("entity_type"),
                                    entityId = rs.getLong("entity_id").let { if (rs.wasNull()) null else it },
                                    payload = json.parseToJsonElement(rs.getString("payload_json")).jsonObject,
                                ),
                            )
                        }
                    }
                }
            }
        }

    private fun assertPromotionCreationAudit(
        row: PromotionAuditRow,
        actorUserId: Long,
        venueId: Long,
        promotionId: Long,
        templateType: String,
        source: String,
        expectedRules: List<ExpectedCreationAuditRule> = emptyList(),
    ) {
        assertEquals(actorUserId, row.actorUserId)
        assertEquals("VENUE_PROMOTION_CREATED", row.action)
        assertEquals("venue_promotion", row.entityType)
        assertEquals(promotionId, row.entityId)
        assertEquals(
            setOf("venueId", "promotionId", "templateType", "status", "source", "rules"),
            row.payload.keys,
        )
        assertEquals(venueId, row.payload.getValue("venueId").jsonPrimitive.long)
        assertEquals(promotionId, row.payload.getValue("promotionId").jsonPrimitive.long)
        assertEquals(templateType, row.payload.getValue("templateType").jsonPrimitive.content)
        assertEquals("DRAFT", row.payload.getValue("status").jsonPrimitive.content)
        assertEquals(source, row.payload.getValue("source").jsonPrimitive.content)
        val rules = row.payload.getValue("rules").jsonArray.map { it.jsonObject }
        assertEquals(expectedRules.size, rules.size)
        rules.zip(expectedRules).forEach { (rule, expected) ->
            assertEquals(setOf("ruleId", "version", "status"), rule.keys)
            assertEquals(expected.ruleId, rule.getValue("ruleId").jsonPrimitive.long)
            assertEquals(expected.version, rule.getValue("version").jsonPrimitive.content.toInt())
            assertEquals(expected.status, rule.getValue("status").jsonPrimitive.content)
        }
    }

    private fun countRows(
        jdbcUrl: String,
        table: String,
    ): Int {
        require(table in setOf("venue_promotions", "promotion_rules"))
        return DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery("SELECT COUNT(*) FROM $table").use { rs ->
                    assertTrue(rs.next())
                    rs.getInt(1)
                }
            }
        }
    }

    private fun assertPromotionAudit(
        row: PromotionAuditRow,
        actorUserId: Long,
        venueId: Long,
        promotionId: Long,
        templateType: String,
        oldStatus: String,
        newStatus: String,
        source: String,
        expectedRules: List<ExpectedAuditRule> = emptyList(),
    ) {
        assertEquals(actorUserId, row.actorUserId)
        assertEquals(
            if (newStatus == "ARCHIVED") {
                "VENUE_PROMOTION_ARCHIVED"
            } else {
                "VENUE_PROMOTION_STATUS_CHANGED"
            },
            row.action,
        )
        assertEquals("venue_promotion", row.entityType)
        assertEquals(promotionId, row.entityId)
        assertEquals(
            setOf(
                "venueId",
                "promotionId",
                "templateType",
                "oldStatus",
                "newStatus",
                "source",
                "rules",
            ),
            row.payload.keys,
        )
        assertEquals(venueId, row.payload.getValue("venueId").jsonPrimitive.long)
        assertEquals(promotionId, row.payload.getValue("promotionId").jsonPrimitive.long)
        assertEquals(templateType, row.payload.getValue("templateType").jsonPrimitive.content)
        assertEquals(oldStatus, row.payload.getValue("oldStatus").jsonPrimitive.content)
        assertEquals(newStatus, row.payload.getValue("newStatus").jsonPrimitive.content)
        assertEquals(source, row.payload.getValue("source").jsonPrimitive.content)
        assertEquals(
            expectedRules,
            row.payload
                .getValue("rules")
                .jsonArray
                .map { ruleElement ->
                    val rule = ruleElement.jsonObject
                    assertEquals(
                        setOf("ruleId", "version", "oldStatus", "newStatus"),
                        rule.keys,
                    )
                    ExpectedAuditRule(
                        ruleId = rule.getValue("ruleId").jsonPrimitive.long,
                        version = rule.getValue("version").jsonPrimitive.content.toInt(),
                        oldStatus = rule.getValue("oldStatus").jsonPrimitive.content,
                        newStatus = rule.getValue("newStatus").jsonPrimitive.content,
                    )
                },
        )
    }

    private fun loadPromotionLifecycleState(
        jdbcUrl: String,
        promotionId: Long,
    ): PromotionLifecycleDbState =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            val parent =
                connection.prepareStatement(
                    "SELECT status, updated_at FROM venue_promotions WHERE id = ?",
                ).use { statement ->
                    statement.setLong(1, promotionId)
                    statement.executeQuery().use { rs ->
                        assertTrue(rs.next())
                        rs.getString("status") to rs.getTimestamp("updated_at").toInstant()
                    }
                }
            val rules =
                connection.prepareStatement(
                    """
                    SELECT id, version, status, updated_at
                    FROM promotion_rules
                    WHERE promotion_id = ?
                    ORDER BY id
                    """.trimIndent(),
                ).use { statement ->
                    statement.setLong(1, promotionId)
                    statement.executeQuery().use { rs ->
                        buildList {
                            while (rs.next()) {
                                add(
                                    PromotionRuleLifecycleDbState(
                                        ruleId = rs.getLong("id"),
                                        version = rs.getInt("version"),
                                        status = rs.getString("status"),
                                        updatedAt = rs.getTimestamp("updated_at").toInstant(),
                                    ),
                                )
                            }
                        }
                    }
                }
            PromotionLifecycleDbState(
                parentStatus = parent.first,
                parentUpdatedAt = parent.second,
                rules = rules,
            )
        }

    private fun buildJdbcUrl(prefix: String): String {
        val dbName = "$prefix-${UUID.randomUUID()}"
        return "jdbc:h2:mem:$dbName;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
    }

    private fun buildConfig(jdbcUrl: String): MapApplicationConfig =
        MapApplicationConfig(
            "app.env" to "test",
            "api.session.jwtSecret" to "test-secret",
            "db.jdbcUrl" to jdbcUrl,
            "db.user" to "sa",
            "db.password" to "",
        )

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long,
    ): String = SessionTokenService(SessionTokenConfig.from(config, "test")).issueToken(userId).token

    private fun io.ktor.client.request.HttpRequestBuilder.authenticated(token: String) {
        headers { append(HttpHeaders.Authorization, "Bearer $token") }
    }

    private fun seedVenueMembership(
        jdbcUrl: String,
        userId: Long,
        role: String,
    ): Long =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            seedUser(connection, userId)
            val venueId = insertVenue(connection, "Venue $userId", VenueStatus.PUBLISHED)
            connection.prepareStatement(
                "INSERT INTO venue_members (venue_id, user_id, role) VALUES (?, ?, ?)",
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, userId)
                statement.setString(3, role)
                statement.executeUpdate()
            }
            venueId
        }

    private fun seedUser(
        connection: Connection,
        userId: Long,
    ) {
        connection.prepareStatement(
            """
            MERGE INTO users (telegram_user_id, username, first_name, last_name, telegram_subject)
            KEY (telegram_user_id)
            VALUES (?, ?, 'Test', 'User', ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(3, userId)
            statement.setString(2, "user$userId")
            statement.executeUpdate()
        }
    }

    private fun insertVenue(
        connection: Connection,
        name: String,
        status: VenueStatus,
    ): Long =
        connection.prepareStatement(
            "INSERT INTO venues (name, city, address, status) VALUES (?, 'Москва', 'Адрес', ?)",
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setString(1, name)
            statement.setString(2, status.dbValue)
            statement.executeUpdate()
            statement.generatedKeys.use { rs ->
                if (rs.next()) rs.getLong(1) else error("Failed to insert venue")
            }
        }

    private fun insertMenuCategory(
        jdbcUrl: String,
        venueId: Long,
        name: String,
    ): Long =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO menu_categories (venue_id, name, sort_order, is_active)
                VALUES (?, ?, 0, true)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setString(2, name)
                statement.executeUpdate()
                statement.generatedKeys.use { keys ->
                    if (keys.next()) keys.getLong(1) else error("Failed to insert menu category")
                }
            }
        }

    private fun insertMenuItem(
        jdbcUrl: String,
        venueId: Long,
        categoryId: Long,
        name: String,
    ): Long =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                INSERT INTO menu_items (
                    venue_id, category_id, name, price_minor, currency, is_available
                )
                VALUES (?, ?, ?, 200000, 'RUB', true)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, categoryId)
                statement.setString(3, name)
                statement.executeUpdate()
                statement.generatedKeys.use { keys ->
                    if (keys.next()) keys.getLong(1) else error("Failed to insert menu item")
                }
            }
        }

    private fun updateMembershipRole(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        role: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "UPDATE venue_members SET role = ? WHERE venue_id = ? AND user_id = ?",
            ).use { statement ->
                statement.setString(1, role)
                statement.setLong(2, venueId)
                statement.setLong(3, userId)
                statement.executeUpdate()
            }
        }
    }

    private fun insertPromotion(
        jdbcUrl: String,
        venueId: Long,
        title: String,
        status: String,
        startsAt: Instant,
        endsAt: Instant,
        templateType: String = "TEXT_ONLY",
    ): Long =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            seedUser(connection, OWNER_ID)
            connection.prepareStatement(
                """
                INSERT INTO venue_promotions (
                    venue_id, title, description, terms, starts_at, ends_at, status, template_type, created_by_user_id
                )
                VALUES (?, ?, 'Описание', 'Условия', ?, ?, ?, ?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setString(2, title)
                statement.setTimestamp(3, Timestamp.from(startsAt))
                statement.setTimestamp(4, Timestamp.from(endsAt))
                statement.setString(5, status)
                statement.setString(6, templateType)
                statement.setLong(7, OWNER_ID)
                statement.executeUpdate()
                statement.generatedKeys.use { rs ->
                    if (rs.next()) rs.getLong(1) else error("Failed to insert promotion")
                }
            }
        }

    private fun seedSubscription(
        jdbcUrl: String,
        venueId: Long,
        status: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "INSERT INTO venue_subscriptions (venue_id, status) VALUES (?, ?)",
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setString(2, status)
                statement.executeUpdate()
            }
        }
    }

    private fun validCreateBody(
        title: String = "Акция",
        description: String = "Описание",
        startsAt: String = "2030-05-10T18:00:00Z",
        endsAt: String? = "2030-05-10T22:00:00Z",
    ): String =
        """
        {
          "title": ${json.encodeToString(title)},
          "description": ${json.encodeToString(description)},
          "terms": null,
          "startsAt": ${json.encodeToString(startsAt)},
          "endsAt": ${json.encodeToString(endsAt)}
        }
        """.trimIndent()

    private fun happyHoursBody(
        title: String = "Акция",
        description: String = "Описание",
        startsAt: String = "2030-05-10T18:00:00Z",
        endsAt: String = "2030-05-10T22:00:00Z",
        menuItemId: Long? = null,
        menuCategoryId: Long? = null,
        discountPercent: Int = 50,
        windows: String =
            """
            [
              {"weekday":1,"startLocal":"12:00","endLocal":"18:00"},
              {"weekday":5,"startLocal":"12:00","endLocal":"16:00"}
            ]
            """.trimIndent(),
    ): String {
        require((menuItemId == null) != (menuCategoryId == null))
        val target =
            if (menuItemId != null) {
                """{"type":"MENU_ITEM","menuItemId":$menuItemId}"""
            } else {
                """{"type":"MENU_CATEGORY","menuCategoryId":$menuCategoryId}"""
            }
        return """
            {
              "title": ${json.encodeToString(title)},
              "description": ${json.encodeToString(description)},
              "terms": "Только в указанные часы",
              "startsAt": ${json.encodeToString(startsAt)},
              "endsAt": ${json.encodeToString(endsAt)},
              "templateType": "HAPPY_HOURS_PERCENT",
              "rule": {
                "windows": $windows,
                "target": $target,
                "discountPercent": $discountPercent
              }
            }
            """.trimIndent()
    }

    private fun giftBody(
        title: String = "Подарок при покупке",
        description: String = "Описание",
        startsAt: String = "2030-05-10T18:00:00Z",
        endsAt: String = "2030-05-10T22:00:00Z",
        menuItemId: Long? = null,
        menuCategoryId: Long? = null,
        fixedMenuItemId: Long? = null,
        allowlistMenuItemIds: List<Long> = emptyList(),
        windows: String =
            """
            [
              {"weekday":1,"startLocal":"12:00","endLocal":"18:00"},
              {"weekday":5,"startLocal":"12:00","endLocal":"18:00"}
            ]
            """.trimIndent(),
    ): String {
        require((menuItemId == null) != (menuCategoryId == null))
        require((fixedMenuItemId == null) != allowlistMenuItemIds.isEmpty())
        val target =
            if (menuItemId != null) {
                """{"type":"MENU_ITEM","menuItemId":$menuItemId}"""
            } else {
                """{"type":"MENU_CATEGORY","menuCategoryId":$menuCategoryId}"""
            }
        val reward =
            if (fixedMenuItemId != null) {
                """
                {
                  "mode": "FIXED_ITEM",
                  "fixedMenuItemId": $fixedMenuItemId,
                  "allowlistMenuItemIds": []
                }
                """.trimIndent()
            } else {
                """
                {
                  "mode": "CHOICE_ITEMS",
                  "fixedMenuItemId": null,
                  "allowlistMenuItemIds": ${allowlistMenuItemIds.joinToString(prefix = "[", postfix = "]")}
                }
                """.trimIndent()
            }
        return """
            {
              "title": ${json.encodeToString(title)},
              "description": ${json.encodeToString(description)},
              "terms": "Только в указанные часы",
              "startsAt": ${json.encodeToString(startsAt)},
              "endsAt": ${json.encodeToString(endsAt)},
              "templateType": "GIFT_WITH_ITEM",
              "rule": {
                "windows": $windows,
                "target": $target,
                "reward": $reward
              }
            }
            """.trimIndent()
    }

    companion object {
        private const val OWNER_ID = 10101L
        private const val MANAGER_ID = 20202L
        private const val FOREIGN_ID = 30303L
        private const val PROMOTION_LIFECYCLE_STALE_MESSAGE =
            "Статус акции уже изменился. Обновите список и повторите действие."
    }
}
