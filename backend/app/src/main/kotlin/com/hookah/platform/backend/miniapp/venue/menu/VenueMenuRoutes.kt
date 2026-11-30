package com.hookah.platform.backend.miniapp.venue.menu

import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.NotFoundException
import com.hookah.platform.backend.miniapp.venue.AuditLogRepository
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.VenuePermissions
import com.hookah.platform.backend.miniapp.venue.media.MenuItemPhotoService
import com.hookah.platform.backend.miniapp.venue.requireUserId
import com.hookah.platform.backend.miniapp.venue.requireVenueId
import com.hookah.platform.backend.miniapp.venue.resolveVenueRole
import com.hookah.platform.backend.telegram.db.VenueAccessRepository
import io.ktor.server.application.call
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.util.Locale

private const val NAME_MAX_LENGTH = 120
private val allowedCurrencies = setOf("RUB")
private val strictShiftCheckJson = Json { ignoreUnknownKeys = false }
private val shiftCheckRequestFields = setOf("items", "options")
private val shiftCheckItemFields =
    setOf("itemId", "expectedIsAvailable", "desiredIsAvailable")
private val shiftCheckOptionFields =
    setOf("optionId", "itemId", "expectedIsAvailable", "desiredIsAvailable")

fun Route.venueMenuRoutes(
    venueAccessRepository: VenueAccessRepository,
    venueMenuRepository: VenueMenuRepository,
    auditLogRepository: AuditLogRepository,
    photos: MenuItemPhotoService? = null,
) {
    route("/venue") {
        get("/menu") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            val role = resolveVenueRole(venueAccessRepository, userId, venueId)
            val permissions = VenuePermissions.forRole(role)
            if (!permissions.contains(VenuePermission.MENU_VIEW)) {
                throw ForbiddenException()
            }
            val snapshot = venueMenuRepository.getMenuSnapshot(venueId)
            val canManage = VenuePermission.MENU_MANAGE in permissions
            val photoIds = if (canManage) photos?.currentIds(venueId).orEmpty() else emptyMap()
            call.respond(
                VenueMenuResponse(
                    venueId = venueId,
                    categories = snapshot.categories.map { it.toDto(photoIds) },
                    featuredVersion = snapshot.featuredVersion.toString(),
                    photoUploadAvailable = canManage && photos?.available == true,
                ),
            )
        }

        patch("/menu/featured") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val payload = call.receive<UpdateFeaturedRequest>()
            val expectedVersion = payload.expectedVersion.toLongOrNull()
            if (expectedVersion == null || expectedVersion < 0 ||
                expectedVersion.toString() != payload.expectedVersion
            ) {
                throw InvalidInputException("Некорректная версия подборки.")
            }
            val result =
                venueMenuRepository.updateFeatured(
                    venueId,
                    payload.itemIds,
                    expectedVersion,
                    payload.operationId,
                    userId,
                )
            call.respond(
                MenuFeaturedResponse(
                    venueId,
                    result.state.itemIds,
                    result.state.version.toString(),
                    result.operationId,
                    result.appliedVersion.toString(),
                    result.replayed,
                ),
            )
        }

        post("/menu/bootstrap") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            venueMenuRepository.createMissingCategories(
                venueId = venueId,
                seeds = INITIAL_VENUE_MENU_CATEGORY_SEEDS,
                actorUserId = userId,
                source = MenuItemAvailabilitySource.VENUE_MINI_APP,
            )
            call.respond(VenueMenuBootstrapResponse(venueId = venueId))
        }

        post("/menu/categories") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val payload = call.receive<CreateCategoryRequest>()
            val name = payload.name.trim()
            validateName(name)
            val categoryType = payload.categoryType?.let { parseMenuSemanticType(it) }
            val created =
                venueMenuRepository.createCategory(
                    venueId = venueId,
                    name = name,
                    actorUserId = userId,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                    categoryType = categoryType ?: MenuSemanticType.OTHER,
                )
            call.respond(created.toDto())
        }

        patch("/menu/categories/{id}") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val categoryId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("categoryId must be a number")
            val payload = call.receive<UpdateCategoryRequest>()
            val name = payload.name?.trim()
            if (name == null && payload.categoryType == null) {
                throw InvalidInputException("name or categoryType is required")
            }
            if (name != null) {
                validateName(name)
            }
            val categoryType = payload.categoryType?.let { parseMenuSemanticType(it) }
            val updated =
                venueMenuRepository.updateCategory(
                    venueId = venueId,
                    categoryId = categoryId,
                    name = name,
                    categoryType = categoryType,
                    actorUserId = userId,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                ) ?: throw NotFoundException()
            call.respond(updated.toDto())
        }

        delete("/menu/categories/{id}") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val categoryId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("categoryId must be a number")
            if (!venueMenuRepository.categoryExists(venueId, categoryId)) {
                throw NotFoundException()
            }
            if (venueMenuRepository.categoryHasItems(venueId, categoryId)) {
                throw InvalidInputException("Category has items")
            }
            val deleted =
                venueMenuRepository.deleteCategory(
                    venueId = venueId,
                    categoryId = categoryId,
                    actorUserId = userId,
                    source = MenuCategoryDeleteSource.VENUE_MINI_APP,
                )
            if (!deleted) {
                throw NotFoundException()
            }
            call.respond(mapOf("ok" to true))
        }

        post("/menu/items") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val payload = call.receive<CreateItemRequest>()
            val name = payload.name.trim()
            validateName(name)
            validatePrice(payload.priceMinor)
            val currency = payload.currency.trim().uppercase(Locale.ROOT)
            validateCurrency(currency)
            val itemType = payload.itemType?.let { parseNullableMenuSemanticType(it) }
            val created =
                venueMenuRepository.createItem(
                    venueId = venueId,
                    categoryId = payload.categoryId,
                    name = name,
                    priceMinor = payload.priceMinor,
                    currency = currency,
                    isAvailable = payload.isAvailable,
                    actorUserId = userId,
                    source = MenuItemCreateSource.VENUE_MINI_APP,
                    itemType = itemType,
                    description = payload.description,
                ) ?: throw InvalidInputException("categoryId is invalid")
            call.respond(created.toDtoWithCategory(resolveCategoryForItem(venueMenuRepository, venueId, created)))
        }

        patch("/menu/items/{id}") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val itemId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("itemId must be a number")
            val payload = call.receive<UpdateItemRequest>()
            if (!venueMenuRepository.itemExists(venueId, itemId)) {
                throw NotFoundException()
            }
            if (payload.clearDescription && payload.description != null) {
                throw InvalidInputException("Передайте описание или команду очистки, не оба поля.")
            }
            val name = payload.name?.trim()
            if (name != null) {
                validateName(name)
            }
            payload.priceMinor?.let { validatePrice(it) }
            val currency = payload.currency?.trim()?.uppercase(Locale.ROOT)
            if (currency != null) {
                validateCurrency(currency)
            }
            if (payload.categoryId != null && !venueMenuRepository.categoryExists(venueId, payload.categoryId)) {
                throw InvalidInputException("categoryId is invalid")
            }
            val itemType = payload.itemType?.let { parseNullableMenuSemanticType(it) }
            val updated =
                venueMenuRepository.updateItem(
                    venueId = venueId,
                    itemId = itemId,
                    categoryId = payload.categoryId,
                    name = name,
                    priceMinor = payload.priceMinor,
                    currency = currency,
                    isAvailable = payload.isAvailable,
                    actorUserId = userId,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                    itemType = itemType,
                    itemTypeSpecified = payload.itemType != null,
                    description = payload.description,
                    descriptionSpecified = payload.clearDescription || payload.description != null,
                ) ?: throw NotFoundException()
            call.respond(updated.toDtoWithCategory(resolveCategoryForItem(venueMenuRepository, venueId, updated)))
        }

        delete("/menu/items/{id}") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val itemId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("itemId must be a number")
            val deleted =
                venueMenuRepository.deleteItem(
                    venueId = venueId,
                    itemId = itemId,
                    actorUserId = userId,
                    source = MenuItemDeleteSource.VENUE_MINI_APP,
                )
            if (!deleted) {
                throw NotFoundException()
            }
            call.respond(mapOf("ok" to true))
        }

        patch("/menu/items/{id}/availability") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuAvailabilityManage(venueAccessRepository, userId, venueId)
            val itemId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("itemId must be a number")
            val payload = call.receive<AvailabilityRequest>()
            val updated =
                venueMenuRepository.setItemAvailability(
                    venueId = venueId,
                    itemId = itemId,
                    isAvailable = payload.isAvailable,
                    actorUserId = userId,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                )
                    ?: throw NotFoundException()
            call.respond(updated.toDto())
        }

        post("/menu/shift-check") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuShiftCheck(venueAccessRepository, userId, venueId)
            val payload = parseShiftCheckRequest(call.receive<JsonObject>())
            val result =
                venueMenuRepository.completeShiftCheck(
                    venueId = venueId,
                    actorUserId = userId,
                    itemChanges = payload.items,
                    optionChanges = payload.options,
                    auditLogRepository = auditLogRepository,
                )
            val photoIds = photos?.currentIds(venueId).orEmpty()
            call.respond(
                MenuShiftCheckResponse(
                    venueId = venueId,
                    categories = result.categories.map { it.toDto(photoIds) },
                    changedItemCount = result.changedItemCount,
                    changedOptionCount = result.changedOptionCount,
                    reviewedItemCount = result.reviewedItemCount,
                    reviewedOptionCount = result.reviewedOptionCount,
                    availableItemCount = result.availableItemCount,
                    availableOptionCount = result.availableOptionCount,
                ),
            )
        }

        post("/menu/items/{id}/base-flavor-profiles") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val itemId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("itemId must be a number")
            val result =
                venueMenuRepository.applyMissingBaseProfiles(
                    venueId = venueId,
                    itemId = itemId,
                    actorUserId = userId,
                    source = MenuOptionCreateSource.VENUE_MINI_APP,
                ) ?: throw InvalidInputException("itemId is invalid")
            call.respond(
                ApplyBaseFlavorProfilesResponse(
                    itemId = result.itemId,
                    addedCount = result.addedCount,
                    existingCount = result.existingCount,
                    options = result.options.map { it.toDto() },
                ),
            )
        }

        post("/menu/reorder/categories") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val payload = call.receive<ReorderCategoriesRequest>()
            validateUniqueIds(payload.categoryIds, "categoryIds")
            val success =
                venueMenuRepository.reorderCategories(
                    venueId = venueId,
                    categoryIds = payload.categoryIds,
                    actorUserId = userId,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                )
            if (!success) {
                throw InvalidInputException("categoryIds must belong to venue")
            }
            call.respond(mapOf("ok" to true))
        }

        post("/menu/reorder/items") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val payload = call.receive<ReorderItemsRequest>()
            validateUniqueIds(payload.itemIds, "itemIds")
            val success =
                venueMenuRepository.reorderItems(
                    venueId = venueId,
                    categoryId = payload.categoryId,
                    itemIds = payload.itemIds,
                    actorUserId = userId,
                    source = MenuItemAvailabilitySource.VENUE_MINI_APP,
                )
            if (!success) {
                throw InvalidInputException("itemIds must belong to category")
            }
            call.respond(mapOf("ok" to true))
        }

        post("/menu/options") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val payload = call.receive<CreateOptionRequest>()
            val name = payload.name.trim()
            validateName(name)
            validatePrice(payload.priceDeltaMinor)
            val created =
                venueMenuRepository.createOption(
                    venueId = venueId,
                    itemId = payload.itemId,
                    name = name,
                    priceDeltaMinor = payload.priceDeltaMinor,
                    isAvailable = payload.isAvailable,
                    actorUserId = userId,
                    source = MenuOptionCreateSource.VENUE_MINI_APP,
                ) ?: throw InvalidInputException("itemId is invalid")
            call.respond(created.toDto())
        }

        patch("/menu/options/{id}") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val optionId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("optionId must be a number")
            if (!venueMenuRepository.optionExists(venueId, optionId)) {
                throw NotFoundException()
            }
            val payload = call.receive<UpdateOptionRequest>()
            val name = payload.name?.trim()
            if (name != null) {
                validateName(name)
            }
            payload.priceDeltaMinor?.let { validatePrice(it) }
            val updated =
                venueMenuRepository.updateOption(
                    venueId = venueId,
                    optionId = optionId,
                    name = name,
                    priceDeltaMinor = payload.priceDeltaMinor,
                    isAvailable = payload.isAvailable,
                    actorUserId = userId,
                    source = MenuOptionRenameSource.VENUE_MINI_APP,
                ) ?: throw NotFoundException()
            call.respond(updated.toDto())
        }

        patch("/menu/options/{id}/availability") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuAvailabilityManage(venueAccessRepository, userId, venueId)
            val optionId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("optionId must be a number")
            val payload = call.receive<AvailabilityRequest>()
            val updated =
                venueMenuRepository.setOptionAvailability(
                    venueId = venueId,
                    optionId = optionId,
                    isAvailable = payload.isAvailable,
                    actorUserId = userId,
                    source = MenuOptionAvailabilitySource.VENUE_MINI_APP,
                )
                    ?: throw NotFoundException()
            call.respond(updated.toDto())
        }

        delete("/menu/options/{id}") {
            val userId = call.requireUserId()
            val venueId = call.requireVenueId()
            ensureMenuManage(venueAccessRepository, userId, venueId)
            val optionId =
                call.parameters["id"]?.toLongOrNull()
                    ?: throw InvalidInputException("optionId must be a number")
            val deleted =
                venueMenuRepository.deleteOption(
                    venueId = venueId,
                    optionId = optionId,
                    actorUserId = userId,
                    source = MenuOptionDeleteSource.VENUE_MINI_APP,
                )
            if (!deleted) {
                throw NotFoundException()
            }
            call.respond(mapOf("ok" to true))
        }
    }
}

