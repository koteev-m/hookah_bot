import { expect, test, type Page } from '@playwright/test'

import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

async function open(page: Page, role: 'OWNER' | 'MANAGER' | 'STAFF') {
  const dark = test.info().project.name === 'webkit'
  await page.setViewportSize(dark ? { width: 390, height: 844 } : { width: 360, height: 800 })
  await page.addInitScript(dark => {
    Object.assign(window, { Telegram: { WebApp: {
      initData: 'fixture', initDataUnsafe: { user: { id: 7 } }, ready() {}, expand() {},
      colorScheme: dark ? 'dark' : 'light', themeParams: {}, onEvent() {}, offEvent() {}
    } } })
  }, dark)
  const permissions = ['BOOKING_VIEW', 'ORDER_QUEUE_VIEW', ...(role === 'STAFF' ? [] : ['BOOKING_MANAGE'])]
  const manager = role === 'MANAGER'
  const state = {
    writes: [] as unknown[], reads: 0, error: 0, lost: false, foreign: false, enabled: manager, revision: '0',
    events: manager ? ['QUEUED', 'ACCEPTED', 'DELIVERY_FAILED', 'UNKNOWN', 'CANCELED'] : []
  }
  await page.route('https://telegram.org/js/telegram-web-app.js', r => r.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async r => {
    const req = r.request()
    const path = new URL(req.url()).pathname
    if (path === '/api/auth/telegram') return r.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: 7 }, expiresAtEpochSeconds: 4102444800
    } })
    if (path === '/api/platform/me') return r.fulfill({ status: 403, json: {} })
    if (path === '/api/guest/table/restore') return r.fulfill({ json: { visitProtocol: 1, context: null } })
    if (path === '/api/venue/me') return r.fulfill({ json: { userId: 7, venues: [{
      venueId: 1, venueName: 'Микс', role, permissions, venueStatus: 'PUBLISHED'
    }] } })
    if (path === '/api/venue/1/dashboard') return r.fulfill({ json: {
      ...dashboard, userId: 7, role, permissions, attention: [], attentionTotalAtLeast: 0, attentionComplete: true
    } })
    if (path === '/api/venue/1/booking-settings/reminders') {
      expect(req.headers().authorization).toBe('Bearer synthetic')
      if (req.method() === 'PUT') {
        state.writes.push(req.postDataJSON())
        if (!state.error) {
          state.enabled = req.postDataJSON().enabled
          state.revision = 'rev-' + state.writes.length
        }
        if (state.lost) return r.abort()
      } else {
        expect(req.method()).toBe('GET')
        state.reads++
      }
      if (state.error) return r.fulfill({ status: state.error, json: {} })
      return r.fulfill({ json: {
        venueId: state.foreign ? 2 : 1, enabled: state.enabled, revision: state.revision,
        workerConfigured: manager, zone: 'Europe/Moscow', windowStart: '10:00', windowEnd: '22:00',
        recent: state.events.map((status, i) => ({
          bookingId: 81 - i, bookingLabel: `Бронь №${5 - i} · ${15 - i}.12.2026, 19:00`, status, current: status !== 'CANCELED'
        }))
      } })
    }
    expect(req.method(), path).toBe('GET')
    if (path === '/api/venue/1/booking-settings') return r.fulfill({ json: {
      venueId: 1, holdMinutes: 30, defaultHoldMinutes: 30, minHoldMinutes: 10, maxHoldMinutes: 240, quickHoldMinutes: [30, 60]
    } })
    return r.fulfill({ status: 404, json: {} })
  })
  await page.goto('?mode=venue&venueId=1#/settings/booking')
  const card = page.getByRole('region', { name: 'Напоминания гостям' })
  const click = (name: string) => card.getByRole('button', { name, exact: true }).click()
  const shot = async (name: string) => {
    await card.evaluate(node => {
      node.scrollIntoView({ block: 'start' })
      window.scrollTo(0, document.documentElement.scrollHeight)
    })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath(name + '.png'), scale: 'css' })
  }
  return { card, click, state, shot }
}

