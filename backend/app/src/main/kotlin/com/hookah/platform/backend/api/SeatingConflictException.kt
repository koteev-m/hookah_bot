package com.hookah.platform.backend.api

import io.ktor.http.HttpStatusCode
import kotlinx.serialization.json.JsonObject

class SeatingConflictException(message: String, details: JsonObject? = null) : ApiException(
    code = "SEATING_CONFLICT",
    httpStatus = HttpStatusCode.Conflict,
    message = message,
    details = details,
)
