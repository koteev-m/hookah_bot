package com.hookah.platform.backend

import com.auth0.jwt.JWT
import com.auth0.jwt.JWTVerifier
import com.auth0.jwt.algorithms.Algorithm
import com.hookah.platform.backend.ai.AiAssistantConfig
import com.hookah.platform.backend.ai.AiAssistantService
import com.hookah.platform.backend.ai.AiContextAssembler
import com.hookah.platform.backend.ai.AiToolRegistry
import com.hookah.platform.backend.ai.AuditLogAiAuditLogger
import com.hookah.platform.backend.ai.OperationsDiagnosticsTool
import com.hookah.platform.backend.ai.PromotionDiagnosticsTool
import com.hookah.platform.backend.ai.VenueSummaryTool
import com.hookah.platform.backend.ai.createAiAssistantClient
import com.hookah.platform.backend.ai.venueAssistantRoutes
import com.hookah.platform.backend.analytics.AnalyticsEventRepository
import com.hookah.platform.backend.analytics.KpiRepository
import com.hookah.platform.backend.analytics.kpiRoutes
import com.hookah.platform.backend.api.ApiError
import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.api.ApiErrorEnvelope
import com.hookah.platform.backend.api.ApiException
import com.hookah.platform.backend.api.ApiHeaders
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.MaintenanceUnavailableException
import com.hookah.platform.backend.api.UnauthorizedException
import com.hookah.platform.backend.billing.BillingAdjustmentRepository
import com.hookah.platform.backend.billing.BillingConfig
import com.hookah.platform.backend.billing.BillingInvoiceRepository
import com.hookah.platform.backend.billing.BillingNotificationRepository
import com.hookah.platform.backend.billing.BillingOverviewService
import com.hookah.platform.backend.billing.BillingPaymentRepository
import com.hookah.platform.backend.billing.BillingProviderRegistry
import com.hookah.platform.backend.billing.BillingService
import com.hookah.platform.backend.billing.FakeBillingProvider
import com.hookah.platform.backend.billing.GenericHmacBillingProvider
import com.hookah.platform.backend.billing.GenericHmacBillingProviderConfig
import com.hookah.platform.backend.billing.billingWebhookRoutes
import com.hookah.platform.backend.billing.subscription.SubscriptionBillingConfig
import com.hookah.platform.backend.billing.subscription.SubscriptionBillingEngine
import com.hookah.platform.backend.billing.subscription.SubscriptionBillingHooks
import com.hookah.platform.backend.billing.subscription.SubscriptionBillingJob
import com.hookah.platform.backend.billing.subscription.SubscriptionBillingVenueRepository
import com.hookah.platform.backend.db.DatabaseFactory
import com.hookah.platform.backend.db.DbConfig
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.metrics.AppMetrics
import com.hookah.platform.backend.miniapp.RecheckOrderReader
import com.hookah.platform.backend.miniapp.auth.miniAppAuthRoutes
import com.hookah.platform.backend.miniapp.guest.BookingExpiryWorker
import com.hookah.platform.backend.miniapp.guest.BookingExpiryWorkerConfig
import com.hookah.platform.backend.miniapp.guest.BookingReminderWorker
import com.hookah.platform.backend.miniapp.guest.BookingReminderWorkerConfig
import com.hookah.platform.backend.miniapp.guest.BrowserTableVisits
import com.hookah.platform.backend.miniapp.guest.GuestRateLimitConfig
import com.hookah.platform.backend.miniapp.guest.GuestTodayStaffResolver
import com.hookah.platform.backend.miniapp.guest.GuestVenueReadService
import com.hookah.platform.backend.miniapp.guest.InMemoryRateLimiter
import com.hookah.platform.backend.miniapp.guest.RepeatOrderResolver
import com.hookah.platform.backend.miniapp.guest.TableSessionCleanupWorker
import com.hookah.platform.backend.miniapp.guest.TableSessionConfig
import com.hookah.platform.backend.miniapp.guest.browserVisitClaims
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestFavoritesRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestMenuRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestOrderContextCheckpoint
import com.hookah.platform.backend.miniapp.guest.db.GuestOrderTransactionCoordinator
import com.hookah.platform.backend.miniapp.guest.db.GuestTableContextLifecycleRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestVenueRepository
import com.hookah.platform.backend.miniapp.guest.db.TableSessionRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitRepository
import com.hookah.platform.backend.miniapp.guest.guestBookingRoutes
import com.hookah.platform.backend.miniapp.guest.guestFavoritesRoutes
import com.hookah.platform.backend.miniapp.guest.guestLoyaltyRoutes
import com.hookah.platform.backend.miniapp.guest.guestOnboardingRoutes
import com.hookah.platform.backend.miniapp.guest.guestOrderRoutes
import com.hookah.platform.backend.miniapp.guest.guestProfileRoutes
import com.hookah.platform.backend.miniapp.guest.guestStaffCallRoutes
import com.hookah.platform.backend.miniapp.guest.guestTableResolveRoutes
import com.hookah.platform.backend.miniapp.guest.guestTabsRoutes
import com.hookah.platform.backend.miniapp.guest.guestVenueInfoMediaRoutes
import com.hookah.platform.backend.miniapp.guest.guestVenueRoutes
import com.hookah.platform.backend.miniapp.guest.guestVisitRoutes
import com.hookah.platform.backend.miniapp.guest.publicGuestRoutes
import com.hookah.platform.backend.miniapp.guest.publicTableRoutes
import com.hookah.platform.backend.miniapp.recheckOrderReader
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.session.StaffWorkSessions
import com.hookah.platform.backend.miniapp.shift.ShiftExtensionRepository
import com.hookah.platform.backend.miniapp.shift.guestShiftExtensionRoutes
import com.hookah.platform.backend.miniapp.shift.venueShiftExtensionRoutes
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.PersonalDuties
import com.hookah.platform.backend.miniapp.venue.VenuePublicationService
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepository
import com.hookah.platform.backend.miniapp.venue.accounting.accountingRoutes
import com.hookah.platform.backend.miniapp.venue.bookings.venueBookingRoutes
import com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardRepository
import com.hookah.platform.backend.miniapp.venue.dashboard.venueDashboardRoutes
import com.hookah.platform.backend.miniapp.venue.dutyRoutes
import com.hookah.platform.backend.miniapp.venue.feedback.venueFeedbackRoutes
import com.hookah.platform.backend.miniapp.venue.location.VenueLocationProvider
import com.hookah.platform.backend.miniapp.venue.location.createVenueLocationProvider
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoRepository
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.VenueBrandingRepository
import com.hookah.platform.backend.miniapp.venue.media.VenueBrandingService
import com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaRepository
import com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaService
import com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaStorage
import com.hookah.platform.backend.miniapp.venue.menu.VenueMenuRepository
import com.hookah.platform.backend.miniapp.venue.menu.venueMenuItemPhotoRoutes
import com.hookah.platform.backend.miniapp.venue.menu.venueMenuRoutes
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.miniapp.venue.orders.venueOrderRoutes
import com.hookah.platform.backend.miniapp.venue.promotions.placementRoutes
import com.hookah.platform.backend.miniapp.venue.promotions.venuePromotionRoutes
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.seating.HallPlanService
import com.hookah.platform.backend.miniapp.venue.seating.SeatingRepository
import com.hookah.platform.backend.miniapp.venue.seating.guestSeatingRoutes
import com.hookah.platform.backend.miniapp.venue.seating.seatingRoutes
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteConfig
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoRepository
import com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoService
import com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoStorage
import com.hookah.platform.backend.miniapp.venue.staff.StaffPhotoStorageConfig
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffModuleGuard
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffModuleSettingsRepository
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffProfileRepository
import com.hookah.platform.backend.miniapp.venue.staff.VenueStaffRepository
import com.hookah.platform.backend.miniapp.venue.stats.venueStatsRoutes
import com.hookah.platform.backend.miniapp.venue.tables.VenueTableRepository
import com.hookah.platform.backend.miniapp.venue.tables.venueTableRoutes
import com.hookah.platform.backend.miniapp.venue.venueBillingRoutes
import com.hookah.platform.backend.miniapp.venue.venueBrandingRoutes
import com.hookah.platform.backend.miniapp.venue.venueGuestPreviewRoutes
import com.hookah.platform.backend.miniapp.venue.venueInfoMediaRoutes
import com.hookah.platform.backend.miniapp.venue.venueNotificationSettingsRoutes
import com.hookah.platform.backend.miniapp.venue.venuePublicationRoutes
import com.hookah.platform.backend.miniapp.venue.venueRoutes
import com.hookah.platform.backend.miniapp.venue.venueStaffCallRoutes
import com.hookah.platform.backend.miniapp.venue.venueStaffChatHistoryRoutes
import com.hookah.platform.backend.miniapp.venue.venueStaffModuleSettingsRoutes
import com.hookah.platform.backend.miniapp.venue.venueStaffPhotoRoutes
import com.hookah.platform.backend.miniapp.venue.venueStaffRoutes
import com.hookah.platform.backend.miniapp.venue.venueStaffScheduleRoutes
import com.hookah.platform.backend.onboarding.VenueOnboardingService
import com.hookah.platform.backend.platform.PlatformConfig
import com.hookah.platform.backend.platform.PlatformSubscriptionSettingsRepository
import com.hookah.platform.backend.platform.PlatformUserRepository
import com.hookah.platform.backend.platform.PlatformVenueMemberRepository
import com.hookah.platform.backend.platform.PlatformVenueRepository
import com.hookah.platform.backend.platform.VenueOwnerAccountRepository
import com.hookah.platform.backend.platform.platformRoutes
import com.hookah.platform.backend.promotions.GiftDecisionScopeTokenService
import com.hookah.platform.backend.security.constantTimeEquals
import com.hookah.platform.backend.support.SupportThreadRepository
import com.hookah.platform.backend.support.guestSupportRoutes
import com.hookah.platform.backend.support.venueSupportRoutes
import com.hookah.platform.backend.telegram.BookingMessageStaffChatNotifier
import com.hookah.platform.backend.telegram.GuestCheckoutNotifications
import com.hookah.platform.backend.telegram.InMemoryTelegramRateLimiter
import com.hookah.platform.backend.telegram.StaffBillUpdateNotifier
import com.hookah.platform.backend.telegram.StaffChatNotifier
import com.hookah.platform.backend.telegram.StagingPollingSignal
import com.hookah.platform.backend.telegram.TableContext
import com.hookah.platform.backend.telegram.TelegramApiClient
import com.hookah.platform.backend.telegram.TelegramBotConfig
import com.hookah.platform.backend.telegram.TelegramBotRouter
import com.hookah.platform.backend.telegram.TelegramCallResult
import com.hookah.platform.backend.telegram.TelegramDownloadedFile
import com.hookah.platform.backend.telegram.TelegramInboundUpdateWorker
import com.hookah.platform.backend.telegram.TelegramLongPollingWorker
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueuer
import com.hookah.platform.backend.telegram.TelegramOutboxWorker
import com.hookah.platform.backend.telegram.TelegramProductAbuseLimiter
import com.hookah.platform.backend.telegram.TelegramRecipientLockRegistry
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.telegram.TelegramUpdate
import com.hookah.platform.backend.telegram.buildWebAppUrl
import com.hookah.platform.backend.telegram.db.BotPreparedCheckoutRepository
import com.hookah.platform.backend.telegram.db.ChatContextRepository
import com.hookah.platform.backend.telegram.db.DialogStateRepository
import com.hookah.platform.backend.telegram.db.GuestOrderWriteCheckpoint
import com.hookah.platform.backend.telegram.db.IdempotencyRepository
import com.hookah.platform.backend.telegram.db.LoyaltyRepository
import com.hookah.platform.backend.telegram.db.OrdersRepository
import com.hookah.platform.backend.telegram.db.PromotionApplicationRepository
import com.hookah.platform.backend.telegram.db.PromotionPlacementRepository
import com.hookah.platform.backend.telegram.db.PromotionVenuePlacementRepository
import com.hookah.platform.backend.telegram.db.StaffCallNotificationHistoryRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.StaffChatLinkCodeRepository
import com.hookah.platform.backend.telegram.db.StaffChatNotificationRepository
import com.hookah.platform.backend.telegram.db.TableTokenRepository
import com.hookah.platform.backend.telegram.db.TelegramInboundUpdateQueueRepository
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import com.hookah.platform.backend.telegram.db.TelegramVenueContextRepository
import com.hookah.platform.backend.telegram.db.UserRepository
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.db.VenueBookingHoursRepository
import com.hookah.platform.backend.telegram.db.VenueConnectionRequestRepository
import com.hookah.platform.backend.telegram.db.VenueInfoSectionMediaRepository
import com.hookah.platform.backend.telegram.db.VenueInfoSectionsRepository
import com.hookah.platform.backend.telegram.db.VenueMenuSectionImagesRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionMediaRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionRepository
import com.hookah.platform.backend.telegram.db.VenuePromotionRuleRepository
import com.hookah.platform.backend.telegram.db.VenueRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import com.hookah.platform.backend.telegram.db.VenueStatsRepository
import com.hookah.platform.backend.venue.links.VenuePublicLinkConfig
import com.hookah.platform.backend.venue.links.venuePublicEntryRoutes
import com.hookah.platform.backend.venue.links.venuePublicLinkApiRoutes
import com.hookah.platform.backend.web.BrowserAccess
import com.hookah.platform.backend.web.BrowserConfig
import com.hookah.platform.backend.web.BrowserStore
import com.hookah.platform.backend.web.IdentityProviders
import com.hookah.platform.backend.web.browserRoutes
import com.hookah.platform.backend.web.browserWork
import com.hookah.platform.backend.web.confirmTelegramLink
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.java.Java
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.request
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.ApplicationCallPipeline
import io.ktor.server.application.ApplicationStarted
import io.ktor.server.application.ApplicationStopPreparing
import io.ktor.server.application.ApplicationStopped
import io.ktor.server.application.ApplicationStopping
import io.ktor.server.application.call
import io.ktor.server.application.createApplicationPlugin
import io.ktor.server.application.createRouteScopedPlugin
import io.ktor.server.application.hooks.CallSetup
import io.ktor.server.application.install
import io.ktor.server.auth.Authentication
import io.ktor.server.auth.AuthenticationChecked
import io.ktor.server.auth.authenticate
import io.ktor.server.auth.jwt.JWTPrincipal
import io.ktor.server.auth.jwt.jwt
import io.ktor.server.auth.principal
import io.ktor.server.config.ApplicationConfig
import io.ktor.server.metrics.micrometer.MicrometerMetrics
import io.ktor.server.plugins.BadRequestException
import io.ktor.server.plugins.ContentTransformationException
import io.ktor.server.plugins.calllogging.CallLogging
import io.ktor.server.plugins.cors.routing.CORS
import io.ktor.server.plugins.statuspages.StatusPages
import io.ktor.server.plugins.statuspages.exception
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.queryString
import io.ktor.server.request.receiveText
import io.ktor.server.request.uri
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondRedirect
import io.ktor.server.response.respondText
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.head
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import io.ktor.util.AttributeKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.slf4j.LoggerFactory
import java.io.File
import java.net.URI
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation as ServerContentNegotiation

