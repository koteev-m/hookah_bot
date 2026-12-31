import type { ApiResult } from './api/types'
import type {
  BookingThreadReconciliationResponse,
  SupportMessageDto,
  SupportThreadDetailResponse,
  SupportThreadDto
} from './api/supportDtos'
import { watchActiveBooking } from './bookingRefresh'
import { captureTelegramAccount } from './telegram'

type Conversation = {
  card: HTMLElement
  thread: SupportThreadDto
  busy: () => boolean
  messages: () => SupportMessageDto[]
  inventory: (bookingId: number, signal: AbortSignal) => Promise<ApiResult<BookingThreadReconciliationResponse>>
  detail: (signal: AbortSignal) => Promise<ApiResult<SupportThreadDetailResponse>>
  unavailable: () => void
  update: (next: SupportThreadDto, messages: SupportMessageDto[]) => void
}

export function conversationChanged(latest: SupportThreadDto, observed: SupportThreadDto) {
  return !!latest.unreadCount || latest.lastMessageAt !== observed.lastMessageAt ||
    latest.updatedAt !== observed.updatedAt || latest.status !== observed.status ||
    latest.assigneeScope !== observed.assigneeScope ||
    JSON.stringify(latest.booking) !== JSON.stringify(observed.booking)
}

export function watchBookingConversation(options: Conversation) {
  const { card, thread } = options
  const bookingId = thread.bookingId
  if (thread.threadType !== 'BOOKING_THREAD' || !bookingId || thread.status === 'CLOSED') return
  const account = captureTelegramAccount()
  const live = new AbortController()
  const current = () => !live.signal.aborted && !document.hidden && card.isConnected && !card.closest('[hidden]') &&
    !options.busy() && account()
  const matches = (next: SupportThreadDto) => next.threadId === thread.threadId &&
    next.threadType === 'BOOKING_THREAD' && next.venueId === thread.venueId && next.bookingId === bookingId &&
    (!next.booking || next.booking.bookingId === bookingId)
  let observed = thread
  const stop = watchActiveBooking(card, async () => {
    if (!current()) return
    const before = options.messages()
    const inventory = await options.inventory(bookingId, live.signal)
    if (!current() || options.messages() !== before) return
    if (!inventory.ok) {
      if ([401, 403, 404].includes(inventory.error.status)) options.unavailable()
      return false
    }
    const [item] = inventory.data.items
    const latest = item?.thread
    if (inventory.data.items.length !== 1 || item?.status !== 'WITH_THREAD' ||
        item.bookingId !== bookingId || !latest || !matches(latest)) {
      options.unavailable()
      return false
    }
    // Exact detail advances the read marker. Only fetch changes to this visible conversation.
    if (!conversationChanged(latest, observed)) return true
    const result = await options.detail(live.signal)
    if (!current() || options.messages() !== before) return
    if (!result.ok) {
      if ([401, 403, 404].includes(result.error.status)) options.unavailable()
      return false
    }
    const { thread: next, messages } = result.data
    if (!matches(next) || messages.some(message => message.threadId !== thread.threadId)) {
      options.unavailable()
      return false
    }
    observed = next
    options.update(next, messages)
    return true
  })
  return () => {
    stop()
    live.abort()
  }
}

export function updateConversationFeed(list: HTMLElement, render: () => void) {
  const top = list.scrollTop
  const atEnd = list.scrollHeight - list.clientHeight - top < 40
  render()
  list.scrollTop = atEnd ? list.scrollHeight : top
}
