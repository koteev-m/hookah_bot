import { append, el } from '../shared/ui/dom'
import type { Personal } from '../shared/api/webDevice'
import type { VenueAccessDto } from '../shared/api/venueDtos'

type Start = 'overview' | 'dashboard'
export type WorkTarget = { venueId: number; hash: string }

// A return address is a navigation hint. It never restores a session or grants access.
// Keep only read/view parameters, with an explicit venue; never copy a handoff, token or command.
export function workTarget(url: URL): WorkTarget | undefined {
  const venueId = Number(url.searchParams.get('venueId'))
  if (url.searchParams.get('work') !== '1' || url.searchParams.getAll('work').length !== 1 || !Number.isSafeInteger(venueId) || venueId <= 0 ||
    url.searchParams.getAll('venueId').length !== 1) return
  const [path, search] = url.hash.split('?')
  if (!/^#\/(?:overview|dashboard|more|orders|orders?\/[1-9]\d{0,14}|messages|calls|hall|bookings|menu|staff|shifts|accounting|stats|extensions|my-profile|support|subscription|feedback|tables|ownership|hall-settings|seating-rules|chat|assistant|guest-preview|promotions(?:\/(?:loyalty|placements))?|settings(?:\/(?:card|hours|team|booking|extension|notifications))?)$/.test(path)) return
  const query = new URLSearchParams()
  let valid = true
  new URLSearchParams(search).forEach((value, key) => {
    if (/^(av|tableVenue|callVenue|bookingVenue|bookingHomeVenue|homeVenue|hallVenue|accountingVenue|venueId)$/.test(key)) {
      if (Number(value) !== venueId) valid = false
      query.set(key, String(venueId))
    } else if (/^(batchId|tableId|callId|visit|workVisitId|bookingId|orderId|threadId|shift|staffId|profileId|table|staff|session|checkOrder|visitId|visitBookingId|accountingShift|hallVisitId|hallTableId|hallBookingId|focusOrder|focusBatch)$/.test(key)
      && /^[1-9]\d{0,14}$/.test(value)) query.set(key, value)
    else if (/^(day|date|week|period|from|to)$/.test(key) && /^(?:\d{4}-\d{2}-\d{2}|today|current|week|7d|30d)$/.test(value)) query.set(key, value)
    else if (key === 'work' && value === 'table') query.set(key, value)
    else if (key === 'compare' && value === 'days') query.set(key, value)
    else if (key === 'list' && /^(payments|sales)$/.test(value)) query.set(key, value)
    else if (key === 'sale' && /^order:[1-9]\d{0,14}$/.test(value)) query.set(key, value)
    else if (key === 'queue' && /^(requests|attention|expected|history)(~(\d{4}-\d{2}-\d{2})?(~(SEATED|CANCELED|NO_SHOW|EXPIRED)?(~unread)?)?)?$/.test(value)) query.set(key, value)
    else if (/^(view|hallView)$/.test(key) && /^(plan|list)$/.test(value)) query.set(key, value)
  })
  if (!valid) return
  // Opening a restored link must not create missing categories as a side effect.
  if (path === '#/menu') {
    const limit = new URLSearchParams(search).get('availability') === 'unavailable' ? '&availability=unavailable' : ''
    return { venueId, hash: '#/menu?entry=read' + limit }
  }
  return { venueId, hash: path + (query.toString() ? '?' + query : '') }
}

// Only a verified personal Web device opts in. Store no identity, session, filters or operational data.
export async function startNamespace(person?: Personal | null) {
  if (person?.trusted !== true || !person.userId || !Number.isSafeInteger(person.userId)) return
  try {
    const bytes = new TextEncoder().encode('hookah:venue-home:v1:' + person.userId)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return 'hookah:venue-home:' + Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
  } catch { return }
}

export function initialScreen(access?: VenueAccessDto | null, scope?: string): Start {
  if (!access || access.role !== 'OWNER' || access.duty?.canRead === false) return 'dashboard'
  try {
    if (scope && localStorage.getItem(scope + ':' + access.venueId) === 'dashboard') return 'dashboard'
  } catch { /* Private storage may be disabled. */ }
  return 'overview'
}

export function startChoice(access: VenueAccessDto, scope: string, current: () => boolean) {
  const box = el('label', { className: 'venue-start-choice' })
  const pick = el('select')
  pick.setAttribute('aria-label', 'При открытии рабочего кабинета')
  pick.add(new Option('Обзор', 'overview'))
  pick.add(new Option('Сегодня', 'dashboard'))
  pick.value = initialScreen(access, scope)
  const result = el('small', { text: 'Только в этом браузере для выбранного заведения' })
  result.setAttribute('role', 'status')
  pick.onchange = () => {
    if (!current() || !pick.isConnected || access.role !== 'OWNER') return
    try {
      const key = scope + ':' + access.venueId
      if (pick.value === 'dashboard') localStorage.setItem(key, 'dashboard')
      else localStorage.removeItem(key)
      result.textContent = 'Сохранено в этом браузере · ' + (pick.value === 'dashboard' ? 'Сегодня' : 'Обзор')
    } catch {
      pick.value = initialScreen(access, scope)
      result.textContent = 'Не удалось сохранить выбор. Проверьте доступ к хранилищу браузера.'
    }
  }
  return append(box, el('span', { text: 'При открытии рабочего кабинета' }), pick, result)
}
