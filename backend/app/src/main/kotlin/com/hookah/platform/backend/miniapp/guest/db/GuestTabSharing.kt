package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.AccountingConflictException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.guest.api.GuestTabShareLine
import com.hookah.platform.backend.miniapp.guest.api.GuestTabSharePreview
import com.hookah.platform.backend.miniapp.guest.api.GuestTabShareRequest
import com.hookah.platform.backend.miniapp.guest.requiredVisitGeneration
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.accounting.AccountingSale
import com.hookah.platform.backend.miniapp.venue.accounting.isSplitAccount
import com.hookah.platform.backend.miniapp.venue.accounting.requireSplittableOrder
import com.hookah.platform.backend.miniapp.venue.accounting.requireWritableBill
import com.hookah.platform.backend.miniapp.venue.orders.OrderDetail
import com.hookah.platform.backend.miniapp.venue.orders.OrderWorkflowStatus
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.miniapp.venue.orders.toOrderBillSnapshot
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.sql.Connection

internal const val SHARED_STAFF_ORIGIN = "PERSONAL_STAFF_BATCH_SHARED"
internal const val SHARE_ACTION = "PERSONAL_TAB_SHARED"
private const val STALE = "Состав или доступ изменился. Проверьте счета ещё раз."
private const val EMPTY = "На личном счёте нет позиций для переноса. Выберите общий счёт для заказа."
private const val SETTLING = "Расчёт уже начат. Попросите сотрудника проверить счёт."

private fun conflict(message: String): Nothing = throw AccountingConflictException(message)

internal fun Connection.ownedTab(
    session: TableSessionContext,
    actor: Long,
    id: Long,
    type: String,
): GuestTabModel =
    rows(
        """
        SELECT t.status,t.split_bill_label FROM tab t JOIN tab_member m ON m.tab_id=t.id
        WHERE t.id=? AND t.venue_id=? AND t.table_session_id=? AND t.type=?
          AND t.owner_user_id=? AND m.user_id=? AND m.role='OWNER' FOR UPDATE
        """.trimIndent(),
        id,
        session.venueId,
        session.id,
        type,
        actor,
        actor,
    ) {
        GuestTabModel(id, session.venueId, session.id, type, actor, it.getString(1), it.getString(2))
    }.singleOrNull() ?: throw ForbiddenException()

internal fun Connection.checkShareAllowed(
    order: Long,
    source: Long,
    target: Long?,
) {
    val ids = listOfNotNull(source, target)
    ids.forEach { requireWritableBill(order, it) }
    val saved =
        rows("SELECT snapshot_json FROM venue_accounting_sales WHERE id=?", "order:$order") {
            Json.decodeFromString<AccountingSale>(it.getString(1))
        }.singleOrNull()
    if (saved != null) {
        if (saved.tabSettlements.isEmpty() || saved.tabSettlements.any { it.tabId in ids } ||
            saved.payments.any { it.tabId == null || it.tabId in ids }
        ) {
            conflict(SETTLING)
        }
    }
    val pending =
        rows(
            """
            SELECT id FROM staff_calls WHERE order_id=? AND (tab_id IN (?,?) OR tab_id IS NULL)
              AND reason='BILL' AND status IN ('NEW','ACK')
            UNION ALL
            SELECT id FROM shift_extension_requests WHERE order_id=? AND tab_id IN (?,?) AND status='PENDING'
            """.trimIndent(),
            order,
            source,
            target,
            order,
            source,
            target,
        ) { it.getLong(1) }
    if (pending.isNotEmpty()) {
        conflict("Есть запрос счёта или продления. Дождитесь ответа сотрудника и повторите.")
    }
}

internal fun OrderDetail.shareLines(id: Long): List<GuestTabShareLine> {
    val scoped =
        copy(
            batches = batches.filter { it.tabId == id },
            serviceCharges = serviceCharges.filter { it.tabId == id },
        )
    val live = scoped.batches.filter { it.status != OrderWorkflowStatus.CLOSED }
    if (live.any { it.items.isEmpty() || it.items.any { item -> item.priceMinor == null } }) {
        conflict("Не удалось проверить цены всех позиций. Обратитесь к сотруднику.")
    }
    val bill = scoped.toOrderBillSnapshot()
    if (bill.activeItems.any { it.currency != "RUB" } || bill.serviceCharges.any { it.currency != "RUB" }) {
        conflict("Не удалось проверить валюту счёта. Обратитесь к сотруднику.")
    }
    return bill.activeItems.map {
        GuestTabShareLine(
            it.name + (it.selectedOption?.let { option -> " · ${option.name}" } ?: ""),
            it.qty,
            it.linePayableMinor,
            it.lineGrossMinor - it.linePayableMinor,
        )
    } + bill.serviceCharges.map { GuestTabShareLine(it.label, it.qty, it.totalMinor, 0) }
}

