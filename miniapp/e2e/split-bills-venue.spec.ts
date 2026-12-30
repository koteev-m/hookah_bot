import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import dashboard from './fixtures/venue-dashboard-http.json' with { type: 'json' }
import accounting from './fixtures/accounting-http.json' with { type: 'json' }
import type { AccountingCommand, AccountingPayment, AccountingTabSettlement } from '../src/shared/api/accounting'
import type { VenueVisitTabDto } from '../src/shared/api/venueDtos'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

for (const scenario of ['accounts', 'departure', 'stay', 'release conflict', 'unresolved call', 'two bills', 'one ready', 'late batch', 'lost payment',
  'lost release', 'moved', 'same names', 'staff first', 'staff draft before QR', 'split cash card', 'split cash transfer', 'split card transfer',
  'split three', 'split previous', 'split partial', 'split retry', 'split invalid', 'split edited elsewhere', 'split late order', 'split recover session',
  'prior balance', 'late balance', 'staff closed shift', 'staff closed report', 'sustained reads', 'other visit', 'staff catalog phone', 'staff catalog 360', 'staff catalog narrow', 'staff catalog wide', 'staff catalog late tabs', 'other partially paid', 'card beside empty bill'] as const) test(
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
  let failRecoveryRead = false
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
  const staff = scenario === 'staff first' || scenario === 'staff draft before QR'
  const oneReady = scenario === 'one ready'
  const catalog = scenario.startsWith('staff catalog')
  const otherPartial = scenario === 'other partially paid'
  const multiple = scenario === 'two bills' || sameNames || oneReady || otherPartial
  const emptyNeighbour = scenario === 'card beside empty bill'
  const leaving = scenario === 'departure' || scenario === 'lost release' || emptyNeighbour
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
  if (catalog) {
    tabs.push({ tabId: 32, type: 'ANONYMOUS', label: 'Анна', status: 'ACTIVE', canAddItems: true })
    if (scenario.endsWith('wide')) await page.setViewportSize({ width: 780, height: 910 })
    if (scenario.endsWith('narrow')) await page.setViewportSize({ width: 320, height: 690 })
    if (scenario.endsWith('360')) await page.setViewportSize({ width: 360, height: 800 })
  } else if (!legacyOrder) {
    const label = sameNames ? 'Компания' : 'Общий счёт 1'
    Object.assign(tabs[0], { type: 'SHARED', label })
    Object.assign(batches[0], { tabDisplayLabel: label, createdAt: '2030-08-10T16:10:00Z',
      items: [item(21, 'Облепиховый чай с мёдом и розмарином', 120000)] })
    if (scenario.startsWith('split ')) {
      lines[0].unitPriceMinor = 100000
      batches[0].items = [item(21, 'Чай', 100000)]
      if (scenario === 'split previous') {
        lines[0].unitPriceMinor = 145000
        batches[0].items = [item(21, 'Чай', 145000)]
        tabs[0].canAddItems = false
        settlements.push({ tabId: 31, payableMinor: 145000, paidMinor: 45000, closed: false, version: 4, lineIds: ['line:81'] })
        payments.push(
          { method: 'CARD', id: 'void', amountMinor: 15000, tabId: 31, recordedAt: seating.startedAt, voidReason: 'Ошибка' },
          { method: 'CASH', id: 'paid', amountMinor: 45000, tabId: 31, recordedAt: seating.startedAt, voidReason: null }
        )
      }
      if (scenario === 'split retry') interruptPayment = true
      if (scenario === 'split invalid' || scenario === 'split card transfer') await page.setViewportSize({ width: 320, height: 700 })
    }
    lines[0].name = batches[0].items[0].name
    if (emptyNeighbour) tabs.push({ tabId: 32, type: 'ANONYMOUS', label: 'Пустой', status: 'ACTIVE', canAddItems: true })
    if (multiple) {
      addSecond('delivered')
      if (otherPartial) {
        tabs[0].canAddItems = false
        settlements.push({ tabId: 31, payableMinor: 120000, paidMinor: 20000, closed: false, version: 2, lineIds: ['line:81'] })
        payments.push({ method: 'CASH', id: 'paid', amountMinor: 20000, tabId: 31, recordedAt: seating.startedAt, voidReason: null })
      }
      if (sameNames) {
        const label = 'Компания · №31'
        tabs.push({ tabId: 33, type: 'ANONYMOUS', label, status: 'ACTIVE', canAddItems: true })
        lines.push({ ...lines[1], id: 'line:91', name: 'Сок', tabId: 33 })
        batches.push({ ...batches[1], batchId: 91, tabId: 33, tabDisplayLabel: label, items: [item(27, 'Сок', 120000)] })
      }
      await page.setViewportSize({ width: 320, height: 690 })
    }
    if (scenario === 'departure' || scenario === 'late batch' || oneReady) batches[0].status = 'new'
    if (scenario === 'lost payment') interruptPayment = true
    if (staff) {
      tabs.length = 0
      visit.activeOrderId = null
    }
  }
  const prior = scenario === 'prior balance' || scenario === 'late balance'
  if (prior) visit.latestClosedOrderId = 65
  let repaid = false
  const previousSale = () => {
    const corrected = !repaid && (scenario !== 'late balance' || payments.length > 0)
    return {
      ...accounting.created.sales[0], id: 'order:65', orderId: 65, tableId: 12, orderClosed: true,
      source: 'MINIAPP', issue: null, version: corrected ? 3 : 2,
      lines: [{ ...lines[0], id: 'line:65', tabId: 20, unitPriceMinor: 30000 }],
      payments: [{ id: 'old', method: 'CARD', amountMinor: 30000, recordedAt: seating.startedAt,
        tabId: 20, voidReason: corrected ? 'Исправление' : null }],
      tabSettlements: [{ tabId: 20, payableMinor: 30000, paidMinor: corrected ? 0 : 30000,
        closed: !corrected, version: corrected ? 3 : 2, lineIds: ['line:65'] }]
    }
  }
  const staffView = scenario === 'staff closed shift' || scenario === 'staff closed report'
  let closedShift = false
  let historicalReads = 0
  const live = scenario === 'accounts' || scenario === 'prior balance' || scenario === 'sustained reads' || staffView
  let signal = 0
  let advance: (() => void) | undefined
  const push = () => { signal++; advance?.() }
  const report = () => ({
    ...accounting.created, shiftId: 11, sales: [{
      ...accounting.created.sales[0], id: 'order:71', orderId: 71, displayNumber: 1, tableId: 12,
      source: 'MINIAPP', orderClosed: visit.activeOrderId == null, issue: null, version: 0,
      lines: legacyOrder ? lines.map(line => ({ ...line, tabId: null })) : lines, payments, tabSettlements: settlements
    }, ...(prior || scenario === 'other visit' ? [previousSale()] : [])]
  })
  await page.addInitScript(({ userId, dark, desktop }) => {
    const listeners = new Map<string,Set<() => void>>()
    Object.assign(window, { Telegram: { WebApp: {
      ...(desktop ? { platform: 'tdesktop' } : {}),
      initData: 'synthetic', initDataUnsafe: { user: { id: userId } }, colorScheme: dark ? 'dark' : 'light',
      themeParams: {}, ready() {}, expand() {}, BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
      onEvent(name: string, fn: () => void) {
        if (!listeners.has(name)) listeners.set(name,new Set())
        listeners.get(name)?.add(fn)
      },
      offEvent(name: string, fn: () => void) { listeners.get(name)?.delete(fn) }
    } }, staffRecoveryEvent: (name: string) => [...(listeners.get(name) ?? [])].forEach(fn=>fn()) })
  }, { userId: dashboard.userId, dark: info.project.name === 'webkit', desktop: scenario.endsWith('wide') })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname === '/api/auth/telegram') {
      const now = Math.floor(Date.now() / 1000)
      return route.fulfill({ json: {
        token: 'synthetic', user: { telegramUserId: dashboard.userId }, expiresAtEpochSeconds: now + 3600,
        ...(scenario === 'split recover session' || staffView ? { staffSessionSupported: true, staffSession: {
          token: 'synthetic-work', userId: dashboard.userId, sessionId: '50000000-0000-4000-8000-000000000001',
          expiresAtEpochSeconds: now + 600, absoluteExpiresAtEpochSeconds: now + 86400,
          refreshToken: request.postDataJSON().staffInitialProof, monitorOnly: false
        } } : {})
      } })
    }
    if (pathname === '/api/platform/me') return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
    if (pathname === '/api/guest/table/restore') return route.fulfill({ json: { visitProtocol: 1, context: null } })
    if (pathname === '/api/venue/me') return route.fulfill({ json: { userId: dashboard.userId, venues: [
      { venueId: 1, venueName: 'Микс', venueCity: 'Москва', role: staffView ? 'STAFF' : 'OWNER', venueStatus: 'PUBLISHED', permissions: dashboard.permissions }
    ] } })
    if (pathname === '/api/venue/1/order-changes' && live) {
      if (request.headers()['x-order-revision'] === String(signal).repeat(64)) {
        await new Promise<void>(resolve => { advance = resolve })
      }
      return route.fulfill({ json: { revision: String(signal).repeat(64) } })
    }
    const headers = live ? { 'X-Order-Revision': String(signal).repeat(64) } : undefined
    if (pathname === '/api/venue/1/dashboard') return route.fulfill({ headers, json: { ...dashboard, role: staffView ? 'STAFF' : dashboard.role, attention: [], attentionTotalAtLeast: 0, activeOrders: 1, occupiedTables: 1 } })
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
    if (pathname === '/api/venue/menu' && catalog) {
      const names = ['Чай', 'Кофе', 'Напитки', 'Десерты', 'Закуски']
      const drinks = ['Морс', 'Чай', 'Лимонад', 'Вода', 'Зелёный чай', 'Эспрессо', 'Какао', 'Матча', 'Сок', 'Капучино', 'Латте', 'Американо', 'Эрл Грей', 'Масала']
      return route.fulfill({ json: { categories: names.map((name, i) => ({
        id: i + 1, name, items: Array.from({ length: 20 }, (_, n) => ({
          id: 101 + i * 20 + n, name: i === 0 && n === 0 ? 'Ассам' : i === 2 && drinks[n] ? drinks[n] : `${name} №${n + 1}`,
          priceMinor: i === 2 && n === 1 ? 45000 : 20000, currency: 'RUB', isAvailable: true, options: []
        }))
      })) } })
    }
    if (pathname === '/api/venue/menu') return route.fulfill({ json: { categories: [
      { id: 1, name: 'Напитки', items: [{ id: 21, name: 'Чай', currency: 'RUB', priceMinor: 45000, isAvailable: true, options: [] }] }
    ] } })
    if (pathname === '/api/venue/visits/42/order-submissions') {
      submissions.push(request.postDataJSON())
      if (catalog) {
        if (scenario.endsWith('wide') && submissions.length === 1) return route.abort()
        if (submissions.length === (scenario.endsWith('wide') ? 2 : 1)) {
          tabs[0].canAddItems = false
          return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Счёт изменился.' } } })
        }
        throw Error('Unexpected retry to a different bill')
      }
      if (staff) {
        expect(request.postDataJSON()).toEqual({ requestId: expect.any(String), openTableBillForSession: 98, items: [{ itemId: 21, qty: 1 }] })
        expect(tabs).toHaveLength(0)
        visit.activeOrderId = 71
        tabs.push({ tabId: 31, type: 'ANONYMOUS', label: 'Стол', status: 'ACTIVE', canAddItems: true })
        Object.assign(batches[0], { source: 'STAFF', status: 'accepted', tabDisplayLabel: 'Стол', items: [item(21, 'Чай', 45000)] })
        Object.assign(lines[0], { name: 'Чай', source: 'STAFF', unitPriceMinor: 45000 })
        return route.fulfill({ json: { orderId: 71, batchId: 81 } })
      }
      if (submissions.length === 1) return route.abort()
      batches.push({ ...batches[0], batchId: 85, tabId: 34, status: 'accepted', tabDisplayLabel: 'Анна · без Telegram', source: 'STAFF', items: [item(21, 'Чай', 45000)] })
      lines.push({ ...lines[0], id: 'line:85', source: 'STAFF', tabId: 34, unitPriceMinor: 45000 })
      return route.fulfill({ json: { orderId: 71, batchId: 85 } })
    }
    if (pathname === '/api/venue/orders/72') return route.fulfill({ json: { order: {
      orderId: 72, venueId: 1, tableId: 12, accountingShiftId: 11, batches: [], bill: { currency: 'RUB', finalPayableTotalMinor: 0 }
    } } })
    if (pathname === '/api/venue/orders/71') return route.fulfill({ json: { order: {
      orderId: 71, venueId: 1, tableId: orderTableId, tableNumber: orderTableId ? '104' : null, tableLabel: orderTableId ? '104' : null, displayNumber: 1,
      accountingShiftId: 11, accountingShiftClosed: closedShift, supportsBatchActions: true, status: visit.activeOrderId == null ? 'closed' : batches[0].status, createdAt: seating.startedAt, updatedAt: seating.startedAt,
      batches: legacyOrder ? batches.map(batch => ({ ...batch, tabId: null })) : batches,
      bill: { currency: 'RUB', grossTotalMinor: lines.reduce((sum, line) => sum + line.unitPriceMinor, 0), manualDiscountTotalMinor: 0, promoDiscountTotalMinor: 0,
        loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: lines.reduce((sum, line) => sum + line.unitPriceMinor, 0), promoDiscounts: [], loyaltyDiscounts: [], excludedItems: [] }
    } } })
    if (staffView && pathname === '/api/venue/1/accounting') {
      await initialAccounting
      return route.fulfill({ json: { current: closedShift ? null : report(), history: [] } })
    }
    if (pathname === '/api/venue/1/accounting/11') {
      historicalReads++
      await initialAccounting
      if (failRecoveryRead) {
        failRecoveryRead = false
        return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_UNAVAILABLE' } } })
      }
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
      if (scenario === 'split edited elsewhere' && command.action === 'FREEZE_TAB') {
        lines[0].unitPriceMinor = 90000
        batches[0].items = [item(21, 'Чай', 90000)]
        return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Состав изменился' } } })
      }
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
      if (scenario === 'split late order' && command.action === 'PAY_SPLIT') addSecond('new')
      if (interruptPayment && (command.action === 'PAY' || command.action === 'PAY_SPLIT')) { interruptPayment = false; return route.abort() }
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
    const send = page.getByRole('button', { name: 'Добавить в заказ · 450 ₽', exact: true })
    await expect(send).toBeEnabled()
    if (scenario === 'staff draft before QR') {
      await page.reload()
      await expect(page.getByText('Счёт «Стол» откроется при отправке.')).toBeVisible()
      await expect(send).toBeEnabled()
      tabs.push({ tabId: 31, type: 'PERSONAL', label: 'Личный счёт 1', status: 'ACTIVE', canAddItems: true })
      await page.reload()
      const select = page.getByLabel('Счёт для отправки')
      await expect(select).toHaveValue('')
      await expect(send).toBeDisabled()
      await select.selectOption('31')
      await expect(page.locator('.venue-staff-basket')).toContainText('Личный счёт 1')
      await expect(send).toBeEnabled()
      expect(submissions).toEqual([])
      return
    }
    await send.click()
  }
  const bills = page.getByRole('region', { name: 'Счета посещения' })
  const personal = bills.getByRole('article', { name: 'Личный счёт 1' })
  const legacyCheckout = page.getByRole('link', { name: 'К расчёту', exact: true })
  await expect(page.getByRole('link', { name: 'Подробности заказа' })).toBeVisible()
  await expect(legacyCheckout).toBeHidden()
  releaseInitialAccounting()
  if (staffView) {
    await expect(bills).toContainText('1 200 ₽')
    visit.activeOrderId = null
    visit.latestClosedOrderId = 71
    closedShift = true
    financeReadable = false
    push()
    await expect(bills).toContainText('Кассовая смена закрыта.')
    await expect(bills).not.toContainText('1 200 ₽')
    const direct = scenario === 'staff closed report'
    if (direct) await page.evaluate(() => { location.hash = '#/accounting?av=1&shift=11' })
    const message = page.getByText(direct ? /Эта смена недоступна/ : /Кассовая смена закрыта\./).first()
    await expect(message).toBeVisible()
    const notice = page.locator('.venue-staff-session-notice')
    await page.evaluate(() => (window as any).staffRecoveryEvent('deactivated'))
    await expect(notice).toBeVisible()
    const fresh = page.waitForResponse(response =>
      new URL(response.url()).pathname === (direct ? '/api/venue/1/accounting' : '/api/venue/orders/71'))
    await page.evaluate(() => (window as any).staffRecoveryEvent('activated'))
    expect((await fresh).ok()).toBe(true)
    await expect(notice).toBeHidden()
    await expect(message).toBeVisible()
    await expect(page.getByRole('button', { name: 'Записать оплату' })).toHaveCount(0)
    await expect(page.locator('.venue-owner-nav')).toBeVisible()
    expect(historicalReads).toBe(0)
    expect(commands).toEqual([])
    return
  }
  if (scenario === 'sustained reads') {
    const checkout = bills.getByRole('button', { name: 'Рассчитать', exact: true })
    await expect(checkout).toBeEnabled()
    await checkout.click()
    await bills.getByRole('radio', { name: 'Гости остаются' }).check()
    const pay = bills.getByRole('button', { name: 'Записать оплату', exact: true })
    await expect(pay).toBeEnabled()
    let resume!: () => void
    const hold = new Promise<void>(resolve => { resume = resolve })
    let active = 0
    await page.route('**/api/venue/1/accounting/11', async route => {
      ++active
      await hold
      await route.fallback()
    }, { times: 1 })
    try {
      push()
      await expect.poll(() => active).toBe(1)
      const hall = page.waitForResponse(r => new URL(r.url()).pathname === '/api/venue/1/hall')
      push()
      await hall
      await pay.click()
      await expect(bills).toContainText('действие не отправлено')
      expect(commands).toHaveLength(0)
    } finally {
      failRecoveryRead = true
      resume()
    }
    await expect(bills).toContainText('Расчёт приостановлен до обновления.')
    await expect(bills).not.toContainText('Расчёт приостановлен до обновления.')
    await expect(pay).toBeEnabled()
    expect(commands).toHaveLength(0)
    await pay.click()
    await expect.poll(() => commands.map(c => c.action)).toEqual(['FREEZE_TAB', 'PAY'])
    expect(payments).toHaveLength(1)
    return
  }
  if (catalog) {
    const select = page.getByRole('combobox', { name: 'Счёт для отправки' })
    const add = page.getByRole('link', { name: 'Добавить позиции', exact: true })
    const item = (name: string) => page.getByRole('button', { name, exact: true })
    const basket = page.locator('.venue-staff-basket')
    const send = basket.locator('button.button')
    const search = page.getByLabel('Найти в меню')
    const products = page.locator('.venue-staff-products article')
    if (scenario === 'staff catalog late tabs') {
      tabs[1].canAddItems = false
      let release!: () => void
      const delay = new Promise<void>(resolve => { release = resolve })
      await page.route('**/api/venue/visits/42/tabs?venueId=1', async route => {
        await delay
        await route.fallback()
      }, { times: 1 })
      try {
        await add.click()
        await item('Чай').click()
        await item('Добавить: Ассам').click()
        await expect(basket).toContainText('Ассам × 1')
        await expect(send).toBeDisabled()
      } finally { release() }
      await expect(basket).toContainText('Личный счёт 1')
      await expect(send).toBeEnabled()
      tabs[0].canAddItems = false
      tabs[1].canAddItems = true
      await page.reload()
      await expect(basket).toContainText('Ассам × 1')
      await expect(select).toHaveValue('')
      await expect(basket).not.toContainText('Анна')
      await expect(send).toBeDisabled()
      await select.selectOption('32')
      await expect(basket).toContainText('Анна')
      await expect(send).toBeEnabled()
      expect(submissions).toHaveLength(0)
      return
    }
    await add.click()
    await expect(select).toHaveValue('')
    await expect(send).toBeDisabled()
    await select.selectOption('32')
    await page.getByRole('link', { name: 'К столу' }).click()
    await add.click()
    await expect(select).toHaveValue('')
    await item('Чай').click()
    await item('Добавить: Ассам').click()
    await page.reload()
    await expect(basket).toContainText('Ассам × 1')
    await expect(select).toHaveValue('')
    await expect(send).toBeDisabled()
    await item('Состав · 1').click()
    await item('Убрать').click()
    await expect(basket).toBeHidden()
    await select.selectOption('32')
    const recover = scenario.endsWith('wide')
    if (recover) {
      await item('Чай').click()
      await item('Добавить: Ассам').click()
      await expect(basket).toContainText('Анна')
    }
    await page.getByRole('link', { name: 'К столу' }).click()
    await personal.getByRole('link', { name: 'Добавить на этот счёт' }).click()
    await expect(page.getByText('Счёт: Личный счёт 1', { exact: true })).toBeVisible()
    await expect(select).toHaveCount(0)
    await expect(item('Всё меню')).toBeVisible()
    await expect(products).toHaveCount(0)
    const size = scenario.replaceAll(' ', '-')
    await screenshot(size + '-sections')
    await item('Напитки').click()
    await screenshot(size + '-before')
    await item('Добавить: Чай').click()
    await expect(item('Добавить: Чай')).toHaveCount(0)
    await expect(item('Увеличить количество: Чай')).toBeVisible()
    await expect(send).toHaveText('Добавить в заказ · 450 ₽')
    await expect(send).toBeInViewport()
    await expect(page.getByRole('button', { name: /^К отправке/ })).toHaveCount(0)
    await expect(page.locator('.venue-staff-basket .button')).toHaveCount(1)
    await screenshot(size + '-after')
    await item('Уменьшить количество: Чай').click()
    await expect(basket).toBeHidden()
    await item('К разделам меню').click()
    await item('Всё меню').click()
    await expect(products).toHaveCount(100)
    const middle = products.nth(49)
    await middle.evaluate(row => row.scrollIntoView({ block: 'center' }))
    const y = await page.evaluate(() => scrollY)
    expect(y).toBeGreaterThan(500)
    await middle.getByRole('button', { name: /^Добавить:/ }).click()
    await expect(send).toBeInViewport()
    await expect(send).toHaveText('Добавить в заказ · 200 ₽')
    await middle.getByRole('button', { name: /^Увеличить/ }).click()
    await expect(send).toHaveText('Добавить в заказ · 400 ₽')
    expect(Math.abs(await page.evaluate(() => scrollY) - y)).toBeLessThan(3)
    await screenshot(size + '-long')
    if (recover) {
      await page.setViewportSize({ width: 844, height: 390 })
      await middle.evaluate(row => row.scrollIntoView({ block: 'center' }))
      await expect(send).toBeInViewport({ ratio: .99 })
      await item('Состав · 2').click()
      await expect(send).toBeInViewport({ ratio: .99 })
      await screenshot(size + '-landscape')
      await item('Состав · 2').click()
      await page.setViewportSize({ width: 780, height: 910 })
    }
    await middle.getByRole('button', { name: /^Уменьшить/ }).click()
    await middle.getByRole('button', { name: /^Уменьшить/ }).click()
    await expect(basket).toBeHidden()
    await item('К разделам меню').click()
    await item('Чай').click()
    await expect(products).toHaveCount(20)
    await item('Добавить: Ассам').click()
    await expect(item('Добавить: Ассам')).toHaveCount(0)
    await expect(item('Увеличить количество: Ассам')).toBeVisible()
    await expect(send).toBeInViewport()
    await search.fill('морс')
    if (scenario.endsWith('narrow')) {
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--tg-content-safe-area-inset-bottom', '26px')
        Object.defineProperty(visualViewport!, 'height', { configurable: true, value: innerHeight - 240 })
        visualViewport!.dispatchEvent(new Event('resize'))
      })
      await expect(basket).toHaveCSS('position', 'static')
      await expect(search).toBeInViewport()
      await search.blur()
      await page.evaluate(() => {
        Reflect.deleteProperty(visualViewport!, 'height')
        visualViewport!.dispatchEvent(new Event('resize'))
      })
      await expect(basket).toHaveCSS('position', 'sticky')
      expect(await send.evaluate(button => innerHeight - button.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(26)
    }
    await expect(products).toHaveCount(1)
    await item('Добавить: Морс').click()
    await expect(basket).toContainText('Морс × 1')
    await expect(basket).toContainText('Ассам × 1')
    await expect(basket).toContainText('Стол №104 · Личный счёт 1')
    await expect(send).toHaveText('Добавить в заказ · 400 ₽')
    await expect(search).toHaveValue('морс')
    await expect(products).toHaveCount(1)
    await item('К разделам меню').click()
    await item('Десерты').click()
    await item('Состав · 2').click()
    await basket.getByRole('button', { name: 'Увеличить количество: Ассам' }).click()
    await expect(send).toHaveText('Добавить в заказ · 600 ₽')
    await basket.getByRole('button', { name: 'Уменьшить количество: Ассам' }).click()
    await expect(send).toHaveText('Добавить в заказ · 400 ₽')
    expect(submissions).toHaveLength(0)
    await expect(send).toBeInViewport()
    await screenshot(size + '-review')
    await page.reload()
    await expect(basket).toContainText('Личный счёт 1')
    await expect(basket).toContainText('Морс × 1')
    await expect(send).toBeEnabled()
    if (recover) await send.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
    else await send.click()
    if (recover) {
      await expect(item('Проверить отправку')).toBeEnabled()
      await page.getByRole('link', { name: 'К столу' }).click()
      await add.click()
      await item('Проверить отправку').click()
      await expect(item('Всё меню')).toBeVisible()
      expect(submissions[1]).toEqual(submissions[0])
    }
    await expect(page.getByText(/Этот счёт недоступен для добавления/)).toBeVisible()
    await expect(send).toBeDisabled()
    await expect(select).toHaveCount(0)
    await expect(basket).toContainText('Морс × 1')
    expect(submissions).toHaveLength(recover ? 2 : 1)
    expect(submissions[0]).toEqual({ requestId: expect.any(String), tabId: 31, items: [{ itemId: 101, qty: 1 }, { itemId: 141, qty: 1 }] })
    await page.getByRole('link', { name: 'К столу' }).click()
    await add.click()
    await expect(page.getByText('Счёт: Анна', { exact: true })).toBeVisible()
    await expect(basket).not.toContainText('Морс')
    if (recover) {
      await expect(basket).toContainText('Ассам × 1')
      await expect(basket).toContainText('Анна')
      await expect(send).toBeEnabled()
    } else await expect(send).toBeDisabled()
    await page.goto(page.url() + '&tabId=invalid')
    await expect(page.getByText(/Не удалось определить счёт/)).toBeVisible()
    await expect(send).toHaveCount(0)
    return
  }
  if (scenario !== 'accounts') {
    const calculate = bills.getByRole('button', { name: 'Рассчитать', exact: true })
    const shared = bills.getByRole('article', { name: staff ? 'Стол' : sameNames ? '№31 · Компания' : 'Общий счёт 1', exact: true })
    const total = staff ? '450 ₽' : scenario.startsWith('split ') ? '1 000 ₽' : '1 200 ₽'
    const batch = page.locator('[data-batch-id="81"]')
    if (staff || scenario === 'departure' || scenario === 'late batch') {
      if (staff) {
        await expect(batch.getByRole('button', { name: 'Принять', exact: true })).toHaveCount(0)
        expect(actions).toEqual([])
      } else {
        await expect(batch).toContainText('Новые позиции')
        await expect(shared).toContainText('Для расчёта примите и выдайте позиции.')
        await expect(calculate).toHaveCount(0)
        await expect(batch.getByRole('button', { name: 'Принять', exact: true })).toBeInViewport({ ratio: 0.98 })
        if (scenario === 'departure') await screenshot('new')
        if (scenario === 'late batch') addSecond('new')
        await batch.getByRole('button', { name: 'Принять', exact: true }).click()
      }
      await expect(batch).toContainText('К выдаче')
      await expect(shared).toContainText('Для расчёта выдайте позиции.')
      await expect(calculate).toHaveCount(0)
      expect(commands).toEqual([])
      if (scenario === 'departure') await screenshot('issue')
      await batch.getByRole('button', { name: 'Выдать', exact: true }).click()
      await expect(batch).toContainText('Выдано')
      await expect(calculate).toBeInViewport({ ratio: 0.98 })
      expect(actions).toEqual([
        ...(staff ? [] : [{ batchId: 81, expectedTabId: 31, expectedStatus: 'new', nextStatus: 'accepted' }]),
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
      } else if (oneReady) {
        await expect(shared).toContainText('Для расчёта примите и выдайте позиции.')
        await expect(shared.getByRole('button', { name: 'Рассчитать' })).toHaveCount(0)
        await expect(bills.getByRole('button', { name: 'Рассчитать' })).toHaveCount(1)
        await screenshot('one-ready')
      } else await screenshot('choice')
      await bills.getByRole('article', { name: sameNames ? '№32 · Компания' : 'Анна · без Telegram' }).getByRole('button', { name: 'Рассчитать' }).click()
      await expect(title).toBeVisible()
      await expect(bills.getByText('Выберите счёт', { exact: true })).toHaveCount(0)
      await expect(bills.locator('.service-due')).toContainText(sameNames ? '1 200 ₽' : '450 ₽')
      await expect(bills).toContainText('Лимонад')
      await bills.getByRole('radio', { name: 'Карта', exact: true }).check()
      await expect(bills.getByRole('radio', { name: /Гости (уходят|остаются)/, includeHidden: true })).toHaveCount(0)
      await expect(bills).toContainText('Стол останется занят.')
      await expect(bills).toContainText(oneReady ? 'Обработайте и выдайте оставшиеся позиции.'
        : sameNames ? 'По остальным счетам осталось 2 400 ₽' : otherPartial ? 'По другому счёту осталось 1 000 ₽' : 'По другому счёту осталось 1 200 ₽')
      if (otherPartial) {
        await page.setViewportSize({ width: 390, height: 844 })
        await bills.evaluate(section => section.scrollIntoView({ block: 'start' }))
        await screenshot('another-unpaid')
      }
      expect(commands).toEqual([])
      await bills.getByRole('button', { name: 'Записать оплату' }).click()
      await expect(shared).toContainText(total)
      await expect(bills).toContainText(sameNames ? 'Оплата записана · 1 200 ₽ · №32 · Компания'
        : 'Оплата записана · 450 ₽ · Анна · без Telegram')
      expect(payments.filter(p => p.tabId === 32)).toMatchObject([{ tabId: 32, method: 'CARD', amountMinor: sameNames ? 120000 : 45000 }])
      expect(payments.filter(p => p.tabId === 31)).toHaveLength(otherPartial ? 1 : 0)
      expect(releaseAttempts).toBe(0)
      expect(closes).toEqual([])
      return
    }
    await expect(shared.locator('.service-due')).toContainText(total)
    await expect(shared.getByText('Запишите только полученные деньги. Без списания, сверки с банком и чека.')).toBeVisible()
    await expect(shared).toContainText(lines[0].name)
    expect(commands).toEqual([])
    const leave = bills.getByRole('radio', { name: 'Гости уходят' })
    if (emptyNeighbour) {
      await expect(leave).toBeChecked()
      await shared.getByRole('radio', { name: 'Карта', exact: true }).check()
      await expect(leave).toBeChecked()
      await expect(shared).not.toContainText('Стол останется занят.')
      expect(commands).toEqual([])
    }
    if (prior || scenario === 'other visit') {
      if (scenario === 'prior balance') {
        await expect(leave).toBeDisabled()
        await expect(shared).toContainText('другой заказ с незавершённым расчётом')
        // Only the previous order for this visit changes. A different tab's
        // payment can unblock leaving and a correction can block it again.
        repaid = true
        push()
        await expect(leave).toBeEnabled()
        await expect(shared).not.toContainText('другой заказ с незавершённым расчётом')
        repaid = false
        push()
        await expect(leave).toBeDisabled()
        await expect(shared).toContainText('другой заказ с незавершённым расчётом')
        expect(commands).toEqual([])
        await shared.getByRole('button', { name: 'Записать оплату', exact: true }).click()
      } else {
        await expect(leave).toBeChecked()
        await shared.getByRole('button', { name: 'Записать оплату и освободить стол' }).click()
      }
      if (prior) {
        await expect(shared).toContainText('Оплачен · закрыт')
        const link = bills.getByRole('link', { name: 'Проверить расчёт в учёте смены' })
        await expect(link).toHaveAttribute('href', /#\/accounting\?.*hallVisitId=42.*av=1&shift=11&sale=order%3A65/)
        await expect(bills).not.toContainText('Все счета оплачены')
        await expect(bills.getByRole('button', { name: 'Гости ушли' })).toHaveCount(0)
      } else await expect(page.getByRole('heading', { name: 'Обслуживание завершено' })).toBeVisible()
      expect(commands.map(command => command.action)).toEqual(['FREEZE_TAB', 'PAY'])
      expect(payments).toHaveLength(1)
      expect(closes).toHaveLength(prior ? 0 : 1)
      expect(releaseAttempts).toBe(prior ? 0 : 1)
      return
    }
    if (scenario.startsWith('split ')) {
      const radio = (name: string) => shared.getByRole('radio', { name, exact: true })
      const stay = radio('Гости остаются')
      const field = (name: string) => shared.getByLabel(name + ', ₽', { exact: true })
      const cash = field('Наличные'), card = field('Карта'), transfer = field('Перевод')
      const send = shared.getByRole('button', { name: /^Записать оплату/ })
      const finish = 'Записать оплату и освободить стол'
      await expect(leave).toBeChecked()
      await expect(send).toHaveText(finish)
      await stay.check()
      await radio('Карта').check()
      await expect(stay).toBeChecked()
      await radio('Перевод').check()
      await expect(stay).toBeChecked()
      await leave.check()
      await radio('Смешанная').check()
      for (const input of [cash, card, transfer]) await expect(input).toBeVisible()
      await expect(shared.getByRole('group', { name: 'После оплаты' })).toBeVisible()
      await expect(leave).toBeDisabled()
      await expect(send).toBeDisabled()
      if (scenario === 'split invalid' || scenario === 'split cash card') {
        for (const input of [cash, card, transfer]) {
          await input.fill('9999999999,99')
          await expect(input).toHaveAttribute('inputmode', 'decimal')
          await expect(input).toHaveValue('9999999999,99')
          const field = await input.evaluate(el => ({
            inset: parseFloat(getComputedStyle(el).paddingRight), overflow: el.scrollWidth - el.clientWidth
          }))
          expect(field.inset).toBeGreaterThanOrEqual(8)
          expect(field.overflow).toBeLessThanOrEqual(1)
          await input.fill('')
        }
      }
      await cash.fill('500')
      await card.fill('500')
      await transfer.fill('0')
      if (scenario === 'split recover session') {
        failRecoveryRead = true
        const failed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/venue/1/accounting/11' && response.status() === 503)
        await page.evaluate(() => { (window as any).staffRecoveryEvent('deactivated'); (window as any).staffRecoveryEvent('activated') })
        await failed
        await expect(page.locator('.venue-staff-session-notice')).toBeVisible()
        await expect(cash).toHaveValue('500')
        await expect(card).toHaveValue('500')
        await expect(transfer).toHaveValue('0')
        expect(commands).toHaveLength(0)
        await expect(page.locator('.venue-staff-session-notice')).toBeHidden({ timeout: 12000 })
        await expect(radio('Смешанная')).toBeChecked()
        await expect(cash).toHaveValue('500')
        await expect(card).toHaveValue('500')
        await expect(transfer).toHaveValue('0')
      }
      await expect(leave).toBeChecked()
      await expect(send).toHaveText(finish)
      if (scenario === 'split invalid') {
        for (const text of ['-100', '0,009', '3.', 'abc']) {
          await transfer.fill(text)
          await expect(transfer).toHaveAttribute('aria-invalid', 'true')
          await expect(send).toBeDisabled()
          await expect(leave).toBeDisabled()
        }
        await transfer.fill('0,01')
        await expect(shared).toContainText('Превышение')
        await expect(shared.locator('.accounting-payment-total')).toContainText('0,01 ₽')
        await expect(send).toBeDisabled()
        await transfer.fill('0.00')
        await card.fill('')
        await cash.fill('1000')
        await expect(shared).toContainText('минимум два')
        await expect(send).toBeDisabled()
        await screenshot('one-method-320')
        expect(commands).toEqual([])
        return
      }
      if (scenario === 'split cash transfer') {
        await card.fill('')
        await transfer.fill('500')
      } else if (scenario === 'split card transfer') {
        await cash.fill('0.00')
        await card.fill('499,99')
        await transfer.fill('500.01')
      } else if (scenario === 'split three') {
        await card.fill('300')
        await transfer.fill('200')
      } else if (scenario === 'split partial') {
        await card.fill('250')
        await expect(shared.locator('.accounting-payment-preview dd').last()).toContainText('250,00')
        await expect(send).toHaveText('Записать оплату')
        await expect(leave).toBeDisabled()
        await send.click()
        expect(commands).toHaveLength(0)
        await shared.getByRole('checkbox', { name: /Подтверждаю частичную оплату/ }).check()
      } else if (scenario === 'split cash card') {
        await stay.check()
        await radio('Наличные').check()
        await shared.getByRole('button', { name: 'Другая сумма' }).click()
        await shared.getByLabel('Получено, ₽').fill('345')
        await radio('Смешанная').check()
        await expect(stay).toBeChecked()
        await expect(card).toHaveValue('500')
        await radio('Наличные').check()
        await expect(shared.getByLabel('Получено, ₽')).toHaveValue('345')
        await radio('Смешанная').check()
        await shared.getByRole('button', { name: 'Назад к столу' }).click()
        await calculate.click()
        await expect(stay).toBeChecked()
        await expect(cash).toHaveValue('500')
        await expect(card).toHaveValue('500')
        await expect(transfer).toHaveValue('0')
        await leave.check()
      }
      const partial = scenario === 'split partial'
      if (!partial) {
        await expect(leave).toBeChecked()
        await expect(send).toHaveText(finish)
      }
      await transfer.blur()
      await bills.evaluate(node => node.scrollIntoView({ block: 'start' }))
      await screenshot(scenario.replaceAll(' ', '-'))
      await send.click()
      if (scenario === 'split edited elsewhere') {
        await expect(bills).toContainText('Состав изменился')
        await calculate.click()
        await expect(shared.locator('.service-due')).toContainText('900 ₽')
        await radio('Смешанная').check()
        await expect(cash).toHaveValue('')
        expect(commands.map(c => c.action)).toEqual(['FREEZE_TAB'])
        expect(payments).toEqual([])
        return
      }
      if (scenario === 'split retry') {
        await expect(bills).toContainText('Результат операции неизвестен')
        await bills.getByRole('button', { name: 'Проверить результат операции' }).click()
        await expect(shared).toContainText('Оплачен · закрыт')
        expect(commands[2]).toEqual(commands[1])
        expect(commands).toHaveLength(3)
        await expect(send).toHaveCount(0)
      } else if (partial || scenario === 'split late order') {
        await expect(bills).toContainText(partial ? 'Осталось 250 ₽' : 'Проверьте другие счета')
        await expect(shared).toContainText(partial ? 'Расчёт начат' : 'Оплачен · закрыт')
        if (partial) expect(commands[1].acknowledgePartial).toBe(true)
      } else {
        await expect(page.getByRole('heading', { name: 'Обслуживание завершено' })).toBeVisible()
        await expect(page.locator('.table-receipt')).toContainText('Свободен сейчас')
        await screenshot('finished-' + scenario.split(' ').slice(1).join('-'))
      }
      const expected = scenario === 'split cash transfer' ? { CASH: 50000, TRANSFER: 50000 }
        : scenario === 'split card transfer' ? { CARD: 49999, TRANSFER: 50001 }
          : scenario === 'split three' ? { CASH: 50000, CARD: 30000, TRANSFER: 20000 }
            : { CASH: 50000, CARD: partial ? 25000 : 50000 }
      const parts = Object.entries(expected).map(([method, amountMinor]) => ({ method, amountMinor }))
      if (scenario === 'split previous') {
        const amounts = page.locator('.receipt-amounts')
        await expect(amounts.locator('dt')).toHaveText(['Оплачено сейчас', 'Оплачено ранее по этому счёту', 'Всего оплачено по счёту', 'Остаток'])
        await expect(amounts.locator('dd')).toHaveText(['1 000 ₽', '450 ₽', '1 450 ₽', '0 ₽'])
        expect(commands).toMatchObject([{ action: 'PAY_SPLIT', tabId: 31, expectedTabVersion: 4, paymentComponents: parts }])
        expect(payments.slice(2)).toMatchObject(parts)
        expect(releaseAttempts).toBe(1)
        expect(closes).toHaveLength(1)
        return
      }
      expect(commands[1]).toMatchObject({ action: 'PAY_SPLIT', tabId: 31, expectedTabVersion: 1 })
      expect(commands[1].paymentComponents).toEqual(parts)
      expect(commands[1].paymentMethod).toBeUndefined()
      expect(commands[1].amountMinor).toBeUndefined()
      expect(payments).toMatchObject(parts)
      expect(new Set(commands.map(c => c.requestId)).size).toBe(2)
      const departed = !partial && scenario !== 'split late order' && scenario !== 'split retry'
      expect(closes).toHaveLength(departed ? 1 : 0)
      expect(releaseAttempts).toBe(departed ? 1 : 0)
      return
    }
    if (scenario === 'unresolved call') {
      await expect(leave).toBeDisabled()
      await expect(shared.getByRole('link', { name: 'Открыть вызов №8' })).toHaveAttribute('href', /callId=8/)
      await expect(bills.getByRole('radio', { name: 'Гости остаются', includeHidden: true })).toBeChecked()
      await expect(shared.getByRole('button', { name: 'Записать оплату', exact: true })).toBeVisible()
      await expect(shared).toContainText('Сначала закройте вызов')
    } else {
      await expect(leave).toBeChecked()
      if (scenario === 'stay') {
        await shared.getByRole('radio', { name: 'Смешанная' }).check()
        await shared.getByLabel('Карта, ₽').fill('700')
        await shared.getByLabel('Перевод, ₽').fill('500')
        await shared.getByRole('radio', { name: 'Наличные', exact: true }).check()
      }
      if (!leaving && scenario !== 'release conflict') {
        await bills.getByRole('radio', { name: 'Гости остаются' }).check()
        await expect(shared.getByRole('button', { name: 'Записать оплату', exact: true })).toBeVisible()
      }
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
    if (emptyNeighbour) {
      await expect(page.locator('.receipt-tab')).toHaveText('Общий счёт 1')
      await screenshot('named-tab')
    } else await expect(page.locator('.receipt-tab')).toHaveCount(0)
    if (scenario === 'departure') {
      await expect(page.locator('.table-receipt')).toContainText('Оплата записана · 1 200 ₽')
      await expect(page.locator('.receipt-amounts')).toHaveCount(0)
      await screenshot('done')
    }
    if (scenario === 'stay') await expect(page.locator('.receipt-facts')).not.toContainText(/Оплат[аы]|Оплачено/)
    if (scenario === 'lost release' || staff) {
      await expect(page).not.toHaveURL(/confirmedSeat=|savedOrderId=|workVisitId=/)
      await page.reload()
      await expect(page.getByRole('link', { name: 'Посадить гостей', exact: true })).toBeVisible()
    }
    expect(closes).toEqual(scenario === 'moved' ? [] : [{ expectedBatchIds: [81], expectedSessionId: 98 }])
    expect(releaseAttempts).toBe(scenario === 'release conflict' ? 2 : 1)
    expect(commands.map(c => c.action)).toEqual(['FREEZE_TAB','PAY'])
    expect(commands[1].paymentComponents).toBeUndefined()
    expect(payments).toMatchObject([{ tabId: 31, amountMinor: staff ? 45000 : 120000, method: emptyNeighbour ? 'CARD' : 'CASH' }])
    return
  }
  await expect(bills).toContainText('Раздельный расчёт недоступен.')
  await expect(legacyCheckout).toHaveAttribute('href', /#\/orders\/71\?.*&settlement=1$/)
  await expect(legacyCheckout).toBeVisible()
  const checked = page.waitForResponse(r => new URL(r.url()).pathname === '/api/venue/1/accounting/11')
  push()
  await checked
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
  const more = bills.getByRole('button', { name: 'Другая сумма' })
  await expect(checkout).toBeEnabled()
  // A background read may overlap a click, including when the resulting bill is unchanged.
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  await page.route('**/api/venue/visits/42/tabs?venueId=1', async route => {
    await held
    await route.fallback()
  }, { times: 1 })
  const tabsRead = page.waitForRequest('**/api/venue/visits/42/tabs?venueId=1')
  const reconciled = page.waitForResponse(r => new URL(r.url()).pathname === '/api/venue/1/accounting/11')
  try {
    push()
    await tabsRead
    await checkout.click()
    const pay = personal.getByRole('button', { name: 'Записать оплату' })
    await expect(pay).toBeEnabled()
    await pay.click()
    await expect(bills).toContainText('действие не отправлено')
    expect(commands).toHaveLength(0)
  } finally { resume() }
  await reconciled
  await expect(personal.getByRole('button', { name: 'Записать оплату' })).toBeEnabled()
  await personal.getByRole('button', { name: 'Назад к столу' }).click()
  await expect(checkout).toBeEnabled()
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
  await expect(bills.getByRole('radio', { name: 'Гости уходят' })).toBeDisabled()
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
  await personal.getByRole('radio', { name: 'Смешанная' }).check()
  await personal.getByRole('textbox', { name: 'Наличные, ₽' }).fill('200')
  await personal.getByRole('textbox', { name: 'Карта, ₽' }).fill('300')
  await personal.getByRole('radio', { name: 'Гости остаются' }).check()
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
  await page.getByRole('button', { name: /^Добавить в заказ/ }).scrollIntoViewIfNeeded()
  await screenshot('send')
  await page.getByRole('button', { name: /^Добавить в заказ/ }).click()
  await expect(page.getByRole('button', { name: 'Проверить отправку' })).toBeEnabled()
  // Simulate a reload after upgrading from #353 with its pending command and retained draft array.
  await page.evaluate(key => {
    const pending = JSON.parse(sessionStorage.getItem(key)!)
    delete pending.directTabId
    sessionStorage.setItem(key, JSON.stringify(pending))
    sessionStorage.setItem(key + ':draft', JSON.stringify(pending.items))
    sessionStorage.setItem(key + ':tab', String(pending.tabId))
  }, `hookah:staff-order:${dashboard.userId}:1:42`)
  await page.reload()
  await page.getByRole('button', { name: 'Проверить отправку' }).click()
  await expect(page).toHaveURL(/#\/hall\?work=table&.*savedOrderId=71/)
  const manual = page.locator('[data-batch-id="85"]')
  await expect(manual).toContainText('К выдаче')
  await page.getByRole('link', { name: 'Добавить позиции', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Добавить: Чай', exact: true })).toBeVisible()
  await expect(page.locator('.venue-staff-basket')).toBeHidden()
  await expect(page.locator('.venue-staff-basket button.button')).toBeDisabled()
  await page.getByRole('link', { name: 'К столу', exact: true }).click()
  await manual.getByRole('button', { name: 'Выдать', exact: true }).click()
  await expect(manual).toContainText('Выдано')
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
  await anonymous.getByRole('radio', { name: 'Гости остаются' }).check()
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
