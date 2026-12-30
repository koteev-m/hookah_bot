package com.hookah.platform.backend.miniapp.venue.orders

import com.hookah.platform.backend.analytics.AnalyticsChannel
import com.hookah.platform.backend.analytics.AnalyticsEventRepository
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.OrderChanges
import com.hookah.platform.backend.miniapp.guest.db.VisitFeedbackRepository
import com.hookah.platform.backend.miniapp.guest.db.VisitRepository
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingRepository
import com.hookah.platform.backend.miniapp.venue.accounting.hasUnsettledSplitBill
import com.hookah.platform.backend.miniapp.venue.accounting.requireNoFrozenBills
import com.hookah.platform.backend.miniapp.venue.accounting.requireWritableBillBatch
import com.hookah.platform.backend.miniapp.venue.accounting.requireWritableBillItem
import com.hookah.platform.backend.miniapp.venue.accounting.usesSplitBillMode
import com.hookah.platform.backend.miniapp.venue.seating.seatingZone
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.telegram.db.LoyaltyRepository
import com.hookah.platform.backend.telegram.db.OrderLoyaltyExpense
import com.hookah.platform.backend.telegram.db.OrderLoyaltyHistoryEntry
import com.hookah.platform.backend.telegram.db.OrderLoyaltyReward
import com.hookah.platform.backend.telegram.db.OrderLoyaltyUnit
import com.hookah.platform.backend.telegram.db.loyaltyOrderExpenses
import com.hookah.platform.backend.telegram.db.loyaltyOrderHistory
import com.hookah.platform.backend.telegram.db.loyaltyOrderRewards
import com.hookah.platform.backend.telegram.db.loyaltyOrderUnits
import com.hookah.platform.backend.telegram.db.lq
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.slf4j.LoggerFactory
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.Locale
import javax.sql.DataSource

data class OrderQueueCursor(
    val createdAt: Instant,
    val batchId: Long,
) {
    fun encode(): String = "${createdAt.epochSecond}:${createdAt.nano}:$batchId"

    companion object {
        fun parse(raw: String?): OrderQueueCursor? {
            if (raw.isNullOrBlank()) {
                return null
            }
            val parts = raw.split(":")
            return when (parts.size) {
                3 -> {
                    val epochSecond = parts[0].toLongOrNull() ?: return null
                    val nano = parts[1].toLongOrNull() ?: return null
                    if (nano < 0 || nano > 999_999_999) {
                        return null
                    }
                    val batchId = parts[2].toLongOrNull() ?: return null
                    OrderQueueCursor(Instant.ofEpochSecond(epochSecond, nano), batchId)
                }
                2 -> {
                    val epochMs = parts[0].toLongOrNull() ?: return null
                    val batchId = parts[1].toLongOrNull() ?: return null
                    OrderQueueCursor(Instant.ofEpochMilli(epochMs), batchId)
                }
                else -> null
            }
        }
    }
}

data class OrderQueueItem(
    val orderId: Long,
    val batchId: Long,
    val tableNumber: Int?,
    val createdAt: Instant,
    val comment: String?,
    val itemsCount: Int,
    val status: OrderWorkflowStatus,
    val activeBatchesCount: Int = 1,
    val displayNumber: Int? = null,
    val displayDate: LocalDate? = null,
    val guestDisplayName: String? = null,
    val promoDiscountMinor: Long = 0L,
    val payableMinor: Long? = null,
    val currency: String? = null,
    val promotionDiscounts: List<OrderPromotionDiscount> = emptyList(),
    val pendingShiftExtension: OrderPendingShiftExtension? = null,
    val serviceTotalMinor: Long = 0,
    val billCurrency: String? = null,
)

data class OrderQueueResult(
    val items: List<OrderQueueItem>,
    val nextCursor: OrderQueueCursor?,
)

data class OrderDetail(
    val orderId: Long,
    val venueId: Long,
    val tableId: Long?,
    val tableNumber: Int?,
    val status: OrderWorkflowStatus,
    val createdAt: Instant,
    val updatedAt: Instant,
    val batches: List<OrderBatchDetail>,
    val accountingShiftId: Long? = null,
    val accountingShiftClosed: Boolean = false,
    val displayNumber: Int? = null,
    val displayDate: LocalDate? = null,
    val promotionDiscounts: List<OrderPromotionDiscount> = emptyList(),
    val serviceCharges: List<OrderServiceChargeDetail> = emptyList(),
    val pendingShiftExtension: OrderPendingShiftExtension? = null,
    val loyaltyRewards: List<OrderLoyaltyReward> = emptyList(),
    val loyaltyExpenses: List<OrderLoyaltyExpense> = emptyList(),
    val loyaltyUnits: List<OrderLoyaltyUnit> = emptyList(),
    val loyaltyHistory: List<OrderLoyaltyHistoryEntry> = emptyList(),
    val timezone: String? = null,
    val hasUnsettledSplitBill: Boolean = false,
)

data class OrderPendingShiftExtension(
    val requestId: Long,
    val orderId: Long,
    val tableSessionId: Long,
    val tabId: Long,
    val tableId: Long,
    val tableNumber: Int,
    val durationMinutes: Int,
    val priceMinor: Long,
    val currency: String,
    val requestedAt: Instant,
    val status: String,
)

data class OrderBatchDetail(
    val batchId: Long,
    val tabId: Long? = null,
    val tabType: String? = null,
    val tabOwnerUserId: Long? = null,
    val tabDisplayLabel: String? = null,
    val status: OrderWorkflowStatus,
    val source: String,
    val comment: String?,
    val createdAt: Instant,
    val updatedAt: Instant,
    val rejectedReasonCode: String?,
    val rejectedReasonText: String?,
    val authorUserId: Long? = null,
    val guestDisplayName: String? = null,
    val items: List<OrderBatchItemDetail>,
    val promotionDiscounts: List<OrderPromotionDiscount> = emptyList(),
)

data class OrderPromotionDiscount(
    val label: String,
    val discountMinor: Long,
    val currency: String,
    val ruleType: String? = null,
)

data class OrderServiceChargeDetail(
    val id: Long,
    val source: String,
    val sourceRequestId: Long?,
    val label: String,
    val qty: Int,
    val unitPriceMinor: Long,
    val totalMinor: Long,
    val currency: String,
    val createdAt: Instant,
    val tabId: Long? = null,
)

data class OrderBatchItemDetail(
    val batchItemId: Long,
    val itemId: Long,
    val name: String,
    val qty: Int,
    val selectedOption: OrderBatchItemSelectedOption? = null,
    val preferenceNote: String? = null,
    val priceMinor: Long? = null,
    val currency: String? = null,
    val isExcluded: Boolean = false,
    val excludedReasonText: String? = null,
    val discountPercent: Int? = null,
    val promoDiscountMinor: Long = 0L,
    val isPromotionReward: Boolean = false,
    val hasActivePromotionReward: Boolean = false,
    val itemStatus: OrderBatchItemStatus = OrderBatchItemStatus.ACTIVE,
    val canceledReasonCode: String? = null,
    val canceledReasonText: String? = null,
    val canceledAt: Instant? = null,
    val canceledByUserId: Long? = null,
)

data class OrderBatchItemSelectedOption(
    val optionId: Long? = null,
    val name: String,
    val priceDeltaMinor: Long,
)

enum class OrderBatchItemStatus(
    val dbValue: String,
) {
    ACTIVE("ACTIVE"),
    CANCELED("CANCELED"),
    ;

    companion object {
        fun fromDb(raw: String?): OrderBatchItemStatus =
            entries.firstOrNull { it.dbValue.equals(raw, ignoreCase = true) } ?: ACTIVE
    }
}

data class OrderAuditEntry(
    val orderId: Long,
    val actorUserId: Long,
    val actorRole: String,
    val action: String,
    val fromStatus: OrderWorkflowStatus,
    val toStatus: OrderWorkflowStatus,
    val reasonCode: String?,
    val reasonText: String?,
    val createdAt: Instant,
)

data class OrderActionActor(
    val userId: Long,
    val role: VenueRole,
    val channel: AnalyticsChannel = AnalyticsChannel.UNKNOWN,
)

data class OrderStatusUpdateResult(
    val orderId: Long,
    val status: OrderWorkflowStatus,
    val updatedAt: Instant,
    val applied: Boolean,
)

data class BatchStatusUpdateResult(
    val orderId: Long,
    val batchId: Long,
    val status: OrderWorkflowStatus,
    val updatedAt: Instant,
    val applied: Boolean,
)

data class CancelBatchItemResult(
    val orderId: Long,
    val batchId: Long,
    val batchItemId: Long,
    val itemName: String,
    val guestUserId: Long?,
    val applied: Boolean,
)

