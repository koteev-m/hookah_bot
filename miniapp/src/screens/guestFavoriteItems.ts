import { clearSession, getAccessToken } from '../shared/api/auth'
import { guestGetFavoriteItems, guestRemoveFavoriteItem } from '../shared/api/guestApi'
import type { GuestFavoriteItemDto } from '../shared/api/guestDtos'
import { guestBookingScope, matchesGuestBookingScope } from '../shared/guestBookingScope'
import { append, el } from '../shared/ui/dom'
import { guestMenuPhotos } from '../shared/ui/guestMenuPhotos'
import { menuPhotoId, menuPhotoImage } from '../shared/ui/menuPhoto'
import { formatPrice } from '../shared/ui/price'

export function mountGuestFavoriteItems(
  root: HTMLElement,
  backendUrl: string,
  isDebug: boolean,
  onOpenItem: (item: GuestFavoriteItemDto) => void
) {
  const scope = guestBookingScope()
  const controller = new AbortController()
  const signal = controller.signal
  const isCurrent = () => !signal.aborted && matchesGuestBookingScope(scope)
  const deps = { getAccessToken, clearSession: () => { if (isCurrent()) clearSession() }, isDebug }
  const section = el('section', { className: 'guest-favorite-items' })
  section.dataset.testid = 'favorite-items-list'
  const heading = el('h2', { id: 'favorite-menu-items-title', text: 'Позиции меню' })
  section.setAttribute('aria-labelledby', heading.id)
  const list = el('div', { className: 'favorite-venue-list' })
  const message = el('p', { className: 'status' })
  message.setAttribute('role', 'status')
  const more = el('button', { className: 'button-secondary button-small', text: 'Показать ещё позиции' })
  more.type = 'button'
  append(section, heading, message, list, more)
  root.append(section)

  const items = new Map<number, GuestFavoriteItemDto>()
  const photos = guestMenuPhotos(backendUrl, isDebug)
  const photoLoaders = new Map<number, () => void>()
  let cursor: string | null = null
  let busy = false
  const clearList = () => {
    photoLoaders.forEach(dispose => dispose())
    photoLoaders.clear()
    items.clear()
    list.replaceChildren()
  }

  function showEmpty() {
    if (!items.size && cursor === null) list.replaceChildren(el('p', { className: 'card', text: 'Пока нет доступных избранных позиций. Добавляйте их в меню заведения.' }))
  }

  function renderItem(item: GuestFavoriteItemDto) {
    const card = el('article', { className: 'card guest-favorite-menu-item' })
    card.dataset.testid = `favorite-item-${item.itemId}`
    const photoId = menuPhotoId(item.photoId)
    const photo = photoId ? menuPhotoImage(item.name, 'thumbnail') : null
    if (photo && photoId) {
      photo.alt = `Фото позиции «${item.name}»`
      photoLoaders.set(item.itemId, photos.bind(card, photo, item.venueId, item.itemId, photoId, 'thumbnail', () => undefined))
    }
    const details = append(el('div', { className: 'guest-favorite-menu-item-details' }),
      el('h3', { text: item.name }),
      el('p', { text: item.venueName }),
      el('p', { className: 'menu-item-price', text: formatPrice(item.priceMinor, item.currency) }))
    const open = el('button', { className: 'button-secondary button-small', text: 'Открыть в меню' })
    const remove = el('button', { className: 'button-secondary button-small guest-favorite-remove', text: 'Убрать из избранного' })
    open.type = remove.type = 'button'
    open.onclick = () => { if (isCurrent()) onOpenItem(item) }
    remove.onclick = () => void removeItem(item.itemId, card)
    append(card, append(el('div', { className: 'guest-favorite-menu-item-main' }), photo, details),
      append(el('div', { className: 'venue-inline-actions' }), open, remove))
    return card
  }

  function setBusy(value: boolean) {
    busy = value
    more.disabled = value
    list.querySelectorAll('button').forEach(button => { button.disabled = value })
  }

  async function loadPage() {
    if (busy || !isCurrent()) return
    setBusy(true)
    more.hidden = true
    const firstPage = cursor === null
    message.textContent = 'Загружаем позиции…'
    const result = await guestGetFavoriteItems(backendUrl, null, deps, signal, cursor)
    if (!isCurrent()) return
    setBusy(false)
    if (!result.ok || !Array.isArray(result.data.items)) {
      message.textContent = 'Не удалось загрузить избранные позиции.'
      more.textContent = 'Повторить загрузку позиций'
      more.hidden = false
      return
    }
    if (firstPage || !items.size) clearList()
    cursor = result.data.nextCursor === cursor ? null : result.data.nextCursor ?? null
    for (const item of result.data.items) {
      if (items.has(item.itemId)) continue
      items.set(item.itemId, item)
      list.append(renderItem(item))
    }
    message.textContent = ''
    more.textContent = 'Показать ещё позиции'
    more.hidden = cursor === null
    showEmpty()
  }

  async function removeItem(itemId: number, card: HTMLElement) {
    if (busy || !isCurrent()) return
    setBusy(true)
    message.textContent = ''
    const result = await guestRemoveFavoriteItem(backendUrl, itemId, deps, signal)
    if (!isCurrent()) return
    setBusy(false)
    if (result.ok && result.data.ok) {
      const next = card.nextElementSibling ?? card.previousElementSibling
      photoLoaders.get(itemId)?.()
      photoLoaders.delete(itemId)
      items.delete(itemId)
      card.remove()
      showEmpty()
      const nextControl = next?.querySelector('button') ?? (!more.hidden ? more : heading)
      nextControl.focus()
      return
    }
    cursor = null
    await loadPage()
    if (isCurrent() && !message.textContent) message.textContent = 'Изменение не подтверждено. Показано текущее избранное.'
  }

  heading.tabIndex = -1
  more.onclick = () => void loadPage()
  void loadPage()
  return () => { controller.abort(); clearList(); photos.dispose(true) }
}
