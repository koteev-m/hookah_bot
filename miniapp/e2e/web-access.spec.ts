import { test, expect, type Page } from '@playwright/test'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }
import { statsResponse } from './fixtures/venue-stats'
import { workTarget } from '../src/screens/venueStart'

const deviceId = '057219bd-07ed-4537-85f8-58f242c72911'
const userId = 9007199254740990
// A linked account keeps its high internal id. Telegram subjects are below 2^52.
const telegramUserId = 4503599627370495
const url = 'web.html#/venue'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const now = () => Math.floor(Date.now() / 1000)

// Synthetic responses exercise browser races. The real TLS/DB run is recorded separately.
async function staff(page: Page, options: { recent?: boolean; drop?: boolean; staff?: boolean; displayName?: string
  owner?: boolean; calendar?: boolean; trusted?: boolean; second?: boolean; entry?: string } = {}) {
  const identity = { userId, deviceId, displayName: options.displayName, trusted: !!options.trusted, expiresAt: now() + 3600, token: 'personal-only-fixture',
    tokenExpiresAt: now() + 600, confirmedUntil: options.recent === false ? 0 : now() + 300 }
  const venue = { venueId: 1, venueName: 'Север — учебный зал', role: options.staff ? 'STAFF' : options.owner ? 'OWNER' : 'MANAGER',
    ...(options.calendar ? { duty: { mode: 'FREE', canWork: true, canRead: true, active: false, alerts: true,
      start: 'FREE', version: '1', zone: 'Europe/Moscow' } } : {}),
    permissions: options.staff ? ['STAFF_SCHEDULE_VIEW_OWN'] : dashboard.permissions, teamScheduleModuleEnabled: false }
  const venues = options.second ? [venue, { ...venue, venueId: 2, venueName: 'Порт' }] : [venue]
  const seen: string[] = []
  const proofs: string[] = []
  const issues: string[] = []
  let revoked = false
  let deny = 0
  let confirmations = 0
  let working = false
  let lose = options.drop
  const session = { userId, sessionId: 'd15e2655-aac2-46ab-8961-d0b6772423e2', token: 'work-only-fixture',
    expiresAtEpochSeconds: now() + 600, absoluteExpiresAtEpochSeconds: now() + 86000, monitorOnly: false }
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Telegram', { get() { throw Error('Unexpected Telegram access') } })
  })
  page.on('pageerror', e => issues.push(e.name))
  // Vite also serves source modules under /miniapp/src/shared/api/.
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const headers = req.headers()
    const json = (data: object) => route.fulfill({ json: data })
    const reject = (status: number) => route.fulfill({ status, json: { error: { code: status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED' } } })
    if (path === '/api/auth/web/identity/options') {
      if (headers['x-ht-web'] !== '1' || headers.authorization || Object.keys(req.postDataJSON()).length) issues.push(path)
      return json({ methods: [] })
    }
    if (path === '/api/auth/web/passkey/start') {
      const { confirm } = req.postDataJSON()
      if (headers['x-ht-web'] !== '1' || headers.authorization || typeof confirm !== 'boolean' ||
        headers['x-ht-device'] !== (confirm ? deviceId : undefined)) issues.push('key preparation')
      return json({ challenge: 'fixture', publicKey: { challenge: 'AQID', userVerification: 'required' } })
    }
    if (path === '/api/auth/web/passkey/finish') {
      if (headers['x-ht-device'] !== deviceId || req.postDataJSON().confirm !== true) issues.push('key confirmation')
      identity.confirmedUntil = now() + 300
      return json(identity)
    }
    if (headers['x-ht-web'] !== '1' || (path !== '/api/auth/web/session' && headers['x-ht-device'] !== deviceId)) issues.push(path)
    seen.push(path)
    if (path === '/api/auth/web/session') {
      if (!headers['x-ht-device']) working = false
      return revoked ? reject(401) : json(identity)
    }
    if (path === '/api/auth/web/identity/profile') {
      if (headers.authorization || Object.keys(req.postDataJSON()).length) issues.push(path)
      return json({ userId, guestOnly: false, connected: [], telegram: false, canBind: false, bookings: [], orders: [] })
    }
    if (path === '/api/auth/web/devices') return json({ devices: [], login: 'test.user', passkeyIds: [] })
    if (path === '/api/auth/web/password') {
      const { confirm, totp } = req.postDataJSON()
      if (!confirm || totp !== '010222') issues.push('invalid confirmation')
      confirmations++
      identity.confirmedUntil = now() + 300
      return json(identity)
    }
    if (path === '/api/auth/web/work') {
      const proof = req.postDataJSON().initialProof
      proofs.push(proof)
      if (identity.confirmedUntil <= now()) issues.push('silent work')
      if (lose) { lose = false; return route.abort() }
      working = true
      return json({ ...session, refreshToken: proof })
    }
    if (path === '/api/auth/staff/logout') {
      if (req.postDataJSON().refreshToken !== proofs[0]) issues.push('wrong logout proof')
      working = false
      identity.confirmedUntil = 0
      return json({ ok: true })
    }
    if (path === '/api/auth/web/logout') return json({ ok: true })
    if (headers.authorization !== 'Bearer ' + (working ? session.token : identity.token)) issues.push('scope ' + path)
    if (path === '/api/venue/me') return json({ userId, venues })
    const venueId = Number(path.split('/')[3])
    if (path === `/api/venue/${venueId}/stats`) {
      if (deny) return reject(deny)
      return json({ venueId, period: new URL(req.url()).searchParams.get('period'), currency: 'RUB',
        ...(options.calendar ? { periodStart: { today: '2026-12-28T21:00:00Z', '7d': '2026-12-21T21:00:00Z',
          '30d': '2026-11-28T21:00:00Z' }[new URL(req.url()).searchParams.get('period') as 'today' | '7d' | '30d'] } : {}),
        revenueMinor: 210000, ordersCount: 3, averageCheckMinor: 70000, discountMinor: 2000 })
    }
    if (!working) issues.push('personal grant ' + path)
    if (path === `/api/venue/${venueId}/dashboard`) return json({ ...dashboard, role: venue.role, venueId, userId, duty: venue.duty })
    if (path === `/api/venue/${venueId}/stats/v1`) return json({ ...statsResponse(new URL(req.url())), venueId })
    if (path === '/api/venue/menu' || path === '/api/venue/menu/bootstrap') {
      return json({ categories: [], venueId: Number(new URL(req.url()).searchParams.get('venueId')) })
    }
    return json({ items: [], count: 0 })
  })
  await page.goto(options.entry ?? url)
  if (!options.entry) await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  return { seen, proofs, issues, setTemporary: () => { identity.trusted = false }, confirmations: () => confirmations, deny: (code: number) => { deny = code }, revoke: () => { revoked = true } }
}

test('browser personal access never opens work on discovery or reload and respects disabled schedules', async ({ page }) => {
  const api = await staff(page, { staff: true })
  await expect(page.locator('.access-actor')).toHaveText('Мой аккаунт')
  await expect(page.locator('body')).not.toContainText(String(userId))
  await expect(page.getByText(/График отключён/)).toBeVisible()
  await expect(page.getByText('Статистика')).toHaveCount(0)
  await page.reload()
  await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  expect(api.proofs).toHaveLength(0)
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.locator('.work-account summary')).toHaveText('Мой аккаунт · Работа на сайте')
  await expect(page.locator('body')).not.toContainText(String(userId))
  expect(api.proofs).toHaveLength(1)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Личный кабинет' })).toBeVisible()
  await expect(page.getByText(/График отключён/)).toBeVisible()
  expect(api.proofs).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('browser More ends work without offering Telegram enrollment or logging out the device', async ({ page }) => {
  const api = await staff(page)
  await button(page, 'Открыть рабочий кабинет').click()
  await button(page, 'Разделы').click()
  const group = page.getByRole('group', { name: 'Аккаунт и доступ' })
  await expect(group).toBeVisible()
  await expect(button(page, 'Настроить вход на сайте')).toHaveCount(0)
  await expect(group.getByRole('button', { name: 'Показывать только события' })).toHaveAccessibleDescription(/Личный кабинет останется доступен.*снова подтвердите вход.*Кассовая смена/)
  await expect(group.getByRole('button', { name: 'Выйти из аккаунта в этом браузере' })).toHaveAccessibleDescription(/во всех вкладках этого браузера.*Другие устройства и Mini App/)
  const end = group.getByRole('button', { name: 'Вернуться в личный кабинет', exact: true })
  await expect(end).toHaveAccessibleDescription(/личный кабинет.*Кассовая смена не закроется/)
  await end.click()
  await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  expect(api.seen.filter(path => path.endsWith('/logout'))).toEqual(['/api/auth/staff/logout'])
  expect(api.issues).toEqual([])
})

test('browser fresh confirmation hands off once, lost work reply retains proof, logout returns to personal', async ({ page }) => {
  const api = await staff(page, { recent: false, drop: true })
  await expect(page.getByText('Управляющий')).toBeVisible()
  await expect(page.getByText('Выручка')).toBeVisible()
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.getByRole('heading', { name: 'Подтвердите вход' })).toBeVisible()
  expect(api.proofs).toHaveLength(0)
  if (!await page.locator('.access-choice').evaluate((e: HTMLDetailsElement) => e.open)) await page.locator('.access-choice summary').click()
  await page.getByLabel('Пароль', { exact: true }).fill('just a test input')
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Подтвердить вход').click()
  await expect(page.getByRole('alert')).toContainText('Ответ не получен')
  expect(api.confirmations()).toBe(1)
  expect(api.proofs).toHaveLength(1)
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.locator('.work-account')).toBeVisible()
  expect(api.proofs[0]).toMatch(/^[a-zA-Z0-9_-]{43}$/)
  expect(api.proofs).toEqual([api.proofs[0], api.proofs[0]])
  const saved = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href, history.state]))
  for (const value of ['personal-only-fixture', 'work-only-fixture', api.proofs[0], 'just a test input']) expect(saved).not.toContain(value)
  await page.locator('.work-account summary').click()
  await button(page, 'Вернуться в личный кабинет').click()
  await expect(page.getByText('Выручка')).toBeVisible()
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.getByRole('heading', { name: 'Подтвердите вход' })).toBeVisible()
  expect(api.proofs).toHaveLength(2)
  expect(api.issues).toEqual([])
})

