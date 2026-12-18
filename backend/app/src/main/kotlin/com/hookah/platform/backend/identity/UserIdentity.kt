package com.hookah.platform.backend.identity

/** Stable domain key. The V1 SQL column retains its historical name to preserve foreign keys. */
@JvmInline
value class UserId(val value: Long)

@JvmInline
value class TelegramUserId(val value: Long)

@JvmInline
value class ChatId(val value: Long)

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
            // Keep the V158 protocol fail-closed until an independent client is admitted.
            if (telegramId.value <= 0 || userId.value != telegramId.value) return null
            return TelegramIdentity(userId, telegramId)
        }
    }
}
