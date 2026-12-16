import { expect, test, type Page } from '@playwright/test'
import type { GuestFavoriteItemDto } from '../src/shared/api/guestDtos'
import { telegramLaunchInitData } from './fixtures/telegram-launch'

const actor = 7001
const photoId = 'c99eb5a3-6bb8-4a83-aa7c-3ae36e2bdf31'
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQT7tNU8QwasGoBaMWjFowasGoBaMWDBULABA5gEwDyoAhAAAAAElFTkSuQmCC', 'base64')
const favorite: GuestFavoriteItemDto = {
  itemId: 301, venueId: 101, categoryId: 201, venueName: 'Микс', name: 'Чай с лимоном',
  priceMinor: 21900, currency: 'RUB', photoId
}
const otherFavorite: GuestFavoriteItemDto = { ...favorite, itemId: 302, name: 'Чай с мятой', photoId: null }
const menu = '?mode=guest#/venue/101?browseMenu=1'
const profile = '?mode=guest#/account/favorites'
const longName = 'Чай с мятой и жасмином в большом чайнике для компании'
const portraitDescription =
  'Чёрный листовой чай с дольками лимона. Подаём в большом чайнике. ' +
  'Можно выбрать добавку и попросить заварить чай покрепче.'

async function setup(page: Page, options: {
  saved?: boolean; paginate?: boolean; loseWrite?: boolean; gallery?: boolean; actor?: number; foreignVenue?: boolean
} = {}) {
  const userId = options.actor ?? actor
  const initData = new URLSearchParams(telegramLaunchInitData)
  initData.set('user', JSON.stringify({ id: userId, first_name: 'Fixture' }))
  const token = userId === actor ? 'favorite-test-session' : 'other-favorite-session'
  const favorites = new Map<number, GuestFavoriteItemDto>(options.saved ? [[favorite.itemId, favorite]] : [])
  if (options.paginate) favorites.set(otherFavorite.itemId, otherFavorite)
  let targetAvailable = true
  let shouldLoseWrite = options.loseWrite
  let failRead = false
  const reads: Array<{ venueId: string | null; cursor: string | null }> = []
  const writes: Array<{ method: string; path: string }> = []
  const commerceWrites: string[] = []
  const photoReads: string[] = []
  const opaqueCursor = 'next+page/with=padding'

  await page.addInitScript(({ initData, actor }) => {
    let back: (() => void) | undefined
    Object.assign(window, {
      telegramBackVisible: false, telegramCloses: 0, pressTelegramBack: () => back?.(),
      Telegram: { WebApp: {
        initData, initDataUnsafe: { user: { id: actor } }, ready() {}, expand() {},
        close() { (window as any).telegramCloses++ },
        BackButton: {
          onClick(handler: () => void) { back = handler },
          offClick() { back = undefined },
          show() { (window as any).telegramBackVisible = true },
          hide() { (window as any).telegramBackVisible = false }
        }
      } }
    })
  }, { initData: initData.toString(), actor: userId })
  await page.route('https://**/*', route => route.abort())
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const { pathname } = url
    if (pathname === '/api/auth/telegram') {
      return route.fulfill({ json: { token, user: { telegramUserId: userId }, expiresAtEpochSeconds: 4_102_444_800 } })
    }
    if (pathname === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (pathname === '/api/guest/venue/101') {
      return route.fulfill({ json: { venue: { id: 101, name: favorite.venueName, city: 'Казань', isFavorite: false } } })
    }
    if (pathname === '/api/guest/venue/101/menu') {
      const items = [favorite, otherFavorite].map(row => ({
        id: row.itemId, name: row.name, priceMinor: row.priceMinor, currency: row.currency, photoId: row.photoId,
        description: options.gallery && row.itemId === favorite.itemId ? portraitDescription : null,
        isAvailable: row.itemId !== favorite.itemId || targetAvailable,
        options: row.itemId === favorite.itemId ? [{ id: 51, name: 'Лимон', priceDeltaMinor: 0, isAvailable: true }] : []
      }))
      if (options.gallery) {
        items[1].name = longName
        items.push(
          { ...items[1], id: 303, name: 'Имбирный чай', photoId, description: 'Имбирь, липовый мёд и лимон.' },
          ...Array.from({ length: 12 }, (_, index) => ({
            ...items[1], id: 400 + index, name: `Чайная коллекция ${index + 1}`,
            description: 'Листовой чай, заваренный по вашему вкусу.'
          }))
        )
      }
      return route.fulfill({ json: { categories: [{ id: 201, name: 'Чай', categoryType: 'TEA', items }] } })
    }
    const photo = `/api/guest/venue/101/menu/items/301/photo/${photoId}`
    if (pathname === photo || pathname === photo + '/thumbnail') {
      photoReads.push(request.headers().authorization)
      return route.fulfill({ body: image, contentType: 'image/png' })
    }
    if (pathname === '/api/guest/favorites/items') {
      if (request.headers().authorization !== `Bearer ${token}`) return route.fulfill({ status: 401 })
      const venueId = url.searchParams.get('venueId')
      const cursor = url.searchParams.get('cursor')
      reads.push({ venueId, cursor })
      if (failRead) return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_UNAVAILABLE' } } })
      const visible = [...favorites.values()].filter(item => item.itemId !== favorite.itemId || targetAvailable)
      if (options.foreignVenue && venueId) visible.push({ ...otherFavorite, venueId: 202 })
      const items = options.paginate ? visible.filter(item => item.itemId === (cursor ? favorite.itemId : otherFavorite.itemId)) : visible
      return route.fulfill({ json: { items, nextCursor: options.paginate && !cursor ? opaqueCursor : null } })
    }
    if (pathname === '/api/guest/favorites/venues') return route.fulfill({ json: { venues: [] } })
    const itemMatch = /^\/api\/guest\/favorites\/items\/(\d+)$/.exec(pathname)
    if (itemMatch && method === 'POST') {
      writes.push({ method, path: pathname + url.search })
      favorites.set(favorite.itemId, favorite)
      if (shouldLoseWrite) {
        shouldLoseWrite = false
        return route.abort()
      }
      return route.fulfill({ json: { ok: true } })
    }
    if (itemMatch && method === 'DELETE') {
      writes.push({ method, path: pathname + url.search })
      favorites.delete(Number(itemMatch[1]))
      return route.fulfill({ json: { ok: true } })
    }
    if (method !== 'GET' && /\/api\/guest\/(?:order|cart|table|visit)/.test(pathname)) commerceWrites.push(pathname)
    return route.fulfill({ json: { items: [], sections: [] } })
  })

  return {
    reads, writes, commerceWrites, photoReads, opaqueCursor,
    setAvailable: (value: boolean) => { targetAvailable = value },
    setReadFailure: (value: boolean) => { failRead = value }
  }
}

