import { hallRead } from '../shared/api/seating'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  venueCancelBooking,
  venueChangeBooking,
  venueConfirmBooking,
  venueGetBookings,
  venueGetBookingThreadReconciliation,
  venueMessageBookingGuest,
  venueNoShowBooking,
  venueSeatBooking
} from '../shared/api/venueApi'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import type { SupportThreadDto } from '../shared/api/supportDtos'
import type { VenueAccessDto, VenueBookingDto } from '../shared/api/venueDtos'
import { createBookingMessageAttempt } from '../shared/bookingMessageAttempt'
import {
  bookingThreadError,
  bookingThreadLoading,
  bookingThreadStates,
  bookingThreadReconciliationChunks,
  reconcileBookingThreadItems,
  type BookingThreadReconciliationState
} from '../shared/bookingThreadReconciliation'
import { bookingDisplayLabel, venueBookingStatusLabel } from '../shared/ui/bookingLabel'
import { append, el, on } from '../shared/ui/dom'
import { showToast } from '../shared/ui/toast'
import { parsePositiveInt } from '../shared/parse'
import './venueRootLists.css'

const queueFilters = {
  active: 'Все активные',
  attention: 'Требуют внимания',
  current: 'Остальные активные',
  unread: 'С непрочитанными',
  history: 'Завершённые'
} as const
type QueueFilter = keyof typeof queueFilters

type VenueBookingsOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  onConversationUnreadChanged?: () => void
}

type VenueBookingsRefs = {
  status: HTMLParagraphElement
  refreshButton: HTMLButtonElement
  addBooking: HTMLAnchorElement
  list: HTMLDivElement
  filter: HTMLSelectElement
}

function buildApiDeps(isDebug: boolean) {
  return { isDebug, getAccessToken, clearSession }
}

function dateInputValue(booking: VenueBookingDto): string {
  return booking.scheduledLocalDate || booking.scheduledAt.slice(0, 10)
}

function timeInputValue(booking: VenueBookingDto): string {
  return booking.scheduledLocalTime || booking.scheduledAt.slice(11, 16)
}

function buildChangeRequest(dateValue: string, timeValue: string) {
  if (!dateValue || !timeValue) {
    return null
  }
  return {
    scheduledLocalDate: dateValue,
    scheduledLocalTime: timeValue
  }
}

function formatBookingTime(booking: VenueBookingDto): string {
  if (booking.scheduledAtDisplay) return booking.scheduledAtDisplay
  const [year, month, day] = dateInputValue(booking).split('-')
  return day ? `${day}.${month}.${year}, ${timeInputValue(booking)}` : booking.scheduledAt
}

function partySizeLabel(value?: number | null): string {
  return value == null ? 'гостей: —' : `гостей: ${value}`
}

function renderApiError(status: HTMLParagraphElement, error: ApiErrorInfo, isDebug: boolean) {
  const code = normalizeErrorCode(error)
  if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
    clearSession()
  }
  status.textContent = isDebug ? `${error.message} (${error.code})` : error.message || 'Не удалось выполнить действие.'
}

function buildDom(root: HTMLDivElement, access: VenueAccessDto, canManage: boolean): VenueBookingsRefs {
  const wrapper = el('div', { className: 'venue-bookings-screen' })
  const header = el('header', { className: 'venue-root-list-header' })
  const title = el('h2', { text: 'Брони' })
  const status = el('p', { className: 'venue-root-list-status', text: 'Загружаем брони…' })
  status.setAttribute('role', 'status')
  const refreshButton = el('button', { className: 'button-secondary venue-home-refresh venue-root-list-refresh' })
  refreshButton.type = 'button'
  refreshButton.setAttribute('aria-label', 'Обновить')
  refreshButton.title = 'Обновить'
  const addBooking = el('a', { className: 'venue-booking-add', text: 'Новая бронь' })
  const actions = el('div', { className: 'venue-root-list-heading' })
  append(actions, title)
  if (access.permissions.includes('BOOKING_MANUAL_CREATE') && access.permissions.includes('TABLE_VIEW')) actions.append(addBooking)
  actions.append(refreshButton)
  const filter = el('select', { className: 'venue-select' })
  filter.setAttribute('aria-label', 'Фильтр броней')
  for (const key of Object.keys(queueFilters) as QueueFilter[]) {
    if (!canManage && (key === 'history' || key === 'unread')) continue
    filter.add(new Option(queueFilters[key], key))
  }
  append(header, actions, filter, status)
  const list = el('div', { className: 'venue-bookings-list' })
  append(wrapper, header, list)
  root.replaceChildren(wrapper)
  return { status, refreshButton, addBooking, list, filter }
}

