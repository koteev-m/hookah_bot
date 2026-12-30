import { onServiceChange, serviceReads, type VenueMonitor } from '../shared/venueEventMonitor'
import { registerVenueRecovery } from '../shared/venueRecovery'
import { staffBatches, venueOrderSource } from '../shared/utils/venueTabLabels'
import { changeBatch, confirmReward, keepRejectionDrafts, renderBatchActions, REJECT_REASONS, type BatchAction, type BatchActions } from './venueBatchActions'
import { hallOrderContextKeys } from './venueHallWorkspace'
import { parsePositiveInt } from '../shared/parse'
import { browserActor } from '../shared/api/webDevice'
import { getTelegramContext } from '../shared/telegram'
import { requestApi } from '../shared/api/request'
import { venueDate } from '../shared/api/seating'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  venueApproveShiftExtensionRequest,
  venueCloseOrder,
  venueExcludeOrderItem,
  venueGetOrderDetail,
  venueRejectShiftExtensionRequest,
  venueRestoreOrderItem,
  venueSetOrderItemDiscount
} from '../shared/api/venueApi'
import type {
  OrderBatchDto,
  OrderBatchItemDto,
  OrderBillDiscountDto,
  OrderDetailDto,
  OrderPendingShiftExtensionDto,
  VenueAccessDto
} from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { loyaltyAmount } from '../shared/ui/loyaltyAmount'
import { showToast } from '../shared/ui/toast'

function loyaltyTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Время неизвестно' : date.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })
}

const BATCH_STATUS: Record<OrderBatchDto['status'], string> = {
  new: 'Новая',
  accepted: 'Принята',
  cooking: 'Готовится',
  delivering: 'Выдаётся',
  delivered: 'Выдана',
  closed: 'Отклонена'
}

function orderTime(value: string, timezone?: string | null) {
  if (!Number.isFinite(Date.parse(value))) return 'Время неизвестно'
  if (timezone) {
    try { return venueDate(value, timezone) } catch { /* Legacy or unsupported venue zone */ }
  }
  return venueDate(value, 'UTC') + ' UTC'
}

type OrderDetailOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  orderId: number | null
  access: VenueAccessDto
  onBack: () => void
  onDenied: (error: ApiErrorInfo, guidance?: string) => void
  monitor?: VenueMonitor | null
  onProcessed?: () => void
  onTotal?: (amount: number, currency: string) => void
  refreshCompanion?: () => void
  backLabel?: string
}

type OrderDetailRefs = {
  title: HTMLHeadingElement
  created: HTMLSpanElement
  meta: HTMLParagraphElement
  status: HTMLParagraphElement
  refreshButton: HTMLButtonElement
  updatedAt: HTMLParagraphElement
  shiftExtensionCard: HTMLDivElement
  bill: HTMLDivElement
  batches: HTMLDivElement
  loyalty: HTMLDivElement
  managementNotice: HTMLDivElement
  actionsCard: HTMLDivElement
  actions: HTMLDivElement
  backButton: HTMLButtonElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
}

function buildApiDeps(isDebug: boolean) {
  return { isDebug, getAccessToken, clearSession }
}

function renderErrorActions(container: HTMLElement, actions: ApiErrorAction[]) {
  container.replaceChildren()
  actions.forEach((action) => {
    const button = document.createElement('button')
    button.textContent = action.label
    if (action.kind === 'secondary') {
      button.classList.add('button-secondary')
    }
    button.addEventListener('click', action.onClick)
    container.appendChild(button)
  })
}

function buildOrderDetailDom(root: HTMLDivElement, backLabel: string): OrderDetailRefs {
  const wrapper = el('div', { className: 'venue-order-detail' })
  const header = el('div', { className: 'card order-summary-head' })
  const title = el('h2', { text: 'Заказ' })
  const meta = el('p', { className: 'venue-order-sub', text: '' })
  const status = el('p', { className: 'venue-order-sub', text: '' })
  const refreshPanel = el('div', { className: 'button-row order-refresh-panel' })
  const refreshButton = el('button', { className: 'button-secondary venue-home-refresh' }) as HTMLButtonElement
  refreshButton.setAttribute('aria-label', 'Обновить заказ')
  refreshButton.title = 'Обновить заказ'
  const updatedAt = el('p', { className: 'order-updated-at', text: '' })
  updatedAt.hidden = true
  append(refreshPanel, refreshButton, updatedAt)
  const reference = el('div', { className: 'order-reference' })
  const created = el('span')
  append(reference, title, created)
  append(header, meta, reference, status, refreshPanel)

  const shiftExtensionCard = el('div', { className: 'card venue-order-extension-card' }) as HTMLDivElement
  shiftExtensionCard.hidden = true

  const bill = el('div', { className: 'card venue-order-bill' })

  const loyalty = el('div', { className: 'card venue-order-loyalty' }) as HTMLDivElement
  loyalty.hidden = true
  bill.after(loyalty)
  const managementNotice = el('div', { className: 'card' })
  append(
    managementNotice,
    el('h3', { text: 'Управление счётом' }),
    el('p', {
      className: 'venue-order-sub',
      text: 'Загружаем доступные действия по счёту.'
    })
  )

  const actions = el('div', { className: 'card venue-order-actions-card' })
  const actionsTitle = el('h3', { text: 'Весь заказ' })
  const buttons = el('div', { className: 'order-actions' })
  append(actions, actionsTitle, buttons)

  const backButton = el('button', { className: 'button-secondary', text: backLabel }) as HTMLButtonElement
  const batches = el('div', { className: 'order-batches' })

  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  append(wrapper, header, shiftExtensionCard, batches, bill, managementNotice, actions, backButton, error)
  root.replaceChildren(wrapper)

  bill.after(loyalty)
  return {
    loyalty,
    title,
    created,
    meta,
    status,
    refreshButton,
    updatedAt,
    shiftExtensionCard,
    bill,
    batches,
    managementNotice,
    actionsCard: actions,
    actions: buttons,
    backButton,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails
  }
}

function formatMoney(amountMinor: number, currency: string) {
  return loyaltyAmount(amountMinor, currency)
}

function formatDuration(minutes: number): string {
  if (minutes === 60) return '1 час'
  if (minutes % 60 === 0) return `${minutes / 60} ч`
  return `${minutes} мин`
}

type ShiftExtensionActionHandlers = {
  onApprove: (request: OrderPendingShiftExtensionDto) => void
  onReject: (request: OrderPendingShiftExtensionDto) => void
}

function renderShiftExtensionCard(
  container: HTMLElement,
  request: OrderPendingShiftExtensionDto | null | undefined,
  canConfirm: boolean,
  isUpdating: boolean,
  handlers: ShiftExtensionActionHandlers
) {
  container.replaceChildren()
  if (!request) {
    container.hidden = true
    return
  }
  container.hidden = false
  const title = el('h3', { text: 'Запрос на продление работы заведения' })
  const price = el('p', {
    className: 'venue-order-sub',
    text: `На ${formatDuration(request.durationMinutes)} — ${formatMoney(request.priceMinor, request.currency)}`
  })
  const state = el('p', { className: 'venue-order-sub', text: 'Гость ожидает подтверждения' })
  append(container, title, price, state)
  const actions = el('div', { className: 'order-actions venue-order-extension-actions' })
  const approve = el('button', { className: 'button-small', text: '✅ Подтвердить продление' }) as HTMLButtonElement
  const reject = el('button', { className: 'button-small button-secondary', text: '❌ Отказать' }) as HTMLButtonElement
  approve.disabled = !canConfirm || isUpdating
  reject.disabled = !canConfirm || isUpdating
  approve.title = canConfirm ? '' : 'Недостаточно прав'
  reject.title = canConfirm ? '' : 'Недостаточно прав'
  approve.addEventListener('click', () => handlers.onApprove(request))
  reject.addEventListener('click', () => handlers.onReject(request))
  append(actions, approve, reject)
  container.appendChild(actions)
}

