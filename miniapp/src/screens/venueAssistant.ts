import './venueAssistant.css'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { requestApi } from '../shared/api/request'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'
import { exactMoney } from '../shared/ui/venueStatsFormat'

type Options = {
  root: HTMLDivElement
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  userId: number | null
  onAccessLost: (reason: 'denied' | 'changed') => void
}
type Action = 'CHECK' | 'SHIFT' | 'OPERATIONS' | 'CHOICES' | 'PROMOTION' | 'DRAFT'
type Params = { promotionId: number } | { draftType: string; topic: string }
type Offer = { id: number; title: string; status: string }
type Finding = { target: string; explanation: string }
type Totals = { currency: string; accrued: string; paid: string; unpaid: string; sales: string }
type Shift = {
  period: string; opened?: string | null; closedCount: string; open: Totals[]; closed: Totals[]
  activity: string[]; attention: string[]; sources: string[]
}
type Result = {
  shift?: Shift
  venueId: number; action: Action; status: 'OK' | 'DISABLED' | 'ERROR'; text: string
  findings: Finding[]; localDrafts: boolean; choices: Offer[]
}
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

function operations(data: Result, access: VenueAccessDto) {
  const card = el('section', { className: 'card assistant-report' })
  card.append(el('h3', { text: 'Что проверить' }))
  const routes = new Map<string, Destination>([
    ['HOME', ['dashboard', 'Обзор заведения']], ['SHIFT', ['accounting', 'Учёт смены']]
  ])
  const can = (permission: string) => access.permissions.includes(permission)
  if (can('BOOKING_VIEW')) routes.set('BOOKINGS', ['bookings?queue=requests', 'Брони'])
  if (can('TABLE_VIEW')) routes.set('TABLES', ['tables', 'Столы и QR'])
  if (can('MENU_VIEW')) routes.set('MENU', ['menu', 'Стоп-лист и меню'])
  if (can('STAFF_CHAT_LINK')) routes.set('CHAT', ['chat', 'Чат персонала'])
  if (access.role === 'OWNER' && can('VENUE_SETTINGS')) {
    routes.set('NOTIFICATIONS', ['settings/notifications', 'Уведомления'])
  }
  if (!Array.isArray(data.findings) || !data.findings.every(item =>
    item && routes.has(item.target) && typeof item.explanation === 'string' && item.explanation.trim())) return null
  for (const item of data.findings) {
    const [route, label] = routes.get(item.target)!
    const link = el('a', { text: label + ' →' })
    link.href = '#/' + route
    card.append(append(el('div'), el('p', { text: item.explanation }), link))
  }
  if (!data.findings.length) card.append(el('p', { text: 'В проверенных разделах замечаний нет.' }))
  card.append(el('small', { text: data.text }))
  return card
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
    for (const line of lines) {
      const value = line.replace(/^• /, '')
      block.append(el('p', { text: value }))
    }
    card.append(block)
  }
  return card
}

function shiftReport(shift: Shift) {
  const card = el('section', { className: 'card assistant-report' })
  const group = (rows: Totals[]) => {
    if (!rows.length) card.append(el('p', { text: 'Нет данных о суммах.' }))
    for (const row of rows) {
      const amount = (minor: string) => {
        if (!/^-?\d+$/.test(minor)) return minor === 'данные неполные' ? minor : 'нет данных'
        const value = exactMoney(minor, row.currency)
        if (value === 'Недостаточно данных') return minor + ' мин. ед. ' + row.currency
        return value.replace(/,00(?=\s*RUB$)/, '').replace(/RUB$/, '₽')
      }
      const list = el('dl', { className: 'assistant-totals' })
      for (const [label, value] of [['Продаж', row.sales], ['Начислено', amount(row.accrued)],
        ['Получено', amount(row.paid)], ['Остаток', amount(row.unpaid)]]) {
        list.append(append(el('div'), el('dt', { text: label }), el('dd', { text: value })))
      }
      card.append(list)
    }
  }
  append(card, el('h3', { text: 'Итоги смены' }), el('small', { text: shift.period }))
  if (shift.opened == null) card.append(el('strong', { text: 'Открытой смены нет' }))
  else {
    card.append(el('strong', { text: 'Открытая смена · предварительно' }), el('small', { text: 'Начало смены · ' + shift.opened }))
    group(shift.open)
  }
  card.append(el('strong', { text: 'Закрытые смены за день · ' + shift.closedCount }))
  if (shift.closedCount !== '0') group(shift.closed)
  card.append(el('small', { text: 'Получено по отметкам сотрудников. Источник — учёт смены.' }))
  const details = (title: string, lines: string[]) => append(el('details'), el('summary', { text: title }),
    ...lines.map(text => el('p', { text })))
  append(card, ...shift.attention.map(text => el('p', { text })), details('Заказы и вызовы', shift.activity),
    details('Как посчитано', shift.sources))
  return card
}