for (const code of [401, 403]) {
  test('browser personal denial clears previous numbers on ' + code + ' without a retry loop', async ({ page }) => {
    const api = await staff(page)
    await expect(page.getByText('Выручка')).toBeVisible()
    api.deny(code)
    if (code === 401) api.revoke()
    await button(page, '7 дней').click()
    await expect(page.getByRole('heading', { name: code === 401 ? 'Вход на сайт' : 'Доступ изменился' })).toBeVisible()
    await expect(page.getByText('Выручка')).toHaveCount(0)
    await expect(page.getByText('Север — учебный зал')).toHaveCount(0)
    expect(api.seen.filter(p => p.endsWith('/stats'))).toHaveLength(2)
    expect(api.seen.filter(p => p.endsWith('/session'))).toHaveLength(2)
    expect(api.issues).toEqual([])
  })
}

test('rehire after losing the last venue accepts a new invite on the same personal device', async ({ page }) => {
  const api = await staff(page, { staff: true })
  let denied = 0
  let joined = 0
  await page.route('**/api/venue/me', route => {
    if (joined) return route.fallback()
    denied++
    return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
  })
  await page.route('**/api/auth/web/invites/accept', route => {
    expect(route.request().headers()['x-ht-device']).toBe(deviceId)
    expect(route.request().postDataJSON()).toEqual({ inviteCode: 'ABCD234567' })
    joined++
    return route.fulfill({ json: { venueId: 1, role: 'STAFF' } })
  })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Доступ изменился' })).toBeVisible()
  await expect(page.getByText('Север — учебный зал')).toHaveCount(0)
  await expect(button(page, 'Открыть рабочий кабинет')).toHaveCount(0)
  await expect(button(page, 'Способы входа и устройства')).toBeVisible()
  await button(page, 'Принять приглашение').click()
  await page.getByLabel('Код приглашения').fill('ABCD234567')
  await button(page, 'Принять').click()
  await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  expect([denied, joined]).toEqual([1, 1])
  expect(api.seen.filter(p => p.includes('/setup/'))).toEqual([])
  expect(api.proofs).toEqual([])
  expect(api.issues).toEqual([])
})

test('browser discards delayed personal data when another tab logs out', async ({ page, context }) => {
  const api = await staff(page)
  await expect(page.getByText('Выручка')).toBeVisible()
  let finish!: () => void
  const release = new Promise<void>(resolve => { finish = resolve })
  await page.route('**/api/venue/1/stats?*', async route => {
    await release
    await route.fulfill({ json: { venueId: 1, period: '7d', revenueMinor: 997700, currency: 'RUB' } }).catch(() => {})
  })
  const request = page.waitForRequest('**/api/venue/1/stats?*')
  await button(page, '7 дней').click()
  await request
  const other = await context.newPage()
  await staff(other)
  await button(other, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText(/В другой вкладке изменился аккаунт/)).toBeVisible()
  finish()
  await other.close()
  await expect(page.getByText('Север — учебный зал')).toHaveCount(0)
  await expect(page.locator('.access-metrics')).toHaveCount(0)
  expect(api.issues).toEqual([])
})

test('browser persistent personal 401 requires manual continuation even with a healthy device', async ({ page }) => {
  const api = await staff(page)
  await expect(page.getByText('Выручка')).toBeVisible()
  let refused = 0
  await page.route('**/api/venue/me', route => {
    refused++
    return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
  })
  await page.reload()
  await expect(button(page, 'Вернуться в личный кабинет')).toBeVisible()
  expect(refused).toBe(1)
  expect(api.seen.filter(p => p.endsWith('/session'))).toHaveLength(3)
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(refused).toBe(1)
})

test('browser logout has its own budget while discovery is throttled', async ({ page }) => {
  await page.clock.install()
  await clickBoundKey(page)
  let preparations = 0
  page.on('request', req => { if (req.url().endsWith('/api/auth/web/passkey/start')) preparations++ })
  const api = await staff(page)
  await page.route('**/api/auth/web/devices', route => route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, json: {} }))
  await page.reload()
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(api.seen.filter(p => p.endsWith('/logout'))).toHaveLength(1)
  const key = button(page, 'Войти с ключом доступа')
  await key.click()
  await expect(page.getByRole('alert')).toContainText('Слишком много попыток')
  expect(preparations).toBe(0)
  await page.clock.fastForward(31_000)
  await key.click()
  await expect(page.getByText(/чтобы открыть окно браузера/)).toBeVisible()
  expect(preparations).toBe(1)
  await expect(page.locator('body')).not.toHaveAttribute('data-calls')
  expect(api.issues).toEqual([])
})

test('browser truncated setup response offers reconciliation without resending the invitation', async ({ page }) => {
  let finishes = 0
  let sessions = 0
  await page.route('**/api/auth/web/session', route => {
    sessions++
    return route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
  })
  await page.route('**/api/auth/web/setup/start', route => route.fulfill({ json: { challenge: 'example', otpauth: 'otpauth://totp/test?secret=test' } }))
  await page.route('**/api/auth/web/setup/finish', route => {
    finishes++
    return route.fulfill({ status: 200, body: '{' })
  })
  await page.goto(url)
  await button(page, 'У меня есть приглашение').click()
  await page.getByLabel('Код приглашения').fill('fake-invitation')
  if (!await page.locator('.access-choice').evaluate((e: HTMLDetailsElement) => e.open)) await page.locator('.access-choice summary').click()
  await page.getByLabel('Логин').fill('test.user')
  await page.getByLabel('Новый пароль').fill('just a test input')
  await button(page, 'Настроить приложение для кодов').click()
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Принять приглашение').click()
  await button(page, 'Проверить вход').click()
  await expect(page.getByText(/Войдите настроенным способом/)).toBeVisible()
  expect(finishes).toBe(1)
  expect(sessions).toBe(2)
})

test('Telegram setup never exposes a delayed recovery kit after an account switch', async ({ page }) => {
  await page.addInitScript(id => {
    localStorage.setItem('ht-connect-browser:' + id, String(Date.now() + 60000))
    const app = { initData: 'synthetic', initDataUnsafe: { user: { id } }, ready() {}, expand() {} }
    Object.assign(window, { Telegram: { WebApp: app }, changeTestLaunch: () => { app.initData = 'next' } })
  }, telegramUserId)
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route('**/api/auth/web/telegram', route => route.fulfill({ json: { userId, telegramUserId, deviceId, trusted: false,
    token: 'personal-only-fixture', expiresAt: now() + 3600, tokenExpiresAt: now() + 600, confirmedUntil: now() + 300 } }))
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: { devices: [], login: 'test.user', passkeyIds: [] } }))
  await page.route('**/api/auth/web/codes', async route => {
    await page.evaluate(() => (window as any).changeTestLaunch())
    await route.fulfill({ json: { recoveryCodes: ['never render this'] } })
  })
  await page.goto('./?mode=venue')
  await button(page, 'Способы входа и устройства').click()
  await button(page, 'Новые резервные коды').click()
  await button(page, 'Выпустить новые коды').click()
  await expect(page.getByText(/Аккаунт изменился/)).toBeVisible()
  await expect(page.locator('.access-codes')).toHaveCount(0)
  await expect(page.getByText(/test.user/)).toHaveCount(0)
})

