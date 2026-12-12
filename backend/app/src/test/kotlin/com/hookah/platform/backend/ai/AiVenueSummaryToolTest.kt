package com.hookah.platform.backend.ai

import com.hookah.platform.backend.analytics.FinancialKpis
import com.hookah.platform.backend.analytics.KpiPeriod
import com.hookah.platform.backend.analytics.KpiSnapshot
import com.hookah.platform.backend.analytics.kpi
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackStatus
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackVenueFilter
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackVenueSummary
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.telegram.db.LoyaltyProgram
import com.hookah.platform.backend.telegram.db.LoyaltyProgramStatus
import com.hookah.platform.backend.telegram.db.LoyaltyProgramType
import com.hookah.platform.backend.telegram.db.LoyaltyRepository
import com.hookah.platform.backend.telegram.db.PromotionPlacementRepository
import com.hookah.platform.backend.telegram.db.PromotionPlacementStatus
import com.hookah.platform.backend.telegram.db.PromotionVenuePlacementRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.VenuePromotion
import com.hookah.platform.backend.telegram.db.VenuePromotionRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionStatus
import com.hookah.platform.backend.telegram.db.VenuePromotionTemplateType
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate

class AiVenueSummaryToolTest {
    private val now = Instant.parse("2026-05-21T10:00:00Z")

    @Test
    fun `promotion summary returns scoped promotion context`() =
        runBlocking {
            val promotionRepository: VenuePromotionRepository = mockk()
            val bannerPlacementRepository: PromotionPlacementRepository = mockk()
            val topPlacementRepository: PromotionVenuePlacementRepository = mockk()
            val loyaltyRepository: LoyaltyRepository = mockk()
            val settingsRepository: VenueSettingsRepository = mockk()

            coEvery { promotionRepository.listVenuePromotionsForManagement(10L, 100) } returns
                listOf(
                    testPromotion(1L, VenuePromotionStatus.ACTIVE),
                    testPromotion(2L, VenuePromotionStatus.DRAFT),
                    testPromotion(3L, VenuePromotionStatus.PAUSED),
                )
            coEvery { promotionRepository.listArchivedPromotionsForManagement(10L, 100) } returns
                listOf(testPromotion(4L, VenuePromotionStatus.ARCHIVED))
            coEvery {
                bannerPlacementRepository.listForVenueManagement(10L, PromotionPlacementStatus.ACTIVE, 50, now)
            } returns emptyList()
            coEvery {
                bannerPlacementRepository.listForVenueManagement(10L, PromotionPlacementStatus.PENDING, 50, now)
            } returns emptyList()
            coEvery {
                topPlacementRepository.listForVenueManagement(10L, PromotionPlacementStatus.ACTIVE, 20, now)
            } returns emptyList()
            coEvery {
                topPlacementRepository.listForVenueManagement(10L, PromotionPlacementStatus.PENDING, 20, now)
            } returns emptyList()
            coEvery { loyaltyRepository.listProgramsForVenue(10L) } returns
                listOf(testLoyaltyProgram(LoyaltyProgramStatus.ACTIVE))
            coEvery { settingsRepository.getPublicReviewUrl(10L) } returns "https://reviews.example/mix"

            val result =
                tool(
                    promotionRepository = promotionRepository,
                    promotionPlacementRepository = bannerPlacementRepository,
                    promotionVenuePlacementRepository = topPlacementRepository,
                    loyaltyRepository = loyaltyRepository,
                    venueSettingsRepository = settingsRepository,
                ).run(summaryRequest(AiVenueSummaryType.PROMOTION))

            val summary = result.summaryLines.joinToString("\n")
            assertTrue(summary.contains("Активные акции по статусу и периоду: 1"))
            assertTrue(summary.contains("Черновики: 1"))
            assertTrue(summary.contains("Приостановленные: 1"))
            assertTrue(summary.contains("В архиве: 1"))
            assertTrue(summary.contains("Ссылка на отзывы: настроена"))
            assertEquals(AiVenueSummaryType.PROMOTION, result.type)
        }