private suspend fun ensureMenuManage(
    venueAccessRepository: VenueAccessRepository,
    userId: Long,
    venueId: Long,
) {
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    val permissions = VenuePermissions.forRole(role)
    if (!permissions.contains(VenuePermission.MENU_MANAGE)) {
        throw ForbiddenException()
    }
}

private suspend fun ensureMenuAvailabilityManage(
    venueAccessRepository: VenueAccessRepository,
    userId: Long,
    venueId: Long,
) {
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    val permissions = VenuePermissions.forRole(role)
    if (!permissions.contains(VenuePermission.MENU_AVAILABILITY_MANAGE)) {
        throw ForbiddenException()
    }
}

private suspend fun ensureMenuShiftCheck(
    venueAccessRepository: VenueAccessRepository,
    userId: Long,
    venueId: Long,
) {
    val role = resolveVenueRole(venueAccessRepository, userId, venueId)
    val permissions = VenuePermissions.forRole(role)
    if (!permissions.contains(VenuePermission.MENU_SHIFT_CHECK)) {
        throw ForbiddenException()
    }
}

private fun parseShiftCheckRequest(payload: JsonObject): MenuShiftCheckRequest {
    rejectUnknownShiftCheckFields(payload, shiftCheckRequestFields)
    validateShiftCheckRows(payload["items"], shiftCheckItemFields)
    validateShiftCheckRows(payload["options"], shiftCheckOptionFields)
    return try {
        strictShiftCheckJson.decodeFromJsonElement(MenuShiftCheckRequest.serializer(), payload)
    } catch (_: SerializationException) {
        throw InvalidInputException("Некорректный запрос проверки меню.")
    }
}

