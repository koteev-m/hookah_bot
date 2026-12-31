import { test, expect, type Page } from '@playwright/test'

const venue = {
  id: 1, slug: 'garden', name: 'Тихий сад', city: 'Москва', displayAddress: 'Москва, Садовая 12',
  publicUrl: '/v/garden', todaySchedule: { isConfigured: true, isOpenNow: true, statusLabel: 'Открыто', timeLabel: '12:00–02:00' }
}
const action = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('public route keeps search and scroll, reveals no device and requests only nearby photos', async ({ page }) => {
  const unexpected: string[] = []
  let photos = 0
  await page.setViewportSize({ width: 320, height: 640 })
  await page.route('**/api/**', route => {
    const { pathname, searchParams } = new URL(route.request().url())
    const headers = route.request().headers()
    if (headers.authorization || headers['x-ht-device'] || route.request().method() !== 'GET') unexpected.push(pathname)
    if (pathname.endsWith('/public/venues')) return route.fulfill({ json: {
      venues: searchParams.get('city') === 'Казань' ? [] : Array.from({ length: 160 }, (_, i) => ({
        ...venue, id: i + 1, name: venue.name + ' ' + i, branding: { coverId: 'cover', logoId: 'logo' }
      }))
    } })
    if (pathname.includes('/branding/')) { photos++; return route.fulfill({ status: 404 }) }
    if (pathname.endsWith('/garden')) return route.fulfill({ json: { venue } })
    if (pathname.endsWith('/garden/menu')) return route.fulfill({ json: { venueId: 1, categories: [
      { name: 'Чай', items: [{ id: 1, name: 'Улун', currency: 'RUB', priceMinor: 20000, isAvailable: false }] }
    ] } })
    unexpected.push(pathname)
    return route.fulfill({ status: 404 })
  })
  await page.goto('web.html#/guest')
  await expect(page.locator('.visit-card')).toHaveCount(160)
  await expect.poll(() => photos).toBeGreaterThan(0)
  expect(photos).toBeLessThan(60)
  await page.getByLabel('Город').fill('Казань')
  await expect(page.getByText(/Ничего не нашли/)).toBeVisible()
  await page.getByLabel('Город').fill('Москва')
  await expect(page.locator('.visit-card')).toHaveCount(160)
  for (const name of ['Найти', 'Сбросить']) {
    expect(await action(page, name).evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return range.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth
    })).toBe(true)
  }
  await page.locator('.visit-card').nth(11).scrollIntoViewIfNeeded()
  const top = await page.evaluate(() => scrollY)
  await page.locator('.visit-card').nth(11).click()
  await expect(page.getByText('Временно недоступно')).toBeVisible()
  await page.goBack()
  await expect(page.getByLabel('Город')).toHaveValue('Москва')
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(top, -1)
  expect(unexpected).toEqual([])
})

