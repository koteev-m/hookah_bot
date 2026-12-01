import { expect, test, type Page, type Route } from '@playwright/test'
import type { VenuePromotionDto } from '../src/shared/api/venueDtos'
import { telegramLaunchInitData } from './fixtures/telegram-launch'

const actor = 7001
const venueId = 101
const promotion = (id: number, fields: Partial<VenuePromotionDto> = {}): VenuePromotionDto => ({
  id,
  title: 'Акция ' + id,
  description: 'Условия предложения',
  startsAt: '2030-01-10T12:00:01Z',
  endsAt: '2030-01-10T12:00:02Z',
  status: 'ACTIVE',
  templateType: 'TEXT_ONLY',
  ...fields
})

async function setup(page: Page, respond: (route: Route, read: number) => Promise<void>) {
  const activity = { reads: 0, writes: [] as string[] }
  await page.addInitScript(({ initData, actor }) => {
    Object.assign(window, { Telegram: { WebApp: { initData, initDataUnsafe: { user: { id: actor } }, ready() {}, expand() {} } } })
  }, { initData: telegramLaunchInitData, actor })
  await page.route('https://**/*', route => route.abort())
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    const method = route.request().method()
    if (path === '/api/auth/telegram') {
      return route.fulfill({ json: { token: 'synthetic-promotion-session', user: { telegramUserId: actor }, expiresAtEpochSeconds: 4_102_444_800 } })
    }
    if (path === '/api/venue/me') {
      return route.fulfill({ json: { userId: actor, venues: [{ venueId, venueName: 'Микс', venueStatus: 'PUBLISHED', role: 'MANAGER', permissions: [] }] } })
    }
    if (path === '/api/venue/101/promotions' && method === 'GET') {
      return respond(route, ++activity.reads)
    }
    if (path.startsWith('/api/venue/101/promotions/')) activity.writes.push(method)
    return route.fulfill({ json: { items: [] } })
  })
  return activity
}

function list(route: Route, items: VenuePromotionDto[]) {
  return route.fulfill({ json: { venueId, timezone: 'Europe/Moscow', items } })
}

const deferred = () => {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

test('promotion tabs show loading and errors separately from a successful empty snapshot', async ({ page }) => {
  const request = deferred()
  const retry = deferred()
  await setup(page, async (route, read) => {
    if (read === 1) {
      await request.promise
      return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_UNAVAILABLE' } } })
    }
    await retry.promise
    return list(route, [])
  })
  await page.goto('?mode=venue#/promotions')
  const current = page.getByRole('tab', { name: 'Текущие' })
  const archive = page.getByRole('tab', { name: 'Архив' })
  const currentEmpty = page.getByText('Текущих акций пока нет.')
  const archiveEmpty = page.getByText('Архивных акций пока нет.')
  await expect(page.getByText('Загрузка...', { exact: true })).toBeVisible()
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'true')
  await expect(currentEmpty).toBeHidden()
  await archive.click()
  await expect(archiveEmpty).toBeHidden()
  request.release()
  await expect(page.getByRole('button', { name: 'Повторить' })).toBeVisible()
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false')
  await expect(archiveEmpty).toBeHidden()
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(archiveEmpty).toBeHidden()
  retry.release()
  await expect(archive).toHaveAttribute('aria-selected', 'true')
  await expect(archiveEmpty).toBeVisible()
  await current.click()
  await expect(currentEmpty).toBeVisible()
})

