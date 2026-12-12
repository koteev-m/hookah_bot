package com.hookah.platform.backend.miniapp.venue.bookings

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.booking.defaultBookingDisplayZoneId
import com.hookah.platform.backend.booking.formatBookingDisplayLabel
import com.hookah.platform.backend.booking.resolveBookingDisplayZoneId
import com.hookah.platform.backend.miniapp.guest.db.BookingRecord
import com.hookah.platform.backend.miniapp.guest.db.BookingReminderHistory
import com.hookah.platform.backend.miniapp.guest.db.BookingStatus
import com.hookah.platform.backend.miniapp.guest.db.GuestBookingRepository
import com.hookah.platform.backend.miniapp.guest.db.REMINDER_QUIET_WINDOW_END
import com.hookah.platform.backend.miniapp.guest.db.REMINDER_QUIET_WINDOW_START
import com.hookah.platform.backend.miniapp.guest.db.ReminderPreference
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.VenueRole
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.resolveVenueRole
import com.hookah.platform.backend.support.BookingMessageNotificationKind
import com.hookah.platform.backend.support.BookingMessageNotificationWriteResult
import com.hookah.platform.backend.support.SupportMessageAuthorRole
import com.hookah.platform.backend.support.SupportMessageDto
import com.hookah.platform.backend.support.SupportMessageSource
import com.hookah.platform.backend.support.SupportThreadDto
import com.hookah.platform.backend.support.SupportThreadRecord
import com.hookah.platform.backend.support.SupportThreadRepository
import com.hookah.platform.backend.support.normalizeBookingClientMessageId
import com.hookah.platform.backend.support.normalizeSupportMessage
import com.hookah.platform.backend.support.toDto
import com.hookah.platform.backend.telegram.TelegramKeyboards
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueueOutcome
import com.hookah.platform.backend.telegram.TelegramOutboxEnqueuer
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.put
import io.ktor.server.routing.route
import kotlinx.serialization.Serializable
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Serializable
private data class VenueBookingChangeRequest(
    val scheduledAt: String? = null,
    val scheduledLocalDate: String? = null,
    val scheduledLocalTime: String? = null,
    val reasonText: String? = null,
)

@Serializable
private data class VenueBookingCancelRequest(
    val reasonText: String? = null,
)

@Serializable
private data class VenueBookingMessageRequest(
    val message: String? = null,
    val clientMessageId: String? = null,
)

@Serializable
private data class VenueBookingSettingsUpdateRequest(
    val holdMinutes: Int? = null,
)

@Serializable
private data class VenueBookingSettingsResponse(
    val venueId: Long,
    val holdMinutes: Int,
    val defaultHoldMinutes: Int,
    val minHoldMinutes: Int,
    val maxHoldMinutes: Int,
    val quickHoldMinutes: List<Int>,
)

@Serializable
private data class ReminderChange(val enabled: Boolean, val revision: String)

@Serializable
private data class ReminderSettingsResponse(
    val venueId: Long,
    val enabled: Boolean,
    val revision: String,
    val workerConfigured: Boolean,
    val zone: String,
    val windowStart: String,
    val windowEnd: String,
    val recent: List<ReminderEvent>,
)

@Serializable
private data class ReminderEvent(
    val bookingId: Long,
    val status: String,
    val bookingLabel: String,
    val current: Boolean,
)

@Serializable
private data class VenueBookingStatusResponse(
    val bookingId: Long,
    val status: String,
    val scheduledAt: String? = null,
)

@Serializable
private data class VenueBookingMessageResponse(
    val bookingId: Long,
    val queued: Boolean,
    val thread: SupportThreadDto,
    val message: SupportMessageDto,
)

@Serializable
private data class VenueBookingListResponse(
    val items: List<VenueBookingDto>,
    val guestTableChoice: Boolean = false,
    val page: VenueBookingPageDto? = null,
)

@Serializable
private data class VenueBookingPageDto(
    val nextCursor: String? = null,
    val pendingCount: Long? = null,
    val venueToday: String,
    val asOf: String,
)

@Serializable
private data class VenueBookingReminderDto(
    val status: String,
    val scheduledForDisplay: String,
    val processedAtDisplay: String?,
    val current: Boolean,
)

