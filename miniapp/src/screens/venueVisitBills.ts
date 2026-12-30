import { serviceReads } from '../shared/venueEventMonitor'
import { registerVenueRecovery } from '../shared/venueRecovery'
import { staffBatches, staffTabs } from '../shared/utils/venueTabLabels'
import { accountingCommand, accountingReport, accountingState, linePayable, salePaid, salePayable, type AccountingCommand, type AccountingReport, type AccountingTabSettlement, type AccountingLine } from '../shared/api/accounting'
import { requestApi } from '../shared/api/request'
import { seatingDeps } from '../shared/api/seating'
import { venueCreateVisitTab, venueGetOrderDetail, venueGetVisitTabs } from '../shared/api/venueApi'
import type { OrderDetailDto, VenueVisitTabDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'
import { serviceMoney } from './venueTableOrder'
import { accountingPaymentEditor, paymentNames, type PaymentDraft } from './accountingPaymentEditor'
import { accountingDecimal } from './accountingSaleEditor'
import './venueVisitBills.css'

type AddBill = { requestId: string; label?: string }
type Pending = { kind: 'create'; body: AddBill } | { kind: 'accounting'; orderId: number; body: AccountingCommand }
export type ServicePaymentReceipt = {
  tabLabel?: string
  now: string
  earlier: string | null
  total: string
  remaining: string
}

export type VisitBillDraft = {
  drafts: Map<number, PaymentDraft & { basis: string }>
  corrections: Map<string, { version: number; reason: string }>
  choice: boolean; paymentTab: number | null; creating: boolean; label: string
}

type Options = {
  billDrafts: Map<string, VisitBillDraft>
  billReads: Set<() => void>
  posting: (active: boolean) => void
  revoked: () => void
  backendUrl: string; venueId: number; visitId: number | null; tableSessionId: number; orderId: number | null; userId: number
  canReadAccounting: boolean
  currentShiftOnly: boolean
  closedOrderIds: number[]; hallContext: string
  tableId: number; tableNumber: number; blockingCall?: { id: number; href: string }; canFinish: boolean
  showOrder: (order: OrderDetailDto | null) => void
  finish: (order: OrderDetailDto, recorded?: ServicePaymentReceipt) => Promise<void>
  current: () => boolean
  activeOrderId: number | null
  addHref: ((tabId: number) => string) | null
  setSeparateCheckout?: (separate: boolean) => void
}

const canFreezeStatus = new Set(['delivered', 'rejected', 'closed'])

export function renderVenueVisitBills(root: HTMLElement, options: Options) {
  const { backendUrl, venueId, visitId, tableSessionId, orderId, userId, canReadAccounting, activeOrderId, addHref, setSeparateCheckout } = options
  const controller = new AbortController()
  const scope = `hookah:visit-bills:${userId}:${venueId}:${visitId}:${tableSessionId}`
  const key = `${scope}:pending`
  const draftKey = `${scope}:${orderId}`
  const retained = options.billDrafts.get(draftKey)
  let pending: Pending | null = null
  try { pending = JSON.parse(sessionStorage.getItem(key) || 'null') as Pending | null } catch { /* Use current screen only. */ }
  let tabs: VenueVisitTabDto[] = []
  let order: OrderDetailDto | null = null
  let report: AccountingReport | null = null
  let loading = false
  let checking = false
  let tabsAvailable = false
  let accountingAvailable = false
  let busy = false
  let error = ''
  let paymentTab: number | null = retained?.paymentTab ?? null
  let message = ''
  let choice = retained?.choice ?? false
  const primary = el('div', { className: 'service-primary' })
  const heading = el('h4', { text: 'Счета' })
  const context = () => !controller.signal.aborted && section.isConnected && options.current()
  let label = retained?.label ?? ''
  let creating = retained?.creating ?? false
  const drafts: VisitBillDraft['drafts'] = retained?.drafts ?? new Map()
  const corrections: VisitBillDraft['corrections'] = retained?.corrections ?? new Map()
  const reads = serviceReads(readBills)
  const load = reads.load
  let unverified = false
  let lastValidPaymentContext: string | null = null
  const section = el('section', { className: 'venue-visit-bills' })
  const cards = el('div', { className: 'venue-visit-bill-cards' })
  const notice = el('p', { className: 'status' }); notice.setAttribute('role', 'status')
  const controls = el('div', { className: 'venue-work-filters' })
  section.setAttribute('aria-label', 'Счета посещения')
  append(section, append(el('div', { className: 'service-bills-title' }), heading, controls), notice, cards, primary)
  root.append(section)

  function button(text: string, action: () => void, muted = true) {
    const result = el('button', { className: muted ? 'button-secondary' : 'button', text })
    result.type = 'button'
    result.onclick = action
    return result
  }

  function remember(value: Pending | null) {
    try {
      if (value == null) sessionStorage.removeItem(key)
      else sessionStorage.setItem(key, JSON.stringify(value))
      return true
    } catch { return false }
  }

  // Follow the visit's orders and bills, never a table number reused by a later party.
  function otherBalance(snapshot: AccountingReport | null) {
    if (snapshot?.status !== 'OPEN') return
    return snapshot.sales.find(sale => sale.orderId != null && sale.orderId !== orderId &&
      sale.id === `order:${sale.orderId}` &&
      (options.closedOrderIds.includes(sale.orderId) ||
        sale.tabSettlements?.some(item => tabs.some(tab => tab.tabId === item.tabId))) &&
      (sale.issue || sale.sourceWarning || sale.disputeReason || salePaid(sale) !== salePayable(sale) ||
        sale.tabSettlements?.some(item => !item.closed)))
  }

  function paymentContext(): string {
    return JSON.stringify([tabs, order, report?.status, otherBalance(report)?.id,
      report?.sales.find(sale => sale.id === `order:${orderId}`)])
  }

  async function readBills(recovery = false): Promise<boolean | undefined> {
    if (loading || checking || controller.signal.aborted || (recovery && busy)) return false
    const previousContext = lastValidPaymentContext
    const background = recovery
    if (recovery) checking = true
    else {
      loading = true
      if (!retained) drafts.clear()
      if (canReadAccounting) setSeparateCheckout?.(true)
      tabsAvailable = accountingAvailable = false
      render()
    }
    const signal = controller.signal
    const [tabResult, orderResult] = await Promise.all([
      visitId == null
        ? requestApi<{ tabs: VenueVisitTabDto[] }>(backendUrl, `/api/venue/table-sessions/${tableSessionId}/tabs?venueId=${venueId}`, { signal }, seatingDeps)
        : venueGetVisitTabs(backendUrl, venueId, visitId, seatingDeps, signal),
      orderId == null || !canReadAccounting ? null : venueGetOrderDetail(backendUrl, { venueId, orderId }, seatingDeps, signal)
    ])
    if (signal.aborted) return
    if ([tabResult, orderResult].some(r => r && !r.ok && [401, 403].includes(r.error.status))) {
      options.revoked()
      return false
    }
    // Only publish a complete snapshot. Navigation and editing may continue
    // against the last displayed bill while a background read is outstanding.
    const nextTabs = tabResult.ok && Array.isArray(tabResult.data.tabs) ? staffTabs(tabResult.data.tabs) : null
    // A historical order keeps its original table after MOVE or first seating.
    // The fresh hall supplies its exact id through the still-open visit.
    const detail = orderResult?.ok ? orderResult.data.order : null
    const historical = visitId != null && activeOrderId == null && detail?.status === 'closed'
    const nextOrder = detail && detail.venueId === venueId && detail.orderId === orderId &&
      (detail.tableId === options.tableId || historical) ? detail : null
    if (!background) options.showOrder(nextOrder ? { ...nextOrder, batches: staffBatches(nextOrder.batches, nextTabs ?? []) } : null)
    const shiftId = nextOrder?.accountingShiftId
    let nextReport: AccountingReport | null = null
    // STAFF can read only the current report. Read it in one step so a shift
    // closing just after the order GET cannot revoke the work session with 403.
    let pastShift = options.currentShiftOnly && nextOrder?.accountingShiftClosed === true
    let reportDenied = false
    if (shiftId != null && !pastShift) {
      const response = options.currentShiftOnly
        ? await accountingState(backendUrl, venueId, seatingDeps, signal)
        : await accountingReport(backendUrl, venueId, shiftId, seatingDeps, signal)
      if (signal.aborted) return
      if (!response.ok && response.error.status === 401) {
        options.revoked()
        return false
      }
      if (response.ok) {
        const found = 'current' in response.data ? response.data.current : response.data
        if (found?.venueId === venueId && found.shiftId === shiftId && (!options.currentShiftOnly || found.status === 'OPEN')) {
          nextReport = found
        } else if (options.currentShiftOnly && 'current' in response.data) {
          pastShift = found === null || (found?.venueId === venueId && (found.shiftId !== shiftId || found.status === 'CLOSED'))
        }
      } else if (response.error.status === 403) reportDenied = true
    }
    if (pastShift || reportDenied) {
      drafts.clear()
      corrections.clear()
      paymentTab = null
      choice = false
      lastValidPaymentContext = null
      recovery = false
    }
    // A confirmed change of shift is a complete read with no STAFF totals. A denial is not.
    const complete = nextTabs !== null && (!orderId || !canReadAccounting || nextOrder != null) &&
      (shiftId == null || nextReport !== null || pastShift)
    loading = checking = false
    if (recovery && !complete) {
      unverified = true
      cards.inert = primary.inert = true
      notice.hidden = false
      notice.textContent = 'Не удалось проверить остаток. Расчёт приостановлен до обновления.'
      return false
    }
    tabs = nextTabs ?? []
    tabsAvailable = nextTabs !== null
    if (!tabsAvailable) error = (!tabResult.ok && tabResult.error.message) || 'Не удалось получить счета этого посещения.'
    order = nextOrder
    report = nextReport
    accountingAvailable = nextReport !== null
    const next = paymentContext()
    if (recovery && !unverified && next === previousContext) return true
    unverified = false
    cards.inert = primary.inert = false
    if (canReadAccounting) setSeparateCheckout?.(true)
    if (background) options.showOrder(order ? { ...order, batches: staffBatches(order.batches, tabs) } : null)
    lastValidPaymentContext = complete ? next : null
    const top = window.scrollY
    render()
    if (recovery) window.scrollTo(window.scrollX, top)
    return complete
  }

  function canSubmit() {
    if (checking) {
      notice.hidden = false
      notice.textContent = 'Во время сверки действие не отправлено. Проверьте остаток и подтвердите ещё раз.'
      return false
    }
    return !busy && !loading && !unverified && context()
  }

  async function submit(attempt: Pending, follow?: (response: AccountingReport) => Promise<void>) {
    if (!canSubmit()) return
    if (attempt.kind === 'create' && visitId == null) return
    if (attempt.kind === 'accounting') {
      // A stored attempt belongs to this venue, visit and session. Replay its original command after navigation.
      const exactReplay = attempt === pending
      if (attempt.body.saleId !== `order:${attempt.orderId}` || (!exactReplay && (attempt.orderId !== orderId
        || (attempt.body.action === 'FREEZE_TAB' && attempt.orderId !== activeOrderId)))) {
        error = 'Исходный заказ изменился. Проверьте оплату в учёте смены.'
        render()
        return
      }
    }
    if (!remember(attempt)) {
      error = 'Не удалось сохранить ключ операции. Повторите после восстановления хранилища.'
      render()
      return
    }
    pending = attempt
    busy = true
    options.posting(true)
    error = ''
    render()
    const response = attempt.kind === 'create'
      ? await venueCreateVisitTab(backendUrl, venueId, visitId!, attempt.body, seatingDeps, controller.signal)
      : await accountingCommand(backendUrl, venueId, attempt.body, seatingDeps, controller.signal)
    if (controller.signal.aborted) return
    busy = false
    options.posting(false)
    if (response.ok) {
      if (attempt.kind === 'accounting' && (!('sales' in response.data) || response.data.venueId !== venueId ||
          response.data.shiftId !== attempt.body.shiftId || !response.data.sales.some(s => s.id === attempt.body.saleId && s.orderId === attempt.orderId))) {
        error = 'Ответ не подтверждает выбранный счёт. Проверьте результат операции.'
        render()
        return
      }
      remember(null)
      pending = null
      if (attempt.kind === 'accounting' && attempt.body.action === 'VOID_PAYMENT' && attempt.body.paymentId) {
        corrections.delete(attempt.body.paymentId)
      }
      if (attempt.kind === 'create') { creating = false; label = '' }
      else if (attempt.body.action !== 'FREEZE_TAB' && attempt.body.tabId != null) drafts.delete(attempt.body.tabId)
      if (follow && 'sales' in response.data && context()) {
        await follow(response.data)
        return
      }
      paymentTab = null
      await load()
      return
    }
    if ([401, 403].includes(response.error.status)) {
      tabs = []; tabsAvailable = false; accountingAvailable = false; report = null
      error = 'Доступ потерян. Исходная операция сохранена для проверки после восстановления доступа.'
    } else if ([400, 404, 409, 422].includes(response.error.status)) {
      remember(null)
      pending = null
      paymentTab = null
      error = response.error.message || 'Операция отклонена.'
      if ([404, 409].includes(response.error.status)) {
        await load()
        return
      }
    } else {
      error = 'Результат операции неизвестен. Проверьте его повтором того же запроса.'
    }
    render()
  }

  function render() {
    notice.textContent = error || (loading ? 'Загружаем счета…' : busy ? 'Проверяем результат…' :
      pending ? 'Результат не подтверждён. Проверьте исходную операцию с тем же ключом.' : message)
    section.classList.remove('service-checkout')
    primary.replaceChildren()
    heading.textContent = 'Счета'
    heading.setAttribute('aria-label', 'Счета посещения')
    notice.classList.toggle('service-issue', Boolean(error || pending))
    notice.hidden = !notice.textContent
    cards.replaceChildren()
    controls.replaceChildren()
    if (pending) { paymentTab = null; choice = false }
    if (pending) controls.append(button('Проверить результат операции', () => { if (pending) void submit(pending) }, false))
    const retry = controls.firstElementChild
    if (retry instanceof HTMLButtonElement) retry.disabled = busy || loading
    const reload = button('Обновить счета', () => {
      if (checking) { refresh(); return }
      error = ''; message = ''; paymentTab = null; void load()
    })
    reload.setAttribute('aria-label', 'Обновить счета')
    reload.textContent = 'Обновить'
    reload.disabled = busy || loading
    controls.append(reload)
    const sale = report?.sales.find(entry => entry.orderId === orderId && entry.id === `order:${orderId}`)
    if (!tabsAvailable || busy || loading) return
    if (!tabs.length) cards.append(el('p', { className: 'muted', text: 'В этом посещении ещё нет отдельных счетов.' }))
    const add = button('Создать счёт', () => { creating = true; render(); cards.querySelector<HTMLInputElement>('.venue-visit-bill-create input')?.focus() })
    add.disabled = Boolean(pending)
    if (visitId != null) controls.prepend(add)
    const incident = Boolean(sale?.issue || sale?.sourceWarning || sale?.cancelReason || sale?.disputeReason || sale?.textReconciliation)
    const hasLegacyLines = Boolean(sale?.lines.some(line => line.tabId == null))
    const hasLegacyPayment = Boolean(sale?.payments.some(payment => payment.tabId == null))
    const writableReport = Boolean(sale && report?.status === 'OPEN' && !incident && !hasLegacyLines && !hasLegacyPayment
      && (sale.tabSettlements?.length || (!sale.orderClosed && sale.version === 0)))
    const canStartCheckout = writableReport && orderId === activeOrderId && !sale?.orderClosed
    if ((accountingAvailable && sale) || (order && order.accountingShiftId == null)) {
      const hasAccountBatches = order?.batches.some(batch => tabs.some(tab => tab.tabId === batch.tabId && tab.canAddItems))
      const hasUnassignedBatches = order?.batches.some(batch => batch.tabId == null && !['closed', 'rejected'].includes(batch.status))
      setSeparateCheckout?.(Boolean(sale?.tabSettlements?.length || (canStartCheckout && hasAccountBatches && !hasUnassignedBatches)))
    }
    const currency = sale?.currency ?? 'RUB'
    const money = (value: number) => serviceMoney(value, currency)
    const settledFor = (id: number) => sale?.tabSettlements?.find(entry => entry.tabId === id)
    const batchesFor = (id: number) => order?.batches.filter(batch => batch.tabId === id) ?? []
    const linesFor = (id: number) => sale?.lines.filter(line => line.tabId === id) ?? []
    const finished = (id: number) => batchesFor(id).every(batch => canFreezeStatus.has(batch.status))
    const beforePayment = (id: number) => batchesFor(id).some(batch => batch.status === 'new')
      ? 'Для расчёта примите и выдайте позиции.' : 'Для расчёта выдайте позиции.'
    const hasPosition = (id: number) => batchesFor(id).some(batch => !['rejected','closed'].includes(batch.status))
      || linesFor(id).length > 0
    const hasDue = (tab: VenueVisitTabDto) => !settledFor(tab.tabId)?.closed &&
      (!!settledFor(tab.tabId) || hasPosition(tab.tabId))
    const due = tabs.filter(hasDue)
    const otherBills = (selected: number) => {
      const others = due.filter(t => t.tabId !== selected)
      if (!others.length) return ''
      const balances = others.map(({ tabId }) => {
        const frozen = settledFor(tabId)
        if (frozen) return frozen.payableMinor - frozen.paidMinor
        const lines = linesFor(tabId)
        if (!finished(tabId) || !lines.length) return null
        return lines.reduce((sum, line) => sum + linePayable(line), 0)
      })
      const amount = balances.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      const details = balances.every(value => value != null && value > 0) && Number.isSafeInteger(amount)
        ? `${others.length === 1 ? 'По другому счёту' : 'По остальным счетам'} осталось ${money(amount)}.`
        : others.length === 1 ? 'Есть ещё один незавершённый счёт.' : 'Есть другие незавершённые счета.'
      return `Стол останется занят. ${details}`
    }
    const openOrders = order?.batches.some(batch => !canFreezeStatus.has(batch.status))
    const known = Boolean(order && sale && !incident && !hasLegacyLines && !hasLegacyPayment &&
      sale.lines.every(line => tabs.some(t => t.tabId === line.tabId)) &&
      sale.tabSettlements?.every(s => tabs.some(t => t.tabId === s.tabId)) !== false &&
      order.batches.every(b => b.status === 'closed' || tabs.some(t => t.tabId === b.tabId)))
    const previous = otherBalance(report)
    const blocker = options.blockingCall ? `Сначала закройте вызов №${options.blockingCall.id}.` :
      previous ? 'В этом посещении остался другой заказ с незавершённым расчётом.' :
      order?.pendingShiftExtension ? 'Проверьте продление в заказе.' :
      openOrders ? 'Обработайте и выдайте оставшиеся позиции.' :
      !options.canFinish ? 'Для завершения проверьте права и другие обслуживания стола.' : ''
    let paymentLink: HTMLAnchorElement | undefined
    if (options.blockingCall) {
      paymentLink = el('a', { className: 'service-link', text: `Открыть вызов №${options.blockingCall.id}` })
      paymentLink.href = options.blockingCall.href
    } else if (previous && report) {
      paymentLink = el('a', { className: 'service-link', text: 'Проверить расчёт в учёте смены' })
      const query = new URLSearchParams(options.hallContext)
      query.set('av', String(venueId))
      query.set('shift', String(report.shiftId))
      query.set('sale', previous.id)
      paymentLink.href = `#/accounting?${query}`
    }
    const ready = (tab: VenueVisitTabDto) => known && writableReport && (settledFor(tab.tabId)
      ? !settledFor(tab.tabId)?.closed : canStartCheckout && tab.canAddItems && hasPosition(tab.tabId) &&
        batchesFor(tab.tabId).length > 0 && finished(tab.tabId))
    const open = (id: number) => {
      paymentTab = id; choice = false; error = ''; message = ''
      render()
      section.scrollIntoView({ block: 'start' })
    }
    const back = () => { paymentTab = null; choice = false; render(); root.scrollIntoView({ block: 'start' }) }
    const canLeave = !blocker && known && (order?.supportsBatchActions === true || order?.status === 'closed')
    if (paymentTab != null && !due.some(t => t.tabId === paymentTab && ready(t))) {
      const prior = drafts.get(paymentTab)
      if (prior) {
        notice.hidden = false
        notice.textContent = `Расчёт изменился. Черновик (${draftValue(prior)}) не отправлен. Проверьте актуальные счета.`
      }
      paymentTab = null
    }
    if (order && !pending && !paymentTab && known && !choice) {
      if (due.some(ready)) {
        const start = button('Рассчитать', () => {
          if (due.length === 1) return open(due[0].tabId)
          choice = true; render(); section.scrollIntoView({ block: 'start' })
        }, false)
        start.dataset.calculate = 'true'
        primary.append(start)
      } else if (!due.length) {
        const paid = sale?.tabSettlements?.some(t => t.closed && t.paidMinor > 0)
        if (paid && !previous) cards.prepend(el('strong', { className: 'table-occupancy', text: 'Все счета оплачены · гости остаются' }))
        if (blocker) append(primary, el('p', { text: blocker }), previous && !options.blockingCall ? paymentLink : null)
        else if (canLeave || order.status === 'closed') {
          const done = button('Гости ушли', () => {
            if (order && canSubmit() && window.confirm('Завершить обслуживание и освободить стол? Доступ гостей закроется, история сохранится.')) void options.finish(order)
          }, false)
          primary.append(done)
        } else primary.append(el('p', { text: 'Проверьте завершение в подробностях заказа.' }))
      }
    }
    if (choice && !pending) primary.append(button('Назад к столу', back))
    if (order?.status === 'closed' && !known && !pending && !options.blockingCall && !previous && options.canFinish && !sale?.tabSettlements?.length && !order.hasUnsettledSplitBill) {
      primary.append(button('Гости ушли', () => {
        if (order && canSubmit() && window.confirm('Освободить стол? Проверьте итоговый расчёт в смене. История сохранится.')) void options.finish(order)
      }))
    }
    if (tabs.length && orderId && canReadAccounting && !accountingAvailable && !loading) {
      cards.append(el('p', { className: 'muted', text: options.currentShiftOnly && order?.accountingShiftClosed
        ? 'Кассовая смена закрыта. Итоги может проверить управляющий или владелец.'
        : 'Расчётные суммы недоступны. Обновите счета.' }))
    } else if (sale && (incident || hasLegacyLines || hasLegacyPayment)) {
      cards.append(el('p', { className: 'muted', text: 'У заказа есть неразнесённые позиции, оплаты или данные для сверки. Раздельный расчёт недоступен.' }))
    }

    if (known && !pending && (choice || paymentTab != null)) {
      section.classList.add('service-checkout')
      heading.removeAttribute('aria-label')
      heading.textContent = `Расчёт · стол ${options.tableNumber}`
      if (choice) cards.append(el('h5', { text: 'Выберите счёт' }))
      controls.replaceChildren()
    }
    if (known && !choice && !paymentTab && blocker && due.length && !openOrders) cards.append(el('p', { text: blocker }))
    for (const tab of tabs) {
      if ((paymentTab != null && tab.tabId !== paymentTab) || (choice && !hasDue(tab))) continue
      const card = el('article', { className: 'card venue-visit-bill' })
      card.dataset.visitBill = String(tab.tabId)
      const settled = sale?.tabSettlements?.find(entry => entry.tabId === tab.tabId)
      const label = el('h5', { id: `venue-visit-bill-${visitId}-${tab.tabId}`, text: tab.label })
      card.setAttribute('aria-labelledby', label.id)
      const status = el('p', { className: 'muted', text: tab.transferredToShared ? 'Позиции перенесены в общий счёт'
        : tab.sharedWithoutItems ? 'Счёт стал общим' : settled?.closed ? settled.paidMinor > 0 ? 'Оплачен · закрыт' : 'Закрыт без оплаты'
        : settled ? 'Расчёт начат' : !finished(tab.tabId) ? beforePayment(tab.tabId) : tab.status !== 'ACTIVE' ? 'Закрыт' : tab.canAddItems ? 'Открыт' : 'Недоступен для отправки' })
      card.append(append(el('div', { className: 'venue-visit-bill-heading' }), label, status))
      const subtotal = settled?.payableMinor ?? sale?.lines.filter(line => line.tabId === tab.tabId).reduce((sum, line) => sum + linePayable(line), 0) ?? (orderId == null ? 0 : null)
      if ((tab.transferredToShared || tab.sharedWithoutItems) && !settled) {
        card.classList.add('service-archived'); cards.append(card); continue
      }
      if (subtotal != null && !incident && !hasLegacyPayment && !hasLegacyLines) {
        const balance = el('dl', { className: 'venue-visit-bill-balances' })
        for (const [title, value] of [['Сумма', subtotal], ['Оплачено', settled?.paidMinor ?? 0], ['Остаток', subtotal - (settled?.paidMinor ?? 0)]] as const) {
          balance.append(append(el('div'), el('dt', { text: title }), el('dd', { text: money(value) })))
        }
        card.append(balance)
      }
      const actions = el('div', { className: 'venue-visit-bill-actions' })
      card.append(actions)
      if (!pending && !paymentTab && !choice && tab.canAddItems && addHref && tabs.filter(t => t.canAddItems).length > 1) {
        const addItems = el('a', { className: 'service-link', text: 'Добавить на этот счёт' })
        addItems.href = addHref(tab.tabId)
        actions.append(addItems)
      }
      const send = (extra: Partial<AccountingCommand>, version: number) => {
        if (orderId == null || !sale || !report) return
        void submit({ kind: 'accounting', orderId, body: {
          requestId: crypto.randomUUID(), action: 'PAY', ...extra, shiftId: report.shiftId, saleId: sale.id,
          tabId: tab.tabId, expectedTabVersion: version
        } })
      }
      if (!pending && ready(tab) && orderId && sale && report && subtotal != null) {
        const lines = linesFor(tab.tabId)
        if (paymentTab === tab.tabId) {
          card.replaceChildren(label)
          const balance = subtotal - (settled?.paidMinor ?? 0)
          const breakdown = el('details', { className: 'service-past' })
          breakdown.append(el('summary', { text: 'Состав счёта' }))
          const items = el('div', { className: 'service-items' })
          for (const line of lines) items.append(append(el('div'),
            el('span', { text: `${line.name} × ${line.qty}` }), el('strong', { text: money(linePayable(line)) })))
          breakdown.append(items)
          breakdown.open = lines.length <= 3
          append(card, breakdown, append(el('div', { className: 'service-due' }),
            el('span', { text: 'К оплате' }), el('strong', { text: money(balance) })))
          if (settled?.paidMinor) card.append(el('p', { text: `Уже оплачено ${money(settled.paidMinor)} из ${money(subtotal)}` }))
          const finish = due.length === 1 && canLeave
          const other = otherBills(tab.tabId)
          const reason = [other, blocker].filter(Boolean).join(' ') ||
            (!canLeave ? 'Проверьте завершение в подробностях заказа.' : '')
          const record = (body: Partial<AccountingCommand>, leaving: boolean) =>
            void settle(tab.tabId, lines, subtotal, settled, body, leaving && finish)
          if (balance === 0) card.append(button('Закрыть нулевой счёт', () => record({}, false), false))
          else card.append(paymentEditor(tab.tabId, lines, balance, settled?.version ?? 0, reason, Boolean(other), paymentLink, record))
          card.append(button('Назад к столу', back))
        } else if (choice) {
          actions.append(button('Рассчитать', () => open(tab.tabId)))
        }
      } else if (hasDue(tab) && !pending && finished(tab.tabId)) {
        card.append(el('p', { className: 'muted', text: !report ? 'Обновите данные расчёта.' : report.status !== 'OPEN'
            ? 'Смена закрыта. Проверьте историю в учёте смены.' : 'Проверьте состав и состояние заказа перед расчётом.' }))
      }
      const payments = sale?.payments.filter(payment => payment.tabId === tab.tabId) ?? []
      if (payments.length && !paymentTab) {
        const details = el('details')
        details.append(el('summary', { text: `Оплаты · ${payments.length}` }))
        for (const payment of payments) {
          const item = el('div', { className: 'venue-visit-bill-payment' })
          item.append(el('p', { text: `${paymentNames[payment.method] ?? payment.method} · ${money(payment.amountMinor)}${payment.voidReason ? ' · Исправлена' : ''}` }))
          if (!pending && writableReport && settled && !payment.voidReason) {
            const amend = el('details')
            const form = el('form')
            const reason = el('input', { className: 'venue-input' })
            reason.required = true; reason.maxLength = 500; reason.setAttribute('aria-label', 'Причина исправления оплаты')
            const confirm = el('button', { className: 'button-secondary', text: 'Записать исправление' })
            confirm.type = 'submit'
            const prior = corrections.get(payment.id)
            const retain = () => corrections.set(payment.id, { version: settled.version, reason: reason.value })
            if (prior) {
              details.open = amend.open = true
              reason.value = prior.reason
              if (prior.version !== settled.version) {
                confirm.disabled = true
                const review = button('Сверил изменения, оставить причину', () => {
                  retain()
                  confirm.disabled = false
                  warning.remove()
                })
                const warning = append(el('div'), el('p', { text: 'Счёт изменился. Проверьте запись и сумму.' }), review)
                form.append(warning)
              }
            }
            reason.oninput = () => {
              if (confirm.disabled && prior) prior.reason = reason.value
              else if (reason.value) retain()
              else corrections.delete(payment.id)
            }
            form.onsubmit = event => {
              event.preventDefault()
              if (!confirm.disabled && reason.value.trim()) send({ action: 'VOID_PAYMENT', paymentId: payment.id, reason: reason.value.trim() }, settled.version)
            }
            append(amend, el('summary', { text: 'Исправить запись' }), append(form,
              el('p', { text: 'Это отменит запись оплаты и увеличит остаток. Реальные деньги не возвращаются.' }), reason, confirm))
            item.append(amend)
          }
          details.append(item)
        }
        card.append(details)
      }
      if (paymentTab === tab.tabId) card.classList.add('service-selected')
      cards.append(card)
    }
    if (creating && !pending && !paymentTab && !choice) {
      const form = el('form', { className: 'venue-visit-bill-create' })
      const input = el('input', { className: 'venue-input' })
      input.placeholder = 'Например, Гость 2'; input.maxLength = 60; input.value = label
      input.setAttribute('aria-label', 'Название счёта')
      input.oninput = () => { label = input.value }
      const save = el('button', { className: 'button', text: 'Создать счёт без Telegram' })
      save.type = 'submit'
      form.onsubmit = event => {
        event.preventDefault()
        void submit({ kind: 'create', body: { requestId: crypto.randomUUID(), ...(label.trim() ? { label: label.trim() } : {}) } })
      }
      cards.prepend(append(form, el('h5', { text: 'Счёт без Telegram' }), input, save,
        button('Отмена', () => { creating = false; render() })))
    }
  }

  async function settle(tabId: number, lines: AccountingLine[], subtotal: number, settled: AccountingTabSettlement | undefined,
    body: Partial<AccountingCommand>, leaving: boolean) {
    if (pending || !canSubmit() || !orderId || !order || !saleMatches() || !report) return
    const snapshot = order
    const shiftId = report.shiftId
    const saleId = `order:${orderId}`
    const tabLabel = tabs.length > 1 ? tabs.find(tab => tab.tabId === tabId)?.label.trim() : undefined
    const find = (response: AccountingReport) => response.sales.find(s => s.id === saleId)?.tabSettlements?.find(t => t.tabId === tabId)
    const changed = async () => {
      paymentTab = null
      error = 'Расчёт изменился. Проверьте состав и остаток перед продолжением.'
      await load()
    }
    const pay = async (frozen: AccountingTabSettlement) => {
      if (frozen.closed || !context()) return changed()
      const amount = body.amountMinor ?? body.paymentComponents?.reduce((sum, part) => sum + part.amountMinor, 0)
      if (!amount || frozen.payableMinor !== subtotal || amount > subtotal - frozen.paidMinor) return changed()
      const requestId = crypto.randomUUID()
      await submit({ kind: 'accounting', orderId, body: { action: 'PAY', ...body,
        requestId, shiftId, saleId, tabId, expectedTabVersion: frozen.version } }, async response => {
        const current = find(response)
        const updated = response.sales.find(s => s.id === saleId)
        const payments = updated?.payments.filter(p =>
          p.tabId === tabId && !p.voidReason && (p.id === requestId || p.id.startsWith(requestId + ':'))) ?? []
        const recorded = payments.reduce((sum, part) => sum + part.amountMinor, 0)
        const expected = body.paymentComponents ?? [{ method: body.paymentMethod, amountMinor: amount }]
        if (!current || !updated || recorded !== amount || payments.length !== expected.length ||
            !expected.every(part => payments.some(p => p.method === part.method && p.amountMinor === part.amountMinor)) ||
            current.version !== frozen.version + 1 ||
            current.paidMinor !== frozen.paidMinor + amount || current.payableMinor !== subtotal) return changed()
        paymentTab = null
        const money = (minor: number) => serviceMoney(minor, response.currency)
        const value = money(recorded)
        message = `Оплата записана · ${value}` + (tabLabel ? ` · ${tabLabel}` : '')
        if (!current.closed) message += `. Осталось ${money(subtotal - current.paidMinor)}`
        if (leaving && current.closed && current.paidMinor === subtotal && context()) {
          const settledTabs = new Set(updated.tabSettlements?.filter(t => t.closed && t.paidMinor === t.payableMinor).map(t => t.tabId))
          if (otherBalance(response) || updated.tabSettlements?.some(t => !t.closed) ||
              updated.lines.some(l => !l.tabId || !settledTabs.has(l.tabId))) {
            message += '. Проверьте другие счета перед освобождением стола.'
            await load()
          } else await options.finish(snapshot, {
            tabLabel,
            now: value,
            earlier: frozen.paidMinor > 0 ? money(frozen.paidMinor) : null,
            total: money(current.paidMinor),
            remaining: money(current.payableMinor - current.paidMinor)
          })
        } else await load()
      })
    }
    if (settled) return pay(settled)
    await submit({ kind: 'accounting', orderId, body: { requestId: crypto.randomUUID(), action: 'FREEZE_TAB',
      shiftId, saleId, tabId, expectedTabVersion: 0, expectedTabPayableMinor: subtotal, expectedTabLines: lines } }, async response => {
      const frozen = find(response)
      if (!frozen || frozen.version !== 1 || frozen.paidMinor !== 0 || frozen.payableMinor !== subtotal ||
          JSON.stringify([...frozen.lineIds].sort()) !== JSON.stringify(lines.map(line => line.id).sort())) return changed()
      if (!subtotal && frozen.closed) {
        paymentTab = null
        message = 'Счёт закрыт без оплаты.'
        await load()
      } else await pay(frozen)
    })
  }

  function saleMatches() {
    return report?.sales.some(s => s.id === `order:${orderId}` && s.orderId === orderId)
  }

  function draftValue(draft: PaymentDraft) {
    return draft.method === 'SPLIT' ? Object.entries(draft.components).filter(([, amount]) => amount)
      .map(([method, amount]) => `${paymentNames[method]} ${amount} ₽`).join(', ') : `${draft.amount} ₽`
  }

  function paymentEditor(tabId: number, lines: AccountingLine[], remaining: number, version: number, blocker: string, hasOtherBills: boolean, action: HTMLElement | undefined,
    send: (body: Partial<AccountingCommand>, leaving: boolean) => void) {
    const basis = JSON.stringify([lines, remaining, version])
    const current = drafts.get(tabId)
    if (current && current.basis !== basis) {
      const review = button('Проверил остаток, сохранить ввод', () => {
        drafts.set(tabId, { ...current, version, basis, acknowledge: false, leave: false })
        render()
      })
      return append(el('div'), el('p', { text: `Расчёт изменился. Введено ${draftValue(current)}. Сверьте новый остаток перед оплатой.` }), review,
        button('Начать оплату актуального остатка', () => { drafts.delete(tabId); render() }))
    }
    const draft = current ?? {
      version, basis, method: 'CASH', partial: false, amount: accountingDecimal(remaining), components: {}, acknowledge: false
    }
    drafts.set(tabId, draft)
    return accountingPaymentEditor({ remaining, draft, inferPartial: true, save: () => { drafts.set(tabId, draft) },
      table: { blocker, hasOtherBills, action, frozen: version > 0 }, submit: send }).form
  }

  const refresh = reads.background(() => {
    if (context() && !busy && !pending) void load(true)
  })
  const unregisterRecovery = registerVenueRecovery(() => load(true))
  options.billReads.add(refresh)
  void load()
  return () => {
    if (controller.signal.aborted) return
    options.billDrafts.set(draftKey, { drafts, corrections, paymentTab, choice, label, creating })
    reads.dispose()
    options.billReads.delete(refresh)
    if (busy) options.posting(false)
    unregisterRecovery()
    controller.abort()
  }
}
