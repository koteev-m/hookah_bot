import { scopedApiDeps } from '../shared/api/auth'
import { guestInspectTabInvite, guestJoinTab } from '../shared/api/guestApi'
import type { GuestTabDto, GuestTabInviteTarget } from '../shared/api/guestDtos'
import { chooseGuestTab } from '../shared/state/guestTabSelection'
import { getTableContext, verifyRejectedBillVisit } from '../shared/state/tableContext'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'
import { formatGuestTabLabel } from '../shared/utils/guestTabLabels'

export function joinedTabMessage(tab: GuestTabDto, readable: GuestTabDto[]) {
  const selected = chooseGuestTab(readable, tab.tableSessionId, 'checkout')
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

export function createTabJoin(backendUrl: string, isDebug: boolean, readMembership: (id: number) => Promise<boolean>) {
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
  const title = el('h3')
  title.id = 'guest-join-title'
  const hint = el('p')
  const input = document.createElement('input')
  input.placeholder = 'Код приглашения'
  input.setAttribute('aria-label', input.placeholder)
  input.autocomplete = 'off'
  input.inputMode = 'numeric'
  input.enterKeyHint = 'done'
  const error = el('p')
  error.setAttribute('role', 'alert')
  const submit = button('Проверить код', 'button-primary')
  const cancel = button('Отмена')
  append(dialog, title, hint, input, error, submit, cancel)
  append(root, open, el('span', { className: 'guest-bill-caption', text: 'Если вам уже дали код' }), notice, dialog)

  const actor = getTelegramContext().telegramUserId
  let visit: ReturnType<typeof getTableContext> | null = null
  let target: (GuestTabInviteTarget & { token: string }) | null = null
  let request: AbortController | null = null
  function valid(scope = visit) {
    const now = getTableContext()
    return !!actor && actor === getTelegramContext().telegramUserId && now.status === 'resolved' &&
      now.orderAllowed && !now.billVerificationPending && !!now.tableToken && !!now.tableSessionId &&
      now.visitGeneration !== undefined && (!scope || (scope.tableSessionId === now.tableSessionId &&
        scope.tableToken === now.tableToken && scope.visitGeneration === now.visitGeneration &&
        scope.tableId === now.tableId && scope.venueId === now.venueId))
  }
  function reset() {
    request?.abort()
    request = null
    visit = null
    target = null
    input.value = ''
    notice.hidden = true
    if (dialog.open) dialog.close()
  }
  function render(message = '') {
    title.textContent = target ? 'Вступить в общий счёт №' + target.tabId + '?' : 'Присоединиться по коду'
    hint.textContent = target
      ? 'Вы увидите позиции этого счёта. Прежние заказы и выбор счёта в корзине сохранятся.'
      : 'Введите четыре цифры от друга за вашим столом.'
    input.hidden = !!target
    input.readOnly = !!request
    error.textContent = message
    error.hidden = !message
    submit.disabled = !!request || (!target && !input.value.trim())
    cancel.disabled = !!request && !!target
    submit.textContent = target ? (request ? 'Вступаем…' : 'Вступить') : (request ? 'Проверяем…' : 'Проверить код')
  }
  async function check() {
    if (request || !dialog.open) return
    if (!valid() || !visit?.tableSessionId || visit.visitGeneration === undefined) return reset()
    const scope = visit
    const token = target?.token ?? invitationFrom(input.value.trim()) ?? input.value.trim()
    if (!token || token.length > 128) return render('Проверьте код приглашения.')
    const payload = { tableSessionId: visit.tableSessionId, expectedVisitGeneration: visit.visitGeneration, token }
    const controller = new AbortController()
    request = controller
    render()
    const current = () => request === controller && dialog.open && valid()
    const deps = scopedApiDeps(isDebug, current)
    const result = target
      ? await guestJoinTab(backendUrl, { ...payload, consent: true, inviteId: target.inviteId,
        expectedTabId: target.tabId }, deps, controller.signal)
      : await guestInspectTabInvite(backendUrl, payload, deps, controller.signal)
    if (request !== controller) return
    if (!current()) return reset()
    request = null
    const confirmed = target
    target = null
    input.value = ''
    const notify = (message: string) => {
      if (!root.isConnected || dialog.open || !valid(scope)) return
      notice.textContent = message
      notice.hidden = false
    }
    const reconcile = async (id: number) => {
      reset()
      if (!await readMembership(id)) notify('Участие не подтверждено. Проверьте доступные счета перед заказом.')
    }
    if (!result.ok) {
      const status = result.error.status
      const invalidCode = 'Код неверен, отозван или истёк. Проверьте его или попросите новый.'
      // Both a missing invitation and a closed session return 404.
      if (status === 404) {
        reset()
        const verified = await verifyRejectedBillVisit('Вступление не подтверждено. Проверяем посещение…')
        if (verified !== getTableContext() || !valid(scope) || !root.isConnected || dialog.open) return
        if (root.hidden) return notify(invalidCode)
        visit = scope
        render(invalidCode)
        dialog.showModal()
        input.focus()
        return
      }
      if ([401, 403, 409, 428].includes(status)) {
        reset()
        await verifyRejectedBillVisit('Вступление не подтверждено. Проверяем посещение…')
        notify('Не удалось вступить. Проверьте приглашение для этого посещения заново.')
        return
      }
      // A lost response does not mean that membership was not committed.
      if (confirmed && (!status || status >= 500 || status === 408)) return reconcile(confirmed.tabId)
      render([400, 410].includes(status) ? invalidCode
        : 'Не удалось проверить приглашение. Обновите счета и попробуйте снова.')
      input.focus()
      return
    }
    if (!confirmed && 'inviteId' in result.data && /^[1-9]\d*$/.test(result.data.inviteId) &&
        Number.isSafeInteger(result.data.tabId) && result.data.tabId > 0) {
      target = { ...result.data, token }
      render()
      title.tabIndex = -1
      title.focus()
      return
    }
    const tab = 'tab' in result.data ? result.data.tab : null
    if (!tab || tab.id !== confirmed?.tabId || tab.type !== 'SHARED' || tab.status !== 'ACTIVE' ||
        tab.tableSessionId !== payload.tableSessionId) return render('Счёт изменился. Проверьте приглашение заново.')
    await reconcile(tab.id)
  }
  function start(token = '') {
    if (root.hidden || open.disabled || dialog.open || !valid()) return
    notice.hidden = true
    visit = getTableContext()
    input.value = token
    render()
    dialog.showModal()
    input.focus()
    if (token) void check()
  }
  open.onclick = () => start()
  input.oninput = () => render()
  input.onkeydown = event => {
    if (event.key === 'Enter' && !target) {
      event.preventDefault()
      void check()
    }
  }
  submit.onclick = event => {
    // A double tap on the preview must not also confirm a fast response.
    if (event.detail <= 1) void check()
  }
  cancel.onclick = reset
  dialog.oncancel = event => {
    event.preventDefault()
    if (!cancel.disabled) reset()
  }
  return { root, start, reset, update(allowed: boolean, busy: boolean) {
    root.hidden = !allowed || !valid()
    if (root.hidden) reset()
    open.disabled = busy
  } }
}
