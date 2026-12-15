import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }
import accounting from './fixtures/accounting-http.json' with { type: 'json' }
import type { AccountingCommand, AccountingPayment, AccountingTabSettlement } from '../src/shared/api/accounting'
import type { VenueVisitTabDto } from '../src/shared/api/venueDtos'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

for (const scenario of ['accounts', 'departure', 'stay', 'release conflict', 'unresolved call', 'two bills', 'late batch', 'lost payment',
  'lost release', 'moved', 'same names', 'staff first'] as const) test(
  scenario === 'accounts' ? 'opens visit bills, creates an anonymous bill and settles only the selected bill'
    : `HT-SPLIT-BILLS-001 table checkout · ${scenario}`, async ({ page }, info) => {
  const tabs: VenueVisitTabDto[] = [
    { tabId: 31, type: 'PERSONAL', label: 'Личный счёт 1', status: 'ACTIVE', canAddItems: true }
  ]
  const seating = { id: 16, tableId: 12, visitId: 42, tableSessionId: 98, bookingId: null, partySize: 3,
    startedAt: '2030-08-10T16:00:00Z', agreedEndAt: null, revision: 1 }
  const visit = { id: 42, bookingId: null, bookingNumber: null, guestName: null, partySize: 3,
    arrivedAt: seating.startedAt, reservedTableId: null, seating, activeOrderId: 71 as number | null, latestClosedOrderId: null as number | null, activeCallIds: scenario === 'unresolved call' ? [8] : [] }
  let releaseInitialAccounting: () => void = () => {}
  const initialAccounting = new Promise<void>(resolve => { releaseInitialAccounting = resolve })
  let financeReadable = true
  let legacyOrder = scenario === 'accounts'
  let interruptPayment = false
  const paymentReceipts = new Set<string>()
  const commands: AccountingCommand[] = []
  const submissions: unknown[] = []
  const payments: AccountingPayment[] = []
  const settlements: AccountingTabSettlement[] = []
  const item = (id: number, name: string, price: number) => ({
    batchItemId: id, itemId: id, name, qty: 1, itemStatus: 'active', currency: 'RUB', priceMinor: price,
    lineGrossMinor: price, linePayableMinor: price, manualDiscountMinor: 0, promoDiscountMinor: 0, isExcluded: false
  })
  const batches = [
    { batchId: 81, tabId: 31, tabDisplayLabel: 'Личный счёт 1', source: 'MINIAPP', status: 'delivered', createdAt: seating.startedAt, items: [item(21, 'Чай', 120000)], promotionDiscounts: [] }
  ]
  const lines = [
    { ...accounting.created.sales[0].lines[0], id: 'line:81', name: 'Чай', source: 'MINIAPP', tabId: 31,
      qty: 1, unitPriceMinor: 120000, baseGiftMinor: 0, baseDiscountMinor: 0, discountMinor: 0, giftReason: null }
  ]
  let orderTableId: number | null = 12
  const sameNames = scenario === 'same names'
  const staff = scenario === 'staff first'
  const multiple = scenario === 'two bills' || sameNames
  const leaving = scenario === 'departure' || scenario === 'lost release'
  let released = false
  let releaseAttempts = 0
  const closes: unknown[] = []
  const actions: unknown[] = []
  const addSecond = (status: string) => {
    const label = sameNames ? 'Компания' : 'Анна · без Telegram'
    const secondAmount = sameNames ? 120000 : 45000
    tabs.push({ tabId: 32, type: 'ANONYMOUS', label, status: 'ACTIVE', canAddItems: true })
    lines.push({ ...lines[0], id: 'line:90', name: 'Лимонад', source: 'STAFF', tabId: 32, unitPriceMinor: secondAmount })
    batches.push({ ...batches[0], batchId: 90, tabId: 32, tabDisplayLabel: label, status,
      source: 'STAFF', items: [item(26, 'Лимонад', secondAmount)] })
  }
  if (!legacyOrder) {
    const label = sameNames ? 'Компания' : 'Общий счёт 1'
    Object.assign(tabs[0], { type: 'SHARED', label })
    Object.assign(batches[0], { tabDisplayLabel: label, createdAt: '2030-08-10T16:10:00Z',
      items: [item(21, 'Облепиховый чай с мёдом и розмарином', 120000)] })
    lines[0].name = batches[0].items[0].name
    if (multiple) {
      addSecond('delivered')
      if (sameNames) {
        const label = 'Компания · №31'
        tabs.push({ tabId: 33, type: 'ANONYMOUS', label, status: 'ACTIVE', canAddItems: true })
        lines.push({ ...lines[1], id: 'line:91', name: 'Сок', tabId: 33 })
        batches.push({ ...batches[1], batchId: 91, tabId: 33, tabDisplayLabel: label, items: [item(27, 'Сок', 120000)] })
      }
      await page.setViewportSize({ width: 320, height: 690 })
    }
    if (scenario === 'departure' || scenario === 'late batch') batches[0].status = 'new'
    if (scenario === 'lost payment') interruptPayment = true
    if (staff) {
      tabs.length = 0
      visit.activeOrderId = null
    }
  }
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
      tables: [{ id: 12, hallId: 2, number: 104, capacity: 4, active: true, state: released ? 'FREE' : 'OCCUPIED', seating: released ? null : seating }],
      bookings: [], visits: released ? [] : [visit]
    } })
    if (pathname === '/api/venue/orders/71/status' || pathname === '/api/venue/orders/71/reject') {
      const body = request.postDataJSON()
      const batch = batches.find(b => b.batchId === body.batchId)!
      actions.push(body)
      expect(body).toMatchObject({ expectedStatus: batch.status, expectedTabId: batch.tabId })
      batch.status = body.nextStatus ?? 'closed'
      if (batch.status === 'closed') lines.splice(lines.findIndex(l => l.tabId === batch.tabId), 1)
      return route.fulfill({ json: { orderId: 71, batchId: batch.batchId, status: batch.status } })
    }
    if (pathname === '/api/venue/orders/71/close') {
      closes.push(request.postDataJSON())
      expect(settlements[0].closed).toBe(true)
      expect(visit.activeCallIds).toEqual([])
      visit.activeOrderId = null
      visit.latestClosedOrderId = 71
      return route.fulfill({ json: { orderId: 71, status: 'closed' } })
    }
    if (pathname === '/api/venue/1/hall/commands') {
      expect(request.postDataJSON()).toMatchObject({ action: 'RELEASE', id: 16, revision: 1, expectedSessionId: 98 })
      expect(visit.activeOrderId).toBeNull()
      if (++releaseAttempts === 1 && scenario === 'release conflict') {
        return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Проверьте стол.' } } })
      }
      released = true
      if (scenario === 'lost release') return route.abort()
      return route.fulfill({ json: { id: 16, revision: 2 } })
    }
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
      if (staff) {
        expect(request.postDataJSON()).toEqual({ requestId: expect.any(String), openTableBillForSession: 98, items: [{ itemId: 21, qty: 1 }] })
        expect(tabs).toHaveLength(0)
        visit.activeOrderId = 71
        tabs.push({ tabId: 31, type: 'ANONYMOUS', label: 'Стол', status: 'ACTIVE', canAddItems: true })
        Object.assign(batches[0], { source: 'STAFF', status: 'new', tabDisplayLabel: 'Стол', items: [item(21, 'Чай', 45000)] })
        Object.assign(lines[0], { name: 'Чай', source: 'STAFF', unitPriceMinor: 45000 })
        return route.fulfill({ json: { orderId: 71, batchId: 81 } })
      }
      if (submissions.length === 1) return route.abort()
      batches.push({ ...batches[0], batchId: 85, tabId: 34, tabDisplayLabel: 'Анна · без Telegram', source: 'STAFF', items: [item(21, 'Чай', 45000)] })
      lines.push({ ...lines[0], id: 'line:85', source: 'STAFF', tabId: 34, unitPriceMinor: 45000 })
      return route.fulfill({ json: { orderId: 71, batchId: 85 } })
    }
    if (pathname === '/api/venue/orders/72') return route.fulfill({ json: { order: {
      orderId: 72, venueId: 1, tableId: 12, accountingShiftId: 11, batches: [], bill: { currency: 'RUB', finalPayableTotalMinor: 0 }
    } } })
    if (pathname === '/api/venue/orders/71') return route.fulfill({ json: { order: {
      orderId: 71, venueId: 1, tableId: orderTableId, tableNumber: orderTableId ? '104' : null, tableLabel: orderTableId ? '104' : null, displayNumber: 1,
      accountingShiftId: 11, supportsBatchActions: true, status: visit.activeOrderId == null ? 'closed' : batches[0].status, createdAt: seating.startedAt, updatedAt: seating.startedAt,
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
        expect(batches.filter(b => b.tabId === tab.tabId).every(b => ['delivered', 'closed'].includes(b.status))).toBe(true)
        expect(command).toMatchObject({ expectedTabVersion: 0, expectedTabPayableMinor: target.unitPriceMinor })
        expect(command.expectedTabLines).toEqual(lines.filter(line => line.tabId === tab.tabId))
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
        payments.push(...components.map(component => ({ ...component, id: command.action === 'PAY' ? command.requestId : command.requestId + ':' + component.method,
          tabId: tab.tabId, recordedAt: seating.startedAt, voidReason: null })))
      }
      paymentReceipts.add(command.requestId)
      if (interruptPayment && command.action === 'PAY') { interruptPayment = false; return route.abort() }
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
  await page.goto(tableUrl + (scenario === 'lost release' ? '&confirmedSeat=16' : ''))
  if (staff) {
    await page.getByRole('link', { name: 'Принять заказ' }).click()
    await expect(page.getByText('Счёт «Стол» откроется при отправке.')).toBeVisible()
    await page.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
    await page.getByRole('button', { name: 'Отправить заказ', exact: true }).click()
  }
  const bills = page.getByRole('region', { name: 'Счета посещения' })
  const personal = bills.getByRole('article', { name: 'Личный счёт 1' })
  const legacyCheckout = page.getByRole('link', { name: 'К расчёту', exact: true })
  await expect(page.getByRole('link', { name: 'Подробности заказа' })).toBeVisible()
  await expect(legacyCheckout).toBeHidden()
  releaseInitialAccounting()
  if (scenario !== 'accounts') {
    const calculate = bills.getByRole('button', { name: 'Рассчитать', exact: true })
    const shared = bills.getByRole('article', { name: staff ? 'Стол' : sameNames ? '№31 · Компания' : 'Общий счёт 1', exact: true })
    const total = staff ? '450 ₽' : '1 200 ₽'
    const batch = page.locator('[data-batch-id="81"]')
    if (staff || scenario === 'departure' || scenario === 'late batch') {
      await expect(batch).toContainText('Новые позиции')
      await expect(calculate).toBeInViewport({ ratio: 0.98 })
      if (scenario === 'departure') await screenshot('new')
      if (scenario === 'late batch') addSecond('new')
      await batch.getByRole('button', { name: 'Принять', exact: true }).click()
      await expect(batch).toContainText('К выдаче')
      if (scenario === 'departure') await screenshot('issue')
      await batch.getByRole('button', { name: 'Выдать позиции' }).click()
      await expect(batch).toContainText('Выдано')
      expect(actions).toEqual([
        { batchId: 81, expectedTabId: 31, expectedStatus: 'new', nextStatus: 'accepted' },
        { batchId: 81, expectedTabId: 31, expectedStatus: 'accepted', nextStatus: 'delivered' }
      ])
      if (scenario === 'late batch') {
        const late = page.locator('[data-batch-id="90"]')
        await expect(late.getByText('Новые позиции')).toBeVisible()
        await late.getByRole('button', { name: 'Отклонить' }).click()
        await late.getByRole('button', { name: 'Подтвердить отказ' }).click()
        await expect(late).toContainText('Отклонено')
        expect(actions[2]).toMatchObject({ batchId: 90, expectedTabId: 32, expectedStatus: 'new', reasonCode: 'NO_STOCK' })
        expect(batches[0].status).toBe('delivered')
        expect(commands).toEqual([])
        return
      }
    }
    await expect(shared).toContainText(total)
    if (scenario === 'two bills') await screenshot('multiple')
    await calculate.click()
    if (multiple) {
      const title = bills.getByRole('heading', { name: 'Расчёт · стол 104', exact: true })
      await expect(title).toBeInViewport()
      await expect(bills.getByRole('heading', { name: 'Выберите счёт', exact: true })).toBeVisible()
      if (sameNames) {
        await expect(bills.getByRole('article')).toHaveCount(3)
        await expect(bills.getByRole('article', { name: '№33 · Компания · №31', exact: true })).toBeVisible()
      } else await screenshot('choice')
      await bills.getByRole('article', { name: sameNames ? '№32 · Компания' : 'Анна · без Telegram' }).getByRole('button', { name: 'Рассчитать' }).click()
      await expect(title).toBeVisible()
      await expect(bills.getByText('Выберите счёт', { exact: true })).toHaveCount(0)
      await expect(bills.locator('.service-due')).toContainText(sameNames ? '1 200 ₽' : '450 ₽')
      await expect(bills).toContainText('Лимонад')
      await expect(bills.getByRole('radio', { name: 'Гости уходят' })).toHaveCount(0)
      expect(commands).toEqual([])
      await bills.getByRole('button', { name: 'Записать оплату' }).click()
      await expect(shared).toContainText(total)
      expect(payments).toMatchObject([{ tabId: 32, amountMinor: sameNames ? 120000 : 45000 }])
      expect(closes).toEqual([])
      return
    }
    await expect(shared.locator('.service-due')).toContainText(total)
    await expect(shared.getByText('Запишите только полученные деньги. Без списания, сверки с банком и чека.')).toBeVisible()
    await expect(shared).toContainText(lines[0].name)
    expect(commands).toEqual([])
    const leave = bills.getByRole('radio', { name: 'Гости уходят' })
    if (scenario === 'unresolved call') {
      await expect(leave).toBeHidden()
      await expect(bills.getByRole('radio', { name: 'Гости остаются', includeHidden: true })).toBeChecked()
      await expect(shared.getByRole('button', { name: 'Записать оплату', exact: true })).toBeVisible()
      await expect(shared).toContainText('Сначала закройте вызов')
    } else {
      await expect(bills.getByRole('radio', { name: 'Гости остаются' })).toBeChecked()
      if (leaving || scenario === 'release conflict') {
        await leave.check()
        await expect(shared.getByRole('button', { name: 'Записать оплату и освободить стол' })).toBeVisible()
        if (scenario === 'departure') await screenshot('checkout')
      }
    }
    await shared.getByRole('button', { name: /Записать оплату/ }).click()
    if (scenario === 'lost payment') {
      await expect(bills).toContainText('Результат операции неизвестен')
      await bills.getByRole('button', { name: 'Проверить результат операции' }).click()
      await expect(shared).toContainText('Оплачен · закрыт')
      expect(commands[2]).toEqual(commands[1])
      expect(payments).toHaveLength(1)
      expect(closes).toHaveLength(0)
      return
    }
    const done = bills.getByRole('button', { name: 'Гости ушли', exact: true })
    if (!leaving) {
      await expect(bills).toContainText('Все счета оплачены · гости остаются')
      await expect(bills.getByRole('button', { name: 'Записать оплату' })).toHaveCount(0)
      if (scenario === 'release conflict') {
        await expect(page.getByText(/Оплата записана.*Заказ завершён/)).toBeVisible()
        expect(releaseAttempts).toBe(1)
      } else expect(closes).toEqual([])
      if (scenario === 'unresolved call') {
        await expect(bills).toContainText('Сначала закройте вызов')
        await expect(page.getByRole('link', { name: 'Открыть вызов №8' })).toBeVisible()
        await expect(done).toHaveCount(0)
        await screenshot('blocked')
        return
      }
      if (scenario === 'moved') {
        // A closed order predating seating may have no historical table.
        visit.activeOrderId = null
        visit.latestClosedOrderId = 71
        orderTableId = null
        await page.reload()
        await expect(done).toBeVisible()
      }
      page.once('dialog', dialog => dialog.accept())
      await done.click()
    }
    await expect(page.getByRole('heading', { name: 'Обслуживание завершено' })).toBeVisible()
    await expect(page.locator('.table-receipt')).toContainText('Свободен сейчас')
    await expect(page.getByRole('link', { name: 'История обслуживания' })).toHaveAttribute('href', /orders\/71/)
    if (scenario === 'departure') await screenshot('done')
    if (scenario === 'lost release' || staff) {
      await expect(page).not.toHaveURL(/confirmedSeat=|savedOrderId=|workVisitId=/)
      await page.reload()
      await expect(page.getByRole('link', { name: 'Посадить гостей', exact: true })).toBeVisible()
    }
    expect(closes).toEqual(scenario === 'moved' ? [] : [{ expectedBatchIds: [81], expectedSessionId: 98 }])
    expect(releaseAttempts).toBe(scenario === 'release conflict' ? 2 : 1)
    expect(commands.map(c => c.action)).toEqual(['FREEZE_TAB','PAY'])
    expect(payments).toMatchObject([{ tabId: 31, amountMinor: staff ? 45000 : 120000, method: 'CASH' }])
    return
  }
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
  const checkout = bills.getByRole('button', { name: 'Рассчитать', exact: true })
  const more = bills.getByRole('button', { name: 'Другая сумма или способ' })
  await expect(checkout).toBeEnabled()
  await checkout.click()
  await expect(personal.getByRole('button', { name: 'Записать оплату' })).toBeEnabled()
  await personal.getByRole('button', { name: 'Назад к столу' }).click()
  expect(commands).toHaveLength(0)
  batches[0].status = 'delivered'
  lines[0].source = 'MINIAPP'
  await page.getByRole('link', { name: 'Добавить позиции', exact: true }).click()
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
  await page.getByRole('link', { name: 'Добавить позиции', exact: true }).click()
  const target = page.getByRole('combobox', { name: 'Счёт для отправки' })
  await expect(target).toHaveValue('')
  await target.selectOption('34')
  await expect(page.getByText('Счёт: Анна · без Telegram')).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  await screenshot('select-bill')
  await page.getByRole('link', { name: 'К столу' }).click()
  await checkout.click()
  await more.click()
  await expect(personal.getByRole('checkbox', { name: 'Частичная оплата', exact: true })).toHaveCount(0)
  const partialAck = personal.getByRole('checkbox', { name: /Подтверждаю частичную оплату/ })
  const received = personal.getByRole('textbox', { name: 'Получено, ₽' })
  const recordPayment = personal.getByRole('button', { name: 'Записать оплату' })
  await expect(partialAck).toBeHidden()
  // Reduce available height while typing, without pretending to emulate the iOS keyboard.
  await page.setViewportSize({ width: 360, height: 435 })
  await received.focus()
  await received.selectText()
  await received.pressSequentially('710')
  await expect(received).toHaveValue('710')
  for (const element of [received, recordPayment]) {
    await element.evaluate(node => node.scrollIntoView({ block: 'center' }))
    await expect(element).toBeInViewport({ ratio: 0.98 })
    expect(await element.evaluate(node => {
      const box = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })).toBe(true)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await recordPayment.click()
  await expect(partialAck).toHaveAttribute('aria-invalid', 'true')
  expect(commands).toHaveLength(0)
  await expect(bills.getByRole('radio', { name: 'Гости уходят' })).toBeHidden()
  await partialAck.check()
  await received.fill('700')
  await expect(partialAck).not.toBeChecked()
  await partialAck.check()
  await recordPayment.scrollIntoViewIfNeeded()
  await screenshot('partial-payment')
  await personal.getByRole('button', { name: 'Записать оплату' }).click()
  await expect(personal).toContainText('700')
  await expect(personal).toContainText('500')
  await expect(anonymous.getByRole('link', { name: 'Добавить на этот счёт' })).toBeVisible()
  await checkout.click()
  await more.click()
  await personal.getByRole('radio', { name: 'Смешанная' }).check()
  await personal.getByRole('textbox', { name: 'Наличные, ₽' }).fill('200')
  await personal.getByRole('textbox', { name: 'Карта, ₽' }).fill('300')
  await personal.getByRole('button', { name: 'Записать оплату' }).click()
  await expect(personal).toContainText('Оплачен · закрыт')
  await expect(anonymous.getByRole('link', { name: 'Добавить на этот счёт' })).toBeVisible()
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
  await anonymous.getByRole('link', { name: 'Добавить на этот счёт' }).click()
  await page.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  await expect(page.getByText('Счёт: Анна · без Telegram')).toBeVisible()
  await page.getByRole('button', { name: 'Отправить дозаказ' }).scrollIntoViewIfNeeded()
  await screenshot('send')
  await page.getByRole('button', { name: 'Отправить дозаказ' }).click()
  await page.getByRole('button', { name: 'Проверить отправку' }).click()
  await expect(page).toHaveURL(/#\/hall\?work=table&.*savedOrderId=71/)
  await page.getByText('Обработанные позиции', { exact: true }).click()
  await expect(page.locator('.venue-work-order-summary').getByRole('link', { name: /^Первая отправка ·.*Анна · без Telegram/ })).toHaveAttribute('href', /#\/orders\/71\?.*batchId=85$/)
  expect(submissions).toHaveLength(2)
  expect(submissions[0]).toEqual(submissions[1])
  expect(submissions[0]).toMatchObject({ tabId: 34, items: [{ itemId: 21, qty: 1 }] })

  financeReadable = false
  await bills.getByRole('button', { name: 'Обновить счета' }).click()
  await expect(bills).toContainText('Расчётные суммы недоступны')
  await expect(anonymous.getByRole('link', { name: 'Добавить на этот счёт' })).toBeVisible()
  await expect(checkout).toHaveCount(0)
  financeReadable = true
  await bills.getByRole('button', { name: 'Обновить счета' }).click()
  await checkout.click()
  await anonymous.getByRole('radio', { name: 'Карта' }).check()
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
  await expect(checkout).toBeVisible()
  await expect(personal.getByRole('link', { name: 'Добавить на этот счёт' })).toHaveCount(0)
  await checkout.click()
  await expect(personal.locator('.service-due')).toContainText('700 ₽')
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
