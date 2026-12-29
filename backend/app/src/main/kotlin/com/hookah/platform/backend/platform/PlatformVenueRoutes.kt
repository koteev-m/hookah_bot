package com.hookah.platform.backend.platform

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.security.throwMiniAppRateLimited
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenueStatus
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteConfig
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteCreateResult
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.telegram.buildTelegramStartUrl
import io.ktor.http.HttpHeaders
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.put
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.LocalDate
import java.util.Locale

@Serializable
data class PlatformVenueListResponse(
    val venues: List<PlatformVenueSummaryDto>,
)

@Serializable
data class PlatformVenueSummaryDto(
    val id: Long,
    val name: String,
    val city: String? = null,
    val status: String,
    val createdAt: String,
    val ownersCount: Int,
    val owners: List<PlatformVenueOwnerDto> = emptyList(),
    val subscriptionSummary: PlatformSubscriptionSummaryDto?,
)

@Serializable
data class PlatformVenueCreateRequest(
    val name: String,
    val city: String? = null,
    val address: String? = null,
)

@Serializable
data class PlatformVenueResponse(
    val venue: PlatformVenueDetailDto,
)

@Serializable
data class PlatformVenueDetailResponse(
    val venue: PlatformVenueDetailDto,
    val owners: List<PlatformVenueOwnerDto>,
    val subscriptionSummary: PlatformSubscriptionSummaryDto?,
)

@Serializable
data class PlatformVenueDetailDto(
    val id: Long,
    val name: String,
    val city: String? = null,
    val address: String? = null,
    val guestContact: String? = null,
    val cardDescription: String? = null,
    val status: String,
    val createdAt: String,
    val deletedAt: String? = null,
)

@Serializable
data class PlatformVenueOwnerDto(
    val userId: Long,
    val role: String,
    val username: String? = null,
    val firstName: String? = null,
    val lastName: String? = null,
)

@Serializable
data class PlatformSubscriptionSummaryDto(
    val trialEndDate: String? = null,
    val paidStartDate: String? = null,
    val isPaid: Boolean? = null,
)

@Serializable
data class PlatformSubscriptionSettingsDto(
    val trialEndDate: String? = null,
    val paidStartDate: String? = null,
    val basePriceMinor: Int? = null,
    val priceOverrideMinor: Int? = null,
    val currency: String,
)

@Serializable
data class PlatformPriceScheduleItemDto(
    val effectiveFrom: String,
    val priceMinor: Int,
    val currency: String,
)

@Serializable
data class PlatformEffectivePriceDto(
    val priceMinor: Int,
    val currency: String,
)

@Serializable
data class PlatformSubscriptionSettingsResponse(
    val settings: PlatformSubscriptionSettingsDto,
    val schedule: List<PlatformPriceScheduleItemDto>,
    val effectivePriceToday: PlatformEffectivePriceDto? = null,
)

@Serializable
data class PlatformSubscriptionSettingsUpdateRequest(
    val trialEndDate: String? = null,
    val paidStartDate: String? = null,
    val basePriceMinor: Int? = null,
    val priceOverrideMinor: Int? = null,
    val currency: String? = null,
)

@Serializable
data class PlatformPriceScheduleUpdateRequest(
    val items: List<PlatformPriceScheduleItemInput>,
)

@Serializable
data class PlatformPriceScheduleItemInput(
    val effectiveFrom: String,
    val priceMinor: Int,
    val currency: String,
)

@Serializable
data class PlatformPriceScheduleResponse(
    val items: List<PlatformPriceScheduleItemDto>,
)

@Serializable
data class PlatformVenueStatusChangeRequest(
    val action: String,
)

@Serializable
data class PlatformOwnerAssignRequest(
    val userId: Long,
    val role: String? = null,
)

@Serializable
data class PlatformOwnerAssignResponse(
    val ok: Boolean,
    val alreadyMember: Boolean,
    val role: String,
)

@Serializable
data class PlatformOwnerRevokeResponse(
    val ok: Boolean,
    val revokedUserId: Long,
    val previousRole: String,
    val remainingOwnersCount: Int,
)

@Serializable
data class PlatformOwnerInviteRequest(
    val ttlSeconds: Long? = null,
)

