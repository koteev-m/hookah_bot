import type { VenueAccessDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'

export const SETTINGS_SECTIONS = ['card', 'hours', 'team', 'booking', 'extension', 'notifications'] as const
export type VenueSettingsSection = typeof SETTINGS_SECTIONS[number]

export function renderVenueSettingsCatalog(root: HTMLElement, access: VenueAccessDto) {
  const card = el('section', { className: 'card venue-settings-catalog' })
  append(card, el('h2', { text: 'Настройки заведения' }), el('p', { text: access.venueName ?? undefined }))
  const can = (permission: string) => access.permissions.includes(permission)
  const managesCard = access.role === 'OWNER' || access.role === 'MANAGER'
  const groups: Array<[string, Array<[string, string, boolean]>]> = [
    ['О заведении', [
      ['Карточка заведения', 'settings/card', managesCard],
      ['Часы работы', 'settings/hours', managesCard]
    ]],
    ['Зал и посещения', [
      ['Залы и столы', 'hall-settings', managesCard],
      ['Столы и QR', 'tables', can('TABLE_VIEW')],
      ['Правила посадки', 'seating-rules', managesCard],
      ['Настройки бронирования', 'settings/booking', can('BOOKING_MANAGE')],
      ['Продление времени', 'settings/extension', can('SHIFT_EXTENSION_SETTINGS')]
    ]],
    ['Меню и предложения', [
      ['Меню', 'menu', can('MENU_VIEW')], ['Акции', 'promotions', managesCard],
      ['Лояльность', 'promotions/loyalty', managesCard]
    ]],
    ['Команда и связь', [
      ['Команда и доступы', 'settings/team', managesCard || can('STAFF_MODULE_SETTINGS_MANAGE')],
      ['Уведомления', 'settings/notifications', can('VENUE_SETTINGS')]
    ]]
  ]
  for (const [title, items] of groups) {
    const links = el('div', { className: 'venue-settings-links venue-work-links' })
    for (const [label, route, allowed] of items) {
      if (!allowed) continue
      const link = el('a', { className: 'venue-owner-action', text: label })
      link.href = `#/${route}`
      links.append(link)
    }
    if (links.childElementCount) append(card, el('h3', { text: title }), links)
  }
  root.replaceChildren(card)
  return () => undefined
}
