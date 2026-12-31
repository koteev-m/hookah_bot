import { expect, test, type Page } from '@playwright/test'
import type { AttentionEvent } from '../src/shared/api/venueDashboardApi'
import type { HallTable, TableBooking } from '../src/shared/api/seating'
import type { VenueBookingDto } from '../src/shared/api/venueDtos'

const asOf = '2030-01-11T13:00:00Z'
const previousDate = '2030-01-10'
const today = '2030-01-11'
const visit = (id: number, status: string, time = '19:00', date = today): VenueBookingDto => ({
  bookingId: id, displayNumber: id, displayLabel: `Бронь №${id} · ${date.split('-').reverse().join('.')}, ${time}`,
  status, scheduledAt: `${date}T${time}:00+03:00`, scheduledLocalTime: time, scheduledLocalDate: date,
  partySize: id % 4 + 2, guestDisplayName: ['Мария', 'Алексей', 'Олег', 'Фёдор'][id % 4],
  tableId: null, tableNumber: null
})

function fixtures() {
  return [
    ...Array.from({ length: 7 }, (_, i) => visit(i + 1, i < 5 ? 'pending' : 'changed', i < 6 ? '19:30' : '02:00', i < 6 ? today : '2030-01-12')),
    { ...visit(12, 'confirmed', '23:30', '2030-01-10'), arrivalDeadlineAt: '2030-01-10T21:00:00Z',
      arrivalDeadlineAtDisplay: '11.01.2030, 00:00' },
    ...Array.from({ length: 31 }, (_, i) => ({
      ...visit(i + 20, 'confirmed', `${17 + Math.floor(i / 6)}:${(i % 6) * 10 || '00'}`),
      source: i === 0 ? 'STAFF' : 'GUEST',
      tableId: i === 1 ? 2 : i === 3 ? 3 : i === 5 ? 4 : null,
      tableNumber: i === 1 ? 102 : i === 3 ? 103 : i === 5 ? 104 : null,
      comment: i === 0 ? 'Звонок гостя. Предпочтительно место подальше от входа. '.repeat(7) : undefined
    })),
    { ...visit(60, 'seated', '15:30'), tableId: 5, tableNumber: 105 },
    visit(61, 'no_show', '19:00', previousDate), visit(62, 'expired', '20:00', previousDate),
    { ...visit(63, 'canceled', '20:30', previousDate), canceledByRole: 'GUEST', cancelReason: 'Изменились планы' },
    { ...visit(64, 'canceled', '21:00', previousDate), canceledByRole: 'OWNER' }
  ]
}

