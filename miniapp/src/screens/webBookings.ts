import { el, append } from '../shared/ui/dom'
import { guestLink, guestHeader, readVenue } from './webGuest'
import { renderGuestBookingsScreen } from './guestBookings'
import { browserActor, captureDevice } from '../shared/api/webDevice'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { requestApi } from '../shared/api/request'
import { guestCount } from '../shared/ui/guestCount'
import { reconcileBookingThreadItems } from '../shared/bookingThreadReconciliation'
import { guestGetBookingThreadReconciliation, guestGetSupportThread, guestSendSupportThreadMessage } from '../shared/api/guestApi'
import type { GuestBookingListResponse } from '../shared/api/guestDtos'
import { guestBookingStatusText } from '../shared/ui/guestBookingPresentation'
import { bookingDisplayLabel } from '../shared/ui/bookingLabel'
import { conversationChanged } from '../shared/bookingConversationRefresh'
import type { SupportThreadDto } from '../shared/api/supportDtos'
import { watchActiveBooking } from '../shared/bookingRefresh'
import { createBookingMessageAttempt } from '../shared/bookingMessageAttempt'

export type GuestDestination = { slug?: string; thread?: number; archive?: boolean; bookingId?: number }
export function guestDestination(hash: string): GuestDestination | undefined {
  if (hash === '#/bookings') return {}
  if (hash === '#/bookings/archive') return { archive: true }
  const detail = /^#\/bookings\?bookingId=([1-9]\d*)$/.exec(hash)
  if (detail && Number.isSafeInteger(Number(detail[1]))) return { bookingId: Number(detail[1]) }
  const reserve = /^#\/reserve\/([a-zA-Z0-9_~-]+)$/.exec(hash)
  if (reserve) return { slug: reserve[1] }
  const chat = /^#\/messages\?threadId=([1-9]\d*)$/.exec(hash)
  if (chat && Number.isSafeInteger(Number(chat[1]))) return { thread: Number(chat[1]) }
}
const deps = { clearSession, getAccessToken, isDebug: false }
function archive(box: HTMLElement, signal: AbortSignal) {
  const more = el('button', { text: 'Показать ещё' })
  const status = el('p')
  const list = el('section', { className: 'visit-archive' })
  append(box, el('h1', { text: 'История бронирований' }), list, status, more)
  let cursor: number | undefined
  async function load() {
    more.disabled = true
    const result = await requestApi<GuestBookingListResponse>(location.origin,
      '/api/guest/bookings/archive' + (cursor ? '?beforeId=' + cursor : ''), { signal, cache: 'no-store' }, deps)
    if (signal.aborted) return
    if (!result.ok) {
      more.disabled = false
      status.textContent = 'Не удалось получить историю.'
      more.textContent = 'Обновить'
      return
    }
    const items = result.data.items
    status.textContent = !items.length && !cursor ? 'Завершённых броней пока нет.' : ''
    const cards = items.map(item => {
      const period = item.agreedEndAtDisplay ? 'До ' + item.agreedEndAtDisplay :
        item.openPeriodAgreed ? 'Без фиксированного окончания' : ''
      return append(el('article', { className: 'card' }), el('strong', { text: item.venueName || 'Бронирование' }),
        el('p', { text: bookingDisplayLabel(item) }),
        el('p', { text: [guestBookingStatusText(item), item.partySize && guestCount(item.partySize),
          item.tableNumber && 'Стол №' + item.tableNumber, period].filter(Boolean).join(' · ') }))
    })
    list.append(...cards)
    if (items.length) {
      const ids = items.map(item => item.bookingId)
      const response = await guestGetBookingThreadReconciliation(location.origin, ids, deps, signal)
      if (signal.aborted) return
      try {
        if (!response.ok) throw new Error()
        const states = reconcileBookingThreadItems(ids, response.data.items)
        items.forEach((item, index) => {
          const thread = states.get(item.bookingId)?.thread
          if (thread && thread.venueId === item.venueId) {
            cards[index].append(guestLink('Открыть переписку', '#/messages?threadId=' + thread.threadId))
          }
        })
      } catch { status.textContent = 'История загружена. Обновите страницу, чтобы проверить переписки.' }
    }
    more.disabled = false
    more.textContent = 'Показать ещё'
    more.hidden = items.length < 20
    cursor = items.at(-1)?.bookingId
  }
  more.onclick = () => void load()
  void load()
}

