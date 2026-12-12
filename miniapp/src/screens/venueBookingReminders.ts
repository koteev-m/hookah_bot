import { requestApi, type RequestDependencies } from '../shared/api/request'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'

type Preference = { enabled: boolean; revision: string }
type Settings = Preference & {
  venueId: number
  workerConfigured: boolean
  zone: string
  windowStart: string
  windowEnd: string
  recent: Array<{ bookingId: number; status: string; bookingLabel: string; current: boolean }>
}

const labels = new Map(Object.entries({
  PENDING: 'Запланировано', QUEUED: 'В очереди', RETRYING: 'Ожидает повтора',
  ACCEPTED: 'Принято Telegram', CANCELED: 'Отменено', SKIPPED: 'Пропущено',
  ENQUEUE_FAILED: 'Ошибка подготовки', DELIVERY_FAILED: 'Ошибка отправки', UNKNOWN: 'Результат неизвестен'
}))

function button(label: string, run: () => void, primary = false) {
  const node = el('button', { className: primary ? '' : 'button-secondary', text: label })
  node.type = 'button'
  node.onclick = run
  return node
}

const note = (text: string) => el('p', { className: 'venue-order-sub', text })

export function mountBookingReminders(
  after: HTMLElement, backendUrl: string, venueId: number, owner: boolean, deps: RequestDependencies
) {
  const title = el('h3', { text: 'Напоминания гостям' })
  const content = el('div', { className: 'venue-form-grid' })
  const card = append(el('section', { className: 'card' }), title, content)
  card.setAttribute('aria-label', 'Напоминания гостям')
  after.after(card)
  const actor = getTelegramContext().telegramUserId
  let active: AbortController | undefined
  let saving = false
  let disposed = false

  function error(text: string) {
    const message = el('p', { text })
    message.setAttribute('role', 'alert')
    content.replaceChildren(message, button('Проверить настройку', () => void load()))
  }

  function render(data: Settings, saved: boolean) {
    const status = el('strong', { text: (saved ? 'Сохранено · ' : '') +
      (data.enabled ? 'Включены для заведения' : 'Выключены для заведения') })
    status.setAttribute('role', 'status')
    content.replaceChildren(status)
    if (!data.workerConfigured) {
      content.append(el('div', { text: 'Отправка в сервисе отключена. Сообщения пока не уйдут.' }))
    }
    const service = data.workerConfigured ? 'Сервис разрешает отправку. ' : ''
    content.append(note(`${service}Один раз за 24 или 3 часа до визита. Окно ${data.windowStart}–${data.windowEnd} (${data.zone}).`))
    if (owner) {
      const panel = el('div', { className: 'venue-form-grid' })
      const action = data.enabled ? 'Выключить' : 'Включить'
      const change = button(action + ' напоминания', () => {
        const explanation = data.enabled
          ? 'Отменятся ещё не отправленные напоминания этого заведения. При повторном включении они не восстановятся.'
          : 'При разрешённой отправке новые напоминания планируются при подтверждении или переносе брони. Прежние планы не возобновятся.'
        const cancel = button('Назад', () => { panel.replaceChildren(change); change.focus() })
        const apply = button(action, () => void load({ enabled: !data.enabled, revision: data.revision }), true)
        panel.replaceChildren(el('div', { text: explanation }), append(el('div', { className: 'button-row' }), cancel, apply))
        cancel.focus()
      })
      panel.append(change)
      content.append(panel)
    } else {
      content.append(note('Менять настройку может владелец.'))
    }
    content.append(el('strong', { text: 'Последние напоминания' }))
    if (data.recent.length === 0) content.append(note('Записей пока нет.'))
    else {
      content.append(note('До пяти записей. «Принято» не означает «прочитано».'))
      for (const event of data.recent) {
        const link = el('a', { className: 'venue-owner-action' })
        link.href = `#/bookings?bookingId=${event.bookingId}&bookingVenue=${venueId}`
        const result = labels.get(event.status) ?? 'Результат неизвестен'
        link.append(el('strong', { text: event.bookingLabel + ' ›' }),
          el('span', { text: (event.current ? '' : 'Прежний план · ') + result }))
        content.append(link)
      }
    }
    content.append(button('Обновить данные', () => void load()))
  }

  async function load(change?: Preference) {
    if (disposed || saving || document.hidden) return
    if (actor !== getTelegramContext().telegramUserId) {
      content.replaceChildren(note('Пользователь изменился. Откройте кабинет заново.'))
      return
    }
    active?.abort()
    const controller = new AbortController()
    active = controller
    saving = !!change
    content.replaceChildren(note(change ? 'Сохраняем…' : 'Проверяем настройку…'))
    const result = await requestApi<Settings>(backendUrl, `/api/venue/${venueId}/booking-settings/reminders`, {
      signal: controller.signal, cache: 'no-store',
      ...(change ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) } : {})
    }, deps)
    if (disposed || controller !== active) return
    active = undefined
    saving = false
    if (document.hidden) return
    if (actor !== getTelegramContext().telegramUserId) {
      content.replaceChildren(note('Пользователь изменился. Откройте кабинет заново.'))
      return
    }
    if (!result.ok) {
      if ([401, 403].includes(result.error.status)) {
        error('Доступ к настройке закрыт. Проверьте права в заведении.')
        return
      }
      if (result.error.status === 409) {
        error('Настройку уже изменили. Проверьте её перед повторным действием.')
        return
      }
    }
    const data = result.ok ? result.data : null
    if (!data || data.venueId !== venueId || typeof data.enabled !== 'boolean' ||
      typeof data.workerConfigured !== 'boolean' || typeof data.revision !== 'string' || !data.revision ||
      !data.zone || !data.windowStart || !data.windowEnd || !Array.isArray(data.recent) ||
      !data.recent.every(e => e && Number.isSafeInteger(e.bookingId) && e.bookingId > 0 &&
        typeof e.current === 'boolean' && typeof e.bookingLabel === 'string' && e.bookingLabel.trim()) || (change && data.enabled !== change.enabled)) {
      error(change ? 'Сохранение не подтверждено. Проверьте настройку перед повтором.' : 'Не удалось получить настройку и историю.')
      return
    }
    render(data, !!change)
  }

  function visibility() {
    if (document.hidden) {
      content.replaceChildren(button('Проверить настройку', () => void load()))
    } else if (card.isConnected) void load()
  }
  document.addEventListener('visibilitychange', visibility)
  void load()
  return {
    saving: () => saving,
    dispose: () => {
      disposed = true
      active?.abort()
      document.removeEventListener('visibilitychange', visibility)
      card.remove()
    }
  }
}
