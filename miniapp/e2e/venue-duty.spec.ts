import { test, expect, type Page } from '@playwright/test'
import type { Duty, DutyChange, DutyDetails, TimeEntry } from '../src/shared/api/venueDuty'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const now = Date.parse('2030-03-17T20:30:00Z')
const at = (hours: number) => new Date(now + hours * 3600000).toISOString()
const zone = 'Europe/Moscow'
const actor = 1001
const deviceId = '057219bd-07ed-4537-85f8-58f242c72911'
const start = 'Начать мою смену'
const finish = 'Завершить мою смену'
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dutyPanel = (page: Page) => page.getByRole('region', { name: 'Личная смена' })
const shot = async (page: Page, name: string) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  if (process.env.DUTY_EVIDENCE && test.info().project.name === 'chromium') {
    await page.screenshot({ path: process.env.DUTY_EVIDENCE + '/' + name + '.png', animations: 'disabled' })
  }
}

type Member = DutyDetails['team'][number]
function record(mine: boolean, disputed = false): TimeEntry {
  const original = { start: at(-29.5), end: at(-19.5) }
  return {
    shiftId: 72, name: mine ? 'Алина' : 'Анна', version: 'entry1', mine, originalStart: original.start,
    originalEnd: original.end, planStart: original.start, planEnd: at(-19),
    absent: false, canCorrect: !mine && !disputed, canStop: false, stopped: false, canReport: mine && !disputed,
    canResolve: !mine && disputed, status: disputed ? 'DISPUTED' : 'PRELIMINARY',
    firstAction: at(-29.25), lastAction: at(-19.25),
    ...(disputed ? { actualStart: at(-29), actualEnd: at(-20) } : {}),
    history: [
      { kind: 'ASSIGN', actor: 'Артём', at: at(-52), reason: '', ...original, absent: false },
      { kind: 'CHANGE', actor: 'Артём', at: at(-25), reason: 'Продлили обслуживание', previousStart: original.start, previousEnd: original.end, start: original.start, end: at(-19), absent: false },
      ...disputed ? [
        { kind: 'CORRECT' as const, actor: 'Артём', at: at(-15), reason: 'Ушли раньше', previousStart: original.start, previousEnd: at(-19), start: at(-29), end: at(-20), absent: false },
        { kind: 'REPORT' as const, actor: 'Анна', at: at(-12), reason: 'Принимала последний стол до 04:45', start: original.start, end: at(-18.75), absent: false }
      ] : []
    ]
  }
}

function scenario(role: Member['role'] = 'STAFF', state: Duty['start'] = 'OFF') {
  const person: Member = { userId: actor, name: 'Алина', role, policy: 'SHIFT', version: 'a' }
  const manager: Member = { userId: 1002, name: 'Артём', role: 'MANAGER', policy: 'SHIFT', version: 'b' }
  const colleague: Member = { userId: 1003, name: 'Анна', role: 'STAFF', policy: 'SHIFT', version: 'c' }
  return {
    person, manager, mode: (state === 'FREE' ? 'FREE' : 'SHIFT') as Duty['mode'],
    live: state === 'ACTIVE', version: 1, plan: state !== 'FREE', before: 30, after: 60, unattended: false,
    stopped: false, revoked: false, unavailable: false, extraVenue: false, loseResponse: false, rejectOnce: false, extended: false,
    clock: now, telegramAvailable: undefined as boolean | undefined, telegramEnabled: false, telegramVersion: 'opt-1' as string | undefined,
    denyNotify: false, ignoreNotify: false, disableDelivery: false,
    changedLoss: false,
    records: [record(true)], notices: [] as DutyDetails['notices'],
    commands: [] as DutyChange[], traffic: [] as string[], events: [{ ...dashboard.attention[0], tableId: 1, batchId: 1, createdAt: at(0) }],
    summary(): Duty {
      const active = this.live
      const canWork = this.mode === 'FREE' || active || role === 'OWNER' || person.policy === 'ALWAYS'
      const begin = active ? -5.5 : 18.5
      const end = begin + (this.extended ? 12 : 10)
      return {
        mode: this.mode, active, canWork, canRead: canWork || person.policy === 'VIEW',
        alerts: this.mode === 'FREE' || active, start: active ? 'ACTIVE' : this.mode === 'FREE' ? 'FREE' : 'OFF', version: String(this.version),
        zone, permanent: role === 'OWNER' || person.policy === 'ALWAYS', beforeMinutes: this.before, afterMinutes: this.after,
        since: active ? at(begin - this.before / 60) : null, until: active ? at(end + this.after / 60) : null,
        nextStart: this.plan ? at(begin) : null, nextEnd: this.plan ? at(end) : null,
        unattended: this.unattended, openDisputes: this.records.filter(r => r.status === 'DISPUTED').length,
        latestNotice: this.notices[0] ?? null,
        noticeVersion: this.notices.length ? String(this.notices.length) : null
      }
    },
    details(): DutyDetails {
      const d = this.summary()
      const canApprove = d.canWork && role !== 'STAFF'
      const forecast = role === 'OWNER' ? [person, manager, colleague].map(m => {
        const lost = this.changedLoss ? m === manager : m === colleague
        return { ...m, linked: true, before: 'WORK' as const, after: lost ? 'OFF' as const : 'WORK' as const,
          alertsBefore: true, alertsAfter: !lost }
      }) : []
      return { ...d, zone, name: person.name, canApprove,
        modePreview: role === 'OWNER' ? { mode: this.mode === 'FREE' ? 'SHIFT' : 'FREE',
          version: this.changedLoss ? 'forecast-2' : 'forecast-1', losingAccess: 1, people: forecast } : null,
        team: canApprove ? [{ ...person, until: d.until }, manager, colleague] : [],
        beforeMinutes: this.before, afterMinutes: this.after, records: this.records, openDisputes: d.openDisputes!,
        ...(this.telegramAvailable == null ? {} : { telegramAvailable: this.telegramAvailable, telegramEnabled: this.telegramEnabled, telegramVersion: this.telegramVersion }),
        day: '2030-03-17', notices: this.notices }
    },
    venue() {
      const duty = this.summary()
      const schedule = role === 'STAFF' ? 'STAFF_SCHEDULE_VIEW_OWN' : 'STAFF_SCHEDULE_VIEW'
      const read = [schedule, 'ORDER_QUEUE_VIEW', 'TABLE_VIEW', 'BOOKING_VIEW', 'MENU_VIEW', 'SHIFT_EXTENSION_VIEW']
      const permissions = !duty.canRead ? ['STAFF_SCHEDULE_VIEW_OWN'] : !duty.canWork ? read
        : role === 'STAFF' ? [...read, 'ORDER_STATUS_UPDATE', 'SEATING_OPERATE']
          : role === 'MANAGER' ? [...dashboard.permissions, 'STAFF_PROFILE_EDIT_OWN'] : dashboard.permissions
      return { venueId: 1, venueName: 'Север', venueCity: 'Москва', venueStatus: 'PUBLISHED', role, duty,
        teamScheduleModuleEnabled: this.plan, permissions }
    },
    apply(change: DutyChange) {
      if (change.action === 'NOTIFY' && !this.ignoreNotify) {
        this.telegramEnabled = change.enabled
        if (this.disableDelivery && !change.enabled) this.telegramAvailable = false
        this.telegramVersion = 'opt-' + (this.commands.length + 1)
      }
      if (change.action === 'MODE') {
        this.mode = change.mode!
        this.live = false
        this.version++
      }
      if (change.action === 'POLICY') manager.policy = change.policy
      if (change.action === 'BUFFER') {
        this.before = change.beforeMinutes
        this.after = change.afterMinutes
        this.version++
      }
      if ('shiftId' in change) {
        const record = this.records.find(r => r.shiftId === change.shiftId)!
        if (change.action === 'STOP') {
          record.stopped = true
          record.canStop = false
        } else {
          record.status = change.action === 'REPORT' ? 'DISPUTED' : 'CONFIRMED'
          record.absent = Boolean(change.absent)
          record.canReport = record.canResolve = false
          const civil = (value?: string) => value ? new Date(value + '+03:00').toISOString() : null
          const start = civil(change.actualStart)
          const end = civil(change.actualEnd)
          if (change.action !== 'REPORT') {
            record.actualStart = start
            record.actualEnd = end
          }
          record.history.push({ kind: change.action, actor: person.name, at: at(0), reason: change.reason, absent: record.absent, start, end })
        }
        record.version += '2'
      }
    }
  }
}

