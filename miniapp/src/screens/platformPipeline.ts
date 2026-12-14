import './platformPipeline.css'
import { getStoredSession, scopedApiDeps } from '../shared/api/auth'
import { platformPipeline, type PipelinePage, type PipelineRow, type PipelineSection, type PipelineVenue } from '../shared/api/platformPipeline'
import { formatBillingDate } from '../shared/ui/billingDates'
import { subscriptionStatusLabel } from '../shared/ui/billingStatus'
import { append, el } from '../shared/ui/dom'
import { publicationLabel } from '../shared/ui/venueAvailability'

export type PipelineState = {
  section: PipelineSection
  filter: string
  query: string
  cursors: number[]
  returnTo?: { key: string; scroll: number }
}

type Options = {
  root: HTMLDivElement
  state: PipelineState
  backendUrl: string
  isDebug: boolean
  sameAccount: () => boolean
  open: (hash: string) => void
  back: () => void
  onAccessLost: () => void
  onSessionExpired: () => void
}

const filters: Record<PipelineSection, Record<string, string>> = {
  applications: {
    all: 'Все', pending: 'Ожидают', approved: 'Одобрены',
    linked: 'Связаны', rejected: 'Отклонены', cancelled: 'Отменены'
  },
  venues: {
    all: 'Все', attention: 'Внимание', draft: 'Черновики',
    published: 'Опубликованы', trial: 'Пробный', paid: 'С оплатой'
  }
}

const requirements: Record<string, string> = {
  NAME: 'название', ADDRESS: 'адрес', HOURS: 'часы работы', DESCRIPTION: 'описание', MENU: 'меню'
}
const decisions = { PENDING: 'На рассмотрении', APPROVED: 'Одобрена', REJECTED: 'Отклонена', CANCELLED: 'Отменена' }
const count = (n: number) => Number.isSafeInteger(n) && n >= 0
const validId = (id: number) => Number.isSafeInteger(id) && id > 0

function validPage(data: PipelinePage, state: PipelineState) {
  if (!data?.counts || !Object.keys(filters[state.section]).every(key => count(data.counts[key]))) return false
  if (state.section === 'applications' && !count(data.counts.unlinked)) return false
  if (!Array.isArray(data.rows) || data.rows.length > data.counts[state.filter]) return false
  if (data.beforeId != null && (!validId(data.beforeId) || data.beforeId !== data.rows.at(-1)?.id)) return false
  return data.rows.every(({ id, venue, application }) => {
    if (!validId(id) || (state.section === 'applications' ? !application : !venue || !!application)) return false
    if (application && (typeof application.name !== 'string' || !decisions[application.status])) return false
    if (!venue) return true
    return typeof venue.name === 'string' && validId(venue.id) && venue.id === (application ? application.linkedVenueId : id) &&
      Array.isArray(venue.owners) && venue.owners.every(owner => validId(owner.userId) && owner.role.toUpperCase() === 'OWNER') &&
      Array.isArray(venue.missing) && [venue.confirmed, venue.overdue, venue.reconcile].every(count) &&
      (venue.confirmed === 0 || !!venue.lastPaidAt) && typeof venue.trialExpired === 'boolean'
  })
}

function button(text: string, click: () => void, className = 'button-secondary') {
  const control = el('button', { text, className })
  control.type = 'button'
  control.onclick = click
  return control
}

type Jump = (title: string, hash: string, style?: string) => HTMLButtonElement

