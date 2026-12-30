package com.hookah.platform.backend.miniapp.venue.orders

import com.hookah.platform.backend.analytics.AnalyticsChannel
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.OrderBatchConflictException
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.STAFF_CALL_AUDIT_SOURCE_VENUE_MINIAPP
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.appendStaffCallStatusAuditBestEffort
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.resolveVenueRole
import com.hookah.platform.backend.miniapp.venue.seating.SeatingRepository
import com.hookah.platform.backend.telegram.GuestCheckoutNotifications
import com.hookah.platform.backend.telegram.StaffBillUpdateChange
import com.hookah.platform.backend.telegram.StaffBillUpdateNotifier
import com.hookah.platform.backend.telegram.StaffBillUpdatedNotification
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueuer
import com.hookah.platform.backend.telegram.db.OrderBatchItemInput
import com.hookah.platform.backend.telegram.db.OrdersRepository
import com.hookah.platform.backend.telegram.db.StaffCallRepository
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.sanitizeTelegramForLog
import com.hookah.platform.backend.telegram.toStaffOrderBatchLiveBlocks
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import org.slf4j.LoggerFactory
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

private const val DEFAULT_QUEUE_LIMIT = 20
private const val MAX_QUEUE_LIMIT = 100
private const val DEFAULT_CURRENCY = "RUB"
private val instantFormatter = DateTimeFormatter.ISO_OFFSET_DATE_TIME
private val venueOrderRoutesLogger = LoggerFactory.getLogger("VenueOrderRoutes")

@Serializable
private data class StaffOrderSubmission(
    val requestId: String,
    val items: List<OrderBatchItemInput>,
    val tabId: Long? = null,
    val openTableBillForSession: Long? = null,
)

@Serializable
private data class StaffOrderReceipt(val orderId: Long, val batchId: Long)