const promotionLink: Destination = ['promotions', 'Акции']

function promotionPicker(data: Result, inspect: (id: number) => void) {
  if (!Array.isArray(data.choices) || data.choices.length > 100 || !data.choices.every(item =>
    item && Number.isSafeInteger(item.id) && item.id > 0 && typeof item.title === 'string' && typeof item.status === 'string')) return null
  const card = el('section', { className: 'card assistant-report' })
  if (data.choices.length === 0) {
    return append(card, el('p', { text: 'Нет акций для проверки вне архива.' }), links([promotionLink]))
  }
  const list = el('select')
  for (const item of data.choices) {
    const option = el('option', { text: `№${item.id} · ${item.title} · ${item.status}` })
    option.value = String(item.id)
    list.append(option)
  }
  return append(card, append(el('label', { text: 'Акция для проверки' }), list),
    el('small', { text: data.text }), button('Проверить условия', () => inspect(Number(list.value))))
}

function draftForm(generate: (params: Params) => void) {
  const type = el('select')
  for (const [value, title] of [['PROMOTION_TEXT', 'Акция'], ['BANNER_TEXT', 'Афиша'], ['FEEDBACK_REPLY', 'Ответ на отзыв']]) {
    type.add(new Option(title, value))
  }
  const topic = el('select')
  const topics = () => {
    const items = type.value === 'FEEDBACK_REPLY'
      ? ['благодарность', 'обслуживание', 'долгое ожидание', 'атмосфера']
      : ['чай', 'кальян', 'скидка в будни', 'выходные', 'мероприятие']
    topic.replaceChildren(...items.map(label => new Option(label[0].toUpperCase() + label.slice(1), label)))
  }
  type.onchange = topics
  topics()
  return append(el('section', { className: 'card assistant-report' }),
    append(el('label', { text: 'Для чего нужен текст?' }), type),
    append(el('label', { text: 'Тема' }), topic),
    el('small', { text: 'Локальный шаблон. Отзывы и данные гостей не используются.' }),
    button('Подготовить черновик', () => generate({ draftType: type.value, topic: topic.value })))
}

