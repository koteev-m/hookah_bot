import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { scopedApiDeps } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { platformGetMe } from '../shared/api/platformApi'
import type { PlatformMeResponse } from '../shared/api/platformDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { isDebugEnabled } from '../shared/debug'
import { parsePositiveInt } from '../shared/parse'
import { bindTelegramBackButton } from '../shared/telegramBackButton'
import { append, el } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { captureTelegramAccount } from '../shared/telegram'
import { renderPipeline, type PipelineState } from './platformPipeline'
import { renderPlatformAnalyticsScreen } from './platformAnalytics'
import { renderPlacementsScreen } from './placements'
import {
  renderPlatformApplicationDetailScreen,
  renderPlatformApplicationsListScreen
} from './platformApplications'
import { renderPlatformCreateVenueScreen } from './platformCreateVenue'
import { renderPlatformSupportScreen } from './platformSupport'
import {
  parsePlatformVenueSection,
  renderPlatformVenueDetailScreen,
  type PlatformVenueSection
} from './platformVenueDetail'
import { renderPlatformVenuesListScreen, type PlatformVenuesListState } from './platformVenuesList'
import {
  renderPlatformOwnerDetailScreen,
  renderPlatformOwnersListScreen
} from './platformOwners'

export type PlatformAppOptions = {
  root: HTMLDivElement | null
  backendUrl: string
}

type RouteName =
  | 'venues'
  | 'venue'
  | 'create'
  | 'applications'
  | 'application'
  | 'owners'
  | 'owner'
  | 'placements'
  | 'support'
  | 'pipeline'
  | 'analytics'

type Route = {
  name: RouteName
  venueId: number | null
  venueSection?: PlatformVenueSection
  requestId: number | null
  userId: number | null
}

type PlatformShellRefs = {
  app: HTMLDivElement
  accessState: HTMLParagraphElement
  content: HTMLDivElement
  errorCard: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
}

function ensureDefaultHash() {
  const hash = window.location.hash
  if (!hash || hash === '#' || hash === '#/') {
    window.location.hash = '#/venues'
  }
}