test('venue favorites section follows confirmed changes and returns from the last removal', async ({ page }, testInfo) => {
  const api = await setup(page, { gallery: true, foreignVenue: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(menu)
  const categories = page.locator('.menu-category-list')
  const section = categories.getByRole('button', { name: 'Избранное · 1', exact: true })
  const tea = categories.getByRole('button', { name: /^Чай ·/ })
  await expect(section).toHaveCount(0)
  await tea.click()
  const heart = page.getByTestId('favorite-menu-item-301')
  await heart.click()
  await expect(heart).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '← К разделам меню' }).click()
  await expect(categories.getByRole('button').first()).toHaveAccessibleName('Избранное · 1')
  await page.screenshot({ path: testInfo.outputPath('menu-with-favorites.png'), scale: 'css' })
  await section.click()
  await expect(page.getByRole('heading', { name: 'Избранное', exact: true })).toBeVisible()
  await expect(page.locator('.menu-item')).toHaveCount(1)
  await expect(page.getByTestId('favorite-menu-item-302')).toHaveCount(0)
  await expect(page.locator('.menu-item-photo-thumbnail img')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('open-menu-favorites.png'), scale: 'css' })
  const opener = page.getByRole('button', { name: 'Открыть позицию «Чай с лимоном»' })
  await opener.click()
  const details = page.getByRole('dialog', { name: 'Чай с лимоном' })
  await details.getByRole('button', { name: /Лимон ·/ }).click()
  await expect(details).toContainText('Опция: Лимон')
  await expect(details.getByRole('button', { name: 'Добавить в корзину' })).toHaveCount(0)
  await page.evaluate(() => (window as any).pressTelegramBack())
  await expect(opener).toBeFocused()
  await expect(details).toBeHidden()
  await heart.press('Enter')
  await expect(categories.getByRole('heading')).toBeFocused()
  await expect(categories.getByRole('button', { name: /Избранное/ })).toHaveCount(0)
  await tea.click()
  await expect(heart).toHaveAttribute('aria-pressed', 'false')
  expect(api.writes.map(write => write.method)).toEqual(['POST', 'DELETE'])
  expect(api.commerceWrites).toEqual([])
})