// The two independent authenticated pages share synthetic server state, never browser storage.
async function fixture(page: Page, data: ReturnType<typeof scenario>, channel: 'web' | 'mini', recent = true) {
  const web = channel === 'web'
  await page.setViewportSize(web ? { width: 1280, height: 860 } : { width: 390, height: 844 })
  // Jump the business clock between polls but let short browser coordination timers complete.
  await page.clock.install({ time: new Date(data.clock + 1000) })
  if (!web) await page.addInitScript(id => {
    const webApp = { initData: 'synthetic-launch', initDataUnsafe: { user: { id, first_name: 'Алина' } },
      themeParams: {}, colorScheme: 'light', isActive: true, ready() {}, expand() {},
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} } }
    Object.assign(window, { Telegram: { WebApp: webApp } })
  }, actor)
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  const time = data.clock / 1000
  const identity = { userId: actor, deviceId, displayName: data.person.name, trusted: false, token: 'personal-fixture',
    tokenExpiresAt: time + 600, expiresAt: time + 3600, confirmedUntil: recent ? time + 300 : 0 }
  const work = (proof: string) => ({ userId: actor, sessionId: 'd15e2655-aac2-46ab-8961-d0b6772423e2',
    token: 'duty-work-fixture', refreshToken: proof, expiresAtEpochSeconds: time + 600,
    absoluteExpiresAtEpochSeconds: time + 86400, monitorOnly: false })
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const json = (payload: object, status = 200) => route.fulfill({ json: payload, status })
    data.traffic.push(request.method() + ' ' + path)
    if (path === '/api/auth/telegram') {
      const body = request.postDataJSON()
      return json({ token: 'telegram-fixture', user: { telegramUserId: actor }, expiresAtEpochSeconds: time + 3600,
        ...(body.staffSession ? { staffSession: work(body.staffInitialProof) } : {}) })
    }
    if (path === '/api/auth/web/session') return json(identity)
    if (path === '/api/auth/web/devices') return json({ devices: [], login: 'alina', passkeyIds: [] })
    if (path === '/api/auth/web/password') { identity.confirmedUntil = time + 300; return json(identity) }
    if (path === '/api/auth/web/work') return json(work(request.postDataJSON().initialProof))
    if (path === '/api/guest/table/restore') return json({ visitProtocol: 1, context: null })
    if (path === '/api/platform/me') return json({ error: { code: 'FORBIDDEN' } }, 403)
    if (path === '/api/venue/me') {
      const venues = data.revoked ? [] : [data.venue()]
      if (data.extraVenue) venues.push({ ...data.venue(), venueId: 2, venueName: 'Второй зал' })
      return json({ userId: actor, venues })
    }
    if (path === '/api/venue/1/duty' || path === '/api/venue/2/duty') {
      expect(request.headers().authorization).toBe('Bearer duty-work-fixture')
      if (data.unavailable) return json({ error: { code: 'UNAVAILABLE' } }, 503)
      if (request.method() === 'POST') {
        const change = request.postDataJSON() as DutyChange
        data.commands.push(change)
        if (change.action === 'NOTIFY' && data.denyNotify) return json({ error: { code: 'INVALID_INPUT', message: 'UNSAFE_NOTIFY_TEXT' } }, 400)
        if (data.rejectOnce || (change.action === 'NOTIFY' && change.version !== data.telegramVersion) || ('shiftId' in change && change.version !== data.records.find(r => r.shiftId === change.shiftId)?.version)) {
          data.rejectOnce = false
          return json({ error: { code: 'STALE' } }, 409)
        }
        data.apply(change)
        if (data.loseResponse) { data.loseResponse = false; return route.abort() }
      }
      return json(data.details())
    }
    const venueId = Number(path.split('/')[3])
    if (path === '/api/venue/1/dashboard' || path === '/api/venue/2/dashboard') {
      const { duty, permissions, role } = data.venue()
      if (!duty.canRead) return json({ error: { code: 'DUTY_REQUIRED' } }, 403)
      return json({ ...dashboard, venueId, role, permissions, duty,
        attention: data.events, attentionTotalAtLeast: data.events.length })
    }
    if (path === '/api/venue/1/stats') return json({ venueId: 1, period: 'today', currency: 'RUB',
      revenueMinor: 100000, ordersCount: 2, averageCheckMinor: 50000, discountMinor: 0 })
    if (path === '/api/venue/1/hall' || path === '/api/venue/2/hall') {
      const seating = { id: 16, tableId: 1, visitId: 42, tableSessionId: 98, bookingId: null, partySize: 3,
        startedAt: at(-1), agreedEndAt: null, revision: 1 }
      return json({ venueId, timezone: zone, rules: { usePlan: false },
        halls: [{ id: 1, name: 'Основной зал', active: true }], tables: [{ id: 1, hallId: 1, number: 1,
          active: true, state: 'OCCUPIED', capacity: 4, seating }], bookings: [], visits: [{
          id: 42, bookingId: null, partySize: 3, arrivedAt: at(-1), seating, activeOrderId: 1, activeCallIds: []
        }] })
    }
    if (path === '/api/venue/1/staff-module-settings' || path === '/api/venue/2/staff-module-settings') {
      return json({ teamScheduleModuleEnabled: data.plan, guestTeamVisible: true, todayStaffSource: 'MANUAL', updatedAt: at(-1) })
    }
    if (path === '/api/venue/1/staff/profiles') {
      return json({ profiles: [
        { id: 7, displayName: 'Алина', roleLabel: 'Управляющий', isSelf: true, linkedUserId: actor },
        { id: 8, displayName: 'Олег', roleLabel: 'Бармен', isSelf: false, linkedUserId: 1008 }
      ] })
    }
    if (path.startsWith('/api/venue/1/staff/shifts')) {
      const params = new URL(request.url()).searchParams
      const range = { venueId: 1, from: params.get('from'), to: params.get('to') }
      const colleague = { staffProfileId: 8, displayName: 'Олег', roleLabel: 'Бармен', shiftDate: '2030-03-17',
        startsAt: '22:30', endsAt: '03:30', endsNextDay: true, computedStatus: 'active' }
      if (path.endsWith('/me')) {
        const shiftDate = data.live ? '2030-03-17' : '2030-03-16'
        const computedStatus = data.live ? 'active' : 'completed'
        return json({ ...range, viewerUserId: actor, venueName: 'Север', venueToday: '2030-03-17', timezone: zone,
          shifts: [{ id: 7, staffProfileId: 7, displayName: 'Алина', shiftDate, startsAt: '18:00', endsAt: data.live ? data.extended ? '06:00' : '04:00' : '04:30',
            endsNextDay: true, computedStatus, colleagues: [{ ...colleague, shiftDate, computedStatus }] }] })
      }
      const self = { ...colleague, staffProfileId: 7, displayName: 'Алина', id: 2, computedStatus: 'scheduled',
        storedStatus: 'scheduled', startsAt: '23:45', roleLabel: 'Управляющий', cancelConfirmationState: 'SCHEDULED' }
      const own = data.person.role === 'MANAGER' && data.summary().canWork ? [self] : []
      return json({ ...range, venueName: 'Север', venueToday: '2030-03-17', timezone: zone,
        shifts: [{ ...colleague, opensWindow: !data.stopped, storedStatus: 'scheduled', id: 1, canChangeEnd: data.live, cancelConfirmationState: 'ACTIVE', updatedAt: at(-3), colleagues: [colleague] }, ...own], effectiveHours: [] })
    }
    return json({ items: [], unreadCount: 0 })
  })
  await page.goto(web ? 'web.html#/venue' : '?mode=home&entry=venue&venueId=1#/dashboard')
}

async function grant(page: Page, data: ReturnType<typeof scenario>, enabled: boolean) {
  data.live = enabled
  data.version++
  await page.clock.fastForward(16000)
  await expect(dutyPanel(page)).toContainText(enabled ? (data.person.role === 'OWNER' ? 'Личные оповещения до' : 'Доступ до') : 'Вне смены')
}

test('Mini App and Web automatically pick up a scheduled night, a change and cancellation', async ({ page, browser }) => {
  const data = scenario()
  await fixture(page, data, 'mini')
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await expect(dutyPanel(page)).toContainText('17:30')
  await expect(dutyPanel(page)).toContainText('18:00')
  await expect(dutyPanel(page)).toContainText('04:00')
  await expect(btn(page, 'Заказы')).toBeHidden()
  expect(data.traffic.some(p => p.endsWith('/dashboard'))).toBe(false)
  await shot(page, 'mini-plan')
  const web = await browser.newPage()
  try {
    await fixture(web, data, 'web')
    await btn(web, 'Открыть рабочий кабинет').click()
    await expect(dutyPanel(web)).toContainText('Вне смены')
    await grant(page, data, true)
    await web.clock.fastForward(16000)
    for (const p of [page, web]) {
      await expect(dutyPanel(p)).toContainText('05:00')
      await expect(dutyPanel(p)).toContainText('04:00')
      await expect(p.locator('.venue-home-overview')).toContainText('Ожидают действия')
      await expect(p.locator('.venue-home-tables')).toContainText('Основной зал')
      await expect(btn(p, start)).toHaveCount(0)
      await expect(btn(p, finish)).toHaveCount(0)
    }
    await shot(page, 'mini-active')
    await shot(web, 'web-active')
    data.extended = true
    data.version++
    await web.clock.fastForward(16000)
    await expect(dutyPanel(web)).toContainText('07:00')
    // The replacement monitor must finish its initial read before skipping a whole poll.
    await expect(web.locator('.venue-alert-dialog').getByRole('button', { name: 'Обновить события', includeHidden: true })).toBeEnabled()
    data.plan = false
    await grant(web, data, false)
    await page.clock.fastForward(16000)
    await expect(dutyPanel(page)).toContainText('График отключён. Обратитесь к владельцу заведения.')
    for (const p of [page, web]) await expect(p.locator('.venue-home-overview,.venue-alerts')).toHaveCount(0)
    expect(data.commands).toHaveLength(0)
    expect(data.traffic.filter(p => p.endsWith('/duty'))).toHaveLength(0)
  } finally { await web.close() }
})

test('Web confirms device access once then opens work automatically with no manual start', async ({ page }) => {
  const data = scenario('STAFF', 'ACTIVE')
  await fixture(page, data, 'web', false)
  await expect(page.getByText(/Доступ до/)).toBeVisible()
  await expect(btn(page, start)).toHaveCount(0)
  await shot(page, 'web-personal')
  await btn(page, 'Открыть рабочий кабинет').click()
  if (!await page.locator('.access-choice').evaluate((e: HTMLDetailsElement) => e.open)) await page.locator('.access-choice summary').click()
  await page.getByLabel('Пароль', { exact: true }).fill('test input')
  await page.getByLabel('Код из приложения').fill('010222')
  await btn(page, 'Подтвердить вход').click()
  await expect(page.locator('.venue-home-overview')).toContainText('Ожидают действия')
  expect(data.traffic.filter(p => p.endsWith('/web/work'))).toHaveLength(1)
  expect(data.commands).toHaveLength(0)
})

test('free venue without a schedule works and the owner can choose automatic access, margins and manager role', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await btn(page, 'Сегодня').click()
  await expect(page.locator('.venue-home-overview')).toContainText('Ожидают действия')
  await expect(page.locator('.venue-alert-launcher')).toBeVisible()
  await expect(btn(page, start)).toHaveCount(0)
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · Свободный').click()
  data.unattended = true
  const choice = page.getByRole('radio', { name: 'По графику', exact: true })
  const apply = btn(page, 'Включить с ограничениями')
  await expect(page.getByRole('radio', { name: 'Свободный' })).toBeChecked()
  await expect(apply).toHaveCount(0)
  await choice.check()
  await expect(page.getByRole('dialog')).toContainText('График отключён')
  await expect(apply).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click()
  expect(data.commands).toHaveLength(0)
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · Свободный').click()
  await expect(choice).not.toBeChecked()
  await choice.check()
  await apply.click()
  await expect(dutyPanel(page)).toContainText('нет сотрудников')
  await expect(page.locator('.venue-alert-launcher')).toBeHidden()
  await btn(page, 'Сегодня').click()
  await expect(page.locator('.venue-home-overview')).toContainText('Ожидают действия')
  await shot(page, 'web-owner')
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · По графику').click()
  await page.getByText('Изменить запас доступа', { exact: true }).click()
  await expect(page.getByLabel('До начала, мин')).toHaveValue('30')
  await expect(page.getByLabel('После окончания, мин')).toHaveValue('60')
  await page.getByLabel('До начала, мин').fill('181')
  await btn(page, 'Сохранить запас времени').click()
  expect(data.commands).toHaveLength(1)
  await page.getByLabel('До начала, мин').fill('15')
  await btn(page, 'Сохранить запас времени').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · По графику').click()
  await page.getByText('Доступ управляющих', { exact: true }).click()
  await page.getByLabel('Доступ · Артём').selectOption('VIEW')
  await shot(page, 'web-settings')
  await table(page).getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect.poll(() => data.manager.policy).toBe('VIEW')
  expect(data.commands).toEqual([{ action: 'MODE', mode: 'SHIFT', version: '1', previewVersion: 'forecast-1' },
    { action: 'BUFFER', version: '2', beforeMinutes: 15, afterMinutes: 60 },
    { action: 'POLICY', userId: 1002, policy: 'VIEW', version: 'b' }])
})

for (const policy of ['SHIFT', 'VIEW', 'ALWAYS'] as const) {
  test('manager access outside a shift · ' + policy, async ({ page }) => {
    const data = scenario('MANAGER', 'OFF')
    data.person.policy = policy
    await fixture(page, data, 'web')
    await expect(btn(page, start)).toHaveCount(0)
    if (policy === 'SHIFT') {
      await expect(page.getByText('Выручка')).toHaveCount(0)
      expect(data.traffic.some(p => p.endsWith('/stats'))).toBe(false)
      await expect(page.getByRole('heading', { name: 'Мои смены', exact: true })).toBeVisible()
      await expect.poll(() => data.traffic.some(p => p.endsWith('/staff/shifts/me'))).toBe(true)
    } else await expect(page.getByText('Выручка')).toBeVisible()
    await btn(page, 'Открыть рабочий кабинет').click()
    await expect(btn(page, start)).toHaveCount(0)
    await expect(page.locator('.venue-alert-launcher')).toBeHidden()
    await expect(btn(page, 'Доступ к работе · По графику')).toHaveCount(0)
    if (policy === 'SHIFT') await expect(page.locator('.venue-home-overview')).toHaveCount(0)
    else await expect(page.locator('.venue-home-overview')).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await btn(page, 'Разделы').click()
    if (policy === 'ALWAYS') {
      await expect(page.getByText('Настройки заведения', { exact: true })).toBeVisible()
    } else {
      await expect(page.getByText('Настройки заведения', { exact: true })).toHaveCount(0)
      const schedule = page.locator('a[href="#/shifts"]:visible')
      await expect(schedule).toHaveCount(1)
      await expect(schedule).toHaveAccessibleName(policy === 'SHIFT' ? 'Мои смены' : 'График смен')
      await schedule.click()
      await btn(page, 'Развернуть').click()
      await expect(page.locator('.venue-schedule-shift')).toContainText('Олег')
      await expect(page.locator('.venue-schedule-shift button')).toHaveCount(0)
      expect(data.traffic.some(p => p.endsWith('/staff/profiles'))).toBe(false)
    }
    expect(data.commands).toHaveLength(0)
  })
}

