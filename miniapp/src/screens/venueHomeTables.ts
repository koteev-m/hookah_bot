import { venueEventBriefs } from './venueEventBriefs'
import { guestCount } from '../shared/ui/guestCount'
import { hallRead, currentQrOrder, tableStateLabel, venueDate, type HallState, type HallTable, type TableBooking } from '../shared/api/seating'
import type { AttentionEvent, DashboardSnapshot } from '../shared/api/venueDashboardApi'
import { venueAttentionHref } from '../shared/venueEventMonitor'
import { currentTableOrder, eventTableHref, newPositions, tableSend } from '../shared/venueTableEvents'
import { bookingDisplayLabel, venueBookingStatusLabel } from '../shared/ui/bookingLabel'
import { append, el } from '../shared/ui/dom'
import { renderHallPlan } from '../shared/ui/hallPlan'

export type VenueHomePosition = {
  hall?: string
  plan?: boolean
  scroll?: number
  eventFilter?: string
  queueAnchor?: { id: string; top: number }
  queueExpanded?: boolean
  unassignedExpanded?: boolean
  expandedTableEvents?: Set<number>
  tableFilter?: 'occupied' | 'free' | 'all'
}

type Options = {
  isDebug: boolean
  current: () => boolean
  base: string
  venueId: number
  position: VenueHomePosition
  canSeat: boolean
  canViewHall: boolean
  canViewBookings: boolean
  canViewMessages: boolean
  canViewCalls: boolean
  canViewOrders: boolean
}

export function venueHomeHref(href: string, venueId: number): string {
  return `${href}${href.includes('?') ? '&' : '?'}homeVenue=${venueId}`
}

const eventLabels = {
  ORDER_CREATED: 'Новый заказ',
  BATCH_ADDED: 'Дозаказ',
  ORDER_SEND_UNKNOWN: 'Новые позиции · счёт не определён',
  STAFF_CALL_CREATED: 'Вызов персонала',
  BOOKING_PENDING: 'Заявка на бронь',
  BOOKING_MESSAGE: 'Сообщение по брони'
}

const activityTypes = {
  orders: { short: 'З', label: 'Отправки заказов' },
  calls: { short: 'В', label: 'Вызовы' },
  bills: { short: 'С', label: 'Запросы счёта' },
  bookings: { short: 'Б', label: 'Брони ждут решения' },
  messages: { short: 'П', label: 'Переписка по броням' }
}
const activityTypeByEvent = {
  ORDER_CREATED: 'orders', BATCH_ADDED: 'orders', ORDER_SEND_UNKNOWN: 'orders',
  STAFF_CALL_CREATED: 'calls', BOOKING_PENDING: 'bookings', BOOKING_MESSAGE: 'messages'
} satisfies Record<AttentionEvent['kind'], keyof typeof activityTypes>
const plural = new Intl.PluralRules('ru')

