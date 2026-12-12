package com.hookah.platform.backend.ai

import com.hookah.platform.backend.analytics.FinancialKpis
import com.hookah.platform.backend.analytics.KpiSnapshot
import com.hookah.platform.backend.analytics.KpiValue
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackVenueFilter
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.telegram.db.LoyaltyProgramStatus
import com.hookah.platform.backend.telegram.db.LoyaltyProgramTarget
import com.hookah.platform.backend.telegram.db.LoyaltyProgramTargetType
import com.hookah.platform.backend.telegram.db.LoyaltyRepository
import com.hookah.platform.backend.telegram.db.PromotionPlacementRepository
import com.hookah.platform.backend.telegram.db.PromotionPlacementStatus
import com.hookah.platform.backend.telegram.db.PromotionVenuePlacementRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionStatus
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import kotlinx.serialization.Serializable
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

enum class AiVenueSummaryType(
    val callbackKey: String,
    val toolName: String,
    val title: String,
) {
    PROMOTION("promotion", AiAssistantService.TOOL_SUMMARY_PROMOTION, "📣 Сводка по продвижению"),
    FEEDBACK("feedback", AiAssistantService.TOOL_SUMMARY_FEEDBACK, "⭐ Сводка по отзывам"),
    LOYALTY("loyalty", AiAssistantService.TOOL_SUMMARY_LOYALTY, "🎁 Сводка по лояльности"),
    ORDERS("orders", AiAssistantService.TOOL_SUMMARY_ORDERS, "🧾 Сводка по заказам"),
    ;

    companion object {
        fun fromCallbackKey(value: String): AiVenueSummaryType? = entries.firstOrNull { it.callbackKey == value }
    }
}

data class AiVenueSummaryCommand(
    val principal: AiAssistantPrincipal,
    val venueId: Long,
    val type: AiVenueSummaryType,
    val now: Instant = Instant.now(),
)

data class VenueSummaryRequest(
    val venueId: Long,
    val type: AiVenueSummaryType,
    val actorUserId: Long,
    val now: Instant = Instant.now(),
)

data class VenueSummaryResult(
    val venueId: Long,
    val type: AiVenueSummaryType,
    val title: String,
    val summaryLines: List<String>,
    val attentionLines: List<String>,
    val sourceNotes: List<String> = emptyList(),
    val shift: AssistantShift? = null,
)

@Serializable
data class AssistantShift(
    val period: String,
    val opened: String?,
    val closedCount: String,
    val open: List<ShiftTotals>,
    val closed: List<ShiftTotals>,
    val activity: List<String>,
    val attention: List<String> = emptyList(),
    val sources: List<String> = emptyList(),
)

@Serializable
data class ShiftTotals(
    val currency: String,
    val accrued: String,
    val paid: String,
    val unpaid: String,
    val sales: String,
)

