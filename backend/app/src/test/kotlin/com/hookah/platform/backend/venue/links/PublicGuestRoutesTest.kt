package com.hookah.platform.backend.venue.links

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.media.BrandingChange
import com.hookah.platform.backend.miniapp.venue.media.BrandingFile
import com.hookah.platform.backend.miniapp.venue.media.FakeInfoStorage
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoRepository
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.media.MenuPhotoScope
import com.hookah.platform.backend.miniapp.venue.media.VenueBrandingRepository
import com.hookah.platform.backend.miniapp.venue.media.VenueBrandingService
import com.hookah.platform.backend.miniapp.venue.staff.PhotoFixture
import com.hookah.platform.backend.miniapp.venue.staff.syntheticPhoto
import com.hookah.platform.backend.moduleWithOverrides
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.sync.Semaphore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant
import java.util.Base64
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val SITE = "https://venue.example"
private const val VENUES = "/api/public/venues"

class PublicGuestRoutesTest {
    @Test
    fun `public search matches partial Cyrillic name and city together and only while listed`() =
        testApplication {
            h2().use { ds ->
                environment { config = configForGuest(ds.jdbcUrl) }
                application { moduleWithOverrides(ModuleOverrides(tableSessionCleanupEnabled = false)) }
                startApplication()
                val f = PhotoFixture(ds)
                val id = f.venue
                f.sql("UPDATE venues SET name='Синий дым', city='Москва' WHERE id=$id")

                suspend fun search(filters: String): List<String> {
                    val response = client.get("$VENUES?$filters")
                    assertEquals(HttpStatusCode.OK, response.status)
                    return Json.parseToJsonElement(response.bodyAsText()).jsonObject.getValue("venues").jsonArray.map {
                        it.jsonObject.getValue("name").jsonPrimitive.content
                    }
                }

                assertEquals(listOf("Синий дым"), search("q=сИН&city=оСК"))
                assertEquals(listOf("Синий дым"), search("q=моск"))
                assertEquals(listOf("Синий дым"), search("city=КВА"))
                assertTrue(search("q=ДЫМ&city=Казань").isEmpty())
                assertTrue(search("q=Чай&city=моск").isEmpty())
                assertTrue(search("q=с_н").isEmpty())
                f.sql("UPDATE venues SET catalog_listed=FALSE WHERE id=$id")
                assertTrue(search("q=сИН&city=оСК").isEmpty())
            }
        }

