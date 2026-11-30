import type { BinaryResponse } from '../api/request'
import type { ApiResult } from '../api/types'
import { el } from './dom'

export function menuPhotoId(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? value : null
}

export function menuPhotoImage(itemName: string, size: 'thumbnail' | 'full') {
  const image = el('img', { className: `menu-photo-${size}` })
  image.alt = size === 'thumbnail' ? '' : `Фото позиции «${itemName}»`
  image.hidden = true
  return image
}

export function loadMenuPhoto(
  anchor: HTMLElement,
  images: HTMLImageElement[],
  fetchPhoto: (signal: AbortSignal) => Promise<ApiResult<BinaryResponse>>,
  onUnavailable: () => void
) {
  const controller = new AbortController()
  let url: string | undefined
  let unavailable = false
  const fail = () => {
    if (unavailable || controller.signal.aborted) return
    unavailable = true
    images.forEach(image => { image.hidden = true })
    onUnavailable()
  }
  const load = async () => {
    const result = await fetchPhoto(controller.signal)
    if (controller.signal.aborted || !anchor.isConnected) return
    if (!result.ok || !['image/jpeg', 'image/png'].includes(result.data.contentType?.split(';')[0].toLowerCase() ?? '')) {
      fail()
      return
    }
    url = URL.createObjectURL(result.data.blob)
    for (const image of images) {
      image.addEventListener('load', () => {
        if (!unavailable && !controller.signal.aborted) image.hidden = false
      }, { once: true })
      image.addEventListener('error', fail, { once: true })
      image.src = url
    }
  }
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return
    observer.disconnect()
    void load()
  })
  observer.observe(anchor)
  return () => {
    observer.disconnect()
    controller.abort()
    if (url) URL.revokeObjectURL(url)
  }
}
