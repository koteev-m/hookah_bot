import { expect, test, type Page } from '@playwright/test'
import qr from './fixtures/table-qr.json' with { type: 'json' }

const path = 'table.html#' + qr.tableToken
const drinks = [
  { id: 11, name: 'Клюквенный морс', description: 'Домашний морс из северных ягод', priceMinor: 20000, currency: 'RUB', isAvailable: true },
  { id: 12, name: 'Жасминовый чай', description: 'Зелёный чай с цветками жасмина', priceMinor: 45000, currency: 'RUB', isAvailable: true,
    options: [{ id: 21, name: 'Чайник 600 мл', priceDeltaMinor: 0 }, { id: 22, name: 'Чайник 1 л', priceDeltaMinor: 15000 }] },
  { id: 13, name: 'Лимонад с мятой и лаймом', priceMinor: 35000, currency: 'RUB', isAvailable: true }
]
async function fixture(page: Page) {
  const requests: string[] = []
  const state = { direct: true, revoked: false, fail: false, soldOut: false, requests }
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.hostname !== '127.0.0.1') {
      requests.push('external')
      return route.abort()
    }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    requests.push(request.method() + ' ' + url.pathname)
    expect(request.headers().authorization).toBeUndefined()
    expect(request.headers().cookie).toBeUndefined()
    expect(url.search).toBe('')
    const pointer = request.headers()['x-table-token']
    if (state.revoked || ![qr.tableToken, 'second'].includes(pointer)) return route.fulfill({ status: 404 })
    if (state.fail) return route.fulfill({ status: 503 })
    const table = {
      venueName: 'Микс', tableNumber: pointer === 'second' ? 106 : 105, botUsername: qr.botUsername, direct: state.direct
    }
    if (url.pathname === '/api/public/table') return route.fulfill({ json: table })
    expect(url.pathname).toBe('/api/public/table/menu')
    return route.fulfill({ json: { table, menu: { venueId: 1, categories: [
      { id: 1, name: 'Напитки', categoryType: 'DRINK', items: state.soldOut ? drinks.slice(1) : drinks },
      { id: 2, name: 'Десерты', items: [{ ...drinks[0], id: 14, name: 'Медовик', description: 'С карамелью' }] }
    ] } } })
  })
  return state
}
const byName = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

for (const [width, height] of [[320, 540], [390, 844], [768, 1024], [1366, 850]]) {
  for (const tone of ['light', 'dark'] as const) {
    test('public table offline Telegram choice menu and cart ' + width + ' ' + tone, async ({ page, browserName }) => {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: tone })
      const state = await fixture(page)
      const capture = async (screen: string) => {
        await fits(page)
        if (process.env.HT_QR_SHOTS) await page.screenshot({
          path: process.env.HT_QR_SHOTS + '/' + [browserName, width, tone, screen].join('-') + '.png', scale: 'css'
        })
      }
      await page.goto(path)
      await expect(page.getByRole('heading', { name: 'Где открыть меню?' })).toBeVisible()
      expect(state.requests).toEqual(['GET /api/public/table'])
      await expect(page.getByText('Стол №105')).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', tone)
      await expect(page.getByRole('link', { name: 'В Telegram' })).toHaveAttribute('href',
        'https://t.me/' + qr.botUsername + '?startapp=' + qr.tableToken)
      await capture('choice')
      await byName(page, 'В браузере').click()
      await byName(page, 'Добавить').first().click()
      await capture('menu')
      await byName(page, 'Выбрать').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByRole('button', { name: /Добавить/ })).toBeDisabled()
      await dialog.getByRole('radio', { name: /Чайник 1 л/ }).check()
      await capture('option')
      await dialog.getByRole('button', { name: /Добавить.*600/ }).click()
      await byName(page, 'Десерты').click()
      await expect(page.getByText('Медовик')).toBeVisible()
      await byName(page, 'Напитки').click()
      await expect(page.locator('.table-basket')).toContainText('800,00')
      await page.locator('.table-basket').click()
      await expect(page.getByText('Заказ ещё не отправлен')).toBeVisible()
      await capture('cart')
      await page.getByRole('button', { name: /Увеличить.*морс/ }).click()
      await expect(page.locator('.table-total')).toContainText(/1\s000,00/)
      await byName(page, 'К меню').click()
      await expect(page.locator('.table-basket')).toContainText('Корзина (3)')
      expect(state.requests.every(r => /^GET \/api\/public\/table(\/menu)?$/.test(r))).toBe(true)
      expect(await page.evaluate(() => [localStorage.length, ...Object.keys(sessionStorage)])).toEqual([0, 'hookah.table.browser.v1'])
      await page.reload()
      await expect(page.locator('.table-basket')).toContainText('Корзина (3)')
      await page.locator('.table-basket').click()
      await expect(page.locator('.table-total')).toContainText(/1\s000,00/)
      await expect(byName(page, 'Получить код для сотрудника')).toBeVisible()
      await expect(byName(page, 'Отправить')).toHaveCount(0)
    })
  }
}

