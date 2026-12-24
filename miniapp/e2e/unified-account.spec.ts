import { expect, test, type Page } from '@playwright/test'

const account = 'web.html#/account'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const id = '057219bd-07ed-4537-85f8-58f242c72911'
const userId = 4503599627370678

async function profile(page: Page, methods: string[], authenticated = false, displayName?: string) {
  const now = Math.floor(Date.now() / 1000)
  const session = { userId, displayName, deviceId: id, trusted: false, expiresAt: now + 3000, token: 'personal-fixture',
    tokenExpiresAt: now + 600, confirmedUntil: authenticated ? now + 300 : 0, guestOnly: !authenticated, hasVenue: false }
  let loggedIn = authenticated
  const errors: string[] = []
  const calls: string[] = []
  let originalProof = ''
  page.on('pageerror', error => errors.push(error.name))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace('/api/auth/web/', '')
    const data = req.postDataJSON()
    calls.push(path)
    const reply = (json: object, status = 200) => route.fulfill({ json, status })
    if (req.method() !== 'POST' || req.headers()['x-ht-web'] !== '1') errors.push('source')
    if (path === 'session') return loggedIn ? reply(session) : reply({}, 401)
    if (path === 'passkey/start') {
      if (loggedIn || req.headers()['x-ht-device'] || data.confirm !== false) errors.push('unexpected key confirmation')
      return reply({ challenge: 'fixture', publicKey: { challenge: 'AQID', userVerification: 'required' } })
    }
    if (path === 'identity/options') return reply({ methods })
    if (path === 'identity/start') {
      if (data.destination !== '+12025550125' || data.via !== 'LOGIN' || data.method !== 'PHONE') errors.push('target')
      originalProof = data.initialProof
      if (!/^[A-Za-z0-9_-]{43}$/.test(originalProof)) errors.push('proof')
      return reply({ challenge: 'synthetic' })
    }
    if (path === 'identity/finish') {
      if (data.initialProof !== originalProof || data.challenge !== 'synthetic' || data.code !== '12345678') errors.push('confirm')
      loggedIn = true
      return reply(session)
    }
    if (!loggedIn || req.headers()['x-ht-device'] !== id) errors.push('device')
    if (path === 'identity/profile') return reply({ userId, guestOnly: session.guestOnly, canEnroll: false,
      connected: [], telegram: false, canBind: authenticated, bookings: [], visits: [{ venue: 'Мой визит', time: now }], orders: [{ venue: 'Тестовый зал', time: now }] })
    if (path === 'devices') return reply({ passkeyIds: ['example'], devices: [] })
    if (path === 'identity/telegram') return reply({ url: 'https://t.me/example_bot?start=bind_public', attempt: 'public', expires: now + 180 })
    if (path === 'identity/bind') {
      if (data.attempt !== 'public' || data.code !== '12345678') errors.push('bind')
      return reply({ code: 'PROFILES_SEPARATE' }, 409)
    }
    if (path === 'logout') {
      loggedIn = false
      return reply({ ok: true })
    }
    errors.push(path)
    return reply({}, 403)
  })
  return { calls, errors }
}

for (const width of [320, 390, 820, 1366]) {
  test('telephone sign-in gives guest-only history without staff discovery ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 390 ? 820 : 650 })
    await page.emulateMedia({ colorScheme: width === 320 || width === 820 ? 'dark' : 'light' })
    const fixture = await profile(page, ['PHONE', 'EMAIL', 'YANDEX'], false, width === 320 ? '   ' : 'Ирина')
    await page.goto(account)
    await expect(button(page, 'Телефон')).toBeVisible()
    await expect(button(page, 'Электронная почта')).toBeVisible()
    await expect(button(page, 'Яндекс ID')).toBeVisible()
    await expect(button(page, 'Telegram')).toHaveCount(0)
    await button(page, 'Телефон').click()
    await page.getByLabel('Номер с кодом страны').fill('+12025550125')
    await button(page, 'Получить код').click()
    const otp = page.getByLabel('Код из сообщения')
    await expect(otp).toHaveAttribute('inputmode', 'numeric')
    await page.setViewportSize({ width, height: 375 })
    await otp.fill('12345678')
    await button(page, 'Подтвердить').click()
    await expect(page.locator('.access-actor')).toHaveText(width === 320 ? 'Мой аккаунт' : 'Ирина')
    await expect(page.locator('body')).not.toContainText(String(userId))
    await page.getByText('Последние заказы', { exact: true }).click()
    await expect(page.getByText(/Тестовый зал/)).toBeVisible()
    await page.getByText('Сохранённые визиты', { exact: true }).click()
    await expect(page.getByText(/Мой визит/)).toBeVisible()
    await expect(button(page, 'Открыть рабочий кабинет')).toHaveCount(0)
    await expect(button(page, 'Способы входа и устройства')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.reload()
    await expect(page.getByText('Моя история')).toBeVisible()
    await button(page, 'Выйти из аккаунта в этом браузере').click()
    await expect(page.getByText('Моя история')).toHaveCount(0)
    await expect(page.locator('.access-actor')).toHaveCount(0)
    await expect(page.getByText('Ирина')).toHaveCount(0)
    await expect(button(page, 'Телефон')).toBeVisible()
    expect(fixture.calls.filter(a => a === 'identity/finish')).toHaveLength(1)
    expect(fixture.errors).toEqual([])
  })
}

test('a conflict after explicit Telegram confirmation never displays success or merges', async ({ page }) => {
  const fixture = await profile(page, [], true)
  await page.goto(account)
  await button(page, 'Способы входа и устройства').click()
  await button(page, 'Подключить Telegram').click()
  await expect(page.getByRole('link', { name: 'Открыть бота в Telegram' })).toHaveAttribute('rel', /noopener/)
  await page.getByLabel('Код из вашего Telegram').fill('12345678')
  await button(page, 'Подтвердить').click()
  await expect(page.getByText(/Профили остаются раздельными/)).toBeVisible()
  await expect(page.getByText('Telegram подключён')).toHaveCount(0)
  expect(fixture.calls.filter(path => path === 'identity/bind')).toHaveLength(1)
  expect(fixture.errors).toEqual([])
})

test('unconfigured providers and an unrequested provider callback cannot start a session', async ({ page }) => {
  const fixture = await profile(page, [])
  await page.goto('web.html?state=' + 'a'.repeat(43) + '&code=unused')
  await expect(page.getByText(/Вернитесь на вкладку/)).toBeVisible()
  expect(new URL(page.url()).search).toBe('')
  expect(fixture.calls).toEqual([])
  await page.goto(account)
  await expect(page.getByText('Создать личный аккаунт')).toBeVisible()
  for (const method of ['Телефон', 'Электронная почта', 'Яндекс ID', 'Telegram']) {
    await expect(button(page, method)).toHaveCount(0)
  }
  expect(fixture.errors).toEqual([])
})
