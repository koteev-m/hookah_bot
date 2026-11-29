package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.db.VenueNotificationSetting
import com.hookah.platform.backend.telegram.db.VenueSettings
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.RoutingCall
import io.ktor.server.routing.get
import io.ktor.server.routing.put
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

@Serializable
private data class VenueNotificationSettingsResponse(
    val orders: Boolean,
    val staffCalls: Boolean,
    val cancellations: Boolean,
)

fun Route.venueNotificationSettingsRoutes(
    venueAccessRepository: VenueAccessRepository,
    settingsRepository: VenueSettingsRepository,
) {
    route("/venue/{venueId}/notification-settings") {
        get {
            val userId = call.requireUserId()
            val venueId = call.requireNotificationVenueId()
            requireNotificationSettingsPermission(venueAccessRepository, userId, venueId)
            call.respond(settingsRepository.find(venueId).toNotificationResponse())
        }

        put("/{setting}") {
            val userId = call.requireUserId()
            val venueId = call.requireNotificationVenueId()
            requireNotificationSettingsPermission(venueAccessRepository, userId, venueId)
            val setting =
                when (call.pathParameters["setting"]) {
                    "orders" -> VenueNotificationSetting.ORDERS
                    "staffCalls" -> VenueNotificationSetting.STAFF_CALLS
                    "cancellations" -> VenueNotificationSetting.CANCELLATIONS
                    else -> throw InvalidInputException("Неизвестная настройка уведомлений.")
                }
            val body = call.receive<JsonObject>()
            val enabled = (body["enabled"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull
            if (body.size != 1 || enabled == null) {
                throw InvalidInputException("Передайте логическое значение enabled.")
            }
            call.respond(settingsRepository.setNotification(venueId, setting, enabled).toNotificationResponse())
        }
    }
}

private fun RoutingCall.requireNotificationVenueId(): Long =
    pathParameters["venueId"]?.toLongOrNull()?.takeIf { it > 0 }
        ?: throw InvalidInputException("Некорректный идентификатор заведения.")

private suspend fun requireNotificationSettingsPermission(
    venueAccessRepository: VenueAccessRepository,
    userId: Long,
    venueId: Long,
) {
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    if (VenuePermission.VENUE_SETTINGS !in VenuePermissions.forRole(role)) throw ForbiddenException()
}

private fun VenueSettings?.toNotificationResponse(): VenueNotificationSettingsResponse =
    VenueNotificationSettingsResponse(
        orders = VenueNotificationSetting.ORDERS.isEnabled(this),
        staffCalls = VenueNotificationSetting.STAFF_CALLS.isEnabled(this),
        cancellations = VenueNotificationSetting.CANCELLATIONS.isEnabled(this),
    )