function formatDiscount(amountMinor: number, currency: string) {
  return (amountMinor > 0 ? '−' : '') + formatMoney(amountMinor, currency)
}

function appendBillRow(container: HTMLElement, label: string, value: string, isTotal = false) {
  const row = el('div', { className: isTotal ? 'order-bill-row order-bill-total' : 'order-bill-row' })
  append(row, el('span', { text: label }), el('strong', { text: value }))
  container.appendChild(row)
}

function formatRefreshTime(date: Date): string {
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function renderDiscountRows(container: HTMLElement, title: string, discounts: OrderBillDiscountDto[]) {
  if (!discounts.length) return
  const block = el('div', { className: 'order-discount-list' })
  block.appendChild(el('p', { className: 'order-batch-comment', text: title }))
  discounts.forEach((discount) => {
    appendBillRow(block, discount.label || 'Акция', formatDiscount(discount.discountMinor, discount.currency))
  })
  container.appendChild(block)
}

function renderBill(container: HTMLElement, order: OrderDetailDto) {
  const bill = order.bill
  container.replaceChildren()
  container.appendChild(el('h3', { text: 'Счёт' }))
  if (bill.grossTotalMinor !== bill.finalPayableTotalMinor) {
    appendBillRow(container, 'Сумма до скидок', formatMoney(bill.grossTotalMinor, bill.currency))
  }
  if (bill.manualDiscountTotalMinor > 0) {
    appendBillRow(container, 'Скидка заведения', formatDiscount(bill.manualDiscountTotalMinor, bill.currency))
  }
  const appendDiscounts = (label: string, rows: OrderBillDiscountDto[], total: number) => {
    const applied = rows.filter(row => row.discountMinor > 0)
    if (applied.length) renderDiscountRows(container, label, applied)
    else if (total > 0) appendBillRow(container, label, formatDiscount(total, bill.currency))
  }
  appendDiscounts('Акции', bill.promoDiscounts, bill.promoDiscountTotalMinor)
  appendDiscounts('Лояльность', bill.loyaltyDiscounts, bill.loyaltyDiscountTotalMinor)
  if (bill.excludedTotalMinor > 0) {
    appendBillRow(container, 'Исключено из счёта', formatMoney(bill.excludedTotalMinor, bill.currency))
  }
  if (bill.canceledTotalMinor > 0) {
    appendBillRow(container, 'Отменено', formatMoney(bill.canceledTotalMinor, bill.currency))
  }
  if (bill.rejectedTotalMinor > 0) {
    appendBillRow(container, 'Отклонённые заявки', formatMoney(bill.rejectedTotalMinor, bill.currency))
  }
  const serviceCharges = bill.serviceCharges ?? []
  serviceCharges.forEach((charge) => {
    appendBillRow(container, charge.label, formatMoney(charge.totalMinor, charge.currency))
  })
  appendBillRow(container, 'Итого по заказу', formatMoney(bill.finalPayableTotalMinor, bill.currency), true)
  if (order.status === 'closed') {
    container.appendChild(
      el('p', {
        className: 'venue-order-sub',
        text: 'Счёт закрыт. Состав и итог доступны только для просмотра.'
      })
    )
  }

  if (bill.excludedItems?.length) {
    const excluded = el('div', { className: 'order-excluded-list' })
    excluded.appendChild(el('p', { className: 'order-batch-comment', text: 'Не входят в оплату' }))
    bill.excludedItems.forEach((item) => {
      const reason = item.reason ? ` · ${item.reason}` : ''
      const tabLabel = item.tabDisplayLabel ? `${item.tabDisplayLabel} · ` : ''
      excluded.appendChild(
        el('p', {
          className: 'venue-order-sub',
          text: `${tabLabel}${item.batchLabel}: ${item.name} ×${item.qty} — ${formatMoney(item.lineGrossMinor, item.currency)} · ${nonPayableStatusLabel(item.status)}${reason}`
        })
      )
    })
    container.appendChild(excluded)
  }
}

function renderItemPriceMeta(item: OrderBatchItemDto, discountLabel: string) {
  const parts: string[] = []
  if (item.currency && item.lineGrossMinor === item.linePayableMinor && !item.manualDiscountMinor && !item.promoDiscountMinor) {
    return formatMoney(item.linePayableMinor, item.currency)
  }
  if (item.lineGrossMinor > 0 && item.currency) {
    parts.push(`сумма ${formatMoney(item.lineGrossMinor, item.currency)}`)
  }
  if (item.manualDiscountMinor > 0 && item.currency) {
    parts.push(`скидка заведения ${formatDiscount(item.manualDiscountMinor, item.currency)}`)
  }
  if (item.promoDiscountMinor > 0 && item.currency) {
    parts.push(`${discountLabel} ${formatDiscount(item.promoDiscountMinor, item.currency)}`)
  }
  if (item.linePayableMinor > 0 && item.currency) {
    parts.push(`к оплате ${formatMoney(item.linePayableMinor, item.currency)}`)
  } else if (item.currency && (item.lineGrossMinor > 0 || item.promoDiscountMinor > 0 || item.manualDiscountMinor > 0)) {
    parts.push(`к оплате ${formatMoney(0, item.currency)}`)
  }
  return parts.join(' · ')
}

function renderItemStatusMeta(item: OrderBatchItemDto) {
  const parts: string[] = []
  if (item.itemStatus === 'canceled') {
    parts.push(`Отменено${item.canceledReasonText ? `: ${item.canceledReasonText}` : ''}`)
  }
  if (item.isExcluded) {
    parts.push(`Исключено${item.excludedReasonText ? `: ${item.excludedReasonText}` : ''}`)
  }
  if (item.discountPercent) {
    parts.push(`Скидка заведения ${item.discountPercent}%`)
  }
  return parts.join(' · ')
}

function nonPayableStatusLabel(status: string) {
  if (status === 'excluded') return 'исключено'
  if (status === 'canceled') return 'отменено'
  if (status === 'rejected_batch') return 'отклонённая заявка'
  return status
}

type BillItemActionHandlers = {
  onExclude: (item: OrderBatchItemDto) => void
  onRestore: (item: OrderBatchItemDto) => void
  onDiscount: (item: OrderBatchItemDto) => void
}

function renderBillItemControls(
  container: HTMLElement,
  item: OrderBatchItemDto,
  order: OrderDetailDto,
  handlers: BillItemActionHandlers
) {
  if (order.status === 'closed' || item.itemStatus !== 'active') {
    return
  }
  const controls = el('div', { className: 'order-actions bill-item-actions' })
  if (item.isExcluded) {
    const restore = el('button', { className: 'button-small button-secondary', text: 'Вернуть в счёт' }) as HTMLButtonElement
    restore.addEventListener('click', () => handlers.onRestore(item))
    controls.appendChild(restore)
  } else {
    const exclude = el('button', { className: 'button-small button-secondary', text: 'Исключить' }) as HTMLButtonElement
    exclude.addEventListener('click', () => handlers.onExclude(item))
    controls.appendChild(exclude)
    if (item.isPromotionReward || item.hasActivePromotionReward) {
      controls.appendChild(
        el('span', {
          className: 'promotion-reward-manual-discount-note',
          text: 'На эту позицию уже действует акция. Ручную скидку применить нельзя.'
        })
      )
    } else {
      const discount = el('button', {
        className: 'button-small button-secondary',
        text: item.discountPercent ? `Скидка ${item.discountPercent}%` : 'Скидка'
      }) as HTMLButtonElement
      discount.addEventListener('click', () => handlers.onDiscount(item))
      controls.appendChild(discount)
    }
  }
  container.appendChild(controls)
}

function renderBatches(
  container: HTMLElement,
  order: OrderDetailDto,
  canEditBill: boolean,
  handlers: BillItemActionHandlers & BatchActions
) {
  container.replaceChildren()
  if (!order.batches.length) {
    container.appendChild(el('p', { className: 'venue-empty', text: 'Заявок нет.' }))
    return
  }
  const discountLabel =
    order.bill.promoDiscountTotalMinor > 0 && order.bill.loyaltyDiscountTotalMinor > 0
      ? 'Акции и лояльность'
      : order.bill.loyaltyDiscountTotalMinor > 0
        ? 'Лояльность'
        : 'Акции'
  const fresh = el('section', { className: 'order-send-group' })
  const handled = el('section', { className: 'order-send-group' })
  fresh.append(el('h3', { text: 'Новые позиции — ожидают принятия' }))
  handled.append(el('h3', { text: 'Принятые и завершённые отправки' }))
  staffBatches(order.batches).forEach((batch) => {
    const label = `Отправка №${batch.batchId}`
    const tab = batch.tabId == null ? 'Отдельный счёт не указан' : batch.tabDisplayLabel || 'Счёт не определён'
    const card = el('section', { className: 'order-batch' })
    card.dataset.batchId = String(batch.batchId)
    card.id = `order-send-${batch.batchId}`
    card.setAttribute('aria-label', `${label} · ${tab}`)
    const header = el('div', { className: 'order-batch-header' })
    const state = el('span', { className: 'service-state', text: BATCH_STATUS[batch.status] })
    state.dataset.state = batch.status
    append(header, el('strong', { text: tab }), state)
    const reference = el('small', { className: 'order-batch-comment', text: label })
    const source = batch.source === 'STAFF' ? 'Персонал' : venueOrderSource(batch.source)
    const meta = el('p', { className: 'order-batch-comment', text: `${orderTime(batch.createdAt, order.timezone)} · ${source}` })
    meta.append(' · ', reference)
    const comment = batch.comment?.trim() ? el('p', { className: 'order-batch-comment', text: batch.comment }) : null
    const list = el('div', { className: 'order-items' })
    batch.items.forEach((item) => {
      const row = el('div', {
        className: item.isPromotionReward ? 'order-item order-item-promotion-reward' : 'order-item'
      })
      const info = el('div', { className: 'order-item-main' })
      info.appendChild(el('span', { className: 'order-item-name', text: item.name }))
      if (item.isPromotionReward) {
        info.appendChild(el('span', { className: 'promotion-reward-badge', text: 'Подарок по акции' }))
      }
      if (item.selectedOption?.name) {
        info.appendChild(el('span', { className: 'order-item-details', text: `Вкус: ${item.selectedOption.name}` }))
      }
      if (item.preferenceNote) {
        info.appendChild(el('span', { className: 'order-item-details', text: `Пожелание: ${item.preferenceNote}` }))
      }
      const statusMeta = renderItemStatusMeta(item)
      const priceMeta = renderItemPriceMeta(item, discountLabel)
      if (statusMeta) {
        info.appendChild(el('span', { className: 'order-item-details', text: statusMeta }))
      }
      if (priceMeta) {
        info.appendChild(el('span', { className: 'order-item-details', text: priceMeta }))
      }
      append(row, info, el('span', { className: 'order-item-qty', text: `×${item.qty}` }))
      if (canEditBill && batch.status !== 'closed') {
        renderBillItemControls(info, item, order, handlers)
      }
      list.appendChild(row)
    })
    append(card, header, meta, comment, list)
    if (batch.rejectedReasonCode) {
      const reason = REJECT_REASONS.find(entry => entry.value === batch.rejectedReasonCode)?.label ?? 'Другая причина'
      const rejectMeta = el('p', { className: 'venue-order-sub', text: `Отказ: ${reason}${batch.rejectedReasonText ? ` · ${batch.rejectedReasonText}` : ''}` })
      card.appendChild(rejectMeta)
    }
    const appliedDiscounts = batch.promotionDiscounts.filter(row => row.discountMinor > 0)
    if (appliedDiscounts.length) {
      const promoList = el('div', { className: 'order-discount-list' })
      promoList.appendChild(el('p', { className: 'order-batch-comment', text: 'Скидки по заявке' }))
      appliedDiscounts.forEach((discount) => {
        appendBillRow(promoList, discount.label || 'Акция', formatDiscount(discount.discountMinor, discount.currency))
      })
      card.appendChild(promoList)
    }
    if (order.status !== 'closed') renderBatchActions(card, batch, `${label} · ${tab}`, handlers)
    const group = batch.status === 'new' ? fresh : handled
    group.appendChild(card)
  })
  if (fresh.children.length > 1) container.append(fresh)
  if (handled.children.length > 1) container.append(handled)
}

export function renderVenueOrderDetailScreen(options: OrderDetailOptions) {
  const { root, backendUrl, isDebug, venueId, orderId, access, onBack } = options
  if (!root) return () => undefined
  const refs = buildOrderDetailDom(root, options.backLabel ?? 'Назад к очереди')
  const deps = buildApiDeps(isDebug)

  let disposed = false
  let dismissOrderToast: (() => void) | undefined
  const showOrderToast = (message: string) => {
    if (isCurrentOrderContext()) dismissOrderToast = showToast(message)
  }
  let loadAbort: AbortController | null = null
  let loadSeq = 0
  let isLoading = false
  let settlementFocused = false
  let highlightedTarget: string | null = null
  let isUpdating = false
  let lastSuccessfulRefreshAt: Date | null = null

  const canUpdate = access.permissions.includes('ORDER_STATUS_UPDATE')
  const canReject = access.role !== 'STAFF'
  const canEditBill = access.duty?.canWork !== false && access.role !== 'STAFF'
  const canConfirmShiftExtension = access.permissions.includes('SHIFT_EXTENSION_CONFIRM')

  const updateRefreshState = () => {
    refs.refreshButton.disabled = isLoading || isUpdating || !orderId
    refs.refreshButton.setAttribute('aria-busy', String(isLoading))
    refs.updatedAt.textContent = lastSuccessfulRefreshAt ? `Обновлено ${formatRefreshTime(lastSuccessfulRefreshAt)}` : ''
    refs.updatedAt.hidden = !lastSuccessfulRefreshAt
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  // A write may be the first indication of revoked access, even when polling is paused.
  const denied = (error: ApiErrorInfo, guidance?: string) => {
    if (error.status !== 401 && error.status !== 403) return false
    if (isCurrentOrderContext()) options.onDenied(error, error.status === 403 ? guidance : undefined)
    return true
  }

  const showError = (error: ApiErrorInfo) => {
    if (denied(error)) return
    const normalized = normalizeErrorCode(error)
    if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) {
      clearSession(undefined, 'venue')
    }
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.error.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    const actions: ApiErrorAction[] = presentation.actions.length
      ? presentation.actions.map((action) =>
          action.label === 'Повторить' ? { ...action, onClick: () => void load() } : action
        )
      : [{ label: 'Повторить', kind: 'primary' as const, onClick: () => void load() }]
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  const renderActions = (order: OrderDetailDto) => {
    refs.actions.replaceChildren()
    const canOpenShift = access.duty?.canWork !== false && (access.role === 'OWNER' || access.role === 'MANAGER' || access.role === 'STAFF' && !order.accountingShiftClosed)
    const closedShift = order.status === 'closed' && canOpenShift ? order.accountingShiftId : null
    refs.actionsCard.hidden = order.status === 'closed' ? !closedShift : !canUpdate
    if (refs.actionsCard.hidden) return
    if (closedShift) {
      const target = new URLSearchParams({ av: String(venueId), shift: String(closedShift), sale: `order:${order.orderId}` })
      const context = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
      if (context.get('hallVenue') === String(venueId) && (context.has('hallVisitId') || context.has('hallTableId'))) {
        for (const key of hallOrderContextKeys) {
          const value = context.get(key)
          if (value) target.set(key, value)
        }
      } else if (context.get('accountingVenue') === String(venueId) && context.get('accountingShift') === String(closedShift)) {
        for (const key of ['list', 'filter']) {
          const value = context.get(key)
          if (value) target.set(key, value)
        }
      }
      const settlement = el('a', { className: 'button-small', text: 'Открыть расчёт в смене' })
      settlement.href = `#/accounting?${target}`
      refs.actions.append(settlement)
    }
    if (order.status === 'closed') return
    if (order.supportsBatchActions !== true) {
      refs.actions.append(el('p', { className: 'venue-order-sub',
        text: 'Сервер ещё не поддерживает обработку отдельных отправок. Обновите заказ после обновления сервера.' }))
      return
    }
    const pending = order.batches.some(batch => !['delivered', 'closed'].includes(batch.status))
    if (pending || !order.batches.length || order.hasUnsettledSplitBill) {
      const reason = pending || !order.batches.length
        ? 'Чтобы завершить заказ, сначала обработайте все отправки и выдайте принятые позиции.'
        : 'Сначала завершите расчёт по отдельным счетам в карточке стола. Затем обновите заказ.'
      refs.actions.append(el('p', { className: 'venue-order-sub', text: reason }))
      return
    }
    const closeButton = el('button', { className: 'button-small', text: 'Завершить весь заказ' })
    closeButton.addEventListener('click', () => void closeOrder(order))
    refs.actions.append(closeButton)
  }

  const renderManagementNotice = () => {
    refs.managementNotice.hidden = canEditBill
    if (canEditBill) return
    refs.managementNotice.replaceChildren()
    refs.managementNotice.appendChild(el('h3', { text: 'Управление счётом' }))
    refs.managementNotice.appendChild(
      el('p', {
        className: 'venue-order-sub',
        text: access.duty?.canWork === false ? 'Вне смены счёт доступен только для просмотра.'
          : 'Счёт доступен только для просмотра. Скидки заведения и исключение позиций доступны менеджеру или владельцу.'
      })
    )
  }

  const applyBillMutationResult = (message: string) => {
    showOrderToast(message)
    options.onProcessed?.()
    void load()
  }

  const excludeItem = async (item: OrderBatchItemDto) => {
    if (!orderId || isUpdating || !canEditBill) return
    const reasonText = window.prompt('Причина исключения из счёта', item.excludedReasonText ?? '')?.trim()
    if (!reasonText) return
    isUpdating = true
    const result = await venueExcludeOrderItem(
      backendUrl,
      { venueId, orderId, batchItemId: item.batchItemId, body: { reasonText } },
      deps
    )
    if (!isCurrentOrderContext()) return
    isUpdating = false
    if (!result.ok) {
      showError(result.error)
      return
    }
    applyBillMutationResult('Позиция исключена из счёта')
  }

  const restoreItem = async (item: OrderBatchItemDto) => {
    if (!orderId || isUpdating || !canEditBill) return
    isUpdating = true
    const result = await venueRestoreOrderItem(
      backendUrl,
      { venueId, orderId, batchItemId: item.batchItemId },
      deps
    )
    if (!isCurrentOrderContext()) return
    isUpdating = false
    if (!result.ok) {
      showError(result.error)
      return
    }
    applyBillMutationResult('Позиция возвращена в счёт')
  }

  const setItemDiscount = async (item: OrderBatchItemDto) => {
    if (!orderId || isUpdating || !canEditBill) return
    const current = item.discountPercent ?? 0
    const raw = window.prompt('Скидка на позицию, % (0-100). 0 убирает скидку.', String(current))?.trim()
    if (raw === undefined) return
    const discountPercent = Number(raw)
    if (!Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 100) {
      showOrderToast('Введите целое число от 0 до 100')
      return
    }
    isUpdating = true
    const result = await venueSetOrderItemDiscount(
      backendUrl,
      { venueId, orderId, batchItemId: item.batchItemId, body: { discountPercent } },
      deps
    )
    if (!isCurrentOrderContext()) return
    isUpdating = false
    if (!result.ok) {
      showError(result.error)
      return
    }
    applyBillMutationResult(discountPercent === 0 ? 'Скидка убрана' : 'Скидка сохранена')
  }

  const approveShiftExtension = async (request: OrderPendingShiftExtensionDto) => {
    if (isUpdating || !canConfirmShiftExtension) return
    isUpdating = true
    const result = await venueApproveShiftExtensionRequest(backendUrl, { venueId, requestId: request.requestId }, deps)
    if (!isCurrentOrderContext()) return
    isUpdating = false
    if (!result.ok) {
      showError(result.error)
      return
    }
    options.onProcessed?.()
    showOrderToast('Продление подтверждено')
    void load()
  }

  const rejectShiftExtension = async (request: OrderPendingShiftExtensionDto) => {
    if (isUpdating || !canConfirmShiftExtension) return
    const reasonText = window.prompt('Причина отказа (необязательно)', '')?.trim()
    if (reasonText === undefined) return
    isUpdating = true
    const result = await venueRejectShiftExtensionRequest(
      backendUrl,
      { venueId, requestId: request.requestId, body: { reasonText: reasonText || undefined } },
      deps
    )
    if (!isCurrentOrderContext()) return
    isUpdating = false
    if (!result.ok) {
      showError(result.error)
      return
    }
    options.onProcessed?.()
    showOrderToast('Продление отклонено')
    void load()
  }

  const startAction = () => {
    ++loadSeq
    loadAbort?.abort()
    loadAbort = null
    hideError()
    isUpdating = true
    refs.batches.inert = true
    refs.actions.inert = true
    updateRefreshState()
  }

  const finishAction = (message: string, error?: ApiErrorInfo) => {
    if (!isCurrentOrderContext()) return
    isUpdating = false
    updateRefreshState()
    if (error) {
      showError(error)
      if (disposed) return
      if (error.status === 409 || error.status === 404 || error.status === 400) {
        refs.errorTitle.textContent = 'Изменение не применено'
        refs.errorMessage.textContent = error.status === 409 && error.message
          ? error.message
          : 'Проверьте заведение и обновите заказ. Состав или статус отправки мог измениться.'
      }
      renderErrorActions(refs.errorActions, [{ label: 'Обновить заказ', kind: 'primary', onClick: () => void load() }])
      refs.error.tabIndex = -1
      refs.error.focus()
      return
    }
    showOrderToast(message)
    options.onProcessed?.()
    void load()
  }

  const updateBatch = async (order: OrderDetailDto, batch: OrderBatchDto, action: BatchAction) => {
    if (!orderId || isLoading || isUpdating || !canUpdate || !isCurrentOrderContext()) return
    if (order.supportsBatchActions !== true) return
    if (action.nextStatus === 'rejected' && (!canReject || batch.status !== 'new')) return
    if (action.nextStatus === 'delivered' && !confirmReward(order, batch)) return
    startAction()
    const result = await changeBatch(backendUrl, venueId, orderId, batch, action, deps)
    const message = action.nextStatus === 'accepted' ? 'Позиции приняты'
      : action.nextStatus === 'delivered' ? 'Позиции выданы' : 'Отправка отклонена'
    finishAction(message, result.ok ? undefined : result.error)
  }

  const closeOrder = async (order: OrderDetailDto) => {
    if (!orderId || isLoading || isUpdating || !canUpdate || !isCurrentOrderContext()) return
    if (order.supportsBatchActions !== true) return
    if (!window.confirm('Завершить весь заказ? Он уйдёт из активных. Изменить позиции будет нельзя. Оплата автоматически не регистрируется.')) return
    startAction()
    const expectedBatchIds = order.batches.map(batch => batch.batchId)
    const result = await venueCloseOrder(backendUrl, { venueId, orderId, expectedBatchIds }, deps)
    finishAction('Заказ завершён', result.ok ? undefined : result.error)
  }

  const correctionDrafts = new Map<number, { reason: string; requestId: string }>()
  const unitDrafts = new Map<number, { reason: string; requestId: string }>()
  const issueRequests = new Map<number, string>()
  const actorScope = (browserActor() ?? getTelegramContext().telegramUserId)
  const isCurrentOrderContext = () => !disposed && (browserActor() ?? getTelegramContext().telegramUserId) === actorScope
  const unitDraftKey = actorScope && canEditBill
    ? `hookah:loyalty-unit:${new URL(backendUrl || window.location.origin, window.location.origin).origin}:${actorScope}:${venueId}:${orderId}`
    : null
  try {
    const saved = unitDraftKey && JSON.parse(window.sessionStorage.getItem(unitDraftKey) ?? 'null')
    if (saved && typeof saved.at === 'number' && Date.now() - saved.at < 86_400_000 && Array.isArray(saved.items)) {
      for (const [id, draft] of saved.items.slice(0, 100)) if (Number.isSafeInteger(id) && typeof draft?.reason === 'string' && typeof draft?.requestId === 'string') unitDrafts.set(id, draft)
    }
  } catch { /* Storage is optional; server idempotency remains authoritative. */ }
  const saveUnitDrafts = () => {
    if (!unitDraftKey || !isCurrentOrderContext()) return
    try {
      if (unitDrafts.size) window.sessionStorage.setItem(unitDraftKey, JSON.stringify({ at: Date.now(), items: [...unitDrafts].slice(0, 100) }))
      else window.sessionStorage.removeItem(unitDraftKey)
    } catch { /* Keep the current input when storage is unavailable. */ }
  }
  const loyaltyError = (error: ApiErrorInfo) => {
    if (denied(error, 'Финансовую корректировку выполняет только управляющий или владелец. Проверьте роль и заведение.')) return ''
    if ((error.status === 400 || error.status === 409) && error.message) return error.message
    return 'Результат операции не подтверждён. Введённая причина сохранена; повторите тот же запрос или обновите заказ.'
  }
  const renderLoyalty = (order: OrderDetailDto) => {
    refs.loyalty.replaceChildren()
    const manages = canEditBill
    const rewards = order.loyaltyRewards ?? []
    const expenses = !manages ? [] : order.loyaltyExpenses ?? []
    const units = !manages ? [] : order.loyaltyUnits ?? []
    const history = !manages ? [] : order.loyaltyHistory ?? []
    refs.loyalty.hidden = rewards.length + expenses.length + units.length + history.length === 0
    if (refs.loyalty.hidden) return
    refs.loyalty.append(el('h3', { text: 'Награды лояльности' }))
    const lines = new Map(order.batches.flatMap(batch => batch.items.map(item =>
      [item.batchItemId, { name: item.name, tab: batch.tabDisplayLabel }] as const)))
    for (const reward of rewards) {
      const line = lines.get(reward.batchItemId)
      if (line) refs.loyalty.append(el('p', { text: [line.name, line.tab].filter(Boolean).join(' · ') }))
      const state = reward.origin === 'LEGACY' ? 'Историческое состояние: выдача новой политикой не подтверждалась.'
        : reward.status === 'RESERVED' ? 'Награда зарезервирована. Бесплатный кальян ещё не выдан.'
          : reward.status === 'APPLIED' ? 'Награда использована. Выдача подтверждена.'
            : reward.venueFunded ? 'Награда отменена до выдачи. Повторно использовать её нельзя.' : 'Резерв этой позиции отменён. Доступная награда возвращена гостю для нового заказа.'
      refs.loyalty.appendChild(el('strong', { text: `Позиция ${reward.batchItemId}: ${state}` }))
      if (reward.venueFunded && reward.status !== 'CANCELED') refs.loyalty.appendChild(el('p', { className: 'status', text: 'Бонус предоставляется за счёт заведения. Сумма счёта гостя не меняется.' }))
      if (reward.origin === 'PAYMENT_POLICY' && reward.status === 'RESERVED' && canUpdate) {
        refs.loyalty.appendChild(el('p', { className: 'status', text: 'Подтверждайте только фактическую выдачу. Кнопка выдачи подтверждает все действующие позиции этой отправки. После выдачи автоматического возврата награды нет.' }))
        const issue = el('button', { className: 'button-secondary', text: 'Подтвердить выдачу наградного кальяна' }) as HTMLButtonElement
        const resultText = el('p', { className: 'status' }); resultText.setAttribute('role', 'status')
        issue.disabled = isUpdating
        issue.addEventListener('click', async () => {
          if (!isCurrentOrderContext() || isUpdating) return
          if (!window.confirm(`Подтвердить, что наградной кальян по позиции ${reward.batchItemId} фактически выдан? Награда станет использованной. Обычная отмена её не вернёт.${reward.venueFunded ? ' Будет учтён бонус за счёт заведения; счёт гостя не изменится.' : ''}`)) return
          const requestId = issueRequests.get(reward.id) ?? crypto.randomUUID(); issueRequests.set(reward.id, requestId)
          isUpdating = true; issue.disabled = true
          const result = await requestApi(backendUrl, `/api/venue/orders/${order.orderId}/loyalty/${reward.id}/confirm-delivery?venueId=${venueId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, reason: '' })
          }, deps)
          if (!isCurrentOrderContext()) return
          isUpdating = false; issue.disabled = false
          if (!result.ok) { resultText.textContent = loyaltyError(result.error); return }
          issueRequests.delete(reward.id); void load()
        })
        append(refs.loyalty, issue, resultText)
      }
      if (reward.status === 'CANCELED') { unitDrafts.delete(-reward.id); saveUnitDrafts() }
      if (reward.origin === 'PAYMENT_POLICY' && reward.status === 'RESERVED' && reward.venueFunded && canEditBill) {
        refs.loyalty.appendChild(el('p', { className: 'status', text: 'Если этот бонус не будет выдан, управляющий может завершить только его компенсационный резерв. Количество и цены соседних единиц, закрытый счёт и оплаты останутся прежними. Недействительное право не вернётся в доступные награды; расход выдачи не возникнет.' }))
        const key = -reward.id
        const input = el('textarea', { className: 'venue-input' }) as HTMLTextAreaElement
        input.setAttribute('aria-label', 'Причина отмены невыданного бонуса'); input.value = unitDrafts.get(key)?.reason ?? ''
        const button = el('button', { className: 'button-secondary', text: 'Отменить невыданный бонус' }) as HTMLButtonElement
        const message = el('p', { className: 'status' }); message.setAttribute('role', 'status')
        input.addEventListener('input', () => { const old = unitDrafts.get(key); unitDrafts.set(key, { reason: input.value, requestId: old?.reason.trim() === input.value.trim() ? old.requestId : '' }); saveUnitDrafts() })
        button.disabled = isUpdating
        button.addEventListener('click', async () => {
          if (!isCurrentOrderContext() || isUpdating) return
          const reason = input.value.trim()
          if (!reason || Array.from(reason).length > 500) { message.textContent = 'Укажите причину отмены до 500 символов.'; return }
          if (!window.confirm('Отменить только невыданный бонус за счёт заведения? Скидка и исторический счёт сохранятся. Недействительная награда не станет доступной снова; расход выдачи не создаётся.')) return
          const old = unitDrafts.get(key)
          const requestId = old?.requestId && old.reason.trim() === reason ? old.requestId : crypto.randomUUID()
          unitDrafts.set(key, { reason: input.value, requestId }); saveUnitDrafts()
          isUpdating = true; button.disabled = true; input.disabled = true
          const result = await requestApi<{ replayed: boolean }>(backendUrl, `/api/venue/orders/${order.orderId}/loyalty/${reward.id}/cancel-compensation?venueId=${venueId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, reason })
          }, deps)
          if (!isCurrentOrderContext()) return
          isUpdating = false; button.disabled = false; input.disabled = false
          if (!result.ok) { message.textContent = `${loyaltyError(result.error)} Ввод сохранён.`; return }
          unitDrafts.delete(key); saveUnitDrafts(); showOrderToast(result.data.replayed ? 'Отмена уже была выполнена. Обновляем состояние.' : 'Невыданный бонус отменён; счёт сохранён'); void load()
        })
        append(refs.loyalty, input, button, message)
      }
      if (reward.origin === 'PAYMENT_POLICY' && reward.status === 'APPLIED' && canEditBill && reward.correctionAllowed) {
        refs.loyalty.appendChild(el('p', { className: 'status', text: 'Ошибочную отметку выдачи можно исправить с причиной: действующая позиция вернётся в резерв. Для отменённой позиции заработанное право возвращается только если оно действительно; неиспользованная компенсация заведения завершается. Денежного возврата нет.' }))
        const input = el('input', { className: 'venue-input' }) as HTMLInputElement
        input.setAttribute('aria-label', 'Причина исправления выдачи'); input.placeholder = 'Причина ошибочной отметки о выдаче'
        input.value = correctionDrafts.get(reward.id)?.reason ?? ''
        const button = el('button', { className: 'button-secondary', text: 'Исправить ошибочную выдачу' }) as HTMLButtonElement
        const message = el('p', { className: 'status' }); message.setAttribute('role', 'status')
        button.disabled = isUpdating
        button.addEventListener('click', async () => {
          if (!isCurrentOrderContext() || isUpdating) return
          const reason = input.value.trim()
          if (!reason || Array.from(reason).length > 500) { message.textContent = 'Укажите причину до 500 символов.'; return }
          if (!window.confirm('Исправить ошибочную отметку о выдаче? Счёт и подтверждённые оплаты не меняются. История и причина сохранятся; действующая позиция снова будет ожидать подтверждения выдачи.')) return
          let draft = correctionDrafts.get(reward.id)
          if (!draft || draft.reason !== reason) { draft = { reason, requestId: crypto.randomUUID() }; correctionDrafts.set(reward.id, draft) }
          isUpdating = true; button.disabled = true
          const result = await requestApi(backendUrl, `/api/venue/orders/${order.orderId}/loyalty/${reward.id}/correct-delivery?venueId=${venueId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft)
          }, deps)
          if (!isCurrentOrderContext()) return
          isUpdating = false; button.disabled = false
          if (!result.ok) { message.textContent = loyaltyError(result.error); return }
          correctionDrafts.delete(reward.id); showOrderToast('Ошибочная выдача исправлена; история сохранена'); void load()
        })
        append(refs.loyalty, input, button, message)
      }
    }
    if (!manages) refs.loyalty.append(
      el('p', { className: 'status', text: 'Прогресс начисляется за выданные позиции после полной оплаты их счёта. Бесплатный кальян не участвует в накоплении.' }),
      el('p', { className: 'status', text: 'Обнаружена ошибка в начислении? Передайте заказ управляющему. Изменить бонус самостоятельно нельзя.' }))
    if (units.length) {
      append(refs.loyalty, el('h4', { text: 'История начислений' }),
        el('p', { className: 'status', text: 'Начисление основано на полной подтверждённой оплате конкретного счёта и выдаче позиции. Остальные счета могут оставаться открытыми. Цена позиции указана до скидок.' }))
      const eligible = units.filter(unit => unit.canCorrect)
      for (const unit of units) {
        const row = el('section', { className: 'loyalty-unit-entry' })
        const tab = lines.get(unit.batchItemId)?.tab
        append(row,
          el('strong', { text: `${unit.name} · ${unit.unitIndex} из ${unit.qty}` }),
          tab ? el('p', { text: tab }) : null,
          el('p', { text: `Заявка №${unit.batchId} · ${loyaltyAmount(unit.priceMinor, unit.currency)}` }),
          el('p', { className: 'status', text: unit.earnedAt ? `Начислено ${loyaltyTime(unit.earnedAt)}` : 'Дата начисления неизвестна' }))
        if (!unit.correctedAt && unit.active === false) row.append(el('strong', { text: 'Больше не учитывается' }))
        if (unit.correctedAt) {
          unitDrafts.delete(unit.id)
          const actor = unit.correctedByLabel || (unit.correctedBy ? `сотрудник №${unit.correctedBy}` : 'Исполнитель не указан')
          append(row, el('strong', { text: `Исправлено ${loyaltyTime(unit.correctedAt)}` }),
            el('p', { text: `${actor} · Причина: ${unit.correctionReason || 'не указана'}` }))
        }
        refs.loyalty.append(row)
      }
      if (eligible.length) refs.loyalty.append(el('h4', { text: 'Корректировка начисления' }), el('p', { className: 'status', text: 'Исправляется только выбранная единица. Цены, закрытый счёт и оплаты не меняются. Обещанная скидка сохраняется за счёт заведения. Расход возникает после выдачи, без долга гостя и удержания будущих наград.' }))
      saveUnitDrafts()
      if (!eligible.length) refs.loyalty.appendChild(el('p', { className: 'status', text: 'Нет единиц для корректировки. Изменённые начисления повторно не исправляются.' }))
      else {
        const select = el('select', { className: 'venue-input' }) as HTMLSelectElement
        select.setAttribute('aria-label', 'Единица для корректировки')
        const placeholder = el('option', { text: 'Выберите одну единицу кальяна' }); placeholder.value = ''; select.appendChild(placeholder)
        for (const unit of eligible) { const option = el('option', { text: `${unit.name} · заявка ${unit.batchId} · единица ${unit.unitIndex} из ${unit.qty}` }) as HTMLOptionElement; option.value = String(unit.id); select.appendChild(option) }
        const pending = eligible.find(unit => unitDrafts.has(unit.id)); if (pending) select.value = String(pending.id)
        const basis = el('p', { className: 'status' })
        const reason = el('textarea', { className: 'venue-input' }) as HTMLTextAreaElement
        reason.setAttribute('aria-label', 'Причина корректировки начисления'); reason.placeholder = 'Почему эта единица была учтена ошибочно'
        const count = el('p', { className: 'status' })
        const button = el('button', { className: 'button-secondary', text: 'Исправить начисление выбранной единицы' }) as HTMLButtonElement
        const message = el('p', { className: 'status' }); message.setAttribute('role', 'status')
        const remember = () => {
          const id = Number(select.value); if (!id) return
          const old = unitDrafts.get(id)
          unitDrafts.set(id, { reason: reason.value, requestId: old?.reason.trim() === reason.value.trim() ? old.requestId : '' }); saveUnitDrafts()
        }
        const update = (restore = false) => {
          const unit = eligible.find(item => item.id === Number(select.value))
          if (restore) reason.value = unit ? unitDrafts.get(unit.id)?.reason ?? '' : ''
          basis.textContent = unit ? `Выбрана единица ${unit.unitIndex} из ${unit.qty} · ${loyaltyAmount(unit.priceMinor, unit.currency)} до скидок.` : 'Выберите конкретную единицу. Соседние оплаченные единицы останутся без изменений.'
          count.textContent = `${Array.from(reason.value).length}/500 символов`
          button.disabled = !unit || isUpdating; reason.disabled = !unit || isUpdating; select.disabled = isUpdating
        }
        select.addEventListener('change', () => { message.textContent = ''; update(true) })
        reason.addEventListener('input', () => { remember(); update() })
        button.addEventListener('click', async () => {
          if (!isCurrentOrderContext() || isUpdating) return
          const unit = eligible.find(item => item.id === Number(select.value)); if (!unit) return
          const text = reason.value.trim()
          if (!text || Array.from(text).length > 500) { message.textContent = 'Укажите конкретную причину до 500 символов. Ввод сохранён.'; return }
          if (!window.confirm(`Исправить начисление за «${Array.from(unit.name).slice(0, 80).join('')}», единица ${unit.unitIndex} из ${unit.qty}? Закрытый счёт и оплаты не меняются. Обещанная скидка сохраняется за счёт заведения. Причина: ${Array.from(text).slice(0, 160).join('')}`)) return
          const draft = unitDrafts.get(unit.id)
          const requestId = draft?.requestId && draft.reason.trim() === text ? draft.requestId : crypto.randomUUID()
          unitDrafts.set(unit.id, { reason: reason.value, requestId }); saveUnitDrafts()
          isUpdating = true; update(); message.textContent = 'Сохраняем корректировку…'
          const result = await requestApi<{ replayed: boolean }>(backendUrl, `/api/venue/orders/${order.orderId}/loyalty/units/${unit.id}/correct?venueId=${venueId}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, reason: text })
          }, deps)
          if (!isCurrentOrderContext()) return
          isUpdating = false; update()
          if (!result.ok) { message.textContent = `${loyaltyError(result.error)} Введённая причина сохранена.`; return }
          unitDrafts.delete(unit.id); saveUnitDrafts()
          showOrderToast(result.data.replayed ? 'Корректировка уже была выполнена. Показаны актуальные данные.' : 'Начисление одной единицы исправлено; счёт гостя сохранён')
          void load()
        })
        update(true); append(refs.loyalty, select, basis, reason, count, button, message)
      }
    }
    if (history.length) {
      refs.loyalty.appendChild(el('h4', { text: 'История награды' }))
      for (const entry of history) {
        const confirmed = entry.action === 'DELIVERY_CONFIRMED'
        const title = confirmed ? 'Выдача награды подтверждена' : entry.action === 'DELIVERY_CORRECTED' ? 'Исправлена отметка о выдаче' : 'Отменена компенсация'
        const record = el('section', { className: 'loyalty-history-entry' })
        const result = confirmed ? 'Награда использована: фактическая выдача подтверждена.' : entry.action === 'DELIVERY_CORRECTED'
          ? 'Исправление сохранено. Текущее состояние награды показано выше.'
          : 'Невыданный бонус отменён. Недействительное право не возвращается в доступные награды.'
        append(record,
          el('p', { text: title }),
          el('p', { text: `${entry.itemName} · одна наградная единица · позиция №${entry.batchItemId} · награда №${entry.redemptionId}` }),
          el('p', { className: 'status', text: `${loyaltyTime(entry.occurredAt)} · сотрудник №${entry.actorUserId}` }),
        )
        if (entry.reason != null) record.appendChild(el('p', { text: `Причина: ${entry.reason}` }))
        record.appendChild(el('p', { className: 'status', text: result }))
        if (entry.action === 'DELIVERY_CORRECTED' && entry.compensationCancellation) record.appendChild(el('p', { className: 'status', text: 'Для этой же награды сохранена связанная отмена компенсации.' }))
        refs.loyalty.appendChild(record)
      }
    }
    if (expenses.length) {
      append(refs.loyalty, el('h4', { text: 'Компенсации за счёт заведения' }),
        el('p', { className: 'status', text: 'Расход по выданному бонусу учитывается отдельно от денежных поступлений. Один расход может быть виден в двух связанных заказах.' }))
      for (const expense of expenses) {
        const row = el('section', { className: 'loyalty-expense' })
        const state = expense.resolved ? 'Снят с учёта' : 'Расход'
        row.append(el('strong', { text: `${state}${expense.id ? ` №${expense.id}` : ''} · ${loyaltyAmount(expense.amountMinor, expense.currency)}` }))
        if (expense.issuedAt) row.append(el('p', { text: `Выдано ${loyaltyTime(expense.issuedAt)}` }))
        if (expense.recordedAt) row.append(el('p', { className: 'status', text: `Учтено ${loyaltyTime(expense.recordedAt)}${expense.actorUserId ? ` · сотрудник №${expense.actorUserId}` : ''}` }))
        row.append(el('p', { text: expense.reason }))
        refs.loyalty.append(row)
      }
    }
  }

  let rendered = ''
  let loyaltyState = ''
  const readOrder = async (background = false): Promise<boolean> => {
    if (!orderId) {
      refs.title.textContent = 'Заказ не найден'
      refs.meta.textContent = ''
      refs.status.textContent = ''
      refs.actions.replaceChildren()
      refs.shiftExtensionCard.hidden = true
      refs.batches.replaceChildren()
      updateRefreshState()
      return false
    }
    if (!background) hideError()
    if (loadAbort) {
      loadAbort.abort()
    }
    const controller = new AbortController()
    loadAbort = controller
    const seq = ++loadSeq
    isLoading = !background
    updateRefreshState()
    const result = await venueGetOrderDetail(backendUrl, { venueId, orderId }, deps, controller.signal)
    if (disposed || loadSeq !== seq || (browserActor() ?? getTelegramContext().telegramUserId) !== actorScope) return false
    loadAbort = null
    isLoading = false
    updateRefreshState()
    if (!result.ok && result.error.code === REQUEST_ABORTED_CODE) return false
    if (background && (isUpdating || !isCurrentOrderContext())) return false
    if (!result.ok) {
      showError(result.error)
      return false
    }
    const order = result.data.order
    if (order.orderId !== orderId || order.venueId !== venueId) {
      refs.batches.replaceChildren()
      refs.bill.replaceChildren()
      refs.loyalty.replaceChildren()
      refs.actions.replaceChildren()
      refs.shiftExtensionCard.replaceChildren()
      refs.created.textContent = ''
      refs.meta.replaceChildren()
      refs.status.replaceChildren()
      refs.title.textContent = 'Заказ недоступен. Проверьте выбранное заведение и обновите заказ.'
      return false
    }
    lastSuccessfulRefreshAt = new Date()
    const snapshot = JSON.stringify(order)
    if (background && rendered === snapshot && !refs.batches.inert) {
      updateRefreshState()
      return true
    }
    rendered = snapshot
    const top = window.scrollY
    const paneTop = root.scrollTop
    const restore = background ? keepRejectionDrafts(refs.batches) : undefined
    refs.batches.inert = false
    refs.actions.inert = false
    updateRefreshState()
    refs.title.textContent = order.displayNumber ? `Заказ №${order.displayNumber}` : `Заказ №${order.orderId}`
    const table = order.tableLabel || order.tableNumber
    const tableLabel = /^\d+$/.test(table) ? `Стол №${table}` : table
    const total = el('strong', { className: 'order-head-total', text: formatMoney(order.bill.finalPayableTotalMinor, order.bill.currency) })
    total.prepend(el('span', { className: 'order-sr', text: 'Итого по заказу ' }))
    refs.meta.replaceChildren(el('strong', { text: tableLabel || 'Без стола' }), total)
    const differentZone = order.timezone && order.timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone
    refs.created.textContent = orderTime(order.createdAt, order.timezone) +
      (differentZone ? ' · Время заведения: ' + order.timezone : '')
    options.onTotal?.(order.bill.finalPayableTotalMinor, order.bill.currency)
    const pending = order.batches.filter(batch => batch.status === 'new').length
    const active = order.batches.filter(batch => ['accepted', 'cooking', 'delivering'].includes(batch.status)).length
    refs.status.textContent = order.status === 'closed' ? 'Заказ завершён' :
      ['Отправок: ' + order.batches.length, pending && 'новых: ' + pending, active && 'в работе: ' + active].filter(Boolean).join(' · ')
    if (order.tableId && order.status !== 'closed' && access.permissions.includes('TABLE_VIEW')) {
      const context = new URLSearchParams(window.location.hash.split('?')[1])
      const target = new URLSearchParams({ work: 'table', tableVenue: String(venueId), tableId: String(order.tableId), focusOrder: String(order.orderId) })
      if (context.get('homeVenue') === String(venueId)) target.set('homeVenue', String(venueId))
      if (context.has('batchId')) target.set('focusBatch', context.get('batchId')!)
      const checkOrder = parsePositiveInt(context.get('checkOrder'))
      if (checkOrder && context.get('hallVenue') === String(venueId) && context.get('hallTableId') === String(order.tableId)) {
        target.set('checkOrder', String(checkOrder))
      }
      const link = el('a', { text: 'Открыть стол и расчёт', className: 'service-link' })
      link.href = `#/hall?${target}`
      refs.status.append(link)
    }
    renderActions(order)
    renderShiftExtensionCard(
      refs.shiftExtensionCard,
      order.pendingShiftExtension,
      canConfirmShiftExtension,
      isUpdating,
      {
        onApprove: approveShiftExtension,
        onReject: rejectShiftExtension
      }
    )
    renderBill(refs.bill, order)
    const loyalty = JSON.stringify([order.loyaltyRewards, order.loyaltyExpenses, order.loyaltyUnits, order.loyaltyHistory])
    if (!background || loyalty !== loyaltyState) renderLoyalty(order)
    loyaltyState = loyalty
    renderManagementNotice()
    renderBatches(
      refs.batches,
      order,
      canEditBill,
      {
        onExclude: excludeItem,
        onRestore: restoreItem,
        onDiscount: setItemDiscount,
        canUpdate: canUpdate && order.supportsBatchActions === true,
        canReject,
        onBatch: (batch, action) => void updateBatch(order, batch, action)
      }
    )
    if (!settlementFocused && new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('settlement') === '1') {
      settlementFocused = true
      const next = refs.actions.querySelector<HTMLElement>(order.status === 'closed' ? 'a' : 'button:not([disabled])')
      const target = next ?? (refs.actionsCard.hidden ? refs.bill : refs.actionsCard)
      if (!next) target.tabIndex = -1
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
    const targetBatch = new URL(window.location.href).hash.split('?')[1]
    const targetId = new URLSearchParams(targetBatch ?? '').get('batchId')
    if (targetId != null) {
      const target = /^[1-9]\d*$/.test(targetId)
        ? refs.batches.querySelector<HTMLElement>(`[data-batch-id="${targetId}"]`) : null
      if (target) {
        target.classList.add('order-send-highlight')
        target.dataset.highlighted = 'true'
        target.prepend(el('strong', { className: 'order-sr', text: 'Выбранная отправка' }))
        if (highlightedTarget !== targetId) {
          target.tabIndex = -1
          target.focus({ preventScroll: true })
          target.scrollIntoView({ block: 'nearest' })
          highlightedTarget = targetId
        }
      } else {
        const notice = el('p', { className: 'card', text: 'Отправка по ссылке не найдена. Обновите заказ или вернитесь к списку событий.' })
        notice.setAttribute('role', 'alert')
        refs.batches.prepend(notice)
      }
    }
    if (background) {
      restore?.()
      root.scrollTop = paneTop
      window.scrollTo(window.scrollX, top)
    }
    return true
  }

  const reads = serviceReads(readOrder)
  const load = reads.load
  const disposables: Array<() => void> = []
  disposables.push(onServiceChange(options.monitor, reads.background(() => {
    if (!isUpdating && isCurrentOrderContext() && !root.closest('[inert]')) void load(true)
  })), reads.dispose)
  disposables.push(on(refs.refreshButton, 'click', () => {
    options.refreshCompanion?.()
    void load()
  }))
  disposables.push(registerVenueRecovery(async () => { if (isUpdating) return false; return load() }))
  disposables.push(on(refs.backButton, 'click', onBack))

  updateRefreshState()

  void load()

  return () => {
    disposed = true
    dismissOrderToast?.()
    loadAbort?.abort()
    disposables.forEach((dispose) => dispose())
  }
}