function resolveRoute(): Route {
  const rawHash = window.location.hash.replace(/^#/, '')
  const cleaned = rawHash.startsWith('/') ? rawHash.slice(1) : rawHash
  if (!cleaned) {
    return { name: 'venues', venueId: null, requestId: null, userId: null }
  }
  const [pathPart] = cleaned.split('?')
  const segments = pathPart.split('/').filter(Boolean)
  const rawRoute = segments[0]
  if (rawRoute === 'onboarding') {
    return { name: 'applications', venueId: null, requestId: null, userId: null }
  }
  const route = rawRoute as RouteName | undefined
  if (
    !route ||
    !['venues', 'venue', 'create', 'applications', 'application', 'owners', 'owner', 'placements', 'support', 'analytics', 'pipeline'].includes(route)
  ) {
    return { name: 'venues', venueId: null, requestId: null, userId: null }
  }
  if (route === 'venue') {
    const venueId = parsePositiveInt(segments[1])
    return { name: 'venue', venueId: venueId ?? null, venueSection: parsePlatformVenueSection(segments[2]), requestId: null, userId: null }
  }
  if (route === 'application') {
    return { name: route, venueId: null, requestId: parsePositiveInt(segments[1]) ?? null, userId: null }
  }
  if (route === 'owner') {
    return { name: route, venueId: null, requestId: null, userId: parsePositiveInt(segments[1]) ?? null }
  }
  return { name: route, venueId: null, requestId: null, userId: null }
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

function buildPlatformShell(root: HTMLDivElement): PlatformShellRefs {
  const app = el('div', { className: 'venue-shell platform-shell' })
  app.lang = 'ru'
  const header = el('header', { className: 'venue-header' })
  const brand = el('div', { className: 'app-brand' })
  const title = el('h1', { text: 'Платформа' })
  append(brand, title)

  const controls = el('div', { className: 'venue-controls' })
  const accessState = el('p', { className: 'venue-access-state', text: 'Проверяем доступ...' })
  accessState.setAttribute('role', 'status')
  accessState.setAttribute('aria-live', 'polite')
  accessState.setAttribute('aria-atomic', 'true')
  append(controls, accessState)

  const errorCard = el('div', { className: 'error-card venue-error' }) as HTMLDivElement
  errorCard.hidden = true
  errorCard.setAttribute('role', 'alert')
  errorCard.setAttribute('aria-live', 'assertive')
  errorCard.setAttribute('aria-atomic', 'true')
  errorCard.tabIndex = -1
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(errorCard, errorTitle, errorMessage, errorActions, errorDetails)

  const content = el('div', { className: 'container venue-content' })
  append(header, brand, controls)
  append(app, header, errorCard, content)
  root.replaceChildren(app)

  return {
    app,
    accessState,
    content,
    errorCard,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails
  }
}

export function mountPlatformApp(options: PlatformAppOptions) {
  const { root, backendUrl } = options
  if (!root) return () => undefined
  ensureDefaultHash()
  const isDebug = isDebugEnabled()
  const refs = buildPlatformShell(root)

  let disposed = false
  let accessAbort: AbortController | null = null
  let access: PlatformMeResponse | null = null
  let hasAccess = false
  const sameAccount = captureTelegramAccount()

  const setAccessState = (text: string) => {
    refs.accessState.textContent = text
  }

  const showError = (error: ApiErrorInfo, retry: () => void) => {
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.errorCard.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    const actions: ApiErrorAction[] = presentation.actions.length
      ? presentation.actions.map((action) => (action.label === 'Повторить' ? { ...action, onClick: retry } : action))
      : [{ label: 'Повторить', kind: 'primary' as const, onClick: retry }]
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.errorCard.hidden = false
    refs.errorCard.focus({ preventScroll: true })
  }

  const hideError = () => {
    refs.errorCard.hidden = true
  }

  const renderNoAccess = () => {
    const denied = el('div', { className: 'card', text: 'Нет доступа.' })
    denied.setAttribute('role', 'alert')
    denied.setAttribute('aria-live', 'assertive')
    denied.setAttribute('aria-atomic', 'true')
    denied.tabIndex = -1
    refs.content.replaceChildren(denied)
    denied.focus({ preventScroll: true })
  }

  const loadAccess = async () => {
    if (!sameAccount()) {
      hideError()
      setAccessState('Аккаунт изменился')
      renderNoAccess()
      return
    }
    accessAbort?.abort()
    accessAbort = new AbortController()
    const request = accessAbort
    const deps = scopedApiDeps(isDebug, () => !disposed && accessAbort === request && sameAccount())
    hideError()
    setAccessState('Проверяем доступ...')
    const result = await platformGetMe(backendUrl, deps, accessAbort.signal)
    if (disposed || accessAbort !== request) return
    if (!sameAccount() || (result.ok && !deps.hasCurrentToken())) {
      setAccessState('Аккаунт изменился')
      renderNoAccess()
      return
    }
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      const normalized = normalizeErrorCode(result.error)
      if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) deps.clearSession()
      if (normalized === ApiErrorCodes.FORBIDDEN) {
        hasAccess = false
        setAccessState('Нет доступа')
        renderNoAccess()
        return
      }
      setAccessState('Ошибка доступа')
      showError(result.error, loadAccess)
      return
    }
    access = result.data
    hasAccess = result.data.ok === true
    setAccessState(hasAccess ? 'Управление кальянными' : 'Нет доступа')
    render()
    notifyRouteChange()
  }

  const navigate = (hash: string) => {
    if (hash === '#/catalog') {
      window.location.hash = '#/venues'
      return
    }
    window.location.hash = hash
  }

  let currentDispose: (() => void) | null = null
  let currentRoute = resolveRoute()
  let sectionBackPending = false
  let showVenueSection: ((section?: PlatformVenueSection) => void) | null = null
  const venuesListState: PlatformVenuesListState = { status: 'any', subscription: 'any', query: '' }

  const pipeline: PipelineState = { section: 'applications', filter: 'all', query: '', cursors: [] }
  const fromPipeline = () => history.state?.platformPipelineTarget === window.location.hash && !!pipeline.returnTo
  const openFromPipeline = (hash: string) => {
    history.pushState({ platformPipelineTarget: hash, platformPipelineParent: currentRoute.name }, '', hash)
    onHashChange()
  }
  const navigateDetail = (hash: string) => {
    if (fromPipeline() && /^#\/venue\/\d+$/.test(hash)) openFromPipeline(hash)
    else navigate(hash)
  }

  const navigateVenueSection = (venueId: number, section?: PlatformVenueSection) => {
    const overview = `#/venue/${venueId}`
    if (sectionBackPending) return
    if (!section && history.state?.platformVenueOverview === overview) {
      sectionBackPending = true
      history.back()
      return
    }
    if (section) {
      history.pushState({ ...history.state, platformVenueOverview: overview }, '', `${overview}/${section}`)
    } else {
      history.replaceState(history.state, '', overview)
    }
    render()
    notifyRouteChange()
  }

  const routeListeners = new Set<() => void>()
  const notifyRouteChange = () => {
    routeListeners.forEach((listener) => listener())
  }

  const router = {
    getRouteName: () => (currentRoute.name === 'venues' ? 'catalog' : currentRoute.name),
    navigate,
    back: () => {
      if (fromPipeline()) return history.back()
      if (currentRoute.name === 'application') return navigate('#/applications')
      if (currentRoute.name === 'owner') return navigate('#/owners')
      if (currentRoute.name === 'venue' && currentRoute.venueId && currentRoute.venueSection) {
        return navigateVenueSection(currentRoute.venueId)
      }
      navigate('#/venues')
    },
    canGoBack: () => currentRoute.name !== 'venues',
    subscribe: (handler: () => void) => {
      routeListeners.add(handler)
      return () => routeListeners.delete(handler)
    }
  }

  const unbindBackButton = bindTelegramBackButton(router)

  const renderRouteContent = (route: Route, focusVenueHeading = false) => {
    if (!hasAccess || !sameAccount()) {
      renderNoAccess()
      return () => undefined
    }
    const pipelineBack = fromPipeline() ? () => history.back() : undefined
    const parent = history.state?.platformPipelineParent
    switch (route.name) {
      case 'pipeline':
        return renderPipeline({
          root: refs.content, state: pipeline, backendUrl, isDebug, sameAccount,
          open: openFromPipeline, back: () => navigate('#/venues'),
          onSessionExpired: () => {
            hasAccess = false
            access = null
            void loadAccess()
          },
          onAccessLost: () => { hasAccess = false; access = null; setAccessState('Доступ к подключениям закрыт') }
        })
      case 'venues':
        return renderPlatformVenuesListScreen({
          root: refs.content,
          state: venuesListState,
          backendUrl,
          isDebug,
          onNavigate: navigate
        })
      case 'create':
        return renderPlatformCreateVenueScreen({
          root: refs.content,
          backendUrl,
          isDebug,
          onNavigate: navigate
        })
      case 'applications':
        return renderPlatformApplicationsListScreen({
          root: refs.content,
          backendUrl,
          isDebug,
          onNavigate: navigate
        })
      case 'application':
        if (!route.requestId) {
          navigate('#/applications')
          return () => undefined
        }
        return renderPlatformApplicationDetailScreen({
          root: refs.content,
          backendUrl,
          isDebug,
          onNavigate: navigateDetail,
          pipelineBack,
          requestId: route.requestId
        })
      case 'owners':
        return renderPlatformOwnersListScreen({
          root: refs.content,
          backendUrl,
          isDebug,
          onNavigate: navigate
        })
      case 'owner':
        if (!route.userId) {
          navigate('#/owners')
          return () => undefined
        }
        return renderPlatformOwnerDetailScreen({
          root: refs.content,
          backendUrl,
          isDebug,
          onNavigate: navigateDetail,
          pipelineBack,
          userId: route.userId
        })
      case 'analytics':
        return renderPlatformAnalyticsScreen({
          root: refs.content, backendUrl, isDebug, access, onNavigate: navigate,
          onAccessLost: () => { hasAccess = false; access = null; setAccessState('Доступ к аналитике закрыт') }
        })
      case 'placements':
        return renderPlacementsScreen({ root: refs.content, backendUrl, isDebug })
      case 'support':
        return renderPlatformSupportScreen({
          root: refs.content,
          backendUrl,
          isDebug
        })
      case 'venue': {
        const { venueId, venueSection } = route
        if (!venueId) {
          navigate('#/venues')
          return () => undefined
        }
        return renderPlatformVenueDetailScreen({
          root: refs.content,
          backendUrl,
          isDebug,
          venueId,
          pipelineBack,
          pipelineBackLabel: parent === 'application' ? 'К заявке' : parent === 'owner' ? 'К владельцу' : 'К подключениям',
          focusHeadingOnLoad: focusVenueHeading,
          section: venueSection,
          onSectionChange: (section) => navigateVenueSection(venueId, section),
          onBack: () => navigate('#/venues'),
          bindSectionNavigation: (show) => { showVenueSection = show }
        })
      }
    }
  }

  const render = () => {
    const route = resolveRoute()
    const previousRoute = currentRoute
    currentRoute = route
    if (hasAccess && sameAccount() && showVenueSection &&
        route.name === 'venue' && previousRoute.name === 'venue' && route.venueId === previousRoute.venueId) {
      if (route.venueSection !== previousRoute.venueSection) showVenueSection(route.venueSection)
      return
    }
    showVenueSection = null
    currentDispose?.()
    currentDispose = renderRouteContent(
      route,
      route.name === 'venue'
    )
    const returnedToList =
      (previousRoute.name === 'application' && route.name === 'applications') ||
      (previousRoute.name === 'owner' && route.name === 'owners')
    if (returnedToList) {
      const heading = refs.content.querySelector<HTMLElement>('h2')
      if (heading) {
        heading.tabIndex = -1
        heading.focus({ preventScroll: true })
      }
    }
  }

  const onHashChange = () => {
    sectionBackPending = false
    render()
    notifyRouteChange()
  }

  window.addEventListener('hashchange', onHashChange)
  void loadAccess()

  return () => {
    disposed = true
    accessAbort?.abort()
    accessAbort = null
    currentDispose?.()
    unbindBackButton()
    window.removeEventListener('hashchange', onHashChange)
  }
}
