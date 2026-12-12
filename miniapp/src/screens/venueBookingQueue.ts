import type {
  VenueBookingDto, VenueBookingOutcome, VenueBookingQueueParams, VenueBookingSection
} from '../shared/api/venueDtos'

export const bookingSections = {
  requests: 'Заявки',
  expected: 'Ждём гостей',
  history: 'История'
} as const

export const bookingOutcomes = {
  SEATED: 'Пришли',
  CANCELED: 'Отменены',
  NO_SHOW: 'Не пришли',
  EXPIRED: 'Истёк срок'
} as const

export function sectionForBooking(booking: VenueBookingDto): VenueBookingSection | null {
  switch (booking.status) {
    case 'pending':
    case 'changed': return 'requests'
    case 'confirmed': return 'expected'
    case 'seated':
    case 'canceled':
    case 'no_show':
    case 'expired': return 'history'
    default: return null
  }
}

export function readBookingQueue(value: string | null, canManage: boolean): VenueBookingQueueParams {
  const [section, date, outcome, unread] = (value ?? '').split('~')
  const activeSection = section === 'requests' || section === 'attention' ? 'requests'
    : section === 'history' && canManage ? 'history' : 'expected'
  return {
    section: activeSection,
    date: /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? date : undefined,
    outcome: activeSection === 'history' && Object.hasOwn(bookingOutcomes, outcome ?? '')
      ? outcome as VenueBookingOutcome : undefined,
    unread: canManage && (unread === 'unread' || section === 'unread')
  }
}

export function bookingQueueContext(queue: VenueBookingQueueParams): string {
  return [queue.section, queue.date ?? '', queue.outcome ?? '', queue.unread ? 'unread' : ''].join('~').replace(/~+$/, '')
}

// The hall focuses a visit by its booking. Back resolves the booking again under current permissions.
export function bookingVisitHref(
  venueId: number, bookingId: number, queue: string | null, fromHome: boolean, canViewHistory: boolean
): string {
  const query = new URLSearchParams({ bookingVenue: String(venueId), visitBookingId: String(bookingId) })
  if (queue) query.set('queue', queue)
  if (canViewHistory && (queue || fromHome)) {
    query.set('bookingId', String(bookingId))
    if (fromHome) query.set('bookingHomeVenue', String(venueId))
  }
  return `#/hall?${query}`
}

export function nextBookingDate(date: string): string {
  const time = new Date(`${date}T00:00:00Z`)
  time.setUTCDate(time.getUTCDate() + 1)
  return time.toISOString().slice(0, 10)
}

export function bookingDateHeading(date: string, today?: string): string {
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return date
  const formatted = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', timeZone: 'UTC',
    year: today && date.slice(0, 4) !== today.slice(0, 4) ? 'numeric' : undefined
  }).format(parsed)
  const relative = date === today ? 'Сегодня' : today && date === nextBookingDate(today) ? 'Завтра' : ''
  return relative ? `${relative}, ${formatted}` : formatted
}
