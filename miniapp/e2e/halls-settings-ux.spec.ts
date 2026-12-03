import { expect, test, type Page } from '@playwright/test'
import wire from './fixtures/seating-http.json' with { type: 'json' }
import type { HallState, SeatingCommand } from '../src/shared/api/seating'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
const fixture = () => {
  const data = structuredClone(wire.empty) as HallState
  data.imageUploadAvailable = true
  data.halls = [{ id: 10, name: 'Основной зал', active: true, revision: 0, planId: null, planWidth: null, planHeight: null }]
  data.tables.forEach((table, i) => { Object.assign(table, { number: 101 + i, hallId: 10, capacity: i === 0 ? 4 : null }) })
  return data
}

async function mockVenue(page: Page, role = 'OWNER') {
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.addInitScript(() => {
    const listeners = new Set<() => void>()
    Reflect.set(window, 'Telegram', { WebApp: {
      initData: 'user=%7B%22id%22%3A1001%7D&hash=synthetic',
      initDataUnsafe: { user: { id: 1001 } },
      BackButton: { onClick: (listener: () => void) => listeners.add(listener), offClick: (listener: () => void) => listeners.delete(listener) }
    } })
    Reflect.set(window, 'clickHallBackButton', () => listeners.forEach(listener => listener()))
  })
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) return route.fallback()
    if (path === '/api/auth/telegram') {
      return route.fulfill({ json: { token: 'synthetic', user: { telegramUserId: 1001 }, expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 } })
    }
    if (path === '/api/venue/me') {
      return route.fulfill({ json: { userId: 1001, venues: [{ venueId: 1, venueName: 'Синтетическое заведение', venueStatus: 'PUBLISHED', role, permissions: ['TABLE_VIEW', 'BOOKING_VIEW'] }] } })
    }
    return route.fulfill({ json: { unreadCount: 0, calls: [], items: [], linked: false } })
  })
}

function samplePlan(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 800; canvas.height = 560
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ebe9df'; ctx.fillRect(0, 0, 800, 560)
    ctx.strokeStyle = '#858981'; ctx.lineWidth = 8
    ctx.beginPath(); ctx.moveTo(429, 532); ctx.lineTo(28, 532); ctx.lineTo(28, 28)
    ctx.lineTo(772, 28); ctx.lineTo(772, 532); ctx.lineTo(560, 532); ctx.stroke()
    ctx.strokeStyle = '#9da199'; ctx.lineWidth = 4
    ctx.strokeRect(28, 28, 80, 123); ctx.strokeRect(549, 28, 60, 88); ctx.strokeRect(664, 28, 108, 110)
    ctx.strokeRect(28, 423, 94, 109)
    ctx.fillStyle = '#c4c8bd'
    ctx.beginPath()
    ctx.roundRect(140, 48, 370, 52, 8); ctx.roundRect(628, 189, 58, 235, 13); ctx.roundRect(160, 378, 226, 62, 12)
    ctx.fill()
    ctx.fillStyle = '#454b44'; ctx.font = '22px sans-serif'; ctx.textAlign = 'center'
    ctx.fillText('БАР', 320, 82); ctx.fillText('Вход', 495, 520)
    return canvas.toDataURL().split(',')[1]
  }).then(value => Buffer.from(value, 'base64'))
}

