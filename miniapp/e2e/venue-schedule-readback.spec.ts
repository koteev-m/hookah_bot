import { test, expect, type Page } from '@playwright/test'

const week = '2030-01-07'
const date = '2030-01-15'
const zone = 'Europe/Moscow'
const profile = {
  id: 19, displayName: 'Илья', subtype: 'hookah_master', linkageClass: 'STAFF_LINKED',
  updatedAt: week + 'T01:00:00Z', linkedUserId: 102, canManage: true, isSelf: false, isGuestVisible: false
}
const shift = {
  id: 71, staffProfileId: profile.id, displayName: profile.displayName, subtype: profile.subtype,
  startsAt: '07:10', endsAt: '07:25', shiftDate: date, endsNextDay: false,
  startsAtInstant: date + 'T04:10:00Z', endsAtInstant: date + 'T04:25:00Z',
  computedStatus: 'scheduled', storedStatus: 'scheduled', updatedAt: week + 'T04:00:00Z',
  restoreAllowed: false, isGuestVisible: false, manuallyMarkedActive: false
}

type ScheduleVariant = 'saved' | 'lost' | 'changed' | 'history' | 'stopped' | 'foreign' | 'wrongClock' | 'far' |
  'free' | 'rejected' | 'unlinked' | 'restore' | 'night' | 'dense' | 'late' | 'hidden' | 'manual' | 'occupied' | 'previous' | 'protected'

