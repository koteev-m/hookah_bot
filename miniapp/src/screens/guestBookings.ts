import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  guestCancelBooking,
  guestConfirmBooking,
  guestCreateBooking,
  guestGetActiveBookings,
  guestGetBookingThreadReconciliation,
  guestGetBookings,
  guestOpenBookingThread,
  guestUpdateBooking
} from '../shared/api/guestApi'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import type { GuestBookingResponse } from '../shared/api/guestDtos'
import {
  bookingThreadLoading,
  bookingThreadStates,
  bookingThreadReconciliationChunks,
  reconcileBookingThreadItems,
  type BookingThreadReconciliationState
} from '../shared/bookingThreadReconciliation'
import {
  bookingDateValue, bookingTimeValue, displayBookingTime, guestBookingStatusText, isActiveBooking, shouldShowHoldDeadline
} from '../shared/ui/guestBookingPresentation'
import { guestBookingScope, matchesGuestBookingScope, onGuestBookingResume } from '../shared/guestBookingScope'
import { bookingDisplayLabel } from '../shared/ui/bookingLabel'
import { append, el, on } from '../shared/ui/dom'
import { guestTableChoice } from '../shared/ui/guestTableChoice'
import { showToast } from '../shared/ui/toast'

const MAX_COMMENT_LENGTH = 500
type GuestBookingsOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number | null
  bookingId?: number
  listOnly?: boolean
  onBack: () => void
  navigate: (hash: string) => void
}

type GuestBookingRefs = {
  formCard: HTMLElement
  successCard: HTMLElement
  successStatus: HTMLParagraphElement
  successMeta: HTMLParagraphElement
  status: HTMLParagraphElement
  dateInput: HTMLInputElement
  timeInput: HTMLInputElement
  partySizeInput: HTMLInputElement
  commentInput: HTMLTextAreaElement
  commentCounter: HTMLParagraphElement
  submitButton: HTMLButtonElement
  refreshButton: HTMLButtonElement
  successMyBookingsButton: HTMLButtonElement
  successCreateAnotherButton: HTMLButtonElement
  successBackButton: HTMLButtonElement
  list: HTMLDivElement
  backButton: HTMLButtonElement
}

function canChangeBooking(booking: GuestBookingResponse): boolean {
  return booking.canChange ?? isActiveBooking(booking)
}

function canCancelBooking(booking: GuestBookingResponse): boolean {
  return booking.canCancel ?? isActiveBooking(booking)
}

type BookingChange = { scheduledLocalDate: string; scheduledLocalTime: string; partySize: number; comment: string | null }

function isChangedBooking(booking: GuestBookingResponse): boolean {
  return booking.status.toLowerCase() === 'changed'
}

function canConfirmAttendance(booking: GuestBookingResponse): boolean {
  const status = booking.status.toLowerCase()
  return (status === 'confirmed' || status === 'changed') && !booking.lastGuestConfirmationAt
}