@Serializable
private data class VenueBookingDto(
    val bookingId: Long,
    val displayNumber: Int? = null,
    val displayLabel: String,
    val status: String,
    val scheduledAt: String,
    val tableId: Long? = null,
    val tableNumber: Int? = null,
    val agreedEndAtDisplay: String? = null,
    val source: String = "GUEST",
    val scheduledAtDisplay: String? = null,
    val scheduledLocalDate: String? = null,
    val scheduledLocalTime: String? = null,
    val serviceDate: String? = null,
    val arrivalDeadlineAt: String? = null,
    val arrivalDeadlineAtDisplay: String? = null,
    val partySize: Int? = null,
    val comment: String? = null,
    val guestDisplayName: String? = null,
    val lastGuestConfirmationAt: String? = null,
    val canceledByRole: String? = null,
    val cancelReason: String? = null,
    val reminderHistory: List<VenueBookingReminderDto> = emptyList(),
)

fun Route.venueBookingRoutes(
    venueAccessRepository: VenueAccessRepository,
    guestBookingRepository: GuestBookingRepository,
    outboxEnqueuer: TelegramOutboxEnqueuer,
    supportThreadRepository: SupportThreadRepository = SupportThreadRepository(null),
    venueSettingsRepository: VenueSettingsRepository = VenueSettingsRepository(null),
    bookingRemindersEnabled: Boolean = true,
) {
    suspend fun ApplicationCall.reminderSettings(write: Boolean) {
        response.header(HttpHeaders.CacheControl, "private, no-store")
        val actor = requireUserId()
        val venue = requireVenueId()
        requireBookingSettingsAccess(venueAccessRepository, actor, venue)
        val change = if (write) receive<ReminderChange>().let { ReminderPreference(it.enabled, it.revision) } else null
        val preference =
            guestBookingRepository.reminderSettings.access(venue, actor, change)
                ?: return respond(HttpStatusCode.Conflict)
        val zone = venueSettingsRepository.resolveZoneId(venue, defaultBookingDisplayZoneId())
        val recent =
            guestBookingRepository.recentReminderEvents(venue).map { (id, event) ->
                val label = formatBookingDisplayLabel(id, event.displayNumber, event.bookingTime, zone)
                ReminderEvent(id, event.status, label, event.current)
            }
        respond(
            ReminderSettingsResponse(
                venue,
                preference.enabled,
                preference.revision,
                bookingRemindersEnabled,
                zone.id,
                REMINDER_QUIET_WINDOW_START.toString(),
                REMINDER_QUIET_WINDOW_END.toString(),
                recent,
            ),
        )
    }

    route("/venue/{venueId}/booking-settings") {
        get("reminders") { call.reminderSettings(write = false) }
        put("reminders") { call.reminderSettings(write = true) }

        get {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            requireBookingSettingsAccess(venueAccessRepository, userId, venueId)
            call.respond(buildBookingSettingsResponse(venueId, guestBookingRepository.getHoldMinutes(venueId)))
        }

        put {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            requireBookingSettingsAccess(venueAccessRepository, userId, venueId)
            val request = call.receive<VenueBookingSettingsUpdateRequest>()
            val minutes =
                request.holdMinutes
                    ?: throw InvalidInputException("holdMinutes is required")
            if (minutes !in GuestBookingRepository.MIN_HOLD_MINUTES..GuestBookingRepository.MAX_HOLD_MINUTES) {
                throw InvalidInputException(
                    "holdMinutes must be between " +
                        "${GuestBookingRepository.MIN_HOLD_MINUTES} and ${GuestBookingRepository.MAX_HOLD_MINUTES}",
                )
            }
            val saved = guestBookingRepository.updateHoldMinutes(venueId, minutes)
            call.respond(buildBookingSettingsResponse(venueId, saved))
        }
    }

    route("/venue/bookings") {
        get {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.BOOKING_VIEW)) {
                throw ForbiddenException()
            }
            val query = call.request.queryParameters
            val canManage = VenuePermission.BOOKING_MANAGE in permissions
            val history =
                when (query["view"]) {
                    null -> false
                    "history" -> true
                    else -> throw InvalidInputException("Invalid booking view")
                }
            if (history && !canManage) throw ForbiddenException()
            val bookingId =
                query["bookingId"]?.let {
                    it.toLongOrNull()?.takeIf { id -> id > 0 } ?: throw InvalidInputException("Invalid bookingId")
                }
            val zoneId = venueSettingsRepository.resolveZoneId(venueId, defaultBookingDisplayZoneId())
            val queue =
                if (query["section"] != null) {
                    VenueBookingQueueRequest(venueId, userId, zoneId, query, canManage)
                } else {
                    if (listOf("date", "outcome", "unread", "cursor").any { query[it] != null }) {
                        VenueBookingQueueRequest.invalidQueue()
                    }
                    null
                }
            val holdMinutes =
                guestBookingRepository.getHoldMinutes(venueId, initialize = queue == null && bookingId == null)
            val page =
                queue?.let { guestBookingRepository.readVenueBookingQueue(venueId, it.query(holdMinutes), canManage) }
            val bookings =
                when {
                    page != null -> page.rows.take(VenueBookingQueueRequest.PAGE_SIZE).map { it.booking }
                    bookingId != null -> {
                        val booking =
                            guestBookingRepository.findByVenue(bookingId, venueId) ?: throw NotFoundException()
                        if (!canManage && booking.status !in GuestBookingRepository.ACTIVE_STATUSES) {
                            throw NotFoundException()
                        }
                        listOf(booking)
                    }
                    history -> guestBookingRepository.listCompletedByVenue(venueId)
                    else -> guestBookingRepository.listActiveByVenue(venueId)
                }
            val reminders = guestBookingRepository.listReminderHistory(venueId, bookings.map { it.id })
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            call.respond(
                VenueBookingListResponse(
                    guestTableChoice = guestBookingRepository.guestTableChoiceEnabled(venueId),
                    page =
                        if (queue != null && page != null) {
                            VenueBookingPageDto(
                                nextCursor =
                                    page.rows.takeIf { it.size > VenueBookingQueueRequest.PAGE_SIZE }
                                        ?.get(VenueBookingQueueRequest.PAGE_SIZE - 1)?.cursor?.let(queue::encode),
                                pendingCount = page.pendingCount,
                                venueToday = queue.today.toString(),
                                asOf = queue.asOf.toString(),
                            )
                        } else {
                            null
                        },
                    items =
                        bookings.map { booking ->
                            booking.toVenueBookingDto(zoneId, holdMinutes, reminders[booking.id].orEmpty())
                        },
                ),
            )
        }

        post("{bookingId}/confirm") {
            val tableId =
                call.request.queryParameters["tableId"]?.let {
                    it.toLongOrNull()?.takeIf { id -> id > 0 } ?: throw InvalidInputException("Выберите стол.")
                }
            val revision = call.request.queryParameters["seatingRevision"]?.toLongOrNull()
            if (tableId != null && (revision == null || revision < 0)) {
                throw InvalidInputException("Обновите доступность столов.")
            }
            val booking =
                call.performVenueStatusUpdate(
                    venueAccessRepository = venueAccessRepository,
                    guestBookingRepository = guestBookingRepository,
                    requiredPermission = VenuePermission.BOOKING_MANAGE,
                    status = BookingStatus.CONFIRMED,
                    tableId = tableId,
                    seatingRevision = revision,
                )
            val zoneId =
                venueSettingsRepository.resolveZoneId(
                    booking.venueId,
                    defaultBookingDisplayZoneId(),
                )
            if (booking.userId != null) {
                outboxEnqueuer.enqueueSendMessage(
                    chatId = booking.userId,
                    text = buildBookingConfirmedGuestNotification(booking, guestBookingRepository, zoneId),
                )
            }
            if (bookingRemindersEnabled) {
                guestBookingRepository.scheduleRemindersForBooking(
                    bookingId = booking.id,
                    trigger = booking,
                    now = Instant.now(),
                    venueZoneId = zoneId,
                )
            }
            call.respond(VenueBookingStatusResponse(bookingId = booking.id, status = booking.status.toApi()))
        }

        post("{bookingId}/change") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.BOOKING_MANAGE)) {
                throw ForbiddenException()
            }
            val bookingId =
                call.parameters["bookingId"]?.toLongOrNull()
                    ?: throw InvalidInputException("bookingId must be a number")
            val request = call.receive<VenueBookingChangeRequest>()
            val zoneId = venueSettingsRepository.resolveZoneId(venueId, defaultBookingDisplayZoneId())
            val scheduledAt = parseBookingInstant(request, zoneId)
            val changeReason = normalizeBookingReason(request.reasonText)
            val updated =
                guestBookingRepository.updateByVenue(
                    actorUserId = userId,
                    bookingId = bookingId,
                    venueId = venueId,
                    nextStatus = BookingStatus.CHANGED,
                    scheduledAt = scheduledAt,
                    venueZoneId = zoneId,
                ) ?: throw NotFoundException()
            if (updated.userId != null) {
                outboxEnqueuer.enqueueSendMessage(
                    chatId = updated.userId,
                    text =
                        buildBookingChangedGuestNotification(
                            updated,
                            guestBookingRepository,
                            zoneId,
                            changeReason,
                        ),
                )
            }
            if (bookingRemindersEnabled) {
                guestBookingRepository.scheduleRemindersForBooking(
                    bookingId = updated.id,
                    trigger = updated,
                    now = Instant.now(),
                    venueZoneId = zoneId,
                )
            }
            call.respond(
                VenueBookingStatusResponse(
                    bookingId = updated.id,
                    status = updated.status.toApi(),
                    scheduledAt = updated.scheduledAt.toString(),
                ),
            )
        }

        post("{bookingId}/cancel") {
            val request = runCatching { call.receive<VenueBookingCancelRequest>() }.getOrNull()
            val cancelReason = normalizeBookingReason(request?.reasonText)
            val booking =
                call.performVenueStatusUpdate(
                    venueAccessRepository = venueAccessRepository,
                    guestBookingRepository = guestBookingRepository,
                    requiredPermission = VenuePermission.BOOKING_MANAGE,
                    status = BookingStatus.CANCELED,
                    cancelReasonText = cancelReason,
                )
            val displayZoneId =
                venueSettingsRepository.resolveZoneId(
                    booking.venueId,
                    defaultBookingDisplayZoneId(),
                )
            if (booking.userId != null) {
                outboxEnqueuer.enqueueSendMessage(
                    chatId = booking.userId,
                    text =
                        buildBookingCanceledGuestNotification(
                            booking,
                            guestBookingRepository,
                            displayZoneId,
                            cancelReason,
                        ),
                )
            }
            call.respond(VenueBookingStatusResponse(bookingId = booking.id, status = booking.status.toApi()))
        }

        post("{bookingId}/message") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.BOOKING_MANAGE)) {
                throw ForbiddenException()
            }
            val bookingId =
                call.parameters["bookingId"]?.toLongOrNull()
                    ?: throw InvalidInputException("bookingId must be a number")
            val request = call.receive<VenueBookingMessageRequest>()
            val messageText = normalizeSupportMessage(request.message)
            val booking =
                guestBookingRepository.findByVenue(bookingId = bookingId, venueId = venueId)
                    ?: throw NotFoundException()
            val zoneId = venueSettingsRepository.resolveZoneId(venueId, defaultBookingDisplayZoneId())
            val clientMessageId = normalizeBookingClientMessageId(request.clientMessageId)
            val write =
                supportThreadRepository.addBookingMessage(
                    bookingId = booking.id,
                    authorUserId = userId,
                    authorRole = SupportMessageAuthorRole.VENUE,
                    source = SupportMessageSource.VENUE_MINIAPP,
                    text = messageText,
                    title = booking.toDisplayLabel(zoneId),
                    expectedVenueId = venueId,
                    clientMessageId = clientMessageId,
                    notificationWriter = { connection, notification ->
                        check(notification.kind == BookingMessageNotificationKind.GUEST_NOTIFICATION)
                        when (
                            outboxEnqueuer.enqueueBookingSendMessageInTransaction(
                                connection = connection,
                                chatId = notification.recipientChatId,
                                text = buildBookingGuestContactMessage(notification.thread, notification.message.text),
                                replyMarkup =
                                    TelegramKeyboards.inlineGuestBookingReplyActions(
                                        notification.thread.venueId ?: error("Booking venue is required"),
                                        notification.thread.bookingId ?: error("Booking id is required"),
                                    ),
                                dedupeKey = notification.dedupeKey,
                            )
                        ) {
                            TelegramOutboxEnqueueOutcome.ENQUEUED -> BookingMessageNotificationWriteResult.WRITTEN
                            TelegramOutboxEnqueueOutcome.SKIPPED_TRAFFIC_POLICY ->
                                BookingMessageNotificationWriteResult.REJECTED
                        }
                    },
                ) ?: throw NotFoundException()
            val thread = write.thread
            val message = write.message
            val responseThread =
                supportThreadRepository.getVenueThread(
                    venueId = booking.venueId,
                    threadId = thread.id,
                )?.thread ?: thread
            call.respond(
                VenueBookingMessageResponse(
                    bookingId = booking.id,
                    queued = true,
                    thread = responseThread.toDto(unreadCountOverride = 0),
                    message = message.toDto(),
                ),
            )
        }

        post("{bookingId}/seat") {
            val booking =
                call.performVenueStatusUpdate(
                    venueAccessRepository = venueAccessRepository,
                    guestBookingRepository = guestBookingRepository,
                    requiredPermission = VenuePermission.BOOKING_ARRIVAL_UPDATE,
                    status = BookingStatus.SEATED,
                )
            call.respond(VenueBookingStatusResponse(bookingId = booking.id, status = booking.status.toApi()))
        }

        post("{bookingId}/no-show") {
            val booking =
                call.performVenueStatusUpdate(
                    venueAccessRepository = venueAccessRepository,
                    guestBookingRepository = guestBookingRepository,
                    requiredPermission = VenuePermission.BOOKING_ARRIVAL_UPDATE,
                    status = BookingStatus.NO_SHOW,
                )
            call.respond(VenueBookingStatusResponse(bookingId = booking.id, status = booking.status.toApi()))
        }
    }
}

