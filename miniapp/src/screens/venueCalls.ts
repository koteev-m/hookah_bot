import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { venueAckStaffCall, venueDoneStaffCall, venueGetStaffCallHistory, venueGetStaffCalls } from '../shared/api/venueApi'
import type { VenueAccessDto, VenueStaffCallDto, VenueStaffCallHistoryItem } from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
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
  callId?: number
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

function mountHistory(refs: CallsRefs, options: VenueCallsOptions) {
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

  const deps = buildApiDeps(options.isDebug)
  let controller: AbortController | null = null
  let before: string | null = null
  let loaded = false
  let disposed = false
  const load = async (cursor: string | null) => {
    controller?.abort()
    const request = new AbortController()
    controller = request
    status.textContent = 'Загружаем историю…'
    const focusOnNext = document.activeElement === next
    next.disabled = true
    refresh.disabled = true
    const result = await venueGetStaffCallHistory(options.backendUrl, options.venueId, cursor, deps, request.signal)
    if (disposed || controller !== request) return
    controller = null
    next.disabled = false
    refresh.disabled = false
    if (!result.ok) {
      const code = normalizeErrorCode(result.error)
      if (code === ApiErrorCodes.FORBIDDEN || code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
        list.replaceChildren()
        match = undefined
        before = null
        next.hidden = true
        loaded = false
        if (code !== ApiErrorCodes.FORBIDDEN) clearSession()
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
  const deps = buildApiDeps(isDebug)

  let disposed = false
  let loadAbort: AbortController | null = null
  let actionAbort: AbortController | null = null
  let loadSeq = 0
  let reconcile = false
  const canAct = access.permissions.includes('ORDER_STATUS_UPDATE')
  const canReadHistory = (access.role === 'OWNER' || access.role === 'MANAGER') && access.permissions.includes('ORDER_QUEUE_VIEW')
  const history = canReadHistory ? mountHistory(refs, options) : undefined

  const setStatus = (text: string) => {
    refs.status.textContent = text
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  const showError = (error: ApiErrorInfo) => {
    const normalized = normalizeErrorCode(error)
    if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) {
      clearSession()
    }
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
  }

  function renderCalls(items: VenueStaffCallDto[]) {
    const anchor = Array.from(refs.list.querySelectorAll<HTMLElement>('[data-call-id]'))
      .find(row => row.getBoundingClientRect().bottom > 0)
    const top = anchor?.getBoundingClientRect().top
    const focused = document.activeElement?.closest<HTMLElement>('[data-call-id]')
    const visible = items.filter(call => callId ? call.id === callId : call.status === 'NEW' || call.status === 'ACK')
    refs.list.replaceChildren(...visible.map(call => renderCallCard(call, canAct, canReadHistory, processCall)))
    history?.syncExact()
    if (!visible.length) refs.list.appendChild(el('p', { className: 'venue-empty',
      text: callId ? 'Вызов не найден в этом заведении.' : 'Активных вызовов пока нет.' }))
    if (focused && anchor) {
      const same = refs.list.querySelector<HTMLElement>(`[data-call-id="${focused.dataset.callId}"]`)
      same?.focus({ preventScroll: true })
    }
    if (anchor && top != null && top < 0) {
      const current = refs.list.querySelector<HTMLElement>(`[data-call-id="${anchor.dataset.callId}"]`)
      if (current) window.scrollBy(0, current.getBoundingClientRect().top - top)
    }
  }

  async function loadCalls() {
    if (actionAbort || disposed) return
    hideError()
    setStatus('Загрузка…')
    loadAbort?.abort()
    const controller = new AbortController()
    loadAbort = controller
    const seq = ++loadSeq
    const result = await venueGetStaffCalls(backendUrl, { venueId, limit: 50, callId }, deps, controller.signal)
    if (disposed || loadSeq !== seq) return
    loadAbort = null
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      lockActions()
      if ([401, 403].includes(result.error.status)) {
        refs.list.replaceChildren()
        history?.syncExact()
      }
      showError(result.error)
      setStatus(refs.list.childElementCount ? 'Данные устарели. Обновите вызовы перед действием.' : '')
      return
    }
    renderCalls(result.data.items)
    if (reconcile) {
      reconcile = false
      onProcessed?.()
    }
    setStatus(`Обновлено: ${new Date().toLocaleTimeString('ru-RU')}`)
  }

  async function processCall(call: VenueStaffCallDto) {
    if (disposed || actionAbort || !canAct || (call.status !== 'NEW' && call.status !== 'ACK')) return
    const accepting = call.status === 'NEW'
    loadAbort?.abort()
    loadSeq++
    hideError()
    lockActions()
    refs.refreshButton.disabled = true
    setStatus(accepting ? 'Принимаем вызов…' : 'Завершаем вызов…')
    const controller = new AbortController()
    actionAbort = controller
    const command = accepting ? venueAckStaffCall : venueDoneStaffCall
    const result = await command(backendUrl, { venueId, staffCallId: call.id }, deps, controller.signal)
    if (disposed) return
    actionAbort = null
    refs.refreshButton.disabled = false
    if (!result.ok) {
      if ([401, 403].includes(result.error.status)) {
        refs.list.replaceChildren()
        history?.syncExact()
      }
      showError(result.error)
      reconcile = true
      setStatus('Результат не подтверждён. Обновите вызовы, чтобы проверить статус.')
      return
    }
    showToast(result.data.applied ? (accepting ? 'Вызов принят' : 'Вызов завершён') : 'Вызов уже обработан')
    history?.refresh()
    onProcessed?.()
    void loadCalls()
  }

  const disposables: Array<() => void> = []
  const refresh = () => { if (!actionAbort) { void loadCalls(); history?.refresh() } }
  disposables.push(on(refs.refreshButton, 'click', refresh))
  const resume = () => { if (document.visibilityState === 'visible') refresh() }
  document.addEventListener('visibilitychange', resume)
  disposables.push(() => document.removeEventListener('visibilitychange', resume))

  void loadCalls()

  return () => {
    disposed = true
    loadAbort?.abort()
    actionAbort?.abort()
    history?.dispose()
    disposables.forEach((dispose) => dispose())
  }
}
