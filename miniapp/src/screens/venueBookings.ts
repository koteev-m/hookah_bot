import { watchActiveBooking } from '../shared/bookingRefresh'
import { registerVenueRecovery } from '../shared/venueRecovery'
import { guestCount } from '../shared/ui/guestCount'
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
import type {
  VenueAccessDto, VenueBookingDto, VenueBookingOutcome, VenueBookingQueuePage, VenueBookingSection
} from '../shared/api/venueDtos'
import { createBookingMessageAttempt } from '../shared/bookingMessageAttempt'
import {
  bookingThreadError,
  bookingThreadLoading,
  bookingThreadStates,
  bookingThreadReconciliationChunks,
  reconcileBookingThreadItems,
  verifiedUnreadCount,
  type BookingThreadReconciliationState
} from '../shared/bookingThreadReconciliation'
import { bookingDisplayLabel, venueBookingStatusLabel } from '../shared/ui/bookingLabel'
import { append, el, on } from '../shared/ui/dom'
import { showToast } from '../shared/ui/toast'
import { parsePositiveInt } from '../shared/parse'
import {
  bookingDateHeading, bookingOutcomes, bookingQueueContext, bookingSections, bookingVisitHref, nextBookingDate,
  readBookingQueue, sectionForBooking
} from './venueBookingQueue'
import './venueRootLists.css'
import './venueBookingQueue.css'

const savedBookingScroll = new Map<string, number>()

type ChangeDraft = { date: string; time: string; open: boolean }

type VenueBookingsOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  userId?: number | null
  access: VenueAccessDto
  onConversationUnreadChanged?: () => void
}

type VenueBookingsRefs = {
  status: HTMLParagraphElement
  refreshButton: HTMLButtonElement
  addBooking: HTMLAnchorElement
  list: HTMLDivElement
  tabs: Map<VenueBookingSection, HTMLButtonElement>
  requestCount: HTMLSpanElement
  dateChoice: HTMLSelectElement
  date: HTMLInputElement
  outcome: HTMLSelectElement
  unread: HTMLInputElement
  more: HTMLButtonElement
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

function renderApiError(status: HTMLParagraphElement, error: ApiErrorInfo, isDebug: boolean) {
  const code = normalizeErrorCode(error)
  if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
    clearSession(undefined, 'venue')
  }
  status.textContent = isDebug ? `${error.message} (${error.code})` : error.message || 'Не удалось выполнить действие.'
}

