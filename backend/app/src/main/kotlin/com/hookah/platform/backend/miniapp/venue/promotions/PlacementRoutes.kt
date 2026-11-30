package com.hookah.platform.backend.miniapp.venue.promotions

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.resolveVenueRole
import com.hookah.platform.backend.platform.PlatformConfig
import com.hookah.platform.backend.platform.requirePlatformOwner
import com.hookah.platform.backend.telegram.db.PlacementAction
import com.hookah.platform.backend.telegram.db.PlacementApproval
import com.hookah.platform.backend.telegram.db.PlacementBucket
import com.hookah.platform.backend.telegram.db.PlacementDecision
import com.hookah.platform.backend.telegram.db.PlacementKind
import com.hookah.platform.backend.telegram.db.PromotionPlacement
import com.hookah.platform.backend.telegram.db.PromotionPlacementRepository
import com.hookah.platform.backend.telegram.db.PromotionPlacementStatus
import com.hookah.platform.backend.telegram.db.PromotionPlacementSurface
import com.hookah.platform.backend.telegram.db.PromotionVenuePlacement
import com.hookah.platform.backend.telegram.db.PromotionVenuePlacementRepository
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.telegram.db.allowedActions
import com.hookah.platform.backend.telegram.db.managementBucket
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.RoutingCall
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.LocalDate
import java.util.Locale

@Serializable
private data class PlacementResponse(
    val id: Long,
    val kind: String,
    val venueId: Long,
    val venueName: String,
    val promotionId: Long? = null,
    val promotionTitle: String? = null,
    val surface: String,
    val status: String,
    val bucket: String,
    val startsAt: String?,
    val endsAt: String?,
    val createdAt: String,
    val allowedActions: List<String>,
    val scheduled: Boolean,
    val timezone: String,
    val requester: PlacementRequester? = null,
    val activePromotionsCount: Int? = null,
    val rejectedReason: String? = null,
)

@Serializable
private data class PlacementRequester(
    val name: String? = null,
    val username: String? = null,
    val role: String? = null,
)

@Serializable
private data class EligiblePromotion(val id: Long, val title: String)

@Serializable
private data class PlacementList(
    val items: List<PlacementResponse>,
    val eligiblePromotions: List<EligiblePromotion>? = null,
)

internal fun Route.placementRoutes(
    venueAccess: VenueAccessRepository,
    platform: PlatformConfig,
    promotions: PromotionPlacementRepository,
    venues: PromotionVenuePlacementRepository,
    settings: VenueSettingsRepository,
) {
    val service = PlacementService(promotions, venues, settings)
    route("/venue/{venueId}/placements") {
        get {
            val venueId = call.positivePathId("venueId")
            requirePlacementVenueAccess(venueAccess, call.requireUserId(), venueId)
            call.respond(service.list(venueId, call.placementBuckets()))
        }
        post {
            val venueId = call.positivePathId("venueId")
            val userId = call.requireUserId()
            requirePlacementVenueAccess(venueAccess, userId, venueId)
            val body = call.receive<JsonObject>()
            val kind = requirePlacementEnum<PlacementKind>(body.requireText("kind"))
            val surface = requirePlacementEnum<PromotionPlacementSurface>(body.requireText("surface"))
            val placement =
                when (kind) {
                    PlacementKind.PROMOTION -> {
                        body.requireFields("kind", "surface", "promotionId")
                        val promotionId = body.requirePositiveId("promotionId")
                        promotions.createRequest(promotionId, venueId, surface, userId)?.response(platform = false)
                    }
                    PlacementKind.VENUE -> {
                        body.requireFields("kind", "surface")
                        requireVenueTopSurface(surface)
                        venues.createRequest(venueId, userId)?.response(platform = false)
                    }
                } ?: throw NotFoundException()
            call.respond(service.inVenueTime(placement))
        }
    }
    route("/platform/placements") {
        get {
            call.requirePlatformOwner(platform)
            call.respond(service.list(venueId = null, call.placementBuckets()))
        }
        post("/{kind}/{id}/moderate") {
            val actor = call.requirePlatformOwner(platform)
            val kind = requirePlacementEnum<PlacementKind>(call.pathParameters["kind"])
            val id = call.positivePathId("id")
            val body = call.receive<JsonObject>()
            val action = requirePlacementEnum<PlacementAction>(body.requireText("action"))
            val decision =
                if (action == PlacementAction.APPROVE) {
                    PlacementDecision(action, actor, approval = body.approval(kind))
                } else {
                    body.requireFields("action")
                    PlacementDecision(action, actor)
                }
            call.respond(service.inVenueTime(service.moderate(kind, id, decision)))
        }
    }
}

