package com.hookah.platform.backend.identity

/** Stable domain key. The V1 SQL column retains its historical name to preserve foreign keys. */
@JvmInline
value class UserId(val value: Long)

@JvmInline
value class TelegramUserId(val value: Long)

@JvmInline
value class ChatId(val value: Long)

// This range is reserved for browser accounts. Telegram subjects fit in 52 bits.
internal const val BROWSER_USER_ID_BASE = 1L shl 52

internal fun Long.isBrowserUserId(): Boolean = this in BROWSER_USER_ID_BASE until (1L shl 53)

/** Constructed only from a verified external identity and a matching database binding. */
internal class TelegramIdentity private constructor(
    val userId: UserId,
    val telegramId: TelegramUserId,
) {
    fun privateChat(): ChatId = ChatId(telegramId.value)

    companion object {
        fun linked(
            userId: UserId,
            telegramId: TelegramUserId,
        ): TelegramIdentity? {
            if (telegramId.value !in 1 until BROWSER_USER_ID_BASE) return null
            if (userId.value != telegramId.value && !userId.value.isBrowserUserId()) return null
            return TelegramIdentity(userId, telegramId)
        }
    }
}
