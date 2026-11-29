import type { VenueAccessDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'

export const SETTINGS_SECTIONS = ['card', 'hours', 'team', 'booking', 'extension', 'notifications'] as const
export type VenueSettingsSection = typeof SETTINGS_SECTIONS[number]

export function renderVenueSettingsCatalog(root: HTMLElement, access: VenueAccessDto) {
  const card = el('section', { className: 'card venue-settings-catalog' })
  append(card, el('h2', { text: 'Настройки' }))
  const links = el('div', { className: 'venue-settings-links' })
  const can = (permission: string) => access.permissions.includes(permission)
  const managesCard = access.role === 'OWNER' || access.role === 'MANAGER'
  const items: Array<[string, string, boolean]> = [
    ['Карточка заведения', 'settings/card', managesCard],
    ['Часы работы', 'settings/hours', managesCard],
    ['Меню', 'menu', can('MENU_VIEW')],
    ['Залы и столы', 'hall-settings', managesCard],
    ['Правила посадки', 'seating-rules', managesCard],
    ['Столы и QR', 'tables', can('TABLE_VIEW')],
    ['Команда и доступ', 'settings/team', managesCard || can('STAFF_MODULE_SETTINGS_MANAGE')],
    ['Уведомления', 'settings/notifications', can('VENUE_SETTINGS')],
    ['Бронирование', 'settings/booking', can('BOOKING_MANAGE')],
    ['Продление времени', 'settings/extension', can('SHIFT_EXTENSION_SETTINGS')],
    ['Акции', 'promotions', managesCard]
  ]
  for (const [title, route, allowed] of items) {
    if (!allowed) continue
    const link = el('a', { className: 'venue-owner-action', text: title })
    link.href = `#/${route}`
    links.appendChild(link)
  }
  append(card, links)
  root.replaceChildren(card)
  return () => undefined
}
