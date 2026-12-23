package com.hookah.platform.backend.miniapp.auth

import com.hookah.platform.backend.api.ConfigException
import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.api.InitDataInvalidException
import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.api.MaintenanceUnavailableException
import com.hookah.platform.backend.identity.TelegramIdentity
import com.hookah.platform.backend.maintenance.StagingMaintenancePolicy
import com.hookah.platform.backend.miniapp.api.MiniAppUserDto
import com.hookah.platform.backend.miniapp.api.StaffLogoutRequest
import com.hookah.platform.backend.miniapp.api.StaffRefreshRequest
import com.hookah.platform.backend.miniapp.api.TelegramAuthRequest
import com.hookah.platform.backend.miniapp.api.TelegramAuthResponse
import com.hookah.platform.backend.miniapp.security.MiniAppAbuseProtection
import com.hookah.platform.backend.miniapp.security.enforceMiniAppRateLimit
import com.hookah.platform.backend.miniapp.security.receiveBoundedJson
import com.hookah.platform.backend.miniapp.session.SessionTokenService
import com.hookah.platform.backend.miniapp.session.StaffWorkSessions
import com.hookah.platform.backend.telegram.TelegramTrafficPolicy
import com.hookah.platform.backend.telegram.User
import com.hookah.platform.backend.telegram.db.UserRepository
import com.hookah.platform.backend.web.BrowserConfig
import io.ktor.http.HttpHeaders
import io.ktor.server.application.call
import io.ktor.server.config.ApplicationConfig
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.serialization.json.Json
import java.sql.SQLException
import java.time.Clock
import java.time.Instant

private const val INIT_DATA_MAX_LENGTH = 8192
internal const val TELEGRAM_AUTH_REQUEST_MAX_BYTES = 64 * 1024
private const val DEFAULT_INIT_DATA_MAX_AGE_SECONDS = 300L
private const val DEFAULT_INIT_DATA_MAX_FUTURE_SKEW_SECONDS = 30L

internal fun Route.miniAppAuthRoutes(
    appConfig: ApplicationConfig,
    sessionTokenService: SessionTokenService,
    userRepository: UserRepository,
    workSessions: StaffWorkSessions,
    tokenClock: Clock,
    telegramTrafficPolicy: TelegramTrafficPolicy,
    maintenancePolicy: StagingMaintenancePolicy = StagingMaintenancePolicy.off(),
    abuseProtection: MiniAppAbuseProtection,
    botUsername: String? = null,
    browser: BrowserConfig? = null,
) {
    val initDataConfig = initDataValidationConfig(appConfig)
    val requestJson = Json { ignoreUnknownKeys = true }
    val authService =
        TelegramAuthService(
            appConfig = appConfig,
            userRepository = userRepository,
            sessionTokenService = sessionTokenService,
            tokenClock = tokenClock,
            initDataConfig = initDataConfig,
            telegramTrafficPolicy = telegramTrafficPolicy,
            maintenancePolicy = maintenancePolicy,
        )
    route("/api") {
        post("/auth/staff/refresh") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            enforceMiniAppRateLimit(call, abuseProtection.tryAuthPreValidation(call.request.local.remoteHost))
            val request = call.receiveBoundedJson<StaffRefreshRequest>(requestJson, 1024)
            val renewed =
                workSessions.rotate(request, browser?.device(call)) { userId ->
                    if (!maintenancePolicy.allowsMiniAppUser(userId)) throw MaintenanceUnavailableException()
                    if (!telegramTrafficPolicy.allowsMiniAppUser(userId)) throw ForbiddenException()
                    enforceMiniAppRateLimit(call, abuseProtection.tryAuthPostValidation(userId))
                }
            call.respond(renewed)
        }
        post("/auth/staff/monitor-only") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            enforceMiniAppRateLimit(call, abuseProtection.tryAuthPreValidation(call.request.local.remoteHost))
            workSessions.restrict(
                call.receiveBoundedJson<StaffLogoutRequest>(requestJson, 1024),
                monitorOnly = true,
                device = browser?.device(call),
            )
            call.respond(mapOf("ok" to true))
        }
        post("/auth/staff/logout") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            enforceMiniAppRateLimit(call, abuseProtection.tryAuthPreValidation(call.request.local.remoteHost))
            workSessions.restrict(
                call.receiveBoundedJson<StaffLogoutRequest>(requestJson, 1024),
                monitorOnly = false,
                device = browser?.device(call),
            )
            call.respond(mapOf("ok" to true))
        }
        post("/auth/telegram") {
            call.response.header(HttpHeaders.CacheControl, "private, no-store")
            enforceMiniAppRateLimit(
                call,
                abuseProtection.tryAuthPreValidation(call.request.local.remoteHost),
            )
            val request =
                call.receiveBoundedJson<TelegramAuthRequest>(
                    json = requestJson,
                    maxBytes = TELEGRAM_AUTH_REQUEST_MAX_BYTES,
                )
            val initData = request.initData
            validateInitData(initData, initDataConfig)

            val result =
                authService.authenticate(initData) { userId ->
                    enforceMiniAppRateLimit(
                        call,
                        abuseProtection.tryAuthPostValidation(userId),
                    )
                }

            call.respond(
                TelegramAuthResponse(
                    token = result.token.token,
                    staffSessionSupported = true,
                    staffSession =
                        if (request.staffSession == true) {
                            workSessions.open(
                                result.actor.userId.value,
                                buildDataCheckString(parseInitData(initData)),
                                request.staffInitialProof,
                            )
                        } else {
                            null
                        },
                    botUsername = botUsername,
                    expiresAtEpochSeconds = result.token.expiresAtEpochSeconds,
                    user =
                        MiniAppUserDto(
                            telegramUserId = result.actor.telegramId.value,
                            userId = result.actor.userId.value,
                            username = result.user.username,
                            firstName = result.user.first_name,
                            lastName = result.user.last_name,
                        ),
                ),
            )
        }
    }
}

