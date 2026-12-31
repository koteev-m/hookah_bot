package com.hookah.platform.backend.miniapp.guest.api

import kotlinx.serialization.Serializable

@Serializable
data class GuestBookingCreateRequest(
    val venueId: Long,
    val scheduledAt: String? = null,
    val partySize: Int? = null,
    val comment: String? = null,
    val scheduledLocalDate: String? = null,
    val scheduledLocalTime: String? = null,
    val requestId: String? = null,
)

@Serializable
data class GuestBookingUpdateRequest(
    val bookingId: Long,
    val scheduledAt: String? = null,
    val partySize: Int? = null,
    val comment: String? = null,
    val scheduledLocalDate: String? = null,
    val scheduledLocalTime: String? = null,
)

@Serializable
data class GuestBookingCancelRequest(
    val bookingId: Long,
)

@Serializable
data class GuestBookingConfirmRequest(
    val bookingId: Long,
    val attendanceScheduleVersion: Long? = null,
)

@Serializable
data class GuestBookingResponse(
    val tableId: Long? = null,
    val tableNumber: Int? = null,
    val agreedEndAtDisplay: String? = null,
    val source: String = "GUEST",
    val bookingId: Long,
    val venueId: Long,
    val status: String,
    val scheduledAt: String,
    val partySize: Int?,
    val comment: String?,
    val lastGuestConfirmationAt: String? = null,
    val attendanceScheduleVersion: Long? = null,
    val displayNumber: Int? = null,
    val displayLabel: String,
    val venueName: String? = null,
    val statusLabel: String? = null,
    val scheduledAtDisplay: String? = null,
    val scheduledLocalDate: String? = null,
    val scheduledLocalTime: String? = null,
    val arrivalDeadlineAt: String? = null,
    val arrivalDeadlineAtDisplay: String? = null,
    val arrivalDeadlineTimeDisplay: String? = null,
    val canChange: Boolean? = null,
    val canCancel: Boolean? = null,
    val openPeriodAgreed: Boolean = false,
)

@Serializable
data class GuestBookingListResponse(
    val items: List<GuestBookingResponse>,
    val suggestedBookingDate: String? = null,
)