async function install(page: Page, options: { dark?: boolean; items?: VenueBookingDto[]; role?: 'OWNER' | 'STAFF' } = {}) {
  const items = options.items ?? fixtures()
  const role = options.role ?? 'OWNER'
  const permissions = [
    'BOOKING_VIEW', 'BOOKING_ARRIVAL_UPDATE', 'TABLE_VIEW', 'ORDER_QUEUE_VIEW', 'SEATING_OPERATE',
    ...(role === 'OWNER' ? ['BOOKING_MANAGE', 'BOOKING_MANUAL_CREATE', 'SUPPORT_VIEW', 'SUPPORT_MANAGE'] : [])
  ]
  const tables: HallTable[] = [2, 3, 4, 5].map(id => ({
    id, hallId: id === 4 ? 2 : 1, number: id + 100, active: true, state: 'FREE', capacity: 6,
    revision: 1, seating: null, layout: null, reason: null, nextBooking: null
  }))
  tables[3].state = 'OCCUPIED'
  tables[3].seating = {
    id: 35, tableId: 5, visitId: 35, bookingId: 60, tableSessionId: 35,
    startedAt: '2030-01-11T12:30:00Z', partySize: 2, agreedEndAt: null, revision: 1
  }
  const halls = [1, 2].map(id => ({
    id, name: id === 1 ? 'Основной зал' : 'Терраса', active: true, revision: 1,
    planId: null, planWidth: null, planHeight: null
  }))
  const revisions = new Map<number, number>()
  const hallBookings = (): TableBooking[] => items.filter(item => ['pending', 'confirmed', 'changed'].includes(item.status))
    .map(item => ({
      id: item.bookingId, status: item.status.toUpperCase(), tableId: item.tableId ?? null,
      scheduledAt: item.scheduledAt, displayNumber: item.displayNumber ?? null,
      guestName: item.guestDisplayName ?? null, partySize: item.partySize ?? null,
      source: item.source || 'GUEST', agreedEndAt: null, openPeriodAgreed: true, phone: null,
      comment: item.comment ?? null, createdBy: null, revision: revisions.get(item.bookingId) ?? 1
    }))
  const hall = () => ({
    venueId: 1, timezone: 'Europe/Moscow', halls, tables, bookings: hallBookings(),
    visits: [{ id: 35, bookingId: 60, bookingNumber: 60, guestName: 'Мария', partySize: 2,
      arrivedAt: '2030-01-11T12:30:00Z', reservedTableId: 5, seating: tables[3].seating,
      activeOrderId: null, activeCallIds: [] }],
    immediateSeatSafe: true, rules: { revision: 1, usePlan: false, guestTableChoice: false, limitDuration: false, bufferMinutes: 0 }
  })
  let fail = false
  let incomplete = false
  let slowPage: Promise<void> | null = null
  let slowConversations: Promise<void> | null = null
  let unread = 2
  let partialDashboard = false
  let dashboardFailed = false
  let assignmentCalls = 0
  let venueToday = today
  const queries: URLSearchParams[] = []
  let markReadCalls = 0
  let includeCount = true
  let inventoryBooking = 21
  const readTargets: (string | null)[] = []
  const thread = {
    threadId: 92, bookingId: 21, venueId: 1, venueName: 'Микс', category: 'BOOKING', threadType: 'BOOKING_THREAD',
    assigneeScope: 'VENUE', status: 'OPEN', statusLabel: 'В работе', title: 'Бронь №21', contextLabel: 'Бронь №21',
    booking: { ...visit(21, 'confirmed', '17:10') }, guestDisplayName: 'Алексей', unreadCount: unread,
    createdAt: asOf, updatedAt: asOf, lastMessageAt: asOf, lastMessagePreview: 'Будем вовремя.'
  }
  await page.addInitScript(dark => {
    const callbacks = new Set<() => void>()
    Object.assign(window, {
      bookingTestBack: () => callbacks.forEach(callback => callback()),
      Telegram: { WebApp: {
        initData: 'synthetic', initDataUnsafe: { user: { id: 7 } }, colorScheme: dark ? 'dark' : 'light', themeParams: {},
        ready() {}, expand() {}, onEvent() {}, offEvent() {},
        BackButton: { show() {}, hide() {}, onClick: (callback: () => void) => callbacks.add(callback),
          offClick: (callback: () => void) => callbacks.delete(callback) }
      } }
    })
  }, options.dark ?? true)
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url())
    const q = url.searchParams
    switch (url.pathname) {
      case '/api/auth/telegram': return route.fulfill({ json: { token: 'synthetic', expiresAtEpochSeconds: 4102444800, user: { telegramUserId: 7 } } })
      case '/api/platform/me': return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
      case '/api/guest/table/restore': return route.fulfill({ json: { visitProtocol: 1, context: null } })
      case '/api/venue/me': return route.fulfill({ json: { userId: 7, venues: [
        { venueId: 1, venueName: 'Микс', venueStatus: 'PUBLISHED', role, permissions }
      ] } })
      case '/api/venue/1/dashboard': {
        if (dashboardFailed) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } })
        const requests = role === 'OWNER' ? items.filter(item => item.status === 'pending') : []
        const attention: AttentionEvent[] = requests.map(item => ({
          id: `booking:${item.bookingId}`, kind: 'BOOKING_PENDING', bookingId: item.bookingId,
          scheduledAt: item.scheduledAt, createdAt: asOf
        }))
        if (role === 'OWNER' && unread > 0) attention.push({
          id: `bookingMessage:${142 + unread}`, kind: 'BOOKING_MESSAGE', bookingId: 21, threadId: 92, createdAt: asOf
        })
        if (partialDashboard) for (let i = attention.length; i < 256; i++) {
          attention.push({ id: `batch:${i + 300}`, kind: 'BATCH_ADDED', batchId: i + 300, orderId: 41, createdAt: asOf })
        }
        return route.fulfill({ json: {
          venueId: 1, userId: 7, role, permissions, monitoringVersion: 3, eventCapacity: 256,
          bookingsPending: requests.length, attentionComplete: !partialDashboard,
          attentionTotalAtLeast: partialDashboard ? 257 : attention.length, attention, venueStatus: 'PUBLISHED', refreshedAt: asOf
        } })
      }
      case '/api/venue/1/hall': return route.fulfill({ json: hall() })
      case '/api/venue/1/hall/booking-availability/1': return route.fulfill({ json: {
        ...hall(), bookingRevision: revisions.get(1) ?? 1
      } })
      case '/api/venue/1/hall/commands': {
        const command = route.request().postDataJSON()
        const pending = items.find(item => item.bookingId === command.id)
        expect(command.action).toBe('ASSIGN_BOOKING_TABLE')
        expect(pending?.status).toBe('pending')
        pending!.tableId = command.tableId
        pending!.tableNumber = command.tableId + 100
        assignmentCalls++
        revisions.set(command.id, command.revision + 1)
        return route.fulfill({ json: { id: command.id, revision: command.revision + 1 } })
      }
      case '/api/venue/bookings': {
        queries.push(q)
        if (fail) return route.fulfill({ status: 503, json: { error: { message: 'Список временно недоступен' } } })
        if (q.has('cursor') && slowPage) await slowPage
        if (q.has('bookingId')) {
          const exact = items.filter(item => item.bookingId === Number(q.get('bookingId')))
          return route.fulfill({ status: exact.length ? 200 : 404, json: { items: exact } })
        }
        const statuses = q.get('section') === 'requests' ? ['pending', 'changed'] : q.get('section') === 'expected'
          ? ['confirmed'] : ['seated', 'no_show', 'expired', 'canceled']
        const sorted = items.filter(item => statuses.includes(item.status) && (!q.has('date') || item.scheduledLocalDate === q.get('date'))
          && (!q.has('outcome') || item.status.toUpperCase() === q.get('outcome'))
          && (!q.has('unread') || item.bookingId === 21 && unread > 0))
        const start = Number(q.get('cursor') ?? 0)
        const end = start + 24
        return route.fulfill({ json: { items: sorted.slice(start, end), page: incomplete ? undefined : {
          asOf, venueToday, pendingCount: role === 'OWNER' ? items.filter(item => item.status === 'pending').length : null,
          nextCursor: end < sorted.length ? String(end) : null
        } } })
      }
      case '/api/venue/bookings/1/confirm': {
        expect(route.request().method()).toBe('POST')
        items.find(booking => booking.bookingId === 1)!.status = 'confirmed'
        return route.fulfill({ json: { bookingId: 1, status: 'confirmed' } })
      }
      case '/api/venue/1/support/booking-threads':
        if (slowConversations) await slowConversations
        return route.fulfill({ json: {
        items: (q.get('bookingIds') ?? '').split(',').map(Number).map(bookingId => bookingId === 21
          ? { bookingId, status: 'WITH_THREAD', thread: { ...thread, unreadCount: includeCount ? unread : undefined } }
          : { bookingId, status: 'NO_THREAD' })
      } })
      case '/api/venue/1/support/threads': return route.fulfill({ json: { items: [{ ...thread, bookingId: inventoryBooking, unreadCount: includeCount ? unread : undefined }] } })
      case '/api/venue/1/support/threads/92':
        readTargets.push(q.get('bookingId'))
        markReadCalls++
        unread = 0
        return route.fulfill({ json: { thread: { ...thread, unreadCount: unread }, messages: [{
          messageId: 144, threadId: 92, authorRole: 'GUEST', source: 'GUEST_MINIAPP', text: 'Будем вовремя.', createdAt: asOf
        }] } })
      case '/api/venue/1/support/threads/92/messages':
        if (q.get('markAsRead') !== 'false') { markReadCalls++; unread = 0 }
        return route.fulfill({ json: { thread: { ...thread, unreadCount: unread }, messages: [{
          messageId: 144, threadId: 92, authorRole: 'GUEST', source: 'GUEST_MINIAPP', text: 'Будем вовремя.', createdAt: asOf
        }] } })
      default: return route.fulfill({ json: { items: [], unreadCount: role === 'OWNER' ? unread : 0 } })
    }
  })
  return {
    readTargets, omitCount: () => { includeCount = false }, changeInventory: () => { inventoryBooking = 23 },
    assignmentCalls: () => assignmentCalls, guestMessage: () => { unread++ },
    partialDashboard: () => { partialDashboard = true }, dashboardFailed: () => { dashboardFailed = true },
    queries, markReadCalls: () => markReadCalls, fail: () => { fail = true }, recover: () => { fail = false },
    incomplete: () => { incomplete = true }, advanceDay: () => { venueToday = '2030-01-12' },
    delayConversations() {
      let release!: () => void
      slowConversations = new Promise<void>(resolve => { release = resolve })
      return release
    },
    delayPage() {
      let release!: () => void
      slowPage = new Promise<void>(resolve => { release = resolve })
      return release
    }
  }
}

