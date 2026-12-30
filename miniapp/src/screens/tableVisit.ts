import { watchOrderChanges } from '../shared/api/orderChanges'
import { guestEndTableSession, guestGetStaffCallStatus, guestStaffCall } from '../shared/api/guestApi'
import { scopedApiDeps, type VisitAccess } from '../shared/api/guestAccess'
import { append, el } from '../shared/ui/dom'
import { accountLabel } from './workAccess'

export type Ticket = { key: string; tag?: string; code?: string; confirmed?: boolean; reconnect?: { code: string; until: number } }
export type Challenge = Ticket & { seconds: number; code: string }

export async function visitRequest<T>(token: string, signal: AbortSignal, key?: string, step?: 'reconnect' | 'locate', checkout?: string): Promise<T> {
  const headers = new Headers({ 'X-Table-Token': token })
  if (checkout) headers.set('X-Visit-Checkout', checkout)
  if (key) headers.set('X-Visit-Key', key)
  const response = await fetch('/api/public/table/visit' + (step ? '/' + step : key ? '/check' : ''), {
    method: 'POST', headers, credentials: 'omit', mode: 'same-origin', cache: 'no-store', redirect: 'error', signal
  })
  if (!response.ok) {
    if (response.status === 423 && !key) {
      const body = await response.json().catch(() => null)
      if ((body?.error?.code ?? body?.code) === 'SERVICE_SUSPENDED') throw 'SERVICE_SUSPENDED'
    }
    throw response.status
  }
  return response.json()
}

