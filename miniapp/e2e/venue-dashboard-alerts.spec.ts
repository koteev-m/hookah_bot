import { expect, test, type Page } from '@playwright/test'
import type { DashboardSnapshot } from '../src/shared/api/venueDashboardApi'
import type { HallState, HallTable, TableBooking, SeatingCommand } from '../src/shared/api/seating'
import { salePaid, salePayable, type AccountingCommand, type AccountingReport, type AccountingSale } from '../src/shared/api/accounting'
import accountingWire from './fixtures/accounting-http.json' with { type: 'json' }
import httpContract from './fixtures/venue-dashboard-http.json' with { type: 'json' }
import { writeFileSync } from 'node:fs'

const permissions = ['ORDER_QUEUE_VIEW', 'ORDER_STATUS_UPDATE', 'BOOKING_VIEW', 'MENU_VIEW', 'TABLE_VIEW', 'STAFF_CHAT_LINK']
const event = (id: string, kind: 'ORDER_CREATED' | 'BATCH_ADDED' | 'STAFF_CALL_CREATED' = 'ORDER_CREATED') => ({
  id, kind, orderId: id.startsWith('batch:') ? 10 : null, callId: id.startsWith('call:') ? Number(id.split(':')[1]) : null,
  tableNumber: 3, createdAt: '2026-11-09T08:00:00Z'
})
function empty(venueId = 1, role = 'OWNER', userId = 103): DashboardSnapshot {
  return { venueId, userId, role, permissions, monitoringVersion: 2, eventCapacity: 256, attentionComplete: true, attentionTotalAtLeast: 0, attention: [], activeOrders: 0, callsInWork: 0,
    bookingsPending: 2, occupiedTables: 1, activeTables: 4, unavailableItems: 2, unavailableOptions: 1,
    accountingOpenedAt: null, staffChatLinked: role === 'STAFF' ? null : true, venueStatus: 'PUBLISHED',
    subscriptionStatus: role === 'OWNER' ? 'PAST_DUE' : null, refreshedAt: '2026-11-09T08:00:00Z' }
}
async function fixture(page: Page, initial = empty(), initialHall?: HallState, initialFailure = 0, appEntry: boolean | 'platform-owner' = false) {
  let snapshot = initial
  let hall = initialHall
  let fail = initialFailure
  let requests = 0
  let mutations = 0
  let delay: Promise<void> | null = null
  let meDelay: Promise<void> | null = null
  let meRequests = 0
  await page.addInitScript(({ initialUserId, appEntry }) => {
    const state = window as unknown as { tones: number; blocked: boolean; holdDelivery: boolean; notices: unknown[]; permissionClicks: number; emit: (name: string) => void }
    state.tones = 0; state.blocked = false; state.notices = []; state.permissionClicks = 0
    const handlers = new Map<string, Set<() => void>>()
    const telegramBack = document.createElement('button')
    telegramBack.textContent = 'Telegram Back'; telegramBack.hidden = true
    telegramBack.style.cssText = 'position:fixed;top:0;left:0;height:12px;min-height:0;padding:0;font-size:10px;z-index:10000'
    if (!appEntry) document.addEventListener('DOMContentLoaded', () => document.body.append(telegramBack), { once: true })
    const user = Number(sessionStorage.getItem('dashboard-user') ?? initialUserId)
    Object.assign(window, { Telegram: { WebApp: { initData: appEntry ? 'synthetic' : undefined, initDataUnsafe: { user: { id: user } }, ready() {}, expand() {},
      BackButton: { show() { telegramBack.hidden = false }, hide() { telegramBack.hidden = true },
        onClick(callback: () => void) { telegramBack.addEventListener('click', callback) },
        offClick(callback: () => void) { telegramBack.removeEventListener('click', callback) } },
      onEvent(name: string, fn: () => void) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name)!.add(fn) },
      offEvent(name: string, fn: () => void) { handlers.get(name)?.delete(fn) }
    } } })
    state.emit = name => handlers.get(name)?.forEach(fn => fn())
    Object.assign(window, { testTelegramBack: () => telegramBack.click() })
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:${user}`, JSON.stringify({ token: 'synthetic', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 }))
    class Audio {
      state = 'suspended'; currentTime = 0; destination = {}
      async resume() { if (state.blocked) throw new Error('autoplay'); this.state = 'running' }
      async suspend() { this.state = 'suspended' }
      async close() { this.state = 'closed' }
      createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} } }
      createOscillator() { return { frequency: { value: 0, setValueAtTime() {} }, connect() {}, disconnect() {}, start() { if (state.blocked) throw new Error('blocked'); state.tones++ }, stop() { if (!state.holdDelivery) queueMicrotask(() => { this.onended?.() }) }, onended: null as (() => void) | null } }
    }
    class Notice {
      static permission = 'default'
      static async requestPermission() { state.permissionClicks++; Notice.permission = 'granted'; return 'granted' }
      constructor(title: string, options: unknown) { state.notices.push({ title, options }) }
      close() {}
    }
    Object.assign(window, { AudioContext: Audio, Notification: Notice })
  }, { initialUserId: initial.userId, appEntry })
  await page.route('**/miniapp/dashboard-test*', route => route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/miniapp/src/style.css"><link rel="stylesheet" href="/miniapp/src/theme.css"></head><body><div id="app"></div><script type="module">import {mountVenueApp} from "/miniapp/src/screens/venueApp.ts"; import {bindAppTheme} from "/miniapp/src/shared/ui/appTheme.ts"; bindAppTheme(document.documentElement); window.mountAgain=()=>mountVenueApp({root:document.querySelector("#app"),backendUrl:location.origin}); window.mountAgain();</script></body></html>' }))
  await page.route('**/api/venue/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET') mutations++
    if (path === '/api/venue/me') {
      meRequests++
      const body = { userId: snapshot.userId, venues: [1, 2].map(venueId => ({ venueId, role: snapshot.role,
        permissions: snapshot.role === 'STAFF' ? snapshot.permissions.filter(p => p !== 'STAFF_CHAT_LINK') : snapshot.permissions,
        venueName: appEntry && venueId === 1 ? 'Микс' : `Заведение ${venueId}`,
        venueCity: appEntry && venueId === 1 ? 'Москва' : null, venueStatus: 'PUBLISHED' })) }
      if (meDelay) await meDelay
      return route.fulfill({ json: body })
    }
    if (/\/hall$/.test(path) && hall) return route.fulfill({ json: hall })
    if (/\/dashboard$/.test(path)) {
      requests++
      const captured = structuredClone(snapshot)
      const capturedFailure = fail
      captured.attentionTotalAtLeast = captured.attentionComplete ? captured.attention.length : 257
      captured.venueId = Number(path.split('/')[3])
      if (captured.venueId !== snapshot.venueId) { captured.attention = []; captured.attentionTotalAtLeast = 0 }
      if (delay) await delay
      if (capturedFailure) return route.fulfill({ status: capturedFailure, json: { error: { code: capturedFailure === 403 ? 'FORBIDDEN' : 'UNAVAILABLE' } } })
      return route.fulfill({ json: captured })
    }
    if (path === '/api/venue/orders/queue') return route.fulfill({ json: { items: [], nextCursor: null } })
    return route.fulfill({ json: { items: [], unreadCount: 0 } })
  })
  if (appEntry) {
    await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
    await page.route('**/api/auth/telegram', async route => route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: initial.userId },
      expiresAtEpochSeconds: await page.evaluate(() => Math.floor(Date.now() / 1000) + 3600)
    } }))
    await page.route('**/api/platform/me', route => appEntry === 'platform-owner'
      ? route.fulfill({ json: { ok: true, ownerUserId: initial.userId } })
      : route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } }))
    await page.route('**/api/guest/table/restore?*', route => route.fulfill({ json: { visitProtocol: 1, context: null } }))
  }
  await page.goto(appEntry ? '?mode=home&entry=venue&venueId=1#/dashboard' : 'dashboard-test?venueId=1#/dashboard')
  if (!initialFailure) {
    await expect(monitorButton(page)).toHaveAccessibleDescription(/Требуют внимания: \d/)
  }
  return { set(value: DashboardSnapshot) { snapshot = value }, setHall(value: HallState) { hall = value }, fail(status: number) { fail = status }, requests: () => requests,
    mutations: () => mutations, hold(promise: Promise<void> | null) { delay = promise },
    holdMe(promise: Promise<void> | null) { meDelay = promise }, meRequests: () => meRequests }
}
function monitorButton(page: Page, count?: string) {
  const compact = page.getByRole('button', { name: /^События и звук\./ })
  return count
    ? compact.and(page.locator(`[aria-description="${count}"]`)).or(page.getByRole('button', { name: count, exact: true }))
    : compact.or(page.getByRole('button', { name: /^Требуют внимания:/ }))
}
async function openTasks(page: Page) {
  if (!await page.locator('.venue-alert-dialog').isVisible()) await monitorButton(page).click()
}
async function taskAction(page: Page, name: string) {
  await openTasks(page)
  await page.getByRole('dialog', { name: 'Задачи заведения' }).getByRole('button', { name, exact: true }).click()
  await page.keyboard.press('Escape')
}
async function enableSound(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Задачи заведения' })
  const activate = page.getByRole('button', { name: 'События и звук. Разрешить звук', exact: true })
  if (await activate.isVisible()) await activate.click()
  else {
    await openTasks(page)
    const enable = dialog.getByRole('button', { name: 'Включить звук', exact: true })
    const resume = dialog.getByRole('button', { name: 'Разрешить звук', exact: true })
    const switchOn = enable.or(resume)
    const ready = dialog.getByText('Звук на этом устройстве: включён.', { exact: true })
    await expect(switchOn.or(ready)).toBeVisible()
    if (await switchOn.isVisible()) await switchOn.click()
  }
  await page.keyboard.press('Escape')
}
const tones = (page: Page) => page.evaluate(() => (window as unknown as { tones: number }).tones)
const tableActivity = (table: ReturnType<Page['locator']>) => table.locator('.venue-home-table-activity')
async function expandTableActivity(table: ReturnType<Page['locator']>) {
  const details = tableActivity(table)
  if (!await details.evaluate(node => (node as HTMLDetailsElement).open)) await details.locator('summary').click()
}
const workNav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name, exact: true })
const monitorRefresh = (page: Page) =>
  page.locator('.venue-alert-dialog').getByRole('button', { includeHidden: true, name: 'Обновить события', exact: true })
const todayRefresh = (page: Page) =>
  page.locator('.venue-home-overview').getByRole('button', { name: 'Обновить события', exact: true })
const refresh = async (page: Page) => {
  const dashboardRefresh = todayRefresh(page)
  // Refresh an inactive tab without clicking its explicit audio activation control.
  if (await page.getByRole('button', { name: 'События и звук. Разрешить звук', exact: true }).isVisible()) {
    await Promise.all([
      page.waitForResponse(response => /\/api\/venue\/\d+\/dashboard$/.test(new URL(response.url()).pathname)),
      dashboardRefresh.click()
    ])
    // Response headers can arrive while the previous success label is still visible.
    await expect(monitorRefresh(page)).toBeEnabled()
    await expect(page.locator('.venue-alert-status')).toContainText('Связь есть.')
    return
  }
  await openTasks(page)
  await expect(monitorRefresh(page)).toBeEnabled()
  await Promise.all([
    page.waitForResponse(response => /\/api\/venue\/\d+\/dashboard$/.test(new URL(response.url()).pathname)),
    taskAction(page, 'Обновить события')
  ])
  await expect(monitorRefresh(page)).toBeEnabled()
  await expect(page.locator('.venue-alert-status')).toContainText('Связь есть.')
}

for (const role of ['MANAGER', 'STAFF'] as const) {
  test(`venue availability keeps ${role} working without subscription details`, async ({ page }) => {
    await fixture(page, {
      ...empty(1, role),
      activeOrders: 1,
      attention: [event('batch:1')],
      guestAvailability: { available: false, reason: 'GUEST_ACCESS_RESTRICTED' }
    })
    const facts = page.locator('.venue-availability')
    await expect(page.locator('.venue-header .app-subtitle')).toHaveText(/Опубликовано$/)
    await expect(facts.getByText('Публикация: Опубликовано')).toHaveCount(0)
    await expect(facts.getByText('Доступность для гостей: Недоступно')).toBeVisible()
    await expect(facts.getByText('Причина: Доступ для гостей ограничен. Обратитесь к владельцу заведения.')).toBeVisible()
    await expect(page.getByText(/Статус подписки|Оплачено до|Счёт #/)).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Сведения о подписке' })).toHaveCount(0)
    await expect(page.locator('.venue-home-queue').getByRole('combobox', { name: 'Тип события' }).locator('option[value=orders]')).toHaveText(/Заказы.*1/)
  })
}

test('first connection is silent, first batch and append of one order plus calls coalesce and replay is silent', async ({ page }) => {
  const baseline = empty(); baseline.attention = [event('batch:1')]
  const api = await fixture(page, baseline)
  await expect.poll(() => tones(page)).toBe(0)
  await enableSound(page)
  await expect.poll(() => tones(page)).toBe(1)
  const next = { ...baseline,
    attention: [event('batch:1'), event('batch:2', 'BATCH_ADDED'), { ...event('batch:3'), orderId: 20 }, event('call:7', 'STAFF_CALL_CREATED'), event('call:8', 'STAFF_CALL_CREATED')], activeOrders: 2 }
  api.set(next); await refresh(page)
  await expect(monitorButton(page, 'Требуют внимания: 5')).toBeVisible()
  await expect(page.locator('.venue-alert-dialog [data-event-id="batch:3"]').getByRole('link', { includeHidden: true, name: /Первый заказ/ })).toHaveAttribute('href', '#/orders/20')
  await expect.poll(() => tones(page)).toBe(2)
  await refresh(page); await expect.poll(() => tones(page)).toBe(2)
  await openTasks(page); await page.locator('.venue-alert-dialog').getByRole('link', { includeHidden: true, name: /Дозаказ/ }).first().click()
  await expect(page).toHaveURL(/#\/orders\/10$/)
  await expect(page.locator('.venue-alerts')).toHaveCount(1)
  await refresh(page); await expect.poll(() => tones(page)).toBe(2)
  expect(api.mutations()).toBe(0)
  await page.reload()
  await expect(monitorButton(page, 'Требуют внимания: 5')).toBeVisible()
  await expect.poll(() => tones(page)).toBe(0)
  await enableSound(page); await refresh(page)
  await expect.poll(() => tones(page)).toBe(1)
})

test('manual refresh during a slow read keeps its order and sound when the one follow-up fails', async ({ page }) => {
  const api = await fixture(page)
  await enableSound(page)
  await expect.poll(() => tones(page)).toBe(1)
  await expect(monitorRefresh(page)).toBeEnabled()
  const before = api.requests()
  let release!: () => void
  api.hold(new Promise<void>(resolve => { release = resolve }))
  api.set({ ...empty(), attention: [event('batch:42', 'BATCH_ADDED')] })
  await todayRefresh(page).click()
  await expect.poll(api.requests).toBe(before + 1)
  api.fail(503)
  await todayRefresh(page).click()
  await todayRefresh(page).click()
  expect(api.requests()).toBe(before + 1)
  api.hold(null)
  release()
  await expect(page.locator('.venue-home-status')).toContainText('устарел')
  await expect(monitorRefresh(page)).toBeEnabled()
  expect(api.requests()).toBe(before + 2)
  await expect(page.locator('.venue-alert-row[data-event-id="batch:42"]')).toHaveCount(1)
  expect(await tones(page)).toBe(2)
  api.fail(0)
  await todayRefresh(page).click()
  await expect(monitorRefresh(page)).toBeEnabled()
  await expect(page.locator('.venue-home-queue [data-work-event="batch:42"]')).toBeVisible()
  expect(await tones(page)).toBe(2)
  expect(api.mutations()).toBe(0)
})

test('offline recovery catches lower delayed IDs and already handled creations without a sound storm', async ({ page }) => {
  const api = await fixture(page)
  await enableSound(page)
  api.fail(503); await taskAction(page, 'Обновить события')
  await expect(page.locator('.venue-alert-status')).toContainText('Нет связи')
  await page.evaluate(() => (window as unknown as { emit: (s: string) => void }).emit('deactivated'))
  const before = api.requests()
  api.set({ ...empty(), attention: [event('batch:9', 'BATCH_ADDED')] })
  await page.clock.install(); await page.clock.runFor(45000)
  expect(api.requests()).toBe(before)
  api.fail(0)
  await page.evaluate(() => (window as unknown as { emit: (s: string) => void }).emit('activated'))
  await expect(monitorButton(page, 'Требуют внимания: 1')).toBeVisible()
  await expect.poll(() => tones(page)).toBe(2)
  await refresh(page); await expect.poll(() => tones(page)).toBe(2)
  await expect(page.locator('.venue-alert-status')).toContainText('Последнее успешное обновление:')
})

test('bounded repeats and local mute do not ACK, toggle and volume are device only', async ({ page }) => {
  const api = await fixture(page)
  await page.clock.install()
  await enableSound(page)
  api.set({ ...empty(), attention: [event('call:1', 'STAFF_CALL_CREATED')] })
  await refresh(page); await expect.poll(() => tones(page)).toBe(2)
  await page.clock.runFor(61000); await refresh(page); await expect.poll(() => tones(page)).toBe(3)
  await page.clock.runFor(61000); await refresh(page); await expect.poll(() => tones(page)).toBe(4)
  await page.clock.runFor(180000); await refresh(page); await expect.poll(() => tones(page)).toBe(4)
  api.set({ ...empty(), attention: [event('call:2', 'STAFF_CALL_CREATED')] })
  await refresh(page); await expect.poll(() => tones(page)).toBe(5)
  await taskAction(page, 'Приглушить на устройстве')
  await expect(page.getByRole('button', { includeHidden: true, name: 'Приглушено на устройстве', exact: true })).toBeDisabled()
  await page.clock.runFor(61000); await refresh(page); await expect.poll(() => tones(page)).toBe(5)
  await openTasks(page); await page.getByText('Оповещения на этом устройстве', { exact: true }).click()
  await page.getByLabel('Громкость сигнала').fill('25')
  await taskAction(page, 'Выключить звук')
  api.set({ ...empty(), attention: [event('call:3', 'STAFF_CALL_CREATED')] })
  await refresh(page); await expect.poll(() => tones(page)).toBe(5)
  expect(api.mutations()).toBe(0)
})

test('autoplay rejection and unavailable storage fail safely with visual alerts', async ({ page }) => {
  const api = await fixture(page)
  await page.evaluate(() => { (window as unknown as { blocked: boolean }).blocked = true })
  await enableSound(page)
  await expect(page.locator('.venue-alerts')).toContainText('нужно разрешить звук')
  api.set({ ...empty(), attention: [event('batch:1')] }); await refresh(page)
  await expect.poll(() => tones(page)).toBe(0)
  await page.evaluate(() => { (window as unknown as { blocked: boolean }).blocked = false })
  await enableSound(page); await expect.poll(() => tones(page)).toBe(2)
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('quota') } })
  api.set({ ...empty(), attention: [event('batch:2', 'BATCH_ADDED')] }); await refresh(page)
  await expect(page.locator('.venue-alerts')).toContainText('Хранилище недоступно')
  await expect(page.locator('.venue-alerts')).not.toContainText('Новых ожидающих событий после предыдущего обновления:')
  await refresh(page)
  await expect(page.locator('.venue-alerts')).not.toContainText('Новых ожидающих событий после предыдущего обновления:')
  await expect.poll(() => tones(page)).toBe(2)
})

test('venue and role switches discard late responses and denied access clears the snapshot', async ({ page }) => {
  const api = await fixture(page)
  api.set({ ...empty(), attention: [event('batch:1')] }); await refresh(page)
  let release!: () => void
  api.hold(new Promise<void>(resolve => { release = resolve }))
  await taskAction(page, 'Обновить события')
  await page.getByRole('combobox', { name: 'Выбрать заведение' }).selectOption('2')
  api.hold(null); release()
  await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
  await expect(page.locator('.venue-alert-list')).not.toContainText('Новый заказ')
  api.set({ ...empty(2, 'STAFF'), attention: [] }); await refresh(page)
  await expect(page.locator('.venue-header')).toContainText('персонал')
  await expect(page.getByRole('link', { includeHidden: true, name: /Чат персонала:/ })).toHaveCount(0)
  api.fail(403); await taskAction(page, 'Обновить события')
  await expect(page.getByText('Оповещения остановлены:', { exact: false })).toBeVisible()
  await expect(page.locator('.venue-alert-list')).toHaveCount(0)
})

test('real HTTP capture renders all cockpit cards and retained first batch plus append', async ({ page }, testInfo) => {
  await fixture(page, httpContract as DashboardSnapshot)
  await expect(monitorButton(page)).toBeInViewport()
  await expect(page.locator('.venue-home-queue option[value=orders]')).toHaveText(/Заказы.*2/)
  await expect(page.locator('.venue-home-queue [data-work-event]')).toHaveCount(3)
  await expect(page.getByRole('link', { includeHidden: true, name: /Первый заказ · стол 1/ })).toHaveAttribute('href', '#/orders/1')
  await expect(page.getByRole('link', { includeHidden: true, name: /Дозаказ · новые позиции · стол 1/ })).toHaveAttribute('href', '#/orders/1')
  await expect(page.getByRole('link', { includeHidden: true, name: /Вызов персонала · стол 1/ })).toHaveAttribute('href', '#/calls?callId=1&homeVenue=1')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('dashboard-mobile.png'), fullPage: true })
})

test('visibility pause, timeout, offline and account switch discard stale private state', async ({ page }) => {
  const api = await fixture(page)
  await page.clock.install()
  await enableSound(page)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const before = api.requests()
  await page.clock.runFor(45000); expect(api.requests()).toBe(before)
  api.set({ ...empty(), attention: [event('call:4', 'STAFF_CALL_CREATED')] })
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(monitorButton(page, 'Требуют внимания: 1')).toBeVisible()
  await expect.poll(() => tones(page)).toBe(2)
  let release!: () => void
  api.hold(new Promise<void>(resolve => { release = resolve }))
  await Promise.all([
    page.waitForRequest(request => /\/api\/venue\/\d+\/dashboard$/.test(new URL(request.url()).pathname)),
    taskAction(page, 'Обновить события')
  ])
  await expect(monitorRefresh(page)).toBeDisabled()
  await page.clock.runFor(10001)
  await expect(page.locator('.venue-alert-status')).toContainText('Нет связи')
  api.hold(null); release()
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); dispatchEvent(new Event('offline')) })
  const offlineRequests = api.requests()
  await page.clock.runFor(30000); expect(api.requests()).toBe(offlineRequests)
  api.set({ ...empty(1, 'OWNER', 104), attention: [] })
  await page.evaluate(() => {
    const w = window as unknown as { Telegram: { WebApp: { initDataUnsafe: { user: { id: number } } } } }
    w.Telegram.WebApp.initDataUnsafe.user.id = 104
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:104`, JSON.stringify({ token: 'synthetic', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); dispatchEvent(new Event('online'))
  })
  await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
  await expect(page.locator('.venue-alert-list')).not.toContainText('стол 3')
  await expect.poll(() => tones(page)).toBe(2)
})

test('unsupported Web Locks keeps visual detection and explicitly disables automatic sound', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  const api = await fixture(page)
  await enableSound(page)
  api.set({ ...empty(), attention: [event('batch:1')] }); await refresh(page)
  await expect(page.locator('.venue-alerts')).toContainText('недоступен — только визуальные оповещения')
  await expect.poll(() => tones(page)).toBe(1)
})

test('deactivation during delivery invalidates the count until a current foreground response', async ({ page }) => {
  const api = await fixture(page)
  await enableSound(page)
  await page.getByRole('button', { name: 'Заказы', exact: true }).click()
  const home = workNav(page, 'Сегодня')
  const unknown = 'События всего заведения: данные пока недоступны'
  await expect(home).toHaveAccessibleDescription('Ожидают действия во всём заведении: 0')
  api.set({ ...empty(), attention: [event('call:93', 'STAFF_CALL_CREATED')] })
  await page.evaluate(() => { (window as unknown as { holdDelivery: boolean }).holdDelivery = true })
  await taskAction(page, 'Обновить события')
  await expect.poll(() => tones(page)).toBe(2)
  await page.evaluate(() => (window as unknown as { emit: (name: string) => void }).emit('deactivated'))
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].lease
  )).toBeNull()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(home).toHaveAccessibleDescription(unknown)
  await expect(page.locator('.venue-alert-status')).toContainText('Mini App неактивен')
  await page.evaluate(() => {
    const fixture = window as unknown as { holdDelivery: boolean; emit: (name: string) => void }
    fixture.holdDelivery = false
    fixture.emit('activated')
  })
  await expect(home).toHaveAccessibleDescription('Ожидают действия во всём заведении: 1')
})

