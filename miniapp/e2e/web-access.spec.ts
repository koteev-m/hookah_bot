import { test, expect, type Page } from '@playwright/test'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const deviceId = '057219bd-07ed-4537-85f8-58f242c72911'
const userId = 9007199254740990
const url = 'web.html#/venue'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const now = () => Math.floor(Date.now() / 1000)

// Synthetic responses exercise browser races. The real TLS/DB run is recorded separately.
async function staff(page: Page, options: { recent?: boolean; drop?: boolean; staff?: boolean } = {}) {
  const identity = { userId, deviceId, trusted: false, expiresAt: now() + 3600, token: 'personal-only-fixture',
    tokenExpiresAt: now() + 600, confirmedUntil: options.recent === false ? 0 : now() + 300 }
  const venue = { venueId: 1, venueName: 'Север — учебный зал', role: options.staff ? 'STAFF' : 'MANAGER',
    permissions: options.staff ? ['STAFF_SCHEDULE_VIEW_OWN'] : dashboard.permissions, teamScheduleModuleEnabled: false }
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
    if (headers['x-ht-web'] !== '1' || (path !== '/api/auth/web/session' && headers['x-ht-device'] !== deviceId)) issues.push(path)
    seen.push(path)
    if (path === '/api/auth/web/session') {
      if (!headers['x-ht-device']) working = false
      return revoked ? reject(401) : json(identity)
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
    if (path === '/api/venue/me') return json({ userId, venues: [venue] })
    if (path === '/api/venue/1/stats') {
      if (deny) return reject(deny)
      return json({ venueId: 1, period: new URL(req.url()).searchParams.get('period'), currency: 'RUB',
        revenueMinor: 210000, ordersCount: 3, averageCheckMinor: 70000, discountMinor: 2000 })
    }
    if (!working) issues.push('personal grant ' + path)
    if (path === '/api/venue/1/dashboard') return json({ ...dashboard, role: venue.role, userId })
    return json({ items: [], count: 0 })
  })
  await page.goto(url)
  await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  return { seen, proofs, issues, confirmations: () => confirmations, deny: (code: number) => { deny = code }, revoke: () => { revoked = true } }
}

test('browser personal access never opens work on discovery or reload and respects disabled schedules', async ({ page }) => {
  const api = await staff(page, { staff: true })
  await expect(page.getByText(/График отключён/)).toBeVisible()
  await expect(page.getByText('Статистика')).toHaveCount(0)
  await page.reload()
  await expect(button(page, 'Открыть рабочий кабинет')).toBeVisible()
  expect(api.proofs).toHaveLength(0)
  await button(page, 'Открыть рабочий кабинет').click()
  await expect(page.locator('.work-account')).toBeVisible()
  expect(api.proofs).toHaveLength(1)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Личный кабинет' })).toBeVisible()
  await expect(page.getByText(/График отключён/)).toBeVisible()
  expect(api.proofs).toHaveLength(1)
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
  await button(page, 'Завершить работу').click()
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
    await expect(page.getByRole('heading', { name: code === 401 ? 'Кабинет заведения' : 'Доступ изменился' })).toBeVisible()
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
  await expect(button(page, 'Вход и устройства')).toBeVisible()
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
  await button(other, 'Выйти и сменить аккаунт').click()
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
  await expect(button(page, 'Личный кабинет')).toBeVisible()
  expect(refused).toBe(1)
  expect(api.seen.filter(p => p.endsWith('/session'))).toHaveLength(3)
  await button(page, 'Выйти').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(refused).toBe(1)
})

test('browser logout keeps a retry control throughout Retry-After', async ({ page }) => {
  await page.clock.install()
  const api = await staff(page)
  await page.route('**/api/auth/web/devices', route => route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, json: {} }))
  await page.reload()
  await button(page, 'Выйти').click()
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  expect(api.seen.filter(p => p.endsWith('/logout'))).toHaveLength(0)
  await page.clock.fastForward(31000)
  await button(page, 'Повторить выход с устройства').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(api.seen.filter(p => p.endsWith('/logout'))).toHaveLength(1)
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
  }, userId)
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route('**/api/auth/web/telegram', route => route.fulfill({ json: { userId, deviceId, trusted: false,
    token: 'personal-only-fixture', expiresAt: now() + 3600, tokenExpiresAt: now() + 600, confirmedUntil: now() + 300 } }))
  await page.route('**/api/auth/web/devices', route => route.fulfill({ json: { devices: [], login: 'test.user', passkeyIds: [] } }))
  await page.route('**/api/auth/web/codes', async route => {
    await page.evaluate(() => (window as any).changeTestLaunch())
    await route.fulfill({ json: { recoveryCodes: ['never render this'] } })
  })
  await page.goto('./?mode=venue')
  await button(page, 'Подключить вход').click()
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
  await button(page, 'Вход и устройства').click()
  await button(page, 'Выйти на всех устройствах').click()
  await button(page, 'Выйти везде').click()
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  await page.clock.fastForward(16000)
  await button(page, 'Повторить выход на всех устройствах').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(attempts).toBe(2)
  expect(api.seen.filter(p => p.endsWith('/logout'))).toHaveLength(0)
})

test('browser obscures stale personal data through offline resume and checks the same device', async ({ page }) => {
  const api = await staff(page)
  await expect(page.getByText('Выручка')).toBeVisible()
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
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText('Выручка')).toBeVisible()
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
