package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.VenueInfoMediaConflictException
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Clock
import java.time.Duration
import java.util.UUID
import javax.sql.DataSource

internal data class MenuPhotoScope(val venue: Long, val item: Long)

internal data class MenuPhotoUpload(
    val scope: MenuPhotoScope,
    val actor: Long,
    val request: UUID,
    val previous: UUID?,
    val inputDigest: String,
    val file: ValidatedVenueInfoMedia,
)

internal data class MenuPhotoReference(
    val id: UUID,
    val key: String,
    val checksum: String,
    val size: Int,
    val mime: String,
)

internal data class MenuPhotoReservation(val photo: MenuPhotoReference, val fresh: Boolean)

internal class MenuItemPhotoRepository(
    private val dataSource: DataSource?,
    private val audit: AuditLogRepository,
    private val clock: Clock,
) {
    suspend fun requireManaged(
        scope: MenuPhotoScope,
        actor: Long,
    ) = tx { c ->
        authorize(c, scope.venue, actor, lock = false)
        checkItem(c, scope, lock = false)
    }

    suspend fun currentIds(venue: Long): Map<Long, String> =
        tx { c ->
            c.query("SELECT item_id, id FROM menu_item_photos WHERE venue_id=? AND current_slot=1", venue) { rows ->
                buildMap { while (rows.next()) put(rows.getLong(1), rows.getString(2)) }
            }
        }

    suspend fun managed(
        scope: MenuPhotoScope,
        actor: Long,
    ): MenuPhotoReference? =
        tx { c ->
            authorize(c, scope.venue, actor, lock = false)
            checkItem(c, scope, lock = false)
            current(c, scope)
        }

    suspend fun guest(scope: MenuPhotoScope): MenuPhotoReference? =
        tx { c ->
            c.query(
                """
                SELECT p.id, p.object_key, p.checksum_sha256, p.size_bytes, p.mime_type
                $GUEST_CURRENT_PHOTO_VISIBILITY
                  AND p.venue_id=? AND p.item_id=?
                """,
                scope.venue,
                scope.item,
            ) { if (it.next()) it.reference() else null }
        }

    suspend fun guestIds(scopes: List<MenuPhotoScope>): Map<MenuPhotoScope, String> {
        if (scopes.isEmpty()) return emptyMap()
        val placeholders = scopes.joinToString(",") { "(?,?)" }
        val parameters = scopes.flatMap { listOf(it.venue, it.item) }.toTypedArray()
        return tx { c ->
            c.query(
                """
                SELECT p.venue_id, p.item_id, p.id
                $GUEST_CURRENT_PHOTO_VISIBILITY
                  AND (p.venue_id, p.item_id) IN ($placeholders)
                """,
                *parameters,
            ) { rows ->
                buildMap {
                    while (rows.next()) {
                        put(MenuPhotoScope(rows.getLong(1), rows.getLong(2)), rows.getString(3))
                    }
                }
            }
        }
    }

    suspend fun reserve(upload: MenuPhotoUpload): MenuPhotoReservation =
        tx { c ->
            val (scope, actor, request, previous, inputDigest, file) = upload
            authorize(c, scope.venue, actor)
            checkItem(c, scope, lock = true)
            val replay =
                c.query(
                    """
                    SELECT * FROM menu_item_photos
                    WHERE venue_id=? AND item_id=? AND actor_id=? AND request_id=?
                    """,
                    scope.venue,
                    scope.item,
                    actor,
                    request,
                ) { rows ->
                    if (!rows.next()) {
                        null
                    } else {
                        if (rows.getString("status") != "READY" ||
                            rows.getString("input_sha256") != inputDigest ||
                            rows.getObject("previous_id", UUID::class.java) != previous ||
                            rows.getString("mime_type") != file.mime
                        ) {
                            throw VenueInfoMediaConflictException()
                        }
                        MenuPhotoReservation(rows.reference(), fresh = false)
                    }
                }
            if (replay != null) return@tx replay
            if (current(c, scope)?.id != previous) throw VenueInfoMediaConflictException()
            // Under the item lock, prevent two pending writes from reaching the same empty slot.
            // A later add/remove cannot make an earlier in-flight upload current again.
            val pending =
                c.query(
                    """
                    SELECT 1 FROM menu_item_photos p JOIN menu_item_photo_cleanup j ON j.object_key=p.object_key
                    WHERE p.venue_id=? AND p.item_id=? AND p.status='UPLOADING' AND j.due_at>?
                    """,
                    scope.venue,
                    scope.item,
                    after(Duration.ZERO),
                ) { it.next() }
            if (pending) throw VenueInfoMediaConflictException()
            val id = UUID.randomUUID()
            val extension = if (file.mime == "image/png") "png" else "jpg"
            val key = "venue-info/$id.$extension"
            val checksum = file.checksum
            c.update("INSERT INTO menu_item_photo_cleanup(object_key,due_at) VALUES (?,?)", key, after(UPLOAD_TTL))
            c.update(
                """
                INSERT INTO menu_item_photos (
                    id, venue_id, item_id, actor_id, request_id, previous_id, input_sha256,
                    object_key, checksum_sha256, size_bytes, mime_type, status
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,'UPLOADING')
                """,
                id,
                scope.venue,
                scope.item,
                actor,
                request,
                previous,
                inputDigest,
                key,
                checksum,
                file.bytes.size,
                file.mime,
            )
            MenuPhotoReservation(MenuPhotoReference(id, key, checksum, file.bytes.size, file.mime), fresh = true)
        }

    suspend fun publish(
        upload: MenuPhotoUpload,
        photo: MenuPhotoReference,
    ) = tx { c ->
        val (scope, actor, _, previous) = upload
        authorize(c, scope.venue, actor)
        checkItem(c, scope, lock = true)
        val current = current(c, scope)
        if (current?.id != previous) throw VenueInfoMediaConflictException()
        // A timed-out PUT may finish late, but it can never make its object current.
        val uploadActive =
            c.query(
                """
                    SELECT 1 FROM menu_item_photos
                    WHERE id=? AND status='UPLOADING' FOR UPDATE
                    """,
                photo.id,
            ) { it.next() }
        if (!uploadActive ||
            c.update(
                "UPDATE menu_item_photo_cleanup SET due_at=NULL WHERE object_key=? AND due_at>?",
                photo.key,
                after(Duration.ZERO),
            ) != 1
        ) {
            throw VenueInfoMediaConflictException()
        }
        if (current != null) tombstone(c, current)
        c.update("UPDATE menu_item_photos SET status='READY', current_slot=1 WHERE id=?", photo.id)
        audit(c, scope, actor, if (current == null) "UPLOADED" else "REPLACED")
    }

    suspend fun fail(photo: MenuPhotoReference) =
        tx { c ->
            val failed =
                c.update(
                    "UPDATE menu_item_photos SET status='FAILED' WHERE id=? AND status='UPLOADING'",
                    photo.id,
                )
            if (failed == 1) {
                c.update(
                    "UPDATE menu_item_photo_cleanup SET due_at=? WHERE object_key=?",
                    after(Duration.ZERO),
                    photo.key,
                )
            }
        }

    suspend fun delete(
        scope: MenuPhotoScope,
        actor: Long,
        id: UUID,
    ) = tx { c ->
        authorize(c, scope.venue, actor)
        checkItem(c, scope, lock = true)
        val current = current(c, scope) ?: throw NotFoundException()
        if (current.id != id) throw NotFoundException()
        tombstone(c, current)
        audit(c, scope, actor, "DELETED")
    }

    suspend fun cleanupBatch(): List<String> {
        val now = after(Duration.ZERO)
        val candidates =
            tx { c ->
                c.query(
                    """
                    SELECT j.object_key FROM menu_item_photo_cleanup j
                    WHERE j.due_at<=? OR (j.due_at IS NULL AND NOT EXISTS (
                        SELECT 1 FROM menu_item_photos p WHERE p.object_key=j.object_key
                    ))
                    ORDER BY j.due_at NULLS FIRST, j.object_key LIMIT 10
                    """,
                    now,
                ) { rows -> buildList { while (rows.next()) add(rows.getString(1)) } }
            }
        return candidates.filter { key ->
            tx { c ->
                c.update(
                    """
                    UPDATE menu_item_photos SET status='FAILED'
                    WHERE object_key=? AND status='UPLOADING' AND EXISTS (
                        SELECT 1 FROM menu_item_photo_cleanup j WHERE j.object_key=? AND j.due_at<=?
                    )
                    """,
                    key,
                    key,
                    now,
                )
                // A cascade can detach a READY object without going through the photo endpoint.
                c.update(
                    """
                    UPDATE menu_item_photo_cleanup SET due_at=?
                    WHERE object_key=? AND due_at IS NULL
                        AND NOT EXISTS (SELECT 1 FROM menu_item_photos p WHERE p.object_key=?)
                    """,
                    after(RETENTION),
                    key,
                    key,
                )
                c.update(
                    "UPDATE menu_item_photo_cleanup SET due_at=? WHERE object_key=? AND due_at<=?",
                    after(CLEANUP_RETRY),
                    key,
                    now,
                ) == 1
            }
        }
    }

    suspend fun completeCleanup(key: String) =
        tx { c ->
            c.update(
                "UPDATE menu_item_photo_cleanup SET due_at=?, deleted_at=COALESCE(deleted_at,?) WHERE object_key=?",
                after(TOMBSTONE_RECHECK),
                after(Duration.ZERO),
                key,
            )
        }

    private fun tombstone(
        c: Connection,
        photo: MenuPhotoReference,
    ) {
        c.update("UPDATE menu_item_photos SET status='DELETED', current_slot=NULL WHERE id=?", photo.id)
        c.update("UPDATE menu_item_photo_cleanup SET due_at=? WHERE object_key=?", after(RETENTION), photo.key)
    }

    private fun current(
        c: Connection,
        scope: MenuPhotoScope,
    ): MenuPhotoReference? =
        c.query(
            "SELECT * FROM menu_item_photos WHERE venue_id=? AND item_id=? AND current_slot=1",
            scope.venue,
            scope.item,
        ) { if (it.next()) it.reference() else null }

    private fun authorize(
        c: Connection,
        venue: Long,
        actor: Long,
        lock: Boolean = true,
    ) {
        val rowLock = if (lock) " FOR UPDATE" else ""
        val venueStatus =
            c.query(
                "SELECT status FROM venues WHERE id=?$rowLock",
                venue,
            ) { if (it.next()) it.getString(1) else null }
        if (venueStatus !in setOf("DRAFT", "PUBLISHED", "HIDDEN", "PAUSED", "SUSPENDED")) throw ForbiddenException()
        val role =
            c.query("SELECT role FROM venue_members WHERE venue_id=? AND user_id=?$rowLock", venue, actor) {
                if (it.next()) VenueRoleMapping.fromDb(it.getString(1)) else null
            }
        if (role == null || VenuePermission.MENU_MANAGE !in VenuePermissions.forRole(role)) throw ForbiddenException()
    }

    private fun checkItem(
        c: Connection,
        scope: MenuPhotoScope,
        lock: Boolean,
    ) {
        val rowLock = if (lock) " FOR UPDATE" else ""
        c.query("SELECT 1 FROM menu_items WHERE venue_id=? AND id=?$rowLock", scope.venue, scope.item) {
            if (!it.next()) throw NotFoundException()
        }
    }

    private fun audit(
        c: Connection,
        scope: MenuPhotoScope,
        actor: Long,
        action: String,
    ) = audit.append(c, actor, "MENU_ITEM_PHOTO_$action", "menu_item", scope.item, "{\"venueId\":${scope.venue}}")

    private fun after(duration: Duration) = Timestamp.from(clock.instant().plus(duration))

    private suspend fun <T> tx(action: (Connection) -> T): T =
        withContext(Dispatchers.IO) {
            try {
                (dataSource ?: throw DatabaseUnavailableException()).connection.use { c ->
                    c.autoCommit = false
                    try {
                        action(c).also { c.commit() }
                    } catch (e: Exception) {
                        c.rollback()
                        throw e
                    }
                }
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            }
        }

    private fun ResultSet.reference() =
        MenuPhotoReference(
            getObject("id", UUID::class.java),
            getString("object_key"),
            getString("checksum_sha256"),
            getInt("size_bytes"),
            getString("mime_type"),
        )

    private fun Connection.update(
        sql: String,
        vararg parameters: Any?,
    ): Int =
        prepareStatement(sql).use { statement ->
            parameters.forEachIndexed { index, value -> statement.setObject(index + 1, value) }
            statement.executeUpdate()
        }

    private fun <T> Connection.query(
        sql: String,
        vararg parameters: Any?,
        map: (ResultSet) -> T,
    ): T =
        prepareStatement(sql).use { statement ->
            parameters.forEachIndexed { index, value -> statement.setObject(index + 1, value) }
            statement.executeQuery().use(map)
        }

    private companion object {
        const val GUEST_CURRENT_PHOTO_VISIBILITY = """
            FROM menu_item_photos p
            JOIN menu_items i ON (i.venue_id,i.id)=(p.venue_id,p.item_id)
            JOIN menu_categories cat ON cat.id=i.category_id AND cat.venue_id=i.venue_id
            JOIN venues v ON v.id=i.venue_id
            JOIN venue_subscriptions s ON s.venue_id=v.id
            WHERE p.current_slot=1
              AND i.is_available AND cat.is_active AND v.status='PUBLISHED'
              AND s.status IN ('TRIAL','ACTIVE','PAST_DUE')
        """

        val UPLOAD_TTL: Duration = Duration.ofMinutes(10)
        val CLEANUP_RETRY: Duration = Duration.ofMinutes(1)
        val RETENTION: Duration = Duration.ofDays(7)
        val TOMBSTONE_RECHECK: Duration = Duration.ofDays(1)
    }
}