const booking = (page: Page, id: number) => page.locator(`.venue-booking-queue-row[data-booking-id="${id}"]`)
const tab = (page: Page, name: string | RegExp) => page.getByRole('group', { name: 'Разделы броней' }).getByRole('button', { name })
const screen = (page: Page) => page.locator('.venue-bookings-screen')
const open = (page: Page, suffix = '') => page.goto(`?mode=home&entry=venue&venueId=1#/bookings${suffix}`)
const expand = (page: Page, id: number) => booking(page, id).locator('summary').first().click()
async function snap(page: Page, name: string, browserName: string) {
  const dir = process.env.HT_BOOKINGS_SCREENSHOTS
  if (dir) await page.screenshot({ path: `${dir}/${name}-${browserName}.png`, scale: 'css' })
}

test('venue bookings production evidence covers compact states, pagination, date and outcomes', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await install(page)
  await open(page)
  await expect(tab(page, 'Ждём гостей')).toHaveAttribute('aria-pressed', 'true')
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  for (const label of ['Обзор', 'Сегодня', 'Зал', 'Заказы', 'Разделы']) {
    await expect(nav.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await expect(nav.getByRole('button', { name: 'Брони', exact: true })).toHaveCount(0)
  await expect(homeNav(page, 'Разделы')).toHaveAttribute('aria-current', 'page')
  await expect(booking(page, 12)).toContainText('Время удержания прошло')
  const visible = await page.locator('.venue-booking-queue-row > summary').evaluateAll(rows =>
    rows.filter(row => row.getBoundingClientRect().bottom <= window.innerHeight - 70).length)
  expect(visible).toBeGreaterThanOrEqual(6)
  await snap(page, '02-390-expected', browserName)
  await snap(page, '13-390-overdue', browserName)
  await expand(page, 20)
  await expect(booking(page, 20).getByText(/Создана сотрудником/)).toBeVisible()
  await expect(booking(page, 20).getByText(/Звонок гостя/)).toBeVisible()
  await snap(page, '03-390-expanded-expected', browserName)
  await expand(page, 20)

  const release = api.delayPage()
  await page.getByRole('button', { name: 'Показать ещё' }).click()
  try {
    await expect(page.getByRole('button', { name: 'Загружаем ещё…' })).toBeDisabled()
    await expect(booking(page, 50)).toHaveCount(0)
    await snap(page, '12-390-loading-more', browserName)
  } finally { release() }
  await expect(booking(page, 50)).toBeVisible()
  expect(api.queries.some(q => q.get('cursor') === '24')).toBe(true)
  await screen(page).getByLabel('Дата посещения', { exact: true }).selectOption('today')
  await expect(booking(page, 12)).toHaveCount(0)
  await expect(booking(page, 20)).toBeVisible()
  await screen(page).getByLabel('Дата посещения', { exact: true }).selectOption('all')

  await tab(page, /^Заявки/).click()
  await expect(tab(page, /^Заявки/)).toHaveAccessibleName('Заявки, нужен ответ заведения: 5 по всем датам')
  await expect(screen(page).getByRole('heading', { name: 'Ждём ответа гостя' })).toBeVisible()
  await expect(booking(page, 7)).toContainText('02:00')
  await snap(page, '01-390-requests', browserName)
  await expand(page, 1)
  await expect(booking(page, 1).getByRole('button', { name: 'Подтвердить бронь' })).toBeVisible()
  await expect(booking(page, 1).getByRole('button', { name: 'Гости пришли' })).toHaveCount(0)
  await snap(page, '04-390-expanded-request', browserName)
  await tab(page, 'История').click()
  await expect(booking(page, 60)).toContainText('гость пришёл')
  await snap(page, '05-390-history', browserName)
  await screen(page).getByLabel('Исход брони').selectOption('NO_SHOW')
  await expect(booking(page, 61)).toBeVisible()
  await expect(booking(page, 60)).toHaveCount(0)
  await snap(page, '06-390-no-show', browserName)
  await screen(page).getByLabel('Исход брони').selectOption('CANCELED')
  await expect(booking(page, 63)).toContainText('отменена гостем')
  await expect(booking(page, 64)).toContainText('отменена заведением')
  await snap(page, '07-390-canceled', browserName)
  await expand(page, 63)
  await expect(booking(page, 63).getByText('Причина отмены: Изменились планы')).toBeVisible()
  await screen(page).getByLabel('Дата посещения', { exact: true }).selectOption('tomorrow')
  await expect(screen(page).getByText('В истории пока нет броней.')).toBeVisible()
  await snap(page, '11-390-empty', browserName)

  await screen(page).getByLabel('Дата посещения', { exact: true }).selectOption('all')
  await tab(page, /^Заявки/).click()
  await expand(page, 1)
  await booking(page, 1).getByRole('button', { name: 'Подтвердить бронь' }).click()
  await expect(booking(page, 1).getByRole('button', { name: 'Гости пришли' })).toBeVisible()
  await expect(tab(page, /^Заявки/)).toHaveAccessibleName('Заявки, нужен ответ заведения: 4 по всем датам')
})

test('venue bookings unread stays in its section and Telegram Back restores the exact booking and filters', async ({ page, browserName }) => {
  const width = browserName === 'webkit' ? 390 : 360
  await page.setViewportSize({ width, height: 844 })
  await page.clock.install()
  const api = await install(page, { dark: browserName === 'webkit' })
  await open(page)
  await expect(booking(page, 21)).toHaveAttribute('data-unread-count', '2')
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 6')
  await expect(page.locator('[data-nav-route="messages"]')).toHaveAttribute('data-unread-count', '2')
  await screen(page).getByLabel('Дата посещения', { exact: true }).selectOption('today')
  await screen(page).getByLabel('Непрочитанные').check()
  await expect(booking(page, 20)).toHaveCount(0)
  await expect(booking(page, 21)).toBeVisible()
  await snap(page, `08-${width}-unread`, browserName)
  await expand(page, 21)
  expect(api.markReadCalls()).toBe(0)
  await booking(page, 21).getByRole('button', { name: 'Открыть переписку' }).click()
  await expect(page.locator('.venue-messages-detail')).toContainText('Будем вовремя.')
  await expect(page.locator('[data-nav-route="messages"]')).toHaveAttribute('data-unread-count', '0')
  await page.clock.fastForward(15_000)
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 5')
  const detail = page.locator('.venue-messages-detail')
  await expect(detail.getByRole('heading', { name: /Бронь №21/ })).toBeFocused()
  await expect(page.locator('.venue-message-thread-card[data-thread-id="92"]')).toBeHidden()
  await expect(page.getByText(/Будем вовремя/).filter({ visible: true })).toHaveCount(1)
  await expect(detail.getByRole('textbox', { name: 'Ответ гостю' })).toBeInViewport()
  await expect(detail.getByRole('button', { name: 'Отправить' })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await snap(page, 'booking-chat', browserName)
  await page.evaluate(() => (window as unknown as { bookingTestBack: () => void }).bookingTestBack())
  await expect(booking(page, 21)).toHaveAttribute('data-highlighted', 'true')
  await expect(booking(page, 21).getByRole('button', { name: 'Открыть переписку' })).toBeVisible()
  expect(api.markReadCalls()).toBe(1)
  await expect(booking(page, 21)).toHaveAttribute('data-unread-count', '0')
  await expect(tab(page, 'Ждём гостей')).toHaveAttribute('aria-pressed', 'true')
  await expect(screen(page).getByLabel('Непрочитанные')).toBeChecked()
  await expect(screen(page).getByLabel('Дата посещения', { exact: true })).toHaveValue('today')
  expect(api.queries.at(-1)?.get('date')).toBe(today)
  await snap(page, `14-${width}-thread-return`, browserName)
})

for (const width of [320, 360, 430]) {
  test(`venue bookings fit ${width}px and preserve trustworthy counts on refresh failure`, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: 800 })
    const items = fixtures()
    if (width === 320) {
      items[0].guestDisplayName = 'Константин Константинопольский-Александров-Восточный'
      items.push(...Array.from({ length: 122 }, (_, i) => visit(300 + i, 'pending')))
    }
    const api = await install(page, { dark: width !== 360, items })
    await open(page)
    await expect(booking(page, 20)).toBeVisible()
    if (width === 360) await snap(page, '09-360-light', browserName)
    await tab(page, /^Заявки/).click()
    const count = width === 320 ? 127 : 5
    await expect(tab(page, /^Заявки/)).toHaveAccessibleName(`Заявки, нужен ответ заведения: ${count} по всем датам`)
    await expect(booking(page, 1)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width === 320) await snap(page, '10-320-long-name', browserName)
    api.fail()
    await screen(page).getByRole('button', { name: 'Обновить', exact: true }).click()
    await expect(screen(page).getByRole('status')).toHaveText('Список временно недоступен')
    await expect(booking(page, 1)).toBeVisible()
    await expect(tab(page, 'Заявки')).toHaveAccessibleName('Заявки')
    api.recover()
    api.incomplete()
    await screen(page).getByRole('button', { name: 'Обновить', exact: true }).click()
    await expect(screen(page).getByRole('status')).toContainText('Не удалось проверить полноту списка')
    await expect(tab(page, 'Заявки')).toHaveAccessibleName('Заявки')
  })
}

