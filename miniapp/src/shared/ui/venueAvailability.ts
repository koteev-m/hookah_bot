import type { GuestVenueAvailabilityDto } from '../api/venueDtos'
import { el } from './dom'

const publicationLabels: Record<string, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликовано',
  HIDDEN: 'Скрыто',
  PAUSED: 'На паузе',
  SUSPENDED: 'Заблокировано',
  ARCHIVED: 'В архиве',
  DELETED: 'Удалено'
}

const publicationRestrictions: Record<string, string> = {
  DRAFT: 'Карточка не опубликована и не видна гостям.',
  HIDDEN: 'Заведение скрыто от гостей.',
  PAUSED: 'Заведение на паузе.',
  SUSPENDED: 'Работа заведения приостановлена.',
  ARCHIVED: 'Заведение в архиве.',
  DELETED: 'Заведение удалено.'
}

const subscriptionRestrictions: Record<string, string> = {
  canceled: 'Подписка отменена.',
  suspended: 'Подписка приостановлена.',
  suspended_by_platform: 'Подписка заблокирована платформой.'
}

export function publicationLabel(venueStatus?: string | null) {
  return publicationLabels[venueStatus?.trim().toUpperCase() ?? ''] ?? 'Не подтверждена'
}

export function publicationRow(venueStatus?: string | null) {
  return el('p', { text: `Публикация: ${publicationLabel(venueStatus)}` })
}

export function guestAvailabilityRows(
  availability?: GuestVenueAvailabilityDto | null,
  venueStatus?: string | null,
  billing?: { subscriptionStatus?: string | null }
) {
  const status = venueStatus?.trim().toUpperCase() ?? ''
  const publicationRestriction = publicationRestrictions[status]
  const summary = availability?.available === true ? 'Доступно'
    : availability?.available === false || publicationRestriction ? 'Недоступно'
      : 'Не подтверждена'
  const rows = [el('p', { text: `Доступность для гостей: ${summary}` })]
  let reason: string | null = null
  if (availability?.available === false) {
    if (availability.reason === 'SUBSCRIPTION_BLOCKED' && billing) {
      reason = subscriptionRestrictions[billing.subscriptionStatus?.trim().toLowerCase() ?? '']
        ?? 'Состояние подписки не подтверждено.'
    } else if (availability.reason === 'MAINTENANCE') {
      reason = 'Гостевой доступ временно закрыт на время технических работ.'
    } else if (availability.reason === 'VENUE_NOT_AVAILABLE') {
      reason = publicationRestriction ?? 'Заведение сейчас недоступно для гостей.'
    } else {
      reason = 'Доступ для гостей ограничен. Обратитесь к владельцу заведения.'
    }
  } else if (!availability) {
    reason = publicationRestriction ?? (!publicationLabels[status] ? 'Статус публикации не подтверждён.' : null)
  }
  if (reason) rows.push(el('p', { text: `Причина: ${reason}` }))
  return rows
}