test('public table retry does not grant checkout and revocation clears the draft', async ({ page }) => {
  const state = await fixture(page)
  await page.goto(path)
  await byName(page, 'В браузере').click()
  await byName(page, 'Добавить').first().click()
  state.fail = true
  await page.locator('.table-basket').click()
  state.fail = false
  await byName(page, 'Повторить').click()
  await expect(page.locator('.table-line')).toHaveCount(1)
  state.soldOut = true
  await byName(page, 'К меню').click()
  await expect(page.locator('.table-basket')).toContainText('Проверьте позиции')
  state.revoked = true
  await page.locator('.table-basket').click()
  await expect(page.getByText(/QR-код недоступен/)).toBeVisible()
  await expect(page.getByText('Клюквенный морс')).toHaveCount(0)
  state.revoked = state.soldOut = false
  await page.goBack()
  await expect(byName(page, 'Выбрать')).toBeVisible()
  await expect(page.locator('.table-basket')).toBeHidden()
})

test('public table changed pointer and reload do not inherit another company', async ({ page }) => {
  const state = await fixture(page)
  state.direct = false
  await page.goto(path)
  await expect(page.getByRole('link', { name: 'В Telegram' })).toHaveAttribute('href', qr.qrText)
  await byName(page, 'В браузере').click()
  await byName(page, 'Добавить').first().click()
  await page.evaluate(() => { location.hash = 'second' })
  await expect(page.getByText('Стол №106')).toBeVisible()
  await byName(page, 'В браузере').click()
  await expect(byName(page, 'Выбрать')).toBeVisible()
  await expect(page.locator('.table-basket')).toBeHidden()
  await byName(page, 'Добавить').first().click()
  await page.reload()
  await expect(page.getByText('Стол №106')).toBeVisible()
  await expect(page.locator('.table-basket')).toContainText('Корзина (1)')
  await page.goto(path)
  await byName(page, 'В браузере').click()
  await expect(byName(page, 'Выбрать')).toBeVisible()
  await expect(page.locator('.table-basket')).toBeHidden()
})

test('public table keeps its bot fallback after a failed app switch, until a different QR opens', async ({ page }) => {
  const state = await fixture(page)
  await page.goto(path)
  await page.evaluate(() => document.addEventListener('click', e => {
    if (e.target instanceof HTMLAnchorElement) e.preventDefault()
  }))
  const fallback = page.getByRole('link', { name: 'Открыть бота' })
  await expect(fallback).toHaveCount(0)
  await page.getByRole('link', { name: 'В Telegram' }).click()
  await expect(fallback).toHaveAttribute('href', qr.qrText)
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(fallback).toHaveAttribute('href', qr.qrText)
  await byName(page, 'В браузере').click()
  await byName(page, 'Добавить').first().click()
  await page.locator('.table-basket').click()
  await expect(fallback).toHaveAttribute('href', qr.qrText)
  await page.evaluate(() => { location.hash = 'second' })
  await expect(page.getByText('Стол №106')).toBeVisible()
  await expect(fallback).toHaveCount(0)
  expect(state.requests).not.toContain('external')
})

