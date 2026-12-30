import './style.css'
import './theme.css'
import './screens/guestExperience.css'
import './table.css'
import { bindAppTheme } from './shared/ui/appTheme'
import { append, el } from './shared/ui/dom'
import { normalizeBotUsername } from './shared/validation/tableToken'
import { addLinesToCart, bindBrowserCart, clearCart, finishCheckout, getCartSnapshot, resolveCartConflict,
  retireBrowserCart, retryCartStorage, setCartTableToken, subscribeCart } from './shared/state/cartStore'
import type { MenuResponse } from './shared/api/guestDtos'
import { bindBrowserAccess, type VisitAccess } from './shared/api/guestAccess'
import { bindBrowserTable } from './shared/state/tableContext'
import { renderCartScreen } from './screens/cart'
import { renderOrderScreen } from './screens/order'
import { confirmation, visitRequest, visitService, type Ticket } from './screens/tableVisit'
import { cacheMenu, renderTableMenu } from './screens/tableMenu'

type TableLabel = { venueName: string; tableNumber: number; botUsername?: string | null; direct: boolean }
type View = 'choice' | 'menu' | 'cart' | 'order' | 'service'

bindAppTheme(document.documentElement, null)
const root = document.querySelector<HTMLElement>('#app')!
let pointer = ''
let triedTelegram = false
let pending: AbortController | undefined
let menu: MenuResponse | undefined
let label: TableLabel | undefined
let category = 0
let menuScroll = 0

function button(text: string, action: () => void, className = '') {
  const node = el('button', { text, className })
  node.type = 'button'
  node.onclick = action
  return node
}

function currentView(): View {
  const view = history.state?.tableView
  return view === 'menu' || view === 'cart' || view === 'order' || view === 'service' ? view : 'choice'
}

function navigate(view: View) {
  if (pending) return
  if (view === currentView()) {
    if (view === 'order') void refresh()
    return
  }
  if (currentView() === 'menu') menuScroll = window.scrollY
  clearEndReceipt()
  history.pushState({ tableView: view, tableVisit: ticket?.tag ?? history.state?.tableVisit }, '')
  void refresh()
}

function telegramLink(table: TableLabel, bot = false) {
  const name = normalizeBotUsername(table.botUsername)
  if (!name) return null
  const direct = !bot && table.direct === true
  const a = el('a', { text: bot ? 'Открыть бота' : 'В Telegram', className: bot ? 'table-fallback' : 'table-telegram' })
  a.href = 'https://t.me/' + name + (direct ? '?startapp=' : '?start=') + pointer
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  return a
}

function context(table: TableLabel) {
  const heading = el('div', { className: 'table-heading' })
  append(heading, el('strong', { text: table.venueName }), el('span', { text: 'Стол №' + table.tableNumber }))
  return heading
}

function telegramActions(table: TableLabel, cart = false) {
  const telegram = telegramLink(table)
  if (!telegram) return null
  const actions = el('div', { className: 'table-telegram-actions' })
  const help = el('div', { className: 'table-telegram-help' })
  help.setAttribute('role', 'status')
  const showHelp = () => {
    triedTelegram = true
    help.replaceChildren(el('p', { text: cart
      ? 'Если Telegram не открылся, корзина осталась здесь.'
      : 'Если Telegram не открылся, выберите «В браузере».' }))
    if (table.direct) append(help, telegramLink(table, true))
  }
  telegram.onclick = showHelp
  if (triedTelegram) showHelp()
  append(actions, telegram, help)
  return actions
}

function choice(table: TableLabel) {
  const panel = el('section', { className: 'table-panel card' })
  append(panel, context(table), el('h1', { text: 'Где открыть меню?' }),
    button('В браузере', () => navigate('menu')),
    telegramActions(table) ?? el('p', { text: 'Вход через Telegram временно недоступен.' }))
  root.replaceChildren(panel)
}

function state(message: string, retry = false) {
  const panel = el('section', { className: 'table-panel card' })
  panel.setAttribute('role', 'status')
  append(panel, el('p', { text: message }), retry ? button('Повторить', () => void refresh()) : null)
  root.replaceChildren(panel)
}