private suspend fun requireBookingSettingsAccess(
    venueAccessRepository: VenueAccessRepository,
    userId: Long,
    venueId: Long,
) {
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    if (role !in setOf(VenueRole.OWNER, VenueRole.MANAGER)) {
        throw ForbiddenException()
    }
}

private fun buildBookingSettingsResponse(
    venueId: Long,
    holdMinutes: Int,
): VenueBookingSettingsResponse =
    VenueBookingSettingsResponse(
        venueId = venueId,
        holdMinutes = holdMinutes,
        defaultHoldMinutes = GuestBookingRepository.DEFAULT_HOLD_MINUTES,
        minHoldMinutes = GuestBookingRepository.MIN_HOLD_MINUTES,
        maxHoldMinutes = GuestBookingRepository.MAX_HOLD_MINUTES,
        quickHoldMinutes = listOf(30, 60),
    )

private suspend fun io.ktor.server.application.ApplicationCall.performVenueStatusUpdate(
    venueAccessRepository: VenueAccessRepository,
    guestBookingRepository: GuestBookingRepository,
    requiredPermission: VenuePermission,
    status: BookingStatus,
    cancelReasonText: String? = null,
    tableId: Long? = null,
    seatingRevision: Long? = null,
): BookingRecord {
    val userId = requireUserId()
    val venueId = requireVenueId()
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    val permissions = VenuePermissions.forRole(role)
    if (!permissions.contains(requiredPermission)) {
        throw ForbiddenException()
    }
    val bookingId = parameters["bookingId"]?.toLongOrNull() ?: throw InvalidInputException("bookingId must be a number")
    return when (status) {
        BookingStatus.SEATED ->
            guestBookingRepository.markSeated(
                bookingId = bookingId,
                venueId = venueId,
                actorUserId = userId,
            )
        BookingStatus.NO_SHOW ->
            guestBookingRepository.markNoShow(
                bookingId = bookingId,
                venueId = venueId,
                actorUserId = userId,
            )
        else ->
            guestBookingRepository.updateByVenue(
                actorUserId = userId,
                bookingId = bookingId,
                venueId = venueId,
                nextStatus = status,
                scheduledAt = null,
                cancelReasonText = if (status == BookingStatus.CANCELED) cancelReasonText else null,
                canceledByRole = if (status == BookingStatus.CANCELED) role.name else null,
                canceledByUserId = if (status == BookingStatus.CANCELED) userId else null,
                tableId = tableId,
                seatingRevision = seatingRevision,
            )
    } ?: throw NotFoundException()
}

