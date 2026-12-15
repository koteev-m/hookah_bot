package com.hookah.platform.backend.miniapp.guest.db

import com.hookah.platform.backend.api.AccountingConflictException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import java.sql.Connection

// The enclosing tab projection uses alias t. Historic orders cannot freeze their successor.
internal val splitBillWritableProjection =
    """
    NOT EXISTS (
        SELECT 1 FROM order_tab_settlement_locks s JOIN orders o ON o.id=s.order_id
        WHERE s.tab_id=t.id AND o.venue_id=t.venue_id AND o.table_session_id=t.table_session_id
          AND o.status='ACTIVE'
    ) AS split_bill_writable
    """.trimIndent()

internal data class SplitBillTabRequest(val id: String, val label: String?) {
    companion object {
        private val requestId = Regex("[A-Za-z0-9-]{16,80}")

        fun parse(
            id: String,
            label: String?,
        ): SplitBillTabRequest {
            if (!id.matches(requestId)) throw InvalidInputException("Недопустимый ключ операции.")
            val normalized = label?.trim()
            if (normalized != null && (normalized.length !in 1..60 || normalized.any { it.isISOControl() })) {
                throw InvalidInputException("Введите название счёта от 1 до 60 символов.")
            }
            return SplitBillTabRequest(id, normalized)
        }
    }
}

// The session row also serializes the first creation when there is no tab row to lock yet.
internal fun Connection.ownActiveSharedTab(
    venue: Long,
    session: Long,
    actor: Long,
): GuestTabModel? {
    check(!autoCommit)
    if (rows(
            "SELECT id FROM table_sessions WHERE id=? AND venue_id=? FOR UPDATE",
            session,
            venue,
        ) { it.getLong(1) }.isEmpty()
    ) {
        throw ForbiddenException()
    }
    val matches =
        rows(
            """
            SELECT t.id,t.split_bill_label,$splitBillWritableProjection,
                   EXISTS (SELECT 1 FROM tab_member m WHERE m.tab_id=t.id AND m.user_id=t.owner_user_id AND m.role='OWNER')
                       AS has_owner
            FROM tab t
            WHERE t.venue_id=? AND t.table_session_id=? AND t.type='SHARED'
              AND t.owner_user_id=? AND t.status='ACTIVE'
            ORDER BY t.id FOR UPDATE
            """.trimIndent(),
            venue,
            session,
            actor,
        ) {
            if (!it.getBoolean("has_owner")) throw ForbiddenException()
            GuestTabModel(
                it.getLong("id"),
                venue,
                session,
                "SHARED",
                actor,
                "ACTIVE",
                it.getString("split_bill_label"),
                it.getBoolean("split_bill_writable"),
            )
        }
    if (matches.size > 1) {
        throw AccountingConflictException("У вас несколько общих счетов. Выберите нужный счёт в приложении.")
    }
    return matches.singleOrNull()
}

internal fun Connection.requireNoOwnSharedTab(
    venue: Long,
    session: Long,
    actor: Long,
) {
    val existing = ownActiveSharedTab(venue, session, actor) ?: return
    if (!existing.canAddItems) {
        throw AccountingConflictException("Общий счёт уже в расчёте. Обратитесь к сотруднику.")
    }
    throw AccountingConflictException("У вас уже есть общий счёт. Проверьте его состав и подтвердите перенос.")
}

/** Caller takes the venue and physical session locks and checks scope before creation. */
internal fun Connection.createSplitBillTab(
    venueId: Long,
    sessionId: Long,
    actorUserId: Long,
    generation: Long,
    type: String,
    request: SplitBillTabRequest,
    onCreated: (Long) -> Unit = {},
): GuestTabModel {
    check(!autoCommit && type in setOf("SHARED", "ANONYMOUS"))
    val owner = actorUserId.takeIf { type == "SHARED" }
    val prior =
        rows(
            """
            SELECT t.id, t.status, t.split_bill_label, r.requested_label, $splitBillWritableProjection
            FROM split_bill_tab_requests r JOIN tab t ON t.id=r.tab_id
            WHERE t.venue_id=? AND t.table_session_id=r.table_session_id AND t.type=r.request_kind
              AND r.table_session_id=? AND r.actor_user_id=? AND r.request_kind=?
              AND r.visit_generation=? AND r.request_id=?
            """.trimIndent(),
            venueId,
            sessionId,
            actorUserId,
            type,
            generation,
            request.id,
        ) {
            if (it.getString("requested_label") != request.label) {
                throw AccountingConflictException("Ключ уже использован с другим названием счёта.")
            }
            GuestTabModel(
                it.getLong("id"),
                venueId,
                sessionId,
                type,
                owner,
                it.getString("status"),
                it.getString("split_bill_label"),
                it.getString("status") == "ACTIVE" && it.getBoolean("split_bill_writable"),
            )
        }.singleOrNull()
    if (prior != null) return prior
    if (owner != null) requireNoOwnSharedTab(venueId, sessionId, owner)

    val label =
        request.label ?: run {
            val count =
                rows(
                    "SELECT COUNT(*) FROM tab WHERE venue_id=? AND table_session_id=? AND type=?",
                    venueId,
                    sessionId,
                    type,
                ) {
                    it.getInt(1)
                }.single()
            val base = if (type == "SHARED") "Общий счёт" else "Гость"
            "$base ${count + 1}"
        }
    val tabId =
        insert(
            "INSERT INTO tab (venue_id,table_session_id,type,owner_user_id,split_bill_label) VALUES (?,?,?,?,?)",
            venueId,
            sessionId,
            type,
            owner,
            label,
        )
    if (owner != null) {
        write("INSERT INTO tab_member (tab_id,user_id,role) VALUES (?,?,'OWNER')", tabId, owner)
    }
    write(
        """
        INSERT INTO split_bill_tab_requests (
            table_session_id,actor_user_id,request_kind,visit_generation,request_id,requested_label,tab_id
        )
        VALUES (?,?,?,?,?,?,?)
        """.trimIndent(),
        sessionId,
        actorUserId,
        type,
        generation,
        request.id,
        request.label,
        tabId,
    )
    onCreated(tabId)
    return GuestTabModel(tabId, venueId, sessionId, type, owner, "ACTIVE", label)
}
