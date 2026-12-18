import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }

test.use({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Los_Angeles' })

function batch(batchId: number, tabId: number, tabDisplayLabel: string, name: string, createdAt: string) {
  return {
    batchId, tabId, tabDisplayLabel, createdAt, updatedAt: createdAt, status: 'new', source: 'MINIAPP',
    promotionDiscounts: [], rejectedReasonCode: null as string | null,
    items: [{ batchItemId: batchId + 100, itemId: batchId + 200, name, qty: 1,
      itemStatus: 'active', isExcluded: false, currency: 'RUB', lineGrossMinor: 25000, linePayableMinor: 25000 }]
  }
}

async function fixture(page: Page, role: 'STAFF' | 'OWNER', target: number) {
  const first = batch(81, 31, 'Личный счёт 1', 'Зелёный чай', '2030-08-10T21:15:00Z')
  const second = batch(82, 32, 'Общий счёт 1', 'Лимонад', '2030-08-10T21:23:00Z')
  const order = {
    orderId: 71, venueId: 1, displayNumber: 7, tableLabel: '14', createdAt: first.createdAt,
    supportsBatchActions: true, status: 'new', timezone: 'Europe/Moscow', hasUnsettledSplitBill: true,
    batches: [first, second],
    bill: { currency: 'RUB', grossTotalMinor: 50000, manualDiscountTotalMinor: 0, promoDiscounts: [],
      promoDiscountTotalMinor: 0, loyaltyDiscounts: [], loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: 50000, excludedItems: [] }
  }
  const requests: unknown[] = []
  const permissions = ['ORDER_QUEUE_VIEW', 'ORDER_STATUS_UPDATE']
  await page.addInitScript(() => {
    Object.assign(window, { Telegram: { WebApp: {
      initData: 'synthetic', initDataUnsafe: { user: { id: 7 } },
      ready() {}, expand() {}, onEvent() {}, offEvent() {},
      BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} }
    } } })
  })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: 7 }, expiresAtEpochSeconds: 4102444800
    } })
    if (path === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (path === '/api/platform/me') return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    if (path === '/api/venue/me') return route.fulfill({ json: {
      userId: 7, venues: [{ venueId: 1, venueName: 'Микс', venueStatus: 'PUBLISHED', role, permissions }]
    } })
    if (path === '/api/venue/1/dashboard') return route.fulfill({ json: {
      ...dashboard, role, permissions, userId: 7, attention: [], attentionTotalAtLeast: 0
    } })
    if (path === '/api/venue/orders/71') return route.fulfill({ json: { order } })
    if (request.method() !== 'POST') return route.fulfill({ status: 404, json: {} })
    const body = request.postDataJSON()
    requests.push({ path, venue: url.searchParams.get('venueId'), body })
    if (path === '/api/venue/orders/71/close') {
      order.status = 'closed'
      return route.fulfill({ json: { orderId: 71, status: 'closed' } })
    }
    const selected = order.batches.find(entry => entry.batchId === body.batchId)
    if (!selected || selected.status !== body.expectedStatus || selected.tabId !== body.expectedTabId) {
      return route.fulfill({ status: 409, json: { error: {
        code: 'ORDER_BATCH_CONFLICT', message: 'Отправка изменилась. Обновите заказ и проверьте позиции.'
      } } })
    }
    if (path.endsWith('/reject')) {
      selected.rejectedReasonCode = body.reasonCode
      selected.status = 'closed'
      selected.items[0].linePayableMinor = 0
      order.bill.finalPayableTotalMinor -= 25000
    } else selected.status = body.nextStatus
    return route.fulfill({ json: { orderId: 71, batchId: selected.batchId, status: body.nextStatus ?? 'rejected' } })
  })
  await page.goto(`?mode=venue&venueId=1#/orders/71?batchId=${target}`)
  await expect(page.getByRole('heading', { name: 'Заказ №7' })).toBeVisible()
  return { first, second, order, requests }
}

