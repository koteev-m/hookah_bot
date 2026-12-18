import { scopedApiDeps } from '../shared/api/auth'
import { guestGetTabs, guestInspectTabInvite, guestJoinTab, guestJoinTransfer, guestTransferPreview } from '../shared/api/guestApi'
import { joinWithPositions, transferItems, validPositions } from './guestBillTransfer'
import type { GuestTabDto, TransferContext, TransferPreview } from '../shared/api/guestDtos'
import { getCartSnapshot } from '../shared/state/cartStore'
import { chooseGuestTab, getSelectedGuestTabId } from '../shared/state/guestTabSelection'
import { getTableContext, verifyRejectedBillVisit } from '../shared/state/tableContext'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'
import { formatGuestTabLabel } from '../shared/utils/guestTabLabels'

export function joinedTabMessage(tab: GuestTabDto, readable: GuestTabDto[]) {
  const selected = chooseGuestTab(readable, tab.tableSessionId, 'checkout')
  if (selected?.id === tab.id) return 'Вы вступили в «' + formatGuestTabLabel(tab, readable) + '».'
  const next = selected ? 'Для новых позиций в корзине выбран «' + formatGuestTabLabel(selected, readable) + '».'
    : 'Выберите счёт в корзине перед отправкой.'
  return 'Вы вступили в «' + formatGuestTabLabel(tab, readable) + '». ' + next
}

export function invitationFrom(value: string) {
  try {
    const url = new URL(value, window.location.origin)
    const hash = new URLSearchParams(url.hash.split('?')[1])
    return (url.searchParams.get('tabInviteToken') ?? url.searchParams.get('splitToken') ??
      hash.get('tabInviteToken') ?? hash.get('splitToken'))?.trim()
  } catch {
    return undefined
  }
}

// The order view is independent of the checkout destination. Only explicit
// consent followed by an authoritative membership read may change the latter.
function checkoutAfterJoin(tabs: GuestTabDto[], session: number, id: number) {
  const draft = getCartSnapshot()
  const prior = chooseGuestTab(tabs, session, 'checkout')
  const saved = getSelectedGuestTabId(session)
  const filled = draft.items.size > 0 || !!draft.commentDraft.trim()
  const unavailable = tabs.some(tab => tab.id === id && tab.canAddItems === false)
  const blocked = unavailable || !!draft.checkout || draft.draftStorage !== 'ready'
  const preserve = !prior ? filled || saved !== null : (filled || saved === prior.id) && prior.type === 'SHARED' && prior.id !== id
  const hint = unavailable ? 'Счёт сейчас недоступен для нового заказа. Проверьте корзину.'
    : blocked ? 'Сначала проверьте состояние корзины, затем введите код ещё раз.'
    : preserve ? 'Корзина сохранит прежний выбор. Перед отправкой проверьте счёт.'
    : filled && prior?.type === 'PERSONAL' ? 'Корзина перейдёт на общий счёт. Позиции не отправятся автоматически.'
    : 'Новые заказы пойдут в общий счёт.'
  return { saved, filled, preserve, blocked, hint }
}

type MaySelect = (available: GuestTabDto[]) => boolean

