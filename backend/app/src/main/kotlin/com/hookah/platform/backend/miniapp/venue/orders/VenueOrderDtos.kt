package com.hookah.platform.backend.miniapp.venue.orders

import com.hookah.platform.backend.telegram.db.OrderLoyaltyExpense
import com.hookah.platform.backend.telegram.db.OrderLoyaltyHistoryEntry
import com.hookah.platform.backend.telegram.db.OrderLoyaltyReward
import com.hookah.platform.backend.telegram.db.OrderLoyaltyUnit
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable

@Serializable
data class OrdersQueueResponse(
    val items: List<OrderQueueItemDto>,
    val nextCursor: String?,
)

@Serializable
data class OrderQueueItemDto(
    val orderId: Long,
    val batchId: Long,
    val displayNumber: Int? = null,
    val activeBatchesCount: Int = 1,
    val tableNumber: String,
    val tableLabel: String,
    val createdAt: String,
    val comment: String?,
    val itemsCount: Int,
    val status: String,
    val pendingShiftExtension: OrderPendingShiftExtensionDto? = null,
    val orderTotalMinor: Long? = null,
    val currency: String? = null,
)

@Serializable
data class OrderDetailResponse(
    val order: OrderDetailDto,
)

@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class OrderDetailDto(
    val orderId: Long,
    val displayNumber: Int? = null,
    val displayDate: String? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val accountingShiftId: Long? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val accountingShiftClosed: Boolean = false,
    val venueId: Long,
    val tableId: Long?,
    val tableNumber: String,
    val tableLabel: String,
    val status: String,
    val createdAt: String,
    val updatedAt: String,
    val bill: OrderBillDto,
    val supportsBatchActions: Boolean,
    val timezone: String? = null,
    val hasUnsettledSplitBill: Boolean = false,
    val batches: List<OrderBatchDto>,
    val pendingShiftExtension: OrderPendingShiftExtensionDto? = null,
    val loyaltyRewards: List<OrderLoyaltyReward> = emptyList(),
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val loyaltyExpenses: List<OrderLoyaltyExpense> = emptyList(),
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val loyaltyUnits: List<OrderLoyaltyUnit>? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val loyaltyHistory: List<OrderLoyaltyHistoryEntry>? = null,
)

@Serializable
data class OrderPendingShiftExtensionDto(
    val requestId: Long,
    val orderId: Long,
    val tableSessionId: Long,
    val tabId: Long,
    val tableId: Long,
    val tableNumber: String,
    val tableLabel: String,
    val durationMinutes: Int,
    val priceMinor: Long,
    val currency: String,
    val requestedAt: String,
    val status: String,
)

@Serializable
data class OrderBatchDto(
    val batchId: Long,
    val tabId: Long? = null,
    val tabType: String? = null,
    val tabDisplayLabel: String? = null,
    val status: String,
    val source: String,
    val comment: String?,
    val createdAt: String,
    val updatedAt: String,
    val rejectedReasonCode: String? = null,
    val rejectedReasonText: String? = null,
    val promotionDiscounts: List<OrderBillDiscountDto>,
    val items: List<OrderBatchItemDto>,
)

@Serializable
data class OrderBatchItemDto(
    val batchItemId: Long,
    val itemId: Long,
    val name: String,
    val qty: Int,
    val selectedOption: OrderItemSelectedOptionDto? = null,
    val preferenceNote: String? = null,
    val priceMinor: Long? = null,
    val currency: String? = null,
    val lineGrossMinor: Long,
    val manualDiscountMinor: Long,
    val promoDiscountMinor: Long,
    val isPromotionReward: Boolean = false,
    val hasActivePromotionReward: Boolean = false,
    val linePayableMinor: Long,
    val isExcluded: Boolean,
    val excludedReasonText: String? = null,
    val discountPercent: Int? = null,
    val itemStatus: String,
    val canceledReasonCode: String? = null,
    val canceledReasonText: String? = null,
    val canceledAt: String? = null,
    val canceledByUserId: Long? = null,
)

@Serializable
data class OrderItemSelectedOptionDto(
    val optionId: Long? = null,
    val name: String,
    val priceDeltaMinor: Long,
)

@Serializable
data class OrderBillDto(
    val grossTotalMinor: Long,
    val manualDiscountTotalMinor: Long,
    val promoDiscountTotalMinor: Long,
    val loyaltyDiscountTotalMinor: Long,
    val excludedTotalMinor: Long,
    val canceledTotalMinor: Long,
    val rejectedTotalMinor: Long,
    val finalPayableTotalMinor: Long,
    val currency: String,
    val promoDiscounts: List<OrderBillDiscountDto>,
    val loyaltyDiscounts: List<OrderBillDiscountDto>,
    val excludedItems: List<OrderBillExcludedItemDto>,
    val serviceCharges: List<OrderBillServiceChargeDto> = emptyList(),
)

@Serializable
data class OrderBillDiscountDto(
    val label: String,
    val discountMinor: Long,
    val currency: String,
    val ruleType: String? = null,
)

@Serializable
data class OrderBillServiceChargeDto(
    val id: Long,
    val source: String,
    val sourceRequestId: Long? = null,
    val label: String,
    val qty: Int,
    val unitPriceMinor: Long,
    val totalMinor: Long,
    val currency: String,
)

@Serializable
data class OrderBillExcludedItemDto(
    val batchId: Long,
    val batchLabel: String,
    val tabId: Long? = null,
    val tabType: String? = null,
    val tabDisplayLabel: String? = null,
    val batchItemId: Long,
    val itemId: Long,
    val name: String,
    val qty: Int,
    val selectedOption: OrderItemSelectedOptionDto? = null,
    val preferenceNote: String? = null,
    val lineGrossMinor: Long,
    val currency: String,
    val status: String,
    val reason: String? = null,
)

@Serializable
data class OrderStatusRequest(
    val nextStatus: String,
    val batchId: Long? = null,
    val expectedStatus: String? = null,
    val expectedTabId: Long? = null,
)

@Serializable
data class OrderCloseRequest(
    val expectedBatchIds: List<Long>? = null,
    val expectedSessionId: Long? = null,
)

@Serializable
data class OrderStatusResponse(
    val orderId: Long,
    val status: String,
    val updatedAt: String,
    val batchId: Long? = null,
)

@Serializable
data class OrderRejectRequest(
    val batchId: Long? = null,
    val expectedStatus: String? = null,
    val expectedTabId: Long? = null,
    val reasonCode: String,
    val reasonText: String? = null,
)

@Serializable
data class OrderBillItemExcludeRequest(
    val reasonText: String,
)

@Serializable
data class OrderBillItemDiscountRequest(
    val discountPercent: Int,
)

@Serializable
data class OrderBillItemAdjustmentResponse(
    val order: OrderDetailDto,
)

@Serializable
data class OrderAuditResponse(
    val items: List<OrderAuditEntryDto>,
)

@Serializable
data class OrderAuditEntryDto(
    val orderId: Long,
    val actorUserId: Long,
    val actorRole: String,
    val action: String,
    val fromStatus: String,
    val toStatus: String,
    val reasonCode: String? = null,
    val reasonText: String? = null,
    val createdAt: String,
)

@Serializable
data class LoyaltyDeliveryCorrectionRequest(val requestId: String, val reason: String)

@Serializable
data class LoyaltyUnitCorrectionRequest(val requestId: String, val reason: String)

@Serializable
data class LoyaltyUnitCorrectionResponse(val replayed: Boolean, val order: OrderDetailDto)