function bookingMessageIcon() {
  const icon = el('span', { className: 'venue-event-icon' })
  icon.setAttribute('aria-hidden', 'true')
  return icon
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
  const sections = el('div', { className: 'venue-booking-sections' })
  sections.setAttribute('role', 'group')
  sections.setAttribute('aria-label', 'Разделы броней')
  const tabs = new Map<VenueBookingSection, HTMLButtonElement>()
  const requestCount = el('span', { className: 'venue-booking-tab-count' })
  requestCount.setAttribute('aria-hidden', 'true')
  requestCount.hidden = true
  for (const section of Object.keys(bookingSections) as VenueBookingSection[]) {
    if (!canManage && section === 'history') continue
    const button = el('button', { text: bookingSections[section] })
    button.type = 'button'
    if (section === 'requests') button.append(requestCount)
    tabs.set(section, button)
    sections.append(button)
  }

  const filters = el('div', { className: 'venue-booking-tools' })
  const dateChoice = el('select', { className: 'venue-select' })
  dateChoice.setAttribute('aria-label', 'Дата посещения')
  for (const [value, label] of [['all', 'Все даты'], ['today', 'Сегодня'], ['tomorrow', 'Завтра'], ['custom', 'Выбрать дату']]) {
    dateChoice.add(new Option(label, value))
  }
  const date = el('input', { className: 'venue-input' })
  date.type = 'date'
  date.lang = 'ru'
  date.setAttribute('aria-label', 'Конкретная дата посещения')
  const outcome = el('select', { className: 'venue-select' })
  outcome.setAttribute('aria-label', 'Исход брони')
  outcome.add(new Option('Все исходы', ''))
  for (const [value, label] of Object.entries(bookingOutcomes)) outcome.add(new Option(label, value))
  const unread = el('input')
  unread.type = 'checkbox'
  const unreadLabel = el('label', { className: 'venue-booking-unread-filter' })
  const unreadControl = el('span', { className: 'venue-booking-unread-control' })
  unreadControl.dataset.eventType = 'messages'
  unreadControl.append(bookingMessageIcon(), 'Непрочитанные')
  unreadLabel.append(unread, unreadControl)
  append(filters, dateChoice, date, outcome)
  if (canManage) filters.append(unreadLabel)
  const more = el('button', { className: 'button-secondary venue-booking-queue-more', text: 'Показать ещё' })
  more.type = 'button'
  more.hidden = true
  append(header, actions, sections, filters, status)
  const list = el('div', { className: 'venue-bookings-list' })
  append(wrapper, header, list, more)
  root.replaceChildren(wrapper)
  return { status, refreshButton, addBooking, list, tabs, requestCount, dateChoice, date, outcome, unread, more }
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

// Patch the siblings of the live editor and its ancestors without detaching the native input.
function replaceAroundEditor(parent: Element, nextParent: Element, editor: Element, nextEditor: Element) {
  let live = editor
  let next = nextEditor
  while (live.parentElement && next.parentElement) {
    const liveParent = live.parentElement
    const replacement = next.parentElement
    for (const child of Array.from(liveParent.children)) {
      if (child !== live) child.remove()
    }
    let anchor: Element | null = live
    for (const child of Array.from(replacement.children)) {
      if (child === next) anchor = null
      else liveParent.insertBefore(child, anchor)
    }
    if (liveParent === parent || replacement === nextParent) break
    live = liveParent
    next = replacement
  }
}

function renderChangeForm(
  booking: VenueBookingDto,
  onChange: (booking: VenueBookingDto, dateValue: string, timeValue: string) => void,
  drafts: Map<number, ChangeDraft>
): HTMLElement {
  const details = el('details', { className: 'venue-booking-change' })
  const draft = drafts.get(booking.bookingId)
  details.open = draft?.open ?? false
  const summary = el('summary', { text: booking.status === 'pending' ? 'Предложить другое время' : 'Перенести бронь' })
  const form = el('div', { className: 'order-actions' })

  const dateInput = document.createElement('input')
  dateInput.setAttribute('aria-label', 'Новая дата брони')
  dateInput.type = 'date'
  dateInput.className = 'venue-input'
  dateInput.value = draft?.date ?? dateInputValue(booking)

  const timeInput = document.createElement('input')
  timeInput.setAttribute('aria-label', 'Новое время брони')
  timeInput.type = 'time'
  timeInput.className = 'venue-input'
  timeInput.value = draft?.time ?? timeInputValue(booking)
  const saveDraft = () => drafts.set(booking.bookingId, { date: dateInput.value, time: timeInput.value, open: details.open })
  dateInput.addEventListener('input', saveDraft)
  timeInput.addEventListener('input', saveDraft)
  details.addEventListener('toggle', () => { if (details.isConnected) saveDraft() })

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

function openBookingMessageModal(
  booking: VenueBookingDto,
  options: {
    backendUrl: string
    venueId: number
    deps: ReturnType<typeof buildApiDeps>
    onIdentityMismatch: () => void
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
    const thread = response.data.thread
    if (thread?.threadType !== 'BOOKING_THREAD' || thread.bookingId !== booking.bookingId ||
      thread.venueId !== options.venueId || !Number.isSafeInteger(thread.threadId) || thread.threadId <= 0) {
      setReconciliationState(bookingThreadError())
      error.textContent = 'Не удалось подтвердить отправку по этой брони. Закройте окно и обновите переписку перед повтором.'
      options.onIdentityMismatch()
      return
    }
    textarea.value = ''
    finish(thread)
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
  queueContext: string,
  homeContext: string,
  asOf: number,
  openId: number | null,
  changeDrafts: Map<number, ChangeDraft>,
  onToggle: (bookingId: number | null) => void,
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
    const shell = el('details', { className: 'venue-booking-card venue-booking-queue-row' })
    shell.dataset.bookingId = String(booking.bookingId)
    shell.dataset.bookingSchedule = JSON.stringify([booking.status, booking.scheduledAt, booking.tableId, booking.agreedEndAtDisplay])
    const unread = reconciliation.status === 'READY_NO_THREAD' ? 0 : verifiedUnreadCount(thread?.unreadCount)
    if (unread != null) {
      shell.dataset.unreadCount = String(unread)
    }
    shell.open = booking.bookingId === openId
    const summary = el('summary')
    const clock = el('time', { className: 'venue-booking-row-time', text: timeInputValue(booking) })
    clock.dateTime = booking.scheduledAt
    const copy = el('span', { className: 'venue-booking-row-copy' })
    const guest = booking.guestDisplayName || 'Гость'
    const table = booking.tableId && booking.tableNumber != null ? `Стол №${booking.tableNumber}`
      : booking.tableId ? 'Стол назначен' : 'Без стола'
    const identity = booking.displayNumber ? `Бронь №${booking.displayNumber}` : `Бронь #${booking.bookingId}`
    const date = sectionForBooking(booking) === 'history' ? ` · ${dateInputValue(booking).split('-').reverse().join('.')}` : ''
    const title = bookingTitle(booking)
    if (shell.open) summary.setAttribute('aria-description', title)
    const count = booking.partySize == null ? 'гостей: —' : guestCount(booking.partySize)
    const meta = el('span', { className: 'venue-booking-row-meta', text: table })
    meta.append(el('span', { className: 'venue-booking-collapsed', text: ` · ${identity}${date}` }))
    if (sectionForBooking(booking) !== 'history') {
      meta.append(el('span', { className: 'venue-order-meta', text: ` · ${bookingStateLabel(booking)}` }))
    }
    if (clock.textContent && title.includes(clock.textContent)) clock.classList.add('venue-booking-collapsed')
    append(copy, el('span', { text: `${guest} · ${count}` }), meta)
    if (unread != null && unread > 0) {
      const badge = el('span', { className: 'venue-booking-row-unread booking-unread-badge' })
      badge.dataset.eventType = 'messages'
      badge.setAttribute('role', 'img')
      badge.setAttribute('aria-label', `Новых сообщений: ${unread}`)
      append(badge, bookingMessageIcon(), el('span', { text: String(unread) }))
      summary.classList.add('venue-booking-summary-unread')
      summary.append(badge)
    }
    if (overdue(booking, asOf)) copy.append(el('span', { className: 'venue-booking-row-warning', text: 'Время удержания прошло' }))
    if (sectionForBooking(booking) === 'history') {
      const status = el('span', { className: 'venue-booking-row-outcome', text: bookingStateLabel(booking) })
      status.dataset.outcome = booking.status
      copy.append(status)
    }
    summary.prepend(clock, copy)
    const row = el('div', { className: 'venue-booking-queue-details' })
    append(shell, summary, row)
    shell.addEventListener('toggle', () => {
      if (!shell.isConnected) return
      if (shell.open) summary.setAttribute('aria-description', title)
      else summary.removeAttribute('aria-description')
      if (shell.open) {
        shell.closest('.venue-bookings-list')?.querySelectorAll<HTMLDetailsElement>('.venue-booking-queue-row[open]').forEach(other => {
          if (other !== shell) other.open = false
        })
        onToggle(booking.bookingId)
      } else if (!shell.closest('.venue-bookings-list')?.querySelector('.venue-booking-queue-row[open]')) {
        onToggle(null)
      }
    })
    row.appendChild(el('h3', { text: title }))
    if (booking.source === 'STAFF') row.appendChild(el('p', { className: 'venue-order-sub', text: 'Создана сотрудником · гость без Telegram' }))
    if (hallVenueId != null && canManage && booking.status === 'seated') {
      const visit = el('a', { className: 'button-small button-secondary venue-booking-link', text: 'Найти посещение в зале' })
      visit.href = bookingVisitHref(hallVenueId, booking.bookingId, queueContext, !!homeContext, canManage)
      row.append(visit)
    }
    if (hallVenueId != null && canCancel(booking)) {
      const url = `#/hall?bookingId=${booking.bookingId}&bookingVenue=${hallVenueId}&queue=${encodeURIComponent(queueContext)}${homeContext}`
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
    if (booking.cancelReason) row.append(el('p', { className: 'venue-order-sub', text: `Причина отмены: ${booking.cancelReason}` }))
    if (booking.comment) {
      row.appendChild(el('p', { className: 'venue-order-sub', text: booking.comment }))
    }
    if (booking.status.toLowerCase() === 'changed' && !title.includes(formatBookingTime(booking))) {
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
      if (unread == null || !canManage || booking.source === 'STAFF') {
        const text = unread == null ? 'Есть переписка с гостем. Число непрочитанных неизвестно.' : 'Есть переписка с гостем.'
        row.appendChild(el('p', { className: 'venue-order-sub', text }))
      }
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
      if (booking.tableId && hallVenueId != null) seatButton.dataset.openArrival = 'true'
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
      row.appendChild(renderChangeForm(booking, onChange, changeDrafts))
    }
    list.appendChild(shell)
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
  const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
  const initialVenue = parsePositiveInt(params.get('bookingVenue'))
  const scoped = initialVenue == null || initialVenue === venueId
  const homeContext = scoped && parsePositiveInt(params.get('homeVenue')) === venueId ? `&bookingHomeVenue=${venueId}` : ''
  const readRouteTarget = (query: URLSearchParams) => {
    const requestedVenue = parsePositiveInt(query.get('bookingVenue'))
    return requestedVenue == null || requestedVenue === venueId ? parsePositiveInt(query.get('bookingId')) : null
  }
  let routeTarget = readRouteTarget(params)
  let targetId = routeTarget
  let openId = targetId
  let highlight = targetId != null
  const queue = readBookingQueue(scoped ? params.get('queue') : null, canManage)
  let hasDateInput = false
  let abortController: AbortController | null = null
  let bookingMessageModal: ReturnType<typeof openBookingMessageModal> | null = null
  let currentBookings: VenueBookingDto[] = []
  let pinned: VenueBookingDto | null = null
  let page: VenueBookingQueuePage | null = null
  let venueToday: string | undefined
  let guestTableChoice = false
  let freshCount: number | null = null
  let staleTimer: number | undefined
  let firstPage = ''
  let refreshRead: AbortController | undefined
  let loaded = false
  const changeDrafts = new Map<number, ChangeDraft>()
  let bookingThreadReconciliation = new Map<number, BookingThreadReconciliationState>()
  const canMarkArrivalStatus = access.permissions.includes('BOOKING_ARRIVAL_UPDATE')
  const hallVenueId = access.permissions.includes('TABLE_VIEW') ? venueId : null
  const context = () => bookingQueueContext(queue)
  const returnKey = (id: number | null) => `${options.userId}:${venueId}:${context()}:${id ?? ''}`
  let returnScroll = scoped && params.has('queue') ? savedBookingScroll.get(returnKey(targetId)) : undefined
  savedBookingScroll.delete(returnKey(targetId))

  const saveReturnScroll = (id: number | null) => {
    if (options.userId == null) return
    if (savedBookingScroll.size >= 32) savedBookingScroll.clear()
    savedBookingScroll.set(returnKey(id), window.scrollY)
  }

  const updateControls = () => {
    for (const [section, button] of refs.tabs) button.setAttribute('aria-pressed', String(section === queue.section))
    const validCount = freshCount != null && Number.isSafeInteger(freshCount) && freshCount >= 0
    refs.requestCount.hidden = !validCount || freshCount === 0
    refs.requestCount.textContent = validCount && freshCount !== 0 ? String(freshCount) : ''
    const countLabel = validCount ? `Заявки, нужен ответ заведения: ${freshCount} по всем датам` : null
    if (countLabel) refs.tabs.get('requests')?.setAttribute('aria-label', countLabel)
    else refs.tabs.get('requests')?.removeAttribute('aria-label')
    refs.addBooking.href = `#/hall?addBooking=1&bookingVenue=${venueId}&queue=${encodeURIComponent(context())}`
    const preset = !queue.date ? 'all' : queue.date === venueToday ? 'today'
      : venueToday && queue.date === nextBookingDate(venueToday) ? 'tomorrow' : 'custom'
    refs.dateChoice.value = hasDateInput ? 'custom' : preset
    refs.date.hidden = refs.dateChoice.value !== 'custom'
    refs.date.value = queue.date ?? ''
    refs.date.setAttribute('aria-description', queue.date ? queue.date.split('-').reverse().join('.') : '')
    refs.dateChoice.options[1].disabled = !venueToday
    refs.dateChoice.options[2].disabled = !venueToday
    refs.outcome.hidden = queue.section !== 'history'
    refs.outcome.value = queue.outcome ?? ''
    refs.unread.checked = queue.unread ?? false
    refs.more.hidden = !page?.nextCursor
  }

  let focusedFilter: HTMLElement | null = null

  let checkingThreads = false
  const syncBookingActions = () => {
    refs.list.querySelectorAll<HTMLButtonElement>('.venue-booking-queue-details button').forEach(button => {
      // The hall rechecks availability independently of the thread read.
      button.disabled = isLoading && !(checkingThreads && button.dataset.openArrival)
    })
  }

  const setLoading = (loading: boolean) => {
    const controls = [refs.refreshButton, refs.more, ...refs.tabs.values(),
      refs.dateChoice, refs.date, refs.outcome, refs.unread]
    if (loading) focusedFilter = controls.find(control => control === document.activeElement) ?? null
    if (loading) refreshRead?.abort()
    isLoading = loading
    checkingThreads = false
    syncBookingActions()
    refs.refreshButton.disabled = loading
    refs.more.disabled = loading
    for (const tab of refs.tabs.values()) tab.disabled = loading
    for (const control of [refs.dateChoice, refs.date, refs.outcome, refs.unread]) control.disabled = loading
    refs.refreshButton.setAttribute('aria-busy', String(loading))
    if (!loading) {
      if (document.activeElement === document.body && focusedFilter !== refs.date) {
        focusedFilter?.focus({ preventScroll: true })
      }
      focusedFilter = null
    }
  }

  const renderCurrentBookings = () => {
    const focused = document.activeElement
    const focusedRow = focused && refs.list.contains(focused) ? focused.closest<HTMLElement>('[data-booking-id]') : null
    const focusedBooking = parsePositiveInt(focusedRow?.dataset.bookingId)
    updateControls()
    const nextList = el('div')
    const asOf = page ? Date.parse(page.asOf) : NaN
    const renderGroup = (list: HTMLDivElement, bookings: VenueBookingDto[]) => renderBookings(
      list, bookings, bookingThreadReconciliation, canManage, canMarkArrivalStatus, hallVenueId,
      context(), homeContext, asOf, openId, changeDrafts, (id) => { openId = id },
      (booking) => void confirmBooking(booking),
      (booking) => void cancelBooking(booking),
      (booking, dateValue, timeValue) => void changeBooking(booking, dateValue, timeValue),
      (booking) => void messageBookingGuest(booking),
      (thread) => openThread(thread),
      () => void loadBookings(),
      (booking) => void seatBooking(booking),
      (booking) => void noShowBooking(booking)
    )
    const group = (title: string, bookings: VenueBookingDto[], dates: boolean) => {
      if (!bookings.length) return
      const section = el('section', { className: 'venue-booking-group' })
      if (title) section.append(el('h3', { text: title }))
      if (dates) {
        const dayGroups = new Map<string, VenueBookingDto[]>()
        for (const booking of bookings) {
          const day = dateInputValue(booking)
          const group = dayGroups.get(day)
          if (group) group.push(booking)
          else dayGroups.set(day, [booking])
        }
        for (const [date, day] of dayGroups) {
          const list = el('div', { className: 'venue-booking-group-list' })
          append(section, el('h4', { className: 'venue-booking-queue-date', text: bookingDateHeading(date, venueToday) }), list)
          renderGroup(list, day)
        }
      } else {
        const list = el('div', { className: 'venue-booking-group-list' })
        section.append(list)
        renderGroup(list, bookings)
      }
      nextList.append(section)
    }

    if (pinned && !currentBookings.some(booking => booking.bookingId === pinned?.bookingId)) group('Открытая бронь', [pinned], false)
    if (queue.section === 'requests') {
      group('Нужен ваш ответ', currentBookings.filter(booking => booking.status === 'pending'), true)
      group('Ждём ответа гостя', currentBookings.filter(booking => booking.status === 'changed'), true)
    } else if (queue.section === 'expected') {
      group('Опаздывают', currentBookings.filter(booking => overdue(booking, asOf)), true)
      group('', currentBookings.filter(booking => !overdue(booking, asOf)), true)
    } else group('', currentBookings, false)

    if (loaded && !nextList.childElementCount) {
      const label = queue.unread ? 'Нет броней с непрочитанными сообщениями.'
        : queue.section === 'requests' ? 'Заявок пока нет.'
          : queue.section === 'history' ? 'В истории пока нет броней.' : 'Подтверждённых броней пока нет.'
      nextList.append(el('p', { className: 'venue-empty', text: label }))
    }
    const editor = focused?.matches('input[type="date"], input[type="time"]')
      ? focused.closest<HTMLDetailsElement>('.venue-booking-change[open]') : null
    const nextRow = focusedBooking == null ? null : nextList.querySelector<HTMLElement>(`[data-booking-id="${focusedBooking}"][open]`)
    const nextEditor = nextRow?.querySelector('.venue-booking-change')
    const keepEditor = editor && nextEditor && focusedRow?.dataset.bookingSchedule === nextRow?.dataset.bookingSchedule
    if (keepEditor) {
      replaceAroundEditor(refs.list, nextList, editor, nextEditor)
      if (nextRow?.hasAttribute('data-unread-count')) focusedRow?.setAttribute('data-unread-count', nextRow.dataset.unreadCount ?? '')
      else focusedRow?.removeAttribute('data-unread-count')
    } else refs.list.replaceChildren(...Array.from(nextList.children))
    syncBookingActions()

    if (!keepEditor && focusedBooking != null) {
      const row = refs.list.querySelector<HTMLElement>(`[data-booking-id="${focusedBooking}"]`)
      const equivalent = focused?.matches('button, a') && row
        ? Array.from(row.querySelectorAll<HTMLElement>('button, a')).find(control =>
          control.tagName === focused.tagName && control.textContent === focused.textContent && control.getClientRects().length)
        : null
      const focusTarget = equivalent ?? row?.querySelector('summary')
      focusTarget?.focus({ preventScroll: true })
    }
    const target = targetId == null ? null : refs.list.querySelector<HTMLElement>(`[data-booking-id="${targetId}"]`)
    if (target) {
      target.dataset.highlighted = 'true'
      target.classList.add('order-send-highlight')
    }
    if (!keepEditor && (highlight && target || returnScroll != null)) {
      const scroll = returnScroll
      highlight = false
      returnScroll = undefined
      // Restore the list position when the row is still on the loaded page. For a pinned
      // exact result, the newly positioned row is the reliable return point.
      if (scroll != null && (!target || currentBookings.some(booking => booking.bookingId === targetId))) {
        window.scrollTo(0, scroll)
        if (target && (target.getBoundingClientRect().bottom < 0 || target.getBoundingClientRect().top >= window.innerHeight)) {
          target.scrollIntoView({ block: 'nearest' })
        }
      } else target?.scrollIntoView({ block: 'nearest' })
    }
  }

  const clearDenied = () => {
    loaded = false
    currentBookings = []
    pinned = null
    page = null
    freshCount = null
    changeDrafts.clear()
    bookingThreadReconciliation.clear()
    bookingMessageModal?.dispose()
    bookingMessageModal = null
    refs.list.replaceChildren()
    updateControls()
  }

  const loadBookings = async (appendPage = false) => {
    if (isLoading) return false
    if (!appendPage) {
      const refreshedTarget = readRouteTarget(new URLSearchParams(window.location.hash.split('?')[1] ?? ''))
      if (refreshedTarget !== routeTarget) {
        routeTarget = refreshedTarget
        targetId = refreshedTarget
        openId = refreshedTarget
        highlight = refreshedTarget != null
        pinned = null
      }
    }
    const cursor = appendPage ? page?.nextCursor : undefined
    if (appendPage && !cursor) return false
    const controller = new AbortController()
    abortController = controller
    const active = () => !disposed && abortController === controller
    const finish = () => {
      abortController = null
      setLoading(false)
      refs.more.textContent = 'Показать ещё'
    }
    setLoading(true)
    window.clearTimeout(staleTimer)
    freshCount = null
    updateControls()
    refs.status.textContent = appendPage || loaded ? '' : 'Загружаем брони…'
    refs.more.textContent = appendPage ? 'Загружаем ещё…' : 'Показать ещё'
    let targetMessage = ''
    let exactBooking: VenueBookingDto | null = null
    if (!appendPage && targetId != null) {
      const exact = await venueGetBookings(backendUrl, { venueId, bookingId: targetId }, deps, controller.signal)
      if (!active()) return false
      if (!exact.ok && (exact.error.status === 401 || exact.error.status === 403)) {
        clearDenied()
        finish()
        renderApiError(refs.status, exact.error, isDebug)
        return false
      }
      const booking = exact.ok ? exact.data.items.find(item => item.bookingId === targetId) : undefined
      const section = booking ? sectionForBooking(booking) : null
      if (booking && section && (canManage || section !== 'history')) {
        if (section !== queue.section) {
          queue.section = section
          returnScroll = undefined
          queue.outcome = undefined
        }
        exactBooking = booking
      } else targetMessage = 'Эта бронь недоступна. Показан список доступных броней.'
    }
    const result = await venueGetBookings(backendUrl, { venueId, queue: { ...queue, cursor: cursor ?? undefined } }, deps, controller.signal)
    if (!active()) return false
    if (!result.ok) {
      if (result.error.status === 401 || result.error.status === 403) clearDenied()
      else {
        bookingThreadReconciliation = bookingThreadStates(currentBookings.concat(pinned ?? []).map(booking => booking.bookingId), 'ERROR')
        bookingMessageModal?.setReconciliationState(bookingThreadError())
        if (!currentBookings.length && !pinned) loaded = false
        renderCurrentBookings()
      }
      finish()
      renderApiError(refs.status, result.error, isDebug)
      return false
    }

    firstPage = appendPage ? '' : JSON.stringify(result.data.items)
    guestTableChoice = result.data.guestTableChoice === true
    page = result.data.page ?? null
    venueToday = page?.venueToday ?? venueToday
    if (!appendPage) {
      pinned = exactBooking
      if (!exactBooking) highlight = false
    }
    const newBookings = result.data.items.filter(booking => sectionForBooking(booking) === queue.section)
    const items = new Map((appendPage ? currentBookings : []).map(booking => [booking.bookingId, booking]))
    for (const booking of newBookings) items.set(booking.bookingId, booking)
    currentBookings = [...items.values()]
    const ids = newBookings.map(booking => booking.bookingId)
    if (!appendPage && pinned && !ids.includes(pinned.bookingId)) ids.push(pinned.bookingId)
    if (!appendPage) bookingThreadReconciliation = new Map()
    bookingThreadStates(ids, 'LOADING').forEach((state, id) => bookingThreadReconciliation.set(id, state))
    bookingMessageModal?.setReconciliationState(bookingThreadLoading())
    checkingThreads = canManage && ids.length > 0
    if (currentBookings.length || pinned) renderCurrentBookings()

    if (checkingThreads) {
      try {
        const reconciled = new Map<number, BookingThreadReconciliationState>()
        const reconciledThreadIds = new Set<number>()
        const requestedIds = new Set(ids)
        for (const [id, state] of bookingThreadReconciliation) {
          if (!requestedIds.has(id) && state.status === 'READY_WITH_THREAD') reconciledThreadIds.add(state.thread.threadId)
        }
        for (const chunk of bookingThreadReconciliationChunks(ids)) {
          const response = await venueGetBookingThreadReconciliation(backendUrl, { venueId, bookingIds: chunk }, deps, controller.signal)
          if (!active()) return false
          if (!response.ok) {
            if (response.error.status === 401 || response.error.status === 403) {
              clearDenied()
              finish()
              renderApiError(refs.status, response.error, isDebug)
              return
            }
            throw new Error('Booking thread reconciliation request failed')
          }
          reconcileBookingThreadItems(chunk, response.data.items).forEach((state, id) => {
            if (state.status === 'READY_WITH_THREAD') {
              if (state.thread.venueId !== venueId || reconciledThreadIds.has(state.thread.threadId)) {
                throw new Error('Booking thread identity mismatch')
              }
              reconciledThreadIds.add(state.thread.threadId)
            }
            reconciled.set(id, state)
          })
        }
        reconciled.forEach((state, id) => bookingThreadReconciliation.set(id, state))
      } catch {
        bookingThreadReconciliation = bookingThreadStates([...bookingThreadReconciliation.keys()], 'ERROR')
        targetMessage = 'Не удалось достоверно сверить переписку. Отправка сообщений заблокирована. Обновите список броней.'
      }
      if (bookingMessageModal) {
        bookingMessageModal.setReconciliationState(
          bookingThreadReconciliation.get(bookingMessageModal.bookingId) ?? bookingThreadError()
        )
      }
    }
    loaded = page != null
    freshCount = page?.pendingCount ?? null
    if (page) staleTimer = window.setTimeout(() => {
      freshCount = null
      updateControls()
      if (!refs.status.textContent) refs.status.textContent = 'Список мог измениться. Обновите брони.'
    }, 60_000)
    refs.status.textContent = targetMessage || (page ? '' : 'Не удалось проверить полноту списка. Обновите брони.')
    finish()
    renderCurrentBookings()
    onConversationUnreadChanged?.()
    return true
  }

  const confirmBooking = async (booking: VenueBookingDto) => {
    if (isLoading || !canManage) return
    if (guestTableChoice && !booking.tableId && hallVenueId != null) {
      saveReturnScroll(booking.bookingId)
      window.location.hash = `#/hall?bookingId=${booking.bookingId}&bookingVenue=${venueId}&queue=${encodeURIComponent(context())}&bookingAction=confirm${homeContext}`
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
    targetId = booking.bookingId
    openId = targetId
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
    changeDrafts.delete(booking.bookingId)
    targetId = booking.bookingId
    openId = targetId
    showToast('Бронь перенесена')
    await loadBookings()
  }

  const messageBookingGuest = async (booking: VenueBookingDto) => {
    if (isLoading || !canManage) return
    if (bookingThreadReconciliation.get(booking.bookingId)?.status !== 'READY_NO_THREAD') return
    bookingMessageModal?.dispose()
    const modal = openBookingMessageModal(booking, {
      backendUrl, venueId, deps,
      onIdentityMismatch: () => {
        bookingThreadReconciliation.set(booking.bookingId, bookingThreadError())
        renderCurrentBookings()
      }
    })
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
    saveReturnScroll(thread.bookingId ?? null)
    window.location.hash = `#/messages?threadId=${thread.threadId}&bookingId=${thread.bookingId}&bookingVenue=${venueId}&queue=${encodeURIComponent(context())}${homeContext}`
  }

  const seatBooking = async (booking: VenueBookingDto) => {
    if (!canMarkArrivalStatus || (isLoading && !checkingThreads)) return
    if (booking.tableId && hallVenueId != null) {
      saveReturnScroll(booking.bookingId)
      window.location.hash = `#/hall?bookingId=${booking.bookingId}&bookingVenue=${venueId}&queue=${encodeURIComponent(context())}&bookingAction=seat${homeContext}`
      return
    }
    if (isLoading) return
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
      saveReturnScroll(booking.bookingId)
      window.location.hash = bookingVisitHref(venueId, booking.bookingId, context(), !!homeContext, canManage)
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

  const applyFilters = () => {
    targetId = null
    openId = null
    currentBookings = []
    pinned = null
    page = null
    loaded = false
    freshCount = null
    renderCurrentBookings()
    void loadBookings()
  }

  disposables.push(on(refs.refreshButton, 'click', () => void loadBookings()))
  disposables.push(registerVenueRecovery(() => loadBookings()))
  // Quietly compare the visible first page. Never collapse pagination or a time-change editor.
  disposables.push(watchActiveBooking(root, async () => {
    const busy = () => disposed || isLoading || bookingMessageModal || !loaded || !firstPage ||
      queue.section === 'history' || refs.list.querySelector('details details[open]')
    if (busy()) return
    const controller = new AbortController()
    refreshRead = controller
    const result = await venueGetBookings(backendUrl, { venueId, queue: { ...queue } }, deps, controller.signal)
    if (controller.signal.aborted || busy()) return
    if (!result.ok) {
      if ([401, 403].includes(result.error.status)) clearDenied()
      return false
    }
    if (JSON.stringify(result.data.items) !== firstPage || result.data.page?.pendingCount !== page?.pendingCount ||
        (result.data.guestTableChoice === true) !== guestTableChoice) return loadBookings()
    if (pinned && !result.data.items.some(item => item.bookingId === pinned?.bookingId)) {
      const exact = await venueGetBookings(backendUrl, { venueId, bookingId: pinned.bookingId }, deps, controller.signal)
      if (controller.signal.aborted || busy()) return
      if (!exact.ok || JSON.stringify(exact.data.items[0]) !== JSON.stringify(pinned)) return loadBookings()
    }
    // Inventory alone has no thread identity or read markers.
    if (canManage && bookingThreadReconciliation.size) {
      for (const ids of bookingThreadReconciliationChunks([...bookingThreadReconciliation.keys()])) {
        const response = await venueGetBookingThreadReconciliation(backendUrl, { venueId, bookingIds: ids }, deps, controller.signal)
        if (controller.signal.aborted || busy()) return
        if (!response.ok) {
          if ([401, 403].includes(response.error.status)) clearDenied()
          return false
        }
        try {
          const next = reconcileBookingThreadItems(ids, response.data.items)
          if (ids.some(id => JSON.stringify(next.get(id)) !== JSON.stringify(bookingThreadReconciliation.get(id)))) return loadBookings()
        } catch { return loadBookings() }
      }
    }
  }))
  disposables.push(on(refs.more, 'click', () => void loadBookings(true)))
  disposables.push(on(refs.addBooking, 'click', () => saveReturnScroll(null)))
  disposables.push(on(refs.list, 'click', (event) => {
    const link = (event.target as HTMLElement).closest('.venue-booking-link')
    if (!link) return
    const id = parsePositiveInt(link.closest<HTMLElement>('[data-booking-id]')?.dataset.bookingId)
    saveReturnScroll(id)
  }))
  for (const [section, tab] of refs.tabs) {
    disposables.push(on(tab, 'click', () => {
      if (queue.section === section) return
      queue.section = section
      queue.outcome = undefined
      applyFilters()
    }))
  }
  disposables.push(on(refs.dateChoice, 'change', () => {
    const choice = refs.dateChoice.value
    hasDateInput = choice === 'custom'
    if (hasDateInput) {
      updateControls()
      return
    }
    const date = choice === 'today' ? venueToday : choice === 'tomorrow' && venueToday ? nextBookingDate(venueToday) : undefined
    if (queue.date === date) {
      updateControls()
      return
    }
    queue.date = date
    applyFilters()
  }))
  disposables.push(on(refs.date, 'change', () => {
    queue.date = refs.date.value || undefined
    applyFilters()
  }))
  disposables.push(on(refs.outcome, 'change', () => {
    queue.outcome = (refs.outcome.value || undefined) as VenueBookingOutcome | undefined
    applyFilters()
  }))
  disposables.push(on(refs.unread, 'change', () => {
    queue.unread = refs.unread.checked
    applyFilters()
  }))
  updateControls()
  void loadBookings()

  return () => {
    disposed = true
    refreshRead?.abort()
    window.clearTimeout(staleTimer)
    abortController?.abort()
    bookingMessageModal?.dispose()
    bookingMessageModal = null
    disposables.forEach((dispose) => dispose())
  }
}
