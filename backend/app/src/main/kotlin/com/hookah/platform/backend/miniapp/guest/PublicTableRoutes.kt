package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.guest.api.MenuResponse
import com.hookah.platform.backend.miniapp.guest.db.GuestMenuRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestVenueRepository
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.MenuPhotoScope
import com.hookah.platform.backend.miniapp.venue.menu.menuPhotoScope
import com.hookah.platform.backend.miniapp.venue.menu.photoId
import com.hookah.platform.backend.telegram.TableContext
import com.hookah.platform.backend.venue.links.VenuePublicLinkConfig
import com.hookah.platform.backend.venue.links.isVenuePayload
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import kotlinx.serialization.Serializable

private val qrToken = Regex("[A-Za-z0-9_-]{1,128}")

private fun isTablePointer(token: String): Boolean = qrToken.matches(token) && !isVenuePayload(token)

internal fun VenuePublicLinkConfig.tableQrUrl(token: String): String {
    require(isTablePointer(token))
    return "$origin/miniapp/table.html#$token"
}

@Serializable
private data class TableLabel(
    val venueName: String,
    val tableNumber: Int,
    val botUsername: String?,
    val direct: Boolean,
)

@Serializable
private data class TableMenu(
    val table: TableLabel,
    val menu: MenuResponse,
)

// A public pointer can only select published content. No actor, session, staff chat or bill in this API.
internal fun Route.publicTableRoutes(
    links: VenuePublicLinkConfig?,
    resolve: suspend (String) -> TableContext?,
    venues: GuestVenueRepository,
    subscriptions: SubscriptionRepository,
    menus: GuestMenuRepository,
    maintenance: Boolean,
    photos: MenuItemPhotoService? = null,
) {
    val limits = MiniAppAbuseProtection()

    suspend fun ApplicationCall.table(): TableContext {
        response.header(HttpHeaders.CacheControl, "private, no-store")
        response.header("X-Robots-Tag", "noindex, nofollow")
        if (maintenance) throw NotFoundException()
        enforceMiniAppRateLimit(this, limits.tryAuthPreValidation(request.local.remoteHost))
        val token =
            request.headers.getAll("X-Table-Token")?.singleOrNull()?.takeIf(::isTablePointer)
                ?: throw NotFoundException()
        if (!request.queryParameters.isEmpty()) throw NotFoundException()
        val table = resolve(token) ?: throw NotFoundException()
        ensureGuestBrowseAvailableReadOnly(table.venueId, venues, subscriptions)
        return table
    }

    fun TableContext.label() =
        TableLabel(venueName, tableNumber, links?.botUsername, links?.mainMiniAppConfigured == true)

    // The QR may be revoked or reassigned during a menu or object-store read.
    suspend fun TableContext.recheck(): TableContext {
        val current = resolve(tableToken) ?: throw NotFoundException()
        if (current.tableId != tableId || current.venueId != venueId) throw NotFoundException()
        ensureGuestBrowseAvailableReadOnly(venueId, venues, subscriptions)
        return current
    }

    suspend fun ApplicationCall.photo(thumbnail: Boolean) {
        val table = table()
        val scope = menuPhotoScope(table.venueId)
        val file = photos?.guestPhoto(scope, photoId(), thumbnail)?.file ?: throw NotFoundException()
        table.recheck()
        response.header("X-Content-Type-Options", "nosniff")
        respondBytes(file.bytes, file.contentType)
    }

    get("/api/public/table") {
        call.respond(call.table().label())
    }
    get("/api/public/table/menu") {
        val table = call.table()
        val menu = menus.getMenu(table.venueId)
        val photoIds =
            photos?.guestIds(
                menu.categories.flatMap { category -> category.items.map { MenuPhotoScope(table.venueId, it.id) } },
            )?.mapKeys { it.key.item }.orEmpty()
        call.respond(TableMenu(table.recheck().label(), menu.toResponse(photoIds)))
    }
    val path = "/api/public/table/menu/items/{itemId}/photo/{photoId}"
    get(path) { call.photo(thumbnail = false) }
    get("$path/thumbnail") { call.photo(thumbnail = true) }
}
