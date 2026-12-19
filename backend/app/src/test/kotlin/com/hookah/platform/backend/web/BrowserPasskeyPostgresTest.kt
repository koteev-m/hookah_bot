package com.hookah.platform.backend.web

import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.seating.insert
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import com.hookah.platform.backend.miniapp.venue.staff.StaffInviteRepository
import com.hookah.platform.backend.module
import com.hookah.platform.backend.test.PostgresTestEnv
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import java.util.Base64
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BrowserPasskeyPostgresTest {
    @Test
    fun `staff invitation enrolls a passkey and login consumes the server challenge exactly once`() =
        fixture {
            val issued = startSetup(invite)
            val first = SyntheticPasskey(RP, issued.handle, ByteArray(16) { 1 })
            val enrolled = finishSetup(issued, first, invite).session()
            val user = enrolled.user
            source.connection.use { c ->
                val sql =
                    """
                    SELECT m.role FROM venue_members m JOIN users u ON u.telegram_user_id = m.user_id
                    JOIN venue_staff_invites i ON i.venue_id = m.venue_id AND i.used_by_user_id = m.user_id
                    WHERE m.venue_id = ? AND m.user_id = ? AND u.telegram_subject IS NULL AND i.used_at IS NOT NULL
                    """.trimIndent()
                assertEquals(listOf("STAFF"), c.rows(sql, venue, user) { it.getString(1) })
            }
            val attempt = startLogin()
            val signedIn = login(attempt, first, count = 1).session()
            assertEquals(user, signedIn.user)
            assertNotEquals(enrolled.id, signedIn.id)
            assertEquals(setOf(first.id), keys(signedIn))

            // Sign the old challenge again with a higher counter, so only challenge reuse can reject it.
            val replay = login(attempt, first, count = 2, expected = 409)
            assertEquals("CHALLENGE_EXPIRED", replay.json().text("code"))
            val stale = startLogin()
            assertEquals("INVALID_CREDENTIALS", login(stale, first, count = 1, expected = 401).json().text("code"))
            assertEquals("CHALLENGE_EXPIRED", login(stale, first, count = 2, expected = 409).json().text("code"))
            assertEquals(user, login(startLogin(), first, count = 2).session().user)
        }

    @Test
    fun `adding a second key permits revoking the first and closes other devices`() =
        fixture {
            val issued = startSetup(invite)
            val first = SyntheticPasskey(RP, issued.handle, ByteArray(16) { 1 })
            val original = finishSetup(issued, first, invite).session()
            val current = login(startLogin(), first, count = 1).session()
            val add = startSetup(device = current)
            assertEquals(issued.handle, add.handle)
            val excluded = add.options.getValue("excludeCredentials").jsonArray.single().jsonObject
            assertEquals(first.id, excluded.text("id"))
            val second = SyntheticPasskey(RP, add.handle, ByteArray(16) { 2 })
            val saved = finishSetup(add, second, device = current).json()
            assertEquals(current.id, saved.text("deviceId"))
            assertNull(saved["recoveryCodes"])
            assertEquals(setOf(first.id, second.id), keys(current))
            assertEquals(original.user, login(startLogin(), second, count = 1).session().user)

            request("passkey/remove", current, expected = 404) { put("keyId", "missing") }
            request("session", original)
            request("passkey/remove", current) { put("keyId", first.id) }
            assertEquals(setOf(second.id), keys(current))
            request("session", original, expected = 401)
            val revoked = login(startLogin(), first, count = 2, expected = 401)
            assertEquals("INVALID_CREDENTIALS", revoked.json().text("code"))
            val last = request("passkey/remove", current, expected = 409) { put("keyId", second.id) }
            assertEquals("LAST_METHOD", last.json().text("code"))
            assertEquals(original.user, login(startLogin(), second, count = 2).session().user)
        }

    private class Session(
        val user: Long,
        val id: String,
        val cookie: String,
    )

    private class Challenge(body: JsonObject) {
        val id = body.text("challenge")
        val options = body.getValue("publicKey").jsonObject
        val challenge = options.text("challenge")
        val handle get() = options.getValue("user").jsonObject.text("id")
    }

    private class Fixture(
        private val client: HttpClient,
        val source: DataSource,
        val venue: Long,
        val invite: String,
    ) {
        suspend fun request(
            action: String,
            device: Session? = null,
            expected: Int = 200,
            payload: JsonObjectBuilder.() -> Unit = {},
        ): HttpResponse {
            val result =
                client.post("/api/auth/web/$action") {
                    header(HttpHeaders.Origin, "https://$RP")
                    header("X-HT-Web", "1")
                    if (device != null) {
                        header("X-HT-Device", device.id)
                        header(HttpHeaders.Cookie, device.cookie)
                    }
                    contentType(ContentType.Application.Json)
                    setBody(buildJsonObject(payload).toString())
                }
            assertEquals(expected, result.status.value, action)
            if (expected != 200) assertTrue(result.headers[HttpHeaders.SetCookie] == null)
            return result
        }

        suspend fun startSetup(
            code: String? = null,
            device: Session? = null,
        ): Challenge {
            val result =
                request("setup/start", device) {
                    put("via", if (code == null) "SESSION" else "INVITE")
                    put("method", "PASSKEY")
                    if (code != null) put("inviteCode", code)
                }
            return Challenge(result.json())
        }

        suspend fun finishSetup(
            issued: Challenge,
            key: SyntheticPasskey,
            code: String? = null,
            device: Session? = null,
        ): HttpResponse =
            request("setup/finish", device) {
                put("challenge", issued.id)
                put("credential", Json.parseToJsonElement(key.attestation(issued.challenge)))
                if (code != null) put("inviteCode", code)
            }

        suspend fun startLogin() = Challenge(request("passkey/start").json())

        suspend fun login(
            issued: Challenge,
            key: SyntheticPasskey,
            count: Int,
            expected: Int = 200,
        ): HttpResponse =
            request("passkey/finish", expected = expected) {
                put("challenge", issued.id)
                put("credential", Json.parseToJsonElement(key.assertion(issued.challenge, count = count)))
            }

        suspend fun keys(device: Session): Set<String> =
            request("devices", device).json().getValue("passkeyIds").jsonArray.map { it.jsonPrimitive.content }.toSet()

        suspend fun HttpResponse.json(): JsonObject = Json.parseToJsonElement(bodyAsText()).jsonObject

        suspend fun HttpResponse.session(): Session {
            val body = json()
            val cookie = assertNotNull(headers[HttpHeaders.SetCookie])
            assertTrue(cookie.startsWith("__Host-ht-device="))
            assertTrue(listOf("Secure", "HttpOnly", "SameSite=Strict").all { it in cookie })
            assertTrue(body.text("token").isNotBlank())
            val user = body.getValue("userId").jsonPrimitive.long
            return Session(user, body.text("deviceId"), cookie.substringBefore(';'))
        }
    }

    private fun fixture(block: suspend Fixture.() -> Unit) =
        testApplication {
            val db = PostgresTestEnv.createDatabase()
            val pepper = "test-passkey-invite-pepper"
            environment {
                config =
                    PostgresTestEnv.buildConfig(db).apply {
                        put("telegram.token", "test-bot-token")
                        put("telegram.trafficPolicy", "PRODUCT")
                        put("venue.staffInviteSecretPepper", pepper)
                        put("api.browser.origin", "https://$RP")
                        put("cors.allowedHosts", "https://$RP")
                        put("api.browser.secret", Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32)))
                    }
            }
            application { module() }
            assertEquals(200, client.get("/health").status.value)
            PostgresTestEnv.createDataSource(db, migrate = false).use { source ->
                val venue =
                    source.connection.use { c ->
                        val id = c.insert("INSERT INTO venues(name,status) VALUES ('Browser','PUBLISHED')")
                        c.write("INSERT INTO users(telegram_user_id,telegram_subject) VALUES (7,7)")
                        c.write("INSERT INTO venue_members(venue_id,user_id,role) VALUES (?,7,'OWNER')", id)
                        c.write("INSERT INTO venue_settings(venue_id,timezone) VALUES (?, 'UTC')", id)
                        id
                    }
                val invites = StaffInviteRepository(source, pepper)
                val invite = assertNotNull(invites.createInvite(venue, 7, "STAFF", 3600, AuditLogRepository(source)))
                Fixture(client, source, venue, invite.code).block()
            }
        }

    private companion object {
        const val RP = "venue.example"

        fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    }
}
