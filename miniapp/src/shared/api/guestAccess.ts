import * as telegram from './auth'
import { getTelegramContext } from '../telegram'
import type { TableResolveResponse } from './guestDtos'

export type VisitAccess = { actor: number; token: string; table: TableResolveResponse }
let browser = false
let active: VisitAccess | null = null
let recheck: (() => void) | undefined

// This entry has no Telegram or staff identity, even while suspended or before confirmation.
export function bindBrowserAccess(access: VisitAccess | null, check?: () => void) {
  browser = true
  active = access
  recheck = check
}

export const isTableBrowser = () => browser
export const guestActor = () => browser ? active?.actor ?? null : getTelegramContext().telegramUserId
export const checkBrowserAccess = () => recheck?.()

export const getAccessToken: typeof telegram.getAccessToken = async scope => {
  if (!browser) return telegram.getAccessToken(scope)
  if (!active || scope === 'venue') return { ok: false, error: { status: 401 } }
  return { ok: true, data: { token: active.token } }
}

export const clearSession: typeof telegram.clearSession = (token, scope) => {
  if (!browser) return telegram.clearSession(token, scope)
  if (token && token === active?.token) checkBrowserAccess()
}

export function scopedApiDeps(isDebug: boolean, current: () => boolean) {
  if (!browser) return telegram.scopedApiDeps(isDebug, current)
  const bound = active
  const hasCurrentToken = () => !!bound && active === bound && current()
  return {
    isDebug, hasCurrentToken,
    getAccessToken: (scope?: telegram.AuthScope) => {
      if (!hasCurrentToken()) throw new DOMException('Context changed', 'AbortError')
      return getAccessToken(scope)
    },
    clearSession: (expectedToken = bound?.token) => {
      if (hasCurrentToken()) clearSession(expectedToken)
    }
  }
}
