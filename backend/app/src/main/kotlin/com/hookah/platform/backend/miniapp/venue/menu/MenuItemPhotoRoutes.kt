package com.hookah.platform.backend.miniapp.venue.menu

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.MenuPhotoScope
import com.hookah.platform.backend.miniapp.venue.media.VENUE_INFO_MEDIA_MAX_BYTES
import com.hookah.platform.backend.miniapp.venue.media.menuPhotoUuid
import com.hookah.platform.backend.miniapp.venue.receivePhotoBytes
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.telegram.TelegramDownloadedFile
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.put
import kotlinx.serialization.Serializable

@Serializable
private data class MenuPhotoResult(val photoId: String?)

internal fun Route.venueMenuItemPhotoRoutes(service: MenuItemPhotoService) {
    put("/venue/menu/items/{itemId}/photo") {
        val actor = call.requireUserId()
        val scope = call.menuPhotoScope()
        val request = menuPhotoUuid(call.request.headers["X-Media-Request-Id"] ?: throw InvalidInputException())
        val previous = call.request.headers["X-Media-Previous-Id"]?.takeUnless { it.isEmpty() }?.let(::menuPhotoUuid)
        val id =
            service.upload(scope, actor, request, previous, call.request.headers[HttpHeaders.ContentType]) {
                call.receivePhotoBytes(VENUE_INFO_MEDIA_MAX_BYTES)
            }
        call.response.header(HttpHeaders.CacheControl, "no-store, private")
        call.respond(MenuPhotoResult(id.toString()))
    }
    get("/venue/menu/items/{itemId}/photo/{photoId}") {
        val actor = call.requireUserId()
        call.respondMenuPhoto(service.managedBytes(call.menuPhotoScope(), actor, call.photoId()))
    }
    delete("/venue/menu/items/{itemId}/photo/{photoId}") {
        val actor = call.requireUserId()
        service.delete(call.menuPhotoScope(), actor, call.photoId())
        call.response.header(HttpHeaders.CacheControl, "no-store, private")
        call.respond(MenuPhotoResult(null))
    }
}

internal fun ApplicationCall.menuPhotoScope(venue: Long = requireVenueId()) =
    MenuPhotoScope(
        venue,
        parameters["itemId"]?.toLongOrNull()?.takeIf {
            it > 0
        } ?: throw InvalidInputException(),
    )

internal fun ApplicationCall.photoId() = menuPhotoUuid(parameters["photoId"] ?: throw InvalidInputException())

internal suspend fun ApplicationCall.respondMenuPhoto(photo: TelegramDownloadedFile?) {
    response.header(HttpHeaders.CacheControl, "no-store, private")
    response.header("X-Content-Type-Options", "nosniff")
    if (photo == null) {
        respond(HttpStatusCode.NotModified)
        return
    }
    val type = photo.contentType ?: ContentType.Application.OctetStream
    val suffix = if (type == ContentType.Image.PNG) "png" else "jpg"
    response.header(HttpHeaders.ContentDisposition, "inline; filename=menu-item.$suffix")
    respondBytes(photo.bytes, type)
}
