package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.metrics.AppMetrics
import com.hookah.platform.backend.telegram.db.DUTY_NOTICE
import com.hookah.platform.backend.telegram.db.TelegramOutboxMessage
import com.hookah.platform.backend.telegram.db.TelegramOutboxRepository
import com.hookah.platform.backend.telegram.db.TelegramOutboxStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.slf4j.LoggerFactory
import java.time.Duration
import java.time.Instant
import kotlin.math.min
import kotlin.math.pow

class TelegramOutboxWorker(
    private val repository: TelegramOutboxRepository,
    private val apiClientProvider: () -> TelegramApiClient?,
    private val json: Json,
    private val rateLimiter: TelegramRateLimiter,
    private val config: TelegramOutboxConfig,
    private val scope: CoroutineScope,
    private val nowProvider: () -> Instant = Instant::now,
    private val metrics: AppMetrics? = null,
    private val recipientLocks: TelegramRecipientLockRegistry = TelegramRecipientLockRegistry(),
    private val hasGuestBinding: suspend (Long) -> Boolean = { true },
    private val canDispatch: () -> Boolean = { true },
    private val checkoutNotifications: GuestCheckoutNotifications? = null,
    private val venueInfoDispatch: (
        suspend (TelegramOutboxMessage, JsonElement, TelegramApiClient) -> TelegramCallResult
    )? = null,
    private val guestMenuPhotoDispatch: (
        suspend (TelegramOutboxMessage, JsonElement, TelegramApiClient) -> TelegramCallResult
    )? = null,
    private val dutyNotifications: Boolean = false,
) {
    private var nextDutyScan = Instant.MIN
    private val logger = LoggerFactory.getLogger(TelegramOutboxWorker::class.java)

    fun start(): Job =
        scope.launch {
            while (isActive) {
                try {
                    processOnce()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    logWorkerException("tick", e)
                }
                delay(config.pollIntervalMillis)
            }
        }

    suspend fun processOnce() {
        if (!canDispatch()) return
        try {
            checkoutNotifications?.recoverPrepared()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logWorkerException("recover guest checkouts", e)
        }
        val now = nowProvider()
        if (dutyNotifications && now >= nextDutyScan && canDispatch()) {
            nextDutyScan = now.plusSeconds(30)
            try {
                repository.dutyDelivery.prepare(now)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                logWorkerException("personal notices", e)
            }
        }
        val batch =
            try {
                repository.claimBatch(
                    limit = config.batchSize,
                    now = now,
                    visibilityTimeout = Duration.ofSeconds(config.visibilityTimeoutSeconds),
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                logWorkerException("claim", e)
                return
            }
        if (batch.isEmpty()) return

        for (message in batch) {
            try {
                recipientLocks.withRecipientLock(message.chatId) {
                    if (canDispatch()) processMessage(message) else releaseUnsent(message)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (message.method == DUTY_NOTICE) {
                    // Leave the claim to expire. A committed start marker prevents another send.
                    continue
                } else if (message.bookingReminderId != null) {
                    markFailed(message, "BOOKING_REMINDER_DELIVERY_UNKNOWN")
                } else {
                    scheduleRetry(message, "Telegram outbox processing exception", null)
                }
            }
        }
    }

    private suspend fun releaseUnsent(message: TelegramOutboxMessage) {
        try {
            repository.releaseUnsent(message)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // The visibility timeout still recovers this claim after a database outage.
            logWorkerException("release unsent claim", e)
        }
    }

    private suspend fun processMessage(message: TelegramOutboxMessage) {
        if (message.method == DUTY_NOTICE && message.reminderDispatchStarted) {
            markFailed(message, "PERSONAL_NOTICE_DELIVERY_UNCONFIRMED")
            return
        }
        if (message.bookingReminderId != null && message.reminderDispatchStarted) {
            markFailed(message, "BOOKING_REMINDER_DELIVERY_UNKNOWN")
            return
        }
        val payload =
            runCatching { json.decodeFromString<JsonElement>(message.payloadJson) }
                .getOrElse {
                    rejectLocalValidation(message, LocalValidationFailure.MALFORMED_JSON)
                    return
                }
        if (message.method == GUEST_CHECKOUT_STAFF_METHOD) {
            val notices = checkoutNotifications ?: return
            val notice = json.decodeFromJsonElement(GuestCheckoutStaffNotice.serializer(), payload)
            if (notices.publishStaff(message.chatId, notice)) {
                repository.markSent(message.id, nowProvider())
            } else {
                scheduleRetry(message, "Staff checkout outbox enqueue failed", null)
            }
            return
        }
        val staffReply =
            if (message.method == STAFF_PRIVATE_REPLY) {
                runCatching { json.decodeFromJsonElement(StaffPrivateReply.serializer(), payload) }
                    .getOrNull()
                    ?.takeIf { it.method in staffReplyMethods && message.chatId > 0 }
                    ?: return rejectLocalValidation(message, LocalValidationFailure.INVALID_ENVELOPE)
            } else {
                null
            }
        val apiClient = apiClientProvider()
        if (apiClient == null) {
            scheduleRetry(message, "Telegram API client unavailable", null)
            return
        }
        if (staffReply?.method == "sendMessage" || message.method == DUTY_NOTICE ||
            message.method in setOf("sendMessage", "venueInfo", GUEST_TEARDOWN_MENU_METHOD, GUEST_MENU_PHOTO_METHOD)
        ) {
            rateLimiter.awaitPermit(message.chatId)
        }
        if ((message.staffOrderRadar && message.staffLiveOrderId == null) ||
            !repository.isRecipientAuthorized(message.chatId, message.staffLiveOrderId)
        ) {
            rejectLocalValidation(message, LocalValidationFailure.RECIPIENT_NOT_AUTHORIZED)
            return
        }

        if (!canDispatch()) return releaseUnsent(message)
        if (message.method == DUTY_NOTICE) {
            val result =
                repository.dutyDelivery.dispatch(message, nowProvider) { body ->
                    if (!canDispatch()) {
                        TelegramCallResult.TrafficDenied
                    } else {
                        apiClient.dispatchOutbox(message.chatId, "sendMessage", body)
                    }
                } ?: return
            when (result) {
                is TelegramCallResult.Success -> markSent(message, result)
                is TelegramCallResult.Failure ->
                    if (result.errorCode == 429) {
                        handleFailure(message, result)
                    } else {
                        markFailed(message, "PERSONAL_NOTICE_DELIVERY_UNCONFIRMED")
                    }
                TelegramCallResult.TrafficDenied -> markFailed(message, "PERSONAL_NOTICE_OBSOLETE", false)
            }
            return
        }
        if (message.method == GUEST_TEARDOWN_MENU_METHOD && hasGuestBinding(message.chatId)) {
            markSent(message, TelegramCallResult.Success(responseJson = null))
            return
        }
        var dispatchedMessage = message
        val result =
            try {
                if (staffReply != null) {
                    if (!repository.permitsStaffReply(message.chatId, staffReply.grant)) {
                        return rejectLocalValidation(message, LocalValidationFailure.RECIPIENT_NOT_AUTHORIZED)
                    }
                    if (!canDispatch()) return releaseUnsent(message)
                    dispatchedMessage = message.copy(method = staffReply.method)
                    apiClient.dispatchOutbox(message.chatId, staffReply.method, staffReply.payload)
                } else if (message.method == "venueInfo") {
                    venueInfoDispatch?.invoke(message, payload, apiClient) ?: TelegramCallResult.TrafficDenied
                } else if (message.method == GUEST_MENU_PHOTO_METHOD) {
                    guestMenuPhotoDispatch?.invoke(message, payload, apiClient) ?: TelegramCallResult.TrafficDenied
                } else if (message.bookingReminderId != null) {
                    repository.dispatchClaimedBookingReminder(message, nowProvider) { bookingId, text ->
                        try {
                            val keyboard =
                                TelegramKeyboards.inlineBookingReminderActions(bookingId, message.bookingReminderId)
                            val markup = json.encodeToJsonElement(InlineKeyboardMarkup.serializer(), keyboard)
                            val content = payload.jsonObject + ("text" to JsonPrimitive(text))
                            val updatedPayload = JsonObject(content + ("reply_markup" to markup))
                            if (canDispatch()) {
                                apiClient.dispatchOutbox(message.chatId, message.method, updatedPayload)
                            } else {
                                TelegramCallResult.TrafficDenied
                            }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            TelegramCallResult.Failure(null, null, null)
                        }
                    } ?: return
                } else if (message.chatId < 0 && message.method in setOf("sendMessage", "editMessageText")) {
                    repository.dispatchClaimedStaffMessage(message) { canonicalMessageId ->
                        val cardPayload =
                            if (canonicalMessageId != null && payload is JsonObject) {
                                JsonObject(payload + ("message_id" to JsonPrimitive(canonicalMessageId))).also {
                                    dispatchedMessage =
                                        message.copy(method = "editMessageText", payloadJson = it.toString())
                                }
                            } else {
                                payload
                            }
                        apiClient.dispatchOutbox(message.chatId, dispatchedMessage.method, cardPayload)
                    } ?: return
                } else {
                    apiClient.dispatchOutbox(
                        message.chatId,
                        if (message.method == GUEST_TEARDOWN_MENU_METHOD) "sendMessage" else message.method,
                        payload,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (message.bookingReminderId != null) {
                    markFailed(message, "BOOKING_REMINDER_DELIVERY_UNKNOWN")
                } else {
                    scheduleRetry(message, "Telegram API dispatch exception", null)
                }
                return
            }

        when (result) {
            is TelegramCallResult.Success ->
                if (message.bookingReminderId != null) {
                    metrics?.incrementOutboundSendSuccess()
                } else {
                    markSent(dispatchedMessage, result)
                }
            is TelegramCallResult.Failure ->
                if (result.origin == TelegramCallResult.Failure.Origin.LOCAL_ENVELOPE_VALIDATION) {
                    rejectLocalValidation(message, LocalValidationFailure.INVALID_ENVELOPE)
                } else {
                    handleFailure(dispatchedMessage, result)
                }
            TelegramCallResult.TrafficDenied ->
                rejectLocalValidation(message, LocalValidationFailure.TRAFFIC_POLICY_DENIED)
        }
    }

    private suspend fun rejectLocalValidation(
        message: TelegramOutboxMessage,
        failure: LocalValidationFailure,
    ) {
        logger.warn("Telegram outbox local validation failed reason_code={}", failure.name)
        markFailed(
            message = message,
            reason = failure.persistedReason,
            incrementMetric = false,
        )
    }

    private suspend fun handleFailure(
        message: TelegramOutboxMessage,
        result: TelegramCallResult.Failure,
    ) {
        if (message.bookingReminderId != null && result.errorCode == null) {
            markFailed(message, "BOOKING_REMINDER_DELIVERY_UNKNOWN")
            return
        }
        if (message.method == "answerCallbackQuery") {
            markFailed(message, telegramFailureReason(result))
            return
        }
        if (message.method == "editMessageText" && isMessageNotModified(result.description)) {
            markSent(message, TelegramCallResult.Success(responseJson = null), alreadyCurrent = true)
            return
        }
        if (shouldRetry(result.errorCode)) {
            scheduleRetry(
                message,
                telegramFailureReason(result),
                result.retryAfterSeconds,
                result.errorCode,
            )
            return
        }
        if (message.method == "editMessageText" && message.staffLiveOrderId != null) {
            enqueueLiveOrderFallback(message)
        }
        logger.warn(
            "Telegram outbox permanent failure method={} error_code={} retry_after_seconds={}",
            outboxMethodCategory(message.method),
            result.errorCode,
            result.retryAfterSeconds,
        )
        markFailed(message, telegramFailureReason(result))
    }

    private fun shouldRetry(errorCode: Int?): Boolean {
        if (errorCode == null) return true
        if (errorCode == 429) return true
        return errorCode >= 500
    }

    private suspend fun markSent(
        message: TelegramOutboxMessage,
        result: TelegramCallResult.Success,
        alreadyCurrent: Boolean = false,
    ) {
        metrics?.incrementOutboundSendSuccess()
        if (message.method == "sendMessage" && message.staffLiveOrderId != null &&
            !message.staffOrderRadar && result.responseJson != null
        ) {
            rememberLiveOrderMessageId(message, result.responseJson)
        }
        try {
            repository.markSent(
                message.id,
                nowProvider(),
                staffCallNoChange = alreadyCurrent && message.staffCallNotification,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logWorkerException("mark sent", e)
        }
    }

    private suspend fun rememberLiveOrderMessageId(
        message: TelegramOutboxMessage,
        responseJson: JsonElement,
    ) {
        val orderId = message.staffLiveOrderId ?: return
        val messageId =
            runCatching { json.decodeFromJsonElement(MessageId.serializer(), responseJson).messageId }
                .onFailure { throwable ->
                    logWorkerException("live order response decode", throwable)
                }.getOrNull() ?: return
        try {
            repository.updateStaffChatOrderMessageId(
                orderId = orderId,
                chatId = message.chatId,
                messageId = messageId,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logWorkerException("live order message save", e)
        }
    }

    private suspend fun enqueueLiveOrderFallback(message: TelegramOutboxMessage) {
        val orderId = message.staffLiveOrderId ?: return
        val payload =
            runCatching { json.decodeFromString<EditMessageTextPayload>(message.payloadJson) }
                .onFailure { throwable ->
                    logWorkerException("live order fallback decode", throwable)
                }.getOrNull() ?: return
        val fallbackPayload =
            SendMessagePayload(
                chatId = payload.chatId,
                text = payload.text,
                replyMarkup = payload.replyMarkup,
            )
        try {
            repository.enqueueStaffChatOrderFallback(
                sourceEnvelopeId = message.id,
                orderId = orderId,
                chatId = payload.chatId,
                payloadJson = json.encodeToString(SendMessagePayload.serializer(), fallbackPayload),
            )
            logger.warn("Telegram outbox queued live order fallback message")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logWorkerException("live order fallback enqueue", e)
        }
    }

    private fun isMessageNotModified(description: String?): Boolean =
        description
            ?.contains("message is not modified", ignoreCase = true)
            ?: false

    private suspend fun markFailed(
        message: TelegramOutboxMessage,
        reason: String?,
        incrementMetric: Boolean = true,
    ) {
        if (incrementMetric) {
            metrics?.incrementOutboundSendFailed()
        }
        val safeReason = sanitizeTelegramForLog(reason ?: "unknown error")
        try {
            repository.markFailed(
                id = message.id,
                status = TelegramOutboxStatus.FAILED,
                lastError = safeReason,
                processedAt = nowProvider(),
                nextAttemptAt = null,
                expectedAttempts =
                    message.attempts.takeIf {
                        message.bookingReminderId != null || message.method == DUTY_NOTICE
                    },
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logWorkerException("mark failed", e)
        }
    }

    private suspend fun scheduleRetry(
        message: TelegramOutboxMessage,
        reason: String?,
        retryAfterSeconds: Int?,
        errorCode: Int? = null,
    ) {
        val safeReason = sanitizeTelegramForLog(reason ?: "unknown error")
        if (errorCode == 429) {
            metrics?.incrementOutbound429()
        }
        metrics?.incrementOutboundSendFailed()
        if (message.method != GUEST_CHECKOUT_STAFF_METHOD && message.attempts >= config.maxAttempts) {
            markFailed(message, safeReason, incrementMetric = false)
            return
        }

        val backoffSeconds =
            if (errorCode == 429 && retryAfterSeconds != null) {
                maxOf(config.minBackoffSeconds, retryAfterSeconds.toLong())
            } else if (retryAfterSeconds != null) {
                maxOf(config.minBackoffSeconds, retryAfterSeconds.toLong())
            } else {
                computeBackoffSeconds(message.attempts)
            }
        val nextAttemptAt = nowProvider().plusSeconds(backoffSeconds)

        try {
            repository.markFailed(
                id = message.id,
                status = TelegramOutboxStatus.NEW,
                lastError = safeReason,
                processedAt = null,
                nextAttemptAt = nextAttemptAt,
                expectedAttempts =
                    message.attempts.takeIf {
                        message.bookingReminderId != null || message.method == DUTY_NOTICE
                    },
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            logWorkerException("retry scheduling", e)
        }
    }

    private fun computeBackoffSeconds(attempts: Int): Long {
        val multiplier = 2.0.pow(min(attempts, 6))
        val backoff = (config.minBackoffSeconds * multiplier).toLong()
        return backoff.coerceAtMost(config.maxBackoffSeconds)
    }

    private fun telegramFailureReason(result: TelegramCallResult.Failure): String =
        result.errorCode?.let { "Telegram API error code $it" } ?: "Telegram API error"

    private fun outboxMethodCategory(method: String): String =
        method.takeIf {
            it == "sendMessage" ||
                it == "editMessageText" ||
                it == "sendPhoto" ||
                it == "sendDocument" ||
                it == "answerCallbackQuery"
        } ?: "UNKNOWN"

    private fun logWorkerException(
        operation: String,
        throwable: Throwable,
    ) {
        logger.warn(
            "Telegram outbox operation failed operation={} error_type={}",
            operation,
            throwable::class.java.simpleName,
        )
    }

    private enum class LocalValidationFailure(
        val persistedReason: String,
    ) {
        MALFORMED_JSON("Invalid Telegram outbox payload"),
        INVALID_ENVELOPE("Telegram outbox envelope rejected locally"),
        RECIPIENT_NOT_AUTHORIZED("Telegram outbox recipient no longer authorized"),
        TRAFFIC_POLICY_DENIED("Telegram outbox dispatch denied by traffic policy"),
    }
}