test('a failed timesheet read or stale access never opens work or repeats a command', async ({ page }) => {
  const data = scenario()
  data.unavailable = true
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await btn(page, 'Табель').click()
  await expect(btn(page, 'Обновить')).toBeVisible()
  data.unavailable = false
  data.version++
  await btn(page, 'Обновить').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await expect(page.locator('.venue-home-overview')).toHaveCount(0)
  expect(data.commands).toHaveLength(0)
})

test('revocation clears the team, activity and account context on reconnect', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  await fixture(page, data, 'mini')
  await expect(dutyPanel(page)).toContainText('Доступ до')
  await page.context().setOffline(true)
  await expect(page.locator('.venue-shell')).toBeHidden()
  data.revoked = true
  await page.context().setOffline(false)
  await expect(page.getByText('Нет доступа к заведению')).toBeVisible()
  await expect(page.locator('.venue-home-overview,.venue-alerts,.duty-card')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('Алина')
})

test('a duty-only 403 in web removes the dashboard and keeps the authorized work session', async ({ page }) => {
  const data = scenario('STAFF', 'ACTIVE')
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await expect(dutyPanel(page)).toContainText('Доступ до')
  data.live = false
  data.version++
  await btn(page, 'Обновить события').click()
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await expect(page.locator('.work-account')).toBeVisible()
  await expect(page.locator('.venue-home-overview')).toHaveCount(0)
  expect(data.traffic.filter(p => p.endsWith('/web/work'))).toHaveLength(1)
  expect(data.commands).toHaveLength(0)
})

test('a removed venue is never silently replaced by another membership or its shift', async ({ page }) => {
  const data = scenario()
  data.revoked = true
  data.extraVenue = true
  await fixture(page, data, 'mini')
  await expect(page.getByText('Нет доступа к заведению')).toBeVisible()
  await expect(btn(page, start)).toHaveCount(0)
  expect(data.traffic.some(p => p.endsWith('/2/duty'))).toBe(false)
  await page.locator('.venue-content button').filter({ hasText: 'Второй зал' }).click()
  await expect(page.locator('.venue-header h1')).toHaveText('Второй зал')
  expect(data.commands).toHaveLength(0)
})

test('personal manager summary disappears after loss of off-shift access', async ({ page }) => {
  const data = scenario('MANAGER', 'OFF')
  data.person.policy = 'VIEW'
  await fixture(page, data, 'web')
  await expect(page.getByText('Выручка')).toBeVisible()
  data.person.policy = 'SHIFT'
  data.version++
  await page.clock.fastForward(16000)
  await expect(page.getByText('Выручка')).toHaveCount(0)
  await expect(page.getByText(/Статистика доступна на смене/)).toBeVisible()
  expect(data.traffic.filter(p => p.endsWith('/stats'))).toHaveLength(1)
})

test('new duty starts with a silent baseline even when an earlier ledger and new work exist', async ({ page }) => {
  const data = scenario()
  await fixture(page, data, 'mini')
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await page.evaluate(() => {
    const key = JSON.stringify([location.origin, 1001, 1])
    localStorage.setItem('hookah:venue-events:v2', JSON.stringify({
      version: 2, scopes: [{ key, usedAt: Date.now(), receipts: {}, lease: null }]
    }))
  })
  await grant(page, data, true)
  await expect(dutyPanel(page)).toContainText('Доступ до')
  await expect.poll(() => page.evaluate(() => {
    const ledger = JSON.parse(localStorage.getItem('hookah:venue-events:v2')!)
    return ledger.scopes[1]?.receipts['batch:1']?.baseline
  })).toBe(true)
  await expect(page.locator('.venue-alert-launcher')).toHaveAccessibleName(/Звук выключен/)
})

test('day off blocks saved work routes and keeps the schedule available at 320px', async ({ page }) => {
  const data = scenario('STAFF', 'OFF')
  await fixture(page, data, 'mini')
  await page.setViewportSize({ width: 320, height: 760 })
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await expect(btn(page, 'Запросить замену')).toHaveCount(0)
  await expect(btn(page, start)).toHaveCount(0)
  await shot(page, 'mini-off-320')
  for (const hash of ['orders', 'bookings', 'hall', 'accounting', 'settings', 'stats', 'menu', 'calls']) {
    await page.evaluate(route => { location.hash = '#/' + route }, hash)
    await expect(page.locator('.venue-shell')).toHaveAttribute('data-route', hash)
    await expect(page.getByText('Раздел недоступен вне смены')).toBeVisible()
  }
  expect(data.traffic.filter(p => p.includes('/api/venue/') && !p.endsWith('/me') && !p.endsWith('/duty'))).toEqual([])
  await btn(page, 'Сегодня').click()
  await page.getByRole('link', { name: 'Мои смены' }).click()
  await btn(page, 'Развернуть').click()
  await expect(page.getByText(/Олег · Бармен/)).toBeVisible()
  await expect(page.locator('.venue-schedule-own-shift .venue-schedule-interval')).toContainText('18:00–04:30')
  expect(data.commands).toHaveLength(0)
})

test('a fresh browser account after reload never inherits the previous shift', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await expect(dutyPanel(page)).toContainText('Доступ до')
  await page.route('**/api/auth/web/session', route => route.fulfill({ json: {
    userId: 1009, deviceId: '22580efa-0521-48e1-89a9-e78e4977a7cb', displayName: 'Ирина',
    trusted: false, token: 'another-personal-fixture', tokenExpiresAt: now / 1000 + 600,
    expiresAt: now / 1000 + 3600, confirmedUntil: 0
  } }))
  await page.route('**/api/venue/me', route => route.fulfill({ json: {
    userId: 1009, venues: [{ ...scenario().venue(), venueName: 'Второй зал' }]
  } }))
  await page.reload()
  await expect(page.getByText('Ирина')).toBeVisible()
  await expect(page.getByText('Второй зал')).toBeVisible()
  await expect(page.locator('.venue-schedule-error')).toContainText('Данные графика устарели')
  await expect(page.locator('body')).not.toContainText('Алина')
  await expect(btn(page, finish)).toHaveCount(0)
  await expect(page.getByText('Вне смены')).toBeVisible()
  expect(data.commands).toHaveLength(0)
})

const teamDraft = (page: Page) => page.locator('.venue-draft-notice a[href="#/settings/team"]')
const venueSelect = (page: Page) => page.getByLabel('Выбрать заведение', { exact: true })

async function openDraft(page: Page, data: ReturnType<typeof scenario>) {
  // Native hash changes in a WebView without the Navigation API cannot be cancelled.
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined, configurable: true }))
  data.plan = true
  await fixture(page, data, 'mini')
  await expect(page.locator('.venue-home-overview')).toBeVisible()
  await page.evaluate(() => { location.hash = '#/settings/team' })
  await expect(page.getByTestId('staff-module-guest-visible')).toBeChecked()
  await page.getByTestId('staff-module-guest-visible').uncheck()
  await expect(page.locator('.venue-draft-notice')).toBeVisible()
}

test('FREE drafts survive a venue switch and stay with the original venue', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.extraVenue = true
  await openDraft(page, data)
  await page.evaluate(() => { location.hash = '#/dashboard' })
  await expect(teamDraft(page)).toBeVisible()
  await venueSelect(page).selectOption('2')
  await expect(venueSelect(page)).toHaveValue('2')
  await expect(btn(page, 'Обзор')).toHaveAttribute('aria-current', 'page')
  await expect(teamDraft(page)).toHaveCount(0)
  await venueSelect(page).selectOption('1')
  await expect(venueSelect(page)).toHaveValue('1')
  await expect(teamDraft(page)).toBeVisible()
  await teamDraft(page).click()
  await expect(page.getByTestId('staff-module-guest-visible')).not.toBeChecked()
  expect(data.traffic.filter(p => p.endsWith('staff-module-settings'))).toEqual([
    'GET /api/venue/1/staff-module-settings', 'GET /api/venue/2/staff-module-settings', 'GET /api/venue/1/staff-module-settings'
  ])
})

test('SHIFT drafts survive automatic opening and extension in open and detached editors', async ({ page }) => {
  const data = scenario('OWNER', 'OFF')
  await openDraft(page, data)
  await expect(page.getByTestId('staff-module-master')).toBeEnabled()
  await grant(page, data, true)
  await expect(dutyPanel(page)).toContainText('Личные оповещения до')
  await expect(page.getByTestId('staff-module-guest-visible')).not.toBeChecked()
  await page.evaluate(() => { location.hash = '#/shifts' })
  await expect(teamDraft(page)).toBeVisible()
  await btn(page, 'Добавить смену').click()
  await page.getByLabel('Выбрать Олег').check()
  await page.getByLabel('Начало', { exact: true }).fill('17:00')
  await page.evaluate(() => { location.hash = '#/dashboard' })
  const back = page.getByRole('link', { name: 'Вернуться к черновику смены' })
  await expect(back).toBeVisible()
  data.extended = true
  data.version++
  await page.clock.fastForward(16000)
  await expect(dutyPanel(page)).toContainText('07:00')
  await expect(teamDraft(page)).toBeVisible()
  await back.click()
  await btn(page, 'Продолжить черновик смены').click()
  await expect(page.getByLabel('Начало', { exact: true })).toHaveValue('17:00')
  expect(data.traffic.filter(p => p.startsWith('POST ') && p.includes('/api/venue/'))).toEqual([])
})

test('revoked manager permissions purge drafts even after the next start', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  await openDraft(page, data)
  await page.evaluate(() => { location.hash = '#/dashboard' })
  await expect(teamDraft(page)).toBeVisible()
  await grant(page, data, false)
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await expect(teamDraft(page)).toHaveCount(0)
  await grant(page, data, true)
  await expect(dutyPanel(page)).toContainText('Доступ до')
  await expect(teamDraft(page)).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/settings/team' })
  await expect(page.getByTestId('staff-module-guest-visible')).toBeChecked()
  expect(data.traffic.filter(p => p.endsWith('staff-module-settings'))).toHaveLength(2)
})

test('SHIFT manager can schedule colleagues and edit visibility, but not own intervals or module state', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  data.plan = true
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await expect(dutyPanel(page)).toContainText('Доступ до')
  await page.evaluate(() => { location.hash = '#/settings/team' })
  await expect(page.getByTestId('staff-module-guest-visible')).toBeEnabled()
  await expect(page.getByTestId('staff-module-master')).toBeDisabled()
  await expect(page.getByTestId('staff-module-settings')).toContainText('только владелец')
  await page.evaluate(() => { location.hash = '#/shifts' })
  await btn(page, 'Развернуть').click()
  const own = page.locator('.venue-schedule-shift').filter({ hasText: 'Алина' })
  await expect(own).toBeVisible()
  await expect(own.getByRole('button')).toHaveCount(0)
  await expect(page.locator('.venue-schedule-header')).toContainText('график коллег')
  await btn(page, 'Добавить смену').click()
  await expect(page.getByLabel('Выбрать Алина')).toHaveCount(0)
  await expect(page.getByLabel('Выбрать Олег')).toBeEnabled()
})

