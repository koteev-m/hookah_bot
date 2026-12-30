import { onServiceChange, serviceReads, type VenueMonitor } from '../shared/venueEventMonitor'
import { registerVenueRecovery } from '../shared/venueRecovery'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { scopedApiDeps } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { venueAckStaffCall, venueDoneStaffCall, venueGetStaffCallHistory, venueGetStaffCalls } from '../shared/api/venueApi'
import type { VenueAccessDto, VenueStaffCallDto, VenueStaffCallHistoryItem } from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { onGuestBookingResume } from '../shared/guestBookingScope'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { showToast } from '../shared/ui/toast'

export type VenueCallsOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  sameAccount: () => boolean
  callId?: number
  monitor?: VenueMonitor | null
  onProcessed?: () => void
}

type CallsRefs = {
  status: HTMLParagraphElement
  refreshButton: HTMLButtonElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
  list: HTMLDivElement
  wrapper: HTMLDivElement
}

function handleDenial(error: ApiErrorInfo, deps: ReturnType<typeof scopedApiDeps>) {
  const code = normalizeErrorCode(error)
  if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
    deps.clearSession(undefined, 'venue')
    return true
  }
  return error.status === 401 || error.status === 403 || code === ApiErrorCodes.FORBIDDEN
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

type Call = VenueStaffCallDto | VenueStaffCallHistoryItem

function appendTimeline(meta: HTMLElement, call: Call, showActors: boolean) {
  const timeline = el('div', { className: 'venue-call-timeline' })
  let previousDay = ''
  function step(label: string, value?: string | null, actor?: string) {
    const date = new Date(value ?? '')
    const row = el('div', { className: 'venue-call-step' })
    if (value && Number.isFinite(date.getTime())) {
      const day = date.toLocaleDateString('ru-RU')
      if (previousDay !== day) timeline.append(el('span', { className: 'venue-call-day', text: day }))
      previousDay = day
      const time = el('time', { text: date.toLocaleTimeString('ru-RU') })
      time.dateTime = value
      time.title = date.toLocaleString('ru-RU')
      append(row, time, el('span', { text: actor ? `${label} · ${actor}` : label }))
    } else {
      row.textContent = `${label}: нет данных${actor ? ` · ${actor}` : ''}`
    }
    timeline.append(row)
  }
  meta.append(timeline)
  step('Создан', call.createdAt)
  if (call.status === 'NEW') return
  if (call.acknowledgedAt || call.status === 'ACK' || call.finishKind !== 'ORDER_CLOSED') {
    step('Принят', call.acknowledgedAt, showActors && call.acknowledgedAt ? call.acknowledgedBy || 'исполнитель неизвестен' : undefined)
  }
  if (call.status !== 'DONE' && call.status !== 'CANCELLED') return
  const automatic = call.finishKind === 'ORDER_CLOSED'
  if (call.status === 'DONE') {
    step('Завершён', call.completedAt, showActors && !automatic ? call.completedBy || 'исполнитель неизвестен' : undefined)
  } else step('Отменён', call.cancelledAt)
  const method = automatic ? 'Автоматически при закрытии заказа'
    : call.finishKind === 'OPERATOR' ? 'Вручную сотрудником' : 'Способ: неизвестно'
  timeline.append(el('span', { className: 'venue-call-method', text: method }))
}

function callHeader(call: Call) {
  const card = el('article', { className: 'card venue-call-card' })
  card.dataset.callStatus = call.status
  const header = el('div', { className: 'card-header' })
  append(header, el('h3', { text: `Стол №${call.tableNumber} · вызов №${call.id}` }),
    el('span', { className: 'menu-item-badge', text: call.statusLabel }))
  card.append(header)
  return card
}

function appendBillRequestContext(meta: HTMLElement, call: VenueStaffCallDto) {
  if (call.reason !== 'BILL') {
    return
  }
  if (call.orderDisplayLabel) {
    meta.appendChild(el('span', { text: `Заказ: ${call.orderDisplayLabel}` }))
  }
  if (call.tabDisplayLabel) {
    meta.appendChild(el('span', { text: `Счёт: ${call.tabDisplayLabel}` }))
  }
  if (call.paymentMethodLabel) {
    meta.appendChild(el('span', { text: `Оплата: ${call.paymentMethodLabel}` }))
  }
}

function buildCallsDom(root: HTMLDivElement): CallsRefs {
  const wrapper = el('div', { className: 'venue-calls' })
  const header = el('div', { className: 'venue-call-toolbar' })
  const title = el('h2', { text: 'Вызовы персонала' })
  const hint = el('p', {
    className: 'venue-order-sub',
    text: 'Время по настройкам устройства.'
  })
  const refreshButton = el('button', { className: 'button-secondary', text: 'Обновить' }) as HTMLButtonElement
  append(header, title, refreshButton, hint)

  const status = el('p', { className: 'venue-order-sub', text: '' })
  status.setAttribute('role', 'status')
  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  const list = el('div', { className: 'venue-calls-list' })
  append(wrapper, header, status, error, list)
  root.replaceChildren(wrapper)

  return {
    status,
    refreshButton,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails,
    list,
    wrapper
  }
}

