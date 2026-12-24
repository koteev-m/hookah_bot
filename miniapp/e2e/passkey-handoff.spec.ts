import { expect, test, type Page } from '@playwright/test'

const attempt = '6b616e61-3b36-4e0a-992a-8577cf203346'
const external = 'web.html#/connect/' + attempt
const user = 42
const code = '048213'
const path = '**/api/auth/web/**'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const state = (state: string) => ({
  state, expiresAt: Math.floor(Date.now() / 1000) + 180,
  ...(state === 'MATCH' || state === 'APPROVED' ? { code, browser: 'Firefox · Android' } : {})
})

async function telegram(page: Page) {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.addInitScript(id => {
    if (!sessionStorage.getItem('syntheticLaunch')) {
      localStorage.setItem('ht-connect-browser:' + id, String(Date.now() + 60000))
      sessionStorage.setItem('syntheticLaunch', '1')
    }
    const app = {
      initData: 'signed-synthetic', initDataUnsafe: { user: { id } }, ready() {}, expand() {},
      openLink(url: string) { Object.assign(window, { opened: url }) }
    }
    Object.assign(window, { Telegram: { WebApp: app } })
  }, user)
  await page.goto('./?mode=venue')
  await expect(button(page, 'Способы входа и устройства')).toBeVisible()
  await button(page, 'Создать ключ в браузере').click()
}

async function authenticator(page: Page, missing = false) {
  await page.addInitScript(missing => {
    class Key {
      static parseCreationOptionsFromJSON() { return {} }
      getClientExtensionResults() { return {} }
      toJSON() { return { id: 'synthetic-key' } }
    }
    Object.defineProperty(window, 'PublicKeyCredential', { value: Key })
    Object.defineProperty(navigator, 'credentials', { value: {
      get: async () => null, create: missing ? undefined : async () => new Key()
    } })
  }, missing)
}

