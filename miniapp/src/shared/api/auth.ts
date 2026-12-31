import { device, isBrowserEntry, reportWebDenial, resumeDevice, WebFailure } from './webDevice'
import { resolveRequestId } from './errorMapping'
import {
  ApiErrorCodes,
  REQUEST_ID_HEADER,
  type ApiErrorEnvelope,
  type ApiErrorInfo,
  type ApiResult
} from './types'
import { getBackendBaseUrl } from './backend'
import { bindSessionActor, boundSessionActor, rememberTelegramBinding, sessionStorageKey, validTelegramBinding } from './sessionBinding'
import { isDebugEnabled } from '../debug'
import { normalizeBotUsername } from '../validation/tableToken'
import { getTelegramContext, parseTelegramUserIdFromInitData } from '../telegram'
import {
  currentStaffSessionId, getStaffAccessToken, hasStaffRecord,
  installStaffCredential, invalidateStaffAccess, shouldStartStaffSession, prepareStaffInitialProof, staffSurfaceAccountIsCurrent, type AccessToken
} from './staffSession'

export type AuthScope = 'general' | 'venue' | 'booking'

export type SessionToken = {
  userId?: number
  telegramSubject?: number
  token: string
  botUsername?: string | null
  expiresAtEpochSeconds: number
  staffSessionSupported?: boolean
}

type TelegramAuthResponse = {
  token: string
  botUsername?: string | null
  expiresAtEpochSeconds: number
  user?: {
    telegramUserId?: number
    userId?: number
  }
  staffSession?: unknown
  staffSessionSupported?: boolean
}

const isDebug = isDebugEnabled()
const sessionSafetySkewSeconds = 20
let inMemorySession: SessionToken | null = null
let inMemorySessionUserId: number | null = null
let pendingAuth: { actor: number | null; initData: string; request: Promise<ApiResult<AccessToken>> } | null = null

function nowEpochSeconds() {
  return Math.floor(Date.now() / 1000)
}

function isSessionValid(session: SessionToken) {
  return nowEpochSeconds() < session.expiresAtEpochSeconds - sessionSafetySkewSeconds
}

function getCurrentTelegramUserId(): number | null {
  return getTelegramContext().telegramUserId
}

function isInMemorySessionForCurrentUser(): boolean {
  return inMemorySessionUserId === getCurrentTelegramUserId()
}

function safeGetItem(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  } catch (error) {
    return null
  }
}

function safeSetItem(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value)
  } catch (error) {
    // ignore storage errors
  }
}

function safeRemoveItem(key: string) {
  try {
    sessionStorage.removeItem(key)
  } catch (error) {
    // ignore storage errors
  }
}

function parseStoredSession(raw: string): SessionToken | null {
  try {
    const parsed = JSON.parse(raw) as SessionToken
    if (!parsed.token || !parsed.expiresAtEpochSeconds) {
      return null
    }
    return parsed
  } catch (error) {
    return null
  }
}

function loadStoredSession(): SessionToken | null {
  const storageKey = sessionStorageKey(getCurrentTelegramUserId())
  const raw = safeGetItem(storageKey)
  if (!raw) {
    return null
  }
  const parsed = parseStoredSession(raw)
  if (!parsed) {
    safeRemoveItem(storageKey)
    return null
  }
  if ((parsed.telegramSubject !== undefined && parsed.telegramSubject !== getTelegramContext().telegramSubject) ||
      (parsed.userId !== undefined && parsed.userId !== getCurrentTelegramUserId())) return null
  if (!isSessionValid(parsed)) {
    safeRemoveItem(storageKey)
    return null
  }
  return parsed
}

function persistSession(session: SessionToken) {
  inMemorySession = session
  inMemorySessionUserId = getCurrentTelegramUserId()
  safeSetItem(sessionStorageKey(inMemorySessionUserId), JSON.stringify(session))
  bindSessionActor(session.userId ?? null)
}

export function getStoredSession(): SessionToken | null {
  if (isBrowserEntry()) return null
  if (inMemorySession && isInMemorySessionForCurrentUser() && isSessionValid(inMemorySession)) {
    return inMemorySession
  }
  const storedSession = loadStoredSession()
  if (storedSession && isSessionValid(storedSession)) {
    inMemorySession = storedSession
    inMemorySessionUserId = getCurrentTelegramUserId()
    return storedSession
  }
  return null
}

export function storeSession(session: SessionToken): void {
  persistSession(session)
}

