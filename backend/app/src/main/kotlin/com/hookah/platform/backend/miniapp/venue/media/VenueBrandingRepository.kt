package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.VenueInfoMediaConflictException
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.VenueRoleMapping
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.sql.Connection
import java.sql.ResultSet
import java.sql.SQLException
import java.time.Clock
import java.time.Duration
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import javax.sql.DataSource

@Serializable
data class VenueBranding(
    val revision: Long = 0,
    val accent: String = "neutral",
    val cropX: Int = 50,
    val cropY: Int = 50,
    val logoId: String? = null,
    val coverId: String? = null,
)

internal class VenueBrandingRepository(
    private val source: DataSource?,
    private val audit: AuditLogRepository,
    private val clock: Clock,
) {
    suspend fun saved(
        venue: Long,
        actor: Long? = null,
    ) = tx { connection ->
        if (actor != null) authorize(connection, venue, actor, lock = false)
        connection.saved(venue)
    }

    suspend fun reserve(
        venue: Long,
        actor: Long,
        revision: Long,
        files: List<ValidatedVenueInfoMedia>,
    ): List<MenuPhotoReference> =
        tx { connection ->
            authorize(connection, venue, actor)
            if (connection.saved(venue).revision != revision) throw VenueInfoMediaConflictException()
            files.map { file ->
                val id = UUID.randomUUID()
                val suffix = if (file.mime == "image/png") "png" else "jpg"
                val photo = MenuPhotoReference(id, "venue-info/$id.$suffix", file.checksum, file.bytes.size, file.mime)
                connection.update(
                    """
                    INSERT INTO venue_branding_assets(
                        id,venue_id,object_key,mime_type,size_bytes,checksum_sha256,due_at
                    )
                    VALUES (?,?,?,?,?,?,?)
                    """,
                    photo.id,
                    venue,
                    photo.key,
                    photo.mime,
                    photo.size,
                    photo.checksum,
                    after(Duration.ofHours(1)),
                )
                photo
            }
        }

    suspend fun publish(
        venue: Long,
        actor: Long,
        expected: VenueBranding,
        next: VenueBranding,
        staged: List<MenuPhotoReference>,
    ): VenueBranding =
        tx { connection ->
            authorize(connection, venue, actor)
            val old = connection.saved(venue)
            if (old != expected) throw VenueInfoMediaConflictException()
            if (next == old) return@tx old
            for (photo in staged) {
                val count =
                    connection.update(
                        """
                        UPDATE venue_branding_assets SET due_at=NULL
                        WHERE venue_id=? AND id=? AND due_at>? AND cleanup_claimed_at IS NULL
                        """,
                        venue,
                        photo.id,
                        after(Duration.ZERO),
                    )
                if (count != 1) throw VenueInfoMediaConflictException()
            }
            val saved = next.copy(revision = old.revision + 1)
            val fields =
                arrayOf<Any?>(
                    saved.revision,
                    saved.accent,
                    saved.cropX,
                    saved.cropY,
                    uuid(saved.logoId),
                    uuid(saved.coverId),
                    venue,
                )
            if (old.revision == 0L) {
                connection.update(
                    """
                    INSERT INTO venue_branding(revision,accent,crop_x,crop_y,logo_id,cover_id,venue_id)
                    VALUES (?,?,?,?,?,?,?)
                    """,
                    *fields,
                )
            } else {
                connection.update(
                    """
                    UPDATE venue_branding SET revision=?,accent=?,crop_x=?,crop_y=?,logo_id=?,cover_id=?
                    WHERE venue_id=?
                    """,
                    *fields,
                )
            }
            val retired = setOfNotNull(old.logoId, old.coverId) - setOfNotNull(saved.logoId, saved.coverId)
            for (id in retired) {
                connection.update(
                    "UPDATE venue_branding_assets SET due_at=? WHERE venue_id=? AND id=?",
                    after(Duration.ofDays(7)),
                    venue,
                    uuid(id),
                )
            }
            audit.append(
                connection,
                actor,
                "VENUE_BRANDING_UPDATED",
                "venue",
                venue,
                "{\"revision\":${saved.revision}}",
            )
            saved
        }

    suspend fun currentImage(
        venue: Long,
        kind: BrandingImage,
        id: UUID,
        actor: Long?,
    ): MenuPhotoReference? =
        tx { connection ->
            if (actor != null) authorize(connection, venue, actor, lock = false)
            val reference = if (kind == BrandingImage.LOGO) "logo_id" else "cover_id"
            connection.query(
                """
                SELECT a.id,a.object_key,a.checksum_sha256,a.size_bytes,a.mime_type
                FROM venue_branding b JOIN venue_branding_assets a ON a.venue_id=b.venue_id AND a.id=b.$reference
                WHERE b.venue_id=? AND a.id=? AND a.due_at IS NULL AND a.deleted_at IS NULL
                """,
                venue,
                id,
            ) {
                if (!it.next()) {
                    null
                } else {
                    MenuPhotoReference(
                        id,
                        it.getString(2),
                        it.getString(3),
                        it.getInt(4),
                        it.getString(5),
                    )
                }
            }
        }

    suspend fun cleanupBatch(): List<String> =
        tx { connection ->
            val now = after(Duration.ZERO)
            val candidates =
                connection.query(
                    """
                SELECT id,object_key,due_at FROM venue_branding_assets a
                WHERE due_at<=? OR (due_at IS NULL AND NOT EXISTS (
                    SELECT 1 FROM venue_branding b WHERE b.venue_id=a.venue_id
                          AND (b.logo_id=a.id OR b.cover_id=a.id)
                ))
                ORDER BY due_at,id LIMIT 32 FOR UPDATE
                """,
                    now,
                ) {
                    buildList {
                        while (it.next()) add(
                            Triple(it.getObject(1, UUID::class.java), it.getString(2), it.getObject(3) != null),
                        )
                    }
                }
            candidates.mapNotNull { (id, key, due) ->
                val targetTime = if (due) after(Duration.ofMinutes(1)) else after(Duration.ofDays(7))
                val condition = if (due) "a.due_at<=?" else "a.due_at IS NULL"
                val parameters = if (due) arrayOf<Any>(now, targetTime, id, now) else arrayOf<Any>(now, targetTime, id)
                // Recheck the current references in a fresh statement. The selection may have waited for a publisher.
                val changed =
                    connection.update(
                        """
                    UPDATE venue_branding_assets a
                    SET cleanup_claimed_at=CASE WHEN a.due_at IS NOT NULL THEN COALESCE(a.cleanup_claimed_at,?)
                         ELSE a.cleanup_claimed_at END, due_at=?
                    WHERE a.id=? AND $condition AND NOT EXISTS (
                        SELECT 1 FROM venue_branding b WHERE b.venue_id=a.venue_id
                          AND (b.logo_id=a.id OR b.cover_id=a.id)
                    )
                    """,
                        *parameters,
                    )
                key.takeIf { due && changed == 1 }
            }
        }

    suspend fun markDeleted(key: String) =
        tx { connection ->
            connection.update(
                """
                UPDATE venue_branding_assets SET due_at=?,deleted_at=COALESCE(deleted_at,?)
                WHERE object_key=? AND cleanup_claimed_at IS NOT NULL
                """,
                after(Duration.ofDays(1)),
                after(Duration.ZERO),
                key,
            )
        }

    private fun Connection.saved(venue: Long) =
        query("SELECT revision,accent,crop_x,crop_y,logo_id,cover_id FROM venue_branding WHERE venue_id=?", venue) {
            if (!it.next()) {
                VenueBranding()
            } else {
                VenueBranding(
                    it.getLong(1),
                    it.getString(2),
                    it.getInt(3),
                    it.getInt(4),
                    it.getString(5),
                    it.getString(6),
                )
            }
        }

    private fun authorize(
        connection: Connection,
        venue: Long,
        actor: Long,
        lock: Boolean = true,
    ) {
        val suffix = if (lock) " FOR UPDATE" else ""
        val status =
            connection.query("SELECT status FROM venues WHERE id=?$suffix", venue) {
                if (it.next()) it.getString(1) else null
            }
        if (status !in setOf("DRAFT", "PUBLISHED", "HIDDEN", "PAUSED", "SUSPENDED")) throw ForbiddenException()
        val role =
            connection.query("SELECT role FROM venue_members WHERE venue_id=? AND user_id=?$suffix", venue, actor) {
                if (it.next()) VenueRoleMapping.fromDb(it.getString(1)) else null
            }
        if (role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) throw ForbiddenException()
    }

    private fun uuid(value: String?) = value?.let(UUID::fromString)

    private fun after(duration: Duration) = OffsetDateTime.ofInstant(clock.instant().plus(duration), ZoneOffset.UTC)

    private suspend fun <T> tx(action: (Connection) -> T): T =
        withContext(Dispatchers.IO) {
            try {
                (source ?: throw DatabaseUnavailableException()).connection.use { connection ->
                    connection.autoCommit = false
                    try {
                        action(connection).also { connection.commit() }
                    } catch (e: Exception) {
                        connection.rollback()
                        throw e
                    }
                }
            } catch (_: SQLException) {
                throw DatabaseUnavailableException()
            }
        }

    private fun Connection.update(
        sql: String,
        vararg args: Any?,
    ) = prepareStatement(sql).use { statement ->
        args.forEachIndexed { index, value -> statement.setObject(index + 1, value) }
        statement.executeUpdate()
    }

    private fun <T> Connection.query(
        sql: String,
        vararg args: Any?,
        read: (ResultSet) -> T,
    ): T =
        prepareStatement(sql).use { statement ->
            args.forEachIndexed { index, value -> statement.setObject(index + 1, value) }
            statement.executeQuery().use(read)
        }
}
