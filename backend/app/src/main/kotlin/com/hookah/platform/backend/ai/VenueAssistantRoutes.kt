package com.hookah.platform.backend.ai

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.resolveVenueRole
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import io.ktor.http.HttpHeaders
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import kotlinx.serialization.Serializable

@Serializable
private data class AssistantQuery(
    val action: String,
    val expectedUserId: Long,
    val expectedRole: String,
)

@Serializable
private data class AssistantResult(
    val venueId: Long,
    val action: String,
    val status: String,
    val text: String,
    val findings: List<OperationalFinding>,
)

fun Route.venueAssistantRoutes(
    access: VenueAccessRepository,
    assistant: AiAssistantService,
) {
    post("/venue/{venueId}/assistant") {
        call.response.header(HttpHeaders.CacheControl, "private, no-store")
        val venue = call.requireVenueId()
        val user = call.requireUserId()
        val role =
            when (resolveVenueRole(access, user, venue)) {
                VenueRole.OWNER -> AiAssistantRole.OWNER
                VenueRole.MANAGER -> AiAssistantRole.MANAGER
                else -> throw ForbiddenException()
            }
        val query = call.receive<AssistantQuery>()
        // Expected context can reject a stale tab, never grant access.
        if (query.expectedUserId != user || query.expectedRole != role.name) throw ForbiddenException()
        val principal = AiAssistantPrincipal(user, role)
        val answer =
            when (query.action) {
                "CHECK" ->
                    if (assistant.isEnabled) {
                        AiAssistantAnswer("", AiAnswerStatus.OK)
                    } else {
                        AiAssistantAnswer("Помощник отключён.", AiAnswerStatus.DISABLED)
                    }
                "OPERATIONS" -> assistant.diagnoseOperations(principal, venue)
                "SHIFT" -> assistant.summarizeVenue(AiVenueSummaryCommand(principal, venue, AiVenueSummaryType.ORDERS))
                else -> throw InvalidInputException("Unsupported assistant request")
            }
        if (answer.status == AiAnswerStatus.DENIED || resolveVenueRole(access, user, venue).name != role.name) {
            throw ForbiddenException()
        }
        call.respond(AssistantResult(venue, query.action, answer.status.name, answer.text, answer.findings))
    }
}
