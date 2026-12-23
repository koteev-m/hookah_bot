import { scopedApiDeps } from '../shared/api/auth'
import { requestApi } from '../shared/api/request'
import { guestBookingScope, matchesGuestBookingScope, onGuestBookingResume } from '../shared/guestBookingScope'
import { getTelegramContext, parseTelegramUserIdFromInitData } from '../shared/telegram'
import { el } from '../shared/ui/dom'

export function guestAccountScope(root: HTMLElement, backendUrl: string, isDebug: boolean, discard?: () => void) {
  const owner = guestBookingScope()
  // A WebView may expose a new launch alongside the previous unsafe user id.
  // This is only a consistency check. Authorization still requires the server session.
  const consistent = owner.telegramUserId !== null &&
    (owner.initData === null || parseTelegramUserIdFromInitData(owner.initData) === getTelegramContext().telegramSubject)
  const controller = new AbortController()
  const current = () => {
    if (controller.signal.aborted) return false
    if (consistent && matchesGuestBookingScope(owner)) return true
    controller.abort()
    discard?.()
    const notice = el('p', { className: 'status', text: 'Аккаунт изменился. Откройте раздел заново из профиля.' })
    notice.setAttribute('role', 'status')
    root.replaceChildren(notice)
    root.dispatchEvent(new Event('hookah:guest-account-changed', { bubbles: true }))
    return false
  }
  const unbind = onGuestBookingResume(current)
  function request<T>(path: string, init?: RequestInit) {
    return requestApi<T>(backendUrl, path, { ...init, signal: controller.signal }, scopedApiDeps(isDebug, current))
  }
  return { current, request, dispose: () => { unbind(); controller.abort() } }
}