for (const theme of ['dark', 'light'] as const) test(`built Venue hall settings exposes list, inline forms, upload and visual placement in ${theme}`, async ({ page }, testInfo) => {
  const data = fixture()
  await mockVenue(page)
  const png = await samplePlan(page)
  const commands: SeatingCommand[] = []
  await page.route('**/api/venue/1/hall', route => route.fulfill({ json: data }))
  await page.route('**/api/venue/1/hall/10/plans', route => route.fulfill({ json: { id: 'sample', width: 800, height: 560 } }))
  await page.route('**/api/venue/1/hall/10/plans/sample', route => route.fulfill({ contentType: 'image/png', body: png }))
  await page.route('**/api/venue/1/hall/commands', route => {
    const command = route.request().postDataJSON() as SeatingCommand
    commands.push(command)
    if (command.action === 'PLAN') {
      Object.assign(data.halls[0], { planId: 'sample', planWidth: 800, planHeight: 560, revision: 1 })
      data.tables.forEach(table => { table.layout = null; table.revision++ })
    }
    if (command.action === 'TABLE') {
      const table = data.tables.find(table => table.id === command.id)!
      table.layout = command.layout!; table.revision++
    }
    if (command.action === 'RULES') data.rules = { ...command.rules!, revision: data.rules.revision + 1 }
    return route.fulfill({ json: { id: command.id ?? 1, revision: 1 } })
  })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto('?mode=venue&venueId=1#/hall-settings')
  const screen = page.locator('.screen-root')
  const shot = async (name: string) => {
    if (!process.env.HT_HALL_SCREENSHOTS) return
    await screen.screenshot({ path: testInfo.outputPath(`${theme}-${name}.png`), animations: 'disabled', style: '.venue-owner-nav { visibility: hidden; }' })
  }
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme)
  await expect(screen.getByRole('heading', { name: 'Стол №103' })).toBeVisible()
  await expect(screen.getByRole('link', { name: 'Назад к настройкам заведения' })).toHaveCount(1)
  await shot('01-list')
  await screen.getByRole('button', { name: '+ Добавить зал' }).click()
  await expect(screen.getByLabel('Название зала')).toBeInViewport()
  await shot('02-new-hall')
  await screen.getByRole('button', { name: 'Отмена', exact: true }).click()
  await screen.locator('[data-table-id="1"]').getByRole('button', { name: 'Редактировать стол' }).click()
  await expect(screen.getByLabel('Номер стола')).toBeInViewport()
  await shot('03-table')
  await screen.getByRole('button', { name: 'Отмена', exact: true }).click()
  await screen.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect(screen.getByRole('heading', { name: 'Схема не загружена' })).toBeVisible()
  await shot('04-empty-plan')
  const chooser = page.waitForEvent('filechooser')
  await screen.getByRole('button', { name: 'Загрузить изображение' }).click()
  const picker = await chooser
  expect(await picker.element().getAttribute('accept')).toContain('image/jpeg,image/png')
  await picker.setFiles({ name: 'hall.png', mimeType: 'image/png', buffer: png })
  await screen.getByRole('button', { name: 'Загрузить выбранный план' }).click()
  expect(commands).toHaveLength(0)
  await screen.getByRole('button', { name: 'Сохранить изображение' }).click()
  await expect(screen.getByText('Схема выключена')).toBeVisible()
  await expect(screen.getByLabel('Стол для размещения')).toHaveCount(0)
  await screen.getByRole('button', { name: 'Включить схему' }).click()
  expect(commands[1].rules).toMatchObject({ usePlan: true, guestTableChoice: false })
  const table = screen.getByLabel('Стол для размещения')
  await expect(table).toHaveValue('1')
  const canvas = screen.locator('.hall-plan-canvas')
  const rect = (await canvas.boundingBox())!
  await canvas.tap({ position: { x: .28 * rect.width, y: .43 * rect.height } })
  await screen.getByRole('button', { name: 'Сохранить расположение' }).click()
  await expect(screen.getByText('Сохранено.', { exact: true })).toBeVisible()
  await table.selectOption('2')
  await canvas.tap({ position: { x: .67 * rect.width, y: .44 * rect.height } })
  await screen.getByRole('button', { name: /Круг$/ }).click()
  await screen.getByRole('button', { name: 'Сохранить расположение' }).click()
  await expect(screen.getByText('Сохранено.', { exact: true })).toBeVisible()
  await table.selectOption('1')
  const marker = screen.getByRole('button', { name: /^Стол №101,/ })
  await expect(marker).toBeVisible()
  const markerWidth = () => marker.evaluate(node => parseFloat(node.style.width))
  const originalWidth = await markerWidth()
  await screen.getByRole('button', { name: 'Увеличить стол' }).click()
  await expect.poll(markerWidth).toBeCloseTo(originalWidth + 2, 1)
  await screen.getByRole('button', { name: 'Уменьшить стол' }).click()
  await expect.poll(markerWidth).toBeCloseTo(originalWidth, 1)
  await screen.getByLabel('Размер стола').fill('20')
  await expect.poll(markerWidth).toBeCloseTo(20, 1)
  await expect(screen.getByRole('button', { name: 'Сохранить расположение' })).toBeEnabled()
  await shot('05-plan-editor')
  await screen.getByRole('button', { name: 'Отмена изменений' }).click()
  await expect(screen.getByRole('button', { name: 'Сохранить расположение' })).toBeDisabled()
  expect(commands.map(cmd => cmd.action)).toEqual(['PLAN', 'RULES', 'TABLE', 'TABLE'])
  await page.evaluate(() => Reflect.get(window, 'clickHallBackButton')())
  await expect(page).toHaveURL(/#\/settings$/)
})

test('scheme has a list return without halls, and exposes a retry after image read failure', async ({ page }) => {
  const data = fixture()
  const halls = data.halls.splice(0)
  const plan = await samplePlan(page)
  await mockVenue(page)
  await page.route('**/api/venue/1/hall', route => route.fulfill({ json: data }))
  await page.goto('?mode=venue&venueId=1#/hall-settings')
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Залы ещё не добавлены' })).toBeVisible()
  await page.getByRole('button', { name: 'Перейти к списку' }).click()
  await expect(page.getByRole('heading', { name: 'Стол №101' })).toBeVisible()
  data.halls.push(...halls)
  data.rules.usePlan = true
  Object.assign(halls[0], { planId: 'sample', planWidth: 800, planHeight: 560 })
  let first = true
  await page.route('**/api/venue/1/hall/10/plans/sample', route => {
    if (first) { first = false; return route.fulfill({ status: 503 }) }
    return route.fulfill({ contentType: 'image/png', body: plan })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect(page.getByText('Не удалось загрузить схему.', { exact: false })).toBeVisible()
  await expect(page.getByLabel('Стол для размещения')).toBeHidden()
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByLabel('Стол для размещения')).toBeVisible()
})

test('staff cannot open hall settings and a denied venue does not display its hall data', async ({ page, browser }) => {
  await mockVenue(page, 'STAFF')
  let staffReads = 0
  await page.route('**/api/venue/*/hall', route => { staffReads++; return route.fulfill({ status: 403 }) })
  await page.goto('?mode=venue&venueId=1#/hall-settings')
  await expect(page.getByRole('heading', { name: 'Недостаточно прав' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Залы и столы' })).toHaveCount(0)
  expect(staffReads).toBe(0)

  const context = await browser.newContext({ baseURL: new URL('/miniapp/', page.url()).href })
  try {
    const manager = await context.newPage()
    await mockVenue(manager, 'MANAGER')
    let deniedReads = 0
    await manager.route('**/api/venue/1/hall', route => {
      deniedReads++
      return route.fulfill({ status: 403, json: { error: { message: 'Доступ к заведению отозван.' } } })
    })
    await manager.goto('?mode=venue&venueId=1#/hall-settings')
    await expect(manager.getByRole('status')).toHaveText('Доступ к заведению отозван.')
    await expect(manager.getByRole('button', { name: 'Схема', exact: true })).toHaveCount(0)
    expect(deniedReads).toBe(1)
  } finally {
    await context.close()
  }
})
