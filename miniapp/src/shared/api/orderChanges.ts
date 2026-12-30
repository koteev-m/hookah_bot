import { getTelegramContext } from '../telegram'
import { requestApi, type RequestDependencies } from './request'

type Options = {
  backendUrl: string
  scope: { venueId: number } | { tableSessionId: number; tableToken: string; tabId?: number }
  revision: string
  deps: RequestDependencies
  current: () => boolean
  reconcile: () => void
}

const cursor = /^[a-f0-9]{64}$/

// The ordinary reads remain authoritative and keep their own recovery timers.
// One outstanding GET per active surface, including while another read is in progress.
export function watchOrderChanges({ backendUrl, scope, revision, deps, current, reconcile }: Options) {
  const webApp = getTelegramContext().webApp
  const staff = 'venueId' in scope
  const endpoint = staff ? `/api/venue/${scope.venueId}/order-changes`
    : `/api/guest/order-changes?tableSessionId=${scope.tableSessionId}` + (scope.tabId ? `&tabId=${scope.tabId}` : '')
  let after = cursor.test(revision) ? revision : ''
  let active = webApp?.isActive !== false
  let closed = false
  let timer: number | undefined
  let pending: AbortController | undefined
  let backoff = 0
  const visible = () => !closed && active && !document.hidden && navigator.onLine && current()
  const plan = (ms: number) => {
    window.clearTimeout(timer)
    if (visible()) timer = window.setTimeout(() => void wait(), ms)
  }
  const wait = async () => {
    if (!visible() || pending) return
    const request = new AbortController()
    pending = request
    const headers = new Headers()
    if (after) headers.set('X-Order-Revision', after)
    if (!staff) headers.set('X-Visit-Table', scope.tableToken)
    const started = performance.now()
    const timeout = window.setTimeout(() => request.abort(), 18000)
    const result = await requestApi<{ revision: string }>(
      backendUrl, endpoint, { cache: 'no-store', headers, signal: request.signal }, deps, 512
    ).finally(() => window.clearTimeout(timeout))
    if (pending !== request) return
    pending = undefined
    if (!visible()) return
    if (!result.ok) {
      if ([400, 401, 403, 404, 409, 410, 423].includes(result.error.status)) {
        dispose()
        reconcile()
        return
      }
      backoff = Math.min(12000, backoff ? 2 * backoff : 1200)
      plan(backoff)
      return
    }
    const next = result.data?.revision
    if (typeof next !== 'string' || !cursor.test(next)) return dispose()
    const changed = next !== after
    // A reconnect always re-reads. Coalesce a burst without letting fast, empty replies spin.
    const recovered = backoff > 0
    backoff = 0
    after = next
    if (changed || recovered) reconcile()
    plan(Math.max(0, (changed ? 400 : 1200) - (performance.now() - started)))
  }
  const pause = () => {
    window.clearTimeout(timer)
    pending?.abort()
    pending = undefined
  }
  const lifecycle = () => {
    if (!visible()) return pause()
    if (!pending) {
      reconcile()
      plan(100)
    }
  }
  const activate = () => { active = true; lifecycle() }
  const deactivate = () => { active = false; pause() }
  function dispose() {
    closed = true
    pause()
    document.removeEventListener('visibilitychange', lifecycle)
    window.removeEventListener('offline', pause)
    window.removeEventListener('online', lifecycle)
    window.removeEventListener('pagehide', pause)
    window.removeEventListener('pageshow', lifecycle)
    webApp?.offEvent?.('activated', activate)
    webApp?.offEvent?.('deactivated', deactivate)
  }
  document.addEventListener('visibilitychange', lifecycle)
  window.addEventListener('offline', pause)
  window.addEventListener('online', lifecycle)
  window.addEventListener('pagehide', pause)
  window.addEventListener('pageshow', lifecycle)
  webApp?.onEvent?.('activated', activate)
  webApp?.onEvent?.('deactivated', deactivate)
  plan(0)
  return dispose
}
