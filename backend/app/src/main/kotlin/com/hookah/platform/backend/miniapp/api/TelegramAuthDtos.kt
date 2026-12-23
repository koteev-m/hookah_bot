package com.hookah.platform.backend.miniapp.api

import kotlinx.serialization.Serializable

@Serializable
data class TelegramAuthRequest(
    val initData: String,
    val staffSession: Boolean? = null,
    val staffInitialProof: String? = null,
)

@Serializable
data class TelegramAuthResponse(
    val token: String,
    val expiresAtEpochSeconds: Long,
    val user: MiniAppUserDto,
    val botUsername: String? = null,
    val staffSession: StaffSessionDto? = null,
    val staffSessionSupported: Boolean = false,
)

@Serializable
data class MiniAppUserDto(
    val telegramUserId: Long,
    val username: String? = null,
    val firstName: String? = null,
    val lastName: String? = null,
    val userId: Long = telegramUserId,
)

@Serializable
data class StaffSessionDto(
    val token: String,
    val expiresAtEpochSeconds: Long,
    val userId: Long,
    val sessionId: String,
    val refreshToken: String,
    val absoluteExpiresAtEpochSeconds: Long,
    val monitorOnly: Boolean,
)

@Serializable
internal data class StaffRefreshRequest(
    val sessionId: String,
    val refreshToken: String,
    val nextRefreshToken: String,
)

@Serializable
internal data class StaffLogoutRequest(
    val sessionId: String,
    val refreshToken: String,
    val nextRefreshToken: String? = null,
)
