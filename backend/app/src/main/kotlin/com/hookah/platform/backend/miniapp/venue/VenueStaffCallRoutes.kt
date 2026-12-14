package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.analytics.AnalyticsChannel
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.telegram.StaffCallReason
import com.hookah.platform.backend.telegram.billPaymentMethodLabel
import com.hookah.platform.backend.telegram.db.StaffCallHistoryCursor
import com.hookah.platform.backend.telegram.db.StaffCallHistoryItem
import com.hookah.platform.backend.telegram.db.StaffCallQueueItem
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.StaffCallStatus
import com.hookah.platform.backend.telegram.db.StaffCallStatusUpdateResult
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import io.ktor.http.HttpHeaders
import io.ktor.server.application.call
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import org.slf4j.LoggerFactory
import java.util.Locale

private const val DEFAULT_STAFF_CALL_LIMIT = 20
private const val MAX_STAFF_CALL_LIMIT = 100
private val staffCallAuditLogger = LoggerFactory.getLogger("StaffCallAudit")

@kotlinx.serialization.Serializable
data class VenueStaffCallDto(
    val id: Long,
    val tableId: Long? = null,
    val tableNumber: Int,
    val reason: String,
    val reasonLabel: String,
    val comment: String? = null,
    val orderId: Long? = null,
    val tabId: Long? = null,
    val paymentMethod: String? = null,
    val paymentMethodLabel: String? = null,
    val orderDisplayLabel: String? = null,
    val tabDisplayLabel: String? = null,
    val status: String,
    val statusLabel: String,
    val createdAt: String? = null,
    val guestDisplayName: String? = null,
    val acknowledgedAt: String? = null,
    val completedAt: String? = null,
    val cancelledAt: String? = null,
    val finishKind: String? = null,
    val acknowledgedBy: String? = null,
    val completedBy: String? = null,
)

@kotlinx.serialization.Serializable
data class VenueStaffCallsResponse(
    val items: List<VenueStaffCallDto>,
    val nextCursor: String? = null,
)

@kotlinx.serialization.Serializable
data class VenueStaffCallHistoryResponse(
    val items: List<VenueStaffCallHistoryDto>,
    val nextCursor: String?,
)

@kotlinx.serialization.Serializable
data class VenueStaffCallHistoryDto(
    val id: Long,
    val tableNumber: Int,
    val reasonLabel: String,
    val status: String,
    val statusLabel: String,
    val createdAt: String,
    val acknowledgedAt: String?,
    val completedAt: String?,
    val cancelledAt: String?,
    val finishKind: String?,
    val acknowledgedBy: String?,
    val completedBy: String?,
)

@kotlinx.serialization.Serializable
data class VenueStaffCallActionResponse(
    val call: VenueStaffCallDto,
    val applied: Boolean,
)

