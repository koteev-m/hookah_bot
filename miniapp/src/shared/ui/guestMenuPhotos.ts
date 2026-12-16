import { getTelegramContext } from '../telegram'
import { scopedApiDeps } from '../api/auth'
import { guestGetMenuItemPhoto } from '../api/guestApi'
import type { BinaryResponse } from '../api/request'
import { guestBookingScope, matchesGuestBookingScope, onGuestBookingResume } from '../guestBookingScope'

type Size = 'thumbnail' | 'full'
type View = { image: HTMLImageElement; size: Size; failed: () => void }
type Photo = { url: string; data: BinaryResponse; decoded: HTMLImageElement }
type Entry = {
  key: string; venue: number; item: number; id: string
  views: Set<View>
  active: Map<Size, Photo>
  requests: Map<Size, AbortController>
  missingPreview: boolean
  generation: number
}

const MAX_BLOB_BYTES = 4 * 1024 * 1024
const MAX_DOWNLOADS = 3

// Only encoded bytes survive an unmount. No cached bytes can be displayed on a new
// mount without an authenticated 304 for this exact resource.
export class GuestPhotoMemory {
  private readonly entries = new Map<string, BinaryResponse>()
  private bytes = 0

  get(key: string) { return this.entries.get(key) }

  forget(key: string) {
    this.bytes -= this.entries.get(key)?.blob.size ?? 0
    this.entries.delete(key)
  }

  remember(key: string, data: BinaryResponse) {
    this.forget(key)
    if (!data.etag || data.blob.size > MAX_BLOB_BYTES) return
    this.entries.set(key, data)
    this.bytes += data.blob.size
    while (this.bytes > MAX_BLOB_BYTES || this.entries.size > 64) {
      this.forget(this.entries.keys().next().value!)
    }
  }

  clear() { this.entries.clear(); this.bytes = 0 }
}

function release(photo?: Photo) {
  if (!photo) return
  photo.decoded.removeAttribute('src')
  URL.revokeObjectURL(photo.url)
}

function retryDelay(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, 350)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

