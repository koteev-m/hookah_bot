import { device, isBrowserEntry } from '../api/webDevice'
import { logoutGuard } from '../api/webLogout'

type ToastOptions = {
  durationMs?: number
}

let toastVersion = 0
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

function stopToast() {
  if (toastTimer !== null) window.clearTimeout(toastTimer)
  toastTimer = null
  navResize?.disconnect()
  navResize = null
}

export function clearToast() {
  toastVersion++
  stopToast()
  toastNode?.remove()
  toastNode = null
}

export function showToast(message: string, opts: ToastOptions = {}) {
  if (isBrowserEntry() && (!device() || logoutGuard() || document.hidden)) return () => {}
  const version = ++toastVersion
  stopToast()
  const durationMs = opts.durationMs ?? 2200
  const node = ensureToastNode()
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
  toastTimer = window.setTimeout(() => {
    node.dataset.visible = 'false'
    stopToast()
  }, durationMs)

  // A departing screen can remove its own notice without fading over the next screen.
  return () => {
    if (toastVersion === version) clearToast()
  }
}
