package com.hookah.platform.backend.telegram.db

import com.hookah.platform.backend.miniapp.venue.DutyAccess
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.seating.instant
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.timeNotice
import com.hookah.platform.backend.telegram.TelegramCallResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.time.Duration
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource

internal const val DUTY_NOTICE = "staffDutyNotice"
private val lifetime = Duration.ofHours(24)

@Serializable
private data class Notice(
    val venue: Long,
    val user: Long,
    val consent: String,
    val event: Long? = null,
    val episode: String? = null,
) {
    val key get() = "duty:$venue:$user:" + (event?.toString() ?: episode)
}

private data class Target(val chat: Long, val notice: Notice)

// The committed event journal is the source. Delivery must work with every client closed.
// Outbox entries contain references only. No hours, free text or employee names go to Telegram.
internal class DutyDelivery(
    private val source: DataSource?,
    private val allowed: (Long) -> Boolean,
    private val enqueue: (Connection, Long, String, String, String?) -> Unit,
) {
    suspend fun prepare(now: Instant) =
        withContext(Dispatchers.IO) {
            val ds = source ?: return@withContext
            ds.connection.use { c ->
                val events =
                    c.rows(
                        """
                        SELECT e.venue_id,e.id,m.user_id,m.duty_telegram_since,u.telegram_subject
                        FROM staff_time_events e
                        JOIN venue_members m ON m.venue_id=e.venue_id AND m.user_id<>e.actor_id
                          AND ((e.kind='REPORT' AND m.role='OWNER') OR (e.kind<>'REPORT' AND m.user_id=e.subject_id))
                        JOIN users u ON u.telegram_user_id=m.user_id AND u.telegram_subject=m.duty_telegram_subject
                        JOIN venues v ON v.id=m.venue_id AND v.status<>'DELETED'
                        WHERE e.occurred_at>? AND e.occurred_at<=? AND e.occurred_at>m.duty_telegram_since
                          AND e.kind<>'STOP'
                          AND NOT EXISTS (SELECT 1 FROM telegram_outbox o
                            WHERE o.dedupe_key=CONCAT('duty:',e.venue_id,':',m.user_id,':',e.id))
                        ORDER BY e.id
                        """.trimIndent(),
                        now.minus(lifetime),
                        now,
                    ) { r ->
                        Target(
                            r.getLong(5),
                            Notice(
                                r.getLong(1),
                                r.getLong(3),
                                checkNotNull(r.instant("duty_telegram_since")).toString(),
                                event = r.getLong(2),
                            ),
                        )
                    }
                c.autoCommit = false
                try {
                    for (target in events) {
                        queue(c, target)
                    }
                    c.commit()
                    val venues =
                        c.rows(
                            """
                            SELECT v.id FROM venues v WHERE v.duty_unattended_key IS NOT NULL OR
                            (v.duty_epoch IS NOT NULL AND v.status<>'DELETED' AND EXISTS
                                (SELECT 1 FROM venue_members m WHERE m.venue_id=v.id AND m.role='OWNER'
                                    AND m.duty_telegram_subject IS NOT NULL AND m.duty_telegram_since IS NOT NULL)
                                AND (EXISTS (SELECT 1 FROM staff_calls x WHERE x.venue_id=v.id AND x.status='NEW')
                                OR EXISTS (SELECT 1 FROM orders a JOIN order_batches b ON b.order_id=a.id
                                    WHERE a.venue_id=v.id AND a.status='ACTIVE' AND b.status='NEW')))
                            ORDER BY v.id
                            """.trimIndent(),
                        ) { it.getLong(1) }
                    for (venue in venues) {
                        episode(c, venue, now)
                        c.commit()
                    }
                } finally {
                    c.rollback()
                }
            }
        }

    private fun queue(
        c: Connection,
        target: Target,
    ) {
        if (target.chat > 0 && allowed(target.chat)) {
            enqueue(c, target.chat, DUTY_NOTICE, Json.encodeToString(target.notice), target.notice.key)
        }
    }

    private fun episode(
        c: Connection,
        venue: Long,
        now: Instant,
    ) {
        val existing =
            c.rows("SELECT duty_unattended_key FROM venues WHERE id=? FOR UPDATE", venue) {
                it.getString(1)
            }.singleOrNull()
        // An episode ends when the operational condition clears, not when delivery is muted.
        if (existing != null) {
            val owner =
                c.rows("SELECT user_id FROM venue_members WHERE venue_id=? AND role='OWNER'", venue) {
                    it.getLong(1)
                }.firstOrNull()
            if (owner == null || !DutyAccess.read(c, owner, venue, now).unattended(c, now)) {
                c.write("UPDATE venues SET duty_unattended_key=NULL WHERE id=?", venue)
            }
            return
        }
        val owners =
            c.rows(
                "SELECT m.user_id,u.telegram_subject,m.duty_telegram_since FROM venue_members m " +
                    "JOIN users u ON m.user_id=u.telegram_user_id AND u.telegram_subject=m.duty_telegram_subject " +
                    "WHERE m.venue_id=? AND m.role='OWNER' AND m.duty_telegram_since IS NOT NULL",
                venue,
            ) { r ->
                Target(
                    r.getLong(2),
                    Notice(venue, r.getLong(1), checkNotNull(r.instant("duty_telegram_since")).toString()),
                )
            }
        val owner = owners.firstOrNull() ?: return
        if (waiting(c, DutyAccess.read(c, owner.notice.user, venue, now), now)) {
            val key = UUID.randomUUID().toString()
            c.write("UPDATE venues SET duty_unattended_key=? WHERE id=?", key, venue)
            for (target in owners) queue(c, target.copy(notice = target.notice.copy(episode = key)))
        }
    }

    private fun waiting(
        c: Connection,
        access: DutyAccess,
        now: Instant,
    ): Boolean {
        val settings =
            c.rows(
                "SELECT notify_staff_calls_enabled,notify_orders_enabled FROM venue_settings WHERE venue_id=?",
                access.venueId,
            ) { it.getBoolean(1) to it.getBoolean(2) }.singleOrNull()
        return access.unattended(c, now, settings?.first ?: true, settings?.second ?: true)
    }

    private fun eventText(
        c: Connection,
        n: Notice,
        access: DutyAccess,
        now: Instant,
    ): String? {
        val id = n.event ?: return null
        // Only the most recent state in each family can be useful. A report supersedes
        // a correction, and a decision supersedes the report even across devices.
        return c.rows(
            """
            SELECT e.subject_id,e.kind,e.occurred_at,e.value_start,e.value_end,e.previous_start
            FROM staff_time_events e WHERE e.venue_id=? AND e.id=? AND e.actor_id<>?
              AND e.occurred_at>? AND e.occurred_at<=? AND e.occurred_at>?
              AND NOT EXISTS (
                SELECT 1 FROM staff_time_events t WHERE t.venue_id=e.venue_id AND t.id>e.id
                  AND (t.shift_id=e.shift_id OR
                    (e.shift_id IS NULL AND t.extra_id=COALESCE(e.extra_id,e.id)))
                  AND ((e.kind IN ('ASSIGN','CHANGE','CANCEL') AND t.kind IN ('ASSIGN','CHANGE','CANCEL','STOP'))
                    OR (e.kind IN ('REPORT','CORRECT','RESOLVE') AND t.kind IN ('REPORT','CORRECT','RESOLVE'))))
            """.trimIndent(),
            n.venue,
            id,
            n.user,
            now.minus(lifetime),
            now,
            Instant.parse(n.consent),
        ) { r ->
            val kind = r.getString("kind")
            val own = r.getLong("subject_id") == n.user
            when {
                kind == "REPORT" && !own && access.actorRole == VenueRole.OWNER ->
                    "В табеле есть новое расхождение. Откройте записи без решения."
                !own || kind == "REPORT" || kind == "STOP" -> null
                kind in setOf("ASSIGN", "CHANGE", "CANCEL") && checkNotNull(r.instant("value_end")) <= now -> null
                else -> {
                    val date =
                        (r.instant("value_start") ?: r.instant("previous_start"))?.atZone(
                            access.zone,
                        )?.toLocalDate()
                    val title = timeNotice(kind, checkNotNull(r.instant("occurred_at"))).message
                    title + (date?.let { " · $it" } ?: "") + ". Подробнее в графике и табеле."
                }
            }
        }.singleOrNull()
    }

    private fun render(
        c: Connection,
        n: Notice,
        chat: Long,
        now: Instant,
    ): JsonObject? {
        if (chat <= 0 || !allowed(chat)) return null
        val lock = if (c.metaData.databaseProductName == "PostgreSQL") "FOR SHARE" else "FOR UPDATE"
        val venue =
            c.rows("SELECT name,duty_unattended_key FROM venues WHERE id=? AND status<>'DELETED' $lock", n.venue) {
                it.getString(1) to it.getString(2)
            }.singleOrNull() ?: return null
        val consent =
            c.rows(
                "SELECT m.duty_telegram_since FROM venue_members m JOIN users u ON u.telegram_user_id=m.user_id " +
                    "WHERE m.venue_id=? AND m.user_id=? AND u.telegram_subject=? AND m.duty_telegram_subject=? $lock",
                n.venue, n.user, chat, chat,
            ) { it.instant("duty_telegram_since") }.singleOrNull() ?: return null
        if (consent.toString() != n.consent) return null
        val access = DutyAccess.read(c, n.user, n.venue, now)
        if (access.actorRole == null) return null
        val text =
            if (n.episode != null) {
                if (n.episode != venue.second || n.event != null || !waiting(c, access, now)) return null
                "Ждут заказы или вызовы. По данным системы нет сотрудников с рабочим доступом. Проверьте график."
            } else {
                eventText(c, n, access, now) ?: return null
            }
        return buildJsonObject {
            put("chat_id", chat)
            put("text", venue.first.take(120) + "\n" + text)
        }
    }

    // Persist the transport boundary before sending. A lost success response is ambiguous,
    // so a recovered claim must not deliver a second copy. Only an explicit 429 permits retry.
    suspend fun dispatch(
        message: TelegramOutboxMessage,
        now: () -> Instant,
        send: suspend (JsonObject) -> TelegramCallResult,
    ): TelegramCallResult? =
        withContext(Dispatchers.IO) {
            val ds = checkNotNull(source)
            val n = Json.decodeFromString<Notice>(message.payloadJson)
            ds.connection.use { c ->
                if (message.reminderDispatchStarted) return@withContext TelegramCallResult.TrafficDenied
                val claimed =
                    c.write(
                        "UPDATE telegram_outbox SET processed_at=? WHERE id=? AND attempts=? AND status='SENDING' " +
                            "AND processed_at IS NULL AND method=? AND chat_id=? AND dedupe_key=?",
                        now(),
                        message.id,
                        message.attempts,
                        DUTY_NOTICE,
                        message.chatId,
                        n.key,
                    )
                if (claimed != 1) return@withContext null
                c.autoCommit = false
                try {
                    val body =
                        render(c, n, message.chatId, now())
                            ?: return@withContext TelegramCallResult.TrafficDenied
                    val result = send(body)
                    // Only the worker may clear the marker, atomically with a fenced retry.
                    c.commit()
                    result
                } finally {
                    c.rollback()
                }
            }
        }
}