fun Route.venueOrderRoutes(
    venueAccessRepository: VenueAccessRepository,
    venueOrdersRepository: VenueOrdersRepository,
    outboxEnqueuer: TelegramOutboxEnqueuer? = null,
    staffBillUpdateNotifier: StaffBillUpdateNotifier? = null,
    staffCallRepository: StaffCallRepository? = null,
    auditLogRepository: AuditLogRepository? = null,
    staffOrders: OrdersRepository? = null,
    seating: SeatingRepository? = null,
    checkoutNotifications: GuestCheckoutNotifications? = null,
) {
    route("/venue") {
        if (staffOrders != null && seating != null && auditLogRepository != null) {
            venueVisitTabsRoutes(seating, auditLogRepository)
            post("/visits/{visitId}/order-submissions") {
                val userId = call.requireUserId()
                val venueId = call.requireVenueId()
                val visitId = call.parameters["visitId"]?.toLongOrNull() ?: throw NotFoundException()
                val payload = call.receive<StaffOrderSubmission>()
                var created = false
                var atTable: Long? = null
                val (orderId, batchId) =
                    seating.transaction { connection ->
                        staffOrders.submitStaffVisitOrder(
                            connection,
                            venueId,
                            visitId,
                            userId,
                            payload.requestId,
                            payload.items,
                            auditLogRepository,
                            venueOrdersRepository,
                            payload.tabId,
                            payload.openTableBillForSession,
                        ) { order, batch, table ->
                            created = true
                            atTable = table
                            checkoutNotifications?.stageStaff(connection, venueId, order, batch, liveCard = true)
                        }
                    }
                if (created) staffOrders.changes.committed(venueId, atTable, orderId)
                call.respond(StaffOrderReceipt(orderId, batchId))
            }
        }

        get("/orders/queue") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.ORDER_QUEUE_VIEW)) {
                throw ForbiddenException()
            }

            val limit = call.request.queryParameters["limit"]?.toIntOrNull() ?: DEFAULT_QUEUE_LIMIT
            if (limit <= 0 || limit > MAX_QUEUE_LIMIT) {
                throw InvalidInputException("limit must be between 1 and $MAX_QUEUE_LIMIT")
            }
            val statusRaw = call.request.queryParameters["status"] ?: "new"
            val batchStatus =
                if (statusRaw.equals("all", ignoreCase = true)) {
                    null
                } else {
                    val status =
                        OrderWorkflowStatus.fromApi(statusRaw)
                            ?: throw InvalidInputException(
                                "status must be one of: all, new, accepted, cooking, delivering, delivered, closed",
                            )
                    OrderBatchStatus.fromWorkflow(status)
                        ?: throw InvalidInputException("queue status is not supported")
                }
            val cursor =
                OrderQueueCursor.parse(call.request.queryParameters["cursor"])
                    ?: if (call.request.queryParameters.contains("cursor")) {
                        throw InvalidInputException(
                            "cursor must be in format <epochSec>:<nano>:<batchId> or <epochMs>:<batchId>",
                        )
                    } else {
                        null
                    }

            val result =
                venueOrdersRepository.listOperationalQueueByOrder(
                    venueId = venueId,
                    status = batchStatus,
                    limit = limit,
                    cursor = cursor,
                )
            call.respond(
                OrdersQueueResponse(
                    items =
                        result.items.map { item ->
                            item.toQueueDto(
                                includePendingShiftExtension =
                                    permissions.contains(VenuePermission.SHIFT_EXTENSION_VIEW),
                            )
                        },
                    nextCursor = result.nextCursor?.encode(),
                ),
            )
        }

        get("/orders/{orderId}") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.ORDER_QUEUE_VIEW)) {
                throw ForbiddenException()
            }
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()
                    ?: throw InvalidInputException("orderId must be a number")
            val detail =
                venueOrdersRepository.loadOrderDetail(venueId, orderId, includeServiceState = true)
                    ?: throw NotFoundException()
            call.respond(
                OrderDetailResponse(
                    order =
                        detail.toDto(
                            includePendingShiftExtension =
                                permissions.contains(VenuePermission.SHIFT_EXTENSION_VIEW),
                            includeLoyaltyExpenses = role != VenueRole.STAFF,
                        ),
                ),
            )
        }

        post("/orders/{orderId}/loyalty/{redemptionId}/cancel-compensation") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            if (role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) throw ForbiddenException()
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()?.takeIf {
                    it > 0
                } ?: throw InvalidInputException("Выберите заказ.")
            val rewardId =
                call.parameters["redemptionId"]?.toLongOrNull()?.takeIf {
                    it > 0
                } ?: throw InvalidInputException("Выберите награду.")
            val request = call.receive<LoyaltyDeliveryCorrectionRequest>()
            val replayed =
                venueOrdersRepository.cancelLoyaltyCompensation(
                    venueId,
                    orderId,
                    rewardId,
                    OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                    request.requestId,
                    request.reason,
                )
            val detail = venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: throw NotFoundException()
            call.respond(LoyaltyUnitCorrectionResponse(replayed, detail.toDto(includeLoyaltyExpenses = true)))
        }

        post("/orders/{orderId}/loyalty/units/{unitId}/correct") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            if (role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) throw ForbiddenException()
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()?.takeIf {
                    it > 0
                } ?: throw InvalidInputException("Выберите заказ.")
            val unitId =
                call.parameters["unitId"]?.toLongOrNull()?.takeIf {
                    it > 0
                } ?: throw InvalidInputException("Выберите единицу кальяна.")
            val request = call.receive<LoyaltyUnitCorrectionRequest>()
            val replayed =
                venueOrdersRepository.correctLoyaltyUnit(
                    venueId,
                    orderId,
                    unitId,
                    OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                    request.requestId,
                    request.reason,
                )
            val detail = venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: throw NotFoundException()
            call.respond(LoyaltyUnitCorrectionResponse(replayed, detail.toDto(includeLoyaltyExpenses = true)))
        }

        post("/orders/{orderId}/loyalty/{redemptionId}/confirm-delivery") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            if (!VenuePermissions.forRole(
                    role,
                ).contains(VenuePermission.ORDER_STATUS_UPDATE)
            ) {
                throw ForbiddenException()
            }
            val orderId = call.parameters["orderId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid orderId")
            val rewardId =
                call.parameters["redemptionId"]?.toLongOrNull()
                    ?: throw InvalidInputException("Invalid redemptionId")
            val request = call.receive<LoyaltyDeliveryCorrectionRequest>()
            venueOrdersRepository.correctLoyaltyDelivery(
                venueId,
                orderId,
                rewardId,
                OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                request.requestId,
                "",
                confirm = true,
            )
            val detail = venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: throw NotFoundException()
            call.respond(OrderDetailResponse(detail.toDto(includeLoyaltyExpenses = role != VenueRole.STAFF)))
        }

        post("/orders/{orderId}/loyalty/{redemptionId}/correct-delivery") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            if (role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) throw ForbiddenException()
            val orderId = call.parameters["orderId"]?.toLongOrNull() ?: throw InvalidInputException("Invalid orderId")
            val rewardId =
                call.parameters["redemptionId"]?.toLongOrNull()
                    ?: throw InvalidInputException("Invalid redemptionId")
            val request = call.receive<LoyaltyDeliveryCorrectionRequest>()
            venueOrdersRepository.correctLoyaltyDelivery(
                venueId,
                orderId,
                rewardId,
                OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                request.requestId,
                request.reason,
            )
            val detail = venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: throw NotFoundException()
            call.respond(OrderDetailResponse(detail.toDto(includeLoyaltyExpenses = true)))
        }

        get("/orders/{orderId}/audit") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.ORDER_QUEUE_VIEW)) {
                throw ForbiddenException()
            }
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()
                    ?: throw InvalidInputException("orderId must be a number")
            val audit = venueOrdersRepository.loadAudit(venueId, orderId)
            if (audit.isEmpty()) {
                venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: throw NotFoundException()
                call.respond(OrderAuditResponse(items = emptyList()))
                return@get
            }
            call.respond(
                OrderAuditResponse(
                    items =
                        audit.map { entry ->
                            OrderAuditEntryDto(
                                orderId = entry.orderId,
                                actorUserId = entry.actorUserId,
                                actorRole = entry.actorRole,
                                action = entry.action,
                                fromStatus = entry.fromStatus.toApi(),
                                toStatus = entry.toStatus.toApi(),
                                reasonCode = entry.reasonCode,
                                reasonText = entry.reasonText,
                                createdAt = formatInstant(entry.createdAt),
                            )
                        },
                ),
            )
        }

        suspend fun ApplicationCall.applyOrderAction(action: String) {
            val userId = requireUserId()
            val venueId = requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            if (VenuePermission.ORDER_STATUS_UPDATE !in VenuePermissions.forRole(role) ||
                (action == "reject" && role == VenueRole.STAFF)
            ) {
                throw ForbiddenException()
            }
            val orderId = parameters["orderId"]?.toLongOrNull() ?: throw InvalidInputException("Выберите заказ.")
            val actor = OrderActionActor(userId, role, AnalyticsChannel.MINIAPP)
            val status = if (action == "status") receive<OrderStatusRequest>() else null
            val reject = if (action == "reject") receive<OrderRejectRequest>().validated() else null
            val detail = venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: throw NotFoundException()
            val closing =
                action == "close" || OrderWorkflowStatus.fromApi(status?.nextStatus) == OrderWorkflowStatus.CLOSED
            val response =
                if (closing) {
                    if (status?.batchId != null || status?.expectedStatus != null || status?.expectedTabId != null) {
                        throw InvalidInputException("Завершение относится ко всему заказу.")
                    }
                    val close =
                        if (action == "close" && request.headers[HttpHeaders.ContentType] != null) {
                            receive<OrderCloseRequest>()
                        } else {
                            null
                        }
                    val ids = close?.expectedBatchIds ?: listOf(detail.onlyBatch().batchId)
                    if (ids.isEmpty() || ids.size != ids.toSet().size || ids.any { it <= 0 }) {
                        throw InvalidInputException("Проверьте список отправок заказа.")
                    }
                    val result =
                        venueOrdersRepository.updateOrderStatus(
                            venueId,
                            orderId,
                            OrderWorkflowStatus.CLOSED,
                            actor,
                            expectedBatchIds = ids.toSet(),
                            expectedSessionId = close?.expectedSessionId,
                        ) ?: throw NotFoundException()
                    if (!result.applied) {
                        throw OrderBatchConflictException(
                            "Заказ не завершён. Обновите его, проверьте выдачу и расчёт по всем счетам.",
                        )
                    }
                    completeBillRequestsForClosedOrder(
                        staffCallRepository,
                        auditLogRepository,
                        venueId,
                        orderId,
                        userId,
                    )
                    notifyGuestsAboutOrderClosed(outboxEnqueuer, detail)
                    OrderStatusResponse(result.orderId, result.status.toApi(), formatInstant(result.updatedAt))
                } else {
                    val batchId = status?.batchId ?: reject?.batchId
                    val expected = status?.expectedStatus ?: reject?.expectedStatus
                    val expectedTabId = status?.expectedTabId ?: reject?.expectedTabId
                    if ((batchId == null) != (expected == null) || (batchId == null && expectedTabId != null)) {
                        throw InvalidInputException("Укажите отправку и её текущий статус.")
                    }
                    val batch =
                        if (batchId == null) {
                            detail.onlyBatch()
                        } else {
                            detail.batches.singleOrNull { it.batchId == batchId } ?: throw NotFoundException()
                        }
                    val previous = if (expected == null) batch.status else OrderWorkflowStatus.fromApi(expected)
                    val next =
                        if (reject != null) {
                            OrderBatchStatus.REJECTED
                        } else {
                            OrderWorkflowStatus.fromApi(status?.nextStatus)?.let { OrderBatchStatus.fromWorkflow(it) }
                        }
                    if (previous == null || next == null || !previous.canChangeBatchTo(next)) {
                        throw InvalidInputException("Недопустимая смена статуса отправки. Обновите заказ.")
                    }
                    val result =
                        venueOrdersRepository.updateBatchStatus(
                            venueId,
                            batch.batchId,
                            checkNotNull(OrderBatchStatus.fromWorkflow(previous)),
                            next,
                            actor,
                            expectedOrderId = orderId,
                            expectedTabId = expectedTabId,
                            requireSingleBatch = batchId == null,
                            rejection = reject,
                        ) ?: throw NotFoundException()
                    if (!result.applied) throw OrderBatchConflictException()
                    if (reject == null) {
                        notifyGuestAboutOrderStatusChange(outboxEnqueuer, detail, batch, result.status)
                    }
                    OrderStatusResponse(
                        result.orderId,
                        if (reject == null) result.status.toApi() else "rejected",
                        formatInstant(result.updatedAt),
                        result.batchId,
                    )
                }
            notifyStaffChatOrderLiveMessage(
                staffBillUpdateNotifier,
                venueOrdersRepository,
                venueId,
                orderId,
                StaffBillUpdateChange.STATUS_UPDATED,
            )
            respond(response)
        }

        post("/orders/{orderId}/status") { call.applyOrderAction("status") }
        post("/orders/{orderId}/reject") { call.applyOrderAction("reject") }
        post("/orders/{orderId}/close") { call.applyOrderAction("close") }

        post("/orders/{orderId}/items/{batchItemId}/exclude") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            requireBillEditRole(role)
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()
                    ?: throw InvalidInputException("orderId must be a number")
            val batchItemId =
                call.parameters["batchItemId"]?.toLongOrNull()
                    ?: throw InvalidInputException("batchItemId must be a number")
            val request = call.receive<OrderBillItemExcludeRequest>()
            val reasonText = request.reasonText.trim()
            if (reasonText.isBlank()) {
                throw InvalidInputException("reasonText must not be blank")
            }
            val applied =
                venueOrdersRepository.excludeBatchItemFromBill(
                    venueId = venueId,
                    orderId = orderId,
                    batchItemId = batchItemId,
                    reasonText = reasonText.take(200),
                    actor = OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                )
            call.respondBillMutationResult(
                venueOrdersRepository = venueOrdersRepository,
                venueId = venueId,
                orderId = orderId,
                applied = applied,
                staffBillUpdateNotifier = staffBillUpdateNotifier,
                staffBillUpdateChange = StaffBillUpdateChange.ITEM_EXCLUDED,
            )
        }

        post("/orders/{orderId}/items/{batchItemId}/restore") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            requireBillEditRole(role)
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()
                    ?: throw InvalidInputException("orderId must be a number")
            val batchItemId =
                call.parameters["batchItemId"]?.toLongOrNull()
                    ?: throw InvalidInputException("batchItemId must be a number")
            val applied =
                venueOrdersRepository.restoreBatchItemToBill(
                    venueId = venueId,
                    orderId = orderId,
                    batchItemId = batchItemId,
                    actor = OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                )
            call.respondBillMutationResult(
                venueOrdersRepository = venueOrdersRepository,
                venueId = venueId,
                orderId = orderId,
                applied = applied,
                staffBillUpdateNotifier = staffBillUpdateNotifier,
                staffBillUpdateChange = StaffBillUpdateChange.ITEM_RESTORED,
            )
        }

        post("/orders/{orderId}/items/{batchItemId}/discount") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            requireBillEditRole(role)
            val orderId =
                call.parameters["orderId"]?.toLongOrNull()
                    ?: throw InvalidInputException("orderId must be a number")
            val batchItemId =
                call.parameters["batchItemId"]?.toLongOrNull()
                    ?: throw InvalidInputException("batchItemId must be a number")
            val request = call.receive<OrderBillItemDiscountRequest>()
            if (request.discountPercent !in 0..100) {
                throw InvalidInputException("discountPercent must be between 0 and 100")
            }
            val applied =
                venueOrdersRepository.setBatchItemDiscountPercent(
                    venueId = venueId,
                    orderId = orderId,
                    batchItemId = batchItemId,
                    discountPercent = request.discountPercent,
                    actor = OrderActionActor(userId, role, AnalyticsChannel.MINIAPP),
                )
            call.respondBillMutationResult(
                venueOrdersRepository = venueOrdersRepository,
                venueId = venueId,
                orderId = orderId,
                applied = applied,
                staffBillUpdateNotifier = staffBillUpdateNotifier,
                staffBillUpdateChange = StaffBillUpdateChange.MANUAL_DISCOUNT,
            )
        }
    }
}

