package com.hookah.platform.backend.ai

class AiToolRegistry(
    private val promotionDiagnosticsTool: PromotionDiagnosticsTool,
    private val venueSummaryTool: VenueSummaryTool? = null,
    private val operationsTool: OperationsDiagnosticsTool? = null,
) {
    suspend fun diagnoseOperations(
        venue: Long,
        actor: AiAssistantPrincipal,
    ): OperationsReport = checkNotNull(operationsTool).run(venue, actor)

    suspend fun promotionChoices(venueId: Long): List<PromotionChoice> = promotionDiagnosticsTool.choices(venueId)

    suspend fun runPromotionDiagnostics(request: PromotionDiagnosticsRequest): PromotionDiagnosticsResult =
        promotionDiagnosticsTool.run(request)

    suspend fun runVenueSummary(request: VenueSummaryRequest): VenueSummaryResult =
        checkNotNull(venueSummaryTool) { "venue summary tool is not configured" }.run(request)
}