test('browser retry after throttled global logout preserves the requested scope', async ({ page }) => {
  await page.clock.install()
  const api = await staff(page)
  let attempts = 0
  await page.route('**/api/auth/web/logout-all', route => ++attempts === 1
    ? route.fulfill({ status: 429, headers: { 'Retry-After': '15' }, json: {} })
    : route.fulfill({ json: { ok: true } }))
  await button(page, 'Способы входа и устройства').click()
  await button(page, 'Завершить все входы на сайте').click()
  await button(page, 'Выйти во всех браузерах').click()
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  await page.clock.fastForward(16000)
  await button(page, 'Повторить выход на всех устройствах').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(attempts).toBe(2)
  expect(api.seen.filter(p => p.endsWith('/logout'))).toHaveLength(0)
})

test('browser obscures stale personal data through offline resume and checks the same device', async ({ page }) => {
  const api = await staff(page, { displayName: 'Арина' })
  await expect(page.getByText('Выручка')).toBeVisible()
  await expect(page.locator('.access-actor')).toHaveText('Арина')
  let calls = 0
  const bound: boolean[] = []
  await page.route('**/api/auth/web/session', route => {
    bound.push(route.request().headers()['x-ht-device'] === deviceId)
    return ++calls === 1 ? route.abort() : route.fallback()
  })
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(button(page, 'Проверить вход')).toBeVisible()
  await expect(page.getByText('Выручка')).toHaveCount(0)
  await expect(page.getByText('Арина')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText('Выручка')).toBeVisible()
  await expect(page.locator('.access-actor')).toHaveText('Арина')
  expect(bound).toEqual([true, true])
  expect(api.proofs).toHaveLength(0)
  expect(api.issues).toEqual([])
})

for (const status of [200, 403]) {
  test('browser keeps work private until venue access is revalidated ' + status, async ({ page }) => {
    const api = await staff(page)
    await button(page, 'Открыть рабочий кабинет').click()
    const account = page.locator('.work-account')
    await expect(account).toBeVisible()
    let finish!: () => void
    const delay = new Promise<void>(resolve => { finish = resolve })
    let pending = false
    await page.route('**/api/venue/me', async route => {
      pending = true
      await delay
      if (status === 200) return route.fallback()
      return route.fulfill({ status, json: { error: { code: 'FORBIDDEN' } } })
    })
    const resumed = page.waitForResponse(r => r.url().endsWith('/web/session') && r.status() === 200)
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    await resumed
    try {
      await expect.poll(() => pending).toBe(true)
      await expect(page.getByText('Восстанавливаем связь…')).toBeVisible()
      await expect(account).toBeHidden()
      await expect(page.locator('.venue-shell')).toBeHidden()
    } finally { finish() }
    if (status === 200) await expect(account).toBeVisible()
    else {
      await expect(button(page, 'Принять приглашение')).toBeVisible()
      await expect(account).toHaveCount(0)
    }
    expect(api.proofs).toHaveLength(1)
    expect(api.issues).toEqual([])
  })
}

test('browser serializes device cookie renewal with confirmation in another tab', async ({ page, context }) => {
  await staff(page)
  const next = await context.newPage()
  const api = await staff(next, { recent: false })
  await button(next, 'Принять приглашение').click()
  if (!await next.locator('.access-choice').evaluate((e: HTMLDetailsElement) => e.open)) await next.locator('.access-choice summary').click()
  await next.getByLabel('Пароль', { exact: true }).fill('just a test input')
  await next.getByLabel('Код из приложения').fill('010222')
  let finish!: () => void
  const delay = new Promise<void>(resolve => { finish = resolve })
  let pending = false
  await page.route('**/api/auth/web/session', async route => {
    pending = true
    await delay
    return route.fallback()
  })
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  try {
    await expect.poll(() => pending).toBe(true)
    await button(next, 'Подтвердить вход').click()
    await expect.poll(() => next.evaluate(async () => (await navigator.locks.query()).pending?.some(l => l.name === 'ht-web-device'))).toBe(true)
    expect(api.confirmations()).toBe(0)
  } finally { finish() }
  await expect(next.getByLabel('Код приглашения')).toBeVisible()
  expect(api.confirmations()).toBe(1)
  expect(api.issues).toEqual([])
})

test('logout locks both tabs before HTTP, survives reload and excludes delayed discovery', async ({ page, context }) => {
  await context.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }))
  const first = await staff(page)
  const other = await context.newPage()
  const second = await staff(other)
  await expect(other.getByText('Выручка')).toBeVisible()
  let unblock!: () => void
  const hold = new Promise<void>(resolve => { unblock = resolve })
  const attempts: (string | undefined)[] = []
  await page.route('**/api/auth/web/logout', async route => {
    attempts.push(route.request().headers()['x-ht-device'])
    await hold
    await route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, json: {} })
  })
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Завершаем выход…')).toBeVisible()
  await expect(other.getByText('Выход не подтверждён')).toBeVisible()
  await expect(other.locator('.access-metrics')).toHaveCount(0)
  unblock()
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  await page.reload()
  await other.reload()
  for (const p of [page, other]) {
    await p.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      window.dispatchEvent(new Event('online'))
    })
    await expect(button(p, 'Повторить выход с устройства')).toBeVisible()
    await button(p, 'Повторить выход с устройства').click()
    await expect(p.getByText('Север — учебный зал')).toHaveCount(0)
    const marker = await p.evaluate(() => JSON.parse(localStorage.getItem('ht-web-logout-v1')!))
    expect(marker).toEqual({ all: false, id: deviceId, retryAt: expect.any(Number) })
  }
  expect(attempts).toEqual([deviceId])
  for (const client of [first, second]) {
    expect(client.seen.filter(x => x.endsWith('/session'))).toHaveLength(1)
    expect(client.seen.filter(x => x.endsWith('/logout'))).toHaveLength(0)
  }
})

test('lost global logout response never targets the replacement device or falls back to cookie discovery', async ({ page }) => {
  const api = await staff(page)
  const requests: string[] = []
  await page.route('**/api/auth/web/logout-all', route => {
    requests.push(route.request().headers()['x-ht-device'])
    return requests.length === 1 ? route.abort() : route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
  })
  await button(page, 'Способы входа и устройства').click()
  await button(page, 'Завершить все входы на сайте').click()
  await button(page, 'Выйти во всех браузерах').click()
  await expect(button(page, 'Повторить выход на всех устройствах')).toBeVisible()
  await page.reload()
  await expect(page.getByText(/Выход на всех устройствах не подтверждён/)).toBeVisible()
  await page.reload()
  await expect(button(page, 'У меня есть приглашение')).toBeVisible()
  expect(requests).toEqual([deviceId, deviceId])
  expect(api.seen.filter(x => x.endsWith('/session'))).toHaveLength(1)
  expect(api.seen.filter(x => x.endsWith('/logout'))).toHaveLength(0)
})

test('logout from work hides the shell and resumes the exact request on reconnection', async ({ page }) => {
  const api = await staff(page)
  await button(page, 'Открыть рабочий кабинет').click()
  await page.locator('.work-account summary').click()
  let attempts = 0
  await page.route('**/api/auth/web/logout', route => {
    expect(route.request().headers()['x-ht-device']).toBe(deviceId)
    return ++attempts === 1 ? route.abort() : route.fulfill({ json: { ok: true } })
  })
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Выход не подтверждён')).toBeVisible()
  await expect(page.locator('.venue-shell')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(button(page, 'У меня есть приглашение')).toBeVisible()
  expect(attempts).toBe(2)
  expect(api.proofs).toHaveLength(1)
})

async function telegramSetup(page: Page, error: string) {
  await page.addInitScript(({ id, error }) => {
    localStorage.setItem('ht-connect-browser:' + id, String(Date.now() + 60000))
    const app = { initData: 'synthetic', initDataUnsafe: { user: { id } }, ready() {}, expand() {} }
    Object.assign(window, { Telegram: { WebApp: app } })
    class Key {
      static parseCreationOptionsFromJSON() { return {} }
      getClientExtensionResults() { return {} }
      toJSON() { return { id: 'synthetic' } }
    }
    Object.defineProperty(window, 'PublicKeyCredential', { value: Key })
    Object.defineProperty(navigator, 'credentials', { value: {
      get: async () => null,
      create: error === 'missing' ? undefined : async () => {
        if (error) throw new DOMException('do not display provider text', error)
        return new Key()
      }
    } })
  }, { id: telegramUserId, error })
  const identity = { userId, telegramUserId, deviceId, trusted: false, token: 'fake', expiresAt: now() + 3600, tokenExpiresAt: now() + 600, confirmedUntil: now() + 300 }
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route('**/api/auth/web/telegram', route => route.fulfill({ json: identity }))
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: { devices: [], passkeyIds: [] } }))
  await page.route('**/api/auth/web/setup/start', route => route.fulfill({ json: { publicKey: { user: {} }, challenge: 'example' } }))
  await page.route('**/api/auth/web/logout', route => route.fulfill({ json: { ok: true } }))
  await page.goto('./?mode=venue')
  await button(page, 'Способы входа и устройства').click()
  await expect(page.getByText(/Вход ещё не подключён/)).toBeVisible()
}

