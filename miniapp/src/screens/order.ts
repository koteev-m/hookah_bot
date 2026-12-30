import { watchOrderChanges } from '../shared/api/orderChanges'
import { createGuestTransfers } from './guestBillRequests'
import { guestAuthor } from './guestBillTransfer'
import { createTabJoin, joinedTabMessage } from './guestTabJoin'
import { renderTabSharing, requestTabShare } from './cartTabSharing'
import { getCartSnapshot, setCartGiftDecision } from '../shared/state/cartStore'
import { guestActor } from '../shared/api/guestAccess'
import { scopedApiDeps } from '../shared/api/guestAccess'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { guestCreateTabInvite, guestGetActiveOrder, guestGetStaffCallStatus, guestGetTabs, guestRequestBill } from '../shared/api/guestApi'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import type { ActiveOrderDto, BillPaymentMethod, GuestTabDto, GuestTabSharePreview, OrderBatchDto } from '../shared/api/guestDtos'
import { getItemMeta } from '../shared/state/itemCache'
import { chooseGuestTab, guestReadableTabs, setSelectedGuestTabId } from '../shared/state/guestTabSelection'
import { getTableContext, subscribe as subscribeTable, verifyRejectedBillVisit } from '../shared/state/tableContext'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { formatPrice } from '../shared/ui/price'
import { isLoyaltyDiscount } from '../shared/utils/guestCartPricing'
import { formatGuestTabLabel } from '../shared/utils/guestTabLabels'

const POLL_INTERVAL_MS = 12000

type OrderScreenOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  onNavigateMenu: (venueId: number | null) => void
}

type OrderRefs = {
  billHeading: HTMLHeadingElement
  sharing: HTMLElement
  inviteButton: HTMLButtonElement
  buttons: HTMLDivElement
  header: HTMLDivElement
  title: HTMLHeadingElement
  statusValue: HTMLParagraphElement
  accountValue: HTMLParagraphElement
  scopeValue: HTMLParagraphElement
  hint: HTMLParagraphElement
  refreshPanel: HTMLDivElement
  updatedAt: HTMLParagraphElement
  message: HTMLParagraphElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
  refreshButton: HTMLButtonElement
  addButton: HTMLButtonElement
  billButton: HTMLButtonElement
  billChoiceSlot: HTMLDivElement
  content: HTMLDivElement
}

const STATUS_LABELS: Record<string, string> = {
  active: 'Ожидает подтверждения',
  new: 'Ожидает подтверждения',
  accepted: 'Принят',
  preparing: 'Готовится',
  cooking: 'Готовится',
  delivering: 'Готовится',
  delivered: 'Выдан',
  closed: 'Счёт закрыт',
  rejected: 'Отклонён'
}

function resolveTableHint(snapshot: ReturnType<typeof getTableContext>): string | null {
  switch (snapshot.status) {
    case 'missing':
    case 'invalid':
    case 'notFound':
      return 'Сначала отсканируйте QR'
    case 'resolving':
      return 'Загрузка стола…'
    case 'error':
      return 'Не удалось загрузить стол. Попробуйте позже.'
    case 'resolved':
      if (!snapshot.tableToken) {
        return 'Сначала отсканируйте QR'
      }
      if (!snapshot.orderAllowed) {
        return snapshot.blockReasonText ?? 'Заказы временно недоступны.'
      }
      return null
    default:
      return null
  }
}

function formatItemTitle(itemId: number): string {
  const meta = getItemMeta(itemId)
  if (!meta) {
    return String(itemId)
  }
  return meta.name
}

function orderStatusLabel(status: string): string {
  return STATUS_LABELS[status.toLowerCase()] ?? status
}

function isClosedOrderStatus(status: string | null | undefined): boolean {
  return status?.toLowerCase() === 'closed'
}

function isOperationalBatchStatus(status: string | null | undefined): boolean {
  const normalized = status?.toLowerCase()
  return Boolean(normalized && normalized !== 'closed' && normalized !== 'rejected' && normalized !== 'canceled' && normalized !== 'cancelled')
}

function guestOrderStatusLabel(order: ActiveOrderDto): string | null {
  if (isClosedOrderStatus(order.status)) return STATUS_LABELS.closed

  // Only the selected bill's visible batches describe its progress, regardless of arrival order.
  const statuses = (order.batches ?? [])
    .filter(batch => isOperationalBatchStatus(batch.status))
    .map(batch => batch.status.toLowerCase())
  const waiting = statuses.some(status => status === 'new' || status === 'active')
  const accepted = statuses.some(status => ['accepted', 'preparing', 'cooking', 'delivering', 'delivered'].includes(status))
  if (waiting && accepted) return 'Частично принят'
  const labels = statuses.map(orderStatusLabel)
  return labels.length && labels.every(label => label === labels[0]) ? labels[0] : null
}

function formatMoney(amountMinor: number, currency: string | null | undefined): string {
  return formatPrice(amountMinor, currency || 'RUB')
}

function formatDiscount(amountMinor: number, currency: string | null | undefined): string {
  return `−${formatMoney(amountMinor, currency)}`
}

function appendBillRow(container: HTMLElement, label: string, value: string, isTotal = false) {
  const row = el('div', { className: isTotal ? 'order-bill-row order-bill-total' : 'order-bill-row' })
  append(row, el('span', { text: label }), el('strong', { text: value }))
  container.appendChild(row)
}

function paymentMethodLabel(method: BillPaymentMethod): string {
  switch (method) {
    case 'CARD':
      return 'Картой на месте'
    case 'CASH':
      return 'Наличными'
    case 'UNKNOWN':
      return 'Пока не знаю'
    default:
      return method
  }
}