export function clearSession(expectedToken?: string, scope: AuthScope = 'general'): void {
  if (scope === 'venue' && hasStaffRecord()) {
    invalidateStaffAccess(expectedToken)
    return
  }
  if (isBrowserEntry()) return
  const actor = getCurrentTelegramUserId()
  if (expectedToken !== undefined) {
    if (getStoredSession()?.token !== expectedToken) return
    // A restored document can still hold an older in-memory token.
    const stored = loadStoredSession()
    const bound = boundSessionActor()
    if ((bound !== null && bound !== actor) || (stored && stored.token !== expectedToken)) {
      inMemorySession = null
      inMemorySessionUserId = null
      return
    }
  }
  const key = sessionStorageKey(actor)
  inMemorySession = null
  inMemorySessionUserId = null
  safeRemoveItem(key)
  if (!hasStaffRecord()) bindSessionActor(null)
}

// One instance per request. The HTTP client can process a 401 before the
// caller sees the result, including after a different session has started.
export function scopedApiDeps(isDebug: boolean, current: () => boolean) {
  let token: string | undefined
  let staffSessionId: string | undefined
  let scope: AuthScope = 'general'
  const hasCurrentToken = () => token !== undefined && (staffSessionId
    ? currentStaffSessionId() === staffSessionId : getStoredSession()?.token === token)
  return {
    isDebug,
    hasCurrentToken,
    getAccessToken: async (requestedScope: AuthScope = 'general') => {
      if (!current()) throw new DOMException('Context changed', 'AbortError')
      const result = await getAccessToken(requestedScope)
      if (!current()) throw new DOMException('Context changed', 'AbortError')
      scope = requestedScope
      token = result.ok ? result.data.token : undefined
      staffSessionId = result.ok ? result.data.staffSessionId : undefined
      return result
    },
    clearSession: (expectedToken = token, expectedScope = scope) => {
      if (current() && token && expectedToken === token && expectedScope === scope) clearSession(token, scope)
    }
  }
}

export function getSessionBotUsername(): string | null {
  return normalizeBotUsername(getStoredSession()?.botUsername)
}

export async function authenticate(initData: string): Promise<SessionToken & { staffSession?: unknown }> {
  const backendUrl = getBackendBaseUrl()
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 10000)
  try {
    const staffSession = await shouldStartStaffSession(initData)
    const staffInitialProof = staffSession ? await prepareStaffInitialProof(initData) : undefined
    const response = await fetch(`${backendUrl}/api/auth/telegram`, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ initData, staffSession, staffInitialProof })
    })

    if (!response.ok) {
      const headerRequestId = response.headers.get(REQUEST_ID_HEADER)
      let envelope: ApiErrorEnvelope | null = null
      try {
        envelope = (await response.json()) as ApiErrorEnvelope
      } catch (error) {
        envelope = null
      }
      const requestId = resolveRequestId(headerRequestId, envelope?.requestId, isDebug)
      const errorInfo: ApiErrorInfo = {
        status: response.status,
        code: envelope?.error?.code,
        message: envelope?.error?.message,
        requestId
      }
      throw new AuthError(errorInfo)
    }

    const data = (await response.json()) as TelegramAuthResponse
    return {
      userId: data.user?.userId ?? data.user?.telegramUserId,
      telegramSubject: data.user?.telegramUserId,
      token: data.token,
      botUsername: normalizeBotUsername(data.botUsername),
      expiresAtEpochSeconds: data.expiresAtEpochSeconds,
      staffSession: data.staffSession,
      staffSessionSupported: data.staffSessionSupported
    }
  } catch (error) {
    if (error instanceof AuthError) {
      throw error
    }
    throw new AuthError({
      status: 0,
      code: ApiErrorCodes.NETWORK_ERROR,
      message: 'Нет соединения / ошибка сети'
    })
  } finally {
    window.clearTimeout(timeout)
  }
}

class AuthError extends Error {
  info: ApiErrorInfo

  constructor(info: ApiErrorInfo) {
    super(info.message ?? 'Ошибка авторизации')
    this.info = info
  }
}