private val logger = LoggerFactory.getLogger("Application")
private val httpAccessLogger = LoggerFactory.getLogger("HttpAccess")
private val canonicalRequestIdPattern =
    Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
private val safeHttpMethods = setOf("DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT")
private val safeRequestIdKey = AttributeKey<String>("SafeRequestId")
private val safeRequestIdPlugin =
    createApplicationPlugin("SafeRequestId") {
        on(CallSetup) { call ->
            val requestId =
                call.request.headers[ApiHeaders.REQUEST_ID]
                    ?.takeIf(::isCanonicalRequestId)
                    ?: UUID.randomUUID().toString()
            call.attributes.put(safeRequestIdKey, requestId)
            call.response.header(ApiHeaders.REQUEST_ID, requestId)
        }
    }

@Serializable
private data class HealthResponse(val status: String)

@Serializable
private data class DbHealthResponse(val status: String, val message: String? = null)

@Serializable
private data class TelegramQueueHealthResponse(val status: String, val depth: Long? = null)

@Serializable
private data class VersionResponse(
    val service: String,
    val env: String,
    val version: String,
    val time: String,
    val instance: String? = null,
    val polling: String? = null,
    val recoveryGateClosed: Boolean? = null,
)

internal data class ModuleOverrides(
    val tableSessionCleanupEnabled: Boolean = true,
    val productionTrafficGate: ProductionTrafficGate? = null,
    val tableTokenResolver: (suspend (String) -> TableContext?)? = null,
    val telegramFileDownloader: (suspend (String) -> TelegramDownloadedFile?)? = null,
    val staffChatNotifier: StaffChatNotifier? = null,
    val enableCheckoutOutboxInTests: Boolean = false,
    val staffBillUpdateNotifier: StaffBillUpdateNotifier? = null,
    val venueLocationProvider: VenueLocationProvider? = null,
    val staffSessionClock: Clock? = null,
    val identityProviders: IdentityProviders? = null,
    val staffScheduleClock: Clock? = null,
    val seatingClock: Clock? = null,
    val staffPhotoStorage: StaffPhotoStorage? = null,
    val venueInfoMediaStorage: VenueInfoMediaStorage? = null,
    val venueBrandingEnabled: Boolean? = null,
    val venueInfoPdfValidator: ((ByteArray) -> Unit)? = null,
    val afterPlatformGuestTeardown: (
        suspend (com.hookah.platform.backend.miniapp.guest.db.GuestTableTeardownResult.Cleared) -> Unit
    )? = null,
    val guestOrderContextCheckpoint: (GuestOrderContextCheckpoint) -> Unit = {},
    val beforeGuestExtensionWindow: suspend () -> Unit = {},
    val guestOrderWriteCheckpoint: (GuestOrderWriteCheckpoint) -> Unit = {},
    val telegramHttpClientFactory: ((Json) -> HttpClient)? = null,
    val telegramWebhookProductAbuseLimiter: TelegramProductAbuseLimiter? = null,
    val miniAppAbuseProtection: MiniAppAbuseProtection? = null,
    val telegramCommandMenuConfigurator: suspend (TelegramApiClient) -> Unit =
        ::configureTelegramCommandMenuSafely,
) {
    fun isTableSessionCleanupEnabled(appEnv: String): Boolean = appEnv != "test" || tableSessionCleanupEnabled
}

private val staffDashboardPath = Regex("/api/venue/[1-9][0-9]*/dashboard")

private class TelegramTrafficPolicySessionGuardConfig {
    lateinit var sessionClock: Clock
    lateinit var duties: PersonalDuties
    lateinit var visits: BrowserTableVisits
    lateinit var users: UserRepository
    lateinit var workSessions: StaffWorkSessions
    var browserStore: BrowserStore? = null
    lateinit var trafficPolicy: TelegramTrafficPolicy
    lateinit var maintenancePolicy: StagingMaintenancePolicy
}

private val TelegramTrafficPolicySessionGuard =
    createRouteScopedPlugin(
        name = "TelegramTrafficPolicySessionGuard",
        createConfiguration = ::TelegramTrafficPolicySessionGuardConfig,
    ) {
        val trafficPolicy = pluginConfig.trafficPolicy
        val maintenancePolicy = pluginConfig.maintenancePolicy

        suspend fun checkReader(
            call: ApplicationCall,
            principal: JWTPrincipal,
        ) {
            val payload = principal.payload
            val actorId = UserId(payload.subject?.toLongOrNull() ?: throw UnauthorizedException())
            val scope = payload.getClaim("scope").asString()

            fun checkAdmission(subject: Long) {
                if (!trafficPolicy.allowsMiniAppUser(subject)) throw ForbiddenException()
                if (!maintenancePolicy.allowsMiniAppUser(subject)) throw MaintenanceUnavailableException()
            }
            // Historical tokens only represented equal IDs. A linked launch must still own
            // exactly the signed subject. Staff admission is checked against its locked session.
            if (scope == "general" || scope == null) {
                val subject = payload.getClaim("tg").asLong() ?: actorId.value
                checkAdmission(subject)
                val actor = pluginConfig.users.telegramIdentity(actorId) ?: throw UnauthorizedException()
                if (actor.telegramId.value != subject) throw UnauthorizedException()
            } else if (scope != "staff" && scope != "personal") {
                checkAdmission(actorId.value)
            }
            val path = call.request.path()
            val discovery = call.request.httpMethod == HttpMethod.Get && path == "/api/venue/me"
            when (scope) {
                null -> Unit // Previously issued tokens retain their original expiry and per-route RBAC.
                "general" -> {
                    val acceptInvite =
                        path == "/api/venue/staff/invites/accept" && call.request.httpMethod == HttpMethod.Post
                    val general = path.startsWith("/api/guest/") || path.startsWith("/api/platform/")
                    if (!discovery && !acceptInvite && !general) {
                        throw ForbiddenException()
                    }
                }
                "visit" ->
                    pluginConfig.visits.authorize(
                        call,
                        actorId.value,
                        payload.getClaim("sid").asString() ?: throw UnauthorizedException(),
                    )
                "personal" -> {
                    val store = pluginConfig.browserStore ?: throw UnauthorizedException()
                    store.authorizePersonalRequest(
                        call,
                        payload.getClaim("sid").asString() ?: throw UnauthorizedException(),
                        actorId.value,
                        verifyActor = ::checkAdmission,
                    )
                }
                "staff" -> {
                    if (!path.startsWith("/api/venue/")) throw ForbiddenException()
                    val monitorRead =
                        call.request.httpMethod == HttpMethod.Get && (discovery || staffDashboardPath.matches(path))
                    val bound =
                        pluginConfig.workSessions.authorize(
                            payload.getClaim("sid").asString() ?: throw UnauthorizedException(),
                            actorId.value,
                            monitorRead,
                            device = pluginConfig.browserStore?.config?.device(call),
                            foreground = monitorRead && call.request.headers["X-Staff-Foreground"] == "1",
                            verifyActor = ::checkAdmission,
                        )
                    if (bound) call.attributes.put(browserWork, true)
                }
                else -> throw UnauthorizedException()
            }
            pluginConfig.duties.authorize(call, actorId.value)
        }

        on(AuthenticationChecked) { call ->
            val principal = call.principal<JWTPrincipal>() ?: return@on
            checkReader(call, principal)
            if (call.request.path().endsWith("/order-changes")) {
                call.attributes.put(
                    recheckOrderReader,
                    RecheckOrderReader {
                        val expires = principal.payload.expiresAt?.toInstant() ?: throw UnauthorizedException()
                        if (!expires.isAfter(pluginConfig.sessionClock.instant())) throw UnauthorizedException()
                        checkReader(call, principal)
                    },
                )
            }
        }
    }

private fun ApplicationCall.isApiRequest(): Boolean {
    val p = request.path()
    return p == "/api" || p.startsWith("/api/")
}

internal fun isCanonicalRequestId(value: String): Boolean = canonicalRequestIdPattern.matches(value)

private val ApplicationCall.safeRequestId: String?
    get() = attributes.getOrNull(safeRequestIdKey)

private fun ApplicationCall.safeHttpMethod(): String =
    request.httpMethod.value.takeIf { it in safeHttpMethods } ?: "OTHER"

private fun ApplicationCall.safeHttpRouteCategory(): String {
    val path = request.path()
    return when {
        path == "/api/auth/telegram" || path.startsWith("/api/auth/staff/") -> "MINIAPP_AUTH"
        path == "/api/telegram" || path.startsWith("/api/telegram/") -> "TELEGRAM_API"
        path == "/api/guest" || path.startsWith("/api/guest/") -> "GUEST_API"
        path == "/api/venue" || path.startsWith("/api/venue/") -> "VENUE_API"
        path == "/api/platform" || path.startsWith("/api/platform/") -> "PLATFORM_API"
        path == "/api" || path.startsWith("/api/") -> "API_OTHER"
        path == "/health" || path == "/db/health" || path == "/telegram/queue/health" -> "HEALTH"
        path == "/metrics" -> "METRICS"
        path == "/version" -> "VERSION"
        path == "/miniapp" || path.startsWith("/miniapp/") -> "MINIAPP_STATIC"
        else -> "OTHER"
    }
}

internal fun Application.installSafeHttpRequestObservability() {
    install(safeRequestIdPlugin)

    install(CallLogging) {
        logger = httpAccessLogger
        mdc("requestId") { call -> call.safeRequestId.orEmpty() }
        format { call ->
            val status = call.response.status()?.value?.toString() ?: "UNSET"
            "HTTP access method=${call.safeHttpMethod()} " +
                "status=$status category=${call.safeHttpRouteCategory()}"
        }
    }
}

private suspend fun ApplicationCall.respondApiError(
    status: HttpStatusCode,
    code: String,
    message: String,
    details: JsonObject? = null,
) {
    respond(
        status,
        ApiErrorEnvelope(
            error = ApiError(code = code, message = message, details = details),
            requestId = safeRequestId,
        ),
    )
}

