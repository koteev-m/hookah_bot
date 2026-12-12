package com.hookah.platform.backend.ai

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

data class AiPromotionDiagnosticsCommand(
    val principal: AiAssistantPrincipal,
    val venueId: Long,
    val promotionId: Long,
    val ruleId: Long? = null,
    val now: Instant = Instant.now(),
)

enum class AiDraftTextType {
    PROMOTION_TEXT,
    FEEDBACK_REPLY,
    BANNER_TEXT,
    ;

    val toolName: String
        get() =
            when (this) {
                PROMOTION_TEXT -> AiAssistantService.TOOL_DRAFT_PROMOTION_TEXT
                FEEDBACK_REPLY -> AiAssistantService.TOOL_DRAFT_FEEDBACK_REPLY
                BANNER_TEXT -> AiAssistantService.TOOL_DRAFT_BANNER_TEXT
            }
}

data class AiDraftTextCommand(
    val principal: AiAssistantPrincipal,
    val venueId: Long,
    val type: AiDraftTextType,
    val brief: String,
)

enum class AiAnswerStatus { OK, DISABLED, DENIED, ERROR }

data class AiAssistantAnswer(
    val text: String,
    val status: AiAnswerStatus = AiAnswerStatus.ERROR,
    val findings: List<OperationalFinding> = emptyList(),
    val choices: List<PromotionChoice> = emptyList(),
    val shift: AssistantShift? = null,
)

private data class ToolOutput(
    val text: String,
    val usage: AiAssistantUsage? = null,
    val findings: List<OperationalFinding> = emptyList(),
    val choices: List<PromotionChoice> = emptyList(),
    val shift: AssistantShift? = null,
)

