package com.hookah.platform.backend.miniapp.venue.media

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.TooManyRequestsException
import com.hookah.platform.backend.api.VenueInfoMediaConflictException
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.test.PostgresTestEnv
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Semaphore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.flywaydb.core.Flyway
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64
import javax.imageio.ImageIO
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VenueBrandingPostgresTest {
    @Test
    fun `dual branding upload shares the memory admission budget with other media writers`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase()).use { ds ->
                ds.sql(
                    """
                    INSERT INTO venues(id,name,status) OVERRIDING SYSTEM VALUE VALUES (101,'Media fixture','PUBLISHED');
                    INSERT INTO users(telegram_user_id) VALUES (8411);
                    INSERT INTO venue_members(venue_id,user_id,role) VALUES (101,8411,'OWNER');
                    """,
                )
                val uploads = Semaphore(2)
                val writing = CompletableDeferred<Unit>()
                val release = CompletableDeferred<Unit>()
                val objects = mutableListOf<String>()
                val storage =
                    object : VenueInfoMediaStorage {
                        override val available = true

                        override suspend fun put(
                            key: String,
                            file: ValidatedVenueInfoMedia,
                        ) {
                            objects.add(key)
                            writing.complete(Unit)
                            release.await()
                        }

                        override suspend fun get(key: String): ByteArray? = null

                        override suspend fun delete(key: String) = Unit

                        override suspend fun exists(key: String) = key in objects
                    }
                val service =
                    VenueBrandingService(
                        VenueBrandingRepository(ds, AuditLogRepository(ds), Clock.systemUTC()),
                        storage,
                        MiniAppAbuseProtection(),
                        uploads,
                        Semaphore(1),
                        enabled = true,
                    )
                check(uploads.tryAcquire())
                try {
                    assertFailsWith<TooManyRequestsException> {
                        service.save(101, 8411) { error("The request body must not be read with incomplete admission") }
                    }
                    assertEquals(1, uploads.availablePermits)
                } finally {
                    uploads.release()
                }
                val png =
                    ByteArrayOutputStream().use {
                        check(ImageIO.write(BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png", it))
                        BrandingFile("image/png", Base64.getEncoder().encodeToString(it.toByteArray()))
                    }
                val save =
                    async {
                        service.save(101, 8411) { BrandingChange(0, "warm", 50, 50, logo = png, cover = png) }
                    }
                try {
                    writing.await()
                    assertEquals(0, uploads.availablePermits)
                    assertEquals(1, objects.size)
                    assertEquals(0L, service.saved(101, 8411)?.revision)
                } finally {
                    release.complete(Unit)
                }
                val saved = save.await()
                assertNotNull(saved.logoId)
                assertNotNull(saved.coverId)
                assertEquals(2, objects.size)
                assertEquals(2, uploads.availablePermits)
            }
        }

    @Test
    fun `V149 upgrade preserves venues and the asset fence rejects stale publishers`() =
        runBlocking {
            PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase(), migrate = false).use { ds ->
                val flyway = Flyway.configure().dataSource(ds).locations("classpath:db/migration/postgresql")
                flyway.target("149").load().migrate()
                ds.sql(
                    """
                INSERT INTO venues(id,name,status) OVERRIDING SYSTEM VALUE VALUES
                    (101,'Pre-existing venue','PUBLISHED'),(102,'Private venue','DRAFT');
                INSERT INTO users(telegram_user_id) VALUES (8411),(8412);
                INSERT INTO venue_members(venue_id,user_id,role) VALUES (101,8411,'OWNER'),(102,8412,'OWNER');
                """,
                )
                val current = flyway.target("150").load()
                assertEquals(1, current.migrate().migrationsExecuted)
                current.validate()
                assertEquals("Pre-existing venue", ds.scalar("SELECT name FROM venues WHERE id=101"))
                val now = Instant.parse("2026-08-01T13:00:00Z")
                val repo = VenueBrandingRepository(ds, AuditLogRepository(ds), Clock.fixed(now, ZoneOffset.UTC))
                val cleanup =
                    VenueBrandingRepository(
                        ds,
                        AuditLogRepository(ds),
                        Clock.fixed(now.plusSeconds(3601), ZoneOffset.UTC),
                    )
                val file = ValidatedVenueInfoMedia(byteArrayOf(1, 3, 4), "image/png")
                val old = repo.saved(101, 8411)
                val due = repo.reserve(101, 8411, old.revision, listOf(file)).single()
                assertTrue(due.key in cleanup.cleanupBatch())
                assertFailsWith<VenueInfoMediaConflictException> {
                    repo.publish(101, 8411, old, old.copy(logoId = due.id.toString()), listOf(due))
                }
                assertEquals(old, repo.saved(101, 8411))
                assertFailsWith<ForbiddenException> { repo.saved(101, 8412) }

                val cover = repo.reserve(101, 8411, old.revision, listOf(file)).single()
                val next = old.copy(accent = "pine", coverId = cover.id.toString())
                val racing =
                    listOf(
                        async { runCatching { repo.publish(101, 8411, old, next, listOf(cover)) } },
                        async { runCatching { repo.publish(101, 8411, old, old.copy(accent = "warm"), emptyList()) } },
                    ).map { it.await() }
                assertEquals(1, racing.count { it.isSuccess })
                assertTrue(racing.single { it.isFailure }.exceptionOrNull() is VenueInfoMediaConflictException)
                val winner = repo.saved(101, 8411)
                val active =
                    if (winner.coverId != null) {
                        cover
                    } else {
                        repo.reserve(101, 8411, winner.revision, listOf(file)).single().also {
                            repo.publish(101, 8411, winner, winner.copy(coverId = it.id.toString()), listOf(it))
                        }
                    }
                assertNotNull(repo.currentImage(101, BrandingImage.COVER, active.id, 8411))
                assertNull(repo.currentImage(102, BrandingImage.COVER, active.id, 8412))
                val private = repo.reserve(102, 8412, 0, listOf(file)).single()
                repo.publish(102, 8412, VenueBranding(), VenueBranding(logoId = private.id.toString()), listOf(private))
                val inventory = checkNotNull(javaClass.getResource("/venue-branding/media-inventory.sql")).readText()

                fun inventoryRows() =
                    Json.parseToJsonElement(ds.scalar(inventory)).jsonArray.associate { value ->
                        value.jsonArray.let { it.first().jsonPrimitive.content to it }
                    }

                val archived = inventoryRows()
                assertEquals(setOf(active.key, private.key), archived.keys)
                assertEquals("true", archived.getValue(active.key).last().jsonPrimitive.content)
                assertEquals("false", archived.getValue(private.key).last().jsonPrimitive.content)
                assertEquals(file.checksum, archived.getValue(private.key)[2].jsonPrimitive.content)
                val committed = repo.saved(101, 8411)
                val replacement = repo.reserve(101, 8411, committed.revision, listOf(file)).single()
                assertEquals(archived, inventoryRows(), "Pending uploads are outside the inventory")
                val replaced =
                    repo.publish(
                        101,
                        8411,
                        committed,
                        committed.copy(coverId = replacement.id.toString()),
                        listOf(replacement),
                    )
                assertEquals(setOf(replacement.key, private.key), inventoryRows().keys)
                assertNull(repo.currentImage(101, BrandingImage.COVER, active.id, 8411))
                assertTrue(active.key !in cleanup.cleanupBatch(), "Replacement still falls within retention")
                repo.publish(101, 8411, replaced, replaced.copy(coverId = null), emptyList())
                assertEquals(setOf(private.key), inventoryRows().keys)
                assertNull(repo.currentImage(101, BrandingImage.COVER, replacement.id, 8411))

                ds.sql("UPDATE venues SET status='PUBLISHED' WHERE id=102")
                val publicLogo = inventoryRows().getValue(private.key)
                assertEquals("true", publicLogo.last().jsonPrimitive.content)
                assertTrue(
                    publicLogo[3] != archived.getValue(private.key)[3],
                    "A visibility change fences stale metadata",
                )
                ds.sql("INSERT INTO venue_subscriptions(venue_id,status) VALUES (102,'SUSPENDED')")
                assertEquals("false", inventoryRows().getValue(private.key).last().jsonPrimitive.content)
                assertEquals(
                    "2",
                    ds.scalar(
                        """
                        SELECT count(*) FROM venue_branding_assets
                        WHERE venue_id=101 AND due_at IS NOT NULL AND cleanup_claimed_at IS NULL
                          AND id IN ('${active.id}','${replacement.id}')
                        """,
                    ),
                )
                val remaining = mutableSetOf(active.key, replacement.key, private.key)
                val storage =
                    object : VenueInfoMediaStorage {
                        override val available = true

                        override suspend fun put(
                            key: String,
                            file: ValidatedVenueInfoMedia,
                        ) = error("Unexpected PUT")

                        override suspend fun get(key: String) = file.bytes.takeIf { key in remaining }

                        override suspend fun delete(key: String) {
                            remaining.remove(key)
                        }

                        override suspend fun exists(key: String) = key in remaining
                    }
                val lateRepository =
                    VenueBrandingRepository(
                        ds,
                        AuditLogRepository(ds),
                        Clock.fixed(now.plus(Duration.ofDays(7)), ZoneOffset.UTC),
                    )
                val lateCleanup =
                    VenueBrandingService(
                        lateRepository,
                        storage,
                        MiniAppAbuseProtection(),
                        Semaphore(1),
                        Semaphore(1),
                        enabled = true,
                    )
                lateCleanup.cleanup()
                assertEquals(setOf(private.key), remaining)
                assertEquals(
                    "2",
                    ds.scalar(
                        """
                        SELECT count(*) FROM venue_branding_assets
                        WHERE id IN ('${active.id}','${replacement.id}')
                          AND cleanup_claimed_at IS NOT NULL AND deleted_at IS NOT NULL
                        """,
                    ),
                )
                assertEquals("PUBLISHED", ds.scalar("SELECT status FROM venues WHERE id=101"))
            }
        }

    private fun DataSource.sql(query: String) =
        connection.use {
            it.createStatement().use { statement -> statement.execute(query) }
        }

    private fun DataSource.scalar(query: String) =
        connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(query).use { rows ->
                    check(rows.next())
                    rows.getString(1)
                }
            }
        }
}
