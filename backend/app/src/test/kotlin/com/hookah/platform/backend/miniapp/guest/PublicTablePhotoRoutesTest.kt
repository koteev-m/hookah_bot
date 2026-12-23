package com.hookah.platform.backend.miniapp.guest

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.media.FakeInfoStorage
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoRepository
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.MenuPhotoScope
import com.hookah.platform.backend.miniapp.venue.staff.PhotoFixture
import com.hookah.platform.backend.miniapp.venue.staff.photoTestDataSource
import com.hookah.platform.backend.miniapp.venue.staff.syntheticPhoto
import com.hookah.platform.backend.moduleWithOverrides
import io.ktor.client.call.body
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import org.junit.jupiter.api.Test
import java.util.UUID
import javax.imageio.ImageIO
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PublicTablePhotoRoutesTest {
    @Test
    fun `public photos require a current table and guest-visible item even on cache hits`() =
        testApplication {
            photoTestDataSource(postgres = false).use { ds ->
                val storage = FakeInfoStorage()
                environment {
                    config =
                        MapApplicationConfig(
                            "app.env" to "test",
                            "api.session.jwtSecret" to "test-secret",
                            "telegram.enabled" to "false",
                            "billing.subscription.intervalSeconds" to "0",
                            "db.jdbcUrl" to ds.jdbcUrl,
                            "db.user" to ds.username,
                            "db.password" to "",
                        )
                }
                application {
                    moduleWithOverrides(
                        ModuleOverrides(venueInfoMediaStorage = storage, tableSessionCleanupEnabled = false),
                    )
                }
                startApplication()
                val fixture = PhotoFixture(ds)
                val venue = fixture.venue
                val other = fixture.foreignVenue
                fixture.sql(
                    "INSERT INTO venue_subscriptions(venue_id, status) VALUES ($venue, 'ACTIVE'), ($other, 'ACTIVE')",
                )
                val table = fixture.insert("INSERT INTO venue_tables(venue_id, table_number) VALUES ($venue, 2)")
                fixture.sql("INSERT INTO table_tokens(table_id, token) VALUES ($table, 'photo-table')")
                val photos =
                    MenuItemPhotoService(
                        MenuItemPhotoRepository(ds, AuditLogRepository(ds), fixture.clock),
                        storage,
                        MiniAppAbuseProtection(),
                    )

                suspend fun addItem(
                    owner: Long,
                    venueId: Long,
                ): Pair<Long, UUID> {
                    val category =
                        fixture.insert(
                            "INSERT INTO menu_categories(venue_id, name, sort_order) VALUES ($venueId, 'Tea', 0)",
                        )
                    val item =
                        fixture.insert(
                            "INSERT INTO menu_items(venue_id, category_id, name, price_minor, currency, is_available)" +
                                " VALUES ($venueId, $category, 'Green', 15000, 'RUB', TRUE)",
                        )
                    val id =
                        photos.upload(MenuPhotoScope(venueId, item), owner, UUID.randomUUID(), null, "image/png") {
                            syntheticPhoto(width = 640, height = 360)
                        }
                    return item to id
                }

                val (item, id) = addItem(101, venue)
                val (foreignItem, foreignId) = addItem(104, other)
                val root = "/api/public/table/menu"
                val path = "$root/items/$item/photo/$id"
                val thumbnail = "$path/thumbnail"

                suspend fun read(url: String) = client.get(url) { header("X-Table-Token", "photo-table") }

                val menu = read(root).bodyAsText()
                assertTrue(menu.contains(id.toString()))
                assertFalse(menu.contains(foreignId.toString()))
                assertFalse(menu.contains("venue-info/"))
                for ((url, width) in listOf(path to 640, thumbnail to 320)) {
                    assertEquals(HttpStatusCode.NotFound, client.get(url).status)
                    assertEquals(HttpStatusCode.NotFound, read("$url?venueId=$other").status)
                    val response = read(url)
                    assertEquals(HttpStatusCode.OK, response.status)
                    assertEquals("private, no-store", response.headers[HttpHeaders.CacheControl])
                    assertEquals("nosniff", response.headers["X-Content-Type-Options"])
                    assertEquals(width, ImageIO.read(response.body<ByteArray>().inputStream()).width)
                }
                assertEquals(HttpStatusCode.NotFound, read("$root/items/$foreignItem/photo/$foreignId").status)
                assertEquals(HttpStatusCode.NotFound, read("$root/items/$item/photo/$foreignId").status)
                fixture.sql("UPDATE menu_items SET is_available=FALSE WHERE id=$item")
                assertFalse(read(root).bodyAsText().contains(id.toString()))
                assertEquals(HttpStatusCode.NotFound, read(thumbnail).status)
                fixture.sql("UPDATE menu_items SET is_available=TRUE WHERE id=$item")
                fixture.sql("UPDATE menu_categories SET is_active=FALSE WHERE venue_id=$venue")
                assertEquals(HttpStatusCode.NotFound, read(path).status)
                fixture.sql("UPDATE menu_categories SET is_active=TRUE WHERE venue_id=$venue")
                fixture.sql("UPDATE venue_subscriptions SET status='SUSPENDED' WHERE venue_id=$venue")
                assertEquals(HttpStatusCode.NotFound, read(thumbnail).status)
                fixture.sql("UPDATE venue_subscriptions SET status='ACTIVE' WHERE venue_id=$venue")
                val replacement =
                    photos.upload(MenuPhotoScope(venue, item), 101, UUID.randomUUID(), id, "image/png") {
                        syntheticPhoto()
                    }
                assertEquals(HttpStatusCode.NotFound, read(thumbnail).status)
                assertEquals(HttpStatusCode.NotFound, read(path).status)
                val updated = "$root/items/$item/photo/$replacement"
                assertEquals(HttpStatusCode.OK, read("$updated/thumbnail").status)
                storage.beforeGet = { fixture.sql("UPDATE table_tokens SET is_active=FALSE WHERE table_id=$table") }
                assertEquals(HttpStatusCode.NotFound, read(updated).status)
                assertEquals(0L, fixture.count("SELECT COUNT(*) FROM table_tokens WHERE table_id=$table AND is_active"))
                assertEquals(HttpStatusCode.NotFound, read("$updated/thumbnail").status)
                assertEquals(0L, fixture.count("SELECT COUNT(*) FROM table_sessions"))
            }
        }
}
