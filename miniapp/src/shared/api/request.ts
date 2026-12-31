import { reportDutyRequired } from '../venueRecovery'
import { device, isBrowserEntry, reportWebDenial, webHeaders } from './webDevice'
import { isAbortError, REQUEST_ABORTED_CODE } from './abort'
import { isAuthenticatedApi, resolveRequestId } from './errorMapping'
import {
  ApiErrorCodes,
  REQUEST_ID_HEADER,
  type ApiErrorEnvelope,
  type ApiErrorInfo,
  type ApiResult
} from './types'
import { type AuthScope, type clearSession, type getAccessToken } from './auth'
import { captureStaffSurface, isStaffForeground, matchesStaffToken, staffWritesAllowed, type AccessToken } from './staffSession'

export type RequestDependencies = {
  isDebug: boolean
  getAccessToken: typeof getAccessToken
  clearSession: typeof clearSession
  authScope?: AuthScope
  onOrderRevision?: (revision: string) => void
}

export type BinaryResponse = {
  blob: Blob
  contentType: string | null
  fileName: string | null
  etag?: string
}

export function authScopeForPath(path: string): AuthScope {
  if (isBrowserEntry() && path.startsWith('/api/guest/')) {
    const endpoint = path.split('?')[0].slice('/api/guest/'.length)
    const booking = /^(?:bookings(?:\/archive)?|booking(?:\/(?:create|update|confirm|cancel))?)$/
    const seating = /^venues\/[1-9]\d*\/(?:table-availability|table-bookings|hall\/[1-9]\d*\/plans\/[\w-]+)$/
    const chat = /^support\/(?:booking-threads(?:\/[1-9]\d*)?|threads\/[1-9]\d*(?:\/messages)?)$/
    if (booking.test(endpoint) || seating.test(endpoint) || chat.test(endpoint)) return 'booking'
  }
  // The invitation is an entry path for people who do not yet have a venue role.
  return path.startsWith('/api/venue/') && path.split('?')[0] !== '/api/venue/staff/invites/accept' ? 'venue' : 'general'
}

function withCredential(init: RequestInit | undefined, credential: AccessToken): RequestInit {
  const headers = new Headers(init?.headers ?? {})
  headers.set('Authorization', `Bearer ${credential.token}`)
  headers.delete('X-Staff-Foreground')
  if (credential.staffSessionId && isStaffForeground()) headers.set('X-Staff-Foreground', '1')
  if (isBrowserEntry()) return { ...init, headers: webHeaders(headers), credentials: 'same-origin', cache: 'no-store' }
  return { ...init, headers }
}

