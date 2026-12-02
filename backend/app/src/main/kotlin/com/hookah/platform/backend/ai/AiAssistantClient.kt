package com.hookah.platform.backend.ai

interface AiAssistantClient {
    suspend fun complete(request: AiAssistantCompletionRequest): AiAssistantCompletionResponse
}

data class AiAssistantCompletionRequest(
    val systemPromptVersion: String,
    val toolName: String,
    val sanitizedPrompt: String,
    val maxOutputTokens: Int,
)

data class AiAssistantUsage(
    val inputTokens: Long?,
    val outputTokens: Long?,
    val totalTokens: Long?,
)

data class AiAssistantCompletionResponse(
    val text: String,
    val usage: AiAssistantUsage? = null,
)

class FakeAiAssistantClient : AiAssistantClient {
    override suspend fun complete(request: AiAssistantCompletionRequest): AiAssistantCompletionResponse {
        val topics = request.sanitizedPrompt.substringAfter("Темы: ", "общая тема")
        return AiAssistantCompletionResponse(
            when (request.toolName) {
                AiAssistantService.TOOL_DRAFT_PROMOTION_TEXT ->
                    "Название: Предложение для гостей\nОписание: Приходите к нам за хорошим вечером. " +
                        "Тема предложения: $topics.\nУсловия: [укажите состав, цену и сроки]."
                AiAssistantService.TOOL_DRAFT_FEEDBACK_REPLY ->
                    "Здравствуйте! Спасибо за обратную связь. " +
                        "Мы учтём ваш комментарий. [Добавьте подтверждённые детали, если это необходимо.]"
                AiAssistantService.TOOL_DRAFT_BANNER_TEXT ->
                    "Заголовок: Встречаемся у нас\nОписание: Тема афиши — $topics. [Укажите дату и условия.]"
                else -> error("Unsupported draft type")
            },
        )
    }
}