for (const change of ['after check', 'move before check', 'new QR before check']) test(
  'a confirmed browser keeps its draft across reconfirmation, old history and a second tab · ' + change, async ({ page }) => {
  const state = await fixture(page)
  let starts = 0
  await page.route('**/api/guest/tabs?*', route => route.fulfill({ json: { tabs: [] } }))
  let mode: 'initial' | 'confirmed' | 'moved' | 'reapproved' = 'initial'
  await page.route('**/api/public/table/visit**', route => {
    const { pathname } = new URL(route.request().url())
    const base = '/api/public/table/visit'
    if (pathname === base) {
      starts++
      return route.fulfill({ json: { key: 'synthetic', code: '000000' } })
    }
    expect(route.request().headers()['x-visit-key']).toBe('synthetic')
    if (pathname === base + '/locate') return route.fulfill({ json: mode === 'reapproved' ? { pointer: 'second' } : {} })
    if (pathname === base + '/reconnect') return route.fulfill({ json: { code: '000001' } })
    if (mode === 'initial') return route.fulfill({ json: { pending: true } })
    if (mode === 'moved') return route.fulfill({ status: 409 })
    const moved = mode === 'reapproved'
    if (moved && route.request().headers()['x-table-token'] !== 'second') return route.fulfill({ status: 409 })
    return route.fulfill({ json: { actor: 123, token: 'synthetic', table: {
      venueId: 1, venueName: 'Микс', tableId: moved ? 31 : 30, tableNumber: moved ? '106' : '105',
      tableSessionId: 10, tableSessionActive: true, visitGeneration: '0', available: true
    } } })
  })
  await page.goto(path)
  await byName(page, 'В браузере').click()
  await byName(page, 'Добавить').first().click()
  await page.locator('.table-basket').click()
  await byName(page, 'Получить код для сотрудника').click()
  await expect(page.locator('.table-code')).toBeVisible()
  if (change === 'after check') {
    mode = 'confirmed'
    await byName(page, 'Проверить подтверждение').click()
    await expect(byName(page, 'Сервис')).toBeVisible()
    // A separate public catalogue tab must not inherit table credentials or reset the active visit.
    const other = await page.context().newPage()
    const publicReads: string[] = []
    await other.route('**/api/**', async route => {
      const request = route.request()
      const url = new URL(request.url())
      expect(request.method()).toBe('GET')
      for (const key of ['x-table-token', 'x-visit-key', 'authorization']) expect(request.headers()[key]).toBeUndefined()
      const place = { id: 2, slug: 'garden', publicUrl: '/v/garden', name: 'Сад', city: 'Москва' }
      publicReads.push(url.pathname)
      if (url.pathname === '/api/public/venues') return route.fulfill({ json: { venues: [place] } })
      if (url.pathname === '/api/public/venues/garden') return route.fulfill({ json: { venue: place } })
      expect(url.pathname).toBe('/api/public/venues/garden/menu')
      return route.fulfill({ json: { venueId: 2, categories: [{ name: 'Чай', items: [
        { id: 12, name: 'Сенча', currency: 'RUB', priceMinor: 20000, isAvailable: true }
      ] }] } })
    })
    await other.goto('web.html#/guest')
    await other.locator('.visit-card').click()
    await expect(other.getByText('Сенча')).toBeVisible()
    await expect(other.locator('.table-basket')).toHaveCount(0)
    expect(publicReads).toHaveLength(3)
    await other.close()
    await page.bringToFront()
    await expect(page.getByText('Стол №105')).toBeVisible()
    await expect(page.getByRole('spinbutton')).toHaveValue('1')
    await expect(page.getByText('Клюквенный морс', { exact: true })).toBeVisible()
    await expect(byName(page, 'Сервис')).toBeVisible()
    expect(starts).toBe(1)
  }
  mode = 'moved'
  state.revoked = change === 'new QR before check'
  await page.reload()
  await expect(page.getByText('Изменился стол или QR')).toBeVisible()
  state.revoked = false
  await byName(page, 'Получить код для сотрудника').click()
  await expect(page.locator('.table-code')).toHaveText('000001')
  expect(starts).toBe(1)
  mode = 'reapproved'
  await byName(page, 'Проверить подтверждение').click()
  await expect(page.getByText('Стол №106')).toBeVisible()
  await page.goBack()
  await expect(page.locator('.table-basket')).toContainText('Корзина (1)')
  await expect(page.getByText('Стол №106')).toBeVisible()
  await page.goBack()
  await expect(byName(page, 'В браузере')).toBeVisible()
  await expect(page.getByText('Стол №106')).toBeVisible()
  await page.goForward()
  await page.goForward()
  await expect(byName(page, 'Сервис')).toBeVisible()
  await expect(page.locator('.table-basket')).toContainText('Корзина (1)')
  const duplicate = await page.context().newPage()
  await fixture(duplicate)
  const storage = await page.evaluate(() => sessionStorage.getItem('hookah.table.browser.v1')!)
  await duplicate.addInitScript(value => sessionStorage.setItem('hookah.table.browser.v1', value), storage)
  await duplicate.route('**/api/public/table/visit/check', route => route.fulfill({ json: {
    actor: 123, token: 'synthetic', table: { venueId: 1, venueName: 'Микс', tableId: 31, tableNumber: '106',
      tableSessionId: 10, tableSessionActive: true, visitGeneration: '0', available: true }
  } }))
  await duplicate.goto('table.html#second')
  await byName(duplicate, 'В браузере').click()
  await expect(duplicate.locator('.table-basket')).toContainText('Корзина (1)')
  await duplicate.evaluate(value => { location.hash = value }, qr.tableToken)
  await expect(duplicate.getByText('Стол №105')).toBeVisible()
  await page.reload()
  await expect(page.locator('.table-basket')).toContainText('Корзина (1)')
  await expect(byName(page, 'Сервис')).toBeVisible()
})

