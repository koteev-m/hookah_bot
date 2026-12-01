package com.hookah.platform.backend.telegram

import java.time.Instant
import java.util.UUID

internal const val TABLE_QR_CONFIRM_PREFIX = "owner_table_qr_confirm:"
internal const val TABLE_QR_CANCEL_PREFIX = "owner_table_qr_cancel:"

internal class TableQrReissueConfirmations {
    class Pending(
        val reference: String,
        val venueId: Long,
        val tableId: Long,
        val expectedToken: String?,
        val expiresAt: Instant,
    )

    // One prompt per actor/chat. Restart or eviction leaves the existing QR usable.
    private val prompts = LinkedHashMap<Pair<Long, Long>, Pending>()

    @Synchronized
    fun offer(
        actorId: Long,
        chatId: Long,
        venueId: Long,
        tableId: Long,
        expectedToken: String?,
        now: Instant,
    ): String {
        prompts.entries.removeIf { !it.value.expiresAt.isAfter(now) }
        val key = actorId to chatId
        prompts.remove(key)
        if (prompts.size >= MAX_PROMPTS) prompts.remove(prompts.keys.first())
        val reference = UUID.randomUUID().toString()
        prompts[key] = Pending(reference, venueId, tableId, expectedToken, now.plusSeconds(300))
        return reference
    }

    @Synchronized
    fun consume(
        actorId: Long,
        chatId: Long,
        reference: String,
        now: Instant,
    ): Pending? {
        val key = actorId to chatId
        val pending = prompts[key] ?: return null
        if (!pending.expiresAt.isAfter(now)) {
            prompts.remove(key)
            return null
        }
        return if (pending.reference == reference) prompts.remove(key) else null
    }

    private companion object {
        const val MAX_PROMPTS = 1024
    }
}
