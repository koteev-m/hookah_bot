import { expect, test, type Page } from '@playwright/test'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const originTime = 1_900_000_000
const owner = dashboard.userId
const staffSessionId = '40000000-0000-4000-8000-000000000001'
const start = '2030-03-17T17:46:40Z'

async function installSession(page: Page) {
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
  await page.clock.install({ time: new Date(originTime * 1000) })
  await page.clock.pauseAt(new Date(originTime * 1000 + 1000))
  await page.addInitScript(({ userId }) => {
    const listeners = new Map<string, Set<() => void>>()
    const app = {
      initData: 'synthetic-launch', initDataUnsafe: { user: { id: userId } },
      colorScheme: 'light', themeParams: {}, isActive: true, ready() {}, expand() {},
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
  }, { userId: owner })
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
      return route.fulfill({ json: { ...dashboard, attention, attentionTotalAtLeast: attention.length,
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
      orderId: 71, venueId: 1, tableId: 12, tableNumber: '104', tableLabel: '104',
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
  const advance = async (seconds: number, waitForPoll = true) => {
    const before = polls
    now += seconds
    await page.clock.fastForward(seconds * 1000)
    if (waitForPoll) {
      await expect.poll(() => polls, { timeout: 8000 }).toBeGreaterThan(before)
      await expect.poll(async () => {
        const notice = page.locator('.venue-staff-session-notice')
        return !await notice.isVisible() || (await notice.innerText()).includes('Режим наблюдения.')
      }).toBe(true)
      await expect(page.getByRole('button', { name: 'Обновить события', exact: true, includeHidden: true })).toBeEnabled()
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
  await expect(page.getByRole('button',{name:'Обновить события',exact:true,includeHidden:true})).toBeEnabled()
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

test('monitor-only keeps incoming events alive, blocks commands and retries logout after reload', async ({ page }) => {
  const api = await installSession(page)
  await page.goto('?mode=home&entry=venue&visit=restore&venueId=1#/dashboard')
  await expect.poll(api.polls).toBeGreaterThan(0)
  await page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Ещё',exact:true}).click()
  await page.getByRole('button',{name:'Режим наблюдения',exact:true}).click()
  await expect(page.getByText(/Режим наблюдения. События продолжают/)).toBeVisible()
  await api.advance(540)
  await expect(page.getByRole('navigation',{name:'Основная навигация'})).toBeHidden()
  expect(api.refreshes()).toBe(1)
  api.loseNextLogout()
  await page.getByRole('button',{name:'Завершить рабочую сессию',exact:true}).click()
  await expect(page.getByText(/Не удалось подтвердить завершение/)).toBeVisible()
  await page.reload()
  await expect(page.getByText('Сессия истекла',{exact:true})).toBeVisible()
  await page.goto('?mode=home&entry=guest&visit=restore#/catalog')
  await expect.poll(() => api.observed.some(r => r.path === '/api/venue/me' && r.token === 'Bearer general-'+owner)).toBe(true)
  await expect(page.getByText('Сессия истекла',{exact:true})).toHaveCount(0)
  expect(api.writes()).toBe(0)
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
