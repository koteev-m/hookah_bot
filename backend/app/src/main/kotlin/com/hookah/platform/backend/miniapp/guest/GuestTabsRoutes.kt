package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.VisitVersionRequiredException
import com.hookah.platform.backend.miniapp.guest.api.CreatePersonalTabRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateSharedTabRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateTabInviteRequest
import com.hookah.platform.backend.miniapp.guest.api.CreateTabInviteResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabDto
import com.hookah.platform.backend.miniapp.guest.api.GuestTabInviteTarget
import com.hookah.platform.backend.miniapp.guest.api.GuestTabResponse
import com.hookah.platform.backend.miniapp.guest.api.GuestTabShareRequest
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferContext
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferDecision
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferList
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferScope
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferStart
import com.hookah.platform.backend.miniapp.guest.api.GuestTabsResponse
import com.hookah.platform.backend.miniapp.guest.api.JoinTabRequest
import com.hookah.platform.backend.miniapp.guest.db.CreateInviteResult
import com.hookah.platform.backend.miniapp.guest.db.GuestTableContextLifecycleRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestTabsRepository
import com.hookah.platform.backend.miniapp.guest.db.GuestVenueRepository
import com.hookah.platform.backend.miniapp.guest.db.SplitBillTabRequest
import com.hookah.platform.backend.miniapp.guest.db.TableSessionContext
import com.hookah.platform.backend.miniapp.guest.db.createSplitBillTab
import com.hookah.platform.backend.miniapp.guest.db.decideTransfer
import com.hookah.platform.backend.miniapp.guest.db.listTransfers
import com.hookah.platform.backend.miniapp.guest.db.previewTabShare
import com.hookah.platform.backend.miniapp.guest.db.previewTransfer
import com.hookah.platform.backend.miniapp.guest.db.sharePersonalTab
import com.hookah.platform.backend.miniapp.guest.db.startTransfer
import com.hookah.platform.backend.miniapp.subscription.db.SubscriptionRepository
import com.hookah.platform.backend.miniapp.venue.requireUserId
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import java.security.SecureRandom
import java.sql.Connection
import java.time.Duration
import java.time.Instant

private val inviteDefaultTtl: Duration = Duration.ofMinutes(15)
private val inviteMaxTtl: Duration = Duration.ofHours(24)
private const val INVITE_CODE_LENGTH: Int = 4
private const val INVITE_CODE_RANGE_EXCLUSIVE: Int = 10_000
private const val INVITE_CODE_MAX_ATTEMPTS: Int = 32
private val inviteCodeRandom = SecureRandom()

