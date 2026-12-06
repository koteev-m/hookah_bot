import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  venueGetStaffChatNotificationHistory,
  type StaffChatDeliveryError,
  type StaffChatDeliveryStatus,
  type StaffChatNotificationEntry
} from '../shared/api/venueApi'
import { ApiErrorCodes } from '../shared/api/types'
import { append, el } from '../shared/ui/dom'

const deliveryLabels: Record<StaffChatDeliveryStatus, string> = {
  QUEUED: 'В очереди',
  RETRY_PENDING: 'Ожидается повторная попытка',
  TELEGRAM_ACCEPTED: 'Принято Telegram',
  FAILED: 'Отправка завершилась ошибкой',
  POLICY_SKIPPED: 'Отправка пропущена по правилу',
  UNKNOWN: 'Исход неизвестен'
}

const errorLabels: Record<StaffChatDeliveryError, string> = {
  RATE_LIMIT: 'Ограничение частоты Telegram',
  TELEGRAM_REJECTED: 'Telegram отклонил отправку',
  LOCAL_VALIDATION: 'Ошибка подготовки сообщения',
  CHAT_AUTHORITY: 'Отправка в чат больше не разрешена',
  TRANSPORT_UNCERTAIN: 'Исход запроса к Telegram не подтверждён'
}

const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' })

function date(value: string) {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? time.format(timestamp) : 'время неизвестно'
}

function renderEntry(item: StaffChatNotificationEntry, venueId: number) {
  const card = el('li', { className: 'card venue-notification-entry' })
  const label = item.kind === 'BILL_REQUEST' ? 'Запрос счёта' : 'Вызов персонала'
  const link = el('a', { text: `${label} №${item.callId}` })
  link.href = `#/calls?callId=${item.callId}&callVenue=${venueId}`
  const outcome = deliveryLabels[item.deliveryStatus] ?? deliveryLabels.UNKNOWN
  append(card, link, el('p', { text: `Создано: ${date(item.createdAt)}` }),
    el('p', { text: item.deliveryAt ? `${outcome} · ${date(item.deliveryAt)}` : outcome }))
  if (item.errorCategory && errorLabels[item.errorCategory]) {
    card.append(el('p', { text: errorLabels[item.errorCategory] }))
  }
  if (item.callback) {
    const result = item.callback.status === 'ACK_APPLIED' ? 'вызов принят' : 'вызов закрыт'
    card.append(el('p', { text: `Действие в staff-chat: ${result} · ${date(item.callback.occurredAt)}` }))
  }
  return card
}

export function mountStaffChatNotificationHistory(
  root: HTMLElement,
  backendUrl: string,
  venueId: number,
  deps: Parameters<typeof venueGetStaffChatNotificationHistory>[3]
) {
  const panel = el('details', { className: 'card venue-notification-history' })
  const status = el('p')
  status.setAttribute('role', 'status')
  const list = el('ul', { className: 'venue-calls-list' })
  const refresh = el('button', { className: 'button-secondary', text: 'Обновить диагностику' })
  const more = el('button', { className: 'button-secondary', text: 'Показать ещё' })
  more.hidden = true
  append(panel, el('summary', { text: 'Доставка уведомлений за 7 дней' }),
    el('p', { text: 'Принято Telegram означает подтверждение отправки или обновления сообщения. Прочтение не проверяется.' }),
    el('p', { text: 'Если данных о доставке недостаточно, исход указан как неизвестный.' }),
    refresh, status, list, more)
  root.append(panel)
  let loaded = false
  let disposed = false
  let before: number | null = null
  let pending: AbortController | null = null

  const load = async (cursor: number | null) => {
    if (pending) return
    const controller = new AbortController()
    pending = controller
    const focusOnMore = document.activeElement === more
    refresh.disabled = true
    more.disabled = true
    status.textContent = 'Загружаем диагностику…'
    const result = await venueGetStaffChatNotificationHistory(backendUrl, venueId, cursor, deps, controller.signal)
    if (disposed) return
    pending = null
    refresh.disabled = false
    more.disabled = false
    if (!result.ok) {
      const code = normalizeErrorCode(result.error)
      if (code === ApiErrorCodes.FORBIDDEN || code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
        list.replaceChildren()
        more.hidden = true
        before = null
        loaded = false
        if (code !== ApiErrorCodes.FORBIDDEN) deps.clearSession()
        status.textContent = 'Доступ к диагностике недоступен. Обновите доступ к заведению.'
      } else {
        status.textContent = list.childElementCount
          ? 'Обновить диагностику не удалось. Показаны ранее загруженные данные.'
          : 'Диагностику загрузить не удалось. Повторите обновление.'
      }
    } else {
      if (cursor == null) list.replaceChildren()
      list.append(...result.data.items.map(item => renderEntry(item, venueId)))
      loaded = true
      before = result.data.nextBefore ?? null
      more.hidden = before == null
      status.textContent = list.childElementCount ? '' : 'За этот период нет записей для диагностики.'
    }
    if (focusOnMore && (document.activeElement === document.body || document.activeElement === more)) {
      (more.hidden ? refresh : more).focus({ preventScroll: true })
    }
  }
  panel.ontoggle = () => { if (panel.open && !loaded) void load(null) }
  refresh.onclick = () => void load(null)
  more.onclick = () => { if (before != null) void load(before) }
  return () => { disposed = true; pending?.abort(); panel.ontoggle = null }
}