function buildDom(root: HTMLDivElement, venueId: number | null, listOnly: boolean): GuestBookingRefs {
  const wrapper = el('div', { className: 'guest-bookings-screen' })
  const card = el('section', { className: 'card' })
  const title = el('h2', { text: venueId ? 'Бронирование' : 'Мои брони' })
  const status = el('p', { className: 'status', text: '' })
  status.setAttribute('role', 'status')

  const dateLabel = el('p', { className: 'field-label', text: 'Дата' })
  const dateInput = document.createElement('input')
  dateInput.type = 'date'
  dateInput.className = 'venue-input'

  const timeLabel = el('p', { className: 'field-label', text: 'Время заведения' })
  const timeInput = document.createElement('input')
  timeInput.type = 'time'
  timeInput.className = 'venue-input'
  timeInput.value = '19:00'

  const partySizeLabel = el('p', { className: 'field-label', text: 'Количество гостей' })
  const partySizeInput = document.createElement('input')
  partySizeInput.type = 'number'
  partySizeInput.className = 'venue-input'
  partySizeInput.min = '1'
  partySizeInput.max = '30'
  partySizeInput.value = '2'

  const commentLabel = el('p', { className: 'field-label', text: 'Комментарий (необязательно)' })
  const commentInput = document.createElement('textarea')
  commentInput.className = 'staff-comment'
  commentInput.maxLength = MAX_COMMENT_LENGTH
  commentInput.rows = 3
  commentInput.placeholder = 'Например: хотим у окна'
  const commentCounter = el('p', { className: 'field-counter', text: `0/${MAX_COMMENT_LENGTH}` })

  const actions = el('div', { className: 'button-row order-actions' })
  const submitButton = el('button', { text: 'Отправить заявку' }) as HTMLButtonElement
  const refreshButton = el('button', { className: 'button-secondary', text: '🔄 Обновить' }) as HTMLButtonElement
  const backButton = el('button', { className: 'button-secondary', text: venueId ? 'Вернуться' : 'К профилю' }) as HTMLButtonElement
  append(actions, submitButton, refreshButton, backButton)

  append(
    card,
    title,
    status,
    dateLabel,
    dateInput,
    timeLabel,
    timeInput,
    partySizeLabel,
    partySizeInput,
    commentLabel,
    commentInput,
    commentCounter,
    actions
  )

  const successCard = el('section', { className: 'card' })
  successCard.hidden = true
  successCard.appendChild(el('h2', { text: 'Заявка на бронь отправлена' }))
  const successStatus = el('p')
  successCard.appendChild(successStatus)
  const successMeta = el('p', { className: 'venue-order-meta' })
  const successActions = el('div', { className: 'button-row order-actions' })
  const successMyBookingsButton = el('button', { text: 'Мои брони' }) as HTMLButtonElement
  const successCreateAnotherButton = el('button', { className: 'button-secondary', text: 'Создать ещё' }) as HTMLButtonElement
  const successBackButton = el('button', { className: 'button-secondary', text: 'Назад к заведению' }) as HTMLButtonElement
  append(successActions, successMyBookingsButton, successCreateAnotherButton, successBackButton)
  append(successCard, successMeta, successActions)

  const list = el('div', { className: 'guest-bookings-list' })
  append(wrapper, card, successCard, list)
  root.replaceChildren(wrapper)
  if (listOnly || !venueId) {
    card.hidden = true
    list.before(status)
  }
  if (listOnly) {
    const back = el('button', { className: 'button-small button-secondary', text: '← Назад' })
    back.addEventListener('click', () => backButton.click())
    const heading = el('h2', { text: 'Бронирование' })
    heading.tabIndex = -1
    status.before(back, heading)
    heading.focus({ preventScroll: true })
  }

  return {
    formCard: card,
    successCard,
    successStatus,
    successMeta,
    status,
    dateInput,
    timeInput,
    partySizeInput,
    commentInput,
    commentCounter,
    submitButton,
    refreshButton,
    successMyBookingsButton,
    successCreateAnotherButton,
    successBackButton,
    list,
    backButton
  }
}

// Auth and transport failures may occur before the POST, even during a retry.
function bookingRejected(error: ApiErrorInfo, retry: boolean) {
  if (error.status === 409 && error.code === 'SEATING_CONFLICT') {
    const details = error.details as { reason?: string } | null
    return details?.reason !== 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  }
  return error.status === 400 && (
    error.code === ApiErrorCodes.VENUE_CLOSED_ON_SELECTED_DATE ||
    error.code === ApiErrorCodes.VENUE_SCHEDULE_NOT_CONFIGURED ||
    error.code === ApiErrorCodes.VENUE_BOOKING_OUTSIDE_HOURS ||
    (!retry && error.code === ApiErrorCodes.INVALID_INPUT)
  )
}

function renderApiError(status: HTMLParagraphElement, error: ApiErrorInfo, isDebug: boolean) {
  const code = normalizeErrorCode(error)
  if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
    clearSession()
  }
  if (code === ApiErrorCodes.VENUE_SCHEDULE_NOT_CONFIGURED) {
    status.textContent = 'Заведение пока не настроило график бронирования.'
    return
  }
  if (code === ApiErrorCodes.VENUE_CLOSED_ON_SELECTED_DATE) {
    status.textContent =
      error.message?.trim() || 'На выбранную дату заведение не работает. Выберите другую дату.'
    return
  }
  if (code === ApiErrorCodes.VENUE_BOOKING_OUTSIDE_HOURS) {
    status.textContent =
      error.message?.trim() || 'На выбранное время бронь недоступна. Выберите другое время или дату.'
    return
  }
  status.textContent = isDebug ? `${error.message} (${error.code})` : error.message || 'Не удалось выполнить действие.'
}