async function schedule(page: Page, variant: ScheduleVariant) {
  const own = variant === 'history' || variant === 'stopped'
  const free = ['free', 'rejected', 'unlinked', 'restore', 'night', 'manual', 'occupied', 'previous', 'protected'].includes(variant)
  const planned = free || variant === 'late' || variant === 'hidden' ? {
    ...shift, shiftDate: variant === 'night' ? '2030-01-06' : week,
    ...(variant === 'manual' ? { canEdit: false, cancelConfirmationState: 'ACTIVE' } : {}),
    startsAt: variant === 'night' ? '18:00' : '12:00', endsAt: variant === 'night' ? '04:00' : '23:30',
    startsAtInstant: variant === 'night' ? '2030-01-06T15:00:00Z' : week + 'T09:00:00Z',
    endsAtInstant: variant === 'night' ? week + 'T01:00:00Z' : week + 'T20:30:00Z',
    lateAssignmentAt: week + 'T11:45:00Z', computedStatus: 'active', endsNextDay: variant === 'night'
  } : variant === 'far' ? { ...shift, shiftDate: '2030-01-22', startsAtInstant: '2030-01-22T04:10:00Z',
    endsAtInstant: '2030-01-22T04:25:00Z' } : shift
  const today = own ? date : week
  const serverNow = variant === 'wrongClock' ? '2030-01-07T22:30:00Z'
    : variant === 'night' ? '2030-01-06T22:00:00Z' : today + 'T11:45:00Z'
  const actor = own ? 102 : 101
  const access = {
    venueId: 1, venueName: 'Тестовый зал', role: own ? 'STAFF' : 'OWNER', venueStatus: 'PUBLISHED',
    permissions: own ? ['STAFF_SCHEDULE_VIEW_OWN'] : ['STAFF_SCHEDULE_MANAGE', 'STAFF_SCHEDULE_VIEW'],
    teamScheduleModuleEnabled: true,
    duty: {
      zone, mode: free ? 'FREE' : 'SHIFT', start: 'OFF', version: 'one', active: false, canRead: !own, canWork: !own,
      beforeMinutes: own ? 0 : 30, afterMinutes: own ? 0 : 60, permanent: !own, alerts: false
    }
  }
  let writes = 0
  let readbacks = 0
  await page.setViewportSize({ width: 375, height: 568 })
  await page.addInitScript(id => {
    const webApp = {
      initData: 'synthetic-launch', initDataUnsafe: { user: { id, first_name: 'Тест' } },
      themeParams: {}, colorScheme: 'light', isActive: true, ready() {}, expand() {},
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} }
    }
    Object.assign(window, { Telegram: { WebApp: webApp } })
  }, actor)
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const json = (data: object) => route.fulfill({ json: data })
    if (path === '/api/auth/telegram') {
      const body = request.postDataJSON()
      const expires = Math.floor(Date.now() / 1000) + 3600
      return json({
        token: 'synthetic-general', expiresAtEpochSeconds: expires, user: { telegramUserId: actor },
        ...(body.staffSession ? { staffSession: {
          userId: actor, sessionId: '031d378e-f666-4185-aaa3-fbeda6aa67a8', token: 'synthetic-work',
          refreshToken: body.staffInitialProof, expiresAtEpochSeconds: expires,
          absoluteExpiresAtEpochSeconds: expires + 3600, monitorOnly: false
        } } : {})
      })
    }
    if (path === '/api/venue/1/duty') {
      expect(request.method()).toBe('GET')
      const member = { userId: 102, role: 'STAFF', name: 'Илья', version: 'm', policy: 'SHIFT' }
      const record = { shiftId: planned.id, name: profile.displayName, version: 'r', status: 'PLANNED',
        planStart: planned.startsAtInstant, planEnd: planned.endsAtInstant, history: [], mine: false }
      return json({ ...access.duty, canApprove: true, name: 'Владелец', day: today, team: [member],
        records: [record, { ...record, shiftId: 94, name: 'Анна' }], notices: [], openDisputes: 0 })
    }
    if (path === '/api/venue/me') return json({ userId: actor, venues: [access] })
    if (path.startsWith('/api/venue/')) expect(['GET', '/api/venue/1/staff/shifts/batch']).toContain(request.method() === 'GET' ? 'GET' : path)
    if (path === '/api/venue/1/staff/profiles') {
      expect(own).toBe(false)
      if (variant === 'manual') return json({ profiles: [{ ...profile, todayDate: today, todayShift: {
        id: 73, staffProfileId: profile.id, shiftDate: today, updatedAt: profile.updatedAt, startsAt: null, endsAt: null,
        status: 'active', isGuestVisible: true, manuallyMarkedActive: true
      } }] })
      return json({ profiles: [variant === 'hidden' ? { ...profile, disabledAt: week + 'T08:00:00Z' }
        : variant === 'unlinked' ? { ...profile, linkedUserId: null, linkageClass: 'DISPLAY_ONLY' } : profile] })
    }
    if (path === '/api/venue/1/staff/shifts/batch') {
      writes++
      expect(request.postDataJSON().assignments).toEqual([{
        staffProfileId: profile.id, expectedProfileUpdatedAt: profile.updatedAt, shiftDate: planned.shiftDate,
        startsAt: planned.startsAt, endsAt: planned.endsAt, operation: 'CREATE'
      }])
      if (variant === 'previous' || variant === 'occupied') return route.fulfill({ status: 409, json: {
        error: { code: 'STAFF_SHIFT_IMMUTABLE', message: 'Эту смену больше нельзя изменить.', details: {
          status: 'ACTIVE', startsAt: variant === 'previous' ? null : '12:00', endsAt: variant === 'previous' ? null : '23:30'
        } }
      } })
      if (variant === 'lost') return route.abort()
      if (variant === 'rejected') return route.fulfill({ status: 409, json: {
        error: { code: 'STAFF_SHIFT_INVALID_INTERVAL', message: 'Смена уже закончилась.' }
      } })
      return json({ shifts: [planned] })
    }
    if (path.startsWith('/api/venue/1/staff/shifts')) {
      expect(path.endsWith('/me')).toBe(own)
      expect(request.method()).toBe('GET')
      const from = url.searchParams.get('from')!
      const to = url.searchParams.get('to')!
      const visible = from <= planned.shiftDate && planned.shiftDate <= to
      if (visible && writes) readbacks++
      const row = own ? { ...shift, opensWindow: variant !== 'stopped', computedStatus: 'completed', colleagues: [] }
        : variant === 'changed' ? { ...shift, endsAt: '07:30', endsAtInstant: date + 'T04:30:00Z' } : planned
      const shifts = (variant === 'restore' || variant === 'protected') && visible
        ? [{ ...row, computedStatus: 'canceled', storedStatus: 'canceled', restoreAllowed: variant === 'restore',
          restrictionReason: variant === 'protected' ? 'Рабочий доступ прекращён. Проверьте табель.' : null }]
        : variant === 'dense' && from <= week && week <= to
          ? Array.from({ length: 9 }, (_, i) => ({
              ...row, shiftDate: week, id: 100 + i, staffProfileId: 100 + i,
              displayName: i === 1 ? 'Александра Константинопольская-Северская' : 'Антон ' + i
            }))
          : variant === 'foreign' || (visible && (own || (writes && !['rejected', 'previous'].includes(variant)))) ? [row] : []
      return json({
        venueId: variant === 'foreign' ? 2 : 1, venueName: 'Тестовый зал',
        venueToday: today, serverNow, timezone: zone, from, to, shifts,
        effectiveHours: []
      })
    }
    return json({ items: [], unreadCount: 0 })
  })
  await page.goto('?mode=venue#/shifts')
  return { writes: () => writes, readbacks: () => readbacks }
}