function venueSummary(card: HTMLElement, venue: PipelineVenue, jump: Jump) {
  const base = `#/venue/${venue.id}`
  const ownerLine = el('div', { className: 'gtm-owners' })
  for (const owner of venue.owners) {
    const label = [owner.firstName, owner.lastName].filter(Boolean).join(' ').trim() ||
      (owner.username ? `@${owner.username.replace(/^@/, '')}` : `№${owner.userId}`)
    ownerLine.append(jump(`Владелец · ${label}`, `#/owner/${owner.userId}`, 'gtm-link'))
  }
  if (!venue.owners.length) ownerLine.append(jump('Назначить владельца', `${base}/access`, 'gtm-link gtm-warning'))
  const facts = el('dl')
  const fact = (label: string, text: string, tone = '') => {
    append(facts, el('dt', { text: label }), el('dd', { text, className: tone }))
  }
  fact('Публикация', publicationLabel(venue.publication), venue.publication === 'SUSPENDED' ? 'gtm-warning' : '')
  const available = venue.availability?.available
  fact('Доступ гостям', available == null ? 'Не подтверждён' : available ? 'Открыт' : 'Закрыт')
  const trial = venue.subscription === 'trial'
  const trialDate = venue.trialEnd ? formatBillingDate(venue.trialEnd) : 'срок неизвестен'
  const subscription = trial
    ? `${venue.trialExpired ? 'Пробный истёк' : venue.trialEnd ? 'Пробный до' : 'Пробный ·'} ${trialDate}`
    : subscriptionStatusLabel(venue.subscription)
  const current = venue.subscription === 'active' || (trial && venue.trialEnd && !venue.trialExpired)
  fact('Подписка', subscription, current ? '' : 'gtm-warning')
  if (!current || venue.publication === 'SUSPENDED' || !venue.owners.length || venue.overdue || venue.reconcile) {
    card.append(el('strong', { className: 'gtm-warning', text: 'Требует внимания' }))
  }
  if (venue.confirmed) {
    fact('Счетов с оплатой', String(venue.confirmed), 'gtm-success')
    fact('Последняя оплата', formatBillingDate(venue.lastPaidAt))
  } else {
    fact('Оплаты', 'Нет подтверждений')
  }
  const gaps = venue.missing.map(code => requirements[code] ?? 'неизвестное требование')
  const readiness = el('p', {
    text: gaps.length ? `Заполнить · ${gaps.join(', ')}` : 'Карточка заполнена',
    className: gaps.length ? 'gtm-warning' : 'gtm-success'
  })
  append(card, ownerLine, facts, readiness)
  const alerts: string[] = []
  if (venue.overdue) alerts.push(`Просрочено счетов · ${venue.overdue}`)
  if (venue.reconcile) alerts.push(`Требуют сверки · ${venue.reconcile}`)
  if (alerts.length) card.append(el('p', { className: 'gtm-alert', text: alerts.join('  /  ') }))
  card.append(append(el('div', { className: 'gtm-actions' }),
    jump('Публикация', `${base}/publication`), jump('Счета', `${base}/billing`)))
}

function resultCard(row: PipelineRow, options: Options) {
  const { application, venue, id } = row
  const card = el('article', { className: 'card gtm-item' })
  const jump: Jump = (title, hash, style) => {
    const key = `${id}:${hash}`
    const control = button(title, () => {
      options.state.returnTo = { key, scroll: window.scrollY }
      options.open(hash)
    }, style)
    control.dataset.destination = key
    return control
  }
  if (application) {
    const meta = el('div', { className: 'gtm-meta' })
    const decision = el('strong', { text: decisions[application.status] ?? 'Решение неизвестно' })
    if (application.status === 'PENDING') decision.className = 'gtm-warning'
    if (application.status === 'APPROVED') decision.className = 'gtm-success'
    append(meta, decision, el('span', { text: `№${id} · ${formatBillingDate(application.createdAt)}` }))
    append(card, meta, append(el('h3'), jump(application.name.trim() || `Заявка №${id}`, `#/application/${id}`, 'gtm-title')),
      el('p', { className: 'gtm-location', text: application.city }))
    if (!venue && application.linkedVenueId) card.append(el('p', { text: 'Связанное заведение недоступно' }))
    else if (!venue && application.status === 'APPROVED') card.append(el('p', { text: 'Заведение ещё не связано' }))
  }
  if (venue) {
    const sameName = application?.name === venue.name && application.city === venue.city
    const title = jump(sameName ? `Заведение №${venue.id}` : venue.name.trim() || `Заведение №${venue.id}`, `#/venue/${venue.id}`, 'gtm-title')
    title.setAttribute('aria-label', `Заведение №${venue.id} · ${venue.name}`)
    const meta = [venue.city, `№${venue.id}`].filter(Boolean).join(' · ')
    if (application && !sameName) card.append(el('p', { className: 'gtm-linked', text: `Заведение · ${meta}` }))
    card.append(append(el('h3', { className: sameName ? 'gtm-linked' : '' }), title))
    if (!application) card.append(el('p', { className: 'gtm-location', text: meta }))
    venueSummary(card, venue, jump)
  }
  return card
}