class VenueSummaryTool(
    private val venuePromotionRepository: VenuePromotionRepository,
    private val promotionPlacementRepository: PromotionPlacementRepository,
    private val promotionVenuePlacementRepository: PromotionVenuePlacementRepository,
    private val loyaltyRepository: LoyaltyRepository,
    private val venueSettingsRepository: VenueSettingsRepository,
    private val visitFeedbackRepository: VisitFeedbackRepository,
    private val orderSnapshot: suspend (venueId: Long, actorUserId: Long, now: Instant) -> KpiSnapshot,
    private val venueOrdersRepository: VenueOrdersRepository,
    private val staffCallRepository: StaffCallRepository,
) {
    suspend fun run(request: VenueSummaryRequest): VenueSummaryResult =
        when (request.type) {
            AiVenueSummaryType.PROMOTION -> promotionSummary(request)
            AiVenueSummaryType.FEEDBACK -> feedbackSummary(request)
            AiVenueSummaryType.LOYALTY -> loyaltySummary(request)
            AiVenueSummaryType.ORDERS -> ordersSummary(request)
        }

    private suspend fun promotionSummary(request: VenueSummaryRequest): VenueSummaryResult {
        val promotions = venuePromotionRepository.listVenuePromotionsForManagement(request.venueId, limit = 100)
        val archived = venuePromotionRepository.listArchivedPromotionsForManagement(request.venueId, limit = 100)
        val activePromotions =
            promotions.count {
                it.status == VenuePromotionStatus.ACTIVE &&
                    (it.startsAt == null || it.startsAt <= request.now) &&
                    (it.endsAt == null || it.endsAt >= request.now)
            }
        val draftPromotions = promotions.count { it.status == VenuePromotionStatus.DRAFT }
        val pausedPromotions = promotions.count { it.status == VenuePromotionStatus.PAUSED }
        val activeBannerPlacements =
            promotionPlacementRepository.listForVenueManagement(
                venueId = request.venueId,
                status = PromotionPlacementStatus.ACTIVE,
                limit = 50,
                now = request.now,
            )
        val pendingBannerPlacements =
            promotionPlacementRepository.listForVenueManagement(
                venueId = request.venueId,
                status = PromotionPlacementStatus.PENDING,
                limit = 50,
                now = request.now,
            )
        val activeTopPlacements =
            promotionVenuePlacementRepository.listForVenueManagement(
                venueId = request.venueId,
                status = PromotionPlacementStatus.ACTIVE,
                limit = 20,
                now = request.now,
            )
        val pendingTopPlacements =
            promotionVenuePlacementRepository.listForVenueManagement(
                venueId = request.venueId,
                status = PromotionPlacementStatus.PENDING,
                limit = 20,
                now = request.now,
            )
        val bannersInPeriod = activeBannerPlacements.count { it.startsAt?.isAfter(request.now) != true }
        val topInPeriod = activeTopPlacements.count { it.startsAt?.isAfter(request.now) != true }
        val loyaltyProgram = loyaltyRepository.listProgramsForVenue(request.venueId).firstOrNull()
        val publicReviewUrlConfigured = !venueSettingsRepository.getPublicReviewUrl(request.venueId).isNullOrBlank()
        val attention =
            buildList {
                if (activePromotions == 0) add("В выборке нет акций с активным статусом и текущим периодом.")
                if (draftPromotions > 0) add("Есть черновики акций: $draftPromotions.")
                if (pausedPromotions > 0) add("Есть приостановленные акции: $pausedPromotions.")
                if (pendingBannerPlacements.isNotEmpty() || pendingTopPlacements.isNotEmpty()) {
                    add("Есть заявки на размещение на проверке.")
                }
                if (!publicReviewUrlConfigured) add("Ссылка на публичный отзыв не настроена.")
                if (loyaltyProgram == null) add("Программа лояльности не настроена.")
            }
        return VenueSummaryResult(
            venueId = request.venueId,
            type = request.type,
            title = request.type.title,
            summaryLines =
                listOf(
                    "Активные акции по статусу и периоду: $activePromotions",
                    "Черновики: $draftPromotions",
                    "Приостановленные: $pausedPromotions",
                    "В архиве: ${archived.size}",
                    "Баннерные размещения по статусу и периоду: $bannersInPeriod",
                    "Заявки на баннерные размещения: ${pendingBannerPlacements.size}",
                    "Топ в Акциях: ${formatTopPlacementStatus(topInPeriod, pendingTopPlacements.size)}",
                    "Лояльность: ${loyaltyProgram?.status?.dbValue ?: "не настроена"}",
                    "Ссылка на отзывы: ${if (publicReviewUrlConfigured) "настроена" else "не настроена"}",
                ),
            attentionLines = attention.ifEmpty { listOf("Критичных блокеров в просмотренных настройках не найдено.") },
            sourceNotes =
                listOf(
                    "Выборка: до 100 текущих и 100 архивных акций, " +
                        "до 50 баннеров и 20 топ-размещений каждого показанного статуса.",
                ),
        )
    }

    private suspend fun feedbackSummary(request: VenueSummaryRequest): VenueSummaryResult {
        val feedback =
            visitFeedbackRepository.listVenueFeedback(
                request.venueId,
                VisitFeedbackVenueFilter.ALL,
                limit = 50,
            )
        val ratings = feedback.mapNotNull { it.rating }
        val lowRatings = ratings.count { it <= 3 }
        val needsReply = feedback.count { it.requiresAnswer }
        val averageRating =
            ratings.takeIf { it.isNotEmpty() }?.let {
                BigDecimal(it.sum()).divide(BigDecimal(it.size), 1, RoundingMode.HALF_UP).toPlainString()
            }
        val attention =
            buildList {
                if (needsReply > 0) add("Есть отзывы, на которые стоит ответить: $needsReply.")
                if (lowRatings > 0) add("Есть низкие оценки: $lowRatings.")
                if (feedback.isEmpty()) add("Отзывов пока нет.")
                if (feedback.isNotEmpty() && ratings.isEmpty()) add("В выборке нет отзывов с оценкой.")
            }
        return VenueSummaryResult(
            venueId = request.venueId,
            type = request.type,
            title = request.type.title,
            summaryLines =
                listOf(
                    "Последних отзывов в выборке: ${feedback.size}",
                    "С оценкой: ${ratings.size}",
                    "Низкие оценки: ${if (ratings.isEmpty()) "нет данных" else lowRatings}",
                    "Требуют ответа: $needsReply",
                    "Средняя оценка: ${averageRating ?: "нет данных"}",
                ),
            attentionLines = attention.ifEmpty { listOf("В выборке нет низких оценок и отзывов, требующих ответа.") },
            sourceNotes = listOf("До 50 последних отзывов. Неоценённые отзывы не входят в среднее."),
        )
    }

    private suspend fun loyaltySummary(request: VenueSummaryRequest): VenueSummaryResult {
        val program =
            loyaltyRepository.listProgramsForVenue(request.venueId).firstOrNull()
                ?: return VenueSummaryResult(
                    venueId = request.venueId,
                    type = request.type,
                    title = request.type.title,
                    summaryLines = listOf("Программа лояльности не настроена."),
                    attentionLines =
                        listOf(
                            "Если лояльность нужна, настройте программу в разделе " +
                                "«📣 Продвижение → 🎁 Лояльность».",
                        ),
                )
        val earnTargets = loyaltyRepository.listEarnTargets(request.venueId, program.id)
        val rewardTargets = loyaltyRepository.listRewardTargets(request.venueId, program.id)
        val progressSummary = loyaltyRepository.getProgressSummary(request.venueId, program.id)
        return VenueSummaryResult(
            venueId = request.venueId,
            type = request.type,
            title = request.type.title,
            summaryLines =
                listOf(
                    "Статус программы: ${program.status.dbValue}",
                    "Механика: каждый ${program.nthValue}-й кальян бесплатно",
                    "Что засчитывается: ${formatLoyaltyTargets(earnTargets)}",
                    "Что можно получить бесплатно: ${formatLoyaltyTargets(rewardTargets)}",
                    "Гостей с прогрессом или бонусами: ${progressSummary.usersWithProgress}",
                    "Доступных бонусов у гостей: ${progressSummary.rewardsAvailable}",
                ),
            attentionLines =
                buildList {
                    if (program.status != LoyaltyProgramStatus.ACTIVE) add("Программа не включена.")
                    if (earnTargets.isEmpty()) add("Не заданы позиции, которые засчитываются в прогресс.")
                    if (rewardTargets.isEmpty()) add("Не заданы позиции, которые можно получить бесплатно.")
                    if (progressSummary.rewardsAvailable > 0) add("У гостей уже есть доступные бонусы.")
                }.ifEmpty { listOf("Лояльность настроена и готова к работе.") },
        )
    }

    private suspend fun ordersSummary(request: VenueSummaryRequest): VenueSummaryResult {
        // The canonical snapshot authorizes the actor again in the same read transaction.
        val snapshot = orderSnapshot(request.venueId, request.actorUserId, request.now)
        check(snapshot.venueId == request.venueId && snapshot.tableId == null)
        val zone = ZoneId.of(snapshot.period.timezone)
        val openedAt =
            snapshot.openShiftOpenedAt?.let {
                Instant.parse(it).atZone(zone).format(DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm"))
            }
        val open = snapshot.metrics["finance.openShifts"]
        val closed = snapshot.metrics["finance.closedReports"]
        val openCoverage = snapshot.metrics["finance.openReportCoverage"]
        val date = Instant.parse(snapshot.period.from).atZone(zone).toLocalDate()
        val asOf = Instant.parse(snapshot.asOf).atZone(zone).format(DateTimeFormatter.ofPattern("HH:mm"))
        val activeOrders =
            try {
                venueOrdersRepository.listOperationalQueueByOrder(request.venueId, limit = 50)
            } catch (_: DatabaseUnavailableException) {
                null
            }
        val staffCalls =
            try {
                staffCallRepository.listActiveByVenue(request.venueId, limit = 20)
            } catch (_: DatabaseUnavailableException) {
                null
            }
        val activity =
            buildList {
                add("Заказов создано: ${snapshot.metrics["orders.created"].display()}")
                add("Заказов впервые принято: ${snapshot.metrics["orders.firstAccepted"].display()}")
                val cancelled = snapshot.metrics["orders.cancelledSnapshot"].display()
                add("Созданные сегодня заказы со статусом «отменён»: $cancelled")
                add("Текущая очередь заказов (до 50): ${activeOrders?.size ?: "нет данных"}")
                add("Текущие вызовы персонала (до 20): ${staffCalls?.size ?: "нет данных"}")
            }

        fun totals(rows: List<FinancialKpis>) =
            rows.map { row ->
                ShiftTotals(
                    row.currency,
                    row.metrics["accrued"].display(),
                    row.metrics["operatorConfirmed"].display(),
                    row.metrics["unpaid"].display(),
                    row.metrics["sales"].display(),
                )
            }
        val period = date.format(DateTimeFormatter.ofPattern("dd.MM.yyyy"))
        return VenueSummaryResult(
            venueId = request.venueId,
            type = request.type,
            title = request.type.title,
            shift =
                AssistantShift(
                    period = "$period · до $asOf (${zone.id})",
                    opened = if (open?.value == "0") null else openedAt ?: "нет данных",
                    closedCount = closed.display(),
                    open = totals(snapshot.openShiftFinances),
                    closed = totals(snapshot.closedShiftFinances),
                    activity = activity,
                ),
            summaryLines =
                buildList {
                    add("Сегодня: $date, до $asOf (${zone.id})")
                    if (open?.value == "0") {
                        add("Открытой смены нет.")
                    } else {
                        add("Начало смены: ${openedAt ?: "нет данных"}")
                        addAll(financeLines("Открытая смена, предварительно", snapshot.openShiftFinances))
                    }
                    add("Закрытых смен с отчётом за период: ${closed.display()}")
                    if (closed?.value != "0") addAll(financeLines("Закрытые смены", snapshot.closedShiftFinances))
                    addAll(activity)
                },
            attentionLines =
                buildList {
                    if (open?.value != "0" && openCoverage?.availability != "AVAILABLE") {
                        add("Данные открытой смены неполны. Проверьте документы в учёте смены.")
                    }
                    if (closed?.availability != "AVAILABLE") add("Доступны не все отчёты закрытых смен.")
                    if (snapshot.metrics["orders.firstAccepted"]?.availability == "PARTIAL") {
                        add("История первого приёма не для всех заказов полна. Точный итог неизвестен.")
                    }
                    if (!staffCalls.isNullOrEmpty()) add("Есть активные вызовы персонала.")
                    if (!activeOrders.isNullOrEmpty()) add("Есть заказы в работе.")
                    if (activeOrders == null || staffCalls == null) add("Часть оперативных данных недоступна.")
                }.ifEmpty { listOf("В оперативных выборках нет активных заказов и вызовов.") },
            sourceNotes =
                buildList {
                    add("Заказы: аналитика заведения. День начинается в 00:00 по указанному часовому поясу.")
                    add(
                        "Учёт: отчёты смен по времени закрытия. " +
                            "Начисление и подтверждённая оплата показываются отдельно по валютам.",
                    )
                    add("Оплату отмечает сотрудник. Банковская сверка здесь не проверяется.")
                    add("Продажи включают отдельные записи сотрудников. Дозаказы и части оплаты не добавляют продаж.")
                    add("Создание и первый приём заказа могут попасть в разные дни.")
                    add("Открытая смена учитывается целиком с момента открытия и отдельно от закрытых смен.")
                    add("Очередь и вызовы проверены отдельно на момент запроса.")
                    if ("VENUE_TIMEZONE_FALLBACK" in snapshot.limitations) add("Использован резервный часовой пояс.")
                },
        )
    }

    private fun financeLines(
        label: String,
        rows: List<FinancialKpis>,
    ): List<String> =
        if (rows.isEmpty()) {
            listOf("$label: нет данных о суммах.")
        } else {
            rows.map { row ->
                "$label · ${row.currency}: начислено ${row.metrics["accrued"].display(row.currency)}, " +
                    "оплата подтверждена ${row.metrics["operatorConfirmed"].display(row.currency)}, " +
                    "остаток ${row.metrics["unpaid"].display(row.currency)}. Продаж: ${row.metrics["sales"].display()}."
            }
        }

    private fun KpiValue?.display(currency: String? = null): String {
        val value = this?.value ?: return if (this?.availability == "PARTIAL") "данные неполные" else "нет данных"
        if (currency == null) return value
        return if (currency == "RUB") value.toBigDecimal().movePointLeft(2).toPlainString() else "$value мин. ед."
    }

    private fun formatTopPlacementStatus(
        active: Int,
        pending: Int,
    ): String =
        when {
            active > 0 -> "активно ($active)"
            pending > 0 -> "заявка на проверке ($pending)"
            else -> "не активно"
        }

    private fun formatLoyaltyTargets(targets: List<LoyaltyProgramTarget>): String {
        if (targets.isEmpty()) return "не заданы"
        val category = targets.any { it.targetType == LoyaltyProgramTargetType.CATEGORY_TYPE }
        if (category) return "все кальяны"
        val names = targets.mapNotNull { it.menuItemName ?: it.menuItemId?.let { id -> "позиция #$id" } }
        return names.take(5).joinToString(", ") + if (names.size > 5) ", +${names.size - 5} ещё" else ""
    }
}