private fun validateShiftCheckRows(
    element: JsonElement?,
    allowedFields: Set<String>,
) {
    if (element == null) {
        return
    }
    val rows =
        element as? JsonArray
            ?: throw InvalidInputException("Некорректный запрос проверки меню.")
    rows.forEach { row ->
        val objectRow =
            row as? JsonObject
                ?: throw InvalidInputException("Некорректный запрос проверки меню.")
        rejectUnknownShiftCheckFields(objectRow, allowedFields)
    }
}

private fun rejectUnknownShiftCheckFields(
    payload: JsonObject,
    allowedFields: Set<String>,
) {
    if (payload.keys.any { it !in allowedFields }) {
        throw InvalidInputException("Некорректный запрос проверки меню.")
    }
}

private fun validateName(name: String) {
    if (name.isBlank()) {
        throw InvalidInputException("name must not be blank")
    }
    if (name.length > NAME_MAX_LENGTH) {
        throw InvalidInputException("name length must be <= $NAME_MAX_LENGTH")
    }
}

private fun validatePrice(priceMinor: Long) {
    if (priceMinor < 0) {
        throw InvalidInputException("price must be >= 0")
    }
}

private fun validateCurrency(currency: String) {
    if (currency.isBlank()) {
        throw InvalidInputException("currency must not be blank")
    }
    if (!allowedCurrencies.contains(currency)) {
        throw InvalidInputException("currency must be one of: ${allowedCurrencies.joinToString()}")
    }
}

