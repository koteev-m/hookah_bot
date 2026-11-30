package com.hookah.platform.backend.promotions

import com.hookah.platform.backend.api.InvalidInputException
import com.hookah.platform.backend.telegram.db.VenuePromotionTemplateType
import java.time.Instant

internal fun validatePromotionPeriod(
    templateType: VenuePromotionTemplateType,
    startsAt: Instant?,
    endsAt: Instant?,
) {
    if (templateType != VenuePromotionTemplateType.TEXT_ONLY && (startsAt == null || endsAt == null)) {
        throw InvalidInputException("Начало и окончание акции обязательны.")
    }
    if (startsAt == null) {
        throw InvalidInputException("Начало акции обязательно.")
    }
    if (endsAt != null && !startsAt.isBefore(endsAt)) {
        throw InvalidInputException("Начало акции должно быть раньше окончания.")
    }
}
