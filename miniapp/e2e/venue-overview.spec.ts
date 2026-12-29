import { expectUnifiedContrast } from './fixtures/unified-contrast'
import { expect, test, type Page } from '@playwright/test'
import { changePercent, compareDays, fullWeek, monday, money, summary, weekDate } from '../src/screens/venueOverviewFinance'
import { shiftCalendarDate } from '../src/shared/ui/venueStatsFormat'
import { statsResponse } from './fixtures/venue-stats'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

const start = '2026-03-23'
const prior = '2026-03-16'
const today = '2026-03-31'
const first = [38000, 44000, 42000, 54000, 68000, 52000, 62000]
const second = [36000, 42000, 43000, 51000, 70000, 96000, 62000]
const sales = [...second, ...first]
const dates = sales.map((_, i) => shiftCalendarDate(prior, i))
const range = (date: string, days = 1) => new URL(`https://example.invalid/api/venue/1/stats/v1?section=finance&from=${date}&to=${shiftCalendarDate(date, days)}`)

function snapshot(url: URL, days = dates, values = sales) {
  const data = statsResponse(url, { timezone: 'Europe/Berlin', asOf: '2026-03-30T22:01:00Z' })
  const selected = days.map((date, index) => ({ date, paid: values[index] }))
    .filter(row => row.date >= url.searchParams.get('from')! && row.date < url.searchParams.get('to')!)
  const count = selected.length
  const paid = selected.reduce((sum, row) => sum + row.paid * 100, 0)
  const unpaid = days.length === 1 ? 0 : count * 100
  const amounts: Record<string, number> = { operatorConfirmed: paid, accrued: paid + unpaid,
    sales: days.length === 1 ? count : 2 * count, unpaid, cash: 0, card: paid, transfer: 0, discounts: 0, gifts: 0 }
  const reports = data.metrics['finance.closedReports']
  reports.value = reports.observedValue = String(count)
  reports.samples = count
  const row = data.closedShiftFinances[0]
  for (const [key, amount] of Object.entries(amounts)) {
    const metric = row.metrics[key]
    metric.samples = count
    metric.value = metric.observedValue = String(amount)
  }
  data.closedShiftFinances = count ? [row] : []
  return data
}

test('overview logic validates Mondays, DST, zero denominators and exact currency units', () => {
  expect(monday('2027-01-03')).toBe('2026-12-28')
  expect(weekDate('2027-01-03')).toBe(false)
  expect(weekDate('2026-02-30')).toBe(false)
  expect(weekDate(start)).toBe(true)
  expect(changePercent(360000n, 400000n)).toBe('−10 %')
  expect(changePercent(184n, 203n)).toBe('−9,4 %')
  expect(changePercent(1n, 0n)).toBeNull()
  expect(changePercent(0n, 0n)).toBeNull()
  expect(money(900719925474099312n, 'RUB').replace(/\s/g, '')).toBe('9007199254740993,12₽')
  expect(money(12345n, 'KWD')).toMatch(/12,345\sKWD/)
})

test('overview logic reconciles multiple shifts on a local date and computes only the recorded contribution', async () => {
  const read = (url: URL) => snapshot(url, [...dates, start], [...sales, 10])
  const current = fullWeek(read(range(start, 7)))!
  const previous = fullWeek(read(range(prior, 7)))!
  const comparison = await compareDays(current, previous, async date => read(range(date)))
  expect(current.totals.reports).toBe(8)
  expect(comparison?.days[0].paid).toBe(3801000n)
  expect(comparison?.largest).toBe(5)
  expect(comparison?.days[5]).toEqual({ date: '2026-03-28', paid: 5200000n, prior: 9600000n, delta: -4400000n })
  expect(comparison?.days.map(d => d.date)).toEqual(dates.slice(7))
})

test('overview logic rejects missing, truncated, incomplete, inconsistent and mixed currency data', async () => {
  const weekly = () => snapshot(range(start, 7))
  const previous = fullWeek(snapshot(range(prior, 7)))!
  const current = fullWeek(weekly())!
  for (const reason of ['gap', 'amount', 'currency', 'timezone', 'count', 'partial', 'unknown', 'basis']) {
    const comparison = await compareDays(current, previous, async date => {
      const data = snapshot(range(date))
      if (date !== start) return data
      const row = data.closedShiftFinances[0]
      if (reason === 'gap') return snapshot(range(date), [], [])
      if (reason === 'currency') row.currency = 'EUR'
      if (reason === 'amount') row.metrics.sales.value = '5'
      if (reason === 'timezone') data.period.timezone = 'Europe/Paris'
      if (reason === 'count') row.metrics.operatorConfirmed.samples = 2
      if (reason === 'partial') data.metrics['finance.closedReports'].availability = 'PARTIAL'
      if (reason === 'unknown') data.limitations.push('NOT_SUPPORTED')
      if (reason === 'basis') row.metrics.operatorConfirmed.basis = 'CURRENT_OPEN_SHIFT_PROVISIONAL'
      return data
    })
    expect(comparison, reason).toBeNull()
  }
  const clipped = weekly()
  clipped.asOf = '2026-03-29T15:00:00Z'
  expect(fullWeek(clipped)).toBeNull()
  const missing = weekly()
  missing.metrics['finance.closedReports'].value = '8'
  expect(summary(missing)).toBeNull()
  const multiple = statsResponse(range(start, 7))
  expect(summary(multiple)?.map(row => row.currency)).toEqual(['RUB', 'USD'])
  expect(fullWeek(multiple)).toBeNull()
})