private fun validateInitData(
    initData: String,
    config: InitDataValidationConfig,
) {
    if (initData.isBlank()) {
        throw InvalidInputException("initData is required")
    }
    if (initData.length > config.maxLength) {
        throw InvalidInputException("initData is too long")
    }
}

private class TelegramAuthService(
    private val appConfig: ApplicationConfig,
    private val userRepository: UserRepository,
    private val sessionTokenService: SessionTokenService,
    private val tokenClock: Clock,
    private val initDataConfig: InitDataValidationConfig,
    private val telegramTrafficPolicy: TelegramTrafficPolicy,
    private val maintenancePolicy: StagingMaintenancePolicy,
) {
    private val validator =
        TelegramInitDataValidator(
            botTokenProvider = { findTelegramBotToken(appConfig) },
            nowEpochSeconds = { Instant.now().epochSecond },
            maxAgeSeconds = initDataConfig.maxAgeSeconds,
            maxFutureSkewSeconds = initDataConfig.maxFutureSkewSeconds,
        )

    suspend fun authenticate(
        initData: String,
        afterIdentityValidation: (Long) -> Unit,
    ): TelegramAuthResult {
        val validated =
            try {
                validator.validate(initData)
            } catch (error: TelegramInitDataError) {
                when (error) {
                    TelegramInitDataError.BotTokenNotConfigured -> throw ConfigException(
                        "Telegram bot token is required",
                    )
                    TelegramInitDataError.InvalidHash,
                    TelegramInitDataError.Expired,
                    TelegramInitDataError.TooFarInFuture,
                    is TelegramInitDataError.MissingField,
                    TelegramInitDataError.InvalidAuthDate,
                    TelegramInitDataError.InvalidUserJson,
                    TelegramInitDataError.InvalidFormat,
                    -> throw InitDataInvalidException()
                }
            }

        if (!maintenancePolicy.allowsMiniAppUser(validated.user.id)) {
            throw MaintenanceUnavailableException()
        }
        if (!telegramTrafficPolicy.allowsMiniAppUser(validated.user.id)) {
            throw ForbiddenException()
        }
        afterIdentityValidation(validated.user.id)

        val actor =
            try {
                userRepository.upsert(
                    User(
                        id = validated.user.id,
                        username = validated.user.username,
                        firstName = validated.user.first_name,
                        lastName = validated.user.last_name,
                    ),
                )
            } catch (e: SQLException) {
                throw DatabaseUnavailableException()
            } ?: throw ForbiddenException()
        val issuedToken =
            sessionTokenService.issueToken(
                actor.userId.value,
                now = tokenClock.instant(),
                generalOnly = true,
                telegramSubject = actor.telegramId.value,
            )

        return TelegramAuthResult(actor = actor, token = issuedToken, user = validated.user)
    }
}