    @Test
    fun `anonymous guest follows aliases sees only today staff and public hours and leaves no visit or subscription`() =
        testApplication {
            h2().use { ds ->
                val f = PhotoFixture(ds)
                val id = f.venue
                f.clock.now = Instant.parse("2030-01-09T01:00:00Z")
                environment { config = configForGuest(ds.jdbcUrl) }
                application {
                    moduleWithOverrides(
                        ModuleOverrides(
                            tableSessionCleanupEnabled = false,
                            staffScheduleClock = f.clock,
                            staffPhotoStorage = f.storage,
                        ),
                    )
                }
                startApplication()
                f.sql("INSERT INTO venue_public_addresses(slug,venue_id) VALUES ('dym',$id), ('old-dym',$id)")
                f.sql("UPDATE venues SET public_slug='dym', city='Москва', guest_contact='Телефон' WHERE id=$id")
                f.sql("UPDATE venue_settings SET timezone='UTC' WHERE venue_id=$id")
                f.sql(
                    "INSERT INTO venue_booking_hours_overrides(venue_id,service_date,opens_at,closes_at,is_closed) " +
                        "VALUES ($id,'2030-01-08','19:00','02:00',FALSE),($id,'2030-01-09','00:00','00:00',TRUE)",
                )
                f.sql(
                    "INSERT INTO staff_today_visibility(venue_id,staff_profile_id,visibility_date,is_visible," +
                        "updated_by_user_id) VALUES($id,${f.display},'2030-01-09',TRUE,101)," +
                        "($id,${f.linked},'2030-01-09',FALSE,101)",
                )
                val photo = f.upload().current!!.id

                fun counts() =
                    listOf(
                        "users",
                        "venue_subscriptions",
                        "table_sessions",
                        "tab",
                        "orders",
                        "bookings",
                        "visits",
                        "audit_log",
                    ).associateWith { f.count("SELECT COUNT(*) FROM $it") }

                val before = counts()
                val landing =
                    client.get("/v/old-dym?slug=other") {
                        header(HttpHeaders.Host, "other.example")
                        header("X-Forwarded-Host", "other.example")
                    }
                assertEquals(HttpStatusCode.OK, landing.status)
                assertTrue(landing.bodyAsText().contains("$SITE/miniapp/web.html#/v/dym"))
                assertFalse(landing.bodyAsText().contains("t.me/"))
                assertFalse(landing.bodyAsText().contains("other.example"))
                val catalog = client.get("$VENUES?q=photo&city=москва").bodyAsText()
                val row = Json.parseToJsonElement(catalog).jsonObject.getValue("venues").jsonArray.single().jsonObject
                assertEquals("dym", row.getValue("slug").jsonPrimitive.content)

                fun schedule(item: JsonObject) = item.getValue("todaySchedule").jsonObject

                assertEquals("true", schedule(row).getValue("isOpenNow").jsonPrimitive.content)
                assertFalse(catalog.contains("Телефон"))
                assertFalse(client.get("$VENUES?q=Photo&city=Test").bodyAsText().contains("Photo test"))
                assertEquals(HttpStatusCode.BadRequest, client.get("$VENUES?q=${"x".repeat(101)}").status)
                f.sql("UPDATE venues SET catalog_listed=FALSE WHERE id=$id")
                assertFalse(client.get(VENUES).bodyAsText().contains("Photo test"))
                assertEquals(HttpStatusCode.NotFound, client.get("$VENUES/~$id").status)
                val detail = client.get("$VENUES/old-dym?slug=other")
                assertEquals(HttpStatusCode.OK, detail.status)
                assertEquals("private, no-store", detail.headers[HttpHeaders.CacheControl])
                val venue = Json.parseToJsonElement(detail.bodyAsText()).jsonObject.getValue("venue").jsonObject
                assertEquals("$SITE/v/dym", venue.getValue("publicUrl").jsonPrimitive.content)
                assertEquals("Телефон", venue.getValue("guestContact").jsonPrimitive.content)
                assertEquals("02:00", schedule(venue).getValue("closesAt").jsonPrimitive.content)
                val staff = venue.getValue("todayStaff").jsonArray.single().jsonObject
                assertTrue(staff.keys.all { it in setOf("displayName", "roleLabel", "bio", "tags", "photoUrl") })
                assertEquals("Synthetic", staff.getValue("displayName").jsonPrimitive.content)
                val url = staff.getValue("photoUrl").jsonPrimitive.content
                assertEquals("$VENUES/dym/staff/photos/$photo", url)
                assertEquals(HttpStatusCode.OK, client.get(url).status)
                f.sql("UPDATE staff_today_visibility SET is_visible = FALSE WHERE venue_id=$id")
                assertEquals(HttpStatusCode.NotFound, client.get(url).status)
                f.clock.now = Instant.parse("2030-01-09T02:00:00Z")
                val body = client.get("$VENUES/dym").bodyAsText()
                val later = Json.parseToJsonElement(body).jsonObject.getValue("venue").jsonObject
                assertEquals("false", schedule(later).getValue("isOpenNow").jsonPrimitive.content)
                assertFalse(later.toString().contains("Synthetic"))
                assertEquals(HttpStatusCode.OK, client.get("$VENUES/dym/menu").status)
                assertEquals(before, counts())
                assertEquals(HttpStatusCode.Unauthorized, client.get("/api/guest/catalog").status)
                assertEquals(HttpStatusCode.Unauthorized, client.get("/api/guest/bookings").status)
                f.sql("INSERT INTO venue_subscriptions(venue_id, status) VALUES ($id, 'SUSPENDED')")
                for (path in listOf("/v/dym", "$VENUES/dym", "$VENUES/old-dym/menu", url)) {
                    assertEquals(HttpStatusCode.NotFound, client.get(path).status)
                }
            }
        }