function renderCallCard(
  call: VenueStaffCallDto,
  canAct: boolean,
  showActors: boolean,
  process: (call: VenueStaffCallDto) => void
) {
  const card = callHeader(call)
  card.dataset.callId = String(call.id)
  card.tabIndex = -1
  const meta = el('div', { className: 'venue-order-meta' })
  append(meta, el('strong', { text: call.reasonLabel }),
    el('span', { text: `Гость: ${call.guestDisplayName || 'гость'}` }))
  if (call.comment?.trim()) {
    meta.appendChild(el('span', { text: `Комментарий: ${call.comment.trim()}` }))
  }
  appendBillRequestContext(meta, call)

  appendTimeline(meta, call, showActors)
  card.append(meta)
  if (canAct && (call.status === 'NEW' || call.status === 'ACK')) {
    const action = el('button', { text: call.status === 'NEW' ? 'Принять' : 'Завершить вызов' })
    action.onclick = () => process(call)
    card.append(action)
  }
  return card
}

function renderHistoryCard(call: VenueStaffCallHistoryItem) {
  const card = callHeader(call)
  const meta = el('div', { className: 'venue-order-meta' })
  meta.append(el('strong', { text: call.reasonLabel }))
  appendTimeline(meta, call, true)
  card.append(meta)
  return card
}

function mountHistory(refs: CallsRefs, options: VenueCallsOptions, onDenied: () => void, current: () => boolean) {
  const panel = el('details', { className: 'card venue-call-history' })
  const list = el('div', { className: 'venue-calls-list' })
  const status = el('p', { className: 'status' })
  status.setAttribute('role', 'status')
  const next = el('button', { className: 'button-secondary', text: 'Показать ещё' })
  const refresh = el('button', { className: 'button-secondary', text: 'Обновить историю' })
  next.hidden = true
  append(panel, el('summary', { text: 'История за 7 дней' }),
    refresh, status, list, next)
  refs.wrapper.append(panel)

  // Exact GET and paginated history may finish in either order. Keep the row's place
  // in history, linking to the richer exact record only while it is actually present.
  let match: { item: VenueStaffCallHistoryItem, node: HTMLElement } | undefined
  function syncExact() {
    if (!match) return
    const selector = `[data-call-id="${match.item.id}"][data-call-status="${match.item.status}"]`
    const exact = refs.list.querySelector<HTMLElement>(selector)
    if (Boolean(exact) === (match.node instanceof HTMLButtonElement)) return
    const entry = exact ? el('button', {
      className: 'button-secondary venue-call-reference', text: `↑ К вызову №${match.item.id} · стол №${match.item.tableNumber}`
    }) : renderHistoryCard(match.item)
    if (exact) entry.onclick = () => {
      const target = refs.list.querySelector<HTMLElement>(selector)
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
    }
    match.node.replaceWith(entry)
    match.node = entry
  }

  let controller: AbortController | null = null
  let before: string | null = null
  let loaded = false
  let disposed = false
  function invalidate() {
    controller?.abort()
    controller = null
    list.replaceChildren()
    match = undefined
    before = null
    next.hidden = true
    refresh.disabled = false
    loaded = false
    status.textContent = 'Обновите историю после проверки доступа.'
  }
  const load = async (cursor: string | null) => {
    controller?.abort()
    const request = new AbortController()
    controller = request
    status.textContent = 'Загружаем историю…'
    const focusOnNext = document.activeElement === next
    next.disabled = true
    refresh.disabled = true
    const deps = scopedApiDeps(options.isDebug, () => !disposed && !request.signal.aborted && current())
    const result = await venueGetStaffCallHistory(options.backendUrl, options.venueId, cursor, deps, request.signal)
    if (disposed || controller !== request || !current()) return
    controller = null
    next.disabled = false
    refresh.disabled = false
    if (!result.ok) {
      if (handleDenial(result.error, deps)) {
        invalidate()
        onDenied()
        status.textContent = 'Доступ к истории вызовов недоступен. Обновите доступ к заведению.'
      } else {
        status.textContent = list.childElementCount
          ? 'Историю не удалось обновить. Показаны ранее загруженные записи.'
          : 'Не удалось загрузить историю. Нажмите «Обновить историю», чтобы повторить.'
      }
      return
    }
    loaded = true
    before = result.data.nextCursor ?? null
    if (!cursor) {
      list.replaceChildren()
      match = undefined
    }
    for (const item of result.data.items) {
      const node = renderHistoryCard(item)
      if (item.id === options.callId) match = { item, node }
      list.append(node)
    }
    syncExact()
    next.hidden = !before
    status.textContent = list.childElementCount ? '' : 'Завершённых или отменённых вызовов за 7 дней нет.'
    // Keep a focused pagination control usable when the final page removes it.
    if (focusOnNext && (document.activeElement === document.body || document.activeElement === next)) {
      (next.hidden ? refresh : next).focus({ preventScroll: true })
    }
  }
  refresh.onclick = () => void load(null)
  next.onclick = () => { if (before) void load(before) }
  panel.ontoggle = () => { if (panel.open && !loaded && !controller) void load(null) }
  return {
    syncExact,
    invalidate,
    refresh: () => {
      loaded = false
      if (panel.open) void load(null)
      else { controller?.abort(); controller = null }
    },
    dispose: () => { disposed = true; controller?.abort(); panel.ontoggle = null }
  }
}