@Serializable
data class PlatformOwnerInviteResponse(
    val code: String,
    val expiresAt: String,
    val instructions: String,
    val copyText: String,
    val deepLink: String?,
)

@Serializable
data class PlatformVenueOwnerAccountResponse(
    val account: PlatformVenueOwnerAccountDto,
    val quota: PlatformVenueOwnerQuotaDto,
)

@Serializable
data class PlatformVenueOwnerAccountDto(
    val id: Long,
    val primaryOwnerUserId: Long,
    val allowedVenuesCount: Int,
    val notes: String? = null,
    val commercialNote: String? = null,
    val createdAt: String,
    val updatedAt: String,
    val updatedByUserId: Long? = null,
)

@Serializable
data class PlatformVenueOwnerQuotaDto(
    val usedVenuesCount: Int,
    val availableVenuesCount: Int,
)

@Serializable
data class PlatformVenueOwnerQuotaUpdateRequest(
    val allowedVenuesCount: Int,
    val notes: String? = null,
    val commercialNote: String? = null,
)

internal fun Route.platformVenueRoutes(
    platformConfig: PlatformConfig,
    venueRepository: PlatformVenueRepository,
    auditLogRepository: AuditLogRepository,
    subscriptionSettingsRepository: PlatformSubscriptionSettingsRepository,
    platformVenueMemberRepository: PlatformVenueMemberRepository,
    venueOwnerAccountRepository: VenueOwnerAccountRepository = VenueOwnerAccountRepository(null),
    staffInviteRepository: StaffInviteRepository,
    staffInviteConfig: StaffInviteConfig,
    abuseProtection: MiniAppAbuseProtection,
    telegramBotUsername: String? = null,
) {
    val logger = org.slf4j.LoggerFactory.getLogger("PlatformVenueRoutes")
    route("/platform/venues") {
        get {
            call.requirePlatformOwner(platformConfig)
            val statusRaw = call.request.queryParameters["status"]
            val subscriptionRaw = call.request.queryParameters["subscription"]
            val query = call.request.queryParameters["q"]
            val limit = call.request.queryParameters["limit"]?.toIntOrNull()?.coerceIn(1, 200) ?: 50
            val offset = call.request.queryParameters["offset"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0

            val status =
                when (statusRaw?.trim()?.lowercase()) {
                    null, "", "any" -> null
                    else ->
                        VenueStatus.fromDb(statusRaw)
                            ?: throw InvalidInputException(
                                "status must be one of: DRAFT, PUBLISHED, HIDDEN, PAUSED, " +
                                    "SUSPENDED, ARCHIVED, DELETED, any",
                            )
                }
            val subscriptionFilter =
                when (subscriptionRaw?.trim()?.lowercase()) {
                    null, "", "any" -> null
                    "trial_active" -> SubscriptionFilter.TRIAL_ACTIVE
                    "paid" -> SubscriptionFilter.PAID
                    "none" -> SubscriptionFilter.NONE
                    else -> throw InvalidInputException("subscription must be one of: trial_active, paid, none, any")
                }

            val venues =
                venueRepository.listVenues(
                    PlatformVenueFilter(
                        status = status,
                        subscriptionFilter = subscriptionFilter,
                        query = query,
                        limit = limit,
                        offset = offset,
                    ),
                )
            val ownersByVenue = venueRepository.listOwnersForVenues(venues.map { it.id })
            call.respond(
                PlatformVenueListResponse(
                    venues =
                        venues.map { venue ->
                            venue.toSummaryDto(ownersByVenue[venue.id].orEmpty())
                        },
                ),
            )
        }

        post {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val request = call.receive<PlatformVenueCreateRequest>()
            val name = request.name.trim()
            if (name.isEmpty()) {
                throw InvalidInputException("name is required")
            }
            val created =
                venueRepository.createVenue(
                    name = name,
                    city = request.city?.trim().orEmpty().ifBlank { null },
                    address = request.address?.trim().orEmpty().ifBlank { null },
                )
            auditLogRepository.appendJson(
                actorUserId = actorUserId,
                action = "VENUE_CREATE",
                entityType = "venue",
                entityId = created.id,
                payload =
                    buildJsonObject {
                        put("venueId", created.id)
                        put("status", created.status.dbValue)
                    },
            )
            call.respond(PlatformVenueResponse(venue = created.toDetailDto()))
        }

        get("/{venueId}") {
            call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val venue = venueRepository.getVenueDetail(venueId) ?: throw NotFoundException()
            val owners = venueRepository.listOwners(venueId)
            val subscriptionSummary = venueRepository.getSubscriptionSummary(venueId)
            call.respond(
                PlatformVenueDetailResponse(
                    venue = venue.toDetailDto(),
                    owners = owners.map { it.toOwnerDto() },
                    subscriptionSummary = subscriptionSummary?.toDto(),
                ),
            )
        }

        get("/{venueId}/history") {
            call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()?.takeIf { it > 0 }
                    ?: throw InvalidInputException("venueId must be a positive number")
            val beforeId =
                call.request.queryParameters["beforeId"]?.let {
                    it.toLongOrNull()?.takeIf { id -> id > 0 }
                        ?: throw InvalidInputException("beforeId must be a positive number")
                }
            venueRepository.getVenueDetail(venueId) ?: throw NotFoundException()
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            call.respond(venueRepository.history.list(venueId, beforeId))
        }

        get("/{venueId}/subscription") {
            call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val snapshot =
                subscriptionSettingsRepository.getSubscriptionSnapshot(venueId)
                    ?: throw NotFoundException()
            call.respond(snapshot.toResponse())
        }

        put("/{venueId}/subscription") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val payload = call.receive<PlatformSubscriptionSettingsUpdateRequest>()
            val update = payload.toUpdate()
            val existingSnapshot =
                subscriptionSettingsRepository.getSubscriptionSnapshot(venueId)
                    ?: throw NotFoundException()
            val resolvedSettings = applySettingsUpdate(existingSnapshot.settings, update)
            update.basePriceMinor?.let { validatePrice(it, "basePriceMinor") }
            update.priceOverrideMinor?.let { validatePrice(it, "priceOverrideMinor") }
            validateSubscriptionSettings(resolvedSettings)
            val updated =
                subscriptionSettingsRepository.updateSettings(venueId, update, actorUserId)
                    ?: throw NotFoundException()
            val snapshot =
                subscriptionSettingsRepository.getSubscriptionSnapshot(venueId)
                    ?: PlatformSubscriptionSnapshot(updated, emptyList(), null)
            auditLogRepository.appendJson(
                actorUserId = actorUserId,
                action = "VENUE_SUBSCRIPTION_UPDATE",
                entityType = "venue",
                entityId = venueId,
                payload =
                    buildJsonObject {
                        put("venueId", venueId)
                    },
            )
            call.respond(snapshot.toResponse())
        }

        put("/{venueId}/price-schedule") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val payload = call.receive<PlatformPriceScheduleUpdateRequest>()
            val items = parseScheduleItems(venueId, payload)
            validateScheduleItems(items)
            val saved =
                subscriptionSettingsRepository.replaceSchedule(venueId, items, actorUserId)
                    ?: throw NotFoundException()
            val range = if (saved.isEmpty()) null else saved.first().effectiveFrom to saved.last().effectiveFrom
            auditLogRepository.appendJson(
                actorUserId = actorUserId,
                action = "VENUE_PRICE_SCHEDULE_UPDATE",
                entityType = "venue",
                entityId = venueId,
                payload =
                    buildJsonObject {
                        put("venueId", venueId)
                        put("count", saved.size)
                        if (range != null) {
                            put("from", range.first.toString())
                            put("to", range.second.toString())
                        }
                    },
            )
            call.respond(PlatformPriceScheduleResponse(items = saved.map { it.toDto() }))
        }

        post("/{venueId}/status") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val request = call.receive<PlatformVenueStatusChangeRequest>()
            val action =
                VenueStatusAction.fromWire(request.action)
                    ?: throw InvalidInputException(
                        "action must be one of: publish, hide, pause, suspend, archive, delete",
                    )

            when (val result = venueRepository.updateStatus(venueId, action)) {
                is VenueStatusChangeResult.Success -> {
                    auditLogRepository.appendJson(
                        actorUserId = actorUserId,
                        action = "VENUE_STATUS_CHANGE",
                        entityType = "venue",
                        entityId = venueId,
                        payload =
                            buildJsonObject {
                                put("action", action.wire)
                                put("fromStatus", result.fromStatus.dbValue)
                                put("toStatus", result.toStatus.dbValue)
                                put("at", Instant.now().toString())
                            },
                    )
                    call.respond(PlatformVenueResponse(venue = result.venue.toDetailDto()))
                }
                VenueStatusChangeResult.NotFound -> throw NotFoundException()
                VenueStatusChangeResult.InvalidTransition -> throw InvalidInputException("Invalid status transition")
                VenueStatusChangeResult.MissingOwner -> throw InvalidInputException(
                    "Venue must have at least one owner before publishing",
                )
                VenueStatusChangeResult.AlreadyDeleted -> throw InvalidInputException("Venue already deleted")
                VenueStatusChangeResult.DatabaseError ->
                    throw com.hookah.platform.backend.api.DatabaseUnavailableException()
            }
        }

        post("/{venueId}/owners") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val request = call.receive<PlatformOwnerAssignRequest>()
            val role = parseOwnerRole(request.role)
            when (
                val result =
                    platformVenueMemberRepository.assignOwner(
                        venueId = venueId,
                        userId = request.userId,
                        role = role,
                        invitedByUserId = actorUserId,
                        venueOwnerAccountRepository = venueOwnerAccountRepository,
                        enforceQuota = true,
                    )
            ) {
                is PlatformOwnerAssignmentResult.Success -> {
                    auditLogRepository.appendJson(
                        actorUserId = actorUserId,
                        action = "VENUE_OWNER_ASSIGN",
                        entityType = "venue",
                        entityId = venueId,
                        payload =
                            buildJsonObject {
                                put("venueId", venueId)
                                put("userId", request.userId)
                                put("role", role)
                            },
                    )
                    call.respond(
                        PlatformOwnerAssignResponse(
                            ok = true,
                            alreadyMember = result.alreadyMember,
                            role = result.member.role,
                        ),
                    )
                }
                is PlatformOwnerAssignmentResult.QuotaExceeded -> throw InvalidInputException(
                    "Venue owner quota exceeded: used ${result.summary.usedVenuesCount} of " +
                        "${result.summary.account.allowedVenuesCount}",
                )
                PlatformOwnerAssignmentResult.OwnerAccountMismatch -> throw InvalidInputException(
                    "Venue is already linked to another owner account",
                )
                PlatformOwnerAssignmentResult.NotFound -> throw NotFoundException()
                PlatformOwnerAssignmentResult.DatabaseError ->
                    throw com.hookah.platform.backend.api.DatabaseUnavailableException()
            }
        }

        post("/{venueId}/owners/{userId}/revoke") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val revokedUserId =
                call.parameters["userId"]?.toLongOrNull()
                    ?: throw InvalidInputException("userId must be a number")
            when (
                val result =
                    platformVenueMemberRepository.revokeOwner(
                        venueId = venueId,
                        userId = revokedUserId,
                        actorUserId = actorUserId,
                    )
            ) {
                is PlatformOwnerRevokeResult.Success -> {
                    val timestamp = Instant.now().toString()
                    runCatching {
                        auditLogRepository.appendJson(
                            actorUserId = actorUserId,
                            action = "VENUE_OWNER_REVOKE",
                            entityType = "venue",
                            entityId = venueId,
                            payload =
                                buildJsonObject {
                                    put("actorUserId", actorUserId)
                                    put("venueId", venueId)
                                    put("revokedUserId", revokedUserId)
                                    put("previousRole", result.revokedMember.role)
                                    put("remainingOwnersCount", result.remainingOwnersCount)
                                    put("timestamp", timestamp)
                                },
                        )
                    }.onFailure { error ->
                        logger.warn(
                            "Failed to append owner revoke audit error_type={}",
                            error::class.simpleName ?: "unknown",
                        )
                    }
                    call.respond(
                        PlatformOwnerRevokeResponse(
                            ok = true,
                            revokedUserId = revokedUserId,
                            previousRole = result.revokedMember.role,
                            remainingOwnersCount = result.remainingOwnersCount,
                        ),
                    )
                }
                PlatformOwnerRevokeResult.NotFound -> throw NotFoundException()
                PlatformOwnerRevokeResult.NotOwner -> throw InvalidInputException("User is not an active venue owner")
                PlatformOwnerRevokeResult.LastOwner -> throw InvalidInputException(
                    "Cannot revoke the last venue owner",
                )
                PlatformOwnerRevokeResult.DatabaseError ->
                    throw com.hookah.platform.backend.api.DatabaseUnavailableException()
            }
        }

        post("/{venueId}/owner-invite") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val venueId =
                call.parameters["venueId"]?.toLongOrNull()
                    ?: throw InvalidInputException("venueId must be a number")
            val request = call.receive<PlatformOwnerInviteRequest>()
            val ttlSeconds = resolveInviteTtl(request.ttlSeconds, staffInviteConfig)
            enforceMiniAppRateLimit(
                call,
                abuseProtection.tryInviteCreate(actorUserId, venueId),
            )
            val result =
                when (
                    val createResult =
                        staffInviteRepository.createBoundedInvite(
                            venueId = venueId,
                            createdByUserId = actorUserId,
                            role = "OWNER",
                            ttlSeconds = ttlSeconds,
                            maxActivePendingPerVenueRole =
                                abuseProtection.maxActivePendingInvitesPerVenueRole,
                            auditLogRepository = auditLogRepository,
                        )
                ) {
                    is StaffInviteCreateResult.Success -> createResult.invite
                    is StaffInviteCreateResult.RateLimited ->
                        throwMiniAppRateLimited(call, createResult.retryAfterSeconds)
                    StaffInviteCreateResult.DatabaseError ->
                        throw com.hookah.platform.backend.api.DatabaseUnavailableException()
                }
            val startPayload = buildStaffInviteStartPayload(result.code)
            val deepLink =
                telegramBotUsername
                    ?.trim()
                    ?.removePrefix("@")
                    ?.takeIf { it.isNotBlank() }
                    ?.let { buildTelegramStartUrl(it, startPayload) }
            val copyText = deepLink ?: "/start $startPayload"
            call.respond(
                PlatformOwnerInviteResponse(
                    code = result.code,
                    expiresAt = result.expiresAt.toString(),
                    instructions =
                        "Передайте владельцу команду для бота: /start $startPayload.",
                    copyText = copyText,
                    deepLink = deepLink,
                ),
            )
        }
    }

    route("/platform/venue-owner-accounts") {
        get("/{ownerUserId}") {
            call.requirePlatformOwner(platformConfig)
            val ownerUserId =
                call.parameters["ownerUserId"]?.toLongOrNull()
                    ?: throw InvalidInputException("ownerUserId must be a number")
            val account = venueOwnerAccountRepository.findByOwner(ownerUserId) ?: throw NotFoundException()
            val summary = venueOwnerAccountRepository.getQuotaSummary(account.id) ?: throw NotFoundException()
            call.respond(summary.toResponse())
        }

        put("/{ownerUserId}/quota") {
            val actorUserId = call.requirePlatformOwner(platformConfig)
            val ownerUserId =
                call.parameters["ownerUserId"]?.toLongOrNull()
                    ?: throw InvalidInputException("ownerUserId must be a number")
            val request = call.receive<PlatformVenueOwnerQuotaUpdateRequest>()
            if (request.allowedVenuesCount < 0) {
                throw InvalidInputException("allowedVenuesCount must be >= 0")
            }
            val account =
                venueOwnerAccountRepository.getOrCreateForOwner(
                    userId = ownerUserId,
                    defaultLimit = request.allowedVenuesCount,
                    updatedByUserId = actorUserId,
                )
            val summary =
                venueOwnerAccountRepository.setAllowedVenuesCount(
                    ownerAccountId = account.id,
                    count = request.allowedVenuesCount,
                    updatedByUserId = actorUserId,
                    notes = request.notes?.trim().orEmpty().ifBlank { null },
                    commercialNote = request.commercialNote?.trim().orEmpty().ifBlank { null },
                ) ?: throw NotFoundException()
            auditLogRepository.appendJson(
                actorUserId = actorUserId,
                action = "VENUE_OWNER_QUOTA_UPDATE",
                entityType = "venue_owner_account",
                entityId = account.id,
                payload =
                    buildJsonObject {
                        put("ownerUserId", ownerUserId)
                        put("allowedVenuesCount", request.allowedVenuesCount)
                    },
            )
            call.respond(summary.toResponse())
        }
    }
}

