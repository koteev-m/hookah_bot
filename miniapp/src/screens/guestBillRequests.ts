import { scopedApiDeps } from '../shared/api/auth'
import { guestTransferDecision, guestTransferPreview, guestTransferRequests } from '../shared/api/guestApi'
import type { GuestTabDto, TransferDecision, TransferScope, TransferView } from '../shared/api/guestDtos'
import { getTableContext, verifyRejectedBillVisit } from '../shared/state/tableContext'
import { getTelegramContext } from '../shared/telegram'
import { el } from '../shared/ui/dom'
import { formatGuestTabLabel } from '../shared/utils/guestTabLabels'
import { guestAuthor, organizerProposal, pendingTransfer, transferAmount, transferItems, validPositions } from './guestBillTransfer'

type Pending = Extract<TransferView, { status: 'PENDING' }>
const terminal = {
  APPLIED: 'Счета объединены.',
  DECLINED: 'Организатор отклонил перенос.',
  WITHDRAWN: 'Запрос отозван.',
  EXPIRED: 'Время подтверждения истекло.',
  STALE: 'Состав или доступ изменился. Перенос отменён.',
  BLOCKED: 'Перенос недоступен.'
}

function action(text: string, click: () => void, primary = false) {
  const button = el('button', { className: primary ? 'button-primary' : 'button-secondary', text })
  button.type = 'button'
  button.onclick = event => { if (event.detail <= 1) click() }
  return button
}

