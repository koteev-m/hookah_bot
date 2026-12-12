import { formatBillingDate } from '../shared/ui/billingDates'
import './platformVenueCockpit.css'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { platformListVenues } from '../shared/api/platformApi'
import type { PlatformVenueSummaryDto } from '../shared/api/platformDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { publicationLabel, publicationRow } from '../shared/ui/venueAvailability'

export type PlatformVenuesListOptions = {
  root: HTMLDivElement | null
  state: PlatformVenuesListState
  backendUrl: string
  isDebug: boolean
  onNavigate: (hash: string) => void
}

export type PlatformVenuesListState = {
  status: string
  subscription: string
  query: string
  returnTo?: { venueId: number; scrollTop: number }
}

type ListRefs = {
  status: HTMLParagraphElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
  statusFilter: HTMLSelectElement
  subscriptionFilter: HTMLSelectElement
  searchInput: HTMLInputElement
  createButton: HTMLButtonElement
  onboardingButton: HTMLButtonElement
  ownersButton: HTMLButtonElement
  placementsButton: HTMLButtonElement
  supportButton: HTMLButtonElement
  pipelineButton: HTMLButtonElement
  analyticsButton: HTMLButtonElement
  list: HTMLDivElement
}

function buildApiDeps(isDebug: boolean) {
  return { isDebug, getAccessToken, clearSession }
}

function renderErrorActions(container: HTMLElement, actions: ApiErrorAction[]) {
  container.replaceChildren()
  actions.forEach((action) => {
    const button = document.createElement('button')
    button.textContent = action.label
    if (action.kind === 'secondary') {
      button.classList.add('button-secondary')
    }
    button.addEventListener('click', action.onClick)
    container.appendChild(button)
  })
}

function buildListDom(root: HTMLDivElement): ListRefs {
  const wrapper = el('div', { className: 'venue-orders platform-venue-cockpit' })
  const cockpitActions = el('nav', { className: 'venue-inline-actions platform-venue-other' })
  cockpitActions.setAttribute('aria-label', 'Другие разделы платформы')
  const onboardingButton = el('button', { className: 'button-small button-secondary', text: 'Заявки' }) as HTMLButtonElement
  const ownersButton = el('button', { className: 'button-small button-secondary', text: 'Владельцы' }) as HTMLButtonElement
  const placementsButton = el('button', { className: 'button-small button-secondary', text: 'Размещения' }) as HTMLButtonElement
  const supportButton = el('button', { className: 'button-small button-secondary', text: 'Обращения' }) as HTMLButtonElement
  const analyticsButton = el('button', { className: 'button-small button-secondary', text: 'Аналитика' }) as HTMLButtonElement
  const pipelineButton = el('button', { className: 'button-small', text: 'Подключения' })
  append(cockpitActions, pipelineButton, onboardingButton, ownersButton, placementsButton, supportButton, analyticsButton)

  const header = el('div', { className: 'card' })
  const title = el('h2', { text: 'Заведения' })
  const controls = el('div', { className: 'platform-venue-filters' })
  const statusFilter = document.createElement('select')
  statusFilter.className = 'venue-select'
  statusFilter.setAttribute('aria-label', 'Фильтр публикации')
  ;['any', 'DRAFT', 'PUBLISHED', 'HIDDEN', 'PAUSED', 'SUSPENDED', 'ARCHIVED', 'DELETED'].forEach((status) => {
    const label = status === 'any' ? 'Все статусы публикации' : publicationLabel(status)
    statusFilter.appendChild(new Option(label, status))
  })
  const subscriptionFilter = document.createElement('select')
  subscriptionFilter.className = 'venue-select'
  subscriptionFilter.setAttribute('aria-label', 'Фильтр подписки')
  const subscriptionOptions: Array<[string, string]> = [
    ['any', 'Все подписки'],
    ['trial_active', 'Действующий пробный период'],
    ['paid', 'Активная подписка с началом платного периода'],
    ['none', 'Нет подписки']
  ]
  subscriptionOptions.forEach(([value, label]) => {
    subscriptionFilter.appendChild(new Option(label, value))
  })

  const searchInput = document.createElement('input')
  searchInput.className = 'venue-input'
  searchInput.placeholder = 'Поиск по названию'
  searchInput.setAttribute('aria-label', 'Поиск по названию')

  const createButton = el('button', { text: 'Создать заведение' }) as HTMLButtonElement

  append(controls, statusFilter, subscriptionFilter)
  const heading = el('div', { className: 'platform-venue-list-heading' })
  append(heading, title, createButton)
  append(header, heading, searchInput, controls)

  const status = el('p', { className: 'status', text: '' })

  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  const list = el('div', { className: 'venue-orders-list platform-venue-list' })

  status.setAttribute('role', 'status')
  error.setAttribute('role', 'alert')
  append(wrapper, header, cockpitActions, status, error, list)
  root.replaceChildren(wrapper)

  return {
    status,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails,
    statusFilter,
    subscriptionFilter,
    searchInput,
    createButton,
    onboardingButton,
    ownersButton,
    placementsButton,
    supportButton,
    pipelineButton,
    analyticsButton,
    list
  }
}