test('a manager edit denied after a mode change explains the 403 and keeps the web work session', async ({ page }) => {
  const data = scenario('MANAGER', 'FREE')
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await expect(page.locator('.venue-home-overview')).toBeVisible()
  await page.evaluate(() => { location.hash = '#/settings/team' })
  const message = 'В посменном режиме включить модуль может только владелец.'
  await expect(page.getByTestId('staff-module-master')).toBeEnabled()
  await page.getByTestId('staff-module-master').check()
  await page.route('**/api/venue/1/staff-module-settings', async route => {
    expect(route.request().method()).toBe('PUT')
    await route.fulfill({ status: 403, json: { error: { code: 'DUTY_MANAGER_LIMIT', message } } })
  })
  await page.getByTestId('staff-module-save').click()
  await expect(page.getByTestId('staff-module-settings')).toContainText(message)
  await expect(page.locator('.work-account')).toBeVisible()
  await expect(page.getByTestId('staff-module-master')).toBeChecked()
  expect(data.traffic.filter(p => p.endsWith('/web/work'))).toHaveLength(1)
})

test('drafts are discarded when revalidation reports another actor with identical permissions', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.extraVenue = true
  await openDraft(page, data)
  await page.evaluate(() => { location.hash = '#/dashboard' })
  await expect(teamDraft(page)).toBeVisible()
  await page.route('**/api/venue/me', route => route.fulfill({ json: { userId: 1009, venues: [data.venue()] } }))
  await venueSelect(page).selectOption('2')
  await expect(page.getByText(/Аккаунт изменился/)).toBeVisible()
  await expect(teamDraft(page)).toHaveCount(0)
  await expect(page.locator('.venue-home-overview')).toHaveCount(0)
})

test('photo drafts survive a remote extension without a second upload', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined, configurable: true }))
  await fixture(page, data, 'mini')
  await expect(dutyPanel(page)).toContainText('Доступ до')
  const photo = { enabled: true, revision: 1, canManage: true, isSelf: true, current: null, candidate: null }
  let uploads = 0
  await page.route('**/api/venue/1/staff/photos/me', route => route.fulfill({ json: [{ profileId: 7, displayName: 'Алина', photo }] }))
  await page.route('**/api/venue/1/staff/profiles/7/photos', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: photo })
    uploads++
    return route.abort()
  })
  await page.evaluate(() => { location.hash = '#/my-profile' })
  await page.getByLabel('Выбрать фотографию сотрудника').setInputFiles({
    name: 'pixel.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  })
  await expect(btn(page, 'Отменить выбор')).toBeVisible()
  await page.evaluate(() => { location.hash = '#/dashboard' })
  const link = page.getByRole('link', { name: 'Вернуться к фотографии сотрудника' })
  await expect(link).toBeVisible()
  data.extended = true
  data.version++
  await page.clock.fastForward(16000)
  await expect(dutyPanel(page)).toContainText('07:00')
  await expect(btn(page, 'Продлить')).toHaveCount(0)
  await expect(dutyPanel(page)).toContainText('Доступ до')
  await link.click()
  await expect(page.getByAltText('Предпросмотр выбранного фото')).toBeVisible()
  expect(uploads).toBe(1)
})

for (const restarted of [false, true]) {
  test('DUTY_REQUIRED clears only the affected venue drafts · ' + (restarted ? 'already restarted' : 'still off shift'), async ({ page }) => {
    const data = scenario('MANAGER', 'ACTIVE')
    data.extraVenue = true
    await openDraft(page, data)
    await page.evaluate(() => { location.hash = '#/dashboard' })
    await expect(teamDraft(page)).toBeVisible()
    await venueSelect(page).selectOption('2')
    await expect(venueSelect(page)).toHaveValue('2')
    await expect(page.locator('.venue-home-overview')).toBeVisible()
    await expect(teamDraft(page)).toHaveCount(0)
    await page.evaluate(() => { location.hash = '#/settings/team' })
    await expect(page.getByTestId('staff-module-guest-visible')).toBeChecked()
    await page.getByTestId('staff-module-guest-visible').uncheck()
    await page.evaluate(() => { location.hash = '#/dashboard' })
    await expect(teamDraft(page)).toBeVisible()

    // The 403 is authoritative even if a new shift has already started by the time /me returns.
    const second = scenario('MANAGER', 'OFF')
    second.live = restarted
    second.version++
    let denied = false
    await page.route(url => url.pathname === '/api/venue/2/dashboard', route => {
      if (!denied || !second.live) {
        denied = true
        return route.fulfill({ status: 403, json: { error: { code: 'DUTY_REQUIRED' } } })
      }
      return route.fulfill({ json: { ...dashboard, ...second.venue(), venueId: 2 } })
    })
    await page.route('**/api/venue/me', route => route.fulfill({ json: {
      userId: actor, venues: [data.venue(), { ...second.venue(), venueId: 2, venueName: 'Второй зал' }]
    } }))
    await page.route('**/api/venue/2/duty', route => route.fulfill({ json: second.details() }))
    const refresh = page.waitForResponse('**/api/venue/me')
    await btn(page, 'Обновить события').click()
    await refresh
    await expect(venueSelect(page)).toHaveValue('2')
    await expect(dutyPanel(page)).toContainText(restarted ? 'Доступ до' : 'Вне смены')
    await expect(teamDraft(page)).toHaveCount(0)
    await venueSelect(page).selectOption('1')
    await expect(venueSelect(page)).toHaveValue('1')
    await expect(teamDraft(page)).toBeVisible()
    await teamDraft(page).click()
    await expect(page.getByTestId('staff-module-guest-visible')).not.toBeChecked()
    expect(data.traffic.filter(p => p.endsWith('staff-module-settings'))).toEqual([
      'GET /api/venue/1/staff-module-settings', 'GET /api/venue/2/staff-module-settings'
    ])
  })
}

const table = (page: Page) => page.locator('.duty-dialog[open]')
const tableLink = (page: Page) => dutyPanel(page).getByRole('button', { name: /^Табель/ })

async function teamTab(page: Page, tab: string) {
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(nav).toBeVisible()
  const tabs = page.locator('.team-tabs')
  if (!await tabs.isVisible()) {
    const team = nav.getByRole('button', { name: 'Команда', exact: true })
    if (await team.isVisible()) await team.click()
    else {
      await btn(page, 'Разделы').click()
      await page.locator('.venue-owner-more').getByRole('link', { name: 'Команда', exact: true }).click()
    }
  }
  const item = tabs.getByText(tab, { exact: true })
  if (await item.getAttribute('aria-current') !== 'page') await item.click()
}

async function openLedger(page: Page) {
  await expect(page.locator('.venue-owner-nav')).toBeVisible()
  if (await tableLink(page).isVisible()) await tableLink(page).click()
  else await teamTab(page, 'Табель')
}
const activeForm = (page: Page) => table(page).locator('.duty-form:visible')

async function openRow(page: Page) {
  await openLedger(page)
  await table(page).locator('.duty-entry > summary').first().click()
}

test('a personal notice appears off duty once on refresh without fetching private history', async ({ page }) => {
  const data = scenario()
  await fixture(page, data, 'mini')
  await expect(dutyPanel(page)).toContainText('Вне смены')
  const latest = dutyPanel(page).locator('.duty-update')
  await expect(latest).toHaveCount(0)
  data.notices = [{ at: at(-1), message: 'Внесена корректировка времени' }]
  await page.clock.fastForward(16000)
  await expect(latest).toContainText('Внесена корректировка времени')
  await page.clock.fastForward(16000)
  await expect(latest).toHaveCount(1)
  await expect(page.locator('.venue-alert-launcher')).toBeHidden()
  expect(data.traffic.filter(path => path.endsWith('/duty'))).toHaveLength(0)
})

test('a night is preliminary until confirmed, staff reports overtime without a prior correction', async ({ page }) => {
  const data = scenario()
  data.notices = [{ at: at(-25), message: 'Изменён график · 16.03' }]
  await fixture(page, data, 'mini')
  await expect(tableLink(page)).toHaveText('Табель и изменения')
  expect(data.traffic.filter(p => p.endsWith('/duty'))).toHaveLength(0)
  await openRow(page)
  await table(page).getByText('Изменения графика и табеля').click()
  await expect(table(page)).toContainText('Изменён график · 16.03')
  await expect(table(page).locator('.duty-metrics')).toContainText('10 ч 30 мин')
  await expect(table(page).locator('.duty-metrics')).toContainText('Подтверждено0 мин')
  await expect(table(page)).toContainText('По этим действиям нельзя определить точное начало и окончание работы')
  await shot(page, 'mini-preliminary')
  await btn(page, 'Сообщить о расхождении').click()
  await expect(activeForm(page).getByLabel('Фактическое начало работы')).toHaveValue('2030-03-16T18:00')
  await expect(activeForm(page).getByLabel('Фактическое окончание работы')).toHaveValue('2030-03-17T04:30')
  await activeForm(page).getByLabel('Фактическое окончание работы').fill('2030-03-16T04:45')
  await activeForm(page).getByLabel('Что нужно исправить').fill('Закрыла последний стол в 04:45')
  await btn(page, 'Отправить на рассмотрение').click()
  await expect(activeForm(page).getByRole('alert')).toContainText('следующую дату')
  expect(data.commands).toHaveLength(0)
  await activeForm(page).getByLabel('Фактическое окончание работы').fill('2030-03-17T04:45')
  await expect(activeForm(page).getByRole('alert')).toBeHidden()
  await btn(page, 'Отправить на рассмотрение').scrollIntoViewIfNeeded()
  await shot(page, 'mini-report')
  await btn(page, 'Отправить на рассмотрение').click()
  await expect(table(page)).toContainText('Есть расхождение')
  await expect(btn(page, 'Сообщить о расхождении')).toHaveCount(0)
  expect(data.commands).toEqual([{ action: 'REPORT', shiftId: 72, version: 'entry1',
    actualStart: '2030-03-16T18:00', actualEnd: '2030-03-17T04:45', reason: 'Закрыла последний стол в 04:45' }])
})