private fun OrderQueueItem.toQueueDto(includePendingShiftExtension: Boolean = true): OrderQueueItemDto =
    OrderQueueItemDto(
        orderId = orderId,
        batchId = batchId,
        displayNumber = displayNumber,
        activeBatchesCount = activeBatchesCount,
        tableNumber = tableNumber?.toString().orEmpty(),
        tableLabel = tableNumber?.toString() ?: "Без стола",
        createdAt = formatInstant(createdAt),
        comment = comment,
        itemsCount = itemsCount,
        status = status.toApi(),
        // The whole order, including posted services, independent of tab payments.
        orderTotalMinor = payableMinor?.plus(serviceTotalMinor),
        currency = billCurrency ?: currency,
        pendingShiftExtension = pendingShiftExtension.takeIf { includePendingShiftExtension }?.toDto(),
    )

private fun requireBillEditRole(role: VenueRole) {
    if (role == VenueRole.STAFF) {
        throw ForbiddenException()
    }
}

private suspend fun io.ktor.server.application.ApplicationCall.respondBillMutationResult(
    venueOrdersRepository: VenueOrdersRepository,
    venueId: Long,
    orderId: Long,
    applied: Boolean,
    staffBillUpdateNotifier: StaffBillUpdateNotifier?,
    staffBillUpdateChange: StaffBillUpdateChange,
) {
    val detail =
        venueOrdersRepository.loadOrderDetail(venueId, orderId)
            ?: throw NotFoundException()
    if (!applied) {
        throw InvalidInputException("Bill item update was not applied")
    }
    staffBillUpdateNotifier?.notifyBillUpdatedNow(
        StaffBillUpdatedNotification(
            venueId = venueId,
            orderId = orderId,
            displayNumber = detail.displayNumber,
            tableLabel = detail.tableNumber?.toString() ?: "Без стола",
            change = staffBillUpdateChange,
            bill = detail.toOrderBillSnapshot(DEFAULT_CURRENCY),
            batches = detail.toStaffOrderBatchLiveBlocks(),
            status = detail.status,
            actionBatchId = staffChatActionBatchId(detail),
            pendingShiftExtension = detail.pendingShiftExtension,
            updatedAt = detail.updatedAt,
        ),
    )
    respond(OrderBillItemAdjustmentResponse(order = detail.toDto()))
}

