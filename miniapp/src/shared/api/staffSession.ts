import { browserActor, captureDevice, isBrowserEntry, webHeaders, reportWebDenial } from './webDevice'
import { getBackendBaseUrl } from './backend'
import { staffSessionStorageKey } from './sessionBinding'
import { ApiErrorCodes, type ApiErrorEnvelope, type ApiErrorInfo, type ApiResult } from './types'
import { captureTelegramAccount, getTelegramContext } from '../telegram'

export type StaffCredential = {
  sessionId: string
  userId: number
  refreshToken: string
  token: string
  expiresAtEpochSeconds: number
  absoluteExpiresAtEpochSeconds: number
  monitorOnly?: boolean
}
export type AccessToken = { token: string; staffSessionId?: string }

type ActiveRecord = StaffCredential & { kind: 'active'; launchKey: string; pendingNext?: string; logoutPending?: boolean; lockPending?: boolean }
type EndedRecord = { kind: 'ended'; userId: number; launchKey: string; error: ApiErrorInfo }
type Record = ActiveRecord | EndedRecord

const refreshBeforeSeconds = 75
const proofPattern = /^[A-Za-z0-9_-]{43}$/
let memory: Record | null = null
let observedActor: number | null = null
let bootstrap: { actor: number; launchKey: string; proof: string } | null = null
let pending: { sessionId: string; actor: number; request: Promise<ApiResult<AccessToken>> } | null = null
let surfaceActive = false
let surfaceAccount: (() => boolean) | null = null
let telegramActive = true
let recoveryRequired = false

export function clearBrowserWork() {
  if (!isBrowserEntry()) return
  memory = null
  pending = pendingEnd = pendingLock = null
  observedActor = null
}

export function installBrowserWork(value: StaffCredential, proof: string) {
  const actor = browserActor()
  if (!actor || !validateCredential(value, actor) || value.refreshToken !== proof) throw new Error('Invalid work session')
  writeRecord({ ...value, kind: 'active', launchKey: '' })
}

function currentActor(): number | null {
  if (isBrowserEntry()) return browserActor()
  const actor = getTelegramContext().telegramUserId
  if (observedActor !== actor) {
    if (observedActor !== null) {
      try { sessionStorage.removeItem(staffSessionStorageKey(observedActor)); sessionStorage.removeItem(staffSessionStorageKey(observedActor) + ':bootstrap') } catch { /* WebView storage may be disabled. */ }
    }
    memory = null
    bootstrap = null
    observedActor = actor
  }
  return actor
}

function validateCredential(value: unknown, actor: number): value is StaffCredential {
  if (!value || typeof value !== 'object') return false
  const s = value as StaffCredential
  return s.userId === actor && typeof s.sessionId === 'string' && s.sessionId.length > 0 &&
    typeof s.token === 'string' && s.token.length > 0 && typeof s.refreshToken === 'string' && proofPattern.test(s.refreshToken) &&
    Number.isFinite(s.expiresAtEpochSeconds) && Number.isFinite(s.absoluteExpiresAtEpochSeconds) &&
    s.expiresAtEpochSeconds <= s.absoluteExpiresAtEpochSeconds
}

function readRecord(): Record | null {
  const actor = currentActor()
  if (actor === null) return null
  if (memory?.userId === actor) return memory
  if (isBrowserEntry()) return null
  try {
    const raw = sessionStorage.getItem(staffSessionStorageKey(actor))
    if (!raw) return null
    const record = JSON.parse(raw) as Record
    if (record.userId !== actor || typeof record.launchKey !== 'string') return null
    if (record.kind === 'ended' && record.error) return memory = record
    if (record.kind === 'active' && validateCredential(record, actor) &&
        (!record.pendingNext || proofPattern.test(record.pendingNext))) return memory = record
  } catch { /* The in-memory record still works within this document. */ }
  return null
}

function writeRecord(record: Record) {
  if (currentActor() !== record.userId) return
  memory = record
  if (isBrowserEntry()) return
  try { sessionStorage.setItem(staffSessionStorageKey(record.userId), JSON.stringify(record)) } catch { /* Document-scoped fallback. */ }
}

async function launchKey(initData: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(initData))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function newProof(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const endedError = (): ApiErrorInfo => ({
  status: 401, code: ApiErrorCodes.UNAUTHORIZED, message: 'Рабочая сессия завершена. Откройте Mini App заново в Telegram.'
})

export function hasStaffCredential(): boolean {
  const record = readRecord()
  return record?.kind === 'active' && !record.logoutPending
}

export function hasStaffRecord(): boolean {
  return readRecord() !== null
}

export function currentStaffSessionId(): string | null {
  const record = readRecord()
  return record?.kind === 'active' && !record.logoutPending ? record.sessionId : null
}

export async function shouldStartStaffSession(initData: string): Promise<boolean> {
  const record = readRecord()
  if (!record) return true
  if (record.kind === 'active' && !record.monitorOnly) return false
  return record.launchKey !== await launchKey(initData)
}

export async function prepareStaffInitialProof(initData: string): Promise<string | undefined> {
  const actor = currentActor()
  if (actor === null) return undefined
  const key = await launchKey(initData)
  if (currentActor() !== actor || getTelegramContext().initData !== initData) return undefined
  const storageKey = staffSessionStorageKey(actor) + ':bootstrap'
  if (bootstrap?.actor === actor && bootstrap.launchKey === key) return bootstrap.proof
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
    if (saved?.actor === actor && saved.launchKey === key && proofPattern.test(saved.proof)) {
      bootstrap = saved
      return saved.proof
    }
  } catch { /* Document-scoped fallback. */ }
  bootstrap = { actor, launchKey: key, proof: newProof() }
  try { sessionStorage.setItem(storageKey, JSON.stringify(bootstrap)) } catch { /* Retain in memory. */ }
  return bootstrap.proof
}

