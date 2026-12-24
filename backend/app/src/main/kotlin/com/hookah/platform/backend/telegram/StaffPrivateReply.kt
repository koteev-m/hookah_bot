package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.miniapp.venue.DutyAccess
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import java.sql.Connection
import java.sql.SQLException
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.coroutineContext

internal const val STAFF_PRIVATE_REPLY = "staffPrivateReply"
internal const val DUTY_REQUIRED = "Сейчас нет рабочего доступа. Проверьте график в кабинете заведения."
internal val staffReplyMethods = setOf("sendMessage", "editMessageText", "sendPhoto", "sendDocument")

// One context per inbound update, including a group button that opens a private dialog.
// Staff-chat posts and notifications to a different person (e.g. a guest) keep their own scope.
internal class StaffReplyScope(val actor: User?) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<StaffReplyScope>

    var denial: String? = null
    var grant: StaffReplyGrant? = null

    fun grantFor(
        chatId: Long,
        method: String,
    ): StaffReplyGrant? =
        grant?.takeIf { chatId > 0 && chatId == actor?.telegramSubject && method in staffReplyMethods }
}

internal suspend fun VenueAccessRepository.botRole(
    userId: Long,
    venueId: Long,
    readOnly: Boolean = false,
): VenueRole? {
    val scope = coroutineContext[StaffReplyScope]
    if (scope != null && scope.actor?.id != userId) return null
    val duty =
        try {
            duty(userId, venueId)
        } catch (_: DatabaseUnavailableException) {
            null
        } catch (_: SQLException) {
            null
        }
    scope?.grant = null
    if (duty == null) {
        scope?.denial = "Не удалось проверить смену. Повторите действие позже."
        return null
    }
    val role = duty.actorRole ?: return null
    val allowed = if (readOnly) duty.canRead else duty.canWork
    if (!allowed) {
        scope?.denial = DUTY_REQUIRED
        return null
    }
    scope?.denial = null
    scope?.grant = StaffReplyGrant(userId, venueId, duty.version, readOnly)
    return role
}

@Serializable
internal data class StaffReplyGrant(
    val userId: Long,
    val venueId: Long,
    val version: String,
    val readOnly: Boolean,
) {
    fun permits(
        connection: Connection,
        chatId: Long,
    ): Boolean {
        if (chatId <= 0) return false
        val linked =
            connection.rows(
                "SELECT 1 FROM users WHERE telegram_user_id=? AND telegram_subject=?",
                userId, chatId,
            ) { true }.singleOrNull() == true
        if (!linked) return false
        val current = DutyAccess.read(connection, userId, venueId)
        // A reply is explicitly requested, even when a manager can view but has alerts muted.
        // Changing shift, venue mode or membership invalidates the original delivery permanently.
        return current.version == version && (if (readOnly) current.canRead else current.canWork)
    }
}

@Serializable
internal data class StaffPrivateReply(
    val grant: StaffReplyGrant,
    val method: String,
    val payload: JsonObject,
)
