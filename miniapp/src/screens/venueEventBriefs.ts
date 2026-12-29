import { scopedApiDeps } from '../shared/api/auth'
import { venueGetOrdersQueue, venueGetStaffCalls } from '../shared/api/venueApi'
import type { AttentionEvent, DashboardSnapshot } from '../shared/api/venueDashboardApi'

const plural = new Intl.PluralRules('ru')
function brief(value: unknown) {
  if (typeof value !== 'string') return ''
  const text = Array.from(value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim())
  return text.length > 52 ? text.slice(0, 51).join('') + '…' : text.join('')
}

function positions(count: number) {
  if (!Number.isSafeInteger(count) || count < 1) return ''
  const form = plural.select(count)
  return `${count} ${form === 'one' ? 'позиция' : form === 'few' ? 'позиции' : 'позиций'}`
}

type Options = { base: string; venueId: number; isDebug: boolean; current: () => boolean }
type Group = { key: string; request: AbortController; labels: Map<string, string> }

// The dashboard remains authoritative. Enrich only exact matches on a single page
// of each permitted queue, never request individual tickets or infer their contents.
export function venueEventBriefs(options: Options, redraw: () => void) {
  const { base, venueId, isDebug, current } = options
  const groups = new Map<'calls' | 'orders', Group>()
  const load = async (kind: 'calls' | 'orders', events: AttentionEvent[], group: Group) => {
    const { signal } = group.request
    const active = () => groups.get(kind) === group && !signal.aborted && current()
    const deps = scopedApiDeps(isDebug, active)
    const params = { venueId, limit: 50 }
    const timer = window.setTimeout(() => group.request.abort(), 8000)
    try {
      if (kind === 'calls') {
        const result = await venueGetStaffCalls(base, params, deps, signal)
        if (!active() || !deps.hasCurrentToken() || !result.ok || !Array.isArray(result.data?.items)) return
        const calls = new Map(result.data.items.map(row => [row?.id, row]))
        for (const event of events) {
          const row = calls.get(event.callId!)
          if (!row || row.status !== 'NEW' || row.tableNumber !== event.tableNumber ||
              (row.tableId != null && event.tableId != null && row.tableId !== event.tableId)) continue
          const reason = event.billRequest ? row.paymentMethodLabel : row.reasonLabel
          const text = [brief(reason), brief(row.comment)].filter(Boolean).join(' · ')
          if (text) group.labels.set(event.id, text)
        }
      } else {
        const result = await venueGetOrdersQueue(base, { ...params, status: 'new' }, deps, signal)
        if (!active() || !deps.hasCurrentToken() || !result.ok || !Array.isArray(result.data?.items)) return
        const items = new Map(result.data.items.map(row => [row?.batchId, row]))
        for (const event of events) {
          const row = items.get(event.batchId!)
          if (!row || row.status !== 'new' || row.orderId !== event.orderId ||
              row.tableNumber !== String(event.tableNumber ?? '')) continue
          // itemsCount counts active lines in the batch, not servings. The amount is for the entire order.
          const text = [positions(row.itemsCount), brief(row.comment)].filter(Boolean).join(' · ')
          if (text) group.labels.set(event.id, text)
        }
      }
      if (group.labels.size) redraw()
    } finally {
      window.clearTimeout(timer)
    }
  }
  function clear() {
    groups.forEach(group => group.request.abort())
    groups.clear()
  }
  return {
    clear,
    label: (event: AttentionEvent) => groups.get(event.callId ? 'calls' : 'orders')?.labels.get(event.id),
    update(snapshot: DashboardSnapshot | null, events: AttentionEvent[]) {
      if (snapshot?.venueId !== venueId || snapshot.duty?.canRead === false ||
          !snapshot.permissions?.includes('ORDER_QUEUE_VIEW') || !current()) return clear()
      for (const kind of ['calls', 'orders'] as const) {
        const pending = events.filter(event => kind === 'calls'
          ? event.kind === 'STAFF_CALL_CREATED' && event.callId
          : event.orderId && event.batchId && event.kind !== 'ORDER_SEND_UNKNOWN')
        const key = JSON.stringify([snapshot.userId, snapshot.role, pending])
        const previous = groups.get(kind)
        if (previous?.key === key) continue
        previous?.request.abort()
        groups.delete(kind)
        if (!pending.length) continue
        const group: Group = { key, request: new AbortController(), labels: new Map() }
        groups.set(kind, group)
        void load(kind, pending, group)
      }
    }
  }
}