private suspend fun notifyStaffChatOrderLiveMessage(
    staffBillUpdateNotifier: StaffBillUpdateNotifier?,
    venueOrdersRepository: VenueOrdersRepository,
    venueId: Long,
    orderId: Long,
    change: StaffBillUpdateChange,
) {
    val notifier = staffBillUpdateNotifier ?: return
    val detail = venueOrdersRepository.loadOrderDetail(venueId, orderId) ?: return
    notifier.notifyBillUpdatedNow(
        StaffBillUpdatedNotification(
            venueId = venueId,
            orderId = orderId,
            displayNumber = detail.displayNumber,
            tableLabel = detail.tableNumber?.toString() ?: "Без стола",
            change = change,
            bill = detail.toOrderBillSnapshot(DEFAULT_CURRENCY),
            batches = detail.toStaffOrderBatchLiveBlocks(),
            status = detail.status,
            actionBatchId = staffChatActionBatchId(detail),
            pendingShiftExtension = detail.pendingShiftExtension,
            updatedAt = detail.updatedAt,
        ),
    )
}

private fun staffChatActionBatchId(detail: OrderDetail): Long =
    when (detail.status) {
        OrderWorkflowStatus.NEW ->
            detail.batches.lastOrNull { batch -> batch.status == OrderWorkflowStatus.NEW }
        OrderWorkflowStatus.ACCEPTED,
        OrderWorkflowStatus.COOKING,
        OrderWorkflowStatus.DELIVERING,
        ->
            detail.batches.lastOrNull { batch ->
                batch.status == OrderWorkflowStatus.ACCEPTED ||
                    batch.status == OrderWorkflowStatus.COOKING ||
                    batch.status == OrderWorkflowStatus.DELIVERING
            }
        OrderWorkflowStatus.DELIVERED ->
            detail.batches.lastOrNull { batch -> batch.status == OrderWorkflowStatus.DELIVERED }
        OrderWorkflowStatus.CLOSED ->
            detail.batches.lastOrNull()
    }?.batchId ?: detail.batches.lastOrNull()?.batchId ?: detail.orderId