function draftEditor(text: string, kind: string, reset: () => void) {
  const input = el('textarea')
  input.rows = 7
  input.value = text
  input.autocomplete = 'off'
  const label = kind === 'FEEDBACK_REPLY' ? 'Ответ на отзыв' : kind === 'BANNER_TEXT' ? 'Афиша' : 'Текст акции'
  const notice = el('small', { text: 'Проверьте и скопируйте текст до выхода из помощника. Черновик не сохраняется и не отправляется.' })
  const feedback = el('small')
  feedback.setAttribute('role', 'status')
  const selectText = () => {
    input.focus()
    input.select()
    input.setSelectionRange(0, input.value.length)
  }
  const copy = button('Скопировать текст', async () => {
    const value = input.value
    copy.disabled = true
    try {
      await navigator.clipboard.writeText(value)
      if (input.value === value) feedback.textContent = 'Текст скопирован.'
    } catch {
      if (input.isConnected && input.value === value) {
        selectText()
        feedback.textContent = 'Автокопирование недоступно. В меню выделенного текста выберите «Скопировать».'
      }
    } finally {
      copy.disabled = !input.value.trim()
    }
  })
  input.oninput = () => { feedback.textContent = ''; copy.disabled = !input.value.trim() }
  const startOver = button('Начать заново', () => {
    if (input.value === text || window.confirm('Удалить изменения в черновике и выбрать новую тему?')) reset()
  })
  return append(el('section', { className: 'card assistant-report' }),
    append(el('label', { text: label + ' · черновик' }), input), notice,
    copy, feedback, append(el('div', { className: 'assistant-secondary' }), button('Выделить текст', selectText), startOver))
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
  const title = el('h2', { text: 'Помощник' })
  append(panel, title, controls, output)
  root.replaceChildren(panel)
  let disposed = false
  let suspended = false
  let request: AbortController | undefined
  let draft: HTMLElement | undefined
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

  function select(action: Action, busy: boolean) {
    controls.querySelectorAll('button').forEach(item => {
      item.disabled = busy
      item.setAttribute('aria-pressed', String(item.dataset.action === (action === 'PROMOTION' ? 'CHOICES' : action)))
    })
  }

  function showDraft() {
    if (disposed || suspended || request) return
    if (!current()) { loseAccess('changed'); return }
    select('DRAFT', false)
    output.replaceChildren(draft ?? draftForm(params => void ask('DRAFT', params)))
  }

  function questions(localDrafts: boolean) {
    const choice = (label: string, action: Action) => {
      const item = button(label, action === 'DRAFT' ? showDraft : () => void ask(action))
      item.dataset.action = action
      return item
    }
    controls.replaceChildren(choice('Как идёт смена?', 'SHIFT'), choice('Что проверить?', 'OPERATIONS'),
      choice('Проверить акцию', 'CHOICES'))
    if (localDrafts) controls.append(choice('Черновик текста', 'DRAFT'))
    else draft = undefined
    output.replaceChildren(el('p', { text: 'Выберите вопрос. Помощник проверит данные заведения без изменения настроек.' }))
    if (!localDrafts) output.append(el('small', { text: 'Локальные черновики сейчас недоступны.' }))
  }

  async function ask(action: Action, params?: Params) {
    if (disposed || suspended) return
    if (!current()) { loseAccess('changed'); return }
    cancel()
    const task = new AbortController()
    request = task
    const loading = { CHECK: 'Проверяю доступ…', SHIFT: 'Собираю сводку…', OPERATIONS: 'Проверяю данные…',
      CHOICES: 'Загружаю акции…', PROMOTION: 'Проверяю условия…', DRAFT: 'Готовлю черновик…' }
    output.replaceChildren(el('p', { text: loading[action] }))
    select(action, true)
    const retry = () => void ask(action, params)
    const timer = window.setTimeout(() => {
      if (request !== task) return
      cancel()
      select(action, false)
      fail('Ответ задерживается. Проверьте соединение.', retry)
    }, 15000)
    try {
      const result = await requestApi<Result>(backendUrl, `/api/venue/${venueId}/assistant`, {
        method: 'POST', signal: task.signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expectedUserId: userId, expectedRole: access.role, ...params })
      }, { isDebug, getAccessToken, clearSession }, 98304)
      if (disposed || suspended || request !== task) return
      if (!current()) { loseAccess('changed'); return }
      if (!result.ok) {
        if (result.error.status === 401) { loseAccess('changed'); return }
        if (result.error.status === 403) { loseAccess('denied'); return }
        fail('Не удалось получить ответ. Проверьте соединение.', retry)
        return
      }
      const data = result.data
      if (data?.venueId !== venueId || data.action !== action || typeof data.text !== 'string') {
        fail('Не удалось проверить источник ответа.', retry)
      } else if (data.status === 'DISABLED') {
        draft = undefined
        controls.replaceChildren()
        output.replaceChildren(el('p', { text: 'Помощник отключён. Откройте данные напрямую.' }),
          links([...shiftLinks, ['dashboard', 'Главная'], promotionLink]))
      } else if (data.status !== 'OK' || (action !== 'CHECK' && !data.text.trim())) {
        fail(data.status === 'ERROR' && data.text ? data.text : 'Данные недоступны.', retry)
      } else if (action === 'CHECK') {
        questions(data.localDrafts === true)
      } else if (action === 'CHOICES') {
        const picker = promotionPicker(data, promotionId => void ask('PROMOTION', { promotionId }))
        if (picker) output.replaceChildren(picker)
        else fail('Список акций недоступен.', retry)
      } else if (action === 'PROMOTION') {
        output.replaceChildren(report(data.text), links([promotionLink]))
      } else if (action === 'DRAFT') {
        if (!data.localDrafts || !params || !('draftType' in params)) {
          fail('Черновики сейчас недоступны.', () => void ask('CHECK'))
          return
        }
        draft = draftEditor(data.text, params.draftType, () => { draft = undefined; showDraft() })
        output.replaceChildren(draft)
      } else if (action === 'OPERATIONS') {
        const card = operations(data, access)
        if (card) output.replaceChildren(card)
        else fail('Не удалось проверить данные и права доступа.', retry)
      } else {
        const shift = data.shift
        if (shift && typeof shift.period === 'string' && typeof shift.closedCount === 'string' &&
          [shift.activity, shift.attention, shift.sources].every(items => Array.isArray(items) && items.every(item => typeof item === 'string')) &&
          [shift.open, shift.closed].every(items => Array.isArray(items) && items.every(row => row && typeof row.currency === 'string' &&
            [row.sales, row.accrued, row.paid, row.unpaid].every(value => typeof value === 'string')))) {
          output.replaceChildren(shiftReport(shift), links(shiftLinks))
        } else fail('Данные смены недоступны.', retry)
      }
    } finally {
      window.clearTimeout(timer)
      if (request === task) {
        request = undefined
        select(action, false)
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
    draft = undefined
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