test('venue order batches keep event focus and scope across a later submission and separate checkout', async ({ page }, info) => {
  const { order, requests } = await fixture(page, 'OWNER', 81)
  const first = page.locator('[data-batch-id="81"]')
  const second = page.locator('[data-batch-id="82"]')
  const close = page.getByRole('button', { name: 'Завершить весь заказ' })
  await expect(first).toBeFocused()
  await expect(first).toHaveAttribute('data-highlighted', 'true')
  await expect(first).toContainText('Выбранная отправка')
  await expect(first.locator('small.order-batch-comment')).toHaveText('Отправка №81')
  await expect(first).toContainText(/11\.08\.2030,? 00:15/)
  await expect(first.locator('.order-batch-header strong')).toHaveText('Личный счёт 1')
  await expect(first).toContainText('Зелёный чай')
  await expect(second).toContainText('Отправка №82')
  await expect(second).toContainText('Общий счёт 1')
  await expect(second).toContainText('Лимонад')
  await expect(page.locator('.venue-order-detail')).not.toContainText('Первый заказ')
  await expect(close).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const shots = process.env.HT_ORDER_SCREENSHOTS
  if (shots) await page.screenshot({ path: join(shots, `order-batches-${info.project.name}.png`), scale: 'css', fullPage: true })

  // Arrived on the server while the first two cards were still open on this device.
  const extra = batch(83, 31, 'Личный счёт 1', 'Чёрный чай', '2030-08-10T21:28:00Z')
  extra.items[0].qty = 2
  order.batches.push(extra)
  order.bill.grossTotalMinor += 25000
  order.bill.finalPayableTotalMinor += 25000
  await first.getByRole('button', { name: 'Принять позиции' }).click()
  await expect(first.getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
  await expect(first).toHaveAttribute('data-highlighted', 'true')
  const third = page.locator('[data-batch-id="83"]')
  await expect(third).toContainText('Отправка №83')
  await expect(third.getByRole('button', { name: 'Принять позиции' })).toBeVisible()
  await first.getByRole('button', { name: 'Выдать', exact: true }).click()
  await expect(first).toContainText('Выдана')
  await second.getByRole('button', { name: 'Отклонить отправку' }).click()
  await expect(second).toContainText('будут исключены из оплаты')
  await second.getByRole('button', { name: 'Отмена', exact: true }).click()
  expect(requests).toHaveLength(2)
  await second.getByRole('button', { name: 'Отклонить отправку' }).click()
  await second.getByLabel('Комментарий').fill('Лимонад закончился')
  if (shots) await second.screenshot({ path: join(shots, `order-reject-${info.project.name}.png`), scale: 'css' })
  await second.getByRole('button', { name: 'Подтвердить отказ' }).click()
  await expect(second).toContainText('Отклонена')
  await expect(second).toContainText('Нет в наличии')
  await expect(close).toHaveCount(0)
  const status = '/api/venue/orders/71/status'
  expect(requests).toEqual([
    { path: status, venue: '1', body: { batchId: 81, expectedTabId: 31, expectedStatus: 'new', nextStatus: 'accepted' } },
    { path: status, venue: '1', body: { batchId: 81, expectedTabId: 31, expectedStatus: 'accepted', nextStatus: 'delivered' } },
    { path: '/api/venue/orders/71/reject', venue: '1', body: {
      batchId: 82, expectedTabId: 32, expectedStatus: 'new', reasonCode: 'NO_STOCK', reasonText: 'Лимонад закончился'
    } }
  ])
  await third.getByRole('button', { name: 'Принять позиции' }).click()
  await third.getByRole('button', { name: 'Выдать всё', exact: true }).click()
  await expect(third).toContainText('Выдана')
  expect(requests.at(-1)).toEqual({
    path: status, venue: '1', body: { batchId: 83, expectedTabId: 31, expectedStatus: 'accepted', nextStatus: 'delivered' }
  })
  await expect(page.getByText(/Сначала завершите расчёт по отдельным счетам/)).toBeVisible()
  await expect(close).toHaveCount(0)
  order.hasUnsettledSplitBill = false
  await page.locator('.order-refresh-panel').getByRole('button', { name: 'Обновить заказ' }).click()
  page.once('dialog', dialog => void dialog.accept())
  await close.click()
  await expect(page.getByText('Заказ завершён', { exact: true }).first()).toBeVisible()
  expect(requests.at(-1)).toEqual({ path: '/api/venue/orders/71/close', venue: '1', body: { expectedBatchIds: [81, 82, 83] } })
  await expect(close).toHaveCount(0)
})

test('batch issue distinguishes excluded lines from units still in the bill', async ({ page }) => {
  const { first, second, order, requests } = await fixture(page, 'OWNER', 81)
  first.status = second.status = 'accepted'
  Object.assign(first.items[0], { isExcluded: true, linePayableMinor: 0 })
  second.items.push({ ...first.items[0], batchItemId: 999, name: 'Вода' })
  order.bill.finalPayableTotalMinor = 25000
  order.bill.grossTotalMinor = 75000
  await page.locator('.order-refresh-panel').getByRole('button', { name: 'Обновить заказ' }).click()
  const empty = page.locator('[data-batch-id="81"]')
  await expect(empty).toContainText('Проверьте фактическую выдачу')
  await expect(empty.getByRole('button', { name: 'Подтвердить выдачу отправки' })).toBeVisible()
  await expect(page.locator('[data-batch-id="82"]').getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
  expect(requests).toEqual([])
})

test('venue order batches refuse stale actions without redirecting staff to newer work', async ({ page }) => {
  const { first, requests } = await fixture(page, 'STAFF', 81)
  await expect(page.getByRole('button', { name: 'Отклонить отправку' })).toHaveCount(0)
  first.status = 'accepted'
  const card = page.locator('[data-batch-id="81"]')
  await card.getByRole('button', { name: 'Принять позиции' }).click()
  await expect(page.getByText(/Отправка изменилась/)).toBeVisible()
  await page.locator('.error-card').getByRole('button', { name: 'Обновить заказ' }).click()
  await expect(card.getByRole('button', { name: 'Выдать', exact: true })).toBeVisible()
  await expect(page.locator('[data-batch-id="82"]').getByRole('button', { name: 'Принять позиции' })).toBeVisible()
  expect(requests).toHaveLength(1)
})

test('venue order batches explain an expired event without choosing another batch', async ({ page }) => {
  const { requests } = await fixture(page, 'STAFF', 999)
  await expect(page.getByText(/Отправка по ссылке не найдена/)).toBeVisible()
  await expect(page.locator('[data-batch-id][data-highlighted]')).toHaveCount(0)
  expect(requests).toHaveLength(0)
})

test('venue order batches stay read-only when the backend lacks addressed actions', async ({ page }) => {
  const { order, requests } = await fixture(page, 'OWNER', 81)
  order.supportsBatchActions = false
  await page.locator('.order-refresh-panel').getByRole('button', { name: 'Обновить заказ' }).click()
  await expect(page.getByText(/Сервер ещё не поддерживает обработку/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Принять позиции' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Отклонить отправку' })).toHaveCount(0)
  for (const batch of order.batches) batch.status = 'delivered'
  order.hasUnsettledSplitBill = false
  await page.locator('.order-refresh-panel').getByRole('button', { name: 'Обновить заказ' }).click()
  await expect(page.locator('[data-batch-id="81"]')).toContainText('Выдана')
  await expect(page.getByRole('button', { name: 'Завершить весь заказ' })).toHaveCount(0)
  expect(requests).toHaveLength(0)
})