function conversation(root: HTMLElement, box: HTMLElement, threadId: number, signal: AbortSignal) {
  const actor = browserActor()
  const check = captureDevice()
  const current = () => !signal.aborted && actor === browserActor() && check()
  const heading = el('h1', { text: 'Переписка по брони' })
  const venue = el('p')
  const feed = el('div', { className: 'visit-feed' })
  feed.setAttribute('role', 'log')
  const state = el('p', { text: 'Открываем переписку…' })
  state.setAttribute('role', 'status')
  const status = el('p')
  status.setAttribute('role', 'alert')
  const form = el('form', { className: 'visit-compose' })
  const draft = el('textarea')
  draft.placeholder = 'Напишите заведению'
  draft.setAttribute('aria-label', 'Сообщение')
  draft.rows = 2
  const send = el('button', { text: 'Отправить' })
  append(form, draft, send)
  form.hidden = true
  append(box, heading, venue, el('p', { text: 'Ответ появится здесь и в разделе «Мои брони».' }), feed, state, status, form)
  const key = `hookah:web-booking-chat:${actor}:${threadId}`
  let pending: string | undefined
  let pendingText: string | undefined
  let ready = false
  let saving = false
  let revision = 0
  let target: { venueId: number; threadId: number; bookingId: number } | undefined
  let previous = ''
  let observed: SupportThreadDto | undefined
  const attempt = createBookingMessageAttempt()
  function save() {
    if (!current()) return false
    try {
      if (draft.value) sessionStorage.setItem(key, JSON.stringify({ text: draft.value, pending }))
      else sessionStorage.removeItem(key)
      return true
    } catch { return false }
  }
  draft.oninput = () => {
    if (draft.value.trim() !== pendingText) {
      pending = undefined
      pendingText = undefined
      attempt.invalidate()
    }
    status.textContent = save() ? '' : 'Не удалось сохранить черновик в этой вкладке.'
  }
  function unavailable() {
    observed = undefined
    previous = ''
    ready = false
    form.hidden = true
    feed.replaceChildren()
    venue.textContent = ''
    state.textContent = 'Переписка недоступна. Вернитесь к своим броням.'
    return false
  }
  function disconnected() {
    observed = undefined
    ready = false
    send.disabled = true
    state.textContent = 'Не удалось обновить переписку. Проверим связь ещё раз.'
    return false
  }
  async function refresh() {
    if (saving || !current()) return
    const read = ++revision
    if (target && observed) {
      const ids = [target.bookingId]
      const result = await guestGetBookingThreadReconciliation(location.origin, ids, deps, signal)
      if (read !== revision || !current()) return
      if (!result.ok) return [401, 403, 404].includes(result.error.status) ? unavailable() : disconnected()
      try {
        const next = reconcileBookingThreadItems(ids, result.data.items).get(target.bookingId)?.thread
        if (!next || next.venueId !== target.venueId || next.threadId !== threadId ||
            (next.booking && next.booking.bookingId !== target.bookingId)) return unavailable()
        if (!conversationChanged(next, observed)) return true
      } catch { return unavailable() }
    }
    const result = await guestGetSupportThread(location.origin, threadId, 'CONVERSATIONS', deps, signal)
    if (read !== revision || !current()) return
    if (!result.ok) return [401, 403, 404].includes(result.error.status) ? unavailable() : disconnected()
    const { thread, messages } = result.data
    if (thread.threadType !== 'BOOKING_THREAD' || thread.threadId !== threadId || !thread.venueId || !thread.bookingId ||
        (thread.booking && thread.booking.bookingId !== thread.bookingId) ||
        (target && (thread.bookingId !== target.bookingId || thread.venueId !== target.venueId)) ||
        messages.some(m => m.threadId !== threadId)) return unavailable()
    observed = thread
    venue.textContent = [thread.venueName, thread.booking?.displayLabel ?? thread.title].filter(Boolean).join(' · ')
    if (!target) {
      target = { venueId: thread.venueId, threadId, bookingId: thread.bookingId }
      try {
        const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null')
        if (typeof stored?.text === 'string') {
          draft.value = stored.text
          pending = stored.pending
          if (pending) pendingText = draft.value.trim()
          if (pending) status.textContent = 'Проверьте переписку. Повтор без изменения текста безопасен.'
        }
      } catch { status.textContent = 'Черновик не прочитан. Проверьте переписку перед отправкой.' }
    }
    const updated = JSON.stringify(messages)
    if (updated !== previous) {
      previous = updated
      const top = feed.scrollTop
      const end = feed.scrollHeight - top - feed.clientHeight < 60
      feed.replaceChildren()
      for (const msg of messages) {
        const mine = msg.authorRole === 'GUEST'
        const line = el('article', { className: mine ? 'visit-mine' : '' })
        const time = new Date(msg.createdAt).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
        feed.append(append(line, el('small', { text: (mine ? 'Вы' : msg.authorRole === 'VENUE' ? 'Заведение' : 'Сервис') + ' · ' + time }), el('p', { text: msg.text })))
      }
      feed.scrollTop = end ? feed.scrollHeight : top
    }
    ready = !['CLOSED', 'RESOLVED'].includes(thread.status)
    state.textContent = ready ? (messages.length ? '' : 'Здесь можно уточнить детали визита.') : 'Переписка завершена.'
    form.hidden = !ready
    send.disabled = !ready
    return true
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (!current() || !ready || !target || saving || !draft.value.trim()) return
    const message = draft.value.trim()
    pending ??= attempt.clientMessageIdFor(message, target)
    pendingText = message
    if (!save()) { status.textContent = 'Не удалось сохранить сообщение для повтора. Проверьте доступ к хранилищу.'; return }
    revision++
    saving = send.disabled = draft.disabled = true
    const result = await guestSendSupportThreadMessage(location.origin, threadId, { message, clientMessageId: pending }, deps, signal)
    if (!current()) return
    saving = send.disabled = draft.disabled = false
    if (!result.ok || result.data.message?.threadId !== threadId) {
      status.textContent = result.ok ? 'Проверьте результат в переписке.' : result.error.message || 'Нет ответа. Повторите отправку без изменения текста.'
    } else {
      pending = pendingText = undefined
      draft.value = status.textContent = ''
      attempt.invalidate()
      save()
    }
    observed = undefined
    void refresh()
  }
  return watchActiveBooking(root, refresh, true)
}

