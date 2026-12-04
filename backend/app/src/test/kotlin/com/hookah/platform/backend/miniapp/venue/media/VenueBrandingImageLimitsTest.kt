package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.VenueInfoMediaInvalidException
import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class VenueBrandingImageLimitsTest {
    @Test
    fun `ordinary iPhone dimensions fit while excessive pixel counts are refused before decoding`() {
        val image = BufferedImage(4032, 3024, BufferedImage.TYPE_3BYTE_BGR)
        val jpeg =
            try {
                encode(image, "jpeg")
            } finally {
                image.flush()
            }
        val normalized =
            VenueInfoMediaValidation.validateImage(
                withOrientation(jpeg),
                "image/jpeg",
                BRANDING_IMAGE_LIMITS,
            )
        assertEquals("image/jpeg", normalized.mime)
        assertTrue(normalized.bytes.size <= BRANDING_IMAGE_LIMIT)
        ImageIO.createImageInputStream(ByteArrayInputStream(normalized.bytes)).use { stream ->
            val reader = ImageIO.getImageReaders(stream).next()
            try {
                reader.input = stream
                assertEquals(1512, reader.getWidth(0))
                assertEquals(2016, reader.getHeight(0))
            } finally {
                reader.dispose()
            }
        }
        val smallPng = encode(BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png")
        assertFailsWith<VenueInfoMediaInvalidException> {
            VenueInfoMediaValidation.validateImage(withPngSize(smallPng, 4097, 8), "image/png", BRANDING_IMAGE_LIMITS)
        }
        assertFailsWith<VenueInfoMediaInvalidException> {
            VenueInfoMediaValidation.validateImage(
                withPngSize(smallPng, 4000, 3126),
                "image/png",
                BRANDING_IMAGE_LIMITS,
            )
        }
    }

    @Test
    fun `branding bounds decoded channels and normalized output without changing ordinary image rules`() {
        val png16 = encode(BufferedImage(8, 8, BufferedImage.TYPE_USHORT_GRAY), "png")
        assertFailsWith<VenueInfoMediaInvalidException> {
            VenueInfoMediaValidation.validateImage(png16, "image/png", BRANDING_IMAGE_LIMITS)
        }
        assertEquals("image/png", VenueInfoMediaValidation.validateImage(png16, "image/png").mime)
        val png = encode(BufferedImage(32, 32, BufferedImage.TYPE_INT_RGB), "png")
        assertFailsWith<VenueInfoMediaInvalidException> {
            VenueInfoMediaValidation.validateImage(png, "image/png", BRANDING_IMAGE_LIMITS.copy(maxOutputBytes = 32))
        }
    }

    private fun withOrientation(jpeg: ByteArray): ByteArray {
        val tiff =
            ByteBuffer.allocate(26).order(ByteOrder.LITTLE_ENDIAN)
                .put(0x49).put(0x49).putShort(42).putInt(8).putShort(1)
                .putShort(0x112).putShort(3).putInt(1).putShort(6).putShort(0).putInt(0).array()
        val payload = "Exif\u0000\u0000".toByteArray() + tiff
        return jpeg.copyOfRange(0, 2) + byteArrayOf(-1, -31, 0, (payload.size + 2).toByte()) +
            payload + jpeg.copyOfRange(2, jpeg.size)
    }

    private fun withPngSize(
        source: ByteArray,
        width: Int,
        height: Int,
    ): ByteArray =
        source.copyOf().also { copy ->
            val bytes = ByteBuffer.wrap(copy)
            bytes.putInt(16, width)
            bytes.putInt(20, height)
            val crc = CRC32().apply { update(copy, 12, 17) }
            bytes.putInt(29, crc.value.toInt())
        }

    private fun encode(
        image: BufferedImage,
        format: String,
    ) = ByteArrayOutputStream().use { output ->
        check(ImageIO.write(image, format, output))
        output.toByteArray()
    }
}