private fun PlatformVenueSummary.toSummaryDto(owners: List<PlatformVenueOwner>): PlatformVenueSummaryDto =
    PlatformVenueSummaryDto(
        id = id,
        name = name,
        city = city,
        status = status.dbValue,
        createdAt = createdAt.toString(),
        ownersCount = owners.size,
        owners = owners.map { it.toOwnerDto() },
        subscriptionSummary = subscriptionSummary.toDto(),
    )

private fun PlatformVenueDetail.toDetailDto(): PlatformVenueDetailDto =
    PlatformVenueDetailDto(
        id = id,
        name = name,
        city = city,
        address = address,
        guestContact = guestContact,
        cardDescription = cardDescription,
        status = status.dbValue,
        createdAt = createdAt.toString(),
        deletedAt = deletedAt?.toString(),
    )

internal fun PlatformVenueOwner.toOwnerDto(): PlatformVenueOwnerDto =
    PlatformVenueOwnerDto(
        userId = userId,
        role = role,
        username = username,
        firstName = firstName,
        lastName = lastName,
    )

private fun PlatformSubscriptionSummary.toDto(): PlatformSubscriptionSummaryDto =
    PlatformSubscriptionSummaryDto(
        trialEndDate = trialEndDate?.toString(),
        paidStartDate = paidStartDate?.toString(),
        isPaid = isPaid,
    )

