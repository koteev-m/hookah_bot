package com.hookah.platform.backend.web

import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import io.ktor.server.application.ApplicationCall
import java.sql.Connection

/**
 * The anonymous visit remains owned by HT2. The adapter must resolve its own opaque
 * credential on this connection and lock the active participant, venue and visit.
 * No QR value, browser-supplied user id or table number is proof of ownership.
 */
internal interface GuestVisitAdapter {
    fun lockCurrent(connection: Connection): LockedParticipant?

    // Only the locked participant's own records. No role, settlement or points writes.
    fun attach(
        connection: Connection,
        participant: LockedParticipant,
        owner: UserId,
    ): Boolean
}

internal data class VisitSelection(
    val venueId: Long,
    val visitId: Long,
    val participantId: Long,
)

internal data class LockedParticipant(
    val venueId: Long,
    val visitId: Long,
    val participantId: Long,
    val owner: UserId?,
)

internal class GuestVisitBridge(
    private val store: BrowserStore,
    private val policy: TelegramTrafficPolicy,
) {
    suspend fun claim(
        call: ApplicationCall,
        visit: GuestVisitAdapter,
        selected: VisitSelection,
        confirmed: Boolean,
    ): UserId {
        store.config.checkSource(call)
        return attach(store.config.device(call), visit, selected, confirmed)
    }

    internal suspend fun attach(
        device: BrowserDevice?,
        visit: GuestVisitAdapter,
        selected: VisitSelection,
        confirmed: Boolean,
    ): UserId {
        if (!confirmed) invalid()
        return store.transaction { c ->
            val actor = c.personal(device, store.now, lock = true, allowGuest = true)
            c.allowAccount(actor.user, policy)
            val user = UserId(actor.user)
            val current = visit.lockCurrent(c) ?: throw WebDenied("VISIT_UNAVAILABLE", 409)
            if (selected != VisitSelection(current.venueId, current.visitId, current.participantId)) {
                throw WebDenied("VISIT_UNAVAILABLE", 409)
            }
            if (current.owner == user) return@transaction user
            if (current.owner != null || !visit.attach(c, current, user)) throw WebDenied("VISIT_UNAVAILABLE", 409)
            user
        }
    }
}
