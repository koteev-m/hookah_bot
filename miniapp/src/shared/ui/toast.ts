type ToastOptions = {
  durationMs?: number
}

let toastTimer: number | null = null
let toastNode: HTMLDivElement | null = null
let navResize: ResizeObserver | null = null

function ensureToastNode(): HTMLDivElement {
  if (toastNode) {
    return toastNode
  }
  const node = document.createElement('div')
  node.className = 'toast'
  node.setAttribute('role', 'status')
  node.setAttribute('aria-live', 'polite')
  document.body.appendChild(node)
  toastNode = node
  return node
}

export function showToast(message: string, opts: ToastOptions = {}) {
  const durationMs = opts.durationMs ?? 2200
  const node = ensureToastNode()
  navResize?.disconnect()
  navResize = null
  node.style.removeProperty('--venue-bottom-nav-height')
  const nav = document.querySelector<HTMLElement>('.venue-owner-shell > .venue-owner-nav:not([hidden])')
  if (nav) {
    const measure = () => node.style.setProperty('--venue-bottom-nav-height', `${nav.getBoundingClientRect().height}px`)
    measure()
    navResize = new ResizeObserver(measure)
    navResize.observe(nav, { box: 'border-box' })
  }
  node.textContent = message
  node.dataset.visible = 'true'
  if (toastTimer) {
    window.clearTimeout(toastTimer)
  }
  toastTimer = window.setTimeout(() => {
    if (toastNode) {
      toastNode.dataset.visible = 'false'
    }
    navResize?.disconnect()
    navResize = null
    toastTimer = null
  }, durationMs)
}