private fun VenueOwnerQuotaSummary.toResponse(): PlatformVenueOwnerAccountResponse =
    PlatformVenueOwnerAccountResponse(
        account =
            PlatformVenueOwnerAccountDto(
                id = account.id,
                primaryOwnerUserId = account.primaryOwnerUserId,
                allowedVenuesCount = account.allowedVenuesCount,
                notes = account.notes,
                commercialNote = account.commercialNote,
                createdAt = account.createdAt.toString(),
                updatedAt = account.updatedAt.toString(),
                updatedByUserId = account.updatedByUserId,
            ),
        quota =
            PlatformVenueOwnerQuotaDto(
                usedVenuesCount = usedVenuesCount,
                availableVenuesCount = availableVenuesCount,
            ),
    )

private fun PlatformSubscriptionSnapshot.toResponse(): PlatformSubscriptionSettingsResponse =
    PlatformSubscriptionSettingsResponse(
        settings = settings.toDto(),
        schedule = schedule.map { it.toDto() },
        effectivePriceToday = effectivePriceToday?.toDto(),
    )

private fun PlatformSubscriptionSettings.toDto(): PlatformSubscriptionSettingsDto =
    PlatformSubscriptionSettingsDto(
        trialEndDate = trialEndDate?.toString(),
        paidStartDate = paidStartDate?.toString(),
        basePriceMinor = basePriceMinor,
        priceOverrideMinor = priceOverrideMinor,
        currency = currency,
    )

