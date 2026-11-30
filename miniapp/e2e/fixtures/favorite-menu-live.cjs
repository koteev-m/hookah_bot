// Run from FavoriteMenuParityPostgresTest with the real loopback Ktor backend.
const { chromium, expect } = require('@playwright/test')
const { createHmac, randomUUID } = require('node:crypto')

const [port, phase, session] = process.argv.slice(2)
const origin = 'http://127.0.0.1:' + port
const guestId = 8702

function signedLaunch() {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id: guestId, first_name: 'Fixture' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:favorite-menu-fixture').digest()
  const data = Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n')
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(data).digest('hex') }).toString()
}

async function verifyPhoto(image) {
  await expect(image).toBeVisible()
  await expect(image).toHaveAttribute('src', /^blob:/)
  const pixel = await image.evaluate(async image => {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const paint = canvas.getContext('2d')
    paint.drawImage(image, 0, 0, 1, 1)
    return Array.from(paint.getImageData(0, 0, 1, 1).data)
  })
  expect(pixel).toEqual([219, 102, 31, 255])
}

function whenFavoriteWrite(page, method) {
  return page.waitForResponse(response => response.request().method() === method &&
    new URL(response.url()).pathname === '/api/guest/favorites/items/301')
}

async function verify(page) {
  const url = origin + '/miniapp/?mode=guest'
  const handle = page.getByTestId('favorite-menu-item-301')
  if (phase === 'add') {
    await page.goto(url + '#/venue/101?browseMenu=1')
    await page.locator('.menu-category-list .menu-category-button').filter({ hasText: 'Чай' }).click()
    await expect(handle).toHaveAttribute('aria-pressed', 'false')
    const written = whenFavoriteWrite(page, 'POST')
    await handle.click()
    expect((await written).ok()).toBe(true)
    await expect(handle).toHaveAttribute('aria-pressed', 'true')
    return
  }

  const withVisit = phase === 'open' || phase === 'cross'
  if (withVisit) {
    const visit = '&screen=menu&tableToken=favorite-menu-fixture-table&tableSessionId=' + session
    await page.goto(url + visit + '#/venue/101')
    await expect(page.getByText('Активное посещение', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Профиль', exact: true }).click()
  }
  const loaded = page.waitForResponse(response => response.request().method() === 'GET' &&
    new URL(response.url()).pathname === '/api/guest/favorites/items')
  if (withVisit) {
    await page.getByRole('button', { name: 'Избранное', exact: true }).click()
  } else {
    await page.goto(url + '#/account/favorites')
  }
  const list = page.getByTestId('favorite-items-list')
  await expect(list.getByRole('heading', { name: 'Позиции меню' })).toBeVisible()
  expect((await loaded).ok()).toBe(true)
  if (phase === 'cross') {
    await list.getByTestId('favorite-item-303').getByRole('button', { name: 'Открыть в меню' }).click()
    await expect(page).toHaveURL(/\/venue\/102\?browseMenu=1&favoriteItemId=303/)
    const otherItem = page.locator('[data-menu-item-id="303"]')
    await expect(otherItem).toHaveAttribute('data-favorite-target', 'true')
    await expect(otherItem.getByRole('button', { name: /^(Добавить|Выбрать)$/ })).toHaveCount(0)
    await page.evaluate(() => { window.location.hash = '#/venue/101?browseMenu=1&favoriteItemId=301' })
    const currentItem = page.locator('[data-menu-item-id="301"]')
    await expect(currentItem.getByRole('button', { name: 'Выбрать', exact: true })).toBeEnabled()
    await expect(page.getByText('Активное посещение', { exact: true })).toBeVisible()
    return
  }
  const entry = list.getByTestId('favorite-item-301')
  if (phase === 'empty') {
    await expect(entry).toHaveCount(0)
    await expect(list.getByText('Пока нет доступных избранных позиций.', { exact: false })).toBeVisible()
    return
  }

  await expect(entry).toContainText('Обновлённый чай')
  await expect(entry).toContainText(/219(?:,00)?\s*₽/)
  if (phase === 'remove') {
    const written = whenFavoriteWrite(page, 'DELETE')
    await entry.getByRole('button', { name: /Убрать из избранного/ }).click()
    expect((await written).ok()).toBe(true)
    await expect(entry).toHaveCount(0)
    return
  }

  await verifyPhoto(entry.getByRole('img'))
  await entry.getByRole('button', { name: 'Открыть в меню' }).click()
  await expect(page).toHaveURL(/favoriteItemId=301/)
  const row = page.locator('[data-menu-item-id="301"]')
  await expect(row).toHaveAttribute('data-favorite-target', 'true')
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'Выберите опцию' })).toHaveCount(0)
  await row.getByRole('button', { name: 'Выбрать', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Выберите опцию' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Лимон/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Корзина \([1-9]/ })).toHaveCount(0)
}

async function run() {
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  try {
    await context.route(url => (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin,
      route => route.abort())
    await context.addInitScript(({ initData, id }) => {
      window.Telegram = { WebApp: { initData, initDataUnsafe: { user: { id } }, ready() {}, expand() {} } }
    }, { initData: signedLaunch(), id: guestId })
    const page = await context.newPage()
    const orders = []
    page.on('request', request => {
      if (request.method() === 'POST' && /\/api\/guest\/order(?:\/|$)/.test(new URL(request.url()).pathname)) {
        orders.push(request.url())
      }
    })
    await verify(page)
    expect(orders).toEqual([])
  } finally {
    await context.close()
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