private fun BookingRecord.toVenueBookingDto(
    zoneId: ZoneId,
    holdMinutes: Int,
    reminderHistory: List<BookingReminderHistory>,
): VenueBookingDto {
    val localDateTime = scheduledAt.atZone(zoneId).toLocalDateTime()
    val effectiveDeadlineAt = arrivalDeadlineAt ?: scheduledAt.plus(Duration.ofMinutes(holdMinutes.toLong()))
    return VenueBookingDto(
        bookingId = id,
        displayNumber = displayNumber,
        displayLabel = toDisplayLabel(zoneId),
        status = status.toApi(),
        scheduledAt = scheduledAt.toString(),
        tableId = tableId, tableNumber = tableNumber, source = source,
        agreedEndAtDisplay = agreedEndAt?.let { formatBookingNotificationTime(it, zoneId) },
        scheduledAtDisplay = formatBookingNotificationTime(scheduledAt, zoneId),
        scheduledLocalDate = localDateTime.toLocalDate().toString(),
        scheduledLocalTime = BOOKING_LOCAL_TIME_FORMAT.format(localDateTime),
        serviceDate = (displayDate ?: localDateTime.toLocalDate()).toString(),
        arrivalDeadlineAt = effectiveDeadlineAt.toString(),
        arrivalDeadlineAtDisplay = formatBookingNotificationTime(effectiveDeadlineAt, zoneId),
        partySize = partySize,
        comment = comment,
        guestDisplayName = guestDisplayName,
        lastGuestConfirmationAt = lastGuestConfirmationAt?.let { formatBookingNotificationTime(it, zoneId) },
        canceledByRole = canceledByRole?.takeIf { status == BookingStatus.CANCELED },
        cancelReason = cancelReasonText?.takeIf { status == BookingStatus.CANCELED },
        reminderHistory =
            reminderHistory.map {
                VenueBookingReminderDto(
                    it.status,
                    formatBookingNotificationTime(it.scheduledFor, zoneId),
                    it.processedAt?.let { at -> formatBookingNotificationTime(at, zoneId) },
                    it.current,
                )
            },
    )
}

