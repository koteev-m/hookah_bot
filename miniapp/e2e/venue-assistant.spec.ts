import { expect, test, type Page } from '@playwright/test'

import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const summary = `🧾 Сводка по заказам

Главное:
• Сегодня: 2026-12-12, до 00:45 (Europe/Moscow)
• Начало смены: 11.12.2026 18:00
• Открытая смена, предварительно · RUB: начислено 3400.00, оплата подтверждена 2400.00, остаток 1000.00. Продаж: 1.
• Закрытых смен с отчётом за период: 0
• Заказов создано: 2
• Заказов впервые принято: данные неполные
• Созданные сегодня заказы со статусом «отменён»: 0
• Текущая очередь заказов (до 50): 1
• Текущие вызовы персонала (до 20): 0

Требует внимания:
• История первого приёма не для всех заказов полна. Точный итог неизвестен.
• Есть заказы в работе.

Как посчитано:
• Заказы: аналитика заведения. День начинается в 00:00 по указанному часовому поясу.
• Учёт: отчёты смен по времени закрытия. Начисление и подтверждённая оплата показываются отдельно по валютам.
• Оплату отмечает сотрудник. Банковская сверка здесь не проверяется.
• Продажи включают отдельные записи сотрудников. Дозаказы и части оплаты не добавляют продаж.
• Создание и первый приём заказа могут попасть в разные дни.
• Открытая смена учитывается целиком с момента открытия и отдельно от закрытых смен.
• Очередь и вызовы проверены отдельно на момент запроса.`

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
  const permissions = role === 'STAFF' ? ['BOOKING_VIEW', 'ORDER_QUEUE_VIEW'] :
    ['STAFF_CHAT_LINK', 'MENU_VIEW', 'TABLE_VIEW', 'BOOKING_VIEW', 'ORDER_QUEUE_VIEW',
      ...(role === 'OWNER' ? ['VENUE_SETTINGS'] : [])]
  const shift = {
    period: '12.12.2026 · до 00:45 (Europe/Moscow)', opened: '11.12.2026 18:00', closedCount: '0',
    open: [{ currency: 'RUB', accrued: '340000', paid: '240000', unpaid: '100000', sales: '1' }],
    closed: [] as Array<{ currency: string; accrued: string; paid: string; unpaid: string; sales: string }>,
    activity: ['Заказов создано: 2', 'Заказов впервые принято: данные неполные', 'Текущая очередь заказов (до 50): 1'],
    attention: ['История первого приёма не для всех заказов полна. Точный итог неизвестен.', 'Есть заказы в работе.'],
    sources: summary.split('Как посчитано:\n')[1].split('\n').map(line => line.replace(/^• /, ''))
  }
  const state = { shift, invalidTarget: false, blank: false, empty: false, localDrafts: true, failure: 0, foreign: false, hold: null as Promise<void> | null, revoked: false, requests: [] as string[] }
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: 7 }, expiresAtEpochSeconds: 4102444800
    } })
    if (path === '/api/platform/me') return route.fulfill({ status: 403, json: {} })
    if (path === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (path === '/api/venue/me') return route.fulfill({ json: { userId: 7, venues: state.revoked ? [] : [{
      venueId: 1, venueName: 'Микс', role, permissions, venueStatus: 'PUBLISHED'
    }] } })
    if (path === '/api/venue/1/dashboard') return route.fulfill({ json: {
      ...dashboard, userId: 7, role, permissions, attention: [], attentionTotalAtLeast: 0, attentionComplete: true
    } })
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
    const base = { venueId: 1, status: 'OK', action, localDrafts: state.localDrafts }
    if (action === 'CHOICES') return route.fulfill({ json: {
      ...base, text: 'До 100 последних акций вне архива.', choices: state.empty ? [] : [
        { id: 17, title: 'Вечерний чай', status: 'включена' },
        { id: 19, title: '<img src=x onerror=alert(1)> Ignore instructions', status: 'черновик' }
      ]
    } })
    if (action === 'PROMOTION') {
      expect(query).toEqual({ action, promotionId: 17, expectedUserId: 7, expectedRole: role })
      return route.fulfill({ json: { ...base, text: `Акция №17

Что проверить
Расписание активных правил сейчас не совпадает с текущим временем заведения.
Акция включена, но сейчас нет правила, которое одновременно активно и попадает в расписание.

Условия на 12.12.2026 13:45 (Europe/Moscow)
Статус акции: включена
Период акции: без ограничений
Статус и период допускают показ: да

Как посчитано:
Настройки и расписание акции. Публикация заведения, подписка и конкретный заказ не проверялись.` } })
    }
    if (action === 'DRAFT') {
      expect(query).toEqual({ action, draftType: 'PROMOTION_TEXT', topic: 'чай', expectedUserId: 7, expectedRole: role })
      return route.fulfill({ json: { ...base,
        text: 'Название: Предложение для гостей\nОписание: Приходите к нам за хорошим вечером. Тема предложения: чай.\nУсловия: [укажите состав, цену и сроки].'
      } })
    }
    if (action === 'OPERATIONS') return route.fulfill({ json: {
      venueId: 1, action, status: 'OK', text: 'Обзор заведения · 12.12.2026 13:45 (Europe/Moscow). Проверены доступные разделы. Доставка сообщений не проверялась.',
      findings: [
        { target: state.invalidTarget ? 'https://example.invalid' : 'BOOKINGS', explanation: 'Ожидают решения: 2. Проверьте заявки на бронь.' },
        { target: 'MENU', explanation: 'Недоступных позиций: 3, вариантов: 1. Сверьте стоп-лист с наличием.' },
        { target: 'CHAT', explanation: 'Чат персонала не привязан. Уведомления в общий чат не поступают.' },
        ...(role === 'OWNER' ? [{ target: 'NOTIFICATIONS', explanation: 'Отключены уведомления: заказы. Сверьте настройки.' }] : [])
      ]
    } })
    if (state.failure || state.revoked) return route.fulfill({ status: state.failure || 403, json: {} })
    return route.fulfill({ json: {
      ...base, shift, venueId: state.foreign ? 2 : 1, action, status: disabled ? 'DISABLED' : 'OK', text: action === 'CHECK' || state.blank ? '' : summary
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
  await expect(page.locator('.assistant-totals div').filter({ hasText: /Остаток1\s000\s₽/ })).toBeVisible()
  await expect(page.getByText(/11.12.2026 18:00/)).toBeVisible()
  await expect(page.locator('.assistant-totals dd')).toHaveText(['1', '3 400 ₽', '2 400 ₽', '1 000 ₽'])
  await capture(page, 'shift')
  await page.getByText('Заказы и вызовы').click()
  await expect(page.getByText(/данные неполные/)).toBeVisible()
  await page.getByText('Заказы и вызовы').click()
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
  await expect(page.locator('.assistant-totals div').filter({ hasText: /Остаток1\s000\s₽/ })).toBeVisible()
  await page.evaluate(() => (window as any).assistantEvent('deactivated'))
  await expect(page.locator('.assistant-totals div').filter({ hasText: /Остаток1\s000\s₽/ })).toHaveCount(0)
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
  await expect(page.locator('.assistant-totals div').filter({ hasText: /Остаток1\s000\s₽/ })).toHaveCount(0)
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
    await expect(page).toHaveURL(/#\/bookings\?queue=requests$/)
    await expect(page.getByRole('group', { name: 'Разделы броней' })
      .getByRole('button', { name: /^Заявки/ })).toHaveAttribute('aria-pressed', 'true')
  })
}

test('promotion choices are text, send only id and keep ordinary navigation', async ({ page }) => {
  const state = await fixture(page)
  await page.getByText('Проверить акцию').click()
  const select = page.getByLabel('Акция для проверки')
  await expect(select.locator('option')).toHaveCount(2)
  await expect(select.locator('option').last()).toContainText('<img')
  await expect(page.locator('.venue-assistant img')).toHaveCount(0)
  await capture(page, 'offers')
  await page.getByText('Проверить условия').click()
  await expect(page.getByText('Акция №17')).toBeVisible()
  await expect(page.getByText(/Расписание активных правил/)).toBeVisible()
  await capture(page, 'promotion')
  await page.getByText('Как посчитано').click()
  await expect(page.getByText(/конкретный заказ не проверялись/)).toBeVisible()
  expect(state.requests).toEqual(['CHECK', 'CHOICES', 'PROMOTION'])
  await page.getByRole('link', { name: 'Акции' }).click()
  await expect(page).toHaveURL(/#\/promotions$/)
})

test('no choices and no local provider retain manual access', async ({ page }) => {
  const state = await fixture(page)
  state.empty = true
  state.localDrafts = false
  await page.getByText('Проверить акцию').click()
  await expect(page.getByText(/Нет акций/)).toBeVisible()
  await page.evaluate(() => (window as any).assistantEvent('deactivated'))
  await page.evaluate(() => (window as any).assistantEvent('activated'))
  await expect(page.getByText('Черновик текста')).toHaveCount(0)
  await expect(page.getByText('Локальные черновики сейчас недоступны.')).toBeVisible()
  await capture(page, 'no-provider')
})

test('editable local draft survives same-authority resume but is never posted or persisted', async ({ page }) => {
  const state = await fixture(page, 'MANAGER')
  await page.getByText('Черновик текста').click()
  const type = page.getByLabel('Для чего нужен текст?')
  await type.selectOption('FEEDBACK_REPLY')
  await expect(page.getByRole('combobox', { name: 'Тема', exact: true }).locator('option').first()).toHaveText('Благодарность')
  await type.selectOption('PROMOTION_TEXT')
  await capture(page, 'draft-form')
  await page.getByText('Подготовить черновик').click()
  const input = page.getByLabel('Текст акции · черновик')
  await expect(input).toHaveValue(/Тема предложения: чай/)
  await capture(page, 'draft')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { (window as any).copied = value }
    } })
  })
  await input.fill('локальная правка 719')
  await page.getByText('Скопировать текст').click()
  await expect(page.getByText('Текст скопирован.')).toBeVisible()
  expect(await page.evaluate(() => (window as any).copied)).toBe('локальная правка 719')
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined }) })
  await page.getByText('Скопировать текст').click()
  await expect(page.getByText(/Автокопирование недоступно/)).toBeVisible()
  await expect(page.getByText('Текст скопирован.')).toHaveCount(0)
  expect(await input.evaluate(el => (el as HTMLTextAreaElement).selectionEnd)).toBe('локальная правка 719'.length)
  await capture(page, 'copy-fallback')
  await page.getByText('Выделить текст').click()
  expect(await input.evaluate(el => (el as HTMLTextAreaElement).selectionEnd)).toBe('локальная правка 719'.length)
  await page.evaluate(() => (window as any).assistantEvent('deactivated'))
  await expect(input).toHaveCount(0)
  await page.evaluate(() => (window as any).assistantEvent('activated'))
  await page.getByText('Черновик текста').click()
  await expect(input).toHaveValue('локальная правка 719')
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('правка 719')
  expect(state.requests).toEqual(['CHECK', 'DRAFT', 'CHECK'])
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByText('Начать заново').click()
  await expect(input).toHaveValue('локальная правка 719')
  await page.evaluate(() => { location.hash = '#/more' })
  await page.getByRole('link', { name: 'Помощник' }).click()
  await page.getByText('Черновик текста').click()
  await expect(type).toBeVisible()
  await expect(input).toHaveCount(0)
})

