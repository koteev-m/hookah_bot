package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.miniapp.guest.api.GuestTodayStaffDto
import com.hookah.platform.backend.miniapp.guest.api.GuestVenueDateExceptionDto
import com.hookah.platform.backend.miniapp.guest.api.GuestVenueScheduleDayDto
import com.hookah.platform.backend.miniapp.guest.api.VenueTodayScheduleDto
import com.hookah.platform.backend.miniapp.guest.db.GuestMenuRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestVenueRepository
import com.hookah.platform.backend.miniapp.guest.db.VenueShort
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.brandingImageId
import com.hookah.platform.backend.miniapp.venue.brandingKind
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.MenuPhotoScope
import com.hookah.platform.backend.miniapp.venue.media.VenueBrandingService
import com.hookah.platform.backend.miniapp.venue.menu.menuPhotoScope
import com.hookah.platform.backend.miniapp.venue.menu.photoId
import com.hookah.platform.backend.miniapp.venue.menu.respondMenuPhoto
import com.hookah.platform.backend.miniapp.venue.respondBrandingImage
import com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoService
import com.hookah.platform.backend.venue.links.PublicCardAddress
import com.hookah.platform.backend.venue.links.VenuePublicLinkConfig
import com.hookah.platform.backend.venue.links.VenuePublicLinksRepository
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import kotlinx.serialization.Serializable

@Serializable
private data class PublicBranding(
    val accent: String,
    val cropX: Int,
    val cropY: Int,
    val logoId: String?,
    val coverId: String?,
)

@Serializable
private data class PublicStaff(
    val displayName: String,
    val roleLabel: String?,
    val bio: String?,
    val tags: List<String>,
    val photoUrl: String?,
)

@Serializable
private data class PublicVenue(
    val id: Long,
    val name: String,
    val slug: String,
    val city: String?,
    val displayAddress: String?,
    val cardDescription: String?,
    val todaySchedule: VenueTodayScheduleDto,
    val branding: PublicBranding?,
    val routeUrl: String? = null,
    val guestContact: String? = null,
    val timezone: String? = null,
    val weeklyHours: List<GuestVenueScheduleDayDto> = emptyList(),
    val dateExceptions: List<GuestVenueDateExceptionDto> = emptyList(),
    val todayStaff: List<PublicStaff> = emptyList(),
    val publicUrl: String? = null,
    val telegramUrl: String? = null,
)

@Serializable
private data class PublicCatalog(val venues: List<PublicVenue>)

@Serializable
private data class PublicDetail(val venue: PublicVenue)

private const val PUBLIC_VENUES = "/api/public/venues"
private const val PUBLIC_CARD = "$PUBLIC_VENUES/{slug}"

private fun GuestTodayStaffDto.publicPhotoId(): String? = photoUrl?.substringAfterLast('/')

// PostgreSQL LOWER under LC_CTYPE=C leaves Cyrillic unchanged. Match only already-listed rows on the JVM.
private fun VenueShort.matchesPublicSearch(
    query: String?,
    cityFilter: String?,
): Boolean {
    if (cityFilter != null && city?.contains(cityFilter, ignoreCase = true) != true) return false
    if (query == null) return true
    return listOfNotNull(name, city, address, formattedAddress).any { it.contains(query, ignoreCase = true) }
}

