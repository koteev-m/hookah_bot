import { clearSession, getAccessToken } from '../shared/api/auth'
import { guestGetActiveBookings, guestGetBookings } from '../shared/api/guestApi'
import { guestBookingScope, matchesGuestBookingScope, onGuestBookingResume } from '../shared/guestBookingScope'
import { append, el } from '../shared/ui/dom'
import {
  displayBookingTime, guestBookingStatusText, isActiveBooking, shouldShowHoldDeadline
} from '../shared/ui/guestBookingPresentation'

type BookingSummaryOptions = {
  backendUrl: string
  isDebug: boolean
  venueId?: number
  navigate: (hash: string) => void
}

export function mountGuestBookingSummary({ backendUrl, isDebug, venueId, navigate }: BookingSummaryOptions) {
  const section = el('section', { className: 'card guest-booking-summary' })
  section.hidden = true
  section.setAttribute('aria-label', 'Ближайшая бронь')
  const status = el('p', { className: 'guest-booking-summary-status' })
  status.setAttribute('role', 'status')
  const content = el('div', { className: 'guest-booking-summary-content' })
  append(section, el('h2', { text: 'Ближайшая бронь' }), status, content)

  let disposed = false
  let pending: { controller: AbortController; scope: ReturnType<typeof guestBookingScope> } | null = null
  const route = new URLSearchParams()
  if (venueId) route.set('venueId', String(venueId))
  const openBooking = (bookingId: number) => {
    const params = new URLSearchParams(route)
    params.set('bookingId', String(bookingId))
    navigate(`#/bookings?${params}`)
  }
  const openList = () => {
    if (venueId) navigate(`#/bookings?${route}&view=active`)
    else navigate('#/bookings?view=active')
  }

  const refresh = async () => {
    if (disposed || (pending && matchesGuestBookingScope(pending.scope))) return
    pending?.controller.abort()
    pending = null
    content.replaceChildren()
    const scope = guestBookingScope()
    if (scope.telegramUserId === null && !scope.initData) {
      section.hidden = true
      return
    }
    const request = { controller: new AbortController(), scope }
    pending = request
    const isCurrent = () => !disposed && pending === request && matchesGuestBookingScope(scope)
    const deps = { isDebug, getAccessToken, clearSession: () => { if (isCurrent()) clearSession() } }
    section.hidden = false
    status.textContent = 'Загружаем вашу бронь…'
    const result = venueId
      ? await guestGetBookings(backendUrl, venueId, deps, request.controller.signal)
      : await guestGetActiveBookings(backendUrl, deps, request.controller.signal)
    if (pending !== request || disposed) return
    pending = null
    if (!matchesGuestBookingScope(scope)) {
      section.hidden = true
      return
    }
    if (!result.ok || !Array.isArray(result.data.items)) {
      status.textContent = 'Не удалось загрузить брони.'
      const retry = el('button', { className: 'button-small button-secondary', text: 'Повторить' })
      retry.addEventListener('click', () => void refresh())
      content.append(retry)
      return
    }
    const bookings = result.data.items
      .filter(booking => (venueId === undefined || booking.venueId === venueId) && isActiveBooking(booking))
      .sort((a, b) => (Date.parse(a.scheduledAt) || Infinity) - (Date.parse(b.scheduledAt) || Infinity) ||
        b.bookingId - a.bookingId)
    const booking = bookings[0]
    status.textContent = ''
    section.hidden = !booking
    if (!booking) return

    if (!venueId && booking.venueName) append(content, el('strong', { text: booking.venueName }))
    const facts = [displayBookingTime(booking)]
    if (booking.partySize != null) facts.push(`Гостей: ${booking.partySize}`)
    const needsResponse = booking.status.toLowerCase() === 'changed' && !booking.lastGuestConfirmationAt
    append(content, el('p', {
      className: needsResponse ? 'guest-booking-summary-attention' : undefined,
      text: needsResponse ? 'Предложено другое время. Нужен ваш ответ.' : guestBookingStatusText(booking)
    }), el('p', { text: facts.join(' · ') }))
    if (shouldShowHoldDeadline(booking)) {
      append(content, el('p', { text: `Держим стол до ${booking.arrivalDeadlineTimeDisplay}.` }))
    }
    append(content, el('p', { className: 'status', text: 'Время указано по часовому поясу заведения.' }))
    const actions = el('div', { className: 'venue-inline-actions' })
    const open = el('button', { className: 'button-small', text: 'Открыть бронь' })
    open.addEventListener('click', () => {
      if (matchesGuestBookingScope(scope)) openBooking(booking.bookingId)
      else void refresh()
    })
    actions.append(open)
    if (bookings.length > 1) {
      const more = el('button', { className: 'button-small button-secondary', text: 'Все мои брони' })
      more.addEventListener('click', () => {
        if (matchesGuestBookingScope(scope)) openList()
        else void refresh()
      })
      actions.append(more)
    }
    content.append(actions)
  }

  const unbind = onGuestBookingResume(() => void refresh())
  void refresh()
  return {
    section,
    dispose: () => {
      disposed = true
      pending?.controller.abort()
      unbind()
      section.remove()
    }
  }
}