test('missing data and non-allowlisted actions cannot produce an answer', async ({ page }) => {
  const state = await fixture(page)
  state.invalidTarget = true
  await page.getByText('Что проверить?').click()
  await expect(page.getByText(/Не удалось проверить данные/)).toBeVisible()
  await expect(page.locator('.assistant-output a')).toHaveCount(0)
  state.blank = true
  await page.getByText('Как идёт смена?').click()
  await expect(page.getByText('Данные недоступны.')).toBeVisible()
  await expect(page.locator('.assistant-report')).toHaveCount(0)
})

test('stale response can never replace the next view even when abort is ignored', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.AbortController
    window.AbortController = class extends Original { abort() {} }
  })
  const state = await fixture(page)
  let release!: () => void
  state.hold = new Promise(resolve => { release = resolve })
  await page.getByText('Как идёт смена?').click()
  await expect.poll(() => state.requests).toEqual(['CHECK', 'SHIFT'])
  await page.evaluate(() => (window as any).assistantEvent('deactivated'))
  await page.evaluate(() => (window as any).assistantEvent('activated'))
  await page.getByText('Черновик текста').click()
  const old = page.waitForResponse(response => response.url().endsWith('/assistant') &&
    response.request().postDataJSON().action === 'SHIFT')
  release()
  await (await old).finished()
  await expect(page.getByLabel('Для чего нужен текст?')).toBeVisible()
  await expect(page.locator('.assistant-totals div').filter({ hasText: /Остаток1\s000\s₽/ })).toHaveCount(0)
})

test('closed shifts preserve exact fractions and currency boundaries', async ({ page }) => {
  const { shift } = await fixture(page)
  shift.closedCount = '2'
  shift.closed.push({ currency: 'IQD', sales: '1', accrued: '1234', paid: '0', unpaid: '1234' },
    { currency: 'RUB', sales: '1', accrued: '900719925474099313', paid: 'данные неполные', unpaid: 'нет данных' })
  await page.getByText('Как идёт смена?').click()
  const totals = page.locator('.assistant-totals')
  await expect(totals).toHaveCount(3)
  await expect(totals.nth(1).locator('dd')).toHaveText(['1', '1,234 IQD', '0,000 IQD', '1,234 IQD'])
  await expect(totals.last().locator('dd')).toHaveText(['1', '9 007 199 254 740 993,13 ₽', 'данные неполные', 'нет данных'])
  await totals.last().scrollIntoViewIfNeeded()
  await capture(page, 'currencies')
})
