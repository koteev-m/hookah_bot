import type { MenuItemDto } from '../shared/api/guestDtos'
import type { BinaryResponse } from '../shared/api/request'
import type { ApiResult } from '../shared/api/types'
import { el } from '../shared/ui/dom'
import { loadMenuPhoto, menuPhotoId, menuPhotoImage } from '../shared/ui/menuPhoto'

// The QR entry has no Telegram or guest session. Only the current pointer can read a photo.
async function readPhoto(path: string, token: string, signal: AbortSignal): Promise<ApiResult<BinaryResponse>> {
  try {
    const response = await fetch(path, {
      headers: { 'X-Table-Token': token }, credentials: 'omit', mode: 'same-origin',
      cache: 'no-store', redirect: 'error', signal
    })
    if (!response.ok) return { ok: false, error: { status: response.status } }
    const blob = await response.blob()
    return { ok: true, data: { blob, contentType: blob.type, fileName: null } }
  } catch {
    return { ok: false, error: { status: 0 } }
  }
}

export function tableMenuPhotos(token: string, signal: AbortSignal) {
  const active = new Set<() => void>()
  const waiting = new Set<() => void>()
  const previews = new Map<number, () => void>()
  let loading = 0

  function clear() {
    active.forEach(dispose => dispose())
    previews.clear()
  }
  signal.addEventListener('abort', clear, { once: true })

  function create(item: MenuItemDto, size: 'thumbnail' | 'full') {
    const id = menuPhotoId(item.photoId)
    if (!id || !item.isAvailable || !Number.isSafeInteger(item.id) || item.id <= 0 || signal.aborted) return null
    const preview = size === 'thumbnail'
    const frame = el(preview ? 'span' : 'div', { className: 'menu-item-photo-frame menu-item-photo-' + size })
    const image = menuPhotoImage(item.name, size)
    frame.append(image)
    const path = '/api/public/table/menu/items/' + item.id + '/photo/' + id + (preview ? '/thumbnail' : '')
    const load = async (request: AbortSignal): Promise<ApiResult<BinaryResponse>> => {
      if (loading >= 3) {
        await new Promise<void>(resolve => {
          waiting.add(resolve)
          request.addEventListener('abort', () => { waiting.delete(resolve); resolve() }, { once: true })
        })
      }
      if (request.aborted || signal.aborted) return { ok: false, error: { status: 0 } }
      loading++
      try {
        const result = await readPhoto(path, token, request)
        if (!request.aborted && !result.ok && [401, 403, 404, 410].includes(result.error.status)) {
          previews.get(item.id)?.()
        }
        return result
      } finally {
        loading--
        const next = waiting.values().next().value
        if (next) { waiting.delete(next); next() }
      }
    }
    const release = loadMenuPhoto(frame, [image], load, () => {
      if (preview) frame.remove()
      else {
        frame.dataset.unavailable = 'true'
        frame.replaceChildren(el('p', { className: 'status', text: 'Фото недоступно.' }))
      }
    })
    const dispose = () => {
      if (!active.delete(dispose)) return
      release()
      frame.remove()
      if (preview) previews.delete(item.id)
    }
    active.add(dispose)
    if (preview) previews.set(item.id, dispose)
    return { frame, dispose }
  }

  return {
    thumbnail: (item: MenuItemDto) => create(item, 'thumbnail')?.frame ?? null,
    details: (item: MenuItemDto) => create(item, 'full'),
    clear
  }
}