for (const [reason, explanation] of [
  ['NotAllowedError', /Ключ не подтверждён/], ['SecurityError', /обычном браузере/],
  ['NotSupportedError', /обычном браузере/], ['InvalidStateError', /уже есть/],
  ['AbortError', /Ключ не подтверждён/], ['TimeoutError', /истекло/]
] as const) {
  test('Telegram key failure allows TOTP and never claims cancellation or completion ' + reason, async ({ page }) => {
    let finishes = 0
    await page.route('**/api/auth/web/setup/finish', route => { finishes++; return route.abort() })
    await telegramSetup(page, reason)
    await button(page, 'Добавить ключ доступа').click()
    await button(page, 'Создать ключ доступа').click()
    await expect(page.getByRole('alert')).toContainText(explanation)
    await expect(page.getByRole('alert')).not.toContainText('не подтверждена. Ключ не подтверждён')
    await expect(page.locator('body')).not.toContainText(/отменён|Настройка завершена|Вход подключён|provider text/)
    await button(page, 'Настроить пароль и приложение').click()
    await expect(page.getByLabel('Новый пароль')).toBeVisible()
    await button(page, '← Назад').click()
    await button(page, 'Закрыть настройку').click()
    await expect(page.getByText(/Настройка закрыта/)).toBeVisible()
    await expect(page.locator('body')).not.toContainText('Настройка завершена')
    expect(finishes).toBe(0)
  })
}

test('Telegram WebView with missing create offers only available setup', async ({ page }) => {
  await telegramSetup(page, 'missing')
  await expect(button(page, 'Добавить ключ доступа')).toHaveCount(0)
  await button(page, 'Настроить пароль и приложение').click()
  await expect(page.getByLabel('Новый пароль')).toBeVisible()
})

test('a locally created key is not a successful registration after a lost finish response', async ({ page }) => {
  let finishes = 0
  await telegramSetup(page, '')
  await page.route('**/api/auth/web/setup/finish', route => { finishes++; return route.abort() })
  await button(page, 'Добавить ключ доступа').click()
  await button(page, 'Создать ключ доступа').click()
  await expect(button(page, 'Проверить вход')).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/Вход подключён|Настройка завершена/)
  expect(finishes).toBe(1)
})

test('first discovery unavailable can lock the browser without an unbound revoke', async ({ page }) => {
  const api = await staff(page)
  let probes = 0
  await page.route('**/api/auth/web/session', route => {
    probes++
    return route.fulfill({ status: 429, headers: { 'Retry-After': '10' }, json: {} })
  })
  await page.reload()
  await button(page, 'Заблокировать вход на этом устройстве').click()
  await expect(page.getByText(/Выход на сервере не подтверждён/)).toBeVisible()
  await page.reload()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(probes).toBe(1)
  expect(api.seen.filter(x => x.endsWith('/logout'))).toHaveLength(0)
})

test('offline resume offers immediate exit for the previously verified device', async ({ page }) => {
  const api = await staff(page)
  await expect(page.getByText('Выручка')).toBeVisible()
  await page.route('**/api/auth/web/session', route => route.abort())
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(api.seen.filter(x => x.endsWith('/logout'))).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('throttled remote revoke delays logout HTTP but not locking or device review', async ({ page }) => {
  await page.clock.install()
  const api = await staff(page)
  const otherId = '10000000-1234-4123-abcd-987654321000'
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: {
    devices: [{ deviceId: otherId, current: false, createdAt: now(), lastSeen: now(), expiresAt: now() + 100 }],
    login: 'test.user', passkeyIds: []
  } }))
  const targets: string[] = []
  await page.route('**/api/auth/web/devices/revoke', route => {
    targets.push(route.request().postDataJSON().deviceId)
    return route.fulfill({ status: 429, headers: { 'Retry-After': '15' }, json: {} })
  })
  await button(page, 'Способы входа и устройства').click()
  await button(page, 'Отозвать доступ').click()
  await button(page, 'Отозвать').click()
  await expect(page.getByText(/Отзыв не подтверждён/)).toBeVisible()
  await button(page, '← Назад').click()
  await expect(button(page, 'Отозвать доступ')).toBeVisible()
  await button(page, '← Назад').click()
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Выход не подтверждён')).toBeVisible()
  await expect(page.locator('.access-metrics')).toHaveCount(0)
  expect(api.seen.filter(x => x.endsWith('/logout'))).toHaveLength(0)
  await page.clock.fastForward(20000)
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(api.seen.filter(x => x.endsWith('/logout'))).toHaveLength(1)
  expect(targets).toEqual([otherId])
})

test('delayed session cannot reopen a tab while a sibling logout is outstanding', async ({ page, context }) => {
  const api = await staff(page)
  const other = await context.newPage()
  await staff(other)
  let unblock!: () => void
  const hold = new Promise<void>(resolve => { unblock = resolve })
  await page.route('**/api/auth/web/session', async route => {
    await hold
    await route.fallback().catch(() => {})
  })
  const pending = page.waitForRequest('**/api/auth/web/session')
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await pending
  await other.route('**/api/auth/web/logout', route => route.abort())
  await button(other, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText('Выход не подтверждён')).toBeVisible()
  unblock()
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(page.locator('.access-metrics')).toHaveCount(0)
  await expect(page.getByText('Север — учебный зал')).toHaveCount(0)
  expect(api.proofs).toEqual([])
})

test('revoke Retry-After survives a sibling logout and reload without blocking session checks', async ({ page, context }) => {
  await page.clock.install()
  await staff(page)
  const other = await context.newPage()
  const api = await staff(other)
  await page.route('**/api/auth/web/devices', r => r.fulfill({ json: { passkeyIds: [], devices: [
    { deviceId: '20000000-1234-4123-abcd-987654321000', current: false, createdAt: now(), lastSeen: now(), expiresAt: now() + 100 }
  ] } }))
  await page.route('**/api/auth/web/devices/revoke', r => r.fulfill({ status: 429, headers: { 'Retry-After': '25' }, json: {} }))
  await button(page, 'Способы входа и устройства').click()
  await button(page, 'Отозвать доступ').click()
  await button(page, 'Отозвать').click()
  await expect(page.getByText(/Отзыв не подтверждён/)).toBeVisible()
  await other.reload()
  await button(other, 'Выйти из аккаунта в этом браузере').click()
  await expect(other.getByText(/Слишком много попыток/)).toBeVisible()
  await expect(page.getByText('Выход не подтверждён')).toBeVisible()
  expect(api.seen.filter(x => x.endsWith('/logout'))).toHaveLength(0)
  expect(api.seen.filter(x => x.endsWith('/session'))).toHaveLength(2)
})

test('resume 429 is not an offline state and respects the session deadline', async ({ page }) => {
  await page.clock.install()
  await staff(page)
  let probes = 0
  await page.route('**/api/auth/web/session', r => ++probes === 1
    ? r.fulfill({ status: 429, headers: { 'Retry-After': '25' }, json: {} })
    : r.fallback())
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(page.getByText('Проверка входа отложена')).toBeVisible()
  await button(page, 'Проверить вход').click()
  await expect(button(page, 'Выйти из аккаунта в этом браузере')).toBeVisible()
  await expect(page.locator('.access-metrics')).toHaveCount(0)
  expect(probes).toBe(1)
  await page.clock.fastForward(26500)
  await expect(page.getByText('Выручка')).toBeVisible()
  expect(probes).toBe(2)
})

test('a stalled 429 body cannot release discovery to another tab before Retry-After', async ({ page, context }) => {
  await staff(page)
  const other = await context.newPage()
  const api = await staff(other)
  await page.evaluate(() => {
    const send = window.fetch
    window.fetch = (url, init) => String(url).endsWith('/web/session')
      ? Promise.resolve(new Response(new ReadableStream(), { status: 429, headers: { 'Retry-After': '25' } }))
      : send(url, init)
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(page.getByText('Проверка входа отложена')).toBeVisible()
  await other.reload()
  await expect(other.getByText(/Слишком много попыток/)).toBeVisible()
  await expect(other.locator('.access-metrics')).toHaveCount(0)
  expect(api.seen.filter(x => x.endsWith('/session'))).toHaveLength(1)
})

function denySharedWrites() {
  const set = Storage.prototype.setItem
  Storage.prototype.setItem = function (key, value) {
    if (this === localStorage) throw new DOMException('', 'QuotaExceededError')
    set.call(this, key, value)
  }
  Object.defineProperty(document, 'cookie', { get: () => '', set: () => {} })
}

test('logout still revokes its own device if both shared stores refuse writes', async ({ page, context }) => {
  const api = await staff(page)
  const other = await context.newPage()
  const sibling = await staff(other)
  await context.addInitScript(denySharedWrites)
  for (const tab of [page, other]) await tab.evaluate(denySharedWrites)
  const calls: string[] = []
  await page.route('**/api/auth/web/logout', route => {
    calls.push(route.request().headers()['x-ht-device'])
    return route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, json: {} })
  })
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect.poll(() => calls).toEqual([deviceId])
  await expect(page.getByText(/Не передавайте устройство/)).toBeVisible()
  for (const tab of [page, other]) {
    await expect(tab.locator('.access-metrics')).toHaveCount(0)
    await tab.reload()
    await expect(tab.getByText('Войти с паролем и кодом')).toBeVisible()
    await expect(tab.locator('.access-metrics')).toHaveCount(0)
  }
  for (const client of [api, sibling]) expect(client.seen.filter(path => path.endsWith('/session'))).toHaveLength(1)
})