test('promotion tabs have a non-color marker and a full keyboard path to a read-only archive', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' })
  await setup(page, route => list(route, [
    promotion(1, { status: 'PAUSED' }),
    promotion(2, { status: 'DRAFT' }),
    promotion(1, { status: 'ARCHIVED' })
  ]))
  await page.goto('?mode=venue#/promotions')
  const current = page.getByRole('tab', { name: 'Текущие' })
  const archive = page.getByRole('tab', { name: 'Архив' })
  await expect.poll(() => page.locator('[data-promotion-id="1"]').count()).toBe(1)
  await expect(current).toHaveCSS('text-decoration-line', 'underline')
  await expect(archive).toHaveCSS('text-decoration-line', 'none')
  await current.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(archive).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(current).toBeFocused()
  await page.keyboard.press('End')
  await expect(archive).toBeFocused()
  await expect(archive).toHaveCSS('text-decoration-line', 'underline')
  await expect(archive).toHaveCSS('outline-style', 'solid')
  await expect(archive).toHaveAttribute('tabindex', '0')
  await expect(current).toHaveAttribute('tabindex', '-1')
  const archivedPanel = page.getByRole('tabpanel', { name: 'Архив' })
  await expect(archivedPanel.getByText('Акция 1')).toBeVisible()
  await expect(archivedPanel.getByRole('button')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(archivedPanel).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(archive).toBeFocused()
  await page.keyboard.press('Home')
  await expect(current).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('tabpanel', { name: 'Текущие' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Редактировать' })).toBeFocused()
})

test('open promotion screen follows inclusive time boundaries without writes or a reload', async ({ page }) => {
  const reference = new Date('2030-01-10T12:00:00Z')
  await page.clock.install({ time: new Date(reference.getTime() - 10_000) })
  await page.clock.pauseAt(reference)
  const activity = await setup(page, route => list(route, [
    promotion(1),
    promotion(2, { endsAt: null }),
    promotion(3, { endsAt: 'invalid-end' }),
    promotion(4, { startsAt: '2030-02-30T12:00:00Z', endsAt: null }),
    promotion(5, { startsAt: '2030-01-11T12:00:00Z', endsAt: '2030-01-10T12:00:00Z' }),
    promotion(6, { startsAt: null, endsAt: null }),
    promotion(7, { startsAt: '2030-01-10T12:00:10Z', endsAt: null }),
    promotion(8, { startsAt: '2030-01-10T12:00:01.000100Z', endsAt: null })
  ]))
  await page.goto('?mode=venue#/promotions')
  const card = (id: number) => page.locator('[data-promotion-id="' + id + '"]')
  await expect(card(1)).toHaveAttribute('data-effective-state', 'SCHEDULED')
  await expect(card(2)).toContainText('без даты окончания')
  for (const id of [3, 4, 5]) await expect(card(id)).toHaveAttribute('data-effective-state', 'INVALID_PERIOD')
  await expect(card(3)).toContainText('некорректная дата')
  await expect(card(3)).not.toContainText('invalid-end')
  await expect(card(6)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')

  await card(1).getByRole('button', { name: 'Приостановить' }).focus()
  await page.clock.runFor(999)
  await expect(card(1)).toHaveAttribute('data-effective-state', 'SCHEDULED')
  await page.clock.runFor(1)
  await expect(card(1)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')
  await expect(card(2)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')
  await expect(card(8)).toHaveAttribute('data-effective-state', 'SCHEDULED')
  await expect(card(1).getByRole('button', { name: 'Приостановить' })).toBeFocused()
  await page.clock.runFor(1_000)
  await expect(card(8)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')
  await expect(card(1)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')
  await page.clock.runFor(1)
  await expect(card(1)).toHaveAttribute('data-effective-state', 'EXPIRED')
  await expect(card(1).getByRole('button', { name: 'Продлить период' })).toBeVisible()
  await expect(card(1).getByRole('button', { name: 'Редактировать' })).toBeFocused()
  await expect(card(1).getByRole('button', { name: 'Архивировать' })).toBeVisible()
  await expect(card(2)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')
  await expect(card(7)).toHaveAttribute('data-effective-state', 'SCHEDULED')
  await page.clock.setSystemTime(new Date(reference.getTime() + 11_000))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(card(7)).toHaveAttribute('data-effective-state', 'ACTIVE_NOW')
  expect(activity).toEqual({ reads: 1, writes: [] })

  await card(4).getByRole('button', { name: 'Редактировать' }).click()
  await expect(page.getByLabel('Начало', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Сохранить изменения' }).click()
  await expect(page.getByText('Укажите начало акции.')).toBeVisible()
  expect(activity.writes).toEqual([])
})
