package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.telegram.db.StaffCallNotificationHistoryRepository
import io.ktor.http.HttpHeaders
import io.ktor.server.application.call
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get

fun Route.venueStaffChatHistoryRoutes(repository: StaffCallNotificationHistoryRepository) {
    get("/venue/{venueId}/staff-chat/notification-history") {
        call.response.header(HttpHeaders.CacheControl, "private, no-store")
        val userId = call.requireUserId()
        val venueId = call.requireVenueId()
        val before =
            call.request.queryParameters["before"]?.let {
                it.toLongOrNull()?.takeIf { id -> id > 0 } ?: throw InvalidInputException("invalid history cursor")
            }
        call.respond(repository.page(venueId, userId, before))
    }
}
