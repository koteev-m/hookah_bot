// Only a navigation hint. The signed launch and the bound browser are verified by the server.
export const attemptFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const storageKey = (user: number) => 'ht-connect-key:' + user

export function pendingAttempt(user: number) {
  try {
    const key = storageKey(user)
    const raw = sessionStorage.getItem(key)
    if (raw) {
      const { attempt, until } = JSON.parse(raw)
      const left = until - Date.now()
      if (typeof attempt === 'string' && attemptFormat.test(attempt) && left > 0 && left <= 180000) return attempt
      sessionStorage.removeItem(key)
    }
  } catch { /* No durable hint in this WebView. */ }
  return null
}

export function rememberAttempt(user: number, attempt: string) {
  try {
    sessionStorage.setItem(storageKey(user), JSON.stringify({ attempt, until: Date.now() + 180000 }))
  } catch { /* Continue in this window only. */ }
}

export function forgetAttempt(user: number, attempt: string) {
  try {
    if (pendingAttempt(user) === attempt) sessionStorage.removeItem(storageKey(user))
  } catch { /* Server expiry is authoritative. */ }
}