for (const outcome of ['saved', 'lost', 'changed'] as const) {
  test('schedule readback on another week · ' + outcome, async ({ page }) => {
    const api = await schedule(page, outcome)
    const screen = page.locator('.venue-staff-schedule')
    await screen.getByRole('button', { name: 'Добавить смену', exact: true }).click()
    const form = screen.locator('.venue-schedule-form')
    await form.getByLabel('Дата начала').fill(date)
    await form.getByLabel('Начало', { exact: true }).fill('07:10')
    await form.getByLabel('Окончание', { exact: true }).fill('07:25')
    await form.getByLabel('Выбрать Илья').check()
    await form.getByRole('button', { name: 'Проверить смену', exact: true }).click()
    const review = screen.locator('.venue-schedule-confirmation')
    for (const text of ['ещё не сохранены', 'Илья', '15.01.2030', '07:10–07:25', '06:40–08:25', zone]) {
      await expect(review).toContainText(text)
    }
    expect(api.writes()).toBe(0)
    await review.getByRole('button', { name: 'Сохранить смену', exact: true }).click()
    const day = screen.locator('[data-date="2030-01-15"]')
    await expect(day.locator('.venue-schedule-shift')).toBeVisible()
    await expect(day.locator('.venue-schedule-shift')).toContainText('Илья')
    expect(api.readbacks()).toBeGreaterThan(0)
    if (outcome === 'saved') {
      await expect(day.locator('.venue-schedule-receipt')).toContainText('Смена сохранена')
      await day.getByRole('button', { name: 'Свернуть', exact: true }).click()
      await expect(day.locator('.venue-schedule-day-summary')).toContainText('Запланирована')
      await expect(day.locator('.venue-schedule-day-summary')).toContainText('06:40–08:25')
    } else {
      await expect(screen.locator('.venue-schedule-error')).toContainText(
        outcome === 'lost' ? 'Результат операции не подтверждён' : 'График изменился после записи')
      await expect(screen.locator('.venue-schedule-receipt')).toHaveCount(0)
      await expect(screen.locator('.venue-schedule-error')).toContainText('Перед повторной отправкой сверьте график')
      await expect(screen.locator('.venue-schedule-error')).not.toContainText('Запрос на запись не повторялся')
      if (outcome === 'changed') await expect(day.locator('.venue-schedule-shift')).toContainText('07:10–07:30')
    }
    expect(api.writes()).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  })
}

