package com.hookah.platform.backend.miniapp.venue

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.DutyRequiredException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.api.StaffShiftConfirmationStaleException
import com.hookah.platform.backend.miniapp.venue.seating.instant
import com.hookah.platform.backend.miniapp.venue.seating.longOrNull
import com.hookah.platform.backend.miniapp.venue.seating.rows
import com.hookah.platform.backend.miniapp.venue.seating.write
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.decodeURLPart
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.sql.Connection
import java.time.Clock
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource

@Serializable
internal data class DutyCommand(
    val action: String,
    val version: String,
    val userId: Long? = null,
    val mode: String? = null,
    val policy: String? = null,
    val beforeMinutes: Int? = null,
    val afterMinutes: Int? = null,
    val shiftId: Long? = null,
    val reason: String? = null,
    val actualStart: String? = null,
    val actualEnd: String? = null,
    val absent: Boolean = false,
    val enabled: Boolean? = null,
    val previewVersion: String? = null,
)

@Serializable
internal data class DutyMember(
    val userId: Long,
    val name: String,
    val role: VenueRole,
    val policy: String,
    val version: String,
    val until: String?,
    val since: String?,
    val nextStart: String?,
    val nextEnd: String?,
)

internal class PersonalDuties(
    private val dataSource: DataSource?,
    private val audit: TransactionalTargetedAuditLogWriter,
    private val clock: Clock,
    private val telegramAllowed: (Long) -> Boolean = { false },
) {
    private suspend fun <T> database(block: (Connection) -> T): T =
        withContext(Dispatchers.IO) {
            val ds = dataSource ?: throw DatabaseUnavailableException()
            ds.connection.use(block)
        }

    suspend fun discovery(user: Long): Map<Long, Pair<DutyAccess, DutySummary>> =
        database { c ->
            val now = clock.instant()
            c.rows("SELECT $DUTY_COLUMNS $DUTY_FROM AND m.user_id=?", user) { DutyAccess.from(it, now) }
                .associate { it.venueId to (it to it.summary(c, now)) }
        }

    // Every protected venue request, including query-scoped legacy routes and monitor JWTs.
    // All ordinary role, resource, cash and module checks still run in their original handlers.
    suspend fun authorize(
        call: ApplicationCall,
        user: Long,
    ) {
        val path = call.request.path().decodeURLPart().replace(repeatedSlash, "/").trimEnd('/')
        if (!path.startsWith("/api/venue/")) return
        val route = path.removePrefix("/api/venue/")
        if (route == "me" || route == "staff/invites/accept") return
        if (route == "ownership" || route.startsWith("ownership/")) return
        val scope = route.substringBefore('/').toLongOrNull()
        val resource = if (scope == null) route else route.substringAfter('/', "")
        // Notification settings and public links bind the venue exclusively from the path.
        // Check the same venue as the handler, even when a query parameter has the same name.
        val pathOnly = resource == "public-link" || resource.substringBefore('/') == "notification-settings"
        val venue =
            if (scope != null && pathOnly) {
                scope
            } else {
                call.requireVenueId()
            }
        if (scope != null && scope != venue) throw ForbiddenException()
        if (resource == "duty") return // The transaction verifies the actor and command.
        val read = call.request.httpMethod == HttpMethod.Get
        if (read && resource == "staff/shifts/me") return
        val access = database { DutyAccess.read(it, user, venue, clock.instant()) }
        if (read && resource == "order-changes") {
            access.requireOperational(readOnly = true)
            if (VenuePermission.ORDER_QUEUE_VIEW !in access.permissions()) throw ForbiddenException()
            return
        }
        if (access.canWork) return
        if (read && access.canRead && viewReads.matches(resource)) return
        // Keep the preview's denial contract without letting the request reach the content handler.
        val preview = scope != null && read && guestPreviewRead.matches(resource)
        call.response.header(HttpHeaders.CacheControl, if (preview) "no-store" else "private, no-store")
        if (access.actorRole == null) {
            // Deleted venues never grant duty. Preserve only the former member's terminal responses.
            val publish = resource == "publication" && call.request.httpMethod == HttpMethod.Post
            if (scope != null && (publish || preview || read && staffPhotoRead.matches(resource))) {
                val role =
                    database { c ->
                        c.rows(
                            "SELECT m.role FROM venues v JOIN venue_members m ON m.venue_id=v.id " +
                                "WHERE v.id=? AND m.user_id=? AND v.status='DELETED'",
                            venue,
                            user,
                        ) { it.getString(1) }.singleOrNull()
                    }
                if (preview) {
                    when (VenueRoleMapping.fromDb(role)) {
                        VenueRole.OWNER, VenueRole.MANAGER -> throw NotFoundException(GUEST_PREVIEW_UNAVAILABLE_MESSAGE)
                        else -> throw ForbiddenException()
                    }
                }
                if (read && role != null) throw NotFoundException()
                // Publication rechecks OWNER under lock and can only publish a DRAFT.
                if (publish && role == "OWNER") return
            }
            throw ForbiddenException()
        }
        throw DutyRequiredException()
    }

    suspend fun details(
        user: Long,
        venue: Long,
        command: DutyCommand? = null,
    ) = database { c ->
        c.autoCommit = false
        try {
            if (command == null) {
                c.transactionIsolation = Connection.TRANSACTION_REPEATABLE_READ
            } else {
                if (c.rows("SELECT id FROM venues WHERE id=? FOR UPDATE", venue) { it.getLong(1) }.isEmpty()) {
                    throw ForbiddenException()
                }
                c.rows(
                    "SELECT user_id FROM venue_members WHERE venue_id=? AND user_id IN (?,?) " +
                        "ORDER BY user_id FOR UPDATE",
                    venue,
                    user,
                    command.userId ?: user,
                ) { it.getLong(1) }
                if (command.action == "MODE") {
                    if (DutyAccess.read(c, user, venue, clock.instant()).actorRole != VenueRole.OWNER) {
                        throw ForbiddenException()
                    }
                    lockModeInputs(c, venue)
                }
                execute(c, user, venue, command, clock.instant())
            }
            val view = view(c, user, venue, clock.instant())
            c.commit()
            view
        } catch (e: Exception) {
            c.rollback()
            throw e
        }
    }

    private data class TelegramChoice(
        val address: Long?,
        val enabled: Boolean,
        val changed: Instant?,
        val version: String,
    )

    private fun telegramChoice(
        c: Connection,
        venue: Long,
        user: Long,
        membership: String,
    ): TelegramChoice =
        c.rows(
            "SELECT u.telegram_subject,m.duty_telegram_subject,m.duty_telegram_since FROM venue_members m " +
                "JOIN users u ON u.telegram_user_id=m.user_id WHERE m.venue_id=? AND m.user_id=?",
            venue,
            user,
        ) {
            val chat = it.longOrNull("telegram_subject")?.takeIf { id -> id > 0 }
            val enabled =
                chat != null && chat == it.longOrNull("duty_telegram_subject") &&
                    it.getObject("duty_telegram_since") != null
            // This is an optimistic revision, not a grant. Do not expose the private chat address.
            val changed = it.instant("duty_telegram_since")
            val key = "$venue/$user/$membership/$chat/$enabled/$changed"
            TelegramChoice(
                chat?.takeIf(telegramAllowed),
                enabled,
                changed,
                UUID.nameUUIDFromBytes(key.toByteArray()).toString(),
            )
        }.single()

    private fun execute(
        c: Connection,
        user: Long,
        venue: Long,
        command: DutyCommand,
        now: Instant,
    ) {
        val actor = DutyAccess.read(c, user, venue, now)
        if (actor.actorRole == null) throw ForbiddenException()
        val target =
            when (command.action) {
                "NOTIFY" -> {
                    val enabled = command.enabled ?: throw InvalidInputException()
                    if (command.userId != null || command.shiftId != null) throw ForbiddenException()
                    val choice = telegramChoice(c, venue, user, actor.version)
                    if (enabled && choice.address == null) throw ForbiddenException()
                    if (choice.version != command.version) throw StaffShiftConfirmationStaleException()
                    if (enabled == choice.enabled) throw StaffShiftConfirmationStaleException()
                    c.write(
                        "UPDATE venue_members SET duty_telegram_subject=?,duty_telegram_since=? " +
                            "WHERE venue_id=? AND user_id=?",
                        choice.address.takeIf { enabled },
                        maxOf(now, choice.changed?.plusNanos(1000) ?: now),
                        venue,
                        user,
                    )
                    user
                }
                "MODE", "BUFFER" -> {
                    if (actor.actorRole != VenueRole.OWNER || command.userId != null) throw ForbiddenException()
                    if (actor.version != command.version) throw StaffShiftConfirmationStaleException()
                    val revision = UUID.randomUUID().toString()
                    if (command.action == "MODE") {
                        if (command.mode !in setOf("FREE", "SHIFT")) throw InvalidInputException()
                        val preview = dutyRoster(c, actor, now).preview ?: throw ForbiddenException()
                        if (command.mode != preview.mode || command.previewVersion != preview.version) {
                            throw StaffShiftConfirmationStaleException()
                        }
                        c.write(
                            "UPDATE venues SET duty_epoch=? WHERE id=?",
                            if (actor.shifted) null else revision,
                            venue,
                        )
                    } else {
                        if (!actor.shifted || command.beforeMinutes !in 0..180 || command.afterMinutes !in 0..180) {
                            throw InvalidInputException()
                        }
                        c.write(
                            "UPDATE venues SET duty_epoch=?, duty_before_minutes=?, duty_after_minutes=? WHERE id=?",
                            revision,
                            command.beforeMinutes,
                            command.afterMinutes,
                            venue,
                        )
                    }
                    c.write("UPDATE venue_members SET duty_version=? WHERE venue_id=?", revision, venue)
                    user
                }
                "POLICY" -> {
                    val target = command.userId ?: throw InvalidInputException()
                    val member = DutyAccess.read(c, target, venue, now)
                    if (actor.actorRole != VenueRole.OWNER || !actor.shifted || member.actorRole != VenueRole.MANAGER) {
                        throw ForbiddenException()
                    }
                    if (command.version != member.version) throw StaffShiftConfirmationStaleException()
                    if (command.policy !in setOf("SHIFT", "VIEW", "ALWAYS")) throw InvalidInputException()
                    c.write(
                        "UPDATE venue_members SET duty_policy=?, duty_version=? WHERE venue_id=? AND user_id=?",
                        command.policy,
                        UUID.randomUUID().toString(),
                        venue,
                        target,
                    )
                    target
                }
                "REPORT", "OFF_PLAN", "CORRECT", "STOP", "RESOLVE" -> {
                    if (command.action !in setOf("REPORT", "OFF_PLAN")) actor.requireOperational()
                    DutyLedger(c, actor, now).change(command)
                }
                else -> {
                    actor.requireOperational()
                    throw InvalidInputException("Это действие устарело. Обновите график.")
                }
            }
        audit.appendTargetedJson(
            c,
            user,
            target,
            "PERSONAL_DUTY_${command.action}",
            "venue",
            venue,
            buildJsonObject {
                put("at", now.toString())
                put("role", actor.actorRole.name)
                if (command.action == "MODE") put("mode", command.mode)
                if (command.action == "NOTIFY") put("enabled", command.enabled)
                if (command.action == "BUFFER") {
                    put("beforeMinutes", command.beforeMinutes)
                    put("afterMinutes", command.afterMinutes)
                }
                if (command.action == "POLICY") put("policy", command.policy)
                command.shiftId?.let { put("shiftId", it) }
            },
        )
    }

    private fun view(
        c: Connection,
        user: Long,
        venue: Long,
        now: Instant,
    ) = buildJsonObject {
        val actor = DutyAccess.read(c, user, venue, now)
        if (actor.actorRole == null) throw ForbiddenException()
        val summary = actor.summary(c, now)
        Json.encodeToJsonElement(summary).jsonObject.forEach { (key, value) -> put(key, value) }
        val delivery = telegramChoice(c, venue, user, actor.version)
        val available = delivery.address != null || delivery.enabled
        if (available) put("telegramVersion", delivery.version)
        put("telegramAvailable", available)
        put("telegramEnabled", delivery.enabled)
        val roster = dutyRoster(c, actor, now)
        roster.preview?.let { preview ->
            put("modePreview", Json.encodeToJsonElement(preview))
            put("scheduleEnabled", actor.scheduleEnabled)
            if (actor.scheduleEnabled) {
                val assigned =
                    preview.people.any {
                        it.nextStart != null &&
                            (it.role == VenueRole.STAFF || it.role == VenueRole.MANAGER && it.policy != "ALWAYS")
                    }
                put("hasAssignments", assigned)
            }
        }
        val team = actor.canApprove
        val people = roster.members
        put("name", people.single { it.userId == user }.name)
        put("team", Json.encodeToJsonElement(if (team) people else emptyList()))
        put("canApprove", team)
        put("day", now.atZone(actor.zone).toLocalDate().toString())
        val ledger = DutyLedger(c, actor, now)
        put("records", Json.encodeToJsonElement(ledger.records()))
        put("notices", Json.encodeToJsonElement(ledger.notices()))
    }
}

private val repeatedSlash = Regex("/{2,}")
private val guestPreviewRead = Regex("guest-preview(/info-sections/[^/]+/media/[^/]+)?")
private val staffPhotoRead = Regex("staff/profiles/[0-9]+/photos(/[^/]+/content)?")
private val viewReads =
    Regex(
        "(dashboard|staff/shifts|stats(/v1)?|hall|tables|menu(/items/[0-9]+/photo/[a-fA-F0-9-]+)?|" +
            "orders/(queue|[0-9]+)|bookings|staff-calls(/history)?|shift-extension-requests)",
    )

internal fun Route.dutyRoutes(duties: PersonalDuties) {
    get("/venue/{venueId}/duty") {
        call.response.header(HttpHeaders.CacheControl, "no-store")
        call.respond(duties.details(call.requireUserId(), call.requireVenueId()))
    }
    post("/venue/{venueId}/duty") {
        call.response.header(HttpHeaders.CacheControl, "no-store")
        call.respond(duties.details(call.requireUserId(), call.requireVenueId(), call.receive<DutyCommand>()))
    }
}
