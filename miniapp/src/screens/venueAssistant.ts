import './venueAssistant.css'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { requestApi } from '../shared/api/request'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'

type Options = {
  root: HTMLDivElement
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  userId: number | null
  onAccessLost: (reason: 'denied' | 'changed') => void
}
type Action = 'CHECK' | 'SHIFT'
type Result = { venueId: number; action: Action; status: 'OK' | 'DISABLED' | 'ERROR'; text: string }
type Destination = [string, string]
const shiftLinks: Destination[] = [['accounting', 'Учёт смены'], ['stats', 'Статистика']]

function links(items: Destination[]) {
  const row = el('div', { className: 'assistant-links' })
  for (const [route, label] of items) {
    const link = el('a', { text: label })
    link.href = `#/${route}`
    row.append(link)
  }
  return row
}

function button(label: string, run: () => void) {
  const node = el('button', { className: 'button-secondary', text: label })
  node.type = 'button'
  node.onclick = run
  return node
}

// Format only fixed headings. No markup, URLs or actions from answer text.
function report(text: string) {
  const card = el('section', { className: 'card assistant-report' })
  const [title, ...sections] = text.split('\n\n')
  card.append(el('h3', { text: title }))
  for (const section of sections) {
    const [heading, ...lines] = section.split('\n')
    const source = heading === 'Как посчитано:'
    const block = source ? el('details') : el('div')
    block.append(el(source ? 'summary' : 'strong', { text: heading.replace(/:$/, '') }))
    for (const line of lines) block.append(el('p', { text: line.replace(/^• /, '') }))
    card.append(block)
  }
  return card
}

export function renderVenueAssistant(options: Options) {
  const { root, access, venueId, userId, backendUrl, isDebug, onAccessLost } = options
  const { telegramUserId: actor, webApp } = getTelegramContext()
  if (!userId || access.venueId !== venueId || !['OWNER', 'MANAGER'].includes(access.role)) {
    root.replaceChildren(el('p', { text: 'Помощник доступен владельцу и менеджеру заведения.' }))
    return () => root.replaceChildren()
  }
  const panel = el('div', { className: 'venue-assistant' })
  const controls = el('div', { className: 'assistant-controls' })
  const output = el('div', { className: 'assistant-output' })
  output.setAttribute('aria-live', 'polite')
  const title = append(el('header'), el('h2', { text: 'Помощник' }),
    el('p', { text: access.venueName?.trim() || 'Текущее заведение' }))
  append(panel, title, controls, output)
  root.replaceChildren(panel)
  let disposed = false
  let suspended = false
  let request: AbortController | undefined
  const current = () => getTelegramContext().telegramUserId === actor && (actor == null || actor === userId)
  function cancel() {
    request?.abort()
    request = undefined
  }
  function loseAccess(reason: 'denied' | 'changed') {
    if (disposed) return
    dispose()
    onAccessLost(reason)
  }
  function fail(message: string, retry: () => void) {
    output.replaceChildren(el('p', { text: message }), button('Попробовать снова', retry))
  }

  function questions() {
    controls.replaceChildren(button('Как идёт смена?', () => void ask('SHIFT')))
    output.replaceChildren(el('p', { text: 'Сверьте заказы за сегодня и итоги смен в учёте заведения.' }))
  }

  async function ask(action: Action) {
    if (disposed || suspended) return
    if (!current()) { loseAccess('changed'); return }
    cancel()
    const task = new AbortController()
    request = task
    output.replaceChildren(el('p', { text: action === 'CHECK' ? 'Проверяю доступ…' : 'Собираю сводку…' }))
    controls.querySelectorAll('button').forEach(item => { item.disabled = true })
    const retry = () => void ask(action)
    const timer = window.setTimeout(() => {
      if (request !== task) return
      cancel()
      controls.querySelectorAll('button').forEach(item => { item.disabled = false })
      fail('Ответ задерживается. Проверьте соединение.', retry)
    }, 15000)
    try {
      const result = await requestApi<Result>(backendUrl, `/api/venue/${venueId}/assistant`, {
        method: 'POST', signal: task.signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expectedUserId: userId, expectedRole: access.role })
      }, { isDebug, getAccessToken, clearSession }, 32768)
      if (disposed || suspended || request !== task) return
      if (!current()) { loseAccess('changed'); return }
      if (!result.ok) {
        if ([401, 403].includes(result.error.status)) { loseAccess('denied'); return }
        fail('Не удалось получить ответ. Проверьте соединение.', retry)
        return
      }
      const data = result.data
      if (data?.venueId !== venueId || data.action !== action || typeof data.text !== 'string') {
        fail('Не удалось проверить источник ответа.', retry)
      } else if (data.status === 'DISABLED') {
        controls.replaceChildren()
        output.replaceChildren(el('p', { text: 'Помощник отключён. Откройте данные напрямую.' }), links(shiftLinks))
      } else if (data.status !== 'OK' || (action !== 'CHECK' && !data.text.trim())) {
        fail(data.status === 'ERROR' && data.text ? data.text : 'Данные недоступны.', retry)
      } else if (action === 'CHECK') {
        questions()
      } else {
        output.replaceChildren(report(data.text), links(shiftLinks))
      }
    } finally {
      window.clearTimeout(timer)
      if (request === task) {
        request = undefined
        controls.querySelectorAll('button').forEach(item => { item.disabled = false })
      }
    }
  }

  function pause() {
    suspended = true
    cancel()
    controls.replaceChildren()
    output.replaceChildren()
  }
  function resume() {
    if (!current()) { loseAccess('changed'); return }
    if (!suspended || document.hidden) return
    suspended = false
    void ask('CHECK')
  }
  const visibility = () => document.hidden ? pause() : resume()
  const watch = window.setInterval(() => { if (!current()) loseAccess('changed') }, 1000)
  document.addEventListener('visibilitychange', visibility)
  webApp?.onEvent?.('activated', resume)
  webApp?.onEvent?.('deactivated', pause)
  function dispose() {
    disposed = true
    cancel()
    window.clearInterval(watch)
    document.removeEventListener('visibilitychange', visibility)
    webApp?.offEvent?.('activated', resume)
    webApp?.offEvent?.('deactivated', pause)
    panel.remove()
  }
  if (document.hidden) pause()
  else void ask('CHECK')
  return dispose
}