test('venue favorites distinguish failed reads, stop-list and a different guest', async ({ page, context }) => {
  const api = await setup(page, { saved: true })
  api.setReadFailure(true)
  await page.goto(menu)
  const section = page.getByRole('button', { name: 'Избранное · 1', exact: true })
  const refresh = page.getByRole('button', { name: 'Обновить', exact: true })
  const error = page.getByText('Не удалось загрузить избранное. Нажмите «Обновить».')
  await expect(error).toBeVisible()
  await expect(section).toHaveCount(0)
  api.setReadFailure(false)
  await refresh.click()
  await expect(section).toBeVisible()
  await section.click()
  api.setReadFailure(true)
  await refresh.click()
  await expect(error).toBeVisible()
  await expect(page.getByTestId('favorite-menu-item-301')).toBeDisabled()
  await expect(page.getByRole('heading', { name: 'Избранное', exact: true })).toBeVisible()
  api.setReadFailure(false)
  api.setAvailable(false)
  await refresh.click()
  await expect(page.getByRole('heading', { name: 'Выберите раздел меню' })).toBeVisible()
  await expect(section).toHaveCount(0)
  api.setAvailable(true)
  await refresh.click()
  await expect(section).toBeVisible()
  expect(api.writes).toEqual([])

  const otherGuest = await context.newPage()
  const otherApi = await setup(otherGuest, { actor: actor + 1, foreignVenue: true })
  await otherGuest.goto(menu)
  await otherGuest.getByRole('button', { name: /^Чай ·/ }).click()
  await expect(otherGuest.getByTestId('favorite-menu-item-301')).toHaveAttribute('aria-pressed', 'false')
  await otherGuest.getByRole('button', { name: '← К разделам меню' }).click()
  await expect(otherGuest.locator('.menu-category-list').getByRole('button', { name: /Избранное/ })).toHaveCount(0)
  expect(otherApi.reads).toContainEqual({ venueId: '101', cursor: null })
  await expect(section).toBeVisible()
})

test('venue favorites restore focus when the last removal completes behind item details', async ({ page }) => {
  await setup(page, { saved: true })
  let confirmRemoval!: () => void
  const responseGate = new Promise<void>(resolve => { confirmRemoval = resolve })
  await page.route('**/api/guest/favorites/items/301', async route => {
    await responseGate
    await route.fallback()
  })
  await page.goto(menu)
  const section = page.getByRole('button', { name: 'Избранное · 1', exact: true })
  await section.click()
  const removal = page.waitForRequest(request => request.method() === 'DELETE' && request.url().endsWith('/favorites/items/301'))
  await page.getByTestId('favorite-menu-item-301').click()
  await removal
  await page.getByRole('button', { name: 'Открыть позицию «Чай с лимоном»' }).click()
  const details = page.getByRole('dialog', { name: 'Чай с лимоном' })
  await expect(details).toBeVisible()
  confirmRemoval()
  await expect(page.locator('.menu-category-list h4')).toHaveText('Выберите раздел меню')
  await expect(details).toBeVisible()
  await details.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Выберите раздел меню' })).toBeFocused()
  await expect(section).toHaveCount(0)
})

test('venue favorites discard a pending response from the previous venue', async ({ page }) => {
  await setup(page, { saved: true })
  let releaseOldRead!: () => void
  const responseGate = new Promise<void>(resolve => { releaseOldRead = resolve })
  let completeOldRead!: () => void
  const oldReadComplete = new Promise<void>(resolve => { completeOldRead = resolve })
  const isOldVenueRead = (url: URL) =>
    url.pathname === '/api/guest/favorites/items' && url.searchParams.get('venueId') === '101'
  await page.route(isOldVenueRead, async route => {
    await responseGate
    try {
      await route.fulfill({ json: { items: [favorite], nextCursor: null } })
    } finally {
      completeOldRead()
    }
  })
  await page.route('**/api/guest/venue/202', route => route.fulfill({
    json: { venue: { id: 202, name: 'Второе заведение', city: 'Казань', isFavorite: false } }
  }))
  await page.route('**/api/guest/venue/202/menu', route => route.fulfill({
    json: { categories: [{ id: 301, name: 'Второе меню', items: [{
      id: 9001, name: 'Другой чай', priceMinor: 18000, currency: 'RUB', isAvailable: true
    }] }] }
  }))
  const oldRead = page.waitForRequest(request => isOldVenueRead(new URL(request.url())))
  await page.goto(menu)
  await oldRead
  await page.evaluate(() => { location.hash = '#/venue/202?browseMenu=1' })
  await page.getByRole('button', { name: /^Второе меню ·/ }).click()
  const otherHeart = page.getByTestId('favorite-menu-item-9001')
  await expect(otherHeart).toBeEnabled()
  releaseOldRead()
  await oldReadComplete
  await expect(otherHeart).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: '← К разделам меню' }).click()
  await expect(page.locator('.menu-category-list').getByRole('button', { name: /Избранное/ })).toHaveCount(0)
})

