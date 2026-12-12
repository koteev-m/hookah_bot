import { expect, test, type Page } from '@playwright/test'

const summary = `🧾 Сводка по заказам

Главное:
• Сегодня: 2026-12-12, до 00:45 (Europe/Moscow)
• Заказов создано: 2
• Заказов впервые принято: данные неполные
• Созданные сегодня заказы со статусом «отменён»: 0
• Текущая очередь заказов (до 50): 1
• Текущие вызовы персонала (до 20): 0
• Начало смены: 11.12.2026 18:00
• Открытая смена, предварительно · RUB: начислено 3400.00, оплата подтверждена 2400.00, остаток 1000.00. Продаж: 2.
• Закрытых смен с отчётом за период: 0

Требует внимания:
• Есть заказы в работе.

Как посчитано:
• Заказы: аналитика заведения. День начинается в 00:00 по указанному часовому поясу.
• Оплату отмечает сотрудник. Банковская сверка здесь не проверяется.`

async function fixture(page: Page, role = 'OWNER', disabled = false) {
  const dark = test.info().project.name === 'webkit'
  await page.setViewportSize(dark ? { width: 390, height: 844 } : { width: 360, height: 800 })
  await page.addInitScript(dark => {
    const handlers = new Map<string, Set<() => void>>()
    Object.assign(window, {
      Telegram: { WebApp: {
        initData: 'fixture', initDataUnsafe: { user: { id: 7 } }, ready() {}, expand() {},
        colorScheme: dark ? 'dark' : 'light', themeParams: {},
        onEvent(name: string, fn: () => void) {
          if (!handlers.has(name)) handlers.set(name, new Set())
          handlers.get(name)?.add(fn)
        },
        offEvent(name: string, fn: () => void) { handlers.get(name)?.delete(fn) }
      } },
      assistantEvent: (event: string) => handlers.get(event)?.forEach(fn => fn())
    })
  }, dark)
  const state = { failure: 0, foreign: false, hold: null as Promise<void> | null, revoked: false, requests: [] as string[] }
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: 7 }, expiresAtEpochSeconds: 4102444800
    } })
    if (path === '/api/platform/me') return route.fulfill({ status: 403, json: {} })
    if (path === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (path === '/api/venue/me') return route.fulfill({ json: { userId: 7, venues: state.revoked ? [] : [{
      venueId: 1, venueName: 'Микс', role, permissions: role === 'STAFF' ? [] : ['STAFF_CHAT_LINK', 'MENU_VIEW', 'TABLE_VIEW', 'BOOKING_VIEW',
        ...(role === 'OWNER' ? ['VENUE_SETTINGS'] : [])], venueStatus: 'PUBLISHED'
    }] } })
    if (path !== '/api/venue/1/assistant') {
      expect(route.request().method(), path).toBe('GET')
      return route.fulfill({ status: 404, json: {} })
    }
    expect(route.request().headers().authorization).toBe('Bearer synthetic')
    expect(route.request().method()).toBe('POST')
    const query = route.request().postDataJSON()
    expect(query).toMatchObject({ expectedUserId: 7, expectedRole: role })
    const { action } = query
    state.requests.push(action)
    if (action !== 'CHECK') await state.hold
    if (action === 'OPERATIONS') return route.fulfill({ json: {
      venueId: 1, action, status: 'OK', text: 'Обзор заведения · 12.12.2026 10:45 UTC. Проверены доступные разделы. Доставка сообщений не проверялась.',
      findings: [
        { target: 'BOOKINGS', explanation: 'Ожидают решения: 2. Проверьте заявки на бронь.' },
        { target: 'MENU', explanation: 'Недоступных позиций: 3, вариантов: 1. Сверьте стоп-лист с наличием.' },
        { target: 'CHAT', explanation: 'Чат персонала не привязан. Уведомления в общий чат не поступают.' },
        ...(role === 'OWNER' ? [{ target: 'NOTIFICATIONS', explanation: 'Отключены уведомления: заказы. Сверьте настройки.' }] : [])
      ]
    } })
    if (state.failure || state.revoked) return route.fulfill({ status: state.failure || 403, json: {} })
    return route.fulfill({ json: {
      venueId: state.foreign ? 2 : 1, action, status: disabled ? 'DISABLED' : 'OK', text: action === 'CHECK' ? '' : summary
    } })
  })
  await page.goto('?mode=home&entry=venue&venueId=1#/more')
  const entry = page.getByRole('link', { name: 'Помощник', exact: true })
  await expect(page.getByRole('link', { name: 'Учёт смены' })).toBeVisible()
  if (role !== 'STAFF') await entry.click()
  return state
}

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
  await page.screenshot({ path: test.info().outputPath(name + '.png'), scale: 'css' })
}

