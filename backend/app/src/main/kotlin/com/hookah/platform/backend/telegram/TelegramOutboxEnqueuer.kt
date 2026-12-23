package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.identity.isBrowserUserId
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection

internal const val GUEST_MENU_PHOTO_METHOD = "guestMenuPhoto"
internal const val GUEST_TEARDOWN_MENU_METHOD = "guestTeardownMenu"

enum class TelegramOutboxEnqueueOutcome {
    ENQUEUED,
    SKIPPED_TRAFFIC_POLICY,
}

class TelegramOutboxEnqueuer(
    private val repository: TelegramOutboxRepository,
    private val json: Json,
    private val trafficPolicy: TelegramTrafficPolicy,
    private val maintenancePolicy: StagingMaintenancePolicy = StagingMaintenancePolicy.off(),
) {
    suspend fun enqueueSendMessage(
        chatId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        parseMode: String? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome {
        // Some notification producers still pass the historical user key. Resolve a
        // reserved browser key before policy checks and before serializing the envelope.
        val recipient = if (chatId.isBrowserUserId()) repository.browserRecipient(chatId) else chatId
        if (recipient == null || !allowsOutboundChat(recipient)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildSendMessagePayload(json, recipient, text, replyMarkup, parseMode)
        return repository
            .enqueue(
                chatId = recipient,
                method = "sendMessage",
                payloadJson = json.encodeToString(SendMessagePayload.serializer(), payload),
                dedupeKey = dedupeKey,
            ).toEnqueueOutcome()
    }

    suspend fun enqueueGuestTeardownMenu(
        chatId: Long,
        text: String,
        markup: ReplyMarkup,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        val payload = buildSendMessagePayload(json, chatId, text, markup)
        return repository.enqueue(
            chatId,
            GUEST_TEARDOWN_MENU_METHOD,
            json.encodeToString(SendMessagePayload.serializer(), payload),
        ).toEnqueueOutcome()
    }

    suspend fun enqueueVenueSendMessage(
        venueId: Long,
        chatId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        parseMode: String? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildSendMessagePayload(json, chatId, text, replyMarkup, parseMode)
        return repository
            .enqueueForVenue(
                venueId = venueId,
                chatId = chatId,
                method = "sendMessage",
                payloadJson = json.encodeToString(SendMessagePayload.serializer(), payload),
                dedupeKey = dedupeKey,
            ).toEnqueueOutcome()
    }

    fun enqueueBookingSendMessageInTransaction(
        connection: Connection,
        chatId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        parseMode: String? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome =
        enqueueWorkflowSendMessageInTransaction(connection, chatId, text, replyMarkup, parseMode, dedupeKey)

    internal fun enqueueWorkflowSendMessageInTransaction(
        connection: Connection,
        chatId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        parseMode: String? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome {
        val recipient =
            if (chatId.isBrowserUserId()) {
                connection.prepareStatement("SELECT telegram_subject FROM users WHERE telegram_user_id=?").use { stmt ->
                    stmt.setLong(1, chatId)
                    stmt.executeQuery().use { rows ->
                        if (rows.next()) rows.getLong(1).takeIf { it > 0 } else null
                    }
                }
            } else {
                chatId
            }
        if (recipient == null || !allowsOutboundChat(recipient)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildSendMessagePayload(json, recipient, text, replyMarkup, parseMode)
        return repository
            .enqueueStrictBookingOnConnection(
                connection = connection,
                chatId = recipient,
                method = "sendMessage",
                payloadJson = json.encodeToString(SendMessagePayload.serializer(), payload),
                dedupeKey = dedupeKey,
            ).toEnqueueOutcome()
    }

    fun enqueueCheckoutReceiptInTransaction(
        connection: Connection,
        chatId: Long,
        text: String,
        dedupeKey: String,
    ): TelegramOutboxEnqueueOutcome =
        enqueueBookingSendMessageInTransaction(
            connection,
            chatId,
            text,
            dedupeKey = dedupeKey,
        )

    fun enqueueVenueBookingSendMessageInTransaction(
        connection: Connection,
        venueId: Long,
        chatId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        parseMode: String? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildSendMessagePayload(json, chatId, text, replyMarkup, parseMode)
        return repository
            .enqueueStrictVenueBookingOnConnection(
                connection = connection,
                venueId = venueId,
                chatId = chatId,
                method = "sendMessage",
                payloadJson = json.encodeToString(SendMessagePayload.serializer(), payload),
                dedupeKey = dedupeKey,
            ).toEnqueueOutcome()
    }

    suspend fun enqueueEditMessageText(
        chatId: Long,
        messageId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildEditMessageTextPayload(json, chatId, messageId, text, replyMarkup)
        return repository
            .enqueue(
                chatId = chatId,
                method = "editMessageText",
                payloadJson = json.encodeToString(EditMessageTextPayload.serializer(), payload),
                dedupeKey = dedupeKey,
            ).toEnqueueOutcome()
    }

    suspend fun enqueueVenueEditMessageText(
        venueId: Long,
        chatId: Long,
        messageId: Long,
        text: String,
        replyMarkup: ReplyMarkup? = null,
        dedupeKey: String? = null,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildEditMessageTextPayload(json, chatId, messageId, text, replyMarkup)
        return repository
            .enqueueForVenue(
                venueId = venueId,
                chatId = chatId,
                method = "editMessageText",
                payloadJson = json.encodeToString(EditMessageTextPayload.serializer(), payload),
                dedupeKey = dedupeKey,
            ).toEnqueueOutcome()
    }

    suspend fun enqueueVenueInfo(
        chatId: Long,
        venueId: Long,
        sectionId: Long,
        mediaId: Long?,
        last: Boolean,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId) || chatId <= 0) return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        return repository.enqueue(
            chatId,
            "venueInfo",
            json.encodeToString(
                VenueInfoDelivery.serializer(),
                VenueInfoDelivery(venueId, sectionId, mediaId, last),
            ),
        ).toEnqueueOutcome()
    }

    internal suspend fun enqueueGuestMenuPhoto(
        chatId: Long,
        delivery: GuestMenuPhotoDelivery,
    ) {
        if (!allowsOutboundChat(chatId) || chatId <= 0) return
        repository.enqueue(
            chatId,
            GUEST_MENU_PHOTO_METHOD,
            json.encodeToString(GuestMenuPhotoDelivery.serializer(), delivery),
        )
    }

    suspend fun enqueueSendPhoto(
        chatId: Long,
        photo: String,
        caption: String? = null,
        replyMarkup: ReplyMarkup? = null,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildSendPhotoPayload(json, chatId, photo, caption, replyMarkup)
        return repository
            .enqueue(
                chatId = chatId,
                method = "sendPhoto",
                payloadJson = json.encodeToString(SendPhotoPayload.serializer(), payload),
            ).toEnqueueOutcome()
    }

    suspend fun enqueueSendDocument(
        chatId: Long,
        document: String,
        caption: String? = null,
        replyMarkup: ReplyMarkup? = null,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload = buildSendDocumentPayload(json, chatId, document, caption, replyMarkup)
        return repository
            .enqueue(
                chatId = chatId,
                method = "sendDocument",
                payloadJson = json.encodeToString(SendDocumentPayload.serializer(), payload),
            ).toEnqueueOutcome()
    }

    suspend fun enqueueAnswerCallbackQuery(
        chatId: Long,
        callbackQueryId: String,
        text: String? = null,
        showAlert: Boolean = false,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload: JsonObject =
            buildJsonObject {
                put("callback_query_id", callbackQueryId)
                text?.takeIf { it.isNotBlank() }?.let { put("text", it) }
                if (showAlert) {
                    put("show_alert", true)
                }
            }
        return repository
            .enqueue(
                chatId = chatId,
                method = "answerCallbackQuery",
                payloadJson = json.encodeToString(JsonObject.serializer(), payload),
            ).toEnqueueOutcome()
    }

    suspend fun enqueueVenueAnswerCallbackQuery(
        venueId: Long,
        chatId: Long,
        callbackQueryId: String,
        text: String? = null,
        showAlert: Boolean = false,
    ): TelegramOutboxEnqueueOutcome {
        if (!allowsOutboundChat(chatId)) {
            return TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }
        val payload: JsonObject =
            buildJsonObject {
                put("callback_query_id", callbackQueryId)
                text?.takeIf { it.isNotBlank() }?.let { put("text", it) }
                if (showAlert) {
                    put("show_alert", true)
                }
            }
        return repository
            .enqueueForVenue(
                venueId = venueId,
                chatId = chatId,
                method = "answerCallbackQuery",
                payloadJson = json.encodeToString(JsonObject.serializer(), payload),
            ).toEnqueueOutcome()
    }

    private fun Boolean.toEnqueueOutcome(): TelegramOutboxEnqueueOutcome =
        if (this) {
            TelegramOutboxEnqueueOutcome.ENQUEUED
        } else {
            TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY
        }

    private fun allowsOutboundChat(chatId: Long): Boolean =
        trafficPolicy.allowsOutboundChat(chatId) && maintenancePolicy.allowsOutboundChat(chatId)
}

@kotlinx.serialization.Serializable
internal data class VenueInfoDelivery(val venueId: Long, val sectionId: Long, val mediaId: Long?, val last: Boolean)

@kotlinx.serialization.Serializable
internal data class GuestMenuPhotoDelivery(
    val venueId: Long,
    val tableId: Long,
    val sessionId: Long?,
    val generation: Long,
    val actor: Long,
    val itemId: Long,
    val photoId: String,
    val expiresAtEpochSeconds: Long,
)