// The first signal follows the initial status snapshot. Hold it at a known
// point in the gesture, without relying on how fast a particular browser is.
async function holdRevision(page: Page, status = 200) {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/guest/order-changes?*', async route => {
    await ready
    await route.fulfill({ status, json: status === 200 ? { revision: '1'.repeat(64) } : {} })
  })
  return release
}

async function enterVisit(page: Page) {
  await fixture(page)
  await page.route('**/api/public/table/visit**', route => {
    if (route.request().url().endsWith('/visit')) return route.fulfill({ json: { key: 'synthetic', code: '000000' } })
    return route.fulfill({ json: { actor: 123, token: 'synthetic', table: {
      venueId: 1, venueName: 'Микс', tableId: 30, tableNumber: '105',
      tableSessionId: 10, tableSessionActive: true, visitGeneration: '0', available: true
    } } })
  })
  await page.goto(path)
  await byName(page, 'В браузере').click()
  await page.getByText('Подтвердить визит', { exact: true }).click()
  await byName(page, 'Получить код для сотрудника').click()
  await expect(byName(page, 'Сервис')).toBeVisible()
}

test('public table keeps a verified end across a lost reply, reconciliation and reload', async ({ page }) => {
  await enterVisit(page)
  const signal = await holdRevision(page, 401)
  let ended = 0
  await page.route('**/api/guest/staff-call/status?*', r =>
    r.fulfill({ headers: { 'X-Order-Revision': 'supported' }, json: { items: [] } }))
  await byName(page, 'Сервис').click()
  await expect(byName(page, 'Вызвать сотрудника')).toBeEnabled()
  await page.route('**/api/guest/table/session/end', async route => {
    ended++
    await route.abort()
    signal()
  })
  await page.route('**/api/public/table/visit/check', r => r.fulfill({ status: 401, json: {} }))
  await page.getByText('Завершить визит', { exact: true }).click()
  await byName(page, 'Завершить мой визит').click()
  const receipt = page.getByText(/Визит завершён/)
  await expect(receipt).toBeVisible()
  await page.reload()
  await expect(receipt).toBeVisible()
  await expect(byName(page, 'Сервис')).toHaveCount(0)
  expect(ended).toBe(1)
  expect(await page.evaluate(() => sessionStorage.getItem('hookah.table.browser.v1'))).toBeNull()
  await page.unroute('**/api/public/table/visit/check')
  await byName(page, 'Получить код для сотрудника').click()
  await expect(byName(page, 'Сервис')).toBeVisible()
  await expect(receipt).toHaveCount(0)
  await page.reload()
  await expect(byName(page, 'Сервис')).toBeVisible()
  await expect(receipt).toHaveCount(0)
})

