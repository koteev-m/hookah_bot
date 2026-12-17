import { currentQrOrder, type HallState, type HallTable } from './api/seating'
import type { AttentionEvent } from './api/venueDashboardApi'

const plural = new Intl.PluralRules('ru')

export function tableSend(event: AttentionEvent) {
  return (event.kind === 'ORDER_CREATED' || event.kind === 'BATCH_ADDED') &&
    [event.tableId, event.orderId, event.batchId].every(id => Number.isSafeInteger(id) && (id ?? 0) > 0)
}

// A table number or a previous order on the same table cannot identify today's guests.
export function currentTableOrder(hall: HallState, table: HallTable) {
  const seat = table.seating
  if (!seat) return currentQrOrder(hall, table)
  const visit = Array.isArray(hall.visits) && hall.visits.find(item => item.id === seat.visitId)
  if (visit && visit.seating && seat.tableId === table.id && visit.seating.id === seat.id &&
      visit.seating.visitId === seat.visitId && visit.seating.tableId === table.id &&
      visit.seating.tableSessionId === seat.tableSessionId) {
    return visit.activeOrderId
  }
}

export function newPositions(events: AttentionEvent[], tableId: number, orderId: number | null | undefined, partial: boolean) {
  if (!orderId) return ''
  const count = new Set(events.filter(event => tableSend(event) && event.tableId === tableId && event.orderId === orderId)
    .map(event => event.batchId)).size
  if (!count) return ''
  const form = plural.select(count)
  const amount = `${count} ${form === 'one' ? 'отправка' : form === 'few' ? 'отправки' : 'отправок'}`
  return `Новые позиции · ${amount}${partial ? ' в выборке' : ''}`
}

export function eventTableHref(event: AttentionEvent, venueId: number, events: AttentionEvent[], visitId?: number) {
  const other = events.find(item => item.tableId === event.tableId && item.orderId && item.orderId !== event.orderId)
  const check = other ? `&checkOrder=${other.orderId}` : ''
  const visit = visitId ? `&workVisitId=${visitId}` : ''
  return `#/hall?work=table&tableVenue=${venueId}&tableId=${event.tableId}${visit}&focusOrder=${event.orderId}&focusBatch=${event.batchId}&orderEvent=1${check}`
}
