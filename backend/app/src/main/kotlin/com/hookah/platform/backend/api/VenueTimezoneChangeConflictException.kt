package com.hookah.platform.backend.api

import io.ktor.http.HttpStatusCode

class VenueTimezoneChangeConflictException : ApiException(
    code = "VENUE_TIMEZONE_CHANGE_CONFLICT",
    httpStatus = HttpStatusCode.Conflict,
    message =
        "Изменение города меняет часовой пояс. Для действующего заведения или заведения с сохранёнными данными " +
            "такое изменение требует помощи поддержки. Карточка не изменена.",
)