    @Test
    fun `feedback summary omits comments and counts only real ratings`() =
        runBlocking {
            val feedbackRepository: VisitFeedbackRepository = mockk()
            val longComment = "Очень " + "долго ".repeat(80)
            coEvery { feedbackRepository.listVenueFeedback(10L, VisitFeedbackVenueFilter.ALL, 50, 0) } returns
                listOf(
                    testFeedback(
                        feedbackId = 1L,
                        rating = 2,
                        comment = longComment,
                        requiresAnswer = true,
                    ),
                    testFeedback(
                        feedbackId = 2L,
                        rating = 5,
                        comment = "Все хорошо",
                        requiresAnswer = false,
                    ),
                )

            val result =
                tool(visitFeedbackRepository = feedbackRepository)
                    .run(summaryRequest(AiVenueSummaryType.FEEDBACK))

            val summary = result.summaryLines.joinToString("\n")
            assertTrue(summary.contains("Последних отзывов в выборке: 2"))
            assertTrue(summary.contains("Низкие оценки: 1"))
            assertTrue(summary.contains("Требуют ответа: 1"))
            assertTrue(summary.contains("Средняя оценка: 3.5"))
            assertFalse(summary.contains("Очень"))
            assertFalse(summary.contains("Все хорошо"))
            assertTrue(result.sourceNotes.any { it.contains("До 50") })
        }

    @Test
    fun `unrated feedback reports unavailable ratings instead of zero`() =
        runBlocking {
            val feedbackRepository = mockk<VisitFeedbackRepository>()
            coEvery { feedbackRepository.listVenueFeedback(10, VisitFeedbackVenueFilter.ALL, 50, 0) } returns
                listOf(testFeedback(1, null, "Личные данные", false))

            val result =
                tool(
                    visitFeedbackRepository = feedbackRepository,
                ).run(summaryRequest(AiVenueSummaryType.FEEDBACK))
            assertTrue(result.summaryLines.contains("Низкие оценки: нет данных"))
            assertTrue(result.attentionLines.contains("В выборке нет отзывов с оценкой."))
        }

    @Test
    fun `loyalty summary works without active program`() =
        runBlocking {
            val loyaltyRepository: LoyaltyRepository = mockk()
            coEvery { loyaltyRepository.listProgramsForVenue(10L) } returns emptyList()

            val result =
                tool(loyaltyRepository = loyaltyRepository)
                    .run(summaryRequest(AiVenueSummaryType.LOYALTY))

            assertTrue(result.summaryLines.any { it.contains("не настроена") })
            assertTrue(result.attentionLines.any { it.contains("настройте программу") })
        }

    @Test
    fun `orders summary preserves canonical periods coverage and separate exact currency amounts`() =
        runBlocking {
            val ordersRepository: VenueOrdersRepository = mockk()
            val staffCallRepository: StaffCallRepository = mockk()
            coEvery { ordersRepository.listOperationalQueueByOrder(10L, 50) } returns emptyList()
            coEvery { staffCallRepository.listActiveByVenue(10L, 20) } throws DatabaseUnavailableException()

            val result =
                tool(
                    orderSnapshot = { venueId, actor, asOf ->
                        assertEquals(10L, venueId)
                        assertEquals(200L, actor)
                        assertEquals(now, asOf)
                        KpiSnapshot(
                            venueId = 10,
                            openShiftOpenedAt = "2026-05-20T20:15:00Z",
                            asOf = now.toString(),
                            period = KpiPeriod("2026-05-20T21:00:00Z", "2026-05-21T21:00:00Z", "Europe/Moscow"),
                            section = "orders",
                            metrics =
                                mapOf(
                                    "orders.created" to kpi(2, "ORDER_CREATED_AT"),
                                    "orders.firstAccepted" to kpi(1, "FIRST_EVER_ACCEPTED_AT", unknown = 1),
                                    "orders.cancelledSnapshot" to kpi(0, "ORDER_CREATED_AT_CURRENT_STATE"),
                                    "finance.openShifts" to kpi(1, "CURRENT"),
                                    "finance.openReportCoverage" to kpi(1, "CURRENT", unknown = 1),
                                    "finance.closedReports" to kpi(1, "SHIFT_CLOSED_AT_FROZEN_REPORT"),
                                ),
                            closedShiftFinances =
                                listOf(
                                    FinancialKpis(
                                        "RUB",
                                        mapOf(
                                            "accrued" to kpi(Long.MAX_VALUE, "FROZEN", unit = "MINOR_UNITS"),
                                            "sales" to kpi(1, "FROZEN"),
                                            "unpaid" to kpi(500, "FROZEN", unit = "MINOR_UNITS"),
                                            "operatorConfirmed" to kpi(0, "FROZEN", unit = "MINOR_UNITS"),
                                        ),
                                    ),
                                ),
                            openShiftFinances =
                                listOf(
                                    FinancialKpis(
                                        "IQD",
                                        mapOf(
                                            "accrued" to kpi(1234, "CURRENT", unit = "MINOR_UNITS"),
                                        ),
                                    ),
                                ),
                        )
                    },
                    venueOrdersRepository = ordersRepository,
                    staffCallRepository = staffCallRepository,
                ).run(summaryRequest(AiVenueSummaryType.ORDERS))

            val summary = result.summaryLines.joinToString("\n")
            assertTrue(summary.contains("2026-05-21, до 13:00 (Europe/Moscow)"))
            assertTrue(summary.contains("Начало смены: 20.05.2026 23:15"))
            assertTrue(summary.contains("остаток 5.00. Продаж: 1"))
            assertTrue(result.attentionLines.any { "открытой смены неполны" in it })
            assertTrue(summary.contains("Заказов создано: 2"))
            assertTrue(summary.contains("Заказов впервые принято: данные неполные"))
            assertTrue(summary.contains("статусом «отменён»: 0"))
            assertFalse(summary.contains("Закрытых заказов"))
            assertTrue(
                summary.contains("Закрытые смены · RUB: начислено 92233720368547758.07, оплата подтверждена 0.00"),
            )
            assertTrue(
                summary.contains(
                    "Открытая смена, предварительно · IQD: начислено 1234 мин. ед., оплата подтверждена нет данных",
                ),
            )
            assertTrue(summary.contains("Текущие вызовы персонала (до 20): нет данных"))
            assertTrue(result.attentionLines.any { it.contains("недоступна") })
        }