test('M7c owner preference stays distinct from service activation and booking hold', async ({ page }) => {
  const { card, click, state, shot } = await open(page, 'OWNER')
  await expect(card).toContainText('Выключены для заведения')
  await expect(card).toContainText('Записей пока нет')
  await expect(card).toContainText('10:00–22:00 (Europe/Moscow)')
  await page.getByPlaceholder('15', { exact: true }).fill('45')
  await click('Включить напоминания')
  await click('Назад')
  expect(state.writes).toEqual([])
  await click('Включить напоминания')
  await click('Включить')
  await expect(card).toContainText('Сохранено · Включены для заведения')
  await expect(card).toContainText('Отправка в сервисе отключена')
  await expect(page.getByPlaceholder('15', { exact: true })).toHaveValue('45')
  await shot('owner')
  await click('Выключить напоминания')
  await expect(card).toContainText('не восстановятся')
  await shot('confirm')
  await click('Выключить')
  await expect(card).toContainText('Сохранено · Выключены')
  expect(state.writes).toEqual([{ enabled: true, revision: '0' }, { enabled: false, revision: 'rev-1' }])
})

test('M7c manager sees scoped results, never a presumed delivery or an edit', async ({ page }) => {
  const { card, state, shot, click } = await open(page, 'MANAGER')
  await expect(card).toContainText('Менять настройку может владелец')
  await expect(card.getByRole('button')).toHaveCount(1)
  await expect(card.locator('a')).toHaveCount(5)
  await expect(card.getByText('Принято Telegram', { exact: false })).toHaveCount(1)
  for (const label of ['Ошибка отправки', 'Результат неизвестен', 'Отменено', 'В очереди']) {
    await expect(card).toContainText(label)
  }
  await expect(card).not.toContainText(/доставлено/i)
  await expect(card.locator('a').first()).toContainText('Бронь №5 · 15.12.2026, 19:00')
  await expect(card.locator('a').first()).toHaveAttribute('href', '#/bookings?bookingId=81&bookingVenue=1')
  await shot('manager')
  const refresh = card.getByRole('button', { name: 'Обновить данные' })
  await expect(refresh).toBeInViewport({ ratio: 1 })
  expect(await refresh.evaluate(button => {
    const r = button.getBoundingClientRect()
    return button.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 4))
  })).toBe(true)
  state.events = ['PENDING', 'RETRYING', 'SKIPPED', 'ENQUEUE_FAILED', 'FUTURE']
  await click('Обновить данные')
  for (const label of ['Запланировано', 'Ожидает повтора', 'Пропущено', 'Ошибка подготовки', 'Результат неизвестен']) {
    await expect(card).toContainText(label)
  }
  state.error = 403
  await click('Обновить данные')
  await expect(card).toContainText('Доступ к настройке закрыт')
  await expect(card.locator('a')).toHaveCount(0)
  expect(state.writes).toEqual([])
})

test('M7c uncertain save requires a read, rejects foreign venue and stale revision', async ({ page }) => {
  const { card, state, click, shot } = await open(page, 'OWNER')
  await click('Включить напоминания')
  state.lost = true
  await click('Включить')
  await expect(card).toContainText('Сохранение не подтверждено')
  await shot('unknown')
  state.lost = false
  state.foreign = true
  await click('Проверить настройку')
  await expect(card).toContainText('Не удалось получить')
  await expect(card).not.toContainText('Включены')
  state.foreign = false
  await click('Проверить настройку')
  await expect(card).toContainText('Включены для заведения')
  expect(state.writes).toHaveLength(1)
  await click('Выключить напоминания')
  state.error = 409
  await click('Выключить')
  await expect(card).toContainText('уже изменили')
  expect(state.writes).toHaveLength(2)
})

test('M7c staff has no settings access on a direct link', async ({ page }) => {
  const { card, state } = await open(page, 'STAFF')
  await expect(page.getByText('Микс', { exact: true }).first()).toBeVisible()
  await expect(card).toHaveCount(0)
  expect(state.reads).toBe(0)
})