function renderVenueRow(venue: PlatformVenueSummaryDto, onOpen: (id: number) => void) {
  const row = el('div', { className: 'venue-order-row' })
  const meta = el('div', { className: 'venue-order-meta' })
  append(
    meta,
    el('strong', { text: venue.name }),
    el('p', {
      className: 'venue-order-sub',
      text: [`#${venue.id}`, venue.city?.trim()].filter(Boolean).join(' · ')
    }),
    publicationRow(venue.status),
    ...subscriptionFacts(venue).map(text => el('p', { className: 'venue-order-sub', text })),
    el('p', { className: 'venue-order-sub', text: formatOwnerSummary(venue) })
  )

  const actions = el('div', { className: 'venue-order-actions' })
  const openButton = el('button', { className: 'button-small button-secondary', text: 'Открыть' }) as HTMLButtonElement
  openButton.dataset.venueId = String(venue.id)
  openButton.title = `Открыть ${venue.name}`
  openButton.addEventListener('click', () => onOpen(venue.id))
  append(actions, openButton)

  append(row, meta, actions)
  return row
}

function subscriptionFacts(venue: PlatformVenueSummaryDto): string[] {
  const subscription = venue.subscriptionSummary
  if (!subscription) return []
  const facts: string[] = []
  if (subscription.isPaid === true) facts.push('Подписка: активна')
  if (subscription.trialEndDate) {
    facts.push(`Дата окончания пробного периода: ${formatBillingDate(subscription.trialEndDate)}`)
  }
  if (subscription.paidStartDate) {
    facts.push(`Начало платного периода: ${formatBillingDate(subscription.paidStartDate)}`)
  }
  return facts
}

function formatOwnerSummary(venue: PlatformVenueSummaryDto) {
  const owners = venue.owners ?? []
  if (!owners.length) return venue.ownersCount ? `Владельцев: ${venue.ownersCount}` : 'Владельцы не назначены'
  const names = owners.map((owner) => {
    const fullName = [owner.firstName?.trim(), owner.lastName?.trim()].filter(Boolean).join(' ')
    if (fullName) return fullName
    if (owner.username?.trim()) return `@${owner.username.replace(/^@/, '')}`
    return `User #${owner.userId}`
  })
  if (names.length === 1) return `Владелец: ${names[0]}`
  return `Владельцы: ${names.join(', ')}`
}

