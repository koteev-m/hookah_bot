package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.security.receiveBoundedJson
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.web.BrowserStore
import com.hookah.platform.backend.web.GuestVisitBridge
import com.hookah.platform.backend.web.VisitSelection
import com.hookah.platform.backend.web.WebDenied
import com.hookah.platform.backend.web.allowAccount
import com.hookah.platform.backend.web.personal
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.call
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
private data class Selection(val venueId: Long, val visitId: Long, val participantId: Long)

@Serializable
private data class Claim(val key: String, val selected: Selection? = null, val confirmed: Boolean = false)

@Serializable
private data class Preview(val selected: Selection, val attached: Boolean)

internal fun Route.browserVisitClaims(
    store: BrowserStore,
    policy: TelegramTrafficPolicy,
    visits: BrowserTableVisits,
) {
    val bridge = GuestVisitBridge(store, policy)
    val limits = MiniAppAbuseProtection()
    for (step in listOf("preview", "claim")) {
        post("/api/auth/web/visit/$step") {
            call.response.header("Cache-Control", "private, no-store")
            store.config.checkSource(call)
            enforceMiniAppRateLimit(call, limits.tryAuthPreValidation(call.request.local.remoteHost))
            val request = call.receiveBoundedJson<Claim>(Json, 1024)
            try {
                val adapter = visits.adapter(request.key)
                if (step == "preview") {
                    val device = store.config.device(call)
                    val preview =
                        store.transaction { c ->
                            val actor = c.personal(device, store.now, lock = true, allowGuest = true)
                            c.allowAccount(actor.user, policy)
                            val row = adapter.lockCurrent(c) ?: throw WebDenied("VISIT_UNAVAILABLE", 409)
                            if (row.owner != null && row.owner.value != actor.user) {
                                throw WebDenied(
                                    "VISIT_UNAVAILABLE",
                                    409,
                                )
                            }
                            Preview(Selection(row.venueId, row.visitId, row.participantId), row.owner != null)
                        }
                    call.respond(preview)
                } else {
                    val row = request.selected ?: throw WebDenied("VISIT_UNAVAILABLE", 409)
                    val selected = VisitSelection(row.venueId, row.visitId, row.participantId)
                    bridge.claim(call, adapter, selected, request.confirmed)
                    call.respond(mapOf("attached" to true))
                }
            } catch (e: WebDenied) {
                call.respond(HttpStatusCode.fromValue(e.status), mapOf("code" to e.code))
            }
        }
    }
}