test('Web Locks rejection falls back to visual updates without automatic signals', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: { request: async () => { throw new Error('SecurityError') } } }))
  const api = await fixture(page)
  await enableSound(page)
  api.set({ ...empty(), attention: [event('batch:1')] }); await refresh(page)
  await expect(monitorButton(page, 'Требуют внимания: 1')).toBeVisible()
  await expect(page.locator('.venue-alerts')).toContainText('недоступна координация — только визуальные оповещения')
  await expect.poll(() => tones(page)).toBe(1)
})

test('401 clears facts and stops polling until explicit access recovery', async ({ page }) => {
  const api = await fixture(page)
  api.set({ ...empty(), attention: [event('call:1', 'STAFF_CALL_CREATED')] }); await refresh(page)
  api.fail(401)
  await taskAction(page, 'Обновить события')
  await expect(page.locator('.venue-alerts')).toHaveCount(0)
  await expect(page.locator('.venue-alert-list')).toHaveCount(0)
  const requests = api.requests()
  await page.clock.install(); await page.clock.runFor(45000)
  expect(api.requests()).toBe(requests)
})

test('repeat mount and competing windows reserve each new event once, notifications contain no customer data', async ({ page, context }) => {
  const api = await fixture(page)
  await openTasks(page); await page.getByText('Оповещения на этом устройстве', { exact: true }).click()
  await taskAction(page, 'Включить системные уведомления')
  expect(await page.evaluate(() => (window as unknown as { permissionClicks: number }).permissionClicks)).toBe(1)
  await enableSound(page)
  await page.evaluate(() => (window as unknown as { mountAgain: () => void }).mountAgain())
  await expect(page.locator('.venue-alerts')).toHaveCount(1)
  await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
  await enableSound(page)
  await openTasks(page); await page.getByText('Оповещения на этом устройстве', { exact: true }).click()
  await taskAction(page, 'Включить системные уведомления')
  const second = await context.newPage()
  const api2 = await fixture(second)
  await enableSound(second)
  const next = { ...empty(), attention: [event('batch:1'), event('call:2', 'STAFF_CALL_CREATED')] }
  api.set(next); api2.set(next)
  await refresh(page); await refresh(second)
  expect(await tones(page) + await tones(second)).toBe(4) // three explicit enable checks + one arrival
  const notices = await page.evaluate(() => (window as unknown as { notices: Array<{ title: string; options: { body: string } }> }).notices)
  expect(notices).toEqual([{ title: 'Событие заведения', options: { body: 'Проверьте оперативный экран Mini App.', tag: 'hookah-venue-attention', silent: true } }])
})