export function openWebBookings(root: HTMLElement, target: GuestDestination, signal: AbortSignal) {
  root.className = 'visit-site visit-private'
  window.scrollTo(0, 0)
  const area = el('div')
  const back = target.bookingId ? '#/bookings' : target.slug ? '#/v/' + target.slug : '#/account'
  document.title = (target.thread ? 'Переписка' : 'Мои брони') + ' · Hookah Tootah'
  append(root, guestHeader(target.slug ? back : target.thread || target.archive || target.bookingId ? '#/bookings' : '#/guest',
    target.slug ? 'К заведению' : target.thread || target.archive || target.bookingId ? 'Мои брони' : 'Заведения'), area)
  if (target.thread) return conversation(root, area, target.thread, signal)
  if (target.archive) { archive(area, signal); return () => {} }
  let close = () => {}
  function render(id: number | null, venueName?: string) {
    const container = el('div')
    if (!id && !target.bookingId) area.append(guestLink('История бронирований', '#/bookings/archive'))
    area.append(container)
    close = renderGuestBookingsScreen({
      root: container, backendUrl: location.origin, isDebug: false, venueId: id,
      webRoot: root, venueName, bookingId: target.bookingId, onBack: () => { location.hash = back }, navigate: hash => { location.hash = hash }
    })
  }
  if (target.slug) {
    area.textContent = 'Загружаем условия…'
    void readVenue(target.slug, signal).then(v => {
      if (signal.aborted) return
      area.replaceChildren(el('h1', { text: v.name }))
      render(v.id, v.name)
    }).catch(() => {
      if (!signal.aborted) area.replaceChildren(el('p', { text: 'Заведение недоступно. Проверьте свои брони или повторите позже.' }), guestLink('Мои брони', '#/bookings'))
    })
  } else render(null)
  return () => close()
}