test('owner can see corrections, compare staff times and decide a disputed record on a dark tablet', async ({ page }) => {
  const data = scenario('OWNER')
  data.records = [record(false, true)]
  await page.emulateMedia({ colorScheme: 'dark' })
  await fixture(page, data, 'web')
  await page.setViewportSize({ width: 820, height: 1110 })
  await btn(page, 'Открыть рабочий кабинет').click()
  await expect(page.locator('.work-issue:visible')).toHaveText('Без решения · 1')
  await openRow(page)
  const dialog = table(page)
  await expect(dialog).toContainText('Более ранние смены видны, если спор открыт или за последние 30 дней было решение или корректировка.')
  await expect(dialog).toContainText(/Руководитель · 16 мар(?:та|\.), 18:30 — 17 мар(?:та|\.), 03:30/)
  await expect(dialog).toContainText(/Сотрудник · 16 мар(?:та|\.), 18:00 — 17 мар(?:та|\.), 04:45/)
  await dialog.getByText('История изменений').click()
  await expect(dialog.locator('ol')).toContainText('Артём')
  await expect(dialog.locator('ol')).toContainText('Ушли раньше')
  await expect(dialog.locator('ol')).toContainText('Анна')
  await expect(dialog.locator('ol')).toContainText('Принимала последний стол до 04:45')
  await expect(dialog.locator('ol')).toContainText('Исходный план')
  await expect(dialog.locator('ol')).toContainText(/До изменения · 16 мар(?:та|\.), 18:00 — 17 мар(?:та|\.), 04:30/)
  await shot(page, 'tablet-dispute')
  await btn(page, 'Рассмотреть').click()
  await btn(page, 'Взять время сотрудника').click()
  await activeForm(page).getByLabel('Причина').fill('Сверено с сотрудником')
  await shot(page, 'tablet-resolve')
  await btn(page, 'Сохранить решение').click()
  await expect(dialog.locator('.duty-entry')).toContainText('Подтверждено')
  await expect(dialog.locator('.duty-confirmed')).toContainText('10 ч 45 мин')
  await expect(dialog.locator('.duty-entry-body')).toContainText('Позднее окончание работы · 15 мин')
  expect(data.commands).toEqual([{ action: 'RESOLVE', version: 'entry1', shiftId: 72, reason: 'Сверено с сотрудником',
    actualStart: '2030-03-16T18:00', actualEnd: '2030-03-17T04:45' }])
})

test('the manager who edited a record can inspect the report without approving or rewriting it', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  data.records = [{ ...record(false, true), canResolve: false }]
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await openRow(page)
  await expect(table(page)).toContainText('другой независимый руководитель')
  await expect(btn(page, 'Рассмотреть')).toHaveCount(0)
  await expect(btn(page, 'Уточнить время')).toHaveCount(0)
  await expect(btn(page, 'Сообщить о расхождении')).toHaveCount(0)
  expect(data.commands).toHaveLength(0)
})

test('an early absence is refused without losing its draft or showing unapproved error text', async ({ page }) => {
  const data = scenario('OWNER')
  data.records = [{ ...record(false), status: 'PLANNED', planStart: at(.25), planEnd: at(10.25) }]
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await openRow(page)
  await btn(page, 'Уточнить время').click()
  const form = activeForm(page)
  await form.getByLabel('Невыход').check()
  await form.getByLabel('Причина').fill('Ожидаем сотрудника')
  const rejection = 'Невыход можно отметить только после начала смены.'
  let calls = 0
  await page.route('**/api/venue/1/duty', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    expect(route.request().postDataJSON()).toMatchObject({ action: 'CORRECT', shiftId: 72, absent: true })
    const message = ++calls === 1 ? rejection : 'UNEXPECTED_SERVER_MESSAGE'
    await route.fulfill({ status: 400, json: { error: { code: 'INVALID_INPUT', message } } })
  })
  await btn(page, 'Сохранить время').click()
  await expect(form.getByRole('alert')).toHaveText(rejection)
  await expect(form.getByLabel('Причина')).toHaveValue('Ожидаем сотрудника')
  expect(calls).toBe(1)
  await btn(page, 'Сохранить время').click()
  await expect(form.getByRole('alert')).toContainText('Проверьте даты')
  await expect(page.locator('body')).not.toContainText('UNEXPECTED_SERVER_MESSAGE')
  await expect(table(page)).not.toContainText('Изменения сохранены')
  expect(calls).toBe(2)
})

test('owner summary separates planned, preliminary, confirmed, missed and disputed time', async ({ page }) => {
  const data = scenario('OWNER')
  const base = record(false)
  data.records = [
    { ...base, status: 'CONFIRMED', actualStart: at(-29), actualEnd: at(-20), history: record(false, true).history.slice(0, 3) },
    { ...base, name: 'Артём', shiftId: 73, status: 'CONFIRMED', absent: true },
    { ...base, name: 'Филипп', shiftId: 74 },
    { ...record(false, true), name: 'Дарья', shiftId: 75 },
    { ...base, name: 'Мария', shiftId: -76, unscheduled: true, status: 'CONFIRMED', actualStart: at(-12), actualEnd: at(-11.5) },
    { ...base, name: 'Галя', shiftId: 77, status: 'CANCELED' }
  ]
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await openLedger(page)
  await table(page).getByText('Отклонения и корректировки').click()
  const metrics = table(page).locator('.duty-metrics')
  for (const label of ['План42 ч', 'Предварительно10 ч 30 мин', 'Подтверждено9 ч 30 мин', 'Вне графика1',
    'Без решения1', 'Корректировки2', 'Позднее начало работы1 · 30 мин', 'Раннее окончание работы1 · 1 ч', 'Позднее окончание работы0', 'Невыходы1']) {
    await expect(metrics).toContainText(label)
  }
  await shot(page, 'web-summary')
  await table(page).getByLabel('Имя сотрудника').fill('анна')
  await expect(metrics).toContainText('План10 ч 30 мин')
  await expect(metrics).toContainText('Подтверждено9 ч')
  await expect(table(page).locator('.duty-entry')).toHaveCount(1)
})

test('owner stops operational access separately from absence and the history remains', async ({ page }) => {
  const data = scenario('OWNER')
  data.records = [{ ...record(false), status: 'PLANNED', canStop: true }]
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await openRow(page)
  await expect(btn(page, 'Прекратить доступ')).toHaveCount(0)
  await btn(page, 'Рабочий доступ').click()
  await expect(btn(page, 'Уточнить время')).toHaveCount(0)
  await btn(page, 'Прекратить доступ').click()
  await expect(activeForm(page)).toContainText('Анна')
  await expect(activeForm(page)).toContainText('По этой смене доступ до')
  await expect(activeForm(page)).toContainText('Общий срок по другим сменам не проверен')
  await expect(activeForm(page)).toContainText('по всем текущим назначениям')
  await expect(activeForm(page)).toContainText('Если ранний доступ к следующей смене уже открыт, он тоже прекратится.')
  await expect(activeForm(page)).toContainText('Остальные смены сохранятся.')
  await expect(activeForm(page)).toContainText('Изменения табеля его не вернут')
  await activeForm(page).getByLabel('Причина').fill('Не вышла на смену')
  await btn(page, 'Прекратить доступ к работе').click()
  await expect(table(page)).toContainText('Доступ к работе прекращён')
  expect(data.commands).toEqual([{ action: 'STOP', shiftId: 72, version: 'entry1', reason: 'Не вышла на смену' }])
  await btn(page, 'Смена в табеле').click()
  await btn(page, 'Уточнить время').click()
  await activeForm(page).getByLabel('Невыход').check()
  await expect(activeForm(page).getByLabel('Фактическое начало работы')).toBeDisabled()
  await activeForm(page).getByLabel('Причина').fill('Сотрудница подтвердила')
  await btn(page, 'Сохранить время').click()
  await expect(table(page).locator('.duty-confirmed')).toHaveText('Невыход')
  await expect(table(page)).toContainText('Доступ к работе прекращён')
  expect(data.commands[1]).toEqual({ action: 'CORRECT', version: 'entry12', shiftId: 72, absent: true, reason: 'Сотрудница подтвердила' })
})

test('personal extra hours do not schedule work, even when the answer was lost', async ({ page }) => {
  const data = scenario()
  data.plan = false
  data.telegramAvailable = true
  data.loseResponse = true
  await fixture(page, data, 'mini')
  await openLedger(page)
  await table(page).getByText('Учесть работу без назначения').click()
  await activeForm(page).getByLabel('Фактическое начало работы').fill('2030-03-17T09:00')
  await activeForm(page).getByLabel('Фактическое окончание работы').fill('2030-03-17T11:15')
  await activeForm(page).getByLabel('Причина').fill('Помощь на мероприятии')
  await btn(page, 'Отправить на рассмотрение').click()
  await expect(dutyPanel(page)).toContainText('Результат не подтверждён')
  await page.clock.fastForward(16000)
  await expect(page.locator('.venue-home-overview')).toHaveCount(0)
  expect(data.commands).toEqual([{ action: 'OFF_PLAN', version: '1', userId: actor,
    actualStart: '2030-03-17T09:00', actualEnd: '2030-03-17T11:15', reason: 'Помощь на мероприятии' }])
})

test('one concurrent report wins, the stale tab does not replay a write', async ({ page, browser }) => {
  const data = scenario()
  const web = await browser.newPage()
  try {
    await fixture(page, data, 'mini')
    await fixture(web, data, 'web')
    await btn(web, 'Открыть рабочий кабинет').click()
    for (const p of [page, web]) {
      await openRow(p)
      await btn(p, 'Сообщить о расхождении').click()
      await activeForm(p).getByLabel('Что нужно исправить').fill('Сверить с графиком')
    }
    await Promise.all([btn(page, 'Отправить на рассмотрение').click(), btn(web, 'Отправить на рассмотрение').click()])
    await expect.poll(() => data.commands.length).toBe(2)
    await expect.poll(async () => (await Promise.all([page, web].map(p => dutyPanel(p).innerText()))).join(' ')).toContain('Данные уже изменились')
    expect(data.records[0].history.filter(h => h.kind === 'REPORT')).toHaveLength(1)
    expect(data.commands.map(c => c.version)).toEqual(['entry1', 'entry1'])
  } finally { await web.close() }
})

test('a late private timesheet never reappears after disconnection and revocation', async ({ page }) => {
  const data = scenario('OWNER')
  data.records = [record(false, true)]
  await fixture(page, data, 'mini')
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/duty', async route => {
    const result = data.details()
    await pending
    await route.fulfill({ json: result })
  })
  const getting = page.waitForRequest('**/api/venue/1/duty')
  await openLedger(page)
  await getting
  await page.context().setOffline(true)
  await expect(table(page)).toHaveCount(0)
  data.revoked = true
  release()
  await page.context().setOffline(false)
  await expect(page.getByText('Нет доступа к заведению')).toBeVisible()
  await expect(page.locator('body')).not.toContainText('Принимала последний стол')
  expect(data.commands).toHaveLength(0)
})

test('a schedule-driven venue warns about loss of grants before cancellation or disabling schedules', async ({ page }) => {
  const data = scenario('OWNER', 'ACTIVE')
  await fixture(page, data, 'mini')
  await teamTab(page, 'График')
  await btn(page, 'Развернуть').click()
  await btn(page, 'Отменить').click()
  await expect(page.locator('.venue-schedule-confirmation')).toContainText('перестанет давать доступ к работе на всех устройствах')
  await expect(page.locator('.venue-schedule-confirmation')).toContainText('касса, заказы и учтённое время сохранятся')
  await btn(page, 'Вернуться').click()
  await page.evaluate(() => { location.hash = '#/settings/team' })
  await expect(page.getByTestId('staff-module-settings')).toContainText('Показ команды гостям на доступ не влияет')
  await page.getByTestId('staff-module-master').uncheck()
  await page.getByTestId('staff-module-save').click()
  await expect(page.getByTestId('staff-module-disable-confirmation')).toContainText('Доступ по назначениям сразу прекратится')
  expect(data.traffic.filter(p => /^(POST|PUT|PATCH) .*api\/venue/.test(p))).toEqual([])
})

test('a supervisor extends a live night using only the end field in the schedule editor', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  await fixture(page, data, 'mini')
  await teamTab(page, 'График')
  await btn(page, 'Развернуть').click()
  await btn(page, 'Изменить окончание').click()
  await expect(page.getByLabel('Начало', { exact: true })).toBeDisabled()
  await expect(page.getByLabel('Дата начала', { exact: true })).toBeDisabled()
  await expect(btn(page, 'Заполнить по часам заведения')).toBeHidden()
  await page.getByLabel('Окончание', { exact: true }).fill('05:00')
  await btn(page, 'Проверить изменения').click()
  await expect(page.locator('.venue-schedule-confirmation')).toContainText('22:30')
  await expect(page.locator('.venue-schedule-confirmation')).toContainText('05:00')
  await shot(page, 'mini-extension')
})

