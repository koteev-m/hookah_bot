// Browser portion of the PostgreSQL and synthetic Telegram menu photo acceptance fixture.
const { chromium, expect } = require('@playwright/test')
const { createHmac, randomUUID } = require('node:crypto')

const [port, phase, replacementRgb] = process.argv.slice(2)
const origin = `http://127.0.0.1:${port}`
const ownerId = 8411
const guestId = 8412
const venueId = 101
const categoryId = 201
const itemId = 301
const itemName = 'Чай с фото'
const plainName = 'Чай без фото'
const ownerPhotoPath = `/api/venue/menu/items/${itemId}/photo`
const guestPhotoPath = `/api/guest/venue/${venueId}/menu/items/${itemId}/photo/`
const originalRgb = [31, 102, 219]
const original = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQT7tNU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULABA5gEwDyoAhAAAAAElFTkSuQmCC', 'base64')

function signedLaunch(id) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id, first_name: 'Fixture' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:menu-photo-fixture').digest()
  const data = Object.entries(fields).map(([name, value]) => `${name}=${value}`).join('\n')
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(data).digest('hex') }).toString()
}

async function withRole(browser, id, verify) {
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } })
  try {
    await context.route(url => (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin, route => route.abort())
    await context.addInitScript(({ initData, id }) => {
      window.Telegram = { WebApp: { initData, initDataUnsafe: { user: { id } }, ready() {}, expand() {} } }
    }, { initData: signedLaunch(id), id })
    await verify(await context.newPage())
  } finally {
    await context.close()
  }
}

async function checkImage(image, rgb) {
  await expect(image).toBeVisible()
  await expect(image).toHaveAttribute('src', /^blob:/)
  const pixel = await image.evaluate(async image => {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0, 1, 1)
    return Array.from(context.getImageData(0, 0, 1, 1).data)
  })
  expect(pixel).toEqual([...rgb, 255])
}

function observePhotoReads(page, pathPrefix) {
  const reads = []
  page.on('response', response => {
    if (response.request().method() === 'GET' && new URL(response.url()).pathname.startsWith(pathPrefix)) {
      reads.push(response)
    }
  })
  return reads
}

function verifyPhotoResponse(response) {
  expect(response.status()).toBe(200)
  expect(response.request().headers().authorization).toMatch(/^Bearer /)
  expect(response.headers()['content-type']).toMatch(/^image\/(png|jpeg)/)
  expect(response.headers()['cache-control']).toMatch(/\bno-store\b/)
}

async function verifyOwner(page, rgb) {
  const reads = observePhotoReads(page, `${ownerPhotoPath}/`)
  await page.goto(`${origin}/miniapp/?mode=venue&venueId=${venueId}#/menu`)
  const editing = page.locator('details.venue-menu-editing')
  await editing.locator(':scope > summary').click()
  const category = editing.locator(`[data-category-id="${categoryId}"]`)
  await category.locator(':scope > summary').click()
  const row = category.locator(`[data-item-id="${itemId}"]`)
  const editor = row.locator('.venue-menu-photo-editor')
  await editor.getByText('Фото позиции', { exact: true }).click()
  const image = editor.getByRole('img', { name: `Фото позиции «${itemName}»` })
  if (phase === 'create') {
    await expect(editor.getByText('Фото не добавлено')).toBeVisible()
    await editor.getByLabel('Выбрать фото').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: original })
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === ownerPhotoPath),
      editor.getByRole('button', { name: 'Сохранить фото' }).click()
    ])
    expect(saved.status()).toBe(200)
    expect((await saved.json()).photoId).toMatch(/^[a-f0-9-]{36}$/)
    await expect(editor.getByText('Фото сохранено.')).toBeVisible()
  }
  if (phase !== 'absent') {
    await checkImage(image, rgb)
    expect(reads).toHaveLength(1)
    verifyPhotoResponse(reads[0])
  } else {
    await expect(editor.getByText('Фото не добавлено')).toBeVisible()
    await expect(image).toHaveCount(0)
    expect(reads).toHaveLength(0)
  }
  await expect(row.getByRole('button', { name: 'Править позицию' })).toBeEnabled()
}