private class PlacementService(
    val promotions: PromotionPlacementRepository,
    val venues: PromotionVenuePlacementRepository,
    val settings: VenueSettingsRepository,
) {
    suspend fun inVenueTime(placement: PlacementResponse): PlacementResponse =
        placement.copy(timezone = settings.resolveZoneId(placement.venueId).id)

    suspend fun list(
        venueId: Long?,
        buckets: List<PlacementBucket>,
    ): PlacementList {
        val now = Instant.now()
        val platform = venueId == null
        val items =
            buckets.flatMap { bucket ->
                val status =
                    if (bucket == PlacementBucket.PENDING) {
                        PromotionPlacementStatus.PENDING
                    } else {
                        PromotionPlacementStatus.ACTIVE
                    }
                val banner =
                    if (venueId == null) {
                        when (bucket) {
                            PlacementBucket.PENDING -> promotions.listPending()
                            PlacementBucket.ACTIVE -> promotions.listActiveForPlatformManagement(now = now)
                            PlacementBucket.FINISHED -> promotions.listFinishedForPlatformManagement(now = now)
                        }
                    } else if (bucket == PlacementBucket.FINISHED) {
                        promotions.listFinishedForVenueManagement(venueId, now = now)
                    } else {
                        promotions.listForVenueManagement(venueId, status, now = now)
                    }
                val top =
                    if (venueId == null) {
                        when (bucket) {
                            PlacementBucket.PENDING -> venues.listPendingForPlatform()
                            PlacementBucket.ACTIVE -> venues.listActiveForPlatformManagement(now = now)
                            PlacementBucket.FINISHED -> venues.listFinishedForPlatformManagement(now = now)
                        }
                    } else if (bucket == PlacementBucket.FINISHED) {
                        venues.listFinishedForVenueManagement(venueId, now = now)
                    } else {
                        venues.listForVenueManagement(venueId, status, now = now)
                    }
                (banner.map { it.response(platform, now) } + top.map { it.response(platform, now) })
                    .sortedByDescending { Instant.parse(it.createdAt) }
            }
        val eligible =
            venueId?.let {
                promotions.listEligibleBanners(it).map { (id, title) -> EligiblePromotion(id, title) }
            }
        val zones = settings.resolveZoneIds(items.map { it.venueId })
        return PlacementList(
            items.map { it.copy(timezone = checkNotNull(zones[it.venueId]).id) },
            eligible,
        )
    }

    suspend fun moderate(
        kind: PlacementKind,
        id: Long,
        decision: PlacementDecision,
    ): PlacementResponse =
        when (kind) {
            PlacementKind.PROMOTION -> promotions.moderate(id, decision)?.value?.response(platform = true)
            PlacementKind.VENUE -> venues.moderate(id, decision)?.value?.response(platform = true)
        } ?: throw NotFoundException()
}

private suspend fun requirePlacementVenueAccess(
    venueAccess: VenueAccessRepository,
    actorId: Long,
    venueId: Long,
) {
    if (resolveVenueRole(venueAccess, actorId, venueId) !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) {
        throw ForbiddenException()
    }
}

private fun requireVenueTopSurface(surface: PromotionPlacementSurface) {
    if (surface != PromotionPlacementSurface.GLOBAL_PROMOTIONS_TOP) {
        throw InvalidInputException("Для заведения доступен только общий раздел акций.")
    }
}

private fun RoutingCall.positivePathId(field: String): Long =
    pathParameters[field]?.toLongOrNull()?.takeIf { it > 0 }
        ?: throw InvalidInputException("Некорректный идентификатор.")

private fun RoutingCall.placementBuckets(): List<PlacementBucket> =
    request.queryParameters["bucket"]?.let { listOf(requirePlacementEnum<PlacementBucket>(it)) }
        ?: PlacementBucket.entries

private inline fun <reified E : Enum<E>> requirePlacementEnum(raw: String?): E =
    enumValues<E>().firstOrNull { it.name == raw } ?: throw InvalidInputException("Некорректный параметр размещения.")

