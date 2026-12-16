package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.VenueInfoMediaInvalidException
import com.hookah.platform.backend.api.VenueInfoMediaUnavailableException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.awt.RenderingHints
import java.awt.image.BufferedImage
import java.io.OutputStream
import javax.imageio.IIOImage
import javax.imageio.ImageIO
import javax.imageio.ImageWriteParam
import javax.imageio.stream.MemoryCacheImageOutputStream
import kotlin.math.roundToInt

private const val SIDE = 320
private val limits = VenueInfoImageLimits(8192, 32_000_000, 512 * 1024, maxDecodedSide = 2 * SIDE)

// Only immutable derivatives are shared. Every caller must resolve access before and after get().
internal class MenuPhotoThumbnails(
    private val maxBytes: Int = 16 * 1024 * 1024,
    private val maxEntries: Int = 256,
) {
    private data class Key(val scope: MenuPhotoScope, val photo: MenuPhotoReference)

    private val cache = LinkedHashMap<Key, ByteArray>(16, 0.75f, true)
    private val pending = mutableMapOf<Key, CompletableDeferred<ByteArray?>>()
    private var bytes = 0
    private val generators = Semaphore(2)

    suspend fun get(
        scope: MenuPhotoScope,
        photo: MenuPhotoReference,
        load: suspend () -> ByteArray,
    ): ByteArray {
        val key = Key(scope, photo)
        val mine = CompletableDeferred<ByteArray?>()
        while (true) {
            val flight =
                synchronized(cache) {
                    cache[key]?.let { return it }
                    pending.getOrPut(key) { mine }
                }
            if (flight === mine) break
            flight.await()?.let { return it }
        }

        try {
            // Bound the source buffers as well as the decoders. The outer read limit bounds the queue.
            val result =
                generators.withPermit {
                    val source = load()
                    withContext(Dispatchers.Default) { thumbnail(source, photo.mime) }
                }
            synchronized(cache) {
                cache[key] = result
                bytes += result.size
                while (bytes > maxBytes || cache.size > maxEntries) {
                    bytes -= cache.remove(cache.keys.first())!!.size
                }
            }
            mine.complete(result)
            return result
        } catch (failure: Throwable) {
            if (failure is CancellationException && !currentCoroutineContext().isActive) {
                // Only a disconnected producer yields its slot. A live waiter can take over.
                // Storage failures (including timeouts) are shared and never retried here.
                synchronized(cache) { pending.remove(key, mine) }
                mine.complete(null)
            } else {
                val cause = if (failure is CancellationException) VenueInfoMediaUnavailableException() else failure
                mine.completeExceptionally(cause)
            }
            throw failure
        } finally {
            synchronized(cache) { pending.remove(key, mine) }
        }
    }
}

private fun thumbnail(
    source: ByteArray,
    mime: String,
): ByteArray {
    try {
        return VenueInfoMediaValidation.validateImage(source, mime, limits) { image, width, height, output ->
            val scale = minOf(1.0, SIDE.toDouble() / maxOf(width, height))
            val w = (width * scale).roundToInt().coerceAtLeast(1)
            val h = (height * scale).roundToInt().coerceAtLeast(1)
            val type = if (image.colorModel.hasAlpha()) BufferedImage.TYPE_INT_ARGB else BufferedImage.TYPE_INT_RGB
            val scaled = BufferedImage(w, h, type)
            try {
                val graphics = scaled.createGraphics()
                try {
                    graphics.setRenderingHint(
                        RenderingHints.KEY_INTERPOLATION,
                        RenderingHints.VALUE_INTERPOLATION_BICUBIC,
                    )
                    graphics.drawImage(image, 0, 0, w, h, null)
                } finally {
                    graphics.dispose()
                }
                writeThumbnail(scaled, mime, output)
            } finally {
                scaled.flush()
            }
        }.bytes
    } catch (_: VenueInfoMediaInvalidException) {
        throw VenueInfoMediaUnavailableException()
    }
}

private fun writeThumbnail(
    image: BufferedImage,
    mime: String,
    output: OutputStream,
) {
    val writer = ImageIO.getImageWritersByMIMEType(mime).next()
    try {
        MemoryCacheImageOutputStream(output).use { stream ->
            writer.output = stream
            val params = writer.defaultWriteParam
            if (mime == "image/jpeg") {
                params.compressionMode = ImageWriteParam.MODE_EXPLICIT
                params.compressionQuality = 0.85f
            }
            writer.write(null, IIOImage(image, null, null), params)
        }
    } finally {
        writer.dispose()
    }
}