const reminderStatusLabels: Record<string, string> = {
  PENDING: 'Запланировано',
  QUEUED: 'В очереди на отправку',
  RETRYING: 'Ожидает повторной отправки',
  ACCEPTED: 'Принято Telegram',
  CANCELED: 'Отменено',
  SKIPPED: 'Пропущено по расписанию',
  ENQUEUE_FAILED: 'Ошибка подготовки отправки',
  DELIVERY_FAILED: 'Ошибка отправки',
  UNKNOWN: 'Результат отправки неизвестен'
}

function canConfirm(booking: VenueBookingDto) {
  return booking.status === 'pending' || booking.status === 'changed'
}

function canCancel(booking: VenueBookingDto) {
  return booking.status === 'pending' || booking.status === 'confirmed' || booking.status === 'changed'
}

function canChange(booking: VenueBookingDto) {
  return canCancel(booking)
}

function canMarkArrival(booking: VenueBookingDto) {
  return booking.status === 'confirmed'
}

function overdue(booking: VenueBookingDto, now: number) {
  return booking.status === 'confirmed' && !!booking.arrivalDeadlineAt && Date.parse(booking.arrivalDeadlineAt) < now
}

function bookingStateLabel(booking: VenueBookingDto) {
  if (booking.status === 'canceled') {
    if (booking.canceledByRole === 'GUEST') return 'отменена гостем'
    if (['OWNER', 'MANAGER', 'ADMIN', 'STAFF'].includes(booking.canceledByRole ?? '')) return 'отменена заведением'
  }
  return venueBookingStatusLabel(booking.status)
}

function renderChangeForm(
  booking: VenueBookingDto,
  onChange: (booking: VenueBookingDto, dateValue: string, timeValue: string) => void
): HTMLElement {
  const details = el('details', { className: 'venue-booking-change' })
  const summary = el('summary', { text: 'Перенести бронь' })
  const form = el('div', { className: 'order-actions' })

  const dateInput = document.createElement('input')
  dateInput.setAttribute('aria-label', 'Новая дата брони')
  dateInput.type = 'date'
  dateInput.className = 'venue-input'
  dateInput.value = dateInputValue(booking)

  const timeInput = document.createElement('input')
  timeInput.setAttribute('aria-label', 'Новое время брони')
  timeInput.type = 'time'
  timeInput.className = 'venue-input'
  timeInput.value = timeInputValue(booking)

  const submitButton = el('button', { className: 'button-small', text: 'Перенести' }) as HTMLButtonElement
  submitButton.addEventListener('click', () => onChange(booking, dateInput.value, timeInput.value))

  append(form, dateInput, timeInput, submitButton)
  append(details, summary, form)
  return details
}

function bookingTitle(booking: VenueBookingDto): string {
  return bookingDisplayLabel({
    bookingId: booking.bookingId,
    displayNumber: booking.displayNumber,
    displayLabel: booking.displayLabel,
    scheduledAt: booking.scheduledAt,
    scheduledAtDisplay: formatBookingTime(booking)
  })
}

