package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.security.receiveBoundedJson
import com.hookah.platform.backend.miniapp.venue.media.BRANDING_BODY_LIMIT
import com.hookah.platform.backend.miniapp.venue.media.BrandingChange
import com.hookah.platform.backend.miniapp.venue.media.BrandingImage
import com.hookah.platform.backend.miniapp.venue.media.VenueBranding
import com.hookah.platform.backend.miniapp.venue.media.VenueBrandingService
import com.hookah.platform.backend.miniapp.venue.media.menuPhotoUuid
import com.hookah.platform.backend.telegram.TelegramDownloadedFile
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.put
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
private data class BrandingResponse(val branding: VenueBranding?)

internal fun Route.venueBrandingRoutes(service: VenueBrandingService) {
    route("/venue/{venueId}/branding") {
        get {
            val actor = call.requireUserId()
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            call.respond(BrandingResponse(service.saved(call.requireVenueId(), actor)))
        }
        put {
            val actor = call.requireUserId()
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            val saved =
                service.save(call.requireVenueId(), actor) {
                    call.receiveBoundedJson<BrandingChange>(Json, BRANDING_BODY_LIMIT)
                }
            call.respond(BrandingResponse(saved))
        }
        get("/{kind}/{imageId}") {
            call.respondBrandingImage(
                service.bytes(call.requireVenueId(), call.brandingKind(), call.brandingImageId(), call.requireUserId()),
            )
        }
    }
}

internal fun ApplicationCall.brandingKind(): BrandingImage =
    when (parameters["kind"]) {
        "logo" -> BrandingImage.LOGO
        "cover" -> BrandingImage.COVER
        else -> throw NotFoundException()
    }

internal fun ApplicationCall.brandingImageId() = menuPhotoUuid(parameters["imageId"] ?: throw InvalidInputException())

internal suspend fun ApplicationCall.respondBrandingImage(file: TelegramDownloadedFile) {
    response.header(HttpHeaders.CacheControl, "private, no-store")
    response.header("X-Content-Type-Options", "nosniff")
    respondBytes(file.bytes, file.contentType)
}
