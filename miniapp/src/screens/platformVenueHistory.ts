import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { platformGetVenueHistory } from '../shared/api/platformApi'
import type { PlatformVenueHistoryEntry } from '../shared/api/platformDtos'
import type { RequestDependencies } from '../shared/api/request'
import { append, el } from '../shared/ui/dom'
import { invoiceStatusLabel } from '../shared/ui/billingStatus'
import { publicationLabel } from '../shared/ui/venueAvailability'

const operationLabels: Record<PlatformVenueHistoryEntry['operation'], string> = {
  VENUE_CREATE: 'Создание кабинета заведения',
  VENUE_OWNER_ASSIGN: 'Назначение владельца',
  VENUE_OWNER_REVOKE: 'Отзыв доступа владельца',
  VENUE_OWNER_ROLE_CHANGED: 'Изменение роли владельца',
  VENUE_OWNER_INVITE_CREATE: 'Создание приглашения владельца',
  VENUE_OWNER_INVITE_ACCEPT: 'Принятие приглашения владельца',
  VENUE_STATUS_CHANGE: 'Изменение статуса публикации',
  BILLING_INVOICE_CORRECTED: 'Исправление счёта подписки'
}

const inviteOutcomes = {
  GRANTED: 'Пользователь получил доступ владельца.',
  ROLE_CHANGED: 'Роль пользователя изменена на «Владелец».',
  UNCHANGED: 'Доступ пользователя не изменился.'
}

const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' })

function renderEntry(entry: PlatformVenueHistoryEntry) {
  const row = el('li', { className: 'card platform-venue-facts' })
  const date = new Date(entry.occurredAt)
  const time = el('time', { text: dateFormat.format(date), className: 'platform-venue-muted' })
  time.dateTime = entry.occurredAt
  const actor = entry.actorUserId ? `пользователь №${entry.actorUserId}` : 'неизвестен'
  append(row, time, el('h4', { text: operationLabels[entry.operation] }), el('p', { text: `Исполнитель: ${actor}` }))

  if (['VENUE_OWNER_ASSIGN', 'VENUE_OWNER_REVOKE', 'VENUE_OWNER_INVITE_ACCEPT', 'VENUE_OWNER_ROLE_CHANGED'].includes(entry.operation)) {
    const target = entry.targetUserId ? `пользователь №${entry.targetUserId}` : 'неизвестен'
    append(row, el('p', { text: `Затронутый пользователь: ${target}` }))
  }
  if (entry.operation === 'VENUE_OWNER_ROLE_CHANGED') {
    append(row, el('p', { text: entry.gainedOwnerAccess ? 'Предоставлен доступ владельца.' : 'Снят доступ владельца.' }))
  }
  if (entry.operation === 'VENUE_OWNER_INVITE_ACCEPT') {
    append(row, el('p', { text: entry.inviteOutcome ? inviteOutcomes[entry.inviteOutcome] : 'Изменение доступа неизвестно.' }))
  }
  if (entry.operation === 'VENUE_STATUS_CHANGE') {
    const before = entry.fromStatus ? publicationLabel(entry.fromStatus) : 'Неизвестно'
    const after = entry.toStatus ? publicationLabel(entry.toStatus) : 'Неизвестно'
    append(row, el('p', { text: `${before} → ${after}` }))
  }
  if (entry.operation === 'VENUE_CREATE') {
    append(row, el('p', { text: `При создании: ${entry.toStatus ? publicationLabel(entry.toStatus) : 'статус неизвестен'}` }))
  }
  if (entry.operation === 'BILLING_INVOICE_CORRECTED') {
    const original = entry.invoiceId ? `Счёт №${entry.invoiceId}` : 'Номер исходного счёта неизвестен'
    const status = entry.invoiceStatus ? invoiceStatusLabel(entry.invoiceStatus) : 'Итоговый статус неизвестен'
    const previous = entry.previousInvoiceStatus ? `${invoiceStatusLabel(entry.previousInvoiceStatus)} → ` : ''
    const replacement = entry.replacementInvoiceId
      ? `Выставлен новый счёт №${entry.replacementInvoiceId}`
      : entry.replacementRecorded === false ? 'Новый счёт не выставлялся' : 'Сведения о перевыпуске неизвестны'
    append(row, el('p', { text: `${original} · ${previous}${status}` }), el('p', { text: replacement }))
  }
  return row
}

export function mountPlatformVenueHistory(
  root: HTMLElement,
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies
) {
  const list = el('ol', { className: 'platform-venue-stack platform-venue-history-list' })
  list.setAttribute('role', 'list')
  const status = el('p', { className: 'status' })
  status.setAttribute('role', 'status')
  const pageButton = el('button', { className: 'button-secondary', text: 'Показать ещё' })
  append(root, list, status, pageButton)

  let controller: AbortController | undefined
  let beforeId: string | undefined

  const load = async () => {
    if (controller) return
    const request = new AbortController()
    controller = request
    const paginationHadFocus = document.activeElement === pageButton
    pageButton.disabled = true
    status.textContent = 'Загрузка истории…'
    list.setAttribute('aria-busy', 'true')
    const result = await platformGetVenueHistory(backendUrl, venueId, beforeId, deps, request.signal)
    if (controller !== request) return
    controller = undefined
    pageButton.disabled = false
    list.removeAttribute('aria-busy')
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      status.textContent = beforeId ? 'Не удалось загрузить следующие операции.' : 'Не удалось загрузить историю операций.'
      pageButton.textContent = 'Повторить'
      pageButton.hidden = false
      return
    }
    const newRows = result.data.entries.map(renderEntry)
    append(list, ...newRows)
    beforeId = result.data.nextBeforeId ?? undefined
    status.textContent = list.childElementCount ? '' : 'Для этого заведения пока нет операций в истории.'
    if (newRows.length && paginationHadFocus && [pageButton, document.body].some(node => document.activeElement === node)) {
      newRows[0].tabIndex = -1
      newRows[0].focus()
    }
    pageButton.hidden = !beforeId
    pageButton.textContent = 'Показать ещё'
  }

  pageButton.addEventListener('click', load)
  return {
    open: () => {
      beforeId = undefined
      list.replaceChildren()
      pageButton.hidden = true
      void load()
    },
    close: () => {
      controller?.abort()
      controller = undefined
      list.replaceChildren()
      status.textContent = ''
      pageButton.hidden = true
    }
  }
}