function normalizedUnreadCount(value?: number | null): number {
  return value != null && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function openBookingMessageModal(
  booking: VenueBookingDto,
  options: {
    backendUrl: string
    venueId: number
    deps: ReturnType<typeof buildApiDeps>
  }
): {
  bookingId: number
  result: Promise<SupportThreadDto | null>
  dispose: () => void
  setReconciliationState: (state: BookingThreadReconciliationState) => void
} {
  const overlay = el('div', { className: 'venue-modal-overlay' })
  const dialog = el('section', { className: 'venue-modal card' })
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-labelledby', 'venue-booking-message-title')

  const title = el('h3', { id: 'venue-booking-message-title', text: 'Сообщение гостю' })
  const helper = el('p', {
    className: 'venue-order-sub',
    text: 'Сообщение придёт гостю в Telegram и появится в переписке.'
  })
  const bookingMeta = el('p', { className: 'venue-order-sub', text: bookingTitle(booking) })
  const error = el('p', { className: 'status', text: '' })
  const textarea = document.createElement('textarea')
  textarea.className = 'venue-textarea venue-booking-message-textarea'
  textarea.placeholder = 'Например: На 19:00 все столы заняты. Можем предложить 20:30?'
  textarea.maxLength = 1000
  textarea.rows = 5

  const actions = el('div', { className: 'order-actions' })
  const submitButton = el('button', { className: 'button-small', text: 'Отправить' }) as HTMLButtonElement
  const cancelButton = el('button', { className: 'button-small button-secondary', text: 'Отмена' }) as HTMLButtonElement
  const messageAttempt = createBookingMessageAttempt()
  let requestController: AbortController | null = null
  let reconciliationState: BookingThreadReconciliationState = {
    status: 'READY_NO_THREAD',
    thread: null
  }
  let settled = false
  let resolveResult: (thread: SupportThreadDto | null) => void = () => undefined
  const result = new Promise<SupportThreadDto | null>((resolve) => {
    resolveResult = resolve
  })

  const setBusy = (busy: boolean) => {
    submitButton.disabled = busy || reconciliationState.status !== 'READY_NO_THREAD'
    cancelButton.disabled = busy
    textarea.disabled = busy || reconciliationState.status !== 'READY_NO_THREAD'
    submitButton.textContent = busy ? 'Отправляем…' : 'Отправить'
  }

  const setReconciliationState = (state: BookingThreadReconciliationState) => {
    reconciliationState = state
    setBusy(requestController !== null)
    if (state.status === 'LOADING') {
      error.textContent = 'Сверяем переписку перед отправкой…'
    } else if (state.status === 'ERROR') {
      error.textContent = 'Не удалось сверить переписку. Обновите её на экране броней; текст сохранён.'
    } else if (state.status === 'READY_WITH_THREAD') {
      error.textContent = 'Найдена существующая переписка. Закройте окно и откройте её из карточки брони.'
    } else {
      error.textContent = ''
    }
  }

  const finish = (thread: SupportThreadDto | null) => {
    if (settled) return
    settled = true
    messageAttempt.invalidate()
    textarea.removeEventListener('input', messageAttempt.invalidate)
    overlay.remove()
    resolveResult(thread)
  }

  const dispose = () => {
    requestController?.abort()
    requestController = null
    finish(null)
  }

  textarea.addEventListener('input', messageAttempt.invalidate)
  submitButton.addEventListener('click', async () => {
    if (settled || requestController || reconciliationState.status !== 'READY_NO_THREAD') return
    const message = textarea.value.trim()
    if (!message) {
      error.textContent = 'Введите сообщение гостю.'
      textarea.focus()
      return
    }
    if (message.length > 1000) {
      error.textContent = 'Сообщение должно быть не длиннее 1000 символов.'
      textarea.focus()
      return
    }
    setBusy(true)
    const controller = new AbortController()
    requestController = controller
    const clientMessageId = messageAttempt.clientMessageIdFor(message, {
      venueId: options.venueId,
      bookingId: booking.bookingId
    })
    const response = await venueMessageBookingGuest(
      options.backendUrl,
      { venueId: options.venueId, bookingId: booking.bookingId, body: { message, clientMessageId } },
      options.deps,
      controller.signal
    )
    if (settled || requestController !== controller) return
    requestController = null
    setBusy(false)
    if (!response.ok) {
      const code = normalizeErrorCode(response.error)
      if (response.error.status === 409 && code === ApiErrorCodes.BOOKING_MESSAGE_IDEMPOTENCY_PAYLOAD_MISMATCH) {
        messageAttempt.invalidate()
        error.textContent = 'Текст сообщения отличается от предыдущей попытки. Проверьте его и отправьте ещё раз.'
      } else {
        renderApiError(error, response.error, options.deps.isDebug)
        error.textContent = `${error.textContent} Текст сохранён: повторите отправку без изменений — дубликат не появится.`
      }
      return
    }
    textarea.value = ''
    finish(response.data.thread)
  })
  cancelButton.addEventListener('click', dispose)
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay && !requestController) {
      dispose()
    }
  })

  append(actions, submitButton, cancelButton)
  append(dialog, title, helper, bookingMeta, textarea, error, actions)
  overlay.appendChild(dialog)
  document.body.appendChild(overlay)
  window.setTimeout(() => {
    if (!settled) textarea.focus()
  }, 0)
  return { bookingId: booking.bookingId, result, dispose, setReconciliationState }
}

