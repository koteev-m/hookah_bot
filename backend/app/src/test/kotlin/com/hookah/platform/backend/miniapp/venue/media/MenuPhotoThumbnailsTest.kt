package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.VenueInfoMediaUnavailableException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import java.awt.Color
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.UUID
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class MenuPhotoThumbnailsTest {
    private val scope = MenuPhotoScope(101, 301)
    private val source = image(24, 13, "png")
    private val photo = MenuPhotoReference(UUID.randomUUID(), "one", mediaDigest(source), source.size, "image/png")

    @Test
    fun `subsampled images fit without cropping or enlarging and retain PNG transparency`() =
        runBlocking {
            val cache = MenuPhotoThumbnails()
            val png = image(1607, 909, "png")
            val small = cache.get(scope, photo.copy(checksum = mediaDigest(png), size = png.size)) { png }
            val decoded = ImageIO.read(small.inputStream())
            assertEquals(320 to 181, decoded.width to decoded.height)
            assertEquals(128, decoded.getRGB(150, 90) ushr 24)
            assertTrue(small.size < png.size)

            val jpeg = image(341, 1391, "jpeg")
            val ref = photo.copy(mime = "image/jpeg", checksum = mediaDigest(jpeg), size = jpeg.size)
            val portrait = cache.get(scope, ref) { jpeg }
            assertContentEquals(byteArrayOf(-1, -40), portrait.copyOf(2))
            val scaled = ImageIO.read(portrait.inputStream())
            assertEquals(78 to 320, scaled.width to scaled.height)

            val tiny = ImageIO.read(cache.get(scope, photo) { source }.inputStream())
            assertEquals(24 to 13, tiny.width to tiny.height)
        }

    @Test
    fun `concurrent callers share a source read and only two distinct sources can load at once`() =
        runBlocking {
            withTimeout(5_000) {
                val cache = MenuPhotoThumbnails()
                val release = CompletableDeferred<Unit>()
                var loads = 0
                val requests =
                    listOf(1L, 1L, 1L, 2L, 3L).map { item ->
                        async(start = CoroutineStart.UNDISPATCHED) {
                            cache.get(scope.copy(item = item), photo) {
                                loads++
                                release.await()
                                source
                            }
                        }
                    }
                assertEquals(2, loads)
                release.complete(Unit)
                val results = requests.awaitAll()
                assertEquals(3, loads)
                val warm = cache.get(scope.copy(item = 1), photo) { error("unexpected storage read") }
                results.forEach { assertContentEquals(warm, it) }
            }
        }

    @Test
    fun `cancelling the original request lets one remaining reader take over`() =
        runBlocking {
            withTimeout(5_000) {
                val cache = MenuPhotoThumbnails()
                val leader =
                    async(start = CoroutineStart.UNDISPATCHED) {
                        cache.get(scope, photo) { CompletableDeferred<ByteArray>().await() }
                    }
                var reads = 0
                val waiting =
                    List(3) {
                        async(start = CoroutineStart.UNDISPATCHED) {
                            cache.get(scope, photo) {
                                reads++
                                source
                            }
                        }
                    }
                waiting.first().cancelAndJoin()
                assertEquals(0, reads)
                leader.cancelAndJoin()
                val results = waiting.drop(1).awaitAll()
                assertContentEquals(results.first(), results.last())
                assertEquals(1, reads)
            }
        }

    @Test
    fun `invalid images never poison the next attempt`() =
        runBlocking {
            withTimeout(5_000) {
                val cache = MenuPhotoThumbnails()
                assertFailsWith<VenueInfoMediaUnavailableException> {
                    cache.get(scope, photo) { source.copyOf(source.size - 1) }
                }
                assertFailsWith<VenueInfoMediaUnavailableException> {
                    cache.get(scope, photo) { image(8193, 1, "png") }
                }
                assertFailsWith<VenueInfoMediaUnavailableException> {
                    cache.get(scope, photo) { image(12, 12, "jpeg") }
                }
                assertTrue(cache.get(scope, photo) { source }.isNotEmpty())
            }
        }

    @Test
    fun `scope and source revision partition the cache with entry and byte limits`() =
        runBlocking {
            val cache = MenuPhotoThumbnails(maxEntries = 2)
            var loads = 0
            val load: suspend () -> ByteArray = {
                loads++
                source
            }
            val first = cache.get(scope, photo, load)
            cache.get(scope.copy(venue = 102), photo, load)
            cache.get(scope, photo, load)
            cache.get(scope, photo.copy(checksum = "changed"), load)
            cache.get(scope, photo, load)
            assertEquals(3, loads)
            cache.get(scope.copy(venue = 102), photo, load)
            assertEquals(4, loads)
            val limited = MenuPhotoThumbnails(maxBytes = first.size - 1)
            repeat(2) { limited.get(scope, photo, load) }
            assertEquals(6, loads)
        }

    private fun image(
        width: Int,
        height: Int,
        format: String,
    ): ByteArray {
        val type = if (format == "png") BufferedImage.TYPE_INT_ARGB else BufferedImage.TYPE_INT_RGB
        val image = BufferedImage(width, height, type)
        val graphics = image.createGraphics()
        try {
            graphics.color = Color(20, 80, 180, 128)
            graphics.fillRect(0, 0, width, height)
        } finally {
            graphics.dispose()
        }
        return ByteArrayOutputStream().use { out ->
            check(ImageIO.write(image, format, out))
            out.toByteArray()
        }
    }
}