private fun JsonObject.requireFields(vararg fields: String) {
    if (keys != fields.toSet()) throw InvalidInputException("Переданы неподдерживаемые поля размещения.")
}

private fun JsonObject.requireText(field: String): String =
    (this[field] as? JsonPrimitive)?.takeIf { it.isString }?.content
        ?: throw InvalidInputException("Укажите $field.")

private fun JsonObject.requirePositiveId(field: String): Long =
    (this[field] as? JsonPrimitive)?.takeUnless { it.isString }?.content?.toLongOrNull()?.takeIf { it > 0 }
        ?: throw InvalidInputException("Укажите идентификатор акции.")

private fun JsonObject.approval(kind: PlacementKind): PlacementApproval {
    if ("durationDays" in this) {
        requireFields("action", "durationDays")
        val days = requirePositiveId("durationDays")
        if (days !in setOf(1L, 7L, 30L)) throw InvalidInputException("Выберите 1, 7 или 30 дней.")
        return PlacementApproval.Preset(days)
    }
    val end = requireLocalDate("endDate")
    val start =
        when (kind) {
            PlacementKind.PROMOTION -> {
                requireFields("action", "endDate")
                null
            }
            PlacementKind.VENUE -> {
                requireFields("action", "startDate", "endDate")
                requireLocalDate("startDate").also {
                    if (end <= it) throw InvalidInputException("Дата окончания должна быть позже даты начала.")
                }
            }
        }
    return PlacementApproval.Dates(start, end)
}

private fun JsonObject.requireLocalDate(field: String): LocalDate =
    runCatching { LocalDate.parse(requireText(field)) }.getOrNull()?.takeIf { it.year in 1..9999 }
        ?: throw InvalidInputException("Укажите дату размещения в формате ГГГГ-ММ-ДД.")

private fun PromotionPlacement.response(
    platform: Boolean,
    now: Instant = Instant.now(),
): PlacementResponse {
    val bucket = status.managementBucket(endsAt, now)
    return PlacementResponse(
        id = id,
        kind = PlacementKind.PROMOTION.name,
        venueId = venueId,
        venueName = venueName,
        promotionId = promotionId,
        promotionTitle = promotionTitle,
        surface = surface.dbValue,
        status = status.dbValue,
        bucket = bucket.name,
        startsAt = startsAt?.toString(),
        endsAt = endsAt?.toString(),
        createdAt = createdAt.toString(),
        allowedActions = if (platform) bucket.allowedActions().map { it.name } else emptyList(),
        scheduled = bucket == PlacementBucket.ACTIVE && startsAt?.let { it > now } == true,
        timezone = VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE,
        rejectedReason = rejectedReason,
    )
}

private fun PromotionVenuePlacement.response(
    platform: Boolean,
    now: Instant = Instant.now(),
): PlacementResponse {
    val bucket = status.managementBucket(endsAt, now)
    return PlacementResponse(
        id = id,
        kind = PlacementKind.VENUE.name,
        venueId = venueId,
        venueName = venueName,
        surface = surface.dbValue,
        status = status.dbValue,
        bucket = bucket.name,
        startsAt = startsAt?.toString(),
        endsAt = endsAt?.toString(),
        createdAt = createdAt.toString(),
        allowedActions = if (platform) bucket.allowedActions().map { it.name } else emptyList(),
        scheduled = bucket == PlacementBucket.ACTIVE && startsAt?.let { it > now } == true,
        timezone = VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE,
        requester = if (platform) requester() else null,
        activePromotionsCount = activePromotionsCount,
        rejectedReason = rejectedReason,
    )
}

private val safeTelegramUsername = Regex("[A-Za-z0-9_]{1,32}")

private fun PromotionVenuePlacement.requester(): PlacementRequester =
    PlacementRequester(
        name = listOfNotNull(requesterFirstName, requesterLastName).joinToString(" ").trim().takeIf(String::isNotBlank),
        username = requesterUsername?.trim()?.removePrefix("@")?.takeIf(safeTelegramUsername::matches),
        role =
            requesterVenueRole?.trim()?.uppercase(
                Locale.ROOT,
            )?.takeIf { it in setOf("OWNER", "ADMIN", "MANAGER", "STAFF") },
    )