fun Route.venueStaffCallRoutes(
    venueAccessRepository: VenueAccessRepository,
    staffCallRepository: StaffCallRepository,
    auditLogRepository: AuditLogRepository,
) {
    route("/venue") {
        get("/{venueId}/staff-calls") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            ensureStaffCallAccess(venueAccessRepository, userId, venueId, VenuePermission.ORDER_QUEUE_VIEW)
            val query = call.request.queryParameters
            if (listOf("limit", "callId", "before").any { (query.getAll(it)?.size ?: 0) > 1 }) {
                throw InvalidInputException("Repeated staff call parameter")
            }
            val limit =
                query["limit"]?.let {
                    it.toIntOrNull()?.takeIf { count -> count in 1..MAX_STAFF_CALL_LIMIT }
                        ?: throw InvalidInputException("limit must be between 1 and $MAX_STAFF_CALL_LIMIT")
                } ?: DEFAULT_STAFF_CALL_LIMIT
            val callId =
                call.request.queryParameters["callId"]?.let {
                    it.toLongOrNull()?.takeIf { id -> id > 0 } ?: throw InvalidInputException("callId must be positive")
                }
            val before =
                query["before"]?.let {
                    if (callId != null) throw InvalidInputException("callId cannot be combined with before")
                    StaffCallHistoryCursor.parse(it)?.takeIf { cursor -> cursor.time.epochSecond in 0..253402300799L }
                        ?: throw InvalidInputException("invalid staff call cursor")
                }
            val calls = staffCallRepository.listActiveByVenue(venueId, limit + 1, callId, userId, before)
            val items = calls.take(limit)
            val next =
                if (calls.size > limit) items.last().let { StaffCallHistoryCursor(it.createdAt, it.id) } else null
            call.respond(VenueStaffCallsResponse(items.map { it.toDto() }, next?.toString()))
        }

        get("/{venueId}/staff-calls/history") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            val venueId = call.requireVenueId()
            val userId = call.requireUserId()
            val limit =
                call.request.queryParameters["limit"]?.let {
                    it.toIntOrNull()?.takeIf { count -> count in 1..MAX_STAFF_CALL_LIMIT }
                        ?: throw InvalidInputException("limit must be between 1 and $MAX_STAFF_CALL_LIMIT")
                } ?: DEFAULT_STAFF_CALL_LIMIT
            val before =
                call.request.queryParameters["before"]?.let {
                    StaffCallHistoryCursor.parse(it) ?: throw InvalidInputException("invalid history cursor")
                }
            val page = staffCallRepository.listHistory(venueId, userId, limit, before)
            call.respond(VenueStaffCallHistoryResponse(page.items.map { it.toDto() }, page.nextCursor?.toString()))
        }

        post("/{venueId}/staff-calls/{staffCallId}/ack") {
            call.updateStaffCall(
                venueAccessRepository = venueAccessRepository,
                staffCallRepository = staffCallRepository,
                auditLogRepository = auditLogRepository,
                action = StaffCallAction.ACK,
            )
        }

        post("/{venueId}/staff-calls/{staffCallId}/done") {
            call.updateStaffCall(
                venueAccessRepository = venueAccessRepository,
                staffCallRepository = staffCallRepository,
                auditLogRepository = auditLogRepository,
                action = StaffCallAction.DONE,
            )
        }
    }
}

private enum class StaffCallAction(
    val expectedStatus: StaffCallStatus,
) {
    ACK(StaffCallStatus.NEW),
    DONE(StaffCallStatus.ACK),
}

private suspend fun io.ktor.server.application.ApplicationCall.updateStaffCall(
    venueAccessRepository: VenueAccessRepository,
    staffCallRepository: StaffCallRepository,
    auditLogRepository: AuditLogRepository,
    action: StaffCallAction,
) {
    val actorUserId = requireUserId()
    val venueId = requireVenueId()
    ensureStaffCallAccess(
        venueAccessRepository = venueAccessRepository,
        userId = actorUserId,
        venueId = venueId,
        requiredPermission = VenuePermission.ORDER_STATUS_UPDATE,
    )
    val staffCallId =
        parameters["staffCallId"]?.toLongOrNull()
            ?: throw InvalidInputException("staffCallId must be a number")
    val result =
        when (action) {
            StaffCallAction.ACK ->
                staffCallRepository.ackStaffCall(
                    channel = AnalyticsChannel.MINIAPP,
                    venueId = venueId,
                    staffCallId = staffCallId,
                    actorUserId = actorUserId,
                )
            StaffCallAction.DONE ->
                staffCallRepository.doneStaffCall(
                    channel = AnalyticsChannel.MINIAPP,
                    venueId = venueId,
                    staffCallId = staffCallId,
                    actorUserId = actorUserId,
                )
        } ?: throw NotFoundException()
    appendStaffCallStatusAuditBestEffort(
        auditLogRepository = auditLogRepository,
        actorUserId = actorUserId,
        venueId = venueId,
        source = STAFF_CALL_AUDIT_SOURCE_VENUE_MINIAPP,
        fromStatus = action.expectedStatus,
        result = result,
        logger = staffCallAuditLogger,
    )
    respond(VenueStaffCallActionResponse(call = result.toDto(), applied = result.applied))
}