test('public table keeps the press and ignores a pre-call status delivered after NEW', async ({ page }) => {
  await enterVisit(page)
  const signal = await holdRevision(page)
  const call = { staffCallId: 42, reason: 'COME', reasonLabel: 'Консультация', status: 'NEW', statusLabel: 'Ожидает' }
  let writes = 0
  let reads = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/guest/staff-call/status?*', async route => {
    const items = writes ? [call] : []
    const read = ++reads
    if (read === 2) await held
    await route.fulfill({ headers: { 'X-Order-Revision': 'supported', 'X-Test-Read': String(read) }, json: { items } })
  })
  await page.route('**/api/guest/staff-call', route => {
    writes++
    expect(route.request().postDataJSON().reason).toBe('COME')
    return route.fulfill({ json: call })
  })
  await byName(page, 'Сервис').click()
  const send = byName(page, 'Вызвать сотрудника')
  await expect(send).toBeEnabled()
  await send.hover()
  await page.mouse.down()
  signal()
  await expect.poll(() => reads).toBe(2)
  await page.mouse.up()
  const late = page.waitForResponse(r => r.headers()['x-test-read'] === '2')
  const notice = page.getByText('Вызов отправлен сотруднику.')
  try {
    await expect(notice).toBeVisible()
    await expect(page.getByText('Консультация · Ожидает')).toBeVisible()
  } finally {
    release()
  }
  await (await late).finished()
  await expect(send).toBeDisabled()
  await expect(notice).toBeVisible()
  expect(writes).toBe(1)
})

for (const step of ['tabs', 'active']) test(`public table keeps a shared invitation during ${step} refresh`, async ({ page }) => {
  await enterVisit(page)
  const signal = await holdRevision(page)
  const tab = { id: 17, ownerUserId: 123, tableSessionId: 10, type: 'SHARED', status: 'ACTIVE' }
  let reads = 0
  let writes = 0
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let blocked = false
  async function pause(at: string) {
    if (step !== at || reads !== 2) return
    blocked = true
    await held
  }
  await page.route('**/api/guest/tabs?*', async route => {
    const memberCount = ++reads === 1 ? 1 : 2
    await pause('tabs')
    await route.fulfill({ json: { tabs: [{ ...tab, memberCount }] } })
  })
  await page.route('**/api/guest/order/active?*', async route => {
    await pause('active')
    await route.fulfill({
      headers: { 'X-Order-Revision': 'supported' },
      json: { order: { orderId: 1, tabId: 17, venueId: 1, tableId: 30, tableSessionId: 10, status: 'ACTIVE',
        currency: 'RUB', batches: [], discounts: [], serviceCharges: [], grossTotalMinor: 0, finalPayableTotalMinor: 0 } }
    })
  })
  await page.route('**/api/guest/tabs/transfer-requests', r => r.fulfill({ json: { requests: [] } }))
  await page.route('**/api/guest/tabs/17/invite', route => {
    writes++
    return route.fulfill({ json: { token: '0123', tabId: 17 } })
  })
  await byName(page, 'Текущий заказ').click()
  const invite = byName(page, 'Пригласить')
  await expect(invite).toBeEnabled()
  await expect(page.getByText('Участников: 1')).toBeVisible()
  signal()
  await expect.poll(() => blocked).toBe(true)
  try {
    await expect(invite).toBeEnabled()
    await invite.click()
    await expect(page.getByText(/Код приглашения: 0123/)).toBeVisible()
  } finally {
    release()
  }
  await expect.poll(() => reads).toBeGreaterThan(2)
  await expect(page.getByText('Участников: 2')).toBeVisible()
  expect(writes).toBe(1)
})

