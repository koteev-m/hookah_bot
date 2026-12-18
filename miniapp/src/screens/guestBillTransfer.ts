import type { GuestTabShareLine } from '../shared/api/guestDtos'
import { append, el } from '../shared/ui/dom'

export function transferAmount(minor: number) {
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB',
    minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(minor / 100)
}

export function guestAuthor(label?: string | null) {
  return label && /^(Гость( [1-9]\d*)?|Сотрудник)$/.test(label) ? label : ''
}

export function validPositions(items: GuestTabShareLine[], total: number) {
  return Number.isSafeInteger(total) && total >= 0 && Array.isArray(items) && items.length > 0 &&
    items.every(item => item && typeof item.name === 'string' && Number.isSafeInteger(item.qty) && item.qty > 0 &&
      Number.isSafeInteger(item.payableMinor) && item.payableMinor >= 0)
}

export function transferItems(label: string, items: GuestTabShareLine[], amount: number) {
  const lines = el('div')
  for (const item of items) {
    append(lines, append(el('div', { className: 'order-bill-row' }),
      el('span', { text: item.name + ' × ' + item.qty }),
      el('strong', { text: transferAmount(item.payableMinor) })))
    if (item.discountMinor > 0) lines.append(el('small', { text: 'С учётом скидки ' + transferAmount(item.discountMinor) }))
  }
  return positionList(label + ' · ' + items.length, transferAmount(amount), lines)
}

export function positionList(label: string, amount: string, lines: HTMLElement) {
  const details = el('details', { className: 'guest-transfer-lines' })
  const summary = el('summary')
  append(summary, el('span', { text: label }), el('strong', { text: amount }))
  append(details, summary, lines)
  return details
}

function panel() {
  return el('div', { className: 'guest-transfer' })
}

export function joinWithPositions(
  positions: HTMLElement, destinationHint: string, request: HTMLButtonElement, joinOnly: HTMLButtonElement
) {
  request.textContent = 'Вступить и объединить'
  joinOnly.textContent = 'Вступить без переноса'
  return append(panel(), positions, el('p', {
    text: 'Организатор увидит состав и сумму. До его согласия позиции остаются на личном счёте. Затем участники увидят позиции, суммы и комментарии.'
  }), el('p', { text: destinationHint }), request, joinOnly)
}

export function pendingTransfer(personalAmount: string, withdraw: HTMLButtonElement) {
  withdraw.textContent = 'Отозвать запрос'
  return append(panel(), el('p', {
    text: 'Вы уже в общем счёте. Ждём согласия организатора. Пока ' + personalAmount + ' на вашем личном счёте.'
  }), withdraw)
}

export function organizerProposal(
  guest: string, positions: HTMLElement, current: string, result: string, others: number,
  accept: HTMLButtonElement, decline: HTMLButtonElement
) {
  accept.textContent = 'Объединить · ' + result
  decline.textContent = 'Отклонить перенос'
  const heading = el('strong', { text: guest + ' хочет добавить свои позиции' })
  const queue = others > 0 ? el('span', { className: 'guest-bill-caption', text: 'Ещё запросов: ' + others }) : null
  return append(panel(), heading, queue, positions,
    el('p', { text: 'Сейчас ' + current + ' · После объединения ' + result }), accept, decline)
}
