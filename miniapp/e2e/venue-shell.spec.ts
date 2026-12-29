import { expect, test, type Page } from '@playwright/test'
import type { OperationalVisit, Seating } from '../src/shared/api/seating'
import type { OrderBatchDto, OrderQueueItemDto } from '../src/shared/api/venueDtos'
import { statsResponse } from './fixtures/venue-stats'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const tabs = ['Обзор', 'Сегодня', 'Зал', 'Заказы', 'Разделы']
const venueName = 'Микс'
const role = { OWNER: 'владелец', MANAGER: 'управляющий', STAFF: 'сотрудник' }
const activeTable = { id: 1, number: 100, hallId: 1 }
const seating: Seating = {
  id: 18, tableId: activeTable.id, visitId: 42, tableSessionId: 49, bookingId: null,
  partySize: 4, startedAt: '2026-11-09T15:00:00Z', agreedEndAt: null, revision: 1
}
const activeOrder: OrderQueueItemDto = {
  orderId: 1, batchId: 2, tableNumber: String(activeTable.number), tableLabel: String(activeTable.number),
  activeBatchesCount: 2, createdAt: dashboard.attention[1].createdAt, itemsCount: 1, status: 'new'
}
const activeVisit: OperationalVisit = {
  id: seating.visitId, bookingId: null, bookingNumber: null, guestName: null, partySize: seating.partySize,
  arrivedAt: seating.startedAt, reservedTableId: null, seating, activeOrderId: activeOrder.orderId, activeCallIds: [1]
}
const activeEvents = dashboard.attention.map(item => ({
  ...item, tableId: activeTable.id, tableNumber: activeTable.number,
  orderId: item.callId ? null : activeVisit.activeOrderId,
  batchId: item.callId ? null : Number(item.id.split(':')[1])
}))

function barrier() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { release, wait }
}

