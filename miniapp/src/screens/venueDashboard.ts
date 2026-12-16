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
  quick.hidden = !quick.childElementCount
  if (!monitor) {
    const overview = el('section', { className: 'venue-home-overview' })
    append(overview, el('h2', { text: 'Ожидают действия' }),
      el('p', { text: 'Очередь событий недоступна при текущих правах.' }))
    root.replaceChildren(venueState, quick, overview)
    if (canAccessRoute('hall')) {
      const hall = el('a', { className: 'button-secondary', text: 'Открыть зал' })
      hall.href = venueHomeHref('#/hall', venueId)
      root.append(hall)
    }
    return () => undefined
  }
  const overview = el('section', { className: 'venue-home-overview' })
  const status = el('p', { className: 'venue-home-status' })
  status.setAttribute('role', 'status')
  const refresh = el('button', { className: 'button-secondary venue-home-refresh' })
  refresh.setAttribute('aria-label', 'Обновить обзор')
  refresh.title = 'Обновить обзор'
  refresh.type = 'button'
  refresh.onclick = () => monitor.refresh()
  const top = el('div', { className: 'venue-home-overview-heading' })
  const queueHeading = el('h2', { text: 'Ожидают действия' })
  append(top, queueHeading, refresh)
  append(overview, top, status)
  const tables = buildVenueHomeTables({
    base: backendUrl, venueId, position, canSeat: access.permissions.includes('SEATING_OPERATE'),
    canViewHall: canAccessRoute('hall'), canViewBookings: canAccessRoute('bookings'),
    canViewMessages: canAccessRoute('messages'), canViewCalls: canAccessRoute('calls'), canViewOrders: canAccessRoute('orders')
  })
  overview.append(tables.queue)
  root.replaceChildren(venueState, quick, overview, tables.area, tables.upcoming)
  const update = (snapshot: DashboardSnapshot | null, stale: boolean) => {
    renderVenueState(snapshot)
    const count = snapshot ? tables.eventCount(snapshot) : 0
    overview.dataset.state = !snapshot || stale || !snapshot.attentionComplete ? 'uncertain' : count ? 'active' : 'empty'
    const empty = overview.dataset.state === 'empty'
    queueHeading.textContent = empty ? 'События' : overview.dataset.state === 'active' ? `Ожидают действия · ${count}` : 'Ожидают действия'
    const message = stale ? 'Обзор событий устарел. Обновите данные.'
      : !snapshot ? 'Загружаем обращения…'
        : !snapshot.attentionComplete ? 'Список событий неполный. Обновите обзор или откройте монитор.'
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
  return () => { unsubscribe(); tables.dispose() }
}