private fun BookingRecord.toDisplayLabel(zoneId: ZoneId): String =
    formatBookingDisplayLabel(
        bookingId = id,
        displayNumber = displayNumber,
        scheduledAt = scheduledAt,
        venueZoneId = zoneId,
    )

private suspend fun resolveBookingVenueName(
    guestBookingRepository: GuestBookingRepository,
    venueId: Long,
): String = guestBookingRepository.findVenueName(venueId)?.takeIf { it.isNotBlank() } ?: "заведение"

private suspend fun buildBookingConfirmedGuestNotification(
    booking: BookingRecord,
    guestBookingRepository: GuestBookingRepository,
    zoneId: ZoneId,
): String {
    val venueName = resolveBookingVenueName(guestBookingRepository, booking.venueId)
    return buildString {
        append("✅ ${booking.toDisplayLabel(zoneId)} подтверждена")
        appendBookingGuestDetails(booking, venueName, zoneId, timeLabel = "Время")
        append("\n\nЖдём вас!")
    }
}

private suspend fun buildBookingChangedGuestNotification(
    booking: BookingRecord,
    guestBookingRepository: GuestBookingRepository,
    zoneId: ZoneId,
    reasonText: String?,
): String =
    buildBookingChangedGuestNotification(
        booking,
        resolveBookingVenueName(guestBookingRepository, booking.venueId),
        zoneId,
        reasonText,
    )