async function fetchWithSession(
  backendUrl: string, path: string, init: RequestInit | undefined,
  deps: RequestDependencies
): Promise<ApiResult<{ response: Response; token?: string; scope: AuthScope; current: () => boolean }>> {
  const scope = deps.authScope ?? authScopeForPath(path)
  let credential: AccessToken | undefined
  const current = isAuthenticatedApi(path) ? captureStaffSurface() : () => true
  const aborted = (): ApiResult<never> => ({ ok: false, error: { status: 0, code: REQUEST_ABORTED_CODE } })
  if (!current()) return aborted()
  if (isAuthenticatedApi(path)) {
    const session = await deps.getAccessToken(scope)
    if (!session.ok) return session
    credential = session.data
    init = withCredential(init, credential)
  }
  if (!current()) return aborted()
  init?.signal?.throwIfAborted()
  const method = (init?.method ?? 'GET').toUpperCase()
  if (credential?.staffSessionId && !['GET', 'HEAD'].includes(method) && !staffWritesAllowed()) {
    return { ok: false, error: { status: 0, code: ApiErrorCodes.NETWORK_ERROR, message: 'Восстанавливаем связь. Проверьте актуальные данные перед повтором.' } }
  }
  if (isBrowserEntry() && backendUrl !== location.origin) return aborted()
  const send = () => fetch(`${backendUrl}${path}`, { ...init, redirect: 'error' })
  let response = await send()
  if (!current() || init?.signal?.aborted) { await response.body?.cancel(); return aborted() }
  if (response.status === 401 && credential?.staffSessionId && ['GET', 'HEAD'].includes(method)) {
    const originalSession = credential.staffSessionId
    await response.body?.cancel()
    if (!current() || init?.signal?.aborted) return aborted()
    deps.clearSession(credential.token, scope)
    const fresh = await deps.getAccessToken(scope)
    if (!fresh.ok) return fresh
    // Never replay a request under a different actor or newly authenticated session.
    if (!current() || fresh.data.staffSessionId !== originalSession) return aborted()
    init?.signal?.throwIfAborted()
    credential = fresh.data
    init = withCredential(init, credential)
    response = await send()
    if (!current() || init?.signal?.aborted) { await response.body?.cancel(); return aborted() }
  }
  if (scope === 'venue' && credential && response.status === 403) {
    const denial = await response.clone().json().catch(() => null) as ApiErrorEnvelope | null
    // A parallel duty read may already have disposed the monitor while the denial body arrived.
    if (!current() || init?.signal?.aborted) return aborted()
    // This restriction only applies to the attempted edit. Let its screen show the server guidance.
    if (denial?.error?.code === 'DUTY_MANAGER_LIMIT') {
      return { ok: true, data: { response, token: credential.token, scope, current } }
    }
    if (denial?.error?.code === 'DUTY_REQUIRED') {
      const latest = credential.staffSessionId ? matchesStaffToken(credential.token) : device()?.token === credential.token
      if (latest) reportDutyRequired(path)
      await response.body?.cancel()
      return aborted()
    }
  }
  if (isBrowserEntry() && credential && (response.status === 401 || (response.status === 403 && scope !== 'booking'))) {
    const latest = credential.staffSessionId ? matchesStaffToken(credential.token) : device()?.token === credential.token
    if (current() && latest) reportWebDenial(response.status)
    else { await response.body?.cancel(); return aborted() }
  }
  return { ok: true, data: { response, token: credential?.token, scope, current } }
}

export async function requestApi<T>(
  backendUrl: string,
  path: string,
  init: RequestInit | undefined,
  deps: RequestDependencies,
  maxResponseBytes?: number
): Promise<ApiResult<T>> {
  try {
    try {
      const result = await fetchWithSession(backendUrl, path, init, deps)
      if (!result.ok) return result
      const { response, token, scope, current } = result.data
      if (response.ok) {
        const data = (maxResponseBytes ? await boundedJson(response, maxResponseBytes) : await response.json()) as T
        if (!current()) throw new DOMException('Context changed', 'AbortError')
        const revision = response.headers.get('X-Order-Revision')
        if (revision) deps.onOrderRevision?.(revision)
        return { ok: true, data }
      }

      const headerRequestId = response.headers.get(REQUEST_ID_HEADER)
      let envelope: ApiErrorEnvelope | null = null
      try {
        envelope = (await response.json()) as ApiErrorEnvelope
      } catch (error) {
        envelope = null
      }
      if (!current()) throw new DOMException('Context changed', 'AbortError')
      const requestId = resolveRequestId(headerRequestId, envelope?.requestId, deps.isDebug)
      const errorInfo: ApiErrorInfo = {
        status: response.status,
        code: envelope?.error?.code,
        message: envelope?.error?.message,
        details: envelope?.error?.details,
        requestId
      }
      // Parallel access/restore checks may finish after the session has been replaced.
      if (response.status === 401 && token) {
        deps.clearSession(token, scope)
      }
      return { ok: false, error: errorInfo }
    } catch (error) {
      if (error instanceof ResponseCapacityError) {
        return { ok: false, error: { status: 0, code: 'MONITORING_CAPACITY', message: 'Ответ мониторинга превышает допустимый размер.' } }
      }
      if (isAbortError(error)) {
        // Use a dedicated code so screens can ignore aborted requests without UI noise.
        return {
          ok: false,
          error: {
            status: 0,
            code: REQUEST_ABORTED_CODE,
            message: ''
          }
        }
      }
      return {
        ok: false,
        error: {
          status: 0,
          code: ApiErrorCodes.NETWORK_ERROR,
          message: 'Нет соединения / ошибка сети'
        }
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        status: 0,
        code: ApiErrorCodes.INTERNAL_ERROR,
        message: 'Ошибка приложения. Попробуйте перезапустить.'
      }
    }
  }
}

