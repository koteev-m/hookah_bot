import { registerVenueRecovery } from '../shared/venueRecovery'
import type { VenueMonitor } from '../shared/venueEventMonitor'
import { getTelegramContext } from '../shared/telegram'
import { hasStaffCredential, isStaffForeground, staffSurfaceAccountIsCurrent } from '../shared/api/staffSession'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { venueGetOrdersQueue } from '../shared/api/venueApi'
import type { OrderQueueItemDto, VenueAccessDto } from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { loyaltyAmount } from '../shared/ui/loyaltyAmount'
import './venueRootLists.css'

const POLL_INTERVAL_MS = 12000
const orderCreatedAt = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
const STATUS_LABELS: Record<OrderQueueItemDto['status'], string> = {
  new: 'Новый',
  accepted: 'Принят',
  cooking: 'Готовится',
  delivering: 'Выдаётся',
  delivered: 'Выдан',
  closed: 'Закрыт'
}

export type QueuePosition = { cursors?: string[]; mobileOrderId?: number; filter: string; top: number; storageKey: string }

type OrdersScreenOptions = {
  monitor: Pick<VenueMonitor, 'subscribe'> | null
  position: QueuePosition
  selectedOrderId: number | null
  onSelectedTotal: (amount?: number | null, currency?: string | null) => void
  onDenied: (error: ApiErrorInfo) => void
  registerRefresh: (refresh: () => void) => void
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
  const controls = el('label', { className: 'venue-root-list-filter' })
  const filter = document.createElement('select')
  filter.setAttribute('aria-label', 'Статус')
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
  append(heading, title, controls, refreshButton)

  const status = el('p', { className: 'venue-root-list-status', text: '' })
  status.setAttribute('role', 'status')
  append(header, heading, status)
  const list = el('div', { className: 'venue-orders-list' })
  const empty = el('p', { className: 'venue-empty' })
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

function renderOrderRow(item: OrderQueueItemDto, latest: boolean, onOpenOrder: (orderId: number, batchId: number) => void) {
  const row = el('div', { className: 'venue-order-row' })
  const open = el('button', { className: 'queue-ticket' })
  open.type = 'button'
  open.setAttribute('aria-label', 'Открыть')
  open.addEventListener('click', () => onOpenOrder(item.orderId, item.batchId))
  const meta = el('span', { className: 'venue-order-meta' })
  meta.id = 'order-summary-' + item.orderId
  open.setAttribute('aria-describedby', meta.id)
  const table = item.tableLabel || item.tableNumber
  const label = /^\d+$/.test(table) ? 'Стол №' + table : table || 'Без стола'
  const count = Math.max(1, item.activeBatchesCount ?? 1)
  const top = el('span', { className: 'ticket-line' })
  const status = el('span', { className: 'service-state', text: item.status === 'new' && latest && count > 1 ? 'Дозаказ' : orderStatusLabel(item.status) })
  status.dataset.state = item.status
  append(top, el('strong', { text: label }), status)
  const amount = item.orderTotalMinor
  if (amount != null && Number.isSafeInteger(amount) && amount >= 0 && item.currency?.trim()) {
    const total = el('span', { className: 'ticket-total', text: loyaltyAmount(amount, item.currency).replace(/,00(?=\s*₽$)/, '') })
    total.title = 'Итог заказа с учётом скидок, без вычета оплат'
    total.prepend(el('span', { className: 'order-sr', text: 'Итого по заказу ' }))
    top.append(total)
  }
  const info = el('span', { className: 'ticket-line ticket-info' })
  info.append(el('span', { text: orderNumberLabel(item) }))
  const created = new Date(item.createdAt)
  if (Number.isFinite(created.getTime())) {
    const time = el('time', { text: orderCreatedAt.format(created) })
    time.dateTime = item.createdAt
    info.append(time)
  }
  // The status filter may select an earlier batch. Its count is never the order total.
  const composition = count > 1
    ? 'Отправок: ' + count + (latest ? ' · В последней: ' : ' · В этой: ') + item.itemsCount + ' поз.'
    : item.itemsCount + ' поз.'
  const contents = el('span', { className: 'ticket-contents', text: composition })
  if (count === 1) info.prepend(contents)
  append(meta, top, count > 1 ? contents : null, info)
  if (item.comment?.trim()) meta.append(el('span', { className: 'ticket-comment', text: item.comment.trim() }))
  if (item.pendingShiftExtension) {
    meta.append(el('span', { className: 'venue-order-extension-badge', text: 'Запрос на продление' }))
  }
  open.append(meta)
  row.append(open)
  return row
}

export function renderVenueOrdersScreen(options: OrdersScreenOptions) {
  const { root, backendUrl, isDebug, venueId, access, onOpenOrder } = options
  if (!root) return () => undefined
  const refs = buildOrdersDom(root)
  const { position, selectedOrderId } = options
  if (!position.filter) {
    try { position.filter = sessionStorage.getItem(position.storageKey) ?? '' } catch { /* Memory only. */ }
  }
  refs.filter.value = position.filter
  if (refs.filter.selectedIndex === -1) refs.filter.value = 'all'
  position.filter = refs.filter.value
  const deps = buildApiDeps(isDebug)

  let disposed = false
  let loadAbort: AbortController | null = null
  type Read = 'regular' | 'filter' | 'change' | 'recovery'
  let inFlight: Read | null = null
  let changedDuringRead = false
  let pollTimer: number | null = null
  let loadSeq = 0

  const canView = access.permissions.includes('ORDER_QUEUE_VIEW') && access.duty?.canRead !== false
  const webApp = getTelegramContext().webApp
  let telegramActive = webApp?.isActive !== false
  const foreground = () => hasStaffCredential() ? isStaffForeground()
    : telegramActive && !document.hidden && navigator.onLine && staffSurfaceAccountIsCurrent()
  // A valid read grant is independent of personal alert delivery. The monitor alone
  // decides whether a signal may sound, including for an owner outside the schedule.
  const monitor = canView ? options.monitor : null
  let events: 'waiting' | 'stale' | 'partial' | 'ready' | 'hidden' = monitor ? 'waiting' : 'hidden'
  let visibleBatches = new Set<string>()
  let orderRevision: string | undefined
  let missingFromPartial = false
  let loadedEmpty = false
  let awaitingNewer = false

  // Only reload the visible keyset page. Older cursors stay in the current access context.
  const cursors = position.cursors ??= []
  let next = ''
  const pages = el('div', { className: 'queue-pages' })
  const first = el('button', { className: 'button-secondary', text: 'К началу' })
  const previous = el('button', { className: 'button-secondary', text: 'Новее' })
  const older = el('button', { className: 'button-secondary', text: 'Раньше' })
  const number = el('span')
  pages.setAttribute('role', 'group')
  pages.setAttribute('aria-label', 'Страницы заказов')
  for (const b of [first, previous, older]) b.type = 'button'
  append(pages, first, previous, number, older)
  refs.list.before(pages)
  const paintPages = () => {
    pages.hidden = !cursors.length && !next
    first.hidden = cursors.length < 2
    previous.hidden = !cursors.length
    older.hidden = !next
    number.textContent = 'Стр. ' + (cursors.length + 1)
    older.disabled = !!inFlight
  }
  paintPages()

  const paintEmpty = () => {
    refs.empty.hidden = !loadedEmpty || !!inFlight
    if (refs.empty.hidden) return
    refs.empty.textContent = cursors.length ? 'На этой странице больше нет заказов. Вернитесь к более новым.'
      : awaitingNewer ? 'Список изменился во время проверки. Обновите очередь.'
      : events === 'waiting' ? 'Сверяем очередь с событиями…'
      : events === 'hidden' ? 'События недоступны. Обновите очередь вручную.'
      : events === 'partial' ? 'Список событий неполный. Обновите очередь.'
      : events === 'stale' ? 'События устарели. Обновите очередь после восстановления связи.'
      : visibleBatches.size && ['all', 'new'].includes(position.filter) ? 'Есть новые позиции в событиях. Обновите очередь.'
      : position.filter === 'all' ? 'Очередь пуста.' : 'Заказов с этим статусом нет.'
  }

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
    const returning = !refs.list.childElementCount && !selectedOrderId && position.mobileOrderId
    const selected = items.find(item => item.orderId === selectedOrderId)
    options.onSelectedTotal(selected?.orderTotalMinor, selected?.currency)
    const focused = document.activeElement?.closest<HTMLElement>('.venue-order-row')?.dataset.orderId
    const top = refs.list.childElementCount ? refs.list.scrollTop : position.top
    refs.list.replaceChildren()
    loadedEmpty = !items.length
    paintEmpty()
    if (!items.length) return
    items.forEach((item) => {
      const row = renderOrderRow(item, position.filter === 'all', (orderId, batchId) => {
        position.mobileOrderId = root.classList.contains('queue-scroll') ? undefined : orderId
        onOpenOrder(orderId, batchId)
      })
      row.dataset.orderId = String(item.orderId)
      row.dataset.queueBatchId = String(item.batchId)
      const button = row.querySelector('button')!
      if (item.orderId === selectedOrderId) {
        row.classList.add('queue-selected')
        button.setAttribute('aria-current', 'true')
        button.setAttribute('aria-label', 'Открыт')
      }
      refs.list.append(row)
      if (focused === row.dataset.orderId) button.focus({ preventScroll: true })
    })
    refs.list.scrollTop = top
    if (returning) {
      position.mobileOrderId = undefined
      if (!root.classList.contains('queue-scroll')) {
        const target = refs.list.querySelector<HTMLButtonElement>('[data-order-id="' + returning + '"] button')
        target?.focus({ preventScroll: true })
        target?.scrollIntoView({ block: 'nearest' })
      }
    }
  }

  const load = async (reason: Read = 'regular', trailing = false): Promise<boolean> => {
    if (!canView) {
      setStatus('Недостаточно прав для просмотра очереди.')
      refs.list.replaceChildren()
      refs.empty.hidden = true
      return false
    }
    if (disposed) return false
    if (reason === 'filter') {
      options.onSelectedTotal()
      next = ''
      paintPages()
      refs.list.replaceChildren()
      loadedEmpty = false
      refs.empty.hidden = true
    }
    if (!foreground()) {
      if (reason === 'filter') {
        loadAbort?.abort()
        setStatus('Обновим очередь после восстановления связи.')
      }
      return false
    }
    if (inFlight && reason === 'regular') return false
    // Supersede an older poll immediately, but fold a burst during reconciliation
    // into at most one trailing GET. Continuous traffic must not freeze the workspace.
    if (reason === 'change' && (inFlight === 'change' || inFlight === 'recovery')) {
      changedDuringRead = true
      return false
    }
    // During access revalidation only the shell may start a recovery read.
    if (reason !== 'recovery' && root.closest('[inert]')) return false
    inFlight = reason
    paintPages()
    changedDuringRead = false
    loadedEmpty = false
    if (reason !== 'regular') startPolling()
    refs.refreshButton.disabled = true
    refs.refreshButton.setAttribute('aria-busy', 'true')
    refs.empty.hidden = true
    hideError()
    if (!refs.list.childElementCount) setStatus('Загрузка...')
    if (loadAbort) {
      loadAbort.abort()
    }
    const controller = new AbortController()
    loadAbort = controller
    const seq = ++loadSeq
    const selectedStatus = refs.filter.value

    let timedOut = false
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort() }, 20000)
    const response = await venueGetOrdersQueue(
      backendUrl,
      { venueId, status: selectedStatus, limit: 50, cursor: cursors.at(-1) },
      deps,
      controller.signal
    ).finally(() => window.clearTimeout(timeout))
    if (disposed || loadSeq !== seq) return false
    inFlight = null
    paintPages()
    refs.refreshButton.disabled = false
    refs.refreshButton.removeAttribute('aria-busy')
    loadAbort = null
    if (!response.ok && [401, 403].includes(response.error.status)) {
      options.onDenied(response.error)
      return false
    }
    if (!foreground() || selectedStatus !== refs.filter.value || (reason !== 'recovery' && root.closest('[inert]'))) return false
    if (timedOut) {
      setStatus('Не удалось обновить очередь за 20 секунд. Повторите запрос.')
      return false
    }
    if (changedDuringRead && !trailing) return load(reason, true)
    if (!response.ok && response.error.code === REQUEST_ABORTED_CODE) return false
    if (!response.ok || !Array.isArray(response.data?.items)) {
      showError(response.ok ? { status: 0, message: 'Не удалось прочитать очередь.' } : response.error)
      setStatus(refs.list.childElementCount ? 'Очередь не обновлена' : '')
      return false
    }
    awaitingNewer = changedDuringRead
    const cursor = response.data.nextCursor
    next = typeof cursor === 'string' && !cursors.includes(cursor) ? cursor : ''
    paintPages()
    renderOrders(dedupeByOrderId(sortByCreatedAt(response.data.items)))
    if (awaitingNewer) setStatus('Есть более свежие события. Список обновится автоматически.')
    else setStatus(`Время устройства · Обновлено ${new Date().toLocaleTimeString('ru-RU')}`, true)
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
  disposables.push(on(refs.list, 'scroll', () => {
    if (refs.list.childElementCount && refs.list.clientHeight > 0) position.top = refs.list.scrollTop
  }))
  disposables.push(on(refs.refreshButton, 'click', () => void load()))
  const openPage = () => {
    position.mobileOrderId = undefined
    position.top = 0
    void load('filter')
  }
  disposables.push(on(first, 'click', () => { cursors.length = 0; openPage() }))
  disposables.push(on(previous, 'click', () => { cursors.pop(); openPage() }))
  disposables.push(on(older, 'click', () => {
    if (!next || inFlight) return
    cursors.push(next)
    openPage()
  }))
  disposables.push(on(refs.filter, 'change', () => {
    position.filter = refs.filter.value
    try { sessionStorage.setItem(position.storageKey, position.filter) } catch { /* Memory only. */ }
    cursors.length = 0
    openPage()
  }))
  options.registerRefresh(() => { void load('change') })
  disposables.push(registerVenueRecovery(() => load('recovery')))

  // Legacy Telegram sessions have no managed staff lifecycle.
  if (!hasStaffCredential()) {
    const activate = () => { telegramActive = true }
    const deactivate = () => { telegramActive = false }
    webApp?.onEvent?.('activated', activate)
    webApp?.onEvent?.('deactivated', deactivate)
    disposables.push(() => {
      webApp?.offEvent?.('activated', activate)
      webApp?.offEvent?.('deactivated', deactivate)
    })
  }

  // subscribe() immediately supplies the venue monitor's current snapshot.
  // Seed the comparison before the initial queue GET; never poll or signal the monitor here.
  let mounted = false
  if (monitor) disposables.push(monitor.subscribe((snapshot, stale) => {
    const resumed = events === 'stale'
    if (stale || !snapshot) {
      events = stale ? 'stale' : 'waiting'
    } else if (snapshot.venueId !== venueId || !snapshot.permissions?.includes('ORDER_QUEUE_VIEW') ||
        snapshot.duty?.canRead === false) {
      events = 'hidden'
    } else {
      // Both wire versions carry batch:<id>, even when batchId or tableId is absent.
      const next = new Set(snapshot.attention
        .filter(event => ['ORDER_CREATED', 'BATCH_ADDED', 'ORDER_SEND_UNKNOWN'].includes(event.kind))
        .map(event => event.id))
      const added = [...next].some(id => !visibleBatches.has(id))
      const missing = missingFromPartial || [...visibleBatches].some(id => !next.has(id))
      missingFromPartial = !snapshot.attentionComplete && missing
      events = snapshot.attentionComplete ? 'ready' : 'partial'
      visibleBatches = next
      const changed = !!snapshot.orderRevision && snapshot.orderRevision !== orderRevision
      orderRevision = snapshot.orderRevision
      if (mounted && (changed || added || (missing && snapshot.attentionComplete) || (resumed && !hasStaffCredential()))) {
        void load('change')
      }
    }
    paintEmpty()
  }))

  mounted = true
  void load()
  if (canView) startPolling()

  return () => {
    if (refs.list.childElementCount && refs.list.clientHeight > 0) position.top = refs.list.scrollTop
    disposed = true
    if (pollTimer) {
      window.clearInterval(pollTimer)
    }
    loadAbort?.abort()
    disposables.forEach((dispose) => dispose())
  }
}