export function confirmation(
  token: string, signal: AbortSignal, ticket: Ticket | undefined,
  changed: (value: Ticket) => void, recheck: () => void, notice: string,
  retryAt: number, persistRetry: (until: number) => void
) {
  const box = el('section', { className: 'card table-note' })
  const action = el('button', { text: ticket ? 'Проверить подтверждение' : 'Получить код для сотрудника' })
  const message = el('p', { text: notice })
  message.setAttribute('role', 'status')
  if (ticket) {
    append(box, el('strong', { text: 'Покажите код сотруднику за столом' }),
      el('output', { className: 'table-code', text: ticket.code }),
      el('p', { text: 'Код действует 5 минут. После подтверждения экран обновится автоматически. Заказ отправляете вы.' }))
  } else {
    append(box, el('p', { text: 'Чтобы заказывать без регистрации, один раз подтвердите визит у сотрудника.' }))
  }
  // A new challenge is a write with a server-generated key. If its response is lost,
  // there is no safe probe without that key. Wait out the five-minute challenge.
  const lifetime = 5 * 60_000
  const timeout = 12_000
  const unknown = (until: number) => {
    action.disabled = true
    action.textContent = 'Новый код пока недоступен'
    const time = new Date(until).toLocaleTimeString('ru-RU', { hourCycle: 'h23' })
    message.textContent = `Ответ не получен. Код мог быть выдан. Не закрывайте вкладку с корзиной. После ${time} по времени устройства запросите новый код.`
    const timer = window.setTimeout(() => {
      if (signal.aborted) return
      persistRetry(0)
      message.textContent = 'Можно запросить новый код. Заказ не отправлен.'
      action.disabled = false
      action.textContent = 'Получить код для сотрудника'
    }, Math.max(0, until - Date.now()))
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
  }
  if (!ticket && retryAt > Date.now()) unknown(retryAt)
  action.onclick = async () => {
    if (action.disabled || signal.aborted) return
    if (ticket) return recheck()
    if (!navigator.onLine) {
      message.textContent = 'Нет связи. Проверьте подключение и запросите код ещё раз.'
      return
    }
    action.disabled = true
    message.textContent = 'Запрашиваем код…'
    const request = new AbortController()
    const abort = () => request.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = window.setTimeout(abort, timeout)
    const safeRetryAt = Date.now() + timeout + lifetime
    persistRetry(safeRetryAt)
    try {
      const challenge = await visitRequest<Challenge>(token, request.signal)
      if (signal.aborted) return
      if (typeof challenge?.key !== 'string' || !challenge.key || typeof challenge.code !== 'string' || !/^\d{6}$/.test(challenge.code)) {
        throw new Error('Invalid visit challenge')
      }
      changed({ key: challenge.key, code: challenge.code })
    } catch (error) {
      if (signal.aborted) return
      if (error !== 'SERVICE_SUSPENDED' && ![400, 401, 403, 404, 409, 410, 423, 429].includes(Number(error))) {
        unknown(safeRetryAt)
        return
      }
      persistRetry(0)
      message.textContent = error === 409 ? 'Попросите сотрудника проверить посадку за столом, затем получите код.'
        : error === 'SERVICE_SUSPENDED' ? 'Обслуживание сейчас недоступно. Корзина остаётся здесь. Уточните у сотрудника, когда можно повторить запрос кода.'
          : error === 423 ? 'Не удалось подтвердить доступ к заказам. Оставьте вкладку открытой и повторите запрос кода чуть позже.'
            : error === 429 ? 'Слишком много запросов. Попробуйте чуть позже.'
              : 'Не удалось получить код. Проверьте QR на столе или обратитесь к сотруднику.'
      action.disabled = false
    } finally {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
  append(box, message, action)
  return box
}

export function visitService(
  root: HTMLElement, token: string, key: string, access: VisitAccess, signal: AbortSignal, ended: () => void
) {
  const deps = scopedApiDeps(false, () => !signal.aborted)
  const context = { tableToken: token, tableSessionId: access.table.tableSessionId }
  const command = { ...context, expectedVisitGeneration: access.table.visitGeneration! }
  const panel = el('section', { className: 'card table-note' })
  const reason = el('select', { className: 'staff-select' })
  reason.setAttribute('aria-label', 'Причина вызова')
  reason.append(new Option('Консультация', 'COME'), new Option('Замена углей', 'COALS'), new Option('Другое', 'OTHER'))
  const comment = el('input')
  comment.placeholder = 'Комментарий по желанию'
  comment.setAttribute('aria-label', 'Комментарий к вызову')
  comment.maxLength = 200
  const send = el('button', { text: 'Вызвать сотрудника' })
  const message = el('p')
  message.setAttribute('role', 'status')
  const history = el('div')
  const leave = el('details', { className: 'table-note card' })
  const finish = el('button', { text: 'Завершить мой визит', className: 'button-secondary' })
  const outcome = el('p')
  outcome.setAttribute('role', 'status')
  append(leave, el('summary', { text: 'Завершить визит' }),
    el('p', { text: 'Доступ с этого устройства и черновик корзины будут удалены. Это не закрывает счета других гостей.' }),
    finish, outcome)
  append(panel, el('h2', { text: 'Вызов персонала' }), history, reason, comment, send, message)
  append(root, panel, saveVisit(key, access, signal), leave)
  let stopChanges: (() => void) | undefined
  let latestRead = 0
  let sentCallId: number | undefined
  const fallback = window.setInterval(() => {
    if (!document.hidden && navigator.onLine && !reason.disabled) void status()
  }, 15000)
  signal.addEventListener('abort', () => { window.clearInterval(fallback); stopChanges?.() }, { once: true })
  async function status() {
    if (signal.aborted || reason.disabled) return
    // Keep the last verified state during a passive read. Disabling between
    // pointerdown and pointerup would make the browser discard the click.
    const read = ++latestRead
    let capability: string | undefined
    const result = await guestGetStaffCallStatus(location.origin, context, {
      ...deps, onOrderRevision: value => { capability = value }
    }, signal)
    if (signal.aborted || read !== latestRead || reason.disabled) return
    if (result.ok && capability && !stopChanges) {
      stopChanges = watchOrderChanges({
        backendUrl: location.origin, scope: context, revision: capability,
        deps, current: () => !signal.aborted, reconcile: () => void status()
      })
    }
    if (!result.ok) {
      send.disabled = true
      history.textContent = [400, 403].includes(result.error.status)
        ? 'Не удалось проверить вызовы. Откройте страницу стола заново. Перед повторным вызовом уточните статус у сотрудника.'
        : 'Не удалось проверить вызовы. Вернитесь в меню и откройте раздел снова.'
      return
    }
    if (sentCallId && !result.data.items.some(item => item.staffCallId === sentCallId && item.status === 'NEW')) {
      message.textContent = ''
      sentCallId = undefined
    }
    history.replaceChildren(...result.data.items.slice(0, 3).map(item =>
      el('p', { text: item.reasonLabel + ' · ' + item.statusLabel })))
    send.disabled = result.data.items.some(item => ['NEW', 'ACK'].includes(item.status) && item.reason === reason.value)
  }
  const checkReason = () => {
    send.disabled = true
    void status()
  }
  reason.onchange = checkReason
  checkReason()
  send.onclick = async () => {
    if (signal.aborted || send.disabled) return
    ++latestRead
    send.disabled = reason.disabled = true
    const result = await guestStaffCall(location.origin, { ...command, reason: reason.value, comment: comment.value.trim() || null }, deps, signal)
    if (signal.aborted) return
    reason.disabled = false
    message.textContent = result.ok ? 'Вызов отправлен сотруднику.' : 'Проверьте состояние вызова перед повтором.'
    sentCallId = result.ok ? result.data.staffCallId : undefined
    if (result.ok) comment.value = ''
    void status()
  }
  finish.onclick = async () => {
    finish.disabled = true
    const result = await guestEndTableSession(location.origin, command, deps, signal)
    if (signal.aborted) return
    if (result.ok && result.data.ended) return ended()
    outcome.textContent = (result.ok ? result.data.message : result.error.message) ?? 'Не удалось завершить визит. Проверьте заказ и подключение.'
    finish.disabled = false
  }
}

type Selection = { venueId: number; visitId: number; participantId: number }
type Preview = { selected: Selection; attached: boolean }

// Account access is voluntary and separate from the table capability. Never send the latter to a login URL.
function saveVisit(key: string, access: VisitAccess, signal: AbortSignal) {
  const section = el('details', { className: 'table-note card' })
  const message = el('p', { text: 'Можно сохранить связь своих заказов с аккаунтом. Входить для заказа не нужно.' })
  message.setAttribute('role', 'status')
  const login = el('a', { text: 'Открыть свой аккаунт' })
  login.href = '/miniapp/web.html#/account'
  login.target = '_blank'
  login.rel = 'noopener noreferrer'
  const action = el('button', { text: 'Проверить аккаунт', className: 'button-secondary' })
  let selected: { target: Selection; user: number; deviceId: string } | undefined
  let release: (() => void) | undefined
  append(section, el('summary', { text: 'Сохранить визит в профиле' }), message, login, action)
  action.onclick = async () => {
    if (signal.aborted || action.disabled) return
    action.disabled = true
    const previous = selected
    selected = undefined
    action.textContent = 'Проверить аккаунт'
    try {
      const { resumeDevice, webPost, device, forgetDevice, WebFailure } = await import('../shared/api/webDevice')
      if (signal.aborted) return
      // A table page holds a personal device only for this explicit preview and its confirmation.
      release = forgetDevice
      if (previous) {
        if (device()?.deviceId !== previous.deviceId || device()?.userId !== previous.user) {
          throw new WebFailure(401, 'UNAUTHORIZED')
        }
        const result = await webPost<{ attached: boolean }>('visit/claim', { key, selected: previous.target, confirmed: true }, signal)
        if (!result.attached) throw new Error()
      } else {
        const identity = await resumeDevice()
        if (signal.aborted) return
        const row = await webPost<Preview>('visit/preview', { key }, signal)
        if (row.selected.venueId !== access.table.venueId || row.selected.participantId !== access.actor) throw new Error()
        if (!row.attached) {
          selected = { target: row.selected, user: identity.userId, deviceId: identity.deviceId }
          const name = accountLabel(identity.displayName)
          message.textContent = `Сохранить визит в профиле «${name}»? Проверьте, что это ваш профиль. Изменить привязку нельзя. Счета и оплаты останутся прежними.`
          action.textContent = 'Сохранить мой визит'
          return
        }
      }
      message.textContent = 'Визит связан с вашим профилем.'
      action.hidden = true
    } catch (error) {
      if (signal.aborted) return
      const denied = error && typeof error === 'object' && 'status' in error && error.status === 401
      if (denied) release?.()
      message.textContent = denied
        ? 'Проверьте аккаунт заново. При необходимости войдите в свой профиль в отдельной вкладке.'
        : 'Не удалось подтвердить связь. Проверьте текущий визит и аккаунт перед повтором.'
    } finally { action.disabled = false }
  }
  signal.addEventListener('abort', () => { selected = undefined; release?.() }, { once: true })
  return section
}