private suspend fun ApplicationCall.respondInvalidRequestBody() {
    respondApiError(
        status = HttpStatusCode.BadRequest,
        code = ApiErrorCodes.INVALID_INPUT,
        message = "Invalid request body",
    )
}

fun Application.module() {
    moduleWithOverrides(ModuleOverrides())
}

internal fun Application.moduleWithOverrides(overrides: ModuleOverrides) {
    val json =
        Json {
            ignoreUnknownKeys = true
            prettyPrint = false
        }

    val telegramJson =
        Json {
            ignoreUnknownKeys = true
            prettyPrint = false
        }

    val appConfig = environment.config
    val appEnv =
        (
            appConfig.optionalString("app.env")
                ?: System.getenv("APP_ENV")
                ?: "dev"
        ).trim().lowercase(Locale.ROOT)
    val telegramTrafficPolicy = TelegramTrafficPolicy.from(appConfig, appEnv)
    val stagingMaintenancePolicy = StagingMaintenancePolicy.from(appConfig, appEnv)
    check(!stagingMaintenancePolicy.active || telegramTrafficPolicy.productMode) {
        "V126_SMOKE requires TELEGRAM_TRAFFIC_POLICY=PRODUCT"
    }
    val earlyStagingProductStaffInviteConfig =
        if (telegramTrafficPolicy.productMode && appEnv == "staging") {
            StaffInviteConfig.from(
                config = appConfig,
                appEnv = appEnv,
                requireExplicitSecret = true,
            )
        } else {
            null
        }
    val telegramWebhookProductAbuseLimiter =
        overrides.telegramWebhookProductAbuseLimiter ?: TelegramProductAbuseLimiter()
    val miniAppAbuseProtection = overrides.miniAppAbuseProtection ?: MiniAppAbuseProtection()
    val telegramConfig = TelegramBotConfig.from(appConfig, appEnv)
    val venuePublicLinkConfig =
        VenuePublicLinkConfig.from(
            telegramConfig.webAppPublicUrl,
            telegramConfig.botUsername,
            appConfig.propertyOrNull("telegram.mainMiniAppConfigured")?.getString()?.toBooleanStrictOrNull() ?: false,
            publicOrigin = appConfig.propertyOrNull("venue.publicLinkOrigin")?.getString(),
            appEnv = appEnv,
            publicLinkFormat = appConfig.propertyOrNull("venue.publicLinkFormat")?.getString(),
        )
    // A branded venue-card host may serve a different environment. Table QRs use the Mini App origin.
    val tableLinks =
        VenuePublicLinkConfig.from(
            telegramConfig.webAppPublicUrl,
            telegramConfig.botUsername,
            telegramConfig.miniAppEntryEnabled && venuePublicLinkConfig?.mainMiniAppConfigured == true,
            appEnv = appEnv,
        )
    val dbConfig = DbConfig.from(appConfig)
    val appVersion = appConfig.optionalString("app.version") ?: "dev"
    val productionGate =
        overrides.productionTrafficGate ?: System.getenv("HOOKAH_PILOT_GATE_DIR")?.let {
            check(appEnv == "prod")
            ProductionTrafficGate(
                java.nio.file.Path.of(it),
                appVersion,
                (telegramConfig.longPollingTimeoutSeconds + 15L) * 1_000_000_000L,
            )
        }

    val miniAppDevServerUrl = appConfig.optionalString("miniapp.devServerUrl")?.takeIf { it.isNotBlank() }
    val miniAppStaticDir = appConfig.optionalString("miniapp.staticDir")?.takeIf { it.isNotBlank() }
    val sessionTokenConfig = SessionTokenConfig.from(appConfig, appEnv)
    val sessionTokenService = SessionTokenService(sessionTokenConfig)
    val giftDecisionScopeTokenService = GiftDecisionScopeTokenService(sessionTokenConfig.jwtSecret)
    val billingConfig = BillingConfig.from(appConfig, appEnv)
    val genericBillingConfig = GenericHmacBillingProviderConfig.from(appConfig)
    val subscriptionBillingConfig = SubscriptionBillingConfig.from(appConfig)
    val guestRateLimitConfig = GuestRateLimitConfig.from(appConfig)
    val tableSessionConfig = TableSessionConfig.from(appConfig)
    val bookingExpiryWorkerConfig = BookingExpiryWorkerConfig.from(appConfig)
    val bookingReminderWorkerConfig = BookingReminderWorkerConfig.from(appConfig)
    val aiAssistantConfig = AiAssistantConfig.from(appConfig)
    val guestRateLimiter = InMemoryRateLimiter()
    val platformConfig = PlatformConfig.from(appConfig)
    val appMetrics = AppMetrics()
    if (productionGate != null) {
        appMetrics.registry.gauge("production_telegram_polling_degraded", productionGate) {
            if (it.pollingState(telegramConfig.enabled) == "degraded") 1.0 else 0.0
        }
    }

    val httpClient =
        HttpClient(Java) {
            install(ContentNegotiation) {
                json(json)
            }
        }
    val venueLocationProvider =
        overrides.venueLocationProvider ?: createVenueLocationProvider(appConfig, httpClient, json)

    val dataSource = DatabaseFactory.init(dbConfig)
    val tokenClock = overrides.staffSessionClock ?: Clock.systemUTC()
    val workSessions = StaffWorkSessions(dataSource, sessionTokenService, tokenClock)
    val browserStore =
        BrowserConfig.from(appConfig)?.takeUnless { stagingMaintenancePolicy.active }?.let {
            BrowserStore(
                dataSource,
                it,
                tokenClock,
                overrides.identityProviders ?: IdentityProviders.configured(appConfig, it.origin),
                telegramConfig.botUsername?.takeIf { telegramConfig.enabled },
                platformConfig.ownerUserId,
            )
        }
    val telegramRecipientLocks = TelegramRecipientLockRegistry()
    val venueRepository = VenueRepository(dataSource, telegramRecipientLocks)
    val venueBookingHoursRepository = VenueBookingHoursRepository(dataSource)
    val venueInfoSectionsRepository = VenueInfoSectionsRepository(dataSource)
    val venueInfoSectionMediaRepository = VenueInfoSectionMediaRepository(dataSource)
    val venueMenuSectionImagesRepository = VenueMenuSectionImagesRepository(dataSource)
    val userRepository = UserRepository(dataSource)
    val guestVenueRepository = GuestVenueRepository(dataSource)
    val guestFavoritesRepository = GuestFavoritesRepository(dataSource)
    val visitRepository = VisitRepository(dataSource)
    val visitFeedbackRepository = VisitFeedbackRepository(dataSource)
    val guestBookingRepository = GuestBookingRepository(dataSource, visitRepository)
    val supportThreadRepository = SupportThreadRepository(dataSource)
    val guestMenuRepository = GuestMenuRepository(dataSource)
    val guestTabsRepository = GuestTabsRepository(dataSource)
    val chatContextRepository = ChatContextRepository(dataSource)
    val dialogStateRepository = DialogStateRepository(dataSource, telegramJson)
    val analyticsEventRepository = AnalyticsEventRepository(dataSource)
    val subscriptionRepository = SubscriptionRepository(dataSource, analyticsEventRepository)
    val repeatOrderResolver =
        RepeatOrderResolver(
            visitRepository = visitRepository,
            guestMenuRepository = guestMenuRepository,
            guestTabsRepository = guestTabsRepository,
            guestVenueRepository = guestVenueRepository,
            subscriptionRepository = subscriptionRepository,
        )
    val auditLogRepository = AuditLogRepository(dataSource, json)
    val venueConnectionRequestRepository = VenueConnectionRequestRepository(dataSource, auditLogRepository)
    val venueOnboardingService = VenueOnboardingService(venueConnectionRequestRepository)
    val venuePromotionRuleRepository = VenuePromotionRuleRepository(dataSource)
    val venuePromotionRepository =
        VenuePromotionRepository(
            dataSource = dataSource,
            ruleRepository = venuePromotionRuleRepository,
            auditLogWriter = auditLogRepository,
        )
    val telegramOutboxRepository =
        TelegramOutboxRepository(
            dataSource,
            telegramTrafficPolicy,
            stagingMaintenancePolicy,
            bookingRemindersEnabled = bookingReminderWorkerConfig.enabled,
        )
    val telegramOutboxEnqueuer =
        TelegramOutboxEnqueuer(
            telegramOutboxRepository,
            telegramJson,
            telegramTrafficPolicy,
            stagingMaintenancePolicy,
        )
    val venuePromotionMediaRepository = VenuePromotionMediaRepository(dataSource)
    val promotionPlacementRepository = PromotionPlacementRepository(dataSource, auditLogRepository)
    val promotionVenuePlacementRepository =
        PromotionVenuePlacementRepository(dataSource, auditLogRepository, telegramOutboxEnqueuer)
    val promotionApplicationRepository = PromotionApplicationRepository(dataSource)
    val loyaltyRepository = LoyaltyRepository(dataSource)
    val ordersRepository =
        OrdersRepository(
            dataSource = dataSource,
            analyticsEventRepository = analyticsEventRepository,
            promotionApplicationRepository = promotionApplicationRepository,
            venuePromotionRuleRepository = venuePromotionRuleRepository,
            loyaltyRepository = loyaltyRepository,
            giftDecisionScopeTokenService = giftDecisionScopeTokenService,
            guestOrderWriteCheckpoint = overrides.guestOrderWriteCheckpoint,
        )
    val venueOrdersRepository =
        VenueOrdersRepository(
            dataSource,
            analyticsEventRepository,
            visitRepository,
            visitFeedbackRepository,
            loyaltyRepository,
            changes = ordersRepository.changes,
        )
    val venueSettingsRepository = VenueSettingsRepository(dataSource)
    val venueStatsRepository = VenueStatsRepository(dataSource)
    val venueMenuRepository = VenueMenuRepository(dataSource)
    val venueTableRepository = VenueTableRepository(dataSource)
    val staffCallRepository = StaffCallRepository(dataSource, changes = ordersRepository.changes)
    val tableSessionRepository = TableSessionRepository(dataSource, analyticsEventRepository)
    val shiftExtensionRepository = ShiftExtensionRepository(dataSource)
    val tableTokenRepository = TableTokenRepository(dataSource)
    val guestTableContextLifecycleRepository =
        GuestTableContextLifecycleRepository(
            dataSource = dataSource,
            tableTokenRepository = tableTokenRepository,
            subscriptionRepository = subscriptionRepository,
            tableSessionRepository = tableSessionRepository,
            guestTabsRepository = guestTabsRepository,
            chatContextRepository = chatContextRepository,
            dialogStateRepository = dialogStateRepository,
        )
    val guestOrderTransactionCoordinator =
        GuestOrderTransactionCoordinator(
            dataSource = dataSource,
            tableTokenRepository = tableTokenRepository,
            subscriptionRepository = subscriptionRepository,
            tableSessionRepository = tableSessionRepository,
        )
    val kpiRepository = KpiRepository(dataSource)
    val venueAccessRepository = VenueAccessRepository(dataSource)
    val dashboard =
        VenueDashboardRepository(
            dataSource,
            stagingMaintenancePolicy.active,
            overrides.staffScheduleClock ?: Clock.systemUTC(),
        )
    val aiAssistantService =
        AiAssistantService(
            config = aiAssistantConfig,
            client = createAiAssistantClient(aiAssistantConfig, httpClient, json),
            toolRegistry =
                AiToolRegistry(
                    operationsTool = OperationsDiagnosticsTool(dashboard, venueSettingsRepository),
                    promotionDiagnosticsTool =
                        PromotionDiagnosticsTool(
                            promotionRepository = venuePromotionRepository,
                            ruleRepository = venuePromotionRuleRepository,
                        ),
                    venueSummaryTool =
                        VenueSummaryTool(
                            venuePromotionRepository = venuePromotionRepository,
                            promotionPlacementRepository = promotionPlacementRepository,
                            promotionVenuePlacementRepository = promotionVenuePlacementRepository,
                            loyaltyRepository = loyaltyRepository,
                            venueSettingsRepository = venueSettingsRepository,
                            visitFeedbackRepository = visitFeedbackRepository,
                            orderSnapshot = kpiRepository::venueToday,
                            venueOrdersRepository = venueOrdersRepository,
                            staffCallRepository = staffCallRepository,
                        ),
                ),
            contextAssembler = AiContextAssembler(),
            venueAccessRepository = venueAccessRepository,
            venueSettingsRepository = venueSettingsRepository,
            auditLogger = AuditLogAiAuditLogger(auditLogRepository),
        )
    val platformVenueRepository = PlatformVenueRepository(dataSource)
    val venuePublication = VenuePublicationService(dataSource)
    val subscriptionSettingsRepository = PlatformSubscriptionSettingsRepository(dataSource)
    val platformUserRepository = PlatformUserRepository(dataSource)
    val platformVenueMemberRepository = PlatformVenueMemberRepository(dataSource)
    val venueOwnerAccountRepository = VenueOwnerAccountRepository(dataSource)
    val billingInvoiceRepository = BillingInvoiceRepository(dataSource)
    val billingAdjustmentRepository = BillingAdjustmentRepository(dataSource)
    val billingPaymentRepository = BillingPaymentRepository(dataSource)
    val billingNotificationRepository = BillingNotificationRepository(dataSource)
    val billingProviderRegistry =
        BillingProviderRegistry(
            listOf(
                FakeBillingProvider(),
                GenericHmacBillingProvider(genericBillingConfig),
            ),
        )
    val resolvedBillingProvider = billingProviderRegistry.resolve(billingConfig.normalizedProvider)
    if (resolvedBillingProvider == null) {
        if (appEnv == "prod" || appEnv == "production") {
            throw IllegalStateException("Unknown billing provider '${billingConfig.provider}' in production")
        }
        logger.warn("Unknown billing provider '{}', falling back to FAKE", billingConfig.provider)
    }
    if (resolvedBillingProvider is GenericHmacBillingProvider) {
        genericBillingConfig.validateRequired()
    }
    val billingProvider = resolvedBillingProvider ?: FakeBillingProvider()
    val subscriptionBillingHooks =
        SubscriptionBillingHooks(subscriptionRepository, Clock.system(subscriptionBillingConfig.timeZone))
    val billingService =
        BillingService(
            provider = billingProvider,
            invoiceRepository = billingInvoiceRepository,
            paymentRepository = billingPaymentRepository,
            hooks = subscriptionBillingHooks,
        )
    val billingOverviewService =
        BillingOverviewService(
            subscriptionRepository = subscriptionRepository,
            settingsRepository = subscriptionSettingsRepository,
            invoiceRepository = billingInvoiceRepository,
            adjustmentRepository = billingAdjustmentRepository,
            billingService = billingService,
            provider = billingProvider,
            config = subscriptionBillingConfig,
            maintenanceActive = stagingMaintenancePolicy.active,
        )
    val subscriptionBillingEngine =
        SubscriptionBillingEngine(
            dataSource = dataSource,
            venueRepository = SubscriptionBillingVenueRepository(dataSource),
            settingsRepository = subscriptionSettingsRepository,
            billingService = billingService,
            invoiceRepository = billingInvoiceRepository,
            adjustmentRepository = billingAdjustmentRepository,
            notificationRepository = billingNotificationRepository,
            subscriptionRepository = subscriptionRepository,
            auditLogRepository = auditLogRepository,
            config = subscriptionBillingConfig,
            platformOwnerUserId = platformConfig.ownerUserId,
            json = json,
        )
    val tableTokenResolver = overrides.tableTokenResolver ?: tableTokenRepository::resolve

    if (dataSource != null) {
        logger.info("DB enabled with jdbcUrl={}", redactJdbcUrl(dbConfig.jdbcUrl.orEmpty()))
    }

    if (
        (appEnv == "prod" || appEnv == "production") &&
        telegramConfig.enabled &&
        telegramConfig.mode == TelegramBotConfig.Mode.WEBHOOK &&
        dataSource == null
    ) {
        logger.error("Webhook mode requires database configuration in production")
        throw IllegalStateException("Webhook mode requires database configuration in production")
    }
    val staffInviteConfig =
        earlyStagingProductStaffInviteConfig
            ?: StaffInviteConfig.from(
                config = appConfig,
                appEnv = appEnv,
                requireExplicitSecret = false,
            )
    var telegramScope: CoroutineScope? = null
    var telegramApiClient: TelegramApiClient? = null
    var telegramRouter: TelegramBotRouter? = null
    var telegramWebhookWorkerScope: CoroutineScope? = null
    var telegramWebhookWorkerJob: Job? = null
    val stagingPolling =
        if (appEnv == "staging" && productionGate == null) {
            StagingPollingSignal(telegramConfig.longPollingTimeoutSeconds)
        } else {
            null
        }
    var telegramLongPollingWorkerJob: Job? = null
    var telegramOutboxWorkerScope: CoroutineScope? = null
    var telegramOutboxWorkerJob: Job? = null
    val telegramInboundUpdateQueueRepository = TelegramInboundUpdateQueueRepository(dataSource)
    val bookingMessageStaffChatNotifier =
        BookingMessageStaffChatNotifier(
            outboxEnqueuer = telegramOutboxEnqueuer,
            isTelegramActive = { telegramConfig.enabled && !telegramConfig.token.isNullOrBlank() },
            webAppPublicUrl = { telegramConfig.webAppPublicUrl },
        )
    val staffChatNotifierScope =
        CoroutineScope(
            SupervisorJob() + Dispatchers.IO + CoroutineName("staff-chat-notifier"),
        )
    val databaseWriterScope = CoroutineScope(SupervisorJob() + Dispatchers.IO + CoroutineName("database-writers"))
    val staffChatLinkCodeRepository =
        StaffChatLinkCodeRepository(
            dataSource = dataSource,
            pepper = telegramConfig.staffChatLinkSecretPepper,
            ttlSeconds = telegramConfig.staffChatLinkTtlSeconds,
        )
    val telegramVenueContextRepository = TelegramVenueContextRepository(dataSource)
    val venueStaffRepository = VenueStaffRepository(dataSource, auditLogRepository)
    val venueStaffProfileRepository = VenueStaffProfileRepository(dataSource, json)
    val staffOperationsClock = overrides.staffScheduleClock ?: Clock.systemUTC()
    val venueStaffModuleSettingsRepository =
        VenueStaffModuleSettingsRepository(dataSource, staffOperationsClock)
    val venueStaffModuleGuard = VenueStaffModuleGuard(venueStaffModuleSettingsRepository)
    val staffPhotoConfig = StaffPhotoStorageConfig.from(appConfig, appEnv)
    val staffPhotoStorage = overrides.staffPhotoStorage ?: staffPhotoConfig.createStorage()
    val staffPhotoRepository =
        StaffPhotoRepository(dataSource, venueStaffProfileRepository, auditLogRepository, staffOperationsClock)
    val infoMediaConfig = StaffPhotoStorageConfig.from(appConfig, appEnv, "venue.infoMedia.enabled")
    val infoMediaStorage = overrides.venueInfoMediaStorage ?: infoMediaConfig.createVenueInfoStorage()
    val infoMediaRepository = VenueInfoMediaRepository(dataSource, auditLogRepository, staffOperationsClock)
    val infoMediaService =
        VenueInfoMediaService(
            infoMediaRepository,
            venueInfoSectionsRepository,
            infoMediaStorage,
            overrides.venueInfoPdfValidator ?: com.hookah.platform.backend.miniapp.venue.media.pdf.PdfWorkerClient()
                ::validate,
        )
    val menuItemPhotoService =
        MenuItemPhotoService(
            MenuItemPhotoRepository(dataSource, auditLogRepository, staffOperationsClock),
            infoMediaStorage,
            miniAppAbuseProtection,
            uploads = infoMediaService.uploads,
            reads = infoMediaService.reads,
        )
    val venueBrandingService =
        VenueBrandingService(
            VenueBrandingRepository(dataSource, auditLogRepository, staffOperationsClock),
            infoMediaStorage,
            miniAppAbuseProtection,
            uploads = infoMediaService.uploads,
            reads = infoMediaService.reads,
            enabled =
                !stagingMaintenancePolicy.active &&
                    (overrides.venueBrandingEnabled ?: (System.getenv("VENUE_BRANDING_ENABLED") == "true")),
        )
    val seatingRepository =
        SeatingRepository(
            dataSource,
            clock = overrides.seatingClock ?: Clock.systemUTC(),
            changes = ordersRepository.changes,
        )
    val hallPlanService = HallPlanService(seatingRepository, infoMediaStorage)
    val guestTodayStaffResolver = GuestTodayStaffResolver(venueStaffProfileRepository, staffPhotoRepository)
    val guestVenueReadService =
        GuestVenueReadService(
            guestVenueRepository = guestVenueRepository,
            guestFavoritesRepository = guestFavoritesRepository,
            venueInfoSectionsRepository = venueInfoSectionsRepository,
            venueInfoSectionMediaRepository = venueInfoSectionMediaRepository,
            subscriptionRepository = subscriptionRepository,
            venueBookingHoursRepository = venueBookingHoursRepository,
            venueSettingsRepository = venueSettingsRepository,
            venuePromotionRepository = venuePromotionRepository,
            venueStaffModuleSettingsRepository = venueStaffModuleSettingsRepository,
            guestTodayStaffResolver = guestTodayStaffResolver,
            clock = staffOperationsClock,
            branding = venueBrandingService,
        )
    val staffPhotoService =
        StaffPhotoService(
            staffPhotoRepository,
            staffPhotoStorage,
            { venueId -> guestVenueReadService.getTodayStaff(venueId).map { it.id }.toSet() },
            staffPhotoConfig.maxInputBytes,
        )
    val staffInviteRepository =
        StaffInviteRepository(
            dataSource = dataSource,
            pepper = staffInviteConfig.secretPepper,
        )
    val staffChatNotificationRepository =
        StaffChatNotificationRepository(dataSource, telegramTrafficPolicy, stagingMaintenancePolicy)
    val staffChatNotifier =
        StaffChatNotifier(
            venueRepository = venueRepository,
            notificationRepository = staffChatNotificationRepository,
            venueSettingsRepository = venueSettingsRepository,
            isTelegramActive = { telegramConfig.enabled && !telegramConfig.token.isNullOrBlank() },
            trafficPolicy = telegramTrafficPolicy,
            maintenancePolicy = stagingMaintenancePolicy,
            scope = staffChatNotifierScope,
            json = telegramJson,
            venueMiniAppUrl = { venueId ->
                telegramConfig.webAppPublicUrl?.let { url ->
                    buildWebAppUrl(
                        url,
                        mapOf(
                            "mode" to "venue",
                            "venueId" to venueId.toString(),
                        ),
                    )
                }
            },
            venueOrdersRepository = venueOrdersRepository,
            staffCallRepository = staffCallRepository,
        )
    val guestStaffChatNotifier = overrides.staffChatNotifier ?: staffChatNotifier
    val botPreparedCheckouts = dataSource?.let(::BotPreparedCheckoutRepository)
    val checkoutNotifications =
        GuestCheckoutNotifications(
            telegramOutboxRepository,
            telegramOutboxEnqueuer,
            venueOrdersRepository,
            staffChatNotifier,
            botPreparedCheckouts,
            telegramJson,
            enabled =
                (telegramConfig.enabled && !telegramConfig.token.isNullOrBlank()) ||
                    (appEnv == "test" && overrides.enableCheckoutOutboxInTests),
            users = userRepository,
            recoverLegacy = stagingMaintenancePolicy.allowsAutonomousWrites,
        )
    if (telegramConfig.enabled && !telegramConfig.token.isNullOrBlank()) {
        telegramScope =
            CoroutineScope(
                SupervisorJob() + Dispatchers.Default + CoroutineName("telegram-bot"),
            )
        val botScope = telegramScope!!
        val requestTimeoutMs = (telegramConfig.longPollingTimeoutSeconds + 15L) * 1000
        val socketTimeoutMs = (telegramConfig.longPollingTimeoutSeconds + 10L) * 1000
        telegramApiClient =
            TelegramApiClient(
                token = telegramConfig.token!!,
                client =
                    overrides.telegramHttpClientFactory?.invoke(telegramJson)
                        ?: HttpClient(Java) {
                            install(ContentNegotiation) { json(telegramJson) }
                            install(HttpTimeout) {
                                connectTimeoutMillis = 10_000
                                socketTimeoutMillis = socketTimeoutMs
                                requestTimeoutMillis = requestTimeoutMs
                            }
                        },
                json = telegramJson,
                trafficPolicy = telegramTrafficPolicy,
                maintenancePolicy = stagingMaintenancePolicy,
                webAppPublicUrl = telegramConfig.webAppPublicUrl,
                miniAppEntryEnabled = telegramConfig.miniAppEntryEnabled,
            )
        telegramRouter =
            TelegramBotRouter(
                telegramLink = browserStore?.let { it::confirmTelegramLink },
                venueInfoMediaService = infoMediaService,
                menuItemPhotoService = menuItemPhotoService,
                config = telegramConfig,
                apiClient = telegramApiClient,
                outboxEnqueuer = telegramOutboxEnqueuer,
                idempotencyRepository = IdempotencyRepository(dataSource),
                userRepository = userRepository,
                tableTokenRepository = tableTokenRepository,
                chatContextRepository = chatContextRepository,
                dialogStateRepository = dialogStateRepository,
                botPreparedCheckouts = botPreparedCheckouts,
                checkoutNotifications = checkoutNotifications,
                ordersRepository = ordersRepository,
                staffCallRepository = staffCallRepository,
                staffChatLinkCodeRepository = staffChatLinkCodeRepository,
                guestBookingRepository = guestBookingRepository,
                venueRepository = venueRepository,
                venueBookingHoursRepository = venueBookingHoursRepository,
                venueMenuSectionImagesRepository = venueMenuSectionImagesRepository,
                venueMenuRepository = venueMenuRepository,
                venueTableRepository = venueTableRepository,
                venueAccessRepository = venueAccessRepository,
                venueContextRepository = telegramVenueContextRepository,
                venueStaffRepository = venueStaffRepository,
                staffInviteRepository = staffInviteRepository,
                staffInviteConfig = staffInviteConfig,
                billingOverviewService = billingOverviewService,
                subscriptionRepository = subscriptionRepository,
                guestMenuRepository = guestMenuRepository,
                tableSessionRepository = tableSessionRepository,
                guestTabsRepository = guestTabsRepository,
                platformVenueRepository = platformVenueRepository,
                venuePublication = venuePublication,
                platformSubscriptionSettingsRepository = subscriptionSettingsRepository,
                platformVenueMemberRepository = platformVenueMemberRepository,
                venueOwnerAccountRepository = venueOwnerAccountRepository,
                tableSessionTtl = tableSessionConfig.ttl,
                json = telegramJson,
                venueConnectionRequestRepository = venueConnectionRequestRepository,
                venueOnboardingService = venueOnboardingService,
                scope = botScope,
                venueInfoSectionsRepository = venueInfoSectionsRepository,
                venueInfoSectionMediaRepository = venueInfoSectionMediaRepository,
                venueOrdersRepository = venueOrdersRepository,
                venueStatsRepository = venueStatsRepository,
                venuePromotionRepository = venuePromotionRepository,
                venuePromotionMediaRepository = venuePromotionMediaRepository,
                venuePromotionRuleRepository = venuePromotionRuleRepository,
                promotionPlacementRepository = promotionPlacementRepository,
                promotionVenuePlacementRepository = promotionVenuePlacementRepository,
                loyaltyRepository = loyaltyRepository,
                venueSettingsRepository = venueSettingsRepository,
                visitRepository = visitRepository,
                guestFavoritesRepository = guestFavoritesRepository,
                visitFeedbackRepository = visitFeedbackRepository,
                aiAssistantService = aiAssistantService,
                staffChatNotifier = staffChatNotifier,
                auditLogRepository = auditLogRepository,
                shiftExtensionRepository = shiftExtensionRepository,
                supportThreadRepository = supportThreadRepository,
                bookingRemindersEnabled = bookingReminderWorkerConfig.enabled,
                repeatOrderResolver = repeatOrderResolver,
                guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                trafficPolicy = telegramTrafficPolicy,
                maintenancePolicy = stagingMaintenancePolicy,
                miniAppAbuseProtection = miniAppAbuseProtection,
                recipientLocks = telegramRecipientLocks,
            )

        when (telegramConfig.mode) {
            TelegramBotConfig.Mode.LONG_POLLING -> {
                val router = telegramRouter!!
                val getUpdates = telegramApiClient::getUpdates
                val worker =
                    TelegramLongPollingWorker(
                        getUpdates = stagingPolling?.observe(getUpdates) ?: getUpdates,
                        canLongPoll = { productionGate?.admitsHttp(true) != false },
                        canDispatch = { productionGate?.telegramDispatchAllowed() != false },
                        onPollingSuccess = { productionGate?.pollingSucceeded() },
                        onProductionFailure = productionGate?.let { it::pollingFailed },
                        getWebhookUrl = { telegramApiClient.getWebhookInfo().url },
                        processUpdate = router::process,
                        trafficPolicy = telegramTrafficPolicy,
                        maintenancePolicy = stagingMaintenancePolicy,
                        timeoutSeconds = telegramConfig.longPollingTimeoutSeconds,
                        scope = botScope,
                    )
                telegramLongPollingWorkerJob =
                    productionGate?.supervise(botScope, polling = true, start = worker::start)
                        ?: runBlocking { worker.start() }
            }

            TelegramBotConfig.Mode.WEBHOOK -> {
                logger.info("Telegram webhook mode enabled at {}", telegramConfig.webhookPath)
                if (dataSource != null) {
                    val router = telegramRouter!!
                    telegramWebhookWorkerScope =
                        CoroutineScope(
                            SupervisorJob() + Dispatchers.IO + CoroutineName("telegram-webhook-worker"),
                        )
                    val worker =
                        TelegramInboundUpdateWorker(
                            repository = telegramInboundUpdateQueueRepository,
                            processUpdate = router::process,
                            json = telegramJson,
                            scope = telegramWebhookWorkerScope!!,
                            trafficPolicy = telegramTrafficPolicy,
                            maintenancePolicy = stagingMaintenancePolicy,
                            metrics = appMetrics,
                        )
                    telegramWebhookWorkerJob = worker.start()
                } else {
                    logger.warn("Telegram webhook worker disabled: database is not configured")
                }
            }
        }

        if (dataSource != null) {
            telegramOutboxWorkerScope =
                CoroutineScope(
                    SupervisorJob() + Dispatchers.IO + CoroutineName("telegram-outbox-worker"),
                )
            val outboxRateLimiter =
                InMemoryTelegramRateLimiter(
                    minInterval = Duration.ofMillis(telegramConfig.outbox.perChatMinIntervalMillis),
                )
            val outboxWorker =
                TelegramOutboxWorker(
                    repository = telegramOutboxRepository,
                    apiClientProvider = { telegramApiClient },
                    hasGuestBinding = { chatContextRepository.get(it) != null },
                    checkoutNotifications = checkoutNotifications,
                    dutyNotifications = true,
                    canDispatch = { productionGate?.telegramDispatchAllowed() != false },
                    json = telegramJson,
                    rateLimiter = outboxRateLimiter,
                    config = telegramConfig.outbox,
                    scope = telegramOutboxWorkerScope!!,
                    metrics = appMetrics,
                    recipientLocks = telegramRecipientLocks,
                    guestMenuPhotoDispatch = { message, payload, client ->
                        telegramRouter?.dispatchGuestMenuPhoto(message, payload, client)
                            ?: com.hookah.platform.backend.telegram.TelegramCallResult.TrafficDenied
                    },
                    venueInfoDispatch = { message, payload, client ->
                        telegramRouter?.dispatchVenueInfo(message, payload, client)
                            ?: com.hookah.platform.backend.telegram.TelegramCallResult.TrafficDenied
                    },
                )
            telegramOutboxWorkerJob =
                productionGate?.supervise(telegramOutboxWorkerScope!!) { outboxWorker.start() } ?: outboxWorker.start()
        } else {
            logger.warn("Telegram outbox worker disabled: database is not configured")
        }
    }

    monitor.subscribe(ApplicationStarted) {
        if (dataSource != null) {
            if (stagingMaintenancePolicy.allowsAutonomousWrites) {
                fun startWriters() =
                    databaseWriterScope.launch {
                        supervisorScope {
                            if ((staffPhotoStorage.available || infoMediaStorage.available) && appEnv != "test") {
                                launch {
                                    while (isActive) {
                                        try {
                                            staffPhotoService.cleanup()
                                            infoMediaService.cleanup()
                                        } catch (
                                            e: CancellationException,
                                        ) {
                                            throw e
                                        } catch (_: Exception) {
                                            logger.warn("Staff photo cleanup deferred")
                                        }
                                        delay(60_000)
                                    }
                                }
                            }
                            if (infoMediaStorage.available && appEnv != "test") {
                                launch {
                                    while (isActive) {
                                        try {
                                            menuItemPhotoService.cleanup()
                                        } catch (e: CancellationException) {
                                            throw e
                                        } catch (_: Exception) {
                                            logger.warn("Menu item photo cleanup deferred")
                                        }
                                        delay(60_000)
                                    }
                                }
                            }
                            if (venueBrandingService.enabled && infoMediaStorage.available && appEnv != "test") {
                                launch {
                                    while (isActive) {
                                        try {
                                            venueBrandingService.cleanup()
                                        } catch (e: CancellationException) {
                                            throw e
                                        } catch (_: Exception) {
                                            logger.warn("Venue branding cleanup deferred")
                                        }
                                        delay(60_000)
                                    }
                                }
                            }
                            SubscriptionBillingJob(
                                engine = subscriptionBillingEngine,
                                intervalSeconds = subscriptionBillingConfig.intervalSeconds,
                            ).start(this)
                            if (overrides.isTableSessionCleanupEnabled(appEnv)) {
                                TableSessionCleanupWorker(
                                    repository = tableSessionRepository,
                                    intervalMillis = tableSessionConfig.cleanupInterval.toMillis(),
                                    scope = this,
                                ).start()
                            }
                            if (bookingExpiryWorkerConfig.enabled) {
                                BookingExpiryWorker(
                                    repository = guestBookingRepository,
                                    interval = bookingExpiryWorkerConfig.interval,
                                    batchSize = bookingExpiryWorkerConfig.batchSize,
                                    scope = this,
                                ).start()
                            } else {
                                logger.info("Booking expiry worker disabled by config")
                            }
                            if (bookingReminderWorkerConfig.enabled) {
                                BookingReminderWorker(
                                    repository = guestBookingRepository,
                                    outboxEnqueuer = telegramOutboxEnqueuer,
                                    outboundClaimScope = telegramTrafficPolicy.outboundClaimScope,
                                    venueSettingsRepository = venueSettingsRepository,
                                    interval = bookingReminderWorkerConfig.interval,
                                    batchSize = bookingReminderWorkerConfig.batchSize,
                                    scope = this,
                                ).start()
                            } else {
                                logger.info("Booking reminder worker disabled by config")
                            }
                            awaitCancellation()
                        }
                    }
                productionGate?.supervise(databaseWriterScope, botEnabled = telegramConfig.enabled) { startWriters() }
                    ?: startWriters()
            } else {
                logger.info("Autonomous application writers disabled by staging maintenance policy")
            }
            logger.info("Visit feedback worker disabled for History-only feedback MVP")
        } else {
            logger.info("Subscription billing job disabled: database is not configured")
            logger.info("Table session cleanup worker disabled: database is not configured")
            logger.info("Booking expiry worker disabled: database is not configured")
            logger.info("Booking reminder worker disabled: database is not configured")
            logger.info("Visit feedback worker disabled for History-only feedback MVP")
        }
        if (
            telegramConfig.enabled &&
            !telegramConfig.token.isNullOrBlank() &&
            stagingMaintenancePolicy.allowsBotGlobalOperation(
                StagingMaintenancePolicy.BotGlobalOperation.COMMAND_CONFIGURATION,
            )
        ) {
            val apiClient = telegramApiClient
            val scope = telegramScope
            if (apiClient != null && scope != null) {
                scope.launch {
                    productionGate?.awaitActivation()
                    overrides.telegramCommandMenuConfigurator(apiClient)
                }
            }
        }
    }
    monitor.subscribe(ApplicationStopPreparing) { ordersRepository.changes.stopWaiting() }
    monitor.subscribe(ApplicationStopping) {
        logger.info("Application stopping, closing resources")
        databaseWriterScope.cancel()
        staffPhotoStorage.close()
        infoMediaStorage.close()
        httpClient.close()
        telegramApiClient?.close()
        telegramLongPollingWorkerJob?.cancel()
        telegramScope?.cancel()
        telegramWebhookWorkerJob?.cancel()
        telegramWebhookWorkerScope?.cancel()
        telegramOutboxWorkerJob?.cancel()
        telegramOutboxWorkerScope?.cancel()
        staffChatNotifierScope.cancel()
        DatabaseFactory.close(dataSource)
    }
    monitor.subscribe(ApplicationStopped) {
        logger.info("Application stopped")
    }

    suspend fun databaseReady(): Boolean =
        withContext(Dispatchers.IO) { dataSource?.connection?.use { it.isValid(2) } == true }

    if (productionGate != null) {
        val applicationScope = this
        launch {
            while (isActive) {
                if (productionGate.admitsHttp(telegramConfig.enabled)) {
                    productionGate.checkDatabase(applicationScope, ::databaseReady)
                }
                delay(1_000)
            }
        }
        intercept(ApplicationCallPipeline.Setup) {
            val publicIngress = call.request.headers["X-Hookah-Pilot-Ingress"] == "public"
            val recoveryProbe =
                !publicIngress &&
                    productionGate.recoveryProbeAllowed(call.request.httpMethod.value, call.request.path()) &&
                    (!productionGate.recoveryHeld() || call.request.headers["X-Hookah-Recovery-Probe"] == "1")
            if (productionGate.recoveryHeld() && !recoveryProbe ||
                (publicIngress || productionGate.recoveryInstallation() && !recoveryProbe) && (
                    !productionGate.admitsHttp(telegramConfig.enabled) ||
                        !productionGate.checkDatabase(applicationScope, ::databaseReady) ||
                        !productionGate.admitsHttp(telegramConfig.enabled)
                )
            ) {
                call.response.headers.append("X-Hookah-Maintenance", "closed")
                call.respond(HttpStatusCode.ServiceUnavailable)
                finish()
            }
        }
    }

    installSafeHttpRequestObservability()

    install(CORS) {
        allowMethod(HttpMethod.Options)
        allowMethod(HttpMethod.Get)
        allowMethod(HttpMethod.Post)
        allowMethod(HttpMethod.Put)
        allowMethod(HttpMethod.Patch)
        allowMethod(HttpMethod.Delete)
        allowHeader(HttpHeaders.ContentType)
        allowHeader(HttpHeaders.Authorization)
        allowHeader("Idempotency-Key")
        allowHeader("X-Staff-Foreground")
        allowHeader("X-Visit-Table")
        allowHeader("X-Order-Revision")
        exposeHeader("X-Order-Revision")
        allowHeader("X-Media-Request-Id")
        allowHeader("X-Media-Previous-Id")
        allowHeader("X-Media-Revision")
        allowHeader("X-Replaces-Media")
        appConfig.corsAllowedHosts().forEach { spec ->
            allowHost(spec.host, schemes = spec.schemes)
        }
    }

    install(MicrometerMetrics) {
        registry = appMetrics.registry
    }

    install(ServerContentNegotiation) {
        json(json)
    }

    install(StatusPages) {
        exception<ContentTransformationException> { call, cause ->
            if (!call.isApiRequest()) {
                throw cause
            }
            call.respondInvalidRequestBody()
        }
        exception<BadRequestException> { call, cause ->
            if (!call.isApiRequest()) {
                throw cause
            }
            call.respondInvalidRequestBody()
        }
        exception<ApiException> { call, cause ->
            if (!call.isApiRequest()) {
                throw cause
            }
            call.respondApiError(
                status = cause.httpStatus,
                code = cause.code,
                message = cause.message,
                details = cause.details,
            )
        }
        exception<Throwable> { call, cause ->
            if (!call.isApiRequest()) {
                throw cause
            }
            if (cause is CancellationException) {
                throw cause
            }
            logger.warn(
                "Unhandled API error requestId={} method={} category={} errorType={}",
                call.safeRequestId,
                call.safeHttpMethod(),
                call.safeHttpRouteCategory(),
                cause::class.qualifiedName ?: cause::class.simpleName,
            )
            call.respondApiError(
                status = HttpStatusCode.InternalServerError,
                code = ApiErrorCodes.INTERNAL_ERROR,
                message = "Internal error",
            )
        }
        status(HttpStatusCode.NotFound) { call, _ ->
            if (call.isApiRequest()) {
                call.respondApiError(
                    status = HttpStatusCode.NotFound,
                    code = ApiErrorCodes.NOT_FOUND,
                    message = "Not found",
                )
            }
        }
        status(HttpStatusCode.MethodNotAllowed) { call, _ ->
            if (call.isApiRequest()) {
                call.respondApiError(
                    status = HttpStatusCode.MethodNotAllowed,
                    code = ApiErrorCodes.INVALID_INPUT,
                    message = "Method not allowed",
                )
            }
        }
    }

    install(Authentication) {
        jwt("miniapp-session") {
            val algorithm = Algorithm.HMAC256(sessionTokenConfig.jwtSecret)
            val verification =
                JWT.require(algorithm)
                    .withIssuer(sessionTokenConfig.issuer)
                    .withAudience(sessionTokenConfig.audience)
            verifier(
                overrides.staffSessionClock?.let { (verification as JWTVerifier.BaseVerification).build(it) }
                    ?: verification.build(),
            )
            validate { credentials ->
                val subject = credentials.payload.subject ?: return@validate null
                subject.toLongOrNull() ?: return@validate null
                JWTPrincipal(credentials.payload)
            }
            challenge { _, _ ->
                if (stagingMaintenancePolicy.active) {
                    call.respondApiError(
                        status = HttpStatusCode.ServiceUnavailable,
                        code = ApiErrorCodes.SERVICE_UNAVAILABLE,
                        message = "Service unavailable",
                    )
                } else {
                    call.respondApiError(
                        status = HttpStatusCode.Unauthorized,
                        code = ApiErrorCodes.UNAUTHORIZED,
                        message = "Unauthorized",
                    )
                }
            }
        }
    }

    val venuePublicLinks =
        com.hookah.platform.backend.venue.links.VenuePublicLinksRepository(
            dataSource,
            platformConfig.ownerUserId,
        )
    val personalDuties =
        PersonalDuties(dataSource, auditLogRepository, staffOperationsClock) { chat ->
            telegramConfig.enabled && !telegramConfig.token.isNullOrBlank() &&
                telegramTrafficPolicy.allowsOutboundChat(chat) && stagingMaintenancePolicy.allowsOutboundChat(chat)
        }
    routing {
        venuePublicEntryRoutes(
            venuePublicLinks,
            guestVenueRepository,
            subscriptionRepository,
            venuePublicLinkConfig,
            stagingMaintenancePolicy.active,
            browserOrigin = browserStore?.config?.origin,
        )
        publicGuestRoutes(
            guestVenueRepository,
            guestMenuRepository,
            guestVenueReadService,
            subscriptionRepository,
            venuePublicLinks,
            venuePublicLinkConfig,
            browserStore?.config?.origin,
            menuItemPhotoService,
            venueBrandingService,
            stagingMaintenancePolicy,
            staffPhotoService,
            miniAppAbuseProtection,
        )
        get("/health") {
            call.respond(HealthResponse(status = "ok"))
        }

        get("/db/health") {
            val dataSourceToUse = dataSource
            if (dataSourceToUse == null) {
                call.respond(HttpStatusCode.ServiceUnavailable, DbHealthResponse(status = "disabled"))
                return@get
            }

            try {
                val isOk =
                    productionGate?.checkDatabase(this@moduleWithOverrides, ::databaseReady) ?: databaseReady()

                if (isOk) {
                    call.respond(DbHealthResponse(status = "ok"))
                } else {
                    call.respond(
                        HttpStatusCode.ServiceUnavailable,
                        DbHealthResponse(status = "error", message = "db_unavailable"),
                    )
                }
            } catch (e: Exception) {
                val safeMessage =
                    (e.message ?: "unknown error")
                        .replace(Regex("[\\r\\n\\t]"), " ")
                        .take(200)
                logger.warn("DB health check failed: {} {}", e::class.simpleName, safeMessage)
                logger.debug("DB health check failed", e)
                call.respond(
                    HttpStatusCode.ServiceUnavailable,
                    DbHealthResponse(status = "error", message = "db_unavailable"),
                )
            }
        }

        if (telegramConfig.enabled && telegramConfig.mode == TelegramBotConfig.Mode.WEBHOOK) {
            get("/telegram/queue/health") {
                try {
                    val depth = telegramInboundUpdateQueueRepository.queueDepth()
                    call.respond(TelegramQueueHealthResponse(status = "ok", depth = depth))
                } catch (e: DatabaseUnavailableException) {
                    call.respond(
                        HttpStatusCode.ServiceUnavailable,
                        TelegramQueueHealthResponse(status = "db_unavailable"),
                    )
                }
            }
        }

        get("/metrics") {
            if (dataSource != null) {
                try {
                    appMetrics.setInboundQueueDepth(telegramInboundUpdateQueueRepository.queueDepth())
                    appMetrics.setOutboundQueueDepth(telegramOutboxRepository.queueDepth())
                } catch (_: DatabaseUnavailableException) {
                    logger.debug("Skipping queue metrics refresh: db unavailable")
                }
            }
            call.respondText(appMetrics.scrape(), ContentType.parse("text/plain; version=0.0.4"))
        }

        get("/version") {
            val time = DateTimeFormatter.ISO_INSTANT.format(Instant.now())
            val polling =
                if (telegramConfig.enabled && productionGate != null &&
                    (productionGate.recoveryHeld() || productionGate.telegramRecoveryPending()) &&
                    call.request.headers["X-Hookah-Recovery-Probe"] == "1"
                ) {
                    val api = checkNotNull(telegramApiClient)
                    api.recoveryPollingState()
                } else if (stagingPolling != null) {
                    call.response.header(HttpHeaders.CacheControl, "no-store")
                    if (telegramConfig.enabled) stagingPolling.state(telegramLongPollingWorkerJob) else "disabled"
                } else {
                    productionGate?.pollingState(telegramConfig.enabled)
                }
            val recoveryClosed =
                if (productionGate?.recoveryInstallation() == true) {
                    !productionGate.admitsHttp(telegramConfig.enabled)
                } else {
                    null
                }
            call.respond(
                VersionResponse(
                    service = "backend",
                    env = appEnv,
                    version = appVersion,
                    time = time,
                    instance = productionGate?.instance,
                    polling = polling,
                    recoveryGateClosed = recoveryClosed,
                ),
            )
        }

        billingWebhookRoutes(
            config = billingConfig,
            providerRegistry = billingProviderRegistry,
            billingService = billingService,
            maintenancePolicy = stagingMaintenancePolicy,
        )

        browserStore?.let { store ->
            browserRoutes(
                BrowserAccess(
                    store, sessionTokenService, workSessions, appConfig, telegramTrafficPolicy, staffInviteRepository,
                    venueStaffRepository, venueOwnerAccountRepository, auditLogRepository,
                ),
            )
        }
        miniAppAuthRoutes(
            browser = browserStore?.config,
            botUsername = telegramConfig.botUsername,
            appConfig = appConfig,
            sessionTokenService = sessionTokenService,
            workSessions = workSessions,
            tokenClock = tokenClock,
            userRepository = userRepository,
            telegramTrafficPolicy = telegramTrafficPolicy,
            maintenancePolicy = stagingMaintenancePolicy,
            abuseProtection = miniAppAbuseProtection,
        )

        val visits =
            BrowserTableVisits(
                guestOrderTransactionCoordinator,
                tableSessionRepository,
                guestTabsRepository,
                subscriptionRepository,
                sessionTokenService,
            )
        visits.installPublic(this, tableTokenResolver, stagingMaintenancePolicy.active)
        browserStore?.let { browserVisitClaims(it, telegramTrafficPolicy, visits) }
        publicTableRoutes(
            tableLinks,
            tableTokenResolver,
            guestVenueRepository,
            subscriptionRepository,
            guestMenuRepository,
            stagingMaintenancePolicy.active,
            photos = menuItemPhotoService,
        )
        val guestInfoMediaDownloader: (suspend (String) -> TelegramDownloadedFile?)? =
            overrides.telegramFileDownloader ?: telegramApiClient?.let { client ->
                { fileId -> client.downloadFile(fileId) }
            }

        route("/api") {
            route("/guest") {
                guestVenueInfoMediaRoutes(
                    guestVenueRepository = guestVenueRepository,
                    venueInfoSectionsRepository = venueInfoSectionsRepository,
                    venueInfoSectionMediaRepository = venueInfoSectionMediaRepository,
                    subscriptionRepository = subscriptionRepository,
                    telegramFileDownloader = guestInfoMediaDownloader,
                    mediaService = infoMediaService,
                    maintenancePolicy = stagingMaintenancePolicy,
                )
            }
        }

        authenticate("miniapp-session") {
            install(TelegramTrafficPolicySessionGuard) {
                sessionClock = tokenClock
                this.duties = personalDuties
                this.visits = visits
                users = userRepository
                this.workSessions = workSessions
                this.browserStore = browserStore
                trafficPolicy = telegramTrafficPolicy
                maintenancePolicy = stagingMaintenancePolicy
            }
            route("/api") {
                dutyRoutes(personalDuties)
                visits.installStaff(this)
                venuePublicationRoutes(
                    venuePublication,
                    guestVenueRepository,
                    subscriptionRepository,
                    stagingMaintenancePolicy.active,
                )
                venuePublicLinkApiRoutes(
                    venuePublicLinks,
                    guestVenueRepository,
                    subscriptionRepository,
                    venuePublicLinkConfig,
                    stagingMaintenancePolicy.active,
                    browserOrigin = browserStore?.config?.origin,
                )
                route("/guest") {
                    guestProfileRoutes(userRepository)
                    guestOnboardingRoutes(venueOnboardingService, miniAppAbuseProtection)
                    guestLoyaltyRoutes(loyaltyRepository, guestVenueRepository, subscriptionRepository)
                    guestVenueRoutes(
                        guestVenueRepository = guestVenueRepository,
                        guestFavoritesRepository = guestFavoritesRepository,
                        guestMenuRepository = guestMenuRepository,
                        subscriptionRepository = subscriptionRepository,
                        guestVenueReadService = guestVenueReadService,
                        photos = menuItemPhotoService,
                        maintenancePolicy = stagingMaintenancePolicy,
                        branding = venueBrandingService,
                    )
                    guestFavoritesRoutes(
                        guestFavoritesRepository = guestFavoritesRepository,
                        photos = menuItemPhotoService,
                        maintenancePolicy = stagingMaintenancePolicy,
                    )
                    guestTableResolveRoutes(
                        transactions = guestOrderTransactionCoordinator,
                        tableTokenResolver = tableTokenResolver,
                        guestVenueRepository = guestVenueRepository,
                        subscriptionRepository = subscriptionRepository,
                        tableSessionRepository = tableSessionRepository,
                        tableSessionConfig = tableSessionConfig,
                        guestTabsRepository = guestTabsRepository,
                        platformOwnerUserId = platformConfig.ownerUserId,
                        guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                        afterPlatformGuestTeardown =
                            overrides.afterPlatformGuestTeardown ?: { ended ->
                                telegramRouter?.completePlatformGuestTeardownFromMiniApp(ended)
                                Unit
                            },
                    )
                    guestTabsRoutes(
                        guestTabsRepository = guestTabsRepository,
                        guestVenueRepository = guestVenueRepository,
                        subscriptionRepository = subscriptionRepository,
                        tableSessionConfig = tableSessionConfig,
                        platformOwnerUserId = platformConfig.ownerUserId,
                        guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                    )
                    guestOrderRoutes(
                        guestRateLimitConfig = guestRateLimitConfig,
                        rateLimiter = guestRateLimiter,
                        tableTokenResolver = tableTokenResolver,
                        guestVenueRepository = guestVenueRepository,
                        guestMenuRepository = guestMenuRepository,
                        subscriptionRepository = subscriptionRepository,
                        ordersRepository = ordersRepository,
                        staffCallRepository = staffCallRepository,
                        tableSessionRepository = tableSessionRepository,
                        tableSessionConfig = tableSessionConfig,
                        guestTabsRepository = guestTabsRepository,
                        staffChatNotifier = guestStaffChatNotifier,
                        userRepository = userRepository,
                        venueSettingsRepository = venueSettingsRepository,
                        venueOrdersRepository = venueOrdersRepository,
                        platformOwnerUserId = platformConfig.ownerUserId,
                        guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                        guestOrderTransactionCoordinator = guestOrderTransactionCoordinator,
                        guestOrderContextCheckpoint = overrides.guestOrderContextCheckpoint,
                        checkoutNotifications = checkoutNotifications.takeIf { overrides.staffChatNotifier == null },
                    )
                    guestSeatingRoutes(
                        seatingRepository,
                        miniAppAbuseProtection,
                        hallPlanService,
                        guestVenueRepository,
                        subscriptionRepository,
                        guestBookingRepository,
                        guestStaffChatNotifier,
                    )
                    guestBookingRoutes(
                        guestVenueRepository = guestVenueRepository,
                        subscriptionRepository = subscriptionRepository,
                        guestBookingRepository = guestBookingRepository,
                        venueRepository = venueRepository,
                        outboxEnqueuer = telegramOutboxEnqueuer,
                        staffChatNotifier = guestStaffChatNotifier,
                        userRepository = userRepository,
                        venueSettingsRepository = venueSettingsRepository,
                    )
                    guestSupportRoutes(
                        supportThreadRepository = supportThreadRepository,
                        venueRepository = venueRepository,
                        outboxEnqueuer = telegramOutboxEnqueuer,
                        bookingMessageStaffChatNotifier = bookingMessageStaffChatNotifier,
                        tableTokenResolver = tableTokenResolver,
                        tableSessionRepository = tableSessionRepository,
                        tableSessionConfig = tableSessionConfig,
                        guestBookingRepository = guestBookingRepository,
                        auditLogRepository = auditLogRepository,
                        guestRateLimitConfig = guestRateLimitConfig,
                        rateLimiter = guestRateLimiter,
                        platformOwnerUserId = platformConfig.ownerUserId,
                        guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                    )
                    guestVisitRoutes(
                        visitRepository = visitRepository,
                        visitFeedbackRepository = visitFeedbackRepository,
                        repeatOrderResolver = repeatOrderResolver,
                        analyticsEventRepository = analyticsEventRepository,
                        venueSettingsRepository = venueSettingsRepository,
                    )
                    guestStaffCallRoutes(
                        guestRateLimitConfig = guestRateLimitConfig,
                        rateLimiter = guestRateLimiter,
                        tableTokenResolver = tableTokenResolver,
                        guestVenueRepository = guestVenueRepository,
                        subscriptionRepository = subscriptionRepository,
                        staffCallRepository = staffCallRepository,
                        tableSessionRepository = tableSessionRepository,
                        tableSessionConfig = tableSessionConfig,
                        staffChatNotifier = guestStaffChatNotifier,
                        userRepository = userRepository,
                        ordersRepository = ordersRepository,
                        guestTabsRepository = guestTabsRepository,
                        platformOwnerUserId = platformConfig.ownerUserId,
                        guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                    )
                    guestShiftExtensionRoutes(
                        beforeGuestExtensionWindow = overrides.beforeGuestExtensionWindow,
                        tableTokenResolver = tableTokenResolver,
                        guestVenueRepository = guestVenueRepository,
                        subscriptionRepository = subscriptionRepository,
                        tableSessionRepository = tableSessionRepository,
                        tableSessionConfig = tableSessionConfig,
                        guestTabsRepository = guestTabsRepository,
                        ordersRepository = ordersRepository,
                        shiftExtensionRepository = shiftExtensionRepository,
                        venueSettingsRepository = venueSettingsRepository,
                        staffBillUpdateNotifier = overrides.staffBillUpdateNotifier ?: staffChatNotifier,
                        venueOrdersRepository = venueOrdersRepository,
                        platformOwnerUserId = platformConfig.ownerUserId,
                        guestTableContextLifecycleRepository = guestTableContextLifecycleRepository,
                    )
                    get("/_ping") {
                        call.respond(mapOf("ok" to true))
                    }
                }
                venueBrandingRoutes(venueBrandingService)
                venueGuestPreviewRoutes(
                    venueAccessRepository = venueAccessRepository,
                    guestVenueReadService = guestVenueReadService,
                    venueInfoSectionsRepository = venueInfoSectionsRepository,
                    venueInfoSectionMediaRepository = venueInfoSectionMediaRepository,
                    telegramFileDownloader = guestInfoMediaDownloader,
                    mediaService = infoMediaService,
                    branding = venueBrandingService,
                )
                venueRoutes(
                    duties = personalDuties,
                    venueAccessRepository = venueAccessRepository,
                    venueOnboardingService = venueOnboardingService,
                    staffChatLinkCodeRepository = staffChatLinkCodeRepository,
                    venueRepository = venueRepository,
                    venueBookingHoursRepository = venueBookingHoursRepository,
                    venueSettingsRepository = venueSettingsRepository,
                    venueStaffModuleSettingsRepository = venueStaffModuleSettingsRepository,
                    venueLocationProvider = venueLocationProvider,
                    staffChatNotifier = guestStaffChatNotifier,
                    telegramBotUsername = telegramConfig.botUsername,
                )
                venueStaffChatHistoryRoutes(StaffCallNotificationHistoryRepository(dataSource))
                venueBillingRoutes(
                    venueAccessRepository = venueAccessRepository,
                    billingOverviewService = billingOverviewService,
                    auditLogRepository = auditLogRepository,
                )
                venueNotificationSettingsRoutes(venueAccessRepository, venueSettingsRepository)
                venueStaffModuleSettingsRoutes(
                    venueAccessRepository = venueAccessRepository,
                    settingsRepository = venueStaffModuleSettingsRepository,
                    auditLogRepository = auditLogRepository,
                )
                venueStaffPhotoRoutes(staffPhotoService, venueAccessRepository, miniAppAbuseProtection)
                venueInfoMediaRoutes(
                    infoMediaService,
                    infoMediaRepository,
                    venueInfoSectionMediaRepository,
                    miniAppAbuseProtection,
                    guestInfoMediaDownloader,
                )
                venueStaffRoutes(
                    venueAccessRepository = venueAccessRepository,
                    venueStaffRepository = venueStaffRepository,
                    venueStaffProfileRepository = venueStaffProfileRepository,
                    staffInviteRepository = staffInviteRepository,
                    staffInviteConfig = staffInviteConfig,
                    venueSettingsRepository = venueSettingsRepository,
                    venueOwnerAccountRepository = venueOwnerAccountRepository,
                    auditLogRepository = auditLogRepository,
                    staffModuleGuard = venueStaffModuleGuard,
                    abuseProtection = miniAppAbuseProtection,
                    telegramBotUsername = telegramConfig.botUsername,
                    clock = staffOperationsClock,
                )
                venueStaffScheduleRoutes(
                    venueAccessRepository = venueAccessRepository,
                    venueStaffProfileRepository = venueStaffProfileRepository,
                    venueBookingHoursRepository = venueBookingHoursRepository,
                    venueSettingsRepository = venueSettingsRepository,
                    auditLogRepository = auditLogRepository,
                    staffModuleGuard = venueStaffModuleGuard,
                    clock = staffOperationsClock,
                )
                venueStaffCallRoutes(
                    venueAccessRepository = venueAccessRepository,
                    staffCallRepository = staffCallRepository,
                    auditLogRepository = auditLogRepository,
                )
                venueAssistantRoutes(venueAccessRepository, aiAssistantService)
                venueDashboardRoutes(dashboard, ordersRepository.changes)
                get("/venue/{venueId}/order-changes") {
                    ordersRepository.changes.respond(call, call.requireUserId(), call.requireVenueId())
                }
                seatingRoutes(
                    seatingRepository,
                    hallPlanService,
                    miniAppAbuseProtection,
                    guestBookingRepository,
                    guestStaffChatNotifier,
                    telegramOutboxEnqueuer,
                    bookingReminderWorkerConfig.enabled,
                )
                venueTableRoutes(
                    users = userRepository,
                    venueAccessRepository = venueAccessRepository,
                    venueTableRepository = venueTableRepository,
                    auditLogRepository = auditLogRepository,
                    tableLinks = tableLinks,
                    telegramApiClient = telegramApiClient,
                    abuseProtection = miniAppAbuseProtection,
                )
                venueMenuRoutes(
                    venueAccessRepository = venueAccessRepository,
                    venueMenuRepository = venueMenuRepository,
                    auditLogRepository = auditLogRepository,
                    photos = menuItemPhotoService,
                )
                venueMenuItemPhotoRoutes(menuItemPhotoService)
                placementRoutes(
                    venueAccessRepository,
                    platformConfig,
                    promotionPlacementRepository,
                    promotionVenuePlacementRepository,
                    venueSettingsRepository,
                )
                venuePromotionRoutes(
                    venueAccessRepository = venueAccessRepository,
                    loyaltyRepository = loyaltyRepository,
                    venuePromotionRepository = venuePromotionRepository,
                    venueSettingsRepository = venueSettingsRepository,
                    venuePromotionRuleRepository = venuePromotionRuleRepository,
                    venueMenuRepository = venueMenuRepository,
                )
                venueOrderRoutes(
                    venueAccessRepository = venueAccessRepository,
                    venueOrdersRepository = venueOrdersRepository,
                    outboxEnqueuer = telegramOutboxEnqueuer,
                    staffBillUpdateNotifier = overrides.staffBillUpdateNotifier ?: staffChatNotifier,
                    staffCallRepository = staffCallRepository,
                    auditLogRepository = auditLogRepository,
                    staffOrders = ordersRepository,
                    seating = seatingRepository,
                    checkoutNotifications = checkoutNotifications,
                )
                venueBookingRoutes(
                    venueAccessRepository = venueAccessRepository,
                    guestBookingRepository = guestBookingRepository,
                    outboxEnqueuer = telegramOutboxEnqueuer,
                    supportThreadRepository = supportThreadRepository,
                    venueSettingsRepository = venueSettingsRepository,
                    bookingRemindersEnabled = bookingReminderWorkerConfig.enabled,
                )
                venueSupportRoutes(
                    venueAccessRepository = venueAccessRepository,
                    supportThreadRepository = supportThreadRepository,
                    outboxEnqueuer = telegramOutboxEnqueuer,
                    auditLogRepository = auditLogRepository,
                )
                accountingRoutes(AccountingRepository(dataSource, changes = ordersRepository.changes))
                kpiRoutes(kpiRepository, platformConfig)
                venueStatsRoutes(
                    venueAccessRepository = venueAccessRepository,
                    venueStatsRepository = venueStatsRepository,
                    venueSettingsRepository = venueSettingsRepository,
                )
                venueFeedbackRoutes(
                    venueAccessRepository = venueAccessRepository,
                    visitFeedbackRepository = visitFeedbackRepository,
                    supportThreadRepository = supportThreadRepository,
                )
                venueShiftExtensionRoutes(
                    venueAccessRepository = venueAccessRepository,
                    shiftExtensionRepository = shiftExtensionRepository,
                    venueOrdersRepository = venueOrdersRepository,
                    staffBillUpdateNotifier = overrides.staffBillUpdateNotifier ?: staffChatNotifier,
                    venueSettingsRepository = venueSettingsRepository,
                )
                platformRoutes(
                    maintenanceActive = stagingMaintenancePolicy.active,
                    platformConfig = platformConfig,
                    platformVenueRepository = platformVenueRepository,
                    platformUserRepository = platformUserRepository,
                    auditLogRepository = auditLogRepository,
                    billingInvoiceRepository = billingInvoiceRepository,
                    billingService = billingService,
                    billingOverviewService = billingOverviewService,
                    subscriptionSettingsRepository = subscriptionSettingsRepository,
                    platformVenueMemberRepository = platformVenueMemberRepository,
                    venueOnboardingService = venueOnboardingService,
                    venueOwnerAccountRepository = venueOwnerAccountRepository,
                    staffInviteRepository = staffInviteRepository,
                    staffInviteConfig = staffInviteConfig,
                    abuseProtection = miniAppAbuseProtection,
                    supportThreadRepository = supportThreadRepository,
                    outboxEnqueuer = telegramOutboxEnqueuer,
                    telegramBotUsername = telegramConfig.botUsername,
                )
            }
        }

        miniAppRoutes(miniAppDevServerUrl, miniAppStaticDir, httpClient)

        if (telegramConfig.enabled && telegramConfig.mode == TelegramBotConfig.Mode.WEBHOOK) {
            if (telegramRouter != null) {
                post(telegramConfig.webhookPath) {
                    val secret = telegramConfig.webhookSecretToken
                    if (!secret.isNullOrBlank()) {
                        val header = call.request.headers["X-Telegram-Bot-Api-Secret-Token"]
                        if (!constantTimeEquals(secret, header)) {
                            call.respond(HttpStatusCode.Forbidden)
                            return@post
                        }
                    }
                    try {
                        val payload = call.receiveText()
                        val update = telegramJson.decodeFromString(TelegramUpdate.serializer(), payload)
                        val decision = telegramTrafficPolicy.evaluateInbound(update)
                        if (decision is TelegramTrafficPolicy.InboundDecision.Denied) {
                            logger.info(
                                "Telegram inbound update denied source=webhook reason={}",
                                decision.reason,
                            )
                            call.respond(HttpStatusCode.OK)
                            return@post
                        }
                        val maintenanceDecision = stagingMaintenancePolicy.evaluateInbound(update)
                        if (maintenanceDecision is StagingMaintenancePolicy.InboundDecision.Denied) {
                            logger.info(
                                "Telegram inbound update denied source=webhook reason=MAINTENANCE_{}",
                                maintenanceDecision.reason,
                            )
                            call.respond(HttpStatusCode.OK)
                            return@post
                        }
                        if (telegramTrafficPolicy.productMode) {
                            when (val abuseDecision = telegramWebhookProductAbuseLimiter.evaluateCoarse(update)) {
                                TelegramProductAbuseLimiter.Decision.Allowed -> Unit
                                is TelegramProductAbuseLimiter.Decision.Denied -> {
                                    logger.info(
                                        "Telegram inbound update denied source=webhook reason=RATE_LIMIT_{}",
                                        abuseDecision.category.name,
                                    )
                                    call.respond(HttpStatusCode.OK)
                                    return@post
                                }
                            }
                        }
                        telegramInboundUpdateQueueRepository.enqueue(update.updateId, payload)
                        call.respond(HttpStatusCode.OK)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: SerializationException) {
                        logger.warn("Webhook enqueue failed errorType=invalid_payload")
                        call.respond(HttpStatusCode.BadRequest)
                    } catch (_: ContentTransformationException) {
                        logger.warn("Webhook enqueue failed errorType=invalid_request")
                        call.respond(HttpStatusCode.BadRequest)
                    } catch (_: DatabaseUnavailableException) {
                        logger.warn("Webhook enqueue failed errorType=database_unavailable")
                        call.respond(HttpStatusCode.ServiceUnavailable)
                    } catch (e: Exception) {
                        logger.warn(
                            "Webhook enqueue failed errorType={}",
                            e::class.simpleName ?: "unknown",
                        )
                        call.respond(HttpStatusCode.InternalServerError)
                    }
                }
            }
        }
    }
}