    @Test
    fun `menu uses guest stock and photo visibility including removal while reading and slugless listing`() =
        testApplication {
            h2().use { ds ->
                val storage = FakeInfoStorage()
                environment { config = configForGuest(ds.jdbcUrl) }
                application {
                    moduleWithOverrides(
                        ModuleOverrides(
                            venueInfoMediaStorage = storage,
                            venueBrandingEnabled = true,
                            tableSessionCleanupEnabled = false,
                        ),
                    )
                }
                startApplication()
                val f = PhotoFixture(ds)
                val id = f.venue
                val path = "$VENUES/~$id"
                val menu = "$path/menu"
                f.sql("INSERT INTO venue_subscriptions(venue_id, status) VALUES ($id, 'ACTIVE')")
                val category = f.insert("INSERT INTO menu_categories(venue_id,name) VALUES ($id,'Чай')")
                val item =
                    f.insert(
                        "INSERT INTO menu_items(venue_id,category_id,name,price_minor) " +
                            "VALUES ($id,$category,'Улун',35000)",
                    )
                f.sql(
                    "INSERT INTO menu_item_options(venue_id,item_id,name,price_delta_minor,is_available) " +
                        "VALUES ($id,$item,'Лимон',5000,TRUE),($id,$item,'Мёд',1000,FALSE)",
                )
                val abuse = MiniAppAbuseProtection()
                val audit = AuditLogRepository(ds)
                val photos = MenuItemPhotoService(MenuItemPhotoRepository(ds, audit, f.clock), storage, abuse)
                val photo =
                    photos.upload(MenuPhotoScope(id, item), 101, UUID.randomUUID(), null, "image/png") {
                        syntheticPhoto()
                    }
                val brand =
                    VenueBrandingService(
                        VenueBrandingRepository(ds, audit, f.clock),
                        storage,
                        abuse,
                        Semaphore(2),
                        Semaphore(1),
                        enabled = true,
                    )
                val logo = BrandingFile("image/png", Base64.getEncoder().encodeToString(syntheticPhoto()))
                val saved = brand.save(id, 101) { BrandingChange(0, "warm", 50, 50, logo = logo) }
                val logoUrl = "$path/branding/logo/${saved.logoId}"
                val thumb = "$menu/items/$item/photo/$photo/thumbnail"
                assertTrue(client.get(VENUES).bodyAsText().contains(saved.logoId!!))
                assertEquals(HttpStatusCode.OK, client.get(path).status)
                assertEquals(HttpStatusCode.OK, client.get(logoUrl).status)
                val data = client.get(menu).bodyAsText()
                for (value in listOf("Улун", "Лимон", "35000", "5000", photo.toString())) {
                    assertTrue(data.contains(value))
                }
                assertFalse(data.contains("Мёд"))
                assertFalse(data.contains("venue-info/"))
                assertEquals(HttpStatusCode.OK, client.get(thumb).status)
                val wrong = thumb.replace("~$id/", "~${f.foreignVenue}/")
                assertEquals(HttpStatusCode.NotFound, client.get(wrong).status)
                f.sql("UPDATE menu_items SET is_available=FALSE WHERE id=$item")
                assertFalse(client.get(menu).bodyAsText().contains("Улун"))
                assertEquals(HttpStatusCode.NotFound, client.get(thumb).status)
                f.sql("UPDATE menu_items SET is_available=TRUE WHERE id=$item")
                storage.beforeGet = { f.sql("UPDATE venues SET catalog_listed=FALSE WHERE id=$id") }
                assertEquals(HttpStatusCode.NotFound, client.get(logoUrl).status)
                assertEquals(HttpStatusCode.NotFound, client.get(path).status)
                assertEquals(HttpStatusCode.NotFound, client.get(menu).status)
                assertEquals(HttpStatusCode.NotFound, client.get(thumb).status)
            }
        }

    private fun configForGuest(url: String) =
        MapApplicationConfig(
            "app.env" to "test",
            "db.jdbcUrl" to url,
            "db.user" to "sa",
            "db.password" to "",
            "api.session.jwtSecret" to "public-guest-fixture",
            "telegram.enabled" to "false",
            "api.browser.origin" to SITE,
            "cors.allowedHosts" to SITE,
            "venue.staffInviteSecretPepper" to "public-guest-test-pepper",
            "api.browser.secret" to Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32) { 7 }),
            "billing.subscription.intervalSeconds" to "0",
        )
}