private fun PlatformPriceScheduleItem.toDto(): PlatformPriceScheduleItemDto =
    PlatformPriceScheduleItemDto(
        effectiveFrom = effectiveFrom.toString(),
        priceMinor = priceMinor,
        currency = currency,
    )

private fun PlatformEffectivePrice.toDto(): PlatformEffectivePriceDto =
    PlatformEffectivePriceDto(
        priceMinor = priceMinor,
        currency = currency,
    )

private fun PlatformSubscriptionSettingsUpdateRequest.toUpdate():
    PlatformSubscriptionSettingsRepository.PlatformSubscriptionSettingsUpdate {
    val trialEnd = trialEndDate?.let { parseLocalDate(it, "trialEndDate") }
    val paidStart = paidStartDate?.let { parseLocalDate(it, "paidStartDate") }
    val normalizedCurrency = currency?.trim()?.uppercase(Locale.ROOT)?.takeIf { it.isNotBlank() }
    return PlatformSubscriptionSettingsRepository.PlatformSubscriptionSettingsUpdate(
        trialEndDate = trialEnd,
        paidStartDate = paidStart,
        basePriceMinor = basePriceMinor,
        priceOverrideMinor = priceOverrideMinor,
        currency = normalizedCurrency,
    )
}

private fun applySettingsUpdate(
    existing: PlatformSubscriptionSettings,
    update: PlatformSubscriptionSettingsRepository.PlatformSubscriptionSettingsUpdate,
): PlatformSubscriptionSettings {
    return PlatformSubscriptionSettings(
        venueId = existing.venueId,
        trialEndDate = update.trialEndDate ?: existing.trialEndDate,
        paidStartDate = update.paidStartDate ?: existing.paidStartDate,
        basePriceMinor = update.basePriceMinor ?: existing.basePriceMinor,
        priceOverrideMinor = update.priceOverrideMinor ?: existing.priceOverrideMinor,
        currency = update.currency ?: existing.currency,
    )
}