test('venue bookings retains the explicit venue date through midnight and expires the request count', async ({ page }) => {
  await page.clock.install()
  const api = await install(page)
  await open(page)
  await expect(booking(page, 20)).toBeVisible()
  const date = screen(page).getByLabel('Дата посещения', { exact: true })
  await date.selectOption('today')
  await expect(date).toHaveValue('today')
  api.advanceDay()
  await screen(page).getByRole('button', { name: 'Обновить', exact: true }).click()
  await expect(date).toHaveValue('custom')
  await expect(screen(page).getByLabel('Конкретная дата посещения')).toHaveValue(today)
  expect(api.queries.at(-1)?.get('date')).toBe(today)
  await expect(tab(page, /^Заявки/)).toHaveAccessibleName('Заявки, нужен ответ заведения: 5 по всем датам')
  await page.clock.fastForward(60_000)
  await expect(tab(page, /^Заявки/)).toHaveAccessibleName('Заявки')
  await expect(screen(page).getByRole('status')).toContainText('Список мог измениться')
})

test('venue bookings opens an exact booking beyond the page and outside the selected date', async ({ page }) => {
  const api = await install(page)
  await open(page)
  await expect(booking(page, 20)).toBeVisible()
  await expect(booking(page, 50)).toHaveCount(0)
  await open(page, '?bookingId=50&bookingVenue=1&queue=history~2030-01-12')
  await expect(tab(page, 'Ждём гостей')).toHaveAttribute('aria-pressed', 'true')
  await expect(booking(page, 50)).toHaveAttribute('data-highlighted', 'true')
  await expect(booking(page, 50).getByRole('heading', { name: /Бронь №50/ })).toBeVisible()
  await expect(screen(page).getByLabel('Дата посещения', { exact: true })).toHaveValue('tomorrow')
  expect(api.queries.at(-2)?.get('bookingId')).toBe('50')
  expect(api.queries.at(-1)?.get('date')).toBe('2030-01-12')
  await open(page, '?bookingId=50&bookingVenue=2')
  await expect(booking(page, 20)).toBeVisible()
  await expect(booking(page, 50)).toHaveCount(0)
  expect(api.queries.filter(q => q.get('bookingId') === '50')).toHaveLength(1)
})

const homeNav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name, exact: true })
const openOwnerBookings = async (page: Page) => {
  await homeNav(page, 'Разделы').click()
  const link = page.locator('.venue-owner-more').getByRole('link', { name: 'Брони', exact: true })
  await expect(link).toHaveAttribute('href', '#/bookings')
  await link.click()
  await expect(screen(page)).toBeVisible()
}
const showHome = async (page: Page) => {
  await homeNav(page, 'Сегодня').click()
  await expect(page.locator('.venue-home-overview')).toBeVisible()
}
const freeTables = (page: Page) => page.getByRole('group', { name: 'Показать столы' }).getByRole('button', { name: 'Свободные' })
const refreshHome = (page: Page) => page.locator('.venue-home-overview').getByRole('button', { name: 'Обновить события', exact: true }).click()
const back = (page: Page) => page.evaluate(() => (window as unknown as { bookingTestBack: () => void }).bookingTestBack())

