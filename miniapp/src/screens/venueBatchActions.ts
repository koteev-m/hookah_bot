import type { OrderBatchDto, OrderDetailDto } from '../shared/api/venueDtos'
import { venueRejectOrderBatch, venueUpdateOrderBatchStatus } from '../shared/api/venueApi'
import type { RequestDependencies } from '../shared/api/request'
import { append, el } from '../shared/ui/dom'

export const REJECT_REASONS = [
  { value: 'NO_STOCK', label: 'Нет в наличии' },
  { value: 'CUSTOMER_REQUEST', label: 'Запрос клиента' },
  { value: 'OTHER', label: 'Другое' }
]

export type BatchAction =
  | { nextStatus: 'accepted' | 'delivered' }
  | { nextStatus: 'rejected'; reasonCode: string; reasonText?: string }

export type BatchActions = {
  canUpdate: boolean
  canReject: boolean
  onBatch: (batch: OrderBatchDto, action: BatchAction) => void
}

// Rebind only the still actionable batch, never its old authorization or handlers.
export function keepRejectionDrafts(root: HTMLElement) {
  const drafts = Array.from(root.querySelectorAll<HTMLElement>('[data-reject-batch]:not([hidden])')).map(panel => {
    const field = panel.querySelector('input')!
    return { id: panel.dataset.rejectBatch!, reason: panel.querySelector('select')!.value, comment: field.value,
      focus: panel.contains(document.activeElement), typing: document.activeElement === field,
      start: field.selectionStart, end: field.selectionEnd }
  })
  return () => {
    for (const draft of drafts) {
      const panel = root.querySelector<HTMLElement>(`[data-reject-batch="${draft.id}"]`)
      if (!panel) continue
      const reason = panel.querySelector('select')!
      const comment = panel.querySelector('input')!
      reason.value = draft.reason
      comment.value = draft.comment
      panel.dispatchEvent(new Event('restore-rejection'))
      if (draft.focus) (draft.typing ? comment : reason).focus({ preventScroll: true })
      if (draft.typing) comment.setSelectionRange(draft.start, draft.end)
    }
  }
}

export function renderBatchActions(card: HTMLElement, batch: OrderBatchDto, label: string, handlers: BatchActions, compact = false) {
  if (!handlers.canUpdate) return
  const fresh = batch.status === 'new'
  if (!fresh && !['accepted', 'cooking', 'delivering'].includes(batch.status)) return
  const controls = el('div', { className: 'order-actions' })
  const units = batch.items.reduce((count, item) =>
    item.itemStatus === 'active' && !item.isExcluded ? count + item.qty : count, 0)
  const issue = units === 1 ? 'Выдать' : units > 1 ? 'Выдать всё' : 'Подтвердить выдачу отправки'
  const text = fresh ? (compact ? 'Принять' : 'Принять позиции') : issue
  if (!fresh && !units && batch.items.length) {
    card.append(el('p', { className: 'order-batch-comment', text: 'В счёте нет действующих позиций этой отправки. Проверьте фактическую выдачу.' }))
  }
  const submit = el('button', { className: 'button-small', text })
  submit.addEventListener('click', () => handlers.onBatch(batch, { nextStatus: fresh ? 'accepted' : 'delivered' }))
  controls.append(submit)
  if (compact || batch.items.every(item => !item.isExcluded && item.itemStatus === 'active')) card.append(controls)
  else card.append(el('p', { className: 'order-batch-comment', text: 'Только действующие позиции этой отправки' }), controls)
  if (!fresh || !handlers.canReject) return

  const reject = el('button', { className: 'button-small button-secondary', text: compact ? 'Отклонить' : 'Отклонить отправку' })
  const panel = el('div')
  panel.hidden = true
  panel.dataset.rejectBatch = String(batch.batchId)
  reject.setAttribute('aria-expanded', 'false')
  const reason = el('select', { className: 'venue-select' })
  const comment = el('input', { className: 'venue-input' })
  comment.maxLength = 1000
  for (const option of REJECT_REASONS) reason.append(new Option(option.label, option.value))
  const confirm = el('button', { className: 'button-small', text: 'Подтвердить отказ' })
  const cancel = el('button', { className: 'button-small button-secondary', text: 'Отмена' })
  panel.append(
    el('p', { text: `${label}. Все позиции этой отправки будут исключены из оплаты. Остальные отправки и счета сохранятся. Отменить отказ нельзя.` }),
    append(el('label', { text: 'Причина отказа' }), reason),
    append(el('label', { text: 'Комментарий (необязательно)' }), comment),
    append(el('div', { className: 'order-actions' }), confirm, cancel)
  )
  const toggle = (open: boolean) => {
    panel.hidden = !open
    submit.disabled = open
    reject.setAttribute('aria-expanded', String(open))
    if (open) reason.focus()
    else reject.focus()
  }
  panel.addEventListener('restore-rejection', () => {
    panel.hidden = false
    submit.disabled = true
    reject.setAttribute('aria-expanded', 'true')
  })
  reject.addEventListener('click', () => toggle(panel.hidden))
  cancel.addEventListener('click', () => toggle(false))
  confirm.addEventListener('click', () => handlers.onBatch(batch, {
    nextStatus: 'rejected', reasonCode: reason.value, reasonText: comment.value.trim() || undefined
  }))
  controls.append(reject)
  card.append(panel)
}

export function confirmReward(order: OrderDetailDto, batch: OrderBatchDto) {
  const reward = order.loyaltyRewards?.some(reward => reward.status === 'RESERVED' &&
    reward.origin === 'PAYMENT_POLICY' && batch.items.some(item => item.batchItemId === reward.batchItemId))
  return !reward || window.confirm(
    'Подтвердить выдачу всех действующих позиций этой отправки? Её награды станут использованными. Обычная отмена их не вернёт. Бонусы за счёт заведения будут учтены без изменения счёта гостя.'
  )
}

export async function changeBatch(backendUrl: string, venueId: number, orderId: number,
  batch: OrderBatchDto, action: BatchAction, deps: RequestDependencies) {
  const batchId = batch.batchId
  const expectedTabId = batch.tabId ?? null
  return action.nextStatus === 'rejected'
    ? await venueRejectOrderBatch(backendUrl, { venueId, orderId, body: {
      batchId, expectedTabId, expectedStatus: 'new', reasonCode: action.reasonCode, reasonText: action.reasonText
    } }, deps)
    : await venueUpdateOrderBatchStatus(backendUrl, { venueId, orderId, body: {
      batchId, expectedTabId, expectedStatus: batch.status, nextStatus: action.nextStatus
    } }, deps)
}
