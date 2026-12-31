import type { GuestBookingResponse } from '../api/guestDtos'

const ACTIVE_BOOKING_PAST_GRACE_MS = 2 * 60 * 60 * 1000
const ACTIVE_BOOKING_STATUSES = new Set(['pending', 'confirmed', 'changed'])
const HOLD_STATUS_SET = new Set(['confirmed', 'changed'])

function bookingStatusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case 'pending':
      return 'ожидает подтверждения'
    case 'confirmed':
      return 'подтверждена'
    case 'changed':
      return 'предложено другое время'
    case 'canceled':
      return 'отменена'
    case 'expired':
      return 'истекла'
    case 'seated':
      return 'гость пришёл'
    case 'no_show':
      return 'не пришёл'
    default:
      return status
  }
}

export function displayBookingTime(booking: GuestBookingResponse): string {
  if (booking.scheduledAtDisplay) return booking.scheduledAtDisplay
  const [year, month, day] = bookingDateValue(booking).split('-')
  return day ? `${day}.${month}.${year}, ${bookingTimeValue(booking)}` : booking.scheduledAt
}

function displayBookingStatus(booking: GuestBookingResponse): string {
  return booking.statusLabel || bookingStatusLabel(booking.status)
}

export function isActiveBooking(booking: GuestBookingResponse): boolean {
  if (!ACTIVE_BOOKING_STATUSES.has(booking.status.toLowerCase())) {
    return false
  }
  if (booking.arrivalDeadlineAt) {
    const deadlineMs = new Date(booking.arrivalDeadlineAt).getTime()
    if (!Number.isNaN(deadlineMs)) {
      return deadlineMs >= Date.now()
    }
  }
  const scheduledAtMs = new Date(booking.scheduledAt).getTime()
  if (Number.isNaN(scheduledAtMs)) {
    return true
  }
  return scheduledAtMs + ACTIVE_BOOKING_PAST_GRACE_MS >= Date.now()
}

export function shouldShowHoldDeadline(booking: GuestBookingResponse): boolean {
  return HOLD_STATUS_SET.has(booking.status.toLowerCase()) && Boolean(booking.arrivalDeadlineTimeDisplay)
}

export function bookingDateValue(booking: GuestBookingResponse): string {
  return booking.scheduledLocalDate || booking.scheduledAt.slice(0, 10)
}

export function bookingTimeValue(booking: GuestBookingResponse): string {
  return booking.scheduledLocalTime || booking.scheduledAt.slice(11, 16)
}

export function guestBookingStatusText(booking: GuestBookingResponse): string {
  switch (booking.status.toLowerCase()) {
    case 'confirmed':
      return '✅ Бронь подтверждена заведением'
    case 'changed':
      return '🔄 Заведение предложило другое время'
    case 'pending':
      return '⏳ Ожидает подтверждения заведения'
    default:
      return `Статус: ${displayBookingStatus(booking)}`
  }
}