function renderBookings(
  list: HTMLDivElement,
  bookings: VenueBookingDto[],
  bookingThreadReconciliation: Map<number, BookingThreadReconciliationState>,
  canManage: boolean,
  canMarkArrivalStatus: boolean,
  hallVenueId: number | null,
  filter: QueueFilter,
  onConfirm: (booking: VenueBookingDto) => void,
  onCancel: (booking: VenueBookingDto) => void,
  onChange: (booking: VenueBookingDto, dateValue: string, timeValue: string) => void,
  onMessage: (booking: VenueBookingDto) => void,
  onOpenThread: (thread: SupportThreadDto) => void,
  onRefreshConversation: () => void,
  onSeat: (booking: VenueBookingDto) => void,
  onNoShow: (booking: VenueBookingDto) => void
) {
  list.replaceChildren()
  bookings.forEach((booking) => {
    const reconciliation = bookingThreadReconciliation.get(booking.bookingId) ?? bookingThreadLoading()
    const thread = reconciliation.status === 'READY_WITH_THREAD' ? reconciliation.thread : null
    const row = el('section', { className: 'card venue-booking-card' })
    row.dataset.bookingId = String(booking.bookingId)
    row.dataset.unreadCount = String(normalizedUnreadCount(thread?.unreadCount))
    row.appendChild(el('h3', { text: bookingTitle(booking) }))
    const unread = normalizedUnreadCount(thread?.unreadCount)
    if (unread > 0) {
      row.appendChild(
        el('span', {
          className: 'menu-item-badge booking-unread-badge',
          text: `Новых сообщений: ${unread}`
        })
      )
    }
    row.appendChild(
      el('p', {
        className: 'venue-order-meta',
        text: `${partySizeLabel(booking.partySize)} · ${bookingStateLabel(booking)}`
      })
    )
    row.appendChild(el('p', { className: 'venue-order-sub', text: `Гость: ${booking.guestDisplayName || 'Гость'}` }))
    if (booking.source === 'STAFF') row.appendChild(el('p', { className: 'venue-order-sub', text: 'Создана сотрудником · гость без Telegram' }))
    const tableLabel = booking.tableId ? `Стол №${booking.tableNumber ?? '—'}`
      : booking.status === 'confirmed' ? 'Бронь без конкретного стола' : 'Стол не назначен'
    row.append(el('p', { className: 'venue-order-sub', text: tableLabel }))
    if (hallVenueId != null && canCancel(booking)) {
      const url = `#/hall?bookingId=${booking.bookingId}&bookingVenue=${hallVenueId}&queue=${filter}`
      if (canManage) {
        const link = el('a', { className: 'button-small button-secondary venue-booking-link', text: booking.tableId ? 'Изменить стол' : 'Назначить стол' })
        link.href = `${url}&bookingAction=assign`
        row.append(link)
      }
    }
    if (booking.agreedEndAtDisplay) row.appendChild(el('p', { className: 'venue-order-sub', text: `Согласовано до: ${booking.agreedEndAtDisplay}` }))
    if (booking.serviceDate) {
      row.appendChild(el('p', { className: 'venue-order-sub', text: `Смена: ${booking.serviceDate}` }))
    }
    if (canCancel(booking) && booking.arrivalDeadlineAtDisplay) {
      row.appendChild(el('p', { className: 'venue-order-sub', text: `Держим до: ${booking.arrivalDeadlineAtDisplay}` }))
    }
    if (overdue(booking, Date.now())) row.append(el('p', { className: 'venue-booking-attention', text: 'Время удержания прошло' }))
    if (booking.comment) {
      row.appendChild(el('p', { className: 'venue-order-sub', text: booking.comment }))
    }
    if (booking.status.toLowerCase() === 'changed') {
      row.appendChild(el('p', { className: 'venue-order-sub', text: `Новое время: ${formatBookingTime(booking)}` }))
    }
    const guestConfirmationAt = booking.lastGuestConfirmationAt?.trim()
    if (guestConfirmationAt) {
      row.appendChild(
        el('p', {
          className: 'venue-order-sub',
          text: `Гость подтвердил визит: ${guestConfirmationAt}`
        })
      )
    }
    if (booking.reminderHistory?.length) {
      if (!guestConfirmationAt && (booking.status === 'confirmed' || booking.status === 'changed')) {
        row.appendChild(el('p', { className: 'venue-order-sub', text: 'Гость пока не подтвердил визит.' }))
      }
      const history = el('details', { className: 'venue-order-sub' })
      const current = booking.reminderHistory.find(event => event.current)
      const summary = current ? reminderStatusLabels[current.status] ?? 'Статус неизвестен' : 'Нет для текущего времени'
      history.appendChild(el('summary', { text: `Напоминание: ${summary}` }))
      const events = el('ul')
      for (const event of booking.reminderHistory) {
        const at = event.processedAtDisplay ?? event.scheduledForDisplay
        const label = reminderStatusLabels[event.status] ?? 'Статус неизвестен'
        events.appendChild(el('li', { text: `${label} · ${at}${event.current ? '' : ' · прежнее напоминание'}` }))
      }
      history.appendChild(events)
      row.appendChild(history)
    }
    if (reconciliation.status === 'READY_WITH_THREAD') {
      row.appendChild(el('p', { className: 'venue-order-sub', text: 'Есть переписка с гостем.' }))
    } else if (canManage && booking.source !== 'STAFF' && reconciliation.status === 'LOADING') {
      row.appendChild(el('p', { className: 'venue-order-sub', text: 'Сверяем переписку…' }))
    } else if (canManage && booking.source !== 'STAFF' && reconciliation.status === 'ERROR') {
      row.appendChild(el('p', { className: 'status', text: 'Не удалось сверить переписку этой брони.' }))
    }
    const actions = el('div', { className: 'order-actions' })
    if (canManage && canConfirm(booking)) {
      const confirmButton = el('button', { className: 'button-small', text: 'Подтвердить бронь' }) as HTMLButtonElement
      confirmButton.addEventListener('click', () => onConfirm(booking))
      actions.appendChild(confirmButton)
    }
    if (canManage && canCancel(booking)) {
      const cancelButton = el('button', { className: 'button-small button-secondary', text: 'Отменить' }) as HTMLButtonElement
      cancelButton.addEventListener('click', () => onCancel(booking))
      actions.appendChild(cancelButton)
    }
    if (canManage && booking.source !== 'STAFF' &&
      (reconciliation.status === 'READY_WITH_THREAD' || (canCancel(booking) && reconciliation.status === 'READY_NO_THREAD'))) {
      const messageButton = el('button', {
        className: 'button-small button-secondary',
        text: thread ? 'Открыть переписку' : 'Написать гостю'
      }) as HTMLButtonElement
      messageButton.addEventListener('click', () => {
        if (thread) {
          onOpenThread(thread)
        } else {
          onMessage(booking)
        }
      })
      actions.appendChild(messageButton)
    } else if (canManage && booking.source !== 'STAFF' && reconciliation.status === 'ERROR') {
      const refreshConversationButton = el('button', {
        className: 'button-small button-secondary',
        text: 'Обновить переписку'
      }) as HTMLButtonElement
      refreshConversationButton.addEventListener('click', onRefreshConversation)
      actions.appendChild(refreshConversationButton)
    }
    if (canMarkArrivalStatus && canMarkArrival(booking)) {
      const seatButton = el('button', { className: 'button-small', text: 'Гости пришли' })
      seatButton.addEventListener('click', () => onSeat(booking))
      actions.appendChild(seatButton)
      const noShowButton = el('button', { className: 'button-small button-secondary', text: 'Не пришёл' }) as HTMLButtonElement
      noShowButton.addEventListener('click', () => onNoShow(booking))
      actions.appendChild(noShowButton)
    }
    if (actions.childElementCount > 0) {
      row.appendChild(actions)
    }
    if (canManage && canChange(booking)) {
      row.appendChild(renderChangeForm(booking, onChange))
    }
    list.appendChild(row)
  })
}