for (const table of [false, true]) test(`browser recovers an incomplete booking response for the same actor only, seating=${table}`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  let userId = 71
  let guestOnly = false
  const writes: Record<string, unknown>[] = []
  const unexpected: string[] = []
  let hold = false
  let release!: () => void
  const paused = new Promise<void>(resolve => { release = resolve })
  let reading!: () => void
  const pending = new Promise<void>(resolve => { reading = resolve })
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Telegram', { get() { throw Error('Unexpected Telegram access') } })
  })
  await page.route('**/api/**', async route => {
    const p = new URL(route.request().url()).pathname
    const now = Math.floor(Date.now() / 1000)
    if (p === '/api/auth/web/session') return route.fulfill({ json: {
      userId, trusted: false, guestOnly, hasVenue: false, deviceId: '057219bd-07ed-4537-85f8-58f242c72911',
      token: 'web-guest-' + userId, tokenExpiresAt: now + 600, expiresAt: now + 3600, confirmedUntil: now + 120
    } })
    if (p === '/api/auth/web/identity/profile') return route.fulfill({ json: {
      userId, guestOnly, canEnroll: false, visits: [], orders: [], bookings: []
    } })
    if (p === '/api/auth/web/identity/options') return route.fulfill({ json: { methods: [] } })
    if (p === '/api/auth/web/devices') return route.fulfill({ json: { passkeyIds: [], devices: [] } })
    if (p.endsWith('/public/venues/garden')) return route.fulfill({ json: { venue } })
    if (guestOnly || route.request().headers().authorization !== 'Bearer web-guest-' + userId) unexpected.push(p)
    if (p === '/api/guest/booking') return route.fulfill({ json: { items: [], suggestedBookingDate: '2030-01-02' } })
    if (p.endsWith('/table-availability') && hold) {
      hold = false
      reading()
      await paused
    }
    if (p.endsWith('/table-availability')) return route.fulfill({ json: {
      venueId: 1, enabled: table, timezone: 'Europe/Moscow',
      tables: [{ id: 1, number: 2, capacity: 4, state: 'AVAILABLE' }],
      halls: [{ id: 1, name: 'Зал', planId: '057219bd-07ed-4537-85f8-58f242c72911' }]
    } })
    if (p.includes('/hall/1/plans/')) return route.fulfill({ status: 503 })
    if (p.endsWith(table ? '/table-bookings' : '/booking/create')) {
      writes.push(route.request().postDataJSON())
      if (writes.length === 1) return route.fulfill({ json: {} })
      return route.fulfill({ json: table ? { id: 12, revision: 0 } : {
        venueId: 1, bookingId: 12, scheduledAt: '2030-01-02T16:00:00Z', partySize: 3, status: 'PENDING'
      } })
    }
    unexpected.push(p)
    return route.fulfill({ status: 404 })
  })
  await page.goto('web.html#/reserve/garden')
  const note = page.getByPlaceholder('Например: хотим у окна')
  await page.locator('input[type=date]').first().fill('2030-01-02')
  await page.locator('input[type=time]').first().fill('19:00')
  await page.locator('input[type=number]').first().fill('3')
  await note.fill('У окна')
  if (table) {
    await expect(page.getByText(/Схема зала не загрузилась/)).toBeVisible()
    await expect(page.getByRole('button', { name: /^Стол №2/ })).toBeEnabled()
    await action(page, 'Стол подберёт заведение').click()
  }
  await expect(page.getByText(/Заявка ожидает подтверждения/)).toHaveCount(0)
  if (table) {
    hold = true
    await action(page, 'Отправить заявку').click()
    await pending
    await page.getByLabel('Количество гостей').fill('4')
    await note.focus()
    release()
    await expect(page.getByText(/Условия изменились/)).toBeVisible()
    expect(writes).toHaveLength(0)
    await page.getByLabel('Количество гостей').fill('3')
    await note.focus()
    await action(page, 'Стол подберёт заведение').click()
  }
  await action(page, 'Отправить заявку').click()
  await expect(action(page, 'Повторить отправку')).toBeVisible()
  expect(writes).toHaveLength(1)
  userId = 72
  await page.reload()
  await expect(note).toHaveValue('')
  // Wait for the second profile's initial availability read before switching profiles again.
  if (table) await expect(page.getByText(/Схема зала не загрузилась/)).toBeVisible()
  else await expect(page.getByText('Заявка без гарантии конкретного стола. Заведение подтвердит условия.')).toBeVisible()
  await expect(action(page, 'Повторить отправку')).toHaveCount(0)
  guestOnly = true
  await page.reload()
  await expect(page.getByText(/Для бронирования нужен полный вход/)).toBeVisible()
  guestOnly = false
  userId = 71
  await page.reload()
  for (const label of ['Повторить отправку', 'Мои брони', 'Создать другую заявку']) {
    await expect(action(page, label)).toBeInViewport()
  }
  const receipt = page.locator('.visit-receipt')
  await expect(receipt).toContainText('Тихий сад')
  await expect(receipt).toContainText('02.01.2030, 19:00 · 3 гостя · Стол подберёт заведение')
  await action(page, 'Создать другую заявку').click()
  await expect(page.getByText(/могут появиться две брони/)).toBeVisible()
  await action(page, 'Вернуться к повтору').click()
  await action(page, 'Повторить отправку').click()
  await expect(page.getByRole('heading', { name: 'Заявка на бронь отправлена', exact: true })).toBeVisible()
  expect(writes).toHaveLength(2)
  expect(writes[0].requestId).toBeTruthy()
  expect(writes[1]).toEqual(writes[0])
  await expect(action(page, 'Открыть эту бронь')).toBeInViewport()
  await action(page, 'Создать ещё').click()
  await expect(note).toHaveValue('')
  if (table) await expect(action(page, 'Стол подберёт заведение')).toBeVisible()
  expect(unexpected).toEqual([])
})

