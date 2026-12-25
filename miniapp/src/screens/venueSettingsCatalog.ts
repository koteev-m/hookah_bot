import type { VenueAccessDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'
import './venueSettingsCatalog.css'

export const SETTINGS_SECTIONS = ['card', 'hours', 'team', 'booking', 'extension', 'notifications'] as const
export type VenueSettingsSection = typeof SETTINGS_SECTIONS[number]

export function renderVenueSettingsCatalog(root: HTMLElement, access: VenueAccessDto) {
  const card = el('section', { className: 'venue-settings-catalog' })
  const grid = el('div', { className: 'venue-task-grid' })
  append(card, el('h2', { text: 'Настройки заведения' }), el('p', { text: access.venueName ?? undefined }), grid)
  const can = (permission: string) => access.permissions.includes(permission)
  const managesCard = access.role === 'OWNER' || access.role === 'MANAGER'
  const mode = access.duty?.mode
  const work = access.role === 'OWNER' && mode ? 'Доступ к работе · ' + (mode === 'SHIFT' ? 'По графику' : 'Свободный') : ''
  const groups: Array<[string, Array<[string, string, boolean, string?]>]> = [
    ['Команда и доступ', [
      ['Сотрудники и график', 'settings/team', managesCard || can('STAFF_MODULE_SETTINGS_MANAGE'), work || 'Сотрудники, приглашения и график']
    ]],
    ['Заведение', [
      ['Карточка заведения', 'settings/card', managesCard, access.venueStatus === 'PUBLISHED' ? 'Опубликована' : ''],
      ['Часы работы', 'settings/hours', managesCard, access.duty?.zone ?? '']
    ]],
    ['Зал и бронирования', [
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
    ['Уведомления', [
      ['Настроить доставку', 'settings/notifications', can('VENUE_SETTINGS'), 'Заказы, вызовы и отмены']
    ]]
  ]
  for (const [title, items] of groups) {
    const links = el('div', { className: 'venue-task-list' })
    for (const [label, route, allowed, value] of items) {
      if (!allowed) continue
      const link = el('a')
      link.href = '#/' + route
      link.setAttribute('aria-label', label)
      link.append(el('span', { text: label }))
      if (value) link.append(el('small', { text: value }))
      links.append(link)
    }
    if (links.childElementCount) grid.append(append(el('section'), el('h3', { text: title }), links))
  }
  root.replaceChildren(card)
  return () => undefined
}
