import { registerVenueRecovery } from '../shared/venueRecovery'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { venueGetOrdersQueue } from '../shared/api/venueApi'
import type { OrderQueueItemDto, VenueAccessDto } from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import './venueRootLists.css'

const POLL_INTERVAL_MS = 12000
const orderCreatedAt = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
const STATUS_LABELS: Record<OrderQueueItemDto['status'], string> = {
  new: 'новый',
  accepted: 'принят',
  cooking: 'готовится',
  delivering: 'доставляется',
  delivered: 'доставлен',
  closed: 'закрыт'
}

type OrdersScreenOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  onOpenOrder: (orderId: number, batchId: number) => void
}

type OrdersRefs = {
  status: HTMLParagraphElement
  filter: HTMLSelectElement
  refreshButton: HTMLButtonElement
  list: HTMLDivElement
  empty: HTMLParagraphElement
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

function buildOrdersDom(root: HTMLDivElement): OrdersRefs {
  const wrapper = el('div', { className: 'venue-orders' })
  const header = el('header', { className: 'venue-root-list-header venue-orders-header' })
  const heading = el('div', { className: 'venue-root-list-heading' })
  const title = el('h2', { text: 'Заказы' })
  const controls = el('label', { className: 'venue-root-list-filter', text: 'Статус' })
  const filter = document.createElement('select')
  filter.className = 'venue-select'
  filter.appendChild(new Option('Все', 'all'))
  filter.appendChild(new Option('Новые', 'new'))
  filter.appendChild(new Option('Принятые', 'accepted'))
  filter.appendChild(new Option('Готовятся', 'cooking'))
  filter.appendChild(new Option('Доставляются', 'delivering'))
  filter.appendChild(new Option('Доставлены', 'delivered'))
  const refreshButton = el('button', { className: 'button-secondary venue-home-refresh venue-root-list-refresh' })
  refreshButton.type = 'button'
  refreshButton.setAttribute('aria-label', 'Обновить')
  refreshButton.title = 'Обновить'
  append(controls, filter)
  append(heading, title, refreshButton)

  const status = el('p', { className: 'venue-root-list-status', text: '' })
  status.setAttribute('role', 'status')
  append(header, heading, controls, status)
  const list = el('div', { className: 'venue-orders-list' })
  const empty = el('p', { className: 'venue-empty', text: 'Очередь пуста.' })
  empty.hidden = true

  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  append(wrapper, header, error, list, empty)
  root.replaceChildren(wrapper)

  return {
    status,
    filter,
    refreshButton,
    list,
    empty,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails
  }
}

function sortByCreatedAt(items: OrderQueueItemDto[]) {
  return [...items].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

function dedupeByOrderId(items: OrderQueueItemDto[]) {
  const seen = new Set<number>()
  return items.filter((item) => {
    if (seen.has(item.orderId)) {
      return false
    }
    seen.add(item.orderId)
    return true
  })
}

function orderNumberLabel(item: OrderQueueItemDto) {
  return item.displayNumber ? `Заказ №${item.displayNumber}` : `Заказ №${item.orderId}`
}

function orderStatusLabel(status: OrderQueueItemDto['status']) {
  return STATUS_LABELS[status] ?? status
}

function renderOrderRow(item: OrderQueueItemDto, onOpenOrder: (orderId: number, batchId: number) => void) {
  const row = el('div', { className: 'venue-order-row' })
  const meta = el('div', { className: 'venue-order-meta' })
  const title = el('strong', { text: orderNumberLabel(item) })
  const table = el('p', { className: 'venue-order-sub', text: item.tableNumber ? `Стол: ${item.tableLabel || item.tableNumber}` : 'Без стола' })
  const activeBatchesCount = Math.max(1, item.activeBatchesCount ?? 1)
  const compositionLabel =
    activeBatchesCount > 1
      ? `Заявок: ${activeBatchesCount} · Позиций в последней заявке: ${item.itemsCount}`
      : `Состав: ${item.itemsCount} поз.`
  const details = el('p', {
    className: 'venue-order-sub',
    text: `Статус: ${orderStatusLabel(item.status)} · ${compositionLabel}`
  })
  const created = el('p', { className: 'venue-order-sub', text: 'Создан: ' })
  const createdAt = new Date(item.createdAt)
  if (Number.isNaN(createdAt.getTime())) created.append('—')
  else {
    const time = el('time', { text: orderCreatedAt.format(createdAt) })
    time.dateTime = item.createdAt
    created.append(time)
  }
  const comment = el('p', { className: 'venue-order-sub', text: item.comment ? `Комментарий: ${item.comment}` : 'Комментарий: —' })
  append(meta, title)
  if (item.pendingShiftExtension) {
    meta.appendChild(el('span', { className: 'venue-order-extension-badge', text: 'Запрос на продление' }))
  }
  append(meta, table, details, created, comment)

  const actions = el('div', { className: 'venue-order-actions' })
  const openButton = el('button', { className: 'button-small', text: 'Открыть' }) as HTMLButtonElement
  openButton.addEventListener('click', () => onOpenOrder(item.orderId, item.batchId))
  append(actions, openButton)

  append(row, meta, actions)
  return row
}

export function renderVenueOrdersScreen(options: OrdersScreenOptions) {
  const { root, backendUrl, isDebug, venueId, access, onOpenOrder } = options
  if (!root) return () => undefined
  const refs = buildOrdersDom(root)
  const deps = buildApiDeps(isDebug)

  let disposed = false
  let loadAbort: AbortController | null = null
  let inFlight = false
  let pollTimer: number | null = null
  let loadSeq = 0

  const canView = access.permissions.includes('ORDER_QUEUE_VIEW')

  const setStatus = (text: string, updated = false) => {
    refs.status.textContent = text
    refs.status.classList.toggle('venue-root-list-updated', updated)
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  const showError = (error: ApiErrorInfo) => {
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

  const renderOrders = (items: OrderQueueItemDto[]) => {
    refs.list.replaceChildren()
    if (!items.length) {
      refs.empty.hidden = false
      return
    }
    refs.empty.hidden = true
    items.forEach((item) => {
      refs.list.appendChild(renderOrderRow(item, onOpenOrder))
    })
  }

  const load = async (filterChanged = false) => {
    if (!canView) {
      setStatus('Недостаточно прав для просмотра очереди.')
      refs.list.replaceChildren()
      refs.empty.hidden = true
      return false
    }
    if (inFlight && !filterChanged) return false
    inFlight = true
    refs.refreshButton.disabled = true
    refs.refreshButton.setAttribute('aria-busy', 'true')
    if (filterChanged) refs.list.replaceChildren()
    refs.empty.hidden = true
    hideError()
    setStatus('Загрузка...')
    if (loadAbort) {
      loadAbort.abort()
    }
    const controller = new AbortController()
    loadAbort = controller
    const seq = ++loadSeq
    const selectedStatus = refs.filter.value
    let results: OrderQueueItemDto[] = []

    const response = await venueGetOrdersQueue(
      backendUrl,
      { venueId, status: selectedStatus, limit: 50 },
      deps,
      controller.signal
    )
    if (disposed || loadSeq !== seq) return false
    inFlight = false
    refs.refreshButton.disabled = false
    refs.refreshButton.removeAttribute('aria-busy')
    loadAbort = null
    if (!response.ok && response.error.code === REQUEST_ABORTED_CODE) return false
    if (!response.ok) {
      showError(response.error)
      setStatus('')
      return false
    }
    results = dedupeByOrderId(sortByCreatedAt(response.data.items))

    renderOrders(results)
    setStatus(`Обновлено: ${new Date().toLocaleTimeString('ru-RU')}`, true)
    return true
  }

  const startPolling = () => {
    if (pollTimer) {
      window.clearInterval(pollTimer)
    }
    pollTimer = window.setInterval(() => {
      void load()
    }, POLL_INTERVAL_MS)
  }

  const disposables: Array<() => void> = []
  disposables.push(on(refs.refreshButton, 'click', () => void load()))
  disposables.push(on(refs.filter, 'change', () => void load(true)))
  disposables.push(registerVenueRecovery(async () => { if (inFlight) { loadAbort?.abort(); inFlight = false }; return load() }))

  void load()
  startPolling()

  return () => {
    disposed = true
    if (pollTimer) {
      window.clearInterval(pollTimer)
    }
    loadAbort?.abort()
    disposables.forEach((dispose) => dispose())
  }
}
