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

async function schedule(page: Page, variant: 'saved' | 'lost' | 'changed' | 'history' | 'stopped' | 'foreign') {
  const own = variant === 'history' || variant === 'stopped'
  const actor = own ? 102 : 101
  const access = {
    venueId: 1, venueName: 'Тестовый зал', role: own ? 'STAFF' : 'OWNER', venueStatus: 'PUBLISHED',
    permissions: own ? ['STAFF_SCHEDULE_VIEW_OWN'] : ['STAFF_SCHEDULE_MANAGE', 'STAFF_SCHEDULE_VIEW'],
    teamScheduleModuleEnabled: true,
    duty: {
      zone, mode: 'SHIFT', start: 'OFF', version: 'one', active: false, canRead: !own, canWork: !own,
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
    if (path === '/api/venue/me') return json({ userId: actor, venues: [access] })
    if (path === '/api/venue/1/staff/profiles') {
      expect(own).toBe(false)
      return json({ profiles: [profile] })
    }
    if (path === '/api/venue/1/staff/shifts/batch') {
      writes++
      expect(request.postDataJSON().assignments).toEqual([{
        staffProfileId: profile.id, expectedProfileUpdatedAt: profile.updatedAt, shiftDate: date, startsAt: '07:10', endsAt: '07:25', operation: 'CREATE'
      }])
      if (variant === 'lost') return route.abort()
      return json({ shifts: [shift] })
    }
    if (path.startsWith('/api/venue/1/staff/shifts')) {
      expect(path.endsWith('/me')).toBe(own)
      expect(request.method()).toBe('GET')
      const from = url.searchParams.get('from')!
      const to = url.searchParams.get('to')!
      const visible = from <= date && date <= to
      if (visible && writes) readbacks++
      const row = own ? { ...shift, opensWindow: variant !== 'stopped', computedStatus: 'completed', colleagues: [] }
        : variant === 'changed' ? { ...shift, endsAt: '07:30', endsAtInstant: date + 'T04:30:00Z' } : shift
      return json({
        venueId: variant === 'foreign' ? 2 : 1, venueName: 'Тестовый зал',
        venueToday: own ? date : week, timezone: zone, from, to,
        shifts: variant === 'foreign' || (visible && (own || writes)) ? [row] : [],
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