type Scenario = 'full' | 'single' | 'yesterday' | 'partial' | 'empty' | 'gap' | 'zero' | 'fails'
async function openOverview(page: Page, scenario: Scenario, query = '', dark = false) {
  const requests: URL[] = []
  const mutations: string[] = []
  await page.addInitScript(({ userId, dark }) => {
    Object.assign(window, { Telegram: { WebApp: {
      initData: 'synthetic', initDataUnsafe: { user: { id: userId } }, colorScheme: dark ? 'dark' : 'light',
      ready() {}, expand() {}, onEvent() {}, offEvent() {}, BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} }
    } } })
  }, { userId: dashboard.userId, dark })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/auth/telegram') return route.fulfill({ json: { token: 'synthetic', user: { telegramUserId: dashboard.userId }, expiresAtEpochSeconds: 4102444800 } })
    if (path === '/api/platform/me') return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    if (path === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (route.request().method() !== 'GET') mutations.push(path)
    if (path === '/api/venue/me') return route.fulfill({ json: { userId: dashboard.userId, venues: [{
      venueId: 1, venueName: 'Заведение', role: 'OWNER', venueStatus: 'PUBLISHED', permissions: dashboard.permissions
    }] } })
    if (path === '/api/venue/1/dashboard') return route.fulfill({ json: { ...dashboard, attention: [] } })
    if (path !== '/api/venue/1/stats/v1') return route.fulfill({ json: { items: [], unreadCount: 0 } })
    requests.push(url)
    const from = url.searchParams.get('from')!
    const daily = url.searchParams.get('to') === shiftCalendarDate(from, 1)
    if (scenario === 'fails' && daily && from === start) return route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } })
    const data = scenario === 'single' ? snapshot(url, [today], [700])
      : scenario === 'yesterday' ? snapshot(url, ['2026-03-30'], [700])
      : scenario === 'empty' || (scenario === 'gap' && daily && from === start) ? snapshot(url, [], [])
      : scenario === 'partial' ? statsResponse(url, { variant: 'partial', asOf: '2026-03-30T22:01:00Z' })
      : scenario === 'zero' ? snapshot(url, dates, [...second.map(() => 0), ...first])
      : snapshot(url)
    return route.fulfill({ json: data })
  })
  await page.goto(`?mode=home&entry=venue&venueId=1#/overview${query}`)
  const screen = page.locator('.venue-overview')
  await expect(screen).toBeVisible()
  expect(requests.every(url => url.searchParams.get('section') === 'finance')).toBe(true)
  expect(mutations).toEqual([])
  return { screen, requests }
}

test('owner overview uses closed totals, compares on demand and reuses a checked pair of weeks across day links', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { screen, requests } = await openOverview(page, 'full', `?period=${start}`)
  expect(requests).toHaveLength(2)
  await expect(screen.locator('.ov-change')).toHaveCount(0)
  await expect(screen.locator('[data-kpi=operatorConfirmed] strong')).toHaveText('360 000 ₽')
  await expect(screen.locator('[data-kpi=accrued] strong')).toHaveText('360 007 ₽')
  await expect(screen.locator('[data-kpi=sales] strong')).toHaveText('14')
  await screen.getByRole('button', { name: 'Сравнить по дням' }).click()
  await expect(screen.locator('.ov-day')).toHaveCount(7)
  await expect(screen.locator('.ov-insight')).toContainText('В субботу −44 000 ₽, за остальные дни вместе +4 000 ₽')
  await expect(screen.locator('[data-kpi=operatorConfirmed]')).toContainText('−10 %')
  const daily = () => requests.filter(url => url.searchParams.get('to') === shiftCalendarDate(url.searchParams.get('from')!, 1))
  expect(daily()).toHaveLength(14)
  await screen.locator('.ov-insight').click()
  await expect(page).toHaveURL(/day=2026-03-28/)
  await expect(screen.locator('.ov-detail')).toContainText('−44 000 ₽')
  await expect(screen.locator('.ov-detail')).toContainText('Другие шесть дней+4 000 ₽')
  await screen.locator('.ov-day').first().click()
  await expect(page).toHaveURL(/day=2026-03-23/)
  await expect(screen.locator('.ov-detail > strong')).toHaveText('+2 000 ₽')
  await screen.getByRole('button', { name: /Назад · Обзор/ }).click()
  await expect(screen.locator('.ov-insight')).toBeVisible()
  await expect(page).toHaveURL(/period=2026-03-23&compare=days$/)
  expect(daily()).toHaveLength(14)
  expect(await screen.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
})

