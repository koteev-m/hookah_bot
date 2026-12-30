import { expect, test, type Page } from '@playwright/test'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const originTime = 1_900_000_000
const owner = dashboard.userId
const staffSessionId = '40000000-0000-4000-8000-000000000001'
const start = '2030-03-17T17:46:40Z'

async function installSession(page: Page, dark = false, withSignals = false) {
  let now = originTime
  let issuedAt = originTime
  let workToken = 'work-0'
  let proof = 'A'.repeat(43)
  let previousProof: string | null = null
  let authCalls = 0
  let refreshes = 0
  let polls = 0
  let writes = 0
  let currentActor = owner
  let arrived = false
  let accepted = false
  let loseRefresh = false
  let revoked = false
  let monitorOnly = false
  let loseLogout = false
  let lastWork = originTime
  const refreshRequests: Array<{ refreshToken: string; nextRefreshToken: string }> = []
  const observed: Array<{ path: string; token: string }> = []
  const seating = { id: 16, tableId: 12, visitId: 42, tableSessionId: 98, bookingId: null, partySize: 3,
    startedAt: start, agreedEndAt: null, revision: 1 }
  const staff = () => ({
    sessionId: staffSessionId, userId: owner, token: workToken, refreshToken: proof,
    expiresAtEpochSeconds: Math.min(issuedAt + 600, originTime + 86400), absoluteExpiresAtEpochSeconds: originTime + 86400, monitorOnly
  })
  const denied = (code: string) => ({ error: { code, message: code } })
  // Jump the business clock between polls but let short browser coordination timers complete.
  await page.clock.install({ time: new Date(originTime * 1000 + 1000) })
  await page.addInitScript(({ userId, dark }) => {
    const listeners = new Map<string, Set<() => void>>()
    const app = {
      initData: 'synthetic-launch', initDataUnsafe: { user: { id: userId, first_name: 'Алексей' } },
      colorScheme: dark ? 'dark' : 'light', themeParams: {}, isActive: true, ready() {}, expand() {},
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
      onEvent(name: string, fn: () => void) {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name)?.add(fn)
      },
      offEvent(name: string, fn: () => void) { listeners.get(name)?.delete(fn) }
    }
    Object.assign(window, { Telegram: { WebApp: app },
      staffLifecycle: (name: string) => {
        app.isActive = name !== 'deactivated'
        for (const fn of [...(listeners.get(name) ?? [])]) fn()
      },
      staffChangeAccount: (id: number) => {
        app.initDataUnsafe.user.id = id; app.initData = 'synthetic-new-account'
      }
    })
  }, { userId: owner, dark })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const p = new URL(request.url()).pathname
    const token = request.headers().authorization ?? ''
    if (p === '/api/auth/telegram') {
      authCalls++
      const data = request.postDataJSON()
      expect(typeof data.staffSession).toBe('boolean')
      if (data.staffSession && currentActor === owner) { expect(data.staffInitialProof).toMatch(/^[A-Za-z0-9_-]{43}$/); proof = data.staffInitialProof }
      if (now - originTime > 300 && currentActor === owner) return route.fulfill({ status: 401, json: denied('INITDATA_INVALID') })
      return route.fulfill({ json: { token: 'general-' + currentActor,
        user: { telegramUserId: currentActor }, expiresAtEpochSeconds: now + 3600,
        ...(currentActor === owner && data.staffSession ? { staffSession: staff() } : {}) } })
    }
    if (p === '/api/auth/staff/refresh') {
      const body = request.postDataJSON()
      refreshRequests.push(body)
      expect(body.sessionId).toBe(staffSessionId)
      if (revoked || now >= originTime + 86400 || now >= lastWork + 14400) return route.fulfill({ status: 401, json: denied('UNAUTHORIZED') })
      if (body.refreshToken === proof) {
        previousProof = proof
        proof = body.nextRefreshToken
        issuedAt = now
        workToken = 'work-' + ++refreshes
      } else if (body.refreshToken !== previousProof || body.nextRefreshToken !== proof) {
        return route.fulfill({ status: 401, json: denied('UNAUTHORIZED') })
      }
      if (loseRefresh) { loseRefresh = false; return route.abort('failed') }
      return route.fulfill({ json: staff() })
    }
    if (p === '/api/auth/staff/logout') {
      const body = request.postDataJSON()
      expect([body.refreshToken,body.nextRefreshToken]).toContain(proof)
      revoked = true
      if (loseLogout) { loseLogout = false; return route.abort('failed') }
      return route.fulfill({ json: { ok: true } })
    }
    if (p === '/api/auth/staff/monitor-only') {
      const body = request.postDataJSON()
      expect([body.refreshToken,body.nextRefreshToken]).toContain(proof)
      monitorOnly = true
      return route.fulfill({ json: { ok: true } })
    }
    observed.push({ path: p, token })
    if (p.startsWith('/api/platform/') || p.startsWith('/api/guest/')) {
      expect(token).toBe('Bearer general-' + currentActor)
      if (p === '/api/platform/me') return route.fulfill({ status: 403, json: denied('FORBIDDEN') })
      if (p === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
      return route.fulfill({ json: { items: [] } })
    }
    if (p === '/api/venue/me' && token === 'Bearer general-' + currentActor) {
      return route.fulfill({ json: { userId: currentActor, venues: currentActor === owner ? [{
        venueId: 1, venueName: 'Тестовое заведение', role: 'OWNER', venueStatus: 'PUBLISHED', permissions: dashboard.permissions
      }] : [] } })
    }
    if (revoked || currentActor !== owner || now >= issuedAt + 600 || now >= originTime + 86400 || now >= lastWork + 14400)
      return route.fulfill({ status: 401, json: denied('UNAUTHORIZED') })
    expect(token).toBe('Bearer ' + workToken)
    if (monitorOnly && !['/api/venue/me','/api/venue/1/dashboard'].includes(p)) return route.fulfill({ status: 403, json: denied('FORBIDDEN') })
    if (['/api/venue/me','/api/venue/1/dashboard'].includes(p) && request.headers()['x-staff-foreground'] === '1') lastWork = now
    if (p === '/api/venue/me') return route.fulfill({ json: { userId: owner, venues: [{
      venueId: 1, venueName: 'Тестовое заведение', role: 'OWNER', venueCity: 'Москва', venueStatus: 'PUBLISHED', permissions: dashboard.permissions
    }] } })
    const event = { ...dashboard.attention[0], id: 'batch:2', tableId: 12, tableNumber: 104, orderId: 71, batchId: 2 }
    if (p === '/api/venue/1/dashboard') {
      polls++
      const attention = arrived && !accepted ? [event] : []
      const headers = withSignals ? { 'X-Order-Revision': 'a'.repeat(64) } : undefined
      return route.fulfill({ headers, json: { ...dashboard, attention, attentionTotalAtLeast: attention.length,
        occupiedTables: arrived ? 1 : 0, activeOrders: arrived ? 1 : 0, activeTables: 1 } })
    }
    if (p === '/api/venue/1/hall') return route.fulfill({ json: {
      venueId: 1, timezone: 'Europe/Moscow', rules: { usePlan: false, guestTableChoice: false },
      halls: [{ id: 2, name: 'Основной зал', active: true }],
      tables: [{ id: 12, hallId: 2, number: 104, capacity: 4, active: true,
        state: arrived ? 'OCCUPIED' : 'FREE', seating: arrived ? seating : null }],
      bookings: [], visits: arrived ? [{ id: 42, bookingId: null, bookingNumber: null, guestName: null, partySize: 3,
        arrivedAt: start, reservedTableId: null, seating, activeOrderId: 71, activeCallIds: [] }] : []
    } })
    if (p === '/api/venue/orders/queue') return route.fulfill({ json: { items: arrived ? [{
      orderId: 71, batchId: 2, tableNumber: '104', tableLabel: '104', activeBatchesCount: 1,
      createdAt: start, itemsCount: 1, status: accepted ? 'accepted' : 'new'
    }] : [], nextCursor: null } })
    if (p === '/api/venue/orders/71') return route.fulfill({ json: { order: {
      orderId: 71, venueId: 1, tableId: 12, tableNumber: '104', tableLabel: '104', timezone: 'Europe/Moscow',
      createdAt: start, updatedAt: start, status: accepted ? 'accepted' : 'new', supportsBatchActions: true,
      batches: [{ batchId: 2, createdAt: start, updatedAt: start, status: accepted ? 'accepted' : 'new', source: 'MINIAPP',
        promotionDiscounts: [], items: [{ batchItemId: 102, itemId: 202, name: 'Чай', qty: 1, itemStatus: 'active',
          currency: 'RUB', lineGrossMinor: 100000, linePayableMinor: 100000, manualDiscountMinor: 0, promoDiscountMinor: 0, isExcluded: false }] }],
      bill: { currency: 'RUB', grossTotalMinor: 100000, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
        loyaltyDiscountTotalMinor: 0, excludedTotalMinor: 0, canceledTotalMinor: 0, rejectedTotalMinor: 0,
        finalPayableTotalMinor: 100000, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
    } } })
    if (p === '/api/venue/orders/71/status') {
      expect(request.postDataJSON()).toMatchObject({ batchId: 2, nextStatus: 'accepted', expectedStatus: 'new' })
      writes++
      accepted = true
      return route.fulfill({ json: { orderId: 71, batchId: 2, status: 'accepted' } })
    }
    return route.fulfill({ json: { items: [], unreadCount: 0, tabs: [] } })
  })
  const monitor = page.locator('.venue-alert-dialog').getByRole('button', { name: 'Обновить события', exact: true, includeHidden: true })
  const advance = async (seconds: number, waitForPoll = true) => {
    if (waitForPoll) await expect(monitor).toBeEnabled()
    const before = polls
    now += seconds
    await page.clock.fastForward(seconds * 1000)
    if (waitForPoll) {
      await expect.poll(() => polls, { timeout: 8000 }).toBeGreaterThan(before)
      await expect.poll(async () => {
        const notice = page.locator('.venue-staff-session-notice')
        return !await notice.isVisible() || (await notice.innerText()).includes('Режим наблюдения.')
      }).toBe(true)
      await expect(monitor).toBeEnabled()
    }
  }
  const event = (name: string) => page.evaluate(name => (window as any).staffLifecycle(name), name)
  return { advance, event, observed, refreshRequests, polls: () => polls, refreshes: () => refreshes, authCalls: () => authCalls,
    writes: () => writes, arrive: () => { arrived = true }, loseNextRefresh: () => { loseRefresh = true },
    revoke: () => { revoked = true }, loseNextLogout: () => { loseLogout = true }, changeAccount: async () => { currentActor = owner + 1; await page.evaluate(id => (window as any).staffChangeAccount(id), currentActor) } }
}