class AiAssistantService(
    private val config: AiAssistantConfig,
    private val client: AiAssistantClient,
    private val toolRegistry: AiToolRegistry,
    private val contextAssembler: AiContextAssembler,
    private val venueAccessRepository: VenueAccessRepository,
    private val venueSettingsRepository: VenueSettingsRepository,
    private val auditLogger: AiAuditLogger = NoopAiAuditLogger,
    private val clock: Clock = Clock.systemUTC(),
) {
    private val rateLimiter = AiRequestLimiter(config.rateLimitPerUserPerHour)

    val isEnabled: Boolean
        get() = config.enabled

    suspend fun diagnoseOperations(
        principal: AiAssistantPrincipal,
        venueId: Long,
    ): AiAssistantAnswer =
        execute(principal, venueId, "OPERATIONS_DIAGNOSTICS") {
            val report = toolRegistry.diagnoseOperations(venueId, principal)
            ToolOutput(report.source, findings = report.findings)
        }

    suspend fun promotionChoices(
        principal: AiAssistantPrincipal,
        venueId: Long,
    ): AiAssistantAnswer =
        execute(principal, venueId, "PROMOTION_CHOICES") {
            ToolOutput("До 100 последних акций вне архива.", choices = toolRegistry.promotionChoices(venueId))
        }

    suspend fun diagnosePromotion(
        command: AiPromotionDiagnosticsCommand,
        compact: Boolean = false,
    ): AiAssistantAnswer =
        execute(command.principal, command.venueId, TOOL_PROMOTION_DIAGNOSTICS, command.promotionId) {
            val zone = venueSettingsRepository.resolvePromotionZoneId(command.venueId, DEFAULT_ZONE)
            val diagnostics =
                toolRegistry.runPromotionDiagnostics(
                    PromotionDiagnosticsRequest(
                        venueId = command.venueId,
                        promotionId = command.promotionId,
                        ruleId = command.ruleId,
                        now = command.now,
                        venueZoneId = zone,
                    ),
                )
            check(diagnostics.venueId == command.venueId && diagnostics.promotionId == command.promotionId)
            if (compact) {
                ToolOutput(contextAssembler.renderPromotionCheck(diagnostics, zone, command.now))
            } else {
                ToolOutput(contextAssembler.renderPromotionDiagnostics(diagnostics))
            }
        }

    val localDraftsEnabled: Boolean
        get() =
            isEnabled && config.normalizedProvider == AiAssistantConfig.PROVIDER_FAKE && client is FakeAiAssistantClient

    suspend fun draftText(
        command: AiDraftTextCommand,
        localOnly: Boolean = false,
    ): AiAssistantAnswer =
        execute(command.principal, command.venueId, command.type.toolName) {
            if (localOnly && !localDraftsEnabled) throw InvalidInputException("Local drafts unavailable")
            require(command.brief.length in 1..config.maxInputChars && command.brief.isNotBlank())
            val prompt = contextAssembler.buildDraftTextPrompt(command.type, command.brief)
            require(prompt.length <= config.maxInputChars)
            val request =
                AiAssistantCompletionRequest(
                    systemPromptVersion = config.systemPromptVersion,
                    toolName = command.type.toolName,
                    sanitizedPrompt = prompt,
                    maxOutputTokens = config.maxOutputTokens,
                )
            val response =
                withTimeoutOrNull(config.timeoutMs) { client.complete(request) }
                    ?: throw AiAssistantTimeoutException()
            require(response.text.isNotBlank())
            if (localOnly) return@execute ToolOutput(response.text.trim(), response.usage)
            val label =
                if (command.type == AiDraftTextType.FEEDBACK_REPLY) {
                    "Черновик. Проверьте текст перед отправкой."
                } else {
                    "Черновик. Проверьте текст перед публикацией."
                }
            ToolOutput("$label\n\n${response.text.trim()}", response.usage)
        }

    suspend fun summarizeVenue(command: AiVenueSummaryCommand): AiAssistantAnswer =
        execute(command.principal, command.venueId, command.type.toolName) {
            val summary =
                toolRegistry.runVenueSummary(
                    VenueSummaryRequest(
                        venueId = command.venueId,
                        type = command.type,
                        actorUserId = command.principal.userId,
                        now = command.now,
                    ),
                )
            check(summary.venueId == command.venueId && summary.type == command.type)
            ToolOutput(
                contextAssembler.renderVenueSummary(summary),
                shift = summary.shift?.copy(attention = summary.attentionLines, sources = summary.sourceNotes),
            )
        }

    private suspend fun execute(
        principal: AiAssistantPrincipal,
        venueId: Long,
        toolName: String,
        entityId: Long? = null,
        operation: suspend () -> ToolOutput,
    ): AiAssistantAnswer {
        if (!config.enabled) return AiAssistantAnswer("Помощник отключён в конфигурации.", AiAnswerStatus.DISABLED)
        val role =
            try {
                currentRole(principal, venueId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return AiAssistantAnswer("Не удалось проверить доступ к помощнику. Попробуйте позже.")
            } ?: return AiAssistantAnswer(ACCESS_DENIED, AiAnswerStatus.DENIED)
        if (!rateLimiter.tryAcquire(principal.userId, clock.instant())) {
            return AiAssistantAnswer("Лимит запросов к помощнику исчерпан. Попробуйте позже.")
        }
        val event =
            AiAuditEvent(
                principal = principal.copy(role = role),
                venueId = venueId,
                entityId = entityId,
                toolName = toolName,
                promptVersion = config.systemPromptVersion,
                success = false,
            )
        var usage: AiAssistantUsage? = null
        return try {
            val response = operation()
            usage = response.usage
            val currentRole = currentRole(principal, venueId) ?: throw ForbiddenException()
            if (currentRole != role) throw ForbiddenException()
            logSafely(
                event.copy(principal = principal.copy(role = currentRole), success = true, usage = response.usage),
            )
            AiAssistantAnswer(
                response.text.limitForTelegram(),
                AiAnswerStatus.OK,
                response.findings,
                response.choices,
                response.shift,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: ForbiddenException) {
            logSafely(event.copy(failureCode = "ACCESS_DENIED", usage = usage))
            AiAssistantAnswer(ACCESS_DENIED, AiAnswerStatus.DENIED)
        } catch (_: DatabaseUnavailableException) {
            logSafely(event.copy(failureCode = "DATABASE_UNAVAILABLE"))
            AiAssistantAnswer("База недоступна, попробуйте позже.")
        } catch (_: AiAssistantTimeoutException) {
            logSafely(event.copy(failureCode = "PROVIDER_TIMEOUT"))
            AiAssistantAnswer("Помощник не успел ответить. Попробуйте позже.")
        } catch (e: AiAssistantProviderException) {
            logSafely(event.copy(failureCode = "PROVIDER_ERROR", usage = e.usage))
            AiAssistantAnswer("Не удалось подготовить черновик, попробуйте позже.")
        } catch (_: InvalidInputException) {
            logSafely(event.copy(failureCode = "INVALID_REQUEST"))
            AiAssistantAnswer("Не удалось обработать запрос. Проверьте параметры.")
        } catch (_: IllegalArgumentException) {
            logSafely(event.copy(failureCode = "INVALID_REQUEST"))
            AiAssistantAnswer("Не удалось обработать запрос. Проверьте параметры и длину текста.")
        } catch (_: Exception) {
            logSafely(event.copy(failureCode = "ASSISTANT_ERROR", usage = usage))
            AiAssistantAnswer("Не удалось выполнить запрос к помощнику. Попробуйте позже.")
        }
    }

    private suspend fun currentRole(
        principal: AiAssistantPrincipal,
        venueId: Long,
    ): AiAssistantRole? {
        if (principal.userId <= 0 || venueId <= 0 || principal.role !in MANAGEMENT_ROLES) {
            return null
        }
        val membership = venueAccessRepository.findVenueMembership(principal.userId, venueId)
        if (membership?.venueId != venueId) return null
        return when (VenueRoleMapping.fromDb(membership.role)) {
            VenueRole.OWNER -> AiAssistantRole.OWNER
            VenueRole.MANAGER -> AiAssistantRole.MANAGER
            else -> null
        }
    }

    private suspend fun logSafely(event: AiAuditEvent) {
        try {
            auditLogger.log(event)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A metadata sink failure must not cause a draft to be generated again.
        }
    }

    private fun String.limitForTelegram(): String {
        if (length <= MAX_ANSWER_CHARS) return this
        val end = if (this[MAX_ANSWER_CHARS - 2].isHighSurrogate()) MAX_ANSWER_CHARS - 2 else MAX_ANSWER_CHARS - 1
        return take(end) + "…"
    }

    companion object {
        const val TOOL_PROMOTION_DIAGNOSTICS = "promotion_diagnostics"
        const val TOOL_DRAFT_PROMOTION_TEXT = "DRAFT_PROMOTION_TEXT"
        const val TOOL_DRAFT_FEEDBACK_REPLY = "DRAFT_FEEDBACK_REPLY"
        const val TOOL_DRAFT_BANNER_TEXT = "DRAFT_BANNER_TEXT"
        const val TOOL_SUMMARY_PROMOTION = "SUMMARY_PROMOTION"
        const val TOOL_SUMMARY_FEEDBACK = "SUMMARY_FEEDBACK"
        const val TOOL_SUMMARY_LOYALTY = "SUMMARY_LOYALTY"
        const val TOOL_SUMMARY_ORDERS = "SUMMARY_ORDERS"
        private const val MAX_ANSWER_CHARS = 3_500
        private const val ACCESS_DENIED = "Нет доступа к помощнику этого заведения."
        private val MANAGEMENT_ROLES = setOf(AiAssistantRole.OWNER, AiAssistantRole.MANAGER)
        private val DEFAULT_ZONE = ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE)
    }
}

private class AiRequestLimiter(private val limit: Int) {
    private val buckets = mutableMapOf<Long, ArrayDeque<Instant>>()

    @Synchronized
    fun tryAcquire(
        userId: Long,
        now: Instant,
    ): Boolean {
        val threshold = now.minus(Duration.ofHours(1))
        if (userId !in buckets && buckets.size >= MAX_USERS) {
            buckets.entries.removeIf { (_, requests) -> requests.lastOrNull()?.isAfter(threshold) != true }
            if (buckets.size >= MAX_USERS) return false
        }
        val requests = buckets.getOrPut(userId) { ArrayDeque() }
        while (requests.firstOrNull()?.isAfter(threshold) == false) requests.removeFirst()
        if (requests.size >= limit) return false
        requests.addLast(maxOf(now, requests.lastOrNull() ?: now))
        return true
    }

    private companion object {
        const val MAX_USERS = 10_000
    }
}