export function renderVenueBookingsScreen(options: VenueBookingsOptions) {
  const { root, backendUrl, isDebug, venueId, access, onConversationUnreadChanged } = options
  if (!root) return () => undefined

  const canManage = access.permissions.includes('BOOKING_MANAGE')
  const refs = buildDom(root, access, canManage)
  const deps = buildApiDeps(isDebug)
  const disposables: Array<() => void> = []
  let disposed = false
  let isLoading = false
  const readRouteTarget = () => {
    const query = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
    const scopedVenue = parsePositiveInt(query.get('bookingVenue'))
    return scopedVenue == null || scopedVenue === venueId ? parsePositiveInt(query.get('bookingId')) : null
  }
  let routeTargetId = readRouteTarget()
  let targetId = routeTargetId
  let highlightedTarget: number | null = null
  const returnFilter = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('queue') as QueueFilter | null
  let filter: QueueFilter = returnFilter && Array.from(refs.filter.options).some(option => option.value === returnFilter)
    ? returnFilter
    : 'active'
  refs.filter.value = filter
  refs.addBooking.href = `#/hall?addBooking=1&bookingVenue=${venueId}&queue=${filter}`
  let abortController: AbortController | null = null
  let bookingMessageModal: ReturnType<typeof openBookingMessageModal> | null = null
  let currentBookings: VenueBookingDto[] = []
  let guestTableChoice = false
  let bookingThreadReconciliation = new Map<number, BookingThreadReconciliationState>()
  const canMarkArrivalStatus = access.permissions.includes('BOOKING_ARRIVAL_UPDATE')
  const hallVenueId = access.permissions.includes('TABLE_VIEW') ? venueId : null

  const setLoading = (loading: boolean) => {
    isLoading = loading
    refs.refreshButton.disabled = loading
    refs.filter.disabled = loading
    refs.refreshButton.setAttribute('aria-busy', String(loading))
  }

  const renderCurrentBookings = () => {
    refs.filter.value = filter
    refs.addBooking.href = `#/hall?addBooking=1&bookingVenue=${venueId}&queue=${filter}`
    refs.list.replaceChildren()
    const now = Date.now()
    const unread = (booking: VenueBookingDto) => {
      const state = bookingThreadReconciliation.get(booking.bookingId)
      return state?.status === 'READY_WITH_THREAD' ? normalizedUnreadCount(state.thread.unreadCount) : 0
    }
    const needsAttention = (booking: VenueBookingDto) => canConfirm(booking) || overdue(booking, now) || unread(booking) > 0
    const renderGroup = (list: HTMLDivElement, bookings: VenueBookingDto[]) => renderBookings(
      list,
      bookings,
      bookingThreadReconciliation,
      canManage,
      canMarkArrivalStatus,
      hallVenueId,
      filter,
      (booking) => void confirmBooking(booking),
      (booking) => void cancelBooking(booking),
      (booking, dateValue, timeValue) => void changeBooking(booking, dateValue, timeValue),
      (booking) => void messageBookingGuest(booking),
      (thread) => openThread(thread),
      () => void loadBookings(),
      (booking) => void seatBooking(booking),
      (booking) => void noShowBooking(booking)
    )
    const groups: Array<[string, VenueBookingDto[]]> = []
    if (filter === 'active' || filter === 'attention') groups.push([queueFilters.attention, currentBookings.filter(needsAttention)])
    if (filter === 'active' || filter === 'current') groups.push([queueFilters.current, currentBookings.filter(booking => !needsAttention(booking))])
    if (filter === 'unread') groups.push([queueFilters.unread, currentBookings.filter(booking => unread(booking) > 0)])
    if (filter === 'history') groups.push(['Последние завершённые брони', currentBookings])
    const targetBooking = currentBookings.find(booking => booking.bookingId === targetId)
    if (targetBooking && !groups.some(([, items]) => items.includes(targetBooking))) {
      groups.unshift(['Открытая бронь', [targetBooking]])
    }
    for (const [title, bookings] of groups) {
      if (!bookings.length) continue
      const section = el('section', { className: 'venue-booking-group' })
      const list = el('div', { className: 'venue-booking-group-list' })
      append(section, el('h3', { text: title }), list)
      renderGroup(list, bookings)
      refs.list.append(section)
    }
    if (!refs.list.childElementCount) {
      const emptyText = filter === 'active' ? 'Активных броней пока нет.'
        : filter === 'unread' ? 'Нет броней с непрочитанными сообщениями.'
          : filter === 'history' ? 'Завершённых броней пока нет.' : 'В этом разделе пока нет броней.'
      const unreadUnknown = filter === 'unread' && [...bookingThreadReconciliation.values()].some(state => state.status === 'ERROR' || state.status === 'LOADING')
      refs.list.append(el('p', { className: 'card venue-empty', text: unreadUnknown ? 'Список непрочитанных пока недоступен.' : emptyText }))
    }
    if (targetId != null) {
      const target = refs.list.querySelector<HTMLElement>(`[data-booking-id="${targetId}"]`)
      if (target) {
        target.dataset.highlighted = 'true'; target.classList.add('order-send-highlight')
        if (highlightedTarget !== targetId) {
          highlightedTarget = targetId
          target.scrollIntoView({ block: 'start' })
        }
      }
    }
  }

  const loadBookings = async () => {
    if (isLoading) return
    const nextTargetId = readRouteTarget()
    if (nextTargetId !== routeTargetId) {
      routeTargetId = nextTargetId
      targetId = nextTargetId
      highlightedTarget = null
      if (targetId != null) {
        if (filter === 'history') currentBookings = []
        filter = 'active'
      }
    }
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    refs.refreshButton.setAttribute('aria-label', 'Обновить')
    refs.refreshButton.title = 'Обновить'
    refs.status.textContent = 'Загружаем брони…'
    bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'LOADING')
    bookingMessageModal?.setReconciliationState(bookingThreadLoading())
    if (currentBookings.length) renderCurrentBookings()
    let result = await venueGetBookings(backendUrl, { venueId, view: filter === 'history' ? 'history' : undefined }, deps, controller.signal)
    if (disposed || abortController !== controller) return
    let targetMessage = ''
    if (result.ok && targetId != null && !result.data.items.some(booking => booking.bookingId === targetId)) {
      const exact = await venueGetBookings(backendUrl, { venueId, bookingId: targetId }, deps, controller.signal)
      if (disposed || abortController !== controller) return
      if (!exact.ok && (exact.error.status === 401 || exact.error.status === 403)) {
        result = exact
      } else {
        const booking = exact.ok ? exact.data.items.find(item => item.bookingId === targetId) : undefined
        if (booking && (canManage || canCancel(booking))) {
          if (!canCancel(booking) && filter !== 'history') {
            filter = 'history'
            result = await venueGetBookings(backendUrl, { venueId, view: 'history' }, deps, controller.signal)
            if (disposed || abortController !== controller) return
          }
          if (result.ok && !result.data.items.some(item => item.bookingId === booking.bookingId)) {
            result = { ...result, data: { items: [booking, ...result.data.items] } }
          }
        } else {
          targetMessage = 'Эта бронь недоступна. Показан список доступных броней.'
        }
      }
    }
    if (!result.ok) {
      abortController = null
      setLoading(false)
      if (result.error.status === 401 || result.error.status === 403) {
        currentBookings = []; highlightedTarget = null; refs.list.replaceChildren()
      }
      bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'ERROR')
      bookingMessageModal?.setReconciliationState(bookingThreadError())
      if (currentBookings.length) renderCurrentBookings()
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    guestTableChoice = result.data.guestTableChoice === true
    currentBookings = result.data.items
    if (canManage) {
      bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'LOADING')
      renderCurrentBookings()
      try {
        const bookingIds = currentBookings.map((booking) => booking.bookingId)
        const reconciled = new Map<number, BookingThreadReconciliationState>()
        const reconciledThreadIds = new Set<number>()
        for (const bookingIdChunk of bookingThreadReconciliationChunks(bookingIds)) {
          const reconciliationResult = await venueGetBookingThreadReconciliation(
            backendUrl,
            { venueId, bookingIds: bookingIdChunk },
            deps,
            controller.signal
          )
          if (disposed || abortController !== controller) return
          if (!reconciliationResult.ok) {
            if (reconciliationResult.error.status === 401 || reconciliationResult.error.status === 403) {
              currentBookings = []; highlightedTarget = null; refs.list.replaceChildren()
              bookingMessageModal?.dispose(); bookingMessageModal = null
              abortController = null; setLoading(false)
              renderApiError(refs.status, reconciliationResult.error, isDebug)
              return
            }
            throw new Error('Booking thread reconciliation request failed')
          }
          const chunkReconciliation = reconcileBookingThreadItems(
            bookingIdChunk,
            reconciliationResult.data.items
          )
          chunkReconciliation.forEach((state, bookingId) => {
            if (state.status === 'READY_WITH_THREAD') {
              if (reconciledThreadIds.has(state.thread.threadId)) {
                throw new Error('Duplicate booking thread across reconciliation chunks')
              }
              reconciledThreadIds.add(state.thread.threadId)
            }
            reconciled.set(bookingId, state)
          })
        }
        reconciled.forEach((state) => {
          if (state.status === 'READY_WITH_THREAD' && state.thread.venueId !== venueId) {
            throw new Error('Booking thread venue mismatch')
          }
        })
        bookingThreadReconciliation = reconciled
      } catch {
        abortController = null
        setLoading(false)
        bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'ERROR')
        bookingMessageModal?.setReconciliationState(bookingThreadError())
        refs.status.textContent = 'Не удалось достоверно сверить переписку. Отправка сообщений заблокирована. Обновите список броней.'
        refs.refreshButton.setAttribute('aria-label', 'Обновить переписку')
        refs.refreshButton.title = 'Обновить переписку'
        renderCurrentBookings()
        return
      }
      if (bookingMessageModal) {
        bookingMessageModal.setReconciliationState(
          bookingThreadReconciliation.get(bookingMessageModal.bookingId) ?? bookingThreadError()
        )
      }
    }
    abortController = null
    setLoading(false)
    refs.status.textContent = targetMessage
    renderCurrentBookings()
    onConversationUnreadChanged?.()
  }

  const confirmBooking = async (booking: VenueBookingDto) => {
    if (isLoading || !canManage) return
    if (guestTableChoice && !booking.tableId && hallVenueId != null) {
      window.location.hash = `#/hall?bookingId=${booking.bookingId}&bookingVenue=${venueId}&queue=${filter}&bookingAction=confirm`
      return
    }
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await venueConfirmBooking(backendUrl, { venueId, bookingId: booking.bookingId }, deps, controller.signal)
    if (disposed || abortController !== controller) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    showToast('Бронь подтверждена')
    await loadBookings()
  }

  const cancelBooking = async (booking: VenueBookingDto) => {
    if (isLoading || !canManage) return
    const reasonInput = window.prompt('Причина отмены для гостя. Можно оставить пустым.', '')
    if (reasonInput === null) return
    const reasonText = reasonInput.trim()
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await venueCancelBooking(
      backendUrl,
      {
        venueId,
        bookingId: booking.bookingId,
        body: { reasonText: reasonText || null }
      },
      deps,
      controller.signal
    )
    if (disposed || abortController !== controller) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    showToast('Бронь отменена')
    await loadBookings()
  }

  const changeBooking = async (booking: VenueBookingDto, dateValue: string, timeValue: string) => {
    if (isLoading || !canManage) return
    const request = buildChangeRequest(dateValue, timeValue)
    if (!request) {
      refs.status.textContent = 'Выберите дату и время.'
      return
    }
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await venueChangeBooking(
      backendUrl,
      { venueId, bookingId: booking.bookingId, body: request },
      deps,
      controller.signal
    )
    if (disposed || abortController !== controller) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    showToast('Бронь перенесена')
    await loadBookings()
  }

  const messageBookingGuest = async (booking: VenueBookingDto) => {
    if (isLoading || !canManage) return
    if (bookingThreadReconciliation.get(booking.bookingId)?.status !== 'READY_NO_THREAD') return
    bookingMessageModal?.dispose()
    const modal = openBookingMessageModal(booking, { backendUrl, venueId, deps })
    bookingMessageModal = modal
    const thread = await modal.result
    if (bookingMessageModal === modal) {
      bookingMessageModal = null
    }
    if (!thread || disposed) return
    bookingThreadReconciliation.set(booking.bookingId, { status: 'READY_WITH_THREAD', thread })
    refs.status.textContent = 'Сообщение отправлено гостю.'
    renderCurrentBookings()
    showToast('Сообщение отправлено гостю.')
  }

  const openThread = (thread: SupportThreadDto) => {
    const queue = filter === 'active' ? '' : `&queue=${filter}`
    window.location.hash = `#/messages?threadId=${thread.threadId}&bookingId=${thread.bookingId}&bookingVenue=${venueId}${queue}`
  }

  const seatBooking = async (booking: VenueBookingDto) => {
    if (isLoading || !canMarkArrivalStatus) return
    if (booking.tableId && hallVenueId != null) {
      window.location.hash = `#/hall?bookingId=${booking.bookingId}&bookingVenue=${venueId}&queue=${filter}&bookingAction=seat`
      return
    }
    const confirmed = window.confirm('Отметить, что гость пришёл?')
    if (!confirmed) return
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await venueSeatBooking(backendUrl, { venueId, bookingId: booking.bookingId }, deps, controller.signal)
    if (disposed || abortController !== controller) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      if (hallVenueId == null || ![0, 404].includes(result.error.status) && result.error.status < 500) {
        renderApiError(refs.status, result.error, isDebug)
        return
      }
      abortController = controller
      setLoading(true)
      const observed = await hallRead(backendUrl, venueId, controller.signal)
      if (disposed || abortController !== controller) return
      abortController = null
      setLoading(false)
      if (!observed.ok || !observed.data.visits?.some(visit => visit.bookingId === booking.bookingId)) {
        renderApiError(refs.status, result.error, isDebug)
        return
      }
    }
    showToast('Приход отмечен')
    if (hallVenueId != null) {
      window.location.hash = `#/hall?visitBookingId=${booking.bookingId}&bookingVenue=${venueId}&queue=${filter}`
    } else await loadBookings()
  }

  const noShowBooking = async (booking: VenueBookingDto) => {
    if (isLoading || !canMarkArrivalStatus) return
    const confirmed = window.confirm('Отметить неявку гостя?')
    if (!confirmed) return
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await venueNoShowBooking(backendUrl, { venueId, bookingId: booking.bookingId }, deps, controller.signal)
    if (disposed || abortController !== controller) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    showToast('Неявка отмечена')
    await loadBookings()
  }

  disposables.push(on(refs.refreshButton, 'click', () => void loadBookings()))
  disposables.push(on(refs.filter, 'change', () => {
    const next = refs.filter.value as QueueFilter
    if (filter === next || isLoading) return
    const changeView = (filter === 'history') !== (next === 'history')
    filter = next
    targetId = null
    if (changeView) {
      currentBookings = []
      refs.list.replaceChildren()
      void loadBookings()
    } else renderCurrentBookings()
  }))
  void loadBookings()

  return () => {
    disposed = true
    abortController?.abort()
    bookingMessageModal?.dispose()
    bookingMessageModal = null
    disposables.forEach((dispose) => dispose())
  }
}