test('staff session keeps the hall open 16h, sees and accepts a new batch after five hours', async ({ page }) => {
  test.setTimeout(180_000)
  const api = await installSession(page)
  await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/hall')
  await expect(page.locator('[data-hall-table-id="12"]')).toBeVisible()
  await expect.poll(api.polls).toBeGreaterThan(0)
  await api.advance(540)
  expect(api.refreshes()).toBe(1)
  for (let i=1;i<33;i++) await api.advance(540)
  api.arrive()
  await api.advance(180)
  await expect(page.locator('[data-hall-table-id="12"]')).toContainText('Новые позиции')
  expect(api.authCalls()).toBe(1)
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Заказы', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть', exact: true }).click()
  await page.locator('[data-batch-id="2"]').getByRole('button', { name: 'Принять позиции' }).click()
  await expect.poll(api.writes).toBe(1)
  await expect(page.getByRole('button', { name: /Выдать/ }).first()).toBeVisible()
  await expect(page.locator('.venue-staff-session-notice')).toBeHidden()
  for (let i=0;i<73;i++) await api.advance(540)
  await api.advance(180)
  expect(api.refreshes()).toBeGreaterThan(100)
  expect(api.authCalls()).toBe(1)
  await expect(page.getByText('Сессия истекла', { exact: true })).toHaveCount(0)
  expect(api.observed.filter(r=>r.path.startsWith('/api/guest/') || r.path.startsWith('/api/platform/')).every(r=>r.token === 'Bearer general-'+owner)).toBe(true)
  for (let i=0;i<53;i++) await api.advance(540)
  await api.advance(180,false)
  await expect(page.getByText('Сессия истекла',{ exact: true })).toBeVisible()
  expect(api.authCalls()).toBe(1)
})

