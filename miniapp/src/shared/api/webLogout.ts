// A device id is a public selector, never a credential. Only the matching HttpOnly
// cookie can end that session. Never rediscover the current cookie to choose a target.
export const logoutKey = 'ht-web-logout-v1'
export type Logout = { id: string; all: boolean; retryAt: number }
export type Guard = Logout | 'login' | null
let pending: Guard = null
let explicitLogin = false

// Neither the lock nor a Retry-After deadline contains a credential. A full
// store falls back to a host-only cookie, scoped to the same HTTPS origin.
export function readHint(key: string) {
  const prefix = '__Host-' + key + '='
  const entry = document.cookie.split('; ').find(value => value.startsWith(prefix))
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : localStorage.getItem(key)
}

export function logoutGuard(): Guard {
  if (pending) return pending
  let raw: string | null
  try { raw = readHint(logoutKey) } catch { return explicitLogin ? null : 'login' }
  if (raw === null || raw === 'login') return raw
  try {
    const state: Logout = JSON.parse(raw)
    if (/^[0-9a-f-]{36}$/i.test(state.id) && typeof state.all === 'boolean' && Number.isSafeInteger(state.retryAt)) return state
  } catch { /* fail closed */ }
  return 'login'
}

export function persistLogout(state: Guard) {
  const raw = state === 'login' ? state : state ? JSON.stringify(state) : ''
  const saved = writeHint(logoutKey, raw, 90 * 86400)
  // A full target may not fit. Leave a smaller stop for independent tabs
  // without replacing an existing target, and still send the exact one here.
  if (!saved && state && state !== 'login') {
    try {
      if (readHint(logoutKey) === null) writeHint(logoutKey, 'login', 90 * 86400)
    } catch { /* Keep the in-memory target and warn before handing over. */ }
  }
  pending = saved ? null : state
  explicitLogin = !state
  try {
    if (pending) sessionStorage.setItem(logoutKey, 'login')
    else sessionStorage.removeItem(logoutKey)
  } catch { /* Only an additional stop on automatic discovery. */ }
  return saved
}

export function unsavedLogout() { return !!pending }

// If a shared lock cannot be read and written, require fresh credentials.
// Probe a different key so a concurrent logout can never be erased.
export function canDiscoverDevice() {
  try {
    if (sessionStorage.getItem(logoutKey) || localStorage.getItem(logoutKey)) return false
    const key = logoutKey + '-probe-' + crypto.randomUUID()
    const probe = JSON.stringify({ id: crypto.randomUUID(), all: false, retryAt: Number.MAX_SAFE_INTEGER })
    const saved = writeHint(key, probe, 5)
    writeHint(key, '', 0)
    return saved
  } catch { return false }
}

export function writeHint(key: string, raw: string, seconds: number) {
  const fallback = '__Host-' + key
  let backup = ''
  try {
    if (raw) localStorage.setItem(key, raw)
    else localStorage.removeItem(key)
    if (localStorage.getItem(key) !== (raw || null)) backup = raw
  } catch { backup = raw }
  try {
    if (backup || document.cookie.includes(fallback + '=')) {
      document.cookie = fallback + '=' + encodeURIComponent(backup) +
        '; Max-Age=' + (backup ? seconds : 0) + '; Secure; SameSite=Strict; Path=/'
    }
  } catch { /* Cookie writes can fail silently. Check the effective value. */ }
  try { return readHint(key) === (raw || null) } catch { return false }
}