export async function installStaffCredential(value: unknown, initData: string, actor: number | undefined, launchActor: number | null | undefined = actor) {
  // Resolving a first launch can change its internal actor. Keep the proof issued
  // for that exact launch across the change, then let currentActor clear old state.
  const initial = bootstrap
  if (actor == null || currentActor() !== actor || !validateCredential(value, actor)) return
  const key = await launchKey(initData)
  if (currentActor() !== actor || getTelegramContext().initData !== initData) return
  const existing = readRecord()
  if (existing?.kind === 'active' && (!existing.monitorOnly || existing.launchKey === key) ||
      existing?.kind === 'ended' && existing.launchKey === key) return
  if (initial && initial.actor === launchActor && initial.launchKey === key && value.refreshToken !== initial.proof) return
  writeRecord({ ...value, kind: 'active', launchKey: key })
  bootstrap = null
  try { sessionStorage.removeItem(staffSessionStorageKey(actor) + ':bootstrap') } catch { /* Document-scoped fallback. */ }
}

async function authPost<T>(path: string, body: object): Promise<ApiResult<T>> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 8000)
  try {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (isBrowserEntry()) webHeaders(headers)
    const response = await fetch((isBrowserEntry() ? location.origin : getBackendBaseUrl()) + path, {
      credentials: 'same-origin',
      method: 'POST', redirect: 'error', cache: 'no-store', signal: controller.signal,
      headers, body: JSON.stringify(body)
    })
    if (response.ok) return { ok: true, data: await response.json() as T }
    const envelope = await response.json().catch(() => null) as ApiErrorEnvelope | null
    return { ok: false, error: { status: response.status, code: envelope?.error?.code, message: envelope?.error?.message } }
  } catch {
    return { ok: false, error: { status: 0, code: ApiErrorCodes.NETWORK_ERROR, message: 'Нет соединения. Восстановим доступ автоматически.' } }
  } finally {
    window.clearTimeout(timeout)
  }
}

function isCurrent(record: ActiveRecord): boolean {
  const current = readRecord()
  return current?.kind === 'active' && current.sessionId === record.sessionId && current.refreshToken === record.refreshToken &&
    current.pendingNext === record.pendingNext && current.logoutPending === record.logoutPending && current.lockPending === record.lockPending && current.monitorOnly === record.monitorOnly
}

function ended(record: ActiveRecord, error: ApiErrorInfo) {
  if (isCurrent(record)) writeRecord({ kind: 'ended', userId: record.userId, launchKey: record.launchKey, error })
}

export function matchesStaffToken(token: string) {
  const record = readRecord()
  return record?.kind === 'active' && !record.logoutPending && record.token === token
}

export function invalidateStaffAccess(token: string | undefined) {
  const record = readRecord()
  // Keep the refresh proof; a late 401 for a replaced access token cannot erase the new one.
  if (record?.kind === 'active' && token && record.token === token) {
    writeRecord({ ...record, expiresAtEpochSeconds: 0 })
  }
}

export async function getStaffAccessToken(): Promise<ApiResult<AccessToken> | null> {
  const record = readRecord()
  if (!record) return null
  if (record.kind === 'ended') return { ok: false, error: record.error }
  if (record.logoutPending) {
    const result = await endStaffSession()
    return result.ok ? { ok: false, error: endedError() } : result
  }
  if (record.lockPending) {
    const result = await lockStaffSession()
    if (!result.ok) return result
    return getStaffAccessToken()
  }
  const actor = record.userId
  if (pending?.sessionId === record.sessionId && pending.actor === actor) return pending.request
  if (!record.pendingNext && Date.now() / 1000 < record.expiresAtEpochSeconds - refreshBeforeSeconds) {
    return { ok: true, data: { token: record.token, staffSessionId: record.sessionId } }
  }

  const attempt = { ...record, pendingNext: record.pendingNext ?? newProof() }
  // Persist the next secret before sending. A reload or lost response repeats the exact rotation.
  writeRecord(attempt)
  const account = captureTelegramAccount()
  const refresh = (async (): Promise<ApiResult<AccessToken>> => {
    const result = await authPost<StaffCredential>('/api/auth/staff/refresh', {
      sessionId: attempt.sessionId, refreshToken: attempt.refreshToken, nextRefreshToken: attempt.pendingNext
    })
    if (!account() || !isCurrent(attempt)) return { ok: false, error: { status: 0, code: ApiErrorCodes.REQUEST_ABORTED } }
    if (!result.ok) {
      if ([401, 403].includes(result.error.status)) { ended(attempt, result.error); reportWebDenial(result.error.status) }
      return result
    }
    if (!validateCredential(result.data, actor) || result.data.sessionId !== attempt.sessionId ||
        result.data.refreshToken !== attempt.pendingNext || result.data.absoluteExpiresAtEpochSeconds !== attempt.absoluteExpiresAtEpochSeconds) {
      const error = endedError()
      ended(attempt, error)
      return { ok: false, error }
    }
    writeRecord({ ...result.data, kind: 'active', launchKey: attempt.launchKey })
    return { ok: true, data: { token: result.data.token, staffSessionId: result.data.sessionId } }
  })()
  pending = { sessionId: record.sessionId, actor, request: refresh }
  try { return await refresh } finally { if (pending?.request === refresh) pending = null }
}