function renderBookingConversationError(status: HTMLParagraphElement, error: ApiErrorInfo, isDebug: boolean) {
  const code = normalizeErrorCode(error)
  if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
    clearSession()
    status.textContent = 'Сессия истекла. Закройте и снова откройте Mini App.'
    return
  }
  const message =
    error.status === 403 || error.status === 404
      ? 'Переписка недоступна: бронь не найдена или больше не активна. Обновите список броней.'
      : 'Не удалось открыть переписку. Попробуйте ещё раз.'
  status.textContent = isDebug ? `${message} (${error.code})` : message
}

function renderBookings(
  list: HTMLDivElement,
  bookings: GuestBookingResponse[],
  bookingThreadReconciliation: Map<number, BookingThreadReconciliationState>,
  onCancel: (booking: GuestBookingResponse) => void,
  onConfirm: (booking: GuestBookingResponse) => void,
  onChange: (booking: GuestBookingResponse, payload: BookingChange) => void,
  onOpenConversation: (
    booking: GuestBookingResponse,
    button: HTMLButtonElement,
    status: HTMLParagraphElement
  ) => void,
  onRefresh: () => void,
  bookingId?: number
) {
  list.replaceChildren()
  const section = el('section', { className: 'card' })
  const header = el('div', { className: 'venue-order-header' })
  header.appendChild(el('h3', { text: bookingId ? 'Выбранная бронь' : 'Мои брони' }))
  const refreshButton = el('button', { className: 'button-small button-secondary', text: '🔄 Обновить' }) as HTMLButtonElement
  refreshButton.addEventListener('click', onRefresh)
  header.appendChild(refreshButton)
  section.appendChild(header)

  const activeBookings = bookings.filter(isActiveBooking)
  if (!activeBookings.length) {
    section.appendChild(el('p', { className: 'venue-empty', text: bookingId ? 'Эта бронь завершена или недоступна.' : 'Активных броней пока нет.' }))
    list.appendChild(section)
    return
  }
  activeBookings.forEach((booking) => {
    const reconciliation = bookingThreadReconciliation.get(booking.bookingId) ?? bookingThreadLoading()
    const row = el('article', { className: 'venue-order-row guest-booking-card' })
    row.dataset.bookingId = String(booking.bookingId)
    const info = el('div', { className: 'guest-booking-content' })
    const cardHeader = el('div', { className: 'guest-booking-header' })
    cardHeader.appendChild(
      el('strong', {
        className: 'guest-booking-title',
        text: bookingDisplayLabel({
          bookingId: booking.bookingId,
          displayNumber: booking.displayNumber,
          displayLabel: booking.displayLabel,
          scheduledAt: booking.scheduledAt,
          scheduledAtDisplay: booking.scheduledAtDisplay
        })
      })
    )
    if (booking.venueName) {
      cardHeader.appendChild(el('p', { className: 'venue-order-sub', text: booking.venueName }))
    }
    info.appendChild(cardHeader)
    info.appendChild(
      el('p', {
        className: 'venue-order-meta',
        text: `${displayBookingTime(booking)} · ${booking.partySize ?? '—'} гостей`
      })
    )
    info.appendChild(el('p', { className: 'guest-booking-status', text: guestBookingStatusText(booking) }))
    if (booking.tableId) info.appendChild(el('p', { className: 'venue-order-sub', text: `Стол №${booking.tableNumber ?? '—'}` }))
    if (booking.agreedEndAtDisplay) info.appendChild(el('p', { className: 'venue-order-sub', text: `Согласовано до: ${booking.agreedEndAtDisplay}` }))
    if (booking.comment) {
      info.appendChild(el('p', { className: 'venue-order-sub', text: `Комментарий: ${booking.comment}` }))
    }
    if (shouldShowHoldDeadline(booking)) {
      info.appendChild(
        el('p', {
          className: 'venue-order-sub',
          text: `Держим стол до ${booking.arrivalDeadlineTimeDisplay}.`
        })
      )
    }
    if (isChangedBooking(booking)) {
      info.appendChild(
        el('p', {
          className: 'venue-order-sub',
          text: `Заведение предложило новое время: ${displayBookingTime(booking)}`
        })
      )
    }
    if (booking.lastGuestConfirmationAt) {
      info.appendChild(
        el('p', {
          className: 'guest-booking-attendance',
          text: 'Ваш ответ: придёте'
        })
      )
    }
    append(row, info)
    const actions = el('div', { className: 'button-row order-actions guest-booking-actions' })
    const conversationStatus = el('p', {
      className: 'status guest-booking-conversation-status',
      text: ''
    }) as HTMLParagraphElement
    conversationStatus.setAttribute('aria-live', 'polite')
    conversationStatus.hidden = true
    if (reconciliation.status === 'READY_NO_THREAD' || reconciliation.status === 'READY_WITH_THREAD') {
      const conversationButton = el('button', {
        className: 'button-small',
        text: 'Открыть переписку'
      }) as HTMLButtonElement
      conversationButton.dataset.bookingConversation = String(booking.bookingId)
      conversationButton.addEventListener('click', () => onOpenConversation(booking, conversationButton, conversationStatus))
      actions.appendChild(conversationButton)
    } else if (reconciliation.status === 'LOADING') {
      conversationStatus.hidden = false
      conversationStatus.textContent = 'Сверяем переписку…'
    } else {
      conversationStatus.hidden = false
      conversationStatus.textContent = 'Не удалось сверить переписку этой брони.'
      const refreshConversationButton = el('button', {
        className: 'button-small button-secondary',
        text: 'Обновить переписку'
      }) as HTMLButtonElement
      refreshConversationButton.addEventListener('click', onRefresh)
      actions.appendChild(refreshConversationButton)
    }
    if (canConfirmAttendance(booking)) {
      const confirmButton = el('button', { className: 'button-small', text: '✅ Я приду' }) as HTMLButtonElement
      confirmButton.disabled = reconciliation.status === 'LOADING'
      confirmButton.addEventListener('click', () => onConfirm(booking))
      actions.appendChild(confirmButton)
    }
    const changeForm = el('div', { className: 'venue-form-grid' })
    changeForm.hidden = true
    const dateInput = document.createElement('input')
    dateInput.type = 'date'
    dateInput.className = 'venue-input'
    dateInput.value = bookingDateValue(booking)
    const timeInput = document.createElement('input')
    timeInput.type = 'time'
    timeInput.className = 'venue-input'
    timeInput.value = bookingTimeValue(booking)
    const partyInput = document.createElement('input')
    partyInput.type = 'number'
    partyInput.className = 'venue-input'
    partyInput.min = '1'
    partyInput.max = '30'
    partyInput.value = String(booking.partySize ?? 2)
    const commentInput = document.createElement('textarea')
    commentInput.className = 'staff-comment'
    commentInput.maxLength = MAX_COMMENT_LENGTH
    commentInput.rows = 2
    commentInput.value = booking.comment ?? ''
    commentInput.placeholder = 'Комментарий к брони'
    const changeActions = el('div', { className: 'button-row order-actions' })
    const saveChangeButton = el('button', { className: 'button-small', text: 'Сохранить перенос' }) as HTMLButtonElement
    const cancelChangeButton = el('button', { className: 'button-small button-secondary', text: 'Отмена' }) as HTMLButtonElement
    append(changeActions, saveChangeButton, cancelChangeButton)
    append(
      changeForm,
      el('p', { className: 'field-label', text: 'Новая дата' }),
      dateInput,
      el('p', { className: 'field-label', text: 'Новое время заведения' }),
      timeInput,
      el('p', { className: 'field-label', text: 'Количество гостей' }),
      partyInput,
      el('p', { className: 'field-label', text: 'Комментарий' }),
      commentInput,
      changeActions
    )
    if (canChangeBooking(booking)) {
      const changeButton = el('button', { className: 'button-small button-secondary', text: 'Перенести' }) as HTMLButtonElement
      changeButton.disabled = reconciliation.status === 'LOADING'
      changeButton.addEventListener('click', () => {
        changeForm.hidden = false
        changeButton.disabled = true
      })
      actions.appendChild(changeButton)
    }
    if (canCancelBooking(booking)) {
      const cancelButton = el('button', { className: 'button-small button-secondary', text: 'Отменить бронь' }) as HTMLButtonElement
      cancelButton.disabled = reconciliation.status === 'LOADING'
      cancelButton.addEventListener('click', () => onCancel(booking))
      actions.appendChild(cancelButton)
    }
    saveChangeButton.addEventListener('click', () => {
      const scheduledLocalDate = dateInput.value
      const scheduledLocalTime = timeInput.value
      const partySize = Number(partyInput.value)
      if (!scheduledLocalDate || !scheduledLocalTime || !Number.isInteger(partySize) || partySize < 1 || partySize > 30) {
        return
      }
      onChange(booking, {
        scheduledLocalDate,
        scheduledLocalTime,
        partySize,
        comment: commentInput.value.trim() || null
      })
    })
    cancelChangeButton.addEventListener('click', () => {
      changeForm.hidden = true
      const changeButton = Array.from(actions.querySelectorAll('button')).find((button) => button.textContent === 'Перенести')
      if (changeButton instanceof HTMLButtonElement) {
        changeButton.disabled = false
      }
    })
    if (actions.childElementCount > 0) {
      row.appendChild(actions)
    }
    row.appendChild(conversationStatus)
    row.appendChild(changeForm)
    section.appendChild(row)
  })
  list.appendChild(section)
}