private fun Route.miniAppRoutes(
    devServerUrl: String?,
    staticDir: String?,
    httpClient: HttpClient,
) {
    route("/miniapp") {
        get {
            call.redirectToMiniAppRoot()
        }
        head {
            call.redirectToMiniAppRoot()
        }

        if (!devServerUrl.isNullOrBlank()) {
            get("/") {
                call.proxyToDevServer(call.miniAppIndexRequestUri(), HttpMethod.Get, devServerUrl, httpClient)
            }
            head("/") {
                call.proxyToDevServer(call.miniAppIndexRequestUri(), HttpMethod.Head, devServerUrl, httpClient)
            }
            get("{...}") {
                call.proxyToDevServer(call.request.uri, HttpMethod.Get, devServerUrl, httpClient)
            }
            head("{...}") {
                call.proxyToDevServer(call.request.uri, HttpMethod.Head, devServerUrl, httpClient)
            }
            return@route
        }

        val staticFolder = staticDir?.let { File(it) }?.takeIf { file -> file.exists() && file.isDirectory }
        if (staticFolder != null) {
            packagedMiniApp(staticFolder)
            return@route
        }

        get("/") {
            call.respondText(
                text = "Mini app dev server is not configured. Set MINIAPP_DEV_SERVER_URL or MINIAPP_STATIC_DIR.",
                contentType = ContentType.Text.Plain,
            )
        }
        head("/") {
            call.respond(HttpStatusCode.MethodNotAllowed)
        }
    }
}