const storage = 'hookah.table.browser.v1'
let ticket: Ticket | undefined
let codeRetryAt = 0
let notice = ''
let activeScreen: AbortController | undefined
let restored = false
let bound = false
let replacement: string | undefined
bindBrowserAccess(null)

function clearEndReceipt() {
  if (history.state?.visitEnded) history.replaceState({ tableView: currentView(), tableVisit: history.state.tableVisit }, '')
}

function save() {
  if (!pointer || !restored) return
  try {
    if (ticket || codeRetryAt) clearEndReceipt()
    // History entries share only a local navigation tag, never the capability.
    if (ticket?.tag && history.state?.tableVisit !== ticket.tag) {
      history.replaceState({ ...history.state, tableVisit: ticket.tag }, '')
    }
    const lines = bound ? [] : [...getCartSnapshot().items.values()]
    const retryAt = !ticket && codeRetryAt > Date.now() ? codeRetryAt : undefined
    if (!ticket && !lines.length && !retryAt) sessionStorage.removeItem(storage)
    else sessionStorage.setItem(storage, JSON.stringify({ pointer, lines, ticket, retryAt }))
  } catch {
    notice = 'Браузер не разрешил сохранение. Не закрывайте вкладку до завершения визита.'
  }
}

function restore(token: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? 'null')
    if (saved?.pointer === token) {
      if (Array.isArray(saved.lines) && saved.lines.length) addLinesToCart(saved.lines)
      if (typeof saved.ticket?.key === 'string') ticket = saved.ticket
      else if (Number.isSafeInteger(saved.retryAt) && saved.retryAt > Date.now()) codeRetryAt = saved.retryAt
    } else sessionStorage.removeItem(storage)
  } catch { /* Browsing still works without storage. */ }
  restored = true
}
subscribeCart(() => { if (!bound) save() })

function discard(ended = false) {
  replacement = undefined
  codeRetryAt = 0
  restored = false
  ticket = undefined
  notice = ''
  if (bound) {
    if (ended) retireBrowserCart()
    else setCartTableToken(null, null)
  }
  bound = false
  clearCart()
  bindBrowserAccess(null)
  bindBrowserTable(null, '')
  try { sessionStorage.removeItem(storage) } catch { /* Memory-only visit. */ }
  triedTelegram = false
  menu = label = undefined
  category = menuScroll = 0
}

function endVisit() {
  activeScreen?.abort()
  discard(true)
  restored = true
  // Reconciliation can retire the visit before a reload after a lost response.
  // Keep only a receipt on this history entry, never the ticket or the old cart.
  history.replaceState({ tableView: 'menu', visitEnded: true }, '')
  void refresh()
}

const confirmationDelay = 5000

function watch(token: string, signal: AbortSignal, active?: VisitAccess) {
  const key = ticket?.key
  if (!key) return
  let timer: number
  const next = () => { timer = window.setTimeout(check, active ? 30000 : confirmationDelay) }
  async function check() {
    try {
      const result = await visitRequest<VisitAccess | { pending: true }>(token, signal, key)
      if (signal.aborted || key !== ticket?.key) return
      if (!active) {
        if ('actor' in result) return void refresh()
      } else {
        if (!('actor' in result) || result.actor !== active.actor ||
            result.table.tableSessionId !== active.table.tableSessionId || result.table.tableId !== active.table.tableId ||
            result.table.venueId !== active.table.venueId || result.table.visitGeneration !== active.table.visitGeneration) return void refresh()
        active.token = result.token
      }
    } catch (error) {
      if (signal.aborted) return
      if ([401, 403, 404, 409, 410].includes(Number(error))) return void refresh()
    }
    next()
  }
  next()
  signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
}

function expireCode() {
  ticket = undefined
  notice = 'Код истёк или посадка изменилась. Получите новый код за своим столом.'
  save()
}