test('failed local lock without a verified device never claims durable protection', async ({ page }) => {
  await page.route('**/api/auth/web/session', route => route.abort())
  await page.goto(url)
  await page.evaluate(denySharedWrites)
  await button(page, 'Заблокировать вход на этом устройстве').click()
  await expect(page.getByText(/Не передавайте устройство/)).toBeVisible()
  await expect(page.getByText(/Автоматический вход заблокирован/)).toHaveCount(0)
})

test('explicit login works with denied localStorage reads but discovery stays closed', async ({ page }) => {
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem
    Storage.prototype.getItem = function (key) {
      if (this === localStorage) throw new DOMException('', 'SecurityError')
      return get.call(this, key)
    }
  })
  let discovery = 0
  await page.route('**/api/auth/web/session', route => { discovery++; return route.abort() })
  await page.route('**/api/auth/web/password', route => route.fulfill({ json: {
    userId, deviceId, trusted: false, token: 'personal-fixture', expiresAt: now() + 3600, tokenExpiresAt: now() + 600, confirmedUntil: now() + 300
  } }))
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: { devices: [], passkeyIds: [], login: 'fixture.user' } }))
  await page.route('**/api/venue/me', route => route.fulfill({ json: { userId, venues: [] } }))
  await page.goto(url)
  const alternative = page.locator('.access-choice').filter({ hasText: 'Войти с паролем и кодом' })
  if (!await alternative.evaluate((e: HTMLDetailsElement) => e.open)) await alternative.locator('summary').click()
  await page.getByLabel('Логин', { exact: true }).fill('fixture.user')
  await page.getByLabel('Пароль', { exact: true }).fill('fixture password')
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Войти').click()
  await expect(button(page, 'Выйти из аккаунта в этом браузере')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(discovery).toBe(0)
})

function limitSharedWrites() {
  const set = Storage.prototype.setItem
  Storage.prototype.setItem = function (key, value) {
    if (this === localStorage && key.length + value.length > 72) throw new DOMException('', 'QuotaExceededError')
    set.call(this, key, value)
  }
  Object.defineProperty(document, 'cookie', { get: () => '', set: () => {} })
}

test('discovery requires space for a full logout target with a deadline', async ({ page }) => {
  await page.addInitScript(limitSharedWrites)
  let discovery = 0
  await page.route('**/api/auth/web/session', route => { discovery++; return route.fulfill({ status: 401, json: {} }) })
  await page.goto(url)
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(discovery).toBe(0)
})

test('a partial quota during throttled logout blocks a fresh tab even when space returns', async ({ page, context }) => {
  await staff(page)
  await page.evaluate(limitSharedWrites)
  const calls: string[] = []
  await page.route('**/api/auth/web/logout', route => {
    calls.push(route.request().headers()['x-ht-device'])
    return route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, json: {} })
  })
  await button(page, 'Выйти из аккаунта в этом браузере').click()
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  expect(calls).toEqual([deviceId])
  const other = await context.newPage()
  let discovery = 0
  await other.route('**/api/auth/web/session', route => { discovery++; return route.fulfill({ status: 401, json: {} }) })
  await other.goto(url)
  await expect(other.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(discovery).toBe(0)
})

test('a numeric label never becomes the account name and the login stays in settings', async ({ page }) => {
  const api = await staff(page, { displayName: String(userId) })
  await expect(page.locator('.access-actor')).toHaveText('Мой аккаунт')
  await button(page, 'Способы входа и устройства').click()
  await expect(page.locator('.access-actor')).toHaveText('Мой аккаунт')
  await expect(page.getByText('Логин — test.user', { exact: true })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(String(userId))
  expect(api.issues).toEqual([])
})

test('work device settings finish work, keep personal access and protect the last passkey', async ({ page }) => {
  const api = await staff(page, { displayName: '  Марина  ' })
  await expect(page.locator('.access-actor')).toHaveText('Марина')
  await expect(page.locator('body')).not.toContainText(String(userId))
  await expect(page.getByText(/Временный вход в этом браузере/)).toBeVisible()
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.locator('.work-account summary')).toHaveText('Марина · Работа на сайте')
  await button(page, 'Разделы').click()
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: {
    passkeyIds: ['synthetic-key'], devices: [
      { deviceId, current: true, trusted: false, createdAt: now(), lastSeen: now(), expiresAt: now() + 600 }
    ]
  } }))
  const devices = button(page, 'Способы входа и устройства')
  await expect(devices).toHaveAccessibleDescription(/Завершит работу здесь.*Кассовая смена не закроется/)
  await devices.click()
  await expect(page.locator('.access-actor')).toHaveText('Марина')
  await expect(page.getByText('Это устройство')).toBeVisible()
  await expect(page.getByText(/Последняя активность/)).toBeVisible()
  await expect(page.getByText(/последний способ входа/)).toBeVisible()
  await expect(page.getByRole('button', { name: /Удалить Ключ/ })).toHaveCount(0)
  await expect(button(page, 'Настроить пароль и приложение')).toBeVisible()
  await button(page, '← Назад').click()
  await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  expect(api.seen.filter(path => path.endsWith('/logout'))).toEqual(['/api/auth/staff/logout'])
  expect(api.issues).toEqual([])
})

test('shared browser starts untrusted and explains the phone and password paths', async ({ page }) => {
  await page.addInitScript(() => {
    class Key { getClientExtensionResults() { return {} } }
    Object.defineProperty(window, 'PublicKeyCredential', { value: Key })
    Object.defineProperty(navigator, 'credentials', { value: { get: async () => null } })
  })
  await page.goto('web.html#/login')
  await expect(page.getByRole('checkbox', { name: /Запомнить/ })).not.toBeChecked()
  await expect(page.getByText(/На общем компьютере оставьте выключенным/)).toBeVisible()
  await page.getByText('Как войти с ключом на телефоне?').click()
  await expect(page.getByText(/Bluetooth.*QR-код.*пароль и код/)).toBeVisible()
  await expect(button(page, 'Войти с ключом доступа')).toBeVisible()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  await button(page, 'У меня есть приглашение').click()
  await expect(page.getByRole('checkbox', { name: /Запомнить/ })).not.toBeChecked()
  await expect(page.getByText(/Для нового сотрудника или владельца без Telegram/)).toBeVisible()
})

for (const delayed of [false, true]) {
  test('reissued recovery codes disappear after hiding the page, including late replies ' + delayed, async ({ page }) => {
    const api = await staff(page)
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/auth/web/codes', async route => {
      expect(route.request().headers()['x-ht-device']).toBe(deviceId)
      if (delayed) await wait
      await route.fulfill({ json: { recoveryCodes: ['one-time-fixture'] } })
    })
    await button(page, 'Способы входа и устройства').click()
    await button(page, 'Новые резервные коды').click()
    const request = page.waitForRequest('**/api/auth/web/codes')
    await button(page, 'Выпустить новые коды').click()
    await request
    if (!delayed) await expect(page.getByText('one-time-fixture')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    release()
    await expect(page.locator('.access-panel')).toContainText('мы скрыли резервные коды')
    await expect(page.getByText('one-time-fixture')).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(button(page, 'Способы входа и устройства')).toBeVisible()
    await expect(page.getByText('one-time-fixture')).toHaveCount(0)
    expect(api.issues).toEqual([])
  })
}

// Test instrumentation observes the click stack, not the browser's activation timeout.
// No device credential is required. The first prompt deliberately fails before finish.
async function clickBoundKey(page: Page) {
  await page.addInitScript(() => {
    let clicking = false
    let prompts = 0
    document.addEventListener('click', () => { clicking = true }, true)
    document.addEventListener('click', () => { clicking = false })
    class Key {
      getClientExtensionResults() { return {} }
      toJSON() { return { type: 'public-key', id: 'fixture' } }
    }
    Object.defineProperty(window, 'PublicKeyCredential', { value: Key })
    Object.defineProperty(navigator, 'credentials', { value: {
      get: async () => {
        document.body.dataset.calls = (document.body.dataset.calls ?? '') + (clicking ? 'D' : 'A')
        if (++prompts === 1) throw new DOMException('', 'NotAllowedError')
        return new Key()
      }
    } })
  })
}