internal fun verifiedBrowserLaunch(
    config: ApplicationConfig,
    raw: String,
): Pair<Long, String> {
    val limits = initDataValidationConfig(config)
    validateInitData(raw, limits)
    val validator =
        TelegramInitDataValidator(
            { findTelegramBotToken(config) },
            { Instant.now().epochSecond },
            minOf(300L, limits.maxAgeSeconds),
            minOf(30L, limits.maxFutureSkewSeconds),
        )
    val actor =
        try {
            validator.validate(raw).user.id
        } catch (_: TelegramInitDataError) {
            throw InitDataInvalidException()
        }
    return actor to buildDataCheckString(parseInitData(raw))
}

private fun findTelegramBotToken(config: ApplicationConfig): String? {
    val fromConfig =
        config.propertyOrNull("telegram.token")
            ?.getString()
            ?.trim()
            ?.takeIf { it.isNotBlank() }
    val fromEnv =
        System.getenv("TELEGRAM_BOT_TOKEN")
            ?.trim()
            ?.takeIf { it.isNotBlank() }

    return fromConfig ?: fromEnv
}

private data class TelegramAuthResult(
    val actor: TelegramIdentity,
    val token: com.hookah.platform.backend.miniapp.session.IssuedToken,
    val user: TelegramWebAppUser,
)

private data class InitDataValidationConfig(
    val maxAgeSeconds: Long,
    val maxFutureSkewSeconds: Long,
    val maxLength: Int,
)

private fun initDataValidationConfig(appConfig: ApplicationConfig): InitDataValidationConfig {
    return InitDataValidationConfig(
        maxAgeSeconds =
            resolvePositiveLong(
                appConfig = appConfig,
                configKey = "telegram.miniapp.initData.maxAgeSeconds",
                envKey = "TELEGRAM_MINIAPP_INITDATA_MAX_AGE_SECONDS",
                defaultValue = DEFAULT_INIT_DATA_MAX_AGE_SECONDS,
            ),
        maxFutureSkewSeconds =
            resolvePositiveLong(
                appConfig = appConfig,
                configKey = "telegram.miniapp.initData.maxFutureSkewSeconds",
                envKey = "TELEGRAM_MINIAPP_INITDATA_MAX_FUTURE_SKEW_SECONDS",
                defaultValue = DEFAULT_INIT_DATA_MAX_FUTURE_SKEW_SECONDS,
            ),
        maxLength = INIT_DATA_MAX_LENGTH,
    )
}

private fun resolvePositiveLong(
    appConfig: ApplicationConfig,
    configKey: String,
    envKey: String,
    defaultValue: Long,
): Long {
    val fromConfig =
        appConfig.propertyOrNull(configKey)
            ?.getString()
            ?.trim()
            ?.takeIf { it.isNotBlank() }
    val fromEnv =
        System.getenv(envKey)
            ?.trim()
            ?.takeIf { it.isNotBlank() }

    val raw = fromConfig ?: fromEnv ?: return defaultValue
    val parsed = raw.toLongOrNull()
    if (parsed == null || parsed <= 0) {
        error("$configKey/$envKey must be a positive number")
    }
    return parsed
}