private fun OrderDetail.onlyBatch(): OrderBatchDetail =
    batches.singleOrNull() ?: throw OrderBatchConflictException("Обновите заказ и выберите конкретную отправку.")

private fun OrderWorkflowStatus.canChangeBatchTo(next: OrderBatchStatus): Boolean =
    when (next) {
        OrderBatchStatus.REJECTED -> this == OrderWorkflowStatus.NEW
        OrderBatchStatus.DELIVERED ->
            this == OrderWorkflowStatus.ACCEPTED ||
                this == OrderWorkflowStatus.COOKING ||
                this == OrderWorkflowStatus.DELIVERING
        else -> next.toWorkflow() in allowedNextStatuses(this)
    }

private fun OrderRejectRequest.validated(): OrderRejectRequest {
    val code = reasonCode.trim()
    val text = reasonText?.trim()?.takeIf(String::isNotEmpty)
    if (code.isBlank() || code.length > 255 || (text?.length ?: 0) > 1000) {
        throw InvalidInputException("Укажите причину отказа и комментарий до 1000 знаков.")
    }
    return copy(reasonCode = code, reasonText = text)
}

private suspend fun notifyGuestAboutOrderStatusChange(
    outboxEnqueuer: TelegramOutboxEnqueuer?,
    detail: OrderDetail,
    currentBatch: OrderBatchDetail,
    nextStatus: OrderWorkflowStatus,
) {
    val guestUserId = currentBatch.authorUserId ?: return
    val message =
        guestOrderStatusNotificationMessage(
            nextStatus = nextStatus,
            isReorder =
                detail.batches.any {
                    it.batchId < currentBatch.batchId && it.tabId == currentBatch.tabId &&
                        (it.tabId != null || it.authorUserId == guestUserId)
                },
        ) ?: return
    outboxEnqueuer?.enqueueSendMessage(guestUserId, message)
}

