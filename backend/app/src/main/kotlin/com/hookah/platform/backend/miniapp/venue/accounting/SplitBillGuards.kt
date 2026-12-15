package com.hookah.platform.backend.miniapp.venue.accounting

import com.hookah.platform.backend.api.AccountingConflictException
import com.hookah.platform.backend.miniapp.venue.seating.rows
import java.sql.Connection

internal fun Connection.requireWritableBill(
    orderId: Long,
    tabId: Long?,
) {
    val frozen =
        rows(
            "SELECT tab_id FROM order_tab_settlement_locks WHERE order_id=?",
            orderId,
        ) { it.getLong(1) }
    if (tabId != null && tabId in frozen || tabId == null && usesSplitBillMode(orderId)) {
        throw AccountingConflictException("Выберите открытый счёт. Состав счёта в расчёте нельзя изменить.")
    }
    if (tabId != null && isSplitAccount(tabId)) requireSplittableOrder(orderId)
}

internal fun Connection.requireSplittableOrder(orderId: Long) {
    val unresolved =
        rows(
            """
            SELECT b.id FROM order_batches b WHERE b.order_id=? AND b.status NOT IN ('REJECTED','CLOSED')
              AND (b.tab_id IS NULL OR (b.source='CHAT' AND NOT EXISTS
                (SELECT 1 FROM order_batch_items i WHERE i.order_batch_id=b.id)))
            UNION ALL SELECT id FROM order_service_charges WHERE order_id=? AND tab_id IS NULL
            """.trimIndent(),
            orderId,
            orderId,
        ) { it.getLong(1) }
    if (unresolved.isNotEmpty()) {
        throw AccountingConflictException("Сейчас нельзя разделить заказ. Обратитесь к сотруднику для сверки.")
    }
}

internal fun Connection.isSplitAccount(tabId: Long): Boolean =
    rows(
        """
        SELECT t.id FROM tab t LEFT JOIN split_bill_tab_requests r ON r.tab_id=t.id
        WHERE t.id=? AND (r.tab_id IS NOT NULL OR t.type='ANONYMOUS')
        """.trimIndent(),
        tabId,
    ) { it.getLong(1) }.isNotEmpty()

internal fun Connection.usesSplitBillMode(orderId: Long): Boolean =
    rows(
        """
        SELECT tab_id FROM order_tab_settlement_locks WHERE order_id=?
        UNION ALL
        SELECT b.tab_id FROM order_batches b JOIN tab t ON t.id=b.tab_id
        LEFT JOIN split_bill_tab_requests r ON r.tab_id=t.id
        WHERE b.order_id=? AND b.status NOT IN ('CLOSED','REJECTED')
          AND (r.tab_id IS NOT NULL OR t.type='ANONYMOUS')
        """.trimIndent(),
        orderId,
        orderId,
    ) { it.getLong(1) }.isNotEmpty()

internal fun Connection.requireNoFrozenBills(orderId: Long) {
    if (rows("SELECT tab_id FROM order_tab_settlement_locks WHERE order_id=?", orderId) {
            it.getLong(1)
        }.isNotEmpty()
    ) {
        throw AccountingConflictException("Часть заказа уже заморожена для расчёта.")
    }
}

internal fun Connection.requireWritableBillBatch(batchId: Long) {
    guardFrozenBill(
        "JOIN order_batches b ON b.order_id=s.order_id AND b.tab_id=s.tab_id WHERE b.id=?",
        batchId,
    )
}

internal fun Connection.requireWritableBillItem(
    orderId: Long?,
    batchItemId: Long,
) {
    guardFrozenBill(
        "JOIN order_batches b ON b.order_id=s.order_id AND b.tab_id=s.tab_id " +
            "JOIN order_batch_items i ON i.order_batch_id=b.id WHERE i.id=?" +
            if (orderId == null) "" else " AND b.order_id=?",
        batchItemId,
        *listOfNotNull(orderId).toLongArray(),
    )
}

private fun Connection.guardFrozenBill(
    selection: String,
    vararg ids: Long,
) {
    if (rows("SELECT s.tab_id FROM order_tab_settlement_locks s $selection", *ids.toTypedArray()) {
            it.getLong(1)
        }.isNotEmpty()
    ) {
        throw AccountingConflictException("Состав счёта заморожен. Используйте разрешённое исправление оплаты.")
    }
}

internal fun Connection.hasUnsettledSplitBill(
    orderId: Long,
    requireSettlement: Boolean = false,
): Boolean {
    if (!requireSettlement && !usesSplitBillMode(orderId)) {
        return false
    }
    return rows(
        """
        SELECT b.id FROM order_batches b
        LEFT JOIN order_tab_settlement_locks s ON s.order_id=b.order_id AND s.tab_id=b.tab_id
        WHERE b.order_id=? AND b.status NOT IN ('CLOSED','REJECTED') AND (s.tab_id IS NULL OR s.fully_paid=FALSE)
        UNION ALL
        SELECT c.id FROM order_service_charges c
        LEFT JOIN order_tab_settlement_locks s ON s.order_id=c.order_id AND s.tab_id=c.tab_id
        WHERE c.order_id=? AND (s.tab_id IS NULL OR s.fully_paid=FALSE)
        UNION ALL
        SELECT tab_id FROM order_tab_settlement_locks WHERE order_id=? AND fully_paid=FALSE
        """.trimIndent(),
        orderId,
        orderId,
        orderId,
    ) { it.getLong(1) }.isNotEmpty()
}