async function verifyGuest(page, rgb) {
  const reads = observePhotoReads(page, guestPhotoPath)
  await page.goto(`${origin}/miniapp/?mode=guest#/venue/${venueId}?browseMenu=1`)
  await page.locator('.menu-category-list .menu-category-button').filter({ hasText: '2 позиций' }).click()
  const card = page.locator('.menu-category .menu-item').filter({ has: page.getByText(itemName, { exact: true }) })
  const plain = page.locator('.menu-category .menu-item').filter({ has: page.getByText(plainName, { exact: true }) })
  await expect(plain).toBeVisible()
  await expect(plain.locator('img')).toHaveCount(0)
  await expect(card.getByText(itemName, { exact: true })).toBeVisible()
  if (phase !== 'absent') {
    const thumbnail = card.locator('img.menu-photo-thumbnail')
    await checkImage(thumbnail, rgb)
    await card.getByRole('button', { name: `Открыть позицию «${itemName}»` }).click()
    const detail = page.getByRole('dialog', { name: itemName, exact: true })
    const full = detail.getByRole('img', { name: `Фото позиции «${itemName}»` })
    await checkImage(full, rgb)
    await expect(full).toHaveAttribute('data-quality', 'full')
    expect(await full.getAttribute('src')).not.toBe(await thumbnail.getAttribute('src'))
    expect(reads).toHaveLength(2)
    expect(new URL(reads[0].url()).pathname).toBe(new URL(reads[1].url()).pathname + '/thumbnail')
    reads.forEach(verifyPhotoResponse)
    await checkImage(full, rgb)
    await detail.getByRole('button', { name: 'Закрыть' }).click()
    await page.locator('.menu-category-back').click()
    await page.locator('.menu-category-list .menu-category-button').filter({ hasText: '2 позиций' }).click()
    await checkImage(thumbnail, rgb)
    expect(reads).toHaveLength(3)
    expect(reads[2].request().headers()['if-none-match']).toBe(reads[0].headers().etag)
    expect(reads[2].status()).toBe(304)
    expect(reads[2].headers()['cache-control']).toMatch(/\bno-store\b/)
  } else {
    await expect(card.locator('img')).toHaveCount(0)
    expect(reads).toHaveLength(0)
  }
  if (phase === 'absent') {
    await expect(page.getByText('Активное посещение', { exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Выбрать', exact: true })).toBeEnabled()
    await expect(plain.getByRole('button', { name: 'Добавить', exact: true })).toBeEnabled()
  } else {
    await expect(plain.getByRole('button', { name: 'Добавить', exact: true })).toHaveCount(0)
    await expect(page.getByText('Для заказа отсканируйте QR на столе.')).toBeVisible()
  }
}

async function run() {
  if (!/^\d{1,5}$/.test(port) || !['create', 'guest', 'replaced', 'absent'].includes(phase)) {
    throw new Error('Expected a loopback port and one phase: create, guest, replaced, absent')
  }
  const rgb = phase === 'replaced' ? replacementRgb?.split(',').map(Number) : originalRgb
  if (phase === 'replaced' && (!rgb || rgb.length !== 3 || rgb.every((value, index) => value === originalRgb[index]) ||
      rgb.some(value => !Number.isInteger(value) || value < 0 || value > 255))) {
    throw new Error('Expected a replacement RGB triplet distinct from 31,102,219')
  }
  const browser = await chromium.launch()
  try {
    if (phase !== 'guest') await withRole(browser, ownerId, page => verifyOwner(page, rgb))
    if (phase !== 'create') await withRole(browser, guestId, page => verifyGuest(page, rgb))
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
