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

async function setup(page: Page, options: { saved?: boolean; paginate?: boolean; loseWrite?: boolean } = {}) {
  const favorites = new Map<number, GuestFavoriteItemDto>(options.saved ? [[favorite.itemId, favorite]] : [])
  if (options.paginate) favorites.set(otherFavorite.itemId, otherFavorite)
  let targetAvailable = true
  let shouldLoseWrite = options.loseWrite
  const reads: Array<{ venueId: string | null; cursor: string | null }> = []
  const writes: Array<{ method: string; path: string }> = []
  const commerceWrites: string[] = []
  const photoReads: string[] = []
  const opaqueCursor = 'next+page/with=padding'

  await page.addInitScript(({ initData, actor }) => {
    Object.assign(window, { Telegram: { WebApp: { initData, initDataUnsafe: { user: { id: actor } }, ready() {}, expand() {} } } })
  }, { initData: telegramLaunchInitData, actor })
  await page.route('https://**/*', route => route.abort())
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const { pathname } = url
    if (pathname === '/api/auth/telegram') {
      return route.fulfill({ json: { token: 'favorite-test-session', user: { telegramUserId: actor }, expiresAtEpochSeconds: 4_102_444_800 } })
    }
    if (pathname === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (pathname === '/api/guest/venue/101') {
      return route.fulfill({ json: { venue: { id: 101, name: favorite.venueName, city: 'Казань', isFavorite: false } } })
    }
    if (pathname === '/api/guest/venue/101/menu') {
      const items = [favorite, otherFavorite].map(row => ({
        id: row.itemId, name: row.name, priceMinor: row.priceMinor, currency: row.currency, photoId: row.photoId,
        isAvailable: row.itemId !== favorite.itemId || targetAvailable,
        options: row.itemId === favorite.itemId ? [{ id: 51, name: 'Лимон', priceDeltaMinor: 0, isAvailable: true }] : []
      }))
      return route.fulfill({ json: { categories: [{ id: 201, name: 'Чай', categoryType: 'TEA', items }] } })
    }
    if (pathname === `/api/guest/venue/101/menu/items/301/photo/${photoId}`) {
      photoReads.push(request.headers().authorization)
      return route.fulfill({ body: image, contentType: 'image/png' })
    }
    if (pathname === '/api/guest/favorites/items') {
      const venueId = url.searchParams.get('venueId')
      const cursor = url.searchParams.get('cursor')
      reads.push({ venueId, cursor })
      const visible = [...favorites.values()].filter(item => item.itemId !== favorite.itemId || targetAvailable)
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

  return { reads, writes, commerceWrites, photoReads, opaqueCursor, setAvailable: (value: boolean) => { targetAvailable = value } }
}

test('menu favorite reconciles a lost response and current profile card opens a read-only highlight', async ({ page }) => {
  const api = await setup(page, { loseWrite: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(menu)
  await page.locator('.menu-category-button').filter({ hasText: 'Чай' }).click()
  const heart = page.getByTestId('favorite-menu-item-301')
  await expect(heart).toBeEnabled()
  await expect(heart).toHaveAttribute('aria-pressed', 'false')
  await heart.click()
  await expect(heart).toHaveAttribute('aria-pressed', 'true')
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
  const row = page.locator('[data-menu-item-id="301"]')
  await expect(row).toHaveAttribute('data-favorite-target', 'true')
  await expect(row).toBeFocused()
  await expect(row.getByRole('button', { name: 'Выбрать' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Выберите опцию' })).toHaveCount(0)
  expect(api.commerceWrites).toEqual([])
  await page.goBack()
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
