// Only the standalone entry opts in. A Telegram launch never inherits the browser cookie as an actor.
export type Personal = {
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
  return () => epoch === generation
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
  headers.set('X-HT-Web', '1')
  if (personal) headers.set('X-HT-Device', personal.deviceId)
  return headers
}

// Responses for these calls set the same HttpOnly cookie across tabs, even if JS discards them.
const cookieWriters = new Set(['session', 'password', 'passkey/finish', 'setup/finish', 'telegram', 'logout', 'logout-all'])

export async function webPost<T>(action: string, payload: object = {}, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController()
  const context = lifetime.signal
  const stop = () => controller.abort()
  context.addEventListener('abort', stop)
  signal?.addEventListener('abort', stop)
  const timeout = window.setTimeout(stop, 15000)
  const check = () => { if (context.aborted || signal?.aborted) throw new DOMException('', 'AbortError') }
  try {
    check()
    const send = () => {
      check()
      return fetch('/api/auth/web/' + action, {
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', method: 'POST',
        headers: webHeaders(new Headers({ 'Content-Type': 'application/json' })),
        body: JSON.stringify(payload), signal: controller.signal
      })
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