private fun parseMenuSemanticType(value: String): MenuSemanticType =
    MenuSemanticType.entries.firstOrNull { it.dbValue == value.trim().uppercase(Locale.ROOT) }
        ?: throw InvalidInputException(
            "menu type must be one of: ${MenuSemanticType.entries.joinToString {
                    entry ->
                entry.dbValue
            }}",
        )

private fun parseNullableMenuSemanticType(value: String): MenuSemanticType? {
    val normalized = value.trim()
    return if (normalized.equals("INHERIT", ignoreCase = true) || normalized.equals("NULL", ignoreCase = true)) {
        null
    } else {
        parseMenuSemanticType(normalized)
    }
}

private fun validateUniqueIds(
    ids: List<Long>,
    fieldName: String,
) {
    if (ids.isEmpty()) {
        throw InvalidInputException("$fieldName must not be empty")
    }
    if (ids.any { it <= 0 }) {
        throw InvalidInputException("$fieldName must contain positive ids")
    }
    if (ids.toSet().size != ids.size) {
        throw InvalidInputException("$fieldName must not contain duplicates")
    }
}

private suspend fun resolveCategoryForItem(
    venueMenuRepository: VenueMenuRepository,
    venueId: Long,
    item: VenueMenuItem,
): VenueMenuCategory? = venueMenuRepository.getMenu(venueId).firstOrNull { category -> category.id == item.categoryId }

