import { expect, test, type Page } from '@playwright/test'
import type { AttentionEvent } from '../src/shared/api/venueDashboardApi'
import type { OrderQueueItemDto } from '../src/shared/api/venueDtos'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const [first, append, call] = dashboard.attention as AttentionEvent[]
const createdAt = first.createdAt
const order = (batchId: number, orderId = 1): OrderQueueItemDto => ({
  orderId, batchId, createdAt, itemsCount: 1, activeBatchesCount: orderId === 1 ? batchId : 1,
  tableLabel: String(orderId), tableNumber: String(orderId), status: 'new'
})

function barrier() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function fixture(page: Page, silent = false) {
  const duty = silent ? {
    mode: 'SHIFT', canWork: true, canRead: true, permanent: true, active: false,
    alerts: false, start: 'OFF', zone: 'Europe/Moscow', version: '5'
  } : undefined
  const state = {
    events: [] as AttentionEvent[], rows: [] as OrderQueueItemDto[],
    queue: [] as string[], monitor: 0, writes: 0, details: 0, itemCount: 1,
    holdDetails: undefined as Promise<void> | undefined,
    holdQueue: undefined as Promise<void> | undefined, holdMonitor: undefined as Promise<void> | undefined,
    complete: true, permission: true, status: 200, revision: ''
  }
  await page.clock.install()
  await page.addInitScript(() => {
    const listeners = new Map<string, Set<() => void>>()
    Object.assign(window, {
      Telegram: { WebApp: {
        initData: 'synthetic', initDataUnsafe: { user: { id: 1001 } }, ready() {}, expand() {},
        onEvent(name: string, fn: () => void) {
          if (!listeners.has(name)) listeners.set(name, new Set())
          listeners.get(name)?.add(fn)
        },
        offEvent: (name: string, fn: () => void) => listeners.get(name)?.delete(fn)
      } },
      lifecycle: (name: string) => listeners.get(name)?.forEach(fn => fn())
    })
  })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request()
    const { pathname, searchParams } = new URL(req.url())
    const permissions = state.permission ? ['ORDER_QUEUE_VIEW', 'ORDER_STATUS_UPDATE'] : []
    if (pathname === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: 1001 }, expiresAtEpochSeconds: 4102444800
    } })
    if (pathname === '/api/platform/me') return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    if (pathname === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (req.method() !== 'GET') state.writes++
    if (pathname === '/api/venue/me') return route.fulfill({ json: { userId: 1001, venues: [
      { venueId: 1, venueName: 'Микс', venueStatus: 'PUBLISHED', role: 'OWNER', permissions, duty }
    ] } })
    if (pathname === '/api/venue/1/dashboard') {
      state.monitor++
      await state.holdMonitor
      if (state.status !== 200) return route.fulfill({ status: state.status, json: { error: { code: 'UNAVAILABLE' } } })
      const attention = state.complete ? state.events : Array.from({ length: 256 }, (_, i) => ({ ...call, id: 'call:' + (i + 1), callId: i + 1 }))
      const headers = state.revision ? { 'X-Order-Revision': state.revision } : undefined
      return route.fulfill({ headers, json: {
        ...dashboard, duty, permissions, attention, monitoringVersion: attention.some(event => event.batchId) ? 3 : 2,
        attentionComplete: state.complete, attentionTotalAtLeast: state.complete ? attention.length : 257
      } })
    }
    if (pathname === '/api/venue/orders/queue') {
      const status = searchParams.get('status')!
      state.queue.push(status)
      const items = state.rows.filter(row => status === 'all' || row.status === status)
      await state.holdQueue
      return route.fulfill({ json: { items, nextCursor: null } })
    }
    if (pathname === '/api/venue/orders/1') {
      state.details++
      await state.holdDetails
      return route.fulfill({ json: { order: {
        ...order(1), venueId: 1, displayNumber: 7, supportsBatchActions: true, timezone: 'Europe/Moscow',
        batches: [{ batchId: 1, tabId: 11, createdAt, updatedAt: createdAt, status: 'new', source: 'MINIAPP',
          promotionDiscounts: [], items: Array.from({ length: state.itemCount }, (_, i) => ({
            batchItemId: 21 + i, itemId: 31 + i, name: i ? `Чай №${i + 1}` : 'Чай', qty: 1, itemStatus: 'active',
            currency: 'RUB', lineGrossMinor: 20000, linePayableMinor: 20000, isExcluded: false
          })) }],
        bill: { currency: 'RUB', grossTotalMinor: 20000 * state.itemCount, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
          finalPayableTotalMinor: 20000 * state.itemCount, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
      } } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  const refresh = page.getByRole('button', { name: 'Обновить события', exact: true, includeHidden: true })
  const publish = async (events: AttentionEvent[]) => {
    state.events = events
    await expect(refresh).toBeEnabled()
    const response = page.waitForResponse(res => res.url().includes('/1/dashboard?'))
    await refresh.evaluate(node => node.click())
    await response
    await expect(refresh).toBeEnabled()
  }
  const lifecycle = (name: string) => page.evaluate(name =>
    (window as unknown as { lifecycle: (event: string) => void }).lifecycle(name), name)
  return { state, publish, lifecycle, refresh }
}

test('invalid discount stays visible midway through one long order batch', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 498 })
  const { state } = await fixture(page)
  state.itemCount = 23
  state.rows = [order(1)]
  await page.goto('?mode=venue&venueId=1#/order/1?batchId=1')
  const item = page.locator('.order-batch .order-item').nth(11)
  const discount = item.getByRole('button', { name: 'Скидка', exact: true })
  await expect(discount).toBeEnabled()
  await discount.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await expect(discount).toBeInViewport({ ratio: 1 })
  const writes = state.writes
  page.once('dialog', d => d.accept('101'))
  await discount.click()
  const notice = page.getByRole('status').filter({ hasText: 'Введите целое число от 0 до 100' })
  await expect(notice).toBeVisible()
  if (process.env.HT_BOOKINGS_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.HT_BOOKINGS_SCREENSHOTS}/long-item-${browserName}.png` })
  }
  await expect(notice).toBeInViewport({ ratio: 1 })
  await expect(discount).toBeInViewport({ ratio: 1 })
  await discount.click({ trial: true })
  expect(state.writes).toBe(writes)
})

test('open queue follows first, append, unknown and removed batches without reacting to other events', async ({ page }) => {
  const { state, publish } = await fixture(page)
  const initial = barrier()
  const updating = barrier()
  state.holdMonitor = initial.wait
  await page.goto('?mode=venue&venueId=1#/orders')
  const empty = page.getByText('Очередь пуста.', { exact: true })
  const list = page.locator('.venue-orders')
  await expect(list).toContainText('Сверяем очередь')
  await expect(empty).toBeHidden()
  state.events = [first]
  state.rows = [order(1)]
  state.holdQueue = updating.wait
  initial.release()
  await expect.poll(() => state.queue.length).toBe(2)
  await expect(empty).toBeHidden()
  await expect(list).toContainText('Загрузка')
  updating.release()
  const row = list.locator('[data-order-id="1"]')
  await expect(row).toHaveAttribute('data-queue-batch-id', '1')
  await publish([first, call])
  await publish([call, first])
  expect(state.queue).toHaveLength(2)
  state.rows = [order(2)]
  await publish([{ ...append, batchId: 2 }])
  await expect(row).toHaveAttribute('data-queue-batch-id', '2')
  await expect(row).toContainText('Дозаказ')
  state.rows = [order(3)]
  await publish([{ ...append, id: 'batch:3', batchId: 3, kind: 'ORDER_SEND_UNKNOWN' }])
  await expect(row).toHaveAttribute('data-queue-batch-id', '3')
  state.rows = [{ ...order(3), status: 'accepted' }]
  await publish([])
  await expect(row).toContainText('Принят')
  expect(state.queue).toHaveLength(5)
  expect(state.monitor).toBe(6)
  expect(state.writes).toBe(0)
})

test('a scheduled monitor snapshot updates the open queue between ordinary 12 second reads', async ({ page }) => {
  const { state } = await fixture(page)
  await page.goto('?mode=venue&venueId=1#/orders')
  const empty = page.getByText('Очередь пуста.')
  await expect(empty).toBeVisible()
  await page.clock.fastForward(10000)
  expect(state.queue).toHaveLength(1)
  await page.clock.fastForward(2000)
  await expect.poll(() => state.queue.length).toBe(2)
  await expect(empty).toBeVisible()
  state.events = [first]
  state.rows = [order(1)]
  await page.clock.fastForward(3000)
  await expect(page.locator('.venue-order-row')).toHaveAttribute('data-queue-batch-id', '1', { timeout: 2000 })
  expect(state.monitor).toBe(2)
  expect(state.queue).toHaveLength(3)
  await page.clock.fastForward(10000)
  expect(state.queue).toHaveLength(3)
})

test('a stale poll and a burst of events cannot overwrite the latest filtered queue', async ({ page }) => {
  const { state, publish } = await fixture(page)
  await page.goto('?mode=venue&venueId=1#/orders')
  await expect(page.getByText('Очередь пуста.')).toBeVisible()
  const filter = page.getByLabel('Статус', { exact: true })
  await filter.selectOption('new')
  await expect(page.getByText('Заказов с этим статусом нет.')).toBeVisible()
  const poll = barrier()
  state.holdQueue = poll.wait
  await page.clock.fastForward(12000)
  await expect.poll(() => state.queue.length).toBe(3)
  const reconciling = barrier()
  state.holdQueue = reconciling.wait
  state.rows = [order(1)]
  await publish([first])
  await expect.poll(() => state.queue.length).toBe(4)
  await publish([first, append])
  await publish([append])
  expect(state.queue).toHaveLength(4)
  state.rows = [order(2)]
  state.holdQueue = undefined
  reconciling.release()
  const row = page.locator('.venue-order-row')
  await expect(row).toHaveAttribute('data-queue-batch-id', '2')
  poll.release()
  await publish([append])
  await expect(row).toHaveAttribute('data-queue-batch-id', '2')
  await expect(filter).toHaveValue('new')
  expect(state.queue).toEqual(['all', 'new', 'new', 'new', 'new'])
})

test('a companion queue refresh preserves scroll, selected order and the open refusal draft', async ({ page }) => {
  const { state, publish } = await fixture(page)
  await page.setViewportSize({ width: 1280, height: 830 })
  state.rows = Array.from({ length: 25 }, (_, i) => order(i + 1, i + 1))
  await page.goto('?mode=venue&venueId=1#/order/1?batchId=1')
  const list = page.locator('.queue-pane .venue-orders-list')
  await expect(list.locator('.venue-order-row')).toHaveCount(25)
  await page.getByRole('button', { name: 'Отклонить отправку' }).click()
  const comment = page.getByLabel('Комментарий (необязательно)', { exact: true })
  await comment.fill('Проверяю наличие')
  await list.evaluate(node => { node.scrollTop = 310 })
  state.rows[0] = order(26)
  await publish([{ ...append, batchId: 26, id: 'batch:26' }])
  await expect(list.locator('.queue-selected')).toHaveAttribute('data-queue-batch-id', '26')
  expect(await list.evaluate(node => node.scrollTop)).toBe(310)
  await expect(comment).toBeFocused()
  await expect(comment).toHaveValue('Проверяю наличие')
  await expect(page.locator('.order-send-highlight')).toHaveAttribute('data-batch-id', '1')
  expect(state.details).toBe(1)
  expect(state.writes).toBe(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(list).toHaveCount(0)
  await publish([])
  expect(state.queue).toHaveLength(2)
  await expect(comment).toHaveValue('Проверяю наличие')
})

test('partial, stale and hidden monitoring never confirm an empty queue or infer a removal', async ({ page }) => {
  const { state, publish, lifecycle, refresh } = await fixture(page)
  await page.goto('?mode=venue&venueId=1#/orders')
  await expect(page.getByText('Очередь пуста.')).toBeVisible()
  await publish([first])
  const list = page.locator('.venue-orders')
  await expect(list).toContainText('Есть новые позиции')
  state.complete = false
  await publish([])
  await expect(list).toContainText('Список событий неполный')
  expect(state.queue).toHaveLength(2)
  state.complete = true
  await publish([])
  await expect(list).toContainText('Очередь пуста.')
  expect(state.queue).toHaveLength(3)
  state.status = 503
  await publish([])
  await expect(list).toContainText('События устарели')
  state.status = 200
  await lifecycle('deactivated')
  await page.context().setOffline(true)
  await list.getByLabel('Статус').selectOption('new')
  await expect(list).toContainText('Обновим очередь после восстановления связи.')
  await page.clock.fastForward(30000)
  expect(state.queue).toHaveLength(3)
  state.events = [first]
  state.rows = [order(1)]
  await page.context().setOffline(false)
  await lifecycle('activated')
  await expect(list).toContainText('Заказ №1')
  await expect(list.getByLabel('Статус')).toHaveValue('new')
  await expect(refresh).toBeEnabled()
  expect(state.queue).toHaveLength(4)
  state.permission = false
  await page.reload()
  await expect(page.locator('.venue-owner-nav')).toBeVisible()
  await expect(list).toHaveCount(0)
  expect(state.queue).toHaveLength(4)
})

test('owner outside personal alert hours still sees new orders without re-enabling sound', async ({ page }) => {
  const { state, publish } = await fixture(page, true)
  await page.goto('?mode=venue&venueId=1#/orders')
  await expect(page.getByText('Очередь пуста.')).toBeVisible()
  state.rows = [order(1)]
  await publish([first])
  await expect(page.locator('[data-queue-batch-id="1"]')).toBeVisible()
  await publish([first])
  expect(state.queue).toHaveLength(2)
  expect(state.writes).toBe(0)
  await expect(page.locator('.venue-alerts').getByRole('button', { name: /Включить звук/ })).toHaveCount(0)
})


test('continuous events during both reads are bounded without presenting stale emptiness', async ({ page }) => {
  const { state, publish } = await fixture(page)
  await page.goto('?mode=venue&venueId=1#/orders')
  await expect(page.getByText('Очередь пуста.')).toBeVisible()
  const head = barrier()
  state.holdQueue = head.wait
  await publish([first])
  await expect.poll(() => state.queue.length).toBe(2)
  const tail = barrier()
  state.holdQueue = tail.wait
  await publish([first, append])
  head.release()
  await expect.poll(() => state.queue.length).toBe(3)
  state.rows = [order(3)]
  await publish([append])
  state.holdQueue = undefined
  tail.release()
  await expect(page.getByText(/Есть более свежие события/)).toBeVisible()
  await expect(page.getByText('Очередь пуста.')).toHaveCount(0)
  expect(state.queue).toHaveLength(3)
  await page.clock.fastForward(12000)
  await expect(page.locator('.venue-order-row')).toHaveAttribute('data-queue-batch-id', '3')
  expect(state.queue).toHaveLength(4)
})

test('long queue keeps an older page across an event and detail, resets only on a filter change', async ({ page }) => {
  const { state, publish } = await fixture(page)
  await page.setViewportSize({ width: 320, height: 658 })
  const cursors: (string | null)[] = []
  const marker = '1800000000:9000:2'
  await page.route(url => url.pathname === '/api/venue/orders/queue', async r => {
    const query = new URL(r.request().url()).searchParams
    const cursor = query.get('cursor')
    cursors.push(cursor)
    const items = cursor ? [order(1)] : Array.from({ length: 50 }, (_, i) => order(i + 2, i + 2))
    await r.fulfill({ json: { items, nextCursor: cursor ? null : marker } })
  })
  await page.goto('?mode=venue&venueId=1#/orders?status=all')
  await expect(page).toHaveURL(/#\/orders$/)
  const rows = page.locator('.venue-order-row')
  await expect(rows).toHaveCount(50)
  await page.getByRole('button', { name: 'Раньше', exact: true }).click()
  await expect(rows).toHaveAttribute('data-order-id', '1')
  await publish([first])
  await expect.poll(() => cursors.length).toBe(3)
  await expect(rows).toHaveAttribute('data-order-id', '1')
  expect(cursors).toEqual([null, marker, marker])
  await rows.getByRole('button').click()
  await expect.poll(() => state.details).toBeGreaterThan(0)
  await page.goBack()
  await expect(rows).toHaveAttribute('data-order-id', '1')
  await expect(page.getByText('Стр. 2', { exact: true })).toBeVisible()
  expect(cursors.at(-1)).toBe(marker)
  await page.getByLabel('Статус', { exact: true }).selectOption('new')
  await expect(rows).toHaveCount(50)
  expect(cursors.at(-1)).toBeNull()
  await expect(page.getByText('Стр. 1', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(state.writes).toBe(0)
})

test('an open queue does not wait for audio coordination in another tab', async ({ page }) => {
  const { state, refresh } = await fixture(page)
  await page.goto('?mode=venue&venueId=1#/orders')
  await expect(page.getByText('Очередь пуста.')).toBeVisible()
  await expect(refresh).toBeEnabled()
  await page.evaluate(() => new Promise<void>(acquired => {
    void navigator.locks.request('hookah:venue-events:v2:coordination', () => new Promise<void>(release => {
      Object.assign(window, { releaseTestLedger: release })
      acquired()
    }))
  }))
  state.events = [first]
  state.rows = [order(1)]
  try {
    const response = page.waitForResponse(res => res.url().includes('/1/dashboard?'))
    await refresh.evaluate(node => node.click())
    await response
    await expect(page.locator('.venue-order-row')).toHaveAttribute('data-queue-batch-id', '1', { timeout: 1200 })
    await expect(page.locator('.venue-alert-list .venue-alert-row')).toHaveAttribute('data-event-id', first.id)
    await expect(page.locator('.venue-alert-launcher:is([aria-description="Требуют внимания: 1"], [aria-label="Требуют внимания: 1"])')).toHaveCount(1)
    await expect(page.locator('.venue-alert-list')).not.toContainText('Нет ожидающих событий.')
    await expect(refresh).toBeDisabled()
  } finally {
    await page.evaluate(() => (window as unknown as { releaseTestLedger: () => void }).releaseTestLedger())
  }
  await expect(refresh).toBeEnabled()
  expect(state.monitor).toBe(2)
  expect(state.queue).toHaveLength(2)
  expect(state.writes).toBe(0)
})

test('post-commit hints reconcile an open queue even when attention is unchanged and ignore duplicates', async ({ page }) => {
  const { state } = await fixture(page)
  const old = state.revision = 'a'.repeat(64)
  const current = 'b'.repeat(64)
  const consumed: string[] = []
  const firstRead = barrier()
  const close = barrier()
  await page.route('**/api/venue/1/order-changes', async route => {
    const req = route.request()
    expect(req.method()).toBe('GET')
    expect(new URL(req.url()).search).toBe('')
    expect(req.headers().authorization).toBe('Bearer synthetic')
    consumed.push(req.headers()['x-order-revision'])
    const n = consumed.length
    if (n === 1) await firstRead.wait
    if (n > 2) await close.wait
    await route.fulfill({ json: { revision: current } })
  })
  try {
    await page.goto('?mode=venue&venueId=1#/orders')
    await expect(page.getByText('Очередь пуста.', { exact: true })).toBeVisible()
    await expect.poll(() => consumed).toEqual([old])
    state.revision = current
    state.rows = [{ ...order(1), status: 'accepted' }]
    firstRead.release()
    await expect(page.locator('[data-queue-batch-id="1"]')).toBeVisible()
    const reads = state.queue.length
    await page.clock.fastForward(850)
    await expect.poll(() => consumed.length).toBeGreaterThanOrEqual(2)
    expect(consumed[1]).toBe(current)
    await page.clock.fastForward(1600)
    expect(state.queue).toHaveLength(reads)
    expect(state.writes).toBe(0)
    expect(consumed.length).toBeLessThanOrEqual(3)
  } finally { firstRead.release(); close.release() }
})

test('a lost change response keeps the periodic queue read and teardown rejects a late receipt', async ({ page }) => {
  const { state } = await fixture(page)
  state.revision = 'a'.repeat(64)
  let count = 0
  const late = barrier()
  await page.route('**/api/venue/1/order-changes', async route => {
    if (++count === 1) return route.abort('failed')
    await late.wait
    return route.fulfill({ json: { revision: 'b'.repeat(64) } })
  })
  try {
    await page.goto('?mode=venue&venueId=1#/orders')
    await expect(page.getByText('Очередь пуста.', { exact: true })).toBeVisible()
    await expect.poll(() => count).toBe(1)
    state.rows = [order(3)]
    await page.clock.fastForward(12300)
    await expect(page.locator('[data-queue-batch-id="3"]')).toBeVisible()
    await expect.poll(() => count).toBe(2)
    await page.goto('about:blank')
    const n = state.queue.length
    late.release()
    expect(state.queue).toHaveLength(n)
    expect(state.writes).toBe(0)
  } finally { late.release() }
})

test('an in-flight snapshot still advances the queue during a stream of receipts', async ({ page }) => {
  const { state } = await fixture(page)
  state.revision = 'a'.repeat(64)
  const change = barrier(), slow = barrier(), follow = barrier(), finish = barrier()
  let reads = 0
  await page.route('**/api/venue/1/order-changes', async route => {
    const n = ++reads
    await (n === 1 ? change.wait : n === 2 ? follow.wait : finish.wait)
    await route.fulfill({ json: { revision: (n === 1 ? 'b' : 'c').repeat(64) } })
  })
  const last = barrier()
  try {
    await page.goto('?mode=venue&venueId=1#/orders')
    await expect(page.getByText('Очередь пуста.', { exact: true })).toBeVisible()
    await expect.poll(() => reads).toBe(1)
    const initial = state.monitor
    state.holdMonitor = slow.wait
    state.events = [first]
    state.rows = [order(1)]
    state.revision = 'b'.repeat(64)
    change.release()
    await expect.poll(() => state.monitor).toBe(initial + 1)
    await page.clock.fastForward(650)
    await expect.poll(() => reads).toBe(2)
    state.holdMonitor = last.wait
    follow.release()
    await page.clock.fastForward(700)
    await expect.poll(() => reads).toBe(3)
    slow.release()
    await expect.poll(() => state.monitor).toBe(initial + 2)
    await expect(page.locator('[data-queue-batch-id="1"]')).toBeVisible()
    state.rows = [order(2)]
    state.events = [append]
    state.revision = 'c'.repeat(64)
    last.release()
    await expect(page.locator('[data-queue-batch-id="2"]')).toBeVisible()
    expect(state.writes).toBe(0)
  } finally {
    for (const held of [change, slow, follow, last, finish]) held.release()
  }
})

test('a sustained stream never aborts initial details or silently discards acceptance', async ({ page }) => {
  const { state, publish } = await fixture(page)
  state.rows = [order(1)]
  state.revision = 'a'.repeat(64)
  const initial = barrier(), second = barrier(), end = barrier()
  state.holdDetails = initial.wait
  await page.route('**/api/venue/1/order-changes', async route => {
    await end.wait
    await route.fulfill({ json: { revision: state.revision } })
  })
  try {
    await page.goto('?mode=venue&venueId=1#/order/1?batchId=1')
    await expect.poll(() => state.details).toBe(1)
    await expect.poll(() => state.monitor).toBeGreaterThan(0)
    for (const c of ['b', 'c', 'd']) {
      state.revision = c.repeat(64)
      await publish([first])
      await page.clock.fastForward(550)
    }
    expect(state.details).toBe(1)
    state.holdDetails = second.wait
    initial.release()
    const accept = page.getByRole('button', { name: 'Принять позиции', exact: true })
    await expect(accept).toBeEnabled()
    await page.clock.fastForward(550)
    await expect.poll(() => state.details).toBe(2)
    state.revision = 'e'.repeat(64)
    await publish([first])
    expect(state.writes).toBe(0)
    await accept.click()
    await expect.poll(() => state.writes).toBe(1)
    second.release()
    await page.clock.fastForward(900)
    expect(state.writes).toBe(1)
  } finally {
    initial.release()
    second.release()
    end.release()
  }
})
