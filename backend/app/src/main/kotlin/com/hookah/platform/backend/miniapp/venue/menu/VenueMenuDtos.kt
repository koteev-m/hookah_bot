package com.hookah.platform.backend.miniapp.venue.menu

import kotlinx.serialization.Serializable

@Serializable
data class VenueMenuResponse(
    val venueId: Long,
    val categories: List<VenueMenuCategoryDto>,
    val featuredVersion: String,
    val photoUploadAvailable: Boolean = false,
)

@Serializable
data class VenueMenuBootstrapResponse(
    val venueId: Long,
)

@Serializable
data class VenueMenuCategoryDto(
    val id: Long,
    val name: String,
    val sortOrder: Int,
    val categoryType: String,
    val isActive: Boolean = true,
    val items: List<VenueMenuItemDto>,
)

@Serializable
data class VenueMenuItemDto(
    val id: Long,
    val categoryId: Long,
    val name: String,
    val priceMinor: Long,
    val currency: String,
    val isAvailable: Boolean,
    val sortOrder: Int,
    val itemType: String? = null,
    val effectiveItemType: String,
    val description: String? = null,
    val featuredOrder: Int? = null,
    val supportsBaseFlavorProfiles: Boolean = false,
    val missingBaseFlavorProfilesCount: Int = 0,
    val options: List<VenueMenuOptionDto>,
    val photoId: String? = null,
)

@Serializable
data class VenueMenuOptionDto(
    val id: Long,
    val itemId: Long,
    val name: String,
    val priceDeltaMinor: Long,
    val isAvailable: Boolean,
    val sortOrder: Int,
)

@Serializable
data class ApplyBaseFlavorProfilesResponse(
    val itemId: Long,
    val addedCount: Int,
    val existingCount: Int,
    val options: List<VenueMenuOptionDto>,
)

@Serializable
data class CreateCategoryRequest(
    val name: String,
    val categoryType: String? = null,
)

@Serializable
data class UpdateCategoryRequest(
    val name: String? = null,
    val categoryType: String? = null,
)

@Serializable
data class CreateItemRequest(
    val categoryId: Long,
    val name: String,
    val priceMinor: Long,
    val currency: String = "RUB",
    val isAvailable: Boolean = true,
    val itemType: String? = null,
    val description: String? = null,
)

@Serializable
data class UpdateItemRequest(
    val categoryId: Long? = null,
    val name: String? = null,
    val priceMinor: Long? = null,
    val currency: String? = null,
    val isAvailable: Boolean? = null,
    val itemType: String? = null,
    val description: String? = null,
    val clearDescription: Boolean = false,
)

@Serializable
data class AvailabilityRequest(
    val isAvailable: Boolean,
)

@Serializable
data class MenuShiftCheckRequest(
    val items: List<MenuShiftCheckItemChange> = emptyList(),
    val options: List<MenuShiftCheckOptionChange> = emptyList(),
)

@Serializable
data class MenuShiftCheckItemChange(
    val itemId: Long,
    val expectedIsAvailable: Boolean,
    val desiredIsAvailable: Boolean,
)

@Serializable
data class MenuShiftCheckOptionChange(
    val optionId: Long,
    val itemId: Long,
    val expectedIsAvailable: Boolean,
    val desiredIsAvailable: Boolean,
)

@Serializable
data class MenuShiftCheckResponse(
    val venueId: Long,
    val categories: List<VenueMenuCategoryDto>,
    val changedItemCount: Int,
    val changedOptionCount: Int,
    val reviewedItemCount: Int,
    val reviewedOptionCount: Int,
    val availableItemCount: Int,
    val availableOptionCount: Int,
)

@Serializable
data class ReorderCategoriesRequest(
    val categoryIds: List<Long>,
)

@Serializable
data class ReorderItemsRequest(
    val categoryId: Long,
    val itemIds: List<Long>,
)

@Serializable
data class CreateOptionRequest(
    val itemId: Long,
    val name: String,
    val priceDeltaMinor: Long = 0,
    val isAvailable: Boolean = true,
)

@Serializable
data class UpdateOptionRequest(
    val name: String? = null,
    val priceDeltaMinor: Long? = null,
    val isAvailable: Boolean? = null,
)

@Serializable
data class UpdateFeaturedRequest(
    val itemIds: List<Long>,
    val expectedVersion: String,
    val operationId: String,
)

@Serializable
data class MenuFeaturedResponse(
    val venueId: Long,
    val itemIds: List<Long>,
    val version: String,
    val operationId: String,
    val appliedVersion: String,
    val replayed: Boolean,
)
