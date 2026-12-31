import type { GuestVenueDateExceptionDto, GuestVenueScheduleDayDto } from '../api/guestDtos'
import { el } from './dom'

function formatGuestScheduleDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value
}

function guestScheduleDayLabel(weekday: number): string {
  return ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'][weekday - 1] ?? String(weekday)
}

function guestScheduleHoursLabel(
  hours: Pick<GuestVenueScheduleDayDto, 'opensAt' | 'closesAt' | 'isClosed'>
): string {
  if (hours.isClosed) return 'Закрыто'
  if (hours.opensAt === hours.closesAt) return 'Круглосуточно'
  return `${hours.opensAt}–${hours.closesAt}`
}

export function renderGuestSchedule(
  weeklyHours: GuestVenueScheduleDayDto[],
  dateExceptions: GuestVenueDateExceptionDto[],
  collapsible: boolean
): HTMLElement | null {
  if (!weeklyHours.length && !dateExceptions.length) return null

  const section = el(collapsible ? 'details' : 'section', { className: 'card venue-info-section guest-venue-schedule' })
  section.appendChild(el(collapsible ? 'summary' : 'h4', { text: 'График работы' }))

  if (weeklyHours.length) {
    const weeklyList = el('div', { className: 'guest-venue-schedule-list' })
    weeklyHours.forEach((day) => {
      weeklyList.appendChild(
        el('p', {
          text: `${guestScheduleDayLabel(day.weekday)} · ${guestScheduleHoursLabel(day)}`
        })
      )
    })
    section.appendChild(weeklyList)
  }

  if (dateExceptions.length) {
    section.appendChild(el('h5', { text: 'Исключения по датам' }))
    const exceptionList = el('div', { className: 'guest-venue-schedule-list' })
    dateExceptions.forEach((exception) => {
      const item = el('div', { className: 'guest-venue-schedule-exception' })
      item.appendChild(
        el('p', {
          text: `${formatGuestScheduleDate(exception.serviceDate)} · ${guestScheduleHoursLabel(exception)}`
        })
      )
      const guestNote = exception.guestNote?.trim()
      if (guestNote) {
        item.appendChild(el('p', { className: 'status', text: guestNote }))
      }
      exceptionList.appendChild(item)
    })
    section.appendChild(exceptionList)
  }

  return section
}
