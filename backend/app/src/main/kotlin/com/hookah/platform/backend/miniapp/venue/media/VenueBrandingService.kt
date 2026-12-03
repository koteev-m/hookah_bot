package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.TooManyRequestsException
import com.hookah.platform.backend.api.VenueInfoMediaConflictException
import com.hookah.platform.backend.api.VenueInfoMediaInvalidException
import com.hookah.platform.backend.api.VenueInfoMediaUnavailableException
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.MiniAppRateLimitDecision
import com.hookah.platform.backend.telegram.TelegramDownloadedFile
import io.ktor.http.ContentType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import java.time.Duration
import java.util.Base64
import java.util.UUID

internal const val BRANDING_IMAGE_LIMIT = 5 * 1024 * 1024
private const val BRANDING_BASE64_LIMIT = (BRANDING_IMAGE_LIMIT + 2) / 3 * 4
internal const val BRANDING_BODY_LIMIT = BRANDING_BASE64_LIMIT * 2 + 4096
internal val BRANDING_IMAGE_LIMITS =
    VenueInfoImageLimits(4096, 12_500_000, BRANDING_IMAGE_LIMIT, eightBitOnly = true, maxDecodedSide = 2048)

internal enum class BrandingImage { LOGO, COVER }

@Serializable
internal data class BrandingFile(val mime: String, val base64: String)

@Serializable
internal data class BrandingChange(
    val revision: Long,
    val accent: String,
    val cropX: Int,
    val cropY: Int,
    val logo: BrandingFile? = null,
    val cover: BrandingFile? = null,
    val removeLogo: Boolean = false,
    val removeCover: Boolean = false,
)

class VenueBrandingService internal constructor(
    private val repository: VenueBrandingRepository,
    private val storage: VenueInfoMediaStorage,
    private val abuse: MiniAppAbuseProtection,
    private val uploads: Semaphore,
    private val reads: Semaphore,
    val enabled: Boolean,
) {
    private val brandingWrites = Semaphore(1)

    internal suspend fun saved(
        venue: Long,
        actor: Long? = null,
    ) = if (enabled) {
        repository.saved(venue, actor).let {
            if (storage.available || actor != null) it else it.copy(logoId = null, coverId = null)
        }
    } else {
        null
    }

    internal suspend fun save(
        venue: Long,
        actor: Long,
        receive: suspend () -> BrandingChange,
    ): VenueBranding {
        if (!enabled) throw NotFoundException()
        val old = repository.saved(venue, actor)
        if (abuse.tryInfoMediaUpload(actor, venue) is MiniAppRateLimitDecision.Denied || !brandingWrites.tryAcquire()) {
            throw TooManyRequestsException()
        }
        if (!uploads.tryAcquire()) {
            brandingWrites.release()
            throw TooManyRequestsException()
        }
        // A two-image request must not compete for heap with a full-size information or menu upload.
        if (!uploads.tryAcquire()) {
            uploads.release()
            brandingWrites.release()
            throw TooManyRequestsException()
        }
        try {
            val change = withTimeoutOrNull(30_000) { receive() } ?: throw VenueInfoMediaUnavailableException()
            if (change.accent !in setOf("neutral", "warm", "pine") ||
                change.cropX !in 0..100 || change.cropY !in 0..100 || change.revision < 0L ||
                (change.logo != null && change.removeLogo) || (change.cover != null && change.removeCover)
            ) {
                throw VenueInfoMediaInvalidException()
            }
            if (change.revision != old.revision) throw VenueInfoMediaConflictException()
            val (logo, cover) = withContext(Dispatchers.IO) { validate(change.logo) to validate(change.cover) }
            val files = listOfNotNull(logo, cover)
            if (files.isNotEmpty() && !storage.available) throw VenueInfoMediaUnavailableException()
            val staged = if (files.isEmpty()) emptyList() else repository.reserve(venue, actor, old.revision, files)
            staged.zip(files).forEach { (asset, file) -> storage.put(asset.key, file) }
            val next =
                old.copy(
                    accent = change.accent,
                    cropX = change.cropX,
                    cropY = change.cropY,
                    logoId =
                        when {
                            logo != null -> staged.first().id.toString()
                            change.removeLogo -> null
                            else -> old.logoId
                        },
                    coverId =
                        when {
                            cover != null -> staged.last().id.toString()
                            change.removeCover -> null
                            else -> old.coverId
                        },
                )
            return repository.publish(venue, actor, old, next, staged)
        } finally {
            uploads.release()
            uploads.release()
            brandingWrites.release()
        }
    }

    internal suspend fun bytes(
        venue: Long,
        kind: BrandingImage,
        id: UUID,
        actor: Long? = null,
        checkPublic: suspend () -> Unit = {},
    ): TelegramDownloadedFile {
        if (!enabled || !storage.available) throw NotFoundException()
        if ((actor != null && abuse.tryInfoMediaRead(actor) is MiniAppRateLimitDecision.Denied) ||
            abuse.tryInfoMediaPublicRead() is MiniAppRateLimitDecision.Denied || !reads.tryAcquire()
        ) {
            throw TooManyRequestsException()
        }
        try {
            checkPublic()
            val media = repository.currentImage(venue, kind, id, actor) ?: throw NotFoundException()
            val data = storage.get(media.key, Duration.ofSeconds(5)) ?: throw NotFoundException()
            if (data.size != media.size || mediaDigest(data) != media.checksum) {
                throw VenueInfoMediaUnavailableException()
            }
            checkPublic()
            if (repository.currentImage(venue, kind, id, actor) != media) throw NotFoundException()
            return TelegramDownloadedFile(data, ContentType.parse(media.mime))
        } finally {
            reads.release()
        }
    }

    internal suspend fun cleanup() {
        if (!enabled || !storage.available) return
        repository.cleanupBatch().forEach { key ->
            try {
                storage.delete(key)
                if (!storage.exists(key)) repository.markDeleted(key)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // A later pass retries unacknowledged deletions.
            }
        }
    }

    private fun validate(file: BrandingFile?): ValidatedVenueInfoMedia? {
        if (file == null) return null
        if (file.mime !in setOf("image/jpeg", "image/png") || file.base64.length > BRANDING_BASE64_LIMIT) {
            throw VenueInfoMediaInvalidException()
        }
        val bytes =
            try {
                Base64.getDecoder().decode(file.base64)
            } catch (_: IllegalArgumentException) {
                throw VenueInfoMediaInvalidException()
            }
        if (bytes.size > BRANDING_IMAGE_LIMIT) throw VenueInfoMediaInvalidException()
        return VenueInfoMediaValidation.validateImage(bytes, file.mime, BRANDING_IMAGE_LIMITS)
    }
}
