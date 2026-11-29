import { clearSession, getAccessToken } from '../shared/api/auth'
import { venueGetNotificationSettings, venueSetNotificationSetting } from '../shared/api/venueApi'
import type { VenueAccessDto, VenueNotificationSettingsDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'

const settings = [
  ['orders', 'Заказы и дозаказы'],
  ['staffCalls', 'Вызовы персонала и запросы счёта'],
  ['cancellations', 'Отмены бронирований']
] as const satisfies ReadonlyArray<readonly [keyof VenueNotificationSettingsDto, string]>

export function renderVenueNotificationSettings(
  root: HTMLElement,
  backendUrl: string,
  isDebug: boolean,
  access: VenueAccessDto
) {
  const card = el('section', { className: 'card venue-settings' })
  append(card, el('h2', { text: 'Уведомления' }))
  root.replaceChildren(card)
  if (!access.permissions.includes('VENUE_SETTINGS')) {
    append(card, el('p', { text: 'Уведомления заведения может менять только владелец.' }))
    return () => undefined
  }

  append(card, el('p', {
    text: 'Выберите, что отправлять в привязанный чат персонала. Заказы, вызовы и брони по-прежнему видны в рабочих очередях.'
  }))
  const chatLink = el('a', { text: 'Подключение чата персонала' })
  chatLink.href = '#/chat'
  append(card, chatLink)

  const group = el('fieldset')
  append(group, el('legend', { text: 'Отправлять в чат персонала' }))
  const controls = settings.map(([key, text]) => {
    const label = el('label', { className: 'venue-settings-toggle' })
    const input = el('input')
    input.type = 'checkbox'
    append(label, input, el('span', { text }))
    append(group, label)
    return { key, input }
  })
  const soundHelp = el('p', {
    className: 'venue-settings-toggle-help',
    text: 'Звук на этом устройстве настраивается отдельно в меню «Требуют внимания».'
  })
  const status = el('p')
  status.setAttribute('role', 'status')
  const retry = el('button', { className: 'button-secondary', text: 'Загрузить настройки снова' })
  append(card, group, soundHelp, status, retry)

  const controller = new AbortController()
  const deps = { isDebug, getAccessToken, clearSession }
  const paint = (values: VenueNotificationSettingsDto) => {
    for (const { key, input } of controls) input.checked = values[key]
    group.disabled = false
    group.hidden = false
  }
  const load = async () => {
    group.disabled = true
    group.hidden = true
    retry.hidden = true
    status.textContent = 'Загрузка…'
    const result = await venueGetNotificationSettings(backendUrl, access.venueId, deps, controller.signal)
    if (controller.signal.aborted) return
    if (result.ok) {
      paint(result.data)
      status.textContent = ''
    } else {
      status.textContent = 'Не удалось загрузить настройки уведомлений.'
      retry.hidden = false
    }
  }
  retry.addEventListener('click', () => void load())
  for (const { key, input } of controls) {
    input.addEventListener('change', async () => {
      group.disabled = true
      status.textContent = 'Сохранение…'
      const result = await venueSetNotificationSetting(backendUrl, access.venueId, key, input.checked, deps, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) {
        paint(result.data)
        status.textContent = 'Сохранено.'
      } else {
        group.hidden = true
        status.textContent = 'Не удалось подтвердить сохранение. Загрузите настройки снова, чтобы проверить состояние.'
        retry.hidden = false
      }
    })
  }
  void load()
  return () => controller.abort()
}