test('menu favorite reconciles a lost response and details return to the favorites profile', async ({ page }) => {
  const api = await setup(page, { loseWrite: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(menu)
  await page.locator('.menu-category-button').filter({ hasText: 'Чай' }).click()
  const heart = page.getByTestId('favorite-menu-item-301')
  await expect(heart).toBeEnabled()
  await expect(heart).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'Открыть позицию «Чай с лимоном»' }).focus()
  await page.keyboard.press('Tab')
  await expect(heart).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(heart).toHaveAttribute('aria-pressed', 'true')
  await expect(heart).toHaveAccessibleName('Избранное · Чай с лимоном')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Изменение не подтверждено. Показано текущее избранное.')).toBeVisible()
  expect(api.writes).toEqual([{ method: 'POST', path: '/api/guest/favorites/items/301?venueId=101' }])

  await page.getByRole('button', { name: 'Профиль' }).click()
  await page.getByRole('button', { name: 'Избранное' }).click()
  const entry = page.getByTestId('favorite-item-301')
  await expect(entry).toContainText('Чай с лимоном')
  await expect(entry).toContainText('Микс')
  await expect(entry).toContainText(/219,00\s*₽/)
  const photo = entry.getByRole('img', { name: 'Фото позиции «Чай с лимоном»' })
  await expect(photo).toBeVisible()
  await expect(photo).toHaveAttribute('src', /^blob:/)
  expect(api.photoReads.length).toBeGreaterThan(0)
  expect(api.photoReads.every(value => value === 'Bearer favorite-test-session')).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await entry.getByRole('button', { name: 'Открыть в меню' }).click()
  const details = page.getByRole('dialog', { name: 'Чай с лимоном' })
  await expect(details.getByRole('button', { name: /Лимон/ })).toBeVisible()
  await expect(details.getByRole('button', { name: 'Добавить в корзину' })).toHaveCount(0)
  expect(api.commerceWrites).toEqual([])
  await details.getByRole('button', { name: 'Закрыть' }).click()
  await expect(entry).toBeVisible()
  await entry.getByRole('button', { name: 'Убрать из избранного' }).click()
  await expect(entry).toHaveCount(0)
  await expect(page.getByText(/Пока нет доступных избранных позиций/)).toBeVisible()
})