test('venue bookings finds the seated visit by booking and returns to the filtered history', async ({ page, browserName }) => {
  await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 320, height: 800 })
  const api = await install(page, { dark: browserName === 'webkit' })
  await open(page, '?bookingVenue=1&queue=history~2030-01-11~SEATED')
  const row = booking(page, 60)
  await expect(row).toHaveAttribute('data-unread-count', '0')
  await expand(page, 60)
  const visitLink = row.getByRole('link', { name: 'Найти посещение в зале' })
  await expect(visitLink).toBeInViewport()
  await expect(row.getByRole('heading', { name: 'Бронь №60 · 11.01.2030, 15:30' })).toBeVisible()
  const visible = await row.innerText()
  for (const fact of ['Бронь №60', '11.01.2030', '15:30', 'Мария', '2 гостя', 'Стол №105', 'гость пришёл']) {
    expect(visible.split(fact), visible).toHaveLength(2)
  }
  if (browserName === 'chromium') await page.setViewportSize({ width: 360, height: 800 })
  await snap(page, 'booking-seated', browserName)
  await visitLink.click()
  const current = page.locator('[data-hall-visit-id="35"]')
  await expect(current).toBeFocused()
  await expect(current).toContainText('Мария')
  await expect(current).toContainText('Стол №105')
  await expect(current).toContainText('Бронь №60')
  await expect(page.getByText(/больше не ожидает посадки/)).toHaveCount(0)
  await snap(page, 'booking-visit', browserName)
  await back(page)
  await expect(row).toHaveAttribute('data-highlighted', 'true')
  await expect(visitLink).toBeVisible()
  await expect(screen(page).getByLabel('Исход брони')).toHaveValue('SEATED')
  await expect(screen(page).getByLabel('Дата посещения', { exact: true })).toHaveValue('today')
  await page.route('**/api/venue/1/hall', route => route.fulfill({ json: {
    venueId: 1, timezone: 'Europe/Moscow', rules: { usePlan: false }, halls: [], tables: [], bookings: [],
    visits: [{ id: 38, bookingId: 66, bookingNumber: 60, guestName: 'Другой гость', arrivedAt: asOf,
      partySize: 2, reservedTableId: null, seating: null, activeOrderId: null, activeCallIds: [] }]
  } }))
  await visitLink.click()
  await expect(page.getByText('Текущее посещение по этой брони не найдено.')).toBeVisible()
  await expect(page.locator('.hall-visit.order-send-highlight')).toHaveCount(0)
  expect(api.markReadCalls()).toBe(0)
})

test('venue bookings opens assigned arrival during a pending conversation check', async ({ page, browserName }) => {
  await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 360, height: 800 })
  const api = await install(page, { dark: browserName === 'webkit' })
  const release = api.delayConversations()
  await open(page, '?bookingId=21&bookingVenue=1&queue=expected&homeVenue=1')
  const row = booking(page, 21)
  try {
    await expect(row.getByText('Сверяем переписку…')).toBeVisible()
    await expect(row.getByRole('button', { name: 'Отменить' })).toBeDisabled()
    await expect(row.getByRole('button', { name: 'Не пришёл' })).toBeDisabled()
    await expect(row.getByRole('button', { name: 'Написать гостю' })).toHaveCount(0)
    await row.getByRole('button', { name: 'Гости пришли' }).click()
    await expect(page.getByLabel('Стол для гостей')).toHaveValue('2')
    await expect(page.locator('.hall-editor')).toContainText('Бронь №21')
  } finally { release() }
  await back(page)
  await expect(row).toHaveAttribute('data-unread-count', '2')
  await expect(row.getByRole('button', { name: 'Отменить' })).toBeEnabled()
  await expect(row.getByRole('button', { name: 'Открыть переписку' })).toBeVisible()
  await snap(page, 'booking-arrival', browserName)
  expect(api.markReadCalls()).toBe(0)
})

test('venue bookings keeps unknown unread distinct and binds every message read to the original booking', async ({ page }) => {
  const api = await install(page)
  api.omitCount()
  await open(page, '?bookingId=21&bookingVenue=1&queue=expected')
  const row = booking(page, 21)
  await expect(row).toContainText('Число непрочитанных неизвестно')
  await expect(row).not.toHaveAttribute('data-unread-count')
  expect(api.markReadCalls()).toBe(0)
  await row.getByRole('button', { name: 'Открыть переписку' }).click()
  const detail = page.locator('.venue-messages-detail')
  await expect(detail).toContainText('Будем вовремя.')
  const draft = detail.locator('[data-booking-composer]')
  await draft.fill('Уточним время')
  const refresh = page.getByRole('button', { name: '🔄 Обновить', exact: true })
  await refresh.click()
  await expect.poll(() => api.readTargets).toEqual(['21', '21'])
  await expect(draft).toBeEnabled()
  await expect(draft).toHaveValue('Уточним время')
  api.changeInventory()
  await refresh.click()
  await expect(detail.locator('.booking-thread-reconciliation-error')).toContainText('Состав переписки изменился')
  await expect(draft).toBeDisabled()
  await expect(draft).toHaveValue('Уточним время')
  await expect(page.locator('.venue-message-thread-card')).not.toHaveAttribute('data-unread-count')
  await expect(page.locator('.venue-message-thread-card')).toContainText('Число непрочитанных неизвестно')
  expect(api.markReadCalls()).toBe(2)
})

