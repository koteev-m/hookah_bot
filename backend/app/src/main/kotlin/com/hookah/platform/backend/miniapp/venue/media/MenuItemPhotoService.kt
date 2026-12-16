package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.TooManyRequestsException
import com.hookah.platform.backend.api.VenueInfoMediaInvalidException
import com.hookah.platform.backend.api.VenueInfoMediaUnavailableException
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.MiniAppRateLimitDecision
import com.hookah.platform.backend.telegram.TelegramDownloadedFile
import io.ktor.http.ContentType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Duration
import java.util.UUID

internal data class GuestMenuPhoto(val etag: String, val file: TelegramDownloadedFile?)

class MenuItemPhotoService internal constructor(
    private val repository: MenuItemPhotoRepository,
    private val storage: VenueInfoMediaStorage,
    private val abuse: MiniAppAbuseProtection,
    private val uploads: Semaphore = Semaphore(2),
    private val reads: Semaphore = Semaphore(16),
) {
    private val thumbnails = MenuPhotoThumbnails()

    val available get() = storage.available

    internal suspend fun currentIds(venue: Long) = repository.currentIds(venue)

    internal suspend fun guestIds(scopes: List<MenuPhotoScope>) =
        if (available) {
            repository.guestIds(
                scopes,
            )
        } else {
            emptyMap()
        }

    internal suspend fun managedId(
        scope: MenuPhotoScope,
        actor: Long,
    ): UUID? {
        limitManagedRead(actor)
        return repository.managed(scope, actor)?.id
    }

    internal suspend fun guestId(scope: MenuPhotoScope) = if (available) repository.guest(scope)?.id else null

    internal suspend fun upload(
        scope: MenuPhotoScope,
        actor: Long,
        request: UUID,
        previous: UUID?,
        mime: String?,
        receive: suspend () -> ByteArray,
    ): UUID {
        if (abuse.tryInfoMediaUpload(actor, scope.venue) is MiniAppRateLimitDecision.Denied) {
            throw TooManyRequestsException()
        }
        repository.requireManaged(scope, actor)
        if (!available) throw VenueInfoMediaUnavailableException()
        if (!uploads.tryAcquire()) throw TooManyRequestsException()
        try {
            val input = withTimeoutOrNull(30_000) { receive() } ?: throw VenueInfoMediaUnavailableException()
            val file =
                withContext(Dispatchers.IO) {
                    VenueInfoMediaValidation.validateImage(input, mime)
                }
            val upload = MenuPhotoUpload(scope, actor, request, previous, mediaDigest(input), file)
            val reservation = repository.reserve(upload)
            if (reservation.fresh) {
                try {
                    storage.put(reservation.photo.key, file)
                    repository.publish(upload, reservation.photo)
                } catch (e: Exception) {
                    withContext(NonCancellable) { runCatching { repository.fail(reservation.photo) } }
                    throw e
                }
            }
            return reservation.photo.id
        } finally {
            uploads.release()
        }
    }

    internal suspend fun delete(
        scope: MenuPhotoScope,
        actor: Long,
        id: UUID,
    ) {
        if (abuse.tryInfoMediaPrivacy(actor) is MiniAppRateLimitDecision.Denied) throw TooManyRequestsException()
        repository.delete(scope, actor, id)
    }

    internal suspend fun managedBytes(
        scope: MenuPhotoScope,
        actor: Long,
        id: UUID,
    ): TelegramDownloadedFile {
        limitManagedRead(actor)
        return bytes(id) { repository.managed(scope, actor) }
    }

    private fun limitManagedRead(actor: Long) {
        if (abuse.tryInfoMediaRead(actor) is MiniAppRateLimitDecision.Denied) throw TooManyRequestsException()
    }

    internal suspend fun guestBytes(
        scope: MenuPhotoScope,
        id: UUID,
        storageTimeout: Duration? = null,
    ) = bytes(id, storageTimeout) { repository.guest(scope) }

    internal suspend fun guestPhoto(
        scope: MenuPhotoScope,
        id: UUID,
        thumbnail: Boolean,
        matches: (String) -> Boolean = { false },
    ): GuestMenuPhoto =
        read(id, { repository.guest(scope) }) { photo ->
            // Bump the derivative version whenever the transform or its encoding changes.
            val variant = if (thumbnail) "thumbnail-320-v1" else "full-v1"
            val identity = "${scope.venue}:${scope.item}:$id:$variant:${photo.checksum}:${photo.mime}:${photo.size}"
            val etag = "\"${mediaDigest(identity.encodeToByteArray())}\""
            if (matches(etag)) return@read GuestMenuPhoto(etag, null)
            val content =
                if (thumbnail) {
                    thumbnails.get(scope, photo) { verifiedBytes(photo) }
                } else {
                    verifiedBytes(photo)
                }
            GuestMenuPhoto(etag, TelegramDownloadedFile(content, ContentType.parse(photo.mime)))
        }

    private suspend fun bytes(
        id: UUID,
        storageTimeout: Duration? = null,
        resolve: suspend () -> MenuPhotoReference?,
    ): TelegramDownloadedFile =
        read(id, resolve) { photo ->
            TelegramDownloadedFile(verifiedBytes(photo, storageTimeout), ContentType.parse(photo.mime))
        }

    private suspend fun verifiedBytes(
        photo: MenuPhotoReference,
        timeout: Duration? = null,
    ): ByteArray {
        val content =
            (if (timeout == null) storage.get(photo.key) else storage.get(photo.key, timeout))
                ?: throw NotFoundException()
        if (content.size != photo.size || mediaDigest(content) != photo.checksum) {
            throw VenueInfoMediaUnavailableException()
        }
        return content
    }

    private suspend fun <T> read(
        id: UUID,
        resolve: suspend () -> MenuPhotoReference?,
        deliver: suspend (MenuPhotoReference) -> T,
    ): T {
        if (abuse.tryInfoMediaPublicRead() is MiniAppRateLimitDecision.Denied || !reads.tryAcquire()) {
            throw TooManyRequestsException()
        }
        try {
            val photo = resolve()?.takeIf { it.id == id } ?: throw NotFoundException()
            if (!available || photo.size !in 1..VENUE_INFO_MEDIA_MAX_BYTES ||
                (photo.mime != "image/jpeg" && photo.mime != "image/png")
            ) {
                throw VenueInfoMediaUnavailableException()
            }
            val result = deliver(photo)
            if (resolve() != photo) throw NotFoundException()
            return result
        } finally {
            reads.release()
        }
    }

    internal suspend fun cleanup() {
        if (!available) return
        repository.cleanupBatch().forEach { key ->
            try {
                storage.delete(key)
                if (!storage.exists(key)) repository.completeCleanup(key)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // An unacknowledged object remains due for the durable retry.
            }
        }
    }
}

internal fun menuPhotoUuid(raw: String): UUID =
    runCatching { UUID.fromString(raw) }.getOrNull()
        ?.takeIf { it.toString() == raw } ?: throw VenueInfoMediaInvalidException()