test('a guest can register directly at the chosen venue without a staff invitation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.route('**/api/auth/web/session', r => r.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } }))
  await page.route('**/api/auth/web/identity/options', r => r.fulfill({ json: { methods: [] } }))
  await page.goto('web.html#/reserve/garden')
  const signup = page.getByText('Создать личный аккаунт', { exact: true })
  await expect(signup).toBeInViewport()
  await expect(page.getByText(/Telegram и приглашение не нужны/)).toBeVisible()
  await signup.click()
  await action(page, 'Создать с паролем и кодом').click()
  await expect(page.getByText(/без Telegram и приглашения/)).toBeVisible()
  await expect(page.getByLabel('Код приглашения')).toHaveCount(0)
  await expect(page).toHaveURL(/#\/reserve\/garden$/)
})

test('Web keeps an overdue booking and the same message command after lost reply, reload and trailing space', async ({ page }) => {
  const booking = {
    bookingId: 21, venueId: 1, venueName: 'Сад', status: 'CONFIRMED', scheduledAt: '2020-01-10T16:00:00Z',
    arrivalDeadlineAt: '2020-01-10T16:30:00Z', arrivalDeadlineTimeDisplay: '19:30', partySize: 2
  }
  const thread = {
    threadId: 92, bookingId: 21, venueId: 1, venueName: 'Сад', threadType: 'BOOKING_THREAD',
    status: 'OPEN', title: 'Бронь №21', unreadCount: 0, updatedAt: '2020-01-10T16:00:00Z'
  }
  let details = 0
  let reads = 0
  const sent: string[] = []
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    const now = Math.floor(Date.now() / 1000)
    if (url.pathname === '/api/auth/web/session') return route.fulfill({ json: {
      userId: 71, trusted: false, guestOnly: false, deviceId: '057219bd-07ed-4537-85f8-58f242c72911',
      token: 'web-guest-71', tokenExpiresAt: now + 600, expiresAt: now + 3600, confirmedUntil: now + 120
    } })
    if (url.pathname.endsWith('/bookings')) {
      expect(url.searchParams.get('bookingId')).toBe('21')
      return route.fulfill({ json: { items: [booking] } })
    }
    if (url.pathname.endsWith('/booking-threads')) {
      reads++
      return route.fulfill({ json: { items: [{ bookingId: 21, status: 'WITH_THREAD', thread }] } })
    }
    const message = { threadId: 92, text: 'До встречи', messageId: 83, authorRole: 'GUEST', createdAt: thread.updatedAt }
    if (url.pathname.endsWith('/threads/92')) {
      details++
      return route.fulfill({ json: { thread, messages: sent.length ? [message] : [] } })
    }
    if (url.pathname.endsWith('/threads/92/messages')) {
      sent.push(route.request().postDataJSON().clientMessageId)
      return sent.length === 1 ? route.abort() : route.fulfill({ json: { thread, message } })
    }
    return route.fulfill({ status: 404 })
  })
  await page.goto('web.html#/bookings?bookingId=21')
  await expect(page.getByText(/Срок удержания прошёл/)).toBeVisible()
  await action(page, 'Открыть переписку').click()
  const draft = page.getByLabel('Сообщение', { exact: true })
  await draft.fill('До встречи')
  const initial = reads
  await expect.poll(() => reads).toBeGreaterThan(initial)
  expect(details).toBe(1)
  await action(page, 'Отправить').click()
  await expect(page.locator('.visit-feed')).toContainText('До встречи')
  await page.reload()
  await expect(draft).toHaveValue('До встречи')
  await draft.fill('До встречи ')
  await action(page, 'Отправить').click()
  await expect(draft).toHaveValue('')
  expect(sent[0]).toBeTruthy()
  expect(sent).toEqual([sent[0], sent[0]])
  await expect(page.locator('.visit-feed article')).toHaveCount(1)
})
