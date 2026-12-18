import { getBackendBaseUrl } from './backend'

const actorKey = 'hookah_authenticated_session_actor'

export function sessionStorageKey(userId: number | null): string {
  const user = userId ? `user:${userId}` : 'user:unknown'
  try {
    return `hookah_session_token:${new URL(getBackendBaseUrl()).host}:${user}`
  } catch {
    return `hookah_session_token:${user}`
  }
}

export function staffSessionStorageKey(userId: number): string {
  return sessionStorageKey(userId).replace('hookah_session_token:', 'hookah_staff_session:')
}

export function bindSessionActor(userId: number | null): void {
  try {
    const previous = Number(sessionStorage.getItem(actorKey))
    if (Number.isSafeInteger(previous) && previous > 0 && previous !== userId) {
      sessionStorage.removeItem(sessionStorageKey(previous))
      sessionStorage.removeItem(staffSessionStorageKey(previous))
      sessionStorage.removeItem(staffSessionStorageKey(previous) + ':bootstrap')
    }
    if (userId === null) sessionStorage.removeItem(actorKey)
    else sessionStorage.setItem(actorKey, String(userId))
  } catch { /* Storage can be unavailable in a WebView. */ }
}

export function boundSessionActor(): number | null {
  try {
    const id = Number(sessionStorage.getItem(actorKey))
    if (!Number.isSafeInteger(id) || id <= 0) return null
    const raw = sessionStorage.getItem(sessionStorageKey(id))
    const session = raw ? JSON.parse(raw) : null
    if (session?.userId === id && typeof session.token === 'string' && session.token &&
        Number.isFinite(session.expiresAtEpochSeconds) && Date.now() / 1000 + 20 < session.expiresAtEpochSeconds) return id
    const work = JSON.parse(sessionStorage.getItem(staffSessionStorageKey(id)) ?? 'null')
    return work?.kind === 'active' && work.userId === id && !work.logoutPending &&
      typeof work.refreshToken === 'string' && Number.isFinite(work.absoluteExpiresAtEpochSeconds) &&
      Date.now() / 1000 < work.absoluteExpiresAtEpochSeconds ? id : null
  } catch {
    return null
  }
}
