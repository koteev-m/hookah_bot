import { device, isBrowserEntry } from '../api/webDevice'
import { logoutGuard } from '../api/webLogout'

type ToastOptions = {
  durationMs?: number
  inline?: HTMLElement
}

let toastVersion = 0
let toastTimer: number | null = null
let toastNode: HTMLDivElement | null = null
let releasePosition: (() => void) | undefined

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
  releasePosition?.()
  releasePosition = undefined
}

export function clearToast() {
  toastVersion++
  stopToast()
  toastNode?.remove()
  toastNode = null
}

// Give the message its own line. The bottom bar can be sticky, a rail, or
// in document flow (keyboard open), so a fixed offset cannot protect actions.
function placeNotice(node: HTMLElement, inline?: HTMLElement) {
  const content = Array.from(document.querySelectorAll<HTMLElement>(
    '.guest-shell > .app-content, .venue-owner-shell > .venue-content'
  )).find(element => element.getClientRects().length)
  if (!content) {
    document.body.append(node)
    return
  }
  if (inline?.isConnected && !inline.hidden) {
    inline.prepend(node)
    return
  }

  const route = location.href
  const atEnd = () => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
  const dock = () => {
    if (location.href !== route || !atEnd() || !content.isConnected) return
    if (content.nextElementSibling === node && node.getBoundingClientRect().bottom <= window.innerHeight) return
    content.after(node)
    if (!atEnd()) window.scrollTo(window.scrollX, document.documentElement.scrollHeight)
  }
  function placeInFlow(root: HTMLElement) {
    if (atEnd()) return dock()
    const nearTop = (element: HTMLElement) => {
      const { top, height } = element.getBoundingClientRect()
      return height > 0 && top >= 0 && top < window.innerHeight / 2
    }
    if (nearTop(root)) return root.before(node)
    const row = Array.from(root.querySelectorAll<HTMLElement>('section, article, details, .card, .order-item')).find(nearTop)
    const anchor = row ?? Array.from(root.querySelectorAll<HTMLElement>(
      'article > div, section > div, .card > div, .venue-order-meta > span, .venue-order-sub, p'
    )).find(element => !element.closest('button, a, summary, label') && nearTop(element))
    ;(anchor ?? root).before(node)
  }

  placeInFlow(content)
  // A fast queue/detail reconciliation may replace the row containing a live notice.
  // Only reattach while the original screen is current, never on another account or route.
  const observer = new MutationObserver(() => {
    if (!node.isConnected && content.isConnected && location.href === route) placeInFlow(content)
  })
  if (content.contains(node)) observer.observe(content, { childList: true, subtree: true })
  window.addEventListener('scroll', dock, { passive: true })
  releasePosition = () => {
    observer.disconnect()
    window.removeEventListener('scroll', dock)
  }
}

export function showToast(message: string, opts: ToastOptions = {}) {
  if (isBrowserEntry() && (!device() || logoutGuard() || document.hidden)) return () => {}
  const version = ++toastVersion
  stopToast()
  const durationMs = opts.durationMs ?? 2200
  const node = ensureToastNode()
  node.textContent = message
  node.dataset.visible = 'true'
  placeNotice(node, opts.inline)
  toastTimer = window.setTimeout(() => {
    node.dataset.visible = 'false'
    stopToast()
  }, durationMs)

  // A departing screen can remove its own notice without fading over the next screen.
  return () => {
    if (toastVersion === version) clearToast()
  }
}