test('403 unmounts private calls before delayed me and rejects late private 200 and stale access', async ({ page }) => {
  const api = await fixture(page)
  let holdPrivate = false
  let releasePrivate!: () => void
  const privateBarrier = new Promise<void>(resolve => { releasePrivate = resolve })
  await page.route('**/api/venue/1/staff-calls**', async route => {
    if (holdPrivate) await privateBarrier
    return route.fulfill({ json: { items: [{ id: 91, tableId: 1, tableNumber: 3, reason: 'COME', reasonLabel: 'Подойти', status: 'NEW', statusLabel: 'Новый', createdAt: '2026-11-09T08:00:00Z', guestDisplayName: 'Приватный гость', comment: 'Приватный комментарий' }] } })
  })
  await page.evaluate(() => { location.hash = '#/calls' })
  await expect(page.locator('.venue-calls')).toContainText('Приватный гость')
  await expect(page.locator('.venue-calls')).toContainText('Приватный комментарий')
  holdPrivate = true
  await Promise.all([page.waitForRequest(request => request.url().includes('/staff-calls')), page.locator('.venue-calls').getByRole('button', { includeHidden: true, name: 'Обновить', exact: true }).click()])
  let releaseMe!: () => void
  api.holdMe(new Promise<void>(resolve => { releaseMe = resolve }))
  const before = api.meRequests()
  api.fail(403)
  await taskAction(page, 'Обновить события')
  await expect.poll(api.meRequests).toBe(before + 1)
  await expect(page.locator('.venue-calls')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Приватный гость')
  await expect(page.locator('body')).not.toContainText('Приватный комментарий')
  await expect(page.locator('.venue-header')).not.toContainText('владелец')
  releasePrivate()
  await expect(page.locator('body')).not.toContainText('Приватный гость')
  api.fail(0); api.holdMe(null); releaseMe()
  await expect(page).not.toHaveURL(/venueId=1/)
  await expect(page.locator('body')).not.toContainText('Приватный гость')
  expect(api.mutations()).toBe(0)
})

test('late dashboard 200 cannot restore a context cleared by another venue 403', async ({ page }) => {
  const api = await fixture(page)
  let releaseDashboard!: () => void
  api.hold(new Promise<void>(resolve => { releaseDashboard = resolve }))
  await Promise.all([page.waitForRequest(request => request.url().includes('/1/dashboard')), taskAction(page, 'Обновить события')])
  api.hold(null)
  let releaseMe!: () => void
  api.holdMe(new Promise<void>(resolve => { releaseMe = resolve }))
  api.fail(403)
  await page.getByRole('combobox', { name: 'Выбрать заведение' }).selectOption('2')
  await expect.poll(api.meRequests).toBe(2)
  await expect(page.locator('.venue-alerts')).toHaveCount(0)
  releaseDashboard()
  await expect(page.locator('.venue-header')).not.toContainText('владелец')
  await expect(page.locator('.screen-root .venue-owner-home')).toHaveCount(0)
  api.fail(0); api.holdMe(null); releaseMe()
  await expect(page).not.toHaveURL(/venueId=2/)
})

async function switchDashboardAccount(page: Page, id: number) {
  await page.evaluate(id => {
    const w = window as unknown as { Telegram: { WebApp: { initDataUnsafe: { user: { id: number } } } }; emit: (name: string) => void }
    w.Telegram.WebApp.initDataUnsafe.user.id = id
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:${id}`, JSON.stringify({
      token: id === 103 ? 'synthetic' : `synthetic-${id}`, expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600
    }))
    w.emit('activated')
  }, id)
}

test('account change exits Home with the previous actor’s mode grants', async ({ page }) => {
  const api = await fixture(page, empty(), undefined, 0, 'platform-owner')
  await expect(page.getByRole('button', { name: 'Платформа', exact: true })).toBeVisible()
  const before = api.meRequests()
  await switchDashboardAccount(page, 104)
  await expect(page.getByText('Аккаунт изменился', { exact: true })).toBeVisible()
  await expect(page.locator('.home-modes, .venue-shell')).toHaveCount(0)
  expect(api.meRequests()).toBe(before)
  expect(api.mutations()).toBe(0)
})

test('account change never bootstraps the previous menu for another venue', async ({ page }) => {
  const api = await fixture(page)
  await page.route('**/api/venue/menu?*', route => route.fulfill({ json: { venueId: 1, categories: [] } }))
  const opened = page.waitForRequest('**/api/venue/menu?venueId=1')
  await page.evaluate(() => { location.hash = '#/menu' })
  await opened
  const next = { ...empty(2, 'OWNER', 104), permissions: [...permissions, 'MENU_MANAGE'] }
  api.set(next)
  await page.route('**/api/venue/me', route => route.fulfill({ json: { userId: 104, venues: [
    { venueId: 2, role: 'OWNER', permissions: next.permissions, venueName: 'Заведение 2', venueStatus: 'PUBLISHED' }
  ] } }))
  await switchDashboardAccount(page, 104)
  await expect(page).toHaveURL(/venueId=2#\/dashboard$/)
  await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
  expect(api.mutations()).toBe(0)
})

test('stale me actor after account change stays invalid until matching access is obtained', async ({ page }) => {
  const api = await fixture(page)
  let release!: () => void
  api.holdMe(new Promise<void>(resolve => { release = resolve }))
  const before = api.requests()
  const recheck = page.waitForRequest('**/api/venue/me')
  await switchDashboardAccount(page, 104)
  await expect.poll(api.meRequests).toBe(2)
  expect((await recheck).headers().authorization).toBe('Bearer synthetic-104')
  await expect(page.locator('.venue-alerts')).toHaveCount(0)
  await expect(page.locator('.venue-owner-home')).toHaveCount(0)
  api.holdMe(null); release()
  await expect(page.locator('.venue-access-state')).toContainText('Аккаунт изменился')
  await expect(page.locator('.venue-owner-home')).toHaveCount(0)
  expect(api.requests()).toBe(before)
  expect(api.mutations()).toBe(0)
  api.set(empty(1, 'OWNER', 104))
  await page.evaluate(() => sessionStorage.setItem(`hookah_session_token:${location.host}:user:104`, JSON.stringify({ token: 'synthetic-104', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 })))
  await page.getByRole('button', { name: 'Обновить доступ', exact: true }).click()
  await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
})

test('late 401 cannot clear the renewed dashboard after switching accounts and back', async ({ page }) => {
  const api = await fixture(page)
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/delayed', async route => {
    await delayed
    await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED' } } })
  })
  const started = page.waitForRequest('**/api/venue/1/delayed')
  await page.evaluate(async () => {
    const client = '/miniapp/src/shared/api/request.ts'
    const auth = '/miniapp/src/shared/api/auth.ts'
    const { requestApi } = await import(client)
    const { getAccessToken, clearSession } = await import(auth)
    Reflect.set(window, 'delayed', requestApi(location.origin, '/api/venue/1/delayed', {}, { isDebug: false, getAccessToken, clearSession }))
  })
  await started
  for (const id of [104, 103]) {
    api.set(empty(1, 'OWNER', id))
    const recheck = page.waitForRequest('**/api/venue/me')
    await switchDashboardAccount(page, id)
    await recheck
    await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
  }
  release()
  expect(await page.evaluate(() => Reflect.get(window, 'delayed'))).toMatchObject({ ok: false, error: { code: 'REQUEST_ABORTED' } })
  expect(await page.evaluate(() => sessionStorage.getItem(`hookah_session_token:${location.host}:user:103`))).not.toBeNull()
  expect(api.meRequests()).toBe(3)
  expect(api.mutations()).toBe(0)
})

test('confirmed role change cannot reenter the old role from stale me or start a revalidation loop', async ({ page }) => {
  const api = await fixture(page)
  await page.route('**/api/venue/*/dashboard*', route => {
    const venue = Number(new URL(route.request().url()).pathname.split('/')[3])
    return route.fulfill({ json: empty(venue, 'STAFF') })
  })
  await taskAction(page, 'Обновить события')
  await expect(page.locator('.venue-alerts')).toHaveCount(0)
  await expect(page.locator('.venue-header')).not.toContainText('владелец')
  expect(api.meRequests()).toBeLessThanOrEqual(3)
  await page.clock.install(); await page.clock.runFor(45000)
  expect(api.meRequests()).toBeLessThanOrEqual(3)
  api.set(empty(1, 'STAFF'))
  await page.getByRole('button', { includeHidden: true, name: 'Обновить доступ к оповещениям', exact: true }).click()
  await expect(page.locator('.venue-header')).toContainText('персонал')
  await expect(monitorButton(page, 'Требуют внимания: 0')).toBeVisible()
})

test('silent tab discovering first leaves audio pending for enabled tab', async ({ page, context }) => {
  const audible = await fixture(page)
  await enableSound(page)
  const quietPage = await context.newPage()
  const quiet = await fixture(quietPage)
  const next = { ...empty(), attention: [event('call:41', 'STAFF_CALL_CREATED')] }
  audible.set(next); quiet.set(next)
  await refresh(quietPage)
  const before = await quietPage.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].receipts['call:41'])
  expect(before.sounds).toBe(0); expect(before.baseline).toBe(false)
  await refresh(page)
  await expect.poll(() => tones(page)).toBe(2)
  expect(await tones(quietPage)).toBe(0)
  await refresh(quietPage); await refresh(page)
  expect(await tones(page)).toBe(2)
})

test('two enabled tabs concurrently deliver one successful audio receipt', async ({ page, context }) => {
  const a = await fixture(page)
  const bPage = await context.newPage()
  const b = await fixture(bPage)
  await enableSound(page)
  await enableSound(bPage)
  const next = { ...empty(), attention: [event('batch:42', 'BATCH_ADDED')] }
  a.set(next); b.set(next)
  await Promise.all([refresh(page), refresh(bPage)])
  await expect.poll(async () => await tones(page) + await tones(bPage)).toBe(3)
  const receipt = await page.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].receipts['batch:42'])
  expect(receipt.sounds).toBe(1)
  await Promise.all([refresh(page), refresh(bPage)])
  expect(await tones(page) + await tones(bPage)).toBe(3)
})

for (const stale of ['new event', 'live lease', 'silent tab'] as const) {
  test(`a stale first storage read cannot replay a sound already delivered by another tab · ${stale}`, async ({ page, context }) => {
    const first = await fixture(page)
    const nextPage = await context.newPage()
    const second = await fixture(nextPage)
    await enableSound(page)
    if (stale !== 'silent tab') await enableSound(nextPage)
    const key = 'hookah:venue-events:v2'
    const old = await nextPage.evaluate(key => localStorage.getItem(key), key)
    expect(old).not.toBeNull()
    const pending = { ...empty(), attention: [event('batch:43', 'BATCH_ADDED')] }
    first.set(pending)
    await refresh(page)
    const delivered = () => nextPage.evaluate(key => JSON.parse(localStorage.getItem(key)!).scopes[0].receipts['batch:43']?.sounds, key)
    await expect.poll(delivered).toBe(1)
    const expected = stale === 'silent tab' ? 2 : 3
    expect(await tones(page) + await tones(nextPage)).toBe(expected)
    const previous = JSON.parse(old!)
    if (stale === 'live lease') {
      const scope = previous.scopes[0]
      scope.receipts['batch:43'] = { baseline: false, sounds: 0, soundedAt: 0, muted: false, desktop: false, seenAt: Date.now() }
      scope.lease = { owner: 'previous', expires: Date.now() + 8000, audio: ['batch:43'], desktop: [] }
    }
    // WebKit may grant the origin lock before propagating the previous tab's storage update.
    await nextPage.evaluate(({ key, old }) => {
      const getItem = Storage.prototype.getItem
      Storage.prototype.getItem = function (name) {
        if (name !== key) return getItem.call(this, name)
        Storage.prototype.getItem = getItem
        return old
      }
    }, { key, old: JSON.stringify(previous) })
    second.set(pending)
    await refresh(nextPage)
    expect(await tones(page) + await tones(nextPage)).toBe(expected)
    expect(await delivered()).toBe(1)
    await refresh(page)
    expect(await tones(page) + await tones(nextPage)).toBe(expected)
  })
}

test('closed delivery owner leaves an expiring lease and another enabled tab recovers', async ({ page, context }) => {
  const a = await fixture(page)
  const bPage = await context.newPage()
  const b = await fixture(bPage)
  await enableSound(page)
  await enableSound(bPage)
  await page.evaluate(() => { (window as unknown as { holdDelivery: boolean }).holdDelivery = true })
  const next = { ...empty(), attention: [event('call:51', 'STAFF_CALL_CREATED')] }
  a.set(next); b.set(next)
  await taskAction(page, 'Обновить события')
  await expect.poll(() => tones(page)).toBe(2)
  const pending = await bPage.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0])
  expect(pending.receipts['call:51'].sounds).toBe(0)
  expect(pending.lease).not.toBeNull()
  await page.close()
  await bPage.clock.install(); await bPage.clock.runFor(8500)
  await refresh(bPage)
  await expect.poll(() => tones(bPage)).toBe(2)
  const delivered = await bPage.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0])
  expect(delivered.receipts['call:51'].sounds).toBe(1)
  expect(delivered.lease).toBeNull()
})

test('stalled Web Lock has a bounded wait and recovers after its tab closes', async ({ page, context }) => {
  const api = await fixture(page)
  await enableSound(page)
  const holder = await context.newPage()
  await fixture(holder)
  await holder.evaluate(() => {
    void navigator.locks.request('hookah:venue-events:v2:coordination', async () => {
      Object.assign(window, { holding: true })
      await new Promise(() => undefined)
    })
  })
  await expect.poll(() => holder.evaluate(() => (window as unknown as { holding: boolean }).holding)).toBe(true)
  api.set({ ...empty(), attention: [event('call:52', 'STAFF_CALL_CREATED')] })
  await refresh(page)
  await expect(page.locator('.venue-alert-status')).toContainText('Координация вкладок занята')
  await openTasks(page)
  await expect(page.getByRole('button', { includeHidden: true, name: 'Выключить звук', exact: true })).toBeVisible()
  expect(await tones(page)).toBe(1)
  await holder.close()
  await refresh(page)
  await expect.poll(() => tones(page)).toBe(2)
})

test('failed automatic playback is not a receipt and manual enable retries pending audio', async ({ page }) => {
  const api = await fixture(page)
  await enableSound(page)
  await page.evaluate(() => { (window as unknown as { blocked: boolean }).blocked = true })
  api.set({ ...empty(), attention: [event('call:61', 'STAFF_CALL_CREATED')] })
  await refresh(page)
  const failed = await page.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0])
  expect(failed.receipts['call:61'].sounds).toBe(0)
  expect(failed.lease).toBeNull()
  await page.evaluate(() => { (window as unknown as { blocked: boolean }).blocked = false })
  await enableSound(page)
  await expect.poll(() => tones(page)).toBe(3)
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].receipts['call:61'].sounds)).toBe(1)
  await openTasks(page)
  await page.getByText('Оповещения на этом устройстве', { exact: true }).click()
  await page.evaluate(() => { (window as unknown as { holdDelivery: boolean }).holdDelivery = true })
  api.set({ ...empty(), attention: [event('call:61', 'STAFF_CALL_CREATED'), event('call:62', 'STAFF_CALL_CREATED')] })
  await monitorRefresh(page).click()
  await expect.poll(() => page.evaluate(() => Boolean(JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].lease))).toBe(true)
  await page.getByLabel('Громкость сигнала').fill('0')
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].lease)).toBeNull()
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].receipts['call:62'].sounds)).toBe(0)
  await expect(page.locator('.venue-alerts')).toContainText('выключен — громкость сигнала 0')
  await expect(page.locator('.venue-alerts')).not.toContainText('нужно разрешить звук')
  await page.evaluate(() => { (window as unknown as { holdDelivery: boolean }).holdDelivery = false })
  await page.getByLabel('Громкость сигнала').fill('50')
  await page.keyboard.press('Escape')
  await refresh(page)
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes[0].receipts['call:62'].sounds)).toBe(1)
  expect(api.mutations()).toBe(0)
})

test('venue sound preference survives mode navigation and only the new document needs activation', async ({ page }) => {
  await fixture(page, empty(), undefined, 0, true)
  await page.route('**/api/guest/venues?**', route => route.fulfill({ json: { items: [] } }))
  page.on('dialog', dialog => void dialog.accept())
  const panel = page.locator('.venue-alerts')
  const modes = page.getByRole('navigation', { name: 'Режим приложения' })
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  const activate = page.getByRole('button', { name: 'События и звук. Разрешить звук', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Задачи заведения' })
  const preference = () => page.evaluate(() => JSON.parse(localStorage.getItem(
    `hookah:venue-audio:v1:${JSON.stringify([location.origin, 103])}`
  ) ?? '{}').enabled)
  await expect(panel).toHaveAttribute('data-sound', 'off')
  await expect(page.getByRole('button', { name: 'События и звук. Звук выключен' })).toBeVisible()
  await enableSound(page)
  await expect(panel).toHaveAttribute('data-sound', 'ready')
  await expect.poll(preference).toBe(true)
  await nav.getByRole('button', { name: 'Заказы', exact: true }).click()
  await expect(page).toHaveURL(/#\/orders/)
  await nav.getByRole('button', { name: 'Сегодня', exact: true }).click()
  await expect(panel).toHaveCount(1)
  await expect(panel).toHaveAttribute('data-sound', 'ready')
  await expect(activate).toBeHidden()
  await expect(page.getByRole('button', { name: 'События и звук. Звук включён' })).toBeVisible()
  expect(await tones(page)).toBe(1)

  await modes.getByRole('button', { name: 'Гость', exact: true }).click()
  await expect(page).toHaveURL(/entry=guest/)
  await expect(panel).toHaveCount(0)
  expect(await preference()).toBe(true)
  await modes.getByRole('button', { name: 'Заведение', exact: true }).click()
  await expect(panel).toHaveAttribute('data-sound', 'activation')
  await expect(activate).toBeVisible()
  expect(await tones(page)).toBe(0)
  await page.evaluate(() => { (window as unknown as { blocked: boolean }).blocked = true })
  await activate.click()
  await expect(panel).toHaveAttribute('data-sound', 'activation')
  await expect(dialog.getByRole('button', { name: 'Разрешить звук', exact: true })).toBeVisible()
  expect(await preference()).toBe(true)
  expect(await tones(page)).toBe(0)
  await page.keyboard.press('Escape')
  await page.evaluate(() => { (window as unknown as { blocked: boolean }).blocked = false })
  await activate.click()
  await expect(panel).toHaveAttribute('data-sound', 'ready')
  await taskAction(page, 'Выключить звук')
  await expect.poll(preference).toBe(false)
  await page.reload()
  await expect(panel).toHaveAttribute('data-sound', 'off')
  await expect(activate).toBeHidden()
})

test('capacity sentinel and oversized responses explicitly limit monitoring without empty success', async ({ page }) => {
  const api = await fixture(page)
  await enableSound(page)
  api.set({ ...empty(), attention: Array.from({ length: 256 }, (_, i) => event(`batch:${i + 1}`)), attentionComplete: false, attentionTotalAtLeast: 257 })
  await refresh(page)
  await expect(monitorButton(page, 'Требуют внимания: ≥257')).toBeVisible()
  await expect(page.locator('.venue-alert-status')).toContainText('Мониторинг ограничен')
  expect(await tones(page)).toBe(1)
  await page.route('**/api/venue/*/dashboard*', route => route.fulfill({ json: { ...empty(), padding: 'x'.repeat(140000) } }))
  await taskAction(page, 'Обновить события')
  await expect(monitorButton(page, 'Требуют внимания: неизвестно')).toBeVisible()
  await expect(page.locator('.venue-alerts')).not.toContainText('Нет ожидающих событий.')
  const accessChecks = api.meRequests()
  await page.route('**/api/venue/*/dashboard*', route => route.fulfill({ json: { items: [] } }))
  await taskAction(page, 'Обновить события')
  await expect(page.locator('.venue-alert-status')).toContainText('Несовместимый')
  await expect(page.locator('.venue-header')).toContainText('владелец')
  expect(api.meRequests()).toBe(accessChecks)
})

test('rapid receipt capacity preserves enabled preference and resumes pending delivery after grace', async ({ page }) => {
  const api = await fixture(page)
  await page.clock.install()
  await enableSound(page)
  for (let group = 0; group < 2; group++) {
    api.set({ ...empty(), attention: Array.from({ length: 256 }, (_, i) => event(`batch:${group * 256 + i + 1}`)) })
    await refresh(page)
    await expect.poll(() => tones(page)).toBe(group + 2)
  }
  api.set({ ...empty(), attention: Array.from({ length: 256 }, (_, i) => event(`batch:${i + 513}`)) })
  await refresh(page)
  await expect(page.locator('.venue-alert-status')).toContainText('Слишком много событий за короткое время')
  await openTasks(page)
  await expect(page.getByRole('button', { includeHidden: true, name: 'Выключить звук', exact: true })).toBeVisible()
  expect(await tones(page)).toBe(3)
  await page.clock.runFor(31000)
  await refresh(page)
  await expect.poll(() => tones(page)).toBe(4)
  await expect(page.locator('.venue-alert-status')).not.toContainText('Мониторинг ограничен')
})

test('200000 and 400000 legacy IDs never accumulate in bounded ledger and new batches still sound', async ({ page }, testInfo) => {
  const api = await fixture(page)
  await enableSound(page)
  const results: unknown[] = []
  for (const history of [200000, 400000]) {
    const legacy = await page.evaluate(count => {
      const raw = JSON.stringify({ seen: Array.from({ length: count }, (_, i) => `batch:${i + 1}`), signals: {}, muted: [] })
      let accepted = true
      try { localStorage.setItem('hookah:venue-events:v1:legacy', raw) } catch { accepted = false }
      return { history: count, legacyBytes: new TextEncoder().encode(raw).byteLength, legacyAccepted: accepted }
    }, history)
    api.set({ ...empty(), attention: [event(`batch:${history + 1}`, 'BATCH_ADDED')] })
    const started = Date.now()
    await refresh(page)
    const storage = await page.evaluate(() => {
      const raw = localStorage.getItem('hookah:venue-events:v2')!
      const value = JSON.parse(raw)
      return { utf8Bytes: new TextEncoder().encode(raw).byteLength, utf16Bytes: raw.length * 2, scopes: value.scopes.length, receipts: value.scopes.map((scope: { receipts: object }) => Object.keys(scope.receipts).length), legacyPresent: localStorage.getItem('hookah:venue-events:v1:legacy') !== null }
    })
    await expect.poll(() => tones(page)).toBe(history === 200000 ? 2 : 3)
    expect(storage.utf8Bytes).toBeLessThanOrEqual(262144)
    expect(storage.utf16Bytes).toBeLessThanOrEqual(524288)
    expect(storage.legacyPresent).toBe(false)
    results.push({ ...legacy, ...storage, refreshMs: Date.now() - started, arrivalSound: true })
  }
  writeFileSync(testInfo.outputPath('capacity-browser.json'), JSON.stringify(results, null, 2))
})

test('logout hides a private global notice in both tabs before a throttled response', async ({ page, context }) => {
  const deviceId = '6bc8227a-924c-4193-8fb7-3f3543928204'
  const now = Math.floor(Date.now() / 1000)
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) return route.fallback()
    if (path === '/api/auth/web/session') return route.fulfill({ json: {
      userId: 107, deviceId, trusted: false, token: 'fixture', expiresAt: now + 3600, tokenExpiresAt: now + 600, confirmedUntil: now + 300
    } })
    if (path === '/api/auth/web/devices') return route.fulfill({ json: { devices: [], passkeyIds: [] } })
    if (path === '/api/venue/me') return route.fulfill({ json: { userId: 107, venues: [] } })
    return route.abort()
  })
  const sibling = await context.newPage()
  const notice = async (tab: Page) => tab.evaluate(async () => {
    const path = '/miniapp/src/shared/ui/toast.ts'
    const { showToast } = await import(path)
    showToast('Укажите время для сотрудника: Тестовый Сотрудник', { durationMs: 60000 })
  })
  const exit = page.getByRole('button', { name: 'Выйти из аккаунта в этом браузере' })
  for (const tab of [page, sibling]) {
    await tab.goto('web.html#/venue')
    await expect(tab.getByRole('button', { name: 'Выйти из аккаунта в этом браузере' })).toBeVisible()
    await notice(tab)
    await expect(tab.locator('.toast')).toContainText('Тестовый Сотрудник')
  }
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/auth/web/logout', async route => {
    await held
    await route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, json: {} })
  })
  await exit.click()
  try {
    await expect(sibling.getByText('Выход не подтверждён')).toBeVisible()
    for (const tab of [page, sibling]) {
      await expect(tab.locator('.toast')).toHaveCount(0)
      await notice(tab)
      await expect(tab.locator('body')).not.toContainText('Тестовый Сотрудник')
    }
  } finally { release() }
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  await expect(page.locator('.toast')).toHaveCount(0)
})

test('disposing an old order notice preserves a newer error and its timeout', async ({ page }) => {
  await page.clock.install()
  await fixture(page)
  await page.evaluate(async () => {
    const { showToast } = await import('/miniapp/src/shared/ui/toast.ts')
    const dismissOrder = showToast('Позиции приняты', { durationMs: 500 })
    showToast('Не удалось сохранить изменения', { durationMs: 3000 })
    dismissOrder()
  })
  const notice = page.getByRole('status').filter({ hasText: 'Не удалось сохранить изменения' })
  await page.clock.fastForward(600)
  await expect(notice).toHaveAttribute('data-visible', 'true')
  await expect(notice).toBeVisible()
  await page.clock.fastForward(3000)
  const expired = page.getByRole('status', { includeHidden: true }).filter({ hasText: 'Не удалось сохранить изменения' })
  await expect(expired).toHaveAttribute('data-visible', 'false')
  await expect(expired).toBeHidden()
  await expect(notice).toHaveCount(0)
})

test('origin ledger enforces byte context and receipt limits without silent rapid-history eviction', async ({ page }, testInfo) => {
  await fixture(page)
  const measurements = await page.evaluate(async () => {
    const { VenueEventLedger } = await import('/miniapp/src/shared/venueEventLedger.ts')
    localStorage.removeItem('hookah:venue-events:v2')
    const rows: unknown[] = []
    for (let context = 0; context < 5; context++) {
      const ledger = new VenueEventLedger(`capacity:${context}`)
      for (let group = 0; group < 3; group++) {
        const ids = Array.from({ length: 256 }, (_, i) => `batch:${8000000000000000000n + BigInt(context * 10000 + group * 256 + i)}`)
        let limited = ''
        try { await ledger.observe(ids, false, false) } catch (error) { limited = String(error) }
        const raw = localStorage.getItem('hookah:venue-events:v2')!
        const value = JSON.parse(raw)
        rows.push({ context, group, limited, utf8Bytes: new TextEncoder().encode(raw).byteLength, utf16Bytes: raw.length * 2,
          scopes: value.scopes.length, receipts: value.scopes.map((scope: { receipts: object }) => Object.keys(scope.receipts).length) })
      }
    }
    return rows as Array<{ context: number; group: number; limited: string; utf8Bytes: number; utf16Bytes: number; scopes: number; receipts: number[] }>
  })
  for (const row of measurements) {
    expect(row.utf8Bytes).toBeLessThanOrEqual(262144)
    expect(row.utf16Bytes).toBeLessThanOrEqual(524288)
    expect(row.scopes).toBeLessThanOrEqual(4)
    expect(row.receipts.every(count => count <= 512)).toBe(true)
  }
  expect(measurements.find(row => row.context === 0 && row.group === 2)!.limited).toContain('короткое время')
  expect(measurements.find(row => row.context === 4 && row.group === 0)!.limited).not.toBe('')
  writeFileSync(testInfo.outputPath('capacity-ledger.json'), JSON.stringify(measurements, null, 2))
})

for (const width of [360, 390, 1440]) test(`operations compact alerts and single task surface ${width}`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 570 })
  await page.emulateMedia({ colorScheme: width === 390 ? 'light' : 'dark' })
  const snapshot = empty(); snapshot.monitoringVersion = 3
  snapshot.attention = [{ id: 'booking:12', kind: 'BOOKING_PENDING', orderId: null, callId: null, bookingId: 12,
    tableNumber: 0, createdAt: '2026-11-09T08:00:00Z', scheduledAt: '2026-11-10T10:00:00Z' }]
  if (width === 390) snapshot.attention.push(...Array.from({ length: 40 }, (_, i) => ({ ...event(`batch:${100 + i}`, 'BATCH_ADDED'), batchId: 100 + i })))
  const api = await fixture(page, snapshot)
  await expect(page.locator('.venue-alert-dialog')).not.toBeVisible()
  await expect(page.locator('.venue-alerts')).toContainText('Звук на этом устройстве: выключен')
  expect((await monitorButton(page).boundingBox())!.height).toBeLessThan(64)
  await expect(page.locator('.venue-home-queue').getByRole('combobox', { name: 'Тип события' })).toBeVisible()
  await expect(page.locator('.venue-dashboard-extras')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath(`compact-${width}.png`), fullPage: true })
  await openTasks(page)
  const dialogBooking = page.getByRole('dialog', { name: 'Задачи заведения' }).getByRole('link', { name: /Заявка на бронь/ })
  await expect(dialogBooking).toHaveAttribute('href', '#/bookings?bookingId=12')
  await expect(dialogBooking).toContainText('время устройства')
  const scroll = await page.locator('.venue-alert-list').evaluate(node => getComputedStyle(node).overflowY)
  expect(scroll).toBe('visible')
  await openTasks(page); await page.getByText('Оповещения на этом устройстве', { exact: true }).click()
  await page.getByLabel('Громкость сигнала').fill('0')
  await page.getByRole('button', { name: 'Проверить звук' }).click()
  expect(await tones(page)).toBe(0)
  await page.getByLabel('Громкость сигнала').fill('50')
  await page.getByRole('button', { name: 'Проверить звук' }).click()
  expect(await tones(page)).toBe(1)
  await expect(page.locator('.venue-alerts')).toContainText('Звук на этом устройстве: выключен')
  await page.screenshot({ path: testInfo.outputPath(`task-panel-${width}.png`), fullPage: true })
  await page.keyboard.press('Escape')
  await expect(page.locator('.venue-alert-dialog')).not.toBeVisible()
  const activeFilter = page.locator('.venue-home-queue').getByRole('combobox', { name: 'Тип события' })
  await activeFilter.selectOption('bookings')
  await activeFilter.focus()
  api.set({ ...snapshot, activeOrders: 9 })
  await todayRefresh(page).evaluate(node => (node as HTMLButtonElement).click())
  await expect(activeFilter).toBeFocused()
  expect(api.mutations()).toBe(0)
  if (width === 360) {
    const compatibility = await page.evaluate(async () => {
      const { VenueEventLedger } = await import('/miniapp/src/shared/venueEventLedger.ts')
      const ledger = new VenueEventLedger('booking-compatibility')
      await ledger.observe([], false, false)
      const result = await ledger.observe(['booking:900', 'bookingMessage:901'], true, false)
      const stored = JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes.find((scope: { key: string }) => scope.key === 'booking-compatibility')
      const pending = await ledger.observe(['booking:900', 'bookingMessage:901'], true, false)
      await ledger.finish(result.lease!, true, false)
      const complete = JSON.parse(localStorage.getItem('hookah:venue-events:v2')!).scopes.find((scope: { key: string }) => scope.key === 'booking-compatibility')
      return { stored, pending: pending.lease, complete }
    })
    expect(Object.keys(compatibility.stored.receipts)).toEqual([])
    expect(Object.keys(compatibility.stored.bookingReceipts)).toEqual(['booking:900', 'bookingMessage:901'])
    expect(compatibility.stored.lease.audio).toEqual([])
    expect(compatibility.stored.bookingLease.audio).toEqual(['booking:900', 'bookingMessage:901'])
    expect(compatibility.pending).toBeNull()
    expect(compatibility.complete.bookingReceipts['booking:900'].sounds).toBe(1)
  }
})

const homeBooking = (id: number, tableId: number | null, status: string): TableBooking => ({
  id, tableId, displayNumber: id - 50, status, scheduledAt: '2030-08-10T18:00:00Z', agreedEndAt: null,
  partySize: 2, source: 'GUEST', guestName: null, phone: null, comment: null, createdBy: null, revision: 1
})
const homeTable = (id: number, hallId: number, number: number, state = 'FREE'): HallTable => ({
  id, number, hallId, capacity: 4, active: true, revision: 1, state, layout: null, reason: null, nextBooking: null, seating: null
})
const homeHall: HallState = {
  venueId: 1, timezone: 'Europe/Moscow',
  rules: { revision: 1, usePlan: true, guestTableChoice: false, limitDuration: false, durationMinutes: 120, bufferMinutes: 0 },
  halls: [
    { id: 1, name: 'Основной зал', active: true, revision: 1, planId: null, planWidth: null, planHeight: null },
    { id: 2, name: 'Терраса', active: true, revision: 1, planId: 'plan', planWidth: 600, planHeight: 330 }
  ],
  tables: [
    { ...homeTable(11, 1, 3, 'OCCUPIED'), seating: {
      id: 19, tableId: 11, visitId: 41, tableSessionId: 49, bookingId: null, partySize: 4,
      startedAt: '2030-08-10T15:00:00Z', agreedEndAt: null, revision: 0
    } },
    { ...homeTable(12, 2, 3), layout: { x: .5, y: .5, width: .65, height: .55, shape: 'RECTANGLE', rotation: 0 } },
    homeTable(13, 2, 7)
  ],
  bookings: [homeBooking(53, 12, 'CONFIRMED'), homeBooking(54, null, 'PENDING')],
  unresolvedBookings: 1, imageUploadAvailable: false
}
const homeSnapshot: DashboardSnapshot = {
  ...empty(), permissions: [...permissions, 'BOOKING_MANAGE', 'SUPPORT_MANAGE'],
  monitoringVersion: 3, refreshedAt: '2030-08-10T16:00:00Z', bookingsPending: 1,
  attention: [
    { ...event('batch:21', 'BATCH_ADDED'), batchId: 21, tableId: 12 },
    { ...event('batch:22', 'BATCH_ADDED'), batchId: 22, tableId: 12 },
    { ...event('call:7', 'STAFF_CALL_CREATED'), tableId: 12 },
    { ...event('call:8', 'STAFF_CALL_CREATED'), tableId: 12, billRequest: true },
    { id: 'booking:54', kind: 'BOOKING_PENDING', bookingId: 54, orderId: null, callId: null, tableNumber: 0,
      scheduledAt: '2030-08-10T18:00:00Z', createdAt: '2030-08-10T15:00:00Z' }
  ]
}

test('shift overview keeps the visit identity, honest availability and hall return position', async ({ page, browserName }) => {
  await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 360, height: 800 })
  await page.emulateMedia({ colorScheme: browserName === 'webkit' ? 'dark' : 'light' })
  const hall = structuredClone(homeHall)
  hall.bookings = []
  hall.unresolvedBookings = 0
  hall.tables = [hall.tables[0], ...Array.from({ length: 12 }, (_, i) => homeTable(20 + i, 1, 4 + i))]
  const occupied = hall.tables[0].seating!
  const visit = { id: occupied.visitId, bookingId: null, bookingNumber: null, guestName: null, partySize: 4,
    arrivedAt: occupied.startedAt, reservedTableId: null, seating: occupied, activeOrderId: 71, activeCallIds: [7] }
  hall.visits = [visit]
  const snapshot = { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE'],
    attention: [{ ...event('call:7', 'STAFF_CALL_CREATED'), tableId: 11, createdAt: '2030-08-10T15:53:00Z' }] }
  const api = await fixture(page, snapshot, hall, 0, true)
  const back = () => page.evaluate(() => (window as unknown as { testTelegramBack(): void }).testTelegramBack())
  const card = page.locator('[data-home-table="11"]')
  await expect(card).toContainText('Заказ открыт')
  await tableFilter(page, 'Все столы').click()
  await expandTableActivity(card)
  await expect(card.locator('[data-home-event="call:7"]')).toHaveAttribute('href', '#/calls?callId=7&homeVenue=1')
  await expect(card.getByRole('link', { name: /Открыть стол/ })).toHaveAttribute('href', /workVisitId=41/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const title = card.locator('.venue-home-table-title')
  expect(await title.evaluate(node => node.clientHeight)).toBeLessThanOrEqual(44)
  for (const link of await card.getByRole('link').all()) {
    expect(await link.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  }
  if (process.env.OPS_SCREENSHOTS) await page.screenshot({ path: `${process.env.OPS_SCREENSHOTS}/shift-${browserName}.png`, scale: 'css' })
  const replacement = structuredClone(hall)
  replacement.tables[0].seating!.visitId = 99
  replacement.visits![0].id = 99
  api.setHall(replacement)
  await card.getByRole('link', { name: /Открыть стол/ }).click()
  await expect(page.getByText('Посещение больше не связано с этим столом.')).toBeVisible()
  await expect(page.locator('[data-work-table]')).toHaveCount(0)
  hall.visits = [{ ...visit, activeOrderId: null, latestClosedOrderId: 71 }]
  api.setHall(hall)
  await back()
  await expect(card).toContainText('Заказ закрыт')
  await expect(card).toContainText('Занят')
  await expect(tableActivity(card)).toHaveAttribute('open')
  const available = page.locator('[data-home-table="20"]')
  await expect(available).toContainText('Посадить')
  api.setHall({ ...hall, tables: [null as unknown as HallTable] })
  await todayRefresh(page).click()
  await expect(available).toContainText('Требует сверки')
  await expect(available.getByRole('link', { name: /Посадить/ })).toHaveCount(0)
  await expect(card).not.toContainText('Заказ закрыт')
  api.setHall(hall)
  await workNav(page, 'Зал').click()
  const open = page.locator('[data-hall-table-id="29"]').getByRole('link', { name: 'Открыть стол' })
  await open.click({ trial: true })
  const previous = await page.evaluate(() => scrollY)
  expect(previous).toBeGreaterThan(0)
  await open.click()
  await expect(page.locator('[data-work-table="29"]')).toBeVisible()
  await back()
  await expect(open).toBeVisible()
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(previous)
  await back()
  await expect(tableFilter(page, 'Все столы')).toHaveAttribute('aria-pressed', 'true')
  expect(api.mutations()).toBe(0)
})

function freeTablesHall(): HallState {
  const hall = structuredClone(homeHall)
  hall.halls[0].name = 'Очень длинное название основного зала с большими окнами у входа'
  const occupied = hall.tables[0].seating!
  const missingSeating = homeTable(25, 1, 25)
  Reflect.deleteProperty(missingSeating, 'seating')
  hall.tables = [
    { ...hall.tables[0], state: 'OVERDUE' },
    { ...homeTable(14, 1, 4), layout: hall.tables[1].layout },
    homeTable(15, 1, 5),
    homeTable(16, 1, 16, 'PREPARING'),
    { ...homeTable(17, 1, 17), active: false },
    homeTable(18, 1, 18, 'DISABLED'),
    homeTable(19, 1, 19, 'UNAVAILABLE'),
    { ...homeTable(20, 1, 20, 'RECONCILE'), seating: { ...occupied, tableId: 20 } },
    homeTable(21, 1, 21, 'UNKNOWN'),
    { ...homeTable(22, 1, 22), seating: { ...occupied, tableId: 22 } },
    homeTable(23, 1, 23, 'OCCUPIED'),
    missingSeating,
    ...hall.tables.slice(1),
    { ...homeTable(24, 3, 24, 'DISABLED'), active: false }
  ]
  hall.halls[0] = { ...hall.halls[0], planId: 'plan', planWidth: 600, planHeight: 330 }
  hall.halls[1].planId = null
  hall.halls.push({ ...hall.halls[1], id: 3, name: 'Отключённые столы' })
  hall.halls.push({ ...hall.halls[1], id: 4, name: 'Занятый зал' })
  hall.tables.push({ ...homeTable(26, 4, 26, 'OCCUPIED'), seating: { ...occupied, tableId: 26 } })
  hall.bookings = [homeBooking(53, 14, 'CONFIRMED')]
  return hall
}

const freeTableOverview = { ...homeSnapshot, attention: [], bookingsPending: 0, guestAvailability: { available: true } }
const homeTableIds = (page: Page) => page.locator('[data-home-table]')
const tableModes = (page: Page) => page.getByRole('group', { name: 'Показать столы' })
const tableFilter = (page: Page, name: string) => tableModes(page).getByRole('button', { name, exact: true })
const assertTableIds = async (page: Page, ...ids: number[]) => {
  await expect(homeTableIds(page)).toHaveCount(ids.length)
  expect(await homeTableIds(page).evaluateAll(rows => rows.map(row => Number(row.getAttribute('data-home-table'))))).toEqual(ids)
}

for (const width of [320, 360, 390, 430]) for (const theme of ['light', 'dark'] as const) {
  test(`venue home free tables controls and evidence ${width} ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    await page.emulateMedia({ colorScheme: theme })
    const hall = freeTablesHall()
    if (width !== 320) hall.halls[0].name = 'Основной зал'
    // Keep the overview's default hall and a compact sample for physical-device comparison.
    hall.tables = hall.tables.filter(table => [11, 14, 15, 16, 12, 13].includes(table.id))
    await fixture(page, { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE', 'BOOKING_MANUAL_CREATE'] }, hall, 0, true)
    const switches = tableModes(page).getByRole('button')
    await expect(switches).toHaveText(['Занятые', 'Свободные', 'Все'])
    await expect(tableFilter(page, 'Занятые')).toHaveAttribute('aria-pressed', 'true')
    await assertTableIds(page, 11)
    async function checkLayout() {
      const dimensions = await switches.evaluateAll(buttons => buttons.map(button => {
        const box = button.getBoundingClientRect()
        const caption = button.firstElementChild!.getBoundingClientRect()
        return { height: box.height, top: box.top, captionFits: caption.left >= box.left && caption.right <= box.right }
      }))
      expect(dimensions.every(button => button.height >= 44 && button.captionFits && button.top === dimensions[0].top)).toBe(true)
      const layout = await page.evaluate(() => ({
        width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        overflow: Array.from(document.querySelectorAll('body *')).flatMap(node => {
          const r = node.getBoundingClientRect()
          return r.right > innerWidth + 1 ? [{ tag: node.tagName, name: node.getAttribute('class'), right: r.right }] : []
        }).slice(0, 20)
      }))
      expect(layout.scrollWidth, JSON.stringify(layout)).toBeLessThanOrEqual(width)
      await expect(page.getByRole('combobox', { name: 'Зал для обзора' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Схема', exact: true })).toBeVisible()
    }
    async function shot(name: string) {
      if (process.env.FREE_TABLE_SCREENSHOTS && info.project.name === 'webkit') {
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css', fullPage: true, animations: 'disabled' })
      }
    }
    await checkLayout()
    if (width === 390 && theme === 'dark') await shot('390-dark-occupied')
    await tableFilter(page, 'Свободные').click()
    await assertTableIds(page, 14, 15)
    await checkLayout()
    if (width === 390 && theme === 'dark') await shot('390-dark-free')
    if (width === 360 && theme === 'light') await shot('360-light-free')
    if (width === 320 && theme === 'dark') await shot('320-long-hall')
    await tableFilter(page, 'Все столы').click()
    await assertTableIds(page, 11, 14, 15, 16)
    await checkLayout()
    if (width === 390 && theme === 'dark') await shot('390-dark-all')
  })
}

async function qrTableService(page: Page, browserName: string, accepted = false) {
  const width = browserName === 'webkit' ? 390 : accepted ? 320 : 360
  await page.setViewportSize({ width, height: 844 })
  await page.emulateMedia({ colorScheme: browserName === 'webkit' ? 'dark' : 'light' })
  const table = homeTable(12, 1, 100, 'RECONCILE')
  const activeCallIds = accepted ? [] : [8]
  const hall: HallState = { ...homeHall, tables: [table], bookings: [], visits: [], unresolvedBookings: 0,
    unseatedWork: [{ tableId: 12, sessionId: 98, active: true, currentQrOrder: true, activeOrderIds: [10], closedOrderIds: [], activeCallIds }] }
  const snapshot = { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE'], activeOrders: 1,
    attention: accepted ? [] : homeSnapshot.attention.slice(0, 2).map((item, i) => ({
      ...item, tableNumber: 100, orderId: 10, createdAt: `2030-08-10T16:0${i}:00Z`
    })) }
  const api = await fixture(page, snapshot, hall, 0, true)
  const tabs = ['Личный счёт 1', 'Общий счёт 1'].map((label, i) => ({
    tabId: i + 31, label, status: 'ACTIVE', type: i ? 'SHARED' : 'PERSONAL', canAddItems: true
  }))
  const batches = tabs.map((tab, i) => ({
    batchId: 21 + i, tabId: tab.tabId, tabType: tab.type, tabDisplayLabel: tab.label,
    source: 'MINIAPP', createdAt: `2030-08-10T16:0${i}:00Z`, updatedAt: '2030-08-10T16:01:00Z',
    status: 'new', promotionDiscounts: [], items: [{ batchItemId: 101 + i, itemId: i + 1, name: i ? 'Лимонад' : 'Чай',
      qty: 1, itemStatus: 'active', currency: 'RUB', priceMinor: 45000, lineGrossMinor: 45000, linePayableMinor: 45000,
      manualDiscountMinor: 0, promoDiscountMinor: 0, isExcluded: false }]
  }))
  if (accepted) batches.forEach(batch => { batch.status = 'accepted' })
  await page.route('**/api/venue/*/*/tabs?venueId=1', route => {
    expect(route.request().url()).toMatch(/venue\/(table-sessions\/98|visits\/42)\/tabs/)
    return route.fulfill({ json: { tabs } })
  })
  const readOrder = () => ({ order: {
    supportsBatchActions: true, orderId: 10, venueId: 1, tableId: 12, tableNumber: '100', tableLabel: 'Стол 100', timezone: 'Europe/Moscow',
    status: batches.some(batch => batch.status === 'new') ? 'new' : 'accepted', accountingShiftId: 11,
    createdAt: batches[0].createdAt, updatedAt: batches.at(-1)!.createdAt, batches,
    bill: { currency: 'RUB', grossTotalMinor: batches.length * 45000, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
      loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: batches.length * 45000, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
  } })
  await page.route('**/api/venue/orders/10?venueId=1', route => route.fulfill({ json: readOrder() }))
  await page.route('**/api/venue/1/accounting/11', route => route.fulfill({ json: {
    ...accountingWire.created, shiftId: 11, sales: [{ ...accountingWire.created.sales[0], id: 'order:10', orderId: 10, tableId: 12,
      source: 'MINIAPP', version: 0, orderClosed: false, issue: null, payments: [], tabSettlements: [],
      lines: batches.map(b => ({ ...accountingWire.created.sales[0].lines[0], id: 'line:' + b.batchId, name: b.items[0].name,
        tabId: b.tabId, source: 'MINIAPP', qty: 1, unitPriceMinor: 45000, baseGiftMinor: 0, baseDiscountMinor: 0, discountMinor: 0 })) }]
  } }))
  const seated = () => {
    table.seating = { id: 16, tableId: 12, visitId: 42, tableSessionId: 98, bookingId: null, partySize: 2,
      startedAt: '2030-08-10T16:03:00Z', agreedEndAt: null, revision: 0 }
    table.state = 'OCCUPIED'
    hall.unseatedWork = []
    hall.visits = [{ id: 42, bookingId: null, bookingNumber: null, guestName: null, partySize: 2, reservedTableId: null,
      arrivedAt: table.seating.startedAt, seating: table.seating, activeOrderId: 10, activeCallIds }]
  }
  const commands: SeatingCommand[] = []
  await page.route('**/api/venue/1/hall/commands', route => {
    const command = route.request().postDataJSON() as SeatingCommand
    commands.push(command)
    if (command.action === 'SEAT') {
      expect(command).toMatchObject({ tableId: 12, partySize: 2, reconcileLegacySession: true, expectedSessionId: 98 })
      seated()
    } else {
      expect(command).toMatchObject({ action: 'PARTY_SIZE', tableId: 12, id: 16, revision: 0, partySize: 4 })
      table.seating!.partySize = 4
      table.seating!.revision++
      hall.visits![0].partySize = 4
    }
    return route.fulfill({ json: { id: 16, revision: table.seating!.revision } })
  })
  const card = page.locator('[data-work-table="12"]')
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (process.env.HT_TABLE_SHOTS) await page.screenshot({ path: `${process.env.HT_TABLE_SHOTS}/${name}-${browserName}.png`, scale: 'css' })
  }
  const homeQr = page.locator('[data-home-table="12"]')
  return { api, commands, batches, tabs, capture, card, homeQr, hall, snapshot, seated, readOrder }
}

test('HT-SPLIT-BILLS-001 second QR entry and new sends update the open hall and focus the same table from events', async ({ page, browserName }) => {
  const { api, commands, batches, tabs, capture, card, homeQr, hall, snapshot, seated } = await qrTableService(page, browserName, true)
  seated()
  const second = batches.pop()!
  const secondTab = tabs.pop()!
  secondTab.type = second.tabType = 'PERSONAL'
  secondTab.label = second.tabDisplayLabel = 'Личный счёт 2'
  second.status = 'new'
  const sends = homeSnapshot.attention.slice(0, 2).map((item, i) => ({
    ...item, id: `batch:${22 + i}`, batchId: 22 + i, tableNumber: 100, createdAt: `2030-08-10T16:0${4 + i}:00Z`
  }))
  second.createdAt = second.updatedAt = sends[0].createdAt
  const back = () => page.evaluate(() => (window as unknown as { testTelegramBack(): void }).testTelegramBack())
  const update = async () => {
    const before = api.requests()
    await taskAction(page, 'Обновить события')
    await expect.poll(api.requests).toBeGreaterThan(before)
    await expect(monitorRefresh(page)).toBeEnabled()
  }
  await todayRefresh(page).click()
  await expect(homeQr).toContainText('2 гостя')
  await workNav(page, 'Зал').click()
  const row = page.locator('[data-hall-table-id="12"]')
  await expect(row).toBeVisible()
  tabs.push(secondTab)
  await update()
  await expect(row).not.toContainText('Новые позиции')
  await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 0')
  // An unrelated old order triggers a hall recheck. An identical response must preserve the row.
  const originalRow = await row.elementHandle()
  api.set({ ...snapshot, attention: [{ ...sends[0], id: 'batch:19', batchId: 19, orderId: 9 }] })
  await Promise.all([page.waitForResponse('**/api/venue/1/hall'), update()])
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await originalRow!.evaluate(node => node.isConnected)).toBe(true)
  await expect(row).not.toContainText('Новые позиции')
  batches.push(second)
  api.set({ ...snapshot, attention: [sends[0]] })
  await update()
  await expect(row).toContainText('Новые позиции · 1 отправка')
  await row.evaluate(node => node.scrollIntoView({ block: 'center' }))
  const badge = row.getByRole('status')
  await expect(badge).toBeInViewport()
  const bounds = await badge.boundingBox()
  const action = await row.getByRole('link', { name: 'Открыть стол' }).boundingBox()
  expect(action!.y).toBeGreaterThan(bounds!.y + bounds!.height)
  await capture('hall-new-send')
  await row.getByRole('link', { name: 'Открыть стол' }).click()
  const selected = card.locator('[data-batch-id="22"]')
  await expect(selected).toContainText('Личный счёт 2')
  await expect(selected.getByRole('button', { name: 'Принять', exact: true })).toBeVisible()
  await expect(card).toContainText('2 гостя')
  await back()
  await expect(row).toBeVisible()
  await openTasks(page)
  await page.locator('.venue-alert-dialog [data-event-id="batch:22"] a').click()
  await expect(selected).toBeFocused()
  await expect(selected).toHaveClass(/order-send-highlight/)
  await expect(selected.getByRole('button', { name: 'Принять', exact: true })).toBeVisible()
  await expect(card.getByRole('link', { name: 'Подробности заказа' })).toBeVisible()
  await card.getByRole('link', { name: 'Добавить позиции', exact: true }).click()
  await page.getByRole('link', { name: 'К столу', exact: true }).click()
  await expect(selected).toBeFocused()
  await back()
  await expect(page.locator('.venue-alert-dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row).toBeVisible()
  await workNav(page, 'Сегодня').click()
  await expect(homeQr).toContainText('Новые позиции · 1 отправка')
  await expect(homeQr).toContainText('2 гостя')
  const third = { ...second, batchId: 23, createdAt: sends[1].createdAt, updatedAt: sends[1].createdAt,
    items: [{ ...second.items[0], batchItemId: 103, itemId: 3, name: 'Морс' }] }
  batches.push(third)
  api.set({ ...snapshot, attention: sends })
  await todayRefresh(page).click()
  await expect(homeQr).toContainText('Новые позиции · 2 отправки')
  const later = page.locator('[data-work-event="batch:23"]')
  const laterRow = card.locator('[data-batch-id="23"]')
  for (const [id, time] of [[22, '19:04'], [23, '19:05']] as const) {
    const entry = page.locator(`[data-work-event="batch:${id}"]`)
    await expect(entry).toContainText(time)
    await expect(entry).toHaveAttribute('href', new RegExp(`tableVenue=1&tableId=12&workVisitId=42&focusOrder=10&focusBatch=${id}&`))
  }
  await capture('home-new-sends')
  await later.click()
  await expect(laterRow).toBeFocused()
  await expect(laterRow).toContainText('19:05')
  await expect(laterRow).toContainText('Морс')
  await expect(card.locator('.order-send-highlight')).toHaveAttribute('data-batch-id', '23')
  await laterRow.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await expect(laterRow).toBeFocused()
  await capture('event-table-later')
  await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  await expect(homeQr).toContainText('Новые позиции · 2 отправки')
  await expandTableActivity(homeQr)
  const queue = page.locator('[data-work-event="batch:22"]')
  await expect(homeQr.locator('[data-home-event="batch:22"]')).toHaveAttribute('href', (await queue.getAttribute('href'))!)
  await queue.click()
  await expect(selected).toBeFocused()
  await expect(card.locator('[data-batch-id="23"]')).not.toHaveClass(/order-send-highlight/)
  await expect(selected).toContainText('19:04')
  await expect(selected).toContainText('Лимонад')
  await expect(card.locator('.order-send-highlight')).toHaveAttribute('data-batch-id', '22')
  await capture('event-table-focus')
  await card.getByRole('link', { name: 'Подробности заказа' }).click()
  await page.getByRole('button', { name: 'К столу', exact: true }).click()
  await expect(selected).toBeFocused()
  const sent: unknown[] = []
  await page.route('**/api/venue/orders/10/status?venueId=1', route => {
    sent.push(route.request().postDataJSON())
    second.status = 'accepted'
    api.set({ ...snapshot, attention: [sends[1]] })
    return route.fulfill({ json: { orderId: 10, batchId: 22, status: 'accepted', updatedAt: '2030-08-10T16:06:00Z' } })
  })
  // The pending monitor read still has both sends. It cannot republish the accepted one.
  let release!: () => void
  api.hold(new Promise(resolve => { release = resolve }))
  const before = api.requests()
  try {
    await taskAction(page, 'Обновить события')
    await expect.poll(api.requests).toBe(before + 1)
    await selected.getByRole('button', { name: 'Принять', exact: true }).click()
    await expect(selected.getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
    await expect(card.locator('[data-batch-id="23"]').getByRole('button', { name: 'Принять', exact: true })).toBeVisible()
  } finally { api.hold(null); release() }
  await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 1')
  await expect(page.locator('.venue-alert-dialog [data-event-id="batch:22"]')).toHaveCount(0)
  await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  await expect(homeQr).toContainText('Новые позиции · 1 отправка')
  await expect(homeQr).toContainText('2 гостя')
  await expect(queue).toHaveCount(0)
  await later.click()
  await expect(laterRow).toBeFocused()
  // Another send arrives after the card opens. Reject only the displayed send.
  const late = { ...sends[1], batchId: 24, id: 'batch:24', createdAt: '2030-08-10T16:07:00Z' }
  batches.push({ ...second, status: 'new', batchId: 24, createdAt: late.createdAt, updatedAt: late.createdAt,
    items: [{ ...second.items[0], batchItemId: 104 }] })
  api.set({ ...snapshot, attention: [sends[1], late] })
  await page.route('**/api/venue/orders/10/reject?venueId=1', route => {
    sent.push(route.request().postDataJSON())
    third.status = 'closed'
    api.set({ ...snapshot, attention: [late] })
    return route.fulfill({ json: { orderId: 10, batchId: 23, status: 'closed', updatedAt: '2030-08-10T16:08:00Z' } })
  })
  await laterRow.getByRole('button', { name: 'Отклонить', exact: true }).click()
  await laterRow.getByRole('button', { name: 'Подтвердить отказ' }).click()
  await expect(laterRow).toContainText('Отклонено')
  await expect(selected.getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
  await expect(card.locator('[data-batch-id="24"]').getByRole('button', { name: 'Принять', exact: true })).toBeVisible()
  expect(sent).toEqual([
    { batchId: 22, expectedTabId: 32, expectedStatus: 'new', nextStatus: 'accepted' },
    { batchId: 23, expectedTabId: 32, expectedStatus: 'new', reasonCode: 'NO_STOCK' }
  ])
  expect(hall.tables[0].seating?.partySize).toBe(2)
  expect(commands).toEqual([])
})

test('HT-SPLIT-BILLS-001 conflicting orders keep the warning when opening an event before hall returns', async ({ page, browserName }) => {
  const { api, card, homeQr, snapshot } = await qrTableService(page, browserName)
  await expect(homeQr).toContainText('Заказ по QR')
  const [, current] = snapshot.attention
  api.set({ ...snapshot, attention: [{ ...snapshot.attention[0], orderId: 11 }, current] })
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/hall', async route => { await blocked; await route.fallback() }, { times: 1 })
  try {
    await Promise.all([page.waitForRequest('**/api/venue/1/hall'), todayRefresh(page).click()])
    const entry = page.locator('[data-work-event="batch:22"]')
    await expect(entry).toHaveAttribute('href', /focusOrder=10&focusBatch=22.*checkOrder=11/)
    await entry.click()
    await expect(card).toContainText('В разделе „Сегодня“ был указан другой заказ')
    await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(0)
  } finally { release() }
  expect(api.mutations()).toBe(0)
})

test('HT-SPLIT-BILLS-001 old event cannot address replacement guests even with the old order in unseated work', async ({ page, browserName }) => {
  const { api, hall, seated, homeQr, card } = await qrTableService(page, browserName)
  await expect(homeQr).toContainText('Новые позиции · 2 отправки')
  const eventLink = page.locator('[data-work-event="batch:22"]')
  await expect(eventLink).toHaveAttribute('href', /focusOrder=10&focusBatch=22/)
  const old = hall.unseatedWork![0]
  seated()
  hall.tables[0].seating!.tableSessionId = 99
  hall.visits![0].activeOrderId = 20
  hall.unseatedWork = [old]
  await eventLink.click()
  await expect(page.getByText(/Заказ больше не связан с текущим обслуживанием стола/)).toBeVisible()
  await expect(card).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Принять', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Открыть исходный заказ' }).click()
  await expect(page.locator('[data-batch-id="22"]')).toHaveClass(/order-send-highlight/)
  expect(api.mutations()).toBe(0)
})

test('HT-SPLIT-BILLS-001 opens QR table from home, addresses the original batch and changes only actual seats', async ({ page, browserName }) => {
  const { api, commands, batches, capture, card, homeQr } = await qrTableService(page, browserName)
  await expect(homeQr).toContainText('Заказ по QR')
  await expect(homeQr).toContainText('Посадка не отмечена')
  await expect(homeQr).not.toContainText('Требует сверки')
  await homeQr.getByRole('link', { name: 'Открыть стол' }).click()
  await expect(card).toContainText('Получен заказ по QR-коду')
  await expect(card).toContainText('Если гости уже за столом, отметьте их количество')
  await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toBeInViewport()
  await expect(card).not.toContainText('посажены')
  await expect(card.locator('[data-visit-bill="31"] dd').last()).toHaveText('450 ₽')
  await expect(card.locator('[data-visit-bill="32"] dd').last()).toHaveText('450 ₽')
  await expect(card.getByRole('link', { name: 'Открыть вызов №8' })).toHaveAttribute('href', /callId=8.*hallTableId=12/)
  await expect(card.getByRole('button', { name: 'Гости ушли', exact: true })).toHaveCount(0)
  expect(commands).toEqual([])
  expect(api.mutations()).toBe(0)
  await expect(card.getByRole('link', { name: /Первая отправка.*Общий счёт 1.*Лимонад/ })).toHaveCount(1)
  await capture('qr-table')
  await card.getByRole('link', { name: /Первая отправка.*Чай/ }).click()
  const target = page.locator('[data-batch-id="21"]')
  await expect(target).toHaveClass(/order-send-highlight/)
  await expect(target).toContainText('Личный счёт 1')
  await expect(page.locator('[data-batch-id="22"]')).toContainText('Общий счёт 1')
  await capture('work-order')
  const sent: unknown[] = []
  await page.route('**/api/venue/orders/10/status?venueId=1', route => {
    sent.push(route.request().postDataJSON())
    batches[0].status = 'accepted'
    return route.fulfill({ json: { orderId: 10, batchId: 21, status: 'accepted', updatedAt: '2030-08-10T16:02:00Z' } })
  })
  batches.push({ ...batches[1], batchId: 23, createdAt: '2030-08-10T16:02:00Z' })
  await target.getByRole('button', { name: 'Принять позиции', exact: true }).click()
  await expect(page.locator('[data-batch-id="23"]')).toBeVisible()
  expect(sent).toEqual([{ batchId: 21, expectedTabId: 31, expectedStatus: 'new', nextStatus: 'accepted' }])
  const accepted = page.getByText('Позиции приняты', { exact: true })
  await expect(accepted).toHaveAttribute('data-visible', 'true')
  await page.getByRole('button', { name: 'К столу', exact: true }).click()
  await expect(card.locator('[data-visit-bill="32"] dd').last()).toHaveText('900 ₽')
  expect(await accepted.count()).toBe(0)
  await expect(card.getByRole('link', { name: /Дозаказ.*Общий счёт 1.*Лимонад/ })).toHaveCount(1)
  await card.getByRole('link', { name: 'Подтвердить посадку', exact: true }).click()
  const seat = page.getByRole('button', { name: 'Подтвердить', exact: true })
  await expect(seat).toBeEnabled()
  await expect(page.getByRole('checkbox', { name: /За столом те же гости/ })).toHaveCount(0)
  await seat.click()
  await expect(card).toContainText('2 гостя · с 19:03')
  await expect(card.locator('.service-seat-prompt')).toHaveCount(0)
  await capture('two-seated')
  await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(0)
  await card.locator('.venue-table-party summary').click()
  await card.getByRole('button', { name: '+1 гость' }).click()
  await expect(card.getByLabel('Гостей сейчас')).toHaveValue('3')
  await card.getByLabel('Гостей сейчас').fill('5')
  await card.getByRole('button', { name: 'Сохранить количество' }).click()
  expect(commands).toHaveLength(1)
  await card.getByLabel('Гостей сейчас').fill('4')
  await expect(accepted).toHaveCount(0)
  await expect(page.getByText('Проверил изменения, продолжить')).toHaveCount(0)
  await capture('guest-count')
  await card.getByRole('button', { name: 'Сохранить количество' }).click()
  await expect(card).toContainText('4 гостя · с 19:03')
  await card.getByRole('link', { name: /Дозаказ.*Общий счёт 1.*Лимонад/ }).click()
  await page.getByRole('link', { name: 'Открыть стол и расчёт' }).click()
  await expect(card.locator('[data-batch-id="23"]')).toHaveClass(/order-send-highlight/)
  await expect(card).toContainText('4 гостя · с 19:03')
  await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(0)
  await expect(card.locator('[data-visit-bill="32"] dd').last()).toHaveText('900 ₽')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await capture('table-bills')
  expect(commands).toHaveLength(2)
})

test('HT-SPLIT-BILLS-001 accepted before opening home stays current through hall, table and order', async ({ page, browserName }) => {
  const { api, commands, homeQr, card, capture, snapshot } = await qrTableService(page, browserName, true)
  await expect(homeQr).toContainText('Заказ по QR')
  await expect(homeQr).not.toContainText('Требует сверки')
  await workNav(page, 'Зал').click()
  const row = page.locator('[data-hall-table-id="12"]')
  await expect(row).toContainText('Заказ по QR · посадка не отмечена')
  await row.getByRole('link', { name: 'Открыть стол' }).click()
  await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(1)
  await expect(card.getByRole('button', { name: 'Выдать', exact: true })).toHaveCount(2)
  await expect(card.getByText(/Требует сверки/)).toBeHidden()
  await expect(card.getByRole('button', { name: /^Принять/ })).toHaveCount(0)
  await expect(card.locator('[data-visit-bill="31"]')).toContainText('Для расчёта выдайте позиции')
  await capture('accepted-before-home')
  await card.getByRole('link', { name: /Первая отправка.*Чай/ }).click()
  const batch = page.locator('[data-batch-id="21"]')
  await expect(batch).toHaveClass(/order-send-highlight/)
  await expect(batch.getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
  await expect(batch.getByRole('button', { name: /^Принять/ })).toHaveCount(0)
  // A genuinely different order must still require reconciliation, even after acceptance.
  api.set({ ...snapshot, attention: [{ ...homeSnapshot.attention[0], orderId: 11, tableNumber: 100 }] })
  await workNav(page, 'Сегодня').click()
  await expect(homeQr).toContainText('Требует сверки')
  await homeQr.getByRole('link', { name: 'Открыть стол' }).click()
  const verifyConflict = async () => {
    await expect(card).toContainText('В разделе „Сегодня“ был указан другой заказ')
    await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Выдать', exact: true })).toHaveCount(2)
  }
  await verifyConflict()
  await card.getByRole('link', { name: 'Подробности заказа' }).click()
  await page.getByRole('button', { name: 'К столу', exact: true }).click()
  await verifyConflict()
  await card.getByRole('link', { name: /Первая отправка.*Чай/ }).click()
  await page.getByRole('link', { name: 'Открыть стол и расчёт' }).click()
  await verifyConflict()
  await expect(card.locator('[data-batch-id="21"]')).toHaveClass(/order-send-highlight/)
  api.set(snapshot)
  await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  await expect(homeQr).toContainText('Заказ по QR')
  await homeQr.getByRole('link', { name: 'Открыть стол' }).click()
  await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toBeVisible()
  await expect(card).not.toContainText('В разделе „Сегодня“ был указан другой заказ')
  expect(commands).toEqual([])
  expect(api.mutations()).toBe(0)
})

for (const late of ['hall', 'order'] as const) test(
  `HT-SPLIT-BILLS-001 fresh acceptance, seating and add-on survive late ${late} and home return`, async ({ page, browserName }) => {
    const { api, commands, homeQr, card, hall, readOrder, seated, batches, snapshot, capture } = await qrTableService(page, browserName)
    let releaseQueue: (() => void) | undefined
    if (late === 'order') {
      const before = api.requests()
      api.hold(new Promise(resolve => { releaseQueue = resolve }))
      await todayRefresh(page).click()
      await expect.poll(api.requests).toBe(before + 1)
    }
    await homeQr.getByRole('link', { name: 'Открыть стол' }).click()
    const original = card.locator('[data-batch-id="21"]')
    await expect(original.getByRole('button', { name: 'Принять', exact: true })).toBeVisible()
    const refresh = page.getByRole('button', { name: 'Обновить стол', exact: true })
    const path = late === 'hall' ? '/api/venue/1/hall' : '/api/venue/orders/10?venueId=1'
    let release!: () => void
    const delay = new Promise<void>(resolve => { release = resolve })
    let captured!: () => void
    const snapshotTaken = new Promise<void>(resolve => { captured = resolve })
    let finished!: () => void
    const sent = new Promise<void>(resolve => { finished = resolve })
    await page.route('**' + path, async route => {
      const json = structuredClone(late === 'hall' ? hall : readOrder())
      captured()
      await delay
      await route.fulfill({ json })
      finished()
    }, { times: 1 })
    const added = card.locator('[data-batch-id="23"]')
    const assertFresh = async () => {
      await expect(card).toContainText('2 гостя · с 19:03')
      await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(0)
      await expect(card.getByText(/Требует сверки/)).toBeHidden()
      await expect(original.getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
      await expect(added.getByRole('button', { name: 'Принять', exact: true })).toBeVisible()
      await expect(card.getByRole('button', { name: 'Принять', exact: true })).toHaveCount(1)
    }
    try {
      await refresh.click()
      await snapshotTaken
      seated()
      batches.forEach(batch => { batch.status = 'accepted' })
      const createdAt = '2030-08-10T16:04:00Z'
      batches.push({ ...batches[1], batchId: 23, status: 'new', createdAt, updatedAt: createdAt,
        items: [{ ...batches[1].items[0], batchItemId: 103 }] })
      api.set({ ...snapshot, refreshedAt: createdAt, attention: [{ ...snapshot.attention[0], id: 'batch:23', batchId: 23, createdAt }] })
      await refresh.click()
      await assertFresh()
    } finally { release() }
    await sent
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await assertFresh()
    const beforeReturn = api.requests()
    await page.getByRole('link', { name: 'К событиям', exact: true }).click()
    if (releaseQueue) {
      await expect(todayRefresh(page)).toBeVisible()
      await expect(page.locator('[data-work-event="batch:21"]')).toHaveCount(0)
      api.hold(null)
      releaseQueue()
    }
    await expect(homeQr).toContainText('2 гостя')
    expect(api.requests()).toBe(beforeReturn + 1)
    await expect(homeQr).not.toContainText(/Требует сверки|Посадка не отмечена/)
    await expect(homeQr).toContainText('Новые позиции · 1 отправка')
    await expect(page.locator('[data-work-event="batch:23"]')).toHaveAttribute('href', /#\/hall\?work=table&tableVenue=1&tableId=12&workVisitId=42&focusOrder=10&focusBatch=23&orderEvent=1&homeVenue=1/)
    await expect(page.locator('[data-work-event="batch:21"]')).toHaveCount(0)
    if (late === 'order') await capture('home-after-acceptance')
    await homeQr.getByRole('link', { name: 'Открыть стол' }).click()
    await assertFresh()
    await added.getByRole('link', { name: /Дозаказ/ }).click()
    await expect(page.locator('[data-batch-id="23"]')).toHaveClass(/order-send-highlight/)
    await expect(page.locator('[data-batch-id="21"]').getByRole('button', { name: /^Принять/ })).toHaveCount(0)
    await expect(page.locator('[data-batch-id="23"]').getByRole('button', { name: 'Принять позиции' })).toBeVisible()
    expect(commands).toEqual([])
    expect(api.mutations()).toBe(0)
  })

for (const boundary of ['late hall', 'saved edit', 'session changed', 'lost seat'] as const) test(
  `HT-SPLIT-BILLS-001 QR seat · ${boundary}`, async ({ page }) => {
    const table = homeTable(12, 1, 100, 'RECONCILE')
    const hall: HallState = { ...homeHall, tables: [table], bookings: [], visits: [], unresolvedBookings: 0,
      unseatedWork: [{ tableId: 12, sessionId: 98, active: true, activeOrderIds: [], closedOrderIds: [], activeCallIds: [] }] }
    await fixture(page, { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE'] }, hall, 0, true)
    const commands: SeatingCommand[] = []
    const publish = () => {
      table.seating = { id: 16, tableId: 12, visitId: 42, tableSessionId: 98, bookingId: null, partySize: 2,
        startedAt: '2030-08-10T16:03:00Z', agreedEndAt: null, revision: 0 }
      table.state = 'OCCUPIED'
      hall.unseatedWork = []
      hall.visits = [{ id: 42, bookingId: null, bookingNumber: null, guestName: null, partySize: 2, reservedTableId: null,
        arrivedAt: table.seating.startedAt, seating: table.seating, activeOrderId: null, activeCallIds: [] }]
    }
    await page.route('**/api/venue/*/*/tabs?venueId=1', route => route.fulfill({ json: { tabs: [] } }))
    await page.route('**/api/venue/1/hall/commands', route => {
      const command = route.request().postDataJSON() as SeatingCommand
      commands.push(command)
      if (command.action === 'SEAT') {
        expect(command).toMatchObject({ expectedSessionId: 98, reconcileLegacySession: true, tableId: 12, partySize: 2 })
        if (boundary === 'session changed') {
          hall.unseatedWork![0].sessionId = 99
          return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Сеанс изменился.' } } })
        }
        if (boundary !== 'late hall') publish()
        if (boundary === 'lost seat' && commands.length === 1) return route.abort()
      } else {
        expect(command).toMatchObject({ action: 'PARTY_SIZE', tableId: 12, id: 16, revision: 0, partySize: 3 })
        table.seating!.partySize = 3
        table.seating!.revision++
        hall.visits![0].partySize = 3
      }
      return route.fulfill({ json: { id: 16, revision: table.seating?.revision ?? 0 } })
    })
    const open = page.locator('[data-home-table="12"]').getByRole('link', { name: 'Открыть стол' })
    await open.click()
    const offer = page.getByRole('link', { name: 'Подтвердить посадку' })
    await offer.click()
    if (boundary === 'saved edit') await page.evaluate(() => {
      const key = Object.keys(sessionStorage).find(k => k.startsWith('hookah:hall:') && k.endsWith(':work:table:12'))
      if (!key) throw Error('Missing persisted table workspace')
      sessionStorage.setItem(key, JSON.stringify({ form: 'operation', selected: 12, revision: 'empty', values: { extendEnd: '2030-08-10T21:00' } }))
    })
    const seat = page.getByRole('button', { name: 'Подтвердить', exact: true })
    await seat.click()
    if (boundary === 'session changed') {
      await expect(page.getByText(/Обслуживание изменилось/)).toBeVisible()
      await expect(seat).toHaveCount(0)
      expect(commands).toHaveLength(1)
      return
    }
    if (boundary === 'lost seat') {
      await page.getByRole('button', { name: 'Проверить результат повтором' }).click()
      await expect.poll(() => commands.length).toBe(2)
      expect(commands[0]).toEqual(commands[1])
    }
    if (boundary === 'late hall') {
      await expect(page.getByText(/Посадка зарегистрирована/)).toBeVisible()
      await expect(offer).toHaveCount(0)
      publish()
      await page.getByRole('button', { name: 'Обновить стол' }).click()
    }
    const card = page.locator('[data-work-table="12"]')
    await expect(card).toContainText('2 гостя · с 19:03')
    await expect(offer).toHaveCount(0)
    if (boundary === 'saved edit') {
      await expect(page.getByText(/Продление или пересадка изменились/)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Продлить посадку' })).toBeDisabled()
      await card.locator('.venue-table-party summary').click()
      await card.getByRole('button', { name: '+1 гость' }).click()
      await card.getByRole('button', { name: 'Сохранить количество' }).click()
      await expect(card).toContainText('3 гостя · с 19:03')
    }
    await page.getByRole('link', { name: 'К событиям', exact: true }).click()
    await open.click()
    await expect(card).toContainText('с 19:03')
    await expect(offer).toHaveCount(0)
    expect(commands).toHaveLength(['lost seat', 'saved edit'].includes(boundary) ? 2 : 1)
  })

test('HT-SPLIT-BILLS-001 finishing unseated service requires consent and addresses only the displayed session', async ({ page }) => {
  const table = homeTable(12, 1, 100, 'RECONCILE')
  const hall: HallState = { ...homeHall, tables: [table], bookings: [], visits: [], unresolvedBookings: 0,
    unseatedWork: [{ tableId: 12, sessionId: 98, active: true, activeOrderIds: [], closedOrderIds: [], activeCallIds: [] }] }
  await fixture(page, { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE'] }, hall, 0, true)
  const commands: SeatingCommand[] = []
  await page.route('**/api/venue/table-sessions/98/tabs?venueId=1', route => route.fulfill({ json: { tabs: [] } }))
  await page.route('**/api/venue/1/hall/commands', route => {
    commands.push(route.request().postDataJSON())
    table.state = 'FREE'
    table.reason = null
    hall.unseatedWork = []
    return route.fulfill({ json: { id: 98, revision: 0 } })
  })
  await page.locator('[data-home-table="12"]').getByRole('link', { name: 'Открыть стол' }).click()
  const finish = page.getByRole('button', { name: 'Завершить обслуживание без посадки' })
  page.once('dialog', dialog => dialog.dismiss())
  await finish.click()
  expect(commands).toHaveLength(0)
  page.once('dialog', dialog => dialog.accept())
  await finish.click()
  await expect(finish).toHaveCount(0)
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0]).toMatchObject({ action: 'END_QR', tableId: 12, id: 98 })
  await expect(page.getByText('Посадка не отмечена.')).toHaveCount(0)
})

for (const reason of ['old', 'ambiguous', 'conflicting event', 'partial conflict'] as const) test(
  `HT-SPLIT-BILLS-001 keeps reconciliation for ${reason} QR work`, async ({ page }) => {
    const table = homeTable(12, 1, 100, 'RECONCILE')
    const work = { tableId: 12, sessionId: 98, active: true, currentQrOrder: reason !== 'old',
      activeOrderIds: [10], closedOrderIds: [], activeCallIds: [] }
    const hall = { ...homeHall, tables: [table], visits: [], bookings: [],
      unseatedWork: reason === 'ambiguous' ? [work, { ...work, sessionId: 99, activeOrderIds: [11] }] : [work] }
    const snapshot = { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE'],
      attention: reason.includes('conflict') ? [{ ...homeSnapshot.attention[0], orderId: 11 }] : [] }
    const api = await fixture(page, snapshot, hall, 0, true)
    if (reason === 'partial conflict') {
      const attention = Array.from({ length: 256 }, (_, i) => ({
        ...event(`batch:${i + 22}`, 'BATCH_ADDED'), batchId: i + 22, tableId: 12, orderId: 11
      }))
      api.set({ ...snapshot, attentionComplete: false, attention })
      await todayRefresh(page).click()
      await expect(page.getByText('Список событий неполный.', { exact: false })).toBeVisible()
      // The original batch has been delivered, but the event still points to a different order.
      api.setHall({ ...hall, unseatedWork: [{ ...work, currentQrOrder: false }] })
    }
    const tile = page.locator('[data-home-table="12"]')
    await expect(tile).toContainText('Требует сверки')
    await expect(tile).not.toContainText('Заказ по QR')
    await tile.getByRole('link', { name: 'Открыть стол' }).click()
    const card = page.locator('[data-work-table="12"]')
    await expect(card).toContainText('Требует сверки')
    await expect(card).not.toContainText('Получен заказ по QR-коду')
    if (reason.includes('conflict')) {
      await expect(card).toContainText('В разделе „Сегодня“ был указан другой заказ')
      const more = page.locator('[data-work-table="12"] + .venue-work-table-actions')
      await more.getByText('Ещё по этому столу', { exact: true }).click()
      await expect(more).toContainText('Требует сверки')
      await expect(more).not.toContainText('Заказ по QR')
    }
    if (reason !== 'old') await expect(card.getByRole('link', { name: 'Подтвердить посадку' })).toHaveCount(0)
  })

test('V156 hall shows work without seating and never advertises a conflicting free table', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const hall: HallState = { ...homeHall, bookings: [], unresolvedBookings: 0, tables: [
    homeHall.tables[0], homeTable(12, 1, 100, 'RECONCILE'), homeTable(13, 1, 101),
    homeTable(14, 1, 102), homeTable(15, 1, 103, 'RECONCILE')
  ] }
  const snapshot = { ...freeTableOverview, permissions: [...freeTableOverview.permissions, 'SEATING_OPERATE'],
    attention: [
      { ...homeSnapshot.attention[0], tableNumber: 100, createdAt: '2030-08-10T15:58:00Z' },
      { ...homeSnapshot.attention[2], tableId: 13, tableNumber: 101, createdAt: '2030-08-10T15:59:00Z' }
    ] }
  const api = await fixture(page, snapshot, hall, 0, true)
  await assertTableIds(page, 11, 12, 13, 15)
  const table = page.locator('[data-home-table="12"]')
  for (const id of [12, 13, 15]) {
    const row = page.locator(`[data-home-table="${id}"]`)
    await expect(row).toHaveAttribute('data-table-state', 'RECONCILE')
    await expect(row).toContainText('Посадка не подтверждена')
    await expect(row.locator('a[href*="workVisitId"]')).toHaveCount(0)
  }
  await expandTableActivity(table)
  await expect(table.locator('[data-home-event]')).toHaveAttribute('href', /batchId=21/)
  if (process.env.HT_UX_IMAGES && browserName === 'webkit') {
    await page.locator('.venue-home-overview h2').first().evaluate(el =>
      window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 16, behavior: 'instant' }))
    await page.screenshot({ path: process.env.HT_UX_IMAGES + '/hall.png' })
  }
  await tableFilter(page, 'Свободные').click()
  await assertTableIds(page, 14)
  api.set({ ...snapshot, attention: [] })
  await refresh(page)
  await assertTableIds(page, 13, 14)
  await tableFilter(page, 'Занятые').click()
  await assertTableIds(page, 11, 12, 15)
})

test('venue home free tables exclude non-free and preserve plan, booking and navigation scope', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const hall = freeTablesHall()
  let reads = 0
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/venue/1/hall') reads++ })
  const api = await fixture(page, { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE', 'BOOKING_MANUAL_CREATE'] }, hall, 0, true)
  await assertTableIds(page, 11, 20, 22)
  await page.route('**/api/venue/1/hall/1/plans/plan', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64')
  }))
  const startReads = reads
  const free = tableFilter(page, 'Свободные')
  const halls = page.getByRole('combobox', { name: 'Зал для обзора' })
  await free.click()
  await assertTableIds(page, 14, 15)
  await tableFilter(page, 'Все столы').click()
  await expect(homeTableIds(page)).toHaveCount(12)
  await free.click()
  await halls.selectOption('2')
  await assertTableIds(page, 12, 13)
  await halls.selectOption('3')
  await assertTableIds(page)
  const unavailable = page.getByText('В этом зале нет свободных столов.', { exact: true })
  await expect(unavailable).toBeVisible()
  await halls.selectOption('4')
  await assertTableIds(page)
  await expect(unavailable).toBeVisible()
  await expect(free).toHaveAttribute('aria-pressed', 'true')
  if (process.env.FREE_TABLE_SCREENSHOTS && info.project.name === 'webkit') {
    await page.screenshot({ path: info.outputPath('empty-free.png'), scale: 'css', fullPage: true })
  }
  await page.getByRole('button', { name: 'Показать все', exact: true }).click()
  await expect(tableFilter(page, 'Все столы')).toBeFocused()
  await assertTableIds(page, 26)
  await free.click()
  await halls.selectOption('1')
  await assertTableIds(page, 14, 15)
  expect(reads).toBe(startReads)
  const booked = page.locator('[data-home-table="14"]')
  const booking = booked.getByRole('link', { name: /Бронь №3 · 10.08.2030, 21:00/ })
  await expect(booking).toBeVisible()
  await expect(booking).toHaveAttribute('href', '#/bookings?bookingId=53&bookingVenue=1&homeVenue=1')
  if (process.env.FREE_TABLE_SCREENSHOTS && info.project.name === 'webkit') {
    await page.screenshot({ path: info.outputPath('free-with-booking.png'), scale: 'css', fullPage: true })
  }
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  const plan = page.locator('.venue-home-plan')
  await expect(plan.locator('.hall-marker')).toHaveCount(1)
  await expect(plan.getByRole('button', { name: /Стол №4, Свободен сейчас/ })).toBeVisible()
  await expect(page.locator('[data-home-table="15"]')).toContainText('Стол не размещён на схеме')
  await booked.getByRole('link', { name: 'Стол №4', exact: true }).click()
  await expect(page).toHaveURL(/work=table&tableId=14/)
  await page.evaluate(() => (window as unknown as { testTelegramBack: () => void }).testTelegramBack())
  await expect(free).toHaveAttribute('aria-pressed', 'true')
  await expect(halls).toHaveValue('1')
  await expect(plan.locator('.hall-marker')).toHaveCount(1)
  await expect(booking).toBeVisible()
  const refresh = todayRefresh(page)
  api.set({ ...freeTableOverview, attentionComplete: false, attention: Array.from({ length: 256 }, (_, i) => ({
    ...event(`batch:${i + 100}`, 'BATCH_ADDED'), batchId: i + 100, tableId: 14
  })) })
  await refresh.click()
  await expect(page.getByText('Список событий неполный.', { exact: false })).toBeVisible()
  await assertTableIds(page, 15)
  await expect(plan.locator('.hall-marker')).toHaveCount(0)
  api.set(freeTableOverview)
  api.setHall({ ...hall, tables: hall.tables.map(table => [14, 15].includes(table.id) ? { ...table, state: 'PREPARING' } : table) })
  await refresh.click()
  await expect(unavailable).toBeVisible()
  await expect(free).toHaveAttribute('aria-pressed', 'true')
  await expect(plan.locator('.hall-marker')).toHaveCount(0)
  api.setHall({ ...hall, tables: [null as unknown as HallTable] })
  await refresh.click()
  await expect(page.getByText('Данные столов устарели.', { exact: false })).toBeVisible()
  await expect(page.getByText('Свободные столы не подтверждены. Обновите события.', { exact: true })).toBeVisible()
  api.setHall(hall)
  await refresh.click()
  await assertTableIds(page, 14, 15)
  await expect(plan.locator('.hall-marker')).toHaveCount(1)
  api.fail(503)
  await refresh.click()
  await expect(page.getByText('Обзор событий устарел.', { exact: false })).toBeVisible()
  await assertTableIds(page)
  let releaseHall!: () => void
  const holdHall = new Promise<void>(resolve => { releaseHall = resolve })
  await page.route('**/api/venue/1/hall', async route => {
    await holdHall
    await route.fulfill({ json: hall })
  })
  api.fail(0)
  try {
    await Promise.all([page.waitForRequest('**/api/venue/1/hall'), refresh.click()])
    await expect(page.getByText('Обзор событий устарел.', { exact: false })).toBeHidden()
    await expect(page.getByText('Свободные столы не подтверждены. Обновите события.', { exact: true })).toBeVisible()
    await assertTableIds(page)
    await expect(plan.locator('.hall-marker')).toHaveCount(0)
  } finally {
    releaseHall()
  }
  await assertTableIds(page, 14, 15)
  await expect(plan.locator('.hall-marker')).toHaveCount(1)
})

for (const role of ['OWNER', 'MANAGER', 'STAFF']) {
  test(`venue home free tables default and permissions for ${role}`, async ({ page }) => {
    const hall = freeTablesHall()
    hall.tables = [homeTable(14, 1, 4)]
    const allowed = role === 'STAFF' ? ['TABLE_VIEW', 'ORDER_QUEUE_VIEW'] : [...permissions, 'SEATING_OPERATE']
    const api = await fixture(page, { ...freeTableOverview, role, permissions: allowed }, hall, 0, true)
    await expect(tableFilter(page, 'Все столы')).toHaveAttribute('aria-pressed', 'true')
    await assertTableIds(page, 14)
    await tableFilter(page, 'Свободные').click()
    await expect(page.getByRole('link', { name: role === 'STAFF' ? 'Открыть стол · Стол №4' : 'Посадить · Стол №4', exact: true })).toBeVisible()
    await expect(page.locator('.venue-home-table-booking')).toHaveCount(role === 'STAFF' ? 0 : 1)
    if (role === 'STAFF') await expect(page.locator('.venue-home-upcoming')).toBeHidden()
    else await expect(page.locator('.venue-home-upcoming')).toBeVisible()
    expect(api.mutations()).toBe(0)
  })
}

for (const width of [320, 360, 390]) for (const theme of ['dark', 'light'] as const) {
  test(`venue home compact booking schedule ${width} ${theme}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 })
    await page.emulateMedia({ colorScheme: theme })
    const hall = freeTablesHall()
    hall.halls[0].name = width === 320 ? hall.halls[0].name : 'Основной зал'
    hall.tables = hall.tables.filter(t => [11, 14, 15, 16, 27, 29].includes(t.id))
    hall.tables.push(homeTable(27, 1, 27), homeTable(29, 1, 29))
    const booked = (id: number, tableId: number | null, start: string, guestName: string | null, partySize: number | null) =>
      ({ ...homeBooking(id, tableId, 'CONFIRMED'), scheduledAt: start, guestName, partySize })
    const bookings = [
      booked(53, 14, '2030-08-10T18:00:00Z', 'Максим', 4),
      booked(54, null, '2030-08-10T18:30:00Z', 'Анна', 2),
      booked(55, 999, '2030-08-10T19:00:00Z', width === 320 ? 'Александр-Константин Александрович' : 'Александр', 6),
      { ...booked(56, 15, '2030-08-11T18:00:00Z', null, null), displayNumber: 3 },
      { ...booked(57, 14, '2030-08-11T19:00:00Z', 'Виктор', 1), displayNumber: null },
      booked(58, 15, '2030-08-11T20:00:00Z', 'Поздний гость', 3),
      booked(59, 14, '2030-08-10T14:00:00Z', 'Прошедшая бронь', 3),
      { ...booked(60, 27, '2030-08-10T18:40:00Z', null, 2), status: 'PENDING' },
      { ...booked(61, 29, '2030-08-11T19:40:00Z', null, 2), status: 'CHANGED' },
    ]
    hall.bookings = bookings
    await fixture(page, { ...freeTableOverview, permissions: [...permissions, 'SEATING_OPERATE', 'BOOKING_MANUAL_CREATE'] }, hall, 0, true)
    await page.route('**/api/venue/bookings?*', route => route.fulfill({ json: { items: bookings.map(b => ({
      bookingId: b.id, venueId: 1, status: b.status.toLowerCase(), scheduledAt: b.scheduledAt,
      displayNumber: b.displayNumber, partySize: b.partySize, guestName: b.guestName
    })) } }))
    await page.route('**/api/venue/1/support/booking-threads?*', route => route.fulfill({ json: { items: [] } }))
    const free = tableFilter(page, 'Свободные')
    await free.click()
    const tableBooking = (id: number) => page.locator(`[data-home-table="${id}"] .venue-home-table-booking`)
    await expect(tableBooking(14)).toHaveAccessibleName('Бронь №3 · 10.08.2030, 21:00 · подтверждена')
    await expect(tableBooking(15)).toHaveAccessibleName('Бронь №3 · 11.08.2030, 21:00 · подтверждена')
    await expect(tableBooking(27)).toHaveAccessibleName(/ожидает подтверждения$/)
    await expect(tableBooking(29)).toHaveAccessibleName(/предложено другое время$/)
    await expect(tableBooking(14).locator('time')).toHaveText('21:00')
    await expect(tableBooking(14).getByText('10.08.2030', { exact: true })).toBeVisible()
    await expect(tableBooking(15)).toHaveAttribute('href', '#/bookings?bookingId=56&bookingVenue=1&homeVenue=1')
    const upcoming = page.locator('.venue-home-upcoming')
    const rows = upcoming.locator('.venue-home-upcoming-row')
    await expect(upcoming.getByRole('heading', { level: 2 })).toHaveText('Ближайшие подтверждённые брони')
    await expect(upcoming.locator('h3')).toHaveText(['Сегодня, 10.08.2030', '11.08.2030'])
    await expect(rows).toHaveCount(5)
    await expect(rows.first()).toContainText('Максим · 4 гостя')
    await expect(rows.first()).toContainText('Стол №4 · Бронь №3')
    await expect(rows.nth(1)).toContainText('Без стола · Бронь №4')
    await expect(rows.nth(2)).toContainText('Стол не уточнён · Бронь №5')
    if (width === 320) await expect(rows.nth(2)).toContainText('Александр-Константин Александрович')
    await expect(rows.nth(3).locator('strong')).toHaveText('Гость')
    await expect(rows.last()).toHaveAccessibleName(/Бронь #57 · 11.08.2030, 22:00/)
    await expect(upcoming.getByRole('link', { name: 'Все брони' })).toHaveAttribute('href', '#/bookings?homeVenue=1')
    const gap = await page.evaluate(() => document.querySelector('.venue-home-table-grid')!.getBoundingClientRect().top
      - document.querySelector('.venue-home-table-modes')!.getBoundingClientRect().bottom)
    expect(gap).toBeGreaterThanOrEqual(8)
    expect(gap).toBeLessThanOrEqual(12)
    const capture = process.env.HOME_BOOKINGS_SCREENSHOTS && info.project.name === 'webkit'
    const snapshot = async (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css', animations: 'disabled' })
    if (capture && ((width === 390 && theme === 'dark') || (width === 360 && theme === 'light') || (width === 320 && theme === 'dark'))) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await snapshot(`${width}-${theme}-free`)
    }
    if (capture && width === 390 && theme === 'dark') {
      await tableFilter(page, 'Все столы').click()
      await page.evaluate(() => window.scrollTo(0, 0))
      await snapshot('390-dark-all')
      await free.click()
      await upcoming.screenshot({ path: info.outputPath('390-dark-schedule.png'), scale: 'css', animations: 'disabled' })
    }
    if (capture && width === 320 && theme === 'dark') {
      await upcoming.screenshot({ path: info.outputPath('320-dark-schedule.png'), scale: 'css', animations: 'disabled' })
    }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const lastPosition = await rows.last().evaluate(link => {
      const rect = link.getBoundingClientRect()
      const nav = document.querySelector('.venue-owner-nav')!.getBoundingClientRect()
      return { aboveNav: rect.bottom <= nav.top, hit: link.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) }
    })
    expect(lastPosition).toEqual({ aboveNav: true, hit: true })
    if (capture && width === 390 && theme === 'dark') await snapshot('390-dark-bottom')
    const scroll = await page.evaluate(() => window.scrollY)
    await rows.last().click()
    await expect(page).toHaveURL(/bookingId=57&bookingVenue=1&homeVenue=1/)
    await expect(page.locator('[data-booking-id="57"]')).toHaveClass(/order-send-highlight/)
    await page.evaluate(() => (window as unknown as { testTelegramBack: () => void }).testTelegramBack())
    await expect(free).toHaveAttribute('aria-pressed', 'true')
    await expect(rows.last()).toBeInViewport()
    await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - scroll)).toBeLessThan(3)
  })
}

test('venue home reference states fit the 380 pixel panel', async ({ page }, info) => {
  await page.setViewportSize({ width: 380, height: 506 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const hall: HallState = { ...homeHall, halls: [homeHall.halls[0]],
    tables: [100, 101].map(number => ({ ...homeTable(number, 1, number), capacity: null })),
    bookings: [], unresolvedBookings: 0 }
  const snapshot: DashboardSnapshot = { ...homeSnapshot, attention: [], occupiedTables: 0, activeTables: 2,
    bookingsPending: 0, guestAvailability: { available: true },
    permissions: [...homeSnapshot.permissions, 'SEATING_OPERATE', 'BOOKING_MANUAL_CREATE'] }
  const api = await fixture(page, snapshot, hall, 0, true)
  const take = async (name: string) => {
    if (process.env.COMPACT_SCREENSHOTS) await page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css', animations: 'disabled' })
  }
  await expect(page.getByText('Новых обращений нет', { exact: true })).toBeVisible()
  const firstRow = page.locator('[data-home-table="100"], [data-home-table="101"]')
  await expect(firstRow).toHaveCount(2)
  await expect(firstRow.first().getByRole('link', { name: /Посадить/ })).toBeVisible()
  const captureRest = await page.evaluate(() => {
    const nav = document.querySelector('.venue-owner-nav')!.getBoundingClientRect()
    const first = document.querySelector('[data-home-table="100"]')!.getBoundingClientRect()
    return { belowNav: first.top >= nav.top, horizontal: document.documentElement.scrollWidth > innerWidth }
  })
  expect(captureRest).toEqual({ belowNav: false, horizontal: false })
  await take('reference-empty-380')

  api.setHall({ ...hall, tables: [...hall.tables, homeTable(103, 1, 103)],
    bookings: [{ ...homeBooking(54, null, 'PENDING'), scheduledAt: '2030-08-10T16:00:00Z' }] })
  api.set({ ...snapshot, activeTables: 3, bookingsPending: 1, attention: [
    { id: 'booking:54', kind: 'BOOKING_PENDING', bookingId: 54, orderId: null, callId: null,
      tableNumber: null, scheduledAt: '2030-08-10T16:00:00Z', createdAt: '2030-08-10T01:31:00Z' },
    { ...event('batch:21'), tableId: 101, tableNumber: 101, batchId: 21, createdAt: '2030-08-10T01:32:00Z' },
    { ...event('call:7', 'STAFF_CALL_CREATED'), tableId: 103, tableNumber: 103, createdAt: '2030-08-10T01:33:00Z' }
  ] })
  await todayRefresh(page).click()
  const rows = page.locator('[data-work-event]')
  await expect(rows).toHaveCount(3)
  expect(await rows.evaluateAll(list => list.map(row => row.getAttribute('data-work-event')))).toEqual(['booking:54', 'batch:21', 'call:7'])
  await expect(rows.first()).toContainText('2 гостя')
  await expect(rows.nth(1)).toContainText(/Стол №101/i)
  await expect(page.locator('.venue-home-queue time').first()).toHaveText('04:31')
  await take('reference-active-380')
  expect(api.mutations()).toBe(0)
})

test('compact venue home and manual booking through the application entry', async ({ page, browserName }, info) => {
  const mobile = browserName === 'webkit'
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 360, height: 800 })
  await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light' })
  const hall = { ...homeHall, rules: { ...homeHall.rules, limitDuration: true },
    tables: [...homeHall.tables, homeTable(14, 1, 4)], bookings: [homeHall.bookings[0]], unresolvedBookings: 0 }
  const snapshot: DashboardSnapshot = {
    ...homeSnapshot, attention: [], bookingsPending: 0, guestAvailability: { available: true },
    permissions: [...homeSnapshot.permissions, 'SEATING_OPERATE', 'BOOKING_MANUAL_CREATE', 'VENUE_SETTINGS',
      'SHIFT_EXTENSION_VIEW', 'STAFF_SCHEDULE_VIEW', 'FEEDBACK_VIEW']
  }
  const api = await fixture(page, snapshot, hall, 0, true)
  const screenshot = async (name: string, fullPage = false) => {
    if (!process.env.COMPACT_SCREENSHOTS) return
    const y = await page.evaluate(() => window.scrollY)
    if (fullPage) await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css', fullPage, animations: 'disabled' })
    if (fullPage) await page.evaluate(y => window.scrollTo(0, y), y)
  }
  const noHorizontalScroll = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  }
  const tables = page.locator('.venue-home-tables')
  const queue = page.locator('.venue-home-queue')
  const occupied = tables.getByRole('link', { name: 'Открыть стол · Стол №3' })
  const free = tables.getByRole('link', { name: 'Посадить · Стол №4' })
  await expect(page.getByText('Новых обращений нет', { exact: true })).toBeVisible()
  await expect(queue).toBeHidden()
  await expect(occupied).toBeInViewport({ ratio: 1 })
  await expect(free).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Работа заведения', exact: true })).toHaveCount(0)
  await expect(page.getByText('Показатели и правила подсчёта')).toHaveCount(0)
  await expect(page.locator('.venue-alerts')).toHaveCount(1)
  await expect(monitorButton(page, 'Требуют внимания: 0')).toHaveAccessibleName('События и звук. Звук выключен')
  await tables.getByRole('button', { name: 'Все столы', exact: true }).click()
  await expect(free).toBeVisible()
  await expect(tables.getByText('Стол не размещён на схеме')).toHaveCount(0)
  await page.evaluate(() => window.scrollTo(0, 0))
  for (const action of [occupied, free]) {
    await expect(action).toBeInViewport({ ratio: 1 })
    expect(await action.evaluate(link => {
      const { x, y, width, height } = link.getBoundingClientRect()
      return link.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })).toBe(true)
  }
  await noHorizontalScroll()
  await screenshot('01-empty-home')
  await screenshot('02-empty-home-full', true)

  api.setHall({ ...hall, bookings: homeHall.bookings, unresolvedBookings: 1 })
  api.set({ ...snapshot, bookingsPending: 1, attention: homeSnapshot.attention.map((row, index) => ({
    ...row, tableId: row.tableId == null ? row.tableId : 11,
    kind: index === 0 ? 'ORDER_CREATED' : row.kind, createdAt: `2030-08-10T15:0${index}:00Z`
  })) })
  await todayRefresh(page).click()
  await expect(queue.locator('[data-work-event]')).toHaveCount(4)
  await expect(queue.locator('[data-work-event]').first()).toHaveAttribute('data-work-event', 'batch:21')
  await expect(queue.locator('[data-work-event="batch:21"]')).toContainText('Новый заказ')
  await expect(queue.locator('[data-work-event="batch:22"]')).toContainText('Дозаказ')
  await queue.getByRole('combobox', { name: 'Тип события' }).selectOption('messages')
  await expect(queue.getByText(/В этой категории нет/)).toBeVisible()
  await expect(page.getByText('Новых обращений нет', { exact: true })).toHaveCount(0)
  await queue.getByRole('combobox', { name: 'Тип события' }).selectOption('all')
  const hallSelector = tables.getByRole('combobox', { name: 'Зал для обзора' })
  await expect(hallSelector).toHaveValue('1')
  await expect(hallSelector.locator('option:checked')).toHaveText('Основной зал · 4 действия ждут')
  await expect(hallSelector.locator('option[value="2"]')).toHaveText('Терраса · 0 действий ждут')
  await expect(page.locator('.venue-home-unassigned')).toContainText('Бронь №4')
  await expect(free).toBeVisible()
  expect(api.mutations()).toBe(0)
  await page.evaluate(() => window.scrollTo(0, 0))
  await screenshot('03-event-queue')
  await queue.getByRole('button', { name: 'Показать всю очередь', exact: true }).click()
  await expect(queue.locator('[data-work-event]')).toHaveCount(5)
  await screenshot('04-expanded-queue', true)
  await queue.getByRole('combobox', { name: 'Тип события' }).selectOption('orders')
  await expect(queue.locator('[data-work-event]')).toHaveCount(2)
  const activeTable = tables.locator('[data-home-table="11"]')
  await expect(tableActivity(activeTable).locator('summary')).toHaveText('4 действия')
  await expect(tableActivity(activeTable).getByRole('link', { includeHidden: true }).first()).toBeHidden()
  await screenshot('05-compact-table')
  await screenshot('05-filtered-queue')
  await queue.getByRole('combobox', { name: 'Тип события' }).selectOption('all')
  await enableSound(page)
  await page.reload()
  await expect(page.locator('.venue-alerts')).toHaveAttribute('data-sound', 'activation')
  await expect(page.getByRole('button', { name: 'События и звук. Разрешить звук' })).toBeVisible()
  await screenshot('06-sound-activation')

  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await nav.getByRole('button', { name: 'Разделы', exact: true }).click()
  for (const name of ['Меню и цены', 'Вызовы персонала', 'Сообщения', 'Запросы продления', 'Команда', 'Настройки заведения']) {
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible()
  }
  await page.getByRole('link', { name: 'Чат персонала', exact: true }).click({ trial: true })
  await noHorizontalScroll()
  await screenshot('04-more', true)
  await page.locator('.venue-owner-more').getByRole('link', { name: 'Команда', exact: true }).click()
  const shifts = page.getByRole('navigation', { name: 'Команда и смены' }).getByRole('link', { name: 'График', exact: true })
  await expect(shifts).toBeVisible()
  await expect(shifts).toHaveAttribute('href', '#/shifts')
  await nav.getByRole('button', { name: 'Разделы', exact: true }).click()
  await page.getByRole('link', { name: 'Меню и цены', exact: true }).click()
  await expect(page).toHaveURL(/#\/menu/)
  await nav.getByRole('button', { name: 'Сегодня', exact: true }).click()

  const commands: SeatingCommand[] = []
  await page.route('**/api/venue/1/hall/commands', async route => {
    commands.push(route.request().postDataJSON())
    if (commands.length === 1) return route.fulfill({ status: 422, json: {
      error: { code: 'INVALID_INPUT', message: 'Не удалось проверить данные брони.' }
    } })
    if (commands.length === 2) {
      api.setHall({ ...hall, bookings: [...hall.bookings, { ...homeBooking(56, 14, 'CONFIRMED'),
        scheduledAt: '2030-08-10T18:30:00Z', agreedEndAt: '2030-08-10T19:30:00Z' }] })
      return route.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT',
        message: 'Стол зарезервирован на этот интервал. Выберите другой стол или другое время.' } } })
    }
    if (commands.length === 3) return route.fulfill({ status: 409, json: {
      error: { code: 'SEATING_CONFLICT', message: 'Для сокращённого визита явно укажите окончание и подтвердите, что гости предупреждены.' }
    } })
    await route.fulfill({ json: { id: 55, revision: 1 } })
  })
  await page.getByRole('link', { name: 'Новая бронь', exact: true }).click()
  await expect(page.getByRole('link', { name: 'К событиям', exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: /К (обзору|событиям)/ })).toHaveCount(0)
  const conditions = page.locator('.hall-manual-conditions')
  await expect(conditions.locator('summary')).toBeVisible()
  await expect(conditions).not.toHaveAttribute('open')
  const form = conditions.locator('..')
  expect(await form.locator('input:visible, select:visible').evaluateAll(fields => fields.map(field => field.getAttribute('name'))))
    .toEqual(['localStart', 'partySize', 'name', 'tableId'])
  await form.getByLabel('Дата и время прихода').fill('2030-08-10T21:30')
  await form.getByLabel('Количество гостей').fill('3')
  const name = form.getByLabel('Имя или обозначение гостя')
  const save = form.getByRole('button', { name: 'Создать подтверждённую бронь' })
  await expect(name).toHaveAttribute('required')
  await save.click()
  await expect(name).toBeFocused()
  await expect(name).toHaveAccessibleDescription('Укажите имя или обозначение гостя.')
  await expect(form.getByRole('alert')).toHaveText('Укажите имя или обозначение гостя.')
  await expect(conditions).not.toHaveAttribute('open')
  await expect(form.getByLabel('Дата и время прихода')).toHaveValue('2030-08-10T21:30')
  await expect(form.getByLabel('Количество гостей')).toHaveValue('3')
  expect(commands).toHaveLength(0)
  await screenshot('07-manual-missing-name', true)
  await name.fill('А'.repeat(101))
  await save.click()
  await expect(name).toBeFocused()
  await expect(name).toHaveAccessibleDescription('Сократите имя или обозначение гостя до 100 символов.')
  await expect(conditions).not.toHaveAttribute('open')
  expect(commands).toHaveLength(0)
  await name.fill('Тестовая компания')
  await expect(form.getByRole('alert')).toHaveCount(0)
  await page.evaluate(() => window.scrollTo(0, 0))
  await noHorizontalScroll()
  await expect(form.getByLabel('Дата и время прихода')).toBeInViewport({ ratio: 1 })
  await screenshot('05-manual-booking')
  await screenshot('05-manual-booking-full', true)
  await conditions.locator('summary').click()
  const end = conditions.getByLabel(/Согласованное окончание/)
  await end.fill('2030-08-10T22:30')
  await conditions.getByLabel(/Комментарий/).fill('У окна')
  await conditions.locator('summary').click()
  await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  await page.getByRole('link', { name: 'Новая бронь', exact: true }).click()
  await expect(form.getByLabel('Имя или обозначение гостя')).toHaveValue('Тестовая компания')
  await expect(conditions).not.toHaveAttribute('open')
  await save.click()
  await expect(page.getByText('Не удалось проверить данные брони.', { exact: true })).toBeVisible()
  await expect(conditions).not.toHaveAttribute('open')
  await expect(name).toHaveValue('Тестовая компания')
  const tableSelect = form.getByLabel('Стол для гостей')
  await tableSelect.selectOption('14')
  await save.click()
  const reconcile = page.getByRole('button', { name: 'Проверил изменения, продолжить', exact: true })
  await expect(reconcile).toBeVisible()
  await expect(page.getByText('Стол зарезервирован на этот интервал. Выберите другой стол или другое время.')).toBeVisible()
  await expect(tableSelect).toBeDisabled()
  await expect(tableSelect).toHaveValue('14')
  await expect(save).toBeDisabled()
  await expect(conditions).not.toHaveAttribute('open')
  await screenshot('09-manual-booking-conflict', true)
  await reconcile.click()
  await expect(tableSelect).toBeEnabled()
  await tableSelect.selectOption('')
  await save.click()
  const inlineError = conditions.getByRole('alert')
  await expect(inlineError).toHaveText('Для сокращённого визита явно укажите окончание и подтвердите, что гости предупреждены.')
  await expect(inlineError).toBeFocused()
  await expect(reconcile).toHaveCount(0)
  await expect(end).toBeVisible()
  await expect(end).toBeEnabled()
  await expect(end).toHaveAccessibleName('Согласованное окончание сокращённого визита')
  await expect(end).toHaveValue('2030-08-10T22:30')
  const acknowledge = conditions.getByLabel('Гости предупреждены о сокращённом времени')
  await expect(acknowledge).not.toBeChecked()
  await expect(acknowledge).toHaveAttribute('aria-invalid', 'true')
  await screenshot('08-manual-booking-conditions', true)
  await acknowledge.check()
  await expect(inlineError).toHaveCount(0)
  await page.evaluate(() => { document.documentElement.style.fontSize = '20px' })
  await noHorizontalScroll()
  await save.click({ trial: true })
  await save.click()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  await expect(page.getByText(/Для сокращённого визита явно укажите окончание/)).toHaveCount(0)
  await expect(save).toHaveCount(0)
  await page.evaluate(() => { document.documentElement.style.removeProperty('font-size'); window.scrollTo(0, 0) })
  await screenshot('07-manual-booking-saved')
  expect(commands).toHaveLength(4)
  expect(commands[0].requestId).not.toBe(commands[1].requestId)
  expect(commands[0]).toMatchObject({ action: 'MANUAL_BOOKING', localStart: '2030-08-10T21:30',
    localEnd: '2030-08-10T22:30', partySize: 3, name: 'Тестовая компания', comment: 'У окна',
    tableId: null, shorterVisitAcknowledged: false })
  expect(commands[1]).toEqual({ ...commands[0], requestId: commands[1].requestId, tableId: 14 })
  expect(commands[2].requestId).not.toBe(commands[1].requestId)
  expect(commands[2]).toEqual({ ...commands[0], requestId: commands[2].requestId })
  expect(commands[3].requestId).not.toBe(commands[2].requestId)
  expect(commands[3]).toEqual({ ...commands[2], requestId: commands[3].requestId, shorterVisitAcknowledged: true })
  await nav.getByRole('button', { name: 'Сегодня', exact: true }).click()
  const orders = queue.getByRole('combobox', { name: 'Тип события' })
  await orders.focus()
  await expect(orders).toBeFocused()
  api.setHall(hall)
  api.set(snapshot)
  const refreshOverview = todayRefresh(page)
  await refreshOverview.evaluate((button: HTMLButtonElement) => button.click())
  await expect(queue).toBeHidden()
  await expect(refreshOverview).toBeFocused()
  const onlyOccupied = tables.getByRole('button', { name: 'Занятые', exact: true })
  await onlyOccupied.click()
  api.setHall({ ...hall, tables: hall.tables.map(table => ({ ...table, state: 'FREE', seating: null })) })
  await refreshOverview.click()
  await expect(tables.getByText('В этом зале нет занятых столов.')).toBeVisible()
  await expect(onlyOccupied).toHaveAttribute('aria-pressed', 'true')
  await tables.getByRole('button', { name: 'Показать все столы', exact: true }).click()
  await expect(free).toBeVisible()
})

test('venue home with table access and no monitor keeps the working hall reachable', async ({ page }) => {
  const api = await fixture(page, { ...empty(1, 'STAFF'), permissions: ['TABLE_VIEW'] }, homeHall, 503)
  await expect(page.getByText('Очередь событий недоступна при текущих правах.')).toBeVisible()
  await expect(todayRefresh(page)).toHaveCount(0)
  await workNav(page, 'Зал').click()
  await expect(page).toHaveURL(/#\/hall/)
  expect(api.requests()).toBe(0)
  expect(api.mutations()).toBe(0)
})

test('venue home shows separate table facts and returns to the same overview after exact operations', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await fixture(page, homeSnapshot, homeHall)
  let planGate: Promise<void> | null = null
  const plan = async (failed: boolean) => {
    await page.route('**/api/venue/1/hall/2/plans/plan', async route => {
      if (planGate) await planGate
      return failed ? route.fulfill({ status: 503 })
        : route.fulfill({ contentType: 'image/png',
            body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64') })
    })
  }
  await plan(false)
  await page.route('**/api/venue/orders/10?*', route => route.fulfill({ json: { order: {
    supportsBatchActions: true, orderId: 10, venueId: 1, tableNumber: 3, createdAt: homeSnapshot.refreshedAt, status: 'new',
    bill: { currency: 'RUB', grossTotalMinor: 0, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
      loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: 0, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] },
    batches: [21, 22].map(batchId => ({ batchId, createdAt: homeSnapshot.refreshedAt, status: 'new', tabId: batchId + 100,
      tabDisplayLabel: `Личный счёт №${batchId + 100}`, items: [], promotionDiscounts: [] }))
  } } }))
  await page.route('**/api/venue/1/staff-calls?*', route => route.fulfill({ json: { items: [{
    id: 8, tableId: 12, tableNumber: 3, reason: 'BILL', status: 'NEW', createdAt: homeSnapshot.refreshedAt
  }] } }))
  await page.route('**/api/venue/bookings?*', route => route.fulfill({ json: { items: [{
    bookingId: 54, venueId: 1, status: 'pending', scheduledAt: '2030-08-10T18:00:00Z',
    scheduledAtDisplay: '10.08.2030, 21:00', displayNumber: 4, partySize: 2
  }] } }))
  await page.route('**/api/venue/1/support/booking-threads?*', route => route.fulfill({
    json: { items: [{ bookingId: 54, status: 'NO_THREAD' }] }
  }))
  const screenshot = async (name: string) => {
    if (browserName === 'webkit' && process.env.VENUE_HOME_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.VENUE_HOME_SCREENSHOTS}/${name}.png`, scale: 'css' })
    }
  }
  const overview = page.locator('.venue-home-overview')
  for (const name of ['Заказы 2', 'Брони 1', 'Вызовы 1', 'Запросы счёта 1']) {
    await expect(overview.getByRole('combobox', { name: 'Тип события' }).locator('option').filter({ hasText: new RegExp(name.replace(' ', '.*')) })).toHaveCount(1)
  }
  const halls = page.getByRole('combobox', { name: 'Зал для обзора' })
  const table = page.locator('[data-home-table="12"]')
  await expect(halls).toHaveValue('1')
  await expect(page.getByRole('button', { name: 'Занятые', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await halls.selectOption('2')
  await expect(halls.locator('option:checked')).toHaveText('Терраса · 4 действия ждут')
  await assertTableIds(page, 12)
  await expect(table).toHaveAttribute('data-table-state', 'RECONCILE')
  await expect(table).toContainText('Посадка не подтверждена')
  await tableFilter(page, 'Свободные').click()
  await assertTableIds(page, 13)
  await tableFilter(page, 'Все столы').click()
  await expect(page.getByRole('button', { name: 'Все столы', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.venue-alerts > .venue-alert-status')).toBeHidden()
  await expect(page.locator('.venue-alerts > .venue-alert-sound')).toBeHidden()
  await openTasks(page)
  await expect(page.locator('.venue-alert-dialog').getByText(/Связь есть.*Последнее успешное обновление/)).toBeVisible()
  await expect(page.locator('.venue-alert-dialog').getByText('Звук на этом устройстве: выключен.')).toBeVisible()
  await page.keyboard.press('Escape')
  for (const touchTarget of await overview.locator('a, button').all()) {
    if (await touchTarget.isVisible()) expect((await touchTarget.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  await page.setViewportSize({ width: 360, height: 680 })
  await expect(workNav(page, 'Зал')).toBeVisible()
  await halls.scrollIntoViewIfNeeded()
  await expect(halls).toBeInViewport()
  await page.setViewportSize({ width: 390, height: 844 })
  await halls.selectOption('1')
  await expect(page.locator('[data-home-table="11"]')).toContainText('Занят')
  await expect(page.locator('[data-home-table="11"] [data-home-event]')).toHaveCount(0)
  await halls.selectOption('2')
  await expect(table).toContainText('Требует сверки')
  await expect(table.getByRole('link', { name: 'Бронь №3 · 10.08.2030, 21:00 · подтверждена', exact: true })).toBeVisible()
  await expect(table.locator('[data-home-event]')).toHaveCount(4)
  await expect(tableActivity(table)).not.toHaveAttribute('open')
  await expect(tableActivity(table).locator('summary')).toHaveText('4 действия')
  await expect(table.locator('[data-home-event]').first()).toBeHidden()
  await expect(page.locator('.venue-home-unassigned')).toContainText('Бронь №4')
  await expect(page.locator('.venue-home-loose')).toBeHidden()
  await page.evaluate(() => window.scrollTo(0, 0))
  await screenshot('01-overview')
  const queue = overview.locator('.venue-home-queue')
  for (const id of [21, 22]) {
    const submission = queue.getByRole('link', { name: new RegExp(`Дозаказ.*Отправка №${id}`) })
    await expect(submission).toHaveAttribute('href', new RegExp(`order.*batchId=${id}`))
  }
  const expand = queue.getByRole('button', { name: 'Показать всю очередь', exact: true })
  await expand.click()
  const rows = queue.locator('[data-work-event]')
  await expect(rows).toHaveCount(5)
  await expect(rows.last()).toHaveAttribute('data-work-event', 'booking:54')
  await rows.last().click()
  await expect(page.locator('[data-booking-id="54"]')).toHaveClass(/order-send-highlight/)
  await page.getByRole('button', { name: 'Telegram Back', exact: true }).click()
  await expect(rows).toHaveCount(5)
  await expect(halls).toHaveValue('2')
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  const marker = page.getByRole('button', { name: 'Стол №3, Требует сверки, Отправки заказов: 2, Вызовы: 1, Запросы счёта: 1' })
  await expect(marker).toBeVisible()
  await expect(marker.locator('.hall-marker-activity > span')).toHaveText(['З2', 'В1', 'С1'])
  await expect(page.locator('[data-home-table="13"]')).toContainText('Стол не размещён на схеме')
  await page.locator('.venue-home-plan').scrollIntoViewIfNeeded()
  await screenshot('02-plan')
  await marker.click()
  await expect(table).toBeFocused()
  await expandTableActivity(table)
  await expect(tableActivity(table).getByRole('link')).toHaveCount(4)
  const batch = table.getByRole('link', { name: /отправка №22/ })
  // The sticky navigation can cover a link that still intersects the viewport.
  await batch.click({ trial: true })
  const from = await page.evaluate(() => window.scrollY)
  expect(from).toBeGreaterThan(100)
  await screenshot('03-table')
  await batch.click()
  await expect(page.getByRole('heading', { name: 'Заказ №10' })).toBeVisible()
  await expect(page.locator('[data-batch-id="22"]')).toHaveClass(/order-send-highlight/)
  await expect(page.locator('[data-batch-id="22"]')).toContainText('Личный счёт №122')
  await expect(page.locator('[data-batch-id="21"]')).toContainText('Личный счёт №121')
  await expect(page.locator('[data-batch-id="21"]')).not.toHaveClass(/order-send-highlight/)
  let releasePlan!: () => void
  planGate = new Promise(resolve => { releasePlan = resolve })
  await page.getByRole('button', { name: 'Назад к событиям' }).click()
  await expect(halls).toHaveValue('2')
  await expect(page.getByText('Загружаем схему…')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(from)
  planGate = null
  releasePlan()
  await expect(marker).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(from)
  const bill = table.getByRole('link', { name: 'Запрос счёта · №8' })
  const call = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/staff-calls') && new URL(req.url()).searchParams.get('callId') === '8')
  await bill.click()
  await call
  await page.getByRole('button', { name: '← К событиям', exact: true }).click()
  await expect(halls).toHaveValue('2')
  await page.locator('.venue-home-unassigned').getByRole('link').click()
  await expect(page.locator('[data-booking-id="54"]')).toHaveClass(/order-send-highlight/)
  await page.getByRole('button', { name: '← К событиям', exact: true }).click()
  await table.getByRole('link', { name: 'Открыть стол · Стол №3', exact: true }).click()
  await expect(page.locator('[data-work-table="12"]')).toBeVisible()
  await expect(page.locator('[data-work-table="11"]')).toHaveCount(0)
  await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  await expect(marker).toBeVisible()
  await plan(true)
  await page.getByRole('button', { name: 'Скрыть схему' }).click()
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect(page.getByText('Не удалось загрузить схему.', { exact: false })).toBeVisible()
  await expect(table).toBeVisible()
  const pending = { ...homeSnapshot.attention.find(event => event.bookingId === 54)!, tableId: 13, tableNumber: 7 }
  const detailRequests: string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (/\/support\/threads\/\d+$/.test(path)) detailRequests.push(path)
  })
  api.set({ ...homeSnapshot, attention: [...homeSnapshot.attention.filter(event => event.bookingId !== 54), pending,
    { id: 'bookingMessage:75', bookingId: 53, threadId: 71, kind: 'BOOKING_MESSAGE', tableId: 12,
      tableNumber: 3, orderId: null, callId: null, createdAt: homeSnapshot.refreshedAt }] })
  api.setHall({ ...homeHall, timezone: 'Invalid/Zone' })
  const refreshOverview = todayRefresh(page)
  await refreshOverview.click()
  await expect(page.getByText('Данные столов устарели.', { exact: false })).toBeVisible()
  await expect(page.locator('.venue-home-unassigned')).toContainText('Бронь №4')
  await expect(page.locator('[data-home-event="booking:54"]')).toHaveCount(0)
  api.setHall({ ...homeHall, bookings: [homeHall.bookings[0], { ...homeHall.bookings[1], tableId: 13 }] })
  await refreshOverview.click()
  await expect(page.locator('.venue-home-unassigned')).toBeHidden()
  await expect(page.locator('[data-home-table="13"]').getByRole('link', { name: /Бронь №4.*ожидает подтверждения/ })).toBeVisible()
  await expect(table.locator('[data-home-event="bookingMessage:75"]')).toHaveAttribute('href', '#/messages?threadId=71&bookingId=53&bookingVenue=1&homeVenue=1')
  await plan(false)
  await page.getByRole('button', { name: 'Повторить', exact: true }).click()
  const smallLayout = { x: .5, y: .5, width: .14, height: .22, shape: 'RECTANGLE' as const, rotation: 0 }
  api.setHall({ ...homeHall,
    tables: homeHall.tables.map(item => item.id === 12 ? { ...item, layout: smallLayout } : item),
    bookings: [homeHall.bookings[0], { ...homeHall.bookings[1], tableId: 12 }]
  })
  await refreshOverview.click()
  const small = page.getByRole('button', { name: /Стол №3, Требует сверки, Отправки заказов: 2, Вызовы: 1, Запросы счёта: 1, Брони ждут решения: 1, Переписка по броням: 1/ })
  await expect(small.locator('.hall-marker-activity > span')).toHaveCount(5)
  await expect(small.locator('.hall-marker-count').first()).toBeHidden()
  const smallMarker = (await small.boundingBox())!
  const smallMarks = (await small.locator('.hall-marker-activity').boundingBox())!
  expect(smallMarks.x).toBeGreaterThan(smallMarker.x)
  expect(smallMarks.x + smallMarks.width).toBeLessThan(smallMarker.x + smallMarker.width)
  await small.scrollIntoViewIfNeeded()
  await screenshot('05-small-marker')
  await small.click()
  await expect(table).toBeFocused()
  await expect(table.locator('[data-home-event]')).toHaveCount(6)
  const conversations = [53, 55].map((bookingId, index) => ({
    id: `bookingMessage:${75 + index}`, bookingId, threadId: 71 + index, kind: 'BOOKING_MESSAGE' as const,
    tableId: 12, tableNumber: 3, orderId: null, callId: null, createdAt: homeSnapshot.refreshedAt
  }))
  api.setHall({ ...homeHall, bookings: [53, 55].map((id, index) => ({
    ...homeBooking(id, 12, 'CONFIRMED'), displayNumber: 1, scheduledAt: `2030-08-${10 + index}T18:00:00Z`
  })) })
  api.set({ ...homeSnapshot, attention: conversations })
  await refreshOverview.click()
  for (const { bookingId, threadId } of conversations) {
    await expect(queue.getByRole('link', { name: new RegExp(`Бронь #${bookingId}`) }))
      .toHaveAttribute('href', `#/messages?threadId=${threadId}&bookingId=${bookingId}&bookingVenue=1&homeVenue=1`)
  }
  expect(detailRequests).toEqual([])
  expect(api.mutations()).toBe(0)
})

for (const role of ['MANAGER', 'STAFF'] as const) {
  test(`staff calls open exact bill request and return to the same hall for ${role}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 680 })
    const bill = { ...homeSnapshot.attention.find(event => event.callId === 8)!, orderId: 10 }
    const snapshot = { ...homeSnapshot, role, attention: homeSnapshot.attention.map(event => event.callId === 8 ? bill : event) }
    const api = await fixture(page, snapshot, homeHall)
    let done = false
    await page.route('**/api/venue/1/staff-calls?*', route => route.fulfill({ json: {
      items: [{
        id: 8, tableNumber: 3, reason: 'BILL', reasonLabel: 'Запрос счёта', status: done ? 'DONE' : 'ACK',
        statusLabel: done ? 'Выполнен' : 'В работе', createdAt: snapshot.refreshedAt, orderId: 10
      }]
    } }))
    await page.route('**/api/venue/1/staff-calls/8/done', async route => {
      expect(route.request().method()).toBe('POST')
      done = true
      api.set({ ...snapshot, attention: snapshot.attention.filter(event => event.callId !== 8) })
      await route.fulfill({ json: { applied: true } })
    })
    const hall = page.getByRole('combobox', { name: 'Зал для обзора' })
    await hall.selectOption('2')
    await page.getByRole('button', { name: 'Все столы', exact: true }).click()
    let releasePending: (() => void) | undefined
    if (role === 'STAFF') {
      api.hold(new Promise(resolve => { releasePending = resolve }))
      const initialRequests = api.requests()
      await todayRefresh(page).click()
      await expect.poll(api.requests).toBe(initialRequests + 1)
    }
    await expandTableActivity(page.locator('[data-home-table="12"]'))
    const link = page.locator('[data-home-event="call:8"]')
    await expect(link).toHaveAttribute('href', '#/calls?callId=8&homeVenue=1')
    await link.scrollIntoViewIfNeeded()
    const scroll = await page.evaluate(() => scrollY)
    expect(scroll).toBeGreaterThan(0)
    const exactRead = page.waitForRequest(req => new URL(req.url()).searchParams.get('callId') === '8')
    await link.click()
    await exactRead
    await expect(page.locator('.venue-call-card')).toHaveCount(1)
    await expect(page.locator('.venue-call-card')).toContainText('Стол №3')
    await expect(page.getByText('История за 7 дней', { exact: true })).toHaveCount(role === 'MANAGER' ? 1 : 0)
    expect(api.mutations()).toBe(0)
    await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 5')
    // The snapshot still contains the bill request when we open the already acknowledged call.
    const requestsBeforeCompletion = api.requests()
    await page.getByRole('button', { name: 'Завершить вызов', exact: true }).click()
    await expect(page.locator('.venue-call-card')).toContainText('Выполнен')
    if (releasePending) {
      api.hold(null)
      releasePending()
    }
    await expect.poll(api.requests).toBe(requestsBeforeCompletion + 1)
    await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 4')
    await page.getByRole('button', { name: '← К событиям', exact: true }).click()
    await expect(hall).toHaveValue('2')
    await expect(link).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(scroll)
    await expect(page.locator('[data-home-event="call:7"]')).toBeVisible()
  })
}

test('staff call facts survive uncertain ACK, resume and exact return from the second call', async ({ page, browserName }) => {
  await page.setViewportSize({ width: browserName === 'webkit' ? 390 : 320, height: 800 })
  await page.emulateMedia({ colorScheme: browserName === 'webkit' ? 'dark' : 'light' })
  const hall = structuredClone(homeHall)
  const seat = hall.tables[0].seating!
  const visit = { id: seat.visitId, bookingId: null, bookingNumber: null, guestName: null, partySize: 4,
    arrivedAt: seat.startedAt, reservedTableId: null, seating: seat, activeOrderId: null, activeCallIds: [7, 8] }
  hall.visits = [visit]
  const initial = { ...freeTableOverview, attention: [7, 8].map(n => ({
    ...event(`call:${n}`, 'STAFF_CALL_CREATED'), tableId: 11, createdAt: '2030-08-10T15:50:00Z' })) }
  await page.clock.setFixedTime(new Date('2030-08-10T15:55:40Z'))
  const api = await fixture(page, initial, hall, 0, true)
  const created = { id: 8, tableNumber: 3, status: 'NEW', statusLabel: 'Новый', reason: 'COALS',
    reasonLabel: 'Заменить угли', createdAt: '2030-08-10T15:50:00Z', guestDisplayName: 'Анна' }
  const accepted = { ...created, status: 'ACK', statusLabel: 'В работе', acknowledgedAt: '2030-08-10T15:51:15Z', acknowledgedBy: 'Мария' }
  const completed = { ...accepted, status: 'DONE', statusLabel: 'Выполнен', completedAt: '2030-08-10T15:55:10Z', completedBy: 'Юрий', finishKind: 'OPERATOR' }
  let current = created
  let attempts = 0
  let release!: () => void
  const sent = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/staff-calls?*', route => {
    expect(new URL(route.request().url()).searchParams.get('callId')).toBe('8')
    return route.fulfill({ json: { items: [current] } })
  })
  await page.route('**/api/venue/1/staff-calls/8/ack', async route => {
    attempts++
    await sent
    current = accepted
    api.set({ ...initial, attention: initial.attention.slice(0, 1) })
    await route.abort('failed')
  })
  await page.route('**/api/venue/1/staff-calls/history*', route => route.fulfill({
    json: { items: current === completed ? [completed] : [], nextCursor: null }
  }))
  await page.locator('[data-home-table="11"]').getByRole('link', { name: /Открыть стол/ }).click()
  const table = page.locator('[data-work-table="11"]')
  await expect(table.getByRole('link', { name: /Открыть вызов/ })).toHaveCount(2)
  await table.getByRole('link', { name: 'Открыть вызов №8' }).click()
  const card = page.locator('[data-call-id="8"]')
  await expect(card.getByRole('button', { name: 'Завершить вызов' })).toHaveCount(0)
  await expect(card).toHaveAttribute('data-call-status', 'NEW')
  await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 2')
  if (process.env.OPS_SCREENSHOTS) {
    const original = page.viewportSize()!
    if (browserName === 'chromium') await page.setViewportSize({ width: 360, height: 800 })
    await page.screenshot({ path: `${process.env.OPS_SCREENSHOTS}/call-new-${browserName}.png`, scale: 'css' })
    await page.setViewportSize(original)
  }
  const accept = card.getByRole('button', { name: 'Принять' })
  await accept.evaluate((node: HTMLButtonElement) => { node.click(); node.click() })
  await expect(accept).toBeDisabled()
  await expect.poll(() => attempts).toBe(1)
  release()
  await expect(page.getByText(/Результат не подтверждён/)).toBeVisible()
  await expect(accept).toBeDisabled()
  await page.locator('.venue-calls').getByRole('button', { name: 'Обновить', exact: true }).click()
  await expect(card).toContainText('Принят · Мария')
  await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 1')
  await expect(card.locator('.venue-call-day')).toHaveText(['10.08.2030'])
  await expect(card.locator(`time[datetime="${accepted.acknowledgedAt}"]`)).toHaveText(/\d\d:51:15/)
  await expect(card).toHaveAttribute('data-call-status', 'ACK')
  await expect(card.getByRole('button', { name: 'Завершить вызов' })).toBeEnabled()
  const snapshot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (process.env.OPS_SCREENSHOTS) await page.screenshot({ path: `${process.env.OPS_SCREENSHOTS}/${name}-${browserName}.png`, scale: 'css' })
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (browserName === 'chromium') await page.setViewportSize({ width: 360, height: 800 })
  await snapshot('calls')
  const archive = page.locator('.venue-call-history')
  await archive.locator('summary').click()
  await expect(archive).toContainText('за 7 дней нет')
  current = completed
  visit.activeCallIds = [7]
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(card).toContainText('Завершён · Юрий')
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(card).toHaveAttribute('data-call-status', 'DONE')
  await expect(card).toContainText('Принят · Мария')
  const jump = archive.getByRole('button', { name: /К вызову №8 · стол №3/ })
  await expect(jump).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Стол №3 · вызов №8' })).toHaveCount(1)
  await jump.click()
  await expect(card).toBeFocused()
  await expect(card).toBeInViewport()
  await expect(monitorButton(page)).toHaveAccessibleDescription('Требуют внимания: 1')
  await snapshot('history')
  await archive.locator('summary').click()
  await expect(card).toBeVisible()
  await archive.locator('summary').click()
  await archive.getByRole('button', { name: 'Обновить историю' }).click()
  await expect(jump).toBeVisible()
  await expect(page.locator('.venue-call-card')).toHaveCount(1)
  await page.evaluate(() => (window as unknown as { testTelegramBack(): void }).testTelegramBack())
  await expect(table.getByRole('link', { name: 'Открыть вызов №7' })).toBeVisible()
  await expect(table.getByRole('link', { name: 'Открыть вызов №8' })).toHaveCount(0)
  expect(attempts).toBe(1)
})

test('staff call history on mobile separates terminal facts, paginates and clears on denial', async ({ page, browserName }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 680 })
  const api = await fixture(page, { ...homeSnapshot, role: 'MANAGER' }, homeHall)
  let historyReads = 0
  const seenCursors: Array<string | null> = []
  const day = '2030-08-10T16:00:00Z'
  const base = { tableNumber: 3, reasonLabel: 'Запрос счёта', createdAt: day }
  await page.route('**/api/venue/1/staff-calls/history*', route => {
    const cursor = new URL(route.request().url()).searchParams.get('before')
    historyReads++
    seenCursors.push(cursor)
    if (historyReads === 1) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } })
    if (historyReads === 4) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    return route.fulfill({ json: cursor ? { items: [
      { ...base, id: 9, status: 'CANCELLED', statusLabel: 'Отменён' }
    ], nextCursor: null } : { items: [
      { ...base, id: 11, status: 'DONE', statusLabel: 'Выполнен', completedAt: '2030-08-11T16:01:15Z', acknowledgedAt: day,
        acknowledgedBy: 'Анна Смирнова', completedBy: 'Анна Смирнова', finishKind: 'OPERATOR' },
      { ...base, id: 10, status: 'DONE', statusLabel: 'Выполнен', completedAt: day, finishKind: 'ORDER_CLOSED' }
    ], nextCursor: `${day}|10` } })
  })
  await workNav(page, 'Разделы').click()
  await page.locator('.venue-owner-more').getByRole('link', { name: 'Вызовы персонала', exact: true }).click()
  expect(historyReads).toBe(0)
  const archive = page.locator('.venue-call-history')
  await archive.getByText('История за 7 дней', { exact: true }).click()
  await expect(archive.getByRole('status')).toContainText('Не удалось загрузить историю')
  await archive.getByRole('button', { name: 'Обновить историю' }).click()
  const manual = archive.locator('article').filter({ hasText: 'вызов №11' })
  await expect(manual).toContainText('Вручную сотрудником')
  await expect(manual).toContainText('Завершён · Анна Смирнова')
  await expect(manual.locator('.venue-call-day')).toHaveText(['10.08.2030', '11.08.2030'])
  await expect(manual.locator('time').last()).toHaveText(await page.evaluate(() =>
    new Date('2030-08-11T16:01:15Z').toLocaleTimeString('ru-RU')))
  const automatic = archive.locator('article').filter({ hasText: 'вызов №10' })
  await expect(automatic).toContainText('Автоматически при закрытии заказа')
  await expect(automatic.locator('.venue-call-step').last().locator('span')).toHaveText('Завершён')
  await archive.getByRole('button', { name: 'Показать ещё' }).click()
  await expect(archive.locator('article')).toHaveCount(3)
  await expect(archive.locator('article').last()).toContainText('Отменён: нет данных')
  await expect(archive.locator('article').last()).toContainText('Способ: неизвестно')
  await expect(archive.getByRole('button', { name: 'Показать ещё' })).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (browserName === 'webkit') await archive.screenshot({ path: testInfo.outputPath('staff-call-history-mobile.png'), scale: 'css' })
  await archive.getByRole('button', { name: 'Обновить историю' }).click()
  await expect(archive.getByRole('status')).toContainText('Доступ к истории вызовов недоступен')
  await expect(archive.locator('article')).toHaveCount(0)
  expect(seenCursors).toEqual([null, null, `${day}|10`, null])
  expect(api.mutations()).toBe(0)
})

test('venue home marks partial and stale data and retains focus while recovering or switching scope', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const staff = { ...homeSnapshot, role: 'STAFF', permissions: ['ORDER_QUEUE_VIEW', 'TABLE_VIEW', 'BOOKING_VIEW'],
    attention: homeSnapshot.attention.filter(event => event.kind !== 'BOOKING_PENDING') }
  const api = await fixture(page, staff, { ...homeHall, rules: { ...homeHall.rules, usePlan: false } })
  const halls = page.getByRole('combobox', { name: 'Зал для обзора' })
  await halls.selectOption('2')
  await page.getByRole('button', { name: 'Все столы', exact: true }).click()
  const table = page.locator('[data-home-table="12"]')
  await expandTableActivity(table)
  const batch = table.getByRole('link', { name: /отправка №22/ })
  await expect(batch).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 340))
  await batch.focus()
  const viewportOffset = () => batch.evaluate(node => node.getBoundingClientRect().top)
  const offset = await viewportOffset()
  const repaint = () => page.evaluate(() => document.querySelector<HTMLButtonElement>('.venue-home-overview button')!.click())
  api.fail(503)
  await repaint()
  await expect(page.getByText('Обзор событий устарел.', { exact: false })).toBeVisible()
  await expect(page.locator('.venue-alerts > .venue-alert-status')).toBeVisible()
  await expect(page.locator('.venue-home-overview select option[value=orders]')).toHaveText('Заказы')
  await expect(tableActivity(table).locator('summary')).toContainText('ранее')
  await expect(batch).toBeFocused()
  expect(Math.abs(await viewportOffset() - offset)).toBeLessThan(1)
  api.fail(0)
  const attention = Array.from({ length: 256 }, (_, i) => ({
    ...event(`batch:${i + 22}`, 'BATCH_ADDED'), batchId: i + 22, tableId: i === 0 ? 12 : 13
  }))
  api.set({ ...staff, attentionComplete: false, attention })
  await repaint()
  await expect(page.getByText('Список событий неполный.', { exact: false })).toBeVisible()
  await expect(halls.locator('option:checked')).toHaveText('Терраса · 256 действий в выборке')
  await expect(tableActivity(table).locator('summary')).toHaveText('1 в выборке')
  await expect(page.locator('.venue-alerts > .venue-alert-status')).toContainText('Мониторинг ограничен')
  await expect(page.locator('.venue-home-overview select option[value=bills]')).toHaveText('Запросы счёта')
  await expect(batch).toBeFocused()
  if (browserName === 'webkit' && process.env.VENUE_HOME_SCREENSHOTS) {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `${process.env.VENUE_HOME_SCREENSHOTS}/04-partial.png`, scale: 'css' })
  }
  api.set(staff)
  await repaint()
  await expect(page.getByText('Список событий неполный.', { exact: false })).toHaveCount(0)
  await expect(table.locator('[data-home-event]')).toHaveCount(4)
  await expect(page.getByRole('link', { name: 'Сведения о подписке' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Переписки', exact: true })).toHaveCount(0)
  api.setHall({ ...homeHall, timezone: 'Invalid/Zone', tables: [null as unknown as HallTable] })
  await repaint()
  await expect(page.getByText('Данные столов устарели.', { exact: false })).toBeVisible()
  await expect(table).toBeVisible()
  api.setHall({ ...homeHall, tables: homeHall.tables.map(item => item.id === 12 ? { ...item, state: 'OCCUPIED' } : item) })
  await table.focus()
  await repaint()
  await expect(table).toContainText('Занят')
  await expect(table).toBeFocused()
  await expect(page.getByText('Данные столов устарели.', { exact: false })).toHaveCount(0)
  api.set({ ...staff, venueId: 2, attention: [] })
  api.setHall({ ...homeHall, venueId: 2, tables: [homeTable(40, 1, 9)], bookings: [] })
  await page.getByRole('combobox', { name: 'Выбрать заведение' }).selectOption('2')
  await expect(page.locator('[data-home-table="40"]')).toBeVisible()
  await expect(table).toHaveCount(0)
  await expect(page.locator('.venue-home-unassigned')).toBeHidden()
  expect(api.mutations()).toBe(0)
})

test('venue home shows table loading only during an actual request and recovers from the first dashboard failure', async ({ page }) => {
  const hallRequests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path === '/api/venue/1/hall') hallRequests.push(path)
  })
  const api = await fixture(page, homeSnapshot, homeHall, 503)
  const tables = page.locator('.venue-home-tables')
  await expect(tables.getByRole('status')).toHaveText('Данные залов и столов недоступны. Обновите события.')
  expect(hallRequests).toHaveLength(0)
  let releaseHall!: () => void
  const pendingHall = new Promise<void>(resolve => { releaseHall = resolve })
  await page.route('**/api/venue/1/hall', async route => {
    await pendingHall
    await route.fulfill({ json: homeHall })
  })
  api.fail(0)
  try {
    await todayRefresh(page).click()
    await expect.poll(() => hallRequests.length).toBe(1)
    await expect(tables.getByRole('status')).toHaveText('Загружаем состояние залов и столов…')
  } finally {
    releaseHall()
  }
  await expect(tables.getByRole('link', { name: 'Стол №3', exact: true })).toBeVisible()
  await expect(tables.getByText('Загружаем состояние залов и столов…')).toHaveCount(0)
  expect(api.mutations()).toBe(0)
})

for (const startsWithBooking of [false, true]) test(
  startsWithBooking ? 'shift workspace takes a guest booking to history, order, settlement and release'
    : 'shift workspace seats from home, preserves the order draft and returns from the exact order', async ({ page, browserName }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const hall = structuredClone(homeHall)
  hall.rules.limitDuration = true
  hall.tables[1].capacity = null
  const booked = hall.bookings.find(booking => booking.id === 54)!
  if (startsWithBooking) {
    booked.scheduledAt = '2030-08-10T16:00:00Z'
    booked.agreedEndAt = '2030-08-10T18:00:00Z'
    booked.partySize = 3
    booked.guestName = 'Анна'
  }
  const ids = ['batch:22', 'call:8', 'batch:21', 'booking:54', 'call:7']
  // Both halls have a table №3. The pending batches and calls belong to the seated party.
  const occupied = hall.tables[0]
  const workspace: DashboardSnapshot = {
    ...homeSnapshot, activeOrders: 1,
    permissions: [...homeSnapshot.permissions, 'SEATING_OPERATE', 'BOOKING_MANUAL_CREATE', 'BOOKING_ARRIVAL_UPDATE', 'VENUE_SETTINGS', 'SHIFT_EXTENSION_SETTINGS',
      'FEEDBACK_VIEW', 'STAFF_MODULE_SETTINGS_MANAGE'],
    attention: ids.map((id, index) => ({
      ...homeSnapshot.attention.find(event => event.id === id)!,
      ...(id === 'booking:54' ? { scheduledAt: booked.scheduledAt } : { tableId: occupied.id, tableNumber: occupied.number }),
      createdAt: `2030-08-10T15:${String(40 - index).padStart(2, '0')}:00Z`
    }))
  }
  const api = await fixture(page, workspace, hall)
  const snapshot = async (name: string) => {
    if (browserName === 'webkit') await page.screenshot({
      path: process.env.WORKSPACE_SCREENSHOTS ? `${process.env.WORKSPACE_SCREENSHOTS}/${name}.png` : info.outputPath(`${name}.png`),
      scale: 'css', fullPage: name === '04-Дозаказ' || name === '05-Ещё' || name === '06-Настройки'
    })
  }
  const commands: SeatingCommand[] = []
  if (startsWithBooking) {
    await page.route('**/api/venue/bookings?*', route => {
      const query = new URL(route.request().url()).searchParams
      const section = query.get('section')
      const status = booked.status.toLowerCase()
      const exact = query.get('bookingId') === '54'
      const matches = section === 'requests' && status === 'pending' || section === 'expected' && status === 'confirmed'
        || section === 'history' && status === 'seated' && query.get('outcome') === 'SEATED'
      return route.fulfill({ json: {
        items: exact || matches ? [{
          bookingId: 54, displayNumber: 4, status, scheduledAt: booked.scheduledAt, tableId: booked.tableId,
          tableNumber: booked.tableId ? 3 : null, guestDisplayName: booked.guestName, partySize: booked.partySize,
          scheduledLocalDate: '2030-08-10', scheduledLocalTime: '19:00'
        }] : [], page: section ? { pendingCount: Number(status === 'pending'),
          asOf: '2030-08-10T16:00:00Z', venueToday: '2030-08-10' } : undefined
      } })
    })
    await page.route('**/api/venue/1/support/booking-threads?*', route => route.fulfill({ json: {
      items: [{ bookingId: 54, status: 'NO_THREAD' }]
    } }))
    await page.route('**/api/venue/bookings/54/confirm?*', route => {
      expect(route.request().method()).toBe('POST')
      expect(booked.status).toBe('PENDING')
      booked.status = 'CONFIRMED'
      booked.revision++
      api.set({ ...workspace, bookingsPending: 0, attention: workspace.attention.filter(event => event.id !== 'booking:54') })
      return route.fulfill({ json: { bookingId: 54, status: 'confirmed' } })
    })
    await page.route('**/api/venue/1/hall/booking-availability/54', route => route.fulfill({ json: {
      venueId: 1, timezone: 'Europe/Moscow', bookingRevision: booked.revision,
      halls: hall.halls, tables: [{ ...hall.tables[1], state: 'AVAILABLE' }]
    } }))
  }
  const submissions: unknown[] = []
  let unavailable = false
  await page.route('**/api/venue/1/hall/commands', async route => {
    const cmd = route.request().postDataJSON() as SeatingCommand
    commands.push(cmd)
    if (cmd.action === 'RELEASE') {
      expect(cmd).toMatchObject({ id: 18, revision: 0 })
      hall.tables[1].seating = null
      hall.tables[1].state = 'FREE'
      hall.visits = []
      await route.fulfill({ json: { id: 18, revision: 1 } })
      return
    }
    if (startsWithBooking && cmd.action === 'ASSIGN_BOOKING_TABLE') {
      expect(cmd).toMatchObject({ id: 54, tableId: 12, revision: booked.revision })
      booked.tableId = 12
      booked.revision++
      await route.fulfill({ json: { id: 54, revision: booked.revision } })
      return
    }
    const bookingId = startsWithBooking ? 54 : null
    if (startsWithBooking) {
      expect(cmd).toMatchObject({ action: 'SEAT', tableId: 12, bookingId, revision: booked.revision })
      expect(cmd).not.toHaveProperty('partySize')
      booked.status = 'SEATED'
      hall.bookings = hall.bookings.filter(booking => booking.id !== bookingId)
    } else expect(cmd).toMatchObject({ action: 'SEAT', tableId: 12, partySize: 3 })
    hall.tables[1].seating = { id: 18, tableId: 12, visitId: 42, tableSessionId: 50, bookingId,
      partySize: 3, startedAt: '2030-08-10T16:00:00Z', agreedEndAt: null, revision: 0 }
    hall.tables[1].state = 'OCCUPIED'
    hall.visits = [{ id: 42, bookingId, bookingNumber: startsWithBooking ? 4 : null, guestName: startsWithBooking ? 'Анна' : null, partySize: 3,
      arrivedAt: '2030-08-10T16:00:00Z', reservedTableId: null, seating: hall.tables[1].seating,
      activeOrderId: null, activeCallIds: [] }]
    await route.fulfill({ json: { id: 18, revision: 0 } })
  })
  await page.route('**/api/venue/menu?*', route => route.fulfill({ json: { categories: [
    { id: 1, name: 'Напитки', items: [{ id: 21, name: 'Чай', description: 'Ассам', currency: 'RUB', priceMinor: 45000,
      isAvailable: true, options: [{ id: 8, name: 'Большой чайник', priceDeltaMinor: 1000, isAvailable: true }] }] },
    { id: 2, name: 'Десерты', items: [{ id: 22, name: 'Чизкейк', currency: 'RUB', priceMinor: 38000, isAvailable: false, options: [] }] }
  ] } }))
  await page.route('**/api/venue/visits/42/tabs?venueId=1', route => route.fulfill({ json: { tabs: [] } }))
  let closed = false
  const settledSale: AccountingSale = {
    ...accountingWire.created.sales[0], id: 'order:71', orderId: 71, displayNumber: 45, source: 'STAFF',
    tableId: 12, tableLabel: 'Стол 3', createdAt: '2030-08-10T16:00:00Z', payments: [], originalPayableMinor: 91000,
    lines: [{ ...accountingWire.created.sales[0].lines[0], source: 'STAFF', tabId: null, unitPriceMinor: 46000 },
      { ...accountingWire.created.sales[0].lines[0], id: 'addon:72', source: 'STAFF', tabId: null, unitPriceMinor: 45000 }]
  }
  const payments: AccountingCommand[] = []
  const shift = (): AccountingReport => {
    const sales = submissions.length ? [{
      ...settledSale, orderClosed: closed, version: closed ? settledSale.version : 0,
      originalPayableMinor: submissions.length > 1 ? 91000 : 46000,
      lines: settledSale.lines.slice(0, submissions.length)
    }] : []
    const accrued = sales.reduce((sum, sale) => sum + salePayable(sale), 0)
    const paid = salePaid(settledSale)
    return {
      ...accountingWire.digitalClosed, shiftId: 11, status: 'OPEN', sales,
      totals: { ...accountingWire.empty.totals, salesCount: sales.length, ordersCount: sales.length,
        grossMinor: accrued, accruedMinor: accrued, paidMinor: paid, unpaidMinor: accrued - paid,
        cashMinor: settledSale.payments.filter(p => p.method === 'CASH').reduce((sum, p) => sum + p.amountMinor, 0),
        cardMinor: settledSale.payments.filter(p => p.method === 'CARD').reduce((sum, p) => sum + p.amountMinor, 0) },
      unpaidSaleIds: accrued > paid ? ['order:71'] : []
    }
  }
  await page.route('**/api/venue/1/accounting/11', route => route.fulfill({ json: shift() }))
  await page.route('**/api/venue/1/accounting/commands', async route => {
    const command = route.request().postDataJSON() as AccountingCommand
    expect(command).toMatchObject({ saleId: 'order:71', shiftId: 11, expectedVersion: settledSale.version })
    expect(payments.some(payment => payment.requestId === command.requestId)).toBe(false)
    payments.push(command)
    const amounts = command.paymentComponents ?? [{ method: command.paymentMethod!, amountMinor: command.amountMinor! }]
    settledSale.payments.push(...amounts.map(payment => ({
      ...payment, id: command.requestId + ':' + payment.method, recordedAt: '2030-08-10T16:10:00Z', voidReason: null
    })))
    settledSale.version++
    await route.fulfill({ json: shift() })
  })
  await page.route('**/api/venue/visits/42/order-submissions?venueId=1', async route => {
    if (unavailable) {
      await route.fulfill({ status: 400, json: { error: { message: 'Some items are unavailable' } } })
      return
    }
    submissions.push(route.request().postDataJSON())
    hall.visits![0].activeOrderId = 71
    await route.fulfill({ json: { orderId: 71, batchId: 70 + submissions.length } })
  })
  await page.route('**/api/venue/orders/71?*', route => route.fulfill({ json: { order: {
    supportsBatchActions: true, orderId: 71, venueId: 1, tableId: 12, tableNumber: '3', tableLabel: '3', displayNumber: 45,
    accountingShiftId: 11, status: closed ? 'closed' : 'delivered',
    createdAt: '2030-08-10T16:00:00Z', updatedAt: '2030-08-10T16:00:00Z',
    batches: submissions.map((_, index) => ({ batchId: 71 + index, source: 'STAFF', status: 'delivered',
      createdAt: `2030-08-10T16:0${index}:00Z`, items: [], promotionDiscounts: [] })),
    bill: { currency: 'RUB', grossTotalMinor: submissions.length > 1 ? 91000 : 46000, manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
      loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: submissions.length > 1 ? 91000 : 46000, promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
  } } }))
  await page.route('**/api/venue/orders/71/close?*', async route => {
    closed = true
    hall.visits![0].activeOrderId = null
    hall.visits![0].latestClosedOrderId = 71
    await route.fulfill({ json: { orderId: 71, status: 'closed' } })
  })
  const queue = page.locator('.venue-home-queue')
  await expect(queue.locator('[data-work-event]')).toHaveCount(4)
  expect(await queue.locator('[data-work-event]').evaluateAll(rows => rows.map(row => row.getAttribute('data-work-event')))).toEqual(ids.slice().reverse().slice(0, 4))
  await queue.getByRole('combobox', { name: 'Тип события' }).selectOption('orders')
  await expect(queue.locator('[data-work-event]')).toHaveCount(2)
  await queue.getByRole('combobox', { name: 'Тип события' }).selectOption('all')
  await expect(page.locator('.venue-home-upcoming')).toContainText('Бронь №3')
  await expect(page.locator('[data-home-table="11"] [data-home-event]')).toHaveCount(4)
  await snapshot('01-Главная')
  await page.getByRole('combobox', { name: 'Зал для обзора' }).selectOption('2')
  await tableFilter(page, 'Свободные').click()
  await expect(page.locator('[data-home-table="12"]')).toBeVisible()
  await expect(page.locator('[data-home-table="12"]')).toHaveAttribute('data-table-state', 'FREE')
  const table = page.locator('[data-work-table="12"]')
  if (startsWithBooking) {
    const booking = page.locator('.venue-booking-queue-row[data-booking-id="54"]')
    await queue.locator('[data-work-event="booking:54"]').click()
    await expect(booking).toHaveAttribute('data-highlighted', 'true')
    await booking.getByRole('button', { name: 'Подтвердить бронь' }).click()
    await expect(page.getByRole('button', { name: 'Ждём гостей' })).toHaveAttribute('aria-pressed', 'true')
    await booking.getByRole('link', { name: 'Назначить стол' }).click()
    await page.getByLabel('Стол для гостей').selectOption('12')
    await page.getByRole('button', { name: 'Сохранить назначение' }).click()
    await expect(booking).toContainText('Стол №3')
    await page.getByRole('button', { name: 'Telegram Back', exact: true }).click()
    await expect(page.locator('.venue-home-upcoming')).toContainText('Анна · 3 гостя')
    await expect(page.locator('[data-home-table="12"]')).toHaveAttribute('data-table-state', 'FREE')
    await page.locator('.venue-home-upcoming').getByRole('link', { name: /Бронь №4/ }).click()
    await booking.getByRole('button', { name: 'Гости пришли' }).click()
    await expect(page.getByLabel('Стол для гостей')).toHaveValue('12')
    await page.getByRole('button', { name: 'Подтвердить посадку' }).click()
    await expect(page).toHaveURL(/visitBookingId=54/)
    await expect(page.locator('[data-hall-visit-id="42"]')).toBeFocused()
    await page.getByRole('button', { name: 'Telegram Back', exact: true }).click()
    await expect(booking).toHaveAttribute('data-highlighted', 'true')
    await expect(booking.getByRole('link', { name: 'Найти посещение в зале' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'История', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Telegram Back', exact: true }).click()
    await expect(tableFilter(page, 'Свободные')).toHaveAttribute('aria-pressed', 'true')
    await workNav(page, 'Разделы').click()
    await page.locator('.venue-owner-more').getByRole('link', { name: 'Брони', exact: true }).click()
    await page.getByRole('button', { name: 'История', exact: true }).click()
    await page.getByLabel('Исход брони').selectOption('SEATED')
    await expect(booking).toContainText('гость пришёл')
    await workNav(page, 'Сегодня').click()
  } else {
    await page.getByRole('link', { name: 'Посадить гостей', exact: true }).click()
    const tableSelect = page.getByLabel('Стол для гостей')
    await tableSelect.selectOption('12')
    await page.getByLabel('Количество гостей').fill('3')
    await expect(page.locator('.hall-editor')).toContainText('Вместимость не настроена')
    await snapshot('02-Посадка')
    await expect(page.getByRole('button', { name: 'Посадить за стол 3' })).toBeInViewport()
    await page.getByRole('button', { name: 'Посадить за стол 3' }).click()
    await expect(table).toContainText('3 гостя · с ')
    await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  }
  await page.getByRole('combobox', { name: 'Зал для обзора' }).selectOption('2')
  await expect(tableFilter(page, 'Свободные')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('[data-home-table="12"]')).toHaveCount(0)
  await tableFilter(page, 'Все столы').click()
  await page.locator('[data-home-table="12"]').getByRole('link', { name: 'Стол №3', exact: true }).click()
  await table.getByRole('link', { name: 'Принять заказ' }).click()
  await page.getByLabel('Найти в меню').fill('Ассам')
  await page.getByText('Вариант и пожелание', { exact: true }).click()
  await page.getByLabel('Вариант: Чай', { exact: true }).selectOption('8')
  await page.getByLabel('Пожелание: Чай', { exact: true }).fill('Без сахара')
  await page.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  await page.getByLabel('Найти в меню').fill('Чизкейк')
  await expect(page.getByText('Стоп-лист', { exact: true })).toBeVisible()
  await page.getByLabel('Найти в меню').fill('Ассам')
  await expect(page.getByLabel('Вариант: Чай', { exact: true })).toHaveValue('8')
  const note = page.getByLabel('Пожелание: Чай', { exact: true })
  await expect(note).toHaveValue('Без сахара')
  await note.fill('С мятой')
  await expect(page.getByRole('button', { name: 'Добавить: Чай', exact: true })).toBeVisible()
  await note.fill('Без сахара')
  await expect(page.getByRole('button', { name: 'Увеличить количество: Чай · Большой чайник · Без сахара', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Добавить в заказ · 460 ₽', exact: true }).click()
  await expect(table.getByRole('heading', { name: 'Заказ №45' })).toBeVisible()
  await snapshot('03-Стол')
  await table.getByRole('link', { name: 'Добавить позиции' }).click()
  await page.getByRole('button', { name: 'Десерты', exact: true }).click()
  await expect(page.getByText('Стоп-лист', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Добавить: Чизкейк', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'К разделам меню', exact: true }).click()
  await page.getByRole('button', { name: 'Напитки', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  await page.getByRole('link', { name: 'К столу', exact: true }).click()
  await table.getByRole('link', { name: 'Добавить позиции' }).click()
  await expect(page.locator('.venue-staff-basket')).toContainText('Чай × 1')
  const send = page.getByRole('button', { name: 'Добавить в заказ · 450 ₽', exact: true })
  await send.scrollIntoViewIfNeeded()
  await expect(send).toBeInViewport()
  await snapshot('04-Дозаказ')
  await send.click()
  await table.getByText('Обработанные позиции', { exact: true }).click()
  await expect(table.getByRole('link', { name: /^Дозаказ/ })).toBeVisible()
  expect(submissions).toHaveLength(2)
  // This fixture deliberately retains the legacy unassigned order response for fallback checkout.
  expect(submissions[0]).toMatchObject({ openTableBillForSession: 50, items: [{ itemId: 21, qty: 1, selectedOptionId: 8, preferenceNote: 'Без сахара' }] })
  expect(submissions[1]).toMatchObject({ items: [{ itemId: 21, qty: 1 }] })
  const composer = table.getByRole('link', { name: 'Добавить позиции' })
  const originalVisit = structuredClone(hall.visits![0])
  const originalSeating = structuredClone(hall.tables[1].seating)
  hall.tables[1].seating!.visitId = 43
  hall.visits![0].id = 43
  await composer.click()
  await expect(page.getByText('Рабочий заказ недоступен для этого посещения.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Добавить в заказ/ })).toHaveCount(0)
  expect(submissions).toHaveLength(2)
  hall.visits![0] = originalVisit
  hall.tables[1].seating = originalSeating
  await page.getByRole('link', { name: 'К столу', exact: true }).click()
  await table.getByRole('link', { name: 'Добавить позиции' }).click()
  await page.getByRole('button', { name: 'Напитки', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  unavailable = true
  await page.getByRole('button', { name: /^Добавить в заказ/ }).click()
  await expect(page.getByRole('button', { name: 'Обновить меню' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Добавить в заказ/ })).toBeDisabled()
  await expect(page.locator('.venue-staff-basket')).toContainText('Чай × 1')
  await page.getByRole('link', { name: 'К столу', exact: true }).click()
  expect(submissions).toHaveLength(2)
  await table.getByText('Обработанные позиции', { exact: true }).click()
  await expect(table.locator('.venue-work-order-summary').getByRole('link', { name: /^(Первая отправка|Дозаказ)/ })).toHaveCount(2)
  await table.getByRole('link', { name: 'К расчёту' }).click()
  const close = page.getByRole('button', { name: 'Завершить весь заказ', exact: true })
  await expect(close).toBeFocused()
  await expect(page.getByRole('link', { name: 'Открыть расчёт в смене' })).toHaveCount(0)
  page.once('dialog', dialog => void dialog.accept())
  await close.click()
  await expect(page.getByRole('link', { name: 'Открыть расчёт в смене' })).toHaveAttribute('href', /shift=11&sale=order%3A71/)
  const settlement = await page.getByRole('link', { name: 'Открыть расчёт в смене' }).getAttribute('href')
  const settlementContext = new URLSearchParams(settlement?.split('?')[1])
  expect(settlementContext.get('av')).toBe('1')
  expect(settlementContext.get('hallVisitId')).toBe('42')
  expect(settlementContext.has('accountingVenue')).toBe(false)
  expect(settlementContext.has('accountingShift')).toBe(false)
  await page.getByRole('link', { name: 'Открыть расчёт в смене' }).click()
  const settlementCard = page.locator('.accounting-settlement')
  await expect(settlementCard).toContainText('Стол 3')
  await expect(settlementCard.getByRole('heading', { name: 'Заказ №45' })).toBeVisible()
  await page.getByRole('radio', { name: 'Смешанная' }).check()
  await page.getByLabel('Наличные, ₽').fill('200')
  await page.getByLabel('Карта, ₽').fill('300')
  await page.getByLabel('Частичная оплата', { exact: true }).check()
  await page.getByLabel('Подтверждаю частичную оплату:', { exact: false }).check()
  const pay = page.getByRole('button', { name: 'Записать оплату', exact: true })
  await pay.click()
  await expect(page.locator('.accounting-success')).toContainText('410,00')
  expect(payments[0]).toMatchObject({ action: 'PAY_SPLIT', acknowledgePartial: true, paymentComponents: [
    { method: 'CASH', amountMinor: 20000 }, { method: 'CARD', amountMinor: 30000 }
  ] })
  await page.getByRole('radio', { name: 'Картой', exact: true }).check()
  await pay.click()
  await expect(settlementCard).toContainText('Оплачено полностью')
  expect(payments[1]).toMatchObject({ action: 'PAY', paymentMethod: 'CARD', amountMinor: 41000 })
  expect(shift().totals).toMatchObject({ salesCount: 1, paidMinor: 91000, unpaidMinor: 0 })
  await snapshot('07-Расчёт')
  await page.getByRole('button', { name: 'Telegram Back', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Заказ №45' })).toBeVisible()
  await page.getByRole('button', { name: 'К столу', exact: true }).click()
  await expect(table).toContainText('Занят')
  await expect(table.getByRole('link', { name: 'К расчёту' })).toBeVisible()
  await expect(page.getByText('Ещё по этому столу', { exact: true }).locator('..')).not.toHaveAttribute('open', '')
  page.once('dialog', dialog => void dialog.accept())
  await page.getByRole('button', { name: 'Гости ушли', exact: true }).click()
  await expect(table).toContainText('Обслуживание завершено')
  await expect(table).toContainText('Свободен сейчас')
  expect(payments).toHaveLength(2)
  await page.getByRole('link', { name: 'К событиям', exact: true }).click()
  await page.getByRole('combobox', { name: 'Зал для обзора' }).selectOption('2')
  await tableFilter(page, 'Свободные').click()
  await expect(page.locator('[data-home-table="12"]')).toContainText('Свободен сейчас')
  await workNav(page, 'Разделы').click()
  await expect(page.getByRole('link', { name: 'Мои заведения', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Учёт смены', exact: true })).toBeVisible()
  await snapshot('05-Ещё')
  await page.getByRole('link', { name: 'Настройки заведения', exact: true }).click()
  await expect(page.locator('.venue-settings-catalog a > span')).toHaveText([
    'Сотрудники и график', 'Карточка заведения', 'Часы работы', 'Залы и столы', 'Столы и QR', 'Правила посадки',
    'Настройки бронирования', 'Продление времени', 'Меню', 'Акции', 'Лояльность', 'Настроить доставку'
  ])
  await snapshot('06-Настройки')
  expect(commands.map(command => command.action)).toEqual(startsWithBooking ? ['ASSIGN_BOOKING_TABLE', 'SEAT', 'RELEASE'] : ['SEAT', 'RELEASE'])
  expect(api.mutations()).toBe(0)
})


for (const role of ['OWNER', 'MANAGER', 'STAFF'] as const) {
  test(`shift workspace retains authorized sections for ${role}`, async ({ page }) => {
    const manages = role !== 'STAFF'
    await fixture(page, { ...empty(1, role), permissions: [
      'ORDER_QUEUE_VIEW', 'BOOKING_VIEW', 'TABLE_VIEW', 'MENU_VIEW', 'SEATING_OPERATE',
      'SHIFT_EXTENSION_VIEW', 'STAFF_SCHEDULE_VIEW_OWN', 'STAFF_PROFILE_EDIT_OWN',
      ...(manages ? ['SUPPORT_MANAGE', 'FEEDBACK_VIEW', 'BOOKING_MANAGE', 'VENUE_SETTINGS',
        'STAFF_CHAT_LINK', 'SHIFT_EXTENSION_SETTINGS', 'STAFF_MODULE_SETTINGS_MANAGE'] : [])
    ] }, homeHall)
    const nav = page.getByRole('navigation', { name: 'Основная навигация' })
    const viewport = page.viewportSize()!
    const wide = viewport.width >= 1100
    const owner = role === 'OWNER'
    const more = page.locator('.venue-owner-more')
    const entry = (name: string) => more.getByRole('link', { name, exact: true })
    const checkSections = async (desktop: boolean) => {
      const sections = [
        ...(owner ? ['Обзор'] : []), 'Сегодня', 'Зал', 'Заказы', ...(desktop || !owner ? ['Брони'] : []),
        ...(desktop ? ['Вызовы', ...(manages ? ['Переписки'] : []), 'Учёт смены', 'Меню и цены',
          ...(manages ? ['Команда', 'Настройки'] : ['Мои смены'])] : []), 'Разделы'
      ]
      await expect(nav.getByRole('button')).toHaveCount(sections.length)
      for (const name of sections) await expect(workNav(page, name)).toBeVisible()
      await workNav(page, 'Разделы').click()
      await expect(more).toBeVisible()
      for (const name of ['Запросы продления', 'Столы и QR']) await expect(entry(name)).toBeVisible()
      for (const name of ['Учёт смены', 'Меню и цены', 'Вызовы персонала', manages ? 'Команда' : 'Мои смены']) {
        if (desktop) await expect(entry(name)).toHaveCount(0)
        else await expect(entry(name)).toBeVisible()
      }
      if (owner && !desktop) await expect(entry('Брони')).toBeVisible()
      else await expect(entry('Брони')).toHaveCount(0)
      for (const name of ['Статистика', 'Отзывы', 'Поддержка', 'Чат персонала']) {
        await expect(entry(name)).toHaveCount(manages ? 1 : 0)
      }
      for (const name of ['Сообщения', 'Настройки заведения']) {
        await expect(entry(name)).toHaveCount(manages && !desktop ? 1 : 0)
      }
      await expect(entry('Подписка')).toHaveCount(owner ? 1 : 0)
    }
    if (wide) {
      await page.setViewportSize({ width: 390, height: 844 })
      await checkSections(false)
      await page.setViewportSize(viewport)
    }
    await checkSections(wide)
    if (manages) {
      await (wide ? workNav(page, 'Команда') : entry('Команда')).click()
      const tabs = page.getByRole('navigation', { name: 'Команда и смены' })
      for (const [label, path] of [['Люди', '#/staff'], ['График', '#/shifts'], ['Доступ', '#/settings/team']]) {
        const tab = tabs.getByRole('link', { name: label, exact: true })
        await expect(tab).toBeVisible()
        await expect(tab).toHaveAttribute('href', path)
      }
      if (!wide) await workNav(page, 'Разделы').click()
      await (wide ? workNav(page, 'Настройки') : entry('Настройки заведения')).click()
      await expect(page.locator('.venue-settings-catalog a > span')).toHaveText([
        'Сотрудники и график', 'Карточка заведения', 'Часы работы', 'Залы и столы', 'Столы и QR', 'Правила посадки',
        'Настройки бронирования', 'Продление времени', 'Меню', 'Акции', 'Лояльность', 'Настроить доставку'
      ])
    } else {
      await more.getByText('Мои заведения', { exact: true }).click()
      await more.getByRole('button', { name: 'Заведение 2', exact: true }).click()
      await expect(page.getByRole('combobox', { name: 'Выбрать заведение' })).toHaveValue('2')
      await expect(more.getByRole('link', { name: 'Настройки заведения', exact: true })).toHaveCount(0)
    }
  })
}
