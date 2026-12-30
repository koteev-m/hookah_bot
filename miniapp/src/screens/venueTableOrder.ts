import { changeBatch, confirmReward, keepRejectionDrafts, renderBatchActions, type BatchAction } from './venueBatchActions'
import type { OrderBatchDto, OrderDetailDto } from '../shared/api/venueDtos'
import { seatingDeps, venueDate } from '../shared/api/seating'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'

export const serviceMoney = (minor: number, currency: string) =>
  Number.isSafeInteger(minor) ? formatPrice(minor, currency).replace(/,00(?=\s)/, '') : '—'

type Options = {
  url: string; timezone: string; focus: number | null; canUpdate: boolean; canReject: boolean
  backendUrl: string; venueId: number; current: () => boolean; revoked: () => void
  changing: (pending: boolean) => void
  refresh: (message: string) => Promise<void>
}

export function renderTableOrder(root: HTMLElement, order: OrderDetailDto, options: Options) {
  const restore = keepRejectionDrafts(root)
  const first = !root.querySelector('.service-order-head')
  const historyOpen = root.querySelector('details')?.open
  const details = el('a', { className: 'service-link', text: 'Подробности заказа' })
  details.href = options.url
  const header = append(el('div', { className: 'service-order-head' }),
    el('h4', { text: `Заказ №${order.displayNumber ?? order.orderId}` }), details)
  root.replaceChildren(header)
  const history = el('details', { className: 'service-past' })
  history.append(el('summary', { text: 'Обработанные позиции' }))
  let busy = false
  async function act(batch: OrderBatchDto, action: BatchAction) {
    if (busy || !options.current() || !options.canUpdate || order.supportsBatchActions !== true) return
    if (action.nextStatus === 'rejected' && (!options.canReject || batch.status !== 'new')) return
    if (action.nextStatus === 'delivered' && !confirmReward(order, batch)) return
    busy = true
    root.inert = true
    options.changing(true)
    const result = await changeBatch(options.backendUrl, options.venueId, order.orderId, batch, action, seatingDeps)
      .finally(() => options.changing(false))
    if (!root.isConnected) return
    if (!result.ok && [401, 403].includes(result.error.status)) { options.revoked(); return }
    const ok = result.ok && result.data.orderId === order.orderId && result.data.batchId === batch.batchId
    const message = action.nextStatus === 'accepted' ? 'Позиции приняты' :
      action.nextStatus === 'delivered' ? 'Позиции выданы' : 'Отправка отклонена'
    await options.refresh(ok ? message : !result.ok && result.error.message ||
      'Результат не подтверждён. Проверьте состояние отправки перед следующим действием.')
  }
  const seen = new Set<number | null>()
  let focus: HTMLElement | undefined
  for (const batch of [...order.batches].sort((a,b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.batchId - b.batchId)) {
    const tab = batch.tabDisplayLabel || (batch.tabId ? `Счёт №${batch.tabId}` : batch.source === 'STAFF' ? 'Персонал' : 'Заказ')
    const rejected = batch.rejectedReasonCode || batch.rejectedReasonText || batch.status === 'closed'
    const fresh = batch.status === 'new'
    const past = rejected || batch.status === 'delivered' || order.status === 'closed'
    const name = rejected ? 'Отклонено' : past ? 'Выдано' : fresh ? 'Новые позиции' : 'К выдаче'
    const row = el('article', { className: 'service-batch' })
    row.dataset.batchId = String(batch.batchId)
    const label = seen.has(batch.tabId ?? null) ? 'Дозаказ' : 'Первая отправка'
    seen.add(batch.tabId ?? null)
    const meta = el('a', { className: 'service-batch-meta', text: `${venueDate(batch.createdAt, options.timezone)} · ${tab}` })
    meta.href = `${options.url}&batchId=${batch.batchId}`
    meta.setAttribute('aria-label', `${label} · ${meta.textContent} · ${batch.items.map(i => i.name).join(', ')}`)
    append(row, el('h4', { text: name }), meta)
    const items = el('div', { className: 'service-items' })
    for (const item of batch.items) {
      const note = item.itemStatus === 'canceled' ? 'Отменено' : item.isExcluded ? 'Исключено' : rejected ? 'Отклонено' : ''
      const line = append(el('div'), el('span', { text: [item.name, item.selectedOption?.name, `× ${item.qty}`].filter(Boolean).join(' ') }),
        el('strong', { text: note || serviceMoney(item.linePayableMinor, item.currency ?? order.bill.currency) }))
      if (item.preferenceNote) line.append(el('small', { text: item.preferenceNote }))
      items.append(line)
    }
    if (batch.comment) items.append(el('p', { text: batch.comment }))
    if (!items.childElementCount) items.append(el('p', { text: 'Проверьте состав в подробностях заказа.' }))
    row.append(items)
    if (!past) {
      const active = batch.items.filter(item => item.itemStatus === 'active' && !item.isExcluded)
      if (active.length && active.every(i => Number.isSafeInteger(i.linePayableMinor) && (!i.currency || i.currency === order.bill.currency))) {
        row.append(el('strong', { className: 'service-batch-total', text: serviceMoney(active.reduce((n, i) => n + i.linePayableMinor, 0), order.bill.currency) }))
      }
      if (order.supportsBatchActions && options.canUpdate) {
        renderBatchActions(row, batch, `${tab} · отправка №${batch.batchId}`, {
          canUpdate: true, canReject: options.canReject, onBatch: act
        }, true)
      } else row.append(el('p', { text: options.canUpdate ? 'Обновите заказ для обработки позиций.' : 'Для обработки нужен сотрудник с правом изменения заказа.' }))
    }
    if (batch.batchId === options.focus) {
      row.classList.add('order-send-highlight')
      row.tabIndex = -1
      focus = row
      history.open = Boolean(past)
    }
    ;(past ? history : root).append(row)
  }
  if (history.childElementCount > 1) root.append(history)
  if (order.pendingShiftExtension) {
    const review = el('a', { className: 'service-link', text: 'Рассмотрите запрос на продление в заказе' })
    review.href = options.url
    root.append(review)
  }
  if (options.focus && !focus) header.after(el('p', { text: 'Отправка больше не найдена. Проверьте заказ.' }))
  restore()
  if (!first && historyOpen != null) history.open = historyOpen
  if (first && focus) requestAnimationFrame(() => { if (focus?.isConnected) { focus.focus({ preventScroll: true }); focus.scrollIntoView({ block: 'nearest' }) } })
}
