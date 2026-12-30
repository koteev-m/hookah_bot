import { expect, test, type Page } from '@playwright/test'
import type { VenueStaffShiftDto } from '../src/shared/api/venueDtos'
import type { TimeEntry } from '../src/shared/api/venueDuty'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

declare const process: { env: { DUTY_EVIDENCE?: string } }

async function employee(page: Page, manager = false, manual: 'ok' | 'lost' | 'changed' | 'midnight' = 'ok', records: TimeEntry[] = [], past?: 'relinked' | 'buffer') {
  const now = '2030-03-17T03:00:00Z'
  const day = '2030-03-17'
  const zone = 'Europe/Moscow'
  const role = manager ? 'MANAGER' : 'OWNER'
  const account = manager ? 1002 : 1001
  const commands: string[] = []
  const manualRequests: object[] = []
  const duty = { mode: 'SHIFT', version: '1', canRead: true, canWork: true, permanent: true, active: false, start: 'OFF',
    beforeMinutes: 30, afterMinutes: 60, alerts: false, zone }
  const profile = { id: 21, updatedAt: now, disabledAt: null as string | null, displayName: 'Лев', subtype: 'hookah_master', linkedUserId: manager ? null : 1002,
    isSelf: manager, canManage: !manager, linkageClass: manager ? 'PROTECTED' : 'STAFF_LINKED',
    isGuestVisible: false, publishedAt: null as string | null, bio: '',
    todayDate: day, todayShift: null as VenueStaffShiftDto | null }
  const peer = { ...profile, id: 20, displayName: 'Лиза', isSelf: false, linkedUserId: null, linkageClass: 'DISPLAY_ONLY' }
  const venue = { role, duty, venueId: 1, venueStatus: 'PUBLISHED', venueName: 'Клуб', permissions: dashboard.permissions,
    teamScheduleModuleEnabled: true }
  await page.setViewportSize({ width: 375, height: 667 })
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript((id) => {
    const WebApp = { initData: 'synthetic-launch', initDataUnsafe: { user: { id, first_name: 'Лев' } },
      themeParams: {}, colorScheme: 'light', isActive: true, ready() {}, expand() {},
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} } }
    Object.assign(window, { Telegram: { WebApp } })
  }, account)
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const json = (body: object) => route.fulfill({ json: body })
    if (path === '/api/auth/telegram') return json({ token: 'test-only', user: { telegramUserId: account },
      expiresAtEpochSeconds: Date.parse(now) / 1000 + 3600 })
    if (path === '/api/guest/table/restore') return json({ visitProtocol: 1, context: null })
    if (path === '/api/platform/me') return route.fulfill({ json: { error: { code: 'FORBIDDEN' } }, status: 403 })
    if (path === '/api/venue/me') return json({ userId: account, venues: [venue] })
    if (path === '/api/venue/1/dashboard') return json({ ...dashboard, ...venue, userId: account })
    if (path === '/api/venue/1/duty') return json({ ...duty, canApprove: true, name: 'Лев', day,
      records, openDisputes: 0, notices: [], team: [
        { userId: 1002, role: 'STAFF', name: 'Лев', policy: 'SHIFT', version: 'a', until: past === 'buffer' ? '2030-03-17T03:30:00Z' : null,
          nextStart: '2030-03-17T04:10:00Z', nextEnd: '2030-03-17T04:25:00Z' }
      ] })
    if (path === '/api/venue/1/staff-module-settings') return json({ teamScheduleModuleEnabled: true, guestTeamVisible: true,
      todayStaffSource: 'MANUAL', updatedAt: now })
    if (path === '/api/venue/1/guest-preview') return json({ venue: { id: 1, todayStaff:
      profile.todayShift?.isGuestVisible && profile.isGuestVisible && !profile.disabledAt ? [{ id: profile.id }] : []
    }, mode: 'PUBLISHED_PUBLIC' })
    if (path === '/api/venue/1/staff') return json({ members: manager ? [] : [{ userId: 1002, displayName: 'Лев П.',
      active: true, role: 'STAFF', linkedStaffProfileId: profile.disabledAt ? null : 21, profileLinkState: profile.disabledAt ? 'NOT_LINKED' : 'LINKED' }] })
    if (path === '/api/venue/1/staff/invites') return json({ invites: [] })
    if (path === '/api/venue/1/staff/profiles') return json({ profiles: [peer, profile] })
    if (path === '/api/venue/1/staff/profiles/21/photos') return json({ enabled: true, canManage: true, revision: 1 })
    if (path === '/api/venue/1/staff/shifts') return json({ venueId: 1, timezone: zone, venueToday: day, effectiveHours: [],
      from: url.searchParams.get('from'), to: url.searchParams.get('to'),
      shifts: past ? [{ id: 212, staffProfileId: 21, displayName: profile.displayName, shiftDate: past === 'buffer' ? '2030-03-16' : day,
        startsAt: past === 'buffer' ? '18:00' : '01:00', endsAt: past === 'buffer' ? '05:30' : '04:00',
        endsNextDay: past === 'buffer', opensWindow: past === 'buffer', storedStatus: 'scheduled', computedStatus: 'completed',
        updatedAt: now, manuallyMarkedActive: false, isGuestVisible: false }] : [{ id: 212, staffProfileId: 21, displayName: profile.displayName, shiftDate: day,
        startsAt: '07:10', endsAt: '07:25', endsNextDay: false, storedStatus: 'scheduled', computedStatus: 'scheduled',
        updatedAt: now, manuallyMarkedActive: false, isGuestVisible: false }] })
    if (request.method() !== 'GET') {
      commands.push(path)
      if (path === '/api/venue/1/staff/profiles/21/today-shift') {
        const body = request.postDataJSON()
        manualRequests.push(body)
        if (manual === 'midnight' && manualRequests.length === 1) {
          profile.todayDate = '2030-03-18'
          return route.fulfill({ status: 409, json: { error: { code: 'STAFF_SHIFT_STALE' } } })
        }
        profile.todayShift = {
          id: 80, shiftDate: profile.todayDate, status: body.status, staffProfileId: profile.id,
          manuallyMarkedActive: body.isGuestVisible, isGuestVisible: body.isGuestVisible,
          createdAt: now, updatedAt: '2030-03-17T03:00:01Z'
        }
        if (manual === 'lost') return route.abort()
        if (manual === 'changed') return route.fulfill({ status: 409, json: { error: { code: 'STAFF_SHIFT_STALE' } } })
        return json({ shift: profile.todayShift })
      }
      if (path === '/api/venue/1/staff/profiles/21') {
        profile.bio = request.postDataJSON().bio
        return json(profile)
      }
      if (path === '/api/venue/1/staff/profiles/21/hide') {
        profile.disabledAt = now
        profile.isGuestVisible = false
        return json(profile)
      }
      if (path === '/api/venue/1/staff/profiles/21/publish') {
        profile.publishedAt = now
        profile.isGuestVisible = true
        return json(profile)
      }
    }
    return json({ items: [], unreadCount: 0 })
  })
  await page.goto('?mode=venue#/staff')
  await page.getByRole('button', { name: 'Карточки команды', exact: true }).click()
  const card = page.locator('[data-staff-profile-id="21"]')
  await card.locator('.venue-profile-summary').click()
  return { card, commands, manualRequests }
}