test('a browser visit can be attached only after preview and a separate approval on the same device', async ({ page }) => {
  await fixture(page)
  const selected = { venueId: 1, visitId: 7, participantId: 123 }
  let claims = 0
  let previews = 0
  let switched = false
  let staleClaims = 0
  await page.route('**/api/public/table/visit**', route => {
    if (route.request().url().endsWith('/visit')) return route.fulfill({ json: { key: 'synthetic', code: '000000' } })
    return route.fulfill({ json: { actor: 123, token: 'synthetic', table: {
      venueId: 1, venueName: 'Микс', tableId: 30, tableNumber: '105',
      tableSessionId: 10, tableSessionActive: true, visitGeneration: '0', available: true
    } } })
  })
  await page.route('**/api/guest/staff-call/status?*', r => r.fulfill({ json: { items: [] } }))
  await page.route('**/api/auth/web/**', r => {
    const req = r.request()
    expect(req.headers()['x-ht-web']).toBe('1')
    expect(req.headers().authorization).toBeUndefined()
    const current = switched ? 'new-device' : 'local-device'
    const selector = req.headers()['x-ht-device']
    if (req.url().endsWith('/session')) {
      if (selector) expect(selector).toBe(current)
      return r.fulfill({ json: {
        userId: switched ? 789 : 456, deviceId: current, displayName: switched ? 'Павел' : 'Мария',
        token: 'synthetic-account', tokenExpiresAt: 2000000000, expiresAt: 2000000100
      } })
    }
    if (switched && selector === 'local-device') {
      expect(req.url()).toMatch(/\/visit\/claim$/)
      staleClaims++
      return r.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
    }
    expect(selector).toBe(current)
    if (req.url().endsWith('/visit/preview')) {
      previews++
      expect(req.postDataJSON()).toEqual({ key: 'synthetic' })
      return r.fulfill({ json: { selected, attached: false } })
    }
    expect(req.url()).toMatch(/\/visit\/claim$/)
    expect(req.postDataJSON()).toEqual({ key: 'synthetic', selected, confirmed: true })
    claims++
    return claims === 1 ? r.fulfill({ status: 409, json: { code: 'VISIT_UNAVAILABLE' } })
      : r.fulfill({ json: { attached: true } })
  })
  await page.goto(path)
  await byName(page, 'В браузере').click()
  await page.getByText('Подтвердить визит', { exact: true }).click()
  await byName(page, 'Получить код для сотрудника').click()
  await byName(page, 'Сервис').click()
  await page.getByText('Сохранить визит в профиле').click()
  expect(previews).toBe(0)
  await byName(page, 'Проверить аккаунт').click()
  await expect(page.getByText(/Изменить привязку нельзя/)).toBeVisible()
  expect(claims).toBe(0)
  await byName(page, 'Сохранить мой визит').click()
  await expect(page.getByText(/Не удалось подтвердить связь/)).toBeVisible()
  await expect(byName(page, 'Сохранить мой визит')).toHaveCount(0)
  await byName(page, 'Проверить аккаунт').click()
  await expect(page.getByText(/«Мария»/)).toBeVisible()
  switched = true
  await byName(page, 'Сохранить мой визит').click()
  await expect(page.getByText(/Проверьте аккаунт заново/)).toBeVisible()
  await expect(page.getByText(/«Мария»/)).toHaveCount(0)
  expect(staleClaims).toBe(1)
  await byName(page, 'Проверить аккаунт').click()
  await expect(page.getByText(/«Павел»/)).toBeVisible()
  expect(claims).toBe(1)
  await byName(page, 'Сохранить мой визит').evaluate((element: HTMLButtonElement) => { element.click(); element.click() })
  await expect(page.getByText('Визит связан с вашим профилем.')).toBeVisible()
  expect(previews).toBe(3)
  expect(claims).toBe(2)
})