const midday = (mine: boolean, start?: string, end?: string): TimeEntry => {
  // The planned 12:00–00:00 and both access margins in Moscow cross UTC/local dates.
  const planStart = '2030-03-16T09:00:00Z'
  const planEnd = '2030-03-16T21:00:00Z'
  const item: TimeEntry = {
    ...record(mine), planStart, planEnd, originalStart: planStart, originalEnd: planEnd,
    firstAction: '2030-03-16T08:35:00Z', lastAction: '2030-03-16T21:50:00Z',
    history: [{ kind: 'ASSIGN', actor: 'Артём', at: at(-52), start: planStart, end: planEnd, reason: '', absent: false }]
  }
  if (start && end) {
    item.status = 'CONFIRMED'
    item.actualStart = '2030-03-16T' + start + 'Z'
    item.actualEnd = '2030-03-16T' + end + 'Z'
    item.history.push({ kind: 'CORRECT', actor: 'Артём', at: at(-21), reason: 'Сверили время работы', absent: false,
      start: item.actualStart, end: item.actualEnd, previousStart: planStart, previousEnd: planEnd })
  }
  return item
}

const closeTable = (page: Page) => table(page).getByRole('button', { name: 'Закрыть', exact: true }).click()
const telegramOption = (page: Page) => table(page).getByText(/^Уведомления в Telegram · /)

for (const channel of ['web', 'mini'] as const) {
  test(channel + ' access 11:30–01:00 and activity outside the plan never add to the 12:00–00:00 preliminary time', async ({ page }) => {
    const data = scenario('STAFF', 'ACTIVE')
    const item = midday(true)
    data.clock = Date.parse('2030-03-16T21:59:50Z')
    data.records = [item]
    const original = data.summary.bind(data)
    data.summary = () => ({ ...original(), nextStart: data.live ? item.planStart : null, nextEnd: data.live ? item.planEnd : null,
      since: data.live ? '2030-03-16T08:30:00Z' : null, until: data.live ? '2030-03-16T22:00:00Z' : null })
    await fixture(page, data, channel)
    if (channel === 'web') await btn(page, 'Открыть рабочий кабинет').click()
    await openRow(page)
    const dialog = table(page)
    await expect(dialog.locator('.duty-window')).toHaveText(/16 мар(?:та|\.), 11:30 — 17 мар(?:та|\.), 01:00/)
    await expect(dialog.locator('.duty-entry > summary')).toContainText(/12:00 — 17 мар(?:та|\.), 00:00 · 12 ч$/)
    await expect(dialog.locator('.duty-entry-body')).toContainText(/11:35.*00:50/)
    await expect(dialog.locator('.duty-metrics')).toContainText('План12 чПредварительно12 чПодтверждено0 мин')
    await shot(page, channel + '-midnight')
    await dialog.getByText('Как учитывается время').click()
    await expect(dialog.getByText(/Вход в приложение, время в заведении/)).toBeVisible()
    await closeTable(page)
    await grant(page, data, false)
    await openRow(page)
    await expect(dialog.locator('.duty-window')).toHaveCount(0)
    await expect(dialog.locator('.duty-metrics')).toContainText('План12 чПредварительно12 чПодтверждено0 мин')
    expect(data.commands).toEqual([])
  })

  test(channel + ' confirmed work interval comes first and each departure from the plan is counted independently', async ({ page }) => {
    const staff = channel === 'mini'
    const data = scenario(staff ? 'STAFF' : 'OWNER')
    await fixture(page, data, channel)
    if (!staff) await btn(page, 'Открыть рабочий кабинет').click()
    for (const [start, end, total, deviations] of [
      ['08:45:00', '21:00:00', '12 ч 15 мин', ['Раннее начало работы · 15 мин']],
      ['09:00:00', '21:30:00', '12 ч 30 мин', ['Позднее окончание работы · 30 мин']],
      ['09:20:00', '21:40:00', '12 ч 20 мин', ['Позднее начало работы · 20 мин', 'Позднее окончание работы · 40 мин']]
    ] as const) {
      data.records = [midday(staff, start, end)]
      await openRow(page)
      const dialog = table(page)
      const head = dialog.locator('.duty-entry > summary')
      await expect(head).toContainText('Подтверждено')
      await expect(head.locator('.duty-confirmed')).toContainText(total)
      await expect(head).not.toContainText('По графику')
      await expect(dialog.locator('.duty-entry-body')).toContainText(/По графику · .*12:00 — 17 мар(?:та|\.), 00:00 · 12 ч/)
      await expect(dialog.locator('.duty-metrics')).toContainText('План12 чПредварительно0 минПодтверждено' + total)
      for (const label of deviations) await expect(dialog.getByText(label, { exact: true })).toBeVisible()
      if (deviations.length === 2) {
        await expect(head).toContainText(/12:20 — 17 мар(?:та|\.), 00:40 · 12 ч 20 мин/)
        await shot(page, channel + '-confirmed')
        await dialog.getByText('Отклонения и корректировки').click()
        await expect(dialog.locator('.duty-metrics')).toContainText('Позднее начало работы1 · 20 мин')
        await expect(dialog.locator('.duty-metrics')).toContainText('Позднее окончание работы1 · 40 мин')
      }
      await closeTable(page)
    }
    expect(data.commands).toEqual([])
  })

  test(channel + ' off-duty employee controls only their own bot messages, preserving in-app notices', async ({ page }) => {
    const data = scenario()
    data.telegramAvailable = true
    data.notices = [{ at: at(-1), message: 'Изменён график · 16.03' }]
    await fixture(page, data, channel)
    if (channel === 'web') await btn(page, 'Открыть рабочий кабинет').click()
    await expect(dutyPanel(page)).toContainText('Вне смены')
    await openLedger(page)
    await expect(telegramOption(page)).toContainText('Выключены')
    await telegramOption(page).click()
    await expect(table(page).getByText(/в том числе вне смены/)).toBeVisible()
    await expect(table(page).getByText(/Также о спорах/)).toHaveCount(0)
    await expect(table(page).getByText(/Уведомления в приложении останутся/)).toBeVisible()
    expect(data.commands).toEqual([])
    await shot(page, channel + '-telegram')
    await btn(page, 'Разрешить личные сообщения').click()
    await expect(table(page)).toContainText('Личные уведомления в Telegram включены.')
    await expect(telegramOption(page)).toContainText('Включены')
    await telegramOption(page).click()
    await btn(page, 'Выключить личные сообщения').click()
    await expect(table(page)).toContainText('Личные уведомления в Telegram выключены.')
    await expect(telegramOption(page)).toContainText('Выключены')
    await closeTable(page)
    expect(data.version).toBe(1)
    expect(data.telegramVersion).toBe('opt-3')
    expect(data.traffic.filter(t => t.endsWith('/duty') && t.startsWith('GET'))).toHaveLength(1)
    await expect(dutyPanel(page)).toContainText('Изменён график · 16.03')
    await expect(dutyPanel(page)).toContainText('Вне смены')
    await expect(btn(page, 'Заказы')).toBeHidden()
    expect(data.commands).toEqual([{ action: 'NOTIFY', version: 'opt-1', enabled: true }, { action: 'NOTIFY', version: 'opt-2', enabled: false }])
  })
}

test('a schedule change is visible in history but is not a work-time deviation', async ({ page }) => {
  const data = scenario('OWNER')
  const item = midday(false, '09:20:00', '21:40:00')
  item.planStart = item.actualStart!
  item.planEnd = item.actualEnd!
  item.history.splice(1, 1,
    { kind: 'CHANGE', actor: 'Иван', at: at(-25), reason: 'Изменено по согласованию', absent: false,
      start: item.planStart, end: item.planEnd, previousStart: item.originalStart, previousEnd: item.originalEnd },
    { kind: 'CORRECT', actor: 'Артём', at: at(-21), reason: 'Сверили время работы', absent: false,
      start: item.planStart, end: item.planEnd, previousStart: item.planStart, previousEnd: item.planEnd })
  data.records = [item]
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await openRow(page)
  const dialog = table(page)
  await expect(dialog.locator('.duty-entry-body')).not.toContainText(/Позднее|Раннее/)
  await expect(dialog.locator('.duty-metrics')).toContainText('План12 ч 20 минПредварительно0 минПодтверждено12 ч 20 мин')
  await expect(dialog.locator('.duty-metrics')).toContainText('Позднее начало работы0Раннее окончание работы0Позднее окончание работы0')
  await dialog.getByText('История изменений').click()
  await expect(dialog.locator('.duty-history')).toContainText(/Исходный план.*12:00.*00:00/)
  await expect(dialog.locator('.duty-history')).toContainText(/Изменение графика.*12:20.*00:40.*До изменения.*12:00.*00:00.*Иван.*Изменено по согласованию/)
  await shot(page, 'web-replanned')
})

test('seconds from an approved record remain intact in the total, the editor and the next request', async ({ page }) => {
  const data = scenario('OWNER')
  data.records = [midday(false, '09:20:10', '21:40:12')]
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  await openRow(page)
  const dialog = table(page)
  await expect(dialog.locator('.duty-confirmed')).toContainText(/12:20:10.*00:40:12 · 12 ч 20 мин 2 с/)
  await expect(dialog.locator('.duty-metrics')).toContainText('Подтверждено12 ч 20 мин 2 с')
  await expect(dialog.locator('.duty-entry-body')).toContainText('Позднее окончание работы · 40 мин 12 с')
  await btn(page, 'Уточнить время').click()
  const form = activeForm(page)
  await expect(form.getByLabel('Фактическое начало работы')).toHaveValue('2030-03-16T12:20:10')
  await expect(form.getByLabel('Фактическое окончание работы')).toHaveValue('2030-03-17T00:40:12')
  await form.getByLabel('Причина').fill('Проверили интервал')
  await btn(page, 'Сохранить время').click()
  await expect(dialog).toContainText('Изменения сохранены.')
  expect(data.commands).toEqual([{ action: 'CORRECT', shiftId: 72, version: 'entry1', actualStart: '2030-03-16T12:20:10',
    actualEnd: '2030-03-17T00:40:12', reason: 'Проверили интервал' }])
})

test('Telegram is offered to an eligible owner only and the extra scope is explicit', async ({ page }) => {
  const data = scenario('OWNER')
  await fixture(page, data, 'web')
  await btn(page, 'Открыть рабочий кабинет').click()
  for (const [available, version] of [[undefined, undefined], [false, 'opt-1'], [true, undefined], [true, '  '], [true, 'opt-1']] as const) {
    data.telegramAvailable = available
    data.telegramVersion = version
    data.telegramEnabled = available === false
    await openLedger(page)
    await expect(table(page).getByText('Как учитывается время')).toBeVisible()
    if (!available || !version?.trim()) await expect(telegramOption(page)).toHaveCount(0)
    else {
      await telegramOption(page).click()
      await expect(table(page).getByText(/Также о спорах и об ожидающих/)).toBeVisible()
      await shot(page, 'web-telegram-owner')
    }
    await closeTable(page)
  }
  expect(data.commands).toEqual([])
})