test('own completed shift survives reopening with zero buffer and no management controls', async ({ page }) => {
  await schedule(page, 'history')
  const summary = page.locator('[data-date="2030-01-15"] .venue-schedule-day-summary')
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await page.reload()
    await expect(summary).toBeVisible()
    for (const text of ['Илья', 'Завершена', 'Доступ по плану · 07:10–07:25']) await expect(summary).toContainText(text)
    await expect(page.locator('.venue-staff-schedule').getByRole('button', { name: /Добавить смену/ })).toHaveCount(0)
  }
})

test('schedule rejects a response for another venue before rendering rows', async ({ page }) => {
  await schedule(page, 'foreign')
  await expect(page.locator('.venue-schedule-error')).toContainText('Проверьте выбранное заведение')
  await expect(page.locator('.venue-schedule-shift,.venue-schedule-empty,.venue-schedule-loading')).toHaveCount(0)
})

test('a stopped shift does not promise an access window', async ({ page }) => {
  await schedule(page, 'stopped')
  const summary = page.locator('[data-date="2030-01-15"] .venue-schedule-day-summary')
  await expect(summary).toContainText('Эта смена не даёт отдельного окна доступа')
  await expect(summary).not.toContainText('Доступ по плану')
})

async function newDraft(page: Page, variant: ScheduleVariant) {
  const api = await schedule(page, variant)
  const screen = page.locator('.venue-staff-schedule')
  await screen.getByRole('button', { name: 'Добавить смену', exact: true }).click()
  const form = screen.locator('.venue-schedule-form')
  await form.getByLabel('Выбрать Илья').check()
  const review = screen.locator('.venue-schedule-confirmation')
  const check = form.getByRole('button', { name: 'Проверить смену', exact: true })
  const save = review.getByRole('button', { name: 'Сохранить смену', exact: true })
  return { api, screen, form, review, check, save }
}

for (const outcome of ['free', 'rejected', 'night'] as const) {
  test('FREE linked ongoing plan · ' + outcome, async ({ page }) => {
    const { api, form, screen, check, save, review } = await newDraft(page, outcome)
    const night = outcome === 'night'
    if (night) await form.getByLabel('Дата начала').fill('2030-01-06')
    await form.getByRole('button', { name: night ? '18:00–04:00' : '12:00–23:30', exact: true }).click()
    await expect(form).toContainText('Время начала уже наступило')
    await expect(form).toContainText(night ? '10 ч' : '11 ч 30 мин')
    await check.click()
    await expect(review).toContainText('Свободный доступ')
    await expect(review).toContainText('План не подтверждает отработанные часы')
    await expect(review).not.toContainText('Доступ по плану')
    if (night) await expect(review).toContainText('следующий день')
    expect(api.writes()).toBe(0)
    await save.click()
    if (outcome === 'rejected') {
      await expect(screen.locator('.venue-schedule-error')).toContainText('Смена не сохранена')
      await expect(save).toBeDisabled()
      await review.getByRole('button', { name: 'Вернуться' }).click()
      await expect(form.getByLabel('Выбрать Илья')).toBeChecked()
      await expect(form.getByLabel('Начало', { exact: true })).toHaveValue('12:00')
      await expect(screen.locator('.venue-schedule-receipt')).toHaveCount(0)
    } else {
      const receipt = screen.locator('.venue-schedule-receipt')
      await expect(receipt).toContainText('Смена сохранена')
      await expect(receipt).toContainText('По плану сейчас')
      await expect(receipt).toContainText('Свободный доступ')
      await expect(receipt.getByRole('button', { name: 'Показать в графике' })).toHaveCount(0)
      await expect(receipt.getByRole('button', { name: 'Смена в табеле' })).toBeVisible()
      await expect(receipt.getByRole('button', { name: 'Рабочий доступ' })).toBeVisible()
      await expect(screen.locator('.venue-schedule-selected-day .venue-schedule-shift')).toContainText('Илья')
      expect(api.readbacks()).toBeGreaterThan(0)
      const dialog = page.getByRole('dialog')
      await receipt.getByRole('button', { name: 'Рабочий доступ' }).click()
      await expect(dialog).toContainText('Свободный режим')
      await expect(dialog.getByRole('button', { name: 'Прекратить доступ' })).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Закрыть' }).click()
      await receipt.getByRole('button', { name: 'Смена в табеле' }).click()
      await expect(dialog).toContainText('Табель · Илья')
      await expect(dialog).toContainText(night ? '06.01.2030' : '07.01.2030')
      await expect(dialog.locator('.duty-entry')).toHaveCount(1)
      await expect(dialog).not.toContainText('Анна')
      await expect(dialog.locator('.duty-totals').first()).toContainText(night ? '10 ч' : '11 ч 30 мин')
    }
    expect(api.writes()).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  })
}