test('venue bookings blocks a second send until a mismatched conversation response is reconciled', async ({ page }) => {
  await install(page)
  let sends = 0
  await page.route('**/api/venue/bookings/1/message?*', route => {
    sends++
    return route.fulfill({ json: { thread: { threadId: 92, threadType: 'BOOKING_THREAD', bookingId: 21, venueId: 1 } } })
  })
  await open(page, '?bookingId=1&bookingVenue=1&queue=requests')
  const row = booking(page, 1)
  await row.getByRole('button', { name: 'Написать гостю' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill('Подтвердите время')
  const send = dialog.getByRole('button', { name: 'Отправить' })
  await send.click()
  await expect(dialog).toContainText('Не удалось подтвердить отправку')
  await expect(send).toBeDisabled()
  await expect(dialog.getByRole('textbox')).toHaveValue('Подтвердите время')
  await dialog.getByRole('button', { name: 'Отмена' }).click()
  await expect(row.getByRole('button', { name: /Открыть переписку|Написать гостю/ })).toHaveCount(0)
  await row.getByRole('button', { name: 'Обновить переписку' }).click()
  await expect(row.getByRole('button', { name: 'Написать гостю' })).toBeEnabled()
  expect(sends).toBe(1)
})

test('joint venue home and bookings retain precise navigation and independent counters', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await install(page)
  await open(page)
  await expect(tab(page, /^Заявки/)).toHaveAccessibleName('Заявки, нужен ответ заведения: 5 по всем датам')
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 6')
  await expect(page.locator('[data-nav-route="messages"]')).toHaveAttribute('data-unread-count', '2')
  await showHome(page)
  await expect(page.locator('[data-home-table="5"]')).toContainText('Занят')
  await snap(page, 'joint-01-390-active-home', browserName)
  await freeTables(page).click()
  await expect(page.locator('[data-home-table="5"]')).toHaveCount(0)
  const cardLink = page.locator('[data-home-table="2"] .venue-home-table-booking')
  await expect(cardLink).toHaveAttribute('href', '#/bookings?bookingId=21&bookingVenue=1&homeVenue=1')
  await cardLink.scrollIntoViewIfNeeded()
  await expect(cardLink).toBeInViewport()
  await snap(page, 'joint-02-390-free-with-booking', browserName)
  await cardLink.click()
  await expect(booking(page, 21)).toHaveAttribute('data-highlighted', 'true')
  await expect(booking(page, 21).getByRole('button', { name: 'Гости пришли' })).toBeVisible()
  await back(page)
  await expect(freeTables(page)).toHaveAttribute('aria-pressed', 'true')

  const unassigned = page.locator('.venue-home-unassigned')
  await unassigned.getByRole('button', { name: 'Показать все брони без стола' }).click()
  const request = unassigned.getByRole('link', { name: /Бронь №1 · / }).first()
  await expect(request).toHaveAttribute('href', '#/bookings?bookingId=1&bookingVenue=1&homeVenue=1')
  await expect(request).toContainText('Алексей · 3 гостя')
  await expect(request).toContainText('11.01.2030')
  await expect(request.locator('time')).toHaveText('19:30')
  await unassigned.evaluate(node => node.scrollIntoView({ block: 'start' }))
  await snap(page, 'joint-03-390-unassigned', browserName)
  await request.click()
  await expect(tab(page, /^Заявки/)).toHaveAttribute('aria-pressed', 'true')
  await booking(page, 1).getByRole('link', { name: 'Назначить стол' }).click()
  await expect(page.locator('.hall-editor')).toContainText('Назначение стола')
  await page.getByLabel('Стол для гостей').selectOption('2')
  await page.getByRole('button', { name: 'Сохранить назначение' }).click()
  await expect(booking(page, 1)).toHaveAttribute('data-highlighted', 'true')
  await expect(booking(page, 1)).toContainText('Стол №102')
  expect(api.assignmentCalls()).toBe(1)
  await back(page)
  await expect(freeTables(page)).toHaveAttribute('aria-pressed', 'true')
  const event = page.locator('.venue-home-queue [data-work-event="booking:1"]')
  await expect(event).toContainText('Заявка на бронь')
  await event.click()
  await expect(booking(page, 1)).toHaveAttribute('data-highlighted', 'true')
  await booking(page, 1).getByRole('button', { name: 'Подтвердить бронь' }).click()
  await expect(tab(page, 'Ждём гостей')).toHaveAttribute('aria-pressed', 'true')
  await expect(tab(page, /^Заявки/)).toHaveAccessibleName('Заявки, нужен ответ заведения: 4 по всем датам')
  await showHome(page)
  await refreshHome(page)
  await openOwnerBookings(page)
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 5')
  await showHome(page)
  const schedule = page.locator('.venue-home-upcoming')
  await expect(schedule.getByRole('heading', { name: 'Ближайшие подтверждённые брони', exact: true })).toBeVisible()
  await schedule.evaluate(node => node.scrollIntoView({ block: 'start' }))
  await snap(page, 'joint-04-390-schedule', browserName)

  await openOwnerBookings(page)
  await tab(page, 'История').click()
  await screen(page).getByLabel('Исход брони').selectOption('CANCELED')
  await expect(booking(page, 63)).toBeVisible()
  await homeNav(page, 'Заказы').click()
  await homeNav(page, 'Разделы').click()
  await showHome(page)
  await schedule.getByRole('link', { name: 'Все брони' }).click()
  await expect(tab(page, 'Ждём гостей')).toHaveAttribute('aria-pressed', 'true')
  await expect(booking(page, 21)).toBeVisible()

  api.guestMessage()
  await screen(page).getByRole('button', { name: 'Обновить', exact: true }).click()
  await expect(booking(page, 21).getByRole('img', { name: 'Новых сообщений: 3' })).toBeVisible()
  await showHome(page)
  await expect(freeTables(page)).toHaveAttribute('aria-pressed', 'true')
  await cardLink.click()
  expect(api.markReadCalls()).toBe(0)
  await booking(page, 21).getByRole('button', { name: 'Открыть переписку' }).click()
  await expect(page.locator('.venue-messages-detail')).toContainText('Будем вовремя.')
  await expect(page.getByRole('link', { name: 'Вернуться к брони' })).toHaveAttribute('href', /homeVenue=1/)
  await back(page)
  await expect(booking(page, 21)).toHaveAttribute('data-unread-count', '0')
  await expect(page).toHaveURL(/homeVenue=1/)
  await back(page)
  await expect(freeTables(page)).toHaveAttribute('aria-pressed', 'true')
  await refreshHome(page)
  await openOwnerBookings(page)
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 4')
  await showHome(page)
  await expect(page.locator('[data-nav-route="messages"]')).toHaveAttribute('data-unread-count', '0')
  api.partialDashboard()
  await refreshHome(page)
  await openOwnerBookings(page)
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Неполные данные о событиях всего заведения. Известно: 257')
  await showHome(page)
  api.dashboardFailed()
  await refreshHome(page)
  await openOwnerBookings(page)
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('События всего заведения: данные пока недоступны')
})

test('joint venue home resolves repeated display numbers and times outside the first booking page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const days = ['2030-01-12', '2030-01-13']
  const dates = ['12.01.2030', '13.01.2030']
  const ids = [51, 52]
  const names = ['Анна', 'Виктор']
  const older = Array.from({ length: 25 }, (_, i) => ({
    ...visit(100 + i, 'confirmed', '23:30', `2029-12-${String(i + 1).padStart(2, '0')}`), tableId: 3, tableNumber: 103
  }))
  const exact = ids.map((id, i) => ({
    ...visit(id, 'confirmed', '21:00', days[i]), displayNumber: 3, displayLabel: `Бронь №3 · ${dates[i]}, 21:00`,
    guestDisplayName: names[i], tableId: 2, tableNumber: 102
  }))
  const api = await install(page, { items: [...older, ...exact] })
  await open(page)
  await expect(booking(page, 100)).toBeVisible()
  for (const id of ids) await expect(booking(page, id)).toHaveCount(0)
  await showHome(page)
  await freeTables(page).click()
  const schedule = page.locator('.venue-home-upcoming')
  for (const [i, id] of ids.entries()) {
    const link = schedule.getByRole('link', { name: new RegExp(`Бронь №3 · ${dates[i]}, 21:00 · ${names[i]}`) })
    await link.scrollIntoViewIfNeeded()
    const scroll = await page.evaluate(() => scrollY)
    await link.click()
    await expect(tab(page, 'Ждём гостей')).toHaveAttribute('aria-pressed', 'true')
    await expect(booking(page, id)).toHaveAttribute('data-highlighted', 'true')
    await expect(booking(page, id).getByRole('heading', { name: `Бронь №3 · ${dates[i]}, 21:00` })).toBeVisible()
    await expect(booking(page, id)).toContainText(names[i])
    await back(page)
    await expect(freeTables(page)).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => Math.abs(await page.evaluate(() => scrollY) - scroll)).toBeLessThan(4)
  }
  expect(api.queries.filter(query => query.has('bookingId')).map(query => query.get('bookingId'))).toEqual(['51', '52'])
})

