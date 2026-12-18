package com.hookah.platform.backend.miniapp.guest.api

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable

@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class GuestTabDto(
    val id: Long,
    val tableSessionId: Long,
    val type: String,
    val ownerUserId: Long?,
    val status: String,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val label: String? = null,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val canAddItems: Boolean = true,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val hasPersonalItems: Boolean = false,
    @EncodeDefault(EncodeDefault.Mode.NEVER)
    val memberCount: Int? = null,
)

@Serializable
data class GuestTabsResponse(
    val tabs: List<GuestTabDto>,
)

@Serializable
data class CreatePersonalTabRequest(
    val tableSessionId: Long = 0,
    val expectedVisitGeneration: String? = null,
)

@Serializable
data class CreateSharedTabRequest(
    val tableSessionId: Long = 0,
    val expectedVisitGeneration: String? = null,
    val requestId: String? = null,
    val label: String? = null,
)

@Serializable
data class GuestTabResponse(
    val tab: GuestTabDto,
)

@Serializable
data class CreateTabInviteRequest(
    val tableSessionId: Long = 0,
    val ttlSeconds: Long? = null,
    val expectedVisitGeneration: String? = null,
)

@Serializable
data class CreateTabInviteResponse(
    val tabId: Long,
    val token: String,
    val expiresAtEpochSeconds: Long,
)

@Serializable
data class JoinTabRequest(
    val tableSessionId: Long = 0,
    val token: String,
    val consent: Boolean = false,
    val inviteId: String? = null,
    val expectedTabId: Long? = null,
    val expectedVisitGeneration: String? = null,
)

@Serializable
data class GuestTabInviteTarget(val inviteId: String, val tabId: Long)

@Serializable
data class GuestTabShareRequest(
    val tableSessionId: Long,
    val expectedVisitGeneration: String,
    val personalTabId: Long,
    val sharedTabId: Long? = null,
    val expectedOrderId: Long? = null,
    val expectedVersion: String? = null,
    val consent: Boolean = false,
)

@Serializable
data class GuestTabShareLine(
    val name: String,
    val qty: Int,
    val payableMinor: Long,
    val discountMinor: Long,
)

@Serializable
data class GuestTabSharePreview(
    val orderId: Long?,
    val personalTabId: Long,
    val sharedTabId: Long?,
    val sharedLabel: String?,
    val otherMemberCount: Int,
    val includesStaffItems: Boolean,
    val personalItems: List<GuestTabShareLine>,
    val sharedItems: List<GuestTabShareLine>,
    val totalMinor: Long,
    val version: String,
)

/** When inviteId/token are absent, an existing membership is required. */
@Serializable
data class GuestTabTransferContext(
    val tableSessionId: Long = 0,
    val expectedVisitGeneration: String? = null,
    val sharedTabId: Long,
    val inviteId: String? = null,
    val token: String? = null,
)

@Serializable
data class GuestTabTransferPreview(
    val sharedTabId: Long,
    val canJoin: Boolean,
    val status: String,
    val reason: String? = null,
    val personalTabId: Long? = null,
    val orderId: Long? = null,
    val items: List<GuestTabShareLine> = emptyList(),
    val totalMinor: Long = 0,
    val sourceVersion: String? = null,
)

@Serializable
data class GuestTabTransferStart(
    val context: GuestTabTransferContext,
    val personalTabId: Long,
    val orderId: Long,
    val sourceVersion: String,
    val requestId: String,
    val consent: Boolean = false,
)

@Serializable
data class GuestTabTransferScope(
    val tableSessionId: Long = 0,
    val expectedVisitGeneration: String? = null,
)

@Serializable
data class GuestTabTransferDecision(
    val context: GuestTabTransferScope,
    val id: Long,
    val action: String,
    val expectedVersion: String? = null,
)

@Serializable
data class GuestTabTransferView(
    val id: Long,
    val status: String,
    val role: String,
    val sharedTabId: Long,
    val expiresAtEpochSeconds: Long,
    val personalItems: List<GuestTabShareLine> = emptyList(),
    val personalTotalMinor: Long? = null,
    val sharedTotalMinor: Long? = null,
    val combinedTotalMinor: Long? = null,
    val expectedVersion: String? = null,
    val requesterLabel: String? = null,
)

@Serializable
data class GuestTabTransferJoined(
    val sharedTabId: Long,
    val joined: Boolean,
    val transfer: GuestTabTransferView,
)

@Serializable
data class GuestTabTransferList(val requests: List<GuestTabTransferView>)
