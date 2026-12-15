import type { GuestTabDto, GuestTabSharePreview } from '../shared/api/guestDtos'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'
import { formatGuestTabLabel } from '../shared/utils/guestTabLabels'

type ShareView = {
  selected: GuestTabDto | null
  personal?: GuestTabDto
  owned: GuestTabDto[]
  readable: GuestTabDto[]
  preview: GuestTabSharePreview | null
  busy: boolean
  check: (target?: GuestTabDto) => void
  confirm: () => void
  cancel: () => void
}

export function renderCartTabSharing(root: HTMLElement, view: ShareView) {
  const { personal, owned, selected, preview } = view
  root.replaceChildren()
  root.hidden = !personal || !selected || !(selected.id === personal.id || owned.some(tab => tab.id === selected.id))
  if (root.hidden || !personal || !selected) return
  const action = (text: string, onClick: () => void, primary = false) => {
    const button = el('button', { className: primary ? '' : 'button-secondary', text })
    button.disabled = view.busy
    button.onclick = onClick
    return button
  }
  if (!preview) {
    if (selected.id === personal.id) {
      root.appendChild(action('Сделать счёт общим', () => view.check()))
    }
    if (!owned.length) return
    const mergeWith = selected.id === personal.id ? owned : [selected]
    if (mergeWith.length === 1) {
      root.appendChild(action('Объединить личный и общий счета', () => view.check(mergeWith[0])))
    } else {
      const details = el('details')
      append(details, el('summary', { text: 'Объединить личный и общий счета' }))
      const list = el('div', { className: 'cart-account-actions' })
      for (const tab of mergeWith) {
        list.appendChild(action(`${formatGuestTabLabel(tab, view.readable)} · №${tab.id}`, () => view.check(tab)))
      }
      details.appendChild(list)
      root.appendChild(details)
    }
    return
  }

  const merge = preview.sharedTabId != null
  const target = merge ? `${preview.sharedLabel || 'Общий счёт'} · №${preview.sharedTabId}` : 'Новый общий счёт'
  const total = (value: number) => formatPrice(value, 'RUB')
  const title = el('h3', { text: merge ? 'Объединить счета?' : 'Сделать счёт общим?' })
  title.tabIndex = -1
  const items = (label: string, lines: GuestTabSharePreview['personalItems']) => {
    root.appendChild(el('strong', { text: label }))
    if (!lines.length) root.appendChild(el('span', { text: 'Пока нет позиций' }))
    for (const line of lines) {
      const row = el('div', { className: 'order-bill-row' })
      append(row, el('span', { text: `${line.name} × ${line.qty}` }), el('strong', { text: total(line.payableMinor) }))
      root.appendChild(row)
      if (line.discountMinor > 0) {
        root.appendChild(el('span', { className: 'disabled-reason', text: `Учтена скидка ${total(line.discountMinor)}` }))
      }
    }
  }
  root.appendChild(title)
  items('С личного счёта', preview.personalItems)
  if (merge) items(target, preview.sharedItems)
  const result = el('div', { className: 'order-bill-row order-bill-total' })
  append(result, el('span', { text: merge ? 'После объединения' : target }), el('strong', { text: total(preview.totalMinor) }))
  const visibility = preview.otherMemberCount > 0
    ? `Участники (${preview.otherMemberCount}) и те, кто вступит по приглашению, увидят ваши позиции, суммы и комментарии.`
    : 'Ваши позиции, суммы и комментарии увидят только те, кто вступит по приглашению.'
  append(root, result, el('p', {
    text: visibility + ' Личный счёт закроется. Корзина сохранится, новые заказы пойдут в общий счёт.'
  }), preview.includesStaffItems ? el('p', {
    text: 'За позиции сотрудника на общем счёте персональных начислений по программе лояльности не будет.'
  }) : null, action(merge ? 'Подтвердить объединение' : 'Подтвердить и открыть доступ', view.confirm, true),
  action('Отмена', view.cancel))
}
