import { expect, test, type Page } from '@playwright/test'
import type { PipelineRow, PipelineVenue } from '../src/shared/api/platformPipeline'

const owner = { userId: 501, firstName: 'Арина', lastName: 'Соколова', role: 'OWNER' }
const createdAt = '2026-12-10T23:30:00Z'
const venue: PipelineVenue = {
  id: 81, name: 'Берег', city: 'Казань', owners: [owner], publication: 'PUBLISHED', availability: { available: true },
  missing: [], subscription: 'past_due', trialExpired: false, confirmed: 3, lastPaidAt: '2026-11-05T12:00:00Z',
  overdue: 1, reconcile: 0
}
const draft: PipelineVenue = {
  ...venue, id: 80, name: 'На крыше', city: 'Самара', publication: 'DRAFT', availability: { available: false },
  missing: ['MENU', 'HOURS'], subscription: 'trial', trialEnd: '2026-12-28T00:00:00Z', confirmed: 0, lastPaidAt: null, overdue: 0
}
const venues: PipelineVenue[] = [
  venue, draft,
  { ...draft, id: 79, city: 'Омск', name: 'Бар с необычно длинным названием на набережной', owners: [],
    publication: 'PUBLISHED', availability: null, missing: [], subscription: null, trialEnd: null, reconcile: 1 },
  { ...venue, id: 78, name: 'Лес', city: 'Тула', subscription: 'active', overdue: 0 }
]

const applications: PipelineRow[] = Array.from({ length: 24 }, (_, index) => {
  const linked = index === 1 ? draft : index === 2 ? venue : undefined
  const name = linked?.name ?? (index === 0 ? 'Северный свет' : `Квартал ${index}`)
  const city = linked?.city ?? (index === 0 ? 'Пермь' : 'Москва')
  const status = linked || index === 3 ? 'APPROVED' : index === 4 ? 'REJECTED' : index === 5 ? 'CANCELLED' : 'PENDING'
  return { id: 924 - index, application: { name, city, status, createdAt, linkedVenueId: linked?.id }, venue: linked }
})

function snapshot(params: URLSearchParams) {
  const requests = params.get('section') === 'applications'
  const term = params.get('q')?.toLowerCase() ?? ''
  const rows: PipelineRow[] = requests ? applications : venues.map(venue => ({ id: venue.id, venue }))
  const matches = rows.filter(row => [row.id, row.application?.name, row.application?.city, row.venue?.name, row.venue?.city]
    .some(value => value && String(value).toLowerCase().includes(term)))
  const groups: Record<string, PipelineRow[]> = { all: matches }
  if (requests) {
    for (const key of ['pending', 'approved', 'rejected', 'cancelled']) {
      groups[key] = matches.filter(row => row.application?.status === key.toUpperCase())
    }
    groups.linked = matches.filter(row => row.venue)
    groups.unlinked = groups.approved.filter(row => !row.venue)
  } else {
    groups.attention = matches.filter(row => row.venue?.overdue || row.venue?.reconcile)
    groups.draft = matches.filter(row => row.venue?.publication === 'DRAFT')
    groups.published = matches.filter(row => row.venue?.publication === 'PUBLISHED')
    groups.trial = matches.filter(row => row.venue?.subscription === 'trial')
    groups.paid = matches.filter(row => row.venue?.confirmed)
  }
  const filtered = groups[params.get('filter')!].filter(row => row.id < Number(params.get('beforeId') ?? Infinity))
  const counts = Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, group.length]))
  return { counts, rows: filtered.slice(0, 20), beforeId: filtered.length > 20 ? filtered[19].id : null }
}