class ResponseCapacityError extends Error {}

async function boundedJson(response: Response, maximum: number): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel()
    throw new ResponseCapacityError()
  }
  const reader = response.body?.getReader()
  if (!reader) throw new ResponseCapacityError()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maximum) { await reader.cancel(); throw new ResponseCapacityError() }
      text += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally { reader.releaseLock() }
}

export async function requestBinary(
  backendUrl: string,
  path: string,
  init: RequestInit | undefined,
  deps: RequestDependencies,
  previous?: BinaryResponse
): Promise<ApiResult<BinaryResponse>> {
  try {
    try {
      if (previous?.etag) {
        const headers = new Headers(init?.headers)
        headers.set('If-None-Match', previous.etag)
        init = { ...init, headers }
      }
      const result = await fetchWithSession(backendUrl, path, init, deps)
      if (!result.ok) return result
      const { response, token, scope, current } = result.data
      if (!current()) throw new DOMException('Context changed', 'AbortError')
      const etag = response.headers.get('ETag') ?? undefined
      if (response.status === 304 && previous?.etag && etag === previous.etag) {
        return { ok: true, data: previous }
      }
      if (response.ok) {
        const blob = await response.blob()
        if (!current()) throw new DOMException('Context changed', 'AbortError')
        const contentType = response.headers.get('Content-Type')
        const contentDisposition = response.headers.get('Content-Disposition')
        const fileName = parseContentDispositionFileName(contentDisposition)
        return { ok: true, data: { blob, contentType, fileName, etag } }
      }

      const headerRequestId = response.headers.get(REQUEST_ID_HEADER)
      let envelope: ApiErrorEnvelope | null = null
      try {
        envelope = (await response.json()) as ApiErrorEnvelope
      } catch (error) {
        envelope = null
      }
      if (!current()) throw new DOMException('Context changed', 'AbortError')
      const requestId = resolveRequestId(headerRequestId, envelope?.requestId, deps.isDebug)
      const errorInfo: ApiErrorInfo = {
        status: response.status,
        code: envelope?.error?.code,
        message: envelope?.error?.message,
        details: envelope?.error?.details,
        requestId
      }
      if (response.status === 401 && token) {
        deps.clearSession(token, scope)
      }
      return { ok: false, error: errorInfo }
    } catch (error) {
      if (isAbortError(error)) {
        return {
          ok: false,
          error: {
            status: 0,
            code: REQUEST_ABORTED_CODE,
            message: ''
          }
        }
      }
      return {
        ok: false,
        error: {
          status: 0,
          code: ApiErrorCodes.NETWORK_ERROR,
          message: 'Нет соединения / ошибка сети'
        }
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        status: 0,
        code: ApiErrorCodes.INTERNAL_ERROR,
        message: 'Ошибка приложения. Попробуйте перезапустить.'
      }
    }
  }
}

function parseContentDispositionFileName(value: string | null): string | null {
  if (!value) {
    return null
  }
  const utfMatch = value.match(/filename\\*=UTF-8''([^;]+)/i)
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1])
    } catch (error) {
      return utfMatch[1]
    }
  }
  const asciiMatch = value.match(/filename=\"?([^\";]+)\"?/i)
  return asciiMatch?.[1] ?? null
}