test('Telegram opens only a public selector, resumes and approves the matching browser explicitly', async ({ page }) => {
  let stage = 'WAITING'
  let id = ''
  const calls: string[] = []
  await page.route(path, route => {
    const req = route.request()
    const action = req.url().split('/').pop()!
    calls.push(action)
    const payload = req.postDataJSON()
    expect(req.headers()['x-ht-web']).toBe('1')
    if (action === 'create') id = payload.attempt
    expect(payload).toEqual({ attempt: id, initData: 'signed-synthetic', ...(action === 'approve' ? { code } : {}) })
    if (action === 'approve') stage = 'APPROVED'
    return route.fulfill({ json: state(stage) })
  })
  await page.setViewportSize({ width: 320, height: 640 })
  await telegram(page)
  await button(page, 'Открыть браузер').click()
  const opened = await page.evaluate(() => (window as any).opened)
  expect(id).toMatch(/^[a-f0-9-]{36}$/)
  expect(opened).toBe(new URL('/miniapp/web.html#/connect/' + id, page.url()).href)
  stage = 'MATCH'
  await page.reload()
  await expect(page.locator('[data-handoff-code]')).toHaveText(code)
  await expect(page.getByText('Firefox · Android')).toBeVisible()
  expect(calls.filter(x => x === 'create')).toHaveLength(1)
  expect(calls).not.toContain('approve')
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toMatch(/signed-synthetic|048213/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await button(page, 'Коды совпадают, подтверждаю').click()
  await expect(page.getByRole('heading', { name: 'Вернитесь в браузер' })).toBeVisible()
  await expect(page.getByText('Ключ доступа создан')).toHaveCount(0)
  stage = 'DONE'
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(page.getByRole('heading', { name: 'Ключ доступа создан' })).toBeVisible()
  expect(calls.filter(x => x === 'approve')).toHaveLength(1)
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(id)
})

test('Telegram cancels during a pending status request without a late code reappearing', async ({ page }) => {
  let resolve!: () => void
  const pending = new Promise<void>(r => { resolve = r })
  let stalled!: () => void
  const checking = new Promise<void>(r => { stalled = r })
  await page.route(path, async route => {
    const url = route.request().url()
    if (url.endsWith('/status')) {
      stalled()
      await pending
      return route.fulfill({ json: state('MATCH') }).catch(() => {})
    }
    return route.fulfill({ json: state(url.endsWith('/cancel') ? 'CANCELLED' : 'WAITING') })
  })
  await telegram(page)
  await button(page, 'Проверить состояние').click()
  await checking
  await button(page, 'Отменить подключение').click()
  await expect(page.getByText('Подключение отменено')).toBeVisible()
  resolve()
  await expect(page.locator('[data-handoff-code]')).toHaveCount(0)
})

test('changed Telegram user cannot approve a stale connection', async ({ page }) => {
  let approvals = 0
  await page.route(path, route => {
    if (route.request().url().endsWith('/approve')) approvals++
    return route.fulfill({ json: state('MATCH') })
  })
  await telegram(page)
  await expect(page.locator('[data-handoff-code]')).toHaveText(code)
  await page.evaluate(() => { (window as any).Telegram.WebApp.initData = 'new-launch' })
  await button(page, 'Коды совпадают, подтверждаю').click()
  await expect(page.getByText(/Аккаунт изменился/)).toBeVisible()
  await expect(page.locator('[data-handoff-code]')).toHaveCount(0)
  expect(approvals).toBe(0)
})

for (const drop of [true, false]) {
  test('browser preview never binds and finish requires a server receipt, response lost ' + drop, async ({ page }) => {
    await authenticator(page)
    await page.setViewportSize({ width: 390, height: 844 })
    let stage = 'WAITING'
    const calls: string[] = []
    await page.route(path, route => {
      const req = route.request()
      const action = req.url().split('/').pop()!
      calls.push(action)
      const payload = req.postDataJSON()
      expect(req.method()).toBe('POST')
      expect(req.headers()['x-ht-web']).toBe('1')
      expect(payload.initData).toBeUndefined()
      if (action === 'prepare') {
        expect(payload).toEqual({})
        return route.fulfill({ json: { ok: true } })
      }
      expect(payload.attempt).toBe(attempt)
      if (action === 'claim') stage = 'MATCH'
      if (action === 'start') return route.fulfill({ json: { challenge: 'synthetic-proof', publicKey: { user: {} } } })
      if (action === 'finish') {
        expect(payload).toEqual({ attempt, challenge: 'synthetic-proof', credential: { id: 'synthetic-key' } })
        stage = 'DONE'
        if (drop) return route.abort()
        return route.fulfill({ json: { ...state(stage), recoveryCodes: ['synthetic-recovery'] } })
      }
      return route.fulfill({ json: state(stage) })
    })
    await page.goto(external)
    await expect(button(page, 'Продолжить в этом браузере')).toBeVisible()
    await page.reload()
    await expect(button(page, 'Продолжить в этом браузере')).toBeVisible()
    expect(calls.every(x => x === 'check')).toBe(true)
    await button(page, 'Продолжить в этом браузере').click()
    await expect(page.locator('[data-handoff-code]')).toHaveText(code)
    stage = 'APPROVED'
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await button(page, 'Создать ключ доступа').click()
    if (drop) {
      await expect(page.getByText(/Результат не подтверждён/)).toBeVisible()
      await expect(page.getByText('Ключ доступа создан')).toHaveCount(0)
      await page.reload()
      await expect(page.getByText(/выпустите новые/)).toBeVisible()
    } else {
      await expect(page.getByText('synthetic-recovery')).toBeVisible()
      expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain('synthetic-recovery')
      await button(page, 'Коды сохранены').click()
      await expect(page.getByText('synthetic-recovery')).toHaveCount(0)
    }
    await expect(page.getByRole('heading', { name: 'Ключ доступа создан' })).toBeVisible()
    await expect(button(page, 'Перейти ко входу')).toBeVisible()
    expect(calls.filter(x => x !== 'check')).toEqual(['prepare', 'claim', 'start', 'finish'])
  })
}

test('a browser without key creation can transfer the link before binding or use the password alternative', async ({ page }) => {
  await authenticator(page, true)
  const calls: string[] = []
  await page.route(path, route => { calls.push(route.request().url()); return route.fulfill({ json: state('WAITING') }) })
  await page.goto(external)
  await expect(page.getByText(/настройте пароль и коды в Telegram/)).toBeVisible()
  await expect(button(page, 'Продолжить в этом браузере')).toHaveCount(0)
  await page.locator('summary').click()
  await expect(page.locator('code')).toHaveText(page.url())
  expect(calls.every(url => url.endsWith('/check'))).toBe(true)
})

for (const [reason, text] of [
  ['HANDOFF_EXPIRED', 'Срок ссылки истёк'], ['HANDOFF_ACCOUNT', 'В браузере открыт другой аккаунт'],
  ['HANDOFF_TAKEN', 'Подключение начато в другом браузере'], ['HANDOFF_PROTECTED', 'У вас уже есть способ входа']
] as const) {
  test('a blocked link never opens an account or key registration ' + reason, async ({ page }) => {
    const calls: string[] = []
    await page.route(path, route => {
      calls.push(route.request().url())
      return route.fulfill({ status: reason === 'HANDOFF_EXPIRED' ? 410 : 409, json: { code: reason } })
    })
    await page.goto(external)
    await expect(page.getByText(text, { exact: false })).toBeVisible()
    await expect(button(page, 'Создать ключ доступа')).toHaveCount(0)
    await expect(page.locator('[data-handoff-code]')).toHaveCount(0)
    expect(calls.every(url => url.endsWith('/check'))).toBe(true)
  })
}

test('another tab ending access clears codes and blocks late handoff responses', async ({ page }) => {
  await page.route(path, route => route.fulfill({ json: state('MATCH') }))
  await page.goto(external)
  await expect(page.locator('[data-handoff-code]')).toHaveText(code)
  await page.evaluate(() => {
    localStorage.setItem('ht-web-logout-v1', 'login')
    window.dispatchEvent(new StorageEvent('storage', { key: 'ht-web-logout-v1' }))
  })
  await expect(page.getByText(/В другой вкладке изменился аккаунт/)).toBeVisible()
  await expect(page.locator('[data-handoff-code]')).toHaveCount(0)
})

for (const delayed of [false, true]) {
  test('pagehide erases one-time codes even across a late receipt ' + delayed, async ({ page }) => {
    await authenticator(page)
    let finish!: () => void
    const response = new Promise<void>(resolve => { finish = resolve })
    await page.route(path, async route => {
      if (route.request().url().endsWith('/start')) {
        return route.fulfill({ json: { challenge: 'test', publicKey: { user: {} } } })
      }
      if (route.request().url().endsWith('/finish')) {
        if (delayed) await response
        return route.fulfill({ json: { ...state('DONE'), recoveryCodes: ['single-use-test'] } })
      }
      return route.fulfill({ json: state('APPROVED') })
    })
    await page.goto(external)
    const pending = page.waitForRequest('**/api/auth/web/handoff/finish')
    await button(page, 'Создать ключ доступа').click()
    await pending
    if (!delayed) await expect(page.getByText('single-use-test')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
    finish()
    await expect(page.getByRole('heading', { includeHidden: true }).first()).toHaveText('Ключ доступа создан')
    await expect(page.getByText('single-use-test')).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
    await expect(page.getByText(/выпустите новые/)).toBeVisible()
    await expect(page.getByText('single-use-test')).toHaveCount(0)
  })
}

test('throttled status never blocks an explicit cancellation', async ({ page }) => {
  const calls: string[] = []
  await page.route(path, route => {
    const action = route.request().url().split('/').pop()!
    calls.push(action)
    if (action === 'status') return route.fulfill({ status: 429, headers: { 'Retry-After': '30' }, json: {} })
    return route.fulfill({ json: state(action === 'cancel' ? 'CANCELLED' : 'WAITING') })
  })
  await telegram(page)
  await button(page, 'Проверить состояние').click()
  await expect(page.getByText(/Слишком много попыток/)).toBeVisible()
  await button(page, 'Отменить подключение').click()
  await expect.poll(() => calls, { timeout: 1600 }).toEqual(['create', 'status', 'cancel'])
  await expect(page.getByText('Подключение отменено')).toBeVisible()
})

test('another account offers only a safe check and handoff exits never discover personal sessions', async ({ page }) => {
  const calls: string[] = []
  await page.route(path, route => {
    calls.push(route.request().url().split('/').pop()!)
    if (calls.length === 1) return route.fulfill({ status: 409, json: { code: 'HANDOFF_ACCOUNT' } })
    return route.fulfill({ status: 410, json: { code: 'HANDOFF_EXPIRED' } })
  })
  await page.goto(external)
  await expect(page.getByText(/В браузере открыт другой аккаунт/)).toBeVisible()
  await expect(button(page, 'Перейти ко входу')).toHaveCount(0)
  await button(page, 'Проверить снова').click()
  await expect(page.getByText(/Срок ссылки истёк/)).toBeVisible()
  await page.route('**/api/auth/web/identity/options', route => {
    const request = route.request()
    expect(request.headers()['x-ht-device']).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    expect(request.postDataJSON()).toEqual({})
    return route.fulfill({ json: { methods: [] } })
  })
  // Only anonymous, non-confirming options are allowed on the explicit login page.
  await page.route('**/api/auth/web/passkey/start', route => {
    const request = route.request()
    expect(request.headers()['x-ht-web']).toBe('1')
    expect(request.headers()['x-ht-device']).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    expect(request.postDataJSON()).toEqual({ confirm: false })
    return route.fulfill({ json: { challenge: 'fixture', publicKey: { challenge: 'AQID', userVerification: 'required' } } })
  })
  await button(page, 'Перейти ко входу').click()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
  expect(calls).toEqual(['check', 'check'])
})