export function renderVenueCallsScreen(options: VenueCallsOptions) {
  const { root, backendUrl, isDebug, venueId, access, callId, onProcessed } = options
  if (!root) return () => undefined
  const refs = buildCallsDom(root)

  let disposed = false
  let dismissCallToast: (() => void) | undefined
  let loadAbort: AbortController | null = null
  let actionAbort: AbortController | null = null
  let loadSeq = 0
  let reconcile = false
  const canAct = access.permissions.includes('ORDER_STATUS_UPDATE')
  const canReadHistory = (access.role === 'OWNER' || access.role === 'MANAGER') && access.permissions.includes('ORDER_QUEUE_VIEW')
  const next = el('button', { className: 'button-secondary', text: 'Показать ещё вызовы' })
  next.hidden = true
  refs.wrapper.append(next)
  const pageSize = 50
  let cursor: string | undefined
  let calls: VenueStaffCallDto[] = []
  const history = canReadHistory ? mountHistory(refs, options, clearQueue, current) : undefined

  function current() {
    if (disposed) return false
    if (options.sameAccount()) return true
    dispose()
    const notice = el('p', { className: 'status', text: 'Аккаунт изменился. Откройте Mini App заново.' })
    notice.setAttribute('role', 'status')
    refs.wrapper.replaceChildren(notice)
    return false
  }

  const setStatus = (text: string) => {
    refs.status.textContent = text
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  const showError = (error: ApiErrorInfo) => {
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.error.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    const actions: ApiErrorAction[] = presentation.actions.length
      ? presentation.actions.map((action) =>
          action.label === 'Повторить' ? { ...action, onClick: () => void loadCalls() } : action
        )
      : [{ label: 'Повторить', kind: 'primary' as const, onClick: () => void loadCalls() }]
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  function lockActions() {
    refs.list.querySelectorAll('button').forEach(button => { button.disabled = true })
    next.disabled = true
  }

  function clearQueue() {
    loadSeq++
    loadAbort?.abort()
    loadAbort = null
    calls = []
    cursor = undefined
    refs.list.replaceChildren()
    next.hidden = true
    setStatus('Обновите вызовы после проверки доступа.')
  }

  function renderCalls(items: VenueStaffCallDto[]) {
    const anchor = Array.from(refs.list.querySelectorAll<HTMLElement>('[data-call-id]'))
      .find(row => row.getBoundingClientRect().bottom > 0)
    const top = anchor?.getBoundingClientRect().top
    const active = document.activeElement
    const focused = active?.closest<HTMLElement>('[data-call-id]')
    const visible = items.filter(call => callId ? call.id === callId : call.status === 'NEW' || call.status === 'ACK')
    refs.list.replaceChildren(...visible.map(call => renderCallCard(call, canAct, canReadHistory, processCall)))
    history?.syncExact()
    if (!visible.length) refs.list.appendChild(el('p', { className: 'venue-empty',
      text: callId ? 'Вызов не найден в этом заведении.' : 'Активных вызовов пока нет.' }))
    if (focused) {
      const same = refs.list.querySelector<HTMLElement>(`[data-call-id="${focused.dataset.callId}"]`)
      // Retain keyboard access on refresh. Never turn a pending Enter into a different action.
      const action = active instanceof HTMLButtonElement && same?.dataset.callStatus === focused.dataset.callStatus
        ? same?.querySelector('button') : null
      ;(action ?? same)?.focus({ preventScroll: true })
    }
    if (anchor && top != null && top < 0) {
      const current = refs.list.querySelector<HTMLElement>(`[data-call-id="${anchor.dataset.callId}"]`)
      if (current) window.scrollBy(0, current.getBoundingClientRect().top - top)
    }
  }

  const reads = serviceReads(readCalls)
  const loadCalls = reads.load
  async function readCalls(appendPage = false): Promise<boolean> {
    if (!current() || actionAbort || (appendPage && (!cursor || loadAbort))) return false
    hideError()
    setStatus('Загрузка…')
    loadAbort?.abort()
    const controller = new AbortController()
    loadAbort = controller
    const seq = ++loadSeq
    next.disabled = true
    // Refresh only the pages already opened, including after ACK/DONE on a later page.
    const pages = appendPage ? 1 : Math.max(1, Math.ceil(calls.length / pageSize))
    const rows = new Map((appendPage ? calls : []).map(call => [call.id, call]))
    let before = appendPage ? cursor : undefined
    let firstAdded: number | undefined
    for (let page = 0; page < pages; page++) {
      const deps = scopedApiDeps(isDebug, () => loadSeq === seq && current())
      const result = await venueGetStaffCalls(backendUrl, { venueId, limit: pageSize, callId, before }, deps, controller.signal)
      if (!current() || loadSeq !== seq) return false
      if (!result.ok) {
        loadAbort = null
        if (result.error.code === REQUEST_ABORTED_CODE) return false
        lockActions()
        if (handleDenial(result.error, deps)) {
          clearQueue()
          history?.invalidate()
        }
        showError(result.error)
        setStatus(refs.list.childElementCount ? 'Данные устарели. Обновите вызовы перед действием.' : '')
        return false
      }
      for (const item of result.data.items) {
        if (!rows.has(item.id)) firstAdded ??= item.id
        rows.set(item.id, item)
      }
      before = callId ? undefined : result.data.nextCursor ?? undefined
      if (!before) break
    }
    loadAbort = null
    calls = Array.from(rows.values())
    cursor = before
    renderCalls(calls)
    next.disabled = false
    next.hidden = !cursor
    if (appendPage) {
      const added = refs.list.querySelector<HTMLElement>(`[data-call-id="${firstAdded}"]`)
      added?.focus({ preventScroll: true })
      added?.scrollIntoView({ block: 'nearest' })
    }
    if (reconcile) {
      reconcile = false
      onProcessed?.()
    }
    setStatus(`Обновлено: ${new Date().toLocaleTimeString('ru-RU')}`)
    return true
  }

  async function processCall(call: VenueStaffCallDto) {
    if (!current() || actionAbort || !canAct || (call.status !== 'NEW' && call.status !== 'ACK')) return
    const accepting = call.status === 'NEW'
    loadAbort?.abort()
    const seq = ++loadSeq
    hideError()
    lockActions()
    refs.refreshButton.disabled = true
    setStatus(accepting ? 'Принимаем вызов…' : 'Завершаем вызов…')
    const controller = new AbortController()
    actionAbort = controller
    const deps = scopedApiDeps(isDebug, () => loadSeq === seq && current())
    const command = accepting ? venueAckStaffCall : venueDoneStaffCall
    const result = await command(backendUrl, { venueId, staffCallId: call.id }, deps, controller.signal)
    if (!current()) return
    actionAbort = null
    refs.refreshButton.disabled = false
    // A history denial also invalidates an earlier action response.
    if (seq !== loadSeq) return
    if (!result.ok) {
      if (handleDenial(result.error, deps)) {
        clearQueue()
        history?.invalidate()
        showError(result.error)
        setStatus('')
        return
      }
      showError(result.error)
      reconcile = true
      setStatus('Результат не подтверждён. Обновите вызовы, чтобы проверить статус.')
      return
    }
    dismissCallToast = showToast(result.data.applied ? (accepting ? 'Вызов принят' : 'Вызов завершён') : 'Вызов уже обработан')
    history?.refresh()
    onProcessed?.()
    void loadCalls()
  }

  const disposables: Array<() => void> = []
  next.onclick = () => void loadCalls(true)
  const refresh = () => { if (current() && !actionAbort) { void loadCalls(); history?.refresh() } }
  disposables.push(onServiceChange(options.monitor, reads.background(() => {
    if (current() && !actionAbort && !refs.wrapper.closest('[inert]')) void loadCalls()
  })), reads.dispose)
  disposables.push(on(refs.refreshButton, 'click', refresh))
  disposables.push(registerVenueRecovery(async () => { const ok = await loadCalls(); if (ok) history?.refresh(); return ok }))
  const resume = () => { if (document.visibilityState === 'visible') refresh() }
  document.addEventListener('visibilitychange', resume)
  disposables.push(() => document.removeEventListener('visibilitychange', resume))
  disposables.push(onGuestBookingResume(current))

  void loadCalls()

  function dispose() {
    if (disposed) return
    disposed = true
    loadAbort?.abort()
    actionAbort?.abort()
    dismissCallToast?.()
    history?.dispose()
    disposables.forEach((dispose) => dispose())
  }
  return dispose
}
