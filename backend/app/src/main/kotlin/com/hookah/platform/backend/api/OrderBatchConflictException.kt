package com.hookah.platform.backend.api

import io.ktor.http.HttpStatusCode

class OrderBatchConflictException(
    message: String = "Отправка изменилась. Обновите заказ и проверьте позиции.",
) : ApiException(
        code = "ORDER_BATCH_CONFLICT",
        httpStatus = HttpStatusCode.Conflict,
        message = message,
    )