function eventAge(updated: number, created: number): string {
  const minutes = Math.floor((updated - created) / 60000)
  if (!Number.isFinite(minutes) || minutes < 0) return ''
  if (minutes < 1) return '< 1 мин'
  if (minutes < 60) return `${minutes} мин`
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)} дн.`
  return `${Math.floor(minutes / 60)} ч` + (minutes % 60 ? ` ${minutes % 60} мин` : '')
}

function actionCount(count: number): string {
  const form = plural.select(count)
  return `${count} ${form === 'one' ? 'действие' : form === 'few' ? 'действия' : 'действий'}`
}

function hallActions(count: number, partial: boolean, stale: boolean, short = false): string {
  if (!count && (partial || stale)) return stale ? 'данные устарели' : 'неполные данные'
  const amount = partial ? `${short ? count : actionCount(count)} в выборке` : actionCount(count)
  if (stale) return `${amount} ранее`
  if (short || partial) return amount
  return `${amount} ${plural.select(count) === 'one' ? 'ждёт' : 'ждут'}`
}

function activityMarks(events: AttentionEvent[]) {
  const counts = { orders: 0, calls: 0, bills: 0, bookings: 0, messages: 0 }
  for (const event of events) {
    counts[event.kind === 'STAFF_CALL_CREATED' && event.billRequest ? 'bills' : activityTypeByEvent[event.kind]]++
  }
  return (Object.keys(activityTypes) as Array<keyof typeof activityTypes>).flatMap(key =>
    counts[key] ? [{ ...activityTypes[key], count: counts[key] }] : [])
}

function stableList(root: HTMLElement) {
  const entries = new Map<string, { node: HTMLElement; signature: string }>()
  return (rows: Array<{ key: string; signature: string; build: () => HTMLElement }>) => {
    const current = new Set(rows.map(row => row.key))
    for (const [key, entry] of entries) {
      if (current.has(key)) continue
      entry.node.remove()
      entries.delete(key)
    }
    let next = root.firstElementChild
    for (const row of rows) {
      let entry = entries.get(row.key)
      if (entry?.signature !== row.signature) {
        const node = row.build()
        if (entry) {
          const focused = entry.node.contains(document.activeElement) ? document.activeElement : null
          const href = focused?.getAttribute('href')
          const wasNext = entry.node === next
          entry.node.replaceWith(node)
          if (wasNext) next = node
          if (focused?.tagName === 'SUMMARY') (node.querySelector('summary') ?? node).focus({ preventScroll: true })
          else if (focused === entry.node) node.focus({ preventScroll: true })
          else if (href) {
            const target = node.getAttribute('href') === href ? node
              : Array.from(node.querySelectorAll('a')).find(link => link.getAttribute('href') === href ||
                focused instanceof HTMLElement && (link.dataset.homeEvent && link.dataset.homeEvent === focused.dataset.homeEvent ||
                  link.dataset.workEvent && link.dataset.workEvent === focused.dataset.workEvent))
            const fallback = focused?.closest('.venue-home-table-activity') ? node.querySelector('summary') ?? node : null
            const nextFocus = target ?? fallback
            nextFocus?.focus({ preventScroll: true })
          }
        }
        entry = { node, signature: row.signature }
        entries.set(row.key, entry)
      }
      if (entry.node !== next) root.insertBefore(entry.node, next)
      next = entry.node.nextElementSibling
    }
  }
}

function activeBooking(booking: TableBooking): boolean {
  return ['PENDING', 'CONFIRMED', 'CHANGED'].includes(booking.status)
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function hallResponseValid(state: HallState, venueId: number): boolean {
  if (state?.venueId !== venueId || typeof state.timezone !== 'string' || typeof state.rules?.usePlan !== 'boolean' ||
    !Array.isArray(state.halls) || !Array.isArray(state.tables) || !Array.isArray(state.bookings)) return false
  try {
    new Intl.DateTimeFormat('ru-RU', { timeZone: state.timezone })
  } catch {
    return false
  }
  return state.halls.every(item => item && positiveId(item.id) && typeof item.name === 'string' &&
      typeof item.active === 'boolean' && (item.planId == null || typeof item.planId === 'string')) &&
    state.tables.every(item => item && positiveId(item.id) && positiveId(item.number) &&
      (item.hallId == null || positiveId(item.hallId)) && typeof item.state === 'string' &&
      (item.reason == null || typeof item.reason === 'string') &&
      (item.layout == null ||
        [item.layout.x, item.layout.y, item.layout.width, item.layout.height, item.layout.rotation].every(Number.isFinite))) &&
    state.bookings.every(item => item && positiveId(item.id) &&
      (item.tableId == null || positiveId(item.tableId)) && typeof item.status === 'string' &&
      typeof item.scheduledAt === 'string' && Number.isFinite(Date.parse(item.scheduledAt)))
}

export function buildVenueHomeTables(options: Options) {
  const { base, venueId, position, canViewHall, canViewBookings } = options
  const area = el('section', { className: 'venue-home-tables' })
  const status = el('p', { className: 'status' })
  status.setAttribute('role', 'status')
  const controls = el('div', { className: 'venue-home-hall-controls' })
  const title = el('div', { className: 'venue-home-overview-heading' })
  title.append(el('h2', { text: 'Столы' }))
  const tableModes = el('div', { className: 'venue-home-table-modes' })
  tableModes.setAttribute('role', 'group')
  tableModes.setAttribute('aria-label', 'Показать столы')
  const tableModeButtons = ([['occupied', 'Занятые'], ['free', 'Свободные'], ['all', 'Все столы']] as const).map(([mode, label]) => {
    const control = el('button', { className: 'button-secondary button-small', text: label })
    control.type = 'button'
    control.title = label
    control.setAttribute('aria-label', label)
    control.dataset.tableMode = mode
    control.replaceChildren(el('span', { text: mode === 'all' ? 'Все' : label }))
    control.onclick = () => { position.tableFilter = mode; display() }
    tableModes.append(control)
    return { mode, control }
  })
  const selector = document.createElement('select')
  selector.setAttribute('aria-label', 'Зал для обзора')
  selector.className = 'venue-input'
  const hallChoice = el('div', { className: 'venue-home-hall-choice' })
  const hallLabel = el('span')
  hallLabel.setAttribute('aria-hidden', 'true')
  append(hallChoice, hallLabel, selector)
  const scheme = el('button', { className: 'button-secondary', text: 'Схема' })
  scheme.type = 'button'
  const map = el('div', { className: 'card venue-home-plan' })
  const grid = el('div', { className: 'venue-home-table-grid' })
  const empty = el('div')
  const emptyText = el('p')
  const showAll = el('button', { className: 'button-secondary', text: 'Показать все столы' })
  showAll.type = 'button'
  showAll.onclick = () => {
    position.tableFilter = 'all'
    display()
    tableModeButtons.find(({ mode }) => mode === 'all')?.control.focus({ preventScroll: true })
  }
  append(empty, emptyText, showAll)
  const unassigned = el('section', { className: 'card venue-home-unassigned' })
  const unassignedList = el('div', { className: 'venue-home-events' })
  const moreUnassigned = el('button', { className: 'button-secondary' })
  moreUnassigned.type = 'button'
  unassignedList.id = 'venue-home-unassigned-bookings'
  moreUnassigned.setAttribute('aria-controls', unassignedList.id)
  moreUnassigned.onclick = () => {
    position.unassignedExpanded = !position.unassignedExpanded
    display()
  }
  append(unassigned, el('h3', { text: 'Брони без стола' }), unassignedList, moreUnassigned)
  const loose = el('section', { className: 'card venue-home-loose' })
  const looseList = el('div', { className: 'venue-home-events' })
  append(loose, el('h3', { text: 'События вне списка столов' }), looseList)
  append(controls, hallChoice, scheme, tableModes)
  if (canViewHall) append(area, title, status, controls, map, empty, grid, unassigned)
  area.append(loose)
  controls.hidden = map.hidden = empty.hidden = unassigned.hidden = loose.hidden = true

  const queue = el('section', { className: 'venue-home-queue' })
  const filters = el('div', { className: 'venue-work-filters' })
  const category = el('select')
  category.setAttribute('aria-label', 'Тип события')
  filters.append(category)
  const queueList = el('div', { className: 'venue-work-events' })
  const more = el('button', { className: 'button-secondary' }); more.type = 'button'
  const upcoming = el('section', { className: 'venue-home-upcoming' })
  const upcomingList = el('div')
  const upcomingHeading = el('div', { className: 'venue-home-overview-heading venue-home-upcoming-heading' })
  const allBookings = el('a', { className: 'venue-home-bookings-all', text: 'Все' })
  allBookings.href = venueHomeHref('#/bookings', venueId)
  allBookings.setAttribute('aria-label', 'Все брони')
  append(upcomingHeading, el('h2', { text: 'Ближайшие подтверждённые брони' }), allBookings)
  append(upcoming, upcomingHeading, upcomingList)
  append(queue, filters, queueList, more)
  const paintQueue = stableList(queueList)
  const briefs = venueEventBriefs(options, display)
  const paintUpcoming = stableList(upcomingList)
  const eventFilters = [
    ['all', 'Все события'], ['orders', 'Заказы'], ['calls', 'Вызовы'], ['bills', 'Запросы счёта'],
    ['bookings', 'Брони'], ['messages', 'Сообщения']
  ] as const
  const eventType = (event: AttentionEvent) => event.billRequest ? 'bills' : activityTypeByEvent[event.kind]
  const filterOptions = eventFilters.map(([key, label]) => {
    const option = new Option(label, key)
    category.add(option)
    return { key, label, option }
  })
  category.onchange = () => { position.eventFilter = category.value; position.queueExpanded = false; display() }
  more.onclick = () => { position.queueExpanded = !position.queueExpanded; display() }

  const expandedTableEvents = position.expandedTableEvents ??= new Set<number>()
  const paintCards = stableList(grid)
  const paintUnassigned = stableList(unassignedList)
  const paintLoose = stableList(looseList)
  const planTables: HallTable[] = []
  let hall: HallState | null = null
  let events: AttentionEvent[] = []
  let snapshot: DashboardSnapshot | null = null
  let snapshotStale = false
  let lastSnapshot: DashboardSnapshot | null = null
  let request: AbortController | null = null
  let disposed = false
  let hallStatus = ''
  let hallNeedsRefresh = false
  const currentQrTables = new Set<number>()
  const conflictingOrders = new Map<number, number>()
  let disposePlan: ReturnType<typeof renderHallPlan> | null = null
  let planKey = ''
  let selectorKey = ''
  let restore = position.scroll
  const queueAnchor = position.queueAnchor
  delete position.queueAnchor
  const findEvent = (id: string) => Array.from(queueList.querySelectorAll<HTMLAnchorElement>('a[data-work-event]'))
    .find(node => node.dataset.workEvent === id)
  let restoreFrame = 0
  let initialHallReady = false
  let byTable = new Map<number, AttentionEvent[]>()

  const bookingHref = (id: number) => venueHomeHref(`#/bookings?bookingId=${id}&bookingVenue=${venueId}`, venueId)
  const bookingReference = (booking: TableBooking) => positiveId(booking.displayNumber) ? `Бронь №${booking.displayNumber}` : `Бронь #${booking.id}`
  const bookingIdentity = (booking: TableBooking, date: string, time: string) =>
    bookingDisplayLabel({ bookingId: booking.id, displayNumber: booking.displayNumber, scheduledAtDisplay: `${date}, ${time}` })

  function eventHref(event: AttentionEvent) {
    if (canViewHall && tableSend(event) && !snapshotStale && !hallStatus && !hallNeedsRefresh) {
      const table = hall?.tables.find(item => item.id === event.tableId)
      if (hall && table && currentTableOrder(hall, table) === event.orderId) {
        return eventTableHref(event, venueId, events, table.seating?.visitId)
      }
      // A pending hall read can still point to the previous seating. Verify the order inside the workspace.
      if (request) return eventTableHref(event, venueId, events)
    }
    let href = venueAttentionHref(event)
    if (href && event.bookingId && (event.kind === 'BOOKING_PENDING' || event.kind === 'BOOKING_MESSAGE')) {
      const query = new URLSearchParams(href.split('?')[1])
      query.set('bookingId', String(event.bookingId))
      query.set('bookingVenue', String(venueId))
      href = `${href.split('?')[0]}?${query}`
    }
    return href
  }

  function eventTarget(event: AttentionEvent) {
    const href = eventHref(event)
    if (!href) return el('p')
    const link = el('a')
    link.href = venueHomeHref(href, venueId)
    return link
  }

  function eventLink(event: AttentionEvent, includeTable: boolean) {
    const link = eventTarget(event)
    const reference = event.batchId ? `отправка №${event.batchId}` : event.callId ? `№${event.callId}`
      : event.bookingId ? `бронь #${event.bookingId}` : ''
    link.textContent = [event.billRequest ? 'Запрос счёта' : eventLabels[event.kind], reference,
      includeTable && positiveId(event.tableNumber) ? `стол №${event.tableNumber}` : ''].filter(Boolean).join(' · ')
    if (link instanceof HTMLAnchorElement) link.dataset.homeEvent = event.id
    return link
  }

  function queueLink(event: AttentionEvent, context: string, time: HTMLTimeElement, age: string, brief?: string) {
    const link = eventTarget(event)
    const type = eventType(event)
    link.dataset.workEvent = event.id
    if (link instanceof HTMLAnchorElement) {
      link.addEventListener('click', e => {
        if (!e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          position.queueAnchor = { id: event.id, top: link.getBoundingClientRect().top }
        }
      })
    }
    link.dataset.eventType = type
    const icon = el('span', { className: 'venue-event-icon' })
    icon.setAttribute('aria-hidden', 'true')
    const copy = el('span', { className: 'venue-event-copy' })
    copy.append(el('strong', { text: event.billRequest ? 'Запрос счёта' : eventLabels[event.kind] }))
    if (context) copy.append(el('span', { text: context }))
    if (brief) copy.append(el('span', { className: 'venue-event-brief', text: brief }))
    const when = el('span', { className: 'venue-event-when' })
    if (age) when.append(el('span', { text: age }))
    when.append(time)
    const mark = el('span', { className: 'venue-event-mark' })
    mark.append(icon)
    append(link, mark, copy, when)
    return link
  }

  function allow(event: AttentionEvent) {
    if (event.kind === 'BOOKING_MESSAGE') return options.canViewMessages
    if (event.kind === 'BOOKING_PENDING') return canViewBookings
    if (event.kind === 'STAFF_CALL_CREATED') return options.canViewCalls
    return options.canViewOrders
  }

  function display() {
    const focus = document.activeElement
    const focused = focus instanceof HTMLAnchorElement && focus.dataset.workEvent && queueList.contains(focus)
      ? { id: focus.dataset.workEvent, top: focus.getBoundingClientRect().top } : null
    const state = hall
    const filter = position.eventFilter ?? 'all'
    const ordered = [...events].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
    const filtered = filter === 'all' ? ordered : ordered.filter(event => eventType(event) === filter)
    for (const { key, label, option } of filterOptions) {
      const text = key !== 'all' && snapshot?.attentionComplete && !snapshotStale
        ? `${label} ${ordered.filter(event => eventType(event) === key).length}` : label
      if (option.textContent !== text) option.textContent = text
    }
    category.value = filter
    const bookingById = new Map(canViewBookings ? state?.bookings.map(booking => [booking.id, booking]) : [])
    const now = Date.parse(snapshot?.refreshedAt ?? '') || Date.now()
    const timezone = state?.timezone ?? 'UTC'
    const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' })
    const today = dayKey.format(now)
    const localTime = new Intl.DateTimeFormat('ru', { timeZone: timezone, timeStyle: 'short' })
    const localDate = new Intl.DateTimeFormat('ru-RU', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    const expanded = position.queueExpanded === true
    const labelCounts = new Map<string, number>()
    const queueRows = filtered.map(event => {
      const booking = event.bookingId ? bookingById.get(event.bookingId) : undefined
      const scheduled = Date.parse(event.scheduledAt ?? booking?.scheduledAt ?? '')
      const parts: string[] = []
      if (event.kind === 'BOOKING_PENDING' && Number.isFinite(scheduled) && state) {
        parts.push(dayKey.format(scheduled) === today ? `Сегодня, ${localTime.format(scheduled)}`
          : venueDate(new Date(scheduled).toISOString(), timezone))
        const tableId = booking?.tableId ?? event.tableId
        const table = state.tables.find(item => item.id === tableId)
        if (table) parts.push('Стол №' + table.number)
        if (positiveId(booking?.partySize)) parts.push(guestCount(booking.partySize))
      } else if (positiveId(event.tableNumber)) parts.push(`Стол №${event.tableNumber}`)
      else if (booking?.displayNumber) parts.push(`Бронь №${booking.displayNumber}`)
      else if (event.orderId) parts.push(`Заказ №${event.orderId}`)
      const created = Date.parse(event.createdAt)
      const clock = localTime.format(created)
      const previousDay = dayKey.format(created) !== today
      if (previousDay) parts.push(`Поступило ${localDate.format(created)}`)
      const context = parts.join(' · ')
      const timeText = state ? clock : `${clock} UTC`
      const labelKey = JSON.stringify([event.kind, event.billRequest === true, context, timeText])
      labelCounts.set(labelKey, (labelCounts.get(labelKey) ?? 0) + 1)
      return { event, context, timeText, labelKey }
    })
    const queued = (expanded ? queueRows : queueRows.slice(0, 4)).map(({ event, context, timeText, labelKey }) => {
      const reference = (labelCounts.get(labelKey) ?? 0) < 2 ? ''
        : event.batchId ? `Отправка №${event.batchId}`
          : event.callId ? `№${event.callId}`
            : event.bookingId ? `Бронь #${event.bookingId}`
              : event.orderId ? `Заказ №${event.orderId}` : ''
      const detail = [context, reference].filter(Boolean).join(' · ')
      const brief = briefs.label(event)
      const age = snapshotStale ? '' : eventAge(Date.parse(snapshot?.refreshedAt ?? ''), Date.parse(event.createdAt))
      return {
        key: event.id, signature: JSON.stringify([event, detail, timeText, eventHref(event), age, brief]),
        build() {
          const row = el('div', { className: 'venue-work-event' })
          const time = el('time', { text: timeText })
          time.dateTime = event.createdAt
          row.append(queueLink(event, detail, time, age, brief))
          return row
        }
      }
    })
    const complete = Boolean(snapshot?.attentionComplete && !snapshotStale)
    queue.hidden = !ordered.length
    paintQueue(queued.length ? queued : [{
      key: 'empty', signature: String(complete),
      build: () => el('p', { text: complete ? 'В этой категории нет ожидающих действий.' : 'Нет подтверждённых событий в этой категории.' })
    }])
    more.hidden = filtered.length <= 4
    more.setAttribute('aria-expanded', String(expanded))
    more.textContent = expanded ? 'Свернуть очередь' : 'Показать всю очередь'
    const partial = !snapshot?.attentionComplete
    const stale = snapshotStale || Boolean(hallStatus)
    const sampled = partial || stale
    const availabilityStale = stale || hallNeedsRefresh
    const message = !state && request ? 'Загружаем состояние залов и столов…'
      : hallStatus || (state ? '' : snapshotStale ? 'Данные залов и столов недоступны. Обновите события.'
        : 'Залы и столы появятся после обновления событий.')
    if (status.textContent !== message) status.textContent = message
    status.hidden = !message
    controls.hidden = !state
    if (!state) empty.hidden = true
    let displayed: HallTable[] = []
    let hasPlan = false
    const unassignedBookings: TableBooking[] = []
    byTable = new Map()
    currentQrTables.clear()
    conflictingOrders.clear()
    const looseEvents: AttentionEvent[] = []
    const known = new Set(state?.tables.map(table => table.id))
    const hallBookings = new Map<number, TableBooking>()
    if (state && canViewBookings) {
      for (const booking of state.bookings) {
        if (!activeBooking(booking)) continue
        hallBookings.set(booking.id, booking)
        if (booking.tableId == null) unassignedBookings.push(booking)
      }
    }
    const unassignedIds = new Set(unassignedBookings.map(booking => booking.id))
    for (const event of ordered) {
      const booking = event.kind === 'BOOKING_PENDING' && event.bookingId != null ? hallBookings.get(event.bookingId) : undefined
      if (booking && unassignedIds.has(booking.id)) continue
      const tableId = booking ? booking.tableId : event.tableId
      if (tableId != null && known.has(tableId)) {
        const group = byTable.get(tableId) ?? []
        group.push(event)
        byTable.set(tableId, group)
      } else {
        looseEvents.push(event)
      }
    }
    // Events identify work at a table, but only a seating record confirms arrival.
    const needsAttention = new Set(state?.tables.filter(table =>
      table.state === 'RECONCILE' || byTable.get(table.id)?.some(event =>
        activityTypeByEvent[event.kind] === 'orders' || activityTypeByEvent[event.kind] === 'calls')
    ).map(table => table.id))
    if (state) {
      const named = state.halls.filter(item => item.active || state.tables.some(table => table.hallId === item.id))
      const namedIds = new Set(named.map(item => item.id))
      const choices = named.map(item => [String(item.id), item.name])
      const withoutHall = (table: HallTable) => table.hallId == null || !namedIds.has(table.hallId)
      if (!choices.length || state.tables.some(withoutHall)) choices.push(['none', 'Без зала'])
      const activityByHall = new Map<string, number>()
      for (const table of state.tables) {
        const key = withoutHall(table) ? 'none' : String(table.hallId)
        activityByHall.set(key, (activityByHall.get(key) ?? 0) + (byTable.get(table.id)?.length ?? 0))
      }
      const signature = JSON.stringify(choices.map(([key]) => key))
      if (selectorKey !== signature) {
        selectorKey = signature
        selector.replaceChildren(...choices.map(([key, name]) => new Option(name, key)))
      }
      for (const [index, [key, name]] of choices.entries()) {
        const count = activityByHall.get(key) ?? 0
        const label = `${name} · ${hallActions(count, partial, stale)}`
        if (selector.options[index].textContent !== label) selector.options[index].textContent = label
      }
      const occupiedHall = state.tables.find(table => table.seating != null)
        ?? state.tables.find(table => needsAttention.has(table.id))
      if (!choices.some(([key]) => key === position.hall)) {
        position.hall = occupiedHall ? (withoutHall(occupiedHall) ? 'none' : String(occupiedHall.hallId))
          : (choices.find(([key]) => activityByHall.get(key)) ?? choices[0])?.[0]
      }
      selector.value = position.hall ?? ''
      const selectedName = choices.find(([key]) => key === position.hall)?.[1] ?? ''
      const selectedCount = activityByHall.get(position.hall ?? '') ?? 0
      const compactLabel = selectedCount || sampled ? `${selectedName} · ${hallActions(selectedCount, partial, stale, true)}` : selectedName
      if (compactLabel !== hallLabel.textContent) hallLabel.textContent = compactLabel
      const selected = named.find(item => String(item.id) === position.hall)
      if (!position.tableFilter) position.tableFilter = occupiedHall?.seating ? 'occupied' : 'all'
      for (const { mode, control } of tableModeButtons) control.setAttribute('aria-pressed', String(mode === position.tableFilter))
      const hallTables = state.tables.filter(table => selected ? table.hallId === selected.id : withoutHall(table))
        .map(table => table.state === 'FREE' && (availabilityStale || !table.active || table.seating !== null || needsAttention.has(table.id))
          ? { ...table, state: 'RECONCILE' } : table)
      if (options.canViewOrders) {
        for (const table of hallTables) {
          const qr = currentQrOrder(state, table)
          if (!qr) continue
          const other = byTable.get(table.id)?.find(event => positiveId(event.orderId) && event.orderId !== qr)
          if (other?.orderId) conflictingOrders.set(table.id, other.orderId)
          else if (!availabilityStale && !partial) currentQrTables.add(table.id)
        }
      }
      switch (position.tableFilter) {
        case 'occupied':
          displayed = hallTables.filter(table => table.seating != null || needsAttention.has(table.id))
          emptyText.textContent = 'В этом зале нет занятых столов.'
          break
        case 'free':
          displayed = availabilityStale ? [] : hallTables.filter(table => table.active === true && table.state === 'FREE' && table.seating === null)
          emptyText.textContent = availabilityStale ? 'Свободные столы не подтверждены. Обновите события.' : 'В этом зале нет свободных столов.'
          break
        case 'all':
          displayed = hallTables
          emptyText.textContent = 'В этом зале пока нет столов.'
          break
      }
      showAll.textContent = position.tableFilter === 'free' ? 'Показать все' : 'Показать все столы'
      showAll.hidden = position.tableFilter === 'all'
      const planned = state.rules.usePlan && selected?.active && selected.planId ? selected : null
      hasPlan = planned != null && Boolean(position.plan)
      scheme.hidden = !planned
      scheme.setAttribute('aria-pressed', String(Boolean(planned && position.plan)))
      scheme.title = hasPlan ? 'Скрыть схему' : 'Схема'
      scheme.setAttribute('aria-label', scheme.title)
      const nextPlanKey = planned && position.plan ? `${planned.id}:${planned.planId}` : ''
      map.hidden = !nextPlanKey
      planTables.splice(0, planTables.length, ...displayed)
      if (nextPlanKey !== planKey) {
        planKey = nextPlanKey
        disposePlan?.()
        disposePlan = null
        map.replaceChildren()
        if (nextPlanKey && planned) {
          const legend = el('p', { className: 'venue-home-plan-legend', text: Object.values(activityTypes)
            .map(type => `${type.short} — ${type.label.toLowerCase()}`).join(' · ') })
          map.append(legend)
          disposePlan = renderHallPlan(map, {
            base, venue: venueId, hall: planned, tables: planTables,
            statusLabel: table => currentQrTables.has(table.id) ? 'Заказ по QR' : tableStateLabel(table.state),
            activity(table) {
              return { marks: activityMarks(byTable.get(table.id) ?? []), sampled: snapshotStale || !snapshot?.attentionComplete || Boolean(hallStatus) }
            },
            onSelect(table) {
              const card = grid.querySelector<HTMLElement>(`[data-home-table="${table.id}"]`)
              card?.focus({ preventScroll: true })
              card?.scrollIntoView({ block: 'nearest' })
            }
          })
        }
      }
      disposePlan?.refresh()
      empty.hidden = displayed.length > 0
    } else {
      disposePlan?.()
      disposePlan = null
      planKey = ''
      map.replaceChildren()
      map.hidden = true
    }

    const nearest = new Map<number, TableBooking>()
    if (state && canViewBookings) {
      for (const booking of hallBookings.values()) {
        const start = Date.parse(booking.scheduledAt)
        if (booking.tableId == null || start < now) continue
        const other = nearest.get(booking.tableId)
        if (!other || start < Date.parse(other.scheduledAt)) nearest.set(booking.tableId, booking)
      }
    }

    const visits = new Map(options.canViewOrders && !availabilityStale && Array.isArray(state?.visits)
      ? state.visits.map(visit => [visit.id, visit]) : [])
    paintCards(displayed.map(table => {
      const rows = byTable.get(table.id) ?? []
      const visit = table.seating && visits.get(table.seating.visitId)
      const orderStatus = visit && visit.seating?.id === table.seating?.id
        ? visit.activeOrderId ? 'Заказ открыт' : visit.latestClosedOrderId ? 'Заказ закрыт' : 'Пока без заказа'
        : ''
      const booking = nearest.get(table.id)
      const qr = currentQrTables.has(table.id)
      const conflicting = conflictingOrders.get(table.id)
      const currentOrder = !availabilityStale && state && !conflicting ? currentTableOrder(state, table) : null
      const positions = newPositions(rows, table.id, currentOrder, partial)
      return {
        key: String(table.id),
        signature: JSON.stringify([table.number, table.state, qr, conflicting, needsAttention.has(table.id), orderStatus, positions, visit?.activeOrderId, table.seating, table.capacity, table.reason, hasPlan && !table.layout, partial, stale, timezone, today, rows, rows.map(eventHref), booking?.id, booking?.status, booking?.scheduledAt, booking?.displayNumber]),
        build() {
          const card = el('article', { className: 'card venue-home-table' })
          card.dataset.homeTable = String(table.id)
          card.tabIndex = -1
          const tableName = `Стол №${table.number}`
          const targetVisit = positiveId(table.seating?.visitId) ? `&workVisitId=${table.seating.visitId}` : ''
          const check = conflicting ? `&checkOrder=${conflicting}` : ''
          const tableRoute = `#/hall?work=table&tableId=${table.id}&tableVenue=${venueId}${targetVisit}${check}`
          const canSeat = options.canSeat && table.active && table.state === 'FREE'
          const action = el('a', { className: 'button-secondary venue-home-table-action', text: canSeat ? 'Посадить' : 'Открыть стол' })
          action.href = venueHomeHref(canSeat ? tableRoute.replace('work=table', 'work=seat') : tableRoute, venueId)
          action.setAttribute('aria-label', `${action.textContent} · ${tableName}`)
          const heading = el('h3')
          const open = el('a', { text: `№${table.number}` })
          open.setAttribute('aria-label', tableName)
          card.dataset.tableState = table.state
          open.href = venueHomeHref(tableRoute, venueId)
          heading.append(open)
          const title = el('div', { className: 'venue-home-table-title' })
          append(title, heading, el('p', { className: 'venue-home-table-state', text: qr ? 'Заказ по QR' : tableStateLabel(table.state) }))
          card.append(title)
          if (table.seating) {
            const start = new Date(table.seating.startedAt)
            const seatedAt = Number.isFinite(start.getTime()) && dayKey.format(start) === today
              ? localTime.format(start) : venueDate(table.seating.startedAt, timezone)
            card.append(el('p', { text: `${guestCount(table.seating.partySize)} · с ${seatedAt}` }))
            if (orderStatus) card.append(el('p', { className: 'venue-home-table-order', text: orderStatus }))
          } else if (needsAttention.has(table.id)) {
            card.append(el('p', { className: 'venue-order-sub', text: qr ? 'Посадка не отмечена' : 'Посадка не подтверждена' }))
          } else if (table.capacity != null) card.append(el('p', { text: `Мест: ${table.capacity}` }))
          card.append(action)
          if (table.reason && !qr) card.append(el('p', { className: 'venue-order-sub', text: table.reason }))
          if (hasPlan && !table.layout) card.append(el('p', { className: 'venue-order-sub', text: 'Стол не размещён на схеме' }))
          if (rows.length) {
            const details = el('details', { className: 'venue-home-table-activity' })
            details.open = expandedTableEvents.has(table.id)
            details.ontoggle = () => {
              if (!details.isConnected) return
              if (details.open) expandedTableEvents.add(table.id)
              else expandedTableEvents.delete(table.id)
            }
            const count = hallActions(rows.length, partial, stale, true)
            const otherTasks = rows.some(event => !tableSend(event) || event.orderId !== currentOrder)
            const label = !positions ? count : otherTasks ? `${positions} · всего ${count}` : positions
            const summary = el('summary', { text: label })
            summary.setAttribute('aria-label', `${label} · ${tableName}`)
            const links = el('div', { className: 'venue-home-events' })
            for (const event of rows) links.append(eventLink(event, false))
            append(details, summary, links)
            card.append(details)
          }
          if (booking) {
            const start = Date.parse(booking.scheduledAt)
            const time = localTime.format(start), date = localDate.format(start)
            const label = venueBookingStatusLabel(booking.status)
            const link = el('a', { className: 'venue-home-table-booking' })
            link.href = bookingHref(booking.id)
            link.dataset.eventType = 'bookings'
            link.setAttribute('aria-label', `${bookingIdentity(booking, date, time)} · ${label}`)
            link.setAttribute('aria-description', booking.status === 'PENDING' ? 'Заявка ожидает решения' : 'Ближайшая бронь стола')
            const icon = el('span', { className: 'venue-event-icon' }); icon.setAttribute('aria-hidden', 'true')
            const clock = el('time', { text: time }); clock.dateTime = booking.scheduledAt
            const top = append(el('span', { className: 'venue-home-booking-top' }), icon, clock,
              el('span', { text: booking.status === 'PENDING' ? 'Заявка' : bookingReference(booking) }))
            append(link, top, el('span', { className: 'venue-home-booking-meta', text: date }),
              el('span', { className: 'venue-home-booking-meta', text: label[0].toUpperCase() + label.slice(1) }))
            card.append(link)
          }
          return card
        }
      }
    }))

    const compactBooking = (booking: TableBooking, metadata: string, className = '') => {
      const start = Date.parse(booking.scheduledAt)
      const time = localTime.format(start), date = localDate.format(start)
      const guest = booking.guestName?.trim() || 'Гость'
      const name = positiveId(booking.partySize) ? `${guest} · ${guestCount(booking.partySize)}` : guest
      const label = venueBookingStatusLabel(booking.status)
      const reference = bookingReference(booking)
      return {
        key: String(booking.id),
        signature: JSON.stringify([time, date, name, metadata, reference, label]),
        build() {
          const link = el('a', { className: `venue-home-upcoming-row ${className}`.trim() })
          link.href = bookingHref(booking.id)
          link.setAttribute('aria-label', `${bookingIdentity(booking, date, time)} · ${name} · ${metadata}${className ? '' : ` · ${label}`}`)
          const clock = el('time', { text: time })
          clock.dateTime = booking.scheduledAt
          const details = append(el('span', { className: 'venue-home-upcoming-copy' }), el('strong', { text: name }),
            el('span', { className: 'venue-home-booking-meta', text: className ? `${reference} · ${metadata}` : `${metadata} · ${reference}` }))
          return append(link, clock, details)
        }
      }
    }

    unassigned.hidden = !unassignedBookings.length
    unassignedBookings.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.id - b.id)
    const unassignedExpanded = position.unassignedExpanded === true
    moreUnassigned.hidden = unassignedBookings.length <= 3
    moreUnassigned.setAttribute('aria-expanded', String(unassignedExpanded))
    moreUnassigned.textContent = unassignedExpanded ? 'Свернуть список' : 'Показать все брони без стола'
    paintUnassigned((unassignedExpanded ? unassignedBookings : unassignedBookings.slice(0, 3)).map(booking => {
      const label = venueBookingStatusLabel(booking.status)
      const date = localDate.format(Date.parse(booking.scheduledAt))
      return compactBooking(booking, `${date} · ${label[0].toUpperCase() + label.slice(1)}`, 'venue-home-unassigned-row')
    }))
    loose.hidden = !looseEvents.length
    paintLoose(looseEvents.map(event => ({ key: event.id, signature: JSON.stringify(event), build: () => eventLink(event, true) })))

    const confirmed = state && canViewBookings
      ? state.bookings.filter(booking => booking.status === 'CONFIRMED' && Date.parse(booking.scheduledAt) >= now)
        .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)).slice(0, 5) : []
    upcoming.hidden = !confirmed.length
    const upcomingRows: Parameters<typeof paintUpcoming>[0] = []
    let previousDay = ''
    for (const booking of confirmed) {
      const start = Date.parse(booking.scheduledAt)
      const day = dayKey.format(start), date = localDate.format(start)
      if (day !== previousDay) {
        previousDay = day
        const heading = day === today ? `Сегодня, ${date}` : date
        upcomingRows.push({ key: `day-${day}`, signature: heading,
          build: () => el('h3', { className: 'venue-home-booking-day', text: heading }) })
      }
      const table = state?.tables.find(item => item.id === booking.tableId)
      const assignment = booking.tableId === null ? 'Без стола'
        : positiveId(table?.number) ? `Стол №${table.number}` : 'Стол не уточнён'
      upcomingRows.push(compactBooking(booking, assignment))
    }
    paintUpcoming(upcomingRows)

    if (restore != null && snapshot && (!canViewHall || initialHallReady)) {
      const top = restore
      restore = undefined
      restoreFrame = requestAnimationFrame(() => {
        if (disposed) return
        const link = queueAnchor && findEvent(queueAnchor.id)
        if (queueAnchor && link) {
          link.focus({ preventScroll: true })
          window.scrollBy(0, link.getBoundingClientRect().top - queueAnchor.top)
        } else window.scrollTo(0, top)
      })
    } else if (focused && focused.top >= 0 && focused.top < innerHeight && window.scrollY > 0) {
      // A delayed summary or a new event above the selected row can change the row offsets.
      const same = findEvent(focused.id)
      if (same && document.activeElement === same) window.scrollBy(0, same.getBoundingClientRect().top - focused.top)
    }
  }

  const onInteraction = () => {
    restore = undefined
    window.cancelAnimationFrame(restoreFrame)
  }
  window.addEventListener('pointerdown', onInteraction, { passive: true })
  window.addEventListener('keydown', onInteraction)
  window.addEventListener('wheel', onInteraction, { passive: true })
  selector.onchange = () => { position.hall = selector.value; display() }
  scheme.onclick = () => { position.plan = !position.plan; display() }

  return {
    area, queue, upcoming,
    resetBriefs: briefs.clear,
    eventCount(next: DashboardSnapshot) { return next.attention.filter(allow).length },
    update(next: DashboardSnapshot | null, stale: boolean) {
      snapshot = next
      snapshotStale = stale
      if (stale) hallNeedsRefresh = true
      events = next?.attention.filter(allow) ?? []
      briefs.update(stale ? null : next, events)
      if (!next) {
        request?.abort()
        request = null
        hall = null
        hallStatus = ''
        hallNeedsRefresh = false
        lastSnapshot = null
        initialHallReady = false
      }
      if (!canViewHall || !next || stale || next === lastSnapshot) {
        display()
        return
      }
      lastSnapshot = next
      request?.abort()
      const controller = new AbortController()
      request = controller
      display()
      const timer = window.setTimeout(() => controller.abort(), 8000)
      void hallRead(base, venueId, controller.signal).then(result => {
        if (disposed || request !== controller) return
        request = null
        initialHallReady = true
        if (result.ok && hallResponseValid(result.data, venueId)) {
          hall = result.data
          hallStatus = ''
          if (!snapshotStale) hallNeedsRefresh = false
        } else if ((result.ok && result.data?.venueId !== venueId) || (!result.ok && [401, 403].includes(result.error.status))) {
          hall = null
          hallStatus = 'Данные залов и столов недоступны для этого заведения.'
        } else {
          hallStatus = hall ? 'Данные столов устарели. Обновите события.' : 'Не удалось загрузить столы. Обновите события.'
        }
        display()
      }).finally(() => window.clearTimeout(timer))
    },
    dispose() {
      if (area.isConnected) position.scroll = restore ?? window.scrollY
      disposed = true
      briefs.clear()
      request?.abort()
      window.cancelAnimationFrame(restoreFrame)
      window.removeEventListener('pointerdown', onInteraction)
      window.removeEventListener('keydown', onInteraction)
      window.removeEventListener('wheel', onInteraction)
      disposePlan?.()
    }
  }
}
