package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.ModuleOverrides
import com.hookah.platform.backend.api.ApiErrorCodes
import com.hookah.platform.backend.api.VenueInfoMediaUnavailableException
import com.hookah.platform.backend.miniapp.guest.api.GuestTodayStaffResponse
import com.hookah.platform.backend.miniapp.guest.api.VenueInfoSectionsResponse
import com.hookah.platform.backend.miniapp.guest.api.VenueResponse
import com.hookah.platform.backend.miniapp.session.SessionTokenConfig
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.venue.media.BRANDING_BODY_LIMIT
import com.hookah.platform.backend.miniapp.venue.media.BrandingChange
import com.hookah.platform.backend.miniapp.venue.media.BrandingFile
import com.hookah.platform.backend.miniapp.venue.media.ValidatedVenueInfoMedia
import com.hookah.platform.backend.miniapp.venue.media.VenueBranding
import com.hookah.platform.backend.miniapp.venue.media.VenueInfoMediaStorage
import com.hookah.platform.backend.module
import com.hookah.platform.backend.moduleWithOverrides
import com.hookah.platform.backend.telegram.TelegramDownloadedFile
import com.hookah.platform.backend.test.assertApiErrorEnvelope
import com.hookah.platform.backend.test.seedH2TelegramActor
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.config.MapApplicationConfig
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.sql.Connection
import java.sql.DriverManager
import java.sql.Statement
import java.sql.Time
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class VenueGuestPreviewRoutesTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `owner and manager preview exactly matches published guest state`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-published")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val fixture = seedPublishedPreview(jdbcUrl)
            val token = issueToken(config, ACTOR_USER_ID)

            val guestVenueResponse =
                client.getAuthenticated("/api/guest/venue/${fixture.venueId}", token)
            val guestSectionsResponse =
                client.getAuthenticated("/api/guest/venue/${fixture.venueId}/info-sections", token)
            assertEquals(HttpStatusCode.OK, guestVenueResponse.status)
            assertEquals(HttpStatusCode.OK, guestSectionsResponse.status)
            val guestVenue =
                json.decodeFromString(VenueResponse.serializer(), guestVenueResponse.bodyAsText())
            val guestSections =
                json.decodeFromString(
                    VenueInfoSectionsResponse.serializer(),
                    guestSectionsResponse.bodyAsText(),
                )

            val ownerPreviewResponse =
                client.getAuthenticated("/api/venue/${fixture.venueId}/guest-preview", token)
            assertEquals(HttpStatusCode.OK, ownerPreviewResponse.status)
            assertEquals("no-store", ownerPreviewResponse.headers[HttpHeaders.CacheControl])
            val ownerPreviewBody = ownerPreviewResponse.bodyAsText()
            val ownerPreview =
                json.decodeFromString(VenueGuestPreviewResponse.serializer(), ownerPreviewBody)
            assertEquals(VenueGuestPreviewMode.PUBLISHED_PUBLIC, ownerPreview.mode)
            assertNull(ownerPreview.venueAvailabilityLabel)
            assertEquals(VenueGuestPreviewSource.SAVED_STATE, ownerPreview.source)
            assertEquals(guestVenue.venue, ownerPreview.venue)
            assertEquals(
                guestSections.sections,
                ownerPreview.infoSections,
            )

            val venue = guestVenue.venue
            assertEquals((1..7).toList(), venue.weeklyHours.map { it.weekday })
            assertEquals(7, venue.weeklyHours.size)
            assertEquals(true, venue.weeklyHours.single { it.weekday == 7 }.isClosed)
            assertEquals(
                fixture.exceptionDates.map(LocalDate::toString),
                venue.dateExceptions.map { it.serviceDate },
            )
            assertEquals(
                listOf("Особый вечер", "Санитарный день"),
                venue.dateExceptions.map { it.guestNote },
            )
            assertEquals(listOf(PUBLIC_STAFF_NAME), venue.todayStaff.map { it.displayName })
            assertEquals(listOf(ACTIVE_PROMOTION_TITLE), venue.promotions.map { it.title })
            assertEquals(listOf(PUBLIC_SECTION_TITLE), guestSections.sections.map { it.title })
            assertEquals(1, guestSections.sections.single().media.size)
            assertTrue(guestSections.sections.single().media.single().url.startsWith("/api/guest/venue/"))
            assertPublicOnly(ownerPreviewBody)

            updateMembershipRole(jdbcUrl, fixture.venueId, ACTOR_USER_ID, "MANAGER")
            val managerPreviewResponse =
                client.getAuthenticated("/api/venue/${fixture.venueId}/guest-preview", token)
            assertEquals(HttpStatusCode.OK, managerPreviewResponse.status)
            assertEquals("no-store", managerPreviewResponse.headers[HttpHeaders.CacheControl])
            val managerPreview =
                json.decodeFromString(
                    VenueGuestPreviewResponse.serializer(),
                    managerPreviewResponse.bodyAsText(),
                )
            assertEquals(VenueGuestPreviewMode.PUBLISHED_PUBLIC, managerPreview.mode)
            assertEquals(guestVenue.venue, managerPreview.venue)
            assertEquals(guestSections.sections, managerPreview.infoSections)
        }

    @Test
    fun `staff module settings keep Guest Today and both Preview modes on one saved projection`() =
        testApplication {
            val now = Instant.parse("2026-08-04T14:00:00Z")
            val today = LocalDate.of(2026, 8, 4)
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-staff-module")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application {
                moduleWithOverrides(ModuleOverrides(staffScheduleClock = Clock.fixed(now, ZoneOffset.UTC)))
            }
            client.get("/health")

            val fixture = seedPublishedPreview(jdbcUrl, today = today)
            val token = issueToken(config, ACTOR_USER_ID)

            suspend fun publicSurfaceNames(): List<List<String>> {
                val venueResponse = client.getAuthenticated("/api/guest/venue/${fixture.venueId}", token)
                val todayResponse =
                    client.getAuthenticated("/api/guest/venue/${fixture.venueId}/today-staff", token)
                val previewResponse = client.getAuthenticated(previewPath(fixture.venueId), token)
                assertEquals(HttpStatusCode.OK, venueResponse.status)
                assertEquals(HttpStatusCode.OK, todayResponse.status)
                assertEquals(HttpStatusCode.OK, previewResponse.status)
                val venue = json.decodeFromString(VenueResponse.serializer(), venueResponse.bodyAsText())
                val standalone =
                    json.decodeFromString(GuestTodayStaffResponse.serializer(), todayResponse.bodyAsText())
                val preview =
                    json.decodeFromString(VenueGuestPreviewResponse.serializer(), previewResponse.bodyAsText())
                assertEquals(VenueGuestPreviewMode.PUBLISHED_PUBLIC, preview.mode)
                assertPublicOnly(venueResponse.bodyAsText())
                assertPublicOnly(todayResponse.bodyAsText())
                assertPublicOnly(previewResponse.bodyAsText())
                return listOf(
                    venue.venue.todayStaff.map { it.displayName },
                    standalone.staff.map { it.displayName },
                    preview.venue.todayStaff.map { it.displayName },
                )
            }

            assertEquals(List(3) { listOf(PUBLIC_STAFF_NAME) }, publicSurfaceNames())

            updateStaffModuleSettings(
                jdbcUrl = jdbcUrl,
                venueId = fixture.venueId,
                moduleEnabled = true,
                guestVisible = true,
                source = "SCHEDULE",
            )
            assertEquals(List(3) { listOf(PUBLIC_STAFF_NAME) }, publicSurfaceNames())
            val scheduledStandalone =
                client.getAuthenticated("/api/guest/venue/${fixture.venueId}/today-staff", token).let { response ->
                    json.decodeFromString(GuestTodayStaffResponse.serializer(), response.bodyAsText())
                }
            assertNull(scheduledStandalone.staff.single().startsAt)
            assertNull(scheduledStandalone.staff.single().endsAt)

            updateStaffModuleSettings(
                jdbcUrl = jdbcUrl,
                venueId = fixture.venueId,
                moduleEnabled = true,
                guestVisible = false,
                source = "SCHEDULE",
            )
            assertEquals(List(3) { emptyList() }, publicSurfaceNames())

            updateStaffModuleSettings(
                jdbcUrl = jdbcUrl,
                venueId = fixture.venueId,
                moduleEnabled = false,
                guestVisible = true,
                source = "MANUAL",
            )
            assertEquals(List(3) { emptyList() }, publicSurfaceNames())

            DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
                connection.prepareStatement("UPDATE venues SET status = 'DRAFT' WHERE id = ?").use { statement ->
                    statement.setLong(1, fixture.venueId)
                    statement.executeUpdate()
                }
            }
            updateStaffModuleSettings(
                jdbcUrl = jdbcUrl,
                venueId = fixture.venueId,
                moduleEnabled = true,
                guestVisible = true,
                source = "MANUAL",
            )
            val privatePreviewResponse = client.getAuthenticated(previewPath(fixture.venueId), token)
            assertEquals(HttpStatusCode.OK, privatePreviewResponse.status)
            val privatePreview =
                json.decodeFromString(
                    VenueGuestPreviewResponse.serializer(),
                    privatePreviewResponse.bodyAsText(),
                )
            assertEquals(VenueGuestPreviewMode.PRIVATE_DRAFT, privatePreview.mode)
            assertEquals(listOf(PUBLIC_STAFF_NAME), privatePreview.venue.todayStaff.map { it.displayName })
            assertPublicOnly(privatePreviewResponse.bodyAsText())

            updateStaffModuleSettings(
                jdbcUrl = jdbcUrl,
                venueId = fixture.venueId,
                moduleEnabled = true,
                guestVisible = false,
                source = "MANUAL",
            )
            val hiddenPrivatePreview =
                client.getAuthenticated(previewPath(fixture.venueId), token).let { response ->
                    assertEquals(HttpStatusCode.OK, response.status)
                    json.decodeFromString(VenueGuestPreviewResponse.serializer(), response.bodyAsText())
                }
            assertEquals(VenueGuestPreviewMode.PRIVATE_DRAFT, hiddenPrivatePreview.mode)
            assertTrue(hiddenPrivatePreview.venue.todayStaff.isEmpty())
        }

    @Test
    fun `staff and foreign venue are denied for every preview read`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-rbac")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val staffVenueId =
                seedVenueWithMembership(
                    jdbcUrl = jdbcUrl,
                    userId = ACTOR_USER_ID,
                    role = "STAFF",
                    status = VenueStatus.PUBLISHED,
                    marker = "staff-owned",
                )
            val foreignVenueId =
                seedVenueWithMembership(
                    jdbcUrl = jdbcUrl,
                    userId = FOREIGN_USER_ID,
                    role = "OWNER",
                    status = VenueStatus.PUBLISHED,
                    marker = "foreign-owned",
                )
            val token = issueToken(config, ACTOR_USER_ID)

            listOf(staffVenueId, foreignVenueId).forEach { venueId ->
                previewPaths(venueId).forEach { path ->
                    val response = client.getAuthenticated(path, token)
                    assertEquals(HttpStatusCode.Forbidden, response.status)
                    assertEquals("no-store", response.headers[HttpHeaders.CacheControl])
                    assertApiErrorEnvelope(response, ApiErrorCodes.FORBIDDEN)
                }
            }
        }

    @Test
    fun `owner and manager receive private saved state for supported unavailable venues`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-unavailable")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val privateVenues =
                listOf(
                    VenueStatus.DRAFT,
                    VenueStatus.HIDDEN,
                    VenueStatus.PAUSED,
                    VenueStatus.SUSPENDED,
                ).associateWith { status ->
                    seedVenueWithMembership(
                        jdbcUrl = jdbcUrl,
                        userId = ACTOR_USER_ID,
                        role = "OWNER",
                        status = status,
                        marker = "private-${status.name.lowercase()}",
                    )
                }
            val blockedVenueId =
                seedVenueWithMembership(
                    jdbcUrl = jdbcUrl,
                    userId = ACTOR_USER_ID,
                    role = "OWNER",
                    status = VenueStatus.PUBLISHED,
                    marker = "private-blocked-subscription",
                    subscriptionStatus = "SUSPENDED_BY_PLATFORM",
                )
            val token = issueToken(config, ACTOR_USER_ID)

            privateVenues.forEach { (status, venueId) ->
                val response = client.getAuthenticated(previewPath(venueId), token)
                assertEquals(HttpStatusCode.OK, response.status)
                assertEquals("no-store", response.headers[HttpHeaders.CacheControl])
                val preview =
                    json.decodeFromString(
                        VenueGuestPreviewResponse.serializer(),
                        response.bodyAsText(),
                    )
                assertEquals(VenueGuestPreviewMode.PRIVATE_DRAFT, preview.mode)
                assertEquals(expectedPrivateLabel(status), preview.venueAvailabilityLabel)
                assertEquals(status.dbValue, preview.venue.status)
                assertEquals(VenueGuestPreviewSource.SAVED_STATE, preview.source)
                assertEquals(
                    listOf("private-${status.name.lowercase()}"),
                    preview.infoSections.map { it.title },
                )
            }

            val blockedResponse = client.getAuthenticated(previewPath(blockedVenueId), token)
            assertEquals(HttpStatusCode.OK, blockedResponse.status)
            val blockedPreview =
                json.decodeFromString(
                    VenueGuestPreviewResponse.serializer(),
                    blockedResponse.bodyAsText(),
                )
            assertEquals(VenueGuestPreviewMode.PRIVATE_DRAFT, blockedPreview.mode)
            assertEquals("Заведение приостановлено.", blockedPreview.venueAvailabilityLabel)
            assertEquals(VenueStatus.PUBLISHED.dbValue, blockedPreview.venue.status)

            val draftVenueId = privateVenues.getValue(VenueStatus.DRAFT)
            updateMembershipRole(jdbcUrl, draftVenueId, ACTOR_USER_ID, "MANAGER")
            val managerResponse = client.getAuthenticated(previewPath(draftVenueId), token)
            assertEquals(HttpStatusCode.OK, managerResponse.status)
            assertEquals(
                VenueGuestPreviewMode.PRIVATE_DRAFT,
                json.decodeFromString(
                    VenueGuestPreviewResponse.serializer(),
                    managerResponse.bodyAsText(),
                ).mode,
            )
        }

    @Test
    fun `the preview denial contract neither grants a shift nor discloses a deleted venue to staff`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-hours")
            val config = buildConfig(jdbcUrl)
            environment { this.config = config }
            application { module() }
            client.get("/health")

            val manager =
                seedVenueWithMembership(
                    jdbcUrl = jdbcUrl,
                    userId = ACTOR_USER_ID,
                    role = "MANAGER",
                    status = VenueStatus.PUBLISHED,
                    marker = "private-off",
                )
            val staff = seedVenueWithMembership(jdbcUrl, ACTOR_USER_ID, "STAFF", VenueStatus.DELETED, "private-staff")
            DriverManager.getConnection(jdbcUrl, "sa", "").use { c ->
                c.createStatement().use { it.executeUpdate("UPDATE venues SET duty_epoch='test' WHERE id=$manager") }
            }
            val token = issueToken(config, ACTOR_USER_ID)
            for (venue in listOf(manager, staff)) {
                for (path in previewPaths(venue)) {
                    val denied = client.getAuthenticated(path, token)
                    assertEquals(HttpStatusCode.Forbidden, denied.status)
                    assertEquals("no-store", denied.headers[HttpHeaders.CacheControl])
                    assertApiErrorEnvelope(denied, if (venue == manager) "DUTY_REQUIRED" else ApiErrorCodes.FORBIDDEN)
                    assertFalse(denied.bodyAsText().contains("private-"))
                }
            }
        }

    @Test
    fun `archived and deleted venues return safe unavailable preview without private state`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-deleted")
            val config = buildConfig(jdbcUrl)

            environment { this.config = config }
            application { module() }
            client.get("/health")

            val unavailableVenueIds =
                listOf(VenueStatus.ARCHIVED, VenueStatus.DELETED).map { status ->
                    seedVenueWithMembership(
                        jdbcUrl = jdbcUrl,
                        userId = ACTOR_USER_ID,
                        role = "OWNER",
                        status = status,
                        marker = "private-${status.name.lowercase()}",
                    )
                }
            val token = issueToken(config, ACTOR_USER_ID)

            unavailableVenueIds.forEach { venueId ->
                previewPaths(venueId).forEach { path ->
                    val response = client.getAuthenticated(path, token)
                    assertEquals(HttpStatusCode.NotFound, response.status)
                    assertEquals("no-store", response.headers[HttpHeaders.CacheControl])
                    val error = assertApiErrorEnvelope(response, ApiErrorCodes.NOT_FOUND)
                    assertEquals(UNAVAILABLE_MESSAGE, error.error.message)
                    assertFalse(response.bodyAsText().contains("private-"))
                }
            }
        }

    @Test
    fun `private preview preserves child visibility and serves media only through authenticated proxy`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-guest-preview-private-projection")
            val config = buildConfig(jdbcUrl)
            val downloadedFileIds = mutableListOf<String>()

            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(
                        telegramFileDownloader = { fileId ->
                            downloadedFileIds += fileId
                            TelegramDownloadedFile(
                                bytes = "preview-image".toByteArray(),
                                contentType = ContentType.Image.PNG,
                            )
                        },
                    ),
                )
            }
            client.get("/health")

            val fixture = seedPublishedPreview(jdbcUrl, status = VenueStatus.DRAFT)
            val ownerToken = issueToken(config, ACTOR_USER_ID)
            val previewResponse = client.getAuthenticated(previewPath(fixture.venueId), ownerToken)

            assertEquals(HttpStatusCode.OK, previewResponse.status)
            assertEquals("no-store", previewResponse.headers[HttpHeaders.CacheControl])
            val body = previewResponse.bodyAsText()
            val preview =
                json.decodeFromString(
                    VenueGuestPreviewResponse.serializer(),
                    body,
                )
            assertEquals(VenueGuestPreviewMode.PRIVATE_DRAFT, preview.mode)
            assertEquals("Заведение ещё не опубликовано.", preview.venueAvailabilityLabel)
            assertEquals(listOf(PUBLIC_STAFF_NAME), preview.venue.todayStaff.map { it.displayName })
            assertNull(preview.venue.todayStaff.single().photoRef)
            assertEquals(listOf(ACTIVE_PROMOTION_TITLE), preview.venue.promotions.map { it.title })
            assertEquals(listOf(PUBLIC_SECTION_TITLE), preview.infoSections.map { it.title })
            val media = preview.infoSections.single().media.single()
            assertEquals(
                "/api/venue/${fixture.venueId}/guest-preview/info-sections/" +
                    "${fixture.publicSectionId}/media/${fixture.publicMediaId}",
                media.url,
            )
            assertPublicOnly(body)

            val mediaResponse = client.getAuthenticated(media.url, ownerToken)
            assertEquals(HttpStatusCode.OK, mediaResponse.status)
            assertEquals("no-store", mediaResponse.headers[HttpHeaders.CacheControl])
            assertEquals("preview-image", mediaResponse.bodyAsText())
            assertEquals(listOf("public-telegram-file"), downloadedFileIds)

            val hiddenMediaResponse =
                client.getAuthenticated(
                    "/api/venue/${fixture.venueId}/guest-preview/info-sections/" +
                        "${fixture.privateSectionId}/media/${fixture.privateMediaId}",
                    ownerToken,
                )
            assertEquals(HttpStatusCode.NotFound, hiddenMediaResponse.status)
            assertEquals("no-store", hiddenMediaResponse.headers[HttpHeaders.CacheControl])
            assertEquals(listOf("public-telegram-file"), downloadedFileIds)

            val foreignResponse =
                client.getAuthenticated(media.url, issueToken(config, FOREIGN_USER_ID))
            assertEquals(HttpStatusCode.Forbidden, foreignResponse.status)
            assertEquals("no-store", foreignResponse.headers[HttpHeaders.CacheControl])
            assertEquals(listOf("public-telegram-file"), downloadedFileIds)
        }

    @Test
    fun `branding saves atomically and is scoped to guest and private preview availability`() =
        testApplication {
            val jdbcUrl = buildJdbcUrl("venue-branding")
            val config = buildConfig(jdbcUrl)
            val objects = ConcurrentHashMap<String, ByteArray>()
            var failAfter: Int? = null
            val storage =
                object : VenueInfoMediaStorage {
                    override val available = true

                    override suspend fun put(
                        key: String,
                        file: ValidatedVenueInfoMedia,
                    ) {
                        failAfter?.let {
                            if (it == 0) throw VenueInfoMediaUnavailableException()
                            failAfter = it - 1
                        }
                        objects[key] = file.bytes
                    }

                    override suspend fun get(key: String) = objects[key]

                    override suspend fun delete(key: String) {
                        objects.remove(key)
                    }

                    override suspend fun exists(key: String) = key in objects.keys
                }
            environment { this.config = config }
            application {
                moduleWithOverrides(
                    ModuleOverrides(venueBrandingEnabled = true, venueInfoMediaStorage = storage),
                )
            }
            client.get("/health")
            val fixture = seedPublishedPreview(jdbcUrl)
            val owner = issueToken(config, ACTOR_USER_ID)
            val foreign = issueToken(config, FOREIGN_USER_ID)
            val venue = fixture.venueId
            val manage = "/api/venue/$venue/branding"
            val public = "/api/guest/venue/$venue"
            val preview = previewPath(venue)
            val png =
                ByteArrayOutputStream().use {
                    ImageIO.write(BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png", it)
                    Base64.getEncoder().encodeToString(it.toByteArray())
                }
            val file = BrandingFile("image/png", png)
            val first = BrandingChange(0, "warm", 17, 62, logo = file, cover = file)

            suspend fun save(
                change: BrandingChange,
                token: String = owner,
            ) = client.put(manage) {
                headers {
                    append(HttpHeaders.Authorization, "Bearer $token")
                    append(HttpHeaders.ContentType, "application/json")
                }
                setBody(json.encodeToString(BrandingChange.serializer(), change))
            }

            suspend fun guest() =
                json.decodeFromString<VenueResponse>(
                    client.getAuthenticated(public, owner).bodyAsText(),
                ).venue

            suspend fun saved() =
                json.decodeFromJsonElement(
                    VenueBranding.serializer(),
                    json.parseToJsonElement(
                        client.getAuthenticated(manage, owner).bodyAsText(),
                    ).jsonObject.getValue("branding"),
                )

            val oversized =
                client.put(manage) {
                    headers {
                        append(HttpHeaders.Authorization, "Bearer $owner")
                        append(HttpHeaders.ContentType, "application/json")
                    }
                    setBody(ByteArray(BRANDING_BODY_LIMIT + 1))
                }
            assertEquals(HttpStatusCode.PayloadTooLarge, oversized.status)
            assertTrue(objects.isEmpty())
            assertEquals(0L, saved().revision)

            assertEquals(HttpStatusCode.Forbidden, save(first, foreign).status)
            assertEquals(HttpStatusCode.OK, save(first).status)
            val committed = saved()
            val id = requireNotNull(committed.coverId)
            val logo = requireNotNull(committed.logoId)
            assertEquals(1L, committed.revision)
            assertEquals("warm", committed.accent)
            assertEquals(62, committed.cropY)
            assertEquals(committed, guest().branding)
            assertEquals(VenueStatus.PUBLISHED.dbValue, guest().status)
            assertTrue(guest().promotions.isNotEmpty())
            assertEquals(HttpStatusCode.OK, client.getAuthenticated("$public/branding/cover/$id", owner).status)
            assertEquals(HttpStatusCode.NotFound, client.getAuthenticated("$public/branding/logo/$id", owner).status)
            assertEquals(HttpStatusCode.Forbidden, client.getAuthenticated("$manage/cover/$id", foreign).status)
            assertEquals(HttpStatusCode.OK, client.getAuthenticated("$preview/branding/cover/$id", owner).status)
            assertEquals(
                HttpStatusCode.Forbidden,
                client.getAuthenticated("$preview/branding/cover/$id", foreign).status,
            )
            assertEquals(HttpStatusCode.Conflict, save(first).status)

            assertEquals(HttpStatusCode.OK, client.getAuthenticated("$public/branding/logo/$logo", owner).status)
            failAfter = 1
            assertEquals(HttpStatusCode.ServiceUnavailable, save(first.copy(revision = 1, accent = "pine")).status)
            assertEquals(committed, saved())
            assertEquals(3, objects.size, "Partial upload keeps an orphan for cleanup")
            failAfter = null
            updateMembershipRole(jdbcUrl, venue, ACTOR_USER_ID, "STAFF")
            assertEquals(HttpStatusCode.Forbidden, save(first.copy(revision = 1)).status)
            updateMembershipRole(jdbcUrl, venue, ACTOR_USER_ID, "MANAGER")
            assertEquals(HttpStatusCode.OK, save(BrandingChange(1, "pine", 50, 50, removeCover = true)).status)
            assertNull(saved().coverId)
            assertEquals(logo, saved().logoId)
            assertEquals(HttpStatusCode.NotFound, client.getAuthenticated("$public/branding/cover/$id", owner).status)
            assertTrue(objects.isNotEmpty(), "Replacement/removal keeps bytes during retention")
            assertEquals(VenueStatus.PUBLISHED.dbValue, guest().status)
        }

    private fun seedPublishedPreview(
        jdbcUrl: String,
        status: VenueStatus = VenueStatus.PUBLISHED,
        today: LocalDate = LocalDate.now(ZoneId.of("UTC")),
    ): PublishedPreviewFixture =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            seedUser(connection, ACTOR_USER_ID)
            val venueId =
                insertVenue(
                    connection = connection,
                    status = status,
                    marker = "published",
                    name = "Опубликованная карточка",
                )
            insertMembership(connection, venueId, ACTOR_USER_ID, "OWNER")
            insertSubscription(connection, venueId, "ACTIVE")
            insertVenueSettings(connection, venueId, "UTC")

            (1..7).forEach { weekday ->
                insertWeeklyHours(
                    connection = connection,
                    venueId = venueId,
                    weekday = weekday,
                    opensAt = if (weekday == 7) "00:00:00" else "12:00:00",
                    closesAt = if (weekday == 7) "00:00:00" else "23:00:00",
                    isClosed = weekday == 7,
                )
            }
            val exceptionDates = listOf(today.plusDays(3), today.plusDays(10))
            insertDateException(
                connection = connection,
                venueId = venueId,
                serviceDate = exceptionDates[0],
                opensAt = "14:00:00",
                closesAt = "22:00:00",
                isClosed = false,
                guestNote = "Особый вечер",
            )
            insertDateException(
                connection = connection,
                venueId = venueId,
                serviceDate = exceptionDates[1],
                opensAt = "00:00:00",
                closesAt = "00:00:00",
                isClosed = true,
                guestNote = "Санитарный день",
            )

            insertStaffWithTodayShift(
                connection = connection,
                venueId = venueId,
                displayName = PUBLIC_STAFF_NAME,
                isGuestVisible = true,
                shiftDate = today,
            )
            insertStaffWithTodayShift(
                connection = connection,
                venueId = venueId,
                displayName = PRIVATE_STAFF_MARKER,
                isGuestVisible = false,
                shiftDate = today,
            )

            insertPromotion(
                connection = connection,
                venueId = venueId,
                title = ACTIVE_PROMOTION_TITLE,
                status = "ACTIVE",
                startsAt = Instant.now().minusSeconds(86_400),
                endsAt = Instant.now().plusSeconds(86_400),
            )
            insertPromotion(
                connection = connection,
                venueId = venueId,
                title = DRAFT_PROMOTION_MARKER,
                status = "DRAFT",
                startsAt = Instant.now().minusSeconds(86_400),
                endsAt = Instant.now().plusSeconds(86_400),
            )
            insertPromotion(
                connection = connection,
                venueId = venueId,
                title = PAUSED_PROMOTION_MARKER,
                status = "PAUSED",
                startsAt = Instant.now().minusSeconds(86_400),
                endsAt = Instant.now().plusSeconds(86_400),
            )
            insertPromotion(
                connection = connection,
                venueId = venueId,
                title = ARCHIVED_PROMOTION_MARKER,
                status = "ARCHIVED",
                startsAt = Instant.now().minusSeconds(86_400),
                endsAt = Instant.now().plusSeconds(86_400),
            )

            val publicSectionId =
                insertInfoSection(
                    connection = connection,
                    venueId = venueId,
                    title = PUBLIC_SECTION_TITLE,
                    text = "Только опубликованная информация.",
                    isVisible = true,
                )
            val publicMediaId = insertInfoMedia(connection, publicSectionId, "public-telegram-file")
            val privateSectionId =
                insertInfoSection(
                    connection = connection,
                    venueId = venueId,
                    title = PRIVATE_SECTION_MARKER,
                    text = PRIVATE_SECTION_MARKER,
                    isVisible = false,
                )
            val privateMediaId = insertInfoMedia(connection, privateSectionId, PRIVATE_MEDIA_MARKER)

            PublishedPreviewFixture(
                venueId = venueId,
                exceptionDates = exceptionDates,
                publicSectionId = publicSectionId,
                publicMediaId = publicMediaId,
                privateSectionId = privateSectionId,
                privateMediaId = privateMediaId,
            )
        }

    private fun seedVenueWithMembership(
        jdbcUrl: String,
        userId: Long,
        role: String,
        status: VenueStatus,
        marker: String,
        subscriptionStatus: String = "ACTIVE",
    ): Long =
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            seedUser(connection, userId)
            val venueId =
                insertVenue(
                    connection = connection,
                    status = status,
                    marker = marker,
                    name = "Venue $marker",
                )
            insertMembership(connection, venueId, userId, role)
            insertSubscription(connection, venueId, subscriptionStatus)
            insertInfoSection(
                connection = connection,
                venueId = venueId,
                title = marker,
                text = marker,
                isVisible = true,
            )
            venueId
        }

    private fun insertVenue(
        connection: Connection,
        status: VenueStatus,
        marker: String,
        name: String,
    ): Long =
        connection.prepareStatement(
            """
            INSERT INTO venues (
                name,
                city,
                address,
                status,
                country_code,
                formatted_address,
                guest_contact,
                card_description
            )
            VALUES (?, 'Москва', 'Новый Арбат, 24', ?, 'RU', 'Россия, Москва, Новый Арбат, 24', ?, ?)
            """.trimIndent(),
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setString(1, name)
            statement.setString(2, status.dbValue)
            statement.setString(3, "+7 999 000-00-00")
            statement.setString(4, "Описание $marker")
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                if (keys.next()) keys.getLong(1) else error("Failed to insert venue")
            }
        }

    private fun seedUser(
        connection: Connection,
        userId: Long,
    ) {
        connection.prepareStatement(
            """
            MERGE INTO users (telegram_user_id, username, first_name, last_name, telegram_subject)
            KEY (telegram_user_id)
            VALUES (?, ?, 'Test', 'User', ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, userId)
            statement.setLong(3, userId)
            statement.setString(2, "user$userId")
            statement.executeUpdate()
        }
    }

    private fun insertMembership(
        connection: Connection,
        venueId: Long,
        userId: Long,
        role: String,
    ) {
        connection.prepareStatement(
            "INSERT INTO venue_members (venue_id, user_id, role) VALUES (?, ?, ?)",
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, userId)
            statement.setString(3, role)
            statement.executeUpdate()
        }
    }

    private fun insertSubscription(
        connection: Connection,
        venueId: Long,
        status: String,
    ) {
        connection.prepareStatement(
            "INSERT INTO venue_subscriptions (venue_id, status) VALUES (?, ?)",
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, status)
            statement.executeUpdate()
        }
    }

    private fun insertVenueSettings(
        connection: Connection,
        venueId: Long,
        timezone: String,
    ) {
        connection.prepareStatement(
            "INSERT INTO venue_settings (venue_id, timezone) VALUES (?, ?)",
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, timezone)
            statement.executeUpdate()
        }
    }

    private fun insertWeeklyHours(
        connection: Connection,
        venueId: Long,
        weekday: Int,
        opensAt: String,
        closesAt: String,
        isClosed: Boolean,
    ) {
        connection.prepareStatement(
            """
            INSERT INTO venue_booking_hours (venue_id, weekday, opens_at, closes_at, is_closed)
            VALUES (?, ?, ?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setInt(2, weekday)
            statement.setTime(3, Time.valueOf(opensAt))
            statement.setTime(4, Time.valueOf(closesAt))
            statement.setBoolean(5, isClosed)
            statement.executeUpdate()
        }
    }

    private fun insertDateException(
        connection: Connection,
        venueId: Long,
        serviceDate: LocalDate,
        opensAt: String,
        closesAt: String,
        isClosed: Boolean,
        guestNote: String,
    ) {
        connection.prepareStatement(
            """
            INSERT INTO venue_booking_hours_overrides (
                venue_id,
                service_date,
                opens_at,
                closes_at,
                is_closed,
                guest_note
            )
            VALUES (?, ?, ?, ?, ?, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setDate(2, java.sql.Date.valueOf(serviceDate))
            statement.setTime(3, Time.valueOf(opensAt))
            statement.setTime(4, Time.valueOf(closesAt))
            statement.setBoolean(5, isClosed)
            statement.setString(6, guestNote)
            statement.executeUpdate()
        }
    }

    private fun insertStaffWithTodayShift(
        connection: Connection,
        venueId: Long,
        displayName: String,
        isGuestVisible: Boolean,
        shiftDate: LocalDate,
    ) {
        val profileId =
            connection.prepareStatement(
                """
                INSERT INTO staff_profiles (
                    venue_id,
                    display_name,
                    role_label,
                    subtype,
                    photo_ref,
                    bio,
                    tags,
                    is_guest_visible,
                    created_by_user_id,
                    published_at
                )
                VALUES (?, ?, 'Мастер', 'hookah_master', 'photo-ref', 'Публичное био', '["mint"]', ?, ?, ?)
                """.trimIndent(),
                Statement.RETURN_GENERATED_KEYS,
            ).use { statement ->
                statement.setLong(1, venueId)
                statement.setString(2, displayName)
                statement.setBoolean(3, isGuestVisible)
                statement.setLong(4, ACTOR_USER_ID)
                statement.setTimestamp(5, Timestamp.from(Instant.now()))
                statement.executeUpdate()
                statement.generatedKeys.use { keys ->
                    if (keys.next()) keys.getLong(1) else error("Failed to insert staff profile")
                }
            }
        connection.prepareStatement(
            "INSERT INTO staff_today_visibility(venue_id,staff_profile_id,visibility_date,is_visible," +
                "updated_by_user_id) VALUES(?,?,?,TRUE,?)",
        ).use {
            it.setLong(1, venueId)
            it.setLong(2, profileId)
            it.setObject(3, shiftDate)
            it.setLong(4, ACTOR_USER_ID)
            it.executeUpdate()
        }
        connection.prepareStatement(
            """
            INSERT INTO staff_shifts (
                venue_id,
                staff_profile_id,
                shift_date,
                starts_at,
                ends_at,
                status,
                is_guest_visible,
                manually_marked_active,
                created_by_user_id
            )
            VALUES (?, ?, ?, '12:00:00', '23:00:00', 'active', true, true, ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setLong(2, profileId)
            statement.setDate(3, java.sql.Date.valueOf(shiftDate))
            statement.setLong(4, ACTOR_USER_ID)
            statement.executeUpdate()
        }
    }

    private fun insertPromotion(
        connection: Connection,
        venueId: Long,
        title: String,
        status: String,
        startsAt: Instant,
        endsAt: Instant,
    ) {
        connection.prepareStatement(
            """
            INSERT INTO venue_promotions (
                venue_id,
                title,
                description,
                terms,
                starts_at,
                ends_at,
                status,
                template_type,
                created_by_user_id
            )
            VALUES (?, ?, 'Описание акции', 'Условия акции', ?, ?, ?, 'TEXT_ONLY', ?)
            """.trimIndent(),
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, title)
            statement.setTimestamp(3, Timestamp.from(startsAt))
            statement.setTimestamp(4, Timestamp.from(endsAt))
            statement.setString(5, status)
            statement.setLong(6, ACTOR_USER_ID)
            statement.executeUpdate()
        }
    }

    private fun insertInfoSection(
        connection: Connection,
        venueId: Long,
        title: String,
        text: String,
        isVisible: Boolean,
    ): Long =
        connection.prepareStatement(
            """
            INSERT INTO venue_info_sections (
                venue_id,
                title,
                section_type,
                sort_order,
                is_visible,
                text_content
            )
            VALUES (?, ?, 'about', 0, ?, ?)
            """.trimIndent(),
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setLong(1, venueId)
            statement.setString(2, title)
            statement.setBoolean(3, isVisible)
            statement.setString(4, text)
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                if (keys.next()) keys.getLong(1) else error("Failed to insert info section")
            }
        }

    private fun insertInfoMedia(
        connection: Connection,
        sectionId: Long,
        telegramFileId: String,
    ): Long =
        connection.prepareStatement(
            """
            INSERT INTO venue_info_section_media (section_id, media_type, telegram_file_id, sort_order)
            VALUES (?, 'image', ?, 0)
            """.trimIndent(),
            Statement.RETURN_GENERATED_KEYS,
        ).use { statement ->
            statement.setLong(1, sectionId)
            statement.setString(2, telegramFileId)
            statement.executeUpdate()
            statement.generatedKeys.use { keys ->
                if (keys.next()) keys.getLong(1) else error("Failed to insert info media")
            }
        }

    private fun updateMembershipRole(
        jdbcUrl: String,
        venueId: Long,
        userId: Long,
        role: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                "UPDATE venue_members SET role = ? WHERE venue_id = ? AND user_id = ?",
            ).use { statement ->
                statement.setString(1, role)
                statement.setLong(2, venueId)
                statement.setLong(3, userId)
                statement.executeUpdate()
            }
        }
    }

    private fun updateStaffModuleSettings(
        jdbcUrl: String,
        venueId: Long,
        moduleEnabled: Boolean,
        guestVisible: Boolean,
        source: String,
    ) {
        DriverManager.getConnection(jdbcUrl, "sa", "").use { connection ->
            connection.prepareStatement(
                """
                UPDATE venue_settings
                SET team_schedule_module_enabled = ?,
                    guest_team_visible = ?,
                    today_staff_source = ?
                WHERE venue_id = ?
                """.trimIndent(),
            ).use { statement ->
                statement.setBoolean(1, moduleEnabled)
                statement.setBoolean(2, guestVisible)
                statement.setString(3, source)
                statement.setLong(4, venueId)
                statement.executeUpdate()
            }
        }
    }

    private fun buildJdbcUrl(prefix: String): String {
        val dbName = "$prefix-${UUID.randomUUID()}"
        return "jdbc:h2:mem:$dbName;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1"
    }

    private fun buildConfig(jdbcUrl: String): MapApplicationConfig =
        MapApplicationConfig(
            "app.env" to "test",
            "api.session.jwtSecret" to "test-secret",
            "db.jdbcUrl" to jdbcUrl,
            "db.user" to "sa",
            "db.password" to "",
        )

    private fun issueToken(
        config: MapApplicationConfig,
        userId: Long,
    ): String {
        seedH2TelegramActor(config, userId)
        return SessionTokenService(SessionTokenConfig.from(config, "test")).issueToken(userId).token
    }

    private suspend fun HttpClient.getAuthenticated(
        path: String,
        token: String,
    ): HttpResponse =
        get(path) {
            headers { append(HttpHeaders.Authorization, "Bearer $token") }
        }

    private fun previewPaths(venueId: Long): List<String> =
        listOf(
            previewPath(venueId),
            "/api/venue/$venueId/guest-preview/info-sections/1/media/1",
        )

    private fun previewPath(venueId: Long): String = "/api/venue/$venueId/guest-preview"

    private fun expectedPrivateLabel(status: VenueStatus): String =
        when (status) {
            VenueStatus.DRAFT -> "Заведение ещё не опубликовано."
            VenueStatus.HIDDEN -> "Заведение временно скрыто."
            VenueStatus.PUBLISHED,
            VenueStatus.PAUSED,
            VenueStatus.SUSPENDED,
            -> "Заведение приостановлено."
            VenueStatus.ARCHIVED,
            VenueStatus.DELETED,
            -> error("Status is not privately previewable: $status")
        }

    private fun assertPublicOnly(body: String) {
        assertFalse(body.contains(PRIVATE_STAFF_MARKER))
        assertFalse(body.contains(DRAFT_PROMOTION_MARKER))
        assertFalse(body.contains(PAUSED_PROMOTION_MARKER))
        assertFalse(body.contains(ARCHIVED_PROMOTION_MARKER))
        assertFalse(body.contains(PRIVATE_SECTION_MARKER))
        assertFalse(body.contains(PRIVATE_MEDIA_MARKER))
        assertFalse(body.contains("public-telegram-file"))
        assertFalse(body.contains("telegram_file_id"))
        assertFalse(body.contains("telegramFileId"))
        assertFalse(body.contains("created_by_user_id"))
        assertFalse(body.contains("createdByUserId"))
        assertFalse(body.contains("photo-ref"))
    }

    private data class PublishedPreviewFixture(
        val venueId: Long,
        val exceptionDates: List<LocalDate>,
        val publicSectionId: Long,
        val publicMediaId: Long,
        val privateSectionId: Long,
        val privateMediaId: Long,
    )

    private companion object {
        const val ACTOR_USER_ID = 80_101L
        const val FOREIGN_USER_ID = 80_102L
        const val UNAVAILABLE_MESSAGE = "Заведение сейчас недоступно для гостевого просмотра."
        const val PUBLIC_STAFF_NAME = "Алексей"
        const val ACTIVE_PROMOTION_TITLE = "Опубликованная акция"
        const val PUBLIC_SECTION_TITLE = "О заведении"
        const val PRIVATE_STAFF_MARKER = "private-staff-marker"
        const val DRAFT_PROMOTION_MARKER = "draft-promotion-marker"
        const val PAUSED_PROMOTION_MARKER = "paused-promotion-marker"
        const val ARCHIVED_PROMOTION_MARKER = "archived-promotion-marker"
        const val PRIVATE_SECTION_MARKER = "private-section-marker"
        const val PRIVATE_MEDIA_MARKER = "private-media-marker"
    }
}
