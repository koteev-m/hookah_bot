// One visible screen, one read at a time. Mutations stay exclusively on user actions.
export function watchActiveBooking(root: HTMLElement, read: () => Promise<boolean | undefined>, immediate = false) {
  let timer = 0
  let closed = false
  let running = false
  let delay = 1200
  const schedule = () => {
    window.clearTimeout(timer)
    if (!closed && !document.hidden) timer = window.setTimeout(refresh, delay)
  }
  const pause = () => window.clearTimeout(timer)
  const visibility = () => {
    if (document.hidden) pause()
    else void refresh()
  }
  async function refresh() {
    if (closed || running || document.hidden) return
    pause()
    if (!root.isConnected || root.closest('[hidden]') || !navigator.onLine) { schedule(); return }
    running = true
    try {
      const result = await read()
      delay = result === false ? Math.min(15000, delay * 2) : 1200
    } finally {
      running = false
      schedule()
    }
  }
  root.addEventListener('bookingresume', refresh)
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('online', refresh)
  if (immediate) void refresh()
  else schedule()
  return () => {
    closed = true
    pause()
    root.removeEventListener('bookingresume', refresh)
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('online', refresh)
  }
}