private fun ApplicationCall.miniAppIndexRequestUri(): String {
    val query = request.queryString()
    return if (query.isBlank()) "/miniapp/index.html" else "/miniapp/index.html?$query"
}

private suspend fun ApplicationCall.proxyToDevServer(
    requestUri: String,
    method: HttpMethod,
    devServerUrl: String,
    httpClient: HttpClient,
) {
    if (method != HttpMethod.Get && method != HttpMethod.Head) {
        respond(HttpStatusCode.MethodNotAllowed)
        return
    }

    val targetUrl = devServerUrl.trimEnd('/') + requestUri
    val response =
        httpClient.request(targetUrl) {
            this.method = method
        }

    val contentType = response.headers["Content-Type"]?.let { ContentType.parse(it) }

    if (method == HttpMethod.Head) {
        respondBytes(
            bytes = ByteArray(0),
            contentType = contentType,
            status = response.status,
        )
        return
    }

    val bytes: ByteArray = response.body()
    respondBytes(
        bytes = bytes,
        contentType = contentType,
        status = response.status,
    )
}

private suspend fun ApplicationCall.redirectToMiniAppRoot() {
    val query = request.queryString()
    val target = if (query.isBlank()) "/miniapp/" else "/miniapp/?$query"
    respondRedirect(url = target, permanent = false)
}

