import { browserActor, captureDevice, isBrowserEntry } from './api/webDevice'
import { getTelegramContext } from './telegram'

export function guestBookingScope() {
  const { telegramUserId, initData } = getTelegramContext()
  const actor = browserActor()
  return { telegramUserId, initData, actor, current: isBrowserEntry() ? captureDevice() : null }
}

export function matchesGuestBookingScope(scope: ReturnType<typeof guestBookingScope>) {
  if (scope.current) return scope.current() && scope.actor !== null && scope.actor === browserActor()
  const current = guestBookingScope()
  return current.initData === scope.initData &&
    (scope.telegramUserId === null || current.telegramUserId === scope.telegramUserId)
}

export function onGuestBookingResume(refresh: () => void) {
  const webApp = getTelegramContext().webApp
  const onVisibility = () => {
    if (document.visibilityState === 'visible') refresh()
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('focus', onVisibility)
  window.addEventListener('pageshow', onVisibility)
  webApp?.onEvent?.('activated', refresh)
  return () => {
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('focus', onVisibility)
    window.removeEventListener('pageshow', onVisibility)
    webApp?.offEvent?.('activated', refresh)
  }
}
