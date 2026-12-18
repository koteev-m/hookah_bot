package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.AccountingConflictException
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferContext
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferDecision
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferJoined
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferPreview
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferStart
import com.hookah.platform.backend.miniapp.guest.api.GuestTabTransferView
import com.hookah.platform.backend.miniapp.guest.requiredVisitGeneration
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.accounting.isSplitAccount
import com.hookah.platform.backend.miniapp.venue.accounting.requireSplittableOrder
import com.hookah.platform.backend.miniapp.venue.orders.OrderDetail
import com.hookah.platform.backend.miniapp.venue.orders.OrderWorkflowStatus
import com.hookah.platform.backend.miniapp.venue.orders.VenueOrdersRepository
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.sql.SQLException
import java.time.Instant

private const val REQUEST_TTL_SECONDS = 900L
private const val CHANGED = "Состав или доступ изменился. Проверьте предложение ещё раз."

private data class Transfer(
    val id: Long,
    val order: Long,
    val source: Long,
    val target: Long,
    val requester: Long,
    val organizer: Long,
    val requesterGeneration: Long,
    val organizerGeneration: Long,
    val version: String,
    val rights: String,
    val expiresAt: Instant,
    val status: String,
)

private fun Connection.transfers(session: Long): List<Transfer> =
    rows(
        """
        SELECT id,order_id,personal_tab_id,shared_tab_id,requester_id,organizer_id,
               requester_generation,organizer_generation,source_version,rights_version,expires_at,status
        FROM guest_tab_transfer_requests WHERE table_session_id=? ORDER BY id FOR UPDATE
        """.trimIndent(),
        session,
    ) {
        Transfer(
            it.getLong(1), it.getLong(2), it.getLong(3), it.getLong(4), it.getLong(5), it.getLong(6),
            it.getLong(
                7,
            ),
            it.getLong(8), it.getString(9), it.getString(10), it.getTimestamp(11).toInstant(), it.getString(12),
        )
    }

private fun Connection.activeOrder(session: TableSessionContext): Long? =
    rows(
        "SELECT id FROM orders WHERE venue_id=? AND table_session_id=? AND table_id=? AND status='ACTIVE' FOR UPDATE",
        session.venueId,
        session.id,
        session.tableId,
    ) { it.getLong(1) }.singleOrNull()

private fun Connection.detail(
    session: TableSessionContext,
    order: Long,
): OrderDetail =
    VenueOrdersRepository(null).loadOrderDetail(this, session.venueId, order, useMenuFallback = false)
        ?: throw AccountingConflictException(CHANGED)

private fun OrderDetail.tabVersion(tab: Long): String =
    digest(
        buildString {
            fun field(value: Any?) {
                val text = value?.toString()
                if (text == null) append("-1:") else append(text.length).append(':').append(text)
            }
            field(orderId)
            field(tab)
            val scoped = batches.filter { it.tabId == tab }.sortedBy { it.batchId }
            field(scoped.size)
            for (batch in scoped) {
                listOf(
                    batch.batchId,
                    batch.status,
                    batch.source,
                    batch.authorUserId,
                    batch.comment,
                    batch.updatedAt,
                    batch.rejectedReasonCode,
                    batch.rejectedReasonText,
                ).forEach(::field)
                field(batch.items.size)
                for (item in batch.items.sortedBy { it.batchItemId }) {
                    listOf(
                        item.batchItemId, item.itemId, item.name, item.qty, item.itemStatus,
                        item.selectedOption?.optionId, item.selectedOption?.name,
                        item.selectedOption?.priceDeltaMinor, item.preferenceNote, item.priceMinor,
                        item.currency, item.discountPercent, item.promoDiscountMinor, item.isExcluded,
                        item.excludedReasonText, item.canceledAt, item.canceledReasonCode,
                        item.canceledReasonText, item.isPromotionReward, item.hasActivePromotionReward,
                    ).forEach(::field)
                }
            }
            val charges = serviceCharges.filter { it.tabId == tab }.sortedBy { it.id }
            field(charges.size)
            for (charge in charges) {
                listOf(
                    charge.id, charge.source, charge.sourceRequestId, charge.label, charge.qty,
                    charge.unitPriceMinor, charge.totalMinor, charge.currency, charge.createdAt,
                ).forEach(::field)
            }
        },
    )