private fun VenueMenuCategory.toDto(photoIds: Map<Long, String> = emptyMap()): VenueMenuCategoryDto =
    VenueMenuCategoryDto(
        id = id,
        name = name,
        sortOrder = sortOrder,
        categoryType = categoryType.dbValue,
        isActive = isActive,
        items = items.map { it.toDto(this).copy(photoId = photoIds[it.id]) },
    )

private fun VenueMenuItem.toDto(category: VenueMenuCategory): VenueMenuItemDto =
    toDto(
        effectiveType = effectiveType(category),
        supportsBaseFlavorProfiles = HookahFlavorProfileService.isHookahFlavorProfileItem(category, this),
    )

private fun VenueMenuItem.toDtoWithCategory(category: VenueMenuCategory?): VenueMenuItemDto =
    if (category == null) toDto() else toDto(category)

private fun VenueMenuItem.toDto(): VenueMenuItemDto =
    toDto(
        effectiveType = itemType ?: MenuSemanticType.OTHER,
        supportsBaseFlavorProfiles = itemType == MenuSemanticType.HOOKAH,
    )

private fun VenueMenuItem.toDto(
    effectiveType: MenuSemanticType,
    supportsBaseFlavorProfiles: Boolean,
): VenueMenuItemDto =
    VenueMenuItemDto(
        id = id,
        categoryId = categoryId,
        name = name,
        priceMinor = priceMinor,
        currency = currency,
        isAvailable = isAvailable,
        sortOrder = sortOrder,
        itemType = itemType?.dbValue,
        effectiveItemType = effectiveType.dbValue,
        description = description,
        featuredOrder = featuredOrder,
        supportsBaseFlavorProfiles = supportsBaseFlavorProfiles,
        missingBaseFlavorProfilesCount =
            if (supportsBaseFlavorProfiles) {
                HookahFlavorProfileService.missingBaseProfileCount(options.map { it.name })
            } else {
                0
            },
        options = options.map { it.toDto() },
    )

private fun VenueMenuOption.toDto(): VenueMenuOptionDto =
    VenueMenuOptionDto(
        id = id,
        itemId = itemId,
        name = name,
        priceDeltaMinor = priceDeltaMinor,
        isAvailable = isAvailable,
        sortOrder = sortOrder,
    )