// Mounted once per order/cart screen. Only an authenticated list for this
// participation can expose proposal details. Never persist them or an approval.
export function createGuestTransfers(
  backend: string, debug: boolean, tabs: () => GuestTabDto[], selected: () => number | null,
  refresh: () => void, offer?: (id: number) => void
) {
  const root = el('section', { className: 'guest-transfer-slot' })
  root.setAttribute('aria-label', 'Перенос позиций')
  const actor = getTelegramContext().telegramUserId
  let read: AbortController | null = null
  let write: AbortController | null = null
  let timer: number | undefined
  let tapGuard: number | undefined
  root.hidden = true
  let signature = ''
  let previous: Pending | null = null
  let feedback = ''
  let watched: number | null = null
  let denied = false

  function clear() {
    read?.abort()
    read = null
    window.clearTimeout(timer)
    previous = null
    signature = ''
    root.replaceChildren()
    root.hidden = true
  }
  function releaseGuard() {
    window.clearTimeout(tapGuard)
    root.style.minHeight = ''
    root.inert = false
  }
  function reset() {
    releaseGuard()
    write?.abort()
    write = null
    feedback = ''
    watched = null
    clear()
  }
  // The guest shell rechecks the visit on focus or foregrounding. Drop private
  // proposals immediately, including in-flight reads for the previous snapshot.
  let suspended: ReturnType<typeof getTableContext> | undefined
  function protect(closePreview: () => void) {
    const suspend = () => {
      suspended = getTableContext()
      reset()
      closePreview()
    }
    window.addEventListener('focus', suspend)
    document.addEventListener('visibilitychange', suspend)
    return () => {
      window.removeEventListener('focus', suspend)
      document.removeEventListener('visibilitychange', suspend)
      reset()
    }
  }
  function available() {
    const now = getTableContext()
    return now !== suspended && root.isConnected && !!actor && actor === getTelegramContext().telegramUserId &&
      now.status === 'resolved' && now.orderAllowed && !now.billVerificationPending &&
      !!now.tableSessionId && !!now.tableToken && now.visitGeneration !== undefined
  }
  function explain(message: string) {
    const text = el('p', { text: message })
    text.setAttribute('role', 'status')
    root.append(text)
    root.hidden = false
  }
  function authorized(view: TransferView, tab: GuestTabDto | undefined) {
    return !!tab && tab.type === 'SHARED' && view.sharedTabId === tab.id &&
      (view.role === 'REQUESTER' ? tab.ownerUserId !== actor :
        view.role === 'ORGANIZER' && !!offer && tab.id === selected() && tab.ownerUserId === actor)
  }

  async function decide(view: Pending, command: TransferDecision) {
    if (!available() || write || previous !== view ||
        !authorized(view, tabs().find(tab => tab.id === view.sharedTabId))) return
    if (Date.now() >= view.expiresAtEpochSeconds * 1000) {
      clear()
      refresh()
      return
    }
    const controller = new AbortController()
    write = controller
    const current = () => write === controller && available() &&
      getTableContext().tableSessionId === command.context.tableSessionId &&
      getTableContext().visitGeneration === command.context.expectedVisitGeneration
    // A fast response must not place another approval or the join button
    // under a second tap. Preserve the footprint across the first repaint.
    root.style.minHeight = root.offsetHeight + 'px'
    root.inert = true
    tapGuard = window.setTimeout(releaseGuard, 350)
    clear()
    explain('Проверяем решение…')
    const result = await guestTransferDecision(backend, command, scopedApiDeps(debug, current), controller.signal)
    if (!current()) return
    write = null
    if (!result.ok && ([401, 403, 404, 428].includes(result.error.status) ||
        result.error.code === 'VISIT_GENERATION_CHANGED')) {
      reset()
      await verifyRejectedBillVisit('Проверяем доступ к счёту…')
      return
    }
    if (!result.ok || result.data?.id !== view.id || result.data.sharedTabId !== view.sharedTabId ||
        result.data.role !== view.role) {
      feedback = 'Ответ не получен. Проверьте состояние запроса перед повторным действием.'
    } else if (result.data.status === 'PENDING') {
      feedback = 'Счёт изменился. Проверьте состав и новый итог перед подтверждением.'
    }
    // Even for a lost reply fetch fresh projections, never resubmit a decision.
    refresh()
  }

  async function reload() {
    if (write) return
    const visit = getTableContext()
    const shared = tabs().filter(tab => tab.type === 'SHARED' && tab.status === 'ACTIVE' &&
      tab.tableSessionId === visit.tableSessionId)
    if (!available() || !visit.tableSessionId || visit.visitGeneration === undefined || !shared.length) return reset()
    const context: TransferScope = { tableSessionId: visit.tableSessionId, expectedVisitGeneration: visit.visitGeneration }
    const controller = new AbortController()
    read?.abort()
    read = controller
    const current = () => read === controller && available() && getTableContext().tableSessionId === context.tableSessionId &&
      getTableContext().visitGeneration === context.expectedVisitGeneration
    const deps = scopedApiDeps(debug, current)
    const response = await guestTransferRequests(backend, context, deps, controller.signal)
    if (!current()) return
    if (!response.ok && !denied && ([401, 403, 428].includes(response.error.status) ||
        response.error.code === 'VISIT_GENERATION_CHANGED')) {
      // A persistent denial must not create a verify → list → verify loop.
      denied = true
      reset()
      await verifyRejectedBillVisit('Проверяем доступ к счёту…')
      return
    }
    if (!response.ok || !Array.isArray(response.data?.requests)) {
      clear()
      explain('Не удалось проверить перенос.')
      root.append(action('Обновить состояние', refresh))
      return
    }
    denied = false
    const visible = response.data.requests.filter(item => item && Number.isSafeInteger(item.id) && item.id > 0 &&
      authorized(item, shared.find(tab => tab.id === item.sharedTabId)))
    const pending = visible.filter((item): item is Pending => item.status === 'PENDING')
    const focused = shared.find(tab => tab.id === selected())
    const item = pending.find(view => view.sharedTabId === selected()) ?? pending.at(0) ??
      visible.find(view => view.id === watched) ??
      visible.filter(view => view.sharedTabId === selected()).sort((a, b) => b.id - a.id)[0]
    // A protected draft may still point at a third bill. Keep following the
    // request through the second order read after APPLIED.
    if (item?.role === 'REQUESTER' && item.status === 'PENDING') watched = item.id
    else if (item?.id !== watched) watched = null
    const canOffer = !!offer && focused && focused.ownerUserId !== actor && focused.canAddItems !== false &&
      tabs().some(tab => tab.type === 'PERSONAL' && tab.hasPersonalItems) && !pending.some(v => v.role === 'REQUESTER')
    const next = JSON.stringify([item, pending.length, selected(), canOffer, shared.map(t => t.label)])
    if (signature === next && !feedback && (offer || item?.status !== 'PENDING')) return
    const changed = item?.status === 'PENDING' && previous?.id === item.id && previous.expectedVersion !== item.expectedVersion
    const wasOpen = previous?.id === item?.id && root.querySelector('details')?.open
    const finished = previous && visible.some(v => v.id === previous?.id && v.status === 'APPLIED')
    window.clearTimeout(timer)
    root.replaceChildren()
    root.hidden = true
    signature = next
    previous = null
    if (finished) {
      signature = ''
      refresh()
      return
    }
    if (changed) feedback = 'Счёт изменился. Проверьте состав и новый итог перед подтверждением.'
    if (feedback && (!item || item.status === 'PENDING')) explain(feedback)
    feedback = ''
    if (item?.status === 'PENDING') {
      if (!validPositions(item.personalItems, item.personalTotalMinor) || !Number.isSafeInteger(item.expiresAtEpochSeconds) ||
          item.expiresAtEpochSeconds * 1000 <= Date.now()) {
        explain('Обновите счёт, чтобы проверить запрос.')
        root.append(action('Обновить состояние', refresh))
        return
      }
      previous = item
      root.hidden = false
      const id = item.id
      const total = transferAmount(item.personalTotalMinor)
      const remaining = item.expiresAtEpochSeconds * 1000 - Date.now()
      // Orders already poll. The cart needs updates only while a proposal is pending.
      timer = window.setTimeout(() => {
        if (previous !== item) return
        if (Date.now() >= item.expiresAtEpochSeconds * 1000) clear()
        refresh()
      }, Math.min(offer ? 900100 : 12000, remaining + 100))
      if (item.role === 'REQUESTER') {
        const tab = shared.find(t => t.id === item.sharedTabId)!
        if (tab.id !== selected()) root.append(el('strong', { text: formatGuestTabLabel(tab, tabs()) }))
        root.append(pendingTransfer(total, action('', () => void decide(item, { context, id, action: 'WITHDRAW' }))))
      } else {
        const { expectedVersion, sharedTotalMinor, combinedTotalMinor } = item
        if (!expectedVersion || sharedTotalMinor == null || combinedTotalMinor == null ||
            !Number.isSafeInteger(sharedTotalMinor) || !Number.isSafeInteger(combinedTotalMinor)) {
          return explain('Обновите счёт для проверки итогов.')
        }
        const positions = transferItems('Позиции', item.personalItems, item.personalTotalMinor)
        positions.open = !!wasOpen
        root.append(organizerProposal(guestAuthor(item.requesterLabel) || 'Гость', positions,
          transferAmount(sharedTotalMinor), transferAmount(combinedTotalMinor), pending.length - 1,
          action('', () => void decide(item, { context, id, action: 'APPROVE', expectedVersion }), true),
          action('', () => void decide(item, { context, id, action: 'DECLINE' }))))
      }
      return
    }
    if (item && item.status in terminal) {
      let note = item.status === 'DECLINED' && item.role === 'ORGANIZER'
        ? 'Вы отклонили перенос.' : terminal[item.status]
      if (item.role === 'REQUESTER' && item.status !== 'APPLIED') {
        note += ' Позиции не перенесены. Вы остаётесь в общем счёте.'
        if (['EXPIRED', 'STALE', 'BLOCKED'].includes(item.status)) {
          // A newer list may cancel this read. Only cache a completed render.
          signature = ''
          const latest = await guestTransferPreview(backend, { ...context, sharedTabId: item.sharedTabId }, deps, controller.signal)
          if (!current()) return
          if (!latest.ok || latest.data?.sharedTabId !== item.sharedTabId) {
            signature = ''
            explain('Не удалось проверить доступ к переносу.')
            root.append(action('Обновить состояние', refresh))
            return
          }
          if (latest.data.reason) note += ' ' + latest.data.reason
          signature = next
          if (latest.data.status !== 'AVAILABLE' || !latest.data.canJoin) {
            explain(note)
            if (canOffer && focused && offer && focused.id === item.sharedTabId) {
              root.append(action('Проверить возможность переноса', () => offer(focused.id)))
            }
            return
          }
        }
      }
      const target = shared.find(t => t.id === item.sharedTabId)
      if (target && target.id !== selected()) root.append(el('strong', { text: formatGuestTabLabel(target, tabs()) }))
      explain(note)
    }
    if (canOffer && focused && offer) {
      root.hidden = false
      root.append(action('Перенести свои позиции', () => offer(focused.id)))
    }
  }

  return { root, reset, reload, protect }
}