test('scoped hearts use all cursor pages and profile removal leaves access to later pages', async ({ page }) => {
  const api = await setup(page, { saved: true, paginate: true })
  await page.goto(menu)
  await page.locator('.menu-category-button').filter({ hasText: 'Чай' }).click()
  await expect(page.getByTestId('favorite-menu-item-301')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('favorite-menu-item-302')).toHaveAttribute('aria-pressed', 'true')
  expect(api.reads.slice(0, 2)).toEqual([{ venueId: '101', cursor: null }, { venueId: '101', cursor: api.opaqueCursor }])

  await page.goto(profile)
  const first = page.getByTestId('favorite-item-302')
  await first.getByRole('button', { name: 'Убрать из избранного' }).click()
  await expect(first).toHaveCount(0)
  await expect(page.getByText(/Пока нет доступных избранных позиций/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Показать ещё позиции' }).click()
  await expect(page.getByTestId('favorite-item-301')).toBeVisible()
  await expect(page.getByText(/Пока нет доступных избранных позиций/)).toHaveCount(0)
})

test('a stale favorite target offers regular menu and returns when its availability is restored', async ({ page }) => {
  const api = await setup(page, { saved: true })
  await page.goto(profile)
  const entry = page.getByTestId('favorite-item-301')
  await expect(entry).toBeVisible()
  api.setAvailable(false)
  await entry.getByRole('button', { name: 'Открыть в меню' }).click()
  await expect(page.getByText('Эта позиция сейчас недоступна. Выберите другую из меню.')).toBeVisible()
  await expect(page.locator('[data-favorite-target="true"]')).toHaveCount(0)
  await page.goBack()
  await expect(page.getByText(/Пока нет доступных избранных позиций/)).toBeVisible()
  api.setAvailable(true)
  await page.reload()
  await expect(entry).toBeVisible()
  expect(api.writes).toEqual([])
  expect(api.commerceWrites).toEqual([])
})

test('compact menu item details keep category, scroll and focus and stay read-only without QR', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const api = await setup(page, { gallery: true })
  const portrait = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 480
    const context = canvas.getContext('2d')!
    const backdrop = context.createLinearGradient(0, 0, 240, 480)
    backdrop.addColorStop(0, '#f9d58d')
    backdrop.addColorStop(1, '#935025')
    context.fillStyle = backdrop
    context.fillRect(0, 0, 240, 480)
    context.fillStyle = '#573422'
    context.fillRect(0, 355, 240, 125)
    context.fillStyle = '#d78d48'
    context.beginPath()
    context.roundRect(48, 130, 144, 235, 20)
    context.fill()
    context.strokeStyle = '#fff1bb'
    context.lineWidth = 5
    context.stroke()
    context.fillStyle = '#ffcf55'
    context.beginPath()
    context.arc(153, 202, 34, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#436039'
    context.beginPath()
    context.ellipse(115, 140, 10, 28, -0.8, 0, Math.PI * 2)
    context.fill()
    return canvas.toDataURL().split(',')[1]
  })
  let release!: () => void
  const photoGate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/guest/venue/101/menu/items/301/photo/**', async route => {
    await photoGate
    await route.fulfill({ contentType: 'image/png', body: Buffer.from(portrait, 'base64') })
  })
  await page.route('**/api/guest/venue/101/menu/items/303/photo/**', route => route.fulfill({ status: 404 }))
  await page.goto(menu)
  await page.locator('.menu-category-button').filter({ hasText: 'Чай' }).click()
  const first = page.locator('[data-menu-item-id="301"]')
  const second = page.locator('[data-menu-item-id="302"]')
  const firstAction = first.getByRole('button', { name: /Открыть позицию/ })
  await expect(first.locator('.menu-item-photo-thumbnail')).toBeVisible()
  const nextTop = (await second.boundingBox())!.y
  release()
  await expect(first.locator('img')).toBeVisible()
  expect(Math.abs((await second.boundingBox())!.y - nextTop)).toBeLessThan(2)
  for (const row of [first, second]) {
    const price = row.locator('.menu-item-price-line strong')
    const heart = row.getByRole('button', { name: /^Избранное ·/ })
    await expect(price).toHaveCSS('font-weight', '700')
    await expect(heart).toBeVisible()
    const priceBox = (await price.boundingBox())!
    const heartBox = (await heart.boundingBox())!
    expect(Math.abs(priceBox.y + priceBox.height / 2 - heartBox.y - heartBox.height / 2)).toBeLessThan(2)
    expect(heartBox.width).toBeGreaterThanOrEqual(44)
    expect(heartBox.height).toBeGreaterThanOrEqual(44)
    await expect(row.locator('.menu-item-controls')).toBeHidden()
  }
  const thumbnail = (await first.locator('img').boundingBox())!
  const firstPriceLine = (await first.locator('.menu-item-price-line').boundingBox())!
  expect(thumbnail.x).toBeGreaterThanOrEqual(firstPriceLine.x + firstPriceLine.width)
  await expect(second.locator('.menu-item-photo-frame')).toHaveCount(0)
  expect((await second.locator('.menu-item-price-line').boundingBox())!.width).toBeGreaterThan(firstPriceLine.width)
  await expect(firstAction).toHaveAccessibleDescription(/219,00\s*₽/)
  await expect(first.getByText('Выберите опцию', { exact: true })).toHaveCount(0)
  await expect(first.locator('.menu-item-description')).toHaveCSS('-webkit-line-clamp', '2')
  await expect(firstAction).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(first.locator('img')).toHaveCount(1)
  await expect(second.locator('img')).toHaveCount(0)
  await expect(first.getByText('Подробнее', { exact: true })).toHaveCount(0)
  await first.evaluate(row => window.scrollBy(0, row.getBoundingClientRect().top - 240))
  await page.screenshot({ path: testInfo.outputPath('menu-list.png') })
  await first.locator('img').scrollIntoViewIfNeeded()
  const tap = (await first.locator('img').boundingBox())!
  await page.mouse.click(tap.x + tap.width / 2, tap.y + tap.height / 2)
  const details = page.getByRole('dialog', { name: 'Чай с лимоном' })
  await expect(details.locator('.menu-item-description-full')).toHaveText(portraitDescription)
  await expect(details.getByText(portraitDescription, { exact: true })).toHaveCount(1)
  const full = details.getByRole('img')
  await expect(full).toHaveCount(1)
  await expect(full).toBeVisible()
  await expect(full).toHaveCSS('object-fit', 'contain')
  expect((await full.boundingBox())!.height).toBeLessThanOrEqual(300)
  await expect(details.getByRole('button', { name: 'Закрыть' })).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('menu-item-details.png') })
  await details.getByRole('button', { name: /Лимон/ }).click()
  await expect(details).toContainText('Для заказа отсканируйте QR на столе.')
  await expect(details.getByRole('button', { name: 'Добавить в корзину' })).toHaveCount(0)
  await expect(details.getByRole('img')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
  await expect(firstAction).toBeFocused()

  const far = page.locator('[data-menu-item-id="409"]').getByRole('button', { name: /Открыть позицию/ })
  await far.scrollIntoViewIfNeeded()
  const scroll = await page.evaluate(() => window.scrollY)
  expect(scroll).toBeGreaterThan(400)
  await far.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect.poll(() => page.evaluate(() => (window as any).telegramBackVisible)).toBe(true)
  await page.evaluate(() => (window as any).pressTelegramBack())
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(far).toBeFocused()
  await expect.poll(() => page.evaluate(y => Math.abs(window.scrollY - y), scroll)).toBeLessThan(5)
  await far.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.goBack()
  await expect(far).toBeFocused()
  await expect.poll(() => page.evaluate(y => Math.abs(window.scrollY - y), scroll)).toBeLessThan(5)
  expect(await page.evaluate(() => (window as any).telegramCloses)).toBe(0)

  await page.setViewportSize({ width: 320, height: 740 })
  await page.addStyleTag({ content: 'html { font-size: 150%; }' })
  await first.evaluate(row => window.scrollBy(0, row.getBoundingClientRect().top - 24))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await expect(second.getByRole('button', { name: `Избранное · ${longName}` })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('menu-list-large-text.png'), scale: 'css' })
  await second.getByRole('button', { name: /Открыть позицию/ }).click()
  const plain = page.getByRole('dialog', { name: longName })
  await expect(plain.getByRole('heading', { name: longName })).toBeVisible()
  await expect(plain.getByRole('img')).toHaveCount(0)
  await plain.getByRole('button', { name: 'Закрыть' }).click()
  await page.locator('[data-menu-item-id="303"]').getByRole('button', { name: /Открыть позицию/ }).click()
  const failed = page.getByRole('dialog', { name: 'Имбирный чай' })
  await expect(failed.getByText('Фото недоступно.')).toBeVisible()
  await expect(failed.getByText('Имбирь, липовый мёд и лимон.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(api.commerceWrites).toEqual([])
  expect(api.writes).toEqual([])
})

test('guest photos survive a transient refresh and recover in the list after opening details', async ({ page }) => {
  await setup(page)
  let mode: 'fail' | 'available' | 'transient' | 'denied' = 'fail'
  const reads: string[] = []
  await page.route('**/menu/items/301/photo/**', async route => {
    const thumbnail = route.request().url().endsWith('/thumbnail')
    reads.push(thumbnail ? 'small' : 'full')
    if (mode === 'denied') return route.fulfill({ status: 403 })
    if (mode === 'transient' || (thumbnail && mode === 'fail')) return route.fulfill({ status: 503 })
    return route.fulfill({ body: image, contentType: 'image/png', headers: { ETag: '"menu-image"' } })
  })
  await page.goto(menu)
  await page.getByRole('button', { name: /^Чай ·/ }).click()
  const card = page.locator('[data-menu-item-id="301"]')
  const thumb = card.locator('img')
  const open = card.locator('.menu-item-open')
  await expect(card.locator('.menu-item-photo-thumbnail')).toHaveAttribute('data-unavailable', 'true')
  expect(reads).toEqual(['small', 'small'])
  await open.click()
  await expect(page.locator('.menu-photo-full')).toHaveAttribute('data-quality', 'full')
  await expect(thumb).toBeVisible()
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(thumb).toBeVisible()
  expect(reads).toEqual(['small', 'small', 'full'])

  mode = 'transient'
  const original = await thumb.elementHandle()
  const previous = await thumb.getAttribute('src')
  const refresh = page.getByRole('button', { name: 'Обновить', exact: true })
  await refresh.click()
  await expect.poll(() => reads.length).toBe(5)
  await expect(thumb).toHaveAttribute('src', previous!)
  expect(await original!.evaluate(el => el.isConnected)).toBe(true)
  await open.click()
  const hero = page.locator('.menu-photo-full')
  await expect.poll(() => reads.filter(value => value === 'full').length).toBe(3)
  await expect(hero).toHaveAttribute('src', previous!)
  await expect(hero).toBeVisible()
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  mode = 'denied'
  await open.click()
  await expect(page.getByText('Фото недоступно.')).toBeVisible()
  await expect(thumb).toBeHidden()
  await expect(hero).toBeHidden()
  expect(reads).toEqual(['small', 'small', 'full', 'small', 'small', 'full', 'full', 'full'])
})

test('guest photos share a pending list read and isolate dialog cancellation and account changes', async ({ page }) => {
  await setup(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const reads: string[] = []
  await page.route('**/menu/items/301/photo/**', async route => {
    reads.push(route.request().url().endsWith('/thumbnail') ? 'small' : 'full')
    await pending
    await route.fulfill({ body: image, contentType: 'image/png' })
  })
  await page.goto(menu)
  await page.getByRole('button', { name: /^Чай ·/ }).click()
  await expect.poll(() => reads).toEqual(['small'])
  const card = page.locator('[data-menu-item-id="301"]')
  await card.locator('.menu-item-open').click()
  await expect.poll(() => reads).toEqual(['small', 'full'])
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  release()
  await expect(card.locator('img')).toBeVisible()
  expect(reads).toEqual(['small', 'full'])
  await page.evaluate(() => {
    const tg = (window as any).Telegram.WebApp
    tg.initDataUnsafe.user.id += 1
    tg.initData = 'different-launch'
    window.dispatchEvent(new Event('focus'))
  })
  await expect(page.locator('.menu-photo-thumbnail[src]')).toHaveCount(0)
})

test('guest photos revalidate returns and discard replaced or removed IDs', async ({ page }) => {
  const api = await setup(page)
  const replacement = 'd99eb5a3-6bb8-4a83-aa7c-3ae36e2bdf31'
  let id: string | null = photoId
  const reads: Array<[string, string | undefined]> = []
  await page.route('**/venue/101/menu', async route => {
    const first = { id: 301, name: favorite.name, priceMinor: 15000, currency: 'RUB', isAvailable: true, photoId: id }
    await route.fulfill({ json: { venueId: 101, categories: [{ id: 201, name: 'Чай', items: [first] }] } })
  })
  await page.route('**/menu/items/301/photo/**', async route => {
    const request = route.request()
    const uuid = request.url().split('/').at(-2)!
    const tag = '"' + uuid + '"'
    const conditional = request.headers()['if-none-match']
    reads.push([uuid, conditional])
    // WebKit routing cannot fulfill 304. The real Ktor fixture covers a bodyless response.
    await route.fulfill({ body: image, contentType: 'image/png', headers: { ETag: tag } })
  })
  await page.goto(menu)
  const category = page.getByRole('button', { name: /^Чай ·/ })
  await category.click()
  const thumb = page.locator('.menu-photo-thumbnail')
  await expect(thumb).toBeVisible()
  await page.locator('.menu-category-back').click()
  await category.click()
  await expect(thumb).toBeVisible()
  expect(reads).toEqual([[photoId, undefined], [photoId, '"' + photoId + '"']])
  const refresh = page.getByRole('button', { name: 'Обновить', exact: true })
  const previous = await thumb.getAttribute('src')
  id = replacement
  await refresh.click()
  await expect.poll(() => reads.at(-1)).toEqual([replacement, undefined])
  await expect(thumb).toBeVisible()
  await expect(thumb).not.toHaveAttribute('src', previous!)
  id = null
  await refresh.click()
  await expect(thumb).toHaveCount(0)
  expect(reads.length).toBe(3)
  expect(api.commerceWrites).toEqual([])
})