async function start(page: Page, width = 390, dark = true, expiresAt = 4102444800) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 })
  await page.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({ body: '' }))
  await page.addInitScript(dark => {
    const handlers = new Set<() => void>()
    const user = { id: 1001 }
    const initData = new URLSearchParams({ user: JSON.stringify(user), hash: 'test', query_id: 'fixture' }).toString()
    Object.assign(window, {
      Telegram: { WebApp: {
        initData, initDataUnsafe: { user }, colorScheme: dark ? 'dark' : 'light', ready() {}, expand() {},
        BackButton: { show() {}, hide() {}, onClick: (fn: () => void) => handlers.add(fn), offClick: (fn: () => void) => handlers.delete(fn) }
      } },
      pipelineBack: () => handlers.forEach(fn => fn())
    })
  }, dark)
  const requests: URL[] = []
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'pipeline-test', user: { telegramUserId: 1001 }, expiresAtEpochSeconds: expiresAt
    } })
    if (route.request().method() !== 'GET') errors.push('Unexpected mutation')
    if (path === '/api/platform/me') return route.fulfill({ json: { ok: true, ownerUserId: 1001 } })
    if (path === '/api/platform/venues') return route.fulfill({ json: { venues: [] } })
    if (path === '/api/platform/pipeline') {
      requests.push(url)
      expect(route.request().headers().authorization).toMatch(/^Bearer /)
      return route.fulfill({ json: snapshot(url.searchParams) })
    }
    const request = applications.find(row => path === `/api/platform/onboarding/requests/${row.id}`)
    if (request) return route.fulfill({ json: { request: {
      ...request.application, id: request.id, venueName: request.application?.name,
      applicant: { userId: 800, firstName: 'Иван' }, contact: 'Тест', trialConfigured: false
    } } })
    if (path === '/api/platform/owners/501') return route.fulfill({ json: {
      owner: { ...owner, venueCount: 3, venueStatusCounts: { PUBLISHED: 2, DRAFT: 1 } },
      venues: venues.filter(v => v.owners.length).map(v => ({ ...v, status: v.publication, createdAt }))
    } })
    const target = venues.find(v => path.split('/')[4] === String(v.id))
    if (target && path.endsWith('/billing')) return route.fulfill({ json: {
      venueId: target.id, subscriptionStatus: target.subscription ?? 'unknown', invoices: [], paymentAvailable: false, checkoutEnsureAvailable: false
    } })
    if (target && path.endsWith('/subscription')) return route.fulfill({ json: {
      settings: { basePriceMinor: 10000, currency: 'RUB' }, schedule: [], effectivePriceToday: { priceMinor: 10000, currency: 'RUB' }
    } })
    if (target) return route.fulfill({ json: { venue: { ...target, status: target.publication, createdAt }, owners: target.owners } })
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto('?mode=platform#/venues')
  await page.getByRole('button', { name: 'Подключения', exact: true }).click()
  await expect(page.locator('.gtm-item')).toHaveCount(20)
  return { errors, requests }
}

const metric = (page: Page, name: string) => page.locator(`[data-filter="${name}"]`)
const back = (page: Page) => page.evaluate(() => (window as any).pipelineBack())
async function shot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (process.env.OPS_SCREENSHOTS) {
    const path = `${process.env.OPS_SCREENSHOTS}/${name}-${test.info().project.name}.png`
    if (name === 'unknown') await page.locator('.gtm-results').screenshot({ path, scale: 'css' })
    else await page.screenshot({ path, scale: 'css', fullPage: name === 'linked' })
  }
}