export function renderPipeline(options: Options) {
  const { root, state, backendUrl, sameAccount } = options
  const shell = el('div', { className: 'platform-pipeline' })
  const heading = el('h2', { text: 'Подключения' })
  heading.tabIndex = -1
  const bar = el('div', { className: 'gtm-bar' })
  const refresh = button('Обновить', () => void load())
  const back = button('‹', options.back, 'gtm-link')
  back.setAttribute('aria-label', 'К списку заведений')
  append(bar, back, heading, refresh)
  const tabs = el('div', { className: 'gtm-tabs' })
  const form = el('form', { className: 'gtm-search' })
  const search = el('input')
  search.type = 'search'
  search.maxLength = 100
  search.placeholder = 'Название, город, №'
  search.setAttribute('aria-label', search.placeholder)
  search.value = state.query
  const submit = el('button', { text: 'Найти' })
  submit.type = 'submit'
  append(form, search, submit)
  const metrics = el('div', { className: 'gtm-metrics' })
  const hint = el('p', { className: 'gtm-note' })
  const unlinked = button('', () => select('unlinked'), 'gtm-unlinked button-secondary')
  const status = el('p', { className: 'gtm-status' })
  status.setAttribute('role', 'status')
  const list = el('div', { className: 'gtm-results' })
  const pages = el('div', { className: 'gtm-pages' })
  append(shell, bar, tabs, form, metrics, unlinked, hint, status, list, pages)
  root.replaceChildren(shell)
  let current: AbortController | undefined
  let closed = false
  let frame = 0
  const token = getStoredSession()?.token
  const loseAccess = () => {
    if (closed) return
    closed = true
    current?.abort()
    state.query = ''
    state.returnTo = undefined
    state.cursors = []
    root.replaceChildren(el('p', { text: 'Аккаунт или права изменились. Откройте приложение заново.' }))
    options.onAccessLost()
  }
  function currentSession() {
    if (closed) return false
    if (!sameAccount()) {
      loseAccess()
      return false
    }
    if (!token || getStoredSession()?.token !== token) {
      closed = true
      current?.abort()
      root.replaceChildren()
      options.onSessionExpired()
      return false
    }
    return true
  }
  function watchIdentity() {
    if (currentSession()) frame = requestAnimationFrame(watchIdentity)
  }

  const select = (filter: string) => {
    state.filter = filter
    state.query = search.value.trim()
    state.cursors = []
    state.returnTo = undefined
    void load()
  }
  const sections = { applications: 'Заявки', venues: 'Заведения' }
  for (const section of Object.keys(sections) as PipelineSection[]) {
    const tab = button(sections[section], () => {
      if (state.section === section) return
      state.section = section
      buildMetrics()
      select('all')
    })
    tab.dataset.section = section
    tabs.append(tab)
  }
  function buildMetrics() {
    metrics.replaceChildren()
    for (const [key, label] of Object.entries(filters[state.section])) {
      const metric = button('', () => select(key))
      metric.dataset.filter = key
      append(metric, el('strong'), el('span', { text: label }))
      metrics.append(metric)
    }
  }
  function updateMetrics(counts?: PipelinePage['counts']) {
    for (const tab of Array.from(tabs.querySelectorAll('button'))) tab.setAttribute('aria-pressed', String(tab.dataset.section === state.section))
    for (const metric of Array.from(metrics.querySelectorAll('button'))) {
      const key = metric.dataset.filter!
      metric.setAttribute('aria-pressed', String(state.filter === key))
      metric.querySelector('strong')!.textContent = counts ? String(counts[key]) : '—'
    }
    unlinked.hidden = state.section !== 'applications'
    unlinked.textContent = `Одобрены без заведения · ${counts?.unlinked ?? '—'}`
    unlinked.setAttribute('aria-pressed', String(state.filter === 'unlinked'))
    hint.textContent = [
      state.query ? `Все счётчики — по результатам поиска «${state.query}».` : '',
      state.section === 'venues'
        ? 'Одно заведение может входить в несколько групп.'
        : 'Связанные заявки также учитываются в итогах по решениям.'
    ].filter(Boolean).join(' ')
  }
  function changePage(next?: number) {
    if (next) state.cursors.push(next)
    else state.cursors.pop()
    state.returnTo = undefined
    window.scrollTo(0, 0)
    heading.focus({ preventScroll: true })
    void load()
  }
  function show(page: PipelinePage) {
    updateMetrics(page.counts)
    status.textContent = page.rows.length ? '' : state.cursors.length ? 'На этой странице больше нет записей.' : 'Записей не найдено.'
    list.replaceChildren(...page.rows.map(row => resultCard(row, options)))
    if (state.cursors.length) pages.append(button('Назад', () => changePage()))
    if (page.beforeId || state.cursors.length) pages.append(el('span', { text: `Стр. ${state.cursors.length + 1}` }))
    if (page.beforeId) pages.append(button('Далее', () => changePage(page.beforeId!)))
    const saved = state.returnTo
    if (saved) {
      const target = Array.from(list.querySelectorAll('button')).find(node => node.dataset.destination === saved.key)
      if (target) {
        target.focus({ preventScroll: true })
        window.scrollTo(0, saved.scroll)
        const bounds = target.getBoundingClientRect()
        if (bounds.top < 0 || bounds.bottom > window.innerHeight) target.scrollIntoView({ block: 'center' })
      } else {
        status.textContent = 'Запись больше не входит в эту выборку. Данные обновлены.'
        heading.focus({ preventScroll: true })
      }
      state.returnTo = undefined
    }
  }
  async function load() {
    if (!currentSession()) return
    current?.abort()
    const request = new AbortController()
    current = request
    list.replaceChildren()
    pages.replaceChildren()
    updateMetrics()
    status.textContent = 'Загружаем данные…'
    try {
      const deps = scopedApiDeps(options.isDebug, () =>
        !closed && current === request && sameAccount() && getStoredSession()?.token === token)
      const result = await platformPipeline(backendUrl, { ...state, beforeId: state.cursors.at(-1) }, deps, request.signal)
      if (closed || current !== request) return
      if (!sameAccount()) return loseAccess()
      if (!result.ok && (result.error.status === 401 || result.error.status === 403)) return loseAccess()
      if (!currentSession()) return
      if (result.ok && validPage(result.data, state)) return show(result.data)
    } catch {
      if (closed || current !== request) return
    }
    updateMetrics()
    list.replaceChildren()
    status.textContent = 'Не удалось проверить данные. Нажмите «Обновить».'
  }
  form.onsubmit = event => { event.preventDefault(); select(state.filter) }
  search.oninput = () => { if (!search.value && state.query) select(state.filter) }
  buildMetrics()
  if (!state.returnTo) {
    window.scrollTo(0, 0)
    heading.focus({ preventScroll: true })
  }
  watchIdentity()
  void load()
  return () => {
    closed = true
    current?.abort()
    cancelAnimationFrame(frame)
    root.replaceChildren()
  }
}