internal suspend fun configureTelegramCommandMenuSafely(apiClient: TelegramApiClient) {
    try {
        configureTelegramCommandMenu(apiClient)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        logger.warn(
            "Telegram command menu configuration failed errorType={}",
            e::class.simpleName ?: "unknown",
        )
    }
}

private suspend fun configureTelegramCommandMenu(apiClient: TelegramApiClient) {
    val commands =
        buildJsonArray {
            add(
                buildJsonObject {
                    put("command", "start")
                    put("description", "Начать работу")
                },
            )
            add(
                buildJsonObject {
                    put("command", "support")
                    put("description", "💬 Обращение в поддержку")
                },
            )
        }
    val scopes =
        listOf(
            "default",
            "all_private_chats",
            "all_group_chats",
            "all_chat_administrators",
        )

    scopes.forEach { scopeType ->
        when (val result = apiClient.deleteMyCommands(scopeType)) {
            is TelegramCallResult.Success -> logger.info("Telegram bot commands cleared for scope={}", scopeType)
            is TelegramCallResult.Failure ->
                logger.warn(
                    "Failed to clear Telegram bot commands for scope={} errorCode={} retryAfterSeconds={}",
                    scopeType,
                    result.errorCode,
                    result.retryAfterSeconds,
                )
            TelegramCallResult.TrafficDenied ->
                logger.error("Telegram bot command configuration denied unexpectedly")
        }
    }

    scopes.forEach { scopeType ->
        when (val result = apiClient.setMyCommands(scopeType, commands)) {
            is TelegramCallResult.Success -> logger.info("Telegram bot commands configured for scope={}", scopeType)
            is TelegramCallResult.Failure ->
                logger.warn(
                    "Failed to configure Telegram bot commands for scope={} errorCode={} retryAfterSeconds={}",
                    scopeType,
                    result.errorCode,
                    result.retryAfterSeconds,
                )
            TelegramCallResult.TrafficDenied ->
                logger.error("Telegram bot command configuration denied unexpectedly")
        }
    }

    when (val result = apiClient.setMyCommands(null, commands)) {
        is TelegramCallResult.Success -> logger.info("Telegram bot commands configured")
        is TelegramCallResult.Failure ->
            logger.warn(
                "Failed to configure Telegram bot commands errorCode={} retryAfterSeconds={}",
                result.errorCode,
                result.retryAfterSeconds,
            )
        TelegramCallResult.TrafficDenied ->
            logger.error("Telegram bot command configuration denied unexpectedly")
    }

    when (val result = apiClient.setApplicationMenuButton()) {
        is TelegramCallResult.Success -> logger.info("Telegram menu button configured")
        is TelegramCallResult.Failure ->
            logger.warn(
                "Failed to configure Telegram menu button errorCode={} retryAfterSeconds={}",
                result.errorCode,
                result.retryAfterSeconds,
            )
        TelegramCallResult.TrafficDenied ->
            logger.error("Telegram menu button configuration denied unexpectedly")
    }
}

