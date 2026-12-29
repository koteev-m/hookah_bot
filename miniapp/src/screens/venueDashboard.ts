import { venueContextCards } from './venueContextCards'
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
  refreshFirst?: boolean
  current: () => boolean
  disputes?: () => void
  canAccessRoute: (route: 'hall' | 'settings' | 'menu' | 'tables' | 'staff' | 'guest-preview' | 'orders' | 'bookings' | 'calls' | 'messages' | 'extensions' | 'shifts' | 'chat' | 'accounting' | 'subscription') => boolean
}

export function renderVenueDashboardScreen(options: VenueDashboardOptions) {
  const { root, access, monitor, canAccessRoute, venueId, backendUrl, position = {} } = options
  if (!root) return () => undefined
  const venueState = el('div', { className: 'venue-owner-context' })
  const venueFacts = el('div', { className: 'venue-availability' })
  venueState.append(venueFacts)
  const operational = ['DRAFT', 'PUBLISHED'].includes(access.venueStatus?.toUpperCase() ?? '')
  root.classList.add('venue-owner-home')
  const draft = access.venueStatus?.trim().toUpperCase() === 'DRAFT'
  if (draft && canAccessRoute('settings')) {
    const setup = el('a', { className: 'venue-owner-setup', text: 'Настроить заведение' })
    setup.href = '#/settings'
    venueState.append(setup)
  }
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
    const reportAvailability = status?.trim().toUpperCase() !== 'PUBLISHED' || availability?.available === false
    venueFacts.replaceChildren(...publication, ...(reportAvailability ? guestAvailabilityRows(availability, status, billing) : []))
    venueFacts.hidden = !venueFacts.childElementCount
    venueState.hidden = venueFacts.hidden && !draft
  }
  renderVenueState(null)
  if (!operational) {
    root.replaceChildren(el('h2', { text: 'Рабочий кабинет' }), venueState)
    return monitor?.subscribe(renderVenueState) ?? (() => undefined)
  }
  const heading = el('div', { className: 'work-today-top' })
  const clock = el('p', { className: 'work-note' })
  const copy = el('div')
  const quick = el('div', { className: 'venue-work-quick' })
  const compactCash = el('div', { className: 'work-cash-compact' })
  const context = venueContextCards({ ...options, operational: true, compactCash })
  append(copy, el('h2', { text: 'Сегодня' }), clock)
  append(heading, copy, compactCash, quick)
  const quickLink = (label: string, href: string, primary = false) => {
    const link = el('a', { className: primary ? 'button' : 'button-secondary', text: label })
    link.href = venueHomeHref(href, venueId)
    quick.append(link)
  }
  if (access.duty?.canWork !== false && canAccessRoute('hall') && access.permissions.includes('SEATING_OPERATE')) {
    quickLink('Посадить гостей', `#/hall?work=seat&tableVenue=${venueId}`, true)
  }
  if (access.duty?.canWork !== false && canAccessRoute('bookings') && access.permissions.includes('BOOKING_MANUAL_CREATE')) {
    quickLink('Новая бронь', `#/hall?addBooking=1&bookingVenue=${venueId}`)
  }
  quick.hidden = !quick.childElementCount
  const queueTitle = access.duty?.canWork === false ? 'События в зале' : 'Ожидают действия'
  if (!monitor) {
    const overview = el('section', { className: 'venue-home-overview' })
    append(overview, el('h2', { text: queueTitle }),
      el('p', { text: 'Очередь событий недоступна при текущих правах.' }))
    root.replaceChildren(heading, venueState, overview, context.root)
    return context.dispose
  }
  const overview = el('section', { className: 'venue-home-overview' })
  const status = el('p', { className: 'venue-home-status' })
  status.setAttribute('role', 'status')
  const refresh = el('button', { className: 'button-secondary venue-home-refresh' })
  refresh.setAttribute('aria-label', 'Обновить события')
  refresh.title = 'Обновить события'
  refresh.type = 'button'
  refresh.onclick = () => { tables.resetBriefs(); monitor.refresh() }
  const top = el('div', { className: 'venue-home-overview-heading' })
  const queueHeading = el('h2', { text: queueTitle })
  append(top, queueHeading, refresh)
  append(overview, top, status)
  const tables = buildVenueHomeTables({
    isDebug: options.isDebug, current: options.current,
    base: backendUrl, venueId, position, canSeat: access.permissions.includes('SEATING_OPERATE'),
    canViewHall: canAccessRoute('hall'), canViewBookings: canAccessRoute('bookings'),
    canViewMessages: canAccessRoute('messages'), canViewCalls: canAccessRoute('calls'), canViewOrders: canAccessRoute('orders')
  })
  overview.append(tables.queue)
  const flow = el('div', { className: 'work-today-flow' })
  const body = el('div', { className: 'work-today-body' })
  append(flow, overview, tables.area, tables.upcoming)
  append(body, flow, context.root)
  root.replaceChildren(heading, venueState, body)
  const update = (snapshot: DashboardSnapshot | null, stale: boolean) => {
    renderVenueState(snapshot)
    const zone = access.duty?.zone
    if (stale || !snapshot) clock.textContent = stale ? 'Сверьте данные после восстановления связи' : 'Проверяем события…'
    else {
      try {
        const time = new Intl.DateTimeFormat('ru-RU', { timeZone: zone || 'UTC', hourCycle: 'h23',
          day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        clock.textContent = 'Обновлено · ' + time.format(new Date(snapshot.refreshedAt)) + ' · ' +
          (zone === 'Europe/Moscow' ? 'МСК' : zone || 'UTC')
      } catch { clock.textContent = 'Время обновления недоступно' }
    }
    const count = snapshot ? tables.eventCount(snapshot) : 0
    overview.dataset.state = !snapshot || stale || !snapshot.attentionComplete ? 'uncertain' : count ? 'active' : 'empty'
    const empty = overview.dataset.state === 'empty'
    const title = snapshot?.duty?.canWork === false ? 'События в зале' : queueTitle
    queueHeading.textContent = empty ? 'События' : overview.dataset.state === 'active' ? `${title} · ${count}` : title
    const message = stale ? 'Обзор событий устарел. Обновите данные.'
      : !snapshot ? 'Загружаем обращения…'
        : !snapshot.attentionComplete ? 'Список событий неполный. Обновите события или откройте монитор.'
          : empty ? 'Новых обращений нет' : ''
    if (status.textContent !== message) status.textContent = message
    status.hidden = !message
    const queueHadFocus = tables.queue.contains(document.activeElement)
    tables.update(snapshot, stale)
    if (queueHadFocus && tables.queue.hidden) refresh.focus({ preventScroll: true })
  }
  update(null, false)
  // Returning from service, the cached queue may predate someone else's acceptance or seating.
  const unsubscribe = monitor.subscribe(update, { refreshFirst: Boolean(options.refreshFirst) })
  return () => { unsubscribe(); context.dispose(); tables.dispose() }
}