test('lost refresh response, inactive sleep and recovery keep one session and recover view', async ({ page }) => {
  const api = await installSession(page)
  await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/dashboard')
  await expect.poll(api.polls).toBeGreaterThan(0)
  api.loseNextRefresh()
  await api.advance(540,false)
  await expect.poll(() => api.refreshRequests.length).toBe(1)
  await expect(page.getByText('Восстанавливаем связь…', { exact: true })).toBeVisible()
  await api.advance(16)
  await expect.poll(() => api.refreshRequests.length).toBeGreaterThanOrEqual(2)
  expect(api.refreshRequests[1]).toEqual(api.refreshRequests[0])
  expect(api.refreshes()).toBe(1)
  await expect(page.getByText('Восстанавливаем связь…', { exact: true })).toBeHidden()
  await api.event('deactivated')
  await page.context().setOffline(true)
  await api.advance(7200,false)
  const before = api.polls()
  await page.context().setOffline(false)
  await api.event('activated')
  await expect.poll(api.polls).toBeGreaterThan(before)
  await expect(page.getByText('Восстанавливаем связь…', { exact: true })).toBeHidden()
  expect(api.authCalls()).toBe(1)
  await page.reload()
  await expect(page.getByText('Сессия истекла',{ exact: true })).toHaveCount(0)
  await expect.poll(api.polls).toBeGreaterThan(before+1)
  expect(api.authCalls()).toBe(1)
  api.revoke()
  await expect(page.locator('.venue-alert-dialog').getByRole('button',{name:'Обновить события',exact:true,includeHidden:true})).toBeEnabled()
  await api.event('activated')
  await expect(page.getByText('Сессия истекла',{ exact: true })).toBeVisible()
  expect(api.writes()).toBe(0)
})

test('staff absence of four hours expires working session; active guest and platform token is separate', async ({ page }) => {
  const api = await installSession(page)
  await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/dashboard')
  await expect.poll(api.polls).toBeGreaterThan(0)
  await api.event('deactivated')
  await api.advance(14400,false)
  await api.event('activated')
  await expect(page.getByText('Сессия истекла',{ exact: true })).toBeVisible()
  expect(api.authCalls()).toBe(1)
})

