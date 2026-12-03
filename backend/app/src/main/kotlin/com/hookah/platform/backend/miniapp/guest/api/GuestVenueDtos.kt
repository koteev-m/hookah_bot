package com.hookah.platform.backend.miniapp.guest.api

import com.hookah.platform.backend.miniapp.venue.media.VenueBranding
import kotlinx.serialization.Serializable

@Serializable
data class CatalogResponse(val venues: List<CatalogVenueDto>)

@Serializable
data class CatalogVenueDto(
    val id: Long,
    val name: String,
    val city: String? = null,
    val address: String? = null,
    val countryCode: String? = null,
    val formattedAddress: String? = null,
    val displayAddress: String? = null,
    val latitude: Double? = null,
    val longitude: Double? = null,
    val routeUrl: String? = null,
    val guestContact: String? = null,
    val cardDescription: String? = null,
    val todaySchedule: VenueTodayScheduleDto? = null,
    val isFavorite: Boolean,
)

@Serializable
data class VenueResponse(val venue: VenueDto)

@Serializable
data class VenueDto(
    val id: Long,
    val name: String,
    val city: String? = null,
    val address: String? = null,
    val countryCode: String? = null,
    val formattedAddress: String? = null,
    val displayAddress: String? = null,
    val latitude: Double? = null,
    val longitude: Double? = null,
    val routeUrl: String? = null,
    val guestContact: String? = null,
    val cardDescription: String? = null,
    val todaySchedule: VenueTodayScheduleDto? = null,
    val weeklyHours: List<GuestVenueScheduleDayDto> = emptyList(),
    val dateExceptions: List<GuestVenueDateExceptionDto> = emptyList(),
    val todayStaff: List<GuestTodayStaffDto> = emptyList(),
    val timezone: String? = null,
    val promotions: List<GuestVenuePromotionDto> = emptyList(),
    val status: String,
    val isFavorite: Boolean,
    val branding: VenueBranding? = null,
)

@Serializable
data class GuestPromotionFeedResponse(
    val items: List<GuestPromotionFeedItemDto>,
)

@Serializable
data class GuestPromotionFeedItemDto(
    val venueId: Long,
    val venueName: String,
    val timezone: String,
    val promotion: GuestVenuePromotionDto,
)

@Serializable
data class GuestVenuePromotionDto(
    val id: Long,
    val title: String,
    val description: String,
    val terms: String? = null,
    val startsAt: String? = null,
    val endsAt: String? = null,
    val templateType: String = "TEXT_ONLY",
)

@Serializable
data class GuestTodayStaffResponse(
    val venueId: Long,
    val staff: List<GuestTodayStaffDto>,
)

@Serializable
data class GuestTodayStaffDto(
    val id: Long,
    val displayName: String,
    val roleLabel: String? = null,
    val subtype: String,
    val photoRef: String? = null,
    val photoUrl: String? = null,
    val bio: String? = null,
    val tags: List<String> = emptyList(),
    val shiftDate: String,
    val startsAt: String? = null,
    val endsAt: String? = null,
    val shiftStatus: String,
)

@Serializable
data class VenueTodayScheduleDto(
    val date: String,
    val opensAt: String? = null,
    val closesAt: String? = null,
    val isConfigured: Boolean = true,
    val isClosed: Boolean,
    val isOpenNow: Boolean,
    val statusLabel: String,
    val timeLabel: String? = null,
)

@Serializable
data class GuestVenueScheduleDayDto(
    val weekday: Int,
    val opensAt: String,
    val closesAt: String,
    val isClosed: Boolean,
)

@Serializable
data class GuestVenueDateExceptionDto(
    val serviceDate: String,
    val opensAt: String,
    val closesAt: String,
    val isClosed: Boolean,
    val guestNote: String? = null,
)

@Serializable
data class VenueInfoSectionsResponse(
    val venueId: Long,
    val sections: List<VenueInfoSectionDto>,
)

@Serializable
data class VenueInfoSectionDto(
    val id: Long,
    val type: String,
    val title: String,
    val displayTitle: String,
    val text: String? = null,
    val mediaCount: Int,
    val media: List<VenueInfoSectionMediaDto>,
)

@Serializable
data class VenueInfoSectionMediaDto(
    val id: Long,
    val mediaType: String,
    val sortOrder: Int,
    val url: String,
)