async function installFixture(page: Page, options: {
  dark?: boolean
  venueName?: string
  role?: keyof typeof role
  access?: () => Promise<number>
  dashboardStatus?: () => number
  partial?: () => boolean
  active?: boolean
  orders?: OrderQueueItemDto[]
  staffAvailability?: boolean
  soundActivation?: boolean
} = {}) {
  const userId = dashboard.userId
  const venueRole = options.role ?? 'OWNER'
  const permissions = venueRole === 'STAFF'
    ? ['BOOKING_VIEW', 'TABLE_VIEW', 'ORDER_QUEUE_VIEW', 'MENU_VIEW',
      ...(options.staffAvailability ? ['MENU_AVAILABILITY_MANAGE'] : [])]
    : dashboard.permissions
  let polls = 0
  let accessRequests = 0
  const mutations: string[] = []
  await page.addInitScript(({ userId, dark, soundActivation }) => {
    if (soundActivation) {
      localStorage.setItem(`hookah:venue-audio:v1:${JSON.stringify([location.origin, userId])}`, JSON.stringify({ enabled: true, volume: .5 }))
      class BlockedAudio {
        state = 'suspended'
        async resume() { throw new Error('Autoplay blocked in this fixture') }
        async close() { this.state = 'closed' }
      }
      Object.assign(window, { AudioContext: BlockedAudio })
    }
    const subscriptions = new Map<string, Set<() => void>>()
    const backHandlers = new Set<() => void>()
    const backButton = {
      show() { document.documentElement.dataset.tgBack = 'visible' },
      hide() { document.documentElement.dataset.tgBack = 'hidden' },
      onClick: (fn: () => void) => backHandlers.add(fn), offClick: (fn: () => void) => backHandlers.delete(fn) }
    Object.assign(window, {
      Telegram: { WebApp: {
        initData: 'synthetic', initDataUnsafe: { user: { id: userId } },
        colorScheme: dark ? 'dark' : 'light', themeParams: {}, ready() {}, expand() {}, BackButton: backButton,
        onEvent(name: string, fn: () => void) {
          if (!subscriptions.has(name)) subscriptions.set(name, new Set())
          subscriptions.get(name)?.add(fn)
        },
        offEvent: (name: string, fn: () => void) => subscriptions.get(name)?.delete(fn)
      } },
      venueShellBack: () => { for (const handle of backHandlers) handle() },
      venueShellActivatedListeners: () => subscriptions.get('activated')?.size ?? 0
    })
  }, { userId, dark: options.dark === true, soundActivation: options.soundActivation === true })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: userId }, expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600
    } })
    if (path === '/api/platform/me') return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
    if (path === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (route.request().method() !== 'GET') mutations.push(path)
    if (path === '/api/venue/me') {
      accessRequests++
      const status = await options.access?.() ?? 200
      if (status >= 400) return route.fulfill({ status, json: { error: { code: status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE' } } })
      return route.fulfill({ json: { userId, venues: status === 204 ? [] : [1, 2].map(venueId => ({
        venueId, venueName: venueId === 1 ? options.venueName ?? venueName : 'Другое заведение',
        role: venueRole, venueCity: 'Москва', venueStatus: 'PUBLISHED', permissions
      })) } })
    }
    if (path === '/api/venue/1/dashboard') {
      polls++
      const status = options.dashboardStatus?.() ?? 200
      if (status !== 200) return route.fulfill({ status, json: { error: { code: 'UNAVAILABLE' } } })
      const attentionComplete = !options.partial?.()
      const attention = attentionComplete ? (options.active ? activeEvents : [])
        : Array.from({ length: 256 }, (_, i) => ({ ...dashboard.attention[0], id: `batch:${i + 1}` }))
      return route.fulfill({ json: { ...dashboard, role: venueRole, permissions, attention,
        occupiedTables: options.active ? 1 : 0, activeOrders: options.active ? 1 : 0, activeTables: 4,
        attentionComplete, attentionTotalAtLeast: attentionComplete ? attention.length : 257 } })
    }
    if (path === '/api/venue/1/hall') return route.fulfill({ json: {
      venueId: 1, timezone: 'Europe/Moscow',
      rules: { usePlan: false, guestTableChoice: false },
      halls: [{ id: 1, name: 'Основной зал', active: true }],
      tables: [1, 2, 3, 4].map(id => {
        const placement = options.active && id === activeTable.id ? activeVisit.seating : null
        return { id, hallId: activeTable.hallId, number: activeTable.number + id - activeTable.id,
          capacity: 4, active: true, state: placement ? 'OCCUPIED' : 'FREE', seating: placement }
      }),
      bookings: [], visits: options.active ? [activeVisit] : []
    } })
    if (path === '/api/venue/1/support/booking-threads') {
      return route.fulfill({ json: { items: [{ bookingId: 7, status: 'NO_THREAD', thread: null }] } })
    }
    if (path === '/api/venue/bookings') {
      return route.fulfill({ json: { items: [{
        bookingId: 7, bookingNumber: 7, scheduledAt: '2030-01-10T16:00:00Z',
        scheduledLocalDate: '2030-01-10', scheduledLocalTime: '19:00', partySize: 2,
        status: 'confirmed', guestDisplayName: 'Дмитрий'
      }], page: { venueToday: '2030-01-10', asOf: '2030-01-10T11:00:00Z', pendingCount: 0 } } })
    }
    if (path === '/api/venue/orders/queue') return route.fulfill({
      json: { items: options.orders ?? (options.active ? [activeOrder] : []), nextCursor: null }
    })
    if (path.includes('/staff-calls') || path.endsWith('/calls')) return route.fulfill({ json: { items: options.active ? [{
      id: activeVisit.activeCallIds[0], tableId: activeTable.id, tableNumber: activeTable.number,
      status: 'NEW', createdAt: activeEvents[2].createdAt
    }] : [] } })
    return route.fulfill({ json: { items: [], unreadCount: 0 } })
  })
  return { polls: () => polls, accessRequests: () => accessRequests, mutations }
}

const open = (page: Page) => page.goto('?mode=home&entry=venue&venueId=1#/dashboard')
const nav = (page: Page) => page.getByRole('navigation', { name: 'Основная навигация' })
const tab = (page: Page, name: string) => nav(page).getByRole('button', { name, exact: true })
const audio = (page: Page) => page.getByRole('button', { name: /^События и звук\./ })

function queueBatch(batchId: number, createdAt: string, name: string, comment?: string | null): OrderBatchDto {
  return {
    batchId, createdAt, updatedAt: createdAt, comment, status: 'new', source: 'MINIAPP', promotionDiscounts: [],
    items: [{ batchItemId: batchId + 100, itemId: batchId + 200, name, qty: 1, itemStatus: 'active',
      currency: 'RUB', lineGrossMinor: 25000, linePayableMinor: 25000, manualDiscountMinor: 0, promoDiscountMinor: 0, isExcluded: false }]
  }
}

for (const scenario of [
  { width: 360, height: 800, timezoneId: 'Asia/Yekaterinburg', times: ['09.11.2026, 20:10', '09.11.2026, 04:45'] },
  { width: 390, height: 844, timezoneId: 'America/Los_Angeles', times: ['09.11.2026, 07:10', '08.11.2026, 15:45'] }
]) {
  test.describe(`order queue at ${scenario.width}px`, () => {
    test.use({ viewport: { width: scenario.width, height: scenario.height }, timezoneId: scenario.timezoneId, locale: 'en-US' })

    test('opens regular and long cards with readable actions and localized creation time', async ({ page }, info) => {
      const longOrder = { ...activeOrder, orderId: 2, batchId: 3, createdAt: '2026-11-08T23:45:00Z',
        tableNumber: '103', tableLabel: '103 у большого окна в дальнем зале',
        comment: 'Гости попросили подавать позиции по готовности и оставить место для подарка. ' +
          'КодПожеланияБезПробелов'.repeat(4) }
      const orders = [activeOrder, longOrder]
      const details = [
        { order: activeOrder, tableId: activeTable.id, batches: [
          queueBatch(1, dashboard.attention[0].createdAt, 'Чай'),
          queueBatch(activeOrder.batchId, activeOrder.createdAt, 'Лимонад')
        ] },
        { order: longOrder, tableId: 4, batches: [
          queueBatch(4, '2026-11-08T23:40:00Z', 'Вода'),
          queueBatch(longOrder.batchId, longOrder.createdAt, 'Морс', longOrder.comment)
        ] }
      ]
      await installFixture(page, { dark: true, orders })
      const opened: number[] = []
      await page.route(url => /^\/api\/venue\/orders\/[12]$/.test(url.pathname), route => {
        const url = new URL(route.request().url())
        const orderId = Number(url.pathname.split('/').at(-1))
        expect(url.searchParams.get('venueId')).toBe('1')
        opened.push(orderId)
        const { order, tableId, batches } = details.find(entry => entry.order.orderId === orderId)!
        const total = batches.reduce((sum, batch) => sum + batch.items[0].linePayableMinor, 0)
        return route.fulfill({ json: { order: {
          orderId, venueId: 1, tableId, tableNumber: order.tableNumber, tableLabel: order.tableLabel,
          createdAt: batches[0].createdAt, updatedAt: order.createdAt, status: order.status, supportsBatchActions: true, batches,
          bill: { currency: 'RUB', grossTotalMinor: total, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
            loyaltyDiscountTotalMinor: 0, excludedTotalMinor: 0, canceledTotalMinor: 0, rejectedTotalMinor: 0,
            finalPayableTotalMinor: total, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
        } } })
      })
      await page.goto('?mode=home&entry=venue&venueId=1#/orders')
      const rowFor = (orderId: number) => page.locator('.venue-order-row').filter({ hasText: `Заказ №${orderId}` })
      for (const [index, order] of orders.entries()) {
        const row = rowFor(order.orderId)
        await expect(row.locator('time')).toHaveText(scenario.times[index])
        await expect(row.locator('time')).toHaveAttribute('datetime', order.createdAt)
        const action = row.getByRole('button', { name: 'Открыть', exact: true })
        const geometry = await action.evaluate(button => {
          const card = button.closest('.venue-order-row')!
          return { coversRow: button.contains(card.querySelector('.venue-order-meta')),
            fits: card.scrollWidth <= card.clientWidth, target: button.getBoundingClientRect().height }
        })
        expect(geometry).toMatchObject({ coversRow: true, fits: true })
        expect(geometry.target).toBeGreaterThanOrEqual(44)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(scenario.width)
      await page.screenshot({ scale: 'css', path: info.outputPath(`orders-${scenario.width}.png`) })
      if (scenario.width === 360) {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        const action = rowFor(longOrder.orderId).getByRole('button', { name: 'Открыть', exact: true })
        const box = (await action.boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual((await nav(page).boundingBox())!.y)
        await page.screenshot({ scale: 'css', path: info.outputPath('orders-360-scrolled.png') })
      }
      for (const { order, tableId, batches } of details) {
        await rowFor(order.orderId).getByRole('button', { name: 'Открыть', exact: true }).click()
        await expect(page).toHaveURL(url => url.hash === `#/order/${order.orderId}?batchId=${order.batchId}`)
        await expect(page.getByRole('heading', { name: `Заказ №${order.orderId}`, exact: true })).toBeVisible()
        await expect(page.locator('.order-batch')).toHaveCount(batches.length)
        const selected = page.locator('.order-batch[data-highlighted="true"]')
        await expect(selected).toHaveAttribute('data-batch-id', String(order.batchId))
        await expect(selected).toContainText('Выбранная отправка')
        await expect(selected).toBeFocused()
        await expect(page.getByRole('link', { name: 'Открыть стол и расчёт' })).toHaveAttribute(
          'href', `#/hall?work=table&tableVenue=1&tableId=${tableId}&focusOrder=${order.orderId}&focusBatch=${order.batchId}`
        )
        await tab(page, 'Заказы').click()
        await expect(rowFor(order.orderId)).toBeVisible()
      }
      expect(opened).toEqual([1, 2])
    })
  })
}

for (const dark of [true, false]) {
  test(`venue shell keeps the same header and navigation on all five tabs and bookings (${dark ? 'dark' : 'light'})`, async ({ page }, info) => {
    await page.setViewportSize(dark ? { width: 390, height: 844 } : { width: 360, height: 800 })
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
    const fixture = await installFixture(page, { dark, active: dark })
    await open(page)
    await expect(audio(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: venueName, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Посадить гостей', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Столы', exact: true })).toBeVisible()
    if (!dark) await expect(page.getByText('Новых обращений нет', { exact: true })).toBeVisible()
    else {
      await expect(page.getByRole('heading', { name: 'Ожидают действия · 3' })).toBeVisible()
      const table = page.locator(`[data-home-table="${activeTable.id}"]`)
      await expect(table).toContainText('Занят')
      await expect(table.getByText(`${activeVisit.partySize} гостя · с 18:00`, { exact: true })).toBeVisible()
      await expect(table.getByRole('link', { name: 'Открыть стол · Стол №100' })).toBeVisible()
      await expect(table).toContainText('Новые позиции · 2 отправки')
      for (const id of [1, 2]) {
        await expect(page.locator(`[data-work-event="batch:${id}"]`)).toHaveAttribute(
          'href', `#/hall?work=table&tableVenue=1&tableId=${activeTable.id}&workVisitId=${activeVisit.id}&focusOrder=${activeOrder.orderId}&focusBatch=${id}&orderEvent=1&homeVenue=1`
        )
      }
      await expect(page.locator('[data-work-event="call:1"]')).toHaveAttribute('href', '#/calls?callId=1&homeVenue=1')
    }
    const header = page.locator('.venue-header')
    const initialBox = (await header.boundingBox())!
    const launcher = await audio(page).elementHandle()
    const layout = (await nav(page).boundingBox())!
    const initialPolls = fixture.polls()
    for (const [index, name] of ['Сегодня', 'Обзор', 'Зал', 'Брони', 'Заказы', 'Разделы'].entries()) {
      if (name === 'Брони') {
        await tab(page, 'Разделы').click()
        await page.locator('.venue-owner-more').getByRole('link', { name: 'Брони', exact: true }).click()
      } else if (index) await tab(page, name).click()
      await expect(tab(page, name === 'Брони' ? 'Разделы' : name)).toHaveAttribute('aria-current', 'page')
      await expect(nav(page).getByRole('button')).toHaveCount(tabs.length)
      for (const [position, label] of tabs.entries()) await expect(nav(page).getByRole('button').nth(position)).toHaveAccessibleName(label)
      await expect(page.getByRole('navigation', { name: 'Режим приложения' })).toBeVisible()
      await expect(page.locator('.venue-alert-status')).toBeHidden()
      expect(await audio(page).evaluate((node, old) => node === old, launcher)).toBe(true)
      expect((await header.boundingBox())!.height).toBeCloseTo(initialBox.height, 0)
      expect((await nav(page).boundingBox())!.height).toBeCloseTo(layout.height, 0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(dark ? 390 : 360)
      if (name === 'Брони') {
        const booking = page.locator('.venue-booking-card[data-booking-id="7"]')
        await expect(booking).toBeInViewport()
        await expect(page.getByRole('link', { name: 'Новая бронь', exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: '← Назад', exact: true })).toHaveCount(0)
        await expect(page.getByRole('button', { name: 'Ждём гостей', exact: true })).toHaveAttribute('aria-pressed', 'true')
      }
      if (name === 'Заказы') {
        await expect(page.getByRole('combobox', { name: 'Статус' })).toBeInViewport()
        await expect(page.getByRole('combobox', { name: 'Статус' })).toHaveValue('all')
        if (dark) {
          const row = page.locator('.venue-order-row').filter({ hasText: `Заказ №${activeOrder.orderId}` })
          await expect(row).toBeInViewport()
          await expect(row).toContainText(`Стол №${activeTable.number}`)
          await expect(row).toContainText(`Отправок: ${activeOrder.activeBatchesCount}`)
        } else await expect(page.getByText('Очередь пуста.', { exact: true })).toBeInViewport()
      }
      if (name === 'Разделы') {
        const links = page.locator('.venue-owner-more').getByRole('link')
        await expect(links.filter({ hasText: 'Учёт смены' })).toBeVisible()
        await expect(links.filter({ hasText: 'Меню и цены' })).toBeVisible()
        await expect(links.filter({ hasText: /^Зал$|Рабочий зал/ })).toHaveCount(0)
        await expect(tab(page, 'Зал')).toBeVisible()
        await expect(page.locator('.venue-owner-more').getByRole('link', { name: 'Столы и QR' })).toBeVisible()
      }
      if (index > 0) await expect(tab(page, 'Сегодня')).toHaveAccessibleDescription(
        `Ожидают действия во всём заведении: ${dark ? 3 : 0}`
      )
      await page.screenshot({ scale: 'css', path: info.outputPath(`${dark ? '390-dark' : '360-light'}-${index + 1}.png`) })
    }
    const lastLink = page.locator('.venue-owner-more a').last()
    await lastLink.scrollIntoViewIfNeeded()
    expect((await lastLink.boundingBox())!.y + (await lastLink.boundingBox())!.height).toBeLessThanOrEqual((await nav(page).boundingBox())!.y)
    expect(fixture.mutations).toEqual([])
    expect(await page.evaluate(() => (window as unknown as { venueShellActivatedListeners: () => number }).venueShellActivatedListeners())).toBe(1)
    // No immediate extra dashboard request on tab changes. The 15-second poll stays active.
    expect(fixture.polls()).toBe(initialPolls)
  })
}

const callTime = '2026-11-09T15:10:43Z'
const activeCall = (id: number) => ({
  id, tableNumber: id + 100, reason: 'COME', reasonLabel: 'Консультация', createdAt: callTime,
  status: 'NEW', statusLabel: 'Новый'
})

async function openCalls(page: Page) {
  await open(page)
  await expect(tab(page, 'Сегодня')).toBeVisible()
  if ((page.viewportSize()?.width ?? 390) >= 1100) await tab(page, 'Вызовы').click()
  else {
    await tab(page, 'Разделы').click()
    await page.locator('.venue-owner-more').getByRole('link', { name: 'Вызовы персонала', exact: true }).click()
  }
}

for (const deniedAt of ['ack', 'refresh']) {
  test(`venue calls clear loaded and pending history on denied ${deniedAt}`, async ({ page, browserName }, info) => {
    await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 360, height: 844 })
    await installFixture(page, { role: 'MANAGER', dark: browserName === 'webkit' })
    let denied = false
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    let reads = 0
    await page.route('**/api/venue/1/staff-calls**', async route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith('/history')) {
        reads++
        if (reads === 1) return route.fulfill({ json: { items: [{
          ...activeCall(2), status: 'DONE', statusLabel: 'Выполнен', completedAt: callTime,
          completedBy: 'Тестовый исполнитель', finishKind: 'OPERATOR'
        }], nextCursor: `${callTime}|2` } })
        await pending
        return route.fulfill({ json: { items: [{
          ...activeCall(1), status: 'DONE', statusLabel: 'Выполнен', completedAt: callTime,
          completedBy: 'Поздний ответ', finishKind: 'OPERATOR'
        }] } }).catch(() => {})
      }
      if (denied) {
        expect(route.request().method()).toBe(deniedAt === 'ack' ? 'POST' : 'GET')
        return route.fulfill(deniedAt === 'ack'
          ? { status: 403, json: { error: { code: 'FORBIDDEN' } } }
          : { status: 401, json: { error: { code: 'UNAUTHORIZED' } } })
      }
      return route.fulfill({ json: { items: [activeCall(3)] } })
    })
    await openCalls(page)
    const history = page.locator('.venue-call-history')
    await history.locator('summary').click()
    await expect(history).toContainText('Тестовый исполнитель')
    const more = history.getByRole('button', { name: 'Показать ещё', exact: true })
    await more.click()
    await expect.poll(() => reads).toBe(2)
    denied = true
    const name = deniedAt === 'ack' ? 'Принять' : 'Обновить'
    await page.locator('.venue-calls').getByRole('button', { name, exact: true }).click()
    await expect(history).toContainText('после проверки доступа')
    release()
    await expect(page.locator('.venue-call-card')).toHaveCount(0)
    await expect(history).not.toContainText(/Тестовый исполнитель|Поздний ответ/)
    await expect(page.getByText(/Результат не подтверждён/)).toHaveCount(0)
    await expect(more).toBeHidden()
    await expect(history.getByRole('button', { name: 'Обновить историю' })).toBeEnabled()
    if (deniedAt === 'ack') await page.screenshot({ path: info.outputPath('calls-denied.png'), scale: 'css' })
  })
}

test('venue calls cannot accept a previous account call with the replacement session', async ({ page }) => {
  await installFixture(page, { role: 'MANAGER' })
  const writes: string[] = []
  await page.route('**/api/venue/1/staff-calls**', route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().headers().authorization)
      return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    }
    return route.fulfill({ json: { items: [activeCall(3)] } })
  })
  await openCalls(page)
  await page.getByRole('button', { name: 'Принять', exact: true }).evaluate(button => {
    const app = (window as any).Telegram.WebApp
    const userId = app.initDataUnsafe.user.id + 1
    app.initDataUnsafe.user = { id: userId }
    app.initData = new URLSearchParams({ user: JSON.stringify({ id: userId }), hash: 'test' }).toString()
    sessionStorage.setItem('hookah_session_token:' + location.host + ':user:' + userId,
      JSON.stringify({ userId, token: 'replacement', expiresAtEpochSeconds: 4102444800 }))
    sessionStorage.setItem('hookah_authenticated_session_actor', String(userId))
    ;(button as HTMLButtonElement).click()
  })
  await expect(page.locator('[data-call-id]')).toHaveCount(0)
  expect(writes).toEqual([])
  await expect(page.getByText(/Аккаунт изменился/)).toBeVisible()
})