for (const scenario of ['single', 'yesterday'] as const) {
  test(`owner overview shows one real closing without a trend · ${scenario}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    const { screen } = await openOverview(page, scenario)
    await expect(screen.getByLabel('Период обзора')).toHaveValue(scenario === 'single' ? 'today' : 'week')
    await expect(screen.locator('[data-kpi=operatorConfirmed] strong')).toHaveText('700 ₽')
    await expect(screen.locator('.ov-change,.ov-chart,.ov-insight')).toHaveCount(0)
    await screen.locator('[data-kpi=accrued]').click()
    await expect(screen.getByText('Остаток при закрытии', { exact: true })).toBeVisible()
    await expect(screen.locator('.ov-breakdown[open]')).toContainText('Остаток при закрытии0 ₽')
    await expect(screen.locator('[data-kpi=accrued] strong')).toHaveText('700 ₽')
    await expect(screen.locator('[data-kpi=sales] strong')).toHaveText('1')
    await screen.getByLabel('Период обзора').selectOption('current')
    await expect(page).toHaveURL(/period=current/)
    await expect(screen.locator('.ov-heading')).toContainText('предварительные данные')
    await expect(screen.locator('.ov-change,.ov-chart')).toHaveCount(0)
    await expect(screen.locator('[data-kpi=operatorConfirmed] strong')).not.toHaveText('700 ₽')
  })
}

test('owner overview restores a day from its URL and handles a zero baseline in the dark theme', async ({ page }) => {
  const { screen } = await openOverview(page, 'zero', `?period=${start}&compare=days&day=2026-03-26`, true)
  await expect(screen.locator('.ov-heading h2')).toContainText('Оплаты · 26')
  await expect(screen.locator('.ov-detail > strong')).toHaveText('+54 000 ₽')
  await screen.locator('.ov-back').click()
  await expect(screen.locator('[data-kpi=operatorConfirmed]')).toContainText('0 ₽ ранее')
  await expect(screen.locator('[data-kpi=operatorConfirmed]')).not.toContainText('%')
  await expect(screen.locator('.ov-day')).toHaveCount(7)
})

for (const scenario of ['partial', 'empty', 'gap', 'fails'] as const) {
  test(`owner overview suppresses unproven comparisons · ${scenario}`, async ({ page }) => {
    const { screen, requests } = await openOverview(page, scenario, `?period=${start}&compare=days&day=${start}`)
    await expect(screen.locator('.ov-change,.ov-chart,.ov-detail,.ov-insight')).toHaveCount(0)
    if (scenario === 'partial' || scenario === 'empty') {
      await expect(screen.locator('.ov-card')).toHaveCount(0)
      await expect(screen).toContainText(scenario === 'partial' ? 'Данные неполные' : 'Нет закрытых смен за период')
    } else {
      await expect(screen.locator('[data-kpi=operatorConfirmed] strong')).toHaveText('360 000 ₽')
      await expect(screen).toContainText('Не удалось')
    }
    expect(requests.length).toBeLessThanOrEqual(4)
  })
}

test('owner returns from daily work to the selected week, day and position', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 660 })
  const { screen } = await openOverview(page, 'full', `?period=${start}&compare=days`)
  await screen.locator('.ov-day').nth(4).click()
  await expect(screen.locator('.ov-detail')).toBeVisible()
  await expect(page).toHaveURL(/day=2026-03-27/)
  const offset = await page.evaluate(() => { window.scrollTo(0, 217); return window.scrollY })
  expect(offset).toBeGreaterThan(100)
  const rail = page.locator('.venue-owner-nav')
  // Use the visible coordinates. Chromium scrollIntoView on a sticky nav can itself move the page
  // before the pointer even touches the control, making the saved position a different one.
  const today = rail.locator('[data-nav-route=dashboard]')
  await expect(today).toBeInViewport({ ratio: 1 })
  const box = (await today.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(page.locator('.work-today-top')).toBeVisible()
  await rail.locator('[data-nav-route=overview]').click()
  await expect(page).toHaveURL(/period=2026-03-23&compare=days&day=2026-03-27/)
  await expect(screen.locator('.ov-detail')).toBeVisible()
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(Math.round(offset))
})

for (const dark of [false, true]) {
  test(`owner overview keeps daily results readable on phone, tablet and desktop · ${dark ? 'dark' : 'light'}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const { screen } = await openOverview(page, 'full', `?period=${start}`, dark)
    await screen.getByRole('button', { name: 'Сравнить по дням' }).click()
    await screen.locator('.ov-insight').click()
    await expect(screen.locator('.ov-detail')).toContainText('−44 000 ₽')
    for (const [width, height] of [[320, 568], [390, 844], [820, 1180], [1440, 900]]) {
      await page.setViewportSize({ width, height })
      await expect(screen.locator('.ov-day')).toHaveCount(7)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await expectUnifiedContrast(page)
      const overflow = await screen.locator('button, a, strong, select').evaluateAll(nodes => nodes
        .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className))
      expect(overflow, `width ${width}`).toEqual([])
    }
  })
}