async function recoverSeat(signal: AbortSignal, oldPointer: string, key: string) {
  // An old link alone cannot discover a replacement. Only a still-active participant can ask.
  const live = () => !signal.aborted && ticket?.key === key && location.hash === '#' + oldPointer
  let panelShown = false
  let timer: number | undefined
  let checking = false
  signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
  const run = async (issue = false) => {
    if (!live() || checking) return
    checking = true
    window.clearTimeout(timer)
    try {
      const row = await visitRequest<{ pointer?: string; code?: string }>(oldPointer, signal, key, issue ? 'reconnect' : 'locate')
      if (!live()) return
      if (row.pointer) {
        if ((row.pointer === oldPointer && !issue && !panelShown) || !/^[A-Za-z0-9_-]{1,128}$/.test(row.pointer)) {
          state('Не удалось перепроверить визит. Обратитесь к сотруднику.', true)
          return
        }
        pointer = row.pointer
        menu = label = undefined
        history.replaceState({ tableView: 'menu', tableVisit: ticket?.tag ?? history.state?.tableVisit }, '', '#' + pointer)
        ticket = { key, confirmed: true, tag: ticket?.tag }
        save()
        void refresh()
        return
      }
      // Only an explicit tap issues a code. Polling must never replace a code shown to staff.
      if (row.code && ticket) {
        ticket.reconnect = { code: row.code, until: Date.now() + 300000 }
        save()
      }
      const waiting = ticket?.reconnect
      const code = waiting && waiting.until > Date.now() ? waiting.code : undefined
      if (code) {
        timer = window.setTimeout(() => void run(), confirmationDelay)
        if (panelShown && !issue) return
      }
      panelShown = true
      const panel = el('section', { className: 'card table-panel' })
      append(panel, el('h1', { text: 'Изменился стол или QR' }),
        el('p', { text: 'Для доступа к своему счёту подтвердите прежний визит у сотрудника за текущим столом.' }))
      const proceed = button(code ? 'Проверить подтверждение' : 'Получить код для сотрудника', () => {
        if (!checking) void run(!code)
      })
      if (code) append(panel, el('output', { className: 'table-code', text: code }),
        el('p', { text: 'Покажите код сотруднику в течение 5 минут. Экран обновится автоматически.' }))
      append(panel, proceed)
      root.replaceChildren(panel)
    } catch (error) {
      if (!live()) return
      if (error === 409 && !panelShown && !ticket?.confirmed && !bound) {
        // There was no active participant to recover. Keep only the unsubmitted menu draft.
        expireCode()
        return void refresh()
      }
      if ([401, 409, 410].includes(Number(error))) return endVisit()
      state('Не удалось проверить визит. Проверьте связь и повторите попытку.', true)
    } finally { checking = false }
  }
  await run()
}

function storageActions(signal: AbortSignal) {
  const box = el('div', { className: 'card table-note' })
  box.setAttribute('role', 'status')
  root.append(box)
  const off = subscribeCart(({ draftStorage: status }) => {
    box.replaceChildren()
    box.hidden = status === 'ready' || status === 'saving'
    if (box.hidden) return
    if (status === 'conflict' || status === 'capacity') {
      box.append(el('p', { text: status === 'conflict'
        ? 'Корзину изменили в другом окне. Какие правки сохранить?'
        : 'Правки не помещаются в одну корзину. Загрузите сохранённый вариант и проверьте позиции.' }),
        button('Загрузить сохранённую корзину', () => resolveCartConflict(false)))
      if (status === 'conflict') box.append(button('Сохранить мои правки', () => resolveCartConflict(true)))
    } else {
      const write = status === 'unsaved'
      box.append(el('p', { text: write ? 'Правки не сохранены. Оставьте вкладку открытой.' : 'Не удалось прочитать корзину.' }),
        button(write ? 'Повторить сохранение' : 'Повторить загрузку корзины', retryCartStorage))
    }
  })
  signal.addEventListener('abort', off, { once: true })
}

function restoreHistoryPointer() {
  const tag = history.state?.tableVisit
  if (!tag || location.search) return
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? 'null')
    if (saved?.ticket?.tag === tag && saved.pointer !== location.hash.slice(1)) {
      history.replaceState(history.state, '', '#' + saved.pointer)
    }
  } catch { /* A URL alone cannot recover a participant. */ }
}