// A platform owner's guest access is tied to a confirmed server-side chat context,
// unlike ordinary QR membership. NOWAIT avoids a reversed lock order with activation.
private fun Connection.platformVersion(
    session: TableSessionContext,
    requester: Long,
    organizer: Long,
    platformOwnerUserId: Long?,
): String? {
    val owner = platformOwnerUserId?.takeIf { it == requester || it == organizer } ?: return ""
    val savepoint = setSavepoint()
    val contexts =
        try {
            rows(
                """
                SELECT chat_id,table_session_id,table_token,updated_at FROM telegram_chat_context
                WHERE user_id=? AND venue_id=? AND table_id=? ORDER BY chat_id LIMIT 2 FOR UPDATE NOWAIT
                """.trimIndent(),
                owner,
                session.venueId,
                session.tableId,
            ) { listOf(it.getString(1), it.getString(2), it.getString(3), it.getString(4)) }
        } catch (e: SQLException) {
            rollback(savepoint)
            // A competing context mutation must finish before reconsidering this operation.
            throw DatabaseUnavailableException()
        } finally {
            releaseSavepoint(savepoint)
        }
    val context = contexts.singleOrNull() ?: return null
    if (context[1] != session.id.toString() || context[2].isNullOrBlank()) return null
    val issuedAt =
        rows(
            "SELECT issued_at FROM table_tokens WHERE table_id=? AND token=? AND is_active=TRUE",
            session.tableId, context[2],
        ) { it.getString(1) }.singleOrNull() ?: return null
    return digest(context.toString() + issuedAt)
}

private fun Connection.sourceVersion(
    session: TableSessionContext,
    actor: Long,
    source: Long,
    target: Long,
    detail: OrderDetail,
    platformOwnerUserId: Long?,
): String {
    val tab = ownedTab(session, actor, source, "PERSONAL")
    if (tab.status != "ACTIVE" || detail.accountingShiftClosed) throw AccountingConflictException(CHANGED)
    requireSplittableOrder(detail.orderId)
    checkShareAllowed(detail.orderId, source, target)
    if (detail.batches.filter { it.tabId == source }.any {
            if (it.source == "STAFF") it.authorUserId != null else it.authorUserId != actor
        }
    ) {
        throw AccountingConflictException("Не удалось проверить авторство позиций.")
    }
    val conflictingAuthor =
        rows(
            """
            SELECT b.id FROM order_batches b JOIN guest_batch_idempotency g ON g.batch_id=b.id
            WHERE b.order_id=? AND b.tab_id=? AND
                (b.source='STAFF' OR g.user_id<>? OR g.order_id<>b.order_id OR g.table_session_id<>?)
            """.trimIndent(),
            detail.orderId,
            source,
            actor,
            session.id,
        ) { it.getLong(1) }
    if (conflictingAuthor.isNotEmpty()) throw AccountingConflictException("Не удалось проверить авторство позиций.")
    if (detail.shareLines(source).isEmpty()) throw AccountingConflictException("Личный счёт пуст.")
    // The payment flow needs a live batch on the receiving bill. Moving an isolated
    // extension charge from a rejected batch to an empty target would strand the debt.
    val hasLiveBatch =
        detail.batches.any {
            it.tabId in setOf(source, target) && it.status != OrderWorkflowStatus.CLOSED &&
                it.rejectedReasonCode.isNullOrBlank() && it.rejectedReasonText.isNullOrBlank()
        }
    if (!hasLiveBatch) throw AccountingConflictException("Сбор без действующей отправки требует сверки сотрудника.")

    val epochs =
        rows(
            """
            SELECT m.created_at,t.owner_user_id FROM tab t JOIN tab_member m ON m.tab_id=t.id
            WHERE t.id IN (?,?) AND m.user_id=t.owner_user_id AND m.role='OWNER' ORDER BY t.id FOR UPDATE
            """.trimIndent(),
            source,
            target,
        ) { it.getString(1) + ":" + it.getLong(2) }
    if (epochs.size != 2) throw AccountingConflictException(CHANGED)
    val sessions = TableSessionRepository(null)
    val owner = rows("SELECT owner_user_id FROM tab WHERE id=?", target) { it.getLong(1) }.single()
    val generations =
        listOf(
            sessions.visitGeneration(this, actor, session.id),
            sessions.visitGeneration(this, owner, session.id),
        )
    val platform =
        platformVersion(session, actor, owner, platformOwnerUserId)
            ?: throw AccountingConflictException("Гостевой контекст изменился.")
    return digest("$actor:${session.id}:$source:$target:$epochs:$generations:$platform:${detail.tabVersion(source)}")
}