private fun ApplicationConfig.optionalString(path: String): String? =
    if (propertyOrNull(path) != null) property(path).getString() else null

private data class CorsAllowedHost(
    val host: String,
    val schemes: List<String>,
)

private val defaultCorsAllowedHosts =
    listOf(
        CorsAllowedHost(host = "localhost:5173", schemes = listOf("http")),
        CorsAllowedHost(host = "127.0.0.1:5173", schemes = listOf("http")),
    )

private fun ApplicationConfig.corsAllowedHosts(): List<CorsAllowedHost> {
    val configured =
        optionalString("cors.allowedHosts")
            .orEmpty()
            .split(',')
            .mapNotNull(::parseCorsAllowedHost)

    return (defaultCorsAllowedHosts + configured)
        .groupBy { it.host }
        .map { (host, specs) ->
            CorsAllowedHost(
                host = host,
                schemes = specs.flatMap { it.schemes }.distinct(),
            )
        }
}

private fun parseCorsAllowedHost(value: String): CorsAllowedHost? {
    val trimmed = value.trim().trimEnd('/')
    if (trimmed.isBlank()) {
        return null
    }

    val rawUri = if ("://" in trimmed) trimmed else "https://$trimmed"
    val uri = runCatching { URI(rawUri) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase(Locale.ROOT)?.takeIf { it == "http" || it == "https" } ?: "https"
    val host = uri.host?.takeIf { it.isNotBlank() } ?: return null
    val hostWithPort = if (uri.port >= 0) "$host:${uri.port}" else host
    return CorsAllowedHost(host = hostWithPort, schemes = listOf(scheme))
}

private fun redactJdbcUrl(jdbcUrl: String): String = jdbcUrl.replace(Regex("(?i)(password)=([^&;]+)"), "$1=***")