export function renderPlatformVenuesListScreen(options: PlatformVenuesListOptions) {
  const { root, backendUrl, isDebug, onNavigate, state } = options
  if (!root) return () => undefined
  const refs = buildListDom(root)
  refs.statusFilter.value = state.status
  refs.subscriptionFilter.value = state.subscription
  refs.searchInput.value = state.query
  const deps = buildApiDeps(isDebug)

  let disposed = false
  let loadAbort: AbortController | null = null
  let loadSeq = 0
  let searchDebounce: ReturnType<typeof setTimeout> | null = null

  const setStatus = (text: string) => {
    refs.status.textContent = text
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  const showError = (error: ApiErrorInfo) => {
    const normalized = normalizeErrorCode(error)
    if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) {
      clearSession()
    }
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.error.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    const actions: ApiErrorAction[] = presentation.actions.length
      ? presentation.actions.map((action) =>
          action.label === 'Повторить' ? { ...action, onClick: () => void loadVenues() } : action
        )
      : [{ label: 'Повторить', kind: 'primary' as const, onClick: () => void loadVenues() }]
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  const renderList = (venues: PlatformVenueSummaryDto[]) => {
    refs.list.replaceChildren()
    if (!venues.length) {
      refs.list.appendChild(el('p', { className: 'venue-empty', text: 'Заведения не найдены.' }))
      return
    }
    venues.forEach((venue) => {
      refs.list.appendChild(renderVenueRow(venue, (id) => {
        state.returnTo = { venueId: id, scrollTop: window.scrollY }
        onNavigate(`#/venue/${id}`)
      }))
    })
  }

  const loadVenues = async () => {
    loadAbort?.abort()
    loadAbort = new AbortController()
    const seq = ++loadSeq
    state.status = refs.statusFilter.value
    state.subscription = refs.subscriptionFilter.value
    state.query = refs.searchInput.value
    hideError()
    refs.list.replaceChildren()
    setStatus('Загружаем заведения…')
    const result = await platformListVenues(
      backendUrl,
      {
        status: refs.statusFilter.value === 'any' ? null : refs.statusFilter.value,
        subscription: refs.subscriptionFilter.value === 'any' ? null : refs.subscriptionFilter.value,
        q: refs.searchInput.value.trim() || null,
        limit: 50,
        offset: 0
      },
      deps,
      loadAbort.signal
    )
    if (disposed || seq !== loadSeq) return
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      setStatus('')
      showError(result.error)
      return
    }
    setStatus(`Найдено: ${result.data.venues.length}`)
    renderList(result.data.venues)
    if (state.returnTo) {
      const { venueId, scrollTop } = state.returnTo
      state.returnTo = undefined
      window.scrollTo(0, scrollTop)
      refs.list.querySelector<HTMLButtonElement>(`[data-venue-id="${venueId}"]`)?.focus({ preventScroll: true })
    }
  }

  const clearSearchDebounce = () => {
    if (searchDebounce) {
      clearTimeout(searchDebounce)
      searchDebounce = null
    }
  }

  const filtersHandler = () => {
    clearSearchDebounce()
    void loadVenues()
  }

  const searchHandler = () => {
    clearSearchDebounce()
    state.query = refs.searchInput.value
    loadAbort?.abort()
    loadSeq++
    refs.list.replaceChildren()
    setStatus('Ищем заведения…')
    searchDebounce = setTimeout(() => {
      if (disposed) return
      void loadVenues()
    }, 300)
  }

  const disposables = [
    on(refs.onboardingButton, 'click', () => onNavigate('#/applications')),
    on(refs.ownersButton, 'click', () => onNavigate('#/owners')),
    on(refs.placementsButton, 'click', () => onNavigate('#/placements')),
    on(refs.supportButton, 'click', () => onNavigate('#/support')),
    on(refs.pipelineButton, 'click', () => onNavigate('#/pipeline')),
    on(refs.analyticsButton, 'click', () => onNavigate('#/analytics')),
    on(refs.statusFilter, 'change', filtersHandler),
    on(refs.subscriptionFilter, 'change', filtersHandler),
    on(refs.searchInput, 'input', searchHandler),
    on(refs.createButton, 'click', () => onNavigate('#/create'))
  ]

  void loadVenues()

  return () => {
    disposed = true
    loadAbort?.abort()
    loadAbort = null
    clearSearchDebounce()
    disposables.forEach((dispose) => dispose())
  }
}