private suspend fun notifyGuestsAboutOrderClosed(
    outboxEnqueuer: TelegramOutboxEnqueuer?,
    detail: OrderDetail,
) {
    val guestUserIds =
        detail.batches
            .asSequence()
            .mapNotNull { batch -> batch.authorUserId }
            .distinct()
            .toList()
    guestUserIds.forEach { guestUserId ->
        outboxEnqueuer?.enqueueSendMessage(
            guestUserId,
            "✅ Счёт закрыт. Спасибо, что были с нами!\nБудем рады видеть вас снова.",
        )
    }
}

private fun guestOrderStatusNotificationMessage(
    nextStatus: OrderWorkflowStatus,
    isReorder: Boolean,
): String? =
    when (nextStatus) {
        OrderWorkflowStatus.ACCEPTED ->
            if (isReorder) {
                "✅ Ваш дозаказ принят."
            } else {
                "✅ Ваш заказ принят."
            }
        OrderWorkflowStatus.DELIVERED ->
            if (isReorder) {
                "✅ Ваш дозаказ доставлен."
            } else {
                "✅ Ваш заказ доставлен."
            }
        else -> null
    }

private fun OrderDetail.toDto(
    includePendingShiftExtension: Boolean = true,
    includeLoyaltyExpenses: Boolean = false,
): OrderDetailDto {
    return OrderDetailDto(
        orderId = orderId,
        displayNumber = displayNumber,
        displayDate = displayDate?.toString(),
        venueId = venueId,
        accountingShiftId = accountingShiftId,
        accountingShiftClosed = accountingShiftClosed,
        tableId = tableId,
        tableNumber = tableNumber?.toString().orEmpty(),
        tableLabel = tableNumber?.toString() ?: "Без стола",
        status = status.toApi(),
        createdAt = formatInstant(createdAt),
        updatedAt = formatInstant(updatedAt),
        bill = buildBillDto(),
        supportsBatchActions = true,
        timezone = timezone,
        hasUnsettledSplitBill = hasUnsettledSplitBill,
        batches =
            batches.map { batch ->
                OrderBatchDto(
                    batchId = batch.batchId,
                    tabId = batch.tabId,
                    tabType = batch.tabType,
                    tabDisplayLabel = batch.tabDisplayLabel ?: batch.fallbackTabDisplayLabel(),
                    status = batch.status.toApi(),
                    source = batch.source,
                    comment = batch.comment,
                    createdAt = formatInstant(batch.createdAt),
                    updatedAt = formatInstant(batch.updatedAt),
                    rejectedReasonCode = batch.rejectedReasonCode,
                    rejectedReasonText = batch.rejectedReasonText,
                    promotionDiscounts = batch.promotionDiscounts.map { it.toDto() },
                    items =
                        batch.items.map { item ->
                            item.toDto(batch)
                        },
                )
            },
        loyaltyRewards =
            loyaltyRewards.map {
                it.copy(
                    correctionAllowed = it.correctionAllowed && includeLoyaltyExpenses,
                )
            },
        loyaltyExpenses = loyaltyExpenses.takeIf { includeLoyaltyExpenses }.orEmpty(),
        loyaltyUnits = loyaltyUnits.takeIf { includeLoyaltyExpenses },
        loyaltyHistory = loyaltyHistory.takeIf { includeLoyaltyExpenses },
        pendingShiftExtension = pendingShiftExtension.takeIf { includePendingShiftExtension }?.toDto(),
    )
}