private fun GuestTabsRepository.targetTab(
    c: Connection,
    session: TableSessionContext,
    actor: Long,
    request: GuestTabTransferContext,
): GuestTabModel {
    val member =
        listTabsForUser(c, session.venueId, session.id, actor)
            .singleOrNull { it.id == request.sharedTabId && it.type == "SHARED" }
    if (member != null && request.inviteId == null && request.token == null) return member
    val id = request.inviteId?.toLongOrNull() ?: throw InvalidInputException("Проверьте приглашение.")
    val token =
        request.token?.trim()?.takeIf { it.isNotEmpty() && it.length <= 128 }
            ?: throw InvalidInputException("Проверьте приглашение.")
    val invite = findInviteForUpdate(c, session.venueId, session.id, token)
    if (invite == null || invite.first != id || invite.second.id != request.sharedTabId) {
        throw NotFoundException(
            "Приглашение истекло.",
        )
    }
    return invite.second
}

private fun Connection.ownerAvailable(
    session: TableSessionContext,
    owner: Long,
    target: Long,
): Boolean =
    try {
        ownedTab(session, owner, target, "SHARED").status == "ACTIVE" &&
            !TableSessionRepository(null).hasUserExit(this, owner, session.id)
    } catch (_: ForbiddenException) {
        false
    }

// The first personal tab is retained for the visit. Its ordinal is safe to show and
// stays the same after the guest opens another personal tab or joins another bill.
internal fun guestAuthorLabelSql(
    author: String,
    venue: String,
    session: String,
): String =
    """
    COALESCE('Гость ' || CAST(NULLIF((
      SELECT COUNT(DISTINCT rank_tab.owner_user_id) FROM tab rank_tab
      WHERE rank_tab.type='PERSONAL' AND rank_tab.venue_id=$venue AND rank_tab.table_session_id=$session
        AND rank_tab.id <= (SELECT MIN(first_tab.id) FROM tab first_tab
          WHERE first_tab.type='PERSONAL' AND first_tab.venue_id=$venue AND first_tab.table_session_id=$session
            AND first_tab.owner_user_id=$author)
    ),0) AS VARCHAR), 'Гость')
    """.trimIndent()

internal fun GuestTabsRepository.previewTransfer(
    c: Connection,
    session: TableSessionContext,
    actor: Long,
    request: GuestTabTransferContext,
    platformOwnerUserId: Long?,
): GuestTabTransferPreview {
    val target = targetTab(c, session, actor, request)
    if (!target.canAddItems) {
        return GuestTabTransferPreview(target.id, false, "BLOCKED", "Общий счёт недоступен для новых заказов.")
    }
    if (target.ownerUserId == null || target.ownerUserId == actor ||
        !c.ownerAvailable(session, target.ownerUserId, target.id)
    ) {
        return GuestTabTransferPreview(target.id, true, "BLOCKED", "Организатор недоступен для переноса.")
    }
    val source =
        findPersonalTabForUpdate(c, session.venueId, session.id, actor)
            ?: return GuestTabTransferPreview(target.id, true, "EMPTY")
    val order = c.activeOrder(session) ?: return GuestTabTransferPreview(target.id, true, "EMPTY")
    val detail = c.detail(session, order)
    return try {
        val lines = detail.shareLines(source.id)
        if (lines.isEmpty()) return GuestTabTransferPreview(target.id, true, "EMPTY")
        val version = c.sourceVersion(session, actor, source.id, target.id, detail, platformOwnerUserId)
        GuestTabTransferPreview(
            target.id,
            true,
            "AVAILABLE",
            personalTabId = source.id,
            orderId = order,
            items = lines,
            totalMinor = lines.sumOf { it.payableMinor },
            sourceVersion = version,
        )
    } catch (e: AccountingConflictException) {
        GuestTabTransferPreview(target.id, true, "BLOCKED", e.message)
    }
}

