package com.hookah.platform.backend.telegram

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class TelegramUpdate(
    @SerialName("update_id") val updateId: Long,
    val message: Message? = null,
    @SerialName("callback_query") val callbackQuery: CallbackQuery? = null,
)

@Serializable
data class Message(
    @SerialName("message_id") val messageId: Long,
    val chat: Chat,
    @SerialName("from") val fromUser: User? = null,
    val text: String? = null,
    val caption: String? = null,
    val photo: List<PhotoSize>? = null,
    val document: Document? = null,
    @SerialName("web_app_data") val webAppData: WebAppData? = null,
)

@Serializable
data class PhotoSize(
    @SerialName("file_id") val fileId: String,
    @SerialName("file_unique_id") val fileUniqueId: String? = null,
    val width: Int,
    val height: Int,
    @SerialName("file_size") val fileSize: Int? = null,
)

@Serializable
data class Document(
    @SerialName("file_id") val fileId: String,
    @SerialName("file_unique_id") val fileUniqueId: String? = null,
    @SerialName("file_name") val fileName: String? = null,
    @SerialName("mime_type") val mimeType: String? = null,
    @SerialName("file_size") val fileSize: Int? = null,
)

@Serializable
data class Chat(
    val id: Long,
    val type: String,
    val title: String? = null,
)

@Serializable
data class User(
    val id: Long,
    val username: String? = null,
    @SerialName("first_name") val firstName: String? = null,
    @SerialName("last_name") val lastName: String? = null,
) {
    // Only set on a per-delivery copy by the transactional sender lookup. Never read from the wire.
    @kotlinx.serialization.Transient
    internal var identity: com.hookah.platform.backend.identity.TelegramIdentity? = null

    internal val telegramSubject: Long get() = identity?.telegramId?.value ?: id

    internal fun asActor(): User {
        val resolved = identity ?: return this
        return copy(id = resolved.userId.value).also { it.identity = resolved }
    }
}

@Serializable
data class WebAppData(
    val data: String,
)

@Serializable
data class CallbackQuery(
    val id: String,
    val from: User,
    val message: Message? = null,
    val data: String? = null,
)

@Serializable
sealed interface ReplyMarkup

@Serializable
data class ReplyKeyboardMarkup(
    val keyboard: List<List<KeyboardButton>>,
    @SerialName("resize_keyboard") val resizeKeyboard: Boolean = true,
    @SerialName("one_time_keyboard") val oneTimeKeyboard: Boolean = false,
) : ReplyMarkup

@Serializable
data class ReplyKeyboardRemove(
    @SerialName("remove_keyboard") val removeKeyboard: Boolean,
    val selective: Boolean = false,
) : ReplyMarkup

@Serializable
data class KeyboardButton(
    val text: String,
    @SerialName("web_app") val webApp: WebAppInfo? = null,
)

@Serializable
data class WebAppInfo(
    val url: String,
)

@Serializable
data class InlineKeyboardMarkup(
    @SerialName("inline_keyboard") val inlineKeyboard: List<List<InlineKeyboardButton>>,
) : ReplyMarkup

@Serializable
data class InlineKeyboardButton(
    val text: String,
    @SerialName("callback_data") val callbackData: String? = null,
    val url: String? = null,
    @SerialName("web_app") val webApp: WebAppInfo? = null,
    @SerialName("copy_text") val copyText: CopyTextButton? = null,
)

@Serializable
data class CopyTextButton(
    val text: String,
)

@Serializable
data class MessageId(
    @SerialName("message_id") val messageId: Long,
)

@Serializable
data class ChatMember(
    val user: User,
    val status: String,
)