test('joint venue Staff keeps access to arrivals without private request or message counts', async ({ page }) => {
  await install(page, { role: 'STAFF' })
  await open(page)
  await expect(homeNav(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 0')
  await expect(tab(page, 'Заявки')).toHaveAccessibleName('Заявки')
  await expect(tab(page, 'История')).toHaveCount(0)
  await expect(screen(page).getByLabel('Непрочитанные')).toHaveCount(0)
  await expect(booking(page, 21)).toBeVisible()
  await expect(booking(page, 21).getByRole('img', { name: /^Новых сообщений/ })).toHaveCount(0)
})

for (const count of [1, 5, 12, 99, 127]) {
  test(`venue bookings request badge fits ${count} and Russian party sizes`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    const sizes = [1, 2, 4, 5, 11, 14, 21, 22, 25]
    const confirmed = sizes.map((partySize, index) => ({ ...visit(200 + index, 'confirmed'), partySize }))
    const requests = Array.from({ length: count }, (_, index) => visit(500 + index, 'pending'))
    await install(page, { items: [...confirmed, ...requests] })
    await open(page)
    await expect(page.locator('.venue-booking-tab-count')).toHaveText(String(count))
    await expect(tab(page, /^Заявки/)).toHaveAccessibleName(`Заявки, нужен ответ заведения: ${count} по всем датам`)
    for (const [index, label] of ['1 гость', '2 гостя', '4 гостя', '5 гостей', '11 гостей', '14 гостей', '21 гость', '22 гостя', '25 гостей'].entries()) {
      await expect(booking(page, 200 + index).locator('summary').first()).toContainText(label)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  })
}

test('venue bookings preserves keyboard focus while unread counts reconcile', async ({ page }) => {
  const api = await install(page)
  const release = api.delayConversations()
  await open(page)
  const summary = booking(page, 21).locator('summary').first()
  try {
    await expect(summary).toBeVisible()
    await summary.focus()
    await expect(summary).toBeFocused()
    await expect(booking(page, 21)).not.toHaveAttribute('data-unread-count')
  } finally {
    release()
  }
  await expect(booking(page, 21)).toHaveAttribute('data-unread-count', '2')
  await expect(summary).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(booking(page, 21).getByRole('button', { name: 'Открыть переписку' })).toBeVisible()
  await expect(summary).toHaveAccessibleDescription('Бронь №21 · 11.01.2030, 17:10')
  await expect(summary).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(booking(page, 21)).not.toHaveAttribute('open')
  await expect(summary).not.toHaveAttribute('aria-description')
  expect(api.markReadCalls()).toBe(0)
})

test('joint venue home limits unassigned bookings without losing queue access or return state', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const items = fixtures()
  await install(page, { items })
  await open(page)
  await showHome(page)
  const section = page.locator('.venue-home-unassigned')
  const rows = section.getByRole('link')
  const toggle = section.getByRole('button')
  await expect(rows).toHaveCount(3)
  await expect(toggle).toHaveAccessibleName('Показать все брони без стола')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await section.evaluate(node => node.scrollIntoView({ block: 'start' }))
  await snap(page, 'final-unassigned-collapsed', browserName)
  const upcoming = page.locator('.venue-home-upcoming')
  const collapsedTop = await upcoming.evaluate(node => node.getBoundingClientRect().top + scrollY)

  const queue = page.locator('.venue-home-queue')
  await queue.getByRole('button', { name: 'Показать всю очередь' }).click()
  await expect(queue.locator('[data-work-event="booking:5"]')).toBeVisible()
  await expect(queue.locator('[data-work-event="bookingMessage:144"]')).toBeVisible()
  await queue.getByRole('button', { name: 'Свернуть очередь' }).click()
  await toggle.click()
  await expect(toggle).toHaveAccessibleName('Свернуть список')
  await expect(rows).toHaveCount(items.filter(item => !item.tableId && ['pending', 'confirmed', 'changed'].includes(item.status)).length)
  await section.evaluate(node => node.scrollIntoView({ block: 'start' }))
  await snap(page, 'final-unassigned-expanded', browserName)

  const lastRequest = section.locator('a[href*="bookingId=5&"]')
  await lastRequest.click()
  await expect(booking(page, 5)).toHaveAttribute('data-highlighted', 'true')
  await back(page)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const count = await rows.count()
  items.push(visit(99, 'pending', '19:30'))
  await refreshHome(page)
  await expect(rows).toHaveCount(count + 1)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await toggle.click()
  await expect(rows).toHaveCount(3)
  await expect.poll(() => upcoming.evaluate(node => node.getBoundingClientRect().top + scrollY)).toBeCloseTo(collapsedTop, 0)
  await section.evaluate(node => node.scrollIntoView({ block: 'start' }))
  await snap(page, 'final-unassigned-schedule-after-collapse', browserName)
})

for (const [id, field, editorName, time] of [
  [21, 'Новое время брони', 'Перенести бронь', '02:00'],
  [1, 'Новая дата брони', 'Предложить другое время', '00:00']
] as const) {
  test(`venue bookings keeps the native editor mounted during late list and thread replies (${id})`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const api = await install(page)
    await open(page)
    if (id === 1) await tab(page, /^Заявки/).click()
    const item = booking(page, id)
    await expand(page, id)
    await item.getByText(editorName, { exact: true }).click()
    const date = item.getByLabel('Новая дата брони')
    const clock = item.getByLabel('Новое время брони')
    await date.fill('2030-01-12')
    await clock.fill(time)
    const input = item.getByLabel(field)
    await input.scrollIntoViewIfNeeded()
    await input.focus()
    const identity = await input.elementHandle()
    const scroll = await page.evaluate(() => scrollY)
    const release = api.delayConversations()
    const loading = page.waitForRequest(request => request.url().includes('/support/booking-threads?'))
    try {
      await screen(page).getByRole('button', { name: 'Обновить', exact: true }).evaluate(button => (button as HTMLButtonElement).click())
      await loading
      await expect(item.getByText('Сверяем переписку…')).toBeVisible()
      expect(await identity!.evaluate(node => node === document.activeElement && node.isConnected)).toBe(true)
      await page.evaluate(() => window.visualViewport?.dispatchEvent(new Event('resize')))
      if (id === 21) api.guestMessage()
    } finally { release() }
    await expect(item.getByRole('button', { name: id === 21 ? 'Открыть переписку' : 'Написать гостю' })).toBeVisible()
    expect(await identity!.evaluate(node => node === document.activeElement && node.isConnected)).toBe(true)
    await expect(date).toHaveValue('2030-01-12')
    await expect(clock).toHaveValue(time)
    await expect(item.locator('.venue-booking-change')).toHaveAttribute('open', '')
    expect(Math.abs(await page.evaluate(() => scrollY) - scroll)).toBeLessThan(4)
    await snap(page, `final-native-editor-${id}`, browserName)
    await expand(page, id === 21 ? 22 : 2)
    await expect(item).not.toHaveAttribute('open', '')
    await expect(screen(page).locator('.venue-booking-queue-row[open]')).toHaveCount(1)
  })
}