/** Membership timestamps bind the decision to the exact grants, including re-join. */
private fun Connection.rightsVersion(
    session: TableSessionContext,
    transfer: Transfer,
    platformOwnerUserId: Long?,
): String? {
    val sessions = TableSessionRepository(null)
    if (sessions.hasUserExit(this, transfer.requester, session.id) ||
        sessions.hasUserExit(this, transfer.organizer, session.id) ||
        sessions.visitGeneration(this, transfer.requester, session.id) != transfer.requesterGeneration ||
        sessions.visitGeneration(this, transfer.organizer, session.id) != transfer.organizerGeneration
    ) {
        return null
    }
    val grants =
        rows(
            """
            SELECT t.id,t.owner_user_id,t.type,t.status,m.user_id,m.role,m.created_at
            FROM tab t JOIN tab_member m ON m.tab_id=t.id
            WHERE t.venue_id=? AND t.table_session_id=? AND
              ((t.id=? AND m.user_id=?) OR (t.id=? AND m.user_id IN (?,?)))
            ORDER BY t.id,m.user_id FOR UPDATE
            """.trimIndent(),
            session.venueId,
            session.id,
            transfer.source,
            transfer.requester,
            transfer.target,
            transfer.requester,
            transfer.organizer,
        ) { r -> (1..7).map { r.getString(it) } }
    val source = grants.singleOrNull { it[0] == transfer.source.toString() }
    val other = grants.singleOrNull { it[0] == transfer.target.toString() && it[4] == transfer.requester.toString() }
    val organizer =
        grants.singleOrNull {
            it[0] == transfer.target.toString() && it[4] == transfer.organizer.toString()
        }
    if (source == null || other == null || organizer == null ||
        source[1] != transfer.requester.toString() || source[2] != "PERSONAL" ||
        source[3] != "ACTIVE" || source[5] != "OWNER" ||
        other[1] != transfer.organizer.toString() || other[2] != "SHARED" ||
        other[3] != "ACTIVE" || other[5] != "MEMBER" ||
        organizer[5] != "OWNER"
    ) {
        return null
    }
    val platform = platformVersion(session, transfer.requester, transfer.organizer, platformOwnerUserId) ?: return null
    return digest(grants.toString() + platform)
}

private fun Connection.setStatus(
    transfer: Transfer,
    status: String,
): Transfer {
    check(
        write(
            "UPDATE guest_tab_transfer_requests SET status=? WHERE id=? AND status='PENDING'",
            status, transfer.id,
        ) == 1,
    )
    return transfer.copy(status = status)
}

private fun Connection.validatePending(
    session: TableSessionContext,
    transfer: Transfer,
    platformOwnerUserId: Long?,
): Transfer {
    if (transfer.status != "PENDING") return transfer
    if (transfer.expiresAt <= Instant.now()) return setStatus(transfer, "EXPIRED")
    if (rightsVersion(session, transfer, platformOwnerUserId) != transfer.rights ||
        activeOrder(session) != transfer.order
    ) {
        return setStatus(transfer, "STALE")
    }
    return try {
        val detail = detail(session, transfer.order)
        detail.shareLines(transfer.target)
        val currentVersion =
            sourceVersion(
                session,
                transfer.requester,
                transfer.source,
                transfer.target,
                detail,
                platformOwnerUserId,
            )
        if (currentVersion != transfer.version) {
            setStatus(transfer, "STALE")
        } else {
            transfer
        }
    } catch (_: AccountingConflictException) {
        setStatus(transfer, "BLOCKED")
    } catch (_: ForbiddenException) {
        setStatus(transfer, "STALE")
    }
}