test('manager can check a night shift, partial sources and underlying documents', async ({ page }) => {
  const state = await fixture(page, 'MANAGER')
  await page.getByText('Как идёт смена?').click()
  await expect(page.getByText(/остаток 1000/)).toBeVisible()
  await expect(page.getByText(/данные неполные/)).toBeVisible()
  await expect(page.getByText(/11.12.2026 18:00/)).toBeVisible()
  await capture(page, 'shift')
  await page.getByText('Как посчитано').click()
  await expect(page.getByText(/Банковская сверка/)).toBeVisible()
  const link = page.getByRole('link', { name: 'Учёт смены' })
  await link.scrollIntoViewIfNeeded()
  await capture(page, 'sources')
  expect(state.requests).toEqual(['CHECK', 'SHIFT'])
  await link.click()
  await expect(page).toHaveURL(/#\/accounting$/)
})

test('disabled assistant keeps direct destinations', async ({ page }) => {
  await fixture(page, 'OWNER', true)
  await expect(page.getByText(/Помощник отключён/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Статистика' })).toHaveAttribute('href', '#/stats')
  await expect(page.getByText('Как идёт смена?')).toHaveCount(0)
  await capture(page, 'disabled')
})

test('staff has no entry or direct route', async ({ page }) => {
  const state = await fixture(page, 'STAFF')
  await expect(page.getByText('Помощник')).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/assistant' })
  await expect(page.getByRole('link', { name: 'Учёт смены' })).toHaveCount(0)
  await expect(page.locator('.venue-assistant')).toHaveCount(0)
  expect(state.requests).toEqual([])
})

test('reject wrong venue, handle network failure, retry and revoke on return', async ({ page }) => {
  const state = await fixture(page)
  const ask = page.getByText('Как идёт смена?')
  await expect(ask).toBeVisible()
  state.foreign = true
  await ask.click()
  await expect(page.getByText(/проверить источник/)).toBeVisible()
  state.foreign = false
  state.failure = 503
  await page.getByText('Попробовать снова').click()
  await expect(page.getByText(/Не удалось получить ответ/)).toBeVisible()
  await capture(page, 'error')
  state.failure = 0
  await page.getByText('Попробовать снова').click()
  await expect(page.getByText(/остаток 1000/)).toBeVisible()
  await page.evaluate(() => (window as any).assistantEvent('deactivated'))
  await expect(page.getByText(/остаток 1000/)).toHaveCount(0)
  state.revoked = true
  await page.evaluate(() => (window as any).assistantEvent('activated'))
  await expect(page.locator('.venue-assistant')).toHaveCount(0)
})

test('actor changes during a pending shift request', async ({ page }) => {
  const state = await fixture(page)
  let release!: () => void
  state.hold = new Promise(resolve => { release = resolve })
  await page.getByText('Как идёт смена?').click()
  await expect(page.getByText('Собираю сводку…')).toBeVisible()
  await capture(page, 'loading')
  await page.evaluate(() => { (window as any).Telegram.WebApp.initDataUnsafe.user.id = 9 })
  release()
  await expect(page.locator('.venue-assistant')).toHaveCount(0)
  await expect(page.getByText(/остаток 1000/)).toHaveCount(0)
})

for (const role of ['OWNER', 'MANAGER']) {
  test('operational findings link only to permitted screens for ' + role, async ({ page }) => {
    await fixture(page, role)
    await page.getByText('Что проверить?').click()
    await expect(page.getByText(/Сверьте стоп-лист/)).toBeVisible()
    const card = page.locator('.assistant-report')
    await expect(card.getByText(/Уведомления →/)).toHaveCount(role === 'OWNER' ? 1 : 0)
    await expect(card.getByText('Чат персонала →')).toHaveAttribute('href', '#/chat')
    await capture(page, role + '-operations')
    await card.getByText('Брони →').click()
    await expect(page).toHaveURL(/#\/bookings$/)
  })
}