test('a prior consent can be withdrawn when new bot delivery is no longer available', async ({ page }) => {
  const data = scenario()
  data.telegramAvailable = data.telegramEnabled = data.disableDelivery = true
  await fixture(page, data, 'mini')
  await openLedger(page)
  await telegramOption(page).click()
  await btn(page, 'Выключить личные сообщения').click()
  await expect(table(page)).toContainText('Личные уведомления в Telegram выключены.')
  await expect(table(page).getByText('Как учитывается время')).toBeVisible()
  await expect(telegramOption(page)).toHaveCount(0)
  expect(data.commands).toEqual([{ action: 'NOTIFY', version: 'opt-1', enabled: false }])
})

for (const problem of ['denyNotify', 'ignoreNotify', 'loseResponse', 'rejectOnce'] as const) {
  test('no false Telegram consent or replay after ' + problem, async ({ page }) => {
    const data = scenario()
    data.telegramAvailable = true
    data[problem] = true
    await fixture(page, data, 'mini')
    await openLedger(page)
    await telegramOption(page).click()
    await btn(page, 'Разрешить личные сообщения').click()
    await expect(dutyPanel(page)).toContainText('Изменение уведомлений не подтверждено')
    await expect(page.locator('body')).not.toContainText(/UNSAFE_NOTIFY_TEXT|Личные уведомления в Telegram включены/)
    await page.clock.fastForward(16000)
    await openLedger(page)
    await expect(telegramOption(page)).toContainText(problem === 'loseResponse' ? 'Включены' : 'Выключены')
    expect(data.commands).toEqual([{ action: 'NOTIFY', version: 'opt-1', enabled: true }])
  })
}

test('consent uses its own revision across devices and does not refresh work access', async ({ page, browser }) => {
  const data = scenario('STAFF', 'ACTIVE')
  data.telegramAvailable = true
  const web = await browser.newPage()
  try {
    await fixture(page, data, 'mini')
    await fixture(web, data, 'web')
    await btn(web, 'Открыть рабочий кабинет').click()
    for (const device of [page, web]) {
      await openLedger(device)
      await telegramOption(device).click()
    }
    const accessReads = () => data.traffic.filter(t => t === 'GET /api/venue/me').length
    const initial = accessReads()
    await btn(page, 'Разрешить личные сообщения').click()
    await expect(table(page)).toContainText('Личные уведомления в Telegram включены.')
    expect(accessReads()).toBe(initial)
    expect(data.version).toBe(1)
    await btn(web, 'Разрешить личные сообщения').click()
    await expect(dutyPanel(web)).toContainText('Изменение уведомлений не подтверждено')
    await openLedger(web)
    await expect(telegramOption(web)).toContainText('Включены')
    await telegramOption(web).click()
    await btn(web, 'Выключить личные сообщения').click()
    await expect(table(web)).toContainText('Личные уведомления в Telegram выключены.')
    for (const device of [page, web]) {
      await closeTable(device)
      await expect(btn(device, 'Заказы')).toBeVisible()
    }
    expect(data.version).toBe(1)
    expect(data.commands).toEqual([
      { action: 'NOTIFY', version: 'opt-1', enabled: true },
      { action: 'NOTIFY', version: 'opt-1', enabled: true },
      { action: 'NOTIFY', version: 'opt-2', enabled: false }
    ])
  } finally {
    await web.close()
  }
})

test('retained disable confirmation becomes invalid when the owner switches to scheduled access', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.plan = true
  await fixture(page, data, 'mini')
  await expect(dutyPanel(page)).toBeHidden()
  await expect(btn(page, 'Сегодня')).toBeVisible()
  await page.evaluate(() => { location.hash = '#/settings/team' })
  const master = page.getByTestId('staff-module-master')
  const confirmation = page.getByTestId('staff-module-disable-confirmation')
  await master.uncheck()
  await page.getByTestId('staff-module-save').click()
  await expect(confirmation).toContainText('доступ сотрудников к рабочим разделам сохранятся')
  await page.locator('[data-work-mode]').click()
  await page.getByRole('radio', { name: 'По графику', exact: true }).check()
  await btn(page, 'Включить с ограничениями').click()
  await expect(page.locator('[data-work-mode]')).toContainText('По графику')
  await expect(confirmation).toBeHidden()
  await expect(master).toBeEnabled()
  await expect(master).not.toBeChecked()
  await page.getByTestId('staff-module-save').click()
  await expect(confirmation).toContainText('Доступ по назначениям сразу прекратится')
  expect(data.traffic.filter(p => p.endsWith('staff-module-settings') && !p.startsWith('GET'))).toEqual([])
})

test('returning off-duty employee sees a newly scheduled day without a change of permissions', async ({ page }) => {
  const data = scenario('STAFF', 'OFF')
  let reads = 0
  let assigned = false
  let release!: () => void
  const oldRead = new Promise<void>(resolve => { release = resolve })
  await fixture(page, data, 'mini')
  await page.route('**/api/venue/1/staff/shifts/me?*', async route => {
    const params = new URL(route.request().url()).searchParams
    const visible = assigned
    reads++
    if (!visible) await oldRead
    return route.fulfill({ json: {
      venueId: 1, from: params.get('from'), to: params.get('to'), viewerUserId: actor, venueName: 'Север',
      venueToday: '2030-03-17', timezone: zone, shifts: visible ? [{
        id: 8, staffProfileId: 7, displayName: 'Алина', shiftDate: '2030-03-17', startsAt: '18:00',
        endsAt: '06:00', endsNextDay: true, computedStatus: 'scheduled', colleagues: []
      }] : []
    } })
  })
  await expect(dutyPanel(page)).toContainText('Вне смены')
  await page.evaluate(() => { location.hash = '#/shifts' })
  await expect.poll(() => reads).toBeGreaterThan(0)
  const row = page.locator('[data-date="2030-03-17"] .venue-schedule-day-summary')
  await expect(row).toHaveCount(0)
  data.extended = true
  assigned = true
  await page.clock.fastForward(16000)
  await expect(dutyPanel(page)).toContainText('06:00')
  await expect.poll(() => reads).toBeGreaterThan(1)
  await expect(row).toContainText('18:00–06:00')
  release()
  await page.clock.fastForward(16000)
  await expect(row).toContainText('18:00–06:00')
  await expect(btn(page, 'Добавить смену')).toHaveCount(0)
  expect(data.commands).toHaveLength(0)
})

test('a changed end time cannot promise access after it was withdrawn', async ({ page }) => {
  const data = scenario('MANAGER', 'ACTIVE')
  data.stopped = true
  await fixture(page, data, 'mini')
  await teamTab(page, 'График')
  await btn(page, 'Развернуть').click()
  await btn(page, 'Изменить окончание').click()
  await page.getByLabel('Окончание', { exact: true }).fill('05:00')
  await btn(page, 'Проверить изменения').click()
  const confirm = page.locator('.venue-schedule-confirmation')
  await expect(confirm).toContainText('Эта смена не даёт отдельного окна доступа')
  await expect(confirm).not.toContainText('Доступ по плану')
})

test('owner must confirm a fresh named impact even when losing access count is unchanged', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  await fixture(page, data, 'mini')
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · Свободный').click()
  await page.getByRole('radio', { name: 'По графику', exact: true }).check()
  const loss = page.locator('.duty-impact').first()
  await expect(loss).toContainText('Анна')
  await expect(page.locator('.duty-impact-count')).toHaveText('Потеряют доступ 1 из 3')
  data.rejectOnce = data.changedLoss = true
  const apply = btn(page, 'Включить с ограничениями')
  await apply.click()
  await expect(page.getByRole('dialog')).toContainText('Проверьте новый прогноз')
  await expect(loss).toContainText('Артём')
  await expect(loss).not.toContainText('Анна')
  await expect(page.locator('.duty-impact-count')).toHaveText('Потеряют доступ 1 из 3')
  expect(data.mode).toBe('FREE')
  expect(data.commands).toHaveLength(1)
  await apply.click()
  await expect(btn(page, 'Доступ к работе · По графику')).toBeVisible()
  expect(data.commands).toEqual(['forecast-1', 'forecast-2'].map(previewVersion =>
    ({ action: 'MODE', mode: 'SHIFT', version: '1', previewVersion })))
})

test('a newly versioned owner forecast requires a fresh choice after access reload', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  await fixture(page, data, 'mini')
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · Свободный').click()
  await page.getByRole('radio', { name: 'По графику', exact: true }).check()
  data.rejectOnce = data.changedLoss = true
  data.version++
  await btn(page, 'Включить с ограничениями').click()
  await expect(page.getByRole('dialog')).toContainText('Проверьте новый прогноз')
  await expect(page.locator('.duty-impact').first()).toContainText('Артём')
  expect(data.commands).toHaveLength(1)
  expect(data.mode).toBe('FREE')
})

test('sole manager cannot settle a disputed late plan and sees the reason', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.records = [{ ...record(false, true), canResolve: false, lateAssignment: true,
    resolveBlockedReason: 'Сейчас нет независимого руководителя с правом рассмотреть спор.' }]
  await fixture(page, data, 'mini')
  await openRow(page)
  await expect(table(page)).toContainText('Смена добавлена после начала')
  await expect(table(page)).toContainText('нет независимого руководителя')
  await expect(btn(page, 'Рассмотреть')).toHaveCount(0)
  await expect(btn(page, 'Уточнить время')).toHaveCount(0)
  expect(data.commands).toHaveLength(0)
})

test('owner can plan before restricting anyone, while permanent roles keep work but lose personal alerts', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.plan = true
  data.manager.policy = 'ALWAYS'
  const original = data.details.bind(data)
  data.details = () => {
    const result = original()
    for (const person of result.modePreview!.people) person.alertsAfter = false
    return result
  }
  await fixture(page, data, 'mini')
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · Свободный').click()
  await page.getByRole('radio', { name: 'По графику', exact: true }).check()
  await expect(table(page)).toContainText('Потеряют доступ 1 из 3')
  await expect(table(page)).toContainText('Пауза вне смены · Алина, Артём, Анна')
  await expect(table(page)).toContainText('Постоянный доступ')
  await expect(table(page)).toContainText('Независимо от графика')
  await expect(btn(page, 'Включить с ограничениями')).not.toHaveClass(/duty-primary/)
  const plan = btn(page, 'Сначала назначить смены')
  await expect(plan).toHaveClass(/duty-primary/)
  await plan.click()
  await expect(page.locator('.venue-staff-schedule')).toBeVisible()
  expect(data.commands).toEqual([])
  expect(data.mode).toBe('FREE')
})

test('a late start uses the venue clock on the staff home screen, independently of device time', async ({ page }) => {
  const data = scenario('STAFF', 'ACTIVE')
  const summary = data.summary.bind(data)
  data.summary = () => ({
    ...summary(), nextStart: '2030-03-17T09:00:00Z', nextEnd: '2030-03-17T20:30:00Z',
    since: '2030-03-17T14:21:00Z', until: '2030-03-17T21:30:00Z'
  })
  await fixture(page, data, 'mini')
  const panel = dutyPanel(page)
  for (const label of ['12:00', '23:30', '17:21', '00:30', 'с момента назначения']) await expect(panel).toContainText(label)
  await expect(panel).not.toContainText('11:30')
})

