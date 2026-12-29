import { el } from '../shared/ui/dom'
import type { VenueMonitor } from '../shared/venueEventMonitor'
import { renderVenueOrderDetailScreen } from './venueOrderDetail'
import { renderVenueOrdersScreen, type QueuePosition } from './venueOrders'

type WorkspaceOptions = Parameters<typeof renderVenueOrderDetailScreen>[0] & {
  monitor: VenueMonitor | null
  showDetails: boolean
  position: QueuePosition
  onOpenOrder: (orderId: number, batchId: number) => void
}

// Only the companion list follows viewport changes. A resize must never remount
// an open order, interrupt an edit or trigger a second submission.
export function renderVenueOrderWorkspace(options: WorkspaceOptions) {
  const { root, showDetails } = options
  if (!root) return () => undefined
  const wide = window.matchMedia('(min-width: 760px)')
  const queue = el('div', { className: 'queue-pane' })
  const detail = el('div', { className: 'detail-pane' })
  root.classList.add('order-workspace')
  root.append(queue, detail)
  let disposeQueue: (() => void) | undefined
  let refreshQueue: (() => void) | undefined
  // Queue polling can observe a correction from another device while a form is open.
  // Tell the operator about it without remounting the form or resubmitting anything.
  const mismatch = el('p', { className: 'order-total-warning', text: 'Суммы в очереди и заказе различаются. Обновите заказ перед расчётом.' })
  mismatch.setAttribute('role', 'status')
  mismatch.hidden = true
  let queueTotal: string | undefined
  let detailTotal: string | undefined
  const compare = () => {
    mismatch.hidden = !queueTotal || !detailTotal || queueTotal === detailTotal
  }
  const layout = () => {
    detail.hidden = !wide.matches && !showDetails
    if (!wide.matches && showDetails) {
      disposeQueue?.()
      disposeQueue = refreshQueue = undefined
      queueTotal = undefined
      compare()
      queue.replaceChildren()
      queue.hidden = true
    } else if (!disposeQueue) {
      queue.hidden = false
      disposeQueue = renderVenueOrdersScreen({
        ...options, root: queue, selectedOrderId: options.orderId,
        onSelectedTotal: (amount, currency) => {
          queueTotal = amount != null && currency ? currency + ':' + amount : undefined
          compare()
        },
        registerRefresh: refresh => { refreshQueue = refresh }
      })
    }
    queue.classList.toggle('queue-scroll', wide.matches)
  }
  const disposeDetail = showDetails ? renderVenueOrderDetailScreen({
    ...options, root: detail,
    onTotal: (amount, currency) => {
      detailTotal = currency + ':' + amount
      compare()
    },
    refreshCompanion: () => refreshQueue?.(),
    onProcessed: () => {
      options.onProcessed?.()
      refreshQueue?.()
    }
  }) : undefined
  if (showDetails) detail.prepend(mismatch)
  if (!showDetails) {
    detail.classList.add('queue-placeholder')
    detail.append(el('h2', { text: 'Выберите заказ' }),
      el('p', { text: 'Здесь появятся состав, отправки и доступные действия.' }))
  }
  layout()
  wide.addEventListener('change', layout)
  return () => {
    wide.removeEventListener('change', layout)
    disposeQueue?.()
    disposeDetail?.()
  }
}
