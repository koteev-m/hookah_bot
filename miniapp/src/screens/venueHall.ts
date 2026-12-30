import { registerVenueRecovery } from '../shared/venueRecovery'
import { hasStaffRecord } from '../shared/api/staffSession'
import { bookingTableAvailability, confirmBrowserGuest, hallRead, hallCommand, seatingDeps, currentQrOrder, qrOrderLabel, tableStateLabel, venueDate, type Hall, type HallState, type HallTable, type SeatingCommand, type TableAvailability, type TableBooking, type OperationalVisit, type TableWork, type Layout } from '../shared/api/seating'
import { venueCloseOrder, venueConfirmBooking, venueGetOrderDetail } from '../shared/api/venueApi'
import { requestApi } from '../shared/api/request'
import type { ApiErrorInfo } from '../shared/api/types'
import type { OrderDetailDto, VenueAccessDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'
import { renderHallPlan } from '../shared/ui/hallPlan'
import { bookingDisplayLabel, venueBookingStatusLabel } from '../shared/ui/bookingLabel'
import { parsePositiveInt } from '../shared/parse'
import { tableEventKeys, hallWorkspaceBack, hallWorkspaceHref, readHallWorkspace } from './venueHallWorkspace'
import { bookingVisitHref } from './venueBookingQueue'
import { renderVenueStaffOrder } from './venueStaffOrder'
import { renderVenueVisitBills, type ServicePaymentReceipt, type VisitBillDraft } from './venueVisitBills'
import { renderTableOrder } from './venueTableOrder'
import { getTelegramContext } from '../shared/telegram'
import { onServiceChange, serviceReads, type VenueMonitor } from '../shared/venueEventMonitor'
import type { DashboardSnapshot } from '../shared/api/venueDashboardApi'
import { currentTableOrder, newPositions, tableSend } from '../shared/venueTableEvents'
import './venueTableService.css'
import './venueServiceFlow.css'

type Options = { replaceTableQuery: (query: URLSearchParams) => void; monitor?: VenueMonitor | null; onProcessed?: () => void; root: HTMLDivElement | null; backendUrl: string; venueId: number; access: VenueAccessDto; userId: number | null; mode?: 'work' | 'settings' | 'rules' | 'bookings' }
type Draft = { values: Record<string, string>; attempt?: SeatingCommand; selected?: number; form?: string; revision?: string; conflict?: string; replaced?: boolean }

type ManualConditionField = 'end' | 'shorter' | 'contact'

function manualConditionField(command: SeatingCommand, error: ApiErrorInfo): ManualConditionField | null {
  if (command.action !== 'MANUAL_BOOKING') return null
  // SeatingConflictException has no reason discriminator. Match only verified responses
  // from interval validation with the corresponding submitted field. Unknown conflicts retain reconciliation.
  if (error.status === 409 && error.code === 'SEATING_CONFLICT' && command.localEnd) {
    if (!command.shorterVisitAcknowledged && error.message ===
      'Для сокращённого визита явно укажите окончание и подтвердите, что гости предупреждены.') return 'shorter'
    if (error.message === 'Весь визит должен помещаться в рабочий интервал заведения.' ||
      error.message === 'Визит пересекает закрытое время.') return 'end'
  }
  if (error.status !== 400 || error.code !== 'INVALID_INPUT') return null
  if (command.localEnd && (error.message === 'Окончание должно быть позже начала.' ||
    error.message === 'Согласованный визит не может превышать 31 день.')) return 'end'
  if (error.message === 'Телефон: до 40 символов; комментарий: до 500.' &&
    ((command.phone?.length ?? 0) > 40 || (command.comment?.length ?? 0) > 500)) return 'contact'
  return null
}

function hallBookingLabel(booking: TableBooking, timezone: string) {
  return bookingDisplayLabel({
    bookingId: booking.id,
    displayNumber: booking.displayNumber,
    scheduledAtDisplay: venueDate(booking.scheduledAt, timezone)
  })
}

export function renderVenueHall(options: Options) {
  const { root, backendUrl, venueId, access, userId } = options
  if (!root) return () => undefined
  root.replaceChildren()
  const mode = options.mode ?? 'work'
  const query = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
  const workspace = mode === 'work' ? readHallWorkspace(query, venueId) : null
  if (workspace) root.classList.add('venue-hall-workspace')
  const scopedHome = parsePositiveInt(query.get('homeVenue')) === venueId
  const tableTarget = mode === 'work' && parsePositiveInt(query.get('tableVenue')) === venueId
    ? parsePositiveInt(query.get('tableId')) : null
  const visitTarget = mode === 'work' && parsePositiveInt(query.get('bookingVenue')) === venueId
    ? parsePositiveInt(query.get('visitBookingId')) : null
  const bookingTarget = visitTarget == null && mode === 'work' && parsePositiveInt(query.get('bookingVenue')) === venueId
    ? parsePositiveInt(query.get('bookingId')) : null
  const canViewHistory = access.permissions.includes('BOOKING_MANAGE')
  const exactVisit = mode === 'work' && parsePositiveInt(query.get('bookingVenue')) === venueId
    ? parsePositiveInt(query.get('visitId')) : null
  const bookingAction = query.get('bookingAction')
  const focusedAction = mode !== 'work' ? null
    : bookingAction === 'assign' || bookingAction === 'confirm' || bookingAction === 'seat' || bookingAction === 'terms' ? bookingAction
    : query.get('addBooking') === '1' ? 'new' : null
  const queue = new URLSearchParams()
  const returnBooking = bookingTarget ?? (canViewHistory ? visitTarget : null)
  if (returnBooking != null) {
    queue.set('bookingId', String(returnBooking))
    queue.set('bookingVenue', String(venueId))
  }
  if (query.has('queue')) queue.set('queue', query.get('queue')!)
  if (returnBooking != null && parsePositiveInt(query.get('bookingHomeVenue')) === venueId) {
    queue.set('homeVenue', String(venueId))
  }
  const returnToBookings = focusedAction === 'new' && scopedHome ? '#/dashboard' : `#/bookings${queue.size ? `?${queue}` : ''}`
  let bookingFocused = false
  let tableShown = false
  let editorFocused = false
  const manages = access.duty?.canWork !== false && (access.role === 'OWNER' || access.role === 'MANAGER')
  const key = userId ? `hookah:hall:${userId}:${venueId}:${mode}${workspace ? `:${workspace.work}:${workspace.tableId ?? ''}` : focusedAction ? `:${focusedAction}:${bookingTarget ?? ''}` : ''}` : null
  let draft: Draft = { values: {} }
  try { if (key) draft = JSON.parse(sessionStorage.getItem(key) ?? '{"values":{}}') } catch { /* No persisted draft. */ }
  let state: HallState | null = null
  let orders: DashboardSnapshot | null = null
  const indicators = new Map<number, HTMLElement>()
  let assignmentAvailability: TableAvailability | null = null
  let assignmentError = ''
  let disposed = false
  let revoked = false
  let filePreviewUrl: string | null = null
  let busy = false
  let disposeStaffOrder: (() => void) | null = null
  let disposeVisitBills: (() => void) | null = null
  const billDrafts = new Map<string, VisitBillDraft>()
  const billReads = new Set<() => void>()
  let postingBill = false
  let tableEnded = false
  const reads = serviceReads(readHall)
  const load = reads.load
  let loadVersion = 0
  let planDispose = () => undefined as void
  let view: 'list' | 'plan' = query.get('view') === 'plan' ? 'plan' : 'list'
  let restoredHallScroll = false
  let hallId: number | undefined
  let layoutTableId: number | undefined
  let savedForm: { form?: string; selected?: number } | undefined
  let settingsNeedsReload = false
  let revalidateSettings = () => {}
  let showManualConditionsError: ((field: ManualConditionField, message: string) => void) | undefined
  const controller = new AbortController()
  const actor = getTelegramContext().telegramUserId
  const currentActor = () => !disposed && !revoked && actor === getTelegramContext().telegramUserId
  let finishing = false
  let serviceMessage = ''
  const seatKey = `hookah:confirmed-seat:${userId}:${venueId}:${workspace?.tableId}`
  const seatReceipt = () => {
    try { return parsePositiveInt(sessionStorage.getItem(seatKey)) } catch { return null }
  }
  const status = el('p', { className: 'status' }); status.setAttribute('role', 'status')
  const conflictNotice = el('section', { className: 'hall-conflict' })
  conflictNotice.setAttribute('aria-live', 'polite')
  const content = el('div')
  const form = el('section', { className: 'card hall-editor' })
  const header = el('section', { className: mode === 'settings' ? 'hall-settings-heading' : 'card' })
  if (focusedAction === 'new') {
    root.classList.add('hall-manual-screen')
    header.className = 'hall-manual-toolbar'
  }
  const title = mode === 'settings' ? 'Залы и столы' : mode === 'rules' ? 'Бронирование / Правила посадки'
    : workspace?.work === 'seat' ? 'Посадка гостей'
      : workspace?.work === 'table' ? 'Карточка стола'
        : workspace?.work === 'order' ? 'Рабочий заказ' : focusedAction ? 'Бронирования' : 'Зал'
  if (mode === 'settings') {
    content.classList.add('hall-settings')
    form.className = 'hall-editor hall-inline'
    const back = el('a', { text: '‹', className: 'hall-icon hall-back' })
    back.href = '#/settings'
    back.setAttribute('aria-label', 'Назад к настройкам заведения')
    const heading = el('div')
    append(heading, el('div', { text: 'Настройки заведения' }), el('h2', { text: title }))
    append(header, back, heading)
    append(root, header, status, conflictNotice, content)
  } else {
    if (workspace?.work === 'table' || workspace?.work === 'order') header.className = 'venue-table-toolbar'
    else if (focusedAction !== 'new') header.append(el('h2', { text: title }))
    header.append(status)
    const destination = workspace && hallWorkspaceBack(query, venueId, options.monitor?.eventOrigin())
    if (destination) {
      const back = el('a', { className: 'button-secondary', text: destination.label })
      back.href = destination.hash
      if (destination.reopenEvents) back.onclick = () => options.monitor?.reopenEvents()
      back.setAttribute('aria-label', destination.label)
      header.prepend(back)
    }
    if (!workspace && (bookingTarget != null || visitTarget != null || focusedAction) && access.permissions.includes('BOOKING_VIEW')) {
      const back = el('a', { className: 'button-secondary', text: focusedAction === 'new' && scopedHome ? 'К событиям' : returnBooking == null ? 'Вернуться к бронированиям' : 'Вернуться к брони' })
      back.href = returnToBookings
      header.append(back)
    }
    append(root, header, focusedAction ? form : content, focusedAction ? content : form)
  }
  const refresh = button('Обновить доступность', () => void load())
  if (workspace?.work === 'table') {
    refresh.textContent = 'Обновить стол'
    header.append(refresh)
  } else if (mode !== 'settings' && !workspace) header.append(refresh)
  if (mode !== 'settings') header.append(conflictNotice)

  if (mode === 'settings' && !manages) {
    status.textContent = 'Настройка доступна владельцу и управляющему.'
    return () => undefined
  }
  if (mode === 'settings') status.textContent = 'Загружаем залы и столы…'
  if (draft.form === 'plan' || draft.form === 'layout' || draft.form === 'scheme') {
    view = 'plan'
    hallId = draft.form === 'layout' ? Number(draft.values.hallId) : draft.selected
    layoutTableId = draft.form === 'layout' ? draft.selected : undefined
  }

  function revokeAccess() {
    disposeStaffOrder?.()
    disposeVisitBills?.()
    if (hasStaffRecord()) persist()
    revoked = true; ++loadVersion; state = null; draft = { values: {} }
    if (key && !hasStaffRecord()) sessionStorage.removeItem(key)
    if (mode === 'settings') header.after(status, conflictNotice)
    planDispose(); content.replaceChildren(); form.replaceChildren(); conflictNotice.replaceChildren()
  }
  function persist() { if (key && !revoked) { try { sessionStorage.setItem(key, JSON.stringify(draft)) } catch { /* Keep memory draft. */ } } }
  function button(text: string, click: () => void) { const b = el('button', { text, className: 'button-secondary' }) as HTMLButtonElement; b.type = 'button'; b.addEventListener('click', click); return b }
  function revealWorkForm(open: () => void) {
    open()
    placeTableEditor()
    const target = draft.attempt || busy ? status : form.querySelector('h3')
    if (target) focusWork(target)
  }
  function focusWork(target: HTMLElement) {
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }
  function placeTableEditor() {
    if (focusedAction || workspace) return
    const row = !form.childElementCount ? null
      : draft.form === 'seat-booking' ? content.querySelector(`[data-visit-booking-id="${draft.selected}"]`)
      : draft.form === 'seat-visit' ? content.querySelector(`[data-hall-visit-id="${draft.selected}"]`)
      : draft.form === 'operation' || draft.form === 'booking' || draft.form === 'seat'
        ? content.querySelector(`[data-hall-table-id="${draft.selected}"]`) : null
    if (row && row.nextElementSibling !== form) row.after(form)
    if (!row && content.contains(form)) content.after(form)
  }
  function cancelWorkForm(table?: HallTable) {
    if (busy || draft.attempt) return
    draft = { values: {} }; persist()
    form.replaceChildren(); conflictNotice.replaceChildren(); status.textContent = ''
    if (workspace) window.location.hash = hallWorkspaceBack(query, venueId)!.hash
    else if (focusedAction) window.location.hash = returnToBookings
    else if (table) {
      const trigger = content.querySelector<HTMLButtonElement>(`[data-hall-table-id="${table.id}"] button`)
      trigger?.focus({ preventScroll: true })
      trigger?.scrollIntoView({ block: 'nearest' })
    }
  }
  function input(label: string, name: string, value = '', type = 'text') {
    const wrap = el('label', { className: 'hall-field', text: label }); const control = document.createElement('input')
    control.type = type; control.className = 'venue-input'; control.name = name; control.setAttribute('aria-label', label)
    control.value = draft.values[name] ?? value; control.disabled = busy || Boolean(draft.attempt)
    control.addEventListener('input', () => { draft.values[name] = control.value; persist() })
    wrap.append(control); form.append(wrap); return control
  }
  function check(label: string, name: string, value: boolean) {
    const wrap = el('label', { className: 'hall-field' }); const control = document.createElement('input'); control.type = 'checkbox'; control.name = name; control.checked = (draft.values[name] ?? String(value)) === 'true'; control.disabled = busy || Boolean(draft.attempt)
    control.addEventListener('change', () => { draft.values[name] = String(control.checked); persist() }); append(wrap, control, el('span', { text: label })); form.append(wrap); return control
  }
  function select(label: string, name: string, items: Array<[string, string]>, value: string) {
    const wrap = el('label', { className: 'hall-field', text: label }); const control = document.createElement('select'); control.className = 'venue-input'; control.name = name; control.setAttribute('aria-label', label)
    for (const [id, text] of items) { const option = document.createElement('option'); option.value = id; option.textContent = text; control.append(option) }
    control.value = draft.values[name] ?? value; control.disabled = busy || Boolean(draft.attempt)
    control.addEventListener('change', () => { draft.values[name] = control.value; persist() }); wrap.append(control); form.append(wrap); return control
  }
  function begin(name: string, id?: number, revision?: string) {
    if (draft.attempt || busy) { status.textContent = 'Сначала проверьте результат предыдущего действия.'; return false }
    if (draft.form !== name || draft.selected !== id) { draft = { values: {}, form: name, selected: id }; persist() }
    // Viewing table actions creates no edit. A seat recorded in the other form is not a stale draft.
    const untouched = workspace?.work === 'table' && name === 'operation' && !Object.keys(draft.values).length
    if (!untouched && draft.revision !== undefined && revision !== draft.revision) {
      if (name === 'operation' && draft.revision.split(':')[0] !== revision?.split(':')[0]) draft.replaced = true
      draft.conflict ??= 'Данные на сервере изменились. Ваш ввод сохранён.'
    }
    draft.revision = revision; persist()
    revalidateSettings = () => {}
    showManualConditionsError = undefined
    form.replaceChildren(); return true
  }
  function saveButton(text: string, get: () => Omit<SeatingCommand, 'requestId'> | null) {
    const save = button(text, () => {
      const command = get()
      if (command) void send({ ...command, requestId: crypto.randomUUID() })
    })
    save.disabled = Boolean(draft.conflict)
    form.append(save)
  }
  function fieldLock(locked: boolean) { form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,select,textarea,button').forEach(x => { x.disabled = locked }) }
  function showManualNameError(message = 'Укажите имя или обозначение гостя.') {
    const name = form.querySelector<HTMLInputElement>('input[name="name"]')
    const error = form.querySelector<HTMLElement>('.hall-manual-name-error')
    if (!name || !error) return false
    error.textContent = message
    error.hidden = false
    name.setAttribute('aria-invalid', 'true')
    name.setAttribute('aria-describedby', error.id)
    name.focus({ preventScroll: true })
    name.scrollIntoView({ block: 'nearest' })
    return true
  }
  async function send(command: SeatingCommand) {
    const independent = workspace?.work === 'table' && ['PARTY_SIZE','END_QR','RELEASE'].includes(command.action)
    if (busy || !currentActor() || (draft.conflict && !independent) || settingsNeedsReload) return
    if (draft.attempt && draft.attempt.requestId !== command.requestId) return
    ++loadVersion
    busy = true; refresh.disabled = true; draft.attempt ??= command; persist(); fieldLock(true); status.textContent = 'Сохраняем…'
    const result = command.action === 'CONFIRM_BOOKING_TABLE' && command.id != null
      ? await venueConfirmBooking(backendUrl, { venueId, bookingId: command.id, tableId: command.tableId ?? undefined,
        seatingRevision: command.revision }, seatingDeps, controller.signal)
      : await hallCommand(backendUrl, venueId, draft.attempt)
    if (!currentActor()) return
    busy = false; refresh.disabled = false
    if (!result.ok) {
      status.textContent = result.error.message ?? 'Не удалось сохранить.'
      if (result.error.status === 401 || result.error.status === 403) { revokeAccess(); return }
      if (result.error.status === 0 || result.error.status >= 500) {
        status.append(button('Проверить результат повтором', () => { if (draft.attempt) void send(draft.attempt) }))
      } else {
        delete draft.attempt
        if (focusedAction === 'confirm' && result.error.status === 404) {
          persist()
          await load()
          if (!disposed && !revoked && state?.bookings.some(booking => booking.id === command.id && booking.status === 'CONFIRMED')) {
            draft = { values: {} }; persist()
            window.location.hash = returnToBookings
          }
          return
        }
        const field = manualConditionField(command, result.error)
        if (field && showManualConditionsError && result.error.message) {
          status.textContent = ''
          fieldLock(false); revalidateSettings()
          showManualConditionsError(field, result.error.message)
          return
        }
        if (independent) {
          persist()
          serviceMessage = result.error.message || 'Стол изменился. Проверьте актуальное состояние.'
          await load()
          return
        }
        if (result.error.status === 409) {
          draft.conflict = result.error.message ?? 'Данные на сервере изменились.'
          persist(); await load()
          if (focusedAction && !disposed) focusWork(status)
          return
        }
        fieldLock(false); revalidateSettings()
      }
      persist()
      if (command.action === 'MANUAL_BOOKING' && result.error.code === 'INVALID_INPUT'
        && result.error.message === 'Укажите имя или обозначение гостя.' && showManualNameError()) {
        status.textContent = ''
        return
      }
      if (focusedAction) focusWork(status)
      return
    }
    options.onProcessed?.()
    if (command.action === 'PARTY_SIZE') {
      delete draft.attempt
      persist()
      serviceMessage = 'Количество гостей обновлено.'
      await load()
      return
    }
    savedForm = { form: draft.form, selected: draft.selected }
    const top = form.parentElement?.getBoundingClientRect().top
    if (mode === 'settings') header.after(status, conflictNotice)
    draft = { values: {} }; persist(); form.replaceChildren(); status.textContent = 'Сохранено.'
    if (workspace && command.tableId != null && (command.action === 'SEAT' || command.action === 'MOVE')) {
      const savedId = command.action === 'SEAT' && 'id' in result.data ? result.data.id : null
      if (savedId) {
        try { sessionStorage.setItem(`hookah:confirmed-seat:${userId}:${venueId}:${command.tableId}`, String(savedId)) } catch { /* URL carries the same check. */ }
      }
      window.location.hash = hallWorkspaceHref(query, venueId, 'table', command.tableId) + (savedId ? `&confirmedSeat=${savedId}` : '')
      return
    }
    if (command.action === 'RELEASE' && workspace?.work === 'table' && workspace.tableId && workspace.visitId) {
      window.location.replace(hallWorkspaceHref(query, venueId, 'table', workspace.tableId))
      return
    }
    if (focusedAction === 'seat' && command.bookingId != null) {
      window.location.hash = bookingVisitHref(venueId, command.bookingId, queue.get('queue'), queue.has('homeVenue'), canViewHistory)
      return
    }
    if (focusedAction === 'assign' || focusedAction === 'confirm') {
      window.location.hash = returnToBookings
      return
    }
    settingsNeedsReload = mode === 'settings'
    await load()
    if (!settingsNeedsReload && mode === 'settings' && top !== undefined && form.isConnected && form.parentElement) {
      window.scrollBy(0, form.parentElement.getBoundingClientRect().top - top)
    }
  }
  function showNewPositions() {
    if (!state) return
    for (const table of state.tables) {
      const badge = indicators.get(table.id)
      if (!badge) continue
      const text = orders ? newPositions(orders.attention, table.id, currentTableOrder(state, table), !orders.attentionComplete) : ''
      if (badge.textContent !== text) badge.textContent = text
      badge.hidden = !text
    }
  }
  function workspaceSnapshot(hall: HallState): string {
    if (!workspace) return JSON.stringify(hall)
    const tableId = workspace.tableId
    return JSON.stringify([
      hall.rules, hall.tables.find(item => item.id === tableId),
      hall.visits?.filter(item => item.id === workspace.visitId || (tableId !== null && item.seating?.tableId === tableId)),
      hall.unseatedWork?.filter(item => item.tableId === tableId),
      hall.bookings.filter(item => item.tableId === tableId)
    ])
  }
  // Opening a table also creates the collapsed «Ещё по этому столу» form.
  // Only an actual edit (or an operation awaiting confirmation) owns the view.
  const editing = () => Boolean(draft.form && (workspace?.work !== 'table' || draft.form !== 'operation' ||
    draft.attempt || draft.conflict || Object.keys(draft.values).length ||
    content.querySelector('.venue-work-table-actions[open]')))
  async function readHall(background = false, recovery = false) {
    if (busy || finishing || postingBill || !currentActor()) return false
    if (background && (editing() || tableEnded || content.querySelector('.venue-guest-confirmation[open]'))) return false
    const version = ++loadVersion
    const result = await hallRead(backendUrl, venueId, controller.signal)
    if (!currentActor() || version !== loadVersion || postingBill) return false
    if (!result.ok) {
      status.textContent = result.error.message ?? 'Не удалось обновить. Черновик сохранён.'
      if (result.error.status === 401 || result.error.status === 403) { revokeAccess() }
      else if (draft.conflict) { fieldLock(true); showConflict(false) }
      if (mode === 'settings' && !revoked) {
        status.append(' ', button('Повторить', () => void load()))
      }
      return false
    }
    if (result.data.venueId !== venueId) { revokeAccess(); return false }
    if (recovery && state && workspaceSnapshot(result.data) === workspaceSnapshot(state)) {
      state = result.data
      return true
    }
    if (background && workspace?.work === 'table' && state) {
      if (editing() || tableEnded || content.querySelector('.venue-guest-confirmation[open]')) return false
      const table = (hall: HallState) => hall.tables.find(t => t.id === workspace.tableId)
      const previous = table(state)?.seating
      const next = table(result.data)?.seating
      if (previous && (previous.visitId !== next?.visitId || previous.tableSessionId !== next.tableSessionId)) {
        // Never attach an open checkout to the next party at the same physical table.
        tableEnded = true
        disposeVisitBills?.()
        billDrafts.clear()
        state = result.data
        content.replaceChildren(el('p', { text: 'Обслуживание за этим столом изменилось. Вернитесь в зал и выберите актуальную посадку.' }))
        return true
      }
      if (workspaceSnapshot(state) === workspaceSnapshot(result.data) && billReads.size) {
        state = result.data
        billReads.forEach(read => read())
        return true
      }
    }
    if (background) {
      // The monitor updates badges in place. A stale event must not replace an unchanged
      // hall and detach the focused visit (including between render and the focus frame).
      if (editing() || (!workspace && (!orders || JSON.stringify(result.data) === JSON.stringify(state)))) return
      if (content.querySelector('.order-send-highlight:focus')) bookingFocused = false
    }
    state = result.data
    if (workspace?.work === 'table') status.textContent = serviceMessage
    assignmentAvailability = null
    assignmentError = ''
    if (manages && bookingTarget != null && (focusedAction === 'assign' || focusedAction === 'confirm')
      && state.bookings.some(b => b.id === bookingTarget && b.status !== 'SEATED')) {
      const checked = await bookingTableAvailability(backendUrl, venueId, bookingTarget, controller.signal)
      if (disposed || revoked || version !== loadVersion) return
      if (checked.ok) assignmentAvailability = checked.data
      else {
        assignmentError = checked.error.message ?? 'Не удалось проверить столы. Обновите доступность.'
        if (checked.error.status === 401 || checked.error.status === 403) {
          status.textContent = assignmentError; revokeAccess(); return
        }
      }
    }
    settingsNeedsReload = false
    if (mode === 'settings' && !draft.conflict && !draft.attempt) status.textContent = savedForm ? 'Сохранено.' : ''
    if (draft.form === 'plan') {
      const revision = state.halls.find(h => h.id === draft.selected)?.revision
      if (draft.revision !== undefined && String(revision) !== draft.revision) {
        draft.conflict ??= 'План зала на сервере изменился. Проверьте его перед заменой.'
        draft.revision = String(revision); persist()
      }
    }
    if (draft.form && !draft.attempt && draft.form !== 'plan') form.replaceChildren()
    render(); showConflict(true)
    if (draft.attempt) { status.textContent = 'Результат предыдущего действия неизвестен. Повтор использует тот же ключ.'; status.append(button('Проверить результат повтором', () => { if (draft.attempt) void send(draft.attempt) })) }
    return true
  }
  function showConflict(loaded: boolean) {
    conflictNotice.replaceChildren()
    if (!draft.conflict) return
    const isolated = workspace?.work === 'table' && draft.form === 'operation'
    if (isolated) {
      form.prepend(conflictNotice)
      fieldLock(true)
      conflictNotice.append(el('p', { text: 'Продление или пересадка изменились. Сверьте сохранённый ввод с текущей посадкой.' }))
      conflictNotice.append(button('Отменить черновик', () => {
        draft = { values: {} }; persist(); conflictNotice.replaceChildren(); render()
      }))
      const seat = state?.tables.find(t => t.id === draft.selected)?.seating
      if (loaded && seat && !draft.replaced) conflictNotice.append(button('Проверил изменения, продолжить', () => {
        delete draft.conflict; persist(); conflictNotice.replaceChildren(); fieldLock(false)
      }))
      return
    }
    status.textContent = draft.conflict
    fieldLock(true)
    conflictNotice.append(el('p', { text: 'Данные на сервере могли измениться. Ваш ввод сохранён; повторная отправка требует проверки.' }))
    if (!loaded || !state) {
      conflictNotice.append(el('p', { text: 'Не удалось получить актуальную версию. Обновите доступность перед повтором.' }))
      if (mode === 'settings') conflictNotice.append(settingsButton('Повторить', () => void load()))
      return
    }
    const booking = state.bookings.find(b => b.id === draft.selected)
    const table = state.tables.find(t => t.id === draft.selected)
    if (draft.form === 'assign' || draft.form === 'assign-table' || draft.form === 'seat-booking') {
      if (!booking) { conflictNotice.append(el('p', { text: 'Бронь завершена или больше недоступна. Черновик сохранён, отправка запрещена.' })); return }
      const number = state.tables.find(t => t.id === booking.tableId)?.number
      conflictNotice.append(el('p', { text: `Сейчас на сервере: ${venueDate(booking.scheduledAt, state.timezone)} — ${venueDate(booking.agreedEndAt, state.timezone)}, стол ${number ?? 'не назначен'}, гостей: ${booking.partySize ?? 'неизвестно'}.` }))
    } else if ((draft.form === 'table' || draft.form === 'layout') && table) {
      conflictNotice.append(el('p', { text: `Сейчас на сервере: стол №${table.number}, мест: ${table.capacity ?? 'неизвестно'}.` }))
    }
    conflictNotice.append(button('Проверил изменения, продолжить', () => {
      delete draft.conflict; persist(); conflictNotice.replaceChildren(); fieldLock(false); revalidateSettings()
      status.textContent = 'Проверьте сохранённый ввод и отправьте новую попытку. Автоматического сохранения не было.'
    }))
  }
  function render() {
    if (!state) return
    if (content.contains(form)) content.after(form)
    planDispose(); content.replaceChildren()
    indicators.clear()
    if (mode === 'settings') { renderSettings(state); return }
    if (workspace) { renderWorkspace(); return }
    if (focusedAction) { renderFocusedBooking(); return }
    content.append(el('p', { text: `Время заведения: ${state.timezone}. Будущая бронь не означает занятость сейчас.` }))
    if (mode === 'rules') {
      const unassignedConfirmed = state.bookings.filter(booking => booking.status === 'CONFIRMED' && booking.tableId == null).length
      if (unassignedConfirmed) {
        content.append(el('p', { text: `Подтверждённых броней без стола: ${unassignedConfirmed}. Назначьте им столы перед включением гостевого выбора на схеме.` }))
        const hall = el('a', { text: 'Открыть зал и назначить столы' }); hall.href = '#/hall'; content.append(hall)
      }
      if (manages && !form.childElementCount) rulesForm()
      return
    }
    if (state.visits?.length || visitTarget != null || exactVisit != null) {
      const visits = el('section', { className: 'hall-visits' })
      visits.append(el('h3', { text: 'Текущие посещения' }))
      for (const visit of state.visits ?? []) {
        const row = visitCard(visit)
        visits.append(row)
        if ((visitTarget != null && visit.bookingId === visitTarget || visit.id === exactVisit) && !bookingFocused) {
          row.tabIndex = -1
          row.classList.add('order-send-highlight')
          requestAnimationFrame(() => {
            if (!row.isConnected) return
            bookingFocused = true
            if (exactVisit != null) {
              row.focus({ preventScroll: true })
              window.scrollTo(0, parsePositiveInt(query.get('scroll')) ?? 0)
            } else focusWork(row)
          })
        }
      }
      if (exactVisit != null && !state.visits?.some(visit => visit.id === exactVisit)) {
        visits.append(el('p', { text: 'Это посещение больше не активно. Проверьте список текущих посещений.' }))
      } else if (visitTarget != null && !(state.visits ?? []).some(visit => visit.bookingId === visitTarget)) {
        visits.append(el('p', { text: 'Текущее посещение по этой брони не найдено.' }))
      }
      content.append(visits)
    }
    if (access.permissions.includes('SEATING_OPERATE')) {
      const seat = el('a', { className: 'button', text: 'Посадить гостей' })
      const contextual = new URLSearchParams(query)
      contextual.set('view', view)
      seat.href = hallWorkspaceHref(contextual, venueId, 'seat')
      seat.addEventListener('click', () => {
        contextual.set('scroll', String(Math.round(window.scrollY)))
        seat.href = hallWorkspaceHref(contextual, venueId, 'seat')
      })
      content.append(seat)
      const exceptions = el('details')
      exceptions.append(el('summary', { text: 'Обслуживание без стола' }))
      exceptions.append(button('Гости без брони', () => revealWorkForm(() => {
        if (!begin('arrive-walk-in')) return
        form.append(el('h3', { text: 'Гости без брони' }))
        const size = input('Количество гостей', 'partySize', '', 'number')
        size.min = '1'; size.max = '1000'
        saveButton('Отметить приход', () => {
          const partySize = parsePositiveInt(size.value)
          if (!partySize || partySize > 1000) { size.reportValidity(); return null }
          return { action: 'ARRIVE_WALK_IN', partySize }
        })
      })))
      content.append(exceptions)
    }
    if (access.permissions.includes('BOOKING_MANUAL_CREATE')) content.append(button('Добавить бронь', () => revealWorkForm(() => bookingForm())))
    if (state.unresolvedBookings) content.append(el('p', { text: `Брони без стола: ${state.unresolvedBookings}. Для назначения откройте нужную бронь ниже.` }))
    const switches = el('div', { className: 'button-row' }); append(switches, button('Список', () => { view = 'list'; render() }))
    if (state.rules.usePlan) switches.append(button('Схема', () => { view = 'plan'; render() }))
    content.append(switches)
    if (view === 'plan' && state.rules.usePlan) {
      const disposers: Array<() => void> = []
      for (const hall of state.halls.filter(h => h.active && h.planId)) {
        const panel = el('section', { className: 'card' }); panel.append(el('h3', { text: hall.name })); content.append(panel)
        disposers.push(renderHallPlan(panel, { base: backendUrl, venue: venueId, hall, tables: state.tables,
          statusLabel: table => currentQrOrder(state, table) ? 'Заказ по QR' : tableStateLabel(table.state),
          onSelect: table => {
          const context = new URLSearchParams(query)
          context.set('view', view)
          context.set('scroll', String(Math.round(window.scrollY)))
          window.location.hash = tableHref(table, context)
        } }))
      }
      planDispose = () => disposers.forEach(d => d())
    }
    // Always retain a reachable list for unplaced, inactive and nonvisual obligations.
    for (const table of state.tables) {
      const hall = state.halls.find(h => h.id === table.hallId)?.name ?? 'Без зала'
      const freshQr = currentQrOrder(state, table)
      const row = el('section', { className: 'card hall-table' }); append(row, el('h3', { text: `Стол №${table.number} · ${hall}` }), el('p', { text: `Мест: ${table.capacity ?? 'неизвестно'} · ${freshQr ? qrOrderLabel : tableStateLabel(table.state)}` }))
      row.dataset.hallTableId = String(table.id)
      if (table.reason && !freshQr) row.append(el('p', { text: table.reason }))
      if (table.seating) row.append(el('p', { text: `Посадка: ${venueDate(table.seating.startedAt, state.timezone)}. До: ${venueDate(table.seating.agreedEndAt, state.timezone)}` }))
      if (table.nextBooking) row.append(el('p', { text: `Ближайшая бронь: ${venueDate(table.nextBooking.scheduledAt, state.timezone)} — ${venueDate(table.nextBooking.agreedEndAt, state.timezone)}` }))
      const badge = el('strong')
      badge.setAttribute('role', 'status')
      indicators.set(table.id, badge)
      row.append(badge)
      const open = el('a', { className: 'button-secondary', text: 'Открыть стол' })
      const contextual = new URLSearchParams(query)
      contextual.set('view', view)
      open.href = tableHref(table, contextual)
      open.addEventListener('click', () => {
        contextual.set('scroll', String(Math.round(window.scrollY)))
        open.href = tableHref(table, contextual)
      })
      append(row, open, button('Действия со столом', () => revealWorkForm(() => tableCard(table))))
      content.append(row)
      if (table.id === tableTarget) {
        row.classList.add('order-send-highlight')
        if (!tableShown) {
          tableShown = true
          row.scrollIntoView({ block: 'nearest' })
        }
      }
    }
    showNewPositions()
    if (tableTarget != null && !state.tables.some(table => table.id === tableTarget)) {
      content.prepend(el('p', { className: 'card', text: 'Этот стол больше недоступен в зале.' }))
    }
    const activeBookings = state.bookings.filter(b => b.status !== 'SEATED')
    if (bookingTarget != null && !activeBookings.some(booking => booking.id === bookingTarget)) {
      content.prepend(el('p', { className: 'card', text: 'Эта бронь больше не ожидает посадки в зале.' }))
    }
    if (!restoredHallScroll && exactVisit == null && query.has('scroll')) {
      restoredHallScroll = true
      requestAnimationFrame(() => { if (!disposed) window.scrollTo(0, parsePositiveInt(query.get('scroll')) ?? 0) })
    }
    for (const booking of activeBookings) {
      const row = el('section', { className: 'card' })
      append(row,
        el('h3', { text: hallBookingLabel(booking, state.timezone) }),
        el('p', { text: `${booking.guestName ?? 'Гость'} · гостей: ${booking.partySize ?? '—'} · ${venueBookingStatusLabel(booking.status)}` }),
        el('p', { text: booking.source === 'STAFF' ? 'Создана сотрудником' : 'Гостевая заявка' })
      )
      if (booking.agreedEndAt) row.append(el('p', { text: `Согласовано до: ${venueDate(booking.agreedEndAt, state.timezone)}` }))
      row.dataset.hallBookingId = String(booking.id)
      if (booking.phone) row.append(el('p', { text: booking.phone }))
      if (booking.comment) row.append(el('p', { text: booking.comment }))
      if (booking.status === 'CONFIRMED' && access.permissions.includes('SEATING_OPERATE')) {
        if (booking.tableId != null) {
          row.append(button('Посадить по брони', () => revealWorkForm(() => bookingForm(undefined, booking, true))))
        } else {
          const arrival = el('a', { className: 'button-secondary venue-booking-link', text: 'Открыть бронь для отметки прихода' })
          arrival.href = `#/bookings?bookingId=${booking.id}&bookingVenue=${venueId}`
          row.append(arrival)
        }
      }
      if (manages) {
        const assign = el('a', { className: 'button-secondary venue-booking-link', text: 'Назначить или изменить стол' })
        assign.href = `#/hall?bookingId=${booking.id}&bookingVenue=${venueId}&bookingAction=assign`
        row.append(assign)
      }
      if (booking.id === bookingTarget) {
        row.classList.add('order-send-highlight')
        content.prepend(row)
        if (!bookingFocused) {
          bookingFocused = true
          row.tabIndex = -1
          row.focus({ preventScroll: true })
          row.scrollIntoView({ block: 'start' })
        }
      } else content.append(row)
    }
    if (draft.form && !form.childElementCount && !draft.attempt) restoreForm()
    placeTableEditor()
  }

  function renderFocusedBooking() {
    if (!state || draft.attempt) return
    if (savedForm && focusedAction !== 'assign') return
    if (focusedAction === 'new') {
      const scopedVenue = parsePositiveInt(query.get('bookingVenue'))
      if ((query.has('bookingVenue') && scopedVenue !== venueId) || !access.permissions.includes('BOOKING_MANUAL_CREATE')) {
        status.textContent = 'Создание брони недоступно. Вернитесь к списку бронирований выбранного заведения.'
        return
      }
      bookingForm()
    } else {
      const booking = state.bookings.find(b => b.id === bookingTarget && b.status !== 'SEATED')
      const permitted = focusedAction === 'seat'
        ? access.permissions.includes('SEATING_OPERATE') && booking?.status === 'CONFIRMED' && booking.tableId != null
        : manages
      if (!booking || !permitted) {
        status.textContent = 'Это действие недоступно для выбранной брони. Вернитесь к списку бронирований.'
        return
      }
      if (focusedAction === 'confirm' && booking.status === 'CONFIRMED') {
        status.textContent = 'Бронь уже подтверждена. Вернитесь к брони.'
        return
      }
      if (focusedAction === 'assign' || focusedAction === 'confirm') assignmentForm(booking)
      else bookingForm(undefined, booking, focusedAction === 'seat')
    }
    if (!editorFocused) {
      editorFocused = true
      revealWorkForm(() => {})
    }
  }
  function resetSettingsDraft(confirmDiscard = true) {
    if (busy || settingsNeedsReload || draft.attempt || draft.values.uploadRequestId) {
      if (!status.textContent) status.textContent = 'Сначала проверьте результат предыдущего действия.'
      return false
    }
    if (confirmDiscard && draft.form && Object.keys(draft.values).length && !window.confirm('Отменить несохранённые изменения?')) return false
    if (filePreviewUrl) { URL.revokeObjectURL(filePreviewUrl); filePreviewUrl = null }
    draft = { values: {} }; savedForm = undefined
    form.replaceChildren(); status.replaceChildren(); conflictNotice.replaceChildren(); persist()
    return true
  }

  function showSettings(viewName: typeof view, nextHallId?: number) {
    if (!resetSettingsDraft()) return
    view = viewName
    if (nextHallId !== undefined && nextHallId !== hallId) {
      hallId = nextHallId
      layoutTableId = undefined
    }
    render()
  }

  function openSettingsForm(name: string, id?: number) {
    if (!resetSettingsDraft()) return
    draft = { form: name, selected: id, values: {} }
    persist(); render()
    form.querySelector<HTMLElement>('input:not([type=file]), select, button')?.focus({ preventScroll: true })
    if (form.getBoundingClientRect().top > window.innerHeight - 90) form.scrollIntoView({ block: 'start' })
  }

  function settingsActions(label: string, command: () => Omit<SeatingCommand, 'requestId'> | null, cancelLabel = 'Отмена') {
    saveButton(label, command)
    const save = form.lastElementChild as HTMLButtonElement
    save.className = 'button-primary hall-compact'
    const cancel = button(cancelLabel, () => {
      const hallKey = form.parentElement?.dataset.hallId
      const tableKey = form.parentElement?.dataset.tableId
      const addingHall = draft.form === 'hall' && draft.selected === undefined
      if (!resetSettingsDraft(false)) return
      render()
      const selector = hallKey ? `[data-hall-id="${hallKey}"]` : tableKey ? `[data-table-id="${tableKey}"]` : null
      const target = selector ? content.querySelector<HTMLElement>(`${selector} button[aria-expanded]`)
        : addingHall ? content.querySelector<HTMLElement>('.hall-line button[aria-expanded]') : content.querySelector<HTMLElement>('.hall-placement select')
      target?.focus({ preventScroll: true })
    })
    cancel.classList.add('hall-compact')
    const actions = el('div', { className: 'hall-actions' })
    append(actions, save, cancel); form.append(actions)
    return save
  }

  function showInline(container: HTMLElement, name: string, id: number | undefined, open: () => void) {
    if (draft.form === name && draft.selected === id || savedForm?.form === name && savedForm.selected === id) {
      container.append(form)
      if (!draft.attempt && draft.form === name) open()
      append(form, status, conflictNotice)
    }
  }

  function settingsButton(text: string, action: () => void) {
    const control = button(text, action)
    control.classList.add('hall-compact')
    return control
  }

  function editButton(label: string, open: boolean, action: () => void) {
    const edit = settingsButton('', action)
    edit.classList.add('hall-icon')
    edit.setAttribute('aria-expanded', String(open))
    edit.setAttribute('aria-label', label)
    if (open) edit.textContent = '⌃'
    else edit.append(settingsIcon('edit'))
    return edit
  }

  function renderSettings(data: HallState) {
    header.after(status, conflictNotice)
    revalidateSettings = () => {}
    form.replaceChildren()
    const tabs = el('div', { className: 'hall-tabs' })
    for (const [value, label] of [['list', 'Список'], ['plan', 'Схема']] as const) {
      const tab = settingsButton(label, () => { if (view !== value) showSettings(value) })
      tab.setAttribute('aria-pressed', String(view === value))
      tabs.append(tab)
    }
    content.append(tabs)
    if (view === 'plan') { renderScheme(data); return }

    const hallsTitle = el('div', { className: 'hall-line' })
    const adding = draft.form === 'hall' && draft.selected === undefined
    const add = settingsButton(adding ? 'Закрыть' : '+ Добавить зал', () => {
      if (!adding) openSettingsForm('hall')
      else if (resetSettingsDraft()) render()
    })
    add.setAttribute('aria-expanded', String(adding))
    append(hallsTitle, el('h3', { text: 'Залы' }), add); content.append(hallsTitle)
    const addCard = el('section', { className: 'card hall-settings-card' })
    if (adding) addCard.append(el('h4', { text: 'Новый зал' }))
    showInline(addCard, 'hall', undefined, () => hallForm())
    if (addCard.childElementCount) content.append(addCard)

    for (const hall of data.halls) {
      const editing = draft.form === 'hall' && draft.selected === hall.id
      const card = el('section', { className: 'card hall-settings-card' })
      card.dataset.hallId = String(hall.id)
      const heading = el('div', { className: 'hall-line' })
      const count = data.tables.filter(t => t.hallId === hall.id).length
      const labels = el('div')
      append(labels, el('h4', { text: hall.name }), el('p', { text: `${tableCount(count)} · ${hall.active ? 'Активен' : 'Отключён'}` }))
      append(heading, labels, editButton(`Редактировать зал: ${hall.name}`, editing, () => {
        if (editing) { if (resetSettingsDraft()) render() }
        else openSettingsForm('hall', hall.id)
      }))
      card.append(heading)
      showInline(card, 'hall', hall.id, () => hallForm(hall.id))
      const scheme = el('div', { className: 'hall-line hall-divider' })
      const label = el('span', { className: 'hall-plan-label' })
      append(label, settingsIcon('plan'), el('span', { text: hall.planId ? 'Схема загружена' : 'Схема не загружена' }))
      append(scheme, label, settingsButton('Настроить', () => showSettings('plan', hall.id)))
      append(card, scheme); content.append(card)
    }

    const tablesTitle = el('div', { className: 'hall-line' })
    append(tablesTitle, el('h3', { text: 'Столы' }), el('span', { text: tableCount(data.tables.length) }))
    content.append(tablesTitle)
    for (const table of data.tables) {
      const editing = draft.form === 'table' && draft.selected === table.id
      const card = el('section', { className: 'card hall-settings-card hall-table' })
      card.dataset.tableId = String(table.id)
      card.classList.toggle('hall-card-open', editing)
      const line = el('div', { className: 'hall-line' })
      const labels = el('div')
      const hall = data.halls.find(h => h.id === table.hallId)?.name ?? 'Без зала'
      const detail = [table.capacity == null ? null : places(table.capacity), hall, !table.active ? 'Отключён' : table.capacity == null ? 'Активен' : null].filter(Boolean).join(' · ')
      append(labels, el('h4', { text: `Стол №${table.number}` }), el('p', { text: detail }))
      append(line, labels, editButton('Редактировать стол', editing, () => {
        if (editing) { if (resetSettingsDraft()) render() }
        else openSettingsForm('table', table.id)
      }))
      card.append(line)
      showInline(card, 'table', table.id, () => tableForm(table))
      content.append(card)
    }
  }

  function hallForm(id?: number) {
    const hall = state?.halls.find(h => h.id === id)
    if (!begin('hall', id, hall ? String(hall.revision) : undefined)) return
    const name = input('Название зала', 'name', hall?.name)
    name.placeholder = 'Например, VIP-зал'
    const active = hall ? check('Зал активен', 'active', hall.active) : null
    const save = settingsActions('Сохранить зал', () => ({ action: 'HALL', id, revision: hall?.revision, name: name.value.trim(), active: active?.checked ?? true }))
    const validate = () => { save.disabled = !name.value.trim() || Boolean(draft.conflict) }
    revalidateSettings = validate
    name.addEventListener('input', validate); validate()
  }

  function tableForm(table: HallTable) {
    if (!state || !begin('table', table.id, String(table.revision))) return
    const number = input('Номер стола', 'number', String(table.number), 'number')
    number.min = '1'
    const capacity = input('Вместимость', 'capacity', table.capacity == null ? '' : String(table.capacity), 'number')
    capacity.min = '1'; capacity.max = '1000'
    const pair = el('div', { className: 'hall-pair' })
    append(pair, number.parentElement, capacity.parentElement); form.append(pair)
    const choices: Array<[string, string]> = [['', 'Без зала'], ...state.halls.filter(h => h.active).map(h => [String(h.id), h.name] as [string, string])]
    const previousHall = draft.values.hall ?? String(table.hallId ?? '')
    const unavailable = previousHall && !choices.some(([id]) => id === previousHall)
    if (unavailable) choices.push([previousHall, 'Зал недоступен — выберите другой'])
    const hall = select('Зал', 'hall', choices, String(table.hallId ?? ''))
    if (unavailable) hall.selectedOptions[0].disabled = true
    const active = check('Стол активен', 'active', table.active)
    const save = settingsActions('Сохранить стол', () => {
      if (!hall.selectedOptions[0] || hall.selectedOptions[0].disabled) return null
      const selectedHall = hall.value ? Number(hall.value) : null
      const sameHall = selectedHall === table.hallId
      if (!sameHall && table.layout && !window.confirm('Стол будет снят со старой схемы. QR, брони и посадки сохранятся. Продолжить?')) return null
      return {
        action: 'TABLE', id: table.id, revision: table.revision, number: Number(number.value), capacity: capacity.value ? Number(capacity.value) : null,
        hallId: selectedHall, active: active.checked, layout: sameHall ? table.layout : null
      }
    })
    const validate = () => {
      save.disabled = Boolean(draft.conflict) || !hall.selectedOptions[0] || hall.selectedOptions[0].disabled
    }
    revalidateSettings = validate
    hall.addEventListener('change', validate); validate()
  }
  function renderScheme(data: HallState) {
    const hall = data.halls.find(h => h.id === hallId) ?? data.halls.find(h => h.active) ?? data.halls[0]
    const goList = () => showSettings('list')
    if (!hall) {
      const empty = el('section', { className: 'card hall-settings-card' })
      append(empty, el('h3', { text: 'Залы ещё не добавлены' }), settingsButton('Перейти к списку', goList))
      content.append(empty); return
    }
    hallId = hall.id
    if (data.halls.length > 1) {
      const wrap = el('label', { className: 'hall-field', text: 'Зал' })
      const control = el('select', { className: 'venue-input' })
      for (const h of data.halls) {
        const option = el('option', { text: h.name }); option.value = String(h.id); control.append(option)
      }
      control.value = String(hall.id)
      control.addEventListener('change', () => {
        const next = Number(control.value)
        control.value = String(hall.id)
        showSettings('plan', next)
      })
      wrap.append(control); content.append(wrap)
    }

    const enabled = data.rules.usePlan && hall.active
    const shell = el('section', { className: hall.planId ? 'hall-scheme' : 'card hall-settings-card' })
    const title = el('div', { className: 'hall-line' })
    const labels = el('div')
    labels.append(el('h3', { text: hall.name }))
    if (hall.planId) {
      const indicator = el('p', { text: enabled ? 'Схема включена' : hall.active ? 'Схема выключена' : 'Зал отключён' })
      if (enabled) indicator.classList.add('hall-enabled')
      labels.append(indicator)
    }
    title.append(labels)
    if (hall.planId) title.append(settingsButton('Заменить', () => {
      if (draft.form === 'plan' && draft.selected === hall.id) {
        form.querySelector<HTMLInputElement>('input[type=file]')?.click()
      } else openSettingsForm('plan', hall.id)
    }))
    shell.append(title); content.append(shell)

    const uploadSlot = el('div', { className: 'hall-upload-slot' })
    if (!hall.planId) {
      const empty = el('div', { className: 'hall-scheme-empty' })
      append(empty, settingsIcon('upload'), el('h4', { text: 'Схема не загружена' }),
        el('p', { text: 'Добавьте изображение зала, чтобы разместить на нём свои столы.' }))
      uploadSlot.append(empty)
      shell.append(uploadSlot)
    }
    if (draft.form === 'plan' && draft.selected === hall.id) {
      const parent = uploadSlot.firstElementChild ?? uploadSlot
      showInline(parent as HTMLElement, 'plan', hall.id, () => planForm(hall.id))
      if (!uploadSlot.isConnected) shell.append(uploadSlot)
      if (hall.planId) return
    } else if (savedForm?.form === 'plan' && savedForm.selected === hall.id) {
      append(uploadSlot, status, conflictNotice); shell.append(uploadSlot)
    } else if (!hall.planId) {
      // The file chooser must open in the original click on iOS.
      uploadSlot.firstElementChild?.append(planPicker(hall))
    }

    if (!hall.planId || !enabled) {
      const unavailable = el('div', { className: 'hall-divider hall-scheme-unavailable' })
      unavailable.append(el('h4', { text: 'Использовать схему зала' }))
      if (!hall.planId || !hall.active) {
        unavailable.append(el('p', { text: !hall.planId ? 'Сначала загрузите изображение. Пока можно работать со столами в обычном списке.' : 'Включите зал в списке, чтобы редактировать его схему.' }))
      } else {
        const enable = settingsButton('Включить схему', () => {
          if (!resetSettingsDraft()) return
          draft = { form: 'scheme', selected: hall.id, values: {} }
          unavailable.append(status, conflictNotice)
          void send({ requestId: crypto.randomUUID(), action: 'RULES', revision: data.rules.revision, rules: { ...data.rules, usePlan: true, guestTableChoice: false } })
        })
        enable.classList.replace('button-secondary', 'button-primary')
        unavailable.append(enable)
        if (draft.form === 'scheme' && draft.conflict) {
          enable.disabled = true
          append(unavailable, status, conflictNotice)
          // The enable button reads the latest rules only after acknowledgement.
          form.replaceChildren(enable)
          unavailable.prepend(form)
        }
      }
      unavailable.append(settingsButton('Перейти к списку', goList))
      shell.append(unavailable)
      return
    }

    const board = el('div', { className: 'card hall-plan-board' })
    const controls = el('section', { className: 'card hall-settings-card hall-placement' })
    append(shell, board, controls)
    const tables = data.tables.filter(t => t.hallId === hall.id)
    let selected = tables.find(t => t.id === layoutTableId) ?? tables.find(t => t.layout) ?? tables[0]
    if (draft.form === 'layout' && (!selected || selected.id !== draft.selected || draft.values.planId !== hall.planId)) {
      if (!draft.attempt) {
        draft = { values: {} }
        persist()
        status.textContent = 'Схема или зал стола изменились. Разместите стол заново.'
      }
    }
    let imageReady = false
    let syncControls = () => {}
    const editor = renderHallPlan(board, {
      base: backendUrl, venue: venueId, hall, tables,
      onSelect: selectTable,
      editor: {
        selectedId: () => selected?.id,
        layout: displayedLayout,
        move: (table, x, y) => {
          if (table !== selected) return
          update({ x, y })
        },
        place: (x, y) => update({ x, y }),
        onReady: ready => {
          imageReady = ready
          drawControls()
          if (draft.conflict) showConflict(true)
        }
      }
    })
    planDispose = editor

    function displayedLayout(table: HallTable): Layout | null {
      if (draft.form === 'layout' && draft.selected === table.id && draft.values.planId === hall?.planId && draft.values.layout) {
        return JSON.parse(draft.values.layout) as Layout
      }
      return table.layout
    }
    function selectTable(table: HallTable) {
      if (selected === table || !resetSettingsDraft()) return
      selected = table; layoutTableId = table.id
      drawControls(); editor.refresh()
    }
    function update(change: Partial<Layout>) {
      if (!hall?.planId || !selected || !imageReady || busy || settingsNeedsReload || draft.attempt || draft.conflict || draft.form && draft.form !== 'layout') return
      const current = displayedLayout(selected)
      if (!current && (change.x === undefined || change.y === undefined)) return
      if (draft.form !== 'layout') {
        draft = { form: 'layout', selected: selected.id, revision: String(selected.revision), values: { planId: hall.planId, hallId: String(hall.id) } }
        layoutTableId = selected.id
        savedForm = undefined; status.replaceChildren(); append(form, status, conflictNotice)
      }
      const defaults: Layout = { x: .5, y: .5, width: .18, height: .18, rotation: 0, shape: 'RECTANGLE' }
      const next = { ...defaults, ...current, ...change }
      next.x = bounded(next.x, 0, 1); next.y = bounded(next.y, 0, 1)
      draft.values.layout = JSON.stringify(next)
      persist(); editor.refresh(); syncControls()
    }
    function drawControls() {
      controls.hidden = !imageReady
      controls.replaceChildren()
      if (!imageReady) return
      if (!selected) { controls.append(el('p', { text: 'В этом зале пока нет столов.' })); return }
      if (draft.form === 'layout' && !draft.attempt) begin('layout', selected.id, String(selected.revision))
      else form.replaceChildren()
      controls.append(form)
      if (draft.form === 'layout' || savedForm?.form === 'layout') append(form, status, conflictNotice)
      const selector = el('label', { className: 'hall-field', text: 'Стол для размещения' })
      const list = el('select', { className: 'venue-input' })
      for (const table of tables) {
        const option = el('option', { text: markerOption(table) })
        option.value = String(table.id); list.append(option)
      }
      list.value = String(selected.id)
      list.addEventListener('change', () => {
        const next = tables.find(t => String(t.id) === list.value)
        list.value = String(selected?.id)
        if (next) selectTable(next)
      })
      selector.append(list); form.prepend(selector)

      const shapeGroup = el('div', { className: 'hall-shapes' })
      const shapes = [['rectangle', '▭ Прямоугольник'], ['circle', '◯ Круг'], ['oval', '⬭ Овал']] as const
      const measures = { width: hall?.planWidth || 1, height: hall?.planHeight || 1 }
      const imageRatio = measures.width / measures.height
      const circleRatio = bounded(imageRatio, .02, 50)
      const shape = (layout: Layout | null) => !layout || layout.shape === 'RECTANGLE' ? 'rectangle'
        : Math.abs(layout.height / layout.width / imageRatio - 1) < .015 ? 'circle' : 'oval'
      const shapeButtons = shapes.map(([value, text]) => {
        const b = settingsButton(text, () => {
          const layout = selected && displayedLayout(selected)
          if (!layout) return
          if (value === 'rectangle') update({ shape: 'RECTANGLE' })
          else {
            const ratio = value === 'circle' ? circleRatio : bounded(imageRatio * .62, .02, 50)
            const width = bounded(layout.width, Math.max(.02, .02 / ratio), Math.min(1, 1 / ratio))
            update({ shape: 'ELLIPSE', width, height: bounded(width * ratio, .02, 1) })
          }
        })
        shapeGroup.append(b); return b
      })
      const size = el('input')
      size.type = 'range'; size.step = 'any'
      size.setAttribute('aria-label', 'Размер стола')
      const resize = (width: number) => {
        const layout = selected && displayedLayout(selected)
        if (!layout) return
        const ratio = layout.height / layout.width
        const next = bounded(width, Number(size.min) / 100, Number(size.max) / 100)
        update({ width: next, height: bounded(next * ratio, .02, 1) })
      }
      size.addEventListener('input', () => resize(Number(size.value) / 100))
      const smaller = settingsButton('−', () => resize(Number(size.value) / 100 - .02))
      const bigger = settingsButton('+', () => resize(Number(size.value) / 100 + .02))
      smaller.setAttribute('aria-label', 'Уменьшить стол'); bigger.setAttribute('aria-label', 'Увеличить стол')
      const sizeRow = el('div', { className: 'hall-size' })
      append(sizeRow, smaller, size, bigger)
      const fine = el('details')
      fine.append(el('summary', { text: 'Поворот и точная настройка' }))
      const rotation = el('input'); rotation.type = 'range'; rotation.min = '-360'; rotation.max = '360'; rotation.step = '1'
      const angle = el('span')
      const rotationLabel = el('label', { className: 'hall-field' })
      append(rotationLabel, angle, rotation)
      rotation.setAttribute('aria-label', 'Поворот, градусы')
      rotation.addEventListener('input', () => update({ rotation: Number(rotation.value) }))
      const directions = el('div', { className: 'hall-shapes' })
      const nudge = ([['←', 'Сдвинуть влево', -.02, 0], ['↑', 'Сдвинуть вверх', 0, -.02], ['↓', 'Сдвинуть вниз', 0, .02], ['→', 'Сдвинуть вправо', .02, 0]] as const).map(([arrow, label, x, y]) => {
        const b = settingsButton(arrow, () => {
          const layout = selected && displayedLayout(selected)
          if (!layout) return
          update({ x: layout.x + x, y: layout.y + y })
        })
        b.setAttribute('aria-label', label); directions.append(b); return b
      })
      const center = settingsButton('Разместить по центру', () => update({ x: .5, y: .5 }))
      append(fine, center, rotationLabel, directions)
      const statusAnchor = status.parentElement === form ? status : null
      form.insertBefore(el('div', { text: 'Форма' }), statusAnchor)
      for (const element of [shapeGroup, el('div', { text: 'Размер стола' }), sizeRow, fine]) form.insertBefore(element, statusAnchor)
      const save = settingsActions('Сохранить расположение', () => ({
        action: 'TABLE', id: selected!.id, revision: selected!.revision, number: selected!.number,
        capacity: selected!.capacity, hallId: hall!.id, active: selected!.active, layout: displayedLayout(selected!)
      }), 'Отмена изменений')
      form.querySelector('.hall-actions')?.classList.add('hall-actions-stack')
      syncControls = () => {
        const layout = selected && displayedLayout(selected)
        const blocked = !imageReady || busy || Boolean(draft.conflict || draft.attempt)
        if (selected && list.selectedOptions[0]) list.selectedOptions[0].textContent = markerOption(selected)
        const unavailable = blocked || !layout
        for (const control of [...shapeButtons, size, smaller, bigger, rotation, ...nudge]) control.disabled = unavailable
        center.disabled = blocked
        center.hidden = Boolean(layout)
        save.disabled = unavailable || draft.form !== 'layout'
        for (const [i, [value]] of shapes.entries()) shapeButtons[i].setAttribute('aria-pressed', String(value === shape(layout)))
        if (layout) {
          const ratio = layout.height / layout.width
          size.min = String(Math.max(.02, .02 / ratio) * 100)
          size.max = String(Math.min(1, 1 / ratio) * 100)
          size.value = String(layout.width * 100)
          rotation.value = String(layout.rotation)
          angle.textContent = `Поворот: ${layout.rotation}°`
        } else angle.textContent = 'Поворот'
      }
      revalidateSettings = syncControls
      syncControls()
    }
    function markerOption(table: HallTable) {
      return `Стол ${table.number} · ${displayedLayout(table) ? 'Размещён' : 'Не размещён'}`
    }
    drawControls()
  }

  function planPicker(hall: Hall) {
    const pick = settingsButton('Загрузить изображение', () => {
      if (!resetSettingsDraft()) return
      draft = { form: 'plan', selected: hall.id, values: {} }; persist()
      render()
      form.querySelector<HTMLInputElement>('input[type=file]')?.click()
    })
    pick.classList.replace('button-secondary', 'button-primary')
    const wrapper = el('div')
    pick.disabled = !state?.imageUploadAvailable
    append(wrapper, pick, el('p', { text: state?.imageUploadAvailable ? 'JPEG, PNG · до 10 МБ' : 'Хранилище изображений недоступно.' }))
    return wrapper
  }

  function rulesForm() {
    if (!state || !begin('rules', undefined, String(state.rules.revision))) return
    const old = state.rules
    const plan = check('Использовать схему зала', 'usePlan', old.usePlan)
    form.append(el('p', { text: 'Разместите столы на изображении и управляйте посадкой. Без схемы работа со столами доступна списком' }))
    const guest = check('Разрешить гостям выбирать стол', 'guestTableChoice', old.guestTableChoice)
    form.append(el('p', { text: 'Гость выбирает доступный стол на указанное время. Для корректной доступности отмечайте посадку и освобождение столов' }))
    const limit = check('Ограничивать длительность визита', 'limitDuration', old.limitDuration)
    form.append(el('p', { text: 'Задаёт стандартное время брони и посадки. Продление возможно, если не мешает следующей брони. Стол не освобождается автоматически по таймеру' }))
    const duration = input('Стандартная длительность, минут', 'durationMinutes', String(old.durationMinutes), 'number')
    const buffer = input('Перерыв между посадками, минут', 'bufferMinutes', String(old.bufferMinutes), 'number')
    form.append(el('p', { text: 'Перерыв может быть 0. Это не время удержания брони при опоздании. Новые правила не меняют уже согласованные визиты.' }))
    saveButton('Сохранить правила', () => ({ action: 'RULES', revision: old.revision, rules: { ...old, usePlan: plan.checked, guestTableChoice: guest.checked, limitDuration: limit.checked, durationMinutes: Number(duration.value), bufferMinutes: Number(buffer.value) } }))
  }
  function bookingTermsLink(booking: TableBooking) {
    const link = el('a', { className: 'button-secondary venue-booking-link', text: 'Открыть условия брони' })
    const params = new URLSearchParams({ bookingId: String(booking.id), bookingVenue: String(venueId), bookingAction: 'terms' })
    if (queue.has('queue')) params.set('queue', queue.get('queue')!)
    link.href = `#/hall?${params}`
    return link
  }
  function tableHref(table: HallTable, context: URLSearchParams) {
    if (scopedHome) context.set('fromHall', '1')
    const url = hallWorkspaceHref(context, venueId, 'table', table.id)
    return url + (table.seating ? `&workVisitId=${table.seating.visitId}` : '')
  }

  function orderContext(visit?: OperationalVisit, table?: HallTable) {
    const context = new URLSearchParams()
    if (visit) context.set('hallVisitId', String(visit.id))
    context.set('hallVenue', String(venueId))
    context.set('hallView', view)
    if (table) {
      context.set('hallTableId', String(table.id))
      if (query.get('orderEvent') === '1') {
        for (const key of tableEventKeys) {
          const value = query.get(key)
          if (value) context.set(key, value)
        }
      }
      const checkOrder = parsePositiveInt(query.get('checkOrder'))
      if (checkOrder && workspace?.work === 'table' && workspace.tableId === table.id && state && qrConflict(state, table)) {
        context.set('checkOrder', String(checkOrder))
      }
      const savedView = query.get('view')
      if (savedView) context.set('hallView', savedView)
    }
    const filter = query.get('queue')
    if (filter) context.set('hallQueue', filter)
    if (visit?.bookingId != null) context.set('hallBookingId', String(visit.bookingId))
    const scroll = table ? query.get('scroll') : String(Math.round(window.scrollY))
    if (scroll) context.set('hallScroll', scroll)
    if (scopedHome) context.set('homeVenue', String(venueId))
    return context
  }

  function orderHref(id: number, visit?: OperationalVisit, table?: HallTable) {
    return `#/orders/${id}?${orderContext(visit, table)}`
  }

  function composerHref(visit: OperationalVisit, table?: HallTable, tabId?: number) {
    const parameters = new URLSearchParams(hallWorkspaceHref(query, venueId, 'order', table?.id).split('?')[1])
    parameters.set('workVisitId', String(visit.id))
    if (tabId != null) parameters.set('tabId', String(tabId))
    return `#/hall?${parameters}`
  }

  function renderWorkspace() {
    if (!workspace || !state) return
    const current = state
    const table = current.tables.find(candidate => candidate.id === workspace.tableId)
    const visit = current.visits?.find(candidate => table ? candidate.id === table.seating?.visitId : candidate.id === workspace.visitId)
    disposeStaffOrder?.()
    disposeVisitBills?.()
    disposeStaffOrder = null
    disposeVisitBills = null
    if (workspace.work === 'seat') {
      if (query.has('qrSession') && (!table || !singleQr(current, table, parsePositiveInt(query.get('qrSession'))))) {
        content.append(el('p', { text: 'Обслуживание изменилось. Вернитесь к столу и снова проверьте компанию.' }))
        return
      }
      if (access.permissions.includes('SEATING_OPERATE')) {
        content.classList.add('venue-work-seating')
        content.append(form)
        bookingForm(table, undefined, true)
        form.append(refresh)
      }
      else content.append(el('p', { text: 'У вас нет доступа к посадке.' }))
      return
    }
    if (workspace.work === 'order') {
      if (query.get('orderEvent') === '1' && (!table || !visit?.activeOrderId || visit.activeOrderId !== parsePositiveInt(query.get('focusOrder')))) {
        content.append(el('p', { text: 'Заказ изменился. Вернитесь к столу и проверьте обслуживание.' }))
        return
      }
      if ((workspace.tableId != null && !table) || !visit || visit.id !== workspace.visitId || !userId || !access.permissions.includes('ORDER_STATUS_UPDATE')) {
        content.append(el('p', { text: 'Рабочий заказ недоступен для этого посещения.' }))
        return
      }
      const requestedTabId = parsePositiveInt(query.get('tabId')) ?? undefined
      if (query.has('tabId') && (!requestedTabId || query.getAll('tabId').length !== 1)) {
        content.append(el('p', { text: 'Не удалось определить счёт. Вернитесь к столу и выберите счёт заново.' }))
        return
      }
      disposeStaffOrder = renderVenueStaffOrder({ root: content, backendUrl, venueId, userId, visit, table: table ?? null,
        requestedTabId,
        onSaved: id => {
          window.location.hash = table
            ? `${hallWorkspaceHref(query, venueId, 'table', table.id)}&workVisitId=${visit.id}&savedOrderId=${id}`
            : orderHref(id, visit)
        }
      })
      return
    }
    const requestedOrder = parsePositiveInt(query.get('focusOrder'))
    const requestedBatch = parsePositiveInt(query.get('focusBatch'))
    if (query.get('orderEvent') === '1' && (!requestedOrder || !requestedBatch || !table ||
        currentTableOrder(current, table) !== requestedOrder || workspace.visitId && visit?.id !== workspace.visitId)) {
      content.append(el('p', { text: 'Заказ больше не связан с текущим обслуживанием стола. Проверьте исходный заказ.' }))
      if (requestedOrder && access.permissions.includes('ORDER_QUEUE_VIEW')) {
        const original = el('a', { className: 'service-link', text: 'Открыть исходный заказ' })
        const context = new URLSearchParams({ homeVenue: String(venueId) })
        if (requestedBatch) context.set('batchId', String(requestedBatch))
        original.href = `#/orders/${requestedOrder}?${context}`
        content.append(original)
      }
      return
    }
    const requestedSeat = parsePositiveInt(query.get('confirmedSeat'))
    const confirmed = seatReceipt() ?? requestedSeat
    if (confirmed) {
      if (!table?.seating) {
        content.append(el('p', { text: 'Посадка зарегистрирована, но в зале пока не видна. Обновите стол. Повторно сажать гостей не нужно.' }))
        return
      }
      try { sessionStorage.removeItem(seatKey) } catch { /* Optional. */ }
      if (requestedSeat != null) {
        query.delete('confirmedSeat')
        options.replaceTableQuery(query)
      }
      if (table.seating.id !== confirmed) {
        content.append(el('p', { text: 'За столом уже другая посадка. Вернитесь в зал и откройте нужный стол.' }))
        return
      }
    }
    if (workspace.visitId != null && (!table || visit?.id !== workspace.visitId)) {
      content.append(el('p', { text: 'Посещение больше не связано с этим столом.' }))
      const savedOrderId = parsePositiveInt(query.get('savedOrderId'))
      if (savedOrderId && access.permissions.includes('ORDER_QUEUE_VIEW')) {
        const receipt = el('a', { text: 'Открыть отправленный заказ' })
        receipt.href = `#/orders/${savedOrderId}`
        content.append(receipt)
      }
      return
    }
    if (!table) {
      content.append(el('p', { text: 'Стол недоступен в этом заведении.' }))
      return
    }
    const card = el('section', { className: 'venue-work-table-card' })
    card.dataset.workTable = String(table.id)
    const heading = append(el('div', { className: 'table-heading' }), el('h3', { text: `Стол №${table.number}` }))
    const badge = el('p', { className: 'table-occupancy' })
    const conflict = qrConflict(current, table)
    const freshQr = !conflict && currentQrOrder(current, table)
    const party = table.seating?.partySize
    const seatedAt = table.seating?.startedAt
    badge.textContent = party && seatedAt
      ? `${party} ${plural(party, 'гость', 'гостя', 'гостей')} · с ${venueDate(seatedAt, current.timezone).split(', ').pop()} · ${tableStateLabel(table.state)}`
      : table.state === 'RECONCILE' && !freshQr ? 'Требует сверки · посадка не отмечена' : tableStateLabel(table.state)
    badge.hidden = Boolean(freshQr && access.permissions.includes('SEATING_OPERATE'))
    if (freshQr && !badge.hidden) badge.textContent = qrOrderLabel
    append(card, heading, badge)
    const qr = current.unseatedWork?.filter(work => work.tableId === table.id) ?? []
    if (requestedOrder && (table.seating ? (visit?.activeOrderId ?? visit?.latestClosedOrderId) !== requestedOrder
        : !qr.some(w => w.activeOrderIds.includes(requestedOrder) || w.closedOrderIds.includes(requestedOrder)))) {
      const original = el('a', { className: 'service-link', text: 'Открыть исходный заказ' })
      original.href = orderHref(requestedOrder)
      append(content, el('p', { text: 'Заказ больше не связан с текущим обслуживанием стола. Проверьте исходный заказ.' }), original)
      return
    }
    const canSeat = access.permissions.includes('SEATING_OPERATE')
    if (!table.seating && table.state !== 'FREE' && table.state !== 'RECONCILE') card.append(el('strong', { text: 'Посадка не отмечена.' }))
    if (table.seating && canSeat) {
      partyEditor(card, table, table.seating)
      browserGuestControl(card, table)
    }
    if (table.seating && !visit) card.append(el('p', { text: 'Посещение не загружено. Обновите стол перед расчётом.' }))
    if (table.reason && !qr.length) card.append(el('p', { text: table.reason }))
    if (qr.length && !table.seating) {
      const session = qr[0].sessionId
      if (conflict) {
        card.append(el('p', { text: 'В разделе „Сегодня“ был указан другой заказ. Вернитесь к событиям и обновите данные перед посадкой.' }))
      } else if (table.active && canSeat && singleQr(current, table, session)) {
        const confirm = el('a', { className: freshQr ? 'button' : 'button-secondary', text: 'Подтвердить посадку' })
        confirm.href = `${hallWorkspaceHref(query, venueId, 'seat', table.id)}&fromTable=1&qrSession=${session}`
        const prompt = el('section', { className: 'service-seat-prompt' })
        if (freshQr) prompt.append(el('strong', { text: 'Получен заказ по QR-коду' }))
        append(prompt, el('p', { text: freshQr ? 'Если гости уже за столом, отметьте их количество.'
          : 'Проверьте, что это та же компания. Прежний заказ можно завершить без посадки.' }), confirm)
        card.append(prompt)
      } else if (!qr.some(work => work.active)) {
        card.append(el('p', { className: 'muted', text: 'Вход по QR завершён. Проверьте оставшийся заказ без новой посадки.' }))
      } else if (qr.length > 1 || qr[0].activeOrderIds.length > 1) {
        card.append(el('p', { text: 'За столом несколько обслуживаний. Проверьте заказы по отдельности перед посадкой.' }))
      }
    } else if (!table.seating && table.state === 'RECONCILE') {
      const orders = el('a', { className: 'button-secondary', text: 'Проверить заказы' })
      orders.href = '#/orders'
      append(card, el('p', { text: 'Связь с заказом не подтверждена. Обновите стол или откройте очередь.' }), orders)
    }
    if (visit && !visit.activeOrderId && visit.latestClosedOrderId && access.permissions.includes('ORDER_QUEUE_VIEW')) {
      card.append(el('p', { text: 'Заказ закрыт. Стол занят до отметки «Гости ушли».' }))
    }
    if (!table.seating && table.active && table.state === 'FREE' && access.permissions.includes('SEATING_OPERATE')) {
      const seat = el('a', { className: 'button', text: 'Посадить гостей' })
      seat.href = `${hallWorkspaceHref(query, venueId, 'seat', table.id)}&fromTable=1`
      card.append(seat)
    }
    if (visit && access.permissions.includes('ORDER_STATUS_UPDATE')) {
      const add = el('a', { className: visit.activeOrderId ? 'button-secondary' : 'button', text: visit.activeOrderId ? 'Добавить позиции' : 'Принять заказ' })
      add.href = composerHref(visit, table)
      add.classList.add('table-add')
      card.append(add)
    }
    if (visit?.bookingId && canViewHistory && access.permissions.includes('BOOKING_VIEW')) {
      const bookingLink = el('a', { className: 'button-secondary', text: 'Открыть бронь' })
      bookingLink.href = `#/bookings?bookingId=${visit.bookingId}&bookingVenue=${venueId}&${orderContext(visit, table)}`
      card.append(bookingLink)
    }
    const cleanups: Array<() => void> = []
    disposeVisitBills = () => cleanups.forEach(dispose => dispose())
    if (visit) {
      const orderId = visit.activeOrderId ?? visit.latestClosedOrderId
      appendCalls(card, visit.activeCallIds, table, visit)
      appendOrder(card, table, current, orderId ?? null, visit.activeOrderId, visit.seating?.tableSessionId, cleanups, visit)
    }
    for (const work of qr) {
      const block = el('section', { className: 'venue-table-service' })
      if (qr.length > 1 || visit) block.append(el('h4', { text: work.sessionId ? `Без посадки · сеанс №${work.sessionId}` : 'Заказ без сеанса' }))
      card.append(block)
      appendCalls(block, work.activeCallIds, table)
      const orders = [...work.activeOrderIds, ...work.closedOrderIds]
      for (const orderId of orders) {
        appendOrder(block, table, current, orderId, work.activeOrderIds.includes(orderId) ? orderId : null,
          work.active ? work.sessionId : null, cleanups, undefined, work)
      }
      if (!orders.length && !work.activeCallIds.length) block.append(el('p', { text: 'Есть вход по QR. Открытых заказов и вызовов нет.' }))
      if (!orders.length && work.sessionId && work.active && canSeat) {
        finishControl(block, work.activeOrderIds.length > 0, work.activeCallIds.length > 0, table, work.sessionId)
      }
    }
    if (table.seating && visit && !visit.activeOrderId && !visit.latestClosedOrderId && canSeat) {
      finishControl(card, Boolean(visit.activeOrderId), visit.activeCallIds.length > 0, table)
    }
    const more = el('details', { className: 'venue-work-table-actions' })
    more.append(el('summary', { text: 'Ещё по этому столу' }))
    tableCard(table, true)
    more.append(form)
    if (draft.conflict && table.seating) more.open = true
    content.append(card, more)
    if (serviceMessage) status.scrollIntoView({ block: 'nearest' })
  }

  function qrConflict(current: HallState, table: HallTable) {
    const eventOrder = parsePositiveInt(query.get('checkOrder'))
    return Boolean(eventOrder && !table.seating && table.state === 'RECONCILE' &&
      !current.unseatedWork?.some(work => work.tableId === table.id && work.activeOrderIds.includes(eventOrder)))
  }

  function singleQr(current: HallState, table: HallTable, session?: number | null) {
    const rows = current.unseatedWork?.filter(work => work.tableId === table.id)
    return session && table.state === 'RECONCILE' && !table.seating && rows?.length === 1 &&
      rows[0].sessionId === session && rows[0].active && rows[0].activeOrderIds.length <= 1
  }

  function browserGuestControl(card: HTMLElement, table: HallTable) {
    const seat = table.seating
    if (!table.active || !seat || seat.tableId !== table.id || !Number.isSafeInteger(seat.tableSessionId) ||
        seat.tableSessionId <= 0 || !['OCCUPIED', 'OVERDUE'].includes(table.state)) return
    const sessionId = seat.tableSessionId
    const panel = el('details', { className: 'venue-guest-confirmation' })
    const entry = el('form')
    // Hall draft fields go to sessionStorage. This code belongs only to the open form.
    const code = el('input', { className: 'venue-input' })
    code.inputMode = 'numeric'
    code.autocomplete = 'off'
    code.pattern = '[0-9]{6}'
    code.required = true
    const label = el('label', { text: '6 цифр с экрана гостя' })
    label.append(code)
    const submit = el('button', { text: 'Подтвердить гостя' })
    submit.type = 'submit'
    submit.disabled = true
    const message = el('p')
    message.setAttribute('role', 'status')
    code.addEventListener('input', () => {
      message.textContent = ''
      submit.disabled = !code.validity.valid
    })
    panel.addEventListener('toggle', () => {
      if (!panel.open) { code.value = ''; submit.disabled = true }
    })
    entry.addEventListener('submit', async event => {
      event.preventDefault()
      if (!currentActor() || !entry.isConnected || !panel.open || !code.validity.valid || code.disabled) return
      if (busy || finishing || draft.attempt) {
        message.textContent = 'Сначала проверьте результат предыдущего действия со столом.'
        return
      }
      if (state?.tables.find(item => item.id === table.id)?.seating?.tableSessionId !== sessionId) {
        message.textContent = 'Посадка изменилась. Откройте стол заново.'
        return
      }
      ++loadVersion
      busy = refresh.disabled = code.disabled = submit.disabled = true
      message.textContent = 'Проверяем код…'
      const value = code.value
      code.value = ''
      const result = await confirmBrowserGuest(backendUrl, venueId, { tableId: table.id, sessionId, code: value }, controller.signal)
      if (!currentActor()) return
      busy = refresh.disabled = code.disabled = false
      if (!result.ok && [401, 403].includes(result.error.status)) {
        status.textContent = 'Нет доступа к подтверждению гостей. Войдите заново или обратитесь к управляющему.'
        revokeAccess()
        return
      }
      if (!entry.isConnected) return
      if (result.ok && result.data?.confirmed === true) {
        message.textContent = `Гость подключён к столу №${table.number}.`
      } else if (!result.ok && result.error.status === 409) {
        message.textContent = 'Код не подошёл или посадка изменилась. Сверьте стол и попросите гостя показать действующий код.'
      } else if (!result.ok && result.error.status === 429) {
        message.textContent = 'Слишком много попыток. Подождите и запросите у гостя новый код.'
      } else {
        message.textContent = 'Не удалось проверить результат. Сверьтесь с гостем перед повторной попыткой.'
      }
    })
    append(entry, el('p', { text: `Убедитесь, что гость за столом №${table.number}. Код откроет ему доступ к текущему посещению в браузере.` }),
      label, submit, message)
    append(panel, el('summary', { text: 'Подключить гостя по коду' }), entry)
    card.append(panel)
  }

  function partyEditor(card: HTMLElement, table: HallTable, seat: NonNullable<HallTable['seating']>) {
    const editor = el('details', { className: 'venue-table-party' })
    const count = el('input', { className: 'venue-input' })
    count.type = 'number'; count.min = '1'; count.max = String(table.capacity ?? 1000); count.required = true
    count.value = String(seat.partySize); count.setAttribute('aria-label', 'Гостей сейчас')
    const increase = button('+1 гость', () => { count.stepUp(); count.focus(); validate() })
    const validate = () => { increase.disabled = count.valueAsNumber >= Number(count.max) }
    count.addEventListener('input', validate)
    validate()
    const save = button('Сохранить количество', () => {
      if (!count.reportValidity() || !Number.isInteger(count.valueAsNumber)) return
      void send({ requestId: crypto.randomUUID(), action: 'PARTY_SIZE', id: seat.id, revision: seat.revision,
        tableId: table.id, partySize: count.valueAsNumber })
    })
    append(editor, el('summary', { text: 'Изменить' }),
      el('p', { className: 'muted', text: `Гостей сейчас · ${table.capacity ? 'мест: ' + table.capacity : 'вместимость не указана'}` }),
      append(el('div'), count, increase), save, el('p', { className: 'muted', text: 'Счета и доступ гостей сохранятся.' }))
    editor.querySelector('summary')!.setAttribute('aria-label', 'Добавить или изменить число гостей')
    card.append(editor)
  }

  function finishControl(card: HTMLElement, order: boolean, calls: boolean, table: HallTable, session?: number) {
    if (order || calls) {
      card.append(el('p', { text: 'Закройте вызовы перед освобождением стола.' }))
      return
    }
    card.append(button(session ? 'Завершить обслуживание без посадки' : 'Гости ушли', () => {
      if (window.confirm(`Стол №${table.number}. Гости ушли? Доступ к посещению закроется. История сохранится.`)) {
        void depart(table, session ?? table.seating!.tableSessionId, null)
      }
    }))
  }

  async function depart(table: HallTable, session: number, order: OrderDetailDto | null, recorded?: ServicePaymentReceipt) {
    if (busy || finishing || !currentActor() || draft.attempt || !state) {
      status.textContent = 'Проверьте предыдущее действие перед освобождением стола.'
      return
    }
    const scope = state
    const seat = table.seating
    const history = order && orderHref(order.orderId, undefined, table)
    const before = recorded ? `Оплата записана · ${recorded.now}${recorded.tabLabel ? ' · ' + recorded.tabLabel : ''}. ` : ''
    const unfinished = async (message: string) => {
      if (!currentActor()) return
      serviceMessage = before + message
      status.textContent = serviceMessage
      finishing = false
      refresh.disabled = false
      content.inert = false
      await load()
    }
    const run = ++loadVersion
    finishing = true
    refresh.disabled = true
    content.inert = true
    status.textContent = before + 'Проверяем завершение…'
    const valid = () => currentActor() && run === loadVersion
    if (order && order.status !== 'closed') {
      const closed = await venueCloseOrder(backendUrl, { venueId, orderId: order.orderId,
        expectedSessionId: session, expectedBatchIds: order.batches.map(it => it.batchId) }, seatingDeps, controller.signal)
      if (!valid()) return
      if (!closed.ok) {
        if ([401, 403].includes(closed.error.status)) { revokeAccess(); return }
        return unfinished(closed.error.message || 'Закрытие заказа не подтверждено. Сверьте заказ и завершите обслуживание без повторной оплаты.')
      }
      if (closed.data.orderId !== order.orderId || closed.data.status !== 'closed') return unfinished('Обновите статус заказа перед уходом гостей.')
      options.onProcessed?.()
    }
    const command: SeatingCommand = { requestId: crypto.randomUUID(), expectedSessionId: session,
      ...(seat ? { action: 'RELEASE', id: seat.id, revision: seat.revision } : { action: 'END_QR', id: session, tableId: table.id }) }
    const result = await hallCommand(backendUrl, venueId, command)
    if (!valid()) return
    if (!result.ok && [401, 403].includes(result.error.status)) { revokeAccess(); return }
    if (!result.ok && result.error.status > 0 && result.error.status < 500) {
      return unfinished((order ? 'Заказ завершён. ' : '') + (result.error.message || 'Проверьте стол и завершите обслуживание.'))
    }
    const checked = await hallRead(backendUrl, venueId, controller.signal)
    if (!valid()) return
    if (!checked.ok && [401, 403].includes(checked.error.status)) { revokeAccess(); return }
    const fresh = checked.ok && checked.data.venueId === venueId ? checked.data : null
    const actual = fresh?.tables.find(it => it.id === table.id)
    if (!actual || !fresh || actual.seating || !['FREE', 'PREPARING'].includes(actual.state) ||
        fresh.unseatedWork?.some(it => it.sessionId === session) || fresh.visits?.some(it => seat && it.id === seat.visitId) ||
        (result.ok && result.data.id !== command.id)) {
      return unfinished((order ? 'Заказ завершён. ' : '') + 'Проверьте текущее состояние стола. Повторно записывать оплату не нужно.')
    }
    // The fresh hall confirms departure even if the response to RELEASE was lost.
    for (const key of ['workVisitId', 'savedOrderId', 'focusOrder', 'focusBatch', 'confirmedSeat', 'orderEvent']) query.delete(key)
    options.replaceTableQuery(query)
    options.onProcessed?.()
    disposeVisitBills?.()
    disposeVisitBills = null
    state = fresh
    status.replaceChildren()
    serviceMessage = ''
    if (draft.form === 'operation') { draft = { values: {} }; persist() }
    tableEnded = true
    billDrafts.clear()
    const card = el('section', { className: 'table-receipt' })
    card.dataset.workTable = String(table.id)
    const badge = el('span', { className: 'service-check', text: '✓' })
    badge.setAttribute('aria-hidden','true')
    append(card, el('h3', { text: `Стол №${table.number}` }),
      seat ? el('p', { text: `Посадка · ${venueDate(seat.startedAt, scope.timezone)}` }) : null,
      badge, el('h3', { text: 'Обслуживание завершено' }))
    const facts = el('div', { className: 'receipt-facts' })
    if (recorded?.tabLabel) facts.append(el('strong', { className: 'receipt-tab', text: recorded.tabLabel }))
    if (recorded?.earlier) {
      const amounts = el('dl', { className: 'receipt-amounts' })
      for (const [label, value] of [
        ['Оплачено сейчас', recorded.now],
        ['Оплачено ранее по этому счёту', recorded.earlier],
        ['Всего оплачено по счёту', recorded.total],
        ['Остаток', recorded.remaining]
      ]) amounts.append(el('dt', { text: label }), el('dd', { text: value }))
      facts.append(amounts)
    } else if (recorded) facts.append(el('p', { text: `Оплата записана · ${recorded.now}` }))
    if (order) facts.append(el('p', { text: 'Заказ завершён' }))
    facts.append(el('p', { text: seat ? 'Гости ушли' : 'Обслуживание по QR завершено' }))
    const hallLink = el('a', { className: 'button', text: 'К залу' })
    hallLink.href = `#/hall?tableVenue=${venueId}`
    append(card, facts, el('strong', { className: 'table-occupancy', text: tableStateLabel(actual.state) }), hallLink)
    if (history) {
      const link = el('a', { className: 'service-link', text: 'История обслуживания' })
      link.href = history
      card.append(link)
    }
    content.replaceChildren(card)
    content.inert = false
    refresh.hidden = true
    card.tabIndex = -1
    card.focus()
    window.scrollTo(0, 0)
  }

  function appendOrder(card: HTMLElement, table: HallTable, current: HallState, orderId: number | null,
    activeOrderId: number | null, session: number | null | undefined, cleanups: Array<() => void>, visit?: OperationalVisit, work?: TableWork) {
    const canRead = access.permissions.includes('ORDER_QUEUE_VIEW')
    const canUpdate = access.permissions.includes('ORDER_STATUS_UPDATE')
    const canSeat = access.permissions.includes('SEATING_OPERATE')
    const calls = (visit ?? work)?.activeCallIds ?? []
    const billCalls = (visit ?? work)?.billCallIds ?? []
    const blocking = calls.find(id => !activeOrderId || !billCalls.includes(id))
    const summary = el('section', { className: 'venue-work-order-summary' })
    const legacy = el('a', { className: 'button-secondary', text: 'К расчёту' })
    const url = orderId ? orderHref(orderId, visit, table) : ''
    legacy.href = `${url}&settlement=1`
    const canSettle = !!session && userId != null && canSeat
    const focus = parsePositiveInt(query.get('focusOrder')) === orderId ? parsePositiveInt(query.get('focusBatch')) : null
    let lastShown: OrderDetailDto | null = null
    function display(order: OrderDetailDto | null) {
      if (!currentActor() || !orderId || !canRead || order === lastShown && order) return
      lastShown = order
      if (!order || order.orderId !== orderId || order.venueId !== venueId ||
          (order.tableId !== table.id && !(order.status === 'closed' && visit?.latestClosedOrderId === orderId && !activeOrderId))) {
        summary.replaceChildren(el('p', { text: 'Состав заказа недоступен. Обновите стол.' }))
        return
      }
      renderTableOrder(summary, order, { url, timezone: current.timezone, focus, canUpdate, canReject: access.role !== 'STAFF',
        current: () => currentActor() && summary.isConnected && order === lastShown && !finishing && !busy,
        backendUrl, venueId, revoked: revokeAccess,
        changing: pending => {
          // An older hall read must not replace this batch while its command is in flight.
          if (pending) ++loadVersion
          busy = refresh.disabled = pending
          if (!pending) options.onProcessed?.()
        },
        refresh: async message => {
          serviceMessage = message
          await load()
        } })
    }
    if (orderId && canRead) {
      summary.append(el('p', { text: 'Загружаем заказ…' }))
      legacy.hidden = canSettle
      append(card, summary, legacy)
      if (!canSettle) {
        void venueGetOrderDetail(backendUrl, { venueId, orderId }, seatingDeps, controller.signal)
          .then(result => { if (summary.isConnected) display(result.ok ? result.data.order : null) })
      }
    }
    if (session && userId != null && canSeat) {
      const otherWork = current.unseatedWork?.some(it => it.tableId === table.id && it !== work)
      const single = !otherWork && (!work || (!table.seating && work.activeOrderIds.length <= 1 &&
        (work.activeOrderIds.length === 0 || work.activeOrderIds[0] === orderId)))
      cleanups.push(renderVenueVisitBills(card, { backendUrl, venueId, userId, visitId: visit?.id ?? null,
        tableSessionId: session, orderId, activeOrderId, tableId: table.id, tableNumber: table.number,
        billDrafts, billReads, revoked: revokeAccess,
        posting: value => { postingBill = value; if (value) ++loadVersion },
        closedOrderIds: work?.closedOrderIds ?? (visit?.latestClosedOrderId ? [visit.latestClosedOrderId] : []),
        hallContext: orderContext(visit, table).toString(),
        currentShiftOnly: access.role === 'STAFF',
        canReadAccounting: ['OWNER', 'MANAGER', 'STAFF'].includes(access.role) && canRead,
        setSeparateCheckout: separate => { legacy.hidden = separate },
        showOrder: display,
        blockingCall: blocking == null ? undefined : { id: blocking, href: callHref(blocking, table, visit) },
        canFinish: Boolean(single && (!activeOrderId || canUpdate)),
        finish: (order, recorded) => depart(table, session, order, recorded),
        current: () => currentActor() && !finishing && !busy && !draft.attempt,
        addHref: visit && canUpdate ? tabId => composerHref(visit, table, tabId) : null }))
    }
  }
  function callHref(id: number, table?: HallTable, visit?: OperationalVisit) {
    const context = orderContext(visit, table)
    if (!table && visit?.seating) context.set('hallTableId', String(visit.seating.tableId))
    return `#/calls?callId=${id}&callVenue=${venueId}&${context}`
  }
  function appendCalls(container: HTMLElement, ids: number[], table?: HallTable, visit?: OperationalVisit) {
    if (!access.permissions.includes('ORDER_QUEUE_VIEW')) return
    for (const id of ids) {
      const link = el('a', { className: 'button-secondary', text: `Открыть вызов №${id}` })
      const target = () => {
        link.href = callHref(id, table, visit)
      }
      target()
      link.addEventListener('click', target)
      container.append(link)
    }
  }

  function visitCard(visit: OperationalVisit) {
    const current = state!
    const row = el('article', { className: 'card hall-visit' })
    row.dataset.hallVisitId = String(visit.id)
    if (visit.bookingId != null) row.dataset.visitBookingId = String(visit.bookingId)
    const tableNumber = (id: number | null) => current.tables.find(table => table.id === id)?.number
    const reserved = tableNumber(visit.reservedTableId)
    const seated = tableNumber(visit.seating?.tableId ?? null)
    append(row, el('h4', { text: visit.guestName ?? 'Компания гостей' }),
      el('p', { text: `Приход: ${venueDate(visit.arrivedAt, current.timezone)} · гостей: ${visit.partySize ?? '—'}` }),
      el('p', { text: seated == null
        ? reserved == null ? 'Стол не указан · ожидает посадки' : `Стол №${reserved} зарезервирован · ожидает посадки`
        : `Стол №${seated} · посадка: ${venueDate(visit.seating!.startedAt, current.timezone)}` }))
    const booking = current.bookings.find(item => item.id === visit.bookingId)
    if (booking) row.append(el('p', { text: hallBookingLabel(booking, current.timezone) }))
    else if (visit.bookingNumber != null) row.append(el('p', { text: `Бронь №${visit.bookingNumber}` }))
    if (visit.activeOrderId && access.permissions.includes('ORDER_QUEUE_VIEW')) {
      const order = el('a', { className: 'button-secondary', text: 'Открыть заказ' })
      order.href = orderHref(visit.activeOrderId, visit)
      order.onclick = () => { order.href = orderHref(visit.activeOrderId!, visit) }
      row.append(order)
    }
    if (access.permissions.includes('ORDER_STATUS_UPDATE')) {
      const table = current.tables.find(candidate => candidate.id === visit.seating?.tableId)
      const add = el('a', { className: 'button-secondary', text: visit.activeOrderId ? 'Добавить в заказ' : 'Принять заказ' })
      add.href = composerHref(visit, table)
      row.append(add)
    }
    if (!access.permissions.includes('SEATING_OPERATE')) return row
    if (!visit.seating && booking) {
      row.append(button('Посадить гостей', () => revealWorkForm(() => bookingForm(undefined, booking, true))))
    }
    if (!visit.seating && !booking && visit.partySize != null) {
      row.append(button('Посадить гостей', () => revealWorkForm(() => {
        if (!begin('seat-visit', visit.id)) return
        const tables = current.tables.filter(table => table.active)
        form.append(el('h3', { text: 'Посадить эту компанию' }))
        if (!tables.length) { form.append(el('p', { text: 'Нет действующих столов.' })); return }
        const target = select('Стол', 'tableId', [['', 'Выберите стол'],
          ...tables.map(table => [String(table.id), `Стол №${table.number}`] as [string, string])], '')
        saveButton('Подтвердить посадку', () => {
          const tableId = parsePositiveInt(target.value)
          if (!tableId) { status.textContent = 'Выберите стол.'; return null }
          return { action: 'SEAT', id: visit.id, tableId }
        })
      })))
    }
    appendCalls(row, visit.activeCallIds, undefined, visit)
    if (visit.activeOrderId) row.append(el('p', { text: 'Для ухода завершите активный заказ.' }))
    if (visit.activeCallIds.length) {
      row.append(el('p', { text: `Для ухода завершите вызовы персонала: ${visit.activeCallIds.length}.` }))
    }
    if (visit.activeOrderId || visit.activeCallIds.length) return row
    const leave = button('Гости ушли', () => {
      if (!window.confirm('Завершить посещение? Это действие не подтверждает оплату.')) return
      const seat = visit.seating
      void send({ requestId: crypto.randomUUID(), action: seat ? 'RELEASE' : 'LEAVE_VISIT',
        id: seat?.id ?? visit.id, revision: seat?.revision })
    })
    if (visit.seating) row.append(leave)
    else {
      const more = el('details')
      append(more, el('summary', { text: 'Действия' }), leave)
      row.append(more)
    }
    return row
  }
  function capacityNotice(table: HallTable | undefined, partySize: number | null): string {
    if (!table) return ''
    if (table.capacity == null) return 'Вместимость не настроена.'
    if (partySize != null && partySize > table.capacity) return `Гостей больше, чем указано мест: ${partySize} / ${table.capacity}.`
    return ''
  }
  function assignmentForm(booking: TableBooking) {
    const result = assignmentAvailability
    const revision = result?.bookingRevision ?? booking.revision
    if (!state || !begin('assign-table', booking.id, String(revision))) return
    const current = state
    const confirm = focusedAction === 'confirm'
    const assigned = current.tables.find(table => table.id === booking.tableId)
    append(form, el('h3', { text: confirm ? 'Подтверждение брони' : 'Назначение стола' }),
      el('p', { text: hallBookingLabel(booking, current.timezone) }),
      el('p', { text: `${booking.agreedEndAt ? `До ${venueDate(booking.agreedEndAt, current.timezone)}` : booking.openPeriodAgreed ? 'Без фиксированного окончания' : 'Условия окончания неизвестны'} · гостей: ${booking.partySize ?? 'неизвестно'}` }),
      el('p', { text: assigned ? `Назначен стол №${assigned.number}` : 'Стол не назначен' }))
    const cancel = button('Отмена', () => cancelWorkForm())
    if (!result || revision !== booking.revision) {
      append(form, el('p', { text: assignmentError || 'Бронь изменилась. Обновите доступность перед выбором стола.' }))
      if (booking.partySize == null || !booking.agreedEndAt && assignmentError.includes('сохранённого окончания')) {
        form.append(bookingTermsLink(booking))
      }
      form.append(cancel)
      return
    }
    const tables = result.tables
    const settings = el('a', { className: 'button-secondary venue-booking-link', text: 'Открыть настройки столов' })
    settings.href = '#/hall-settings'
    if (!tables.length) {
      append(form, el('p', { text: 'Нет действующих столов. Добавьте или включите стол и вернитесь к брони.' }), settings, cancel)
      return
    }
    const tableSelect = select('Стол для гостей', 'tableId', [['', 'Выберите стол'], ...tables.map(table => {
      const hall = result.halls.find(h => h.id === table.hallId)?.name
      const label = table.state === 'AVAILABLE' ? 'Доступен на время брони' : 'Недоступен'
      return [String(table.id), `№${table.number}${hall ? ` · ${hall}` : ''}, мест: ${table.capacity ?? 'не настроено'} · ${label}`] as [string, string]
    })], '')
    const hint = el('p'); hint.setAttribute('role', 'status')
    append(form, el('p', { text: 'Доступность рассчитана на период брони и будет проверена снова при сохранении.' }), hint)
    saveButton(confirm ? 'Назначить стол и подтвердить бронь' : 'Сохранить назначение', () => ({
      action: confirm ? 'CONFIRM_BOOKING_TABLE' : 'ASSIGN_BOOKING_TABLE', id: booking.id, revision, tableId: Number(tableSelect.value)
    }))
    const save = form.lastElementChild as HTMLButtonElement
    form.append(cancel)
    revalidateSettings = () => {
      const selected = tables.find(table => String(table.id) === tableSelect.value)
      const reason = selected?.state === 'UNAVAILABLE' ? selected.reason ?? 'Стол недоступен на время брони. Выберите другой.'
        : !confirm && selected?.id === assigned?.id && selected != null ? 'Этот стол уже назначен. Для изменения выберите другой.' : ''
      hint.textContent = reason || capacityNotice(selected, booking.partySize)
      hint.hidden = !hint.textContent
      save.disabled = !selected || Boolean(reason || draft.conflict || draft.attempt || busy)
    }
    tableSelect.addEventListener('change', revalidateSettings)
    revalidateSettings()
  }
  function bookingForm(table?: HallTable, booking?: TableBooking, seating = false) {
    if (!state || !begin(seating ? (booking ? 'seat-booking' : 'seat') : booking ? 'assign' : 'booking', booking?.id ?? table?.id, booking ? String(booking.revision) : undefined)) return
    form.append(el('h3', { text: seating ? 'Посадка гостей' : booking ? 'Условия брони' : 'Добавить согласованную бронь' }))
    if (booking) form.append(el('p', { text: hallBookingLabel(booking, state.timezone) }))
    const current = state
    const quickSeat = workspace?.work === 'seat' && !booking
    const qrSession = quickSeat ? parsePositiveInt(query.get('qrSession')) : null
    if (quickSeat && draft.values.qrContext !== String(qrSession ?? '') && !draft.attempt) {
      draft.values = { qrContext: String(qrSession ?? '') }
      delete draft.conflict
      persist()
    }
    const tables = qrSession ? current.tables.filter(t => t.id === table?.id && t.active && singleQr(current, t, qrSession))
      : quickSeat ? current.tables.filter(t => t.active && t.state === 'FREE')
      : seating && booking?.tableId != null
      ? current.tables.filter(t => t.id === booking.tableId)
      : current.tables.filter(t => t.active || t.id === booking?.tableId || t.id === table?.id)
    const tableSelect = select('Стол для гостей', 'tableId', [['', seating || booking ? 'Выберите стол' : 'Без гарантии конкретного стола'],
      ...tables.map(t => [String(t.id), `№${t.number}, мест: ${t.capacity ?? 'не настроено'}`] as [string, string])],
      String(booking?.tableId ?? table?.id ?? ''))
    const tableHint = el('p')
    tableHint.setAttribute('role', 'status')
    form.append(tableHint)
    const local = (v: string | null) => v ? new Intl.DateTimeFormat('sv-SE', { timeZone: state!.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(v)).replace(' ', 'T') : ''
    const manualBooking = !seating && !booking
    const start = seating ? null : input(manualBooking ? 'Дата и время прихода' : 'Начало (время заведения)', 'localStart', local(booking?.scheduledAt ?? null), 'datetime-local')
    const requiresEnd = focusedAction === 'terms' && booking?.agreedEndAt == null && booking?.openPeriodAgreed !== true
    const end = input(requiresEnd ? 'Согласованное окончание' : 'Согласованное окончание (необязательно)',
      'localEnd', local(booking?.agreedEndAt ?? null), 'datetime-local')
    const party = input('Количество гостей', 'partySize', booking ? (booking.partySize == null ? '' : String(booking.partySize)) : '2', 'number')
    const name = !booking && !seating ? input('Имя или обозначение гостя', 'name') : null
    const phone = !booking && !seating ? input('Телефон (необязательно)', 'phone', '', 'tel') : null
    const comment = !booking && !seating ? input('Комментарий (необязательно)', 'comment') : null
    const bookingSeat = seating && Boolean(booking)
    if (bookingSeat && booking) {
      party.readOnly = true; party.value = booking.partySize == null ? '' : String(booking.partySize)
      end.readOnly = true; end.value = local(booking.agreedEndAt)
      form.append(el('p', { text: `Посадка сохраняет условия брони: гостей ${booking.partySize ?? 'неизвестно'}, окончание ${venueDate(booking.agreedEndAt, state.timezone)}.` }))
      form.append(el('p', { text: 'Изменить число гостей или окончание до посадки может владелец или управляющий через изменение брони. Доступность проверяется заново.' }))
      if (manages) form.append(focusedAction ? bookingTermsLink(booking) : button('Изменить условия брони', () => revealWorkForm(() => bookingForm(table, booking))))
    }
    const shorter = bookingSeat ? null : check('Гости предупреждены о сокращённом времени', 'shorter', false)
    const reconcile = seating && !qrSession && booking?.status !== 'SEATED' ? check('Лично сверил компанию: связать единственный прежний сеанс с этой посадкой', 'reconcile', false) : null
    const visibleSession = () => {
      const selected = tables.find(t => String(t.id) === tableSelect.value)
      const id = current.unseatedWork?.find(work => work.tableId === selected?.id)?.sessionId
      return selected && id && singleQr(current, selected, id) ? id : undefined
    }
    if (reconcile) {
      const syncConsent = () => {
        const session = visibleSession()
        reconcile.parentElement!.hidden = !session
        if (!session || draft.values.reconciledSession !== String(session)) {
          reconcile.checked = false
          delete draft.values.reconcile
          delete draft.values.reconciledSession
          persist()
        }
      }
      reconcile.addEventListener('change', () => {
        if (reconcile.checked && visibleSession()) draft.values.reconciledSession = String(visibleSession())
        else delete draft.values.reconciledSession
        persist()
      })
      tableSelect.addEventListener('change', syncConsent)
      syncConsent()
    }
    if (qrSession && table) {
      tableSelect.value = String(table.id)
      tableSelect.parentElement!.hidden = true
      form.querySelector('h3')!.textContent = `Стол №${table.number}`
      form.append(el('p', { text: 'Заказ и счета останутся у этой компании.' }))
    }
    const guide = el('p', { text: manualBooking ? 'Ручная бронь подтверждается сразу. Регистрация в Telegram не нужна.'
      : `Время заведения: ${state.timezone}.` })
    form.append(guide)
    saveButton(seating ? 'Подтвердить посадку' : booking ? 'Сохранить условия и стол' : 'Создать подтверждённую бронь', () => {
      if (name) {
        const trimmedName = name.value.trim()
        if (!trimmedName || trimmedName.length > 100) {
          showManualNameError(trimmedName ? 'Сократите имя или обозначение гостя до 100 символов.' : undefined)
          return null
        }
      }
      const expectedSessionId = qrSession || reconcile?.checked ? visibleSession() : undefined
      if ((reconcile?.checked && !expectedSessionId) || (qrSession && qrSession !== expectedSessionId)) return null
      return { expectedSessionId, action: seating ? 'SEAT' : booking ? 'ASSIGN_BOOKING' : 'MANUAL_BOOKING', id: booking?.id, revision: booking?.revision, bookingId: seating ? booking?.id : undefined, tableId: tableSelect.value ? Number(tableSelect.value) : null, localStart: start?.value || undefined, localEnd: bookingSeat ? undefined : end.value || null, partySize: bookingSeat ? undefined : Number(party.value), name: name?.value, phone: phone?.value || null, comment: comment?.value || null, shorterVisitAcknowledged: shorter?.checked ?? false, reconcileLegacySession: Boolean(expectedSessionId) }
    })
    const save = form.lastElementChild as HTMLButtonElement
    if (manualBooking && start && name) {
      save.classList.add('hall-manual-submit')
      name.required = true
      name.before(el('span', { className: 'venue-order-sub', text: 'Обязательное поле' }))
      const nameError = el('p', { className: 'hall-manual-name-error error-text' })
      nameError.id = 'hall-manual-name-error'
      nameError.hidden = true
      nameError.setAttribute('role', 'alert')
      name.addEventListener('input', () => {
        nameError.hidden = true
        name.removeAttribute('aria-invalid')
        name.removeAttribute('aria-describedby')
      })
      const timeZone = el('p', { className: 'hall-manual-timezone', text: `Время заведения: ${current.timezone}.` })
      const terms = el('details', { className: 'hall-manual-conditions' })
      terms.append(el('summary', { text: 'Дополнительные условия' }))
      for (const field of [end, shorter, phone, comment]) if (field?.parentElement) terms.append(field.parentElement)
      const conditionError = el('p', { className: 'error-text' })
      conditionError.id = 'hall-manual-condition-error'
      conditionError.hidden = true
      conditionError.setAttribute('role', 'alert')
      conditionError.tabIndex = -1
      terms.querySelector('summary')?.after(conditionError)
      const endLabel = end.parentElement?.firstChild
      const optionalEnd = 'Согласованное окончание (необязательно)'
      const conditionFields = [end, shorter, phone, comment].filter(field => field != null)
      const clearConditionError = () => {
        conditionError.hidden = true
        if (endLabel) endLabel.textContent = optionalEnd
        end.setAttribute('aria-label', optionalEnd)
        for (const field of conditionFields) {
          field.removeAttribute('aria-invalid')
          field.removeAttribute('aria-describedby')
        }
      }
      for (const field of conditionFields) {
        field.addEventListener('input', () => {
          if (field.hasAttribute('aria-invalid') || field === end) clearConditionError()
        })
      }
      showManualConditionsError = (field, message) => {
        clearConditionError()
        draft.values.manualConditions = 'true'
        persist()
        terms.open = true
        const targets = field === 'contact'
          ? conditionFields.filter(control => control === phone && control.value.length > 40 ||
            control === comment && control.value.length > 500)
          : field === 'shorter' && shorter ? [end, shorter] : [end]
        if (field === 'shorter') {
          const label = 'Согласованное окончание сокращённого визита'
          if (endLabel) endLabel.textContent = label
          end.setAttribute('aria-label', label)
        }
        for (const target of targets) target.setAttribute('aria-describedby', conditionError.id)
        const invalid = field === 'shorter' && shorter ? [shorter] : targets
        for (const target of invalid) target.setAttribute('aria-invalid', 'true')
        conditionError.textContent = message
        conditionError.hidden = false
        conditionError.focus({ preventScroll: true })
        conditionError.scrollIntoView({ block: 'nearest' })
      }
      terms.open = draft.values.manualConditions === 'true'
      terms.ontoggle = () => {
        if (!terms.isConnected || draft.form !== 'booking') return
        draft.values.manualConditions = String(terms.open)
        persist()
      }
      append(form, timeZone, start.parentElement, party.parentElement, name.parentElement, nameError, tableSelect.parentElement,
        tableHint, terms, guide, save)
      save.classList.remove('button-secondary')
      save.classList.add('button')
    }
    if (quickSeat) {
      save.className = 'button'
      const terms = el('details')
      terms.append(el('summary', { text: 'Условия посадки' }))
      for (const field of [end, shorter, qrSession ? null : reconcile]) if (field?.parentElement) terms.append(field.parentElement)
      form.insertBefore(terms, save)
    }
    if (bookingSeat && booking?.status === 'CONFIRMED') {
      form.append(button('Отметить приход без посадки', () => void send({
        requestId: crypto.randomUUID(), action: 'ARRIVE', bookingId: booking.id
      })))
    }
    if (focusedAction || table || bookingSeat) form.append(button('Отмена', () => {
      cancelWorkForm(table)
      if (!focusedAction && booking) content.querySelector<HTMLButtonElement>(`[data-visit-booking-id="${booking.id}"] button`)?.focus()
    }))
    const explainTableChoice = () => {
      const selected = tables.find(t => String(t.id) === tableSelect.value)
      const hall = selected?.hallId == null ? null : current.halls.find(h => h.id === selected.hallId)
      if (qrSession) save.textContent = 'Подтвердить'
      else if (quickSeat) save.textContent = selected ? `Посадить за стол ${selected.number}` : 'Посадить гостей'
      const validParty = Number.isInteger(Number(party.value)) && Number(party.value) >= 1 && Number(party.value) <= 1000
      const reason = quickSeat && !tables.length ? 'Сейчас нет свободных столов. Обновите доступность.'
        : reconcile && visibleSession() && !reconcile.checked ? 'Сверьте компанию перед посадкой.'
        : quickSeat && !validParty ? 'Укажите количество гостей от 1 до 1000.'
        : selected && (!selected.active || (selected.hallId != null && !hall?.active)) ? 'Стол или зал отключён. Выберите другой стол.'
        : (seating || booking) && !selected ? 'Выберите стол для гостей.'
        : !seating && current.rules.guestTableChoice && !selected ? 'Выберите стол. Это требуется при включённом гостевом выборе на схеме.'
        : requiresEnd && !end.value ? 'Укажите согласованное время окончания.'
        : ''
      tableHint.textContent = reason || capacityNotice(selected, Number(party.value))
      tableHint.hidden = !tableHint.textContent
      save.disabled = Boolean(reason || draft.conflict || draft.attempt || busy)
    }
    reconcile?.addEventListener('change', explainTableChoice)
    tableSelect.addEventListener('change', explainTableChoice)
    party.addEventListener('input', explainTableChoice)
    end.addEventListener('input', explainTableChoice)
    revalidateSettings = explainTableChoice
    explainTableChoice()

  }
  function tableCard(table: HallTable, compact = false) {
    if (!state || !begin('operation', table.id, table.seating ? `${table.seating.id}:${table.seating.revision}` : 'empty')) return
    const freshQr = !qrConflict(state, table) && currentQrOrder(state, table)
    form.append(el('h3', { text: `Стол №${table.number} · ${freshQr ? qrOrderLabel : tableStateLabel(table.state)}` }))
    if (!compact) form.append(button('К списку столов', () => cancelWorkForm(table)))
    if (table.reason && !freshQr) form.append(el('p', { text: table.reason }))
    if (access.permissions.includes('BOOKING_MANUAL_CREATE')) {
      form.append(button('Добавить бронь этого стола', () => revealWorkForm(() => bookingForm(table))))
    }
    if (!access.permissions.includes('SEATING_OPERATE')) return
    if (!table.seating && compact) return
    if (!table.seating) { form.append(button('Посадить без брони', () => revealWorkForm(() => bookingForm(table, undefined, true)))); return }
    const seat = table.seating
    if (!compact) browserGuestControl(form, table)
    const end = input('Новое окончание (время заведения)', 'extendEnd', '', 'datetime-local')
    saveButton('Продлить посадку', () => ({ action: 'EXTEND', id: seat.id, revision: seat.revision, localEnd: end.value }))
    const target = select('Новый стол', 'target', state.tables.filter(t => t.active && t.id !== table.id).map(t => [String(t.id), `Стол №${t.number}`]), '')
    saveButton('Пересадить гостей', () => ({ action: 'MOVE', id: seat.id, revision: seat.revision, tableId: Number(target.value) }))
    if (compact) return
    form.append(el('p', { text: 'Освобождение не является оплатой. Активный заказ сначала завершается штатным действием; неоплаченный долг сохраняется.' }))
    form.append(button('Подтвердить освобождение', () => { if (window.confirm('Гости ушли, стол освобождён? Долг останется в учёте.')) void send({ requestId: crypto.randomUUID(), action: 'RELEASE', id: seat.id, revision: seat.revision }) }))
  }
  function planForm(id: number) {
    const hall = state?.halls.find(h => h.id === id)
    if (!hall || !begin('plan', id, String(hall.revision))) return
    if (!state?.imageUploadAvailable) { form.append(el('p', { text: 'Хранилище изображений недоступно.' })); return }

    const file = el('input'); file.type = 'file'; file.accept = 'image/jpeg,image/png,.jpg,.jpeg,.png'
    file.setAttribute('aria-label', 'Изображение плана')
    file.className = 'hall-file'; file.tabIndex = -1
    const preview = el('img', { className: 'hall-plan-preview' }); preview.alt = 'Предпросмотр новой схемы'
    preview.hidden = true
    const prepared = draft.values.uploadedPlanId
    if (filePreviewUrl) {
      preview.src = filePreviewUrl; preview.hidden = false
    } else if (prepared) {
      // After reopening, require choosing and previewing a file again before confirmation.
      delete draft.values.uploadedPlanId; persist()
    }
    const choose = settingsButton(hall.planId ? 'Выбрать изображение' : 'Загрузить изображение', () => file.click())
    choose.classList.replace('button-secondary', 'button-primary')
    const submit = settingsButton('Загрузить выбранный план', () => void upload())
    const cancel = settingsButton('Отмена', () => { if (resetSettingsDraft(false)) render() })
    const actions = el('div', { className: 'hall-actions' })
    append(actions, submit, cancel)
    append(form, choose, file, el('p', { text: 'JPEG, PNG · до 10 МБ' }), preview)
    if (hall.planId) form.append(el('p', { text: 'Замена сбросит расположение столов на схеме и выключит гостевой выбор. Брони, посадки и QR сохранятся.' }))
    form.append(actions)
    submit.hidden = true
    const confirm = settingsButton(hall.planId ? 'Подтвердить новую схему и разместить столы заново' : 'Сохранить изображение', () => {
      if (!draft.values.uploadedPlanId || draft.conflict) return
      void send({ requestId: crypto.randomUUID(), action: 'PLAN', id, revision: hall.revision, planId: draft.values.uploadedPlanId, confirmPlanReplacement: true })
    })
    confirm.classList.replace('button-secondary', 'button-primary')
    form.append(confirm)
    let previewLoaded = false
    function syncUpload() {
      const uncertain = Boolean(draft.values.uploadRequestId)
      const uploadingOrConflict = busy || Boolean(draft.conflict || draft.attempt)
      submit.hidden = !previewLoaded || Boolean(draft.values.uploadedPlanId)
      submit.disabled = uploadingOrConflict
      confirm.hidden = !previewLoaded || !draft.values.uploadedPlanId
      confirm.disabled = uploadingOrConflict
      choose.disabled = uploadingOrConflict || (uncertain && Boolean(file.files?.[0]))
      file.disabled = choose.disabled
      cancel.disabled = busy || uncertain || Boolean(draft.attempt)
    }
    revalidateSettings = syncUpload
    preview.addEventListener('load', () => { previewLoaded = true; syncUpload() })
    preview.addEventListener('error', () => {
      previewLoaded = false; preview.hidden = true; syncUpload()
      status.textContent = 'Не удалось открыть изображение. Выберите файл JPEG или PNG.'
    })
    file.addEventListener('change', () => {
      const selected = file.files?.[0]
      if (!selected) return
      delete draft.values.uploadedPlanId
      draft.values.fileName = selected.name
      persist(); previewLoaded = false; preview.hidden = true
      if (filePreviewUrl) { URL.revokeObjectURL(filePreviewUrl); filePreviewUrl = null }
      if (!['image/jpeg', 'image/png'].includes(selected.type) || !selected.size || selected.size > 10 * 1024 * 1024) {
        file.value = ''; syncUpload()
        status.textContent = 'Выберите изображение JPEG или PNG размером до 10 МБ.'
        return
      }
      filePreviewUrl = URL.createObjectURL(selected)
      preview.src = filePreviewUrl; preview.hidden = false
      if (!draft.conflict) status.replaceChildren()
      syncUpload()
    })
    async function upload() {
      const selected = file.files?.[0]
      if (!selected || !previewLoaded || busy || draft.conflict) return
      const requestId = draft.values.uploadRequestId ?? crypto.randomUUID()
      busy = true; draft.values.uploadRequestId = requestId; persist(); syncUpload()
      status.textContent = 'Загружаем изображение…'
      const result = await requestApi<{ id: string; width: number; height: number }>(backendUrl, `/api/venue/${venueId}/hall/${id}/plans`, {
        method: 'POST', headers: { 'Content-Type': selected.type, 'Idempotency-Key': requestId }, body: selected
      }, seatingDeps)
      if (disposed || revoked) return
      busy = false
      if (!result.ok && (result.error.status === 401 || result.error.status === 403)) {
        status.textContent = result.error.message ?? 'Доступ отозван.'
        revokeAccess(); return
      }
      if (!result.ok) {
        const uncertain = result.error.status === 0 || result.error.status >= 500
        if (!uncertain) delete draft.values.uploadRequestId
        status.textContent = (result.error.message ?? 'Не удалось загрузить. Последняя схема сохранена.') +
          (uncertain ? ' Повторите загрузку этого же файла с прежним ключом.' : '')
      } else {
        delete draft.values.uploadRequestId
        draft.values.uploadedPlanId = result.data.id
        status.replaceChildren()
      }
      persist(); syncUpload()
    }
    if (draft.values.uploadRequestId && !file.files?.[0]) {
      status.textContent = `Результат загрузки неизвестен. Выберите тот же файл${draft.values.fileName ? ` «${draft.values.fileName}»` : ''} и повторите загрузку.`
    }
    syncUpload()
  }
  function restoreForm() {
    if (!state) return
    const table = state.tables.find(t => t.id === draft.selected)
    const booking = state.bookings.find(b => b.id === draft.selected)
    if (draft.form === 'hall') hallForm(draft.selected)
    else if (draft.form === 'table' && table) tableForm(table)
    else if (draft.form === 'operation' && table) tableCard(table)
    else if (draft.form === 'booking') bookingForm(table)
    else if (draft.form === 'seat' && table) bookingForm(table, undefined, true)
    else if (draft.form === 'seat-booking' && booking) bookingForm(undefined, booking, true)
    else if (draft.form === 'assign' && booking) bookingForm(undefined, booking)
    else if (draft.form === 'rules') rulesForm()
  }
  const watchHall = mode === 'work' && !workspace && !focusedAction && access.permissions.includes('ORDER_QUEUE_VIEW')
  const watchTable = workspace?.work === 'table' && access.permissions.includes('ORDER_QUEUE_VIEW')
  const stopUpdates = onServiceChange(watchHall || watchTable ? options.monitor : null, reads.background(() => {
    if (state && !editing() && !root.closest('[inert]')) void load(true)
  }))
  const unsubscribe = watchHall ? options.monitor?.subscribe((snapshot, stale) => {
    if (!currentActor()) return
    orders = !stale && snapshot?.venueId === venueId ? snapshot : null
    showNewPositions()
    const hall = state
    // A first submission can create an order after the hall was opened. Re-read the
    // visit before attributing that order, without disturbing a seating/booking form.
    if (!orders?.orderRevision && !draft.form && loadVersion > 0 && orders?.attention.some(event => {
      if (!tableSend(event)) return false
      if (!hall) return true
      const table = hall.tables.find(item => item.id === event.tableId)
      return !table || currentTableOrder(hall, table) !== event.orderId
    })) void load(Boolean(hall))
  }) : undefined
  const unregisterRecovery = registerVenueRecovery(() => load(false, true))
  void load()
  return () => {
    unregisterRecovery()
    if (focusedAction === 'new') root.classList.remove('hall-manual-screen')
    disposed = true
    unsubscribe?.()
    stopUpdates()
    reads.dispose()
    if (workspace) root.classList.remove('venue-hall-workspace')
    disposeStaffOrder?.()
    disposeVisitBills?.()
    controller.abort()
    planDispose()
    if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl)
    persist()
  }
}

function bounded(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function tableCount(value: number) {
  return `${value} ${plural(value, 'стол', 'стола', 'столов')}`
}
function places(value: number) {
  return `${value} ${plural(value, 'место', 'места', 'мест')}`
}
function plural(value: number, one: string, few: string, many: string) {
  const category = new Intl.PluralRules('ru').select(value)
  return category === 'one' ? one : category === 'few' ? few : many
}

function settingsIcon(name: 'edit' | 'upload' | 'plan') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const path = document.createElementNS(ns, 'path')
  const paths = {
    edit: 'M4 16l-1 5 5-1L20 8l-4-4L4 16Zm9-9 4 4',
    upload: 'M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6M17 5h6m-3-3v6M3 17l5-5 4 4 3-3 5 5M8 8h.01',
    plan: 'm3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2Zm6-2v16m6-14v16'
  }
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', paths[name])
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  path.setAttribute('stroke-width', '1.8')
  svg.append(path)
  return svg
}