for (const outcome of ['free', 'unlinked', 'restore'] as const) {
  test('FREE blocks completed plans, unlinked late entry and past restore · ' + outcome, async ({ page }) => {
    const { api, form, check, review } = await newDraft(page, outcome)
    if (outcome === 'restore') await form.getByLabel('Восстановить Илья').click()
    else await form.getByRole('button', { name: '12:00–23:30', exact: true }).click()
    if (outcome === 'free') await form.getByLabel('Окончание', { exact: true }).fill('14:45')
    await check.click()
    await expect(form.getByRole('alert')).toContainText(outcome === 'restore' ? 'будущее время' :
      outcome === 'unlinked' ? 'привязанным аккаунтом' : 'Смена уже закончилась')
    await expect(review).toBeHidden()
    expect(api.writes()).toBe(0)
  })
}

test('week picker scopes quick assignment and handles dense names without another write', async ({ page }) => {
  const api = await schedule(page, 'dense')
  const screen = page.locator('.venue-staff-schedule')
  const filter = screen.getByRole('searchbox', { name: 'Найти в графике по имени' })
  await expect(screen.locator('.venue-schedule-person')).toHaveCount(9)
  await filter.fill('северская')
  await expect(screen.locator('.venue-schedule-selected-day .venue-schedule-day-summary')).toContainText('Александра')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await filter.fill('')
  const day = screen.getByRole('button', { name: /Вт · 08.01.2030/ })
  await day.click()
  await expect(day).toHaveAttribute('aria-pressed', 'true')
  await screen.getByRole('button', { name: 'Добавить смену', exact: true }).click()
  await expect(screen.getByLabel('Дата начала')).toHaveValue('2030-01-08')
  expect(api.writes()).toBe(0)
})

test('an inconsistent server date and venue clock cannot start an assignment', async ({ page }) => {
  const api = await schedule(page, 'wrongClock')
  await expect(page.locator('.venue-schedule-error')).toContainText('Проверьте выбранное заведение')
  await expect(page.getByRole('button', { name: 'Добавить смену', exact: true })).toBeDisabled()
  expect(api.writes()).toBe(0)
})

for (const outcome of ['late', 'hidden'] as const) {
  test('late shift never promises retroactive access · ' + outcome, async ({ page }) => {
    const { api, form, screen, check, save, review } = await newDraft(page, outcome)
    await form.getByRole('button', { name: '12:00–23:30', exact: true }).click()
    await check.click()
    await expect(review).toContainText('только после сохранения')
    await expect(review).not.toContainText('11:30')
    await save.click()
    const receipt = screen.locator('.venue-schedule-receipt')
    await expect(receipt).toContainText('14:45')
    await expect(receipt.locator('.venue-schedule-access')).toContainText('14:45')
    await expect(receipt).not.toContainText('11:30')
    expect(api.writes()).toBe(1)
  })
}

