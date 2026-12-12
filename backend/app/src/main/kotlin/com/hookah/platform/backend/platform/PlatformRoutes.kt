package com.hookah.platform.backend.platform

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.billing.BillingInvoiceRepository
import com.hookah.platform.backend.billing.BillingOverviewService
import com.hookah.platform.backend.billing.BillingService
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.onboarding.VenueOnboardingService
import com.hookah.platform.backend.support.SupportThreadRepository
import com.hookah.platform.backend.support.platformSupportRoutes
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueuer
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable

@Serializable
data class PlatformMeResponse(
    val ok: Boolean,
    val ownerUserId: Long,
)

@Serializable
data class PlatformUserListResponse(
    val users: List<PlatformUserDto>,
)

@Serializable
data class PlatformUserDto(
    val userId: Long,
    val username: String? = null,
    val displayName: String,
    val lastSeenAt: String,
)

fun ApplicationCall.requirePlatformOwner(platformConfig: PlatformConfig): Long {
    val userId = requireUserId()
    val ownerId = platformConfig.ownerUserId ?: throw ForbiddenException()
    if (userId != ownerId) {
        throw ForbiddenException()
    }
    return userId
}

internal fun Route.platformRoutes(
    platformConfig: PlatformConfig,
    platformVenueRepository: PlatformVenueRepository,
    platformUserRepository: PlatformUserRepository,
    auditLogRepository: com.hookah.platform.backend.miniapp.venue.AuditLogRepository,
    billingInvoiceRepository: BillingInvoiceRepository,
    billingService: BillingService,
    billingOverviewService: BillingOverviewService,
    subscriptionSettingsRepository: PlatformSubscriptionSettingsRepository,
    platformVenueMemberRepository: PlatformVenueMemberRepository,
    venueOnboardingService: VenueOnboardingService,
    venueOwnerAccountRepository: VenueOwnerAccountRepository = VenueOwnerAccountRepository(null),
    staffInviteRepository: com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository,
    staffInviteConfig: com.hookah.platform.backend.miniapp.venue.staff.StaffInviteConfig,
    abuseProtection: MiniAppAbuseProtection,
    supportThreadRepository: SupportThreadRepository,
    outboxEnqueuer: TelegramOutboxEnqueuer,
    telegramBotUsername: String? = null,
    maintenanceActive: Boolean = false,
) {
    route("/platform") {
        get("/me") {
            call.requirePlatformOwner(platformConfig)
            call.respond(PlatformMeResponse(ok = true, ownerUserId = platformConfig.ownerUserId!!))
        }
        get("/pipeline") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            call.requirePlatformOwner(platformConfig)
            call.respond(platformVenueRepository.pipeline.read(call.request.queryParameters, maintenanceActive))
        }
        get("/users") {
            call.requirePlatformOwner(platformConfig)
            val query = call.request.queryParameters["q"]
            val limit = call.request.queryParameters["limit"]?.toIntOrNull()?.coerceIn(1, 200) ?: 50
            val users = platformUserRepository.listUsers(query = query, limit = limit)
            call.respond(
                PlatformUserListResponse(
                    users = users.map { it.toDto() },
                ),
            )
        }
    }
    platformVenueRoutes(
        platformConfig = platformConfig,
        venueRepository = platformVenueRepository,
        auditLogRepository = auditLogRepository,
        subscriptionSettingsRepository = subscriptionSettingsRepository,
        platformVenueMemberRepository = platformVenueMemberRepository,
        venueOwnerAccountRepository = venueOwnerAccountRepository,
        staffInviteRepository = staffInviteRepository,
        staffInviteConfig = staffInviteConfig,
        abuseProtection = abuseProtection,
        telegramBotUsername = telegramBotUsername,
    )
    platformOnboardingRoutes(
        platformConfig = platformConfig,
        venueOnboardingService = venueOnboardingService,
        platformVenueRepository = platformVenueRepository,
    )
    platformBillingRoutes(
        platformConfig = platformConfig,
        billingInvoiceRepository = billingInvoiceRepository,
        billingService = billingService,
        billingOverviewService = billingOverviewService,
        auditLogRepository = auditLogRepository,
    )
    platformSupportRoutes(
        platformConfig = platformConfig,
        supportThreadRepository = supportThreadRepository,
        outboxEnqueuer = outboxEnqueuer,
        auditLogRepository = auditLogRepository,
    )
}

private fun PlatformTelegramUser.toDto(): PlatformUserDto {
    val nameParts =
        listOfNotNull(firstName?.trim(), lastName?.trim())
            .filter { it.isNotBlank() }
    val displayName =
        when {
            nameParts.isNotEmpty() -> nameParts.joinToString(" ")
            !username.isNullOrBlank() -> username
            else -> "User $userId"
        }
    return PlatformUserDto(
        userId = userId,
        username = username?.takeIf { it.isNotBlank() },
        displayName = displayName,
        lastSeenAt = lastSeenAt.toString(),
    )
}
