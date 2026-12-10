import { expect, test, type Page } from '@playwright/test'
import type { OrderQueueItemDto, VenueBookingDto } from '../src/shared/api/venueDtos'

async function venue(page: Page, role: 'OWNER' | 'STAFF', permissions: string[]) {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.addInitScript(() => {
    Object.assign(window, { Telegram: { WebApp: {
      initData: 'synthetic',
      initDataUnsafe: { user: { id: 7 } },
      ready() {},
      expand() {},
      onEvent() {},
      offEvent() {}
    } } })
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:7`, JSON.stringify({
      token: 'synthetic', expiresAtEpochSeconds: 4102444800
    }))
  })
  await page.route('https://telegram.org/js/telegram-web-app.js', route =>
    route.fulfill({ contentType: 'application/javascript', body: '' }))
  await page.route('**/api/auth/telegram', route => route.fulfill({ json: {
    token: 'synthetic', user: { telegramUserId: 7 }, expiresAtEpochSeconds: 4102444800
  } }))
  await page.route('**/api/venue/me', route => route.fulfill({
    json: { userId: 7, venues: [{ venueId: 1, venueName: 'Микс', venueStatus: 'PUBLISHED', role, permissions }] }
  }))
  await page.route('**/api/venue/1/dashboard', route => route.fulfill({
    json: { venueId: 1, userId: 7, role, permissions, monitoringVersion: 3, eventCapacity: 256,
      attentionComplete: true, attentionTotalAtLeast: 0, attention: [], activeOrders: 0, callsInWork: 0, bookingsPending: 0,
      occupiedTables: 0, activeTables: 0, unavailableItems: 0, unavailableOptions: 0, venueStatus: 'PUBLISHED',
      refreshedAt: '2030-01-09T19:00:00Z' }
  }))
}

test('orders keeps active statuses and selects a new filter during a delayed refresh', async ({ page }) => {
  await venue(page, 'OWNER', ['ORDER_QUEUE_VIEW'])
  const order = (orderId: number, status: OrderQueueItemDto['status']): OrderQueueItemDto => ({
    orderId, batchId: orderId + 10, tableNumber: '3', tableLabel: '3', createdAt: '2030-01-09T19:00:00Z',
    itemsCount: 1, status
  })
  const orders = [order(17, 'new'), order(18, 'accepted'), order(19, 'delivered')]
  let releaseNew!: () => void
  const waiting = new Promise<void>(resolve => { releaseNew = resolve })
  await page.route('**/api/venue/orders/queue?*', async route => {
    const status = new URL(route.request().url()).searchParams.get('status')
    if (status === 'new') await waiting
    return route.fulfill({ json: { items: status === 'all' ? orders : orders.filter(item => item.status === status) } })
  })
  await page.goto('?mode=venue&venueId=1#/orders')
  const list = page.locator('.venue-orders')
  await expect(list.getByRole('heading', { name: 'Заказы', exact: true })).toBeInViewport()
  await expect(list.getByText('Заказ №18')).toBeInViewport()
  const filter = list.getByLabel('Статус')
  await expect(filter.locator('option')).toHaveText(['Все', 'Новые', 'Принятые', 'Готовятся', 'Доставляются', 'Доставлены'])
  const newRequest = page.waitForRequest(request => request.url().includes('status=new'))
  try {
    await filter.selectOption('new')
    await newRequest
    await expect(list.getByText('Загрузка...')).toBeVisible()
    await expect(list.getByText('Очередь пуста.')).toBeHidden()
    await filter.selectOption('accepted')
    await expect(filter).toHaveValue('accepted')
    await expect(list.getByText('Заказ №18')).toBeInViewport()
    await expect(list.getByText('Заказ №17')).toHaveCount(0)
    await expect(list.getByText('Заказ №19')).toHaveCount(0)
  } finally {
    releaseNew()
  }
  await filter.selectOption('delivered')
  const delivered = list.locator('.venue-order-row').filter({ hasText: 'Заказ №19' })
  await expect(delivered).toContainText('Статус: доставлен')
  await expect(delivered.getByRole('button', { name: 'Открыть' })).toBeVisible()
})

test('booking can be confirmed from requests and stays available in expected arrivals', async ({ page }) => {
  await venue(page, 'OWNER', ['BOOKING_VIEW', 'BOOKING_MANAGE', 'BOOKING_ARRIVAL_UPDATE', 'BOOKING_MANUAL_CREATE', 'TABLE_VIEW'])
  const booking: VenueBookingDto = { bookingId: 11, status: 'pending', source: 'GUEST',
    scheduledAt: '2030-01-10T19:00:00Z', guestDisplayName: 'Алексей', partySize: 2 }
  const history = { ...booking, bookingId: 12, status: 'seated' }
  let confirmCount = 0
  const reads: string[] = []
  await page.route('**/api/venue/bookings?*', route => {
    const query = new URL(route.request().url()).searchParams
    const section = query.get('section')
    reads.push(section ?? 'exact')
    const items = section === 'history' ? [history] : query.get('bookingId') === '11' ||
      section === (booking.status === 'pending' ? 'requests' : 'expected') ? [booking] : []
    return route.fulfill({ json: { items, page: section ? {
      venueToday: '2030-01-10', asOf: '2030-01-10T12:00:00Z', pendingCount: booking.status === 'pending' ? 1 : 0
    } : undefined } })
  })
  await page.route('**/api/venue/1/support/booking-threads?*', route => {
    const ids = new URL(route.request().url()).searchParams.get('bookingIds')!.split(',')
    return route.fulfill({ json: { items: ids.map(id => ({ bookingId: Number(id), status: 'NO_THREAD', thread: null })) } })
  })
  await page.route('**/api/venue/bookings/11/confirm?*', route => {
    expect(route.request().method()).toBe('POST')
    expect(new URL(route.request().url()).searchParams.get('venueId')).toBe('1')
    confirmCount++
    booking.status = 'confirmed'
    return route.fulfill({ json: { bookingId: booking.bookingId, status: booking.status } })
  })
  await page.goto('?mode=venue&venueId=1#/bookings')
  const list = page.locator('.venue-bookings-screen')
  const sections = list.getByRole('group', { name: 'Разделы броней' })
  const requests = sections.getByRole('button', { name: /^Заявки/ })
  const expected = sections.getByRole('button', { name: 'Ждём гостей' })
  const card = list.locator('[data-booking-id="11"]')
  await expect(list.getByRole('heading', { name: 'Брони', exact: true })).toBeInViewport()
  await expect(expected).toHaveAttribute('aria-pressed', 'true')
  await expect(list.getByText('Подтверждённых броней пока нет.')).toBeVisible()
  await requests.click()
  await expect(card).toBeInViewport()
  await card.locator('summary').first().click()
  await card.getByRole('button', { name: 'Подтвердить бронь', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Гости пришли' })).toBeVisible()
  await expect(expected).toHaveAttribute('aria-pressed', 'true')
  await expect(requests).toHaveAccessibleName('Заявки, нужен ответ заведения: 0 по всем датам')
  await expect(list.getByRole('link', { name: 'Новая бронь' })).toHaveAttribute('href', '#/hall?addBooking=1&bookingVenue=1&queue=expected')
  await sections.getByRole('button', { name: 'История' }).click()
  await expect(list.locator('[data-booking-id="12"]')).toBeVisible()
  await expect(card).toHaveCount(0)
  expect(confirmCount).toBe(1)
  expect(reads).toEqual(['expected', 'requests', 'exact', 'expected', 'history'])
})

test('read-only bookings retain active Staff sections without history or management actions', async ({ page }) => {
  await venue(page, 'STAFF', ['BOOKING_VIEW'])
  await page.route('**/api/venue/bookings?*', route => {
    const section = new URL(route.request().url()).searchParams.get('section')
    return route.fulfill({ json: { items: section === 'requests' ? [
      { bookingId: 13, status: 'pending', source: 'GUEST', scheduledAt: '2030-01-10T19:00:00Z', partySize: 2 }
    ] : [], page: { venueToday: '2030-01-10', asOf: '2030-01-10T12:00:00Z' } } })
  })
  await page.goto('?mode=venue&venueId=1#/bookings?queue=history')
  const list = page.locator('.venue-bookings-screen')
  const sections = list.getByRole('group', { name: 'Разделы броней' })
  await expect(sections.getByRole('button', { name: 'Ждём гостей' })).toHaveAttribute('aria-pressed', 'true')
  await expect(sections.getByRole('button')).toHaveText(['Заявки', 'Ждём гостей'])
  await sections.getByRole('button', { name: 'Заявки' }).click()
  const card = list.locator('[data-booking-id="13"]')
  await card.locator('summary').first().click()
  await expect(card).toHaveAttribute('open', '')
  await expect(list.getByRole('link', { name: 'Новая бронь' })).toHaveCount(0)
  await expect(list.getByRole('button', { name: 'Подтвердить бронь' })).toHaveCount(0)
})
