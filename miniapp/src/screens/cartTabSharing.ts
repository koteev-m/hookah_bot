import './guestBill.css'
import { guestPreviewTabShare, guestSharePersonalTab } from '../shared/api/guestApi'
import type { GuestTabDto, GuestTabSharePreview, GuestTabShareRequest } from '../shared/api/guestDtos'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'
import { formatGuestTabLabel } from '../shared/utils/guestTabLabels'

export async function requestTabShare(
  backendUrl: string,
  input: GuestTabShareRequest,
  pending: GuestTabSharePreview | null,
  actor: number,
  deps: Parameters<typeof guestPreviewTabShare>[2],
  signal: AbortSignal
) {
  const result = pending
    ? await guestSharePersonalTab(backendUrl, {
      ...input, expectedOrderId: pending.orderId, expectedVersion: pending.version, consent: true
    }, deps, signal)
    : await guestPreviewTabShare(backendUrl, input, deps, signal)
  if (!result.ok) {
    const { status, message, code } = result.error
    if (pending && (!status || status >= 500)) return {
      error: 'Результат не получен. Повторите подтверждение, чтобы проверить тот же перенос.', retry: true
    }
    return { error: code === 'ACCOUNTING_CONFLICT' && message ? message :
      'Не удалось проверить счета. Обновите визит и повторите.', retry: false }
  }
  if (!pending && 'version' in result.data && result.data.personalTabId === input.personalTabId &&
      (result.data.sharedTabId ?? null) === input.sharedTabId && result.data.version &&
      ((result.data.orderId ?? 0) > 0 || (result.data.orderId == null && !input.sharedTabId && !result.data.personalItems.length))) {
    return { preview: result.data }
  }
  if (pending && 'tab' in result.data) {
    const tab = result.data.tab
    if (tab.type === 'SHARED' && tab.ownerUserId === actor && tab.status === 'ACTIVE' && tab.canAddItems !== false &&
        tab.tableSessionId === input.tableSessionId && Number.isSafeInteger(tab.id) && tab.id > 0 &&
        tab.id !== input.personalTabId && (!input.sharedTabId || tab.id === input.sharedTabId)) return { shared: tab }
  }
  return { error: 'Не удалось подтвердить результат. Проверьте выбранный счёт.', retry: false }
}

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

export function renderTabSharing(root: HTMLElement, view: ShareView) {
  const { personal, owned, selected, preview } = view
  root.replaceChildren()
  root.hidden = !personal || !selected || selected.id !== personal.id
  if (root.hidden || !personal || !selected) return
  const action = (text: string, onClick: () => void, primary = false) => {
    const button = el('button', { className: primary ? '' : 'button-secondary', text })
    button.disabled = view.busy
    button.onclick = onClick
    return button
  }
  if (!preview) {
    if (owned.length && !personal.hasPersonalItems) {
      root.appendChild(el('p', { text: owned.some(tab => tab.canAddItems !== false)
        ? 'Для заказа вместе выберите свой общий счёт в корзине.'
        : 'Общий счёт уже в расчёте. Для нового заказа обратитесь к сотруднику.' }))
    } else if (owned.length > 1) {
      const details = el('details', { className: 'guest-bill-choices' })
      append(details, el('summary', { text: 'Сделать счёт общим' }),
        el('p', { text: 'У вас несколько общих счетов. Выберите, куда перенести позиции, затем проверьте итог.' }))
      for (const tab of owned) {
        const name = formatGuestTabLabel(tab, view.readable)
        if (tab.canAddItems === false) details.appendChild(el('p', { text: name + ' · идёт расчёт' }))
        else details.appendChild(action(name, () => view.check(tab)))
      }
      root.appendChild(details)
    } else if (owned[0]?.canAddItems === false) {
      root.appendChild(el('p', { text: 'Общий счёт уже в расчёте. Для переноса обратитесь к сотруднику.' }))
    } else {
      append(root, action('Сделать счёт общим', () => view.check(owned[0])),
        el('span', { className: 'guest-bill-caption', text: owned.length ? 'Перенести позиции в свой общий счёт' : 'Чтобы пригласить друзей' }))
    }
    return
  }

  const merge = preview.sharedTabId != null
  const target = owned.find(tab => tab.id === preview.sharedTabId)
  const targetName = target ? formatGuestTabLabel(target, view.readable) : 'Общий счёт'
  const total = (value: number) => formatPrice(value, 'RUB')
  const title = el('h3', { text: merge ? 'Перенести позиции?' : 'Сделать счёт общим?' })
  title.tabIndex = -1
  const items = (label: string, lines: GuestTabSharePreview['personalItems']) => {
    if (label) root.appendChild(el('strong', { text: label }))
    if (!lines.length) root.appendChild(el('span', { text: 'Пока нет позиций' }))
    for (const line of lines) {
      const row = el('div', { className: 'order-bill-row' })
      append(row, el('span', { text: `${line.name} ×\u00a0${line.qty}` }), el('strong', { text: total(line.payableMinor) }))
      root.appendChild(row)
      if (line.discountMinor > 0) {
        root.appendChild(el('span', { className: 'disabled-reason', text: `Учтена скидка ${total(line.discountMinor)}` }))
      }
    }
  }
  root.appendChild(title)
  items(merge ? 'С личного счёта' : '', preview.personalItems)
  if (merge) items(targetName, preview.sharedItems)
  const result = el('div', { className: 'order-bill-row order-bill-total' })
  append(result, el('span', { text: merge ? 'После переноса' : 'Итого' }), el('strong', { text: total(preview.totalMinor) }))
  const visibility = preview.otherMemberCount > 0
    ? `Участники (${preview.otherMemberCount}) и те, кто вступит по приглашению, увидят ваши позиции, суммы и комментарии.`
    : 'Участники, которые вступят по приглашению, увидят состав, сумму и комментарии.'
  append(root, result, el('p', {
    text: (merge ? 'Личный счёт закроется. ' : 'Все позиции сохранятся. ') + visibility +
      ' Корзина сохранится, новые заказы пойдут в общий счёт.'
  }), preview.includesStaffItems ? el('p', {
    text: 'За позиции сотрудника на общем счёте персональных начислений по программе лояльности не будет.'
  }) : null, action(merge ? 'Перенести в общий счёт' : 'Сделать общим', view.confirm, true),
  action('Отмена', view.cancel))
}