export function createTabJoin(
  backendUrl: string, isDebug: boolean, tabs: () => GuestTabDto[],
  readMembership: (id: number, maySelect: MaySelect, announce: boolean) => Promise<boolean>
) {
  const root = el('div', { className: 'guest-tab-join' })
  const button = (text: string, className = 'button-secondary') => {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = className
    node.textContent = text
    return node
  }
  const open = button('Присоединиться по коду', 'button-secondary guest-join-link')
  const notice = el('span', { className: 'guest-bill-caption' })
  notice.setAttribute('role', 'alert')
  notice.hidden = true
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-labelledby', 'guest-join-title')
  const table = el('span', { className: 'guest-bill-caption' })
  const title = el('h3')
  title.id = 'guest-join-title'
  const hint = el('p')
  const prior = el('p')
  const input = document.createElement('input')
  input.placeholder = 'Код приглашения'
  input.setAttribute('aria-label', input.placeholder)
  input.autocomplete = 'off'
  input.inputMode = 'numeric'
  input.enterKeyHint = 'done'
  const error = el('p')
  error.setAttribute('role', 'alert')
  const inspect = button('Проверить код', 'button-primary')
  const submit = button('Вступить', 'button-primary')
  const cancel = button('×', 'button-secondary guest-join-close')
  cancel.setAttribute('aria-label', 'Отмена')
  const extra = el('div')
  append(dialog, table, title, prior, hint, input, error, inspect, extra, submit, cancel)
  append(root, open, el('span', { className: 'guest-bill-caption', text: 'Если вам уже дали код' }), notice, dialog)

  const actor = getTelegramContext().telegramUserId
  let visit: ReturnType<typeof getTableContext> | null = null
  let target: { tabId: number; context: TransferContext; offer: TransferPreview; member: boolean;
    plan: ReturnType<typeof checkoutAfterJoin>; requestId?: string } | null = null
  // A target unknown before joining is normal. A previously visible bill
  // disappearing from a fresh authorized list invalidates that confirmation.
  const known = new Set<number>()
  let checking = ''
  let request: AbortController | null = null
  function valid(scope = visit) {
    const now = getTableContext()
    return !!actor && actor === getTelegramContext().telegramUserId && now.status === 'resolved' &&
      now.orderAllowed && !now.billVerificationPending && !!now.tableToken && !!now.tableSessionId &&
      now.visitGeneration !== undefined && (!scope || (scope.tableSessionId === now.tableSessionId &&
        scope.tableToken === now.tableToken && scope.visitGeneration === now.visitGeneration &&
        scope.tableId === now.tableId && scope.venueId === now.venueId))
  }
  const viewport = window.visualViewport
  function fitDialog() {
    if (!viewport) return
    dialog.style.top = viewport.offsetTop + 'px'
    dialog.style.bottom = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px'
    dialog.style.maxHeight = Math.max(0, viewport.height - 24) + 'px'
  }
  function show() {
    fitDialog()
    viewport?.addEventListener('resize', fitDialog)
    viewport?.addEventListener('scroll', fitDialog)
    dialog.showModal()
    input.focus()
  }
  function reset() {
    viewport?.removeEventListener('resize', fitDialog)
    viewport?.removeEventListener('scroll', fitDialog)
    request?.abort()
    request = null
    checking = ''
    visit = null
    known.clear()
    extra.replaceChildren()
    target = null
    input.value = ''
    notice.hidden = true
    if (dialog.open) dialog.close()
    for (const node of [table, title, prior, hint, notice, error]) node.textContent = ''
  }
  function checkAccess() {
    if (!dialog.open) return true
    const visible = tabs().filter(tab => tab.type === 'SHARED')
    for (const tab of visible) known.add(tab.id)
    if (!target || (!target.member && !known.has(target.tabId))) return true
    const current = visible.find(tab => tab.id === target?.tabId)
    if (current && (current.canAddItems !== false || target.plan.blocked)) return true
    reset()
    notice.textContent = 'Доступ к счёту изменился. Проверьте доступные счета и приглашение.'
    notice.hidden = false
    return false
  }
  function render(message = '') {
    const blocked = !!target?.plan.blocked
    const writing = !!request && !!target
    const label = target && tabs().find(tab => tab.id === target?.tabId && tab.type === 'SHARED')
    table.hidden = !target || !visit?.tableLabel
    table.textContent = table.hidden ? '' : visit?.tableLabel ?? ''
    title.textContent = target
      ? (label ? formatGuestTabLabel(label, tabs()) : 'Общий счёт по приглашению')
      : 'Присоединиться по коду'
    const offer = target?.offer
    const proposal = offer?.status === 'AVAILABLE' && offer.canJoin && !blocked
    const member = !!target?.member
    const canJoin = !!offer?.canJoin && !blocked && !member
    const reason = offer?.status === 'BLOCKED' || offer?.canJoin === false
      ? offer.reason || 'Перенос недоступен. Проверьте счета.' : ''
    hint.textContent = target ? [reason, (!member && (canJoin || blocked)) ? target.plan.hint : '',
      member && offer?.status === 'EMPTY' ? 'На личном счёте нет позиций для переноса.' : ''].filter(Boolean).join(' ')
      : 'Введите четыре цифры от друга за вашим столом.'
    hint.hidden = proposal || !hint.textContent
    prior.hidden = !canJoin || proposal || !tabs().some(tab => tab.type === 'PERSONAL' && tab.hasPersonalItems)
    prior.textContent = prior.hidden ? '' : 'Уже заказанные позиции останутся на личном счёте.'
    input.hidden = !!target
    error.textContent = message
    error.hidden = !message
    inspect.hidden = !!target || !input.value.trim() || (!message && !request)
    inspect.disabled = !!request || !input.value.trim()
    inspect.textContent = request ? 'Проверяем…' : 'Проверить код'
    submit.hidden = !canJoin || proposal
    submit.disabled = !canJoin || proposal || writing
    cancel.disabled = writing
    submit.textContent = writing ? 'Вступаем…' : offer?.status === 'BLOCKED' ? 'Вступить без переноса' : 'Вступить'
    extra.hidden = !proposal
    if (proposal && target && !writing) {
      const transfer = button('Вступить и объединить', 'button-primary')
      const only = button('Вступить без переноса')
      const items = transferItems('Ваши позиции', offer.items, offer.totalMinor)
      extra.replaceChildren(joinWithPositions(items, member ? 'Счёт для новых заказов не изменится.' : target.plan.hint, transfer, only))
      if (member) {
        only.remove()
        transfer.textContent = 'Запросить перенос'
      }
      transfer.onclick = event => { if (event.detail <= 1) void check(true) }
      only.onclick = event => { if (event.detail <= 1) void check() }
    } else if (writing) {
      extra.querySelectorAll('button').forEach(node => { node.disabled = true })
    } else extra.replaceChildren()
  }
  function editCode() {
    if (target) return
    const value = input.value.trim()
    if (request && checking === value) return
    request?.abort()
    request = null
    render()
    if (/^\d{4}$/.test(value) || invitationFrom(value)) void check()
    else if (value && !/^\d{1,3}$/.test(value)) inspect.hidden = false
  }
  async function check(merge = false, memberId?: number) {
    if (request || !dialog.open) return
    if (!valid() || !visit?.tableSessionId || visit.visitGeneration === undefined) return reset()
    if (!checkAccess()) return
    const scope = visit
    const token = invitationFrom(input.value.trim()) ?? input.value.trim()
    if (!target && !memberId && (!token || token.length > 128 || (/^\d+$/.test(token) && token.length !== 4))) {
      return render('Проверьте код приглашения. Нужно четыре цифры.')
    }
    if (target) {
      if (!target.offer.canJoin || (merge && target.offer.status !== 'AVAILABLE') ||
          (!merge && target.member)) return
      const plan = checkoutAfterJoin(tabs(), visit.tableSessionId, target.tabId)
      if (plan.blocked || plan.saved !== target.plan.saved || plan.filled !== target.plan.filled ||
          plan.preserve !== target.plan.preserve) {
        target.plan = plan
        return render('Выбор счёта изменился. Проверьте его ещё раз.')
      }
    } else {
      checking = input.value.trim()
      input.blur()
    }
    if (target && merge && !target.requestId) {
      // WebViews predating randomUUID still provide Web Crypto. Generate before
      // disabling the dialog and retain this key only for this exact proposal.
      try {
        target.requestId = Array.from(crypto.getRandomValues(new Uint32Array(4)),
          word => word.toString(16).padStart(8, '0')).join('')
      } catch {
        return render('Не удалось подготовить безопасный запрос. Закройте окно и попробуйте снова.')
      }
    }
    const payload = { tableSessionId: visit.tableSessionId, expectedVisitGeneration: visit.visitGeneration }
    const controller = new AbortController()
    request = controller
    render()
    const current = () => request === controller && dialog.open && valid()
    const deps = scopedApiDeps(isDebug, current)
    const confirmed = target
    const notify = (message: string) => {
      if (!root.isConnected || dialog.open || !valid(scope)) return
      notice.textContent = message
      notice.hidden = false
    }
    const reconcile = async (id: number, writable = true, announce = !confirmed?.member) => {
      reset()
      const maySelect: MaySelect = available => {
        const tab = available.find(item => item.id === id && item.tableSessionId === scope.tableSessionId)
        if (!writable || !confirmed || confirmed.member || !root.isConnected || !valid(scope) || !tab || tab.type !== 'SHARED' ||
            tab.status !== 'ACTIVE' || tab.canAddItems === false || confirmed.plan.preserve) return false
        const current = checkoutAfterJoin(available, tab.tableSessionId, tab.id)
        return !current.blocked && !current.preserve && current.saved === confirmed.plan.saved &&
          current.filled === confirmed.plan.filled && current.saved !== tab.id
      }
      if (!await readMembership(id, maySelect, announce)) notify('Участие не подтверждено. Проверьте доступные счета перед заказом.')
    }
    const failed = async (status: number) => {
      if (!current()) return
      request = null
      checking = ''
      const invalidCode = 'Код неверен, отозван или истёк. Проверьте его или попросите новый.'
      if ([401, 403, 404, 409, 428].includes(status)) {
        reset()
        const verified = await verifyRejectedBillVisit('Вступление не подтверждено. Проверяем посещение…')
        if (verified !== getTableContext() || !valid(scope) || !root.isConnected || dialog.open) return
        if (status !== 404 || memberId || confirmed?.member) {
          return notify(memberId || confirmed?.member ? 'Не удалось подтвердить перенос. Проверьте доступ к счёту.'
            : 'Не удалось вступить. Проверьте приглашение для этого посещения заново.')
        }
        if (root.hidden) return notify(invalidCode)
        visit = scope
        render(invalidCode)
        show()
        return
      }
      // Never replay a write. Check membership and the actor's own request list.
      if (confirmed && (!status || status >= 500 || status === 408)) {
        await reconcile(confirmed.tabId)
        if (merge) notify('Ответ не получен. Проверьте состояние запроса в текущем заказе.')
        return
      }
      if (memberId || confirmed?.member) {
        reset()
        return notify('Не удалось проверить перенос. Обновите счёт и попробуйте снова.')
      }
      if (!confirmed && (!status || status >= 500 || status === 408)) {
        return render('Не удалось проверить код. Попробуйте ещё раз.')
      }
      target = null
      input.value = ''
      render([400, 410].includes(status) ? invalidCode
        : 'Не удалось проверить приглашение. Обновите счета и попробуйте снова.')
      input.focus()
    }

    async function preview(context: TransferContext, message = '') {
      const result = await guestTransferPreview(backendUrl, context, deps, controller.signal)
      if (!current()) return
      if (!result.ok) return failed(result.error.status)
      const data = result.data
      // Kotlin omits the default totalMinor (0). Only unambiguously free lines justify restoring it.
      const offer = data?.status === 'AVAILABLE' && data.totalMinor === undefined &&
        Array.isArray(data.items) && data.items.every(item => item?.payableMinor === 0)
        ? { ...data, totalMinor: 0 } : data
      if (offer?.sharedTabId !== context.sharedTabId || typeof offer.canJoin !== 'boolean' ||
          !['EMPTY', 'AVAILABLE', 'BLOCKED'].includes(offer.status) ||
          (offer.status === 'AVAILABLE' && (!validPositions(offer.items, offer.totalMinor) ||
            !Number.isSafeInteger(offer.personalTabId) || offer.personalTabId <= 0 ||
            !Number.isSafeInteger(offer.orderId) || offer.orderId <= 0 || !offer.sourceVersion))) return failed(422)
      request = null
      checking = ''
      input.value = ''
      target = { tabId: context.sharedTabId, context, offer, member: !context.inviteId,
        plan: checkoutAfterJoin(tabs(), context.tableSessionId, context.sharedTabId) }
      if (!checkAccess()) return
      render(message)
      title.tabIndex = -1
      title.focus()
    }
    if (!confirmed) {
      if (memberId) return preview({ ...payload, sharedTabId: memberId })
      const resolved = await guestInspectTabInvite(backendUrl, { ...payload, token }, deps, controller.signal)
      if (!current()) return
      if (!resolved.ok) return failed(resolved.error.status)
      const { inviteId, tabId } = resolved.data
      if (!/^[1-9]\d*$/.test(inviteId) || !Number.isSafeInteger(tabId) || tabId <= 0) return failed(422)
      return preview({ ...payload, sharedTabId: tabId, inviteId, token })
    }

    const { context, offer, tabId } = confirmed
    if (merge && offer.status === 'AVAILABLE') {
      const result = await guestJoinTransfer(backendUrl, {
        context, orderId: offer.orderId, personalTabId: offer.personalTabId, sourceVersion: offer.sourceVersion,
        requestId: confirmed.requestId!, consent: true
      }, deps, controller.signal)
      if (!current()) return
      if (!result.ok) {
        if (result.error.status === 503) {
          request = null
          return render('Действие не подтверждено. Повторите ту же попытку чуть позже.')
        }
        if (result.error.status !== 409 || result.error.code === 'VISIT_GENERATION_CHANGED') return failed(result.error.status)
        // A conflict might be a previous successful request or a changed personal bill.
        // Re-read before inviting a new decision; never submit the new version here.
        const fresh = await guestGetTabs(backendUrl, context.tableSessionId, deps, controller.signal)
        if (!current()) return
        if (!fresh.ok) return failed(fresh.error.status)
        const member = fresh.data.tabs.some(tab => tab.id === tabId && tab.tableSessionId === context.tableSessionId &&
          tab.type === 'SHARED' && tab.status === 'ACTIVE')
        if (confirmed.member && !member) return failed(403)
        if (member) {
          await reconcile(tabId, false, false)
          notify('Состав изменился или запрос уже отправлен. Проверьте текущий заказ.')
          return
        }
        return preview(context, 'Данные изменились. Проверьте состав и сумму заново.')
      }
      const response = result.data
      if (response?.joined !== true || response.sharedTabId !== tabId ||
          response.transfer?.sharedTabId !== tabId || response.transfer.role !== 'REQUESTER') return failed(409)
      return reconcile(tabId)
    }
    if (!context.inviteId || !context.token || confirmed.member) return failed(422)
    const result = await guestJoinTab(backendUrl, { ...payload, token: context.token,
      consent: true, inviteId: context.inviteId, expectedTabId: tabId }, deps, controller.signal)
    if (!current()) return
    if (!result.ok) return failed(result.error.status)
    const tab = result.data.tab
    if (!tab || tab.id !== tabId || tab.type !== 'SHARED' || tab.status !== 'ACTIVE' ||
        tab.tableSessionId !== payload.tableSessionId) return failed(409)
    await reconcile(tab.id, tab.canAddItems !== false)
  }
  function start(token = '', memberId?: number) {
    if (root.hidden || open.disabled || dialog.open || !valid()) return
    notice.hidden = true
    visit = getTableContext()
    input.value = token
    render()
    show()
    if (memberId) void check(false, memberId)
    else if (token) void check()
  }
  open.onclick = () => start()
  input.oninput = editCode
  inspect.onclick = () => { if (!target) void check() }
  input.onkeydown = event => {
    if (event.key === 'Enter' && !target) {
      event.preventDefault()
      void check()
    }
  }
  submit.onclick = event => {
    // A double tap on the preview must not also confirm a fast response.
    if (target && !submit.disabled && event.detail <= 1) void check()
  }
  cancel.onclick = reset
  dialog.oncancel = event => {
    event.preventDefault()
    if (!cancel.disabled) reset()
  }
  return { root, start, reset, checkAccess, member: (id: number) => start('', id), update(allowed: boolean, busy: boolean) {
    root.hidden = !allowed || !valid()
    if (root.hidden) reset()
    else if (dialog.open) checkAccess()
    open.disabled = busy
  } }
}