test('A hidden card shows the working plan in manual guest mode and assigns one selected employee', async ({ page }) => {
  const { card, commands } = await employee(page)
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByLabel('Коротко о сотруднике').fill('Тестовое описание')
  await card.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Редактировать' })).toBeVisible()
  await expect(card).toContainText('Аккаунт привязан · Лев П.')
  await expect(card).toContainText('07:10–07:25')
  await expect(card).toContainText('06:40')
  await expect(card).toContainText('08:25')
  await expect(card).toContainText('Карточка для гостей')
  await expect(card).toContainText('Не опубликована')
  await expect(card.getByRole('button', { name: 'Назначить смену' })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  if (process.env.DUTY_EVIDENCE) await page.screenshot({ path: process.env.DUTY_EVIDENCE + '/employee-card.png' })
  await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
  await expect(card).toContainText('Не видна гостям · показ на сегодня выключен')
  await expect(card).toContainText('07:10–07:25')
  await card.getByRole('button', { name: 'Редактировать' }).click()
  await card.getByLabel('Коротко о сотруднике').fill('Новый черновик')
  await card.getByRole('button', { name: 'Назначить смену' }).click()
  await expect(page.getByRole('checkbox', { name: 'Выбрать Лев', exact: true })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Выбрать Лиза', exact: true })).not.toBeChecked()
  await page.evaluate(() => { location.hash = '#/staff' })
  await expect(card.getByLabel('Коротко о сотруднике')).toHaveValue('Новый черновик')
  expect(commands).toEqual(['/api/venue/1/staff/profiles/21', '/api/venue/1/staff/profiles/21/publish'])
})

test('A manager cannot self-assign or publish a protected card', async ({ page }) => {
  const { card, commands } = await employee(page, true)
  await expect(card).toContainText('Вашу смену назначает другой управляющий или владелец.')
  await expect(card.getByRole('button', { name: 'Назначить смену' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Опубликовать для гостей' })).toHaveCount(0)
  await page.route('**/api/venue/1/staff/shifts?*', route => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }))
  await page.getByRole('button', { name: 'Обновить доступы и карточки' }).click()
  await expect(card).toContainText('Не удалось проверить график')
  await expect(card).not.toContainText('Сегодня смена не назначена')
  expect(commands).toEqual([])
})

test('hiding a published profile preserves its binding and the schedule editor', async ({ page }) => {
  const { card, commands } = await employee(page)
  await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
  await card.getByRole('button', { name: 'Скрыть карточку' }).click()
  await expect(card).toContainText('Скрытие карточки сохраняет назначения')
  await expect(card).toContainText('07:10–07:25')
  await expect(card.getByRole('button', { name: 'Назначить смену' })).toBeVisible()
  await page.evaluate(() => { location.hash = '#/shifts' })
  const day = page.locator('[data-date="2030-03-17"]')
  await day.getByRole('button', { name: 'Развернуть' }).click()
  await day.getByRole('button', { name: 'Редактировать' }).click()
  await expect(page.locator('.venue-schedule-form select')).toHaveValue('21')
  const form = page.locator('.venue-schedule-form')
  await form.getByLabel('Окончание', { exact: true }).fill('08:00')
  await form.getByRole('button', { name: 'Проверить изменения', exact: true }).click()
  await expect(page.locator('.venue-schedule-confirmation')).toContainText('08:00')
  expect(commands).toEqual(['/api/venue/1/staff/profiles/21/publish', '/api/venue/1/staff/profiles/21/hide'])
})

test('team search and failed publication retain the employee and a usable directory', async ({ page }) => {
  const { card } = await employee(page)
  await page.getByRole('button', { name: '← Все сотрудники' }).click()
  const search = page.getByLabel('Имя или должность')
  await search.fill('кальян')
  await page.locator('.team-person').filter({ hasText: 'Лев' }).click()
  await page.route('**/api/venue/1/staff/profiles/21/publish', route => route.fulfill({
    status: 503, json: { error: { code: 'UNAVAILABLE' } }
  }))
  await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
  await expect(card.getByRole('button', { name: 'Опубликовать для гостей' })).toBeEnabled()
  await page.getByRole('button', { name: '← Все сотрудники' }).click()
  await expect(search).toHaveValue('кальян')
  await expect(page.locator('.team-person')).toContainText('Лев')
  await expect(page.locator('.team-summary')).not.toContainText('Проверяем команду')
})

test('manual Today waits for the local date and version after publication', async ({ page }) => {
  const { card, manualRequests } = await employee(page)
  const path = '**/api/venue/1/staff/profiles'
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  await page.route(path, async route => {
    await blocked
    await route.fallback()
  })
  const nextLoad = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/staff/profiles'))
  await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
  await nextLoad
  try {
    await expect(card.getByRole('switch')).toBeDisabled()
    expect(manualRequests).toHaveLength(0)
  } finally {
    release()
  }
  await expect(card.getByRole('switch')).toBeEnabled()
  await expect(card).toContainText('Не видна гостям · показ на сегодня выключен')
  await card.getByRole('switch').click()
  await expect(card).toContainText('Видна гостям · включена вручную')
  expect(manualRequests).toEqual([{ expectedDate: '2030-03-17', expectedProfileUpdatedAt: '2030-03-17T03:00:00Z', expectedUpdatedAt: null, status: 'active', isGuestVisible: true }])
})

test('manual guest visibility is independent of the planned shift and card publication', async ({ page }) => {
  const { card, commands, manualRequests } = await employee(page)
  await page.setViewportSize({ width: 320, height: 690 })
  await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
  await expect(card).toContainText('Не видна гостям · показ на сегодня выключен')
  const toggle = card.getByRole('switch')
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(card).toContainText('Видна гостям · включена вручную')
  await expect(card).toContainText('07:10–07:25')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(card).toContainText('Не видна гостям · показ на сегодня выключен')
  expect(manualRequests).toEqual([
    { expectedDate: '2030-03-17', expectedProfileUpdatedAt: '2030-03-17T03:00:00Z', expectedUpdatedAt: null, status: 'active', isGuestVisible: true },
    { expectedDate: '2030-03-17', expectedProfileUpdatedAt: '2030-03-17T03:00:00Z', expectedUpdatedAt: '2030-03-17T03:00:01Z', status: 'canceled', isGuestVisible: false }
  ])
  await card.getByRole('button', { name: 'Скрыть карточку' }).click()
  await expect(card).toContainText('Скрытие карточки сохраняет назначения')
  await expect(card).toContainText('07:10–07:25')
  expect(commands).toEqual(['/api/venue/1/staff/profiles/21/publish', '/api/venue/1/staff/profiles/21/today-shift',
    '/api/venue/1/staff/profiles/21/today-shift', '/api/venue/1/staff/profiles/21/hide'])
})

test('manual visibility feedback fits the employee card mid-scroll at 320px', async ({ page, browserName }) => {
  const { card, manualRequests } = await employee(page)
  await page.setViewportSize({ width: 320, height: 498 })
  await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
  await expect(card).toContainText('Не видна гостям · показ на сегодня выключен')
  const panel = card.locator('.venue-profile-guest')
  const toggle = panel.getByRole('switch')
  // The preview may finish while the top of this nested grid has scrolled off screen.
  await page.route('**/api/venue/1/guest-preview', async route => {
    await panel.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top + 28))
    await route.fallback()
  }, { times: 1 })
  await toggle.click()
  const notice = page.getByRole('status').filter({ hasText: 'Сотрудник отображается' })
  await expect(notice).toBeVisible()
  if (process.env.DUTY_EVIDENCE) await page.screenshot({ path: process.env.DUTY_EVIDENCE + '/today-' + browserName + '.png' })
  await expect(notice).toBeInViewport({ ratio: 1 })
  await expect(toggle).toBeChecked()
  await expect(toggle).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await toggle.click({ trial: true })
  expect(manualRequests).toHaveLength(1)
})

for (const outcome of ['lost', 'changed', 'midnight'] as const) {
  test('manual Today re-reads without replay after ' + outcome, async ({ page }) => {
    const { card, manualRequests } = await employee(page, false, outcome)
    await card.getByRole('button', { name: 'Опубликовать для гостей' }).click()
    await expect(card).toContainText('Не видна гостям · показ на сегодня выключен')
    const toggle = card.getByRole('switch')
    const readback = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/staff/profiles'))
    await toggle.click()
    await readback
    await expect(toggle).toBeEnabled()
    await expect(card).toContainText(outcome === 'midnight' ? 'показ на сегодня выключен' : 'Видна гостям · включена вручную')
    await expect(card).toContainText('07:10–07:25')
    expect(manualRequests).toHaveLength(1)
    if (outcome === 'midnight') {
      await toggle.click()
      await expect(card).toContainText('Видна гостям · включена вручную')
      expect(manualRequests[1]).toMatchObject({ expectedDate: '2030-03-18', expectedUpdatedAt: null })
    }
  })
}

for (const recovery of ['refresh', 'back'] as const) {
  test('schedule actions follow server permissions after a restore is declined · ' + recovery, async ({ page }) => {
    await employee(page)
    let restores = 0
    await page.route('**/api/venue/1/staff/shifts?*', route => {
      const range = new URL(route.request().url()).searchParams
      const row = {
        id: 212, staffProfileId: 21, displayName: 'Лев', shiftDate: '2030-03-17',
        startsAt: '07:10', endsAt: '07:25', endsNextDay: false, storedStatus: 'canceled', computedStatus: 'canceled',
        updatedAt: '2030-03-17T03:00:00Z', canEdit: false, restoreAllowed: restores === 0,
        restrictionReason: restores ? 'Время начала прошло. Проверьте табель.' : null
      }
      return route.fulfill({ json: {
        venueId: 1, timezone: 'Europe/Moscow', venueToday: row.shiftDate, serverNow: '2030-03-17T03:00:00Z',
        from: range.get('from'), to: range.get('to'), effectiveHours: [], shifts: [row, {
          ...row, id: 213, staffProfileId: 20, displayName: 'Лиза', storedStatus: 'scheduled', computedStatus: 'scheduled',
          restoreAllowed: false, restrictionReason: 'Рабочий доступ прекращён. Проверьте табель.'
        }]
      } })
    })
    await page.route('**/api/venue/1/staff/shifts/212/restore', route => {
      restores++
      expect(route.request().postDataJSON()).toEqual({
        expectedUpdatedAt: '2030-03-17T03:00:00Z', startsAt: '07:10', endsAt: '08:30'
      })
      return route.fulfill({ status: 409, json: { error: {
        code: 'STAFF_SHIFT_IMMUTABLE', message: 'Воспользуйтесь явным восстановлением.',
        details: { status: 'CANCELED', canRestore: false, restrictionReason: 'Время начала прошло. Проверьте табель.' }
      } } })
    })
    await page.evaluate(() => { location.hash = '#/shifts' })
    const day = page.locator('[data-date="2030-03-17"]')
    await day.getByRole('button', { name: 'Развернуть' }).click()
    const blocked = day.locator('.venue-schedule-shift').filter({ hasText: 'Лиза' })
    await expect(blocked).toContainText('Рабочий доступ прекращён.')
    await expect(blocked.getByRole('button', { name: /Редактировать|Отменить|Восстановить/ })).toHaveCount(0)
    await day.getByRole('button', { name: 'Восстановить', exact: true }).click()
    const form = page.locator('.venue-schedule-form')
    await form.getByLabel('Окончание', { exact: true }).fill('08:30')
    await form.getByRole('button', { name: 'Проверить восстановление' }).click()
    const save = page.locator('.venue-schedule-confirmation').getByRole('button', { name: 'Восстановить смену' })
    await save.click()
    await expect(page.locator('.venue-schedule-error')).toContainText('Время начала прошло. Проверьте табель.')
    await expect(save).toBeHidden()
    await expect(day.getByRole('button', { name: 'Восстановить' })).toHaveCount(0)
    if (recovery === 'back') {
      await page.goBack()
      await expect(page.getByRole('heading', { name: 'Команда и смены' })).toBeVisible()
      await expect(form).toBeHidden()
      await expect(save).toBeHidden()
      await page.getByRole('link', { name: 'График', exact: true }).click()
      await day.getByRole('button', { name: 'Развернуть' }).click()
    } else {
      await page.getByRole('button', { name: 'Обновить график', exact: true }).click()
    }
    await expect(day.locator('.venue-schedule-shift').filter({ hasText: 'Лев' })).toContainText('Время начала прошло.')
    await expect(day.getByRole('button', { name: 'Восстановить' })).toHaveCount(0)
    expect(restores).toBe(1)
  })
}

test('profile ledger uses the bound shift even for namesakes and never substitutes the team', async ({ page }) => {
  const make = (shiftId: number, planEnd: string): TimeEntry => ({
    shiftId, version: String(shiftId), name: 'Лев', mine: false,
    originalStart: '2030-03-17T04:10:00Z', planStart: '2030-03-17T04:10:00Z',
    originalEnd: planEnd, planEnd, status: 'PLANNED', stopped: false, canStop: false,
    canReport: false, canCorrect: false, canResolve: false, history: []
  })
  const entries = [make(311, '2030-03-17T09:10:00Z'), make(212, '2030-03-17T04:25:00Z')]
  const { card, commands } = await employee(page, false, 'ok', entries)
  const dialog = page.getByRole('dialog')
  await card.getByRole('button', { name: 'Смена в табеле' }).click()
  await expect(dialog.getByRole('heading')).toHaveText('Табель · Лев')
  await expect(dialog).toContainText('17.03.2030')
  await expect(dialog.locator('.duty-entry')).toHaveCount(1)
  await expect(dialog.locator('.duty-totals').first()).toContainText('15 мин')
  await expect(dialog.locator('.duty-totals').first()).not.toContainText('5 ч')
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  await page.locator('.team-tabs').getByText('Табель', { exact: true }).click()
  await expect(dialog).toContainText('Итого по команде · 17.03.2030')
  await expect(dialog.locator('.duty-totals').first()).toContainText('5 ч 15 мин')
  await expect(dialog.locator('.duty-entry')).toHaveCount(2)
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  entries[1].planStart = '2030-03-18T04:10:00Z'
  await card.getByRole('button', { name: 'Смена в табеле' }).click()
  await expect(dialog).toContainText('недоступна')
  await expect(dialog.locator('.duty-totals')).toHaveCount(0)
  expect(commands).toEqual([])
})

for (const kind of ['relinked', 'buffer'] as const) {
  test('completed shift binding and overnight access · ' + kind, async ({ page }) => {
    const buffer = kind === 'buffer'
    const planStart = buffer ? '2030-03-16T15:00:00Z' : '2030-03-16T22:00:00Z'
    const planEnd = buffer ? '2030-03-17T02:30:00Z' : '2030-03-17T01:00:00Z'
    const { card, commands } = await employee(page, false, 'ok', [{
      shiftId: 212, version: 'v1', name: 'Лев', mine: false, originalStart: planStart, originalEnd: planEnd,
      planStart, planEnd, status: 'PRELIMINARY', stopped: false, canStop: buffer,
      canReport: false, canCorrect: true, canResolve: false, history: []
    }], kind)
    if (buffer) {
      await card.getByRole('button', { name: 'Рабочий доступ' }).click()
      await page.getByRole('button', { name: 'Прекратить доступ', exact: true }).click()
      await expect(page.getByRole('dialog')).toContainText('06:30')
      await expect(page.getByRole('dialog')).toContainText('Лев')
      await page.getByRole('button', { name: 'Отмена', exact: true }).click()
    } else {
      await expect(card).toContainText('Сегодня смена не назначена')
      await expect(card.getByRole('button', { name: 'Смена в табеле' })).toHaveCount(0)
      await expect(card).not.toContainText('01:00–04:00')
    }
    expect(commands).toEqual([])
  })
}