test('guest photos revalidate once on resume and stay hidden until access is confirmed', async ({ page }) => {
  await setup(page)
  let reads = 0
  let release!: () => void
  const permission = new Promise<void>(resolve => { release = resolve })
  await page.route('**/menu/items/301/photo/**', async route => {
    if (++reads === 1) return route.fulfill({ contentType: 'image/png', body: image, headers: { ETag: '"first"' } })
    await permission
    await route.fulfill({ status: 403 })
  })
  await page.goto(menu)
  await page.getByRole('button', { name: /^Чай ·/ }).click()
  const thumb = page.locator('.menu-photo-thumbnail')
  await expect(thumb).toBeVisible()
  await page.evaluate(() => {
    for (const event of ['pagehide', 'pageshow', 'focus']) window.dispatchEvent(new Event(event))
  })
  await expect.poll(() => reads).toBe(2)
  await expect(thumb).not.toHaveAttribute('src')
  release()
  await expect(page.locator('.menu-item-photo-thumbnail')).toHaveAttribute('data-unavailable', 'true')
  await expect(thumb).not.toHaveAttribute('src')
  expect(reads).toBe(2)
})

test('guest photos survive temporary menu failure but disappear on venue denial before menu resolves', async ({ page }) => {
  await setup(page)
  await page.goto(menu)
  await page.getByRole('button', { name: /^Чай ·/ }).click()
  const thumb = page.locator('.menu-photo-thumbnail')
  const refresh = page.locator('.guest-venue-refresh')
  await expect(thumb).toBeVisible()
  const original = await thumb.getAttribute('src')
  await page.route('**/venue/101/menu', route => route.fulfill({ status: 503 }), { times: 1 })
  await refresh.click()
  await expect(page.getByText(/^Меню не обновилось/)).toBeVisible()
  await expect(thumb).toHaveAttribute('src', original!)
  await expect(page.locator('.menu-body')).toHaveAttribute('inert')
  await refresh.click()
  await expect(page.locator('.menu-body')).not.toHaveAttribute('inert')
  await expect(thumb).toBeVisible()

  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/venue/101/menu', async route => { await pending; await route.fallback() })
  await page.route('**/venue/101', route => route.fulfill({ status: 404 }))
  try {
    await refresh.click()
    await expect(thumb).toHaveCount(0)
  } finally {
    release()
  }
})