// Deliberately separate from authenticated Guest routes. Browsing never creates an actor or a visit.
internal fun Route.publicGuestRoutes(
    venues: GuestVenueRepository,
    menus: GuestMenuRepository,
    reads: GuestVenueReadService,
    subscriptions: SubscriptionRepository,
    links: VenuePublicLinksRepository,
    config: VenuePublicLinkConfig?,
    browserOrigin: String?,
    photos: MenuItemPhotoService,
    branding: VenueBrandingService,
    maintenance: StagingMaintenancePolicy,
    staffPhotos: StaffPhotoService,
    abuse: MiniAppAbuseProtection,
) {
    val limits = MiniAppAbuseProtection()

    fun ApplicationCall.beginRead(image: Boolean = false) {
        if (!image) response.header(HttpHeaders.CacheControl, "private, no-store")
        if (maintenance.active) throw NotFoundException()
        enforceMiniAppRateLimit(this, limits.tryAuthPreValidation(request.local.remoteHost))
    }

    suspend fun resolve(key: String?): VenueShort {
        val id =
            if (key != null && key.startsWith("~")) {
                val fallback = key.drop(1).toLongOrNull()?.takeIf { it > 0 } ?: throw NotFoundException()
                if (links.publicCards(listOf(fallback))[fallback]?.slug != key) throw NotFoundException()
                fallback
            } else {
                key?.let { links.resolveSlug(it) } ?: throw NotFoundException()
            }
        return ensureGuestBrowseAvailableReadOnly(id, venues, subscriptions)
    }

    fun VenueShort.summary(
        card: PublicCardAddress,
        today: VenueTodayScheduleDto,
    ): PublicVenue {
        val brand =
            if (branding.enabled && card.accent != null) {
                PublicBranding(
                    card.accent,
                    card.cropX,
                    card.cropY,
                    card.logoId?.takeIf { photos.available },
                    card.coverId?.takeIf { photos.available },
                )
            } else {
                null
            }
        return PublicVenue(id, name, card.slug, city, displayAddress(), cardDescription, today, brand)
    }

    get(PUBLIC_VENUES) {
        call.beginRead()
        val query = normalizeCatalogFilter(call.request.queryParameters["q"], "q")
        val city = normalizeCatalogFilter(call.request.queryParameters["city"], "city")
        val rows = venues.listCatalogVenues().filter { it.matchesPublicSearch(query, city) }
        val ids = rows.map { it.id }
        val schedules = reads.getTodaySchedules(ids)
        val addresses = links.publicCards(ids)
        val catalog =
            rows.mapNotNull { venue ->
                val address = addresses[venue.id]?.takeIf { it.listed } ?: return@mapNotNull null
                venue.summary(address, schedules.getValue(venue.id))
            }
        call.respond(PublicCatalog(catalog))
    }

    get(PUBLIC_CARD) {
        call.beginRead()
        val key = call.pathParameters["slug"] ?: throw NotFoundException()
        val venue = resolve(key)
        val detail = reads.publicCard(venue)
        val card = links.publicCards(listOf(venue.id))[venue.id] ?: throw NotFoundException()
        if (key.startsWith("~") && card.slug != key) throw NotFoundException()
        val slug = card.slug
        val url =
            when {
                slug.startsWith("~") -> "${browserOrigin ?: config?.appOrigin.orEmpty()}/miniapp/web.html#/v/$slug"
                config != null -> config.publicUrl(venue.id, slug)
                else -> "${browserOrigin.orEmpty()}/v/$slug"
            }
        val staff =
            detail.todayStaff.map {
                val url = it.publicPhotoId()?.let { photo -> "$PUBLIC_VENUES/$slug/staff/photos/$photo" }
                PublicStaff(it.displayName, it.roleLabel, it.bio, it.tags, url)
            }
        val result =
            venue.summary(card, checkNotNull(detail.todaySchedule)).copy(
                timezone = detail.timezone,
                guestContact = detail.guestContact,
                routeUrl = detail.routeUrl,
                weeklyHours = detail.weeklyHours,
                dateExceptions = detail.dateExceptions,
                todayStaff = staff,
                publicUrl = url,
                telegramUrl = config?.telegramUrl(venue.id),
            )
        call.respond(PublicDetail(result))
    }

    get("$PUBLIC_CARD/menu") {
        call.beginRead()
        val slug = call.pathParameters["slug"]
        val venue = resolve(slug)
        val menu = menus.getMenu(venue.id)
        val scopes = menu.categories.flatMap { category -> category.items.map { MenuPhotoScope(venue.id, it.id) } }
        val ids = photos.guestIds(scopes).mapKeys { it.key.item }
        resolve(slug)
        call.respond(menu.toResponse(ids))
    }

    get("$PUBLIC_CARD/branding/{kind}/{imageId}") {
        call.beginRead(image = true)
        val slug = call.pathParameters["slug"]
        val venue = resolve(slug)
        call.respondBrandingImage(
            branding.bytes(venue.id, call.brandingKind(), call.brandingImageId()) { resolve(slug) },
        )
    }

    get("$PUBLIC_CARD/staff/photos/{photoId}") {
        call.beginRead()
        enforceMiniAppRateLimit(call, abuse.tryInfoMediaPublicRead())
        val slug = call.pathParameters["slug"]
        val venue = resolve(slug)
        val photo = call.pathParameters["photoId"] ?: throw NotFoundException()
        val person =
            reads.getTodayStaff(venue.id).singleOrNull { it.publicPhotoId() == photo } ?: throw NotFoundException()
        val bytes = staffPhotos.guestBytes(venue.id, person.id, photo)
        resolve(slug)
        call.response.header("X-Content-Type-Options", "nosniff")
        call.respondBytes(bytes, ContentType.Image.JPEG)
    }

    val photoPath = "$PUBLIC_CARD/menu/items/{itemId}/photo/{photoId}"
    for (path in listOf(photoPath, "$photoPath/thumbnail")) {
        get(path) {
            call.beginRead(image = true)
            val slug = call.pathParameters["slug"]
            val venue = resolve(slug)
            val scope = call.menuPhotoScope(venue.id)
            val file = photos.guestPhoto(scope, call.photoId(), thumbnail = path != photoPath).file
            resolve(slug)
            call.respondMenuPhoto(file ?: throw NotFoundException())
        }
    }
}