private fun parseScheduleItems(
    venueId: Long,
    payload: PlatformPriceScheduleUpdateRequest,
): List<PlatformPriceScheduleItem> {
    return payload.items.map { item ->
        val effectiveFrom = parseLocalDate(item.effectiveFrom, "effectiveFrom")
        val currency = item.currency.trim().uppercase(Locale.ROOT)
        PlatformPriceScheduleItem(
            venueId = venueId,
            effectiveFrom = effectiveFrom,
            priceMinor = item.priceMinor,
            currency = currency,
        )
    }
}

private fun validateSubscriptionSettings(settings: PlatformSubscriptionSettings) {
    settings.basePriceMinor?.takeIf { it != 0 }?.let { validatePrice(it, "basePriceMinor") }
    settings.priceOverrideMinor?.takeIf { it != 0 }?.let { validatePrice(it, "priceOverrideMinor") }
    if (settings.trialEndDate != null && settings.paidStartDate != null) {
        if (settings.paidStartDate.isBefore(settings.trialEndDate)) {
            throw InvalidInputException("paidStartDate must be after or equal to trialEndDate")
        }
    }
    validateCurrency(settings.currency)
}

private fun validateScheduleItems(items: List<PlatformPriceScheduleItem>) {
    if (items.isEmpty()) {
        return
    }
    val effectiveDates = items.map { it.effectiveFrom }
    if (effectiveDates.toSet().size != effectiveDates.size) {
        throw InvalidInputException("effectiveFrom must be unique")
    }
    val sorted = effectiveDates.sorted()
    if (effectiveDates != sorted) {
        throw InvalidInputException("price schedule must be sorted by effectiveFrom")
    }
    items.forEach { item ->
        validatePrice(item.priceMinor, "priceMinor")
        validateCurrency(item.currency)
    }
}