test('guest photos load only visible rows on a long menu and release them on navigation', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const items = Array.from({ length: 100 }, (_, index) => ({
    id: 301 + index, name: 'Чай ' + index, priceMinor: 19000, currency: 'RUB',
    isAvailable: true, photoId: photoId.slice(0, -3) + String(100 + index)
  }))
  await page.route('**/venue/101/menu', route =>
    route.fulfill({ json: { categories: [{ id: 201, name: 'Чай', items }] } }))
  const reads: string[] = []
  await page.route('**/menu/items/*/photo/**', route => {
    reads.push(route.request().url())
    return route.fulfill({ contentType: 'image/png', body: image })
  })
  await page.goto(menu)
  await page.getByRole('button', { name: /^Чай ·/ }).click()
  const images = page.locator('.menu-photo-thumbnail')
  await expect(images).toHaveCount(100)
  await expect(images.first()).toBeVisible()
  await page.locator('.menu-item-photo-thumbnail').last().scrollIntoViewIfNeeded()
  await expect(images.last()).toBeVisible()
  await expect(images.first()).not.toHaveAttribute('src')
  expect(reads.every(path => path.endsWith('/thumbnail'))).toBe(true)
  expect(reads.length).toBeLessThan(20)
  await page.locator('.menu-category-back').click()
  await expect(images).toHaveCount(0)
})

test('guest photos keep a persistent retry explanation after a menu timeout', async ({ page }) => {
  await setup(page)
  await page.clock.install()
  await page.goto(menu)
  await page.getByRole('button', { name: /^Чай ·/ }).click()
  const thumb = page.locator('.menu-photo-thumbnail')
  await expect(thumb).toBeVisible()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/venue/101/menu', async route => { await pending; await route.fallback() }, { times: 1 })
  const started = page.waitForRequest('**/venue/101/menu')
  const retry = page.locator('.guest-venue-refresh')
  try {
    await retry.click()
    await started
    await page.clock.fastForward(15_001)
    const explanation = page.getByText(/^Меню не обновилось/)
    await expect(explanation).toBeVisible()
    await page.clock.fastForward(3_000)
    await expect(explanation).toBeVisible()
    await expect(thumb).toBeVisible()
    await expect(page.locator('.menu-body')).toHaveAttribute('inert')
  } finally {
    release()
  }
  await retry.click()
  await expect(page.locator('.menu-body')).not.toHaveAttribute('inert')
  await expect(page.getByText(/^Меню не обновилось/)).toHaveCount(0)
})
