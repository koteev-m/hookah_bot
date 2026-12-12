package com.hookah.platform.backend.ai

import com.hookah.platform.backend.api.DatabaseUnavailableException
import com.hookah.platform.backend.api.ForbiddenException
import com.hookah.platform.backend.miniapp.venue.VenuePermission
import com.hookah.platform.backend.miniapp.venue.dashboard.VenueDashboardRepository
import com.hookah.platform.backend.telegram.db.VenueSettingsRepository
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Serializable
data class OperationalFinding(val target: String, val explanation: String)

data class OperationsReport(val source: String, val findings: List<OperationalFinding>)

class OperationsDiagnosticsTool(
    private val dashboard: VenueDashboardRepository,
    private val settings: VenueSettingsRepository,
) {
    suspend fun run(
        venue: Long,
        actor: AiAssistantPrincipal,
    ): OperationsReport {
        val state = dashboard.snapshot(venue, actor.userId, monitoringVersion = 3)
        if (state.venueId != venue || state.userId != actor.userId || state.role != actor.role.name) {
            throw ForbiddenException()
        }
        val zone = settings.resolveZoneId(venue, ZoneId.of(VenueSettingsRepository.DEFAULT_AUTO_TIMEZONE))
        val time =
            Instant.parse(state.refreshedAt).atZone(zone)
                .format(DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm (VV)"))
        val hints = mutableListOf<OperationalFinding>()

        fun note(
            target: String,
            explanation: String,
        ) {
            hints.add(OperationalFinding(target, explanation))
        }
        when (state.guestAvailability?.available) {
            null -> note("HOME", "Доступность для гостей не подтверждена. Сверьте состояние заведения.")
            false -> note("HOME", "Гостевой доступ ограничен. Проверьте причины в обзоре заведения.")
            true -> Unit
        }
        if (!state.attentionComplete) {
            note("HOME", "Очередь неполная. Необработанных событий не меньше ${state.attentionTotalAtLeast}.")
        } else if (state.attention.isNotEmpty()) {
            note("HOME", "Необработанных событий: ${state.attention.size}. Проверьте новые запросы в очереди.")
        }
        state.bookingsPending?.takeIf { it > 0 }?.let {
            note("BOOKINGS", "Ожидают решения: $it. Проверьте заявки на бронь.")
        }
        if (state.accountingOpenedAt == null) {
            note("SHIFT", "Смена закрыта или ещё не открывалась. Перед началом продаж проверьте учёт.")
        }
        if (state.activeTables == 0L) {
            note("TABLES", "Нет активных столов. Проверьте настройки для посадки за стол.")
        }
        if ((state.unavailableItems ?: 0) > 0 || (state.unavailableOptions ?: 0) > 0) {
            val items = state.unavailableItems ?: "нет данных"
            val options = state.unavailableOptions ?: "нет данных"
            note("MENU", "Недоступных позиций: $items, вариантов: $options. Сверьте стоп-лист с наличием.")
        }
        if (state.staffChatLinked == false) {
            note("CHAT", "Чат персонала не привязан. Уведомления в общий чат не поступают.")
        }
        val canReadSettings = VenuePermission.VENUE_SETTINGS.name in state.permissions
        if (canReadSettings) {
            try {
                val flags = settings.find(venue)
                if (flags != null && flags.venueId != venue) throw ForbiddenException()
                val disabled =
                    buildList {
                        if (flags?.notifyOrdersEnabled == false) add("заказы")
                        if (flags?.notifyStaffCallsEnabled == false) add("вызовы")
                        if (flags?.notifyCancellationsEnabled == false) add("отмены")
                    }
                if (disabled.isNotEmpty()) {
                    note("NOTIFICATIONS", "Отключены уведомления: ${disabled.joinToString()}. Сверьте настройки.")
                }
            } catch (_: DatabaseUnavailableException) {
                note("NOTIFICATIONS", "Настройки уведомлений проверить не удалось.")
            }
        }
        val scope = if (canReadSettings) "Обзор заведения и проверка уведомлений" else "Обзор заведения"
        val source = "$scope · $time. Проверены доступные разделы. Доставка сообщений не проверялась."
        return OperationsReport(source, hints)
    }
}