function formatRefreshTime(date: Date): string {
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function buildOrderDom(root: HTMLDivElement): OrderRefs {
  const wrapper = el('div', { className: 'order-screen' })
  const header = el('div', { className: 'card order-summary' }) as HTMLDivElement
  header.hidden = true
  const billHeading = el('h2', { className: 'guest-bill-heading' })
  const title = el('h3', { text: 'Мой заказ' })
  const statusValue = el('p', { className: 'order-status', text: '' })
  const accountValue = el('p', { className: 'order-status', text: '' })
  const scopeValue = el('p', { className: 'order-status', text: '' })
  const hint = el('p', { className: 'order-hint', text: '' })
  hint.hidden = true

  const sharing = el('section', { className: 'order-tab-share' })
  const buttons = el('div', { className: 'guest-bill-actions' })
  const inviteButton = el('button', { text: 'Пригласить' })
  sharing.hidden = buttons.hidden = inviteButton.hidden = true
  const addButton = el('button', { className: 'button-small', text: 'Добавить позиции' }) as HTMLButtonElement
  const billButton = el('button', { className: 'button-small button-secondary', text: 'Попросить счёт' }) as HTMLButtonElement
  append(buttons, inviteButton, addButton, billButton)
  const billChoiceSlot = el('div', { className: 'order-bill-request-slot' }) as HTMLDivElement
  append(header, billHeading, accountValue, scopeValue, title, statusValue, hint, billChoiceSlot)

  const refreshPanel = el('div', { className: 'button-row order-refresh-panel' }) as HTMLDivElement
  const refreshButton = el('button', { className: 'button-small button-secondary', text: '🔄 Обновить' }) as HTMLButtonElement
  const updatedAt = el('p', { className: 'order-updated-at', text: '' })
  updatedAt.hidden = true
  append(refreshPanel, refreshButton, updatedAt)

  const message = el('p', { className: 'order-message', text: '' })
  message.hidden = true

  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  const content = el('div', { className: 'order-content' })

  header.appendChild(refreshPanel)
  message.setAttribute('role', 'status')
  append(wrapper, header, error, content, message, sharing, buttons)
  root.replaceChildren(wrapper)

  return {
    billHeading, sharing, inviteButton, buttons,
    header,
    title,
    statusValue,
    accountValue,
    scopeValue,
    hint,
    refreshPanel,
    updatedAt,
    message,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails,
    refreshButton,
    addButton,
    billButton,
    billChoiceSlot,
    content
  }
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

function renderDiscountBreakdown(container: HTMLElement, order: ActiveOrderDto) {
  const promoDiscounts = order.discounts.filter((discount) => !isLoyaltyDiscount(discount.ruleType, discount.label))
  const loyaltyDiscounts = order.discounts.filter((discount) => isLoyaltyDiscount(discount.ruleType, discount.label))
  if (!promoDiscounts.length && !loyaltyDiscounts.length) return
  const block = el('div', { className: 'order-discount-list' })
  block.appendChild(el('p', { className: 'order-batch-comment', text: 'Скидки и бонусы' }))
  promoDiscounts.forEach((discount) => {
    appendBillRow(block, discount.label || 'Акция', formatDiscount(discount.discountMinor, discount.currency))
  })
  loyaltyDiscounts.forEach((discount) => {
    appendBillRow(block, discount.label || 'Лояльность', formatDiscount(discount.discountMinor, discount.currency))
  })
  container.appendChild(block)
}

function renderOrderBill(container: HTMLElement, order: ActiveOrderDto) {
  const bill = el('div', { className: 'card venue-order-bill' })
  const serviceCharges = order.serviceCharges ?? []
  const hasDiscounts =
    order.manualDiscountTotalMinor > 0 ||
    order.promoDiscountTotalMinor > 0 ||
    order.loyaltyDiscountTotalMinor > 0 ||
    order.discounts.length > 0
  const hasServiceCharges = serviceCharges.length > 0
  if (hasDiscounts || hasServiceCharges) {
    appendBillRow(bill, 'Сумма до скидок', formatMoney(order.grossTotalMinor, order.currency))
  }
  if (order.manualDiscountTotalMinor > 0) {
    appendBillRow(bill, 'Скидка заведения', formatDiscount(order.manualDiscountTotalMinor, order.currency))
  }
  if (order.promoDiscountTotalMinor > 0) {
    appendBillRow(bill, 'Скидка', formatDiscount(order.promoDiscountTotalMinor, order.currency))
  }
  if (order.loyaltyDiscountTotalMinor > 0) {
    appendBillRow(bill, 'Лояльность', formatDiscount(order.loyaltyDiscountTotalMinor, order.currency))
    bill.appendChild(el('p', { className: 'status', text: 'Скидка по награде сохранена в счёте. Бесплатная единица не участвует в новом накоплении; использованной награда считается после подтверждения выдачи.' }))
  }
  renderDiscountBreakdown(bill, order)
  serviceCharges.forEach((charge) => {
    appendBillRow(bill, charge.label, formatMoney(charge.totalMinor, charge.currency))
  })
  const pending = !isClosedOrderStatus(order.status) &&
    order.batches?.some(batch => ['new', 'active'].includes(batch.status.toLowerCase()))
  appendBillRow(bill, pending ? 'Предварительная сумма' : 'К оплате', formatMoney(order.finalPayableTotalMinor, order.currency), true)
  if (pending) bill.appendChild(el('p', { className: 'status', text: 'Включены позиции, которые заведение ещё не подтвердило.' }))
  else bill.appendChild(el('p', { className: 'status', text: 'Итог по позициям до вычета оплат. Остаток уточните у сотрудника.' }))
  container.appendChild(bill)
}

function renderItemPriceMeta(item: OrderBatchDto['items'][number]) {
  const parts: string[] = []
  const hasManualDiscount = item.manualDiscountMinor > 0
  const hasPromoDiscount = item.promoDiscountMinor > 0
  const hasDiscount = hasManualDiscount || hasPromoDiscount
  if (item.lineGrossMinor > 0) {
    parts.push(formatMoney(item.lineGrossMinor, item.currency))
  } else if (item.priceMinor != null && item.currency) {
    parts.push(formatMoney(item.priceMinor * item.qty, item.currency))
  }
  if (hasManualDiscount) {
    parts.push(`скидка заведения ${formatDiscount(item.manualDiscountMinor, item.currency)}`)
  }
  if (hasPromoDiscount) {
    parts.push(
      item.isPromotionReward
        ? `акция 100% ${formatDiscount(item.promoDiscountMinor, item.currency)}`
        : `скидка ${formatDiscount(item.promoDiscountMinor, item.currency)}`
    )
  }
  if (hasDiscount && item.linePayableMinor >= 0) {
    parts.push(`к оплате ${formatMoney(item.linePayableMinor, item.currency)}`)
  }
  return parts.join(' · ')
}

function renderBatches(container: HTMLElement, batches: OrderBatchDto[], shared: boolean) {
  container.replaceChildren()
  if (batches.length === 0) {
    container.appendChild(el('p', { className: 'order-empty', text: 'Пока нет добавленных заявок.' }))
    return
  }
  const list = el('div', { className: 'order-batches' })
  batches.forEach((batch, index) => {
    const card = el('div', { className: 'order-batch' })
    const header = el('div', { className: 'order-batch-header' })
    const batchTitle = el('strong', { text: index === 0 ? 'Состав заказа' : `Дозаказ ${index}` })
    const author = shared && guestAuthor(batch.authorLabel)
    const batchScope = author || (index === 0 ? 'Текущий счёт' : 'Добавлено к счёту')
    const batchMeta = el('span', { text: `${batchScope} · ${orderStatusLabel(batch.status)}` })
    append(header, batchTitle, batchMeta)
    if (batch.comment) {
      const comment = el('p', { className: 'order-batch-comment', text: batch.comment })
      append(card, header, comment)
    } else {
      append(card, header)
    }

    const items = el('div', { className: 'order-items' })
    batch.items.forEach((item) => {
      const row = el('div', {
        className: item.isPromotionReward ? 'order-item order-item-promotion-reward' : 'order-item'
      })
      const info = el('div', { className: 'order-item-main' })
      const name = el('span', { className: 'order-item-name', text: item.name || formatItemTitle(item.itemId) })
      info.appendChild(name)
      if (item.isPromotionReward) {
        info.appendChild(el('span', { className: 'promotion-reward-badge', text: 'Подарок по акции' }))
      }
      if (item.selectedOption?.name) {
        info.appendChild(el('span', { className: 'order-item-details', text: `Вкус: ${item.selectedOption.name}` }))
      }
      if (item.preferenceNote) {
        info.appendChild(el('span', { className: 'order-item-details', text: `Пожелание: ${item.preferenceNote}` }))
      }
      const simple = !item.manualDiscountMinor && !item.promoDiscountMinor && item.linePayableMinor != null
      const priceMeta = simple ? '' : renderItemPriceMeta(item)
      if (priceMeta) {
        info.appendChild(el('span', { className: 'order-item-details', text: priceMeta }))
      }
      const qty = el('span', { className: 'order-item-qty', text: `×${item.qty}` })
      append(row, info, qty, simple ? el('strong', { text: formatMoney(item.linePayableMinor, item.currency) }) : null)
      items.appendChild(row)
    })
    append(card, items)
    list.appendChild(card)
  })
  container.appendChild(list)
}

function renderBillRequestChooser(
  container: HTMLElement,
  isSubmitting: boolean,
  onChoose: (method: BillPaymentMethod) => void
) {
  if (container.firstElementChild?.getAttribute('aria-busy') === String(isSubmitting)) return
  const panel = el('div', { className: 'order-bill-request' })
  panel.setAttribute('aria-busy', String(isSubmitting))
  panel.appendChild(el('h4', { text: 'Как будете оплачивать?' }))
  const actions = el('div', { className: 'button-row order-actions' })
  const methods: BillPaymentMethod[] = ['CARD', 'CASH', 'UNKNOWN']
  methods.forEach((method) => {
    const button = el('button', {
      className: method === 'UNKNOWN' ? 'button-small button-secondary' : 'button-small',
      text: paymentMethodLabel(method)
    }) as HTMLButtonElement
    button.disabled = isSubmitting
    button.addEventListener('click', () => onChoose(method))
    actions.appendChild(button)
  })
  panel.appendChild(actions)
  if (isSubmitting) {
    panel.appendChild(el('p', { className: 'order-empty', text: 'Отправляем запрос…' }))
  }
  container.replaceChildren(panel)
}

export function renderOrderScreen(options: OrderScreenOptions) {
  const { root, backendUrl, isDebug, onNavigateMenu } = options
  if (!root) return () => undefined

  const refs = buildOrderDom(root)
  const destination = el('p', { className: 'guest-bill-target' })
  destination.id = 'order-checkout-target'
  destination.hidden = true
  refs.addButton.before(destination)
  // Viewing another account must never retarget a draft or a subsequent send.
  const picker = el('label', { className: 'card order-accounts' })
  const select = document.createElement('select')
  select.className = 'staff-select'
  select.setAttribute('aria-label', 'Счёт для просмотра')
  append(picker, el('strong', { text: 'Счёт для просмотра' }), select,
    el('span', { className: 'order-status', text: 'Выбор здесь не меняет счёт в корзине.' }))
  picker.hidden = true
  refs.header.before(picker)
  let viewTabId: number | null = null
  let pickerSignature = ''
  let disposed = false
  let tableSnapshot = getTableContext()
  let orderAbort: AbortController | null = null
  let billAbort: AbortController | null = null
  let requestedOrderId: number | undefined
  let pollTimer: number | null = null
  let stopChanges: (() => void) | undefined
  let billStatus: { stop: () => void; read: () => void } | undefined
  let waitingForVisit = false
  let pendingRead = false
  let inFlight = false
  let billRequestInFlight = false
  let billChoiceVisible = false
  let currentOrder: ActiveOrderDto | null = null
  let readable: GuestTabDto[] = []
  let renderedTabs = readable
  let sharePreview: GuestTabSharePreview | null = null
  let accountAction: AbortController | null = null
  const actor = guestActor()
  const currentTab = () => readable.find(tab => tab.id === viewTabId)
  const ownShared = () => readable.filter(tab => tab.type === 'SHARED' && tab.ownerUserId === actor)
  let currentAccountLabel: string | null = null
  let currentAccountType: string | null = null
  let lastError: ApiErrorInfo | null = null
  let hadLoadedOrder = false
  let emptyStateReason: 'none' | 'closed' = 'none'
  let lastSuccessfulRefreshAt: Date | null = null

  const setMessage = (text: string | null, tone: 'info' | 'success' | 'error' = 'error') => {
    billStatus?.stop()
    billStatus = undefined
    refs.message.textContent = text ?? ''
    refs.message.dataset.tone = tone
    refs.message.hidden = !text
  }

  const hideError = () => {
    refs.error.hidden = true
    refs.errorActions.replaceChildren()
    refs.errorDetails.replaceChildren()
  }

  const showError = (error: ApiErrorInfo) => {
    const presentation = presentApiError(error, { isDebug, scope: 'table' })
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    refs.error.dataset.severity = presentation.severity
    const actions = presentation.actions.map((action) => {
      if (action.label === 'Повторить') {
        return { ...action, onClick: () => void loadOrder() }
      }
      return action
    })
    if (!actions.length) {
      actions.push({ label: 'Повторить', onClick: () => void loadOrder() })
    }
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, {
      isDebug,
      extraNotes: presentation.debugLine ? [presentation.debugLine] : undefined
    })
    refs.error.hidden = false
  }

  let suspendedVisit: typeof tableSnapshot | undefined
  const getTableScope = () => {
    if (
      suspendedVisit === tableSnapshot ||
      tableSnapshot.status !== 'resolved' ||
      !tableSnapshot.tableToken ||
      !tableSnapshot.tableSessionId ||
      tableSnapshot.visitGeneration === undefined ||
      !tableSnapshot.orderAllowed
    ) {
      return null
    }
    return {
      tableToken: tableSnapshot.tableToken,
      expectedVisitGeneration: tableSnapshot.visitGeneration,
      tableSessionId: tableSnapshot.tableSessionId
    }
  }

  // Keep only the one-shot choice on this screen while retrying a transient
  // order read. Any scope change, explicit selection or denial drops it.
  let finishJoin: ((tab: GuestTabDto) => void) | null = null
  const join = createTabJoin(backendUrl, isDebug, () => readable, async (id, maySelect, announce) => {
    clearOrder()
    viewTabId = id
    let confirmed = false
    finishJoin = tab => {
      if (tab.id !== id || tab.type !== 'SHARED' || !getTableScope()) return
      confirmed = true
      if (maySelect(readable)) {
        setSelectedGuestTabId(tab.tableSessionId, id)
        setCartGiftDecision(null)
      }
      updateHint()
      if (announce) setMessage(destination.hidden ? joinedTabMessage(tab, readable)
        : `Вы вступили в «${formatGuestTabLabel(tab, readable)}».`, 'success')
    }
    await loadOrder()
    return confirmed || finishJoin !== null
  })
  refs.sharing.after(join.root)
  const transfers = createGuestTransfers(backendUrl, isDebug, () => readable, () => viewTabId, () => {
    cancelRead()
    void loadOrder()
  }, join.member)
  refs.content.before(transfers.root)

  const updateHint = () => {
    // While verifying a rejected action the header is hidden and the empty state carries the reason.
    const hintText = tableSnapshot.billVerificationPending ? null : resolveTableHint(tableSnapshot)
    const frozen = currentTab()?.canAddItems === false
    refs.hint.textContent = hintText ?? (frozen ? 'Счёт уже в расчёте. Для новых позиций выберите другой счёт в корзине.' : '')
    refs.hint.hidden = !hintText && !frozen
    const tableScope = getTableScope()
    const blocked = Boolean(hintText) || !tableScope
    const reviewing = !!sharePreview || !!accountAction
    join.update(!blocked && !reviewing && !billChoiceVisible && !lastError, inFlight || billRequestInFlight)
    select.disabled = billRequestInFlight || reviewing
    refs.sharing.querySelectorAll('button').forEach(button => {
      button.disabled = blocked || inFlight || billRequestInFlight || !!accountAction
    })
    refs.inviteButton.disabled = blocked || frozen || !currentOrder || billRequestInFlight || reviewing
    refs.billChoiceSlot.querySelectorAll('button').forEach(button => {
      button.disabled = inFlight || billRequestInFlight
    })
    refs.refreshButton.disabled = blocked || inFlight || billRequestInFlight || reviewing
    refs.addButton.disabled = blocked || reviewing || frozen
    const target = tableScope && chooseGuestTab(readable, tableScope.tableSessionId, 'checkout')
    destination.hidden = !tableScope || refs.addButton.disabled || !currentOrder || currentOrder.tabId !== viewTabId ||
      isClosedOrderStatus(currentOrder.status) || actor !== guestActor() ||
      (target?.id === viewTabId && (currentTab()?.type === 'PERSONAL' || readable.length === 1))
    if (!destination.hidden) {
      destination.textContent = target ? `Для новых позиций — ${formatGuestTabLabel(target, readable)}`
        : 'Перед отправкой выберите счёт в корзине.'
      refs.addButton.setAttribute('aria-describedby', destination.id)
    } else {
      destination.textContent = ''
      refs.addButton.removeAttribute('aria-describedby')
    }
    refs.billButton.disabled =
      blocked || frozen || reviewing || inFlight || billRequestInFlight || !currentOrder || isClosedOrderStatus(currentOrder.status)
    refs.updatedAt.textContent = lastSuccessfulRefreshAt ? `Обновлено ${formatRefreshTime(lastSuccessfulRefreshAt)}` : ''
    refs.updatedAt.hidden = !lastSuccessfulRefreshAt
    refs.refreshButton.title = refs.updatedAt.textContent
  }

  const renderState = () => {
    // The picker may already have received new tabs when an order read is cancelled.
    renderedTabs = readable
    refs.content.replaceChildren()
    if (!billChoiceVisible || !currentOrder) refs.billChoiceSlot.replaceChildren()
    updateHint()
    hideError()
    const tab = currentTab()
    const writable = tab?.canAddItems !== false && !isClosedOrderStatus(currentOrder?.status)
    const owner = actor && tab?.ownerUserId === actor && actor === guestActor()
    const canInvite = !!owner && tab?.type === 'SHARED' && writable
    const review = !!sharePreview
    refs.header.hidden = !currentOrder || review
    if (currentOrder) refs.header.appendChild(refs.refreshPanel)
    else refs.header.after(refs.refreshPanel)
    if (review) picker.hidden = true
    else if (tab) picker.hidden = readable.length <= 1
    refs.buttons.hidden = !currentOrder || review
    refs.inviteButton.hidden = !canInvite
    refs.addButton.classList.toggle('button-secondary', canInvite)
    refs.billButton.hidden = !currentOrder
    refs.sharing.hidden = true
    refs.sharing.replaceChildren()
    if (currentOrder && owner && writable && tab?.type === 'PERSONAL' && !billChoiceVisible) {
      renderTabSharing(refs.sharing, {
        selected: tab, personal: tab, owned: ownShared(), readable, preview: sharePreview,
        busy: inFlight || billRequestInFlight || !!accountAction,
        check: target => void share(target?.id ?? null),
        confirm: () => void share(sharePreview?.sharedTabId ?? null, true),
        cancel: () => { sharePreview = null; setMessage(null); renderState() }
      })
      if (review) return
    }
    if (tableSnapshot.billVerificationPending) {
      refs.content.appendChild(el('p', { className: 'order-empty', text: tableSnapshot.blockReasonText ?? 'Проверяем посещение…' }))
      return
    }
    if (inFlight && !lastSuccessfulRefreshAt) {
      refs.content.appendChild(el('p', { className: 'order-empty', text: 'Загрузка заказа…' }))
      return
    }
    if (lastError) {
      showError(lastError)
      const hint = [400, 403].includes(lastError.status)
        ? 'Откройте страницу стола или Mini App заново. Перед повторной отправкой проверьте заказ у сотрудника.'
        : 'Не удалось загрузить заказ.'
      refs.content.appendChild(el('p', { className: 'order-empty', text: hint }))
      return
    }
    if (!currentOrder) {
      if (viewTabId !== null && !currentTab()) return
      refs.content.appendChild(
        el('p', {
          className: 'order-empty',
          text:
            emptyStateReason === 'closed'
              ? 'Счёт закрыт. Можно открыть меню и сделать новый заказ.'
              : 'Активного заказа нет.'
        })
      )
      return
    }
    refs.billHeading.textContent = currentAccountType === 'SHARED' ? 'Общий счёт' : 'Мой счёт'
    refs.title.textContent = currentOrder.displayNumber ? `Заказ №${currentOrder.displayNumber}` : 'Мой заказ'
    const status = guestOrderStatusLabel(currentOrder)
    refs.statusValue.textContent = status ? `Статус: ${status}` : ''
    refs.accountValue.hidden = !picker.hidden
    refs.accountValue.textContent = currentAccountLabel ? `Счёт: ${currentAccountLabel}` : ''
    refs.scopeValue.textContent = currentAccountType === 'SHARED' && tab?.memberCount
      ? `Участников: ${tab.memberCount}` : ''
    if (billChoiceVisible && !isClosedOrderStatus(currentOrder.status)) {
      renderBillRequestChooser(refs.billChoiceSlot, billRequestInFlight, (method) => void requestBill(method))
    }
    renderBatches(refs.content, currentOrder.batches ?? [], currentAccountType === 'SHARED')
    if (isClosedOrderStatus(currentOrder.status)) {
      refs.content.appendChild(
        el('p', {
          className: 'order-empty',
          text: 'Счёт закрыт. Состав и итог доступны только для просмотра.'
        })
      )
    }
    renderOrderBill(refs.content, currentOrder)
  }

  const share = async (sharedTabId: number | null, confirm = false) => {
    const scope = getTableScope()
    const tab = currentTab()
    if (!scope || !tab || !actor || tab.ownerUserId !== actor || tab.type !== 'PERSONAL' ||
        guestActor() !== actor || inFlight || billRequestInFlight || accountAction ||
        !!sharePreview !== confirm || (sharePreview && sharePreview.personalTabId !== tab.id)) return
    if (getCartSnapshot().checkout) {
      setMessage('Сначала проверьте результат предыдущей отправки в корзине.')
      return
    }
    const controller = new AbortController()
    accountAction = controller
    const current = () => !disposed && accountAction === controller && actor === guestActor()
    setMessage(null)
    updateHint()
    const result = await requestTabShare(backendUrl, {
      tableSessionId: scope.tableSessionId, expectedVisitGeneration: scope.expectedVisitGeneration,
      personalTabId: tab.id, sharedTabId
    }, sharePreview, actor, scopedApiDeps(isDebug, current), controller.signal)
    if (!current()) return
    accountAction = null
    if (result.shared) {
      const target = result.shared.id
      clearOrder()
      setSelectedGuestTabId(scope.tableSessionId, target)
      setCartGiftDecision(null)
      viewTabId = target
      await loadOrder()
      if (!disposed && currentOrder?.tabId === target && actor === guestActor()) {
        setMessage(sharedTabId ? 'Позиции перенесены в общий счёт' : 'Позиции сохранены.', 'success')
        refs.billHeading.scrollIntoView({ block: 'nearest' })
      }
      return
    }
    if (result.error && !result.retry) {
      sharePreview = null
      renderState()
      await loadOrder()
      if (!disposed && viewTabId === tab.id && actor === guestActor()) setMessage(result.error)
      return
    }
    if (result.preview) sharePreview = result.preview
    if (result.error) setMessage(result.error)
    renderState()
    refs.sharing.querySelector('h3')?.focus()
  }

  const invite = async () => {
    const scope = getTableScope()
    const tab = currentTab()
    if (!scope || !tab || !actor || tab.ownerUserId !== actor || tab.type !== 'SHARED' || tab.canAddItems === false ||
        guestActor() !== actor || disposed || currentOrder?.tabId !== tab.id || isClosedOrderStatus(currentOrder.status) ||
        billRequestInFlight || accountAction || sharePreview) return
    // An invite targets this exact shared tab. A passive read must not cancel
    // the press, or land over the action. Reconcile it after the server replies.
    if (inFlight) {
      cancelRead()
      pendingRead = true
    }
    const controller = new AbortController()
    accountAction = controller
    const current = () => !disposed && accountAction === controller && actor === guestActor()
    setMessage(null)
    updateHint()
    const result = await guestCreateTabInvite(backendUrl, tab.id, {
      tableSessionId: scope.tableSessionId, expectedVisitGeneration: scope.expectedVisitGeneration
    }, scopedApiDeps(isDebug, current), controller.signal)
    if (!current()) return
    accountAction = null
    updateHint()
    if (pendingRead) reconcile()
    if (result.ok && result.data.tabId === tab.id) {
      setMessage(`Код приглашения: ${result.data.token}. Отправьте его только тем, с кем хотите заказать вместе.`, 'success')
    } else {
      setMessage('Не удалось получить код. Обновите счёт и повторите приглашение.')
    }
  }

  // The status feed is per guest, not per table. Only follow the exact receipt
  // returned to this guest, while its message is still on the same bill.
  const followBillRequest = (id: number, order: ActiveOrderDto, scope: NonNullable<ReturnType<typeof getTableScope>>) => {
    const controller = new AbortController()
    let version = 0
    const current = () => !disposed && !controller.signal.aborted && actor === guestActor() &&
      currentOrder?.orderId === order.orderId && viewTabId === order.tabId && getTableScope()?.tableSessionId === scope.tableSessionId
    const deps = scopedApiDeps(isDebug, current)
    const read = async () => {
      if (!current()) return
      const sample = ++version
      const result = await guestGetStaffCallStatus(backendUrl, scope, deps, controller.signal)
      if (!current() || sample !== version || !result.ok) return
      const item = result.data.items.find(call => call.staffCallId === id && call.reason === 'BILL')
      if (item?.status === 'NEW') return
      if (item?.status === 'ACK') refs.message.textContent = 'Персонал принял запрос на счёт.'
      else if (item?.status === 'DONE') setMessage('Запрос на счёт обработан. Оплату уточните у сотрудника.', 'info')
      else if (item?.status === 'CANCELLED') setMessage('Запрос на счёт отменён.', 'info')
      else {
        // A shared request can have another author. Keep the acknowledgement,
        // without inferring its outcome from this guest's shorter history.
        billStatus?.stop()
        billStatus = undefined
      }
    }
    const dispose = watchOrderChanges({ backendUrl, scope, revision: '', deps, current, reconcile: () => void read() })
    billStatus = { stop: () => { controller.abort(); dispose() }, read }
  }

  const requestBill = async (paymentMethod: BillPaymentMethod) => {
    if (billRequestInFlight || inFlight) {
      return
    }
    const tableScope = getTableScope()
    const order = currentOrder
    if (!tableScope || !order?.tabId) {
      setMessage('Не удалось определить счёт для запроса. Обновите заказ и попробуйте снова.')
      renderState()
      return
    }
    billAbort?.abort()
    const controller = new AbortController()
    billAbort = controller
    requestedOrderId = order.orderId
    billRequestInFlight = true
    setMessage(null)
    hideError()
    renderState()
    const result = await guestRequestBill(
      backendUrl,
      {
        tableToken: tableScope.tableToken,
        tableSessionId: tableScope.tableSessionId,
        tabId: order.tabId,
        expectedVisitGeneration: tableScope.expectedVisitGeneration,
        expectedOrderId: order.orderId,
        paymentMethod
      },
      scopedApiDeps(isDebug, () => !disposed && billAbort === controller && !controller.signal.aborted),
      controller.signal
    )
    if (disposed || billAbort !== controller) {
      return
    }
    billAbort = null
    billRequestInFlight = false
    if (pendingRead) queueMicrotask(reconcile)
    if (!result.ok) {
      if (result.error.status === 409 && normalizeErrorCode(result.error) === ApiErrorCodes.VISIT_GENERATION_CHANGED) {
        await verifyRejectedBillVisit()
        return
      }
      if ([401, 403, 404].includes(result.error.status)) {
        clearOrder()
        syncPicker([], null)
      }
      renderState()
      showError(result.error)
      return
    }
    billChoiceVisible = false
    setMessage(result.data.message || 'Персонал получил запрос на счёт.', 'success')
    if (stopChanges && result.data.staffCallId) followBillRequest(result.data.staffCallId, order, tableScope)
    renderState()
  }

  const syncPicker = (tabs: GuestTabDto[], selected: GuestTabDto | null) => {
    readable = tabs
    if (tabs.length) join.checkAccess()
    const labels = tabs.map(tab => [String(tab.id), formatGuestTabLabel(tab, tabs)])
    const signature = JSON.stringify([labels, !selected])
    if (signature !== pickerSignature) {
      pickerSignature = signature
      select.replaceChildren(...labels.map(([id, name]) => new Option(name, id)))
      if (!selected) {
        const placeholder = new Option('Выберите счёт', '')
        placeholder.disabled = true
        select.prepend(placeholder)
      }
    }
    picker.hidden = !tabs.length || (tabs.length === 1 && Boolean(selected))
    const value = selected ? String(selected.id) : ''
    if (select.value !== value) select.value = value
  }

  const cancelRead = () => {
    orderAbort?.abort()
    orderAbort = null
    inFlight = false
  }

  const reconcile = () => {
    if (disposed || actor !== guestActor() || !getTableScope()) return
    if (billRequestInFlight || accountAction || sharePreview) {
      pendingRead = true
      return
    }
    pendingRead = false
    cancelRead()
    void loadOrder()
  }

  const clearOrder = (keepJoin = false, keepBillResponse = false) => {
    stopChanges?.()
    stopChanges = undefined
    waitingForVisit = false
    pendingRead = false
    transfers.reset()
    if (!keepJoin) finishJoin = null
    // A late 200 must not restore the bill after its payment request was denied.
    cancelRead()
    accountAction?.abort()
    accountAction = null
    sharePreview = null
    if (!keepBillResponse) {
      billAbort?.abort()
      billAbort = null
      billRequestInFlight = false
    }
    currentOrder = null
    currentAccountLabel = null
    currentAccountType = null
    billChoiceVisible = false
    hadLoadedOrder = false
    lastError = null
    emptyStateReason = 'none'
    lastSuccessfulRefreshAt = null
    refs.billHeading.textContent = ''
    refs.statusValue.textContent = 'Статус: —'
    refs.title.textContent = 'Мой заказ'
    refs.accountValue.textContent = ''
    refs.scopeValue.textContent = ''
    setMessage(null)
  }

  const loadOrder = async () => {
    const tableScope = getTableScope()
    if (!tableScope || inFlight || disposed || accountAction || sharePreview) return
    const controller = new AbortController()
    orderAbort = controller
    inFlight = true
    const refreshing = lastSuccessfulRefreshAt !== null
    if (refreshing) updateHint()
    else renderState()

    // A scope change cancels both requests synchronously in updateTableSnapshot.
    const stale = () => disposed || orderAbort !== controller || controller.signal.aborted ||
      actor !== guestActor()
    const finish = () => {
      inFlight = false
      orderAbort = null
    }
    const failed = (error: ApiErrorInfo, keepJoin = false) => {
      finish()
      clearOrder(keepJoin)
      syncPicker([], null)
      lastError = error
      renderState()
    }
    const deps = () => scopedApiDeps(isDebug, () => !stale())
    const tabsResult = await guestGetTabs(backendUrl, tableScope.tableSessionId, deps(), controller.signal)
    if (stale()) return
    if (!tabsResult.ok) {
      const denied = (refreshing || waitingForVisit) && [403, 404, 410].includes(tabsResult.error.status)
      failed(tabsResult.error)
      // A closed visit can disappear before the order read. Verify the exact
      // visit through the existing read-only path, never by re-scanning a QR.
      if (denied) await verifyRejectedBillVisit('Проверяем, продолжается ли посещение…')
      return
    }

    const tabs = guestReadableTabs(tabsResult.data.tabs, tableScope.tableSessionId)
    const selectedTab = viewTabId === null ? chooseGuestTab(tabs, tableScope.tableSessionId)
      : tabs.find(tab => tab.id === viewTabId) ?? null
    const wasHidden = picker.hidden
    syncPicker(tabs, selectedTab)
    if (!selectedTab) {
      finish()
      // Payment can close the last bill before RELEASE commits. Continue
      // observing this visit without selecting a different bill for the guest.
      if (waitingForVisit && !tabs.length) { renderState(); return }
      const followVisit = Boolean(stopChanges) && !tabs.length
      clearOrder()
      if (followVisit) {
        waitingForVisit = true
        const current = () => !disposed && actor === guestActor() && waitingForVisit &&
          tableSnapshot.tableSessionId === tableScope.tableSessionId &&
          tableSnapshot.tableToken === tableScope.tableToken && tableSnapshot.visitGeneration === tableScope.expectedVisitGeneration
        stopChanges = watchOrderChanges({
          backendUrl, scope: tableScope, revision: '', deps: scopedApiDeps(isDebug, current), current, reconcile
        })
      }
      const reason = viewTabId !== null ? 'Этот счёт больше недоступен. ' : ''
      setMessage(reason + (tabs.length ? 'Выберите доступный счёт для просмотра.' : 'Нет доступных счетов для просмотра.'), 'info')
      renderState()
      return
    }
    if (waitingForVisit) {
      stopChanges?.()
      stopChanges = undefined
      waitingForVisit = false
    }
    viewTabId = selectedTab.id
    let capability: string | undefined
    const result = await guestGetActiveOrder(
      backendUrl, tableScope.tableToken, tableScope.tableSessionId, selectedTab.id,
      { ...deps(), onOrderRevision: value => { capability = value } }, controller.signal
    )
    if (stale()) return
    if (!result.ok) {
      const { status } = result.error
      const temporary = !status || status >= 500 || status === 408
      return failed(result.error, temporary && selectedTab.canAddItems !== false)
    }
    finish()

    const activeOrder = result.data.order
    if (activeOrder && (activeOrder.tableSessionId !== tableScope.tableSessionId ||
        activeOrder.tabId !== selectedTab.id || activeOrder.tableId !== tableSnapshot.tableId ||
        activeOrder.venueId !== tableSnapshot.venueId)) {
      clearOrder()
      setMessage('Заказ относится к другому счёту. Обновите Mini App и попробуйте снова.')
      renderState()
      return
    }

    if (!stopChanges && capability) {
      const current = () => !disposed && actor === guestActor() && viewTabId === selectedTab.id &&
        tableSnapshot.tableSessionId === tableScope.tableSessionId &&
        tableSnapshot.tableToken === tableScope.tableToken && tableSnapshot.visitGeneration === tableScope.expectedVisitGeneration
      stopChanges = watchOrderChanges({
        backendUrl, scope: { ...tableScope, tabId: selectedTab.id }, revision: capability,
        deps: scopedApiDeps(isDebug, current), current, reconcile
      })
    }
    void transfers.reload()
    const label = formatGuestTabLabel(selectedTab, tabs)
    lastSuccessfulRefreshAt = new Date()
    lastError = null
    if (refreshing && JSON.stringify(renderedTabs) === JSON.stringify(tabs) && wasHidden === picker.hidden && currentAccountLabel === label &&
        currentAccountType === selectedTab.type && JSON.stringify(currentOrder) === JSON.stringify(activeOrder)) {
      updateHint()
      return
    }
    const priorOrderId = billRequestInFlight ? requestedOrderId : currentOrder?.orderId
    if (priorOrderId !== activeOrder?.orderId || !activeOrder || isClosedOrderStatus(activeOrder.status)) {
      billAbort?.abort()
      billAbort = null
      billRequestInFlight = false
      billChoiceVisible = false
      setMessage(null)
    }
    currentAccountLabel = label
    currentAccountType = selectedTab.type
    currentOrder = activeOrder
    if (activeOrder) {
      hadLoadedOrder = true
      emptyStateReason = isClosedOrderStatus(activeOrder.status) ? 'closed' : 'none'
    } else {
      emptyStateReason = hadLoadedOrder ? 'closed' : 'none'
    }
    renderState()
    const complete = finishJoin
    finishJoin = null
    complete?.(selectedTab)
  }

  const startPolling = () => {
    if (!getTableScope()) {
      return
    }
    if (pollTimer) {
      return
    }
    pollTimer = window.setInterval(() => {
      if (document.hidden || !navigator.onLine || !getTableScope() || inFlight || billRequestInFlight || orderAbort) {
        return
      }
      billStatus?.read()
      void loadOrder()
    }, POLL_INTERVAL_MS)
  }

  const stopPolling = () => {
    if (pollTimer) {
      window.clearInterval(pollTimer)
      pollTimer = null
    }
  }

  const syncPolling = () => {
    if (getTableScope()) {
      startPolling()
    } else {
      stopPolling()
    }
  }

  const updateTableSnapshot = (snapshot: typeof tableSnapshot) => {
    const previous = tableSnapshot
    const changed = snapshot !== previous
    tableSnapshot = snapshot
    const next = getTableScope()
    syncPolling()
    const changedVisit = previous.visitGeneration !== snapshot.visitGeneration ||
      previous.tableToken !== snapshot.tableToken || previous.tableSessionId !== snapshot.tableSessionId
    if (!next || changedVisit) {
      join.reset()
      if (changedVisit || !snapshot.billVerificationPending) viewTabId = null
      clearOrder()
      syncPicker([], null)
      renderState()
    }
    if (next && changed) {
      transfers.reset()
      // A read started before returning to the app may predate a membership change.
      cancelRead()
      void loadOrder()
    }
  }

  const disposables: Array<() => void> = [transfers.protect(() => {
    join.reset()
    suspendedVisit = tableSnapshot
    // Conceal the order but keep an outstanding bill denial authoritative.
    clearOrder(false, true)
    syncPicker([], null)
    renderState()
  })]
  disposables.push(
    on(select, 'change', () => {
      if (!select.value || billRequestInFlight) return
      viewTabId = Number(select.value)
      clearOrder()
      void loadOrder()
    }),
    on(refs.inviteButton, 'click', () => void invite()),
    on(refs.refreshButton, 'click', () => {
      void loadOrder()
    }),
    on(refs.addButton, 'click', () => {
      onNavigateMenu(tableSnapshot.status === 'resolved' ? tableSnapshot.venueId : null)
    }),
    on(refs.billButton, 'click', () => {
      billChoiceVisible = !billChoiceVisible
      setMessage(null)
      renderState()
    })
  )

  const tableSubscription = subscribeTable((snapshot) => {
    updateTableSnapshot(snapshot)
  })

  void loadOrder()
  syncPolling()

  return () => {
    disposed = true
    billStatus?.stop()
    stopChanges?.()
    transfers.reset()
    join.reset()
    accountAction?.abort()
    orderAbort?.abort()
    billAbort?.abort()
    if (pollTimer) {
      window.clearInterval(pollTimer)
    }
    tableSubscription()
    disposables.forEach((dispose) => dispose())
  }
}