private suspend fun ensureStaffCallAccess(
    venueAccessRepository: VenueAccessRepository,
    userId: Long,
    venueId: Long,
    requiredPermission: VenuePermission,
) {
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    val permissions = VenuePermissions.forRole(role)
    if (!permissions.contains(requiredPermission)) {
        throw ForbiddenException()
    }
}

private fun StaffCallHistoryItem.toDto(): VenueStaffCallHistoryDto =
    VenueStaffCallHistoryDto(
        id = id,
        tableNumber = tableNumber,
        reasonLabel = staffCallReasonLabel(reason),
        status = status,
        statusLabel = staffCallStatusLabel(status),
        createdAt = createdAt.toString(),
        acknowledgedAt = acknowledgedAt?.toString(),
        completedAt = completedAt?.toString(),
        cancelledAt = cancelledAt?.toString(),
        finishKind = finishKind?.name,
        acknowledgedBy = acknowledgedBy,
        completedBy = completedBy,
    )

private fun StaffCallQueueItem.toDto(): VenueStaffCallDto =
    VenueStaffCallDto(
        id = id,
        tableId = tableId,
        tableNumber = tableNumber,
        reason = reason,
        reasonLabel = staffCallReasonLabel(reason),
        comment = comment,
        orderId = orderId,
        tabId = tabId,
        paymentMethod = paymentMethod?.name,
        paymentMethodLabel = paymentMethodLabel,
        orderDisplayLabel = orderDisplayLabel,
        tabDisplayLabel = tabDisplayLabel,
        status = status,
        statusLabel = staffCallStatusLabel(status),
        createdAt = createdAt.toString(),
        guestDisplayName = guestDisplayName,
        acknowledgedAt = transitions?.acknowledgedAt?.toString(),
        completedAt = transitions?.completedAt?.toString(),
        cancelledAt = transitions?.cancelledAt?.toString(),
        finishKind = transitions?.finishKind?.name,
        acknowledgedBy = transitions?.acknowledgedBy,
        completedBy = transitions?.completedBy,
    )

private fun StaffCallStatusUpdateResult.toDto(): VenueStaffCallDto =
    VenueStaffCallDto(
        id = staffCallId,
        tableNumber = tableNumber,
        reason = reason.name,
        reasonLabel = staffCallReasonLabel(reason),
        comment = comment,
        orderId = orderId,
        tabId = tabId,
        paymentMethod = paymentMethod?.name,
        paymentMethodLabel = paymentMethod?.let(::billPaymentMethodLabel),
        orderDisplayLabel = orderDisplayLabel,
        tabDisplayLabel = tabDisplayLabel,
        status = status.dbValue,
        statusLabel = staffCallStatusLabel(status),
        guestDisplayName = guestDisplayName,
    )

private fun staffCallReasonLabel(reason: String): String =
    runCatching { StaffCallReason.valueOf(reason.uppercase(Locale.ROOT)) }
        .getOrNull()
        ?.let(::staffCallReasonLabel)
        ?: reason

private fun staffCallReasonLabel(reason: StaffCallReason): String =
    when (reason) {
        StaffCallReason.COALS -> "Заменить угли"
        StaffCallReason.BILL -> "Запрос счёта"
        StaffCallReason.COME -> "Консультация"
        StaffCallReason.OTHER -> "Другое"
    }

private fun staffCallStatusLabel(status: String): String =
    StaffCallStatus.fromDb(status)?.let(::staffCallStatusLabel) ?: status

private fun staffCallStatusLabel(status: StaffCallStatus): String =
    when (status) {
        StaffCallStatus.NEW -> "Новый"
        StaffCallStatus.ACK -> "В работе"
        StaffCallStatus.DONE -> "Выполнен"
        StaffCallStatus.CANCELLED -> "Отменён"
    }
