import { isBrowserEntry, webHeaders } from './webDevice'
import { clearSession, getAccessToken } from './auth'
import { authScopeForPath } from './request'
import { captureStaffSurface, isStaffForeground } from './staffSession'

export async function loadInfoMediaContent(backendUrl: string, path: string, signal: AbortSignal, authenticated: boolean) {
  const current = captureStaffSurface()
  const headers = new Headers()
  const scope = authScopeForPath(path)
  let token: string | undefined
  if (authenticated) {
    if (!current()) throw new DOMException('Context changed', 'AbortError')
    const session = await getAccessToken(scope)
    signal.throwIfAborted()
    if (!session.ok || !current()) throw new Error('Media access unavailable')
    if (isBrowserEntry()) {
      if (backendUrl !== location.origin) throw new Error('Media access unavailable')
      webHeaders(headers)
    }
    token = session.data.token
    headers.set('Authorization', `Bearer ${token}`)
    if (session.data.staffSessionId && isStaffForeground()) headers.set('X-Staff-Foreground', '1')
  }
  const response = await fetch(`${backendUrl}${path}`, { signal, headers, cache: 'no-store', redirect: 'error' })
  if (authenticated && !current()) { await response.body?.cancel(); throw new DOMException('Context changed', 'AbortError') }
  if (authenticated && response.status === 401 && token) clearSession(token, scope)
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? ''
  const limit = 10 * 1024 * 1024
  if (!response.ok || !['application/pdf', 'image/jpeg', 'image/png'].includes(type) || Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel()
    throw new Error('Media unavailable')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Media unavailable')
  let size = 0
  const chunks: Uint8Array<ArrayBuffer>[] = []
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('Media size limit')
      chunks.push(value)
    }
    if (authenticated && !current()) throw new DOMException('Context changed', 'AbortError')
    if (!size) throw new Error('Empty media')
    return new Blob(chunks, { type })
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
