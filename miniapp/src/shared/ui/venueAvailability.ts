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
  SUSPENDED: 'Публикация приостановлена. Источник ограничения неизвестен.',
  ARCHIVED: 'Заведение в архиве.',
  DELETED: 'Заведение удалено.'
}

const subscriptionRestrictions: Record<string, string> = {
  canceled: 'Подписка отменена.',
  suspended: 'Подписка приостановлена.',
  suspended_by_platform: 'Подписка ограничивает доступ. Источник ограничения неизвестен.'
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
  const restrictions = availability?.restrictions ?? (availability?.reason ? [availability.reason] : [])
  for (const restriction of restrictions) {
    const copy = (() => {
      switch (restriction) {
        case 'VENUE_NOT_AVAILABLE':
          return publicationRestriction ?? 'Заведение сейчас недоступно для гостей.'
        case 'PUBLICATION_PLATFORM_MANUAL':
          return 'Публикация ограничена вручную платформой.'
        case 'PUBLICATION_SUSPENSION_UNKNOWN':
          return 'Публикация приостановлена. Источник ограничения неизвестен.'
        case 'SUBSCRIPTION_BILLING_RULES':
          return billing ? 'Доступ ограничен по правилам биллинга после истечения срока оплаты.' : 'Доступ ограничен.'
        case 'SUBSCRIPTION_SUSPENSION_UNKNOWN':
          return billing ? 'Подписка ограничивает доступ. Источник ограничения неизвестен.' : 'Доступ ограничен.'
        case 'SUBSCRIPTION_BLOCKED':
          return billing
            ? subscriptionRestrictions[billing.subscriptionStatus?.trim().toLowerCase() ?? '']
              ?? 'Гостевой доступ ограничен по подписке.'
            : 'Доступ для гостей ограничен. Обратитесь к владельцу заведения.'
        case 'MAINTENANCE':
          return 'Гостевой доступ временно закрыт на время технических работ.'
        case 'GUEST_ACCESS_RESTRICTED':
          return 'Доступ для гостей ограничен. Обратитесь к владельцу заведения.'
      }
    })()
    rows.push(el('p', { text: `Причина: ${copy}` }))
  }
  if (!availability && publicationRestriction) rows.push(el('p', { text: `Причина: ${publicationRestriction}` }))
  if (!availability && !publicationLabels[status]) rows.push(el('p', { text: 'Причина: Статус публикации не подтверждён.' }))
  return rows
}