test('passkey retry and work confirmation invoke the system prompt directly on each click', async ({ page }) => {
  await clickBoundKey(page)
  const api = await staff(page, { recent: false })
  const requests: string[] = []
  await page.route('**/api/auth/web/passkey/*', route => {
    const req = route.request()
    const { confirm, challenge } = req.postDataJSON()
    expect(confirm).toBe(true)
    expect(req.headers()['x-ht-device']).toBe(deviceId)
    if (req.url().endsWith('/start')) {
      requests.push('start')
      return route.fulfill({ json: { challenge: 'attempt-' + requests.length, publicKey: { challenge: 'AQID', userVerification: 'required' } } })
    }
    requests.push(challenge)
    return route.fallback()
  })
  await button(page, 'Открыть рабочий кабинет').click()
  const key = button(page, 'Подтвердить ключом доступа')
  await key.click()
  await expect(page.getByRole('alert')).toContainText('Ключ не подтверждён')
  await expect(page.locator('body')).toHaveAttribute('data-calls', 'D')
  expect(api.proofs).toHaveLength(0)
  await key.click()
  await expect(page.locator('.work-account')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-calls', 'DD')
  expect(requests).toEqual(['start', 'start', 'attempt-2'])
  expect(api.issues).toEqual([])
  expect(api.proofs).toHaveLength(1)
})

test('consumed work approval asks once and continues directly into the requested cabinet', async ({ page }) => {
  const api = await staff(page)
  await page.route('**/api/auth/web/work', r => r.fulfill({ status: 409, json: { code: 'WORK_UNAVAILABLE' } }), { times: 1 })
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.getByRole('heading', { name: 'Подтвердите вход' })).toBeVisible()
  if (!await page.locator('.access-choice').evaluate((e: HTMLDetailsElement) => e.open)) await page.locator('.access-choice summary').click()
  await page.getByLabel('Пароль', { exact: true }).fill('just a test input')
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Подтвердить вход').click()
  await expect(page.locator('.work-account')).toBeVisible()
  expect(api.confirmations()).toBe(1)
  expect(api.proofs).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('passkey login replaces aged options, separates browser and server errors and never retries an uncertain finish', async ({ page }) => {
  await clickBoundKey(page)
  let starts = 0
  const finishes: string[] = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    expect(req.headers()['x-ht-device']).toBeUndefined()
    const data = req.postDataJSON()
    if (path.endsWith('/identity/options')) return route.fulfill({ json: { methods: [] } })
    if (path.endsWith('/session')) return route.fulfill({ status: 401, json: {} })
    if (path.endsWith('/passkey/start')) {
      expect(data).toEqual({ confirm: false })
      return route.fulfill({ json: { challenge: 'key-' + ++starts, publicKey: { challenge: 'AQID', userVerification: 'required' } } })
    }
    expect(path).toBe('/api/auth/web/passkey/finish')
    expect(data.confirm).toBe(false)
    expect(data.trusted).toBe(true)
    finishes.push(data.challenge)
    if (finishes.length === 1) return route.fulfill({ status: 401, json: { code: 'INVALID_CREDENTIALS' } })
    return route.abort()
  })
  await page.goto(url)
  const key = button(page, 'Войти с ключом доступа')
  await expect(key).toBeEnabled()
  await page.getByRole('checkbox', { name: /Запомнить/ }).check()
  await page.clock.setFixedTime(new Date(Date.now() + 300_000))
  await key.click()
  await expect(page.getByText(/чтобы открыть окно браузера/)).toBeVisible()
  await expect(page.locator('body')).not.toHaveAttribute('data-calls')
  await key.click()
  await expect(page.getByRole('alert')).toContainText('Ключ не подтверждён')
  await key.click()
  await expect(page.getByRole('alert')).toContainText('Сайт не принял ключ')
  await expect(page.getByRole('alert')).not.toContainText('код из приложения')
  await key.click()
  await expect(button(page, 'Проверить вход')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-calls', 'DDD')
  expect(finishes).toEqual(['key-3', 'key-4'])
  expect(starts).toBe(4)
  await button(page, 'Проверить вход').click()
  await expect(key).toBeEnabled()
  expect(finishes).toHaveLength(2)
})

test('another work denial after fresh confirmation cannot trap staff in a confirmation loop', async ({ page }) => {
  const api = await staff(page, { recent: false })
  let attempts = 0
  await page.route('**/api/auth/web/work', r => {
    attempts++
    return r.fulfill({ status: 409, json: { code: 'WORK_UNAVAILABLE' } })
  })
  await button(page, 'Открыть рабочий кабинет').click()
  if (!await page.locator('.access-choice').evaluate((e: HTMLDetailsElement) => e.open)) await page.locator('.access-choice summary').click()
  await page.getByLabel('Пароль', { exact: true }).fill('just a test input')
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Подтвердить вход').click()
  await expect(page.getByRole('heading', { name: 'Личный кабинет' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Рабочий кабинет не открылся')
  expect(attempts).toBe(1)
  expect(api.confirmations()).toBe(1)
  expect(api.issues).toEqual([])
})


test('late key preparation denial cannot cancel a password confirmation in progress', async ({ page }) => {
  await clickBoundKey(page)
  const api = await staff(page, { recent: false })
  let releaseKey!: () => void
  let releasePassword!: () => void
  const waitingKey = new Promise<void>(resolve => { releaseKey = resolve })
  const waitingPassword = new Promise<void>(resolve => { releasePassword = resolve })
  await page.route('**/api/auth/web/passkey/start', async route => {
    expect(route.request().postDataJSON()).toEqual({ confirm: true })
    await waitingKey
    await route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
  })
  await page.route('**/api/auth/web/password', async route => {
    await waitingPassword
    await route.fallback()
  })
  const loading = page.waitForRequest('**/api/auth/web/passkey/start')
  await button(page, 'Открыть рабочий кабинет').click()
  await loading
  const key = button(page, 'Подтвердить ключом доступа')
  await expect(key).toBeDisabled()
  await page.locator('.access-choice summary').click()
  await page.getByLabel('Пароль', { exact: true }).fill('just a test input')
  await page.getByLabel('Код из приложения').fill('010222')
  const submitted = page.waitForRequest('**/api/auth/web/password')
  await button(page, 'Подтвердить вход').click()
  await submitted
  releaseKey()
  try {
    await expect(key).toBeEnabled()
    expect(api.proofs).toHaveLength(0)
  } finally { releasePassword() }
  await expect(page.locator('.work-account')).toBeVisible()
  expect(api.confirmations()).toBe(1)
  expect(api.proofs).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('staff can switch from an unconfirmed key to the same account password on a narrow shared computer', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await clickBoundKey(page)
  const api = await staff(page, { recent: false, staff: true })
  await expect(page.getByText(/через 24 часа.*4 часов/)).toBeVisible()
  await button(page, 'Открыть рабочий кабинет').click()
  await button(page, 'Подтвердить ключом доступа').click()
  await expect(page.getByRole('alert')).toContainText('не сработал QR')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await page.locator('.access-alternative summary').click()
  await expect(page.getByLabel('Логин', { exact: true })).toHaveValue('test.user')
  await page.setViewportSize({ width: 320, height: 330 })
  await page.getByLabel('Пароль', { exact: true }).fill('synthetic input')
  await page.getByLabel('Код из приложения').fill('010222')
  await expect(page.locator('body')).toHaveAttribute('data-calls', 'D')
  await button(page, 'Подтвердить вход').click()
  await expect(page.locator('.work-account')).toBeVisible()
  expect(api.confirmations()).toBe(1)
  expect(api.proofs).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('first visit without a key distinguishes an existing Telegram profile, invitation and recovery', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => { Object.defineProperty(window, 'PublicKeyCredential', { value: undefined }) })
  const actions: string[] = []
  await page.route('**/api/auth/web/**', route => {
    const path = new URL(route.request().url()).pathname
    actions.push(path)
    return path.endsWith('/identity/options') ? route.fulfill({ json: { methods: [] } }) : route.fulfill({ status: 401, json: {} })
  })
  await page.goto('web.html#/login')
  await expect(button(page, 'Войти с ключом доступа')).toHaveCount(0)
  await expect(page.getByLabel('Пароль', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Код из приложения')).toHaveAttribute('inputmode', 'numeric')
  await page.getByText('Уже пользуетесь Telegram Mini App?').click()
  await expect(page.getByText(/Настроить вход на сайте.*10 минут/)).toBeVisible()
  await expect(page.getByText(/Новый аккаунт и приглашение не нужны/)).toBeVisible()
  await button(page, 'У меня есть приглашение').click()
  await expect(page.getByText(/Для обычного входа оно не нужно/)).toBeVisible()
  await expect(page.getByLabel('Код приглашения')).toBeVisible()
  await button(page, 'Войти в свой аккаунт').click()
  await expect(page.getByLabel('Код приглашения')).toHaveCount(0)
  await button(page, 'Восстановить доступ').click()
  await expect(page.getByText(/к этому профилю уже привязан Telegram.*сохраните ключи/)).toBeVisible()
  await expect(page.getByText(/заменит все ключи.*Во всех браузерах завершатся вход и работа/)).toBeVisible()
  await expect(page.getByLabel('Резервный код')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: /Запомнить/ })).not.toBeChecked()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(actions.filter(path => !path.endsWith('/identity/options'))).toEqual([])
})

test('key owner adds a password in the same account only after a verified second factor', async ({ page }) => {
  const api = await staff(page)
  let enrolled = false
  const attempts: string[] = []
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: {
    passkeyIds: ['existing-fixture'], devices: [], login: enrolled ? 'staff.demo' : undefined
  } }))
  await page.route('**/api/auth/web/setup/*', route => {
    const request = route.request()
    const payload = request.postDataJSON()
    expect(request.headers()['x-ht-device']).toBe(deviceId)
    if (request.url().endsWith('/start')) {
      attempts.push(payload.via)
      expect(payload.method).toBe('PASSWORD')
      expect(payload.login).toBe('staff.demo')
      return route.fulfill({ json: { challenge: 'fixture', otpauth: 'otpauth://totp/test?secret=test' } })
    }
    attempts.push('finish')
    expect(payload).toEqual({ challenge: 'fixture', totp: '010222', trusted: false })
    enrolled = true
    return route.fulfill({ json: {
      userId, deviceId, trusted: false, token: 'synthetic', expiresAt: now() + 3600, tokenExpiresAt: now() + 600, confirmedUntil: now() + 300
    } })
  })
  await button(page, 'Способы входа и устройства').click()
  await expect(page.locator('.access-success')).toHaveCount(0)
  await expect(page.getByText(/Ключ останется в этом аккаунте/)).toBeVisible()
  await button(page, 'Настроить пароль и приложение').click()
  await expect(page.getByText(/Ключи доступа сохранятся.*Другие браузеры выйдут/)).toBeVisible()
  await page.getByLabel('Логин', { exact: true }).fill('staff.demo')
  await page.getByLabel('Новый пароль').fill('synthetic input')
  await button(page, 'Настроить приложение для кодов').click()
  await expect(page.getByText(/в других браузерах завершатся вход и работа/)).toBeVisible()
  await page.getByText('Ввести ключ вручную').click()
  await expect(page.locator('details code')).toBeVisible()
  expect(attempts).toEqual(['SESSION'])
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Сохранить способ входа').click()
  await expect(page.locator('.access-success')).toContainText('Пароль и коды настроены')
  await expect(page.getByText('Логин — staff.demo')).toBeVisible()
  await expect(page.getByText('Ключ 1 · …ixture', { exact: true })).toBeVisible()
  await expect(page.locator('canvas, details code')).toHaveCount(0)
  expect(attempts).toEqual(['SESSION', 'finish'])
  expect(api.proofs).toEqual([])
  expect(api.issues).toEqual([])
})

test('work link retains only venue-bound read targets and no actions or credentials', () => {
  const target = (value: string) => workTarget(new URL('https://example.test/web.html?work=1&venueId=1' + value))
  expect(target('#/orders/25?batchId=7&token=hidden&issue=1')).toEqual({ venueId: 1, hash: '#/orders/25?batchId=7' })
  expect(target('#/bookings?bookingVenue=1&bookingId=5&queue=requests~2026-12-29')).toEqual({
    venueId: 1, hash: '#/bookings?bookingVenue=1&bookingId=5&queue=requests%7E2026-12-29'
  })
  expect(target('#/shifts?panel=confirm&editor=previous')?.hash).toBe('#/shifts')
  expect(target('#/calls?callId=6&callVenue=2')).toBeUndefined()
  expect(target('&venueId=2#/orders')).toBeUndefined()
  expect(target('#/connect/another-session')).toBeUndefined()
  expect(target('#/accounting?av=1&view=new')?.hash).toBe('#/accounting?av=1')
})

test('work link with no cookie survives fresh sign-in but never opens a cabinet without confirmation', async ({ page }) => {
  const api = await staff(page, { owner: true })
  let loggedIn = false
  await page.route('**/api/auth/web/session', route => loggedIn ? route.fallback() :
    route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED' } } }))
  await page.route('**/api/auth/web/password', route => {
    loggedIn = true
    return route.fulfill({ json: { userId, deviceId, token: 'personal-only-fixture',
      trusted: false, expiresAt: now() + 3600, tokenExpiresAt: now() + 600, confirmedUntil: now() + 300 } })
  })
  await page.goto('web.html?work=1&venueId=1#/calls?callVenue=1&callId=7&command=finish')
  const alt = page.locator('.access-choice').filter({ hasText: 'Войти с паролем и кодом' })
  if (!await alt.evaluate((e: HTMLDetailsElement) => e.open)) await alt.locator('summary').click()
  await page.getByLabel('Логин', { exact: true }).fill('fixture.user')
  await page.getByLabel('Пароль', { exact: true }).fill('demo input')
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Войти').click()
  await expect(page.getByText(/проверим доступ к разделу по ссылке/)).toBeVisible()
  expect(api.proofs).toHaveLength(0)
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page).toHaveURL(/venueId=1&work=1#\/calls\?callVenue=1&callId=7$/)
  await expect(page.getByRole('heading', { name: /Вызовы/ }).first()).toBeVisible()
  expect(api.proofs).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('work link to unavailable venue does not open an unrelated order or select another point', async ({ page }) => {
  const api = await staff(page, { owner: true, entry: 'web.html?work=1&venueId=77#/order/45' })
  await expect(page.getByText('Заведение недоступно')).toBeVisible()
  await expect(button(page, 'Открыть рабочий кабинет')).toHaveCount(0)
  expect(api.seen.every(path => !path.match(/venue\/\d+\//))).toBe(true)
  await button(page, 'Север — учебный зал').click()
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page).toHaveURL(/venueId=1&work=1#\/overview$/)
  expect(api.seen.every(path => !path.includes('orders/45'))).toBe(true)
  expect(api.issues).toEqual([])
})

test('owner start is per venue on a trusted browser, never shadows a link and is ignored on shared devices', async ({ page }) => {
  const api = await staff(page, { owner: true, second: true, trusted: true })
  const open = button(page, 'Открыть рабочий кабинет')
  const pick = page.getByLabel('Выбрать заведение')
  const preference = page.getByLabel('При открытии рабочего кабинета')
  await open.click()
  await expect(page).toHaveURL(/venueId=1&work=1#\/overview$/)
  await pick.selectOption('2')
  await expect(page).toHaveURL(/venueId=2&work=1#\/overview$/)
  await button(page, 'Разделы').click()
  await preference.selectOption('dashboard')
  await expect(page.getByText(/Сохранено в этом браузере/)).toBeVisible()
  await pick.selectOption('1')
  await expect(page).toHaveURL(/venueId=1&work=1#\/overview$/)
  await pick.selectOption('2')
  await expect(page).toHaveURL(/venueId=2&work=1#\/dashboard$/)
  await expect(page.locator('.venue-header h1')).toHaveText('Порт')
  expect(api.proofs).toHaveLength(1)
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('hookah:venue-home:'))
    .map(key => [key, localStorage.getItem(key)]))
  expect(stored).toEqual([[expect.stringMatching(/^hookah:venue-home:[a-f0-9]{64}:2$/), 'dashboard']])
  await page.goto('web.html?work=1&venueId=2#/stats?period=30d')
  await open.click()
  await expect(page.locator('[data-period="30d"]')).toHaveAttribute('aria-pressed', 'true')
  await page.goto(url)
  await page.getByRole('combobox', { name: 'Заведение', exact: true }).selectOption('2')
  await open.click()
  await expect(page).toHaveURL(/venueId=2&work=1#\/dashboard$/)
  api.setTemporary()
  await page.goto(url)
  await page.getByRole('combobox', { name: 'Заведение', exact: true }).selectOption('2')
  await open.click()
  await expect(page).toHaveURL(/venueId=2&work=1#\/overview$/)
  await button(page, 'Разделы').click()
  await expect(preference).toHaveCount(0)
  expect(api.issues).toEqual([])
})

test('personal report carries the selected period through the standard work prompt exactly once', async ({ page }) => {
  const api = await staff(page, { recent: false, owner: true })
  await button(page, '30 дней').click()
  await expect(page.getByText('Выручка по выданным позициям')).toBeVisible()
  expect(api.seen.some(path => path.endsWith('stats/v1'))).toBe(false)
  await button(page, 'Подробный отчёт').click()
  const method = page.locator('.access-choice')
  if (!await method.evaluate((e: HTMLDetailsElement) => e.open)) await method.locator('summary').click()
  await page.getByLabel('Пароль', { exact: true }).fill('test input')
  await page.getByLabel('Код из приложения').fill('010222')
  await button(page, 'Подтвердить вход').click()
  await expect(page.locator('[data-period="30d"]')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Сегодня').first().click()
  expect(api.proofs).toHaveLength(1)
  expect(api.confirmations()).toBe(1)
  expect(api.issues).toEqual([])
})

test('venue menu protects an unfinished form on workplace switch and drops it only after explicit discard', async ({ page }) => {
  const api = await staff(page, { owner: true, second: true, entry: 'web.html?work=1&venueId=1#/menu' })
  await button(page, 'Открыть рабочий кабинет').click()
  await page.locator('.venue-menu-editing > summary').click()
  const init = button(page, 'Добавить стандартные категории')
  await expect(init).toBeVisible()
  expect(api.seen.filter(p => p.endsWith('/bootstrap'))).toEqual([])
  await init.click()
  await expect(init).toBeEnabled()
  expect(api.seen.filter(p => p.endsWith('/bootstrap'))).toHaveLength(1)
  await button(page, 'Добавить категорию').click()
  const input = page.locator('#venue-menu-create-category-form input')
  await input.fill('Проверка Севера')
  const picker = page.getByLabel('Выбрать заведение')
  const prompts: string[] = []
  page.on('dialog', dialog => {
    prompts.push(dialog.message())
    return prompts.length === 1 ? dialog.dismiss() : dialog.accept()
  })
  await picker.selectOption('2')
  await expect(picker).toHaveValue('1')
  await expect(input).toHaveValue('Проверка Севера')
  await picker.selectOption('2')
  await expect(page).toHaveURL(/venueId=2&work=1#\/overview$/)
  await expect(input).toHaveCount(0)
  expect(prompts).toEqual([expect.stringMatching(/без сохранения/), expect.stringMatching(/без сохранения/)])
  expect(api.issues).toEqual([])
})


test('history across venues clears the old workplace and rechecks membership before showing a deep link', async ({ page }) => {
  const api = await staff(page, { owner: true, second: true, trusted: true })
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page).toHaveURL(/venueId=1&work=1#\/overview$/)
  await button(page, 'Разделы').click()
  await page.getByLabel('Выбрать заведение').selectOption('2')
  await expect(page.locator('.venue-header h1')).toHaveText('Порт')
  await expect(page.locator('.venue-overview')).toBeVisible()
  let release!: () => void
  const hold = new Promise<void>(r => { release = r })
  let reads = 0
  await page.route(u => u.pathname === '/api/venue/me', async route => {
    reads++
    await hold
    await route.fulfill({ json: { userId, venues: [{ venueId: 2, venueName: 'Порт', role: 'OWNER',
      venueStatus: 'PUBLISHED', permissions: dashboard.permissions }] } })
  })
  try {
    await page.goBack()
    await expect(page).toHaveURL(/venueId=1&work=1#\/overview$/)
    await expect.poll(() => reads).toBe(1)
    await expect(page.locator('.venue-overview')).toHaveCount(0)
    await expect(page.locator('.venue-header h1')).toHaveText('Панель заведения')
    await expect(page.locator('.venue-select option')).toHaveCount(0)
    await expect(page.locator('.venue-owner-nav')).toBeHidden()
  } finally { release() }
  await expect(page.getByRole('heading', { name: 'Нет доступа к заведению' })).toBeVisible()
  await expect(page.locator('.venue-overview')).toHaveCount(0)
  expect(reads).toBe(1)
  expect(api.proofs).toHaveLength(1)
  expect(api.issues).toEqual([])
})

test('personal report passes the complete local interval to the working report', async ({ page }) => {
  const reports: URL[] = []
  page.on('request', req => {
    const url = new URL(req.url())
    if (url.pathname.endsWith('/stats/v1')) reports.push(url)
  })
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await staff(page, { owner: true, calendar: true })
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/stats?period=7d', async r => {
    await blocked
    await r.fallback()
  })
  await button(page, '7 дней').click()
  await expect(button(page, 'Подробный отчёт')).toBeDisabled()
  await expect(button(page, 'Открыть рабочий кабинет')).toBeEnabled()
  release()
  await expect(page.getByText(/22 декабря.*29 декабря/)).toBeVisible()
  const revenue = page.getByText('Выручка по выданным позициям')
  await expect(revenue).toBeInViewport()
  await expect(button(page, 'Выйти из аккаунта в этом браузере')).toBeVisible()
  await expect(button(page, 'Способы входа и устройства')).toBeVisible()
  expect(reports).toEqual([])
  await button(page, 'Подробный отчёт').click()
  await expect(page.getByLabel('Начало периода')).toHaveValue('2026-12-22')
  await expect(page.getByLabel('Окончание периода (включительно)')).toHaveValue('2026-12-29')
  await expect.poll(() => reports.at(-1)?.searchParams.get('to')).toBe('2026-12-30')
  expect(reports.at(-1)?.searchParams.get('from')).toBe('2026-12-22')
  expect(api.issues).toEqual([])
})

test('venue menu protects native back without Navigation API and accepts a single discard', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { configurable: true, value: undefined }))
  const api = await staff(page, { owner: true, trusted: true })
  await button(page, 'Открыть рабочий кабинет').click()
  await button(page, 'Разделы').click()
  await page.locator('[data-nav-route="menu"]:visible, a[href="#/menu"]:visible').click()
  await page.locator('.venue-menu-editing > summary').click()
  await button(page, 'Добавить категорию').click()
  const input = page.locator('#venue-menu-create-category-form input')
  await input.fill('Категория Севера')
  const prompts: string[] = []
  page.on('dialog', dialog => {
    prompts.push(dialog.message())
    return prompts.length === 1 ? dialog.dismiss() : dialog.accept()
  })
  await page.goBack()
  await expect.poll(() => prompts.length).toBe(1)
  await expect(page).toHaveURL(/#\/menu$/)
  await expect(input).toHaveValue('Категория Севера')
  await page.goBack()
  await expect(page).toHaveURL(/#\/more$/)
  await expect(input).toHaveCount(0)
  expect(prompts).toEqual([expect.stringMatching(/без сохранения/), expect.stringMatching(/без сохранения/)])
  expect(api.issues).toEqual([])
})

test('a pending work link survives a venue notification refresh before entry', async ({ page }) => {
  await page.clock.install()
  const api = await staff(page, { owner: true, calendar: true, entry: 'web.html?work=1&venueId=1#/calls?callVenue=1&callId=7' })
  const open = button(page, 'Открыть рабочий кабинет')
  await expect(open).toBeVisible()
  const first = await open.elementHandle()
  await page.route('**/api/venue/me', r => r.fulfill({ json: {
    userId, venues: [{ venueId: 1, role: 'OWNER', venueName: 'Север — учебный зал',
      teamScheduleModuleEnabled: false, permissions: dashboard.permissions,
      duty: { mode: 'FREE', canWork: true, canRead: true, active: false, alerts: true, start: 'FREE',
        version: '1', zone: 'Europe/Moscow', openDisputes: 2 } }]
  } }))
  await page.clock.fastForward(16000)
  await expect.poll(() => first!.evaluate(el => el.isConnected)).toBe(false)
  await expect(page.getByText(/После входа проверим доступ к разделу/)).toBeVisible()
  await open.click()
  await expect(page).toHaveURL(/venueId=1&work=1#\/calls\?callVenue=1&callId=7$/)
  expect(api.proofs).toHaveLength(1)
})

test('venue menu never reuses permission to leave from a modified event link click', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await staff(page, { owner: true, entry: 'web.html?work=1&venueId=1#/menu' })
  await button(page, 'Открыть рабочий кабинет').click()
  const alerts = page.locator('.venue-alert-launcher')
  await alerts.click()
  const call = page.locator('.venue-alert-list a[href^="#/calls"]').first()
  await expect(call).toBeVisible()
  // Model Cmd/Ctrl+click while preventing the unrelated tab itself from being launched.
  await page.evaluate(() => window.addEventListener('click', e => e.preventDefault(), { once: true }))
  await call.dispatchEvent('click', { metaKey: true, button: 0, cancelable: true, bubbles: true })
  await expect(page.getByRole('dialog', { name: 'Задачи заведения' })).toBeHidden()
  await expect(page).toHaveURL(/#\/menu/)
  await page.locator('.venue-menu-editing > summary').click()
  await button(page, 'Добавить категорию').click()
  const input = page.locator('#venue-menu-create-category-form input')
  await input.fill('Чай')
  await alerts.click()
  let prompts = 0
  page.on('dialog', async dialog => {
    expect(dialog.message()).toMatch(/без сохранения/)
    prompts++
    await dialog.dismiss()
  })
  await call.click()
  await expect(input).toHaveValue('Чай')
  expect(prompts).toBe(1)
})