internal fun buildBookingChangedGuestNotification(
    booking: BookingRecord,
    venueName: String,
    zoneId: ZoneId,
    reasonText: String? = null,
): String =
    buildString {
        append("🕒 ${booking.toDisplayLabel(zoneId)} перенесена")
        appendBookingGuestDetails(booking, venueName, zoneId, timeLabel = "Новое время")
        reasonText?.let { append("\nКомментарий: $it") }
    }

private suspend fun buildBookingCanceledGuestNotification(
    booking: BookingRecord,
    guestBookingRepository: GuestBookingRepository,
    zoneId: ZoneId,
    reasonText: String?,
): String {
    val venueName = resolveBookingVenueName(guestBookingRepository, booking.venueId)
    return buildString {
        append("❌ ${booking.toDisplayLabel(zoneId)} отменена")
        append("\n\nЗаведение: $venueName")
        append("\nВремя брони: ${formatBookingNotificationTime(booking.scheduledAt, zoneId)}")
        reasonText?.let { append("\nПричина: $it") }
    }
}

private fun buildBookingGuestContactMessage(
    thread: SupportThreadRecord,
    messageText: String,
): String {
    val bookingLabel =
        thread.booking
            ?.let {
                formatBookingDisplayLabel(
                    bookingId = it.bookingId,
                    displayNumber = it.displayNumber,
                    scheduledAt = it.scheduledAt,
                    venueZoneId = resolveBookingDisplayZoneId(thread.venueTimezone),
                )
            }
            ?.replaceFirst("Бронь", "брони")
            ?: thread.bookingId?.let { "брони #$it" }
            ?: "брони"
    val venueName = thread.venueName?.takeIf { it.isNotBlank() } ?: "заведение"
    return "Сообщение по вашей $bookingLabel в «$venueName»:\n\n$messageText"
}