for (const width of [320, 360, 390]) {
  test(`venue booking toast clears the bottom navigation at ${width}px`, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: 800 })
    await install(page, { dark: width !== 360 })
    await open(page)
    await tab(page, /^Заявки/).click()
    await expand(page, 1)
    const confirm = booking(page, 1).getByRole('button', { name: 'Подтвердить бронь' })
    await confirm.scrollIntoViewIfNeeded()
    await confirm.click()
    const toast = page.locator('.toast[data-visible="true"]')
    await expect(toast).toHaveText('Бронь подтверждена')
    const nav = page.getByRole('navigation', { name: 'Основная навигация' })
    const check = async () => {
      const bounds = (await toast.boundingBox())!
      const navRect = (await nav.boundingBox())!
      expect(navRect.y - (bounds.y + bounds.height)).toBeGreaterThanOrEqual(7)
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
      expect(await toast.evaluate(node => getComputedStyle(node).pointerEvents)).toBe('none')
      expect(await toast.evaluate(node => {
        const notice = node.getBoundingClientRect()
        return Array.from(document.querySelectorAll('.venue-content :is(button, a, summary, input, select, textarea)'))
          .filter(control => {
            // Chromium can return a layout rectangle for fields inside a closed <details>.
            if (!control.checkVisibility()) return false
            const r = control.getBoundingClientRect()
            return r.width && r.height && r.top < notice.bottom && r.bottom > notice.top &&
              r.left < notice.right && r.right > notice.left
          })
          .map(control => [control.tagName, control.className])
      })).toEqual([])
    }
    await check()
    await snap(page, `final-toast-${width}`, browserName)
    const arrived = booking(page, 1).getByRole('button', { name: 'Гости пришли' })
    const target = (await arrived.boundingBox())!
    expect(target.y + target.height).toBeLessThanOrEqual((await nav.boundingBox())!.y)
    await expect(arrived).toBeInViewport({ ratio: 1 })
    const originalHeight = (await toast.boundingBox())!.height
    await toast.evaluate(node => {
      node.textContent = 'Бронь подтверждена. Откройте подробности, чтобы проверить время посещения и назначенный стол.'
      document.documentElement.style.setProperty('--app-safe-bottom', '34px')
      window.scrollTo(0, document.documentElement.scrollHeight)
    })
    await expect.poll(() => toast.evaluate(node => {
      const nav = document.querySelector('.venue-owner-nav')!
      return Math.round(nav.getBoundingClientRect().top - node.getBoundingClientRect().bottom)
    })).toBe(8)
    await snap(page, `expanded-toast-${width}`, browserName)
    await check()
    expect((await toast.boundingBox())!.height).toBeGreaterThan(originalHeight)
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
    await expect(toast).toHaveCount(0)
  })
}

test('booking queue reacts to a message and staff retry survives a status refresh without duplication', async ({ page }) => {
  const api = await install(page)
  await open(page)
  await expect(booking(page, 21)).toHaveAttribute('data-unread-count', '2')
  api.guestMessage()
  await expect(booking(page, 21)).toHaveAttribute('data-unread-count', '3')
  expect(api.markReadCalls()).toBe(0)
  await expand(page, 21)
  await booking(page, 21).getByRole('button', { name: 'Открыть переписку' }).click()
  const detail = page.locator('.venue-messages-detail')
  await expect(detail).toContainText('Будем вовремя.')
  const thread = {
    threadId: 92, bookingId: 21, venueId: 1, threadType: 'BOOKING_THREAD', assigneeScope: 'VENUE',
    category: 'BOOKING', title: 'Бронь №21', status: 'OPEN', unreadCount: 0, updatedAt: asOf, lastMessageAt: asOf,
    booking: { ...visit(21, 'changed', '17:30') }
  }
  const message = { messageId: 145, threadId: 92, authorRole: 'VENUE', text: 'Стол у окна', createdAt: asOf }
  const keys: string[] = []
  await page.route('**/api/venue/1/support/threads/92/messages', route => {
    keys.push(route.request().postDataJSON().clientMessageId)
    return keys.length === 1 ? route.abort('failed') : route.fulfill({ json: { thread, message } })
  })
  const reply = detail.getByLabel('Ответ гостю')
  const send = detail.getByRole('button', { name: 'Отправить' })
  await reply.fill(message.text)
  await send.click()
  await expect(detail).toContainText('Текст сохранён')
  await page.route('**/api/venue/1/support/threads/92?*', route => route.fulfill({ json: { thread, messages: [message] } }))
  await page.route('**/api/venue/1/support/booking-threads?*', route => route.fulfill({
    json: { items: [{ bookingId: 21, status: 'WITH_THREAD', thread }] }
  }))
  await expect(detail).toContainText('предложено другое время')
  await expect(reply).toHaveValue(message.text)
  await send.click()
  await expect(reply).toHaveValue('')
  expect(keys[0]).toBeTruthy()
  expect(keys).toEqual([keys[0], keys[0]])
  await expect(detail.locator('.venue-support-messages').getByText(/Стол у окна/)).toHaveCount(1)
})
