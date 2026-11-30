package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.miniapp.guest.api.GuestFavoriteItemDto
import com.hookah.platform.backend.miniapp.guest.api.GuestFavoriteItemsResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestFavoriteMutationResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestFavoriteVenueDto
import com.hookah.platform.backend.miniapp.guest.api.GuestFavoriteVenuesResponse
import com.hookah.platform.backend.miniapp.guest.db.FavoriteItemCursor
import com.hookah.platform.backend.miniapp.guest.db.FavoriteMenuItem
import com.hookah.platform.backend.miniapp.guest.db.FavoriteVenue
import com.hookah.platform.backend.miniapp.guest.db.FavoriteVenueCursor
import com.hookah.platform.backend.miniapp.guest.db.GuestFavoritesRepository
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.MenuPhotoScope
import com.hookah.platform.backend.miniapp.venue.requireUserId
import io.ktor.server.application.call
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import java.time.Instant

fun Route.guestFavoritesRoutes(
    guestFavoritesRepository: GuestFavoritesRepository,
    photos: MenuItemPhotoService? = null,
    maintenancePolicy: StagingMaintenancePolicy = StagingMaintenancePolicy.off(),
) {
    route("/favorites") {
        route("/venues") {
            get {
                val userId = call.requireUserId()
                val limit = parseFavoritesLimit(call.request.queryParameters["limit"])
                val before =
                    call.request.queryParameters["cursor"]?.let { raw ->
                        val parts = raw.split('@', limit = 2)
                        val id = parts.getOrNull(1)?.toLongOrNull()?.takeIf { it > 0 }
                        val time = runCatching { Instant.parse(parts.first()) }.getOrNull()
                        if (id == null || time == null) throw InvalidInputException("Invalid favorites cursor")
                        FavoriteVenueCursor(time, id)
                    }
                val venues =
                    guestFavoritesRepository.listFavoriteVenues(
                        userId = userId,
                        limit = limit,
                        before = before,
                    )
                val last = venues.lastOrNull()?.takeIf { venues.size == limit }
                val next = last?.createdAt?.let { "$it@${last.venueId}" }
                call.respond(GuestFavoriteVenuesResponse(venues = venues.map { it.toDto() }, nextCursor = next))
            }

            post("/{venueId}") {
                val userId = call.requireUserId()
                val venueId = parsePathId(call.parameters["venueId"], "venueId")
                val added = guestFavoritesRepository.addVenueFavorite(userId = userId, venueId = venueId)
                if (!added) {
                    throw NotFoundException()
                }
                call.respond(GuestFavoriteMutationResponse(ok = true))
            }

            delete("/{venueId}") {
                val userId = call.requireUserId()
                val venueId = parsePathId(call.parameters["venueId"], "venueId")
                guestFavoritesRepository.removeVenueFavorite(userId = userId, venueId = venueId)
                call.respond(GuestFavoriteMutationResponse(ok = true))
            }
        }

        route("/items") {
            get {
                val userId = call.requireUserId()
                val venueId = call.request.queryParameters["venueId"]?.let { parseItemScopeId(it, "venueId") }
                val limit = parseFavoritesLimit(call.request.queryParameters["limit"])
                val before = call.request.queryParameters["cursor"]?.let(::parseFavoriteItemCursor)
                val candidates = guestFavoritesRepository.listFavoriteItems(userId, venueId, limit + 1, before)
                val items = candidates.take(limit)
                val photoIds =
                    if (photos != null && !maintenancePolicy.active) {
                        photos.guestIds(items.map { MenuPhotoScope(it.venueId, it.itemId) })
                    } else {
                        emptyMap()
                    }
                val nextCursor =
                    if (candidates.size > limit) {
                        items.last().let { "${it.createdAt}@${it.itemId}" }
                    } else {
                        null
                    }
                call.respond(
                    GuestFavoriteItemsResponse(
                        items = items.map { it.toDto(photoIds[MenuPhotoScope(it.venueId, it.itemId)]) },
                        nextCursor = nextCursor,
                    ),
                )
            }

            post("/{itemId}") {
                val userId = call.requireUserId()
                val itemId = parseItemScopeId(call.pathParameters["itemId"], "itemId")
                val venueId = parseItemScopeId(call.request.queryParameters["venueId"], "venueId")
                val added =
                    guestFavoritesRepository.addItemFavorite(
                        userId = userId,
                        venueId = venueId,
                        menuItemId = itemId,
                    )
                if (!added) {
                    throw NotFoundException()
                }
                call.respond(GuestFavoriteMutationResponse(ok = true))
            }

            delete("/{itemId}") {
                val userId = call.requireUserId()
                val itemId = parseItemScopeId(call.pathParameters["itemId"], "itemId")
                guestFavoritesRepository.removeItemFavorite(userId = userId, menuItemId = itemId)
                call.respond(GuestFavoriteMutationResponse(ok = true))
            }
        }
    }
}

private fun parsePathId(
    raw: String?,
    name: String,
): Long = raw?.toLongOrNull() ?: throw InvalidInputException("$name must be a number")

private fun parseItemScopeId(
    raw: String?,
    field: String,
): Long = raw?.toLongOrNull()?.takeIf { it > 0 } ?: throw InvalidInputException("$field must be a positive number")

private fun parseFavoriteItemCursor(raw: String): FavoriteItemCursor {
    val parts = raw.split('@', limit = 2)
    val itemId = parts.getOrNull(1)?.toLongOrNull()?.takeIf { it > 0 }
    val createdAt = runCatching { Instant.parse(parts.first()) }.getOrNull()
    if (itemId == null || createdAt == null) throw InvalidInputException("Invalid favorites cursor")
    return FavoriteItemCursor(createdAt, itemId)
}

private fun parseFavoritesLimit(raw: String?): Int =
    raw
        ?.toIntOrNull()
        ?.takeIf { it in 1..50 }
        ?: 50

private fun FavoriteVenue.toDto(): GuestFavoriteVenueDto =
    GuestFavoriteVenueDto(
        venueId = venueId,
        name = name,
        city = city,
        address = address,
    )

private fun FavoriteMenuItem.toDto(photoId: String?): GuestFavoriteItemDto =
    GuestFavoriteItemDto(
        itemId = itemId,
        venueId = venueId,
        categoryId = categoryId,
        name = name,
        priceMinor = priceMinor,
        currency = currency,
        venueName = venueName,
        photoId = photoId,
    )