export function guestMenuPhotos(base: string, debug: boolean, memory = new GuestPhotoMemory()) {
  const owner = guestBookingScope()
  const entries = new Map<string, Entry>()
  const queue = new Set<() => void>()
  let running = 0
  let disposed = false
  let suspended = document.hidden
  let scrolling: number | undefined
  const waiting = new Set<() => void>()
  // Do not start a request for each row flying past the viewport during a fling.
  const onScroll = () => {
    window.clearTimeout(scrolling)
    scrolling = window.setTimeout(() => {
      scrolling = undefined
      waiting.forEach(show => show())
      waiting.clear()
    }, 85)
  }
  document.addEventListener('scroll', onScroll, true)
  const current = () => !disposed && matchesGuestBookingScope(owner)

  function paint(entry: Entry) {
    for (const view of entry.views) {
      const photo = entry.active.get(view.size) ?? entry.active.get('thumbnail')
      if (!photo) continue
      const image = view.image
      if (image.src !== photo.url) image.src = photo.url
      image.dataset.quality = photo === entry.active.get('full') ? 'full' : 'thumbnail'
      image.hidden = false
      if (image.parentElement?.dataset.unavailable) {
        delete image.parentElement.dataset.unavailable
        image.parentElement.querySelector('p.status')?.remove()
      }
    }
  }

  // A successful full read can repair a failed thumbnail without keeping a large
  // decoded image alive in the list, even if the thumbnail endpoint stays down.
  function repairPreview(entry: Entry) {
    const full = entry.active.get('full')
    if (!entry.missingPreview || !full || !Array.from(entry.views).some(v => v.size === 'thumbnail')) return
    const { naturalWidth: width, naturalHeight: height } = full.decoded
    const scale = Math.min(1, 320 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(full.decoded, 0, 0, canvas.width, canvas.height)
    const generation = entry.generation
    canvas.toBlob(blob => {
      if (!blob || !current() || entries.get(entry.key) !== entry || entry.generation !== generation ||
        entry.active.has('thumbnail')) return
      const decoded = new Image()
      const url = URL.createObjectURL(blob)
      decoded.src = url
      entry.active.set('thumbnail', { decoded, url, data: { blob, contentType: blob.type, fileName: null } })
      entry.missingPreview = false
      paint(entry)
    })
  }

  function clear(entry: Entry, denied: boolean) {
    entry.generation++
    for (const request of entry.requests.values()) request.abort()
    entry.requests.clear()
    for (const view of entry.views) {
      view.image.hidden = true
      view.image.removeAttribute('src')
      if (denied) view.failed()
    }
    entry.active.forEach(release)
    entry.active.clear()
    if (denied) {
      memory.forget(entry.key + '/thumbnail')
      memory.forget(entry.key + '/full')
    }
  }

  // Keep the queue cancellable even while the network is saturated.
  function schedule(signal: AbortSignal, task: () => Promise<void>) {
    const start = () => {
      queue.delete(start)
      if (signal.aborted) return
      running++
      void task().finally(() => {
        running--
        queue.values().next().value?.()
      })
    }
    if (running < MAX_DOWNLOADS) start()
    else {
      queue.add(start)
      signal.addEventListener('abort', () => queue.delete(start), { once: true })
    }
  }

  function load(entry: Entry, size: Size) {
    if (!current() || suspended || entry.requests.has(size)) return
    const controller = new AbortController()
    const { signal } = controller
    entry.requests.set(size, controller)
    const live = () => current() && !signal.aborted
    const key = entry.key + '/' + size
    schedule(signal, async () => {
      try {
        const old = entry.active.get(size)
        for (let attempt = 0; live() && attempt < 2; attempt++) {
          const deps = scopedApiDeps(debug, live)
          const result = await guestGetMenuItemPhoto(base, entry.venue, entry.item, entry.id, size,
            deps, signal, old?.data ?? memory.get(key))
          if (!live()) return
          if (!result.ok) {
            const status = result.error.status
            if (status === 401) {
              entries.forEach(active => clear(active, true))
              memory.clear()
              return
            }
            if (status === 403 || status === 404 || status === 410) {
              clear(entry, true)
              return
            }
            if (!attempt && (status === 0 || status >= 500)) {
              await retryDelay(signal)
              continue
            }
            break
          }
          if (!deps.hasCurrentToken()) { clear(entry, true); return }
          const data = result.data
          if (data === old?.data) return
          if (!/^image\/(jpeg|png)$/i.test(data.blob.type.split(';')[0])) break
          const decoded = new Image()
          const next = { data, decoded, url: URL.createObjectURL(data.blob) }
          decoded.src = next.url
          try {
            await decoded.decode()
          } catch {
            release(next)
            break
          }
          if (!live() || !deps.hasCurrentToken()) { release(next); return }
          memory.remember(key, data)
          const replaced = entry.active.get(size)
          entry.active.set(size, next)
          if (size === 'thumbnail') entry.missingPreview = false
          paint(entry)
          if (size === 'full') repairPreview(entry)
          release(replaced)
          return
        }
        if (!live() || old) return
        if (size === 'thumbnail') {
          entry.missingPreview = true
          repairPreview(entry)
        }
        for (const view of entry.views) {
          if (view.size === size && view.image.hidden) view.failed()
        }
      } finally {
        if (entry.requests.get(size) === controller) entry.requests.delete(size)
      }
    })
  }

  function bind(anchor: HTMLElement, image: HTMLImageElement, venue: number, item: number, id: string,
    size: Size, failed: () => void) {
    const key = venue + '/' + item + '/' + id
    const view = { image, size, failed }
    let attached: Entry | undefined
    const show = () => {
      if (attached || !current()) return
      let entry = entries.get(key)
      if (!entry) {
        entry = { key, venue, item, id, views: new Set(), active: new Map(), requests: new Map(), missingPreview: false, generation: 0 }
        entries.set(key, entry)
      }
      attached = entry
      entry.views.add(view)
      paint(entry)
      if (!entry.active.has(size)) load(entry, size)
    }
    const hide = () => {
      waiting.delete(show)
      const entry = attached
      if (!entry) return
      attached = undefined
      image.hidden = true
      image.removeAttribute('src')
      entry.views.delete(view)
      if (!entry.views.size) {
        clear(entry, false)
        entries.delete(key)
      } else if (size === 'full' && !Array.from(entry.views).some(v => v.size === 'full')) {
        entry.requests.get('full')?.abort()
        entry.requests.delete('full')
        release(entry.active.get('full'))
        entry.active.delete('full')
      }
    }
    let stopped = false
    const observer = new IntersectionObserver(records => {
      if (stopped || !anchor.isConnected) return
      if (!records[records.length - 1].isIntersecting) hide()
      else if (scrolling !== undefined && !entries.has(key)) waiting.add(show)
      else show()
    })
    if (size === 'full') show()
    else observer.observe(anchor)
    return () => { stopped = true; observer.disconnect(); hide() }
  }

  const suspend = () => {
    if (suspended) return
    suspended = true
    entries.forEach(entry => clear(entry, false))
  }
  const webApp = getTelegramContext().webApp
  webApp?.onEvent?.('deactivated', suspend)
  const onVisibility = () => { if (document.hidden) suspend() }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', suspend)
  const resume = onGuestBookingResume(() => {
    if (!current()) return dispose(true)
    if (!suspended || document.hidden) return
    suspended = false
    refresh()
  })
  function dispose(forget = false) {
    disposed = true
    resume()
    webApp?.offEvent?.('deactivated', suspend)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', suspend)
    document.removeEventListener('scroll', onScroll, true)
    window.clearTimeout(scrolling)
    waiting.clear()
    entries.forEach(entry => clear(entry, false))
    entries.clear()
    if (forget) memory.clear()
  }
  function refresh() {
    for (const entry of entries.values()) {
      for (const view of entry.views) load(entry, view.size)
    }
  }
  return { bind, refresh, dispose }
}
