import type { DashboardSnapshot } from '../shared/api/venueDashboardApi'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import type { VenueMonitor } from '../shared/venueEventMonitor'
import { append, el } from '../shared/ui/dom'
import { guestAvailabilityRows, publicationRow } from '../shared/ui/venueAvailability'
import { buildVenueHomeTables, venueHomeHref, type VenueHomePosition } from './venueHomeTables'

export type VenueDashboardOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  monitor?: VenueMonitor | null
  position?: VenueHomePosition
  canAccessRoute: (route: 'hall' | 'settings' | 'menu' | 'tables' | 'staff' | 'guest-preview' | 'orders' | 'bookings' | 'calls' | 'messages' | 'extensions' | 'shifts' | 'chat' | 'accounting' | 'subscription') => boolean
}

function buildVenueHome(options: VenueDashboardOptions, venueState: HTMLElement): HTMLElement {
  const { access, canAccessRoute } = options
  const status = access.venueStatus?.trim().toUpperCase()
  const operational = status === 'DRAFT' || status === 'PUBLISHED'
  const card = el('section', { className: 'card venue-owner-home' })
  append(card, el('h2', { text: access.role === 'STAFF' ? 'Моя работа' : 'Работа заведения' }), venueState)
  if (status === 'DRAFT' && canAccessRoute('settings')) {
    const setup = el('a', { className: 'venue-owner-setup', text: 'Настроить заведение' })
    setup.href = '#/settings'
    card.appendChild(setup)
  }
  const actions = el('div', { className: 'venue-owner-actions' })
  const items: Array<{ route: Parameters<typeof canAccessRoute>[0]; title: string; detail?: string }> = operational
    ? [
        { route: 'orders', title: 'Заказы', detail: 'Очередь заказов' },
        { route: 'accounting', title: 'Учёт смены', detail: 'Продажи и внешние оплаты' },
        { route: 'bookings', title: 'Бронирования' },
        { route: 'calls', title: 'Вызовы гостей' },
        { route: 'messages', title: 'Переписки' },
        { route: 'extensions', title: 'Запросы продления' },
        { route: 'shifts', title: access.role === 'STAFF' ? 'Мои смены' : 'График смен' },
        { route: 'menu', title: 'Стоп-лист и меню' }
      ]
    : []
  items.filter((item) => canAccessRoute(item.route)).forEach((item) => {
    const link = el('a', { className: 'venue-owner-action' })
    link.href = `#/${item.route}`
    if (item.route === 'messages') link.dataset.ownerMessages = 'true'
    append(link, el('strong', { text: item.title }))
    if (item.detail) append(link, el('span', { text: item.detail }))
    actions.appendChild(link)
  })
  card.appendChild(actions)
  return card
}