private fun OrderPendingShiftExtension.toDto(): OrderPendingShiftExtensionDto =
    OrderPendingShiftExtensionDto(
        requestId = requestId,
        orderId = orderId,
        tableSessionId = tableSessionId,
        tabId = tabId,
        tableId = tableId,
        tableNumber = tableNumber?.toString().orEmpty(),
        tableLabel = tableNumber?.toString() ?: "Без стола",
        durationMinutes = durationMinutes,
        priceMinor = priceMinor,
        currency = currency,
        requestedAt = formatInstant(requestedAt),
        status = status,
    )

private fun OrderBatchItemDetail.toDto(batch: OrderBatchDetail): OrderBatchItemDto {
    val lineGrossMinor = lineGrossMinor()
    val activePayableItem = !isCancelledBatch(batch) && isActiveBillItem()
    return OrderBatchItemDto(
        batchItemId = batchItemId,
        itemId = itemId,
        name = name,
        qty = qty,
        selectedOption = selectedOption?.toDto(),
        preferenceNote = preferenceNote,
        priceMinor = priceMinor,
        currency = currency,
        lineGrossMinor = lineGrossMinor,
        manualDiscountMinor = if (activePayableItem) manualDiscountMinor() else 0,
        promoDiscountMinor = if (activePayableItem) promoDiscountMinor.coerceAtLeast(0L) else 0,
        isPromotionReward = isPromotionReward,
        hasActivePromotionReward = hasActivePromotionReward,
        linePayableMinor = if (activePayableItem) payableMinor() else 0,
        isExcluded = isExcluded,
        excludedReasonText = excludedReasonText,
        discountPercent = discountPercent?.takeIf { it in 1..100 },
        itemStatus = itemStatus.dbValue.lowercase(),
        canceledReasonCode = canceledReasonCode,
        canceledReasonText = canceledReasonText,
        canceledAt = canceledAt?.let { formatInstant(it) },
        canceledByUserId = canceledByUserId,
    )
}

private fun OrderDetail.buildBillDto(): OrderBillDto {
    val snapshot = toOrderBillSnapshot(DEFAULT_CURRENCY)
    val tabsByBatchId = batches.associateBy { it.batchId }
    return OrderBillDto(
        grossTotalMinor = snapshot.grossTotalMinor,
        manualDiscountTotalMinor = snapshot.manualDiscountTotalMinor,
        promoDiscountTotalMinor = snapshot.promoDiscountTotalMinor,
        loyaltyDiscountTotalMinor = snapshot.loyaltyDiscountTotalMinor,
        excludedTotalMinor = snapshot.excludedTotalMinor,
        canceledTotalMinor = snapshot.canceledTotalMinor,
        rejectedTotalMinor = snapshot.rejectedTotalMinor,
        finalPayableTotalMinor = snapshot.finalPayableTotalMinor,
        currency = snapshot.currency,
        promoDiscounts = snapshot.promoDiscounts.map { it.toDto() },
        loyaltyDiscounts = snapshot.loyaltyDiscounts.map { it.toDto() },
        excludedItems =
            snapshot.excludedItems.map { item ->
                val batch = tabsByBatchId[item.batchId]
                item.toDto(
                    batch = batch,
                    tabDisplayLabel = batch?.tabDisplayLabel ?: batch?.fallbackTabDisplayLabel(),
                )
            },
        serviceCharges =
            snapshot.serviceCharges.map { charge ->
                OrderBillServiceChargeDto(
                    id = charge.id,
                    source = charge.source,
                    sourceRequestId = charge.sourceRequestId,
                    label = charge.label,
                    qty = charge.qty,
                    unitPriceMinor = charge.unitPriceMinor,
                    totalMinor = charge.totalMinor,
                    currency = charge.currency,
                )
            },
    )
}