async function refresh() {
  restoreHistoryPointer()
  activeScreen?.abort()
  bindBrowserAccess(null)
  const controller = new AbortController()
  const { signal } = controller
  activeScreen = pending = controller
  const hash = location.hash
  const token = hash.slice(1)
  const stale = () => signal.aborted || location.hash !== hash
  if (pointer !== token) {
    if (pointer) {
      discard()
      history.replaceState({ tableView: 'choice' }, '')
    }
    pointer = token
  }
  // Include the chooser and menu visited before a code was requested from the basket.
  if (!history.state?.tableVisit) history.replaceState({ ...history.state, tableVisit: crypto.randomUUID() }, '')
  let view = currentView()
  const unavailable = () => {
    discard()
    pending = undefined
    root.removeAttribute('aria-busy')
    state('QR-код недоступен. Отсканируйте актуальный код на столе или обратитесь к сотруднику.')
  }
  if (location.search || !/^[A-Za-z0-9_-]{1,128}$/.test(token) || (token.startsWith('venue_') && token.length <= 19)) {
    unavailable()
    return
  }
  const read = async <T>(suffix: string): Promise<T> => {
    const response = await fetch('/api/public/table' + suffix, {
      headers: { 'X-Table-Token': token }, credentials: 'omit', mode: 'same-origin',
      cache: 'no-store', redirect: 'error', signal
    })
    if (!response.ok) throw response.status
    return response.json()
  }
  const timeout = window.setTimeout(() => {
    if (!stale()) state('Не удалось загрузить меню. Проверьте подключение.', true)
    controller.abort()
  }, 12000)
  root.setAttribute('aria-busy', 'true')
  root.replaceChildren()
  const loader = window.setTimeout(() => { if (!stale()) state('Загружаем меню…') }, 220)
  try {
    if (view === 'choice') {
      const table = await read<TableLabel>('')
      if (stale()) return
      if (label && label.tableNumber !== table.tableNumber) discard()
      label = table
      choice(table)
      return
    }
    if (!restored) restore(token)
    const { table, menu: fresh } = await read<{ table: TableLabel; menu: MenuResponse }>('/menu')
    if (stale()) return
    if ((label && label.tableNumber !== table.tableNumber) || (menu && menu.venueId !== fresh.venueId)) return unavailable()
    label = table
    menu = fresh
    cacheMenu(fresh)
    let access: VisitAccess | undefined
    if (ticket) {
      try {
        const result = await visitRequest<VisitAccess | { pending: true }>(token, signal, ticket.key)
        if (stale()) return
        if ('actor' in result) {
          if (result.table.venueId !== fresh.venueId || Number(result.table.tableNumber) !== table.tableNumber ||
              !result.table.tableSessionActive || !result.table.available || result.table.visitGeneration == null) return unavailable()
          access = result
          bindBrowserAccess(result, () => { if (!stale()) void refresh() })
          bindBrowserTable(result.table, token)
          bound = true
          await bindBrowserCart(token, result.table.tableSessionId, result.table.visitGeneration, () => !stale())
          if (stale()) return
          ticket = { key: ticket.key, confirmed: true, tag: ticket.tag }
          const checkout = getCartSnapshot().checkout
          if (checkout && (checkout.payload.tableToken !== token || checkout.tableId !== result.table.tableId)) {
            // The old destination can no longer accept this command. Read the committed outcome,
            // never resubmit or silently change the payload when the employee moves a seating.
            const settled = await visitRequest<VisitAccess & { submitted: boolean }>(
              token, signal, ticket.key, undefined, checkout.payload.idempotencyKey
            )
            if (stale()) return
            if (checkout.userId !== settled.actor || checkout.venueId !== settled.table.venueId ||
                checkout.payload.tableSessionId !== settled.table.tableSessionId ||
                checkout.payload.expectedVisitGeneration !== settled.table.visitGeneration ||
                typeof settled.submitted !== 'boolean') throw new Error()
            await finishCheckout(checkout, settled.submitted)
            if (stale()) return
            notice = settled.submitted ? 'Заведение получило заказ до смены стола или QR.'
              : 'Прежний заказ не поступил. Проверьте корзину перед отправкой.'
          }

          save()
        } else if (ticket.confirmed) return endVisit()
      } catch (error) {
        if (stale()) return
        if (![401, 403, 404, 409, 410].includes(Number(error))) throw error
        // Staff may already have approved and moved the party before our first successful check.
        if (ticket && [403, 404, 409].includes(Number(error))) return await recoverSeat(signal, token, ticket.key)
        if (ticket?.confirmed || bound) return endVisit()
        expireCode()
      }
    }
    if (!access && (view === 'order' || view === 'service')) view = 'menu'
    const back = button(view === 'menu' ? 'К выбору' : 'К меню', () => {
      if (view === 'menu') navigate('choice')
      else navigate('menu')
    }, 'button-secondary')
    const bar = el('header', { className: 'table-bar' })
    append(bar, context(table), back)
    root.replaceChildren(bar)
    if (access) {
      if (notice) {
        const result = el('p', { className: 'table-success', text: notice })
        result.setAttribute('role', 'status')
        root.append(result)
        notice = ''
      }
      const nav = el('nav', { className: 'table-tools' })
      nav.setAttribute('aria-label', 'Обслуживание за столом')
      for (const [name, target] of [['Текущий заказ', 'order'], ['Корзина', 'cart'], ['Сервис', 'service']] as const) {
        const tab = button(name, () => navigate(target), 'button-secondary')
        if (view === target) tab.setAttribute('aria-current', 'page')
        nav.append(tab)
      }
      append(root, nav)
      storageActions(signal)
    }
    if (access && view !== 'menu') {
      const content = el('div', { className: 'guest-content table-checkout' })
      root.append(content)
      const common = { root: content, backendUrl: location.origin, isDebug: false, onNavigateMenu: () => navigate('menu') }
      if (view === 'service') visitService(content, token, ticket!.key, access, signal, endVisit)
      else {
        const dispose = view === 'order' ? renderOrderScreen(common) : renderCartScreen({
          ...common, onNavigateOrder: (message?: string) => { notice = message ?? ''; navigate('order') }, onNavigateOptionReplacement: key => { replacement = key; navigate('menu') }
        })
        signal.addEventListener('abort', dispose, { once: true })
      }
    } else {
      const feedback = !ticket && history.state?.visitEnded
        ? 'Визит завершён. Для нового заказа подтвердите новую посадку.' : notice
      const confirm = access ? undefined : confirmation(token, signal, ticket, value => {
        codeRetryAt = 0
        ticket = { ...value, tag: history.state.tableVisit }
        notice = ''
        save()
        void refresh()
      }, () => void refresh(), feedback, codeRetryAt, until => { codeRetryAt = until; save() })
      if (view === 'menu' && confirm) {
        const panel = el('details', { className: 'table-join' })
        panel.open = !!ticket || !!feedback || codeRetryAt > Date.now()
        append(panel, el('summary', { text: 'Подтвердить визит' }), confirm)
        root.append(panel)
      }
      renderTableMenu({
        root, menu, replacement, view: view === 'cart' ? 'cart' : 'menu', category, token, signal, confirmation: confirm,
        select: id => { category = id }, openCart: () => navigate('cart'), telegram: telegramActions(table, true)
      })
    }
    replacement = undefined
    watch(token, signal, access)
    window.scrollTo(0, view === 'menu' ? menuScroll : 0)
  } catch (error) {
    if (stale()) return
    if (ticket && [401, 403, 404, 409].includes(Number(error))) return await recoverSeat(signal, token, ticket.key)
    if ([400, 401, 403, 404, 410].includes(Number(error))) unavailable()
    else if (error === 423) state('Обслуживание сейчас недоступно. Уточните у сотрудника, когда можно продолжить, и повторите проверку.', true)
    else state('Не удалось загрузить меню. Проверьте подключение.', true)
  } finally {
    window.clearTimeout(timeout)
    window.clearTimeout(loader)
    if (pending === controller) {
      pending = undefined
      root.removeAttribute('aria-busy')
    }
  }
}

history.scrollRestoration = 'manual'
window.addEventListener('popstate', () => void refresh())
window.addEventListener('hashchange', () => { if (pointer !== location.hash.slice(1)) void refresh() })
function suspend() {
  activeScreen?.abort()
  bindBrowserAccess(null)
  if (currentView() === 'menu') menuScroll = window.scrollY
  root.replaceChildren()
}
window.addEventListener('pagehide', suspend)
window.addEventListener('focus', () => {
  if (!pending && !document.hidden && ticket?.confirmed && (currentView() === 'cart' || currentView() === 'order')) void refresh()
})
window.addEventListener('online', () => { if (ticket && !document.hidden) void refresh() })
window.addEventListener('pageshow', event => { if (event.persisted) void refresh() })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspend()
  else void refresh()
})
void refresh()