test('More groups account actions in full-width rows clear of navigation', async ({ page }) => {
  const api = await installSession(page, true)
  await page.setViewportSize({ width: 320, height: 540 })
  await page.goto('?mode=home&entry=venue&venueId=1#/dashboard')
  await expect.poll(api.polls).toBeGreaterThan(0)
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await nav.getByRole('button', { name: 'Разделы' }).click()
  const group = page.getByRole('group', { name: 'Аккаунт и доступ' })
  const rows = group.getByRole('button')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toHaveAccessibleName('Настроить вход на сайте')
  await expect(rows.nth(1)).toHaveAccessibleName('Показывать только события')
  await expect(rows.nth(1)).toHaveAccessibleDescription(/Только просмотр событий.*заново откройте Mini App.*кассовая смена/)
  await expect(rows.nth(2)).toHaveAccessibleName('Завершить работу в Mini App')
  await expect(rows.nth(2)).toHaveAccessibleDescription(/Кассовая смена не закроется/)
  for (const [width, height] of [[320, 540], [768, 1024], [1366, 850]]) {
    await page.setViewportSize({ width, height })
    await rows.last().evaluate(node => node.scrollIntoView({ block: 'end' }))
    const reference = (await page.getByRole('link', { name: 'Чат персонала', exact: true }).boundingBox())!
    let bottom = 0
    for (const row of await rows.all()) {
      const rect = (await row.boundingBox())!
      expect(rect.width).toBe(reference.width)
      expect(rect.x).toBe(reference.x)
      expect(rect.height).toBeGreaterThanOrEqual(44)
      expect(rect.y).toBeGreaterThan(bottom)
      bottom = rect.y + rect.height
    }
    expect(bottom).toBeLessThanOrEqual(width < 1100 ? (await nav.boundingBox())!.y : height)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await page.setViewportSize({ width: 320, height: 540 })
  await rows.first().click()
  const help = group.getByRole('status')
  await expect(help).toContainText('в течение 10 минут')
  const box = (await help.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual((await nav.boundingBox())!.y)
  expect(api.writes()).toBe(0)
})

test('order feedback is visible beside the desktop rail and ends with the order view', async ({ page }) => {
  const api = await installSession(page)
  api.arrive()
  await page.setViewportSize({ width: 1366, height: 850 })
  await page.goto('?mode=home&entry=venue&venueId=1#/order/71?batchId=2')
  await page.getByRole('button', { name: 'Принять позиции' }).click()
  const notice = page.getByText('Позиции приняты', { exact: true })
  await expect(notice).toBeInViewport({ ratio: 1 })
  await expect(notice).toHaveCSS('opacity', '1')
  await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Разделы' }).click()
  await expect(page.getByRole('heading', { name: 'Разделы', exact: true })).toBeVisible()
  // installSession keeps the clock paused. The toast cannot expire on its own.
  expect(await notice.count()).toBe(0)
  expect(api.writes()).toBe(1)
})

test('monitor-only keeps incoming events alive, blocks commands and retries logout after reload', async ({ page }) => {
  const api = await installSession(page)
  await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/dashboard')
  await expect.poll(api.polls).toBeGreaterThan(0)
  await page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Разделы',exact:true}).click()
  await page.getByRole('button',{name:'Показывать только события',exact:true}).click()
  await expect(page.getByText(/Режим наблюдения. События продолжают/)).toBeVisible()
  await api.advance(540)
  await expect(page.getByRole('navigation',{name:'Основная навигация'})).toBeHidden()
  expect(api.refreshes()).toBe(1)
  api.loseNextLogout()
  await page.getByRole('button',{name:'Завершить работу в Mini App',exact:true}).click()
  await expect(page.getByText(/Не удалось подтвердить завершение/)).toBeVisible()
  await page.reload()
  await expect(page.getByText('Сессия истекла',{exact:true})).toBeVisible()
  await page.goto('?mode=home&entry=guest&visit=restore#/catalog')
  await expect.poll(() => api.observed.some(r => r.path === '/api/venue/me' && r.token === 'Bearer general-'+owner)).toBe(true)
  await expect(page.getByText('Сессия истекла',{exact:true})).toHaveCount(0)
  expect(api.writes()).toBe(0)
})

test('locking into monitor-only cancels the work wait and keeps only dashboard polls', async ({ page }) => {
  const api = await installSession(page, false, true)
  let waits = 0
  let release!: () => void
  const locked = new Promise<void>(resolve => { release = resolve })
  await page.addInitScript(() => {
    const send = window.fetch.bind(window)
    window.fetch = (url, init) => {
      if (String(url).endsWith('/order-changes')) init?.signal?.addEventListener('abort', () => {
        document.documentElement.dataset.waitStopped = 'yes'
      })
      return send(url, init)
    }
  })
  await page.route('**/api/venue/1/order-changes', async route => {
    waits++
    await locked
    await route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
  })
  try {
    await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/dashboard')
    await expect.poll(() => waits).toBe(1)
    await page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Разделы', exact: true }).click()
    await page.getByRole('button', { name: 'Показывать только события', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-wait-stopped', 'yes')
    release()
    api.arrive()
    await api.advance(19)
    await expect(page.getByText(/Режим наблюдения. События продолжают/)).toBeVisible()
    await expect(page.locator('.venue-alert-launcher')).toHaveAttribute('aria-description', /Требуют внимания: 1/)
    expect(waits).toBe(1)
    expect(api.writes()).toBe(0)
  } finally { release() }
})

test('a changed Telegram account cannot send the previous staff screen command', async ({ page }) => {
  const api = await installSession(page)
  api.arrive()
  await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/order/71?batchId=2')
  const accept = page.getByRole('button',{name:'Принять позиции'})
  await expect(accept).toBeVisible()
  await api.changeAccount()
  await accept.click()
  await api.event('activated')
  await expect(page.getByText('Аккаунт изменился',{exact:true})).toBeVisible()
  expect(api.writes()).toBe(0)
})

test('adaptive queue follows the authorized order across resize, history, reload and logout', async ({ page }, info) => {
  const api = await installSession(page, info.project.name === 'webkit')
  api.arrive()
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.goto('?mode=home&entry=venue&venueId=1#/orders')
  const queue = page.locator('.queue-pane')
  const detail = page.locator('.venue-order-detail')
  await queue.getByLabel('Статус').selectOption('new')
  await queue.getByRole('button', { name: 'Открыть' }).click()
  await expect(detail.getByText('Чай', { exact: false }).first()).toBeVisible()
  await expect(queue.getByLabel('Статус')).toHaveValue('new')
  await expect(queue.getByRole('button', { name: 'Открыт', exact: true })).toHaveAttribute('aria-current', 'true')
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  expect((await nav.boundingBox())!.width).toBeLessThan(240)
  const snapshot = async (name: string) => {
    await page.evaluate(() => window.scrollTo(0, 0))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css' })
  }
  await snapshot('desktop')
  await detail.evaluate(node => node.setAttribute('data-original', 'yes'))
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(queue).toBeHidden()
  await expect(queue.locator('.venue-orders')).toHaveCount(0)
  await snapshot('phone')
  await page.setViewportSize({ width: 820, height: 1024 })
  await expect(queue.getByLabel('Статус')).toHaveValue('new')
  await expect(detail).toHaveAttribute('data-original', 'yes')
  expect((await detail.boundingBox())!.x).toBeGreaterThan((await queue.boundingBox())!.x)
  await expect(queue.getByText('Заказ №71')).toBeVisible()
  await snapshot('tablet')
  await page.goBack()
  await expect(detail).toHaveCount(0)
  await expect(queue.getByLabel('Статус')).toHaveValue('new')
  await page.goForward()
  await expect(detail).toBeVisible()
  await page.reload()
  await expect(detail.getByRole('heading', { name: 'Заказ №71', exact: true })).toBeVisible()
  await expect(queue.getByLabel('Статус')).toHaveValue('new')
  await expect(page.locator('.work-account summary')).toHaveText('Алексей · Работа в Mini App')
  await page.locator('.work-account summary').click()
  await page.getByRole('button', { name: 'Завершить работу в Mini App' }).click()
  await expect(page.getByText(/Рабочая сессия завершена/)).toBeVisible()
  await expect(detail).toHaveCount(0)
  await expect(queue).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Сессия истекла', { exact: true })).toBeVisible()
  expect(api.writes()).toBe(0)
})

for (const pane of ['queue', 'detail']) {
  test(`an access denial in the ${pane} clears the whole order workspace`, async ({ page }) => {
    const api = await installSession(page)
    api.arrive()
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto('?mode=home&entry=venue&venueId=1#/order/71?batchId=2')
    await expect(page.locator('.queue-pane .venue-order-row')).toBeVisible()
    await expect(page.locator('.detail-pane .order-batch')).toBeVisible()
    await page.route('**/api/venue/orders/' + (pane === 'queue' ? 'queue' : '71') + '?*', route =>
      route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } }))
    await page.locator('.' + pane + '-pane').getByRole('button', { name: /Обновить/ }).first().click()
    await expect(page.locator('.venue-error')).toBeVisible()
    await expect(page.locator('.order-workspace, .venue-order-row, .order-batch')).toHaveCount(0)
    await expect(page.locator('.work-account')).toBeHidden()
    expect(api.writes()).toBe(0)
  })
}

test('locking a replaced account hides the previous workspace without signing out the new actor', async ({ page }) => {
  const api = await installSession(page)
  api.arrive()
  await page.goto('?mode=home&entry=venue&venueId=1#/order/71?batchId=2')
  await expect(page.locator('.order-batch')).toBeVisible()
  let logouts = 0
  page.on('request', request => { if (request.url().endsWith('/api/auth/staff/logout')) logouts++ })
  await page.locator('.work-account summary').click()
  await api.changeAccount()
  await page.getByRole('button', { name: 'Завершить работу в Mini App' }).click()
  await expect(page.locator('.order-workspace')).toHaveCount(0)
  await expect(page.getByText(/Алексей/)).toHaveCount(0)
  expect(logouts).toBe(0)
})

async function busyShift(page: Page, dark: boolean) {
  await installSession(page, dark)
  const states = ['new', 'new', 'accepted', 'cooking', 'delivering', 'delivered'] as const
  const totals = [3660, 550, 790, 4160, 640, 820, 3210, 480, 790, 3710, 520, 880, 3560, 460, 700, 3860, 410, 880]
  const orders = totals.map((total, i) => ({
    orderId: 71 + i, displayNumber: 24 + i, batchId: 83 + 3 * i, tableNumber: String(104 + i),
    tableLabel: String(104 + i), activeBatchesCount: i % 3 === 0 ? 3 : 1,
    orderTotalMinor: total * 100, currency: 'RUB',
    status: states[i % states.length], itemsCount: i % 3 === 0 ? 2 : 1,
    createdAt: new Date(Date.parse(start) - i * 151000).toISOString(),
    comment: i === 0 ? 'Морс без льда' : i === 4 ? 'Чай принести вместе с десертом' : null
  }))
  const attention = orders.filter(o => o.status === 'new').map(o => ({
    id: 'batch:' + o.batchId, kind: o.activeBatchesCount > 1 ? 'BATCH_ADDED' : 'ORDER_CREATED',
    orderId: o.orderId, batchId: o.batchId, callId: null, tableId: o.orderId + 20,
    tableNumber: Number(o.tableNumber), createdAt: o.createdAt
  }))
  const calls = [108, 113].map((tableNumber, i) => ({
    id: 'call:' + (11 + i), kind: 'STAFF_CALL_CREATED', orderId: null, callId: 11 + i,
    tableNumber, tableId: tableNumber - 13, createdAt: start
  }))
  await page.route('**/api/venue/1/support/unread-count', route => route.fulfill({ json: { unreadCount: 3 } }))
  await page.route('**/api/venue/1/dashboard?*', route => route.fulfill({ json: {
    ...dashboard, monitoringVersion: 3, attention: [...attention, ...calls], attentionComplete: true, attentionTotalAtLeast: 8,
    activeOrders: 18, occupiedTables: 18, activeTables: 20, refreshedAt: start
  } }))
  await page.route('**/api/venue/orders/queue?*', route => {
    const status = new URL(route.request().url()).searchParams.get('status')
    return route.fulfill({ json: { items: orders.filter(o => !status || status === 'all' || o.status === status), nextCursor: null } })
  })
  const reads: number[] = []
  await page.route(url => /^\/api\/venue\/orders\/\d+$/.test(url.pathname), route => {
    const url = new URL(route.request().url())
    const o = orders.find(item => item.orderId === Number(url.pathname.split('/').at(-1)))!
    expect(url.searchParams.get('venueId')).toBe('1')
    reads.push(o.orderId)
    const batch = (offset: number, status: string, names: [string, number, number][]) => {
      const createdAt = new Date(Date.parse(o.createdAt) - offset * 480000).toISOString()
      const batchId = o.batchId - offset
      return {
        batchId, tabId: o.orderId * 2 + offset % 2, tabType: offset === 1 ? 'PERSONAL' : 'SHARED',
        tabDisplayLabel: offset === 1 ? 'Личный счёт 1' : 'Общий счёт 1', status,
        source: offset === 2 ? 'STAFF' : 'MINIAPP', createdAt, updatedAt: createdAt,
        comment: offset ? null : o.comment, promotionDiscounts: [],
        items: names.map(([name, gross, discount], index) => ({
          name, batchItemId: 10 * batchId + index, itemId: 500 + index + offset * 2,
          qty: 1, itemStatus: 'active', currency: 'RUB', isExcluded: false,
          lineGrossMinor: gross, linePayableMinor: gross - discount, manualDiscountMinor: discount,
          discountPercent: discount ? 10 : null, promoDiscountMinor: 0
        }))
      }
    }
    const batches = o.activeBatchesCount === 1 ? [batch(0, o.status, [['Жасминовый чай', o.orderTotalMinor, 0]])] : [
      batch(2, 'delivered', [['Кальян классический', o.orderTotalMinor - 126000, 0]]),
      batch(1, 'accepted', [['Чай с облепихой', 60000, 6000]]),
      batch(0, o.status, [['Клюквенный морс', 30000, 0], ['Чизкейк', 42000, 0]])
    ]
    const discount = batches.length > 1 ? 6000 : 0
    const gross = o.orderTotalMinor + discount
    return route.fulfill({ json: { order: {
      orderId: o.orderId, displayNumber: o.displayNumber, venueId: 1, tableId: o.orderId + 20,
      tableNumber: o.tableNumber, tableLabel: o.tableLabel, timezone: 'Europe/Moscow',
      createdAt: batches[0].createdAt, updatedAt: o.createdAt, status: o.status, supportsBatchActions: true,
      hasUnsettledSplitBill: true, batches, bill: { currency: 'RUB', grossTotalMinor: gross,
        manualDiscountTotalMinor: discount, finalPayableTotalMinor: gross - discount, promoDiscounts: [], loyaltyDiscounts: [],
        promoDiscountTotalMinor: 0, loyaltyDiscountTotalMinor: 0, excludedTotalMinor: 0, canceledTotalMinor: 0,
        rejectedTotalMinor: 0, excludedItems: [] }
    } } })
  })
  return reads
}

test.describe('busy shift', () => {
  test.use({ timezoneId: 'Europe/Moscow', locale: 'ru-RU' })
  for (const [width, height] of [[1366, 900], [820, 1024], [390, 844], [320, 640]]) {
    test(`order workspace at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height })
      const reads = await busyShift(page, width === 820 || width === 320)
      await page.goto('?mode=home&entry=venue&venueId=1#/orders')
      const queue = page.locator('.queue-pane')
      const detail = page.locator('.detail-pane')
      await expect(queue.locator('.venue-order-row')).toHaveCount(18)
      const shot = async (name: string) => {
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.screenshot({ path: info.outputPath(name + '-' + width + '.png'), scale: 'css' })
      }
      const navigation = page.locator('.venue-owner-nav')
      const badge = (route: string) => navigation.locator('[data-nav-route="' + route + '"] .nav-unread-badge')
      await expect(badge('orders')).toHaveText('6')
      if (width >= 1100) {
        await expect(badge('calls')).toHaveText('2')
        await expect(badge('messages')).toHaveText('3')
        await expect(badge('more')).toBeHidden()
      } else await expect(badge('more')).toHaveText('3')
      await expect(queue.locator('.ticket-total')).toHaveCount(18)
      const first = queue.locator('.venue-order-row').first()
      await expect(first).toContainText(/Стол №104.*Дозаказ.*3\s*660\s*₽/)
      await expect(queue).not.toContainText('Комментарий: —')
      expect(reads).toEqual([])
      if (width === 390) await shot('queue')
      await queue.getByRole('button', { name: 'Открыть', exact: true }).first().click()
      await expect(detail.locator('.order-batch')).toHaveCount(3)
      await expect(detail.locator('.order-batch[data-highlighted]')).toContainText('Морс без льда')
      if (width >= 390) await shot('order')
      expect(reads).toEqual([71])
      await expect(detail.locator('.order-bill-total')).toContainText(/Итого по заказу.*3\s*660,00/)
      await expect(detail.locator('.venue-order-bill')).toContainText(/Скидка заведения.*−60,00/)
      await expect(detail).not.toContainText(/−0,00|сумма 300,00/)
      await expect(detail.getByRole('link', { name: 'Открыть стол и расчёт' })).toHaveAttribute(
        'href', '#/hall?work=table&tableVenue=1&tableId=91&focusOrder=71&focusBatch=83')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      if (width >= 760) {
        const list = queue.locator('.venue-orders-list')
        const move = (node: HTMLElement) => { node.scrollTop = 190; return node.scrollTop }
        const before = await detail.evaluate(move)
        expect(before).toBeGreaterThan(0)
        const queueTop = await list.evaluate(move)
        expect(queueTop).toBeGreaterThan(0)
        expect(await detail.evaluate(node => node.scrollTop)).toBe(before)
        await detail.evaluate(node => { node.scrollTop = 0 })
        expect(await list.evaluate(node => node.scrollTop)).toBe(queueTop)
        await queue.locator('[data-order-id="74"] button').click()
        await expect(detail.getByRole('heading', { name: 'Заказ №27', exact: true })).toBeVisible()
        await expect(queue.locator('[data-order-id="74"] button')).toHaveAttribute('aria-current', 'true')
        expect(await list.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
        expect(reads).toEqual([71, 74])
      } else {
        const accept = detail.getByRole('button', { name: 'Принять позиции' })
        await accept.scrollIntoViewIfNeeded()
        await accept.click({ trial: true })
        const box = (await accept.boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual((await navigation.boundingBox())!.y)
        await page.goBack()
        const last = queue.locator('[data-order-id="88"] button')
        await last.click()
        await expect(detail.getByRole('heading', { name: 'Заказ №41', exact: true })).toBeVisible()
        await expect(detail.locator('.venue-order-bill')).not.toContainText(/Скидка|Акции|Лояльность|до скидок/)
        await page.goBack()
        await expect(last).toBeInViewport({ ratio: .95 })
        await navigation.locator('[data-nav-route="more"]').click()
        await expect(page.locator('.venue-owner-more a[href="#/calls"] .nav-unread-badge')).toHaveText('2')
        await expect(page.locator('[data-owner-messages] .nav-unread-badge')).toHaveText('3')
        expect(reads).toEqual([71, 88])
      }
    })
  }
})

test('queue totals follow saved discounts and flag a later conflicting total without replay', async ({ page }) => {
  await page.setViewportSize({ width: 1240, height: 810 })
  const api = await installSession(page)
  api.arrive()
  let amount = 100000
  let writes = 0
  const order = () => ({
    orderId: 71, venueId: 1, tableId: 12, tableNumber: '104', tableLabel: '104', timezone: 'Europe/Moscow',
    createdAt: start, updatedAt: start, status: 'new', supportsBatchActions: true,
    batches: [{ batchId: 2, createdAt: start, updatedAt: start, status: 'new', source: 'MINIAPP',
      promotionDiscounts: [], items: [{ batchItemId: 102, itemId: 202, name: 'Чай', qty: 1, itemStatus: 'active',
        currency: 'RUB', lineGrossMinor: 100000, linePayableMinor: amount, manualDiscountMinor: 100000 - amount,
        discountPercent: (100000 - amount) / 1000, promoDiscountMinor: 0, isExcluded: false }] }],
    bill: { currency: 'RUB', grossTotalMinor: 100000, manualDiscountTotalMinor: 100000 - amount,
      loyaltyDiscountTotalMinor: 0, promoDiscountTotalMinor: 0, rejectedTotalMinor: 0, canceledTotalMinor: 0,
      excludedTotalMinor: 0, finalPayableTotalMinor: amount, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
  })
  await page.route('**/api/venue/1/dashboard?*', route => route.fulfill({ json: {
    ...dashboard, monitoringVersion: 3, attentionTotalAtLeast: 1,
    attention: [{ ...dashboard.attention[0], kind: 'ORDER_SEND_UNKNOWN', orderId: 71, batchId: 2, id: 'batch:2' }]
  } }))
  await page.route('**/api/venue/orders/queue?*', route => route.fulfill({ json: { items: [{
    orderId: 71, batchId: 2, tableNumber: '104', tableLabel: '104', itemsCount: 1, createdAt: start, status: 'new',
    orderTotalMinor: amount, currency: 'RUB'
  }] } }))
  await page.route('**/api/venue/orders/71?*', route => route.fulfill({ json: { order: order() } }))
  await page.route('**/api/venue/orders/71/items/102/discount?*', route => {
    expect(route.request().postDataJSON()).toEqual({ discountPercent: 10 })
    writes++
    amount = 90000
    return route.fulfill({ json: { applied: true, order: order() } })
  })
  await page.goto('?mode=home&entry=venue&venueId=1#/order/71?batchId=2')
  const queue = page.locator('.queue-pane')
  const detail = page.locator('.detail-pane')
  const notice = detail.locator('.order-total-warning')
  await expect(page.locator('[data-nav-route="orders"] .nav-unread-badge')).toHaveText('1')
  await expect(queue.locator('.ticket-total')).toContainText(/1\s*000\s*₽/)
  await expect(detail.locator('.order-bill-total')).toContainText(/1\s*000,00/)
  page.once('dialog', dialog => dialog.accept('10'))
  await detail.getByRole('button', { name: 'Скидка', exact: true }).click()
  await expect(queue.locator('.ticket-total')).toContainText(/900\s*₽/)
  await expect(detail.locator('.order-bill-total')).toContainText(/900,00/)
  await expect(notice).toBeHidden()
  amount = 0
  await queue.getByRole('button', { name: 'Обновить' }).click()
  await expect(notice).toBeVisible()
  await expect(detail.locator('.order-bill-total')).toContainText(/900,00/)
  await detail.getByRole('button', { name: 'Обновить заказ' }).click()
  await expect(detail.locator('.order-bill-total strong')).toHaveText(/0,00\s*₽/)
  await expect(queue.locator('.ticket-total')).toHaveText(/Итого по заказу 0\s*₽/)
  await expect(notice).toBeHidden()
  expect(writes).toBe(1)
})

for (const status of [401, 403]) {
  test(`denied batch POST ${status} clears both panes without another poll or write`, async ({ page }) => {
    const api = await installSession(page)
    api.arrive()
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto('?mode=home&entry=venue&venueId=1#/order/71?batchId=2')
    await expect(page.locator('.queue-pane .venue-order-row')).toBeVisible()
    const accept = page.locator('.detail-pane [data-batch-id="2"]').getByRole('button', { name: 'Принять позиции' })
    await expect(accept).toBeVisible()
    const polls = api.polls()
    let posts = 0
    await page.route('**/api/venue/orders/71/status?*', route => {
      expect(route.request().method()).toBe('POST')
      expect(route.request().postDataJSON()).toMatchObject({ batchId: 2, nextStatus: 'accepted' })
      posts++
      return route.fulfill({ status, json: { error: { code: status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED' } } })
    })
    await accept.click()
    await expect(page.locator('.order-workspace, .venue-order-row, .order-batch')).toHaveCount(0)
    await expect(page.locator('.work-account')).toBeHidden()
    expect(posts).toBe(1)
    expect(api.polls()).toBe(polls)
    expect(api.writes()).toBe(0)
  })
}