test('venue calls ignore a late ACK denial after a history reauthentication', async ({ page }) => {
  await installFixture(page, { role: 'MANAGER' })
  const ack = barrier()
  let reads = 0
  const denied = { status: 401, json: { error: { code: 'UNAUTHORIZED' } } }
  await page.route('**/api/venue/1/staff-calls**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/ack')) {
      await ack.wait
      return route.fulfill(denied)
    }
    if (path.endsWith('/history')) {
      if (++reads === 1) return route.fulfill(denied)
      return route.fulfill({ json: { items: [] } })
    }
    return route.fulfill({ json: { items: [activeCall(3)] } })
  })
  await openCalls(page)
  const refresh = page.locator('.venue-call-toolbar').getByRole('button', { name: 'Обновить' })
  const started = page.waitForRequest('**/staff-calls/3/ack')
  await page.getByRole('button', { name: 'Принять', exact: true }).click()
  await started
  let authorizations = 0
  await page.route('**/api/auth/telegram', route => route.fulfill({ json: {
    token: `fresh-${++authorizations}`, user: { telegramUserId: dashboard.userId }, expiresAtEpochSeconds: 4102444800
  } }))
  const history = page.locator('.venue-call-history')
  await history.locator('summary').click()
  await expect(history).toContainText('Обновите доступ')
  await expect(page.locator('[data-call-id]')).toHaveCount(0)
  await history.getByRole('button', { name: 'Обновить историю' }).click()
  await expect(history).toContainText('за 7 дней нет')
  expect(authorizations).toBe(1)
  ack.release()
  await expect(refresh).toBeEnabled()
  const next = page.waitForRequest('**/staff-calls?limit=50')
  await refresh.click()
  expect((await next).headers().authorization).toBe('Bearer fresh-1')
  expect(authorizations).toBe(1)
})