test('return to free mode removes schedule mute and does not imply enabling sound', async ({ page }) => {
  const data = scenario('OWNER')
  const original = data.details.bind(data)
  data.details = () => {
    const result = original()
    result.modePreview!.losingAccess = 0
    for (const person of result.modePreview!.people) {
      person.before = person.after
      person.after = 'WORK'
      person.alertsBefore = false
      person.alertsAfter = true
    }
    return result
  }
  await fixture(page, data, 'mini')
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · По графику').click()
  await page.getByRole('radio', { name: 'Свободный', exact: true }).check()
  await table(page).getByText(/Личные оповещения · 3/).click()
  await expect(table(page)).toContainText('не зависят от графика')
  await expect(table(page)).not.toContainText('Вне окна смены нет')
  await expect(btn(page, 'Включить с ограничениями')).toHaveCount(0)
  await expect(btn(page, 'Применить режим «Свободный»')).toBeVisible()
  expect(data.commands).toEqual([])
})

test('retry after planning rereads the forecast without repeating a write or switching the mode', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.plan = true
  await fixture(page, data, 'mini')
  let written = 0
  let interrupted = false
  const date = '2030-03-17'
  const plan = { staffProfileId: 51, id: 228, displayName: 'Анна', shiftDate: date,
    startsAt: '18:00', endsAt: '04:00', endsNextDay: true, computedStatus: 'active', storedStatus: 'scheduled',
    updatedAt: at(0), startsAtInstant: at(-5.5), endsAtInstant: at(4.5), lateAssignmentAt: at(0) }
  await page.route('**/api/venue/1/staff/profiles', route => route.fulfill({ json: { profiles: [{
    id: 51, displayName: 'Анна', linkedUserId: 1003, linkageClass: 'STAFF_LINKED', canManage: true, updatedAt: at(-1)
  }] } }))
  await page.route('**/api/venue/1/staff/shifts**', route => {
    const url = new URL(route.request().url())
    if (route.request().method() === 'POST') {
      expect(url.pathname).toContain('/shifts/batch')
      written++
      data.changedLoss = true
      return route.fulfill({ json: { shifts: [plan] } })
    }
    return route.fulfill({ json: { venueId: 1, venueToday: date, timezone: zone, serverNow: at(0),
      from: url.searchParams.get('from'), to: url.searchParams.get('to'), shifts: written ? [plan] : [], effectiveHours: [] } })
  })
  await page.route('**/api/venue/1/duty', route => {
    if (written && !interrupted && route.request().method() === 'GET') {
      interrupted = true
      return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } })
    }
    return route.fallback()
  })
  await teamTab(page, 'Доступ')
  await btn(page, 'Доступ к работе · Свободный').click()
  await page.getByRole('radio', { name: 'По графику', exact: true }).check()
  await expect(page.locator('.duty-impact').first()).toContainText('Анна')
  await btn(page, 'Сначала назначить смены').click()
  await btn(page, 'Добавить смену').click()
  await page.getByLabel('Выбрать Анна', { exact: true }).check()
  await btn(page, '18:00–04:00').click()
  await btn(page, 'Проверить смену').click()
  await btn(page, 'Сохранить смену').click()
  await expect(table(page)).toContainText('Не удалось загрузить данные')
  await table(page).getByRole('button', { name: 'Обновить' }).click()
  await expect(table(page)).toContainText('Прогноз обновлён')
  await expect(page.locator('.duty-impact').first()).toContainText('Артём')
  await expect(btn(page, 'Включить с ограничениями')).toBeVisible()
  expect(data.mode).toBe('FREE')
  expect(data.commands).toHaveLength(0)
  expect(written).toBe(1)
})

for (const channel of ['mini', 'web'] as const) {
  test(`read-only events and automatic return to the active manager queue in ${channel}`, async ({ page }) => {
    const data = scenario('MANAGER', 'OFF')
    data.person.policy = 'VIEW'
    await fixture(page, data, channel)
    if (channel === 'web') await btn(page, 'Открыть рабочий кабинет').click()
    const heading = page.locator('.venue-home-overview h2').first()
    const seat = page.getByRole('link', { name: 'Посадить гостей' })
    await expect(heading).toHaveText('События в зале · 1')
    await expect(seat).toHaveCount(0)
    await grant(page, data, true)
    await expect(heading).toHaveText('Ожидают действия · 1')
    await expect(seat).toBeVisible()
    data.live = false
    data.version++
    await page.clock.fastForward(16_000)
    await expect(dutyPanel(page)).toContainText('Только просмотр')
    await expect(heading).toHaveText('События в зале · 1')
    await expect(seat).toHaveCount(0)
    expect(data.commands).toHaveLength(0)
  })
}

test('restored card checks service on the current venue monitor without losing the owner draft', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.extraVenue = true
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined, configurable: true }))
  await fixture(page, data, 'mini')
  await expect(page.locator('.venue-home-overview')).toBeVisible()
  let activeTables = 1
  let available: boolean | undefined = true
  let published = true
  let delay = false, captured = false, finished = false
  let release!: () => void
  const oldRead = new Promise<void>(resolve => { release = resolve })
  let reads = 0
  await page.route('**/api/venue/1/dashboard*', route => {
    reads++
    return route.fulfill({ json: {
      ...dashboard, ...data.venue(), activeTables, venueStatus: published ? 'PUBLISHED' : 'HIDDEN', subscriptionStatus: 'TRIAL',
      guestAvailability: available == null ? null : { available }
    } })
  })
  await page.route('**/api/venue/1/public-card', route => route.fulfill({ json: {
    venueId: 1, name: 'Север', city: 'Москва', address: 'Новая, 10'
  } }))
  await page.route('**/api/venue/1/public-link', route => route.fulfill({ json: {
    venueId: 1, name: 'Север', telegramUrl: 'https://t.me/venue_test_bot?startapp=venue_1',
    guestAvailable: published, guestUnavailableReason: published ? undefined : 'PUBLICATION'
  } }))
  await page.route('**/api/venue/1/publication*', async route => {
    expect(route.request().method()).toBe('GET')
    const json = { venueId: 1, name: 'Север', status: published ? 'PUBLISHED' : 'HIDDEN',
      guestAccess: published ? 'AVAILABLE' : 'UNAVAILABLE' }
    if (!delay) return route.fulfill({ json })
    delay = false
    captured = true
    await oldRead
    try { await route.fulfill({ json }) } finally { finished = true }
  })
  await page.evaluate(() => { location.hash = '#/settings/card' })
  const panel = page.getByTestId('venue-publication')
  const refresh = panel.getByRole('button', { name: 'Обновить статус' })
  await refresh.click()
  await expect(panel).toContainText('Приём заказов разрешён')
  await expect(panel.getByRole('link', { name: /Столы и QR/ })).toHaveAttribute('href', '#/tables')
  const name = page.getByLabel('Название заведения', { exact: true })
  await expect(name).toHaveValue('Север')
  await name.fill('Мой черновик')
  await expect(page.locator('.venue-draft-notice')).toBeVisible()
  await page.evaluate(() => { location.hash = '#/dashboard' })
  const draft = page.locator('.venue-draft-notice a[href="#/settings/card"]')
  await expect(draft).toBeVisible()
  await venueSelect(page).selectOption('2')
  await expect(venueSelect(page)).toHaveValue('2')
  await expect(draft).toHaveCount(0)
  activeTables = 0
  await venueSelect(page).selectOption('1')
  await draft.click()
  await expect(name).toHaveValue('Мой черновик')
  await expect(panel).toContainText('Нет активных столов')
  activeTables = 1
  available = false
  const count = reads
  await refresh.click()
  await expect(panel).toContainText('Заказы сейчас недоступны')
  expect(reads).toBeGreaterThan(count)
  available = undefined
  await refresh.click()
  await expect(panel).toContainText('Приём заказов пока не подтверждён')
  await expect(name).toHaveValue('Мой черновик')
  const copy = page.getByRole('button', { name: 'Скопировать ссылку Telegram', exact: true })
  await expect(copy).toBeEnabled()
  delay = true
  await refresh.click()
  await expect.poll(() => captured).toBe(true)
  await page.evaluate(() => { location.hash = '#/dashboard' })
  await expect(draft).toBeVisible()
  await venueSelect(page).selectOption('2')
  await expect(venueSelect(page)).toHaveValue('2')
  await expect(draft).toHaveCount(0)
  published = false
  available = false
  await venueSelect(page).selectOption('1')
  await draft.click()
  await expect(panel).toContainText('Статус: Скрыто')
  await expect(copy).toBeDisabled()
  release()
  await expect.poll(() => finished).toBe(true)
  await expect(panel).toContainText('Статус: Скрыто')
  await expect(panel).not.toContainText('открыт для просмотра')
  await expect(panel.getByRole('link', { name: /Столы и QR/ })).toHaveCount(0)
  await expect(copy).toBeDisabled()
  await expect(name).toHaveValue('Мой черновик')
})

test('returning to a retained draft rechecks the guest link after a delayed link save', async ({ page }) => {
  const data = scenario('OWNER', 'FREE')
  data.extraVenue = true
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined, configurable: true }))
  await fixture(page, data, 'mini')
  await expect(page.locator('.venue-home-overview')).toBeVisible()
  let published = true, writes = 0, freshReads = 0
  let release!: () => void
  const delayedSave = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/public-card', route => route.fulfill({ json: {
    venueId: 1, name: 'Север', city: 'Москва', address: 'Новая, 10'
  } }))
  await page.route('**/api/venue/1/publication*', route => route.fulfill({ json: {
    venueId: 1, name: 'Север', status: published ? 'PUBLISHED' : 'HIDDEN', guestAccess: published ? 'AVAILABLE' : 'UNAVAILABLE'
  } }))
  await page.route('**/api/venue/1/public-link', async route => {
    const write = route.request().method() === 'PUT'
    const json = { venueId: 1, name: 'Север', slug: writes || write ? 'new-address' : 'old-address', canManage: true, catalogListed: true,
      telegramUrl: 'https://t.me/venue_test_bot?startapp=venue_1',
      guestAvailable: published, guestUnavailableReason: published ? undefined : 'PUBLICATION' }
    if (write) {
      writes++
      await delayedSave
    } else if (!published) freshReads++
    await route.fulfill({ json })
  })
  await page.evaluate(() => { location.hash = '#/settings/card' })
  const name = page.getByLabel('Название заведения', { exact: true })
  await expect(name).toHaveValue('Север')
  await name.fill('Несохранённое название')
  const block = page.locator('.venue-public-link')
  const copy = block.getByRole('button', { name: 'Скопировать ссылку Telegram' })
  await expect(copy).toBeEnabled()
  await block.getByText('Дополнительные настройки ссылки').click()
  const address = block.getByLabel('Адрес ссылки')
  await address.fill('new-address')
  page.once('dialog', dialog => dialog.accept())
  await block.getByRole('button', { name: 'Сохранить настройки ссылки' }).click()
  await expect.poll(() => writes).toBe(1)
  await page.evaluate(() => { location.hash = '#/dashboard' })
  const draft = page.locator('.venue-draft-notice a[href="#/settings/card"]')
  await expect(draft).toBeVisible()
  await venueSelect(page).selectOption('2')
  await expect(venueSelect(page)).toHaveValue('2')
  await expect(draft).toHaveCount(0)
  published = false
  await venueSelect(page).selectOption('1')
  await draft.click()
  await expect(page.getByTestId('venue-publication')).toContainText('Статус: Скрыто')
  await expect(copy).toBeDisabled()
  release()
  await expect(block).toContainText('Настройки ссылки сохранены.')
  await expect(copy).toBeDisabled()
  await expect(block).toContainText('Гостевой доступ закрыт.')
  await expect(address).toHaveValue('new-address')
  await expect(name).toHaveValue('Несохранённое название')
  expect(writes).toBe(1)
  expect(freshReads).toBe(1)
})
