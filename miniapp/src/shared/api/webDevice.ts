import { canDiscoverDevice, logoutGuard, readHint, writeHint, type Logout } from './webLogout'

// Only the standalone entry opts in. A Telegram launch never inherits the browser cookie as an actor.
export type Personal = {
  displayName?: string; guestOnly?: boolean; hasVenue?: boolean; telegramUserId?: number
  userId: number; deviceId: string; trusted: boolean; expiresAt: number
  confirmedUntil: number; token: string; tokenExpiresAt: number; recoveryCodes?: string[]
}
export type Methods = {
  login?: string; passkeyIds: string[]
  devices: { deviceId: string; current: boolean; trusted: boolean; createdAt: number; lastSeen: number; expiresAt: number }[]
}

export class WebFailure extends Error {
  constructor(readonly status: number, readonly code: string, readonly wait = 0) { super(code) }
}

let standalone = false
let personal: Personal | null = null
let generation = 0
let lifetime = new AbortController()
let renew: Promise<Personal> | undefined
let denied: ((status: number) => void) | undefined

export function enableBrowserEntry() { standalone = true }
export function isBrowserEntry() { return standalone }
export function device() { return personal }
export function browserActor() { return standalone ? personal?.userId ?? null : null }
export function onWebDenied(fn?: (status: number) => void) { denied = fn }
export function reportWebDenial(status: number) {
  if (standalone && personal && (status === 401 || status === 403)) denied?.(status)
}

export function captureDevice() {
  const epoch = generation
  return () => epoch === generation && !logoutGuard()
}

export function forgetDevice() {
  generation++
  personal = null
  renew = undefined
  lifetime.abort()
  lifetime = new AbortController()
}

export function installDevice(identity: Personal) {
  if (!Number.isSafeInteger(identity.userId) || identity.userId <= 0 || !identity.deviceId || !identity.token ||
      !Number.isFinite(identity.tokenExpiresAt) || !Number.isFinite(identity.expiresAt) ||
      personal && (identity.userId !== personal.userId || identity.deviceId !== personal.deviceId)) {
    throw new WebFailure(401, 'UNAUTHORIZED')
  }
  const { recoveryCodes: _, ...session } = identity
  personal = session
}

export function webHeaders(headers = new Headers()) {
  if (personal && logoutGuard()) throw new DOMException('', 'AbortError')
  headers.set('X-HT-Web', '1')
  if (personal) headers.set('X-HT-Device', personal.deviceId)
  return headers
}

// These calls set shared HttpOnly cookies across tabs, even if JS discards them.
const cookieWriters = new Set(['identity/finish', 'session', 'password', 'passkey/finish', 'setup/finish', 'handoff/prepare', 'telegram', 'logout', 'logout-all'])

export function webPost<T>(action: string, payload: object = {}, signal?: AbortSignal) {
  return request<T>(action, payload, signal)
}

export async function endDevice(target: Logout, signal: AbortSignal) {
  const result = await request<{ ok: boolean }>(target.all ? 'logout-all' : 'logout', {}, signal, target)
  if (result.ok !== true) throw new WebFailure(0, 'NETWORK')
}

// Keep server cooldowns across reloads and tabs. Never use these hints for
// authorization. A different device must not inherit a prior device's deadline.
const waits = new Map<string, { id: string; until: number }>()
function retryWindow(action: string, target?: Logout) {
  const session = action === 'session'
  if (!target && !session && action !== 'devices/revoke') return
  const key = session ? 'ht-web-session-retry' : 'ht-web-revoke-retry'
  const id = session ? '' : target?.id ?? personal?.deviceId
  if (id === undefined) return
  function deadline(value?: { id: string; until: number }) {
    return value && value.id === id && Number.isSafeInteger(value.until) ? value.until : 0
  }
  let until = deadline(waits.get(key))
  try { until = Math.max(until, deadline(JSON.parse(readHint(key) || 'null'))) } catch { /* use memory */ }
  return {
    check() {
      const seconds = Math.ceil((until - Date.now()) / 1000)
      if (seconds > 0) throw new WebFailure(429, 'LIMIT', seconds)
    },
    remember(seconds: number) {
      const limit = { id, until: Date.now() + seconds * 1000 }
      waits.set(key, limit)
      writeHint(key, JSON.stringify(limit), seconds)
    }
  }
}

async function request<T>(action: string, payload: object, signal?: AbortSignal, target?: Logout): Promise<T> {
  const controller = new AbortController()
  const context = lifetime.signal
  const stop = () => controller.abort()
  context.addEventListener('abort', stop)
  signal?.addEventListener('abort', stop)
  const timeout = window.setTimeout(stop, 15000)
  const check = () => {
    if (context.aborted || signal?.aborted) throw new DOMException('', 'AbortError')
    const guard = logoutGuard()
    if (target) {
      if (!guard || guard === 'login' || guard.id !== target.id || guard.all !== target.all) throw new DOMException('', 'AbortError')
    } else if (guard && (personal || action === 'session' || guard !== 'login')) throw new WebFailure(401, 'UNAUTHORIZED')
  }
  try {
    check()
    const send = async () => {
      check()
      const cooldown = retryWindow(action, target)
      cooldown?.check()
      const headers = webHeaders(new Headers({ 'Content-Type': 'application/json' }))
      if (target) headers.set('X-HT-Device', target.id)
      const result = await fetch('/api/auth/web/' + action, {
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', method: 'POST',
        headers,
        body: JSON.stringify(payload), signal: controller.signal
      })
      // Publish the deadline while still holding the device lock. The error
      // body may be delayed or lost, and isn't needed to honor Retry-After.
      if (result.status === 429) {
        const wait = Math.ceil(Number(result.headers.get('Retry-After')))
        if (wait > 0) cooldown?.remember(wait)
        void result.body?.cancel().catch(() => {})
        throw new WebFailure(429, 'LIMIT', wait > 0 ? wait : 0)
      }
      return result
    }
    const response = cookieWriters.has(action) && navigator.locks?.request
      ? await navigator.locks.request('ht-web-device', { signal: controller.signal }, send)
      : await send()
    const body = await response.json().catch(() => null)
    check()
    // Even a 200 may have lost its body after the server committed the change.
    if (response.ok && (!body || typeof body !== 'object')) throw new WebFailure(0, 'NETWORK')
    if (!response.ok) {
      const wait = Math.ceil(Number(response.headers.get('Retry-After')))
      throw new WebFailure(response.status, body?.code ?? body?.error?.code ?? 'UNKNOWN', wait > 0 ? wait : 0)
    }
    return body as T
  } catch (error) {
    check()
    if (error instanceof WebFailure) throw error
    throw new WebFailure(0, 'NETWORK')
  } finally {
    clearTimeout(timeout)
    context.removeEventListener('abort', stop)
    signal?.removeEventListener('abort', stop)
  }
}

// Discovery without a device id is only for a fresh page. Never retry a known device as anonymous.
export function resumeDevice() {
  if (logoutGuard() || (!personal && !canDiscoverDevice())) return Promise.reject(new WebFailure(401, 'UNAUTHORIZED'))
  if (!renew) {
    const current = captureDevice()
    renew = webPost<Personal>('session').then(identity => {
      if (!current()) throw new DOMException('', 'AbortError')
      installDevice(identity)
      return identity
    }).finally(() => { if (current()) renew = undefined })
  }
  return renew
}