internal fun digest(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

// The caller holds venue, table, session and participation locks. No menu or loyalty recalculation.
internal fun Connection.previewTabShare(
    session: TableSessionContext,
    actor: Long,
    request: GuestTabShareRequest,
): GuestTabSharePreview {
    val source = ownedTab(session, actor, request.personalTabId, "PERSONAL")
    val target = request.sharedTabId?.let { ownedTab(session, actor, it, "SHARED") }
    if (source.status != "ACTIVE" || target != null && target.status != "ACTIVE") conflict(STALE)
    if (target == null) requireNoOwnSharedTab(session.venueId, session.id, actor)
    val members =
        target?.let {
            rows("SELECT user_id FROM tab_member WHERE tab_id=? ORDER BY user_id FOR UPDATE", it.id) { row ->
                row.getLong(1)
            }
        }.orEmpty()
    val orders =
        rows(
            """
            SELECT id FROM orders WHERE venue_id=? AND table_id=? AND table_session_id=? AND status='ACTIVE'
            FOR UPDATE
            """.trimIndent(),
            session.venueId,
            session.tableId,
            session.id,
        ) { it.getLong(1) }

    // Do not reveal a neighbouring company's active order through an empty personal bill.
    fun emptyPreview() =
        GuestTabSharePreview(
            null,
            source.id,
            null,
            null,
            0,
            false,
            emptyList(),
            emptyList(),
            0,
            digest("empty:$actor:$session:${request.expectedVisitGeneration}:${source.id}"),
        )

    if (orders.isEmpty()) {
        if (target != null) conflict(EMPTY)
        return emptyPreview()
    }
    val order = orders.singleOrNull() ?: conflict(STALE)
    checkShareAllowed(order, source.id, target?.id)
    val detail =
        VenueOrdersRepository(null).loadOrderDetail(this, session.venueId, order, useMenuFallback = false)
            ?: conflict(STALE)
    if (detail.accountingShiftClosed) conflict(SETTLING)
    requireSplittableOrder(order)
    val from = detail.batches.filter { it.tabId == source.id }
    if (from.any { if (it.source == "STAFF") it.authorUserId != null else it.authorUserId != actor }) {
        conflict("Не удалось проверить авторство позиций. Обратитесь к сотруднику.")
    }
    val personal = detail.shareLines(source.id)
    if (personal.isEmpty()) {
        if (target != null || from.any { it.status != OrderWorkflowStatus.CLOSED }) conflict(EMPTY)
        // Rejected batches retain their original address and private history.
        return emptyPreview()
    }
    val shared = target?.let { detail.shareLines(it.id) }.orEmpty()
    val preview =
        GuestTabSharePreview(
            order,
            source.id,
            target?.id,
            target?.label,
            members.count { it != actor },
            from.any { it.source == "STAFF" && it.status != OrderWorkflowStatus.CLOSED },
            personal,
            shared,
            (personal + shared).sumOf { it.payableMinor },
            "",
        )
    val ids = listOfNotNull(source.id, target?.id)
    val version =
        buildString {
            append("$actor:$session:${request.expectedVisitGeneration}:$members:")
            append(Json.encodeToString(preview))
            for (batch in detail.batches.filter { it.tabId in ids }) {
                append("|${batch.batchId}:${batch.tabId}:${batch.status}:${batch.updatedAt}:${batch.source}")
                append(":${batch.authorUserId}")
                for (item in batch.items) {
                    append("|${item.batchItemId}:${item.itemId}:${item.selectedOption?.optionId}:${item.itemStatus}")
                    append(":${item.isExcluded}:${item.qty}:${item.priceMinor}")
                    append(":${item.discountPercent}:${item.promoDiscountMinor}")
                }
            }
            for (charge in detail.serviceCharges.filter { it.tabId in ids }) append("|${charge.id}:${charge.tabId}")
        }
    return preview.copy(version = digest(version))
}

// The closed source is the one-use operation key. The receipt only recovers an exact lost response
// after checking the original actor, participation, order and current target permissions.
private fun Connection.replayShare(
    session: TableSessionContext,
    actor: Long,
    request: GuestTabShareRequest,
): GuestTabModel {
    val receipt =
        rows(
            """
            SELECT payload_json FROM audit_log
            WHERE entity_type='tab' AND entity_id=? AND actor_user_id=? AND action=?
            """.trimIndent(),
            request.personalTabId,
            actor,
            SHARE_ACTION,
        ) { Json.parseToJsonElement(it.getString(1)).jsonObject }.singleOrNull() ?: conflict(STALE)
    val targetId = receipt.getValue("sharedTabId").jsonPrimitive.long
    if (receipt.getValue("version").jsonPrimitive.content != request.expectedVersion ||
        receipt.getValue("visitGeneration").jsonPrimitive.content != request.expectedVisitGeneration ||
        receipt.getValue("orderId").jsonPrimitive.longOrNull != request.expectedOrderId ||
        (if (receipt.getValue("created").jsonPrimitive.content == "true") null else targetId) != request.sharedTabId
    ) {
        conflict(STALE)
    }
    val target = ownedTab(session, actor, targetId, "SHARED")
    if (target.status != "ACTIVE") conflict(STALE)
    val active =
        rows(
            "SELECT id FROM orders WHERE table_session_id=? AND venue_id=? AND status='ACTIVE' FOR UPDATE",
            session.id,
            session.venueId,
        ) { it.getLong(1) }
    if (request.expectedOrderId != null && active.singleOrNull() != request.expectedOrderId) conflict(STALE)
    active.forEach { requireWritableBill(it, target.id) }
    return target
}

internal fun Connection.sharePersonalTab(
    session: TableSessionContext,
    actor: Long,
    request: GuestTabShareRequest,
): GuestTabModel {
    check(!autoCommit)
    if (!request.consent || request.expectedVersion.isNullOrBlank()) {
        throw InvalidInputException("Сначала проверьте состав и подтвердите открытие доступа.")
    }
    val source = ownedTab(session, actor, request.personalTabId, "PERSONAL")
    if (source.status == "CLOSED") return replayShare(session, actor, request)
    val preview = previewTabShare(session, actor, request)
    if (request.expectedOrderId != preview.orderId || request.expectedVersion != preview.version) conflict(STALE)
    val generation = requiredVisitGeneration(session.id, request.expectedVisitGeneration)
    // ':' is outside the client request-key alphabet. A separate-bill request cannot claim this id.
    val key = "share:${preview.version}"
    val target =
        if (request.sharedTabId == null) {
            createSplitBillTab(session.venueId, session.id, actor, generation, "SHARED", SplitBillTabRequest(key, null))
        } else {
            val existing = ownedTab(session, actor, request.sharedTabId, "SHARED")
            if (!isSplitAccount(existing.id)) {
                // A legacy shared bill starts independent settlement only after explicit confirmation.
                write(
                    """
                    INSERT INTO split_bill_tab_requests
                        (table_session_id,actor_user_id,request_kind,visit_generation,request_id,tab_id)
                    VALUES (?,?,'SHARED',?,?,?)
                    """.trimIndent(),
                    session.id,
                    actor,
                    generation,
                    key,
                    existing.id,
                )
            }
            existing
        }
    val batches = preview.orderId?.let { transferBatches(it, source.id, target.id) }.orEmpty()
    if (write("UPDATE tab SET status='CLOSED' WHERE id=? AND status='ACTIVE'", source.id) != 1) conflict(STALE)
    val audit = AuditLogRepository(null)
    // Only staff submissions previously assigned to this personal bill retain their original
    // guest history. Neither shared membership nor a later staff submission grants that access.
    for ((batchId, kind) in batches) {
        if (kind != "STAFF") continue
        audit.appendJson(
            this,
            actor,
            SHARED_STAFF_ORIGIN,
            "order_batch",
            batchId,
            buildJsonObject {
                put("venueId", session.venueId)
                put("orderId", preview.orderId)
                put("personalTabId", source.id)
                put("sharedTabId", target.id)
            },
        )
    }
    audit.appendJson(
        this,
        actor,
        SHARE_ACTION,
        "tab",
        source.id,
        buildJsonObject {
            put("venueId", session.venueId)
            put("tableSessionId", session.id)
            put("visitGeneration", request.expectedVisitGeneration)
            put("orderId", preview.orderId)
            put("sharedTabId", target.id)
            put("created", request.sharedTabId == null)
            put("hadItems", preview.personalItems.isNotEmpty())
            put("version", preview.version)
            put("batchIds", buildJsonArray { batches.forEach { add(it.first) } })
        },
    )
    return target
}

private fun Connection.transferBatches(
    order: Long,
    source: Long,
    target: Long,
): List<Pair<Long, String>> {
    requireWritableBill(order, target)
    val batches =
        rows(
            "SELECT id,source FROM order_batches WHERE order_id=? AND tab_id=? ORDER BY id FOR UPDATE",
            order,
            source,
        ) { it.getLong(1) to it.getString(2) }
    val updated =
        write(
            "UPDATE order_batches SET tab_id=? WHERE order_id=? AND tab_id=?",
            target,
            order,
            source,
        )
    if (updated != batches.size) conflict(STALE)
    write(
        "UPDATE order_service_charges SET tab_id=? WHERE order_id=? AND tab_id=?",
        target,
        order,
        source,
    )
    return batches
}