private fun Connection.view(
    session: TableSessionContext,
    actor: Long,
    transfer: Transfer,
): GuestTabTransferView {
    val role = if (actor == transfer.requester) "REQUESTER" else "ORGANIZER"
    val base = GuestTabTransferView(transfer.id, transfer.status, role, transfer.target, transfer.expiresAt.epochSecond)
    if (transfer.status != "PENDING") return base
    val detail = detail(session, transfer.order)
    val personal = detail.shareLines(transfer.source)
    val shared = if (role == "ORGANIZER") detail.shareLines(transfer.target) else emptyList()
    val total = personal.sumOf { it.payableMinor }
    val targetTotal = shared.sumOf { it.payableMinor }
    return base.copy(
        personalItems = personal,
        personalTotalMinor = total,
        sharedTotalMinor = targetTotal.takeIf { role == "ORGANIZER" },
        combinedTotalMinor = (total + targetTotal).takeIf { role == "ORGANIZER" },
        expectedVersion =
            digest("${transfer.id}:${transfer.version}:${transfer.rights}:${detail.tabVersion(transfer.target)}")
                .takeIf { role == "ORGANIZER" },
        requesterLabel =
            rows(
                "SELECT ${guestAuthorLabelSql("t.owner_user_id", "t.venue_id", "t.table_session_id")} " +
                    "FROM tab t WHERE t.id=?",
                transfer.source,
            ) { it.getString(1) }.single(),
    )
}

internal fun GuestTabsRepository.startTransfer(
    c: Connection,
    session: TableSessionContext,
    actor: Long,
    request: GuestTabTransferStart,
    platformOwnerUserId: Long?,
): GuestTabTransferJoined {
    if (!request.consent || !request.requestId.matches(Regex("[A-Za-z0-9-]{16,80}"))) {
        throw InvalidInputException("Подтвердите состав и укажите ключ операции.")
    }
    val context = request.context
    val existing =
        c.rows(
            "SELECT id FROM guest_tab_transfer_requests WHERE table_session_id=? AND requester_id=? AND request_id=?",
            session.id,
            actor,
            request.requestId,
        ) { it.getLong(1) }.singleOrNull()
    val generation = requiredVisitGeneration(session.id, context.expectedVisitGeneration)
    if (existing != null) {
        val saved = c.transfers(session.id).single { it.id == existing }
        if (saved.source != request.personalTabId || saved.target != context.sharedTabId ||
            saved.order != request.orderId || saved.version != request.sourceVersion ||
            saved.requesterGeneration != generation
        ) {
            throw AccountingConflictException(CHANGED)
        }
        val joined = isTabMember(c, saved.target, session.venueId, session.id, actor, forUpdate = true)
        val validated = c.validatePending(session, saved, platformOwnerUserId)
        return GuestTabTransferJoined(saved.target, joined, c.view(session, actor, validated))
    }
    val preview = previewTransfer(c, session, actor, context, platformOwnerUserId)
    if (preview.status != "AVAILABLE" || preview.personalTabId != request.personalTabId ||
        preview.orderId != request.orderId || preview.sourceVersion != request.sourceVersion
    ) {
        throw AccountingConflictException(CHANGED)
    }
    val target = targetTab(c, session, actor, context)
    val organizer = checkNotNull(target.ownerUserId)
    // All participants in this visit serialize through the existing physical-session lock.
    val pending = c.transfers(session.id).filter { it.source == request.personalTabId && it.status == "PENDING" }
    if (pending.any { c.validatePending(session, it, platformOwnerUserId).status == "PENDING" }) {
        throw AccountingConflictException("Запрос уже ожидает ответа. Сначала отзовите его.")
    }
    if (!isTabMember(c, target.id, session.venueId, session.id, actor, forUpdate = true)) {
        joinByInvite(
            c, session.venueId, session.id, actor, checkNotNull(context.token).trim(),
            context.inviteId?.toLongOrNull(), target.id,
        ) ?: throw NotFoundException("Приглашение истекло.")
    }
    val organizerGeneration = TableSessionRepository(null).visitGeneration(c, organizer, session.id)
    val expires = Instant.now().plusSeconds(REQUEST_TTL_SECONDS)
    val draft =
        Transfer(
            0, request.orderId, request.personalTabId, target.id, actor, organizer, generation,
            organizerGeneration, request.sourceVersion, "", expires, "PENDING",
        )
    val rights = c.rightsVersion(session, draft, platformOwnerUserId) ?: throw ForbiddenException()
    val id =
        c.insert(
            """
            INSERT INTO guest_tab_transfer_requests(table_session_id,order_id,personal_tab_id,shared_tab_id,
              requester_id,organizer_id,requester_generation,organizer_generation,request_id,source_version,
              rights_version,expires_at,status)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'PENDING')
            """.trimIndent(),
            session.id, draft.order, draft.source, draft.target, actor, organizer, generation,
            organizerGeneration, request.requestId, request.sourceVersion, rights, java.sql.Timestamp.from(expires),
        )
    return GuestTabTransferJoined(target.id, true, c.view(session, actor, draft.copy(id = id, rights = rights)))
}