export function renderVenueDashboardScreen(options: VenueDashboardOptions) {
  const { root, access, monitor, canAccessRoute, venueId, backendUrl, position = {} } = options
  if (!root) return () => undefined
  const venueState = el('div', { className: 'venue-owner-context' })
  const venueFacts = el('div', { className: 'venue-availability' })
  venueState.append(venueFacts)
  const operational = ['DRAFT', 'PUBLISHED'].includes(access.venueStatus?.toUpperCase() ?? '')
  if (operational && access.role === 'OWNER' && canAccessRoute('subscription')) {
    const subscription = el('a', { text: 'Сведения о подписке' })
    subscription.href = '#/subscription'
    venueState.append(subscription)
  }
  const home = buildVenueHome(options, venueState)
  let renderedVenueState: string | undefined
  const renderVenueState = (snapshot: DashboardSnapshot | null) => {
    const status = snapshot?.venueStatus ?? access.venueStatus
    const availability = snapshot?.guestAvailability
    const billing = access.role === 'OWNER' ? { subscriptionStatus: snapshot?.subscriptionStatus } : undefined
    const key = JSON.stringify([status, availability, billing])
    if (key === renderedVenueState) return
    renderedVenueState = key
    const publication = status?.trim().toUpperCase() === access.venueStatus?.trim().toUpperCase()
      ? [] : [publicationRow(status)]
    venueFacts.replaceChildren(...publication, ...guestAvailabilityRows(availability, status, billing))
    venueFacts.hidden = !venueFacts.childElementCount
  }
  renderVenueState(null)
  if (!operational) {
    root.replaceChildren(home)
    return monitor?.subscribe(renderVenueState) ?? (() => undefined)
  }
  const quick = el('div', { className: 'venue-work-quick' })
  const quickLink = (label: string, href: string, primary = false) => {
    const link = el('a', { className: primary ? 'button' : 'button-secondary', text: label })
    link.href = venueHomeHref(href, venueId)
    quick.append(link)
  }
  if (canAccessRoute('hall') && access.permissions.includes('SEATING_OPERATE')) {
    quickLink('Посадить гостей', `#/hall?work=seat&tableVenue=${venueId}`, true)
  }
  if (canAccessRoute('bookings') && access.permissions.includes('BOOKING_MANUAL_CREATE')) {
    quickLink('Новая бронь', `#/hall?addBooking=1&bookingVenue=${venueId}`)
  }
  if (canAccessRoute('hall')) quickLink('Рабочий зал', '#/hall')
  quick.hidden = !quick.childElementCount
  const overview = el('section', { className: 'venue-home-overview' })
  const summary = el('div', { className: 'venue-dashboard-cards' })
  const status = el('p', { className: 'venue-home-status' })
  status.setAttribute('role', 'status')
  const refresh = el('button', { className: 'button-secondary button-small', text: 'Обновить обзор' })
  refresh.type = 'button'
  refresh.onclick = () => monitor?.refresh()
  const top = el('div', { className: 'venue-home-overview-heading' })
  append(top, el('h2', { text: 'Ожидают действия' }), refresh)
  const overviewCounts = el('details', { className: 'venue-work-counts' })
  append(overviewCounts, el('summary', { text: 'Показатели и правила подсчёта' }), summary,
    el('p', { text: 'Заказы считаются по отправкам. Запросы счёта показаны отдельно от вызовов.' }))
  append(overview, top, status)
  const tables = buildVenueHomeTables({
    base: backendUrl, venueId, position, canSeat: access.permissions.includes('SEATING_OPERATE'),
    canViewHall: canAccessRoute('hall'), canViewBookings: canAccessRoute('bookings'),
    canViewMessages: canAccessRoute('messages'), canViewCalls: canAccessRoute('calls'), canViewOrders: canAccessRoute('orders')
  })
  overview.append(tables.queue, overviewCounts)
  const extras = el('details', { className: 'venue-dashboard-extras' })
  extras.append(el('summary', { text: 'Остальные показатели заведения' }))
  type Counter = (snapshot: DashboardSnapshot | null) => string
  const indicators: Array<{ value: HTMLElement; counter: Counter }> = []
  const card = (target: HTMLElement, route: Parameters<typeof canAccessRoute>[0], title: string, counter: Counter) => {
    if (!canAccessRoute(route)) return
    const link = el('a', { className: 'card venue-dashboard-card' })
    link.href = venueHomeHref(`#/${route}`, venueId)
    const value = el('span')
    append(link, el('strong', { text: title }), value)
    target.append(link)
    indicators.push({ value, counter })
  }
  const count = (value: number | null | undefined) => value == null ? '—' : String(value)
  const sampledCount = (snapshot: DashboardSnapshot | null, total: number) =>
    !snapshot || !snapshot.attentionComplete && total === 0 ? '—' : snapshot.attentionComplete ? String(total) : `${total} в списке`
  card(summary, 'orders', 'Новые заказы и дозаказы', s => sampledCount(s, s?.attention.filter(e => e.orderId != null).length ?? 0))
  card(summary, 'bookings', 'Брони ждут решения', s => count(s?.bookingsPending))
  card(summary, 'calls', 'Новые вызовы:', s => s?.monitoringVersion === 3
    ? sampledCount(s, s.attention.filter(e => e.callId != null && !e.billRequest).length) : '—')
  card(summary, 'calls', 'Запросы счёта', s => s?.monitoringVersion === 3
    ? sampledCount(s, s.attention.filter(e => e.callId != null && e.billRequest).length) : '—')
  card(extras, 'orders', 'Активные заказы', s => count(s?.activeOrders))
  card(extras, 'calls', 'Вызовы в работе', s => count(s?.callsInWork))
  card(extras, 'bookings', 'Подтверждённые будущие брони · отдельно от срочных задач', s => count(s?.bookingsUpcoming))
  card(extras, 'hall', 'Посадка за столами', s => s?.occupiedTables != null && s.activeTables != null
    ? `Занято: ${s.occupiedTables}. Активных столов: ${s.activeTables}.` : '—')
  card(extras, 'accounting', 'Учётная смена', snapshot => !snapshot ? '—' : snapshot.accountingOpenedAt
      ? snapshot.accountingOpenedAtDisplay ? `Открыта ${snapshot.accountingOpenedAtDisplay}` : 'Смена открыта' : 'Нет открытой учётной смены. Первая реальная операция откроет её автоматически.')
  card(extras, 'menu', 'Стоп-лист', s => s?.unavailableItems != null && s.unavailableOptions != null
    ? `Недоступно позиций: ${s.unavailableItems}; вариантов: ${s.unavailableOptions}` : '—')
  if (access.permissions.includes('STAFF_CHAT_LINK')) card(extras, 'chat', 'Чат персонала:', s => s?.staffChatLinked == null
    ? '—' : s.staffChatLinked ? 'привязан' : 'не привязан — откройте настройки чата')
  extras.hidden = extras.children.length === 1
  root.replaceChildren(...(access.venueStatus === 'DRAFT'
    ? [quick, home, overview, tables.area, tables.upcoming, extras] : [quick, overview, tables.area, tables.upcoming, home, extras]))
  const update = (snapshot: DashboardSnapshot | null, stale: boolean) => {
    renderVenueState(snapshot)
    for (const { value, counter } of indicators) {
      const text = counter(stale ? null : snapshot)
      if (value.textContent !== text) value.textContent = text
    }
    const message = stale ? 'Обзор событий устарел. Обновите данные.'
      : !snapshot ? 'Оперативные данные пока недоступны.'
        : !snapshot.attentionComplete ? 'Список событий неполный. Откройте очередь.'
          : ''
    if (status.textContent !== message) status.textContent = message
    tables.update(snapshot, stale)
  }
  update(null, false)
  const unsubscribe = monitor?.subscribe(update)
  return () => { unsubscribe?.(); tables.dispose() }
}