export function beginStaffSurface(managed: boolean): () => void {
  surfaceActive = true
  surfaceAccount = captureTelegramAccount()
  recoveryRequired = false
  const webApp = getTelegramContext().webApp
  telegramActive = webApp?.isActive !== false
  const activate = () => { telegramActive = true }
  const deactivate = () => { telegramActive = false }
  if (managed) {
    webApp?.onEvent?.('activated', activate)
    webApp?.onEvent?.('deactivated', deactivate)
  }
  return () => {
    surfaceActive = false
    surfaceAccount = null
    recoveryRequired = false
    if (managed) {
      webApp?.offEvent?.('activated', activate)
      webApp?.offEvent?.('deactivated', deactivate)
    }
  }
}

export function staffSurfaceAccountIsCurrent(): boolean {
  return !surfaceActive || surfaceAccount?.() === true
}

// Pin in-flight work to the original surface, even across an A → B → A switch.
export function captureStaffSurface() {
  const account = surfaceAccount
  if (isBrowserEntry()) {
    const valid = captureDevice()
    return () => valid() && account === surfaceAccount
  }
  return account ? () => account === surfaceAccount && account() : staffSurfaceAccountIsCurrent
}

export function isStaffForeground(): boolean {
  return surfaceActive && staffSurfaceAccountIsCurrent() && telegramActive && !document.hidden && navigator.onLine
}

export function setStaffRecoveryRequired(required: boolean) {
  recoveryRequired = required
}

export function staffWritesAllowed(): boolean {
  return !recoveryRequired && !isStaffMonitorOnly() && isStaffForeground()
}

export function isStaffMonitorOnly(): boolean {
  const record = readRecord()
  return record?.kind === 'active' && (record.monitorOnly === true || record.lockPending === true)
}

type Transition = { sessionId: string; actor: number; request: Promise<ApiResult<{ ok: true }>> }
let pendingEnd: Transition | null = null
let pendingLock: Transition | null = null

function transitionBody(record: ActiveRecord) {
  return { sessionId: record.sessionId, refreshToken: record.refreshToken, nextRefreshToken: record.pendingNext }
}

export async function lockStaffSession(): Promise<ApiResult<{ ok: true }>> {
  const record = readRecord()
  if (!record || record.kind === 'ended') return { ok: false, error: endedError() }
  if (record.monitorOnly && !record.lockPending) return { ok: true, data: { ok: true } }
  if (pendingLock?.sessionId === record.sessionId && pendingLock.actor === record.userId) return pendingLock.request
  const attempt = { ...record, lockPending: true }
  writeRecord(attempt)
  const request = (async () => {
    const result = await authPost<{ ok: true }>('/api/auth/staff/monitor-only', transitionBody(attempt))
    if (isCurrent(attempt)) {
      if (result.ok) writeRecord({ ...attempt, monitorOnly: true, lockPending: false })
      else if ([401,403].includes(result.error.status)) ended(attempt, result.error)
    }
    return result
  })()
  pendingLock = { sessionId: record.sessionId, actor: record.userId, request }
  try { return await request } finally { if (pendingLock?.request === request) pendingLock = null }
}

export async function endStaffSession(): Promise<ApiResult<{ ok: true }>> {
  const record = readRecord()
  if (!record || record.kind === 'ended') return { ok: true, data: { ok: true } }
  if (pendingEnd?.sessionId === record.sessionId && pendingEnd.actor === record.userId) return pendingEnd.request
  const attempt = { ...record, logoutPending: true }
  writeRecord(attempt)
  const request = (async () => {
    const result = await authPost<{ ok: true }>('/api/auth/staff/logout', transitionBody(attempt))
    if (result.ok) ended(attempt, endedError())
    else if ([401,403].includes(result.error.status)) ended(attempt, {
      ...result.error, message: 'Рабочий доступ завершён. Сервер не подтвердил прежнюю сессию.'
    })
    return result
  })()
  pendingEnd = { sessionId: record.sessionId, actor: record.userId, request }
  try { return await request } finally { if (pendingEnd?.request === request) pendingEnd = null }
}