class VenueOrdersRepository(
    private val dataSource: DataSource?,
    private val analyticsEventRepository: AnalyticsEventRepository? = null,
    private val visitRepository: VisitRepository? = null,
    private val visitFeedbackRepository: VisitFeedbackRepository? = null,
    private val loyaltyRepository: LoyaltyRepository? = null,
    private val clock: Clock = Clock.systemUTC(),
    private val changes: OrderChanges? = null,
    private val transitionCheckpoint: (String, Connection) -> Unit = { _, _ -> },
) {
    private val logger = LoggerFactory.getLogger(VenueOrdersRepository::class.java)

    suspend fun listQueue(
        venueId: Long,
        status: OrderBatchStatus,
        limit: Int,
        cursor: OrderQueueCursor?,
    ): OrderQueueResult {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val items =
                        try {
                            loadQueueItems(connection, venueId, status, limit, cursor, itemsCountFromBatchItems = true)
                        } catch (e: SQLException) {
                            logger.warn(
                                "venue orders queue primary SQL failed; fallback without item count (venueId={}, " +
                                    "status={}, sqlState={}): {}",
                                venueId,
                                status.dbValue,
                                e.sqlState,
                                e.message,
                            )
                            loadQueueItems(connection, venueId, status, limit, cursor, itemsCountFromBatchItems = false)
                        }
                    val hasMore = items.size > limit
                    val trimmed = if (hasMore) items.dropLast(1) else items
                    val nextCursor =
                        if (hasMore) {
                            val last = trimmed.last()
                            OrderQueueCursor(last.createdAt, last.batchId)
                        } else {
                            null
                        }
                    OrderQueueResult(items = trimmed, nextCursor = nextCursor)
                }
            } catch (e: SQLException) {
                logger.warn(
                    "venue orders queue SQL failed (venueId={}, status={}, sqlState={}): {}",
                    venueId,
                    status.dbValue,
                    e.sqlState,
                    e.message,
                )
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun listOperationalQueueByOrder(
        venueId: Long,
        limit: Int,
    ): List<OrderQueueItem> {
        return listOperationalQueueByOrder(
            venueId = venueId,
            status = null,
            limit = limit,
            cursor = null,
        ).items
    }

    suspend fun listOperationalQueueByOrder(
        venueId: Long,
        status: OrderBatchStatus?,
        limit: Int,
        cursor: OrderQueueCursor?,
    ): OrderQueueResult {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val items = loadOperationalQueueByOrderItems(connection, venueId, status, limit, cursor)
                    val hasMore = items.size > limit
                    val trimmed = if (hasMore) items.dropLast(1) else items
                    val discountsByOrder = loadPromotionDiscountsByOrder(connection, trimmed.map { it.orderId })
                    val pendingExtensionsByOrder =
                        loadPendingShiftExtensionsByOrderIds(connection, venueId, trimmed.map { it.orderId })
                    val withDiscounts =
                        trimmed.map { item ->
                            item.copy(
                                promotionDiscounts = discountsByOrder[item.orderId].orEmpty(),
                                pendingShiftExtension = pendingExtensionsByOrder[item.orderId],
                            )
                        }
                    val nextCursor =
                        if (hasMore) {
                            val last = trimmed.last()
                            OrderQueueCursor(last.createdAt, last.batchId)
                        } else {
                            null
                        }
                    OrderQueueResult(items = withDiscounts, nextCursor = nextCursor)
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun loadOperationalQueueByOrderItems(
        connection: Connection,
        venueId: Long,
        status: OrderBatchStatus?,
        limit: Int,
        cursor: OrderQueueCursor?,
    ): MutableList<OrderQueueItem> {
        val items = mutableListOf<OrderQueueItem>()
        val sql =
            buildString {
                append(
                    """
                    SELECT o.id AS order_id,
                           o.display_number AS display_number,
                           o.display_date AS display_date,
                           vt.table_number AS table_number,
                           ob.id AS batch_id,
                           ob.created_at AS created_at,
                           ob.guest_comment AS guest_comment,
                           ob.status AS status,
                           u.guest_display_name AS guest_display_name,
                           (
                               SELECT COUNT(*)
                               FROM order_batch_items obi
                               WHERE obi.order_batch_id = ob.id
                                 AND COALESCE(obi.item_status, 'ACTIVE') = 'ACTIVE'
                           ) AS items_count,
                           (
                               SELECT COUNT(*)
                               FROM order_batches ob_active
                               WHERE ob_active.order_id = o.id
                                 AND ob_active.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'DELIVERING', 'DELIVERED')
                           ) AS active_batches_count,
                           (
                               SELECT COALESCE(SUM(promo.discount_minor), 0)
                               FROM order_batches ob_total
                               JOIN order_batch_items obi_total ON obi_total.order_batch_id = ob_total.id
                               LEFT JOIN (
                                   SELECT order_batch_item_id, SUM(discount_minor) AS discount_minor
                                   FROM order_batch_item_promotion_adjustments
                                   GROUP BY order_batch_item_id
                               ) promo ON promo.order_batch_item_id = obi_total.id
                               WHERE ob_total.order_id = o.id
                                 AND ob_total.status <> 'REJECTED'
                                 AND ob_total.status <> 'CLOSED'
                                 AND ob_total.rejected_reason_code IS NULL
                                 AND ob_total.rejected_reason_text IS NULL
                                 AND obi_total.is_excluded = FALSE
                                 AND COALESCE(obi_total.item_status, 'ACTIVE') = 'ACTIVE'
                           ) AS promo_discount_minor,
                           (
                               SELECT GREATEST(
                                   COALESCE(
                                       SUM(
                                           (
                                               (
                                                   COALESCE(
                                                       promo.original_price_minor,
                                                       COALESCE(
                                                           obi_total.base_unit_price_minor_snapshot,
                                                           mi_total.price_minor,
                                                           0
                                                       )
                                                           + COALESCE(obiop_total.price_delta_minor_snapshot, 0)
                                                   )
                                               ) * obi_total.qty
                                           )
                                           - (
                                               (
                                                   COALESCE(
                                                       promo.original_price_minor,
                                                       COALESCE(
                                                           obi_total.base_unit_price_minor_snapshot,
                                                           mi_total.price_minor,
                                                           0
                                                       )
                                                           + COALESCE(obiop_total.price_delta_minor_snapshot, 0)
                                                   )
                                               ) * obi_total.qty * COALESCE(obi_total.discount_percent, 0) / 100
                                           )
                                           - COALESCE(promo.discount_minor, 0)
                                       ),
                                       0
                                   ),
                                   0
                               )
                               FROM order_batches ob_total
                               JOIN order_batch_items obi_total ON obi_total.order_batch_id = ob_total.id
                               LEFT JOIN menu_items mi_total ON mi_total.id = obi_total.menu_item_id
                               LEFT JOIN order_batch_item_options obiop_total
                                 ON obiop_total.order_batch_item_id = obi_total.id
                               LEFT JOIN (
                                   SELECT order_batch_item_id,
                                          SUM(discount_minor) AS discount_minor,
                                          MAX(original_price_minor) AS original_price_minor
                                   FROM order_batch_item_promotion_adjustments
                                   GROUP BY order_batch_item_id
                               ) promo ON promo.order_batch_item_id = obi_total.id
                               WHERE ob_total.order_id = o.id
                                 AND ob_total.status <> 'REJECTED'
                                 AND ob_total.status <> 'CLOSED'
                                 AND ob_total.rejected_reason_code IS NULL
                                 AND ob_total.rejected_reason_text IS NULL
                                 AND obi_total.is_excluded = FALSE
                                 AND COALESCE(obi_total.item_status, 'ACTIVE') = 'ACTIVE'
                           ) AS payable_minor,
                           (
                               SELECT MIN(COALESCE(promo.currency, obi_total.currency_snapshot, mi_total.currency))
                               FROM order_batches ob_total
                               JOIN order_batch_items obi_total ON obi_total.order_batch_id = ob_total.id
                               LEFT JOIN menu_items mi_total ON mi_total.id = obi_total.menu_item_id
                               LEFT JOIN (
                                   SELECT order_batch_item_id, MAX(currency) AS currency
                                   FROM order_batch_item_promotion_adjustments
                                   GROUP BY order_batch_item_id
                               ) promo ON promo.order_batch_item_id = obi_total.id
                               WHERE ob_total.order_id = o.id
                                 AND ob_total.status <> 'REJECTED'
                                 AND ob_total.status <> 'CLOSED'
                                 AND ob_total.rejected_reason_code IS NULL
                                 AND ob_total.rejected_reason_text IS NULL
                                 AND obi_total.is_excluded = FALSE
                                 AND COALESCE(obi_total.item_status, 'ACTIVE') = 'ACTIVE'
                           ) AS currency,
                           (SELECT SUM(sc.total_minor) FROM order_service_charges sc
                            WHERE sc.order_id = o.id AND sc.venue_id = o.venue_id) AS service_total_minor,
                           COALESCE(
                               (SELECT COALESCE(
                                   (SELECT MAX(adj.currency) FROM order_batch_item_promotion_adjustments adj
                                    WHERE adj.order_batch_item_id = line.id),
                                   line.currency_snapshot, menu.currency
                               )
                                FROM order_batches batch
                                JOIN order_batch_items line ON line.order_batch_id = batch.id
                                LEFT JOIN menu_items menu ON menu.id = line.menu_item_id
                                WHERE batch.order_id = o.id
                                ORDER BY batch.created_at, batch.id, line.id
                                LIMIT 1),
                               (SELECT sc.currency FROM order_service_charges sc
                                WHERE sc.order_id = o.id AND sc.venue_id = o.venue_id
                                ORDER BY sc.created_at, sc.id LIMIT 1)
                           ) AS bill_currency
                    FROM orders o
                    LEFT JOIN venue_tables vt ON vt.id = o.table_id AND vt.venue_id = o.venue_id
                    JOIN order_batches ob
                      ON ob.id = (
                          SELECT ob2.id
                          FROM order_batches ob2
                          WHERE ob2.order_id = o.id
                            AND ob2.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'DELIVERING', 'DELIVERED')
                    """.trimIndent(),
                )
                if (status != null) {
                    append("\n")
                    append("                            AND ob2.status = ?")
                }
                append("\n")
                append(
                    """
                          ORDER BY ob2.created_at DESC, ob2.id DESC
                          LIMIT 1
                      )
                    LEFT JOIN users u
                      ON u.telegram_user_id = COALESCE(
                          ob.author_user_id,
                          (
                              SELECT gbi.user_id
                              FROM guest_batch_idempotency gbi
                              WHERE gbi.batch_id = ob.id
                              ORDER BY gbi.id DESC
                              LIMIT 1
                          )
                      )
                    WHERE o.venue_id = ?
                      AND o.status = 'ACTIVE'
                    """.trimIndent(),
                )
                if (cursor != null) {
                    append("\n")
                    append(
                        """
                        AND (
                            ob.created_at < ?
                            OR (ob.created_at = ? AND ob.id < ?)
                        )
                        """.trimIndent(),
                    )
                }
                append("\n")
                append(
                    """
                    ORDER BY ob.created_at DESC, ob.id DESC
                    LIMIT ?
                    """.trimIndent(),
                )
            }
        connection.prepareStatement(sql).use { statement ->
            var index = 1
            if (status != null) {
                statement.setString(index++, status.dbValue)
            }
            statement.setLong(index++, venueId)
            if (cursor != null) {
                val ts = Timestamp.from(cursor.createdAt)
                statement.setTimestamp(index++, ts)
                statement.setTimestamp(index++, ts)
                statement.setLong(index++, cursor.batchId)
            }
            statement.setInt(index, limit + 1)
            statement.executeQuery().use { rs ->
                while (rs.next()) {
                    val statusRaw = rs.getString("status")
                    val mappedStatus =
                        OrderBatchStatus.fromDb(statusRaw)?.toWorkflow()
                            ?: OrderWorkflowStatus.NEW
                    items.add(
                        OrderQueueItem(
                            orderId = rs.getLong("order_id"),
                            batchId = rs.getLong("batch_id"),
                            tableNumber = rs.getObject("table_number", Int::class.javaObjectType),
                            createdAt = rs.getTimestamp("created_at").toInstant(),
                            comment = rs.getString("guest_comment"),
                            itemsCount = rs.getInt("items_count"),
                            status = mappedStatus,
                            activeBatchesCount = rs.getInt("active_batches_count"),
                            displayNumber =
                                rs.getInt("display_number").let {
                                        value ->
                                    if (rs.wasNull()) null else value
                                },
                            displayDate = rs.getDate("display_date")?.toLocalDate(),
                            guestDisplayName = rs.getString("guest_display_name"),
                            promoDiscountMinor = rs.getLong("promo_discount_minor"),
                            payableMinor =
                                rs.getLong("payable_minor").let {
                                        value ->
                                    if (rs.wasNull()) null else value
                                },
                            currency = rs.getString("currency"),
                            serviceTotalMinor = rs.getLong("service_total_minor"),
                            billCurrency = rs.getString("bill_currency"),
                        ),
                    )
                }
            }
        }
        return items
    }

    private fun loadQueueItems(
        connection: Connection,
        venueId: Long,
        status: OrderBatchStatus,
        limit: Int,
        cursor: OrderQueueCursor?,
        itemsCountFromBatchItems: Boolean,
    ): MutableList<OrderQueueItem> {
        val items = mutableListOf<OrderQueueItem>()
        val itemsCountExpr =
            if (itemsCountFromBatchItems) {
                """
                (
                    SELECT COUNT(*)
                    FROM order_batch_items obi
                    WHERE obi.order_batch_id = ob.id
                      AND COALESCE(obi.item_status, 'ACTIVE') = 'ACTIVE'
                )
                """.trimIndent()
            } else {
                "0"
            }
        val sql =
            buildString {
                append(
                    """
                    SELECT ob.id AS batch_id,
                           ob.created_at AS created_at,
                           ob.guest_comment AS guest_comment,
                           ob.status AS status,
                           o.id AS order_id,
                           o.display_number AS display_number,
                           o.display_date AS display_date,
                           vt.table_number AS table_number,
                           u.guest_display_name AS guest_display_name,
                           $itemsCountExpr AS items_count
                    FROM order_batches ob
                    JOIN orders o ON o.id = ob.order_id
                    LEFT JOIN venue_tables vt ON vt.id = o.table_id AND vt.venue_id = o.venue_id
                    LEFT JOIN users u
                      ON u.telegram_user_id = COALESCE(
                          ob.author_user_id,
                          (
                              SELECT gbi.user_id
                              FROM guest_batch_idempotency gbi
                              WHERE gbi.batch_id = ob.id
                              ORDER BY gbi.id DESC
                              LIMIT 1
                          )
                      )
                    WHERE o.venue_id = ?
                      AND o.status = 'ACTIVE'
                      AND ob.status = ?
                    """.trimIndent(),
                )
                if (cursor != null) {
                    append("\n")
                    append(
                        """
                        AND (
                            ob.created_at < ?
                            OR (ob.created_at = ? AND ob.id < ?)
                        )
                        """.trimIndent(),
                    )
                }
                append("\n")
                append(
                    """
                    ORDER BY ob.created_at DESC, ob.id DESC
                    LIMIT ?
                    """.trimIndent(),
                )
            }
        connection.prepareStatement(sql).use { statement ->
            var index = 1
            statement.setLong(index++, venueId)
            statement.setString(index++, status.dbValue)
            if (cursor != null) {
                val ts = Timestamp.from(cursor.createdAt)
                statement.setTimestamp(index++, ts)
                statement.setTimestamp(index++, ts)
                statement.setLong(index++, cursor.batchId)
            }
            statement.setInt(index, limit + 1)
            statement.executeQuery().use { rs ->
                while (rs.next()) {
                    val statusRaw = rs.getString("status")
                    val mappedStatus =
                        OrderBatchStatus.fromDb(statusRaw)?.toWorkflow()
                            ?: OrderWorkflowStatus.NEW
                    items.add(
                        OrderQueueItem(
                            orderId = rs.getLong("order_id"),
                            batchId = rs.getLong("batch_id"),
                            tableNumber = rs.getObject("table_number", Int::class.javaObjectType),
                            createdAt = rs.getTimestamp("created_at").toInstant(),
                            comment = rs.getString("guest_comment"),
                            itemsCount = rs.getInt("items_count"),
                            status = mappedStatus,
                            displayNumber =
                                rs.getInt("display_number").let {
                                        value ->
                                    if (rs.wasNull()) null else value
                                },
                            displayDate = rs.getDate("display_date")?.toLocalDate(),
                            guestDisplayName = rs.getString("guest_display_name"),
                        ),
                    )
                }
            }
        }
        return items
    }

    suspend fun loadOrderDetailForBatch(
        venueId: Long,
        batchId: Long,
    ): OrderDetail? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        val order =
            withContext(Dispatchers.IO) {
                ds.connection.use { c ->
                    c.lq(
                        "SELECT b.order_id FROM order_batches b JOIN " +
                            "orders o ON o.id = b.order_id WHERE b.id = ? " +
                            "AND o.venue_id = ?",
                        batchId, venueId,
                    ) { it.getLong(1) }.singleOrNull()
                }
            } ?: return null
        return loadOrderDetail(venueId, order)
    }

    suspend fun loadOrderDetail(
        venueId: Long,
        orderId: Long,
        checkoutSnapshot: Boolean = false,
        useMenuFallback: Boolean = !checkoutSnapshot,
        includeServiceState: Boolean = false,
    ): OrderDetail? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use {
                        connection ->
                    val detail = loadOrderDetail(connection, venueId, orderId, checkoutSnapshot, useMenuFallback)
                    if (detail != null && includeServiceState) {
                        detail.copy(
                            timezone = seatingZone(connection, venueId).id,
                            hasUnsettledSplitBill = connection.hasUnsettledSplitBill(orderId),
                        )
                    } else {
                        detail
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    fun loadOrderDetail(
        connection: Connection,
        venueId: Long,
        orderId: Long,
        checkoutSnapshot: Boolean = false,
        useMenuFallback: Boolean = !checkoutSnapshot,
    ): OrderDetail? {
        val orderHeader =
            connection.prepareStatement(
                """
                SELECT o.id,
                       o.status,
                       o.display_number,
                       o.display_date,
                       o.created_at,
                       o.updated_at,
                       o.venue_id,
                       o.accounting_shift_id,
                       ash.status AS accounting_shift_status,
                       vt.id AS table_id,
                       vt.table_number
                FROM orders o
                LEFT JOIN venue_tables vt ON vt.id = o.table_id AND vt.venue_id = o.venue_id
                LEFT JOIN venue_accounting_shifts ash ON ash.id=o.accounting_shift_id AND ash.venue_id=o.venue_id
                WHERE o.id = ? AND o.venue_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.setLong(2, venueId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        OrderHeader(
                            status = rs.getString("status"),
                            displayNumber =
                                rs.getInt("display_number").let {
                                        value ->
                                    if (rs.wasNull()) null else value
                                },
                            displayDate = rs.getDate("display_date")?.toLocalDate(),
                            createdAt = rs.getTimestamp("created_at").toInstant(),
                            updatedAt = rs.getTimestamp("updated_at").toInstant(),
                            tableId = rs.getObject("table_id", Long::class.javaObjectType),
                            accountingShiftId = rs.getObject("accounting_shift_id", Long::class.javaObjectType),
                            accountingShiftClosed = rs.getString("accounting_shift_status") == "CLOSED",
                            tableNumber = rs.getObject("table_number", Int::class.javaObjectType),
                        )
                    } else {
                        null
                    }
                }
            } ?: return null

        val batches =
            connection.prepareStatement(
                """
                SELECT ob.id,
                       ob.tab_id,
                       t.type AS tab_type,
                       t.owner_user_id AS tab_owner_user_id,
                       t.split_bill_label,
                       (SELECT COUNT(*) FROM tab sibling
                        WHERE sibling.venue_id=t.venue_id AND sibling.table_session_id=t.table_session_id
                          AND sibling.type=t.type AND sibling.id<=t.id
                          AND (sibling.type<>'PERSONAL' OR sibling.owner_user_id IS NOT NULL)) AS tab_ordinal,
                       ob.status,
                       ob.source,
                       ob.guest_comment,
                       ob.created_at,
                       ob.updated_at,
                       ob.rejected_reason_code,
                       ob.rejected_reason_text,
                       COALESCE(
                           ob.author_user_id,
                           (
                               SELECT gbi.user_id
                               FROM guest_batch_idempotency gbi
                               WHERE gbi.batch_id = ob.id
                               ORDER BY gbi.id DESC
                               LIMIT 1
                           )
                       ) AS guest_user_id,
                       u.guest_display_name AS guest_display_name
                FROM order_batches ob
                LEFT JOIN tab t ON t.id = ob.tab_id AND t.venue_id = ?
                LEFT JOIN users u
                  ON u.telegram_user_id = COALESCE(
                      ob.author_user_id,
                      (
                          SELECT gbi.user_id
                          FROM guest_batch_idempotency gbi
                          WHERE gbi.batch_id = ob.id
                          ORDER BY gbi.id DESC
                          LIMIT 1
                      )
                  )
                WHERE order_id = ?
                ORDER BY ob.created_at, ob.id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setLong(2, orderId)
                statement.executeQuery().use { rs ->
                    val result = mutableListOf<OrderBatchDetail>()
                    while (rs.next()) {
                        val batchStatus =
                            OrderBatchStatus.fromDb(rs.getString("status"))
                                ?.toWorkflow() ?: OrderWorkflowStatus.NEW
                        result.add(
                            OrderBatchDetail(
                                batchId = rs.getLong("id"),
                                tabId =
                                    rs.getLong("tab_id").let {
                                            value ->
                                        if (rs.wasNull()) null else value
                                    },
                                tabType = rs.getString("tab_type"),
                                tabDisplayLabel =
                                    rs.getString("split_bill_label") ?: when (rs.getString("tab_type")) {
                                        "ANONYMOUS" -> "Гость ${rs.getLong("tab_ordinal")}"
                                        "PERSONAL" -> "Личный счёт ${rs.getLong("tab_ordinal")}"
                                        "SHARED" -> "Общий счёт ${rs.getLong("tab_ordinal")}"
                                        else -> null
                                    },
                                tabOwnerUserId =
                                    rs.getLong("tab_owner_user_id").let {
                                            value ->
                                        if (rs.wasNull()) null else value
                                    },
                                status = batchStatus,
                                source = rs.getString("source"),
                                comment = rs.getString("guest_comment"),
                                createdAt = rs.getTimestamp("created_at").toInstant(),
                                updatedAt = rs.getTimestamp("updated_at").toInstant(),
                                rejectedReasonCode = rs.getString("rejected_reason_code"),
                                rejectedReasonText = rs.getString("rejected_reason_text"),
                                authorUserId =
                                    rs.getLong("guest_user_id").let {
                                            value ->
                                        if (rs.wasNull()) null else value
                                    },
                                guestDisplayName = rs.getString("guest_display_name"),
                                items = emptyList(),
                            ),
                        )
                    }
                    result
                }
            }

        val batchIds = batches.map { it.batchId }
        val itemsByBatch = loadBatchItems(connection, batchIds, useMenuFallback)
        val promotionDiscountsByBatch = loadPromotionDiscountsByBatch(connection, batchIds, checkoutSnapshot)
        val serviceCharges = loadServiceCharges(connection, orderId)
        val pendingShiftExtension =
            loadPendingShiftExtensionsByOrderIds(connection, venueId, listOf(orderId))[orderId]
        val mappedBatches =
            batches.map { batch ->
                batch.copy(
                    items = itemsByBatch[batch.batchId].orEmpty(),
                    promotionDiscounts = promotionDiscountsByBatch[batch.batchId].orEmpty(),
                )
            }

        val workflowStatus = resolveOrderWorkflowStatus(orderHeader.status, mappedBatches)

        return OrderDetail(
            orderId = orderId,
            displayNumber = orderHeader.displayNumber,
            displayDate = orderHeader.displayDate,
            venueId = venueId,
            tableId = orderHeader.tableId,
            accountingShiftId = orderHeader.accountingShiftId,
            accountingShiftClosed = orderHeader.accountingShiftClosed,
            tableNumber = orderHeader.tableNumber,
            status = workflowStatus,
            createdAt = orderHeader.createdAt,
            updatedAt = orderHeader.updatedAt,
            batches = mappedBatches,
            promotionDiscounts = mappedBatches.flatMap { it.promotionDiscounts }.mergePromotionDiscounts(),
            serviceCharges = serviceCharges,
            pendingShiftExtension = pendingShiftExtension,
            loyaltyRewards = connection.loyaltyOrderRewards(venueId, orderId),
            loyaltyExpenses = connection.loyaltyOrderExpenses(venueId, orderId),
            loyaltyUnits = connection.loyaltyOrderUnits(venueId, orderId),
            loyaltyHistory = connection.loyaltyOrderHistory(venueId, orderId),
        )
    }

    suspend fun correctLoyaltyDelivery(
        venueId: Long,
        orderId: Long,
        redemptionId: Long,
        actor: OrderActionActor,
        requestId: String,
        reason: String,
        confirm: Boolean = false,
    ) {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        withContext(Dispatchers.IO) {
            ds.connection.use { c ->
                c.autoCommit = false
                try {
                    val loyalty = loyaltyRepository ?: LoyaltyRepository(ds)
                    loyalty.authorizeOperator(c, venueId, actor.userId, actor.role.name)
                    if (selectOrderForUpdate(c, orderId, venueId) == null) throw ForbiddenException()
                    if (confirm) {
                        loyalty.confirmRewardDelivery(c, venueId, orderId, redemptionId, actor.userId, requestId)
                    } else {
                        loyalty.correctRewardDelivery(
                            c,
                            venueId,
                            orderId,
                            redemptionId,
                            actor.userId,
                            requestId,
                            reason.trim(),
                        )
                    }
                    c.commit()
                } catch (e: SQLException) {
                    c.rollback()
                    throw DatabaseUnavailableException()
                } catch (e: Throwable) {
                    c.rollback()
                    throw e
                }
            }
        }
    }

    suspend fun cancelLoyaltyCompensation(
        venueId: Long,
        orderId: Long,
        redemptionId: Long,
        actor: OrderActionActor,
        requestId: String,
        reason: String,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            ds.connection.use { c ->
                c.autoCommit = false
                try {
                    val loyalty = loyaltyRepository ?: LoyaltyRepository(ds)
                    loyalty.authorizeOperator(c, venueId, actor.userId, actor.role.name)
                    if (actor.role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) throw ForbiddenException()
                    if (selectOrderForUpdate(c, orderId, venueId) == null) throw ForbiddenException()
                    val replayed =
                        loyalty.cancelCompensatedReward(
                            c,
                            venueId,
                            orderId,
                            redemptionId,
                            actor.userId,
                            requestId,
                            reason.trim(),
                        )
                    c.commit()
                    replayed
                } catch (e: SQLException) {
                    c.rollback()
                    throw DatabaseUnavailableException()
                } catch (e: Throwable) {
                    c.rollback()
                    throw e
                }
            }
        }
    }

    suspend fun correctLoyaltyUnit(
        venueId: Long,
        orderId: Long,
        unitId: Long,
        actor: OrderActionActor,
        requestId: String,
        reason: String,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            ds.connection.use { c ->
                c.autoCommit = false
                try {
                    val loyalty = loyaltyRepository ?: LoyaltyRepository(ds)
                    loyalty.authorizeOperator(c, venueId, actor.userId, actor.role.name)
                    if (actor.role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) throw ForbiddenException()
                    if (selectOrderForUpdate(c, orderId, venueId) == null) throw ForbiddenException()
                    val replayed =
                        loyalty.correctPaidUnit(
                            c,
                            venueId,
                            orderId,
                            unitId,
                            actor.userId,
                            requestId,
                            reason.trim(),
                        )
                    c.commit()
                    replayed
                } catch (e: SQLException) {
                    c.rollback()
                    throw DatabaseUnavailableException()
                } catch (e: Throwable) {
                    c.rollback()
                    throw e
                }
            }
        }
    }

    suspend fun loadAudit(
        venueId: Long,
        orderId: Long,
    ): List<OrderAuditEntry> {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    val exists =
                        connection.prepareStatement(
                            "SELECT 1 FROM orders WHERE id = ? AND venue_id = ?",
                        ).use { statement ->
                            statement.setLong(1, orderId)
                            statement.setLong(2, venueId)
                            statement.executeQuery().use { rs -> rs.next() }
                        }
                    if (!exists) {
                        return@use emptyList()
                    }
                    connection.prepareStatement(
                        """
                        SELECT order_id, actor_user_id, actor_role, action, from_status, to_status,
                               reason_code, reason_text, created_at
                        FROM order_audit_log
                        WHERE order_id = ?
                        ORDER BY created_at DESC, id DESC
                        """.trimIndent(),
                    ).use { statement ->
                        statement.setLong(1, orderId)
                        statement.executeQuery().use { rs ->
                            val result = mutableListOf<OrderAuditEntry>()
                            while (rs.next()) {
                                val fromStatus =
                                    OrderWorkflowStatus.fromApi(rs.getString("from_status"))
                                        ?: OrderWorkflowStatus.NEW
                                val toStatus =
                                    OrderWorkflowStatus.fromApi(rs.getString("to_status"))
                                        ?: OrderWorkflowStatus.NEW
                                result.add(
                                    OrderAuditEntry(
                                        orderId = rs.getLong("order_id"),
                                        actorUserId = rs.getLong("actor_user_id"),
                                        actorRole = rs.getString("actor_role"),
                                        action = rs.getString("action"),
                                        fromStatus = fromStatus,
                                        toStatus = toStatus,
                                        reasonCode = rs.getString("reason_code"),
                                        reasonText = rs.getString("reason_text"),
                                        createdAt = rs.getTimestamp("created_at").toInstant(),
                                    ),
                                )
                            }
                            result
                        }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun updateOrderStatus(
        venueId: Long,
        orderId: Long,
        nextStatus: OrderWorkflowStatus,
        actor: OrderActionActor,
        expectedBatchIds: Set<Long>? = null,
        expectedSessionId: Long? = null,
    ): OrderStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        transitionCheckpoint("BEFORE_LOCK", connection)
                        lockTransitionVenue(connection, venueId)
                        transitionCheckpoint("LOCKED", connection)
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        // Hall and accounting writers take venue before context/order locks. Closing an
                        // order also inserts visits (session FKs), so it must enter that hierarchy first.
                        val venueLock =
                            if (connection.metaData.databaseProductName == "PostgreSQL") {
                                "FOR NO KEY UPDATE"
                            } else {
                                "FOR UPDATE"
                            }
                        val venueExists =
                            connection.prepareStatement("SELECT id FROM venues WHERE id = ? $venueLock").use {
                                    statement ->
                                statement.setLong(1, venueId)
                                statement.executeQuery().use { it.next() }
                            }
                        if (!venueExists) {
                            connection.rollback()
                            return@use null
                        }
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (nextStatus == OrderWorkflowStatus.CLOSED && expectedSessionId != null) {
                            AccountingRepository(ds).requireServiceSettled(
                                connection,
                                venueId,
                                expectedSessionId,
                                orderId,
                            )
                        }
                        val transitionAllowed =
                            if (nextStatus == OrderWorkflowStatus.CLOSED) {
                                if (expectedBatchIds != null || connection.usesSplitBillMode(orderId)) {
                                    orderRow.status == "ACTIVE" &&
                                        orderRow.batches.isNotEmpty() &&
                                        (
                                            expectedBatchIds == null ||
                                                orderRow.batches.map { it.batchId }.toSet() == expectedBatchIds
                                        ) &&
                                        orderRow.batches.all {
                                            it.status == OrderWorkflowStatus.DELIVERED ||
                                                it.status == OrderWorkflowStatus.CLOSED
                                        } &&
                                        !connection.hasUnsettledSplitBill(orderId)
                                } else {
                                    canCloseOrder(orderRow)
                                }
                            } else {
                                allowedNextStatuses(current).contains(nextStatus)
                            }
                        if (!transitionAllowed) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
                        var changedBatchId: Long? = null
                        var previousBatchStatus: OrderBatchStatus? = null
                        if (nextStatus == OrderWorkflowStatus.CLOSED) {
                            updateOrderStatusOnly(connection, orderId, now)
                            visitRepository?.recordOrderClosedVisits(connection, orderId, now.toInstant())
                        } else {
                            val batchStatus =
                                OrderBatchStatus.fromWorkflow(nextStatus)
                                    ?: throw IllegalStateException("Missing batch status for $nextStatus")
                            val latestBatchId =
                                currentWorkflowBatchId(orderRow.batches)
                                    ?: run {
                                        runCatching { connection.rollback() }
                                        return@use OrderStatusUpdateResult(
                                            orderId = orderId,
                                            status = current,
                                            updatedAt = orderRow.updatedAt,
                                            applied = false,
                                        )
                                    }
                            previousBatchStatus = readBatchStatus(connection, latestBatchId)
                            val updated = updateLatestBatchStatus(connection, latestBatchId, batchStatus.dbValue, now)
                            if (updated != 1) {
                                runCatching { connection.rollback() }
                                return@use OrderStatusUpdateResult(
                                    orderId = orderId,
                                    status = current,
                                    updatedAt = orderRow.updatedAt,
                                    applied = false,
                                )
                            }
                            changedBatchId = latestBatchId
                            updateOrderTimestamp(connection, orderId, now)
                        }
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "STATUS_CHANGE",
                            fromStatus = current,
                            toStatus = nextStatus,
                            reasonCode = null,
                            reasonText = null,
                        )
                        if (changedBatchId != null) {
                            recordOrderBatchTransition(
                                connection,
                                analyticsEventRepository,
                                venueId,
                                orderId,
                                changedBatchId,
                                checkNotNull(previousBatchStatus),
                                checkNotNull(OrderBatchStatus.fromWorkflow(nextStatus)),
                                now,
                                actor,
                                current,
                                nextStatus,
                            )
                        }
                        if (nextStatus == OrderWorkflowStatus.DELIVERED && changedBatchId != null) {
                            loyaltyRepository?.confirmBatchDelivery(
                                connection,
                                venueId,
                                orderId,
                                listOf(changedBatchId),
                                actor.userId,
                            )
                        }
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        transitionCheckpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        OrderStatusUpdateResult(
                            orderId = orderId,
                            status = nextStatus,
                            updatedAt = now.toInstant(),
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    // Only the new submission reaches this point, with the venue, membership and order locked.
    internal fun acceptSubmittedStaffBatch(
        connection: Connection,
        venueId: Long,
        orderId: Long,
        batchId: Long,
        actor: OrderActionActor,
    ) {
        check(!connection.autoCommit)
        if (VenuePermission.ORDER_STATUS_UPDATE !in VenuePermissions.forRole(actor.role)) return
        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
        val updated =
            connection.write(
                """
                UPDATE order_batches SET status='ACCEPTED', updated_at=?
                WHERE id=? AND order_id=? AND source='STAFF' AND status='NEW'
                  AND EXISTS (SELECT 1 FROM staff_order_submissions s JOIN orders o ON o.operational_visit_id=s.visit_id
                              WHERE s.batch_id=order_batches.id AND s.actor_user_id=? AND o.id=order_batches.order_id
                                AND o.venue_id=? AND o.status='ACTIVE')
                """.trimIndent(),
                now,
                batchId,
                orderId,
                actor.userId,
                venueId,
            )
        check(updated == 1)
        recordBatchChange(
            connection, venueId, orderId, batchId, OrderBatchStatus.NEW, OrderBatchStatus.ACCEPTED, now, actor, null,
        )
    }

    private fun recordBatchChange(
        connection: Connection,
        venueId: Long,
        orderId: Long,
        batchId: Long,
        from: OrderBatchStatus,
        to: OrderBatchStatus,
        now: OffsetDateTime,
        actor: OrderActionActor,
        rejection: OrderRejectRequest?,
    ) {
        updateOrderTimestamp(connection, orderId, now)
        insertAudit(
            connection = connection,
            orderId = orderId,
            actor = actor,
            action = if (rejection == null) "BATCH_STATUS_CHANGE" else "REJECT_BATCH",
            fromStatus = from.toWorkflow(),
            toStatus = to.toWorkflow(),
            reasonCode = rejection?.reasonCode,
            reasonText = rejection?.reasonText,
        )
        recordOrderBatchTransition(
            connection, analyticsEventRepository, venueId, orderId, batchId, from, to,
            now, actor, from.toWorkflow(), to.toWorkflow(),
        )
        if (to == OrderBatchStatus.DELIVERED) {
            loyaltyRepository?.confirmBatchDelivery(connection, venueId, orderId, listOf(batchId), actor.userId)
        }
        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
    }

    suspend fun updateBatchStatus(
        venueId: Long,
        batchId: Long,
        expectedCurrentStatus: OrderBatchStatus,
        nextStatus: OrderBatchStatus,
        actor: OrderActionActor,
        expectedOrderId: Long? = null,
        expectedTabId: Long? = null,
        requireSingleBatch: Boolean = false,
        rejection: OrderRejectRequest? = null,
    ): BatchStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        transitionCheckpoint("BEFORE_LOCK", connection)
                        lockTransitionVenue(connection, venueId)
                        transitionCheckpoint("LOCKED", connection)
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val batchRow =
                            selectBatchForUpdate(connection, venueId, batchId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        if (expectedOrderId != null && batchRow.orderId != expectedOrderId) {
                            connection.rollback()
                            return@use null
                        }
                        val currentWorkflow = batchRow.status.toWorkflow()
                        if (
                            !batchRow.orderStatus.equals("ACTIVE", ignoreCase = true) ||
                            (expectedOrderId != null && batchRow.tabId != expectedTabId) ||
                            (requireSingleBatch && loadBatchesForWorkflow(connection, batchRow.orderId).size != 1) ||
                            batchRow.status != expectedCurrentStatus || batchRow.status == nextStatus
                        ) {
                            runCatching { connection.rollback() }
                            return@use BatchStatusUpdateResult(
                                orderId = batchRow.orderId,
                                batchId = batchId,
                                status = currentWorkflow,
                                updatedAt = batchRow.updatedAt,
                                applied = false,
                            )
                        }
                        connection.requireWritableBillBatch(batchId)
                        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
                        val updated =
                            if (rejection != null) {
                                check(nextStatus == OrderBatchStatus.REJECTED)
                                check(batchRow.status == OrderBatchStatus.NEW)
                                if (actor.role == VenueRole.STAFF) throw ForbiddenException()
                                updateLatestBatchRejected(
                                    connection,
                                    batchId,
                                    rejection.reasonCode,
                                    rejection.reasonText,
                                    now,
                                )
                            } else {
                                connection.prepareStatement(
                                    """
                                    UPDATE order_batches
                                    SET status = ?, updated_at = ?
                                    WHERE id = ? AND status = ? AND order_id = ?
                                    """.trimIndent(),
                                ).use { statement ->
                                    statement.setString(1, nextStatus.dbValue)
                                    statement.setObject(2, now)
                                    statement.setLong(3, batchId)
                                    statement.setString(4, expectedCurrentStatus.dbValue)
                                    statement.setLong(5, batchRow.orderId)
                                    statement.executeUpdate()
                                }
                            }
                        if (updated != 1) {
                            runCatching { connection.rollback() }
                            return@use BatchStatusUpdateResult(
                                orderId = batchRow.orderId,
                                batchId = batchId,
                                status = currentWorkflow,
                                updatedAt = batchRow.updatedAt,
                                applied = false,
                            )
                        }
                        recordBatchChange(
                            connection,
                            venueId,
                            batchRow.orderId,
                            batchId,
                            batchRow.status,
                            nextStatus,
                            now,
                            actor,
                            rejection,
                        )
                        transitionCheckpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, batchRow.tableId, batchRow.orderId)
                        BatchStatusUpdateResult(
                            orderId = batchRow.orderId,
                            batchId = batchId,
                            status = nextStatus.toWorkflow(),
                            updatedAt = now.toInstant(),
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun acceptAllNewBatches(
        venueId: Long,
        orderId: Long,
        actor: OrderActionActor,
    ): OrderStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        transitionCheckpoint("BEFORE_LOCK", connection)
                        lockTransitionVenue(connection, venueId)
                        transitionCheckpoint("LOCKED", connection)
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        val newBatchIds =
                            orderRow.batches
                                .filter { it.status == OrderWorkflowStatus.NEW }
                                .map { it.batchId }
                        if (newBatchIds.isEmpty()) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
                        val updated =
                            updateNewBatchesStatus(
                                connection = connection,
                                batchIds = newBatchIds,
                                status = OrderBatchStatus.ACCEPTED.dbValue,
                                now = now,
                            )
                        if (updated != newBatchIds.size) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        val resultingStatus =
                            resolveOrderWorkflowStatus(orderRow.status, loadBatchesForWorkflow(connection, orderId))
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "ACCEPT_ALL_NEW_BATCHES",
                            fromStatus = current,
                            toStatus = resultingStatus,
                            reasonCode = null,
                            reasonText = null,
                        )
                        newBatchIds.forEach { batchId ->
                            recordOrderBatchTransition(
                                connection,
                                analyticsEventRepository,
                                venueId,
                                orderId,
                                batchId,
                                OrderBatchStatus.NEW,
                                OrderBatchStatus.ACCEPTED,
                                now,
                                actor,
                                OrderWorkflowStatus.NEW,
                                OrderWorkflowStatus.ACCEPTED,
                            )
                        }
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        transitionCheckpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        OrderStatusUpdateResult(
                            orderId = orderId,
                            status = resultingStatus,
                            updatedAt = now.toInstant(),
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun deliverAllAcceptedBatches(
        venueId: Long,
        orderId: Long,
        actor: OrderActionActor,
    ): OrderStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        transitionCheckpoint("BEFORE_LOCK", connection)
                        lockTransitionVenue(connection, venueId)
                        transitionCheckpoint("LOCKED", connection)
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        val acceptedBatchIds =
                            orderRow.batches
                                .filter { it.status == OrderWorkflowStatus.ACCEPTED }
                                .map { it.batchId }
                        if (acceptedBatchIds.isEmpty()) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
                        val updated =
                            updateAcceptedBatchesStatus(
                                connection = connection,
                                batchIds = acceptedBatchIds,
                                status = OrderBatchStatus.DELIVERED.dbValue,
                                now = now,
                            )
                        if (updated != acceptedBatchIds.size) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        val resultingStatus =
                            resolveOrderWorkflowStatus(orderRow.status, loadBatchesForWorkflow(connection, orderId))
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "DELIVER_ALL_ACCEPTED_BATCHES",
                            fromStatus = current,
                            toStatus = resultingStatus,
                            reasonCode = null,
                            reasonText = null,
                        )
                        acceptedBatchIds.forEach { batchId ->
                            recordOrderBatchTransition(
                                connection,
                                analyticsEventRepository,
                                venueId,
                                orderId,
                                batchId,
                                OrderBatchStatus.ACCEPTED,
                                OrderBatchStatus.DELIVERED,
                                now,
                                actor,
                                OrderWorkflowStatus.ACCEPTED,
                                OrderWorkflowStatus.DELIVERED,
                            )
                        }
                        loyaltyRepository?.confirmBatchDelivery(
                            connection,
                            venueId,
                            orderId,
                            acceptedBatchIds,
                            actor.userId,
                        )
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        transitionCheckpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        OrderStatusUpdateResult(
                            orderId = orderId,
                            status = resultingStatus,
                            updatedAt = now.toInstant(),
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun rejectOrder(
        venueId: Long,
        orderId: Long,
        reasonCode: String,
        reasonText: String?,
        actor: OrderActionActor,
    ): OrderStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        transitionCheckpoint("BEFORE_LOCK", connection)
                        lockTransitionVenue(connection, venueId)
                        transitionCheckpoint("LOCKED", connection)
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        connection.requireNoFrozenBills(orderId)
                        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
                        val latestBatchId =
                            currentWorkflowBatchId(orderRow.batches) ?: orderRow.batches.firstOrNull()?.batchId
                                ?: run {
                                    runCatching { connection.rollback() }
                                    return@use OrderStatusUpdateResult(
                                        orderId = orderId,
                                        status = current,
                                        updatedAt = orderRow.updatedAt,
                                        applied = false,
                                    )
                                }
                        val previousBatchStatus = readBatchStatus(connection, latestBatchId)
                        val updated = updateLatestBatchRejected(connection, latestBatchId, reasonCode, reasonText, now)
                        if (updated != 1) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        updateOrderStatusOnly(connection, orderId, now)
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "REJECT",
                            fromStatus = current,
                            toStatus = OrderWorkflowStatus.CLOSED,
                            reasonCode = reasonCode,
                            reasonText = reasonText,
                        )
                        recordOrderBatchTransition(
                            connection,
                            analyticsEventRepository,
                            venueId,
                            orderId,
                            latestBatchId,
                            previousBatchStatus,
                            OrderBatchStatus.REJECTED,
                            now,
                            actor,
                            current,
                            OrderWorkflowStatus.CLOSED,
                        )
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        transitionCheckpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        OrderStatusUpdateResult(
                            orderId = orderId,
                            status = OrderWorkflowStatus.CLOSED,
                            updatedAt = now.toInstant(),
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun rejectLatestBatch(
        venueId: Long,
        orderId: Long,
        reasonCode: String,
        reasonText: String?,
        actor: OrderActionActor,
    ): OrderStatusUpdateResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        transitionCheckpoint("BEFORE_LOCK", connection)
                        lockTransitionVenue(connection, venueId)
                        transitionCheckpoint("LOCKED", connection)
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        val now = clock.instant().truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC)
                        val latestBatchId =
                            currentWorkflowBatchId(orderRow.batches)
                                ?: run {
                                    runCatching { connection.rollback() }
                                    return@use OrderStatusUpdateResult(
                                        orderId = orderId,
                                        status = current,
                                        updatedAt = orderRow.updatedAt,
                                        applied = false,
                                    )
                                }
                        connection.requireWritableBillBatch(latestBatchId)
                        val previousBatchStatus = readBatchStatus(connection, latestBatchId)
                        val updated = updateLatestBatchRejected(connection, latestBatchId, reasonCode, reasonText, now)
                        if (updated != 1) {
                            runCatching { connection.rollback() }
                            return@use OrderStatusUpdateResult(
                                orderId = orderId,
                                status = current,
                                updatedAt = orderRow.updatedAt,
                                applied = false,
                            )
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        val resultingStatus =
                            resolveOrderWorkflowStatus(orderRow.status, loadBatchesForWorkflow(connection, orderId))
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "REJECT_BATCH",
                            fromStatus = current,
                            toStatus = resultingStatus,
                            reasonCode = reasonCode,
                            reasonText = reasonText,
                        )
                        recordOrderBatchTransition(
                            connection,
                            analyticsEventRepository,
                            venueId,
                            orderId,
                            latestBatchId,
                            previousBatchStatus,
                            OrderBatchStatus.REJECTED,
                            now,
                            actor,
                            current,
                            resultingStatus,
                        )
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        transitionCheckpoint("BEFORE_COMMIT", connection)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        OrderStatusUpdateResult(
                            orderId = orderId,
                            status = resultingStatus,
                            updatedAt = now.toInstant(),
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun excludeBatchItemFromBill(
        venueId: Long,
        orderId: Long,
        batchItemId: Long,
        reasonText: String,
        actor: OrderActionActor,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use false
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use false
                        }
                        val item =
                            loadCancelableBatchItem(connection, venueId, orderId, batchItemId)
                                ?: run {
                                    runCatching { connection.rollback() }
                                    return@use false
                                }
                        if (
                            item.itemStatus != OrderBatchItemStatus.ACTIVE ||
                            item.batchStatus == OrderBatchStatus.REJECTED
                        ) {
                            runCatching { connection.rollback() }
                            return@use false
                        }
                        val linkedRewards =
                            loadLinkedPromotionRewardsForUpdate(
                                connection = connection,
                                venueId = venueId,
                                orderId = orderId,
                                triggerBatchItemId = batchItemId,
                            )
                        val now = OffsetDateTime.now(ZoneOffset.UTC)
                        val triggerUpdated =
                            if (item.isExcluded) {
                                0
                            } else {
                                excludeBatchItem(
                                    connection = connection,
                                    batchItemId = batchItemId,
                                    reasonText = reasonText,
                                    now = now,
                                ).also { updated ->
                                    check(updated == 1) { "Locked trigger item was not excluded" }
                                }
                            }
                        val linkedRewardUpdates =
                            linkedRewards.sumOf { reward ->
                                if (!reward.isActive) {
                                    0
                                } else {
                                    excludeBatchItem(
                                        connection = connection,
                                        batchItemId = reward.rewardBatchItemId,
                                        reasonText = LINKED_REWARD_EXCLUDED_REASON,
                                        now = now,
                                    ).also { updated ->
                                        check(updated == 1) { "Locked linked reward item was not excluded" }
                                    }
                                }
                            }
                        if (triggerUpdated + linkedRewardUpdates == 0) {
                            runCatching { connection.rollback() }
                            return@use true
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "EXCLUDE_ITEM_FROM_BILL",
                            fromStatus = current,
                            toStatus = current,
                            reasonCode = "VENUE_ITEM_EXCLUDED_FROM_BILL",
                            reasonText = reasonText,
                        )
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        true
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun restoreBatchItemToBill(
        venueId: Long,
        orderId: Long,
        batchItemId: Long,
        actor: OrderActionActor,
    ): Boolean {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use false
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use false
                        }
                        connection.requireWritableBillItem(orderId, batchItemId)
                        val returnedReward =
                            connection.prepareStatement(
                                "SELECT id FROM loyalty_redemptions WHERE order_batch_item_id = ? AND " +
                                    "origin = 'PAYMENT_POLICY' AND status = 'CANCELED'",
                            ).use {
                                it.setLong(1, batchItemId)
                                it.executeQuery().use { rows -> rows.next() }
                            }
                        if (returnedReward) {
                            throw InvalidInputException(
                                "Награда возвращена гостю. Добавьте позицию новым заказом, чтобы заново " +
                                    "проверить право на бонус.",
                            )
                        }
                        val now = OffsetDateTime.now(ZoneOffset.UTC)
                        val updated =
                            connection.prepareStatement(
                                """
                                UPDATE order_batch_items obi
                                SET is_excluded = FALSE,
                                    excluded_reason_text = NULL,
                                    excluded_at = NULL
                                WHERE obi.id = ?
                                  AND obi.is_excluded = TRUE
                                  AND COALESCE(obi.item_status, 'ACTIVE') = 'ACTIVE'
                                  AND EXISTS (
                                      SELECT 1
                                      FROM order_batches ob
                                      JOIN orders o ON o.id = ob.order_id
                                      WHERE ob.id = obi.order_batch_id
                                        AND ob.order_id = ?
                                        AND o.venue_id = ?
                                        AND o.status = 'ACTIVE'
                                        AND ob.status <> 'REJECTED'
                                  )
                                  AND (
                                      NOT EXISTS (
                                          SELECT 1
                                          FROM order_promotion_reward_items reward_link
                                          WHERE reward_link.reward_order_batch_item_id = obi.id
                                      )
                                      OR EXISTS (
                                          SELECT 1
                                          FROM order_promotion_reward_items reward_link
                                          JOIN order_promotion_applications application
                                            ON application.id = reward_link.application_id
                                          JOIN order_batch_items trigger_item
                                            ON trigger_item.id = reward_link.trigger_order_batch_item_id
                                          JOIN order_batches trigger_batch
                                            ON trigger_batch.id = trigger_item.order_batch_id
                                          WHERE reward_link.reward_order_batch_item_id = obi.id
                                            AND application.order_id = ?
                                            AND application.venue_id = ?
                                            AND trigger_batch.order_id = ?
                                            AND trigger_batch.status <> 'REJECTED'
                                            AND trigger_item.is_excluded = FALSE
                                            AND COALESCE(trigger_item.item_status, 'ACTIVE') = 'ACTIVE'
                                      )
                                  )
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setLong(1, batchItemId)
                                statement.setLong(2, orderId)
                                statement.setLong(3, venueId)
                                statement.setLong(4, orderId)
                                statement.setLong(5, venueId)
                                statement.setLong(6, orderId)
                                statement.executeUpdate()
                            }
                        if (updated != 1) {
                            runCatching { connection.rollback() }
                            return@use false
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "RESTORE_ITEM_TO_BILL",
                            fromStatus = current,
                            toStatus = current,
                            reasonCode = "VENUE_ITEM_RESTORED_TO_BILL",
                            reasonText = null,
                        )
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        true
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun cancelBatchItemAsUnavailable(
        venueId: Long,
        orderId: Long,
        batchItemId: Long,
        actor: OrderActionActor,
        reasonText: String = "Позиция закончилась",
    ): CancelBatchItemResult? {
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use null
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use null
                        }
                        val item =
                            loadCancelableBatchItem(connection, venueId, orderId, batchItemId)
                                ?: run {
                                    runCatching { connection.rollback() }
                                    return@use null
                                }
                        val triggerAlreadyCanceled = item.itemStatus == OrderBatchItemStatus.CANCELED
                        if (!triggerAlreadyCanceled && item.isExcluded) {
                            runCatching { connection.rollback() }
                            return@use null
                        }
                        if (!triggerAlreadyCanceled && item.batchStatus !in cancelableItemBatchStatuses) {
                            runCatching { connection.rollback() }
                            return@use null
                        }
                        val linkedRewards =
                            loadLinkedPromotionRewardsForUpdate(
                                connection = connection,
                                venueId = venueId,
                                orderId = orderId,
                                triggerBatchItemId = batchItemId,
                            )
                        val now = OffsetDateTime.now(ZoneOffset.UTC)
                        val triggerUpdated =
                            if (triggerAlreadyCanceled) {
                                0
                            } else {
                                cancelBatchItem(
                                    connection = connection,
                                    batchItemId = batchItemId,
                                    actorUserId = actor.userId,
                                    reasonCode = "ITEM_UNAVAILABLE",
                                    reasonText = reasonText,
                                    now = now,
                                ).also { updated ->
                                    check(updated == 1) { "Locked trigger item was not canceled" }
                                }
                            }
                        val linkedRewardUpdates =
                            linkedRewards.sumOf { reward ->
                                if (!reward.isActive) {
                                    0
                                } else {
                                    cancelBatchItem(
                                        connection = connection,
                                        batchItemId = reward.rewardBatchItemId,
                                        actorUserId = actor.userId,
                                        reasonCode = "PROMOTION_TRIGGER_CANCELED",
                                        reasonText = LINKED_REWARD_CANCELED_REASON,
                                        now = now,
                                    ).also { updated ->
                                        check(updated == 1) { "Locked linked reward item was not canceled" }
                                    }
                                }
                            }
                        if (triggerUpdated + linkedRewardUpdates == 0) {
                            runCatching { connection.rollback() }
                            return@use CancelBatchItemResult(
                                orderId = orderId,
                                batchId = item.batchId,
                                batchItemId = batchItemId,
                                itemName = item.itemName,
                                guestUserId = item.guestUserId,
                                applied = false,
                            )
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        try {
                            insertAudit(
                                connection = connection,
                                orderId = orderId,
                                actor = actor,
                                action = "CANCEL_ITEM_UNAVAILABLE",
                                fromStatus = current,
                                toStatus = current,
                                reasonCode = "ITEM_UNAVAILABLE",
                                reasonText = reasonText,
                            )
                        } catch (_: SQLException) {
                            // Audit must not roll back the guest-facing correction of an unavailable item.
                        }
                        loyaltyRepository?.reconcileOrder(connection, venueId, orderId, actor.userId)
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        CancelBatchItemResult(
                            orderId = orderId,
                            batchId = item.batchId,
                            batchItemId = batchItemId,
                            itemName = item.itemName,
                            guestUserId = item.guestUserId,
                            applied = true,
                        )
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    suspend fun setBatchItemDiscountPercent(
        venueId: Long,
        orderId: Long,
        batchItemId: Long,
        discountPercent: Int,
        actor: OrderActionActor,
    ): Boolean {
        if (actor.role == VenueRole.STAFF) {
            throw ForbiddenException()
        }
        val ds = dataSource ?: throw DatabaseUnavailableException()
        return withContext(Dispatchers.IO) {
            try {
                ds.connection.use { connection ->
                    try {
                        connection.autoCommit = false
                        loyaltyRepository?.authorizeOperator(connection, venueId, actor.userId, actor.role.name)
                        val orderRow =
                            selectOrderForUpdate(connection, orderId, venueId) ?: run {
                                runCatching { connection.rollback() }
                                return@use false
                            }
                        val current = resolveOrderWorkflowStatus(orderRow.status, orderRow.batches)
                        if (current == OrderWorkflowStatus.CLOSED) {
                            runCatching { connection.rollback() }
                            return@use false
                        }
                        connection.requireWritableBillItem(orderId, batchItemId)
                        if (
                            discountPercent > 0 &&
                            hasPromotionConflict(
                                connection = connection,
                                venueId = venueId,
                                orderId = orderId,
                                batchItemId = batchItemId,
                            )
                        ) {
                            throw InvalidInputException(
                                "На эту позицию уже действует акция. Ручную скидку применить нельзя.",
                            )
                        }
                        val now = OffsetDateTime.now(ZoneOffset.UTC)
                        val updated =
                            connection.prepareStatement(
                                """
                                UPDATE order_batch_items obi
                                SET discount_percent = ?
                                WHERE obi.id = ?
                                  AND obi.is_excluded = FALSE
                                  AND COALESCE(obi.item_status, 'ACTIVE') = 'ACTIVE'
                                  AND EXISTS (
                                      SELECT 1
                                      FROM order_batches ob
                                      JOIN orders o ON o.id = ob.order_id
                                      WHERE ob.id = obi.order_batch_id
                                        AND ob.order_id = ?
                                        AND o.venue_id = ?
                                        AND o.status = 'ACTIVE'
                                        AND ob.status <> 'REJECTED'
                                  )
                                """.trimIndent(),
                            ).use { statement ->
                                statement.setInt(1, discountPercent)
                                statement.setLong(2, batchItemId)
                                statement.setLong(3, orderId)
                                statement.setLong(4, venueId)
                                statement.executeUpdate()
                            }
                        if (updated != 1) {
                            runCatching { connection.rollback() }
                            return@use false
                        }
                        updateOrderTimestamp(connection, orderId, now)
                        insertAudit(
                            connection = connection,
                            orderId = orderId,
                            actor = actor,
                            action = "APPLY_ITEM_DISCOUNT",
                            fromStatus = current,
                            toStatus = current,
                            reasonCode = "VENUE_ITEM_DISCOUNT",
                            reasonText = "$discountPercent%",
                        )
                        connection.commit()
                        changes?.committed(venueId, orderRow.tableId, orderId)
                        true
                    } catch (e: SQLException) {
                        runCatching { connection.rollback() }
                        throw DatabaseUnavailableException()
                    } catch (e: Exception) {
                        runCatching { connection.rollback() }
                        throw e
                    } finally {
                        runCatching { connection.autoCommit = true }
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }
    }

    private fun hasPromotionConflict(
        connection: Connection,
        venueId: Long,
        orderId: Long,
        batchItemId: Long,
    ): Boolean =
        connection.prepareStatement(
            """
            SELECT 1
            FROM order_batch_items item
            JOIN order_batches batch ON batch.id = item.order_batch_id
            JOIN orders order_record ON order_record.id = batch.order_id
            WHERE item.id = ?
              AND order_record.id = ?
              AND order_record.venue_id = ?
              AND (
                  EXISTS (
                      SELECT 1
                      FROM order_batch_item_promotion_adjustments adjustment
                      WHERE adjustment.order_batch_item_id = item.id
                  )
                  OR EXISTS (
                      SELECT 1
                      FROM order_promotion_reward_items direct_reward_link
                      JOIN order_promotion_applications direct_application
                        ON direct_application.id = direct_reward_link.application_id
                      WHERE direct_reward_link.reward_order_batch_item_id = item.id
                        AND direct_application.order_id = order_record.id
                        AND direct_application.venue_id = order_record.venue_id
                  )
                  OR EXISTS (
                      SELECT 1
                      FROM order_promotion_reward_items reward_link
                      JOIN order_promotion_applications application
                        ON application.id = reward_link.application_id
                      JOIN order_batch_items linked_reward
                        ON linked_reward.id = reward_link.reward_order_batch_item_id
                      JOIN order_batches linked_reward_batch
                        ON linked_reward_batch.id = linked_reward.order_batch_id
                      WHERE reward_link.trigger_order_batch_item_id = item.id
                        AND application.order_id = order_record.id
                        AND application.venue_id = order_record.venue_id
                        AND linked_reward_batch.order_id = order_record.id
                        AND linked_reward.is_excluded = FALSE
                        AND COALESCE(linked_reward.item_status, 'ACTIVE') = 'ACTIVE'
                  )
              )
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, batchItemId)
            statement.setLong(2, orderId)
            statement.setLong(3, venueId)
            statement.executeQuery().use { rs -> rs.next() }
        }

    private fun cancelBatchItem(
        connection: Connection,
        batchItemId: Long,
        actorUserId: Long,
        reasonCode: String,
        reasonText: String,
        now: OffsetDateTime,
    ): Int {
        connection.requireWritableBillItem(null, batchItemId)
        return connection.prepareStatement(
            """
            UPDATE order_batch_items
            SET item_status = 'CANCELED',
                canceled_reason_code = ?,
                canceled_reason_text = ?,
                canceled_at = ?,
                canceled_by_user_id = (
                    SELECT telegram_user_id
                    FROM users
                    WHERE telegram_user_id = ?
                )
            WHERE id = ?
              AND COALESCE(item_status, 'ACTIVE') = 'ACTIVE'
              AND is_excluded = FALSE
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, reasonCode)
            statement.setString(2, reasonText)
            statement.setObject(3, now)
            statement.setLong(4, actorUserId)
            statement.setLong(5, batchItemId)
            statement.executeUpdate()
        }
    }

    private fun excludeBatchItem(
        connection: Connection,
        batchItemId: Long,
        reasonText: String,
        now: OffsetDateTime,
    ): Int {
        connection.requireWritableBillItem(null, batchItemId)
        return connection.prepareStatement(
            """
            UPDATE order_batch_items
            SET is_excluded = TRUE,
                excluded_reason_text = ?,
                excluded_at = ?
            WHERE id = ?
              AND is_excluded = FALSE
              AND COALESCE(item_status, 'ACTIVE') = 'ACTIVE'
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, reasonText)
            statement.setObject(2, now)
            statement.setLong(3, batchItemId)
            statement.executeUpdate()
        }
    }

    private fun loadLinkedPromotionRewardsForUpdate(
        connection: Connection,
        venueId: Long,
        orderId: Long,
        triggerBatchItemId: Long,
    ): List<LinkedPromotionReward> {
        val references =
            connection.prepareStatement(
                """
                SELECT reward_link.id AS reward_link_id,
                       reward_link.application_id,
                       reward_link.reward_order_batch_item_id
                FROM order_promotion_reward_items reward_link
                JOIN order_promotion_applications application
                  ON application.id = reward_link.application_id
                JOIN order_batch_items linked_reward
                  ON linked_reward.id = reward_link.reward_order_batch_item_id
                JOIN order_batches linked_reward_batch
                  ON linked_reward_batch.id = linked_reward.order_batch_id
                WHERE reward_link.trigger_order_batch_item_id = ?
                  AND application.order_id = ?
                  AND application.venue_id = ?
                  AND linked_reward_batch.order_id = ?
                ORDER BY reward_link.reward_order_batch_item_id, reward_link.id
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, triggerBatchItemId)
                statement.setLong(2, orderId)
                statement.setLong(3, venueId)
                statement.setLong(4, orderId)
                statement.executeQuery().use { rs ->
                    buildList {
                        while (rs.next()) {
                            add(
                                LinkedPromotionRewardReference(
                                    rewardLinkId = rs.getLong("reward_link_id"),
                                    applicationId = rs.getLong("application_id"),
                                    rewardBatchItemId = rs.getLong("reward_order_batch_item_id"),
                                ),
                            )
                        }
                    }
                }
            }
        if (references.isEmpty()) {
            return emptyList()
        }

        val rewardBatchItemIds = references.map { it.rewardBatchItemId }.distinct().sorted()
        lockRowsForUpdate(
            connection = connection,
            table = "order_batch_items",
            ids = rewardBatchItemIds,
        )
        lockRowsForUpdate(
            connection = connection,
            table = "order_promotion_reward_items",
            ids = references.map { it.rewardLinkId }.distinct().sorted(),
        )
        lockRowsForUpdate(
            connection = connection,
            table = "order_promotion_applications",
            ids = references.map { it.applicationId }.distinct().sorted(),
        )

        val placeholders = rewardBatchItemIds.joinToString(",") { "?" }
        val states =
            connection.prepareStatement(
                """
                SELECT id,
                       is_excluded,
                       COALESCE(item_status, 'ACTIVE') AS item_status
                FROM order_batch_items
                WHERE id IN ($placeholders)
                ORDER BY id
                """.trimIndent(),
            ).use { statement ->
                rewardBatchItemIds.forEachIndexed { index, id ->
                    statement.setLong(index + 1, id)
                }
                statement.executeQuery().use { rs ->
                    buildMap {
                        while (rs.next()) {
                            put(
                                rs.getLong("id"),
                                LinkedPromotionRewardState(
                                    isExcluded = rs.getBoolean("is_excluded"),
                                    itemStatus = OrderBatchItemStatus.fromDb(rs.getString("item_status")),
                                ),
                            )
                        }
                    }
                }
            }
        return references.map { reference ->
            val state =
                checkNotNull(states[reference.rewardBatchItemId]) {
                    "Locked linked reward item is missing"
                }
            LinkedPromotionReward(
                rewardBatchItemId = reference.rewardBatchItemId,
                isExcluded = state.isExcluded,
                itemStatus = state.itemStatus,
            )
        }
    }

    private fun lockRowsForUpdate(
        connection: Connection,
        table: String,
        ids: List<Long>,
    ) {
        if (ids.isEmpty()) {
            return
        }
        check(table in lockablePromotionTables) { "Unsupported promotion lock table" }
        val placeholders = ids.joinToString(",") { "?" }
        val lockedIds =
            connection.prepareStatement(
                "SELECT id FROM $table WHERE id IN ($placeholders) ORDER BY id FOR UPDATE",
            ).use { statement ->
                ids.forEachIndexed { index, id ->
                    statement.setLong(index + 1, id)
                }
                statement.executeQuery().use { rs ->
                    buildList {
                        while (rs.next()) {
                            add(rs.getLong("id"))
                        }
                    }
                }
            }
        check(lockedIds == ids) { "Promotion lifecycle lock target is missing" }
    }

    private fun resolveOrderWorkflowStatus(
        orderStatusRaw: String?,
        batches: List<OrderBatchDetail>,
    ): OrderWorkflowStatus {
        if (
            orderStatusRaw.equals("CLOSED", ignoreCase = true) ||
            orderStatusRaw.equals("CANCELLED", ignoreCase = true)
        ) {
            return OrderWorkflowStatus.CLOSED
        }
        val latestBatch = batches.filter { it.status != OrderWorkflowStatus.CLOSED }.maxByOrNull { it.createdAt }
        return latestBatch?.status ?: OrderWorkflowStatus.NEW
    }

    private fun canCloseOrder(orderRow: OrderRow): Boolean {
        if (
            orderRow.status.equals("CLOSED", ignoreCase = true) ||
            orderRow.status.equals("CANCELLED", ignoreCase = true)
        ) {
            return false
        }
        return orderRow.batches.any { batch ->
            batch.status == OrderWorkflowStatus.ACCEPTED ||
                batch.status == OrderWorkflowStatus.DELIVERED
        }
    }

    private fun currentWorkflowBatchId(batches: List<OrderBatchDetail>): Long? =
        batches
            .asSequence()
            .filter { it.status != OrderWorkflowStatus.CLOSED }
            .maxWithOrNull(compareBy<OrderBatchDetail> { it.createdAt }.thenBy { it.batchId })
            ?.batchId

    private fun loadCancelableBatchItem(
        connection: Connection,
        venueId: Long,
        orderId: Long,
        batchItemId: Long,
    ): CancelableBatchItem? {
        val locked =
            connection.prepareStatement(
                """
                SELECT obi.id
                FROM order_batch_items obi
                WHERE obi.id = ?
                  AND EXISTS (
                      SELECT 1
                      FROM order_batches ob
                      JOIN orders o ON o.id = ob.order_id
                      WHERE ob.id = obi.order_batch_id
                        AND ob.order_id = ?
                        AND o.venue_id = ?
                        AND o.status = 'ACTIVE'
                  )
                FOR UPDATE
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, batchItemId)
                statement.setLong(2, orderId)
                statement.setLong(3, venueId)
                statement.executeQuery().use { rs -> rs.next() }
            }
        if (!locked) {
            return null
        }
        return connection.prepareStatement(
            """
            SELECT obi.id,
                   obi.order_batch_id,
                   COALESCE(obi.item_name_snapshot, mi.name, 'Позиция #' || obi.menu_item_id) AS item_name,
                   obi.is_excluded,
                   COALESCE(obi.item_status, 'ACTIVE') AS item_status,
                   ob.status AS batch_status,
                   COALESCE(
                       ob.author_user_id,
                       (
                           SELECT gbi.user_id
                           FROM guest_batch_idempotency gbi
                           WHERE gbi.batch_id = ob.id
                           ORDER BY gbi.id DESC
                           LIMIT 1
                       )
                   ) AS guest_user_id
            FROM order_batch_items obi
            JOIN order_batches ob ON ob.id = obi.order_batch_id
            JOIN orders o ON o.id = ob.order_id
            LEFT JOIN menu_items mi ON mi.id = obi.menu_item_id
            WHERE obi.id = ?
              AND ob.order_id = ?
              AND o.venue_id = ?
              AND o.status = 'ACTIVE'
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, batchItemId)
            statement.setLong(2, orderId)
            statement.setLong(3, venueId)
            statement.executeQuery().use { rs ->
                if (!rs.next()) {
                    null
                } else {
                    CancelableBatchItem(
                        batchId = rs.getLong("order_batch_id"),
                        itemName = rs.getString("item_name"),
                        isExcluded = rs.getBoolean("is_excluded"),
                        itemStatus = OrderBatchItemStatus.fromDb(rs.getString("item_status")),
                        batchStatus =
                            OrderBatchStatus.fromDb(rs.getString("batch_status"))
                                ?: OrderBatchStatus.REJECTED,
                        guestUserId = rs.getLong("guest_user_id").let { value -> if (rs.wasNull()) null else value },
                    )
                }
            }
        }
    }

    private fun loadBatchItems(
        connection: Connection,
        batchIds: List<Long>,
        useMenuFallback: Boolean,
    ): Map<Long, List<OrderBatchItemDetail>> {
        if (batchIds.isEmpty()) {
            return emptyMap()
        }
        val placeholders = batchIds.joinToString(",") { "?" }
        val sql =
            """
            SELECT obi.id,
                   obi.order_batch_id,
                   obi.menu_item_id,
                   obi.qty,
                   obi.preference_note,
                   obi.is_excluded,
                   obi.excluded_reason_text,
                   obi.discount_percent,
                   COALESCE(promo.discount_minor, 0) AS promo_discount_minor,
                   EXISTS (
                       SELECT 1
                       FROM order_promotion_reward_items reward_link
                       WHERE reward_link.reward_order_batch_item_id = obi.id
                   ) AS is_promotion_reward,
                   EXISTS (
                       SELECT 1
                       FROM order_promotion_reward_items trigger_link
                       JOIN order_batch_items linked_reward
                         ON linked_reward.id = trigger_link.reward_order_batch_item_id
                       WHERE trigger_link.trigger_order_batch_item_id = obi.id
                         AND linked_reward.is_excluded = FALSE
                         AND COALESCE(linked_reward.item_status, 'ACTIVE') = 'ACTIVE'
                   ) AS has_active_promotion_reward,
                   obi.item_status,
                   obi.canceled_reason_code,
                   obi.canceled_reason_text,
                   obi.canceled_at,
                   obi.canceled_by_user_id,
                   COALESCE(promo.item_name_snapshot, obi.item_name_snapshot, mi.name) AS name,
                   obiop.menu_item_option_id,
                   obiop.option_name_snapshot,
                   obiop.price_delta_minor_snapshot,
                   CASE
                       WHEN promo.base_unit_price_minor IS NOT NULL
                           THEN promo.base_unit_price_minor + COALESCE(promo.selected_option_delta_minor, 0)
                       WHEN COALESCE(obi.base_unit_price_minor_snapshot, mi.price_minor) IS NULL THEN NULL
                       ELSE COALESCE(obi.base_unit_price_minor_snapshot, mi.price_minor) +
                           COALESCE(obiop.price_delta_minor_snapshot, 0)
                   END AS price_minor,
                   COALESCE(promo.currency, obi.currency_snapshot, mi.currency) AS currency
            FROM order_batch_items obi
            LEFT JOIN menu_items mi ON mi.id = obi.menu_item_id AND $useMenuFallback
            LEFT JOIN order_batch_item_options obiop ON obiop.order_batch_item_id = obi.id
            LEFT JOIN (
                SELECT order_batch_item_id,
                       SUM(discount_minor) AS discount_minor,
                       MAX(item_name_snapshot) AS item_name_snapshot,
                       MAX(base_unit_price_minor) AS base_unit_price_minor,
                       MAX(selected_option_delta_minor) AS selected_option_delta_minor,
                       MAX(currency) AS currency
                FROM order_batch_item_promotion_adjustments
                GROUP BY order_batch_item_id
            ) promo ON promo.order_batch_item_id = obi.id
            WHERE obi.order_batch_id IN ($placeholders)
            ORDER BY obi.order_batch_id, obi.id
            """.trimIndent()
        return connection.prepareStatement(sql).use { statement ->
            batchIds.forEachIndexed { index, batchId ->
                statement.setLong(index + 1, batchId)
            }
            statement.executeQuery().use { rs ->
                val result = linkedMapOf<Long, MutableList<OrderBatchItemDetail>>()
                while (rs.next()) {
                    val batchId = rs.getLong("order_batch_id")
                    val items = result.getOrPut(batchId) { mutableListOf() }
                    items.add(
                        OrderBatchItemDetail(
                            batchItemId = rs.getLong("id"),
                            itemId = rs.getLong("menu_item_id"),
                            name =
                                rs.getString("name")
                                    ?.takeIf { it.isNotBlank() }
                                    ?: "Позиция #${rs.getLong("menu_item_id")}",
                            qty = rs.getInt("qty"),
                            selectedOption = rs.toSelectedOption(),
                            preferenceNote = rs.getString("preference_note"),
                            priceMinor = rs.getLong("price_minor").let { value -> if (rs.wasNull()) null else value },
                            currency = rs.getString("currency"),
                            isExcluded = rs.getBoolean("is_excluded"),
                            excludedReasonText = rs.getString("excluded_reason_text"),
                            discountPercent =
                                rs.getInt("discount_percent").let {
                                        value ->
                                    if (rs.wasNull()) null else value
                                },
                            promoDiscountMinor = rs.getLong("promo_discount_minor"),
                            isPromotionReward = rs.getBoolean("is_promotion_reward"),
                            hasActivePromotionReward = rs.getBoolean("has_active_promotion_reward"),
                            itemStatus = OrderBatchItemStatus.fromDb(rs.getString("item_status")),
                            canceledReasonCode = rs.getString("canceled_reason_code"),
                            canceledReasonText = rs.getString("canceled_reason_text"),
                            canceledAt = rs.getTimestamp("canceled_at")?.toInstant(),
                            canceledByUserId =
                                rs.getLong("canceled_by_user_id").let {
                                        value ->
                                    if (rs.wasNull()) null else value
                                },
                        ),
                    )
                }
                result
            }
        }
    }

    private fun loadPromotionDiscountsByBatch(
        connection: Connection,
        batchIds: List<Long>,
        checkoutSnapshot: Boolean,
    ): Map<Long, List<OrderPromotionDiscount>> {
        if (batchIds.isEmpty()) {
            return emptyMap()
        }
        val placeholders = batchIds.joinToString(",") { "?" }
        val sql =
            """
            WITH application_discounts AS (
                SELECT
                    opa.batch_id,
                    CASE
                        WHEN opa.rule_type = 'GIFT_WITH_ITEM' THEN COALESCE(MAX(opri.label_snapshot), opa.title_snapshot)
                        ELSE opa.title_snapshot
                    END AS promo_label,
                    opa.rule_type,
                    opa.currency,
                    CASE WHEN $checkoutSnapshot THEN MAX(opa.discount_total_minor)
                         ELSE COALESCE(SUM(obipa.discount_minor), 0) END AS discount_minor,
                    MIN(opa.id) AS first_application_id
                FROM order_promotion_applications opa
                JOIN order_batch_item_promotion_adjustments obipa ON obipa.application_id = opa.id
                JOIN order_batch_items obi ON obi.id = obipa.order_batch_item_id
                JOIN order_batches ob ON ob.id = obi.order_batch_id
                LEFT JOIN order_promotion_reward_items opri ON opri.application_id = opa.id
                WHERE opa.batch_id IN ($placeholders)
                  AND ($checkoutSnapshot OR (ob.status <> 'REJECTED'
                  AND ob.status <> 'CLOSED'
                  AND ob.rejected_reason_code IS NULL
                  AND ob.rejected_reason_text IS NULL
                  AND obi.is_excluded = FALSE
                  AND COALESCE(obi.item_status, 'ACTIVE') = 'ACTIVE'))
                GROUP BY opa.id, opa.batch_id, opa.title_snapshot, opa.rule_type, opa.currency
            )
            SELECT batch_id,
                   promo_label,
                   rule_type,
                   currency,
                   COALESCE(SUM(discount_minor), 0) AS discount_minor,
                   MIN(first_application_id) AS first_application_id
            FROM application_discounts
            GROUP BY batch_id, promo_label, rule_type, currency
            ORDER BY batch_id, first_application_id
            """.trimIndent()
        return connection.prepareStatement(sql).use { statement ->
            batchIds.forEachIndexed { index, batchId ->
                statement.setLong(index + 1, batchId)
            }
            statement.executeQuery().use { rs ->
                val result = linkedMapOf<Long, MutableList<OrderPromotionDiscount>>()
                while (rs.next()) {
                    val discountMinor = rs.getLong("discount_minor")
                    if (discountMinor > 0L) {
                        result.getOrPut(rs.getLong("batch_id")) { mutableListOf() } +=
                            OrderPromotionDiscount(
                                label = rs.getString("promo_label"),
                                discountMinor = discountMinor,
                                currency = rs.getString("currency"),
                                ruleType = rs.getString("rule_type"),
                            )
                    }
                }
                result
            }
        }
    }

    private fun ResultSet.toSelectedOption(): OrderBatchItemSelectedOption? {
        val optionId =
            getLong("menu_item_option_id").let { value ->
                if (wasNull()) null else value
            }
        val name = getString("option_name_snapshot")?.takeIf { it.isNotBlank() } ?: return null
        return OrderBatchItemSelectedOption(
            optionId = optionId,
            name = name,
            priceDeltaMinor = getLong("price_delta_minor_snapshot"),
        )
    }

    private fun loadPromotionDiscountsByOrder(
        connection: Connection,
        orderIds: List<Long>,
    ): Map<Long, List<OrderPromotionDiscount>> {
        if (orderIds.isEmpty()) {
            return emptyMap()
        }
        val distinctOrderIds = orderIds.distinct()
        val placeholders = distinctOrderIds.joinToString(",") { "?" }
        val sql =
            """
            WITH application_discounts AS (
                SELECT
                    opa.order_id,
                    CASE
                        WHEN opa.rule_type = 'GIFT_WITH_ITEM' THEN COALESCE(MAX(opri.label_snapshot), opa.title_snapshot)
                        ELSE opa.title_snapshot
                    END AS promo_label,
                    opa.rule_type,
                    opa.currency,
                    COALESCE(SUM(obipa.discount_minor), 0) AS discount_minor,
                    MIN(opa.id) AS first_application_id
                FROM order_promotion_applications opa
                JOIN order_batch_item_promotion_adjustments obipa ON obipa.application_id = opa.id
                JOIN order_batch_items obi ON obi.id = obipa.order_batch_item_id
                JOIN order_batches ob ON ob.id = obi.order_batch_id
                LEFT JOIN order_promotion_reward_items opri ON opri.application_id = opa.id
                WHERE opa.order_id IN ($placeholders)
                  AND ob.status <> 'REJECTED'
                  AND ob.status <> 'CLOSED'
                  AND ob.rejected_reason_code IS NULL
                  AND ob.rejected_reason_text IS NULL
                  AND obi.is_excluded = FALSE
                  AND COALESCE(obi.item_status, 'ACTIVE') = 'ACTIVE'
                GROUP BY opa.id, opa.order_id, opa.title_snapshot, opa.rule_type, opa.currency
            )
            SELECT order_id,
                   promo_label,
                   rule_type,
                   currency,
                   COALESCE(SUM(discount_minor), 0) AS discount_minor,
                   MIN(first_application_id) AS first_application_id
            FROM application_discounts
            GROUP BY order_id, promo_label, rule_type, currency
            ORDER BY order_id, first_application_id
            """.trimIndent()
        return connection.prepareStatement(sql).use { statement ->
            distinctOrderIds.forEachIndexed { index, orderId ->
                statement.setLong(index + 1, orderId)
            }
            statement.executeQuery().use { rs ->
                val result = linkedMapOf<Long, MutableList<OrderPromotionDiscount>>()
                while (rs.next()) {
                    val discountMinor = rs.getLong("discount_minor")
                    if (discountMinor > 0L) {
                        result.getOrPut(rs.getLong("order_id")) { mutableListOf() } +=
                            OrderPromotionDiscount(
                                label = rs.getString("promo_label"),
                                discountMinor = discountMinor,
                                currency = rs.getString("currency"),
                                ruleType = rs.getString("rule_type"),
                            )
                    }
                }
                result
            }
        }
    }

    private fun loadPendingShiftExtensionsByOrderIds(
        connection: Connection,
        venueId: Long,
        orderIds: List<Long>,
    ): Map<Long, OrderPendingShiftExtension> {
        if (orderIds.isEmpty()) {
            return emptyMap()
        }
        val distinctOrderIds = orderIds.distinct()
        val placeholders = distinctOrderIds.joinToString(",") { "?" }
        val sql =
            """
            SELECT ser.id,
                   ser.order_id,
                   ser.table_session_id,
                   ser.tab_id,
                   ser.table_id,
                   vt.table_number,
                   ser.duration_minutes,
                   ser.price_minor,
                   ser.currency,
                   ser.created_at,
                   ser.status
            FROM shift_extension_requests ser
            JOIN venue_tables vt ON vt.id = ser.table_id
            WHERE ser.venue_id = ?
              AND ser.order_id IN ($placeholders)
              AND ser.status = 'PENDING'
            ORDER BY ser.order_id, ser.created_at DESC, ser.id DESC
            """.trimIndent()
        return connection.prepareStatement(sql).use { statement ->
            statement.setLong(1, venueId)
            distinctOrderIds.forEachIndexed { index, orderId ->
                statement.setLong(index + 2, orderId)
            }
            statement.executeQuery().use { rs ->
                val result = linkedMapOf<Long, OrderPendingShiftExtension>()
                while (rs.next()) {
                    val orderId = rs.getLong("order_id")
                    if (!result.containsKey(orderId)) {
                        result[orderId] =
                            OrderPendingShiftExtension(
                                requestId = rs.getLong("id"),
                                orderId = orderId,
                                tableSessionId = rs.getLong("table_session_id"),
                                tabId = rs.getLong("tab_id"),
                                tableId = rs.getLong("table_id"),
                                tableNumber = rs.getInt("table_number"),
                                durationMinutes = rs.getInt("duration_minutes"),
                                priceMinor = rs.getLong("price_minor"),
                                currency = rs.getString("currency"),
                                requestedAt = rs.getTimestamp("created_at").toInstant(),
                                status = rs.getString("status").lowercase(Locale.ROOT),
                            )
                    }
                }
                result
            }
        }
    }

    private fun loadServiceCharges(
        connection: Connection,
        orderId: Long,
    ): List<OrderServiceChargeDetail> =
        connection.prepareStatement(
            """
            SELECT id,
                   source,
                   source_request_id,
                   label,
                   qty,
                   unit_price_minor,
                   total_minor,
                   currency,
                   created_at,
                   tab_id
            FROM order_service_charges
            WHERE order_id = ?
            ORDER BY created_at, id
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, orderId)
            statement.executeQuery().use { rs ->
                buildList {
                    while (rs.next()) {
                        add(
                            OrderServiceChargeDetail(
                                id = rs.getLong("id"),
                                source = rs.getString("source"),
                                sourceRequestId =
                                    rs.getLong("source_request_id").let { value ->
                                        if (rs.wasNull()) null else value
                                    },
                                label = rs.getString("label"),
                                qty = rs.getInt("qty"),
                                unitPriceMinor = rs.getLong("unit_price_minor"),
                                totalMinor = rs.getLong("total_minor"),
                                currency = rs.getString("currency"),
                                createdAt = rs.getTimestamp("created_at").toInstant(),
                                tabId = (rs.getObject("tab_id") as? Number)?.toLong(),
                            ),
                        )
                    }
                }
            }
        }

    private fun List<OrderPromotionDiscount>.mergePromotionDiscounts(): List<OrderPromotionDiscount> =
        groupBy { discount ->
            Triple(
                discount.label.takeIf { it.isNotBlank() } ?: "Акция",
                discount.ruleType,
                discount.currency,
            )
        }.map { (key, discounts) ->
            OrderPromotionDiscount(
                label = key.first,
                ruleType = key.second,
                currency = key.third,
                discountMinor = discounts.sumOf { it.discountMinor },
            )
        }.filter { it.discountMinor > 0L }

    private fun loadBatchesForWorkflow(
        connection: Connection,
        orderId: Long,
    ): List<OrderBatchDetail> =
        connection.prepareStatement(
            """
            SELECT id, status, source, guest_comment, created_at, updated_at,
                   rejected_reason_code, rejected_reason_text
            FROM order_batches
            WHERE order_id = ?
            ORDER BY created_at, id
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, orderId)
            statement.executeQuery().use { rs ->
                val result = mutableListOf<OrderBatchDetail>()
                while (rs.next()) {
                    result.add(
                        OrderBatchDetail(
                            batchId = rs.getLong("id"),
                            status =
                                OrderBatchStatus.fromDb(rs.getString("status"))?.toWorkflow()
                                    ?: OrderWorkflowStatus.NEW,
                            source = rs.getString("source"),
                            comment = rs.getString("guest_comment"),
                            createdAt = rs.getTimestamp("created_at").toInstant(),
                            updatedAt = rs.getTimestamp("updated_at").toInstant(),
                            rejectedReasonCode = rs.getString("rejected_reason_code"),
                            rejectedReasonText = rs.getString("rejected_reason_text"),
                            items = emptyList(),
                        ),
                    )
                }
                result
            }
        }

    private data class OrderRow(
        val status: String,
        val tableId: Long?,
        val updatedAt: Instant,
        val batches: List<OrderBatchDetail>,
    )

    private data class CancelableBatchItem(
        val batchId: Long,
        val itemName: String,
        val isExcluded: Boolean,
        val itemStatus: OrderBatchItemStatus,
        val batchStatus: OrderBatchStatus,
        val guestUserId: Long?,
    )

    private data class LinkedPromotionRewardReference(
        val rewardLinkId: Long,
        val applicationId: Long,
        val rewardBatchItemId: Long,
    )

    private data class LinkedPromotionRewardState(
        val isExcluded: Boolean,
        val itemStatus: OrderBatchItemStatus,
    )

    private data class LinkedPromotionReward(
        val rewardBatchItemId: Long,
        val isExcluded: Boolean,
        val itemStatus: OrderBatchItemStatus,
    ) {
        val isActive: Boolean
            get() = !isExcluded && itemStatus == OrderBatchItemStatus.ACTIVE
    }

    private companion object {
        const val LINKED_REWARD_CANCELED_REASON = "Связанный подарок отменён вместе с условием акции."
        const val LINKED_REWARD_EXCLUDED_REASON = "Связанный подарок исключён вместе с условием акции."

        val cancelableItemBatchStatuses =
            setOf(
                OrderBatchStatus.NEW,
                OrderBatchStatus.ACCEPTED,
                OrderBatchStatus.PREPARING,
            )

        val lockablePromotionTables =
            setOf(
                "order_batch_items",
                "order_promotion_reward_items",
                "order_promotion_applications",
            )
    }

    private data class OrderHeader(
        val status: String,
        val displayNumber: Int?,
        val displayDate: LocalDate?,
        val createdAt: Instant,
        val updatedAt: Instant,
        val tableId: Long?,
        val accountingShiftId: Long?,
        val accountingShiftClosed: Boolean,
        val tableNumber: Int?,
    )

    private data class BatchRow(
        val orderId: Long,
        val tableId: Long?,
        val tabId: Long?,
        val orderStatus: String,
        val status: OrderBatchStatus,
        val updatedAt: Instant,
    )

    private fun lockTransitionVenue(
        connection: Connection,
        venueId: Long,
    ) {
        val lock = if (connection.metaData.databaseProductName == "PostgreSQL") "FOR NO KEY UPDATE" else "FOR UPDATE"
        connection.prepareStatement("SELECT id FROM venues WHERE id = ? $lock").use {
            it.setLong(1, venueId)
            it.executeQuery().use { rs -> rs.next() }
        }
    }

    private fun readBatchStatus(
        connection: Connection,
        batchId: Long,
    ): OrderBatchStatus =
        connection.prepareStatement("SELECT status FROM order_batches WHERE id = ?").use {
            it.setLong(1, batchId)
            it.executeQuery().use { rs ->
                check(rs.next())
                checkNotNull(OrderBatchStatus.fromDb(rs.getString(1)))
            }
        }

    private fun selectBatchForUpdate(
        connection: Connection,
        venueId: Long,
        batchId: Long,
    ): BatchRow? =
        connection.prepareStatement(
            """
            SELECT ob.order_id,
                   ob.tab_id,
                   ob.status AS batch_status,
                   ob.updated_at,
                   o.status AS order_status,
                   o.table_id
            FROM order_batches ob
            JOIN orders o ON o.id = ob.order_id
            WHERE ob.id = ?
              AND o.venue_id = ?
            FOR UPDATE
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, batchId)
            statement.setLong(2, venueId)
            statement.executeQuery().use { rs ->
                if (!rs.next()) {
                    return@use null
                }
                val status = OrderBatchStatus.fromDb(rs.getString("batch_status")) ?: return@use null
                BatchRow(
                    orderId = rs.getLong("order_id"),
                    tableId = (rs.getObject("table_id") as? Number)?.toLong(),
                    tabId = (rs.getObject("tab_id") as? Number)?.toLong(),
                    orderStatus = rs.getString("order_status"),
                    status = status,
                    updatedAt = rs.getTimestamp("updated_at").toInstant(),
                )
            }
        }

    private fun selectOrderForUpdate(
        connection: Connection,
        orderId: Long,
        venueId: Long,
    ): OrderRow? {
        val order =
            connection.prepareStatement(
                """
                SELECT status, updated_at, table_id
                FROM orders
                WHERE id = ? AND venue_id = ?
                FOR UPDATE
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.setLong(2, venueId)
                statement.executeQuery().use { rs ->
                    if (rs.next()) {
                        OrderRow(
                            rs.getString("status"),
                            (rs.getObject("table_id") as? Number)?.toLong(),
                            rs.getTimestamp("updated_at").toInstant(),
                            emptyList(),
                        )
                    } else {
                        null
                    }
                }
            } ?: return null

        val batches =
            connection.prepareStatement(
                """
                SELECT id, status, source, guest_comment, created_at, updated_at,
                       rejected_reason_code, rejected_reason_text
                FROM order_batches
                WHERE order_id = ?
                ORDER BY created_at DESC, id DESC
                FOR UPDATE
                """.trimIndent(),
            ).use { statement ->
                statement.setLong(1, orderId)
                statement.executeQuery().use { rs ->
                    val result = mutableListOf<OrderBatchDetail>()
                    while (rs.next()) {
                        val status =
                            OrderBatchStatus.fromDb(rs.getString("status"))
                                ?.toWorkflow() ?: OrderWorkflowStatus.NEW
                        result.add(
                            OrderBatchDetail(
                                batchId = rs.getLong("id"),
                                status = status,
                                source = rs.getString("source"),
                                comment = rs.getString("guest_comment"),
                                createdAt = rs.getTimestamp("created_at").toInstant(),
                                updatedAt = rs.getTimestamp("updated_at").toInstant(),
                                rejectedReasonCode = rs.getString("rejected_reason_code"),
                                rejectedReasonText = rs.getString("rejected_reason_text"),
                                items = emptyList(),
                            ),
                        )
                    }
                    result
                }
            }

        return order.copy(batches = batches)
    }

    private fun updateLatestBatchStatus(
        connection: Connection,
        batchId: Long,
        status: String,
        now: OffsetDateTime,
    ): Int {
        return connection.prepareStatement(
            """
            UPDATE order_batches
            SET status = ?, updated_at = ?
            WHERE id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, status)
            statement.setObject(2, now)
            statement.setLong(3, batchId)
            statement.executeUpdate()
        }
    }

    private fun updateNewBatchesStatus(
        connection: Connection,
        batchIds: List<Long>,
        status: String,
        now: OffsetDateTime,
    ): Int {
        val placeholders = batchIds.joinToString(",") { "?" }
        return connection.prepareStatement(
            """
            UPDATE order_batches
            SET status = ?, updated_at = ?
            WHERE id IN ($placeholders)
              AND status = 'NEW'
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, status)
            statement.setObject(2, now)
            batchIds.forEachIndexed { index, batchId ->
                statement.setLong(index + 3, batchId)
            }
            statement.executeUpdate()
        }
    }

    private fun updateAcceptedBatchesStatus(
        connection: Connection,
        batchIds: List<Long>,
        status: String,
        now: OffsetDateTime,
    ): Int {
        val placeholders = batchIds.joinToString(",") { "?" }
        return connection.prepareStatement(
            """
            UPDATE order_batches
            SET status = ?, updated_at = ?
            WHERE id IN ($placeholders)
              AND status = 'ACCEPTED'
            """.trimIndent(),
        ).use { statement ->
            statement.setString(1, status)
            statement.setObject(2, now)
            batchIds.forEachIndexed { index, batchId ->
                statement.setLong(index + 3, batchId)
            }
            statement.executeUpdate()
        }
    }

    private fun updateLatestBatchRejected(
        connection: Connection,
        batchId: Long,
        reasonCode: String,
        reasonText: String?,
        now: OffsetDateTime,
    ): Int {
        return connection.prepareStatement(
            """
            UPDATE order_batches
            SET status = 'REJECTED',
                updated_at = ?,
                rejected_reason_code = ?,
                rejected_reason_text = ?,
                rejected_at = ?
            WHERE id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setObject(1, now)
            statement.setString(2, reasonCode)
            if (reasonText != null) {
                statement.setString(3, reasonText)
            } else {
                statement.setNull(3, java.sql.Types.VARCHAR)
            }
            statement.setObject(4, now)
            statement.setLong(5, batchId)
            statement.executeUpdate()
        }
    }

    private fun updateOrderStatusOnly(
        connection: Connection,
        orderId: Long,
        now: OffsetDateTime,
    ) {
        connection.prepareStatement(
            """
            UPDATE orders
            SET status = 'CLOSED',
                closed_at = COALESCE(closed_at, ?),
                updated_at = now()
            WHERE id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setObject(1, now)
            statement.setLong(2, orderId)
            statement.executeUpdate()
        }
    }

    private fun updateOrderTimestamp(
        connection: Connection,
        orderId: Long,
        now: OffsetDateTime,
    ) {
        connection.prepareStatement(
            """
            UPDATE orders
            SET updated_at = ?
            WHERE id = ?
            """.trimIndent(),
        ).use { statement ->
            statement.setObject(1, now)
            statement.setLong(2, orderId)
            statement.executeUpdate()
        }
    }

    private fun insertAudit(
        connection: Connection,
        orderId: Long,
        actor: OrderActionActor,
        action: String,
        fromStatus: OrderWorkflowStatus,
        toStatus: OrderWorkflowStatus,
        reasonCode: String?,
        reasonText: String?,
    ) {
        connection.prepareStatement(
            """
            INSERT INTO order_audit_log (
                order_id,
                actor_user_id,
                actor_role,
                action,
                from_status,
                to_status,
                reason_code,
                reason_text
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, orderId)
            statement.setLong(2, actor.userId)
            statement.setString(3, actor.role.name)
            statement.setString(4, action)
            statement.setString(5, fromStatus.toApi())
            statement.setString(6, toStatus.toApi())
            if (reasonCode != null) {
                statement.setString(7, reasonCode)
            } else {
                statement.setNull(7, java.sql.Types.VARCHAR)
            }
            if (reasonText != null) {
                statement.setString(8, reasonText)
            } else {
                statement.setNull(8, java.sql.Types.VARCHAR)
            }
            statement.executeUpdate()
        }
    }
}
