import { expect, test, type Page } from '@playwright/test'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

declare const process: { env: { DUTY_EVIDENCE?: string } }

async function employee(page: Page, manager = false) {
  const now = '2030-03-17T03:00:00Z'
  const day = '2030-03-17'
  const zone = 'Europe/Moscow'
  const role = manager ? 'MANAGER' : 'OWNER'
  const account = manager ? 1002 : 1001
  const commands: string[] = []
  const duty = { mode: 'SHIFT', version: '1', canRead: true, canWork: true, permanent: true, active: false, start: 'OFF',
    beforeMinutes: 30, afterMinutes: 60, alerts: false, zone }
  const profile = { id: 21, updatedAt: now, disabledAt: null as string | null, displayName: 'Лев', subtype: 'hookah_master', linkedUserId: manager ? null : 1002,
    isSelf: manager, canManage: !manager, linkageClass: manager ? 'PROTECTED' : 'STAFF_LINKED',
    isGuestVisible: false, publishedAt: null as string | null, bio: '', todayShift: null }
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
      records: [], openDisputes: 0, notices: [], team: [
        { userId: 1002, role: 'STAFF', name: 'Лев', policy: 'SHIFT', version: 'a', until: null,
          nextStart: '2030-03-17T04:10:00Z', nextEnd: '2030-03-17T04:25:00Z' }
      ] })
    if (path === '/api/venue/1/staff-module-settings') return json({ teamScheduleModuleEnabled: true, guestTeamVisible: true,
      todayStaffSource: 'MANUAL', updatedAt: now })
    if (path === '/api/venue/1/guest-preview') return json({ venue: { id: 1, todayStaff: [] }, mode: 'PUBLISHED_PUBLIC' })
    if (path === '/api/venue/1/staff') return json({ members: manager ? [] : [{ userId: 1002, displayName: 'Лев П.',
      active: true, role: 'STAFF', linkedStaffProfileId: profile.disabledAt ? null : 21, profileLinkState: profile.disabledAt ? 'NOT_LINKED' : 'LINKED' }] })
    if (path === '/api/venue/1/staff/invites') return json({ invites: [] })
    if (path === '/api/venue/1/staff/profiles') return json({ profiles: [peer, profile] })
    if (path === '/api/venue/1/staff/profiles/21/photos') return json({ enabled: true, canManage: true, revision: 1 })
    if (path === '/api/venue/1/staff/shifts') return json({ venueId: 1, timezone: zone, venueToday: day, effectiveHours: [],
      from: url.searchParams.get('from'), to: url.searchParams.get('to'),
      shifts: [{ id: 212, staffProfileId: 21, displayName: profile.displayName, shiftDate: day,
        startsAt: '07:10', endsAt: '07:25', endsNextDay: false, storedStatus: 'scheduled', computedStatus: 'scheduled',
        updatedAt: now, manuallyMarkedActive: false, isGuestVisible: false }] })
    if (request.method() !== 'GET') {
      commands.push(path)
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
  return { card, commands }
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
  expect(commands).toEqual(['/api/venue/1/staff/profiles/21/publish', '/api/venue/1/staff/profiles/21/hide'])
})