private fun StringBuilder.appendBookingGuestDetails(
    booking: BookingRecord,
    venueName: String,
    zoneId: ZoneId,
    timeLabel: String,
) {
    append("\n\nЗаведение: $venueName")
    append("\n$timeLabel: ${formatBookingNotificationTime(booking.scheduledAt, zoneId)}")
    append("\nГостей: ${booking.partySize ?: "не указано"}")
    booking.arrivalDeadlineAt?.let { deadline ->
        append("\nДержим до ${formatBookingDeadlineTime(deadline, zoneId)}")
    }
}

private fun formatBookingNotificationTime(
    scheduledAt: Instant,
    venueZoneId: ZoneId,
): String = BOOKING_NOTIFICATION_TIME_FORMAT.format(scheduledAt.atZone(venueZoneId))

private fun formatBookingDeadlineTime(
    deadlineAt: Instant,
    venueZoneId: ZoneId,
): String = BOOKING_DEADLINE_TIME_FORMAT.format(deadlineAt.atZone(venueZoneId))

private fun normalizeBookingReason(value: String?): String? {
    val trimmed = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    if (trimmed.length > MAX_CANCEL_REASON_LENGTH) {
        throw InvalidInputException("reasonText must be at most $MAX_CANCEL_REASON_LENGTH characters")
    }
    return trimmed
}

private const val MAX_CANCEL_REASON_LENGTH = 500

private val BOOKING_NOTIFICATION_TIME_FORMAT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("dd.MM.yyyy, HH:mm", Locale.forLanguageTag("ru-RU"))

private val BOOKING_DEADLINE_TIME_FORMAT: DateTimeFormatter =
    DateTimeFormatter.ofPattern("HH:mm", Locale.forLanguageTag("ru-RU"))

private fun parseBookingInstant(
    request: VenueBookingChangeRequest,
    zoneId: ZoneId,
): Instant {
    request.scheduledAt?.trim()?.takeIf { it.isNotBlank() }?.let { value ->
        return runCatching { Instant.parse(value) }.getOrElse {
            throw InvalidInputException("scheduledAt must be ISO-8601 instant")
        }
    }
    val localDate = request.scheduledLocalDate?.trim()?.takeIf { it.isNotBlank() }
    val localTime = request.scheduledLocalTime?.trim()?.takeIf { it.isNotBlank() }
    if (localDate == null || localTime == null) {
        throw InvalidInputException("scheduledAt or scheduledLocalDate/scheduledLocalTime must be provided")
    }
    return runCatching {
        val date = LocalDate.parse(localDate)
        val time = LocalTime.parse(localTime)
        LocalDateTime.of(date, time).atZone(zoneId).toInstant()
    }.getOrElse {
        throw InvalidInputException("scheduledLocalDate/scheduledLocalTime must be valid venue-local date and time")
    }
}

private val BOOKING_LOCAL_TIME_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")