private fun validatePrice(
    priceMinor: Int,
    fieldName: String,
) {
    if (priceMinor <= 0) {
        throw InvalidInputException("$fieldName must be > 0")
    }
}

private fun validateCurrency(currency: String) {
    if (currency.isBlank()) {
        throw InvalidInputException("currency must not be blank")
    }
    if (!allowedCurrencies.contains(currency)) {
        throw InvalidInputException("currency must be one of: ${allowedCurrencies.joinToString()}")
    }
}

private fun parseLocalDate(
    value: String,
    field: String,
): LocalDate {
    val trimmed = value.trim()
    if (trimmed.isEmpty()) {
        throw InvalidInputException("$field must not be blank")
    }
    return try {
        LocalDate.parse(trimmed)
    } catch (e: Exception) {
        throw InvalidInputException("$field must be a valid ISO date")
    }
}

private val allowedCurrencies = setOf("RUB")

private fun parseOwnerRole(rawRole: String?): String {
    val role = rawRole?.trim()?.takeIf { it.isNotEmpty() } ?: "OWNER"
    return when (role.uppercase()) {
        "OWNER" -> "OWNER"
        "ADMIN" -> throw InvalidInputException("ADMIN is a legacy alias and cannot be assigned")
        else -> throw InvalidInputException("role must be OWNER")
    }
}

private fun buildStaffInviteStartPayload(code: String): String = "staff_invite_$code"

private fun resolveInviteTtl(
    requestedTtl: Long?,
    config: StaffInviteConfig,
): Long {
    val ttl = requestedTtl ?: config.defaultTtlSeconds
    if (ttl < 60) {
        throw InvalidInputException("ttlSeconds must be >= 60 seconds")
    }
    if (ttl > config.maxTtlSeconds) {
        throw InvalidInputException("ttlSeconds must be <= ${config.maxTtlSeconds} seconds")
    }
    return ttl
}