test('a saved plan outside the ledger horizon explains when the personal entry becomes visible', async ({ page }) => {
  const { form, check, save, screen } = await newDraft(page, 'far')
  await form.getByLabel('Дата начала').fill('2030-01-22')
  await form.getByLabel('Начало', { exact: true }).fill('07:10')
  await form.getByLabel('Окончание', { exact: true }).fill('07:25')
  await check.click()
  await save.click()
  const receipt = screen.locator('.venue-schedule-receipt')
  await expect(receipt).toContainText('Запись появится в табеле 08.01.2030')
  await expect(receipt.getByRole('button', { name: 'Смена в табеле' })).toHaveCount(0)
})

for (const variant of ['manual', 'occupied', 'previous'] as const) {
  test('Today and schedule creation · ' + variant, async ({ page }) => {
    const { api, form, check, review, save, screen } = await newDraft(page, variant)
    await form.getByRole('button', { name: '12:00–23:30', exact: true }).click()
    await check.click()
    if (variant === 'manual') await expect(review).not.toContainText('время смены после сохранения изменить нельзя')
    expect(api.writes()).toBe(0)
    await save.click()
    if (variant === 'manual') {
      await expect(screen.locator('.venue-schedule-receipt')).toContainText('Смена сохранена')
      await expect(screen.locator('.venue-schedule-shift')).not.toContainText('Ручной показ')
      await expect(screen.locator('.venue-schedule-shift').getByRole('button', { name: 'Редактировать' })).toHaveCount(0)
      await screen.locator('.venue-schedule-shift').getByRole('button', { name: 'Отменить', exact: true }).click()
      await expect(review).toContainText('Ручной показ гостям не изменится.')
      await expect(review).not.toContainText('исчезнет из')
    } else {
      const error = screen.locator('.venue-schedule-error')
      await expect(error).toContainText(variant === 'previous' ? 'запись без времени' : 'Смена уже идёт')
      await expect(error).not.toContainText('больше нельзя изменить')
      await expect(save).toBeDisabled()
      await error.getByRole('button', { name: 'Вернуться к форме' }).click()
      await expect(form.getByLabel('Выбрать Илья')).toBeChecked()
      await expect(form.getByLabel('Начало', { exact: true })).toHaveValue('12:00')
      await expect(form.getByLabel('Окончание', { exact: true })).toHaveValue('23:30')
    }
    expect(api.writes()).toBe(1)
  })
}

test('blocked canceled plan offers no restore and gives the server reason', async ({ page }) => {
  const { api, form, check } = await newDraft(page, 'protected')
  await expect(form).toContainText('Рабочий доступ прекращён. Проверьте табель.')
  await expect(form.getByRole('button', { name: /Восстановить/ })).toHaveCount(0)
  await expect(form).not.toContainText('Укажите начало в будущем')
  await check.click()
  await expect(form.getByRole('alert')).toContainText('Рабочий доступ прекращён. Проверьте табель.')
  expect(api.writes()).toBe(0)
})

for (const canRestore of [false, true]) {
  test('late canceled conflict offers restoration only when permitted · ' + canRestore, async ({ page }) => {
    const { form, check, save, screen } = await newDraft(page, 'free')
    await form.getByRole('button', { name: '12:00–23:30', exact: true }).click()
    await check.click()
    await page.route('**/api/venue/1/staff/shifts/batch', route => route.fulfill({ status: 409, json: { error: {
      code: 'STAFF_SHIFT_CANCELED_CONFLICT', message: 'Используйте явное восстановление.',
      details: { canRestore, restrictionReason: canRestore ? null : 'Время начала прошло. Проверьте табель.' }
    } } }))
    await save.click()
    const error = screen.locator('.venue-schedule-error')
    await expect(error).toContainText(canRestore ? 'выберите «Восстановить»' : 'Время начала прошло. Проверьте табель.')
    await expect(error).not.toContainText('Используйте явное восстановление.')
    await expect(save).toBeDisabled()
  })
}