internal fun Connection.listTransfers(
    session: TableSessionContext,
    actor: Long,
    platformOwnerUserId: Long?,
): List<GuestTabTransferView> =
    transfers(session.id).filter { it.requester == actor || it.organizer == actor }
        .map { view(session, actor, validatePending(session, it, platformOwnerUserId)) }

internal fun Connection.decideTransfer(
    session: TableSessionContext,
    actor: Long,
    request: GuestTabTransferDecision,
    platformOwnerUserId: Long?,
): GuestTabTransferView {
    val saved = transfers(session.id).singleOrNull { it.id == request.id } ?: throw NotFoundException()
    val requester = saved.requester == actor
    val organizer = saved.organizer == actor
    if (!requester && !organizer) throw NotFoundException()
    if (request.action !in setOf("APPROVE", "DECLINE", "WITHDRAW")) throw InvalidInputException("Неизвестное действие.")
    if (request.action == "WITHDRAW" && !requester || request.action != "WITHDRAW" && !organizer) {
        throw ForbiddenException()
    }
    val current = validatePending(session, saved, platformOwnerUserId)
    if (current.status != "PENDING") return view(session, actor, current)
    if (request.action == "DECLINE") return view(session, actor, setStatus(current, "DECLINED"))
    if (request.action == "WITHDRAW") return view(session, actor, setStatus(current, "WITHDRAWN"))
    val reviewed = view(session, actor, current)
    // Pending with a fresh expectedVersion is intentional; the organizer must confirm again.
    if (request.expectedVersion != reviewed.expectedVersion) return reviewed
    if (!isSplitAccount(current.target)) {
        write(
            """
            INSERT INTO split_bill_tab_requests
              (table_session_id,actor_user_id,request_kind,visit_generation,request_id,tab_id)
            VALUES (?,?,'SHARED',?,?,?)
            """.trimIndent(),
            session.id,
            actor,
            current.organizerGeneration,
            "transfer:${current.id}",
            current.target,
        )
    }
    val batches =
        rows(
            "SELECT id,source FROM order_batches WHERE order_id=? AND tab_id=? " +
                "AND status NOT IN ('CLOSED','REJECTED') ORDER BY id FOR UPDATE",
            current.order,
            current.source,
        ) { it.getLong(1) to it.getString(2) }
    check(
        write(
            "UPDATE order_batches SET tab_id=? WHERE order_id=? AND tab_id=? AND status NOT IN ('CLOSED','REJECTED')",
            current.target, current.order, current.source,
        ) == batches.size,
    )
    write(
        "UPDATE order_service_charges SET tab_id=? WHERE order_id=? AND tab_id=?",
        current.target,
        current.order,
        current.source,
    )
    check(write("UPDATE tab SET status='CLOSED' WHERE id=? AND status='ACTIVE'", current.source) == 1)
    val audit = AuditLogRepository(null)
    for ((id, kind) in batches) {
        if (kind != "STAFF") continue
        audit.appendJson(
            this,
            current.requester,
            SHARED_STAFF_ORIGIN,
            "order_batch",
            id,
            buildJsonObject {
                put("venueId", session.venueId)
                put("orderId", current.order)
                put("personalTabId", current.source)
                put("sharedTabId", current.target)
            },
        )
    }
    audit.appendJson(
        this,
        current.requester,
        SHARE_ACTION,
        "tab",
        current.source,
        buildJsonObject {
            put("venueId", session.venueId)
            put("tableSessionId", session.id)
            put("visitGeneration", current.requesterGeneration.toString())
            put("orderId", current.order)
            put("sharedTabId", current.target)
            put("created", false)
            put("hadItems", true)
            put("version", current.version)
            put("transferId", current.id)
            put("batchIds", buildJsonArray { batches.forEach { add(it.first) } })
        },
    )
    return view(session, actor, setStatus(current, "APPLIED"))
}