fun Route.guestTabsRoutes(
    guestTabsRepository: GuestTabsRepository,
    guestVenueRepository: GuestVenueRepository,
    subscriptionRepository: SubscriptionRepository,
    tableSessionConfig: TableSessionConfig? = null,
    platformOwnerUserId: Long? = null,
    guestTableContextLifecycleRepository: GuestTableContextLifecycleRepository? = null,
) {
    get("/tabs") {
        val tableSessionId = parseTableSessionId(call.request.queryParameters["table_session_id"])
        val userId = call.requireUserId()
        val session = guestTabsRepository.findActiveTableSession(tableSessionId) ?: throw NotFoundException()
        val platformAccess =
            requirePlatformGuestSessionAccessIfNeeded(
                userId = userId,
                platformOwnerUserId = platformOwnerUserId,
                lifecycleRepository = guestTableContextLifecycleRepository,
                venueId = session.venueId,
                tableId = session.tableId,
                tableSessionId = session.id,
                ttl = tableSessionConfig?.ttl,
            )
        if (userId != platformOwnerUserId) {
            ensureGuestActionAvailable(session.venueId, guestVenueRepository, subscriptionRepository, readOnly = true)
        }

        val tabs =
            if (platformAccess == null) {
                guestTabsRepository.listOrdinaryGuestTabs(session, userId)
            } else {
                guestTabsRepository.listTabsForUser(session.venueId, session.id, userId)
            }
        call.respond(GuestTabsResponse(tabs = tabs.map { it.toDto(userId) }))
    }

    suspend fun <T> ApplicationCall.mutate(
        sessionId: Long,
        generation: String?,
        userId: Long,
        readOnly: Boolean = false,
        preparePersonal: Boolean = true,
        action: (Connection, TableSessionContext) -> T,
    ): T {
        val expected = requiredVisitGeneration(sessionId, generation)
        val session = guestTabsRepository.findActiveTableSession(sessionId) ?: throw NotFoundException()
        return guestTabsRepository.mutateParticipation(
            userId,
            session,
            expected,
            platformOwnerUserId,
            guestTableContextLifecycleRepository,
            tableSessionConfig?.ttl,
            tableToken = browserSeatToken(),
            touchOnSuccess = !readOnly,
        ) { connection ->
            verifyBrowserGrant(connection)
            if (!readOnly && preparePersonal && userId == platformOwnerUserId) {
                guestTabsRepository.ensurePersonalTab(
                    connection,
                    session.venueId,
                    sessionId,
                    userId,
                )
            }
            action(connection, session)
        }
    }

    post("/tabs/personal") {
        val request = call.receive<CreatePersonalTabRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val userId = call.requireUserId()
        val tab =
            call.mutate(request.tableSessionId, request.expectedVisitGeneration, userId) { connection, session ->
                guestTabsRepository.ordinaryPersonalTab(connection, session, userId)
            }
        call.respond(GuestTabResponse(tab.toDto(userId)))
    }
    post("/tabs/shared") {
        val request = call.receive<CreateSharedTabRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val userId = call.requireUserId()
        val creation = request.requestId?.let { SplitBillTabRequest.parse(it, request.label) }
        if (request.label != null && creation == null) throw InvalidInputException("Не указан ключ операции.")
        val tab =
            call.mutate(request.tableSessionId, request.expectedVisitGeneration, userId) { connection, session ->
                if (creation == null) {
                    guestTabsRepository.createSharedTab(connection, session.venueId, session.id, userId)
                } else {
                    connection.createSplitBillTab(
                        session.venueId,
                        session.id,
                        userId,
                        requiredVisitGeneration(session.id, request.expectedVisitGeneration),
                        "SHARED",
                        creation,
                    )
                }
            }
        call.respond(GuestTabResponse(tab.toDto(userId)))
    }
    post("/tabs/share-preview") {
        val request = call.receive<GuestTabShareRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val actor = call.requireUserId()
        val preview =
            call.mutate(request.tableSessionId, request.expectedVisitGeneration, actor, readOnly = true) { c, session ->
                c.previewTabShare(session, actor, request)
            }
        call.respond(preview)
    }
    post("/tabs/share") {
        val request = call.receive<GuestTabShareRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val actor = call.requireUserId()
        val tab =
            call.mutate(
                request.tableSessionId,
                request.expectedVisitGeneration,
                actor,
                preparePersonal = false,
            ) { c, session ->
                c.sharePersonalTab(session, actor, request)
            }
        call.respond(GuestTabResponse(tab.toDto(actor)))
    }
    post("/tabs/transfer-preview") {
        val request = call.receive<GuestTabTransferContext>()
        call.checkBrowserSeat(request.tableSessionId)
        val actor = call.requireUserId()
        call.respond(
            call.mutate(request.tableSessionId, request.expectedVisitGeneration, actor, readOnly = true) { c, session ->
                guestTabsRepository.previewTransfer(c, session, actor, request, platformOwnerUserId)
            },
        )
    }
    post("/tabs/join-transfer") {
        val request = call.receive<GuestTabTransferStart>()
        call.checkBrowserSeat(request.context.tableSessionId)
        val actor = call.requireUserId()
        call.respond(
            call.mutate(
                request.context.tableSessionId,
                request.context.expectedVisitGeneration,
                actor,
                preparePersonal = false,
            ) { c, session ->
                guestTabsRepository.startTransfer(c, session, actor, request, platformOwnerUserId)
            },
        )
    }
    post("/tabs/transfer-requests") {
        val request = call.receive<GuestTabTransferScope>()
        call.checkBrowserSeat(request.tableSessionId)
        val actor = call.requireUserId()
        call.respond(
            GuestTabTransferList(
                call.mutate(
                    request.tableSessionId,
                    request.expectedVisitGeneration,
                    actor,
                    readOnly = true,
                ) { c, session ->
                    c.listTransfers(session, actor, platformOwnerUserId)
                },
            ),
        )
    }
    post("/tabs/transfer-decision") {
        val request = call.receive<GuestTabTransferDecision>()
        call.checkBrowserSeat(request.context.tableSessionId)
        val actor = call.requireUserId()
        call.respond(
            call.mutate(
                request.context.tableSessionId,
                request.context.expectedVisitGeneration,
                actor,
                preparePersonal = false,
            ) { c, session ->
                c.decideTransfer(session, actor, request, platformOwnerUserId)
            },
        )
    }
    post("/tabs/{tabId}/invite") {
        val request = call.receive<CreateTabInviteRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val tabId =
            call.parameters["tabId"]?.toLongOrNull()?.takeIf { it > 0 } ?: throw InvalidInputException("Invalid tabId")
        val userId = call.requireUserId()
        val expiresAt = Instant.now().plus(normalizeInviteTtl(request.ttlSeconds))
        val code =
            call.mutate(request.tableSessionId, request.expectedVisitGeneration, userId) { connection, session ->
                guestTabsRepository.deleteExpiredInvites(connection)
                repeat(INVITE_CODE_MAX_ATTEMPTS) {
                    val candidate = generateInviteCode()
                    when (
                        guestTabsRepository.createInvite(
                            connection,
                            tabId,
                            session.venueId,
                            session.id,
                            userId,
                            candidate,
                            expiresAt,
                        )
                    ) {
                        CreateInviteResult.CREATED -> return@mutate candidate
                        CreateInviteResult.FORBIDDEN -> throw ForbiddenException(
                            "Only shared tab owner can create invites",
                        )
                        CreateInviteResult.TOKEN_CONFLICT -> Unit
                    }
                }
                throw InvalidInputException("Unable to generate invite code")
            }
        call.respond(CreateTabInviteResponse(tabId, code, expiresAt.epochSecond))
    }
    post("/tabs/join-target") {
        val request = call.receive<JoinTabRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val userId = call.requireUserId()
        val token = request.token.trim()
        if (token.isEmpty() || token.length > 128) throw InvalidInputException("Invalid invite")
        val target =
            call.mutate(
                request.tableSessionId,
                request.expectedVisitGeneration,
                userId,
                readOnly = true,
            ) { connection, session ->
                guestTabsRepository.findInviteForUpdate(connection, session.venueId, session.id, token)
                    ?: throw NotFoundException("Invite is invalid or expired")
            }
        call.respond(GuestTabInviteTarget(target.first.toString(), target.second.id))
    }
    post("/tabs/join") {
        val request = call.receive<JoinTabRequest>()
        call.checkBrowserSeat(request.tableSessionId)
        val userId = call.requireUserId()
        val token = request.token.trim()
        if (!request.consent || token.isEmpty() || token.length > 128) {
            throw InvalidInputException(
                "Invalid invite or missing consent",
            )
        }
        val inviteId = request.inviteId?.toLongOrNull()?.takeIf { it > 0 } ?: throw VisitVersionRequiredException()
        val tabId = request.expectedTabId?.takeIf { it > 0 } ?: throw VisitVersionRequiredException()
        val tab =
            call.mutate(request.tableSessionId, request.expectedVisitGeneration, userId) { connection, session ->
                guestTabsRepository.joinByInvite(
                    connection, session.venueId, session.id, userId, token, inviteId, tabId,
                )
                    ?: throw NotFoundException("Invite is invalid or expired")
            }
        call.respond(GuestTabResponse(tab.toDto(userId)))
    }
}

