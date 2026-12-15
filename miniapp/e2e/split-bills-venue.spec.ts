import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }
import accounting from './fixtures/accounting-http.json' with { type: 'json' }
import type { AccountingCommand, AccountingPayment, AccountingTabSettlement } from '../src/shared/api/accounting'
import type { VenueVisitTabDto } from '../src/shared/api/venueDtos'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

test('opens visit bills, creates an anonymous bill and settles only the selected bill', async ({ page }, info) => {
  const tabs: VenueVisitTabDto[] = [
    { tabId: 31, type: 'PERSONAL', label: 'Личный счёт 1', status: 'ACTIVE', canAddItems: true }
  ]
  const seating = { id: 16, tableId: 12, visitId: 42, tableSessionId: 98, bookingId: null, partySize: 3,
    startedAt: '2030-08-10T16:00:00Z', agreedEndAt: null, revision: 1 }
  const visit = { id: 42, bookingId: null, bookingNumber: null, guestName: null, partySize: 3,
    arrivedAt: seating.startedAt, reservedTableId: null, seating, activeOrderId: 71 as number | null, latestClosedOrderId: null as number | null, activeCallIds: [] }
  let releaseInitialAccounting: () => void = () => {}
  const initialAccounting = new Promise<void>(resolve => { releaseInitialAccounting = resolve })
  let financeReadable = true
  let legacyOrder = true
  let interruptPayment = false
  const paymentReceipts = new Set<string>()
  const commands: AccountingCommand[] = []
  const submissions: unknown[] = []
  const payments: AccountingPayment[] = []
  const settlements: AccountingTabSettlement[] = []
  const batches = [
    { batchId: 81, tabId: 31, tabDisplayLabel: 'Личный счёт 1', source: 'MINIAPP', status: 'delivered', createdAt: seating.startedAt, items: [], promotionDiscounts: [] }
  ]
  const lines = [
    { ...accounting.created.sales[0].lines[0], id: 'line:81', name: 'Чай', source: 'MINIAPP', tabId: 31,
      qty: 1, unitPriceMinor: 120000, baseGiftMinor: 0, baseDiscountMinor: 0, discountMinor: 0, giftReason: null }
  ]
  const report = () => ({
    ...accounting.created, shiftId: 11, sales: [{
      ...accounting.created.sales[0], id: 'order:71', orderId: 71, displayNumber: 1, tableId: 12,
      source: 'MINIAPP', orderClosed: visit.activeOrderId == null, issue: null, version: 0,
      lines: legacyOrder ? lines.map(line => ({ ...line, tabId: null })) : lines, payments, tabSettlements: settlements
    }]
  })
  await page.addInitScript(({ userId, dark }) => {
    Object.assign(window, { Telegram: { WebApp: {
      initData: 'synthetic', initDataUnsafe: { user: { id: userId } }, colorScheme: dark ? 'dark' : 'light',
      themeParams: {}, ready() {}, expand() {}, BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
      onEvent() {}, offEvent() {}
    } } })
  }, { userId: dashboard.userId, dark: info.project.name === 'webkit' })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname === '/api/auth/telegram') return route.fulfill({ json: {
      token: 'synthetic', user: { telegramUserId: dashboard.userId }, expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600
    } })
    if (pathname === '/api/platform/me') return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    if (pathname === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (pathname === '/api/venue/me') return route.fulfill({ json: { userId: dashboard.userId, venues: [
      { venueId: 1, venueName: 'Микс', venueCity: 'Москва', role: 'OWNER', venueStatus: 'PUBLISHED', permissions: dashboard.permissions }
    ] } })
    if (pathname === '/api/venue/1/dashboard') return route.fulfill({ json: { ...dashboard, attention: [], attentionTotalAtLeast: 0, activeOrders: 1, occupiedTables: 1 } })
    if (pathname === '/api/venue/1/hall') return route.fulfill({ json: {
      venueId: 1, timezone: 'Europe/Moscow', rules: { usePlan: false, guestTableChoice: false },
      halls: [{ id: 2, name: 'Основной зал', active: true }],
      tables: [{ id: 12, hallId: 2, number: 104, capacity: 4, active: true, state: 'OCCUPIED', seating }],
      bookings: [], visits: [visit]
    } })
    if (pathname === '/api/venue/visits/42/tabs') {
      if (request.method() === 'POST') {
        expect(request.postDataJSON()).toMatchObject({ label: 'Анна · без Telegram', requestId: expect.any(String) })
        const tab = { tabId: 34, type: 'ANONYMOUS', label: 'Анна · без Telegram', status: 'ACTIVE', canAddItems: true } as const
        tabs.push(tab)
        return route.fulfill({ json: tab })
      }
      return route.fulfill({ json: { tabs } })
    }
    if (pathname === '/api/venue/menu') return route.fulfill({ json: { categories: [
      { id: 1, name: 'Напитки', items: [{ id: 21, name: 'Чай', currency: 'RUB', priceMinor: 45000, isAvailable: true, options: [] }] }
    ] } })
    if (pathname === '/api/venue/visits/42/order-submissions') {
      submissions.push(request.postDataJSON())
      if (submissions.length === 1) return route.abort()
      batches.push({ ...batches[0], batchId: 85, tabId: 34, tabDisplayLabel: 'Анна · без Telegram', source: 'STAFF' })
      lines.push({ ...lines[0], id: 'line:85', source: 'STAFF', tabId: 34, unitPriceMinor: 45000 })
      return route.fulfill({ json: { orderId: 71, batchId: 85 } })
    }
    if (pathname === '/api/venue/orders/72') return route.fulfill({ json: { order: {
      orderId: 72, venueId: 1, accountingShiftId: 11, batches: [], bill: { currency: 'RUB', finalPayableTotalMinor: 0 }
    } } })
    if (pathname === '/api/venue/orders/71') return route.fulfill({ json: { order: {
      orderId: 71, venueId: 1, tableId: 12, tableNumber: '104', tableLabel: '104', displayNumber: 1,
      accountingShiftId: 11, status: visit.activeOrderId == null ? 'closed' : 'delivered', createdAt: seating.startedAt, updatedAt: seating.startedAt,
      batches: legacyOrder ? batches.map(batch => ({ ...batch, tabId: null })) : batches,
      bill: { currency: 'RUB', grossTotalMinor: lines.reduce((sum, line) => sum + line.unitPriceMinor, 0), manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
        loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: lines.reduce((sum, line) => sum + line.unitPriceMinor, 0), promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
    } } })
    if (pathname === '/api/venue/1/accounting/11') {
      await initialAccounting
      return financeReadable
        ? route.fulfill({ json: report() })
        : route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    }
    if (pathname === '/api/venue/1/accounting/commands') {
      const command = request.postDataJSON() as AccountingCommand
      commands.push(command)
      expect(command).toMatchObject({ saleId: 'order:71', shiftId: 11 })
      if (paymentReceipts.has(command.requestId)) return route.fulfill({ json: report() })
      const tab = tabs.find(item => item.tabId === command.tabId)!
      if (command.action === 'FREEZE_TAB') {
        const target = lines.find(line => line.tabId === tab.tabId)!
        expect(command).toMatchObject({ expectedTabVersion: 0, expectedTabPayableMinor: target.unitPriceMinor })
        tab.canAddItems = false
        settlements.push({ tabId: tab.tabId, payableMinor: target.unitPriceMinor, paidMinor: 0, version: 1, closed: false, lineIds: [target.id] })
      } else {
        const settlement = settlements.find(item => item.tabId === tab.tabId)!
        expect(command.expectedTabVersion).toBe(settlement.version)
        const components = command.paymentComponents ?? [{ method: command.paymentMethod!, amountMinor: command.amountMinor! }]
        settlement.paidMinor += components.reduce((sum, component) => sum + component.amountMinor, 0)
        settlement.version++
        settlement.closed = settlement.paidMinor === settlement.payableMinor
        if (settlement.closed) tab.status = 'CLOSED'
        payments.push(...components.map(component => ({ ...component, id: command.requestId + ':' + component.method,
          tabId: tab.tabId, recordedAt: seating.startedAt, voidReason: null })))
      }
      paymentReceipts.add(command.requestId)
      if (interruptPayment) { interruptPayment = false; return route.abort() }
      return route.fulfill({ json: report() })
    }
    return route.fulfill({ json: { items: [], unreadCount: 0 } })
  })

  const tableUrl = '?mode=home&entry=venue&venueId=1#/hall?work=table&tableVenue=1&tableId=12'
  const screenshot = async (label: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    if (process.env.SPLIT_BILLS_VENUE_SCREENSHOTS) await page.screenshot({
      path: join(process.env.SPLIT_BILLS_VENUE_SCREENSHOTS, `venue-${info.project.name}-${label}.png`), scale: 'css'
    })
  }
  await page.goto(tableUrl)
  const bills = page.getByRole('region', { name: 'Счета посещения' })
  const personal = bills.getByRole('article', { name: 'Личный счёт 1' })
  const legacyCheckout = page.getByRole('link', { name: 'К расчёту', exact: true })
  await expect(page.getByRole('link', { name: 'Подробности заказа' })).toBeVisible()
  await expect(legacyCheckout).toBeHidden()
  releaseInitialAccounting()
  await expect(bills).toContainText('Раздельный расчёт недоступен.')
  await expect(legacyCheckout).toHaveAttribute('href', /#\/orders\/71\?.*&settlement=1$/)
  await expect(legacyCheckout).toBeVisible()
  legacyOrder = false
  // An approved extension remains payable even when the only item submission was rejected.
  batches[0].status = 'closed'
  lines[0].source = 'SERVICE_CHARGE'
  await bills.getByRole('button', { name: 'Обновить счета' }).click()
  await expect(legacyCheckout).toBeHidden()
  await expect(page.getByRole('link', { name: 'Подробности заказа' })).toBeVisible()
  await expect(personal.getByRole('heading', { name: 'Личный счёт 1' })).toBeVisible()
  await expect(personal.getByRole('button', { name: 'Начать расчёт' })).toBeEnabled()
  batches[0].status = 'delivered'
  lines[0].source = 'MINIAPP'
  await page.getByRole('link', { name: 'Добавить позиции', exact: true }).first().click()
  await expect(page.getByText('Счёт: Личный счёт 1')).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Счёт для отправки' })).toHaveCount(0)
  await page.getByRole('link', { name: 'К столу' }).click()
  await bills.getByRole('button', { name: 'Создать счёт', exact: true }).click()
  await page.getByRole('textbox', { name: 'Название счёта' }).fill('Анна · без Telegram')
  await page.getByRole('button', { name: 'Создать счёт без Telegram' }).click()
  const anonymous = bills.getByRole('article', { name: 'Анна · без Telegram' })
  await expect(anonymous).toContainText('Открыт')
  tabs.push({ tabId: 35, type: 'SHARED', label: 'Общий счёт у окна', status: 'ACTIVE', canAddItems: true })
  await bills.getByRole('button', { name: 'Обновить счета' }).click()
  const shared = bills.getByRole('article', { name: 'Общий счёт у окна' })
  await expect(shared).toBeVisible()
  const cardsHeight = await bills.getByRole('article').evaluateAll(cards => {
    const first = cards[0].getBoundingClientRect()
    const last = cards[cards.length - 1].getBoundingClientRect()
    return last.bottom - first.top
  })
  expect(cardsHeight).toBeLessThan(500)
  await bills.getByRole('heading', { name: 'Счета посещения' }).evaluate(heading => heading.scrollIntoView({ block: 'start' }))
  await screenshot('accounts')
  await page.getByRole('link', { name: 'Добавить позиции', exact: true }).first().click()
  const target = page.getByRole('combobox', { name: 'Счёт для отправки' })
  await expect(target).toHaveValue('')
  await target.selectOption('34')
  await expect(page.getByText('Счёт: Анна · без Telegram')).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  await screenshot('select-bill')
  await page.getByRole('link', { name: 'К столу' }).click()
  await personal.getByRole('button', { name: 'Начать расчёт' }).click()
  await personal.getByRole('button', { name: 'Оплатить счёт' }).click()
  await expect(personal.getByRole('checkbox', { name: 'Частичная оплата', exact: true })).toHaveCount(0)
  const partialAck = personal.getByRole('checkbox', { name: /Подтверждаю частичную оплату/ })
  const received = personal.getByRole('textbox', { name: 'Получено, ₽' })
  const recordPayment = personal.getByRole('button', { name: 'Записать оплату' })
  await expect(partialAck).toBeHidden()
  await received.fill('710')
  await recordPayment.click()
  await expect(partialAck).toHaveAttribute('aria-invalid', 'true')
  expect(commands).toHaveLength(1)
  await partialAck.check()
  await received.fill('700')
  await expect(partialAck).not.toBeChecked()
  await partialAck.check()
  await recordPayment.scrollIntoViewIfNeeded()
  await screenshot('partial-payment')
  await personal.getByRole('button', { name: 'Записать оплату' }).click()
  await expect(personal).toContainText('700')
  await expect(personal).toContainText('500')
  await expect(anonymous.getByRole('link', { name: 'Добавить позиции' })).toBeVisible()
  await personal.getByRole('radio', { name: 'Смешанная' }).check()
  await personal.getByRole('textbox', { name: 'Наличные, ₽' }).fill('200')
  await personal.getByRole('textbox', { name: 'Карта, ₽' }).fill('300')
  await personal.getByRole('button', { name: 'Записать оплату' }).click()
  await expect(personal).toContainText('Оплачен · закрыт')
  await expect(anonymous.getByRole('link', { name: 'Добавить позиции' })).toBeVisible()
  expect(commands).toMatchObject([
    { action: 'FREEZE_TAB', tabId: 31 },
    { action: 'PAY', tabId: 31, amountMinor: 70000, paymentMethod: 'CASH' },
    { action: 'PAY_SPLIT', tabId: 31, paymentComponents: [
      { method: 'CASH', amountMinor: 20000 }, { method: 'CARD', amountMinor: 30000 }
    ] }
  ])

  await bills.getByRole('button', { name: 'Создать счёт', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Название счёта' })).toBeVisible()
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await anonymous.getByRole('link', { name: 'Добавить позиции' }).click()
  await page.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  await expect(page.getByText('Счёт: Анна · без Telegram')).toBeVisible()
  await page.getByRole('button', { name: 'Отправить дозаказ' }).scrollIntoViewIfNeeded()
  await screenshot('send')
  await page.getByRole('button', { name: 'Отправить дозаказ' }).click()
  await page.getByRole('button', { name: 'Проверить отправку' }).click()
  await expect(page).toHaveURL(/#\/hall\?work=table&.*savedOrderId=71/)
  await expect(page.locator('.venue-work-order-summary').getByRole('link', { name: /^Первая отправка ·.*Анна · без Telegram/ })).toHaveAttribute('href', /#\/orders\/71\?.*batchId=85$/)
  expect(submissions).toHaveLength(2)
  expect(submissions[0]).toEqual(submissions[1])
  expect(submissions[0]).toMatchObject({ tabId: 34, items: [{ itemId: 21, qty: 1 }] })

  financeReadable = false
  await bills.getByRole('button', { name: 'Обновить счета' }).click()
  await expect(bills).toContainText('Расчётные суммы недоступны')
  await expect(anonymous.getByRole('link', { name: 'Добавить позиции' })).toBeVisible()
  await expect(bills.getByRole('button', { name: 'Начать расчёт' })).toHaveCount(0)
  financeReadable = true
  await bills.getByRole('button', { name: 'Обновить счета' }).click()
  await anonymous.getByRole('button', { name: 'Начать расчёт' }).click()
  await anonymous.getByRole('button', { name: 'Оплатить счёт' }).click()
  await anonymous.getByRole('radio', { name: 'Картой' }).check()
  await anonymous.getByRole('button', { name: 'Записать оплату' }).click()
  await expect(anonymous).toContainText('Оплачен · закрыт')
  await expect(legacyCheckout).toBeHidden()
  expect(commands.at(-1)).toMatchObject({ action: 'PAY', tabId: 34, amountMinor: 45000, paymentMethod: 'CARD' })
  await expect(bills.getByRole('button', { name: 'Создать счёт', exact: true })).toBeEnabled()

  // An authorized correction was recorded while the order was closed in the still-open shift.
  visit.activeOrderId = null
  visit.latestClosedOrderId = 71
  const corrected = payments.find(payment => payment.tabId === 31 && payment.amountMinor === 70000)!
  corrected.voidReason = 'Исправление записи'
  const settledPersonal = settlements.find(settlement => settlement.tabId === 31)!
  settledPersonal.paidMinor -= corrected.amountMinor
  settledPersonal.version++
  settledPersonal.closed = false
  await page.goto(tableUrl)
  await expect(legacyCheckout).toBeHidden()
  await expect(bills.getByRole('button', { name: 'Начать расчёт' })).toHaveCount(0)
  await expect(personal.getByRole('link', { name: 'Добавить позиции' })).toHaveCount(0)
  await personal.getByRole('button', { name: 'Оплатить счёт' }).click()
  interruptPayment = true
  await personal.getByRole('button', { name: 'Записать оплату' }).click()
  const retryPayment = bills.getByRole('button', { name: 'Проверить результат операции' })
  await expect(retryPayment).toBeEnabled()
  expect(commands.at(-1)).toMatchObject({ action: 'PAY', tabId: 31, amountMinor: 70000, saleId: 'order:71' })
  visit.activeOrderId = 72
  await page.goto(tableUrl)
  await expect(retryPayment).toBeEnabled()
  await retryPayment.click()
  await expect(retryPayment).toHaveCount(0)
  expect(commands.at(-1)).toEqual(commands.at(-2))
  expect(settledPersonal.closed).toBe(true)
  expect(payments.filter(payment => payment.tabId === 31 && payment.amountMinor === 70000)).toHaveLength(2)
})
