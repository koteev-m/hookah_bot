import { expect, test, type Page } from '@playwright/test'
import qr from './fixtures/table-qr.json' with { type: 'json' }

const photoId = 'c99eb5a3-6bb8-4a83-aa7c-3ae36e2bdf31'
const full = '/api/public/table/menu/items/11/photo/' + photoId
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQT7tNU8QwasGoBaMWjFowasGoBaMWDBULABA5gEwDyoAhAAAAAElFTkSuQmCC',
  'base64'
)

async function openMenu(page: Page) {
  const photos: string[] = []
  const state = { denied: false, photos }
  const tea = { id: 11, name: 'Чай с лимоном', isAvailable: true, priceMinor: 12000, currency: 'RUB', photoId }
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const headers = await request.allHeaders()
    const token = headers['x-table-token']
    const table = { venueName: 'Микс', tableNumber: token === 'second' ? 9 : 7, direct: false }
    if (url.pathname === '/api/public/table') return route.fulfill({ json: table })
    if (url.pathname === '/api/public/table/menu') {
      const items = token === 'second' ? [{ ...tea, name: 'Вода', photoId: null }] : [
        tea, { ...tea, id: 12, name: 'Кофе', photoId: null },
        { ...tea, id: 13, name: 'Морс', isAvailable: false },
        { ...tea, id: 14, name: 'Сок', photoId: '../other' }
      ]
      return route.fulfill({ json: { table, menu: { venueId: 1, categories: [{ id: 1, name: 'Напитки', items }] } } })
    }
    expect(request.method()).toBe('GET')
    expect([full, full + '/thumbnail']).toContain(url.pathname)
    expect(url.search).toBe('')
    expect(headers.authorization).toBeUndefined()
    expect(headers.cookie).toBeUndefined()
    expect(token).toBe(qr.tableToken)
    photos.push(url.pathname)
    if (state.denied) return route.fulfill({ status: 404 })
    return route.fulfill({ body: image, contentType: 'image/png' })
  })
  await page.goto('table.html#' + qr.tableToken)
  await page.getByRole('button', { name: 'В браузере' }).click()
  await expect(page.locator('.menu-photo-thumbnail')).toBeVisible()
  expect(photos).toEqual([full + '/thumbnail'])
  return state
}

test('QR menu shows only visible item photos and releases them on a table change', async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: 'fixture', value: 'private', url: new URL('/', baseURL).href }])
  const state = await openMenu(page)
  await page.getByRole('button', { name: /Открыть позицию «Чай с лимоном»/ }).click()
  const photo = page.getByRole('dialog').getByRole('img', { name: 'Фото позиции «Чай с лимоном»' })
  await expect(photo).toBeVisible()
  await expect(photo).toHaveAttribute('src', /^blob:/)
  expect(state.photos).toEqual([full + '/thumbnail', full])
  const urls = await page.locator('.menu-photo-thumbnail, .menu-photo-full')
    .evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).src))
  await page.evaluate(() => { location.hash = 'second' })
  await expect(page.getByText('Стол №9')).toBeVisible()
  await page.getByRole('button', { name: 'В браузере' }).click()
  await expect(page.getByText('Вода')).toBeVisible()
  await expect(page.locator('.menu-item-photo-frame')).toHaveCount(0)
  const revoked = await page.evaluate(urls => Promise.all(urls.map(url => fetch(url).then(() => false, () => true))), urls)
  expect(revoked).toEqual([true, true])
})

test('QR photo denial removes its old preview and still allows adding the item', async ({ page }) => {
  const state = await openMenu(page)
  state.denied = true
  await page.getByRole('button', { name: /Открыть позицию «Чай с лимоном»/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Фото недоступно.')).toBeVisible()
  await expect(page.locator('.menu-photo-thumbnail')).toHaveCount(0)
  await dialog.getByRole('button', { name: /Добавить/ }).click()
  await expect(page.locator('.table-basket')).toContainText('Корзина (1)')
})