private fun parseTableSessionId(raw: String?): Long {
    val parsed = raw?.toLongOrNull() ?: throw InvalidInputException("table_session_id must be positive")
    if (parsed <= 0) {
        throw InvalidInputException("table_session_id must be positive")
    }
    return parsed
}

private fun normalizeInviteTtl(rawTtlSeconds: Long?): Duration {
    if (rawTtlSeconds == null) {
        return inviteDefaultTtl
    }
    if (rawTtlSeconds <= 0) {
        throw InvalidInputException("ttlSeconds must be positive")
    }
    val ttl = Duration.ofSeconds(rawTtlSeconds)
    if (ttl > inviteMaxTtl) {
        throw InvalidInputException("ttlSeconds must be <= ${inviteMaxTtl.seconds}")
    }
    return ttl
}

private fun generateInviteCode(): String =
    inviteCodeRandom.nextInt(INVITE_CODE_RANGE_EXCLUSIVE).toString().padStart(INVITE_CODE_LENGTH, '0')

private fun com.hookah.platform.backend.miniapp.guest.db.GuestTabModel.toDto(actor: Long): GuestTabDto =
    GuestTabDto(
        id = id,
        tableSessionId = tableSessionId,
        type = type,
        ownerUserId = ownerUserId?.takeIf { it == actor },
        status = status,
        label = label,
        canAddItems = canAddItems,
        hasPersonalItems = hasPersonalItems,
        memberCount = memberCount,
    )