    private fun summaryRequest(type: AiVenueSummaryType): VenueSummaryRequest =
        VenueSummaryRequest(venueId = 10L, type = type, actorUserId = 200L, now = now)

    private fun tool(
        promotionRepository: VenuePromotionRepository = mockk(relaxed = true),
        promotionPlacementRepository: PromotionPlacementRepository = mockk(relaxed = true),
        promotionVenuePlacementRepository: PromotionVenuePlacementRepository = mockk(relaxed = true),
        loyaltyRepository: LoyaltyRepository = mockk(relaxed = true),
        venueSettingsRepository: VenueSettingsRepository = mockk(relaxed = true),
        visitFeedbackRepository: VisitFeedbackRepository = mockk(relaxed = true),
        orderSnapshot: suspend (Long, Long, Instant) -> KpiSnapshot = { _, _, _ -> error("Unexpected order snapshot") },
        venueOrdersRepository: VenueOrdersRepository = mockk(relaxed = true),
        staffCallRepository: StaffCallRepository = mockk(relaxed = true),
    ): VenueSummaryTool =
        VenueSummaryTool(
            venuePromotionRepository = promotionRepository,
            promotionPlacementRepository = promotionPlacementRepository,
            promotionVenuePlacementRepository = promotionVenuePlacementRepository,
            loyaltyRepository = loyaltyRepository,
            venueSettingsRepository = venueSettingsRepository,
            visitFeedbackRepository = visitFeedbackRepository,
            orderSnapshot = orderSnapshot,
            venueOrdersRepository = venueOrdersRepository,
            staffCallRepository = staffCallRepository,
        )

    private fun testPromotion(
        id: Long,
        status: VenuePromotionStatus,
    ): VenuePromotion =
        VenuePromotion(
            id = id,
            venueId = 10L,
            venueName = "Mix",
            title = "Акция $id",
            description = "Описание",
            terms = null,
            startsAt = null,
            endsAt = null,
            status = status,
            createdByUserId = 200L,
            createdAt = Instant.parse("2026-05-20T10:00:00Z"),
            updatedAt = Instant.parse("2026-05-20T10:00:00Z"),
            templateType = VenuePromotionTemplateType.TEXT_ONLY,
        )

    private fun testLoyaltyProgram(status: LoyaltyProgramStatus): LoyaltyProgram =
        LoyaltyProgram(
            id = 301L,
            venueId = 10L,
            venueName = "Mix",
            programType = LoyaltyProgramType.NTH_HOOKAH_FREE,
            status = status,
            nthValue = 6,
            maxRedemptionsPerVisit = 1,
            createdByUserId = 200L,
            createdAt = Instant.parse("2026-05-20T10:00:00Z"),
            updatedAt = Instant.parse("2026-05-20T10:00:00Z"),
        )

    private fun testFeedback(
        feedbackId: Long,
        rating: Int?,
        comment: String,
        requiresAnswer: Boolean,
    ): VisitFeedbackVenueSummary =
        VisitFeedbackVenueSummary(
            feedbackId = feedbackId,
            visitId = 44L,
            venueId = 10L,
            guestUserId = 300L + feedbackId,
            guestDisplayName = "Гость",
            rating = rating,
            comment = comment,
            status = VisitFeedbackStatus.SUBMITTED,
            occurredAt = Instant.parse("2026-05-20T10:00:00Z"),
            serviceDate = LocalDate.parse("2026-05-20"),
            hasStaffReply = !requiresAnswer,
            requiresAnswer = requiresAnswer,
        )
}
