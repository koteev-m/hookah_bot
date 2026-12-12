package com.hookah.platform.backend.ai

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

class AiContextAssembler {
    // Only server-authored reasons and period facts. Titles, descriptions and menu labels are untrusted data.
    fun renderPromotionCheck(
        result: PromotionDiagnosticsResult,
        zone: ZoneId,
        now: Instant,
    ): String {
        if (result.promotionTitle == null) return "Акция недоступна. Обновите список акций."
        val localTime = now.atZone(zone).format(DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm"))
        return buildString {
            append("Акция №${result.promotionId}\n\n")
            append("Что проверить\n")
            append(result.likelyReasons.joinToString("\n"))
            append("\n\nУсловия на $localTime (${zone.id})\n")
            append(result.periodFacts.joinToString("\n"))
            append("\n\nКак посчитано:\nНастройки и расписание акции. ")
            append("Публикация заведения, подписка и конкретный заказ не проверялись.")
        }
    }

    fun renderPromotionDiagnostics(result: PromotionDiagnosticsResult): String =
        buildString {
            append("🔍 Диагностика акции\n\n")
            append("Проверка настроек. Публикация заведения, подписка и условия конкретного заказа не проверяются.\n\n")
            append(result.summaryLines.joinToString("\n"))
            append("\n\nЧто проверить:\n")
            result.likelyReasons.forEach { append("• ").append(it).append('\n') }
            append("\nДиагностика не меняет настройки акции.")
        }

    fun renderVenueSummary(result: VenueSummaryResult): String =
        buildString {
            append(result.title).append("\n\nГлавное:\n")
            result.summaryLines.forEach { append("• ").append(it).append('\n') }
            append("\nТребует внимания:\n")
            result.attentionLines.forEach { append("• ").append(it).append('\n') }
            if (result.sourceNotes.isNotEmpty()) {
                append("\nКак посчитано:\n")
                result.sourceNotes.forEach { append("• ").append(it).append('\n') }
            }
        }.trimEnd()

    fun buildDraftTextPrompt(
        type: AiDraftTextType,
        brief: String,
    ): String {
        // Extract fixed tags locally. No user-authored substring crosses the provider boundary.
        val words = WORD.findAll(brief.lowercase()).map { it.value }.toSet()
        val topics =
            when (type) {
                AiDraftTextType.FEEDBACK_REPLY -> FEEDBACK_TOPICS
                AiDraftTextType.PROMOTION_TEXT, AiDraftTextType.BANNER_TEXT -> PROMOTION_TOPICS
            }.filter { (_, keywords) -> keywords.any { keyword -> words.any { it.startsWith(keyword) } } }
                .map { it.first }
        return when (type) {
            AiDraftTextType.PROMOTION_TEXT -> "Черновик акции: название, описание, условия."
            AiDraftTextType.FEEDBACK_REPLY -> "Черновик вежливого ответа на отзыв."
            AiDraftTextType.BANNER_TEXT -> "Черновик афиши: заголовок и описание."
        } + "\nТемы: " + topics.ifEmpty { listOf("общая тема") }.joinToString(", ")
    }

    private companion object {
        val WORD = Regex("""\p{L}+""")
        val PROMOTION_TOPICS =
            listOf(
                "кальян" to listOf("кальян"),
                "чай" to listOf("чай", "чаем", "чая"),
                "специальное предложение" to listOf("скид", "акци", "предложен"),
                "будни" to listOf("будн"),
                "выходные" to listOf("выходн"),
                "мероприятие" to listOf("афиш", "вечерин", "мероприят", "концерт"),
            )
        val FEEDBACK_TOPICS =
            listOf(
                "ожидание" to listOf("ждал", "ждали", "ожидан", "долго", "задерж"),
                "обслуживание" to listOf("сервис", "обслуж", "персонал"),
                "меню" to listOf("чай", "кальян", "блюд", "напит", "меню"),
                "атмосфера" to listOf("атмосфер", "музык", "уют", "громк"),
                "благодарность" to listOf("спасибо", "понрав", "отлич"),
            )
    }
}