test('venue calls continue beyond 50 and keep the later page when accepting a call', async ({ page, browserName }, info) => {
  await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 360, height: 844 })
  await installFixture(page, { role: 'MANAGER', dark: browserName === 'webkit' })
  const items = Array.from({ length: 51 }, (_, index) => activeCall(51 - index))
  const cursor = `${callTime}|2`
  let accepted = false
  await page.route('**/api/venue/1/staff-calls**', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'POST') {
      expect(url.pathname).toBe('/api/venue/1/staff-calls/1/ack')
      expect(accepted).toBe(false)
      accepted = true
      items[50] = { ...items[50], status: 'ACK', statusLabel: 'В работе' }
      return route.fulfill({ json: { applied: true, call: items[50] } })
    }
    expect(url.searchParams.get('limit')).toBe('50')
    if (url.searchParams.has('before')) {
      expect(url.searchParams.get('before')).toBe(cursor)
      return route.fulfill({ json: { items: items.slice(50), nextCursor: null } })
    }
    return route.fulfill({ json: { items: items.slice(0, 50), nextCursor: cursor } })
  })
  await openCalls(page)
  const rows = page.locator('[data-call-id]')
  const next = page.getByRole('button', { name: 'Показать ещё вызовы', exact: true })
  await expect(rows).toHaveCount(50)
  await next.scrollIntoViewIfNeeded()
  await expect(next).toBeInViewport()
  await page.screenshot({ path: info.outputPath('calls-more.png'), scale: 'css' })
  await next.click()
  await expect(rows).toHaveCount(51)
  await expect(next).toBeHidden()
  const last = page.locator('[data-call-id="1"]')
  await expect(last).toBeFocused()
  await last.getByRole('button', { name: 'Принять' }).click()
  await expect(last.getByRole('button', { name: 'Завершить вызов' })).toBeVisible()
  await expect(rows).toHaveCount(51)
  expect(await rows.evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('data-call-id'))))).toEqual(items.map(item => item.id))
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const stage of ['entry', 'venue'] as const) {
  test(`venue launch ignores a late 401 from the previous account during ${stage}`, async ({ page }) => {
    const userId = dashboard.userId + 1
    await installFixture(page)
    let checks = 0
    await page.route('**/api/venue/me', async route => {
      if (++checks === 1 && stage === 'venue') return route.fallback()
      await page.evaluate(userId => {
        const app = (window as any).Telegram.WebApp
        app.initDataUnsafe.user = { id: userId }
        app.initData = new URLSearchParams({ user: JSON.stringify({ id: userId }), hash: 'test' }).toString()
        sessionStorage.setItem('hookah_session_token:' + location.host + ':user:' + userId,
          JSON.stringify({ userId, token: 'replacement', expiresAtEpochSeconds: 4102444800 }))
        sessionStorage.setItem('hookah_authenticated_session_actor', String(userId))
      }, userId)
      await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED' } } })
    })
    await open(page)
    await expect(page.getByText(stage === 'entry' ? /Не удалось проверить доступ или посещение/ : /Аккаунт изменился/)).toBeVisible()
    await expect(page.getByRole('heading', { name: venueName, exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => sessionStorage.getItem('hookah_authenticated_session_actor'))).toBe(String(userId))
    expect(await page.evaluate(id => JSON.parse(sessionStorage.getItem(
      'hookah_session_token:' + location.host + ':user:' + id) ?? '{}').token, userId)).toBe('replacement')
    expect(checks).toBe(stage === 'entry' ? 1 : 2)
  })
}

test('venue launch keeps private data out of both delayed access frames', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const entryGate = barrier()
  const shellGate = barrier()
  let seen = 0
  const fixture = await installFixture(page, { dark: true, access: async () => {
    await (++seen === 1 ? entryGate.wait : shellGate.wait)
    return 200
  } })
  await open(page)
  await expect.poll(fixture.accessRequests).toBe(1)
  await page.screenshot({ scale: 'css', path: info.outputPath('01-checking-entry.png') })
  entryGate.release()
  await expect.poll(fixture.accessRequests).toBe(2)
  await page.screenshot({ scale: 'css', path: info.outputPath('02-checking-access.png') })
  const duringCheck = {
    oldNavVisible: await page.getByRole('navigation', { name: 'Разделы заведения' }).isVisible(),
    falseSelection: await page.getByText(/Выберите заведение/).isVisible(),
    privateName: await page.getByRole('heading', { name: venueName, exact: true }).isVisible()
  }
  shellGate.release()
  await expect(page.getByRole('heading', { name: venueName, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Посадить гостей' })).toBeVisible()
  await expect(page.getByText('Новых обращений нет')).toBeVisible()
  await page.screenshot({ scale: 'css', path: info.outputPath('03-ready.png') })
  expect(duringCheck).toEqual({ oldNavVisible: false, falseSelection: false, privateName: false })
})

test('venue access distinguishes an empty membership, denied venue and retryable request', async ({ page }) => {
  let status = 503
  await installFixture(page, { access: async () => status })
  await page.goto('?mode=venue#/bookings')
  await expect(page.locator('.venue-error')).toBeVisible()
  await expect(nav(page)).toBeHidden()
  await expect(page.getByText(/Выберите заведение/)).toHaveCount(0)
  status = 204
  await page.locator('.venue-error').getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('heading', { name: 'Доступных заведений нет' })).toBeVisible()
  await page.goto('?mode=venue&venueId=99#/bookings')
  await expect(page.getByRole('heading', { name: 'Нет доступа к заведению' })).toBeVisible()
  status = 200
  await page.getByRole('button', { name: 'Обновить доступ', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Брони' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(tab(page, 'Разделы')).toHaveAttribute('aria-current', 'page')
  await expect(tab(page, 'Брони')).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(tab(page, 'Брони')).toHaveAttribute('aria-current', 'page')
})

test('venue shell wraps a long name and reports partial or stale venue events separately from booking filters', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 800 })
  let partial = true
  let status = 200
  const longName = 'Кальянная с действительно длинным названием'
  await installFixture(page, { dark: true, active: true, venueName: longName, soundActivation: true,
    dashboardStatus: () => status, partial: () => partial })
  await open(page)
  await tab(page, 'Разделы').click()
  await page.locator('.venue-owner-more').getByRole('link', { name: 'Брони', exact: true }).click()
  await expect(tab(page, 'Сегодня')).toHaveAccessibleDescription('Неполные данные о событиях всего заведения. Известно: 257')
  await expect(page.locator('.venue-alert-status')).toContainText('Список событий неполный')
  await expect(page.getByRole('button', { name: 'Ждём гостей', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const header = page.locator('.venue-header')
  const name = await header.getByRole('heading', { name: longName }).boundingBox()
  const modes = await header.getByRole('navigation').boundingBox()
  await expect(audio(page)).toHaveAccessibleName('События и звук. Разрешить звук')
  const sound = await audio(page).boundingBox()
  expect(name!.x + name!.width).toBeLessThanOrEqual(modes!.x)
  expect(modes!.x + modes!.width).toBeLessThanOrEqual(sound!.x + 1)
  await page.screenshot({ scale: 'css', path: info.outputPath('360-warning-long-title.png') })
  status = 503
  await audio(page).click()
  await page.getByRole('button', { name: 'Обновить события', exact: true }).click()
  await expect(tab(page, 'Сегодня')).toHaveAccessibleDescription('События всего заведения: данные пока недоступны')
  await page.getByRole('button', { name: 'Закрыть задачи', exact: true }).click()
  await expect(page.locator('.venue-alert-status')).toContainText('Нет связи')
  partial = false
  status = 200
  await audio(page).click()
  await page.getByRole('button', { name: 'Обновить события', exact: true }).click()
  await expect(tab(page, 'Сегодня')).toHaveAccessibleDescription('Ожидают действия во всём заведении: 3')
})

for (const actor of ['MANAGER', 'STAFF'] as const) {
  test(`venue shell retains ${actor} work and settings boundaries`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await installFixture(page, { role: actor })
    await open(page)
    await expect(page.locator('.venue-access-state')).toContainText(role[actor])
    await tab(page, 'Разделы').click()
    await expect(tab(page, 'Зал')).toBeVisible()
    await expect(tab(page, 'Брони')).toBeVisible()
    await expect(page.locator('.venue-owner-more').getByRole('link', { name: /^Брони$|^Зал$/ })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Меню и цены' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Столы и QR' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Подписка', exact: true })).toHaveCount(0)
    if (actor === 'STAFF') {
      await expect(page.getByRole('link', { name: 'Настройки заведения', exact: true })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Команда', exact: true })).toHaveCount(0)
      await page.locator('.venue-owner-more summary').getByText('Мои заведения', { exact: true }).click()
      await expect(page.getByRole('button', { name: 'Другое заведение' })).toBeVisible()
    } else await expect(page.getByRole('link', { name: 'Настройки заведения' })).toBeVisible()
  })
}

test('wide order queue restores scrolling across resizing and respects a return to the first row', async ({ page }) => {
  const orders = Array.from({ length: 30 }, (_, i) => ({
    ...activeOrder, orderId: i + 1, batchId: i + 2, tableLabel: String(i + 100),
    createdAt: new Date(Date.parse(activeOrder.createdAt) - i * 60000).toISOString()
  }))
  await installFixture(page, { orders, role: 'STAFF' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.route('**/api/venue/orders/1?*', route => route.fulfill({ json: { order: {
    ...activeOrder, venueId: 1, tableId: 1, updatedAt: activeOrder.createdAt,
    supportsBatchActions: true, batches: [queueBatch(2, activeOrder.createdAt, 'Чай')],
    bill: { currency: 'RUB', grossTotalMinor: 25000, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
      loyaltyDiscountTotalMinor: 0, excludedTotalMinor: 0, canceledTotalMinor: 0, rejectedTotalMinor: 0,
      finalPayableTotalMinor: 25000, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
  } } }))
  await page.goto('?mode=venue&venueId=1#/order/1?batchId=2')
  const list = page.locator('.queue-pane .venue-orders-list')
  const position = () => list.evaluate(node => node.scrollTop)
  await expect(list.locator('.venue-order-row')).toHaveCount(30)
  await list.evaluate(node => { node.scrollTop = 430 })
  await expect.poll(position).toBe(430)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(list).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect.poll(position).toBe(430)
  await list.evaluate(node => { node.scrollTop = 0 })
  const refreshed = page.waitForResponse(response => response.url().includes('/orders/queue?'))
  await page.locator('.queue-pane').getByRole('button', { name: 'Обновить' }).click()
  await refreshed
  await expect(page.locator('.queue-pane button[aria-busy=true]')).toHaveCount(0)
  expect(await position()).toBe(0)
})

test('native back is resolved after checking the owner on a direct route', async ({ page }) => {
  await installFixture(page, { role: 'OWNER' })
  await page.route('**/api/venue/1/stats/v1?*', r => r.fulfill({ json: statsResponse(new URL(r.request().url())) }))
  await page.goto('?mode=venue&venueId=1#/overview')
  await expect(page.locator('.venue-overview')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-tg-back', 'hidden')
  await page.goto('?mode=venue&venueId=1&entry=test#/dashboard')
  await expect(page.locator('.work-today-top')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-tg-back', 'visible')
  await page.evaluate(() => (window as unknown as { venueShellBack(): void }).venueShellBack())
  await expect(page).toHaveURL(/#\/overview$/)
  await expect(page.locator('html')).toHaveAttribute('data-tg-back', 'hidden')
})

async function stopListMenu(page: Page, writes: string[]) {
  await page.route('**/api/venue/menu**', r => {
    if (r.request().method() !== 'GET') writes.push(r.request().method())
    return r.fulfill({ json: { venueId: 1, categories: [{
      id: 1, name: 'Напитки', categoryType: 'DRINK', sortOrder: 0,
      items: Array.from({ length: 6 }, (_, index) => ({
        id: index + 1, categoryId: 1, name: `Напиток ${index + 1}`, effectiveItemType: 'DRINK',
        priceMinor: 35000, currency: 'RUB', isAvailable: index === 5, sortOrder: index, options: []
      }))
    }] } })
  })
}

test('today separates seating, expected bookings, active calls and stop-list without writing on entry', async ({ page }) => {
  await installFixture(page, { role: 'MANAGER' })
  const writes: string[] = []
  await page.route('**/api/venue/1/dashboard?*', r => r.fulfill({ json: {
    ...dashboard, role: 'MANAGER', attention: [], attentionTotalAtLeast: 0, callsInWork: 2,
    occupiedTables: 3, bookingsUpcoming: 4, bookingsPending: 0, unavailableItems: 5, activeOrders: 1
  } }))
  await stopListMenu(page, writes)
  await page.goto('?mode=venue&venueId=1#/dashboard')
  const service = page.locator('.work-service')
  for (const [label, value] of [['Столы с посадкой', '3'], ['Предстоящие брони', '4'],
    ['Вызовы в работе', '2'], ['Стоп-лист · позиции', '5'], ['Активные заказы', '1']]) {
    await expect(service.locator('a').filter({ hasText: label }).locator('strong')).toHaveText(value)
  }
  await service.locator('a').filter({ hasText: 'Стоп-лист' }).click()
  await expect(page.getByRole('button', { name: 'Нет в наличии', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('switch', { name: /^Позиция Напиток/ })).toHaveCount(5)
  await expect(page.getByRole('switch', { name: /^Позиция Напиток 6/ })).toHaveCount(0)
  expect(writes).toEqual([])
})

for (const canChange of [false, true]) {
  test(`staff sees the actual stop-list without bulk editing, availability permission ${canChange}`, async ({ page }) => {
    await installFixture(page, { role: 'STAFF', staffAvailability: canChange })
    const writes: string[] = []
    await stopListMenu(page, writes)
    await page.route('**/api/venue/1/dashboard?*', r => r.fulfill({ json: {
      ...dashboard, role: 'STAFF', attention: [], attentionTotalAtLeast: 0, unavailableItems: 5,
      permissions: ['BOOKING_VIEW', 'TABLE_VIEW', 'ORDER_QUEUE_VIEW', 'MENU_VIEW',
        ...(canChange ? ['MENU_AVAILABILITY_MANAGE'] : [])]
    } }))
    await page.goto('?mode=venue&venueId=1#/dashboard')
    await page.locator('.work-service a').filter({ hasText: 'Стоп-лист' }).click()
    const names = page.getByRole('heading', { name: /^Напиток / })
    await expect(names).toHaveCount(5)
    await expect(names.first()).toBeVisible()
    const controls = page.getByRole('checkbox', { name: /^В наличии:/ })
    await expect(controls).toHaveCount(canChange ? 5 : 0)
    if (canChange) await expect(controls.first()).not.toBeChecked()
    await expect(page.locator('.venue-menu-item-info .menu-item-badge', { hasText: 'Стоп-лист' })).toHaveCount(5)
    await expect(page.getByText('Проверка меню перед сменой')).toHaveCount(0)
    await page.getByRole('button', { name: 'Показать всё меню' }).click()
    await expect(names).toHaveCount(6)
    expect(writes).toEqual([])
  })
}

test('today matches authorized batch and call summaries, groups reads, preserves the filter and ignores a late list', async ({ page }) => {
  await page.clock.install()
  await installFixture(page, { role: 'MANAGER', active: true })
  let reads = 0, calls = 0, dashboards = 0, singleReads = 0
  let batch = 2
  const late = barrier()
  await page.route('**/api/venue/1/dashboard?*', route => {
    dashboards++
    const attention = activeEvents.map(item => item.batchId === 2 ? { ...item, batchId: batch, id: `batch:${batch}` } : item)
    return route.fulfill({ json: { ...dashboard, role: 'MANAGER', attention, refreshedAt: '2026-11-09T15:18:45Z' } })
  })
  await page.route(url => /^\/api\/venue\/orders\/\d+/.test(url.pathname), route => {
    singleReads++
    return route.abort()
  })
  await page.route('**/api/venue/orders/queue?*', async route => {
    const params = new URL(route.request().url()).searchParams
    expect(params.get('status')).toBe('new')
    expect(params.get('venueId')).toBe('1')
    const current = batch
    ++reads
    if (current === 3) await late.wait
    return route.fulfill({ json: { items: [
      { ...activeOrder, batchId: 1, orderId: 99, comment: 'Другой заказ' },
      { ...activeOrder, batchId: current, itemsCount: 2, comment: current === 2 ? 'Два стакана' : 'Запоздавшая запись' }
    ] } })
  })
  await page.route('**/api/venue/1/staff-calls?*', route => {
    calls++
    return route.fulfill({ json: { items: [{
      id: 1, tableId: activeTable.id, tableNumber: activeTable.number, status: 'NEW', reasonLabel: 'Заменить угли'
    }] } })
  })
  await open(page)
  const queue = page.locator('.venue-home-queue')
  const filter = queue.getByRole('combobox', { name: 'Тип события' })
  await expect(queue.locator('[data-work-event="call:1"]')).toContainText('Заменить угли')
  await expect(queue.locator('[data-work-event="batch:2"]')).toContainText('2 позиции · Два стакана')
  await expect(queue.locator('[data-work-event="batch:1"]')).not.toContainText('Другой заказ')
  await expect(queue.getByText('8 мин', { exact: true })).toHaveCount(3)
  await expect(filter.locator('[value="all"]')).toHaveText('Все события')
  const monitorRefresh = page.locator('.venue-alert-dialog').getByRole('button', { name: 'Обновить события', includeHidden: true })
  await filter.selectOption('orders')
  await expect(monitorRefresh).toBeEnabled()
  await page.clock.fastForward(16_000)
  await expect.poll(() => dashboards).toBeGreaterThan(1)
  await expect(filter).toHaveValue('orders')
  expect([reads, calls, singleReads]).toEqual([1, 1, 0])
  batch = 3
  await expect(monitorRefresh).toBeEnabled()
  await page.clock.fastForward(16_000)
  await expect.poll(() => reads).toBe(2)
  await expect(queue.locator('[data-work-event="batch:3"]')).toBeVisible()
  await expect(queue).not.toContainText('Два стакана')
  batch = 4
  await page.route('**/api/venue/orders/queue?*', route => route.fulfill({ status: 503, json: {} }), { times: 1 })
  await expect(monitorRefresh).toBeEnabled()
  await page.clock.fastForward(16_000)
  const entry = queue.locator('[data-work-event="batch:4"]')
  await expect(entry).toBeVisible()
  late.release()
  await expect(entry).toHaveAttribute('href', /focusBatch=4|batchId=4/)
  await expect(queue).not.toContainText('Запоздавшая запись')
  await expect(filter).toHaveValue('orders')
  expect([calls, singleReads]).toEqual([1, 0])
})

test('stock switch states only the item flag, rechecks its category and a conflict, and keeps a failed read locked', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await installFixture(page, { role: 'STAFF', staffAvailability: true })
  const item = { id: 9, categoryId: 1, name: 'Зелёный чай', effectiveItemType: 'DRINK',
    priceMinor: 35000, currency: 'RUB', isAvailable: false, sortOrder: 1, options: [] }
  const category = { id: 1, name: 'Напитки', categoryType: 'DRINK', isActive: false, sortOrder: 1, items: [item] }
  const release = barrier()
  const changes: boolean[] = []
  let reads = 0, failed = false
  await page.route('**/api/venue/menu**', async route => {
    const request = route.request()
    if (request.method() === 'PATCH') {
      expect(new URL(request.url()).pathname).toBe('/api/venue/menu/items/9/availability')
      const change = request.postDataJSON()
      expect(change).toEqual({ isAvailable: changes.length === 0 || changes.length === 3 })
      changes.push(change.isAvailable)
      if (changes.length === 1) await release.wait
      if (changes.length === 2) {
        category.isActive = true
        return route.fulfill({ status: 409, json: { error: { code: 'STALE' } } })
      }
      if (changes.length === 4) {
        category.items = []
        return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND' } } })
      }
      item.isAvailable = change.isAvailable
      if (changes.length === 3) failed = true
      return route.fulfill({ json: item })
    }
    expect(request.method()).toBe('GET')
    reads++
    if (failed) return route.fulfill({ status: 503, json: {} })
    return route.fulfill({ json: { venueId: 1, categories: [category] } })
  })
  await page.goto('?mode=venue&venueId=1#/menu')
  const editing = page.locator('details.venue-menu-editing')
  if (!await editing.evaluate(node => (node as HTMLDetailsElement).open)) await editing.locator(':scope > summary').click()
  await page.locator('details.venue-menu-category > summary').click()
  const control = page.getByRole('checkbox', { name: 'В наличии: Зелёный чай' })
  const row = page.locator('.venue-menu-item[data-item-id="9"]')
  await expect(control).not.toBeChecked()
  await expect(row).toContainText('Стоп-лист · категория также скрыта')
  const count = page.locator('.venue-menu-category-count')
  await expect(count).toHaveText('Позиции: 1')
  expect(await count.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node)
    return range.getClientRects().length
  })).toBe(1)
  await control.check()
  await expect(control).toBeDisabled()
  await expect(row).toContainText('Сохраняем')
  await expect(row.locator('.menu-item-badge')).toBeHidden()
  release.release()
  await expect(control).toBeEnabled()
  await expect(control).toBeChecked()
  await expect(row).toContainText('Гостям не видно · категория скрыта')
  // A rejected PATCH can restore the server value before Playwright finishes the click.
  await control.click()
  await expect(row).toContainText('В меню гостей')
  await expect(control).toBeChecked()
  const error = page.locator('.venue-menu-builder .error-card')
  await expect(error).toBeVisible()
  await expect(error).toContainText('Изменение отклонено')
  await expect(error).toContainText('Зелёный чай — в наличии')
  await control.uncheck()
  await expect(row).toContainText('Обновите меню')
  await expect(control).toBeDisabled()
  failed = false
  await page.locator('.venue-menu-builder .error-card').getByRole('button', { name: 'Повторить' }).click()
  await expect(control).toBeEnabled()
  await expect(control).not.toBeChecked()
  await expect(row.locator('.menu-item-badge')).toHaveText('Стоп-лист')
  expect(changes).toEqual([true, false, false])
  expect(reads).toBe(5)
  await control.click()
  await expect(row).toHaveCount(0)
  await expect(error).toContainText('В обновлённом меню нет позиции «Зелёный чай»')
  await expect(error).not.toContainText('Заведение не найдено')
  expect(changes).toEqual([true, false, false, true])
  expect(reads).toBe(6)
})

test('menu retains pending and rejected stock state when editors close or a shift check repaints the menu', async ({ page }) => {
  await installFixture(page, { role: 'OWNER' })
  const option = { id: 8, itemId: 9, name: 'Мята', priceDeltaMinor: 10000, isAvailable: true, sortOrder: 1 }
  const item = { id: 9, categoryId: 1, name: 'Чай', effectiveItemType: 'DRINK', priceMinor: 35000,
    currency: 'RUB', isAvailable: true, sortOrder: 1, options: [option] }
  const categories = [{ id: 1, name: 'Напитки', categoryType: 'DRINK', isActive: true, sortOrder: 1, items: [item] }]
  let failed = false
  let writes = 0
  await page.route('**/api/venue/menu**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('bootstrap')) return route.fulfill({ json: { venueId: 1 } })
    if (path.endsWith('shift-check')) return route.fulfill({ json: {
      venueId: 1, categories, changedItemCount: 0, changedOptionCount: 0
    } })
    if (route.request().method() === 'PATCH') {
      writes++
      failed = true
      if (writes === 2) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
      item.isAvailable = false
      return route.fulfill({ json: item })
    }
    if (failed) return route.fulfill({ status: 503, json: {} })
    return route.fulfill({ json: { venueId: 1, categories } })
  })
  await page.goto('?mode=venue&venueId=1#/menu')
  const editing = page.locator('details.venue-menu-editing')
  if (!await editing.evaluate(node => (node as HTMLDetailsElement).open)) await editing.locator(':scope > summary').click()
  await page.locator('details.venue-menu-category > summary').click()
  const row = page.locator('.venue-menu-item[data-item-id="9"]')
  const control = row.locator('[data-stock="item-9"]')
  const retry = row.getByRole('button', { name: 'Сверить наличие' })
  await control.uncheck()
  await expect(row).toContainText('Изменение сохранено. Обновите меню')
  await row.locator('[data-menu-control="item-edit"]').click()
  await row.getByRole('button', { name: 'Отменить', exact: true }).click()
  await expect(control).toBeDisabled()
  await expect(row.locator('[data-stock-status]')).toBeHidden()
  await expect(retry).toBeVisible()
  const check = page.locator('details.venue-menu-shift-check')
  await check.locator(':scope > summary').click()
  await check.getByRole('button', { name: 'Подтвердить проверку' }).click()
  await expect(check).toContainText('Проверка меню завершена')
  await editing.locator(':scope > summary').click()
  await expect(retry).toBeVisible()
  await expect(row).toContainText('Наличие не подтверждено')
  failed = false
  await retry.click()
  await expect(control).toBeEnabled()
  await expect(control).not.toBeChecked()
  await expect(row.locator('[data-stock-status]')).toHaveText('Стоп-лист')
  const variant = row.locator('[data-stock="option-8"]')
  await variant.click()
  await expect(row).toContainText('Изменение отклонено')
  await row.locator('[data-menu-control="option-edit"]').click()
  await row.getByRole('button', { name: 'Отменить', exact: true }).click()
  await expect(variant).toBeDisabled()
  await expect(variant).toHaveJSProperty('indeterminate', true)
  await expect(row).toContainText('Изменение отклонено')
  failed = false
  await retry.click()
  await expect(variant).toBeEnabled()
  await expect(variant).toBeChecked()
  expect(writes).toBe(2)
})