async function getGeneralAccessToken(force = false): Promise<ApiResult<AccessToken>> {
  const launch = getTelegramContext()
  const storedSession = loadStoredSession()
  const rebindLegacy = Boolean(launch.initData) && !!storedSession && (!storedSession.userId || storedSession.userId !== launch.telegramUserId)
  if (!force && !rebindLegacy && !storedSession && inMemorySession && isInMemorySessionForCurrentUser() && isSessionValid(inMemorySession)) {
    return { ok: true, data: { token: inMemorySession.token } }
  }

  if (!force && !rebindLegacy && storedSession) {
    inMemorySession = storedSession
    inMemorySessionUserId = getCurrentTelegramUserId()
    return { ok: true, data: { token: storedSession.token } }
  }

  clearSession()

  const initData = getTelegramContext().initData
  if (!initData) {
    return {
      ok: false,
      error: {
        status: 401,
        code: ApiErrorCodes.INITDATA_INVALID,
        message: 'Откройте мини-приложение из Telegram.'
      }
    }
  }

  const actor = getCurrentTelegramUserId()
  if (pendingAuth?.actor === actor && pendingAuth.initData === initData) return pendingAuth.request

  const request = (async (): Promise<ApiResult<AccessToken>> => {
    try {
      const session = await authenticate(initData)
      const current = getTelegramContext()
      const subject = current.telegramSubject
      if (!session.token || !isSessionValid(session) || (rebindLegacy && !session.userId) || current.initData !== initData ||
          current.telegramUserId !== actor || subject !== launch.telegramSubject ||
          (session.userId != null && (session.telegramSubject !== subject || !subject || !validTelegramBinding(subject, session.userId)))) {
        return { ok: false, error: { status: 401, code: ApiErrorCodes.UNAUTHORIZED, message: 'Аккаунт изменился. Откройте Mini App заново.' } }
      }
      const { staffSession, ...generalSession } = session
      if (session.userId && subject) rememberTelegramBinding(subject, session.userId)
      await installStaffCredential(staffSession, initData, session.userId, actor)
      if (getTelegramContext().initData !== initData || getTelegramContext().telegramSubject !== subject ||
          getCurrentTelegramUserId() !== (session.userId ?? actor)) {
        return { ok: false, error: { status: 401, code: ApiErrorCodes.UNAUTHORIZED, message: 'Аккаунт изменился.' } }
      }
      persistSession(generalSession)
      return { ok: true, data: { token: session.token } }
    } catch (error) {
      if (error instanceof AuthError) {
        return { ok: false, error: error.info }
      }
      return {
        ok: false,
        error: {
          status: 0,
          code: ApiErrorCodes.INTERNAL_ERROR,
          message: 'Ошибка приложения. Попробуйте перезапустить.'
        }
      }
    }
  })()

  pendingAuth = { actor, initData, request }
  try {
    return await request
  } finally {
    if (pendingAuth?.request === request) pendingAuth = null
  }
}

export async function getAccessToken(scope: AuthScope = 'general'): Promise<ApiResult<AccessToken>> {
  if (!staffSurfaceAccountIsCurrent()) return { ok: false, error: { status: 0, code: ApiErrorCodes.REQUEST_ABORTED } }
  if (isBrowserEntry()) {
    const session = device()
    if (!session || scope === 'general' || (scope === 'booking' && session.guestOnly)) {
      return { ok: false, error: { status: 401 } }
    }
    const work = scope === 'venue' ? await getStaffAccessToken() : null
    if (work) return work
    try {
      const current = session.tokenExpiresAt <= nowEpochSeconds() + sessionSafetySkewSeconds ? await resumeDevice() : session
      if (scope === 'booking' && (current.guestOnly || current.userId !== session.userId || current.deviceId !== session.deviceId)) {
        return { ok: false, error: { status: 401 } }
      }
      return { ok: true, data: { token: current.token } }
    } catch (error) {
      const status = error instanceof WebFailure ? error.status : 0
      reportWebDenial(status)
      return { ok: false, error: { status } }
    }
  }
  const launch = getTelegramContext()
  const signedSubject = parseTelegramUserIdFromInitData(launch.initData)
  if (signedSubject !== null && signedSubject !== launch.telegramSubject) {
    return { ok: false, error: { status: 401, code: ApiErrorCodes.UNAUTHORIZED, message: 'Аккаунт изменился. Откройте Mini App заново.' } }
  }
  if (scope === 'general') return getGeneralAccessToken()
  const work = await getStaffAccessToken()
  if (work?.ok) return work
  if (work && (work.error.status !== 401 && work.error.status !== 403)) return work
  const initData = getTelegramContext().initData
  if (work && (!initData || !await shouldStartStaffSession(initData))) return work
  const general = await getGeneralAccessToken(Boolean(work))
  if (!general.ok) return general
  return await getStaffAccessToken() ?? general
}

// An explicit entry to Venue may follow approval of a new role while the old
// general session is still valid. Exchange this launch once at the entry boundary.
export async function getVenueEntryToken(): Promise<ApiResult<AccessToken>> {
  const launch = getTelegramContext()
  const existing = getStoredSession()
  if (launch.initData && new URLSearchParams(launch.initData).has('auth_date') && await shouldStartStaffSession(launch.initData) && (existing || hasStaffRecord())) {
    const general = await getGeneralAccessToken(true)
    if (!general.ok) return general
  }
  return getAccessToken('venue')
}
