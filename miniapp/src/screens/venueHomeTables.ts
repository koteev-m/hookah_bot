import { hallRead, tableStateLabel, venueDate, type HallState, type HallTable, type TableBooking } from '../shared/api/seating'
import type { AttentionEvent, DashboardSnapshot } from '../shared/api/venueDashboardApi'
import { venueAttentionHref } from '../shared/venueEventMonitor'
import { bookingDisplayLabel, venueBookingStatusLabel } from '../shared/ui/bookingLabel'
import { append, el } from '../shared/ui/dom'
import { renderHallPlan } from '../shared/ui/hallPlan'

export type VenueHomePosition = {
  hall?: string
  plan?: boolean
  scroll?: number
  eventFilter?: string
  tableFilter?: 'occupied' | 'all'
}

type Options = {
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
  BOOKING_PENDING: 'Бронь ожидает решения',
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

function hallActions(count: number, sampled: boolean): string {
  const form = plural.select(count)
  const noun = form === 'one' ? 'действие' : form === 'few' ? 'действия' : 'действий'
  if (sampled) return `${count} ${noun} в выборке`
  return `${count} ${noun} ${form === 'one' ? 'ждёт' : 'ждут'}`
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
          if (focused === entry.node) node.focus({ preventScroll: true })
          else if (href) {
            const target = node.getAttribute('href') === href ? node
              : Array.from(node.querySelectorAll('a')).find(link => link.getAttribute('href') === href)
            target?.focus({ preventScroll: true })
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
  const hallLink = el('a', { className: 'button-secondary', text: 'Открыть зал' })
  hallLink.href = venueHomeHref('#/hall', venueId)
  append(title, el('h2', { text: 'Столы' }), hallLink)
  const tableModes = el('div', { className: 'venue-home-table-modes' })
  tableModes.setAttribute('role', 'group')
  tableModes.setAttribute('aria-label', 'Показать столы')
  const tableModeButtons = ([['occupied', 'Занятые'], ['all', 'Все столы']] as const).map(([mode, label]) => {
    const control = el('button', { className: 'button-secondary button-small', text: label })
    control.type = 'button'
    control.onclick = () => { position.tableFilter = mode; display() }
    tableModes.append(control)
    return { mode, control }
  })
  const selector = document.createElement('select')
  selector.setAttribute('aria-label', 'Зал для обзора')
  selector.className = 'venue-input'
  const scheme = el('button', { className: 'button-secondary', text: 'Схема' })
  scheme.type = 'button'
  const map = el('div', { className: 'card venue-home-plan' })
  const grid = el('div', { className: 'venue-home-table-grid' })
  const empty = el('div')
  const emptyText = el('p')
  const showAll = el('button', { className: 'button-secondary', text: 'Показать все столы' })
  showAll.type = 'button'
  showAll.onclick = () => { position.tableFilter = 'all'; display() }
  append(empty, emptyText, showAll)
  const unassigned = el('section', { className: 'card venue-home-unassigned' })
  const unassignedList = el('div', { className: 'venue-home-events' })
  append(unassigned, el('h3', { text: 'Брони без стола' }), unassignedList)
  const loose = el('section', { className: 'card venue-home-loose' })
  const looseList = el('div', { className: 'venue-home-events' })
  append(loose, el('h3', { text: 'События вне списка столов' }), looseList)
  append(controls, selector, scheme, tableModes)
  if (canViewHall) append(area, title, status, controls, map, empty, grid, unassigned)
  area.append(loose)
  controls.hidden = map.hidden = empty.hidden = unassigned.hidden = loose.hidden = true

  const queue = el('section', { className: 'venue-home-queue' })
  const filters = el('div', { className: 'venue-work-filters' })
  filters.setAttribute('aria-label', 'Тип события')
  const queueList = el('div', { className: 'venue-work-events' })
  const more = el('button', { className: 'button-secondary' }); more.type = 'button'
  const upcoming = el('section', { className: 'venue-home-upcoming' })
  const upcomingList = el('div')
  append(upcoming, el('h2', { text: 'Ближайшие подтверждённые брони' }), upcomingList)
  append(queue, filters, queueList, more)
  const paintQueue = stableList(queueList)
  const paintUpcoming = stableList(upcomingList)
  let expanded = false
  const eventFilters = [
    ['all', 'Все'], ['orders', 'Заказы'], ['calls', 'Вызовы'], ['bills', 'Запросы счёта'],
    ['bookings', 'Брони'], ['messages', 'Сообщения']
  ] as const
  const eventType = (event: AttentionEvent) => event.billRequest ? 'bills' : activityTypeByEvent[event.kind]
  const filterButtons = eventFilters.map(([key, label]) => {
    const control = el('button', { className: 'button-secondary button-small', text: label })
    control.type = 'button'
    control.onclick = () => { position.eventFilter = key; expanded = false; display() }
    filters.append(control)
    return { key, label, control }
  })
  more.onclick = () => { expanded = !expanded; display() }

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
  let disposePlan: ReturnType<typeof renderHallPlan> | null = null
  let planKey = ''
  let selectorKey = ''
  let restore = position.scroll
  let restoreFrame = 0
  let initialHallReady = false
  let byTable = new Map<number, AttentionEvent[]>()

  function bookingLink(booking: TableBooking, title: string | null, timezone: string) {
    const date = venueDate(booking.scheduledAt, timezone)
    const label = bookingDisplayLabel({ bookingId: booking.id, displayNumber: booking.displayNumber, scheduledAtDisplay: date })
    const link = el('a', { text: [title, label, venueBookingStatusLabel(booking.status)].filter(Boolean).join(' · ') })
    link.href = venueHomeHref(`#/bookings?bookingId=${booking.id}&bookingVenue=${venueId}`, venueId)
    return link
  }

  function eventLink(event: AttentionEvent, includeTable: boolean) {
    const text = event.billRequest ? 'Запрос счёта' : eventLabels[event.kind]
    const reference = event.batchId ? `отправка №${event.batchId}` : event.callId ? `№${event.callId}`
      : event.bookingId ? `бронь #${event.bookingId}` : ''
    const label = [text, reference, includeTable && event.tableNumber != null && event.tableNumber > 0 ? `стол №${event.tableNumber}` : '']
      .filter(Boolean).join(' · ')
    let href = venueAttentionHref(event)
    if (href && event.bookingId && (event.kind === 'BOOKING_PENDING' || event.kind === 'BOOKING_MESSAGE')) {
      const query = new URLSearchParams(href.split('?')[1])
      query.set('bookingId', String(event.bookingId))
      query.set('bookingVenue', String(venueId))
      href = `${href.split('?')[0]}?${query}`
    }
    if (!href) return el('p', { text: label })
    const link = el('a', { text: label })
    link.href = venueHomeHref(href, venueId)
    link.dataset.homeEvent = event.id
    return link
  }

  function allow(event: AttentionEvent) {
    if (event.kind === 'BOOKING_MESSAGE') return options.canViewMessages
    if (event.kind === 'BOOKING_PENDING') return canViewBookings
    if (event.kind === 'STAFF_CALL_CREATED') return options.canViewCalls
    return options.canViewOrders
  }

  function display() {
    const state = hall
    const filter = position.eventFilter ?? 'all'
    const ordered = [...events].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
    const filtered = filter === 'all' ? ordered : ordered.filter(event => eventType(event) === filter)
    for (const { key, label, control } of filterButtons) {
      const picked = key === filter
      const count = key === 'all' ? ordered.length : ordered.filter(event => eventType(event) === key).length
      const text = snapshot?.attentionComplete && !snapshotStale ? `${label} ${count}` : label
      if (control.textContent !== text) control.textContent = text
      control.setAttribute('aria-pressed', String(picked))
    }
    const queued = (expanded ? filtered : filtered.slice(0, 4)).map(event => ({
      key: event.id, signature: JSON.stringify([event, state?.timezone]),
      build() {
        const row = el('div', { className: 'venue-work-event' })
        const time = el('time', { text: new Intl.DateTimeFormat('ru', {
          hour: '2-digit', minute: '2-digit', timeZone: state?.timezone || 'Europe/Moscow'
        }).format(Date.parse(event.createdAt)) })
        time.dateTime = event.createdAt
        const link = eventLink(event, true)
        delete link.dataset.homeEvent
        link.dataset.workEvent = event.id
        append(row, link, time)
        return row
      }
    }))
    const complete = Boolean(snapshot?.attentionComplete && !snapshotStale)
    queue.hidden = !ordered.length
    paintQueue(queued.length ? queued : [{
      key: 'empty', signature: String(complete),
      build: () => el('p', { text: complete ? 'В этой категории нет ожидающих действий.' : 'Нет подтверждённых событий в этой категории.' })
    }])
    more.hidden = filtered.length <= 4
    more.setAttribute('aria-expanded', String(expanded))
    more.textContent = expanded ? 'Свернуть очередь' : 'Показать всю очередь'
    const sampled = snapshotStale || !snapshot?.attentionComplete || Boolean(hallStatus)
    const message = !state && request ? 'Загружаем состояние залов и столов…'
      : hallStatus || (state ? '' : snapshotStale ? 'Данные залов и столов недоступны. Обновите обзор.'
        : 'Залы и столы появятся после обновления обзора.')
    if (status.textContent !== message) status.textContent = message
    status.hidden = !message
    controls.hidden = !state
    if (!state) empty.hidden = true
    let displayed: HallTable[] = []
    let hasPlan = false
    let unassignedBookings: TableBooking[] = []
    byTable = new Map()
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
    for (const event of events) {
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
        const label = `${name} · ${hallActions(count, sampled)}`
        if (selector.options[index].textContent !== label) selector.options[index].textContent = label
      }
      const occupiedHall = state.tables.find(table => table.seating != null)
      if (!choices.some(([key]) => key === position.hall)) {
        position.hall = occupiedHall ? (withoutHall(occupiedHall) ? 'none' : String(occupiedHall.hallId))
          : (choices.find(([key]) => activityByHall.get(key)) ?? choices[0])?.[0]
      }
      selector.value = position.hall ?? ''
      const selected = named.find(item => String(item.id) === position.hall)
      if (!position.tableFilter) position.tableFilter = occupiedHall ? 'occupied' : 'all'
      for (const { mode, control } of tableModeButtons) control.setAttribute('aria-pressed', String(mode === position.tableFilter))
      const hallTables = state.tables.filter(table => selected ? table.hallId === selected.id : withoutHall(table))
      displayed = position.tableFilter === 'occupied' ? hallTables.filter(table => table.seating != null) : hallTables
      emptyText.textContent = position.tableFilter === 'occupied' ? 'В этом зале нет занятых столов.' : 'В этом зале пока нет столов.'
      showAll.hidden = position.tableFilter !== 'occupied'
      const planned = state.rules.usePlan && selected?.active && selected.planId ? selected : null
      hasPlan = planned != null && Boolean(position.plan)
      scheme.hidden = !planned
      scheme.setAttribute('aria-pressed', String(Boolean(planned && position.plan)))
      scheme.textContent = hasPlan ? 'Скрыть схему' : 'Схема'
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
    const now = Date.parse(snapshot?.refreshedAt ?? '') || Date.now()
    if (state && canViewBookings) {
      for (const booking of hallBookings.values()) {
        const start = Date.parse(booking.scheduledAt)
        if (booking.tableId == null || start < now) continue
        const other = nearest.get(booking.tableId)
        if (!other || start < Date.parse(other.scheduledAt)) nearest.set(booking.tableId, booking)
      }
    }

    const timezone = state?.timezone ?? 'UTC'
    const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' })
    const today = dayKey.format(new Date(now))
    const localTime = new Intl.DateTimeFormat('ru', { timeZone: timezone, timeStyle: 'short' })
    paintCards(displayed.map(table => {
      const rows = byTable.get(table.id) ?? []
      const booking = nearest.get(table.id)
      return {
        key: String(table.id),
        signature: JSON.stringify([table.number, table.state, table.seating, table.capacity, table.reason, hasPlan && !table.layout, timezone, today, rows, booking?.id, booking?.status, booking?.scheduledAt, booking?.displayNumber]),
        build() {
          const card = el('article', { className: 'card venue-home-table' })
          card.dataset.homeTable = String(table.id)
          card.tabIndex = -1
          const tableName = `Стол №${table.number}`
          const tableRoute = `#/hall?work=table&tableId=${table.id}&tableVenue=${venueId}`
          const canSeat = options.canSeat && table.active && table.state === 'FREE'
          const action = el('a', { className: 'button-secondary venue-home-table-action', text: canSeat ? 'Посадить' : 'Открыть стол' })
          action.href = venueHomeHref(canSeat ? tableRoute.replace('work=table', 'work=seat') : tableRoute, venueId)
          action.setAttribute('aria-label', `${action.textContent} · ${tableName}`)
          const heading = el('h3')
          const open = el('a', { text: tableName })
          open.href = venueHomeHref(tableRoute, venueId)
          heading.append(open)
          append(card, heading, el('p', { className: 'venue-home-table-state', text: tableStateLabel(table.state) }))
          if (table.seating) {
            const start = new Date(table.seating.startedAt)
            const seatedAt = Number.isFinite(start.getTime()) && dayKey.format(start) === today
              ? localTime.format(start) : venueDate(table.seating.startedAt, timezone)
            card.append(el('p', { text: `Гостей: ${table.seating.partySize} · ${seatedAt}` }))
          } else if (table.capacity != null) card.append(el('p', { text: `Мест: ${table.capacity}` }))
          card.append(action)
          if (table.reason) card.append(el('p', { className: 'venue-order-sub', text: table.reason }))
          if (hasPlan && !table.layout) card.append(el('p', { className: 'venue-order-sub', text: 'Стол не размещён на схеме' }))
          const links = el('div', { className: 'venue-home-events' })
          for (const event of rows) {
            if (booking && event.kind === 'BOOKING_PENDING' && event.bookingId === booking.id) continue
            links.append(eventLink(event, false))
          }
          if (booking) links.append(bookingLink(booking, 'Ближайшая бронь', timezone))
          if (links.childElementCount) card.append(links)
          return card
        }
      }
    }))

    unassigned.hidden = !unassignedBookings.length
    paintUnassigned(unassignedBookings.map(booking => ({
      key: String(booking.id),
      signature: JSON.stringify([booking.id, booking.status, booking.scheduledAt, booking.displayNumber, state!.timezone]),
      build() { return bookingLink(booking, 'Без назначенного стола', state!.timezone) }
    })))
    loose.hidden = !looseEvents.length
    paintLoose(looseEvents.map(event => ({ key: event.id, signature: JSON.stringify(event), build: () => eventLink(event, true) })))

    const confirmed = state && canViewBookings
      ? state.bookings.filter(booking => booking.status === 'CONFIRMED' && Date.parse(booking.scheduledAt) >= now)
        .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)).slice(0, 5) : []
    upcoming.hidden = !confirmed.length
    paintUpcoming(confirmed.map(booking => ({
      key: String(booking.id), signature: JSON.stringify([booking, state!.timezone]),
      build: () => bookingLink(booking, booking.guestName, state!.timezone)
    })))

    if (restore != null && snapshot && (!canViewHall || initialHallReady)) {
      const top = restore
      restore = undefined
      restoreFrame = requestAnimationFrame(() => {
        if (!disposed) window.scrollTo(0, top)
      })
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
    hasEvents(next: DashboardSnapshot) { return next.attention.some(allow) },
    update(next: DashboardSnapshot | null, stale: boolean) {
      snapshot = next
      snapshotStale = stale
      events = next?.attention.filter(allow) ?? []
      if (!next) {
        request?.abort()
        request = null
        hall = null
        hallStatus = ''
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
        } else if ((result.ok && result.data?.venueId !== venueId) || (!result.ok && [401, 403].includes(result.error.status))) {
          hall = null
          hallStatus = 'Данные залов и столов недоступны для этого заведения.'
        } else {
          hallStatus = hall ? 'Данные столов устарели. Обновите обзор.' : 'Не удалось загрузить столы. Обновите обзор.'
        }
        display()
      }).finally(() => window.clearTimeout(timer))
    },
    dispose() {
      if (area.isConnected) position.scroll = restore ?? window.scrollY
      disposed = true
      request?.abort()
      window.cancelAnimationFrame(restoreFrame)
      window.removeEventListener('pointerdown', onInteraction)
      window.removeEventListener('keydown', onInteraction)
      window.removeEventListener('wheel', onInteraction)
      disposePlan?.()
    }
  }
}