test('platform pipeline totals, exact application and paged Telegram return', async ({ page }) => {
  const { errors, requests } = await start(page)
  await expect(metric(page, 'all').locator('strong')).toHaveText('24')
  await expect(page.locator('.gtm-note')).toContainText('также учитываются в итогах по решениям')
  await shot(page, 'requests')
  await page.getByRole('button', { name: 'Далее' }).click()
  const target = page.getByRole('button', { name: 'Квартал 22', exact: true })
  await expect(target).toBeVisible()
  expect(requests.at(-1)?.searchParams.get('beforeId')).toBe('905')
  await target.click()
  await expect(page).toHaveURL(/#\/application\/902$/)
  await expect(page.getByRole('button', { name: 'Одобрить' })).toBeVisible()
  await back(page)
  await expect(target).toBeFocused()
  await expect(page.getByText('Стр. 2')).toBeVisible()
  await page.getByRole('button', { name: 'Назад', exact: true }).click()
  await page.getByRole('button', { name: 'Одобрены без заведения · 1' }).click()
  await expect(page.locator('.gtm-item')).toHaveCount(1)
  await expect(page.locator('.gtm-item')).toContainText('Заведение ещё не связано')
  await metric(page, 'pending').click()
  const deep = page.getByRole('button', { name: 'Квартал 17', exact: true })
  await deep.scrollIntoViewIfNeeded()
  const scroll = await page.evaluate(() => window.scrollY)
  expect(scroll).toBeGreaterThan(500)
  await deep.click()
  await page.getByRole('button', { name: /К подключениям/ }).click()
  await expect(deep).toBeFocused()
  await expect(metric(page, 'pending')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scroll, -1)
  expect(errors).toEqual([])
})

test('platform pipeline linked venue, owner, publication and billing preserve the search', async ({ page }) => {
  const { errors } = await start(page, 360, false)
  await metric(page, 'linked').click()
  const search = page.getByRole('searchbox')
  await search.fill('Самара')
  await page.getByRole('button', { name: 'Найти' }).click()
  await expect(page.locator('.gtm-item')).toHaveCount(1)
  await expect(page.locator('.gtm-item')).toContainText('Заполнить · меню, часы работы')
  await expect(page.locator('.gtm-note')).toContainText('Все счётчики — по результатам поиска «Самара»')
  await expect(page.getByText('Требует внимания', { exact: true })).toHaveCount(0)
  await shot(page, 'linked')
  await page.getByRole('button', { name: 'На крыше', exact: true }).click()
  await expect(page).toHaveURL(/#\/application\/923$/)
  await page.getByRole('button', { name: 'Открыть кабинет кальянной' }).click()
  await expect(page).toHaveURL(/#\/venue\/80$/)
  await page.getByRole('button', { name: /К заявке$/ }).click()
  await expect(page).toHaveURL(/#\/application\/923$/)
  await back(page)
  await expect(page.getByRole('button', { name: 'На крыше', exact: true })).toBeFocused()
  for (const [name, route] of [
    ['Владелец · Арина Соколова', 'owner/501'], ['Публикация', 'venue/80/publication'], ['Счета', 'venue/80/billing']
  ]) {
    const action = page.getByRole('button', { name, exact: true })
    await action.click()
    await expect(page).toHaveURL(new RegExp(`#/${route}$`))
    await expect(page.getByRole('button', { name: /К подключениям/ })).toBeVisible()
    if (name === 'Счета') await page.goBack()
    else if (name === 'Публикация') await back(page)
    else await page.getByRole('button', { name: /К подключениям/ }).click()
    await expect(action).toBeFocused()
    await expect(search).toHaveValue('Самара')
    await expect(metric(page, 'linked')).toHaveAttribute('aria-pressed', 'true')
  }
  expect(errors).toEqual([])
})

test('platform pipeline keeps publication, access and subscription separate and identifies evidence gaps', async ({ page }) => {
  const { errors } = await start(page)
  await page.getByRole('button', { name: 'Заведения', exact: true }).click()
  await metric(page, 'attention').click()
  const cards = page.locator('.gtm-item')
  await expect(cards).toHaveCount(2)
  await expect(cards.first()).toContainText('Опубликовано')
  await expect(cards.first()).toContainText('Открыт')
  await expect(cards.first()).toContainText('Просрочена')
  await expect(cards.first().locator('dt', { hasText: 'Счетов с оплатой' }).locator('+ dd')).toHaveText('3')
  await expect(page.getByText('Требует внимания', { exact: true })).toHaveCount(2)
  await shot(page, 'attention')
  await page.setViewportSize({ width: 360, height: 800 })
  await cards.last().scrollIntoViewIfNeeded()
  await expect(cards.last()).toContainText('Не подтверждён')
  await expect(cards.last()).toContainText('Требуют сверки')
  await shot(page, 'unknown')
  await page.getByRole('button', { name: 'Назначить владельца' }).click()
  await expect(page).toHaveURL(/#\/venue\/79\/access$/)
  await expect(page.getByRole('heading', { name: 'Назначить владельца' })).toBeVisible()
  await back(page)
  await expect(cards).toHaveCount(2)
  await metric(page, 'paid').click()
  await expect(cards.filter({ hasText: 'Лес' })).toContainText('Активна')
  await page.getByRole('searchbox').fill('Без совпадения')
  await page.getByRole('button', { name: 'Найти' }).click()
  await expect(page.getByText('Записей не найдено.')).toBeVisible()
  expect(errors).toEqual([])
})

test('platform pipeline at 320px keeps precise venue links and removes data on account change', async ({ page }) => {
  const { errors } = await start(page, 320, false)
  await page.getByRole('button', { name: 'Заведения', exact: true }).click()
  await expect(page.locator('.gtm-item')).toHaveCount(4)
  const labels = await page.locator('.gtm-metrics span').evaluateAll(nodes =>
    nodes.filter(node => node.clientHeight > parseFloat(getComputedStyle(node).lineHeight) + 1 ||
      node.scrollWidth > node.clientWidth).map(node => node.textContent))
  expect(labels).toEqual([])
  await shot(page, 'narrow')
  const target = page.getByRole('button', { name: 'Заведение №80 · На крыше', exact: true })
  await target.click()
  await expect(page).toHaveURL(/#\/venue\/80$/)
  await expect(page.locator('[data-platform-venue-detail-heading]')).toHaveText('На крыше')
  await back(page)
  await expect(target).toBeFocused()
  await page.evaluate(() => { (window as any).Telegram.WebApp.initDataUnsafe.user.id = 1002 })
  await expect(page.getByText(/Аккаунт или права изменились/)).toBeVisible()
  await expect(page.locator('.gtm-item')).toHaveCount(0)
  expect(errors).toEqual([])
})

for (const denied of [false, true]) {
  test(`platform pipeline revalidates the same owner at token expiry (${denied ? 'revoked' : 'renewed'})`, async ({ page }) => {
    const now = 1935360000
    await page.clock.setFixedTime(new Date(now * 1000))
    const { requests, errors } = await start(page, 360, false, now + 60)
    await metric(page, 'approved').click()
    await expect(page.locator('.gtm-item')).toHaveCount(3)
    const count = requests.length
    let renewals = 0
    await page.route('**/api/auth/telegram', route => {
      renewals++
      return route.fulfill({ json: {
        token: 'renewed', user: { telegramUserId: 1001 }, expiresAtEpochSeconds: now + 3600
      } })
    })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const checking = page.waitForRequest('**/api/platform/me')
    await page.route('**/api/platform/me', async route => {
      await held
      await route.fulfill(denied
        ? { status: 403, json: { error: { code: 'FORBIDDEN' } } }
        : { json: { ok: true, ownerUserId: 1001 } })
    })
    await page.clock.setFixedTime(new Date((now + 42) * 1000))
    expect((await checking).headers().authorization).toBe('Bearer renewed')
    await expect(page.locator('.gtm-item')).toHaveCount(0)
    expect(requests).toHaveLength(count)
    release()
    if (denied) {
      await expect(page.getByText('Нет доступа.', { exact: true })).toBeVisible()
      await expect(page.locator('.gtm-item')).toHaveCount(0)
      expect(requests).toHaveLength(count)
    } else {
      await expect(metric(page, 'approved')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.gtm-item')).toHaveCount(3)
      expect(requests).toHaveLength(count + 1)
      await shot(page, 'renewed')
      await back(page)
      await expect(page.getByRole('button', { name: 'Подключения', exact: true })).toBeVisible()
    }
    expect(renewals).toBe(1)
    expect(errors).toEqual([])
  })
}

test('platform access recheck cannot clear another account on a late 401', async ({ page }) => {
  const now = 1935360000
  await page.clock.setFixedTime(new Date(now * 1000))
  const { requests, errors } = await start(page, 360, false, now + 60)
  const count = requests.length
  await page.route('**/api/auth/telegram', route => route.fulfill({ json: {
    token: 'renewed', user: { telegramUserId: 1001 }, expiresAtEpochSeconds: now + 3600
  } }))
  await page.route('**/api/platform/me', async route => {
    expect(route.request().headers().authorization).toBe('Bearer renewed')
    await page.evaluate(() => {
      const app = (window as any).Telegram.WebApp
      app.initDataUnsafe.user.id = 1002
      app.initData = new URLSearchParams({ user: JSON.stringify({ id: 1002 }), hash: 'test' }).toString()
      sessionStorage.setItem('hookah_authenticated_session_actor', '1002')
      sessionStorage.setItem('hookah_session_token:' + location.host + ':user:1002',
        JSON.stringify({ userId: 1002, token: 'next-account', expiresAtEpochSeconds: 4102444800 }))
    })
    await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED' } } })
  })
  await page.clock.setFixedTime(new Date((now + 42) * 1000))
  await expect(page.getByText('Нет доступа.', { exact: true })).toBeVisible()
  await expect(page.locator('.gtm-item')).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('hookah_authenticated_session_actor'))).toBe('1002')
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem(
    'hookah_session_token:' + location.host + ':user:1002') ?? '{}').token)).toBe('next-account')
  expect(requests).toHaveLength(count)
  expect(errors).toEqual([])
})

test('platform pipeline rechecks an expired session on entry and again on the next expiry', async ({ page }) => {
  const now = 1935360000
  await page.clock.setFixedTime(new Date(now * 1000))
  const { requests, errors } = await start(page, 360, false, now + 60)
  await back(page)
  const enter = page.getByRole('button', { name: 'Подключения', exact: true })
  await expect(enter).toBeVisible()
  const count = requests.length
  const checked: string[] = []
  let renewals = 0
  await page.route('**/api/auth/telegram', route => route.fulfill({ json: {
    token: `renewed-${++renewals}`, user: { telegramUserId: 1001 }, expiresAtEpochSeconds: now + 60 * (renewals + 1)
  } }))
  await page.route('**/api/platform/me', route => {
    checked.push(route.request().headers().authorization)
    return route.fulfill({ json: { ok: true, ownerUserId: 1001 } })
  })
  await page.clock.setFixedTime(new Date((now + 42) * 1000))
  await enter.click()
  await expect(page.locator('.gtm-item')).toHaveCount(20)
  expect(checked).toEqual(['Bearer renewed-1'])
  await page.clock.setFixedTime(new Date((now + 102) * 1000))
  await expect.poll(() => requests.length).toBe(count + 2)
  await expect(page.locator('.gtm-item')).toHaveCount(20)
  expect(checked).toEqual(['Bearer renewed-1', 'Bearer renewed-2'])
  expect(renewals).toBe(2)
  expect(errors).toEqual([])
})

test('platform pipeline rejects incomplete results, stale responses and revoked access', async ({ page }) => {
  await start(page)
  const refresh = page.getByRole('button', { name: 'Обновить', exact: true })
  await page.route('**/api/platform/pipeline?**', route => route.fulfill({ json: { rows: [], counts: {} } }), { times: 1 })
  await refresh.click()
  await expect(page.getByText(/Не удалось проверить/)).toBeVisible()
  await expect(metric(page, 'pending').locator('strong')).toHaveText('—')
  await expect(page.locator('.gtm-item')).toHaveCount(0)
  const slow = page.waitForRequest(/pipeline.*filter=approved/)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/platform/pipeline?**', async route => {
    await held
    await route.fulfill({ json: snapshot(new URL(route.request().url()).searchParams) }).catch(() => {})
  }, { times: 1 })
  await metric(page, 'approved').click()
  await slow
  await metric(page, 'linked').click()
  await expect(page.locator('.gtm-item')).toHaveCount(2)
  release()
  await page.route('**/api/platform/pipeline?**', route => route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } }))
  await refresh.click()
  await expect(page.getByText(/Аккаунт или права изменились/)).toBeVisible()
  await expect(page.locator('.gtm-item')).toHaveCount(0)
})