export function renderGuestBookingsScreen(options: GuestBookingsOptions) {
  const { root, backendUrl, isDebug, venueId, bookingId, onBack } = options
  const listOnly = Boolean(bookingId || options.listOnly)
  if (!root) return () => undefined

  const refs = buildDom(root, venueId, listOnly)
  const launch = guestBookingScope()
  const sameGuest = () => matchesGuestBookingScope(launch)
  const tableChoice = venueId && !listOnly ? guestTableChoice(backendUrl, venueId, refs) : null
  refs.commentCounter.textContent = `${refs.commentInput.value.length}/${MAX_COMMENT_LENGTH}`
  const disposables: Array<() => void> = []
  let disposed = false
  const deps = { isDebug, getAccessToken, clearSession: () => { if (!disposed && sameGuest()) clearSession() } }
  let isLoading = false
  let openingConversationBookingId: number | null = null
  let abortController: AbortController | null = null
  let currentBookings: GuestBookingResponse[] = []
  let suggestedBookingDate = ''
  let bookingThreadReconciliation = new Map<number, BookingThreadReconciliationState>()

  const setLoading = (loading: boolean, reading = false) => {
    isLoading = loading
    refs.submitButton.disabled = loading || !venueId
    refs.refreshButton.disabled = loading
    refs.submitButton.textContent = loading && !reading ? 'Отправляем…' : tableChoice?.retrying() ? 'Повторить отправку' : 'Отправить заявку'
    tableChoice?.setBusy(loading)
  }

  const resetForm = () => {
    refs.dateInput.value = suggestedBookingDate
    refs.timeInput.value = '19:00'
    refs.partySizeInput.value = '2'
    refs.commentInput.value = ''
    refs.commentCounter.textContent = `0/${MAX_COMMENT_LENGTH}`
    refs.status.textContent = ''
  }

  const showForm = () => {
    refs.successCard.hidden = true
    refs.formCard.hidden = false
  }

  const showSuccess = (booking: GuestBookingResponse) => {
    refs.formCard.hidden = true
    refs.successCard.hidden = false
    refs.successMeta.textContent = `${displayBookingTime(booking)} · ${booking.partySize ?? '—'} гостей`
  }

  const setConversationLoading = (bookingId: number | null) => {
    refs.list.querySelectorAll<HTMLButtonElement>('button[data-booking-conversation]').forEach((button) => {
      const buttonBookingId = Number(button.dataset.bookingConversation)
      button.disabled = bookingId !== null
      button.textContent = buttonBookingId === bookingId ? 'Открываем…' : 'Открыть переписку'
    })
  }

  const loadBookings = async (showList = false) => {
    if (isLoading || openingConversationBookingId !== null || !sameGuest()) return
    if (listOnly && !currentBookings.length) refs.status.textContent = 'Загружаем бронирование…'
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true, true)
    bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'LOADING')
    if (currentBookings.length) {
      renderBookings(
        refs.list,
        currentBookings,
        bookingThreadReconciliation,
        (booking) => void cancelBooking(booking),
        (booking) => void confirmBooking(booking),
        (booking, payload) => void changeBooking(booking, payload),
        (booking, button, status) => void openBookingConversation(booking, button, status),
        () => void loadBookings(),
        bookingId
      )
    }
    const result = venueId
      ? await guestGetBookings(backendUrl, venueId, deps, controller.signal)
      : await guestGetActiveBookings(backendUrl, deps, controller.signal)
    if (disposed || abortController !== controller || !sameGuest()) return
    if (!result.ok) {
      abortController = null
      setLoading(false)
      bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'ERROR')
      renderApiError(refs.status, result.error, isDebug)
      if (showList) refs.status.scrollIntoView({ block: 'start' })
      if (listOnly && !currentBookings.length) {
        const retry = el('button', { className: 'button-small button-secondary', text: 'Повторить' })
        retry.addEventListener('click', () => void loadBookings())
        refs.status.append(' ', retry)
      }
      if (currentBookings.length) {
        renderBookings(
          refs.list,
          currentBookings,
          bookingThreadReconciliation,
          (booking) => void cancelBooking(booking),
          (booking) => void confirmBooking(booking),
          (booking, payload) => void changeBooking(booking, payload),
          (booking, button, status) => void openBookingConversation(booking, button, status),
          () => void loadBookings(),
          bookingId
        )
      }
      return
    }
    if (venueId && result.data.suggestedBookingDate) {
      suggestedBookingDate = result.data.suggestedBookingDate
      if (!refs.dateInput.value) {
        refs.dateInput.value = suggestedBookingDate
        refs.dateInput.dispatchEvent(new Event('change'))
      }
    }
    currentBookings = bookingId
      ? result.data.items.filter(booking => booking.bookingId === bookingId &&
        (venueId === null || booking.venueId === venueId) && isActiveBooking(booking))
      : result.data.items
    bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'LOADING')
    renderBookings(
      refs.list,
      currentBookings,
      bookingThreadReconciliation,
      (booking) => void cancelBooking(booking),
      (booking) => void confirmBooking(booking),
      (booking, payload) => void changeBooking(booking, payload),
      (booking, button, status) => void openBookingConversation(booking, button, status),
      () => void loadBookings(),
      bookingId
    )
    if (showList) refs.list.scrollIntoView({ block: 'start' })
    try {
      const bookingIds = currentBookings.map((booking) => booking.bookingId)
      const reconciled = new Map<number, BookingThreadReconciliationState>()
      const reconciledThreadIds = new Set<number>()
      for (const bookingIdChunk of bookingThreadReconciliationChunks(bookingIds)) {
        const reconciliationResult = await guestGetBookingThreadReconciliation(
          backendUrl,
          bookingIdChunk,
          deps,
          controller.signal
        )
        if (disposed || abortController !== controller || !sameGuest()) return
        if (!reconciliationResult.ok) {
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
      currentBookings.forEach((booking) => {
        const state = reconciled.get(booking.bookingId)
        if (state?.status === 'READY_WITH_THREAD' && state.thread.venueId !== booking.venueId) {
          throw new Error('Booking thread venue mismatch')
        }
      })
      bookingThreadReconciliation = reconciled
    } catch {
      abortController = null
      setLoading(false)
      bookingThreadReconciliation = bookingThreadStates(currentBookings.map((booking) => booking.bookingId), 'ERROR')
      refs.status.textContent = 'Не удалось достоверно сверить переписку. Отправка сообщений заблокирована.'
      renderBookings(
        refs.list,
        currentBookings,
        bookingThreadReconciliation,
        (booking) => void cancelBooking(booking),
        (booking) => void confirmBooking(booking),
        (booking, payload) => void changeBooking(booking, payload),
        (booking, button, status) => void openBookingConversation(booking, button, status),
        () => void loadBookings(),
        bookingId
      )
      return
    }
    abortController = null
    setLoading(false)
    refs.status.textContent = ''
    renderBookings(
      refs.list,
      currentBookings,
      bookingThreadReconciliation,
      (booking) => void cancelBooking(booking),
      (booking) => void confirmBooking(booking),
      (booking, payload) => void changeBooking(booking, payload),
      (booking, button, status) => void openBookingConversation(booking, button, status),
      () => void loadBookings(),
      bookingId
    )
  }

  const openBookingConversation = async (
    booking: GuestBookingResponse,
    button: HTMLButtonElement,
    status: HTMLParagraphElement
  ) => {
    if (isLoading || openingConversationBookingId !== null || !sameGuest()) return
    const reconciliation = bookingThreadReconciliation.get(booking.bookingId)
    if (!reconciliation || reconciliation.status === 'LOADING' || reconciliation.status === 'ERROR') return
    if (reconciliation.status === 'READY_WITH_THREAD') {
      options.navigate(`#/messages?threadId=${encodeURIComponent(String(reconciliation.thread.threadId))}`)
      return
    }
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    openingConversationBookingId = booking.bookingId
    setConversationLoading(booking.bookingId)
    button.disabled = true
    status.hidden = false
    status.textContent = 'Открываем переписку…'
    const result = await guestOpenBookingThread(backendUrl, booking.bookingId, deps, controller.signal)
    if (disposed || abortController !== controller || !sameGuest()) return
    abortController = null
    openingConversationBookingId = null
    setConversationLoading(null)
    if (!result.ok) {
      renderBookingConversationError(status, result.error, isDebug)
      return
    }
    if (result.data.thread.threadType !== 'BOOKING_THREAD' || result.data.thread.bookingId !== booking.bookingId) {
      status.textContent = 'Не удалось подтвердить переписку этой брони. Обновите список и попробуйте ещё раз.'
      return
    }
    bookingThreadReconciliation.set(booking.bookingId, {
      status: 'READY_WITH_THREAD',
      thread: result.data.thread
    })
    status.textContent = ''
    options.navigate(`#/messages?threadId=${encodeURIComponent(String(result.data.thread.threadId))}`)
  }

  const submitBooking = async () => {
    if (!venueId || listOnly || isLoading || openingConversationBookingId !== null || !sameGuest()) return
    if (tableChoice) {
      setLoading(true)
      const outcome = await tableChoice.submit()
      if (disposed || !sameGuest()) return
      setLoading(false)
      if (outcome === 'blocked') return
      if (outcome !== 'ordinary') {
        showToast(outcome === 'addressed' ? 'Заявка на выбранный стол отправлена' : 'Заявка отправлена без гарантии конкретного стола')
        resetForm()
        await loadBookings()
        return
      }
    }
    const scheduledLocalDate = refs.dateInput.value
    const scheduledLocalTime = refs.timeInput.value
    if (!scheduledLocalDate || !scheduledLocalTime) {
      refs.status.textContent = 'Выберите дату и время.'
      return
    }
    const partySize = Number(refs.partySizeInput.value)
    if (!Number.isInteger(partySize) || partySize < 1 || partySize > 30) {
      refs.status.textContent = 'Количество гостей должно быть от 1 до 30.'
      return
    }
    const comment = refs.commentInput.value.trim()
    const retry = tableChoice?.retrying()
    const requestId = tableChoice?.startOrdinary()
    if (!requestId || !tableChoice) return
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await guestCreateBooking(
      backendUrl,
      { venueId, scheduledLocalDate, scheduledLocalTime, partySize, comment: comment || null, requestId },
      deps,
      controller.signal
    )
    if (disposed || abortController !== controller || !sameGuest()) return
    abortController = null
    setLoading(false)
    if (!result.ok || result.data?.venueId !== venueId || !Number.isSafeInteger(result.data.bookingId) ||
      result.data.bookingId < 1 || !result.data.scheduledAt || !result.data.status) {
      const rejected = !result.ok && bookingRejected(result.error, Boolean(retry))
      tableChoice.ordinaryFailed(rejected)
      if (!result.ok && result.error.status > 0 && result.error.status < 500) {
        renderApiError(refs.status, result.error, isDebug)
        if (result.error.status === 401) {
          refs.status.textContent = 'Проверьте вход в Telegram. Откройте приложение снова в том же профиле и проверьте «Мои брони».'
        }
      } else {
        refs.status.textContent = 'Нет подтверждения от сервера.'
      }
      refs.status.scrollIntoView({ block: 'center' })
      return
    }
    showSuccess(result.data)
    refs.successStatus.textContent = retry ? 'Текущий статус смотрите в разделе «Мои брони».' : 'Статус: ожидает подтверждения'
    resetForm()
    tableChoice?.clear()
    showToast('Заявка на бронь отправлена')
    await loadBookings()
  }

  const cancelBooking = async (booking: GuestBookingResponse) => {
    if (isLoading || openingConversationBookingId !== null || !sameGuest()) return
    const confirmed = window.confirm('Отменить бронь?')
    if (!confirmed) return
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await guestCancelBooking(
      backendUrl,
      booking.venueId,
      { bookingId: booking.bookingId },
      deps,
      controller.signal
    )
    if (disposed || abortController !== controller || !sameGuest()) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    showToast('Бронь отменена')
    await loadBookings()
  }

  const confirmBooking = async (booking: GuestBookingResponse) => {
    if (isLoading || openingConversationBookingId !== null || !sameGuest()) return
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await guestConfirmBooking(
      backendUrl,
      booking.venueId,
      {
        bookingId: booking.bookingId,
        attendanceScheduleVersion: booking.attendanceScheduleVersion ?? null
      },
      deps,
      controller.signal
    )
    if (disposed || abortController !== controller || !sameGuest()) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    showToast('Отметили, что вы придёте')
    await loadBookings()
  }

  const changeBooking = async (
    booking: GuestBookingResponse,
    payload: BookingChange
  ) => {
    if (isLoading || openingConversationBookingId !== null || !sameGuest()) return
    abortController?.abort()
    const controller = new AbortController()
    abortController = controller
    setLoading(true)
    const result = await guestUpdateBooking(
      backendUrl,
      booking.venueId,
      { bookingId: booking.bookingId, ...payload },
      deps,
      controller.signal
    )
    if (disposed || abortController !== controller || !sameGuest()) return
    abortController = null
    setLoading(false)
    if (!result.ok) {
      renderApiError(refs.status, result.error, isDebug)
      refs.status.scrollIntoView({ block: 'center' })
      return
    }
    showToast('Бронь перенесена')
    await loadBookings()
  }

  disposables.push(
    on(refs.submitButton, 'click', () => void submitBooking()),
    on(refs.refreshButton, 'click', () => void loadBookings(tableChoice?.retrying())),
    on(refs.backButton, 'click', onBack),
    on(refs.successMyBookingsButton, 'click', () => {
      void loadBookings()
      refs.list.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }),
    on(refs.successCreateAnotherButton, 'click', showForm),
    on(refs.successBackButton, 'click', onBack),
    on(refs.commentInput, 'input', () => {
      if (refs.commentInput.value.length > MAX_COMMENT_LENGTH) {
        refs.commentInput.value = refs.commentInput.value.slice(0, MAX_COMMENT_LENGTH)
      }
      refs.commentCounter.textContent = `${refs.commentInput.value.length}/${MAX_COMMENT_LENGTH}`
    })
  )

  setLoading(false)
  disposables.push(onGuestBookingResume(() => {
    if (disposed) return
    if (!sameGuest()) {
      disposed = true
      abortController?.abort()
      tableChoice?.dispose()
      root.replaceChildren(el('p', { text: 'Откройте бронь из своего текущего профиля.' }))
      return
    }
    if (listOnly) void loadBookings()
  }))
  void loadBookings()

  return () => {
    disposed = true
    tableChoice?.dispose()
    abortController?.abort()
    disposables.forEach((dispose) => dispose())
  }
}
