import { getBackendBaseUrl } from './backend'

const actorKey = 'hookah_authenticated_session_actor'

// The shared screens key state by internal user id. SDK launch changes are always
// compared by Telegram subject, including when navigation consumed the launch hash.
type TelegramBinding = { subject: number; actor: number }
let linked: TelegramBinding | null | undefined
const bindingKey = () => sessionStorageKey(null).replace('hookah_session_token:', 'hookah_telegram_subject:')

export function validTelegramBinding(subject: number, actor: number) {
  return Number.isSafeInteger(subject) && subject > 0 && subject < 2 ** 52 &&
    Number.isSafeInteger(actor) && (actor === subject || actor >= 2 ** 52)
}

export function rememberTelegramBinding(subject: number, actor: number) {
  if (!validTelegramBinding(subject, actor)) return
  linked = subject === actor ? null : { subject, actor }
  try {
    if (linked) sessionStorage.setItem(bindingKey(), JSON.stringify(linked))
    else sessionStorage.removeItem(bindingKey())
  } catch { /* In-memory mapping for WebViews without storage. */ }
}

function binding() {
  if (linked === undefined) {
    linked = null
    try {
      const saved = JSON.parse(sessionStorage.getItem(bindingKey()) ?? 'null')
      if (saved && validTelegramBinding(saved.subject, saved.actor)) linked = saved
    } catch { /* No usable browser mapping. */ }
  }
  return linked
}

export function telegramActor(subject: number | null): number | null {
  if (subject === null || !validTelegramBinding(subject, subject)) return null
  const pair = binding()
  return pair?.subject === subject ? pair.actor : subject
}

export function boundTelegramSubject(): number | null {
  const actor = boundSessionActor()
  if (actor === null || actor < 2 ** 52) return actor
  const pair = binding()
  return pair?.actor === actor ? pair.subject : null
}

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
