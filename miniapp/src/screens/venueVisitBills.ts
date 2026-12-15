import { accountingCommand, accountingReport, linePayable, type AccountingCommand, type AccountingReport, type AccountingTabSettlement } from '../shared/api/accounting'
import { requestApi } from '../shared/api/request'
import { seatingDeps } from '../shared/api/seating'
import { venueCreateVisitTab, venueGetOrderDetail, venueGetVisitTabs } from '../shared/api/venueApi'
import type { OrderDetailDto, VenueVisitTabDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'
import { accountingPaymentEditor, paymentNames, type PaymentDraft } from './accountingPaymentEditor'
import { accountingDecimal } from './accountingSaleEditor'
import './venueVisitBills.css'

type AddBill = { requestId: string; label?: string }
type Pending = { kind: 'create'; body: AddBill } | { kind: 'accounting'; orderId: number; body: AccountingCommand }
type Options = {
  backendUrl: string; venueId: number; visitId: number | null; tableSessionId: number; orderId: number | null; userId: number
  canReadAccounting: boolean
  activeOrderId: number | null
  addHref: ((tabId: number) => string) | null
  setSeparateCheckout?: (separate: boolean) => void
}

const canFreezeStatus = new Set(['delivered', 'rejected', 'closed'])

export function renderVenueVisitBills(root: HTMLElement, { backendUrl, venueId, visitId, tableSessionId, orderId, userId, canReadAccounting, activeOrderId, addHref, setSeparateCheckout }: Options) {
  const controller = new AbortController()
  const scope = `hookah:visit-bills:${userId}:${venueId}:${visitId}:${tableSessionId}`
  const key = `${scope}:pending`
  let pending: Pending | null = null
  try { pending = JSON.parse(sessionStorage.getItem(key) || 'null') as Pending | null } catch { /* Use current screen only. */ }
  let tabs: VenueVisitTabDto[] = []
  let order: OrderDetailDto | null = null
  let report: AccountingReport | null = null
  let loading = false
  let tabsAvailable = false
  let accountingAvailable = false
  let busy = false
  let error = ''
  let paymentTab: number | null = null
  let label = ''
  let creating = false
  const drafts = new Map<number, PaymentDraft>()
  const section = el('section', { className: 'venue-visit-bills' })
  const cards = el('div', { className: 'venue-visit-bill-cards' })
  const notice = el('p', { className: 'status' }); notice.setAttribute('role', 'status')
  const controls = el('div', { className: 'venue-work-filters' })
  section.setAttribute('aria-label', 'Счета посещения')
  append(section, el('h4', { text: 'Счета посещения' }), notice, controls, cards)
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

  async function load() {
    if (loading || controller.signal.aborted) return
    loading = true
    if (canReadAccounting) setSeparateCheckout?.(true)
    tabsAvailable = false
    accountingAvailable = false
    render()
    const signal = controller.signal
    const [tabResult, orderResult] = await Promise.all([
      visitId == null
        ? requestApi<{ tabs: VenueVisitTabDto[] }>(backendUrl, `/api/venue/table-sessions/${tableSessionId}/tabs?venueId=${venueId}`, { signal }, seatingDeps)
        : venueGetVisitTabs(backendUrl, venueId, visitId, seatingDeps, signal),
      orderId == null || !canReadAccounting ? null : venueGetOrderDetail(backendUrl, { venueId, orderId }, seatingDeps, signal)
    ])
    if (signal.aborted) return
    if (tabResult.ok && Array.isArray(tabResult.data.tabs)) {
      tabs = tabResult.data.tabs
      tabsAvailable = true
    } else {
      tabs = []
      error = (!tabResult.ok && tabResult.error.message) || 'Не удалось получить счета этого посещения.'
    }
    order = orderResult?.ok && orderResult.data.order.venueId === venueId && orderResult.data.order.orderId === orderId
      ? orderResult.data.order : null
    const shiftId = order?.accountingShiftId
    report = null
    if (shiftId != null) {
      const response = await accountingReport(backendUrl, venueId, shiftId, seatingDeps, signal)
      if (signal.aborted) return
      if (response.ok && response.data.venueId === venueId && response.data.shiftId === shiftId) {
        report = response.data
        accountingAvailable = true
      }
    }
    loading = false
    render()
  }

  async function submit(attempt: Pending) {
    if (busy || loading || controller.signal.aborted) return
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
    error = ''
    render()
    const response = attempt.kind === 'create'
      ? await venueCreateVisitTab(backendUrl, venueId, visitId!, attempt.body, seatingDeps, controller.signal)
      : await accountingCommand(backendUrl, venueId, attempt.body, seatingDeps, controller.signal)
    if (controller.signal.aborted) return
    busy = false
    if (response.ok) {
      remember(null)
      pending = null
      if (attempt.kind === 'create') { creating = false; label = '' }
      else if (attempt.body.action !== 'FREEZE_TAB' && attempt.body.tabId != null) drafts.delete(attempt.body.tabId)
      await load()
      return
    }
    if ([400, 401, 403, 404, 409, 422].includes(response.error.status)) {
      remember(null)
      pending = null
      error = response.error.message || 'Операция отклонена.'
      if ([401, 403].includes(response.error.status)) {
        if (attempt.kind === 'create') { tabs = []; tabsAvailable = false }
        accountingAvailable = false; report = null
      } else if ([404, 409].includes(response.error.status)) {
        await load()
        return
      }
    } else {
      error = 'Результат операции неизвестен. Проверьте его повтором того же запроса.'
    }
    render()
  }

  function render() {
    notice.textContent = error || (loading ? 'Загружаем счета…' : busy ? 'Выполняем операцию…' : '')
    notice.hidden = !notice.textContent
    cards.replaceChildren()
    controls.replaceChildren()
    if (pending) controls.append(button('Проверить результат операции', () => { if (pending) void submit(pending) }, false))
    const retry = controls.firstElementChild
    if (retry instanceof HTMLButtonElement) retry.disabled = busy || loading
    const reload = button('Обновить счета', () => { error = ''; void load() })
    reload.disabled = busy || loading
    controls.append(reload)
    const sale = report?.sales.find(entry => entry.orderId === orderId && entry.id === `order:${orderId}`)
    if (!tabsAvailable) return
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
    const money = (value: number) => formatPrice(value, currency)
    if (tabs.length && orderId && canReadAccounting && !accountingAvailable && !loading) {
      cards.append(el('p', { className: 'muted', text: 'Расчётные суммы недоступны. Обновите счета.' }))
    } else if (sale && (incident || hasLegacyLines || hasLegacyPayment)) {
      cards.append(el('p', { className: 'muted', text: 'У заказа есть неразнесённые позиции, оплаты или данные для сверки. Раздельный расчёт недоступен.' }))
    }

    for (const tab of tabs) {
      const card = el('article', { className: 'card venue-visit-bill' })
      card.dataset.visitBill = String(tab.tabId)
      const settled = sale?.tabSettlements?.find(entry => entry.tabId === tab.tabId)
      const label = el('h5', { id: `venue-visit-bill-${visitId}-${tab.tabId}`, text: tab.label })
      card.setAttribute('aria-labelledby', label.id)
      const status = el('p', { className: 'muted', text: settled?.closed ? 'Оплачен · закрыт'
        : settled ? 'Расчёт начат' : tab.status !== 'ACTIVE' ? 'Закрыт' : tab.canAddItems ? 'Открыт' : 'Недоступен для отправки' })
      card.append(append(el('div', { className: 'venue-visit-bill-heading' }), label, status))
      const subtotal = settled?.payableMinor ?? sale?.lines.filter(line => line.tabId === tab.tabId).reduce((sum, line) => sum + linePayable(line), 0) ?? (orderId == null ? 0 : null)
      if (subtotal != null && !incident && !hasLegacyPayment && !hasLegacyLines) {
        const balance = el('dl', { className: 'venue-visit-bill-balances' })
        for (const [title, value] of [['Сумма', subtotal], ['Оплачено', settled?.paidMinor ?? 0], ['Остаток', subtotal - (settled?.paidMinor ?? 0)]] as const) {
          balance.append(append(el('div'), el('dt', { text: title }), el('dd', { text: money(value) })))
        }
        card.append(balance)
      }
      const actions = el('div', { className: 'venue-visit-bill-actions' })
      card.append(actions)
      if (!pending && tab.canAddItems && addHref) {
        const addItems = el('a', { className: 'button-secondary', text: 'Добавить позиции' })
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
      if (!pending && canStartCheckout && !settled && tab.canAddItems && subtotal != null) {
        const batches = order?.batches.filter(batch => batch.tabId === tab.tabId) ?? []
        const charge = sale?.lines.some(line => line.tabId === tab.tabId && line.source === 'SERVICE_CHARGE')
        const payable = batches.some(batch => batch.status === 'delivered') || charge
        if (batches.length && payable && batches.every(batch => canFreezeStatus.has(batch.status))) {
          actions.append(button(subtotal ? 'Начать расчёт' : 'Закрыть нулевой счёт', () =>
            send({ action: 'FREEZE_TAB', expectedTabPayableMinor: subtotal }, 0)))
        } else if (batches.some(batch => !canFreezeStatus.has(batch.status))) {
          card.append(el('p', { className: 'muted', text: 'Для расчёта завершите выдачу позиций этого счёта.' }))
        }
      }
      if (!pending && writableReport && settled && !settled.closed) {
        if (paymentTab === tab.tabId) append(card, paymentEditor(settled, extra => send(extra, settled.version)))
        else actions.append(button('Оплатить счёт', () => { paymentTab = tab.tabId; render() }, false))
      }
      const payments = sale?.payments.filter(payment => payment.tabId === tab.tabId) ?? []
      if (payments.length) {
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
            form.onsubmit = event => {
              event.preventDefault()
              if (reason.value.trim()) send({ action: 'VOID_PAYMENT', paymentId: payment.id, reason: reason.value.trim() }, settled.version)
            }
            append(amend, el('summary', { text: 'Исправить запись' }), append(form,
              el('p', { text: 'Это отменит запись оплаты и увеличит остаток. Реальные деньги не возвращаются.' }), reason, confirm))
            item.append(amend)
          }
          details.append(item)
        }
        card.append(details)
      }
      cards.append(card)
    }
    if (creating && !pending) {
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

  function paymentEditor(settlement: AccountingTabSettlement, send: (body: Partial<AccountingCommand>) => void) {
    const remaining = settlement.payableMinor - settlement.paidMinor
    const current = drafts.get(settlement.tabId)
    if (current && current.version !== settlement.version) {
      return append(el('div'), el('p', { text: 'Расчёт изменился. Проверьте остаток перед новой оплатой.' }),
        button('Начать оплату актуального остатка', () => { drafts.delete(settlement.tabId); render() }))
    }
    const draft = current ?? {
      version: settlement.version, method: 'CASH', partial: false, amount: accountingDecimal(remaining), components: {}, acknowledge: false
    }
    return accountingPaymentEditor({ remaining, draft, inferPartial: true, save: () => { drafts.set(settlement.tabId, draft) }, submit: send }).form
  }

  void load()
  return () => controller.abort()
}