private fun OrderBatchItemDetail.lineGrossMinor(): Long = priceMinor?.let { it * qty } ?: 0L

private fun OrderBatchItemDetail.manualDiscountMinor(): Long =
    discountPercent?.takeIf { it in 1..100 }?.let { lineGrossMinor() * it / 100 } ?: 0L

private fun OrderBatchItemDetail.payableMinor(): Long =
    (lineGrossMinor() - manualDiscountMinor() - promoDiscountMinor.coerceAtLeast(0L)).coerceAtLeast(0L)

private fun OrderBatchItemDetail.isActiveBillItem(): Boolean = !isExcluded && itemStatus == OrderBatchItemStatus.ACTIVE

private fun isCancelledBatch(batch: OrderBatchDetail): Boolean =
    batch.status == OrderWorkflowStatus.CLOSED ||
        !batch.rejectedReasonCode.isNullOrBlank() ||
        !batch.rejectedReasonText.isNullOrBlank()

private fun OrderPromotionDiscount.toDto(): OrderBillDiscountDto =
    OrderBillDiscountDto(
        label = label,
        discountMinor = discountMinor,
        currency = currency,
        ruleType = ruleType,
    )

private fun OrderBillDiscountSnapshot.toDto(): OrderBillDiscountDto =
    OrderBillDiscountDto(
        label = label,
        discountMinor = discountMinor,
        currency = currency,
        ruleType = ruleType,
    )

private fun OrderBillExcludedItemSnapshot.toDto(
    batch: OrderBatchDetail?,
    tabDisplayLabel: String?,
): OrderBillExcludedItemDto =
    OrderBillExcludedItemDto(
        batchId = batchId,
        batchLabel = batchLabel,
        tabId = batch?.tabId,
        tabType = batch?.tabType,
        tabDisplayLabel = tabDisplayLabel ?: batch?.fallbackTabDisplayLabel(),
        batchItemId = batchItemId,
        itemId = itemId,
        name = name,
        qty = qty,
        selectedOption = selectedOption?.toDto(),
        preferenceNote = preferenceNote,
        lineGrossMinor = lineGrossMinor,
        currency = currency,
        status = status,
        reason = reason,
    )

private fun OrderBatchDetail.fallbackTabDisplayLabel(): String? =
    when {
        tabType.equals("PERSONAL", ignoreCase = true) -> "Личный счёт гостя"
        tabType.equals("SHARED", ignoreCase = true) -> "Общий счёт"
        source == "STAFF" && tabId == null -> "Позиции, внесённые персоналом"
        else -> null
    }

private fun OrderBatchItemSelectedOption.toDto(): OrderItemSelectedOptionDto =
    OrderItemSelectedOptionDto(
        optionId = optionId,
        name = name,
        priceDeltaMinor = priceDeltaMinor,
    )

private fun OrderBillSelectedOptionSnapshot.toDto(): OrderItemSelectedOptionDto =
    OrderItemSelectedOptionDto(
        optionId = optionId,
        name = name,
        priceDeltaMinor = priceDeltaMinor,
    )

private suspend fun completeBillRequestsForClosedOrder(
    staffCallRepository: StaffCallRepository?,
    auditLogRepository: AuditLogRepository?,
    venueId: Long,
    orderId: Long,
    actorUserId: Long,
) {
    val repository = staffCallRepository ?: return
    val completed =
        runCatching {
            repository.completeActiveBillRequestsForOrder(
                venueId = venueId,
                orderId = orderId,
            )
        }.onFailure { error ->
            venueOrderRoutesLogger.warn(
                "Failed to complete bill requests for closed order venue_id={} order_id={}: {}",
                venueId,
                orderId,
                sanitizeTelegramForLog(error.message),
            )
        }.getOrDefault(emptyList())
    val auditRepository = auditLogRepository ?: return
    completed.forEach { completion ->
        appendStaffCallStatusAuditBestEffort(
            auditLogRepository = auditRepository,
            actorUserId = actorUserId,
            venueId = venueId,
            source = STAFF_CALL_AUDIT_SOURCE_VENUE_MINIAPP,
            fromStatus = completion.fromStatus,
            result = completion.result,
            logger = venueOrderRoutesLogger,
        )
    }
}

private fun formatInstant(value: java.time.Instant): String {
    return instantFormatter.format(value.atOffset(ZoneOffset.UTC))
}
