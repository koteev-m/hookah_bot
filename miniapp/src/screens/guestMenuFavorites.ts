import { guestAddFavoriteItem, guestGetFavoriteItems, guestRemoveFavoriteItem } from '../shared/api/guestApi'
import type { RequestDependencies } from '../shared/api/request'
import { getTelegramContext } from '../shared/telegram'

export function createGuestMenuFavorites(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  onChange: () => void
) {
  const actor = getTelegramContext().telegramUserId
  const controller = new AbortController()
  const signal = controller.signal
  let favorites: Set<number> | null = null
  let busy = false
  let readFailed = false
  let message = ''
  const isCurrent = () => !signal.aborted && getTelegramContext().telegramUserId === actor

  const refresh = async (afterMutation = false) => {
    onChange()
    const ids = new Set<number>()
    const seen = new Set<string>()
    let cursor: string | null = null
    do {
      const result = await guestGetFavoriteItems(backendUrl, venueId, deps, signal, cursor)
      if (!isCurrent()) return
      if (!result.ok || !Array.isArray(result.data.items)) break
      for (const item of result.data.items) {
        if (item.venueId === venueId) ids.add(item.itemId)
      }
      cursor = result.data.nextCursor ?? null
      if (!cursor) {
        favorites = ids
        readFailed = false
        message = afterMutation ? 'Изменение не подтверждено. Показано текущее избранное.' : ''
        return
      }
      if (seen.has(cursor)) break
      seen.add(cursor)
    } while (isCurrent())
    readFailed = true
    message = 'Не удалось загрузить избранное. Нажмите «Обновить».'
  }

  return {
    known: () => isCurrent() && favorites !== null,
    enabled: () => isCurrent() && favorites !== null && !busy && !readFailed,
    has: (itemId: number) => isCurrent() && favorites?.has(itemId) === true,
    message: () => message,
    async load() {
      if (busy || !isCurrent()) return
      busy = true
      message = ''
      await refresh()
      busy = false
      if (isCurrent()) onChange()
    },
    async toggle(itemId: number) {
      if (busy || readFailed || !favorites || !isCurrent()) return
      busy = true
      message = ''
      onChange()
      const desired = !favorites.has(itemId)
      const result = await (desired
        ? guestAddFavoriteItem(backendUrl, venueId, itemId, deps, signal)
        : guestRemoveFavoriteItem(backendUrl, itemId, deps, signal))
      if (!isCurrent()) return
      if (result.ok && result.data.ok) {
        if (desired) favorites.add(itemId)
        else favorites.delete(itemId)
      } else {
        await refresh(true)
      }
      busy = false
      if (isCurrent()) onChange()
    },
    dispose: () => controller.abort()
  }
}