async function orderDraft(page: Page) {
  await page.goto(path)
  await byName(page, 'В браузере').click()
  await byName(page, 'Добавить').first().click()
  await page.locator('.table-basket').click()
  await expect(page.locator('.table-total')).toContainText('200,00')
}

test('first code distinguishes a service refusal from an unexplained 423 and a seating conflict, then resumes once', async ({ page }) => {
  await fixture(page)
  let writes = 0
  let checks = 0
  await page.route('**/api/public/table/visit/check', route => {
    checks++
    expect(route.request().headers()['x-visit-key']).toBe('only-key')
    return route.fulfill({ json: { pending: true } })
  })
  await page.route('**/api/public/table/visit', route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers()['x-visit-key']).toBeUndefined()
    switch (++writes) {
      case 1: return route.fulfill({ status: 423, json: { error: { code: 'SERVICE_SUSPENDED', message: 'Не выводить сведения о подписке' } } })
      case 2: return route.fulfill({ status: 423, body: 'locked' })
      case 3: return route.fulfill({ status: 409 })
      default: return route.fulfill({ json: { code: '010101', key: 'only-key', seconds: 300 } })
    }
  })
  await orderDraft(page)
  const button = byName(page, 'Получить код для сотрудника')
  await button.evaluate(node => { node.click(); node.click() })
  await expect(page.getByText(/Обслуживание сейчас недоступно/)).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/подписк|через минуту|активац|пробн/i)
  await page.reload()
  await expect(page.locator('.table-total')).toContainText('200,00')
  expect(writes).toBe(1)
  await button.click()
  await expect(page.getByText(/Не удалось подтвердить доступ к заказам/)).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/обслуживание сейчас недоступно|подписк|активац/i)
  await button.click()
  await expect(page.getByText(/проверить посадку/)).toBeVisible()
  await expect(page.locator('.table-code')).toHaveCount(0)
  await button.evaluate(node => { node.click(); node.click() })
  await expect(page.locator('.table-code')).toHaveText('010101')
  await byName(page, 'Проверить подтверждение').click()
  await expect.poll(() => checks).toBeGreaterThan(1)
  await expect(page.locator('.table-code')).toHaveText('010101')
  expect(writes).toBe(4)
  await expect(page.getByText('Стол №105')).toBeVisible()
  await expect(page.locator('.table-line')).toHaveCount(1)
  await expect(byName(page, 'Отправить')).toHaveCount(0)
})

for (const failure of ['disconnect', 'invalid', 'reload'] as const) {
  test(`uncertain visit code locks repeated writes even after reload · ${failure}`, async ({ page }) => {
    await page.clock.install()
    await fixture(page)
    let writes = 0
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route('**/api/public/table/visit', async route => {
      writes++
      if (writes === 1) {
        if (failure === 'reload') await gate
        if (failure === 'invalid') return route.fulfill({ json: { code: 'bad' } })
        return route.abort()
      }
      return route.fulfill({ status: 409 })
    })
    await orderDraft(page)
    await byName(page, 'Получить код для сотрудника').click()
    await expect.poll(() => writes).toBe(1)
    if (failure !== 'reload') await expect(page.getByText(/Код мог быть выдан/)).toBeVisible()
    await page.reload()
    release()
    await expect(page.getByText(/Код мог быть выдан/)).toBeVisible()
    await expect(byName(page, 'Новый код пока недоступен')).toBeDisabled()
    await expect(page.locator('.table-line')).toHaveCount(1)
    await page.clock.fastForward(290_000)
    await expect(byName(page, 'Новый код пока недоступен')).toBeDisabled()
    await page.clock.fastForward(25_000)
    const next = byName(page, 'Получить код для сотрудника')
    await expect(next).toBeEnabled()
    expect(writes).toBe(1)
    await next.click()
    await expect(page.getByText(/проверить посадку/)).toBeVisible()
    expect(writes).toBe(2)
  })
}
