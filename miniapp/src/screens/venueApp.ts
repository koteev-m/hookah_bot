import { accountControls, accountLabel, browserExitHelp, requestBrowserSetup } from './workAccess'
import { browserActor } from '../shared/api/webDevice'
import { returnToGuestApplication } from '../shared/homeMode'
import { renderOwnStaffPhotoScreen, type StaffPhotoNavigation } from './staffPhoto'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { getStoredSession, scopedApiDeps } from '../shared/api/auth'
import { beginStaffSurface, endStaffSession, hasStaffCredential, hasStaffRecord, isStaffForeground, isStaffMonitorOnly, lockStaffSession, setStaffRecoveryRequired } from '../shared/api/staffSession'
import { onDutyRequired, recoverVenueViews } from '../shared/venueRecovery'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import { venueGetConversationUnreadCount, venueGetMe } from '../shared/api/venueApi'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { isDebugEnabled } from '../shared/debug'
import { parsePositiveInt } from '../shared/parse'
import { captureTelegramAccount, getTelegramContext } from '../shared/telegram'
import { mountVenueEventMonitor, type VenueMonitor } from '../shared/venueEventMonitor'
import { bindTelegramBackButton } from '../shared/telegramBackButton'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { renderPlacementsScreen } from './placements'
import { renderVenueChatLinkScreen } from './venueChatLink'
import { renderVenueCallsScreen } from './venueCalls'
import { renderVenueBookingsScreen } from './venueBookings'
import { modeTitle, mountVenueDuty } from './venueDuty'
import { dutyKey, isShiftManager, type DutyDetails } from '../shared/api/venueDuty'
import { renderVenueDashboardScreen } from './venueDashboard'
import { renderVenueFeedbackScreen } from './venueFeedback'
import { renderVenueGuestPreviewScreen } from './venueGuestPreview'
import { renderVenueMenuScreen } from './venueMenu'
import { renderVenueMessagesScreen } from './venueMessages'
import { renderVenueOrderWorkspace } from './venueOrderWorkspace'
import type { QueuePosition } from './venueOrders'
import './venueAdaptive.css'
import { renderVenueOwnershipScreen } from './venueOwnership'
import { renderVenueLoyalty } from './venueLoyalty'
import { renderVenuePromotionsScreen } from './venuePromotions'
import { renderVenueSettingsCatalog, SETTINGS_SECTIONS, type VenueSettingsSection } from './venueSettingsCatalog'
import { renderVenueNotificationSettings } from './venueNotificationSettings'
import { renderVenueSettingsScreen, type VenueSettingsDraftState } from './venueSettings'
import { renderVenueShiftExtensionsScreen } from './venueShiftExtensions'
import { renderVenueStaffScreen, type TeamPosition } from './venueStaff'
import { renderVenueStaffScheduleScreen, type ScheduleNavigation } from './venueStaffSchedule'
import { renderVenueAccountingScreen } from './venueAccounting'
import { renderVenueAssistant } from './venueAssistant'
import { renderVenueStatsScreen } from './venueStats'
import { renderVenueSubscriptionScreen } from './venueSubscription'
import { hallOrderContextKeys, hallWorkspaceBack, hallWorkspaceHref } from './venueHallWorkspace'
import { renderVenueHall } from './venueHall'
import { renderVenueTablesScreen } from './venueTables'

import { initialScreen, startChoice } from './venueStart'
import { navIcon, railBrand, railGroup } from './venueNavigation'
import { renderVenueOverview } from './venueOverview'
import { venueContextCards } from './venueContextCards'
import './venueWorkspace.css'

export type VenueAppOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  onAccountChanged?: () => void
  registerModeExitGuard?: (guard: () => boolean) => void
  modeControls?: HTMLElement
  browser?: { name: string; startScope?: string; finish: (target?: 'security') => void; switchAccount: () => void }
}

type RouteName =
  | 'overview'
  | 'dashboard'
  | 'more'
  | 'ownership'
  | 'orders'
  | 'order'
  | 'calls'
  | 'extensions'
  | 'messages'
  | 'guest-preview'
  | 'promotions'
  | 'menu'
  | 'hall'
  | 'hall-settings'
  | 'seating-rules'
  | 'tables'
  | 'staff'
  | 'my-profile'
  | 'shifts'
  | 'accounting'
  | 'assistant'
  | 'stats'
  | 'feedback'
  | 'settings'
  | 'subscription'
  | 'bookings'
  | 'chat'
  | 'support'

type Route = {
  name: RouteName
  orderId: number | null
  threadId: number | null
  linkedBookingId?: number
  bookingVenue?: number
  homeVenue?: number
  hallVisit?: number
  hallTable?: number
  checkOrder?: number
  hallVenue?: number
  hallScroll?: number
  hallView?: 'list' | 'plan'
  hallQueue?: string
  bookingQueue?: string
  hallBooking?: number
  accountingReturn?: { venueId: number; hash: string }
  callId?: number
  callVenue?: number
  previewOrigin?: 'settings' | 'venue'
  settingsSection?: VenueSettingsSection
  previewSection?: VenueSettingsSection
  showPlacements?: boolean
  showLoyalty?: boolean
}

type NavRouteName = Exclude<RouteName, 'assistant' | 'order' | 'more' | 'hall-settings' | 'seating-rules'>

type VenueShellRefs = {
  app: HTMLDivElement
  header: HTMLElement
  title: HTMLHeadingElement
  subtitle: HTMLParagraphElement
  nav: HTMLElement
  ownerNav: HTMLElement
  homeEventBadge: HTMLSpanElement
  ownerPortfolio: HTMLElement
  moreButton: HTMLButtonElement
  moreUnreadBadge: HTMLSpanElement
  backButton: HTMLButtonElement
  accessState: HTMLParagraphElement
  venueSelect: HTMLSelectElement
  navButtons: Record<NavRouteName, HTMLButtonElement>
  messagesUnreadBadge: HTMLSpanElement
  navSections: Array<{ element: HTMLDivElement; buttons: HTMLButtonElement[] }>
  content: HTMLDivElement
  errorCard: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
}

function resolveRoute(): Route {
  const rawHash = window.location.hash.replace(/^#/, '')
  const cleaned = rawHash.startsWith('/') ? rawHash.slice(1) : rawHash
  if (!cleaned) {
    return { name: 'dashboard', orderId: null, threadId: null }
  }
  const [pathPart, queryPart = ''] = cleaned.split('?')
  const segments = pathPart.split('/').filter(Boolean)
  const route = segments[0] as RouteName | undefined
  if (
    !route ||
    ![
      'overview',
      'dashboard',
      'more',
      'ownership',
      'orders',
      'order',
      'calls',
      'extensions',
      'messages',
      'guest-preview',
      'promotions',
      'menu',
      'hall',
      'hall-settings',
      'seating-rules',
      'tables',
      'staff',
      'my-profile',
      'shifts',
      'accounting',
      'assistant',
      'stats',
      'feedback',
      'settings',
      'subscription',
      'bookings',
      'chat',
      'support'
    ].includes(route)
  ) {
    return { name: 'dashboard', orderId: null, threadId: null }
  }
  const query = new URLSearchParams(queryPart)
  const homeVenue = parsePositiveInt(query.get('homeVenue')) ?? undefined
  const checkOrder = parsePositiveInt(query.get('checkOrder')) ?? undefined
  if (route === 'order' || route === 'orders' && segments.length === 2 && parsePositiveInt(segments[1])) {
    const orderId = parsePositiveInt(segments[1])
    const venueId = parsePositiveInt(query.get('accountingVenue'))
    const shiftId = parsePositiveInt(query.get('accountingShift'))
    const accountingReturn = venueId && shiftId && orderId ? {
      venueId,
      hash: '#/accounting?' + new URLSearchParams({
        av: String(venueId), shift: String(shiftId), sale: `order:${orderId}`,
        list: query.get('list') === 'payments' ? 'payments' : 'sales', filter: query.get('filter') ?? 'all'
      })
    } : undefined
    return {
      name: 'order', orderId: orderId ?? null, threadId: null, homeVenue, checkOrder, accountingReturn,
      hallVisit: parsePositiveInt(query.get('hallVisitId')) ?? undefined,
      hallTable: parsePositiveInt(query.get('hallTableId')) ?? undefined,
      hallVenue: parsePositiveInt(query.get('hallVenue')) ?? undefined,
      hallScroll: parsePositiveInt(query.get('hallScroll')) ?? undefined,
      hallView: query.get('hallView') === 'plan' ? 'plan' : 'list',
      hallQueue: query.get('hallQueue') ?? undefined,
      hallBooking: parsePositiveInt(query.get('hallBookingId')) ?? undefined
    }
  }
  return {
    name: route,
    showLoyalty: route === 'promotions' && segments[1] === 'loyalty',
    showPlacements: route === 'promotions' && segments[1] === 'placements',
    settingsSection: route === 'settings' ? segments[1] as VenueSettingsSection : undefined,
    previewSection: SETTINGS_SECTIONS.includes(query.get('section') as VenueSettingsSection) ? query.get('section') as VenueSettingsSection : undefined,
    orderId: null,
    threadId: parsePositiveInt(query.get('threadId')) ?? null,
    linkedBookingId: parsePositiveInt(query.get('bookingId')) ?? undefined,
    bookingVenue: parsePositiveInt(query.get('bookingVenue')) ?? undefined,
    bookingQueue: query.get('queue') ?? undefined,
    homeVenue, checkOrder,
    hallVisit: parsePositiveInt(query.get('hallVisitId')) ?? undefined,
    hallTable: parsePositiveInt(query.get('hallTableId')) ?? undefined,
    hallVenue: parsePositiveInt(query.get('hallVenue')) ?? undefined,
    hallScroll: parsePositiveInt(query.get('hallScroll')) ?? undefined,
    hallView: query.get('hallView') === 'plan' ? 'plan' : 'list',
    callVenue: route === 'calls' ? parsePositiveInt(query.get('callVenue')) ?? undefined : undefined,
    callId: route === 'calls' ? parsePositiveInt(query.get('callId')) ?? undefined : undefined,
    previewOrigin:
      route === 'guest-preview' && query.get('from') === 'settings'
        ? 'settings'
        : route === 'guest-preview'
          ? 'venue'
          : undefined
  }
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

function buildVenueShell(root: HTMLDivElement, modeControls?: HTMLElement): VenueShellRefs {
  const app = el('div', { className: 'venue-shell venue-owner-shell' })
  const header = el('header', { className: 'venue-header' })
  const brand = el('div', { className: 'app-brand' })
  const title = el('h1', { text: 'Панель заведения' })
  const subtitle = el('p', { className: 'app-subtitle', text: 'Операционный режим' })
  append(brand, title, subtitle)

  const controls = el('div', { className: 'venue-controls' })
  const accessState = el('p', { className: 'venue-access-state', text: 'Загрузка доступа...' })
  const venueSelect = document.createElement('select')
  venueSelect.className = 'venue-select'
  venueSelect.hidden = true
  venueSelect.disabled = true
  venueSelect.setAttribute('aria-label', 'Выбрать заведение')
  append(controls, accessState, venueSelect)

  const nav = el('nav', { className: 'venue-nav' })
  nav.hidden = true
  nav.setAttribute('aria-label', 'Разделы заведения')
  const navButtons = {
    overview: el('button', { className: 'nav-button', text: 'Обзор' }) as HTMLButtonElement,
    accounting: el('button', { className: 'nav-button', text: 'Учёт смены' }) as HTMLButtonElement,
    dashboard: el('button', { className: 'nav-button', text: 'Сегодня' }) as HTMLButtonElement,
    ownership: el('button', { className: 'nav-button', text: 'Мои заведения' }) as HTMLButtonElement,
    orders: el('button', { className: 'nav-button', text: 'Заказы' }) as HTMLButtonElement,
    bookings: el('button', { className: 'nav-button', text: 'Брони' }) as HTMLButtonElement,
    calls: el('button', { className: 'nav-button', text: 'Вызовы' }) as HTMLButtonElement,
    extensions: el('button', { className: 'nav-button', text: 'Запросы продления' }) as HTMLButtonElement,
    messages: el('button', { className: 'nav-button', text: 'Переписки' }) as HTMLButtonElement,
    'guest-preview': el('button', {
      className: 'nav-button',
      text: 'Предпросмотр для гостя'
    }) as HTMLButtonElement,
    promotions: el('button', { className: 'nav-button', text: 'Акции' }) as HTMLButtonElement,
    menu: el('button', { className: 'nav-button', text: 'Меню и цены' }) as HTMLButtonElement,
    hall: el('button', { className: 'nav-button', text: 'Зал' }) as HTMLButtonElement,
    tables: el('button', { className: 'nav-button', text: 'Столы и QR' }) as HTMLButtonElement,
    'my-profile': el('button', { className: 'nav-button', text: 'Моя карточка' }) as HTMLButtonElement,
    staff: el('button', { className: 'nav-button', text: 'Команда' }) as HTMLButtonElement,
    shifts: el('button', { className: 'nav-button', text: 'График смен' }) as HTMLButtonElement,
    stats: el('button', { className: 'nav-button', text: 'Статистика' }) as HTMLButtonElement,
    feedback: el('button', { className: 'nav-button', text: 'Отзывы' }) as HTMLButtonElement,
    settings: el('button', { className: 'nav-button', text: 'Настройки' }) as HTMLButtonElement,
    subscription: el('button', { className: 'nav-button', text: 'Подписка' }) as HTMLButtonElement,
    chat: el('button', { className: 'nav-button', text: 'Чат персонала' }) as HTMLButtonElement,
    support: el('button', { className: 'nav-button', text: 'Поддержка' }) as HTMLButtonElement
  }
  Object.entries(navButtons).forEach(([route, button]) => {
    button.dataset.navRoute = route
  })
  const messagesUnreadBadge = el('span', {
    className: 'nav-unread-badge',
    text: ''
  }) as HTMLSpanElement
  messagesUnreadBadge.hidden = true
  messagesUnreadBadge.setAttribute('aria-hidden', 'true')
  navButtons.messages.append(' ', messagesUnreadBadge)

  const ownerPortfolio = el('div', { className: 'venue-nav-section' })
  ownerPortfolio.hidden = true
  append(ownerPortfolio, el('span', { className: 'venue-nav-section-title', text: 'Портфель' }))
  nav.appendChild(ownerPortfolio)

  const navSections = [
    {
      title: 'Работа смены',
      buttons: [
        navButtons.ownership,
        navButtons.overview,
        navButtons.dashboard,
        navButtons.accounting,
        navButtons.orders,
        navButtons.bookings,
        navButtons.hall,
        navButtons.messages,
        navButtons.calls,
        navButtons.extensions,
        navButtons.shifts
      ]
    },
    {
      title: 'Настройки',
      buttons: [
        navButtons['guest-preview'],
        navButtons.menu,
        navButtons.promotions,
        navButtons.tables,
        navButtons.staff,
        navButtons.chat,
        navButtons.settings,
        navButtons.subscription
      ]
    },
    {
      title: 'Статистика',
      buttons: [navButtons.stats, navButtons.feedback]
    },
    {
      title: 'Помощь',
      buttons: [navButtons.support]
    }
  ].map((section) => {
    const group = el('div', { className: 'venue-nav-section' }) as HTMLDivElement
    const label = el('span', { className: 'venue-nav-section-title', text: section.title })
    const actions = el('div', { className: 'venue-nav-section-actions' })
    append(actions, ...section.buttons)
    append(group, label, actions)
    nav.appendChild(group)
    return { element: group, buttons: section.buttons }
  })

  const ownerNav = el('nav', { className: 'venue-owner-nav' })
  ownerNav.setAttribute('aria-label', 'Основная навигация')
  ownerNav.hidden = true
  const homeEventBadge = el('span', { className: 'nav-unread-badge venue-home-event-badge' })
  homeEventBadge.hidden = true
  homeEventBadge.setAttribute('aria-hidden', 'true')
  navButtons.dashboard.append(homeEventBadge)
  const moreButton = el('button', { className: 'nav-button', text: 'Разделы' })
  moreButton.dataset.navRoute = 'more'
  const moreUnreadBadge = el('span', { className: 'nav-unread-badge' })
  moreUnreadBadge.hidden = true
  moreUnreadBadge.setAttribute('aria-hidden', 'true')
  moreButton.append(' ', moreUnreadBadge)
  const backButton = el('button', { className: 'venue-owner-back button-secondary', text: '← Назад' })
  backButton.hidden = true

  const errorCard = el('div', { className: 'error-card venue-error' }) as HTMLDivElement
  errorCard.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(errorCard, errorTitle, errorMessage, errorActions, errorDetails)

  const content = el('div', { className: 'container venue-content' })
  append(header, brand, controls, nav)
  if (modeControls) header.append(modeControls)
  append(app, header, errorCard, backButton, content, ownerNav)
  root.replaceChildren(app)

  return {
    app,
    header,
    title,
    subtitle,
    nav,
    ownerNav,
    homeEventBadge,
    ownerPortfolio,
    moreButton,
    moreUnreadBadge,
    backButton,
    accessState,
    venueSelect,
    navButtons,
    messagesUnreadBadge,
    navSections,
    content,
    errorCard,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails
  }
}

function updateNav(navButtons: Record<NavRouteName, HTMLButtonElement>, active: RouteName) {
  Object.entries(navButtons).forEach(([key, button]) => {
    button.dataset.active = String(key === active)
    if (key === active) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  })
}

function maskErrorActions(presentation: ReturnType<typeof presentApiError>, retry: () => void): ApiErrorAction[] {
  if (presentation.actions.length) {
    return presentation.actions.map((action) => {
      if (action.label === 'Повторить') {
        return { ...action, onClick: retry }
      }
      return action
    })
  }
  return [{ label: 'Повторить', kind: 'primary' as const, onClick: retry }]
}

function venueRoleLabel(role: VenueAccessDto['role']) {
  switch (role) {
    case 'OWNER':
      return 'владелец'
    case 'MANAGER':
      return 'управляющий'
    case 'STAFF':
      return 'сотрудник'
    default:
      return role
  }
}

function venueSelectorLabel(venue: VenueAccessDto): string {
  const base = venue.venueName?.trim() || `Заведение #${venue.venueId}`
  const meta = [venue.venueCity?.trim(), venueStatusLabel(venue.venueStatus)].filter(Boolean)
  return meta.length ? `${base} · ${meta.join(' · ')}` : base
}

function venueStatusLabel(status?: string | null): string | null {
  if (!status) return null
  switch (status.trim().toUpperCase()) {
    case 'PUBLISHED':
      return 'Опубликовано'
    case 'HIDDEN':
      return 'Скрыто'
    case 'DRAFT':
      return 'Черновик'
    case 'PAUSED':
      return 'На паузе'
    case 'SUSPENDED':
      return 'Заблокировано'
    case 'ARCHIVED':
      return 'Архив'
    case 'DELETED':
      return 'Удалено'
    default:
      return status
  }
}

export function mountVenueApp(options: VenueAppOptions) {
  const { root, backendUrl } = options
  if (!root) return () => undefined
  // Resolve an empty entry only after /me has selected and authorised the venue.
  const defaultEntry = () => !location.hash || location.hash === '#' || location.hash === '#/' ||
    location.hash.startsWith('#tgWebApp')
  let startPending = defaultEntry()
  let overviewHash = '#/overview'
  let overviewPosition = 0
  const overviewTarget = () => overviewHash
  const startForSelection = () => '#/' + initialScreen(selectedAccess(), options.browser?.startScope)
  const isDebug = isDebugEnabled()
  let sameAccount = captureTelegramAccount()
  const refs = buildVenueShell(root, options.modeControls)
  const desktop = window.matchMedia('(min-width: 1100px)')
  const brand = railBrand()
  const serviceGroup = railGroup('Обслуживание')
  const manageGroup = railGroup('Управление')
  const managedWork = hasStaffRecord()
  const accountMenu = el('details', { className: 'work-account' })
  const accountName = el('summary')
  const endLabel = options.browser ? accountControls.personal : accountControls.endTelegram
  const endHelp = options.browser
    ? 'Работа здесь завершится, личный кабинет останется открыт. Для работы снова подтвердите вход. Кассовая смена не закроется.'
    : 'Работа в этом окне завершится. Вход на сайте сохранится. Кассовая смена не закроется. Для работы заново откройте Mini App из бота.'
  const end = el('button', { className: 'button-secondary', text: endLabel })
  end.type = 'button'
  end.onclick = () => void finishStaffSession()
  append(accountMenu, accountName, el('p', { text: endHelp }), end)
  const exitBrowser = () => {
    if (!sameAccount()) return handleStaffAccountChange()
    if (canExitWork()) options.browser?.switchAccount()
  }
  if (options.browser) {
    const lock = el('button', { className: 'button-secondary', text: accountControls.logout })
    lock.type = 'button'
    lock.onclick = exitBrowser
    append(accountMenu, el('p', { text: browserExitHelp }), lock)
  }
  accountMenu.hidden = true
  refs.header.after(accountMenu)
  let disposeStaffSurface = beginStaffSurface(managedWork)
  const connectionNotice = el('p', { className: 'venue-staff-session-notice' })
  connectionNotice.setAttribute('role', 'status')
  connectionNotice.hidden = true
  // A personal cookie can outlive a venue grant. During revalidation only show the notice.
  refs.app.before(connectionNotice)
  let browserPause = 0
  let recoveryPending = false
  let recoveryRunning = false
  let recoveryTimer: number | undefined
  let logoutInProgress = false

  let disposed = false
  let dutyPanel: ReturnType<typeof mountVenueDuty>
  let dutyMessage = ''
  const dutyRoot = el('section', { className: 'venue-duty' })
  dutyRoot.setAttribute('aria-label', 'Личная смена')
  dutyRoot.hidden = true
  refs.content.before(dutyRoot)
  let accessAbort: AbortController | null = null
  let conversationUnreadAbort: AbortController | null = null
  let accessList: VenueAccessDto[] = []
  let selectedVenueId: number | null = null
  let currentRole: VenueAccessDto['role'] | null = null
  let currentPermissions: string[] = []
  let currentUserId: number | null = null
  let unavailableVenueRequested = false
  const queuePositions = new Map<string, QueuePosition>()
  const homePositions = new Map<string, NonNullable<Parameters<typeof renderVenueDashboardScreen>[0]['position']>>()
  let eventMonitor: VenueMonitor | null = null
  let unsubscribeEvents: (() => void) | undefined
  let eventSummary: { badge: string; description: string } | null = null
  let eventMonitorKey = ''
  let publicationPending: number | undefined
  const showPublication = (venue: VenueAccessDto, status: string | null) => {
    venue.venueStatus = status
    const option = refs.venueSelect.selectedOptions[0]
    if (option?.value === String(venue.venueId)) option.text = venueSelectorLabel(venue)
    updateAccessState()
  }
  let deniedEventScope = ''
  let contextEpoch = 0
  const revokedContexts = new Set<string>()
  const accessContextKey = (userId: number, access: VenueAccessDto) =>
    JSON.stringify([userId, access.venueId, access.role, [...access.permissions].sort(), access.teamScheduleModuleEnabled, dutyKey(access.duty)])
  const eventRoot = el('div', { className: 'venue-event-root' })
  refs.content.before(eventRoot)
  const paintHomeEventBadge = () => {
    const summary = currentRoute.name === 'dashboard' ? null : eventSummary
    refs.homeEventBadge.hidden = !summary?.badge
    refs.homeEventBadge.textContent = summary?.badge ?? ''
    if (summary) refs.navButtons.dashboard.setAttribute('aria-description', summary.description)
    else refs.navButtons.dashboard.removeAttribute('aria-description')
  }
  const orderBadge = el('span', { className: 'nav-unread-badge' })
  const callBadge = el('span', { className: 'nav-unread-badge' })
  const menuCallBadge = el('span', { className: 'nav-unread-badge' })
  for (const badge of [orderBadge, callBadge, menuCallBadge]) {
    badge.hidden = true
    badge.setAttribute('aria-hidden', 'true')
  }
  refs.navButtons.orders.append(orderBadge)
  refs.navButtons.calls.append(callBadge)
  const paintQueueBadges = (orders = '', calls = '') => {
    for (const [badge, text, label] of [
      [orderBadge, orders, 'Новые отправки'], [callBadge, calls, 'Новые вызовы'], [menuCallBadge, calls, 'Новые вызовы']
    ] as const) {
      badge.textContent = text
      badge.hidden = !text
      if (text) badge.parentElement?.setAttribute('aria-description', text === '?' ? 'Данные неполные' : label + ': ' + text)
      else badge.parentElement?.removeAttribute('aria-description')
    }
  }
  const disposeEventMonitor = () => {
    paintQueueBadges()
    unsubscribeEvents?.()
    unsubscribeEvents = undefined
    eventMonitor?.dispose()
    eventMonitor = null
    eventSummary = null
    paintHomeEventBadge()
  }
  const syncEventMonitor = () => {
    const access = accessList.find(item => item.venueId === selectedVenueId)
    const key = access && currentUserId && access.duty?.canRead !== false && access.permissions.includes('ORDER_QUEUE_VIEW')
      ? accessContextKey(currentUserId, access) : ''
    if (key === eventMonitorKey) return
    disposeEventMonitor(); eventMonitorKey = key; eventRoot.replaceChildren()
    refs.app.classList.toggle('venue-has-alerts', Boolean(key && key !== deniedEventScope))
    if (key && key === deniedEventScope) {
      const message = el('p', { text: 'Оповещения остановлены: доступ изменился или потерян. Обновите доступ перед продолжением.' })
      const retry = el('button', { text: 'Обновить доступ к оповещениям' })
      retry.onclick = () => { revokedContexts.clear(); deniedEventScope = ''; eventMonitorKey = ''; void loadAccess() }
      eventRoot.append(message, retry)
      return
    }
    if (key && access && currentUserId) {
      eventMonitor = mountVenueEventMonitor({
        root: eventRoot, backendUrl, isDebug, access, userId: currentUserId,
        onAccessChanged: reason => {
          if (reason === 'changed' || !sameAccount()) { revalidateVenueAccess(); return }
          deniedEventScope = key; revokedContexts.add(key)
          invalidateVenueContext()
          void loadAccess()
        }
      })
      eventMonitor.setCompact(true)
      unsubscribeEvents = eventMonitor.subscribe((snapshot, stale) => {
        if (!stale && snapshot?.venueStatus && publicationPending === snapshot.venueId &&
            selectedVenueId === snapshot.venueId && eventMonitorKey === key && sameAccount()) {
          const venue = selectedAccess()
          publicationPending = undefined
          if (venue) {
            showPublication(venue, snapshot.venueStatus)
            // The unknown-state dashboard has no operational controls. Remount
            // that screen only, after the monitor has finished notifying listeners.
            const route = currentRoute
            if (route.name === 'dashboard') queueMicrotask(() => {
              if (!disposed && currentRoute === route && selectedAccess() === venue && sameAccount()) render()
            })
          }
        }
        if (snapshot?.duty && !stale && eventMonitorKey === key && access.venueId === selectedVenueId &&
          dutyKey(snapshot.duty) === dutyKey(access.duty)) {
          access.duty = snapshot.duty
          currentSchedule?.controller.updateDuty(snapshot.duty)
          dutyPanel?.refresh(snapshot.duty)
        }
        if (hasStaffCredential() && stale) markRecovery()
        else if (hasStaffCredential() && snapshot && recoveryPending && isStaffForeground()) void recoverWork()
        if (access.duty?.alerts === false) {
          paintQueueBadges()
          eventSummary = null
        } else if (!snapshot || stale) {
          paintQueueBadges()
          eventSummary = { badge: '?', description: 'События всего заведения: данные пока недоступны' }
        } else {
          const countLabel = (count: number) => snapshot.attentionComplete
            ? count ? String(count) : ''
            : count ? '≥' + count : '?'
          paintQueueBadges(
            countLabel(snapshot.attention.filter(event => ['ORDER_CREATED', 'BATCH_ADDED', 'ORDER_SEND_UNKNOWN'].includes(event.kind)).length),
            countLabel(snapshot.attention.filter(event => event.kind === 'STAFF_CALL_CREATED').length)
          )
          const count = snapshot.attentionComplete ? snapshot.attention.length : snapshot.attentionTotalAtLeast
          eventSummary = snapshot.attentionComplete
            ? { badge: count ? (count > 99 ? '99+' : String(count)) : '', description: `Ожидают действия во всём заведении: ${count}` }
            : { badge: count ? `≥${count}` : '?', description: `Неполные данные о событиях всего заведения. Известно: ${count}` }
        }
        paintHomeEventBadge()
      })
    }
  }
  let canLeaveScreen: ((url?: string) => boolean) | null = null
  let renderedUrl = window.location.href
  let approvedMenuExit: string | undefined
  type SettingsDraft = {
    key: string
    venueId: number
    role: VenueAccessDto['role']
    userId: number | null
    section?: VenueSettingsSection
    root: HTMLDivElement
    state: VenueSettingsDraftState
    guard: () => boolean
    dispose: () => void
  }
  // Keep the actual editor (including raw/invalid input and pending explicit saves) in this
  // app session only. Identity includes permission scope; never reuse it across access changes.
  const drafts = new Map<string, SettingsDraft>()
  let currentSettings: SettingsDraft | null = null
  type ScheduleSession = { key: string; venueId: number; root: HTMLDivElement; controller: ScheduleNavigation; dispose: () => void }
  const scheduleSessions = new Map<string, ScheduleSession>()
  type PhotoSession = { key: string; venueId: number; route: 'staff' | 'my-profile'; root: HTMLElement; controller: StaffPhotoNavigation; dispose: () => void }
  const photoSessions = new Map<string, PhotoSession>()
  let currentPhotos: PhotoSession | null = null
  const teamReads = new WeakMap<HTMLElement, (data: DutyDetails) => void>()
  const photoKey = (access: VenueAccessDto, route: string) => JSON.stringify([currentUserId, access.venueId, access.role, [...access.permissions].sort(), access.teamScheduleModuleEnabled, route])
  let currentSchedule: ScheduleSession | null = null
  let teamPosition: TeamPosition | undefined
  function positionFor(access: VenueAccessDto) {
    const key = photoKey(access, 'staff')
    if (teamPosition?.key !== key) teamPosition = { key, query: '', filter: 'all' }
    return teamPosition
  }
  let planningKey: string | undefined
  let pendingAssignment: { key: string; id: number; version: string } | undefined
  const scheduleKey = (access: VenueAccessDto) => JSON.stringify([
    currentUserId, access.venueId, access.role, [...access.permissions].sort(), access.teamScheduleModuleEnabled, isShiftManager(access)
  ])
  const draftNotice = el('section', { className: 'card venue-draft-notice' })
  draftNotice.setAttribute('aria-label', 'Несохранённые черновики')
  draftNotice.hidden = true
  refs.content.before(draftNotice)
  let draftNoticeContent = ''
  const needsRetention = (draft: SettingsDraft) => draft.state.hasFormDraft() || draft.state.hasPendingMedia() || draft.state.isSaving()
  const canExitWork = () => {
    const guards = new Set<() => boolean>([
      ...[...drafts.values(), ...(currentSettings ? [currentSettings] : [])].map(draft => draft.guard),
      ...[...scheduleSessions.values(), ...(currentSchedule ? [currentSchedule] : [])].map(session => session.controller.guard),
      ...[...photoSessions.values(), ...(currentPhotos ? [currentPhotos] : [])].map(session => session.controller.guard),
      ...(canLeaveScreen ? [canLeaveScreen] : [])
    ])
    return [...guards].every(guard => guard())
  }
  options.registerModeExitGuard?.(canExitWork)
  const updateDraftNotice = () => {
    if (disposed) return
    for (const [key, session] of photoSessions) {
      if (!session.controller.hasPending()) { photoSessions.delete(key); session.dispose() }
    }
    for (const [key, session] of scheduleSessions) {
      if (!session.controller.hasUnsavedChanges() && !session.controller.isSaving()) {
        scheduleSessions.delete(key)
        session.dispose()
      }
    }
    for (const [key, draft] of drafts) {
      if (!needsRetention(draft)) { drafts.delete(key); draft.dispose() }
    }
    const relevant = [...drafts.values(), ...(currentSettings?.state.hasFormDraft() ? [currentSettings] : [])]
      .filter((draft) => draft.venueId === selectedVenueId && draft.role === currentRole && draft.userId === currentUserId)
    const retainedSchedules = [...scheduleSessions.values()].filter((draft) => draft.venueId === selectedVenueId && draft.controller.hasUnsavedChanges())
    const retainedPhotos = [...photoSessions.values()].filter((session) => session.venueId === selectedVenueId && session.controller.hasPending())
    const settingsLinks = relevant.filter(draft => draft !== currentSettings).map(draft => ({
      title: draft.root.querySelector('h2')?.textContent ?? 'Настройки',
      href: `#/settings${draft.section ? `/${draft.section}` : ''}`
    }))
    const visible = relevant.length > 0 || retainedSchedules.length > 0 || retainedPhotos.length > 0
    const nextContent = JSON.stringify([visible, retainedSchedules.length, retainedPhotos.map(session => session.route), settingsLinks])
    if (nextContent === draftNoticeContent) return
    draftNoticeContent = nextContent
    draftNotice.hidden = !visible
    draftNotice.replaceChildren()
    if (!visible) return
    for (const session of retainedPhotos) {
      const link = el('a', { text: session.route === 'staff' ? 'Вернуться к карточке сотрудника' : 'Вернуться к фотографии сотрудника' }); link.href = `#/${session.route}`
      append(draftNotice, el('p', { text: 'Выбранное фото и незавершённая операция сохранены в памяти этого окна. После возврата проверьте состояние.' }), link)
    }
    append(draftNotice, el('p', { text: 'Есть несохранённый черновик. Он хранится только в памяти этого окна. При закрытии или перезагрузке данные могут потеряться. На сервер они попадут только после нажатия «Сохранить».' }))
    for (const draft of retainedSchedules) {
      const link = el('a', { text: 'Вернуться к черновику смены' })
      link.href = '#/shifts'
      draftNotice.appendChild(link)
    }
    for (const { title, href } of settingsLinks) {
      const link = el('a', { text: `Вернуться к черновику: ${title}` })
      link.href = href
      draftNotice.appendChild(link)
    }
  }
  // TS's bundled DOM lib predates Navigation API. Only cancellation and committed-entry
  // notifications are used; canIntercept is deliberately not treated as cancelable.
  type NavigationEvent = Event & {
    destination: { sameDocument: boolean; url: string; key?: string }
    navigationType: string
    canIntercept: boolean
    intercept: (options: { focusReset: 'manual'; scroll: 'manual'; handler: () => Promise<void> }) => void
  }
  type VenueNavigation = EventTarget & {
    currentEntry?: { key: string }
    traverseTo: (key: string) => { committed: Promise<unknown>; finished: Promise<unknown> }
  }
  const navigation = (window as Window & { navigation?: VenueNavigation }).navigation
  let conversationUnreadCount = 0

  const setConversationUnreadCount = (value: number) => {
    const count = Number.isSafeInteger(value) && value > 0 ? value : 0
    conversationUnreadCount = count
    const messageLink = refs.content.querySelector<HTMLElement>('[data-owner-messages]')
    if (messageLink) messageLink.setAttribute('aria-label', count > 0 ? `Сообщения, непрочитанных: ${count}` : 'Сообщения')
    let badge = messageLink?.querySelector<HTMLElement>('.nav-unread-badge')
    if (messageLink && !badge) {
      badge = el('span', { className: 'nav-unread-badge' })
      messageLink.appendChild(badge)
    }
    if (badge) { badge.hidden = count === 0; badge.textContent = count > 99 ? '99+' : String(count) }
    refs.moreUnreadBadge.hidden = count === 0
    refs.moreUnreadBadge.textContent = count > 99 ? '99+' : String(count)
    refs.moreButton.setAttribute('aria-label', 'Разделы')
    if (count > 0) refs.moreButton.setAttribute('aria-description', `Непрочитанных сообщений: ${count}`)
    else refs.moreButton.removeAttribute('aria-description')
    refs.messagesUnreadBadge.hidden = count === 0
    refs.messagesUnreadBadge.textContent = count > 99 ? '99+' : String(count)
    refs.navButtons.messages.dataset.unreadCount = String(count)
    refs.navButtons.messages.setAttribute(
      'aria-label',
      count > 0 ? `Переписки, непрочитанных: ${count}` : 'Переписки'
    )
  }

  const updateAccessState = () => {
    refs.accessState.removeAttribute('role')
    const access = accessList.find((item) => item.venueId === selectedVenueId)
    const hasVenue = Boolean(access && currentRole)
    refs.title.textContent = hasVenue ? access?.venueName?.trim() || `Заведение #${selectedVenueId}` : 'Панель заведения'
    refs.subtitle.textContent = hasVenue
      ? [access?.venueCity?.trim(), venueStatusLabel(access?.venueStatus) || 'Статус не указан'].filter(Boolean).join(' · ')
      : 'Операционный режим'
    accountMenu.open = false
    accountMenu.hidden = !hasVenue || !hasStaffCredential() || isStaffMonitorOnly()
    // Display only. The role and actor have already been verified by /venue/me.
    const context = getTelegramContext()
    const user = context.webApp?.initDataUnsafe?.user
    const firstName = user?.id === (context.telegramSubject ?? context.telegramUserId) && context.telegramUserId === currentUserId && typeof user?.first_name === 'string' ? user.first_name.trim() : ''
    const actor = options.browser?.name ?? accountLabel(firstName)
    const place = options.browser ? 'Работа на сайте' : 'Работа в Mini App'
    accountName.textContent = accountMenu.hidden ? '' : [actor, place].join(' · ')
    refs.ownerNav.hidden = !hasVenue
    refs.app.dataset.venueRole = currentRole ?? ''
    refs.ownerPortfolio.hidden = !hasVenue
    if (hasVenue) refs.ownerPortfolio.appendChild(refs.navButtons.ownership)
    syncDesktopNav()
    if (selectedVenueId && currentRole) {
      refs.accessState.replaceChildren(el('span', { className: 'venue-role-prefix', text: 'Роль: ' }), venueRoleLabel(currentRole))
      refs.accessState.dataset.homeLocation = [access?.venueCity?.trim(),
        access?.venueStatus?.toUpperCase() === 'PUBLISHED' ? null : venueStatusLabel(access?.venueStatus)
      ].filter(Boolean).join(' · ')
    } else {
      refs.accessState.replaceChildren()
      delete refs.accessState.dataset.homeLocation
    }
  }

  const clearAccessError = () => {
    refs.errorCard.hidden = true
    refs.errorActions.replaceChildren()
    refs.errorDetails.replaceChildren()
  }

  const showAccessError = (error: ApiErrorInfo) => {
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.errorCard.hidden = false
    refs.errorCard.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    renderErrorActions(refs.errorActions, maskErrorActions(presentation, () => void loadAccess()))
    renderErrorDetails(refs.errorDetails, error, { isDebug })
  }

  const settingsDraftKey = (access: VenueAccessDto, section?: VenueSettingsSection) =>
    JSON.stringify([currentUserId, access.venueId, access.role, [...access.permissions].sort(), section ?? 'all',
      (!section || section === 'team') && isShiftManager(access)])

  const releaseScreen = () => {
    if (currentSchedule) {
      const session = currentSchedule
      const access = accessList.find((item) => item.venueId === session.venueId)
      if (access && session.key === scheduleKey(access) && (session.controller.hasUnsavedChanges() || session.controller.isSaving())) {
        scheduleSessions.set(session.key, session)
        currentDispose = null
      }
      currentSchedule = null
    }
    if (currentPhotos) {
      const session = currentPhotos
      const access = accessList.find((item) => item.venueId === session.venueId)
      if (access && session.key === photoKey(access, session.route) && session.controller.hasPending()) {
        photoSessions.set(session.key, session)
        currentDispose = null
      }
      currentPhotos = null
    }
    const retainedAccess = currentSettings && accessList.find((item) => item.venueId === currentSettings?.venueId)
    if (currentSettings && retainedAccess && currentSettings.key === settingsDraftKey(retainedAccess, currentSettings.section) && needsRetention(currentSettings)) {
      drafts.set(currentSettings.key, currentSettings)
    } else currentDispose?.()
    currentSettings = null
    canLeaveScreen = null
    currentDispose = null
  }

  const invalidateVenueContext = (warn = true, draftsPolicy: 'discard' | 'revalidate' = 'discard') => {
    contextEpoch++
    pendingAssignment = undefined
    teamPosition = undefined
    planningKey = undefined
    dutyPanel?.dispose()
    dutyPanel = undefined
    accessAbort?.abort(); accessAbort = null
    conversationUnreadAbort?.abort(); conversationUnreadAbort = null
    disposeEventMonitor(); eventMonitorKey = ''
    // Detach editors while /me is pending. Only exact user, venue and permission matches can reopen.
    if (draftsPolicy === 'revalidate' && currentUserId && sameAccount() && !logoutInProgress) {
      releaseScreen()
    } else {
      currentDispose?.(); currentDispose = null
      const privateDisposables = new Set([
        ...[...drafts.values(), ...(currentSettings ? [currentSettings] : [])].map(draft => draft.dispose),
        ...[...scheduleSessions.values(), ...(currentSchedule ? [currentSchedule] : [])].map(session => session.dispose),
        ...[...photoSessions.values(), ...(currentPhotos ? [currentPhotos] : [])].map(session => session.dispose)
      ])
      privateDisposables.forEach(dispose => dispose())
      drafts.clear(); scheduleSessions.clear(); photoSessions.clear()
    }
    for (const position of queuePositions.values()) {
      try { sessionStorage.removeItem(position.storageKey) } catch { /* Memory only. */ }
    }
    queuePositions.clear()
    homePositions.clear()
    publicationPending = undefined
    currentSettings = null; currentSchedule = null; currentPhotos = null; canLeaveScreen = null
    overviewHash = '#/overview'; overviewPosition = 0
    accessList = []; selectedVenueId = null; currentUserId = null; currentRole = null; currentPermissions = []
    refs.content.replaceChildren()
    refs.content.inert = false
    recoveryPending = false
    connectionNotice.hidden = true
    refs.app.hidden = false
    setStaffRecoveryRequired(false)
    draftNotice.replaceChildren(); draftNotice.hidden = true; draftNoticeContent = ''
    refs.venueSelect.replaceChildren(); refs.venueSelect.disabled = true; refs.venueSelect.hidden = true
    refs.app.classList.remove('venue-has-alerts')
    clearAccessError(); refs.errorTitle.textContent = ''; refs.errorMessage.textContent = ''
    eventRoot.replaceChildren()
    if (warn) {
      const message = el('p', { text: 'Оповещения остановлены: доступ изменился или потерян. Обновите доступ перед продолжением.' })
      message.setAttribute('role', 'status')
      const retry = el('button', { text: 'Обновить доступ к оповещениям' })
      retry.onclick = () => { revokedContexts.clear(); deniedEventScope = ''; void loadAccess() }
      eventRoot.append(message, retry)
    }
    setConversationUnreadCount(0); updateAccessState(); updateNavVisibility()
  }

  const pruneDrafts = () => {
    for (const [key, draft] of drafts) {
      const access = accessList.find((item) => item.venueId === draft.venueId)
      if (!access || key !== settingsDraftKey(access, draft.section)) { drafts.delete(key); draft.dispose() }
    }
    for (const [key, session] of scheduleSessions) {
      const access = accessList.find((item) => item.venueId === session.venueId)
      if (!access || key !== scheduleKey(access)) { scheduleSessions.delete(key); session.dispose() }
    }
    for (const [key, session] of photoSessions) {
      const access = accessList.find((item) => item.venueId === session.venueId)
      if (!access || key !== photoKey(access, session.route)) { photoSessions.delete(key); session.dispose() }
    }
  }

  const revalidateVenueAccess = () => {
    invalidateVenueContext(false, 'revalidate')
    void loadAccess()
  }

  const loadAccess = async () => {
    if (disposed) return
    const requestActor = browserActor() ?? getTelegramContext().telegramUserId
    const account = captureTelegramAccount()
    if (!sameAccount()) {
      // Only standalone legacy Venue can revalidate in place. Home owns its mode grants.
      if (managedWork || options.onAccountChanged || !requestActor || !account() || hasStaffRecord()) {
        handleStaffAccountChange()
        return
      }
      invalidateVenueContext(false)
      // Keep the explicit access refresh screen, never reopen another actor's operational
      // route (e.g. menu can automatically POST a bootstrap for the next venue).
      if (window.location.hash !== '#/ownership') {
        window.history.replaceState(window.history.state, '', '#/dashboard')
        renderedUrl = window.location.href
      }
      disposeStaffSurface()
      disposeStaffSurface = beginStaffSurface(false)
      sameAccount = account
    }
    accessAbort?.abort()
    const controller = new AbortController()
    const epoch = contextEpoch
    const deps = scopedApiDeps(isDebug, () => !disposed && !controller.signal.aborted && contextEpoch === epoch && account())
    accessAbort = controller
    clearAccessError()
    if (currentRole === null) refs.content.replaceChildren()
    refs.accessState.textContent = 'Загрузка доступа...'
    refs.accessState.setAttribute('role', 'status')
    refs.venueSelect.disabled = true
    refs.venueSelect.replaceChildren()
    const result = await venueGetMe(backendUrl, deps, controller.signal)
    if (disposed || accessAbort !== controller || contextEpoch !== epoch) return
    accessAbort = null
    if (!account() || (result.ok && (!deps.hasCurrentToken() || (requestActor != null && result.data.userId !== requestActor)))) {
      if (!account() && options.onAccountChanged) { handleStaffAccountChange(); return }
      if (result.ok && result.data.userId !== requestActor) deps.clearSession(undefined, 'venue')
      invalidateVenueContext(false)
      refs.accessState.textContent = 'Аккаунт изменился. Обновите доступ или откройте Mini App заново.'
      const retry = el('button', { text: 'Обновить доступ' })
      retry.onclick = () => void loadAccess()
      refs.content.append(retry)
      return
    }
    const params = new URLSearchParams(window.location.search)
    const ownerHandoff = params.get('from') === 'venue-application'
    if (!result.ok) {
      if (hasStaffCredential() && (result.error.status === 0 && result.error.code !== REQUEST_ABORTED_CODE ||
          result.error.status >= 500 || result.error.status === 429)) {
        markRecovery()
        refs.accessState.textContent = 'Восстанавливаем доступ…'
        scheduleRecovery()
        return
      }
      if (ownerHandoff && result.error.status === 403) {
        returnToGuestApplication()
        return
      }
      if (result.error.code === REQUEST_ABORTED_CODE) {
        return
      }
      const normalized = normalizeErrorCode(result.error)
      if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) deps.clearSession(undefined, 'venue')
      invalidateVenueContext(currentRole !== null || eventRoot.hasChildNodes())
      showAccessError(result.error)
      return
    }
    if (!managedWork && hasStaffRecord()) {
      // Authentication established a working session. Its lifecycle requires a fresh mount.
      handleStaffAccountChange()
      return
    }
    if (result.data.venues.length && getStoredSession()?.staffSessionSupported && !hasStaffCredential()) {
      invalidateVenueContext(false)
      showAccessError({ status: 401, code: ApiErrorCodes.INITDATA_INVALID })
      return
    }
    clearAccessError()
    if (recoveryPending) {
      recoveryPending = false
      refs.app.hidden = false
      refs.content.inert = false
      setStaffRecoveryRequired(false)
      connectionNotice.hidden = true
    }
    sameAccount = account
    accessList = result.data.venues.filter(access => !revokedContexts.has(accessContextKey(result.data.userId, access)))
    currentUserId = result.data.userId
    pruneDrafts()
    const telegramContext = getTelegramContext()
    if (ownerHandoff && !accessList.some(venue => venue.role === 'OWNER' && String(venue.venueId) === params.get('venueId'))) {
      returnToGuestApplication()
      return
    }
    const requestedVenueId = parsePositiveInt(params.get('venueId')) ?? parsePositiveInt(telegramContext.startParam)
    unavailableVenueRequested = requestedVenueId !== null && !accessList.some(access => access.venueId === requestedVenueId)
    selectedVenueId = null
    if (requestedVenueId && accessList.some((venue) => venue.venueId === requestedVenueId)) {
      selectedVenueId = requestedVenueId
    } else if (accessList.length && !(unavailableVenueRequested && (options.browser || accessList.some(venue => venue.duty)))) {
      selectedVenueId = accessList[0].venueId
    }
    refs.venueSelect.replaceChildren()
    if (!selectedVenueId && accessList.length) refs.venueSelect.add(new Option('Выберите заведение', ''))
    accessList.forEach((venue) => {
      const option = new Option(venueSelectorLabel(venue), String(venue.venueId))
      refs.venueSelect.appendChild(option)
    })
    if (selectedVenueId) {
      refs.venueSelect.value = String(selectedVenueId)
    }
    refs.venueSelect.hidden = refs.venueSelect.length <= 1
    refs.venueSelect.disabled = refs.venueSelect.length <= 1
    updateAccessFromSelection()
    if (selectedVenueId) {
      if (startPending && defaultEntry()) history.replaceState(history.state, '', startForSelection())
      startPending = false
      persistSelectedVenue()
    }
    render()
    notifyRouteChange()
  }

  function markRecovery() {
    if (!hasStaffCredential() || logoutInProgress) return
    recoveryPending = true
    dutyPanel?.pause()
    if (options.browser || selectedAccess()?.duty?.mode === 'SHIFT') refs.app.hidden = true
    setStaffRecoveryRequired(true)
    refs.content.inert = true
    connectionNotice.textContent = navigator.onLine ? 'Восстанавливаем связь…' : 'Нет связи. Обновим данные автоматически.'
    connectionNotice.hidden = false
  }

  function scheduleRecovery() {
    window.clearTimeout(recoveryTimer)
    if (!disposed && isStaffForeground() && hasStaffCredential()) recoveryTimer = window.setTimeout(() => void recoverWork(), 3000)
  }

  async function recoverWork() {
    if (disposed || recoveryRunning || !hasStaffCredential() || !isStaffForeground() || logoutInProgress) return
    if (!currentUserId) { if (!accessAbort) void loadAccess(); return }
    if (!sameAccount()) { invalidateVenueContext(); void loadAccess(); return }
    recoveryRunning = true
    const started = browserPause
    const epoch = contextEpoch
    const actor = currentUserId
    const venue = selectedVenueId
    const access = accessList.find(item => item.venueId === venue)
    const account = captureTelegramAccount()
    const current = () => !disposed && contextEpoch === epoch && sameAccount() && account() &&
      started === browserPause && currentUserId === actor && selectedVenueId === venue && isStaffForeground()
    const deps = scopedApiDeps(isDebug, current)
    try {
      const result = await venueGetMe(backendUrl, deps)
      if (!current()) return
      if (!result.ok) {
        if ([401, 403].includes(result.error.status)) {
          invalidateVenueContext()
          showAccessError(result.error)
        } else { markRecovery(); scheduleRecovery() }
        return
      }
      const next = result.data.venues.find(item => item.venueId === venue)
      if (!deps.hasCurrentToken() || result.data.userId !== actor || !access || !next) {
        invalidateVenueContext()
        void loadAccess()
        return
      }
      if (accessContextKey(actor, access) !== accessContextKey(actor, next)) {
        // This recovery response can already revoke a draft before the subsequent refresh.
        accessList = result.data.venues
        pruneDrafts()
        revalidateVenueAccess()
        return
      }
      access.duty = next.duty
      currentSchedule?.controller.updateDuty(next.duty, recoveryPending)
      if (!recoveryPending && next.duty) dutyPanel?.refresh(next.duty)
      if (recoveryPending) {
        const synced = await recoverVenueViews()
        if (!current()) return
        if (!synced) { markRecovery(); scheduleRecovery(); return }
        recoveryPending = false
        refs.app.hidden = false
        dutyPanel?.refresh(next.duty)
        setStaffRecoveryRequired(false)
        refs.content.inert = false
        connectionNotice.hidden = true
        if (isStaffMonitorOnly()) showMonitorOnly()
        else void refreshConversationUnreadCount()
      }
    } catch {
      if (current()) { markRecovery(); scheduleRecovery() }
    } finally {
      recoveryRunning = false
      if (!disposed && started !== browserPause && recoveryPending) scheduleRecovery()
    }
  }

  function handleStaffAccountChange() {
    if (disposed) return
    invalidateVenueContext(false)
    if (options.onAccountChanged) { options.onAccountChanged(); return }
    connectionNotice.hidden = true
    showAccessError({ status: 401, code: ApiErrorCodes.UNAUTHORIZED, message: 'Аккаунт изменился.' })
    refs.errorTitle.textContent = 'Аккаунт изменился'
  }

  const pauseBrowserWork = () => {
    if (disposed || logoutInProgress || !hasStaffCredential()) return
    browserPause++
    accessAbort?.abort()
    accessAbort = null
    markRecovery()
  }

  const workLifecycle = () => {
    if (logoutInProgress) return
    if (!sameAccount()) { handleStaffAccountChange(); return }
    if (!hasStaffCredential()) return
    if ((options.browser || selectedAccess()?.duty?.mode === 'SHIFT') && !isStaffForeground()) pauseBrowserWork()
    else if (!isStaffForeground()) markRecovery()
    else if (recoveryPending) void recoverWork()
  }

  async function finishStaffSession(target?: 'security') {
    if (logoutInProgress || disposed) return
    if (!sameAccount()) { handleStaffAccountChange(); return }
    if (!hasStaffRecord() || !canExitWork()) return
    logoutInProgress = true
    setStaffRecoveryRequired(true)
    refs.content.inert = true
    connectionNotice.textContent = 'Завершаем рабочую сессию…'
    connectionNotice.hidden = false
    const account = captureTelegramAccount()
    const request = endStaffSession()
    invalidateVenueContext(false)
    const result = await request
    logoutInProgress = false
    if (disposed) return
    if (!account()) { handleStaffAccountChange(); return }
    connectionNotice.hidden = false
    if (options.browser && (result.ok || [401, 403].includes(result.error.status))) { options.browser.finish(target); return }
    if (result.ok) {
      connectionNotice.textContent = 'Рабочая сессия завершена. Для новой работы откройте Mini App из бота. Вход на сайте и кассовая смена не изменились.'
      const close = el('button', { className: 'button-secondary', text: 'Закрыть Mini App' })
      close.onclick = () => getTelegramContext().webApp?.close?.()
      connectionNotice.append(' ', close)
    } else {
      connectionNotice.textContent = 'Рабочий кабинет заблокирован. Не удалось подтвердить завершение на сервере.'
      const retry = el('button', { className: 'button-secondary', text: 'Повторить завершение' })
      retry.onclick = () => void finishStaffSession(target)
      connectionNotice.append(' ', retry)
    }
  }


  function showMonitorOnly() {
    eventMonitor?.stopOrderWait()
    pendingAssignment = undefined
    teamPosition = undefined
    planningKey = undefined
    dutyPanel?.dispose()
    dutyPanel = undefined
    currentDispose?.()
    currentDispose = null
    refs.content.replaceChildren()
    refs.content.inert = false
    accountMenu.hidden = true
    accountName.textContent = ''
    refs.ownerNav.hidden = true
    refs.nav.hidden = true
    refs.venueSelect.hidden = true
    const modeControls = options.modeControls ?? refs.app.closest('.home-entry')?.querySelector<HTMLElement>('.home-modes')
    if (modeControls) modeControls.hidden = true
    connectionNotice.hidden = false
    connectionNotice.textContent = options.browser
      ? 'Режим наблюдения. События продолжают обновляться. Вернитесь в личный кабинет и снова подтвердите вход для работы.'
      : 'Режим наблюдения. События продолжают обновляться. Для работы откройте Mini App заново в Telegram.'
    const finish = el('button', { className: 'button-secondary', text: endLabel })
    finish.type = 'button'
    finish.onclick = () => void finishStaffSession()
    if (selectedAccess()?.duty?.canRead === false) {
      connectionNotice.textContent = 'Сейчас вы вне графика. Наблюдение остановлено. Для работы в следующую смену подтвердите вход.'
    }
    refs.content.append(el('p', { className: 'venue-access-help', text: endHelp }), finish)
    if (options.browser) {
      const logout = el('button', { className: 'button-secondary', text: accountControls.logout })
      logout.type = 'button'
      logout.onclick = exitBrowser
      refs.content.append(el('p', { className: 'venue-access-help', text: browserExitHelp }), logout)
    }
  }

  async function enterMonitorOnly() {
    if (!sameAccount()) return handleStaffAccountChange()
    if (!hasStaffCredential() || isStaffMonitorOnly() || !canExitWork()) return
    setStaffRecoveryRequired(true)
    refs.content.inert = true
    const account = captureTelegramAccount()
    eventMonitor?.stopOrderWait()
    const result = await lockStaffSession()
    if (disposed || !account()) return
    showMonitorOnly()
    if (!result.ok) {
      connectionNotice.textContent = 'Действия заблокированы. Восстанавливаем подтверждение режима наблюдения.'
      scheduleRecovery()
    } else setStaffRecoveryRequired(false)
  }

  const persistSelectedVenue = (explicitSelection = false) => {
    const nextUrl = new URL(window.location.href)
    if (explicitSelection && nextUrl.searchParams.get('from') === 'venue-application') nextUrl.searchParams.delete('from')
    const allowedSelection =
      selectedVenueId != null && accessList.some((venue) => venue.venueId === selectedVenueId)
        ? selectedVenueId
        : null
    if (allowedSelection) {
      nextUrl.searchParams.set('venueId', String(allowedSelection))
    } else {
      nextUrl.searchParams.delete('venueId')
    }
    window.history.replaceState(window.history.state, '', `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`)
    renderedUrl = window.location.href
  }

  // Clear venue-bound UI before loading grants for an explicit switch. A portfolio
  // shortcut must behave exactly like the header picker, including the personal start.
  const switchWorkplace = (venueId: number) => {
    selectedVenueId = venueId
    startPending = true
    window.history.replaceState(window.history.state, '', '#/')
    persistSelectedVenue(true)
    revalidateVenueAccess()
  }

  const updateAccessFromSelection = () => {
    const selection = parsePositiveInt(refs.venueSelect.value)
    selectedVenueId = selection
    const access = selection ? accessList.find((venue) => venue.venueId === selection) ?? null : null
    currentRole = access?.role ?? null
    currentPermissions = access?.permissions ?? []
    conversationUnreadAbort?.abort()
    conversationUnreadAbort = null
    setConversationUnreadCount(0)
    updateAccessState()
    updateNavVisibility()
    syncEventMonitor()
    pendingAssignment = undefined
    teamPosition = undefined
    planningKey = undefined
    dutyPanel?.dispose()
    const actor = currentUserId
    const epoch = contextEpoch
    const current = () => !disposed && sameAccount() && actor === currentUserId && selectedVenueId === selection &&
      epoch === contextEpoch && !logoutInProgress
    dutyPanel = access && actor ? mountVenueDuty({
      root: dutyRoot, backendUrl, isDebug, access, userId: actor, current, navigate,
      message: dutyMessage,
      planBeforeSwitch: () => {
        if (!current() || access.role !== 'OWNER' || !canAccessRoute('shifts')) return
        planningKey = scheduleKey(access)
        navigate('#/shifts')
        if (window.location.hash !== '#/shifts') planningKey = undefined
      },
      onDetails: data => {
        if (current() && currentPhotos?.route === 'staff' && currentPhotos.venueId === selection) {
          teamReads.get(currentPhotos.root)?.(data)
        }
      },
      denied: error => {
        if (!current()) return
        invalidateVenueContext(false)
        showAccessError(error)
      },
      reload: (message, reconsider) => {
        if (!current()) return
        dutyMessage = message ?? ''
        if (!reconsider) return revalidateVenueAccess()
        invalidateVenueContext(false, 'revalidate')
        const expected = contextEpoch
        void loadAccess().then(() => {
          if (contextEpoch === expected && !disposed && !logoutInProgress && sameAccount() &&
              selectedVenueId === selection && actor === currentUserId && selectedAccess()?.role === 'OWNER') {
            dutyPanel?.openSettings(reconsider)
          }
        })
      }
    }) : undefined
    dutyMessage = ''
  }

  const hasPermission = (permission: string) => currentPermissions.includes(permission)
  const canManagePublicCard = () => currentRole === 'OWNER' || currentRole === 'MANAGER'
  const selectedAccess = () =>
    selectedVenueId == null
      ? null
      : accessList.find((venue) => venue.venueId === selectedVenueId) ?? null
  const ownScheduleOnly = () => currentRole === 'STAFF' || (currentRole === 'MANAGER' && selectedAccess()?.duty?.canRead === false)
  const staffOwnScheduleModuleDisabled = () =>
    ownScheduleOnly() && selectedAccess()?.teamScheduleModuleEnabled === false

  const refreshConversationUnreadCount = async () => {
    const venueId = selectedVenueId
    const userId = currentUserId
    if (!venueId || !userId || selectedAccess()?.duty?.alerts === false || !hasPermission('SUPPORT_MANAGE')) {
      conversationUnreadAbort?.abort()
      conversationUnreadAbort = null
      setConversationUnreadCount(0)
      return
    }
    conversationUnreadAbort?.abort()
    const controller = new AbortController()
    conversationUnreadAbort = controller
    const account = sameAccount
    const deps = scopedApiDeps(isDebug, () => !disposed && conversationUnreadAbort === controller && account())
    const result = await venueGetConversationUnreadCount(backendUrl, { venueId }, deps, controller.signal)
    if (
      disposed ||
      conversationUnreadAbort !== controller ||
      selectedVenueId !== venueId ||
      currentUserId !== userId || !account()
    ) {
      return
    }
    conversationUnreadAbort = null
    if (!result.ok) {
      const link = refs.content.querySelector<HTMLElement>('[data-owner-messages]')
      refs.moreUnreadBadge.textContent = '?'
      refs.moreUnreadBadge.hidden = false
      refs.moreButton.setAttribute('aria-description', 'Число непрочитанных не удалось обновить')
      if (link) {
        const badge = link.querySelector('.nav-unread-badge')
        if (badge) badge.textContent = '?'
        if (badge instanceof HTMLElement) badge.hidden = false
        link.setAttribute('aria-label', 'Сообщения, число непрочитанных не удалось обновить')
      }
      return
    }
    setConversationUnreadCount(result.data.unreadCount)
  }

  const updateNavVisibility = () => {
    refs.navButtons.ownership.hidden = !accessList.some((access) => access.role === 'OWNER')
    refs.navButtons.overview.hidden = !canAccessRoute('overview')
    refs.navButtons.accounting.hidden = !canAccessRoute('accounting')
    refs.navButtons.dashboard.hidden = false
    refs.navButtons.orders.hidden = !hasPermission('ORDER_QUEUE_VIEW')
    refs.navButtons.bookings.hidden = !hasPermission('BOOKING_VIEW')
    refs.navButtons.messages.hidden = !hasPermission('SUPPORT_MANAGE')
    refs.navButtons.support.hidden = !hasPermission('SUPPORT_MANAGE')
    refs.navButtons.hall.hidden = !hasPermission('TABLE_VIEW')
    refs.navButtons.calls.hidden = !hasPermission('ORDER_QUEUE_VIEW')
    refs.navButtons.extensions.hidden = !hasPermission('SHIFT_EXTENSION_VIEW')
    refs.navButtons.menu.hidden = !hasPermission('MENU_VIEW')
    refs.navButtons['guest-preview'].hidden = currentRole !== 'OWNER' && currentRole !== 'MANAGER'
    refs.navButtons.promotions.hidden = currentRole !== 'OWNER' && currentRole !== 'MANAGER'
    refs.navButtons.tables.hidden = !hasPermission('TABLE_VIEW')
    refs.navButtons.staff.hidden = currentRole === 'STAFF'
    refs.navButtons.shifts.hidden =
      staffOwnScheduleModuleDisabled() ||
      (!hasPermission('STAFF_SCHEDULE_VIEW') && !hasPermission('STAFF_SCHEDULE_VIEW_OWN'))
    refs.navButtons.shifts.textContent = ownScheduleOnly() ? 'Мои смены' : 'График смен'
    refs.navButtons.stats.hidden = currentRole !== 'OWNER' && currentRole !== 'MANAGER'
    refs.navButtons.feedback.hidden = !hasPermission('FEEDBACK_VIEW')
    refs.navButtons.subscription.hidden = currentRole !== 'OWNER'
    refs.navButtons.chat.hidden = !hasPermission('STAFF_CHAT_LINK')
    refs.navButtons.settings.hidden =
      !canManagePublicCard() &&
      !hasPermission('SHIFT_EXTENSION_SETTINGS') &&
      !hasPermission('BOOKING_MANAGE') &&
      !hasPermission('STAFF_MODULE_SETTINGS_MANAGE')
    if (selectedAccess()?.duty?.canWork === false) {
      for (const [route, button] of Object.entries(refs.navButtons)) {
        if (!canAccessRoute(route as RouteName)) button.hidden = true
      }
    }
    syncDesktopNav()
    refs.navSections.forEach((section) => {
      section.element.hidden = section.buttons.every((button) => button.hidden || !section.element.contains(button))
    })
  }

  const canAccessRoute = (route: RouteName) => {
    const duty = selectedAccess()?.duty
    if (duty?.canWork === false && !['dashboard', 'more', 'shifts', 'ownership'].includes(route)) {
      if (!duty.canRead || !['orders', 'order', 'calls', 'bookings', 'hall', 'menu', 'extensions', 'stats'].includes(route)) return false
    }
    switch (route) {
      case 'overview':
        return currentRole === 'OWNER' && duty?.canRead !== false
      case 'more':
        return currentRole !== null
      case 'ownership':
        return accessList.some((access) => access.role === 'OWNER')
      case 'orders':
      case 'order':
      case 'calls':
        return hasPermission('ORDER_QUEUE_VIEW')
      case 'extensions':
        return hasPermission('SHIFT_EXTENSION_VIEW')
      case 'bookings':
        return hasPermission('BOOKING_VIEW')
      case 'messages':
        return hasPermission('SUPPORT_MANAGE')
      case 'support':
        return hasPermission('SUPPORT_MANAGE')
      case 'menu':
        return hasPermission('MENU_VIEW')
      case 'guest-preview':
      case 'promotions':
        return currentRole === 'OWNER' || currentRole === 'MANAGER'
      case 'hall':
      case 'tables':
        return hasPermission('TABLE_VIEW')
      case 'hall-settings':
      case 'seating-rules':
        return currentRole === 'OWNER' || currentRole === 'MANAGER'
      case 'settings':
        return (
          canManagePublicCard() ||
          hasPermission('SHIFT_EXTENSION_SETTINGS') ||
          hasPermission('BOOKING_MANAGE') ||
          hasPermission('STAFF_MODULE_SETTINGS_MANAGE')
        )
      case 'subscription':
        return currentRole === 'OWNER'
      case 'my-profile':
        return (currentRole === 'STAFF' || currentRole === 'MANAGER') && hasPermission('STAFF_PROFILE_EDIT_OWN')
      case 'staff':
        return currentRole !== 'STAFF'
      case 'shifts':
        return (
          !staffOwnScheduleModuleDisabled() &&
          (hasPermission('STAFF_SCHEDULE_VIEW') || hasPermission('STAFF_SCHEDULE_VIEW_OWN'))
        )
      case 'accounting':
        return currentRole === 'OWNER' || currentRole === 'MANAGER' || currentRole === 'STAFF'
      case 'assistant':
      case 'stats':
        return currentRole === 'OWNER' || currentRole === 'MANAGER'
      case 'feedback':
        return hasPermission('FEEDBACK_VIEW')
      case 'chat':
        return hasPermission('STAFF_CHAT_LINK')
      default:
        return true
    }
  }

  const tableBackTarget = (route: Route) => {
    const venueId = selectedVenueId
    if (venueId == null || route.hallVenue !== venueId || !route.hallTable || !canAccessRoute('hall')) return null
    const context = new URLSearchParams({ view: route.hallView ?? 'list', scroll: String(route.hallScroll ?? 0) })
    if (route.homeVenue === venueId) context.set('homeVenue', String(venueId))
    const hash = hallWorkspaceHref(context, venueId, 'table', route.hallTable)
    const visit = route.hallVisit ? `&workVisitId=${route.hallVisit}` : ''
    const check = route.checkOrder ? `&checkOrder=${route.checkOrder}` : ''
    const origin = new URLSearchParams(window.location.hash.split('?')[1])
    const event = origin.get('orderEvent') === '1' ? `&orderEvent=1&focusOrder=${parsePositiveInt(origin.get('focusOrder'))}&focusBatch=${parsePositiveInt(origin.get('focusBatch'))}` : ''
    const monitor = event && origin.get('fromEvents') === '1' ? '&fromEvents=1' : ''
    return { hash: hash + visit + check + event + monitor, label: 'К столу' }
  }

  const orderBackTarget = (route: Route): { hash: string; label?: string } => {
    const venueId = selectedVenueId
    const table = tableBackTarget(route)
    if (table) return table
    if (venueId != null && route.hallVenue === venueId && route.hallVisit && canAccessRoute('hall')) {
      const back = new URLSearchParams({
        visitId: String(route.hallVisit), bookingVenue: String(venueId),
        view: route.hallView ?? 'list', scroll: String(route.hallScroll ?? 0)
      })
      if (route.homeVenue === venueId) back.set('homeVenue', String(venueId))
      if (route.hallQueue) back.set('queue', route.hallQueue)
      if (route.hallBooking) back.set('visitBookingId', String(route.hallBooking))
      return { hash: `#/hall?${back}`, label: 'Назад к посещению' }
    }
    if (route.accountingReturn && route.accountingReturn.venueId === venueId && canAccessRoute('accounting')) {
      return { hash: route.accountingReturn.hash, label: 'Назад к продаже' }
    }
    if (route.homeVenue != null && route.homeVenue === venueId) {
      return { hash: '#/dashboard', label: 'Назад к событиям' }
    }
    return { hash: canAccessRoute('orders') ? '#/orders' : '#/dashboard' }
  }

  const hallSettlementBack = (query: URLSearchParams) => {
    const venueId = selectedVenueId
    const sale = query.get('sale')
    const orderId = sale?.startsWith('order:') ? parsePositiveInt(sale.slice(6)) : null
    if (venueId == null || !orderId || query.get('av') !== String(venueId) ||
      query.get('hallVenue') !== String(venueId) || (!parsePositiveInt(query.get('hallVisitId')) && !parsePositiveInt(query.get('hallTableId'))) ||
      !canAccessRoute('order') || !canAccessRoute('hall')) return null
    if (query.has('view')) {
      const back = new URLSearchParams(query)
      back.delete('view')
      return { hash: `#/accounting?${back}`, label: '← К расчёту' }
    }
    const context = new URLSearchParams()
    for (const key of hallOrderContextKeys) {
      const value = query.get(key)
      if (value) context.set(key, value)
    }
    return { hash: `#/orders/${orderId}?${context}`, label: '← К заказу посещения' }
  }

  const renderRouteContent = (route: Route, previous: Route) => {
    const screenRoot = document.createElement('div')
    screenRoot.className = 'screen-root'
    refs.content.replaceChildren(screenRoot)
    if (route.name === 'ownership') {
      if (!canAccessRoute(route.name)) {
        const denied = el('section', { className: 'card' })
        denied.setAttribute('role', 'alert')
        denied.setAttribute('aria-live', 'assertive')
        denied.setAttribute('aria-atomic', 'true')
        denied.tabIndex = -1
        append(
          denied,
          el('h2', { text: 'Недостаточно прав' }),
          el('p', { text: 'Раздел доступен только пользователю с действующей ролью OWNER.' })
        )
        refs.content.replaceChildren(denied)
        denied.focus({ preventScroll: true })
        return () => undefined
      }
      return renderVenueOwnershipScreen({
        root: screenRoot,
        backendUrl,
        isDebug,
        onOpenVenue: (venueId) => {
          const access = accessList.find((item) => item.venueId === venueId && item.role === 'OWNER')
          if (!access) return
          if (access.duty || options.browser || selectedAccess()?.duty) {
            switchWorkplace(venueId)
            return
          }
          selectedVenueId = venueId
          refs.venueSelect.value = String(venueId)
          updateAccessFromSelection()
          persistSelectedVenue(true)
          overviewHash = '#/overview'; overviewPosition = 0
          navigate(startForSelection())
        },
        onAccessRefresh: loadAccess
      })
    }
    const venueId = selectedVenueId
    const access =
      currentRole && venueId
        ? accessList.find((item) => item.venueId === venueId) ?? null
        : null
    if (!venueId || !access) {
      const placeholder = el('section', { className: 'card' })
      append(placeholder, el('h2', { text: unavailableVenueRequested ? 'Нет доступа к заведению' : 'Доступных заведений нет' }),
        el('p', { text: 'Если ваши права изменились, обновите доступ.' }))
      const retry = el('button', { text: 'Обновить доступ' })
      retry.onclick = () => void loadAccess()
      placeholder.append(retry)
      if (unavailableVenueRequested && accessList.length) {
        placeholder.append(el('p', { text: 'Выберите другое заведение, чтобы открыть его рабочий кабинет.' }))
        for (const item of accessList) {
          const choice = el('button', { className: 'button-secondary', text: venueSelectorLabel(item) })
          choice.onclick = () => {
            refs.venueSelect.value = String(item.venueId)
            refs.venueSelect.dispatchEvent(new Event('change'))
          }
          placeholder.append(choice)
        }
      }
      refs.content.replaceChildren(placeholder)
      return () => undefined
    }
    if (!canAccessRoute(route.name)) {
      const denied = el('section', { className: 'card' })
      const staffScheduleDisabled = route.name === 'shifts' && staffOwnScheduleModuleDisabled()
      append(
        denied,
        el('h2', { text: staffScheduleDisabled ? 'Мои смены недоступны'
          : access.duty?.canWork === false ? 'Раздел недоступен вне смены' : 'Недостаточно прав' }),
        el('p', {
          text: staffScheduleDisabled
            ? 'Карточки команды и график смен отключены в настройках заведения.'
            : access.duty?.canWork === false ? 'Доступ открывается автоматически по графику. Проверьте время смены или обратитесь к руководителю.'
              : 'У вас нет доступа к этому разделу.'
        })
      )
      refs.content.replaceChildren(denied)
      return () => undefined
    }
    switch (route.name) {
      case 'more': {
        screenRoot.classList.add('venue-owner-more')
        const venue = el('div', { className: 'venue-work-more-venue' })
        const myVenues = canAccessRoute('ownership')
          ? el('a', { text: 'Мои заведения' }) : el('details')
        if (myVenues instanceof HTMLAnchorElement) myVenues.href = '#/ownership'
        else {
          const choices = el('div', { className: 'venue-work-venue-choices' })
          for (const item of accessList) {
            const name = item.venueName ?? 'Заведение №' + item.venueId
            if (item.venueId === venueId) {
              choices.append(el('p', { text: name + ' · выбрано' }))
              continue
            }
            const choice = el('button', { className: 'button-secondary', text: name })
            choice.type = 'button'
            choice.onclick = () => {
              refs.venueSelect.value = String(item.venueId)
              refs.venueSelect.dispatchEvent(new Event('change'))
            }
            choices.append(choice)
          }
          append(myVenues, el('summary', { text: 'Мои заведения' }), choices)
        }
        if (myVenues instanceof HTMLAnchorElement || accessList.length > 1) append(venue, myVenues)
        if (access.role === 'OWNER' && options.browser?.startScope) {
          const account = currentUserId
          venue.append(startChoice(access, options.browser.startScope, () =>
            !disposed && sameAccount() && currentUserId === account && selectedVenueId === venueId && currentRole === 'OWNER'))
        }
        append(screenRoot, el('h2', { text: 'Разделы' }), venue.childElementCount ? venue : null)
        const groups: Array<[string, Array<[RouteName, string]>]> = [
          ['Обслуживание', [
            ...(currentRole === 'OWNER' ? [['bookings', 'Брони'] as [RouteName, string]] : []),
            ['calls', 'Вызовы персонала'], ['accounting', 'Учёт смены'],
            ['messages', 'Сообщения'], ['extensions', 'Запросы продления']
          ]],
          ['Управление', [
            ['menu', 'Меню и цены'], ['staff', 'Команда'],
            ...(!canAccessRoute('staff') ? [['shifts', ownScheduleOnly() ? 'Мои смены' : 'График смен'] as [RouteName, string]] : []),
            ['settings', 'Настройки заведения']
          ]],
          ['Результаты', [['assistant', 'Помощник'], ['stats', 'Статистика'], ['feedback', 'Отзывы']]],
          ['Сервис', [
            ['subscription', 'Подписка'], ['support', 'Поддержка'], ['my-profile', 'Мой профиль'],
            ['guest-preview', 'Предпросмотр гостя'], ['tables', 'Столы и QR'], ['chat', 'Чат персонала']
          ]]
        ]
        for (const [title, items] of groups) {
          const links = el('div', { className: 'venue-settings-links venue-work-links' })
          for (const [name, label] of items) {
            if (!canAccessRoute(name)) continue
            const link = el('a', { className: 'venue-owner-action', text: label })
            link.href = name === 'settings' ? '#/settings?fromMore=1' : `#/${name}`
            link.dataset.directoryRoute = name
            if (name === 'messages') link.dataset.ownerMessages = 'true'
            if (name === 'calls') {
              link.append(menuCallBadge)
              const description = refs.navButtons.calls.getAttribute('aria-description')
              if (description) link.setAttribute('aria-description', description)
            }
            links.append(link)
          }
          if (links.childElementCount) append(screenRoot, el('h3', { text: title }), links)
        }
        const account = el('div', { className: 'venue-settings-links venue-work-links' })
        const accountAction = (label: string, description?: string) => {
          const button = el('button', { className: 'venue-owner-action', text: label })
          button.type = 'button'
          if (description) {
            const hint = el('span', { id: `venue-account-hint-${account.childElementCount}`, text: description })
            button.setAttribute('aria-label', label)
            button.setAttribute('aria-describedby', hint.id)
            button.append(hint)
          }
          account.append(button)
          return button
        }
        if (!options.browser && getTelegramContext().initData && currentUserId) {
          const connect = accountAction(accountControls.setup, 'Ключ доступа, пароль и устройства. Понадобится новый запуск Mini App.')
          const help = el('p', { className: 'venue-access-help' })
          help.setAttribute('role', 'status')
          help.hidden = true
          connect.onclick = () => {
            if (!sameAccount() || !currentUserId) return handleStaffAccountChange()
            help.hidden = false
            const context = getTelegramContext()
            const subject = context.telegramSubject ?? context.telegramUserId
            if (subject && requestBrowserSetup(subject)) {
              help.textContent = 'Закройте Mini App и откройте её из бота в течение 10 минут. До начала работы выберите «Создать ключ в браузере» или «Способы входа и устройства».'
              if (getTelegramContext().webApp?.close) {
                const close = el('button', { className: 'button-secondary', text: 'Закрыть Mini App для настройки' })
                close.type = 'button'
                close.onclick = () => {
                  if (!sameAccount()) return handleStaffAccountChange()
                  if (canExitWork()) getTelegramContext().webApp?.close?.()
                }
                help.append(' ', close)
              }
            } else help.textContent = 'Разрешите хранение настроек в приложении и повторите попытку.'
            help.scrollIntoView({ block: 'nearest' })
          }
          account.append(help)
        }
        if (hasStaffCredential()) {
          if (options.browser) {
            const devices = accountAction(accountControls.security,
              'Завершит работу здесь и откроет настройки аккаунта. Кассовая смена не закроется.')
            devices.onclick = () => void finishStaffSession('security')
          }
          if (eventMonitor && access.duty?.alerts !== false) {
            const watch = accountAction(accountControls.watch, options.browser
              ? 'Только просмотр событий. Заказы и вызовы будут видны. Принимать заказы и проводить оплаты нельзя. Личный кабинет останется доступен. Для работы снова подтвердите вход. Кассовая смена не закроется.'
              : 'Только просмотр событий. Заказы и вызовы будут видны. Принимать заказы и проводить оплаты нельзя. Для работы заново откройте Mini App из бота. Сайт и кассовая смена останутся без изменений.')
            watch.onclick = () => void enterMonitorOnly()
          }
          const finish = accountAction(endLabel, endHelp)
          finish.onclick = () => void finishStaffSession()
          if (options.browser) accountAction(accountControls.logout, browserExitHelp).onclick = exitBrowser
        }
        if (account.childElementCount) {
          const heading = el('h3', { id: 'venue-account-heading', text: 'Аккаунт и доступ' })
          account.setAttribute('role', 'group')
          account.setAttribute('aria-labelledby', heading.id)
          if (!accountMenu.hidden) {
            const context = [accountName.textContent, refs.title.textContent, venueRoleLabel(access.role)].join(' · ')
            screenRoot.append(heading, el('p', { className: 'venue-access-help', text: context }), account)
          } else append(screenRoot, heading, account)
        }
        syncDesktopNav()
        return () => undefined
      }
      case 'overview': {
        const epoch = contextEpoch
        const query = new URLSearchParams(location.hash.split('?')[1] ?? '')
        const cards = venueContextCards({
          access, backendUrl, isDebug, monitor: eventMonitor,
          current: () => !disposed && contextEpoch === epoch && selectedVenueId === venueId && sameAccount(),
          disputes: dutyPanel ? () => dutyPanel?.openRecords('disputed') : undefined
        })
        const dispose = renderVenueOverview({
          root: screenRoot, backendUrl, isDebug, venueId, access, query, aside: cards.root,
          onQuery: q => navigate('#/overview?' + q),
          onStats: query => navigate('#/stats?' + query),
          onAccessLost: () => {
            if (contextEpoch !== epoch || disposed) return
            if (currentUserId) revokedContexts.add(accessContextKey(currentUserId, access))
            invalidateVenueContext()
            void loadAccess()
          }
        })
        const restoreAt = previous.name === 'overview' ? 0 : overviewPosition
        const watch = new MutationObserver(() => {
          if (!screenRoot.querySelector('.venue-overview')) return
          watch.disconnect()
          if (screenRoot.isConnected) window.scrollTo(0, restoreAt)
        })
        watch.observe(screenRoot, { childList: true })
        return () => { watch.disconnect(); cards.dispose(); dispose() }
      }
      case 'dashboard': {
        if (access.duty?.canRead === false) return () => undefined
        const key = accessContextKey(currentUserId ?? 0, access)
        const position = homePositions.get(key) ?? {}
        homePositions.set(key, position)
        return renderVenueDashboardScreen({
          root: screenRoot, backendUrl, isDebug, venueId, access, canAccessRoute, monitor: eventMonitor, position,
          current: () => !disposed && sameAccount() && access === selectedAccess() && screenRoot.isConnected,
          disputes: dutyPanel ? () => dutyPanel?.openRecords('disputed') : undefined,
          refreshFirst: previous.name === 'hall' || previous.name === 'order'
        })
      }
      case 'orders':
      case 'order': {
        const key = accessContextKey(currentUserId!, access)
        const position = queuePositions.get(key) ?? {
          filter: '', top: 0, storageKey: `hookah:queue-filter:${currentUserId}:${venueId}:${access.role}`
        }
        if (route.name === 'orders' && new URLSearchParams(location.hash.split('?')[1]).get('status') === 'all') {
          position.filter = 'all'
          position.cursors = []
          position.top = 0
          position.mobileOrderId = undefined
          // Consume the one-shot entry filter. Returning from a detail restores this page.
          const current = new URLSearchParams(location.hash.split('?')[1])
          current.delete('status')
          history.replaceState(history.state, '', '#/orders' + (current.size ? '?' + current : ''))
          renderedUrl = location.href
        }
        queuePositions.set(key, position)
        return renderVenueOrderWorkspace({
          root: screenRoot, backendUrl, isDebug, venueId, access, position, monitor: eventMonitor,
          showDetails: route.name === 'order',
          orderId: route.orderId,
          onProcessed: () => eventMonitor?.refreshAfterChange(),
          onDenied: (error, guidance) => {
            invalidateVenueContext(false)
            connectionNotice.hidden = true
            showAccessError(error)
            if (guidance) refs.errorMessage.textContent = guidance
          },
          onOpenOrder: (orderId, batchId) => navigate(`#/order/${orderId}${batchId ? `?batchId=${batchId}` : ''}`),
          onBack: () => navigate(orderBackTarget(route).hash),
          backLabel: orderBackTarget(route).label
        })
      }
      case 'calls':
        return renderVenueCallsScreen({
          root: screenRoot, backendUrl, isDebug, venueId, access, sameAccount, monitor: eventMonitor,
          callId: (route.callVenue ?? route.homeVenue ?? venueId) === venueId ? route.callId : undefined,
          onProcessed: () => eventMonitor?.refreshAfterChange()
        })
      case 'extensions':
        return renderVenueShiftExtensionsScreen({
          root: screenRoot,
          backendUrl,
          isDebug,
          venueId,
          access,
          onOpenOrder: (orderId) => navigate(`#/order/${orderId}`)
        })
      case 'bookings':
        return renderVenueBookingsScreen({
          root: screenRoot,
          backendUrl,
          isDebug,
          venueId,
          access,
          userId: currentUserId,
          onConversationUnreadChanged: () => void refreshConversationUnreadCount()
        })
      case 'messages':
        return renderVenueMessagesScreen({
          root: screenRoot,
          backendUrl,
          isDebug,
          venueId,
          access,
          screenMode: 'bookingMessages',
          initialThreadId: route.bookingVenue == null || route.bookingVenue === venueId ? route.threadId : null,
          initialBookingId: route.bookingVenue === venueId ? route.linkedBookingId : undefined,
          initialBookingQueue: route.bookingVenue === venueId ? route.bookingQueue : undefined,
          initialBookingHome: route.bookingVenue === venueId &&
            parsePositiveInt(new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('bookingHomeVenue')) === venueId,
          onConversationUnreadChanged: () => void refreshConversationUnreadCount()
        })
      case 'guest-preview':
        return renderVenueGuestPreviewScreen({
          root: screenRoot,
          backendUrl,
          isDebug,
          venueId,
          access,
          origin: route.previewOrigin ?? 'venue',
          onBack: () =>
            navigate(route.previewOrigin === 'settings' ? `#/settings${route.previewSection ? `/${route.previewSection}` : ''}` : '#/dashboard')
        })
      case 'menu':
        return renderVenueMenuScreen({ root: screenRoot, backendUrl, isDebug, venueId, access,
          setLeaveGuard: guard => {
            approvedMenuExit = undefined
            canLeaveScreen = url => {
              if (url && url === approvedMenuExit) return true
              if (!guard()) return false
              approvedMenuExit = url
              // Only bridge the click, navigate and hashchange of this transition.
              if (url) window.setTimeout(() => {
                if (approvedMenuExit === url && location.href !== url) approvedMenuExit = undefined
              }, 0)
              return true
            }
          }
        })
      case 'promotions':
        if (route.showLoyalty) return renderVenueLoyalty(screenRoot, backendUrl, isDebug, venueId, currentUserId)
        return route.showPlacements
          ? renderPlacementsScreen({ root: screenRoot, backendUrl, isDebug, venueId })
          : renderVenuePromotionsScreen({ root: screenRoot, backendUrl, isDebug, venueId, access })
      case 'hall':
      case 'hall-settings':
      case 'seating-rules':
        return renderVenueHall({
          monitor: eventMonitor,
          onProcessed: eventMonitor?.refreshAfterChange,
          replaceTableQuery: query => {
            // Consume the seat/order pointer without remounting the receipt on currententrychange.
            if (disposed || renderedUrl !== window.location.href || route !== currentRoute) return
            window.history.replaceState(window.history.state, '', `#/hall?${query}`)
            renderedUrl = window.location.href
          },
          root: screenRoot, backendUrl, venueId, access, userId: currentUserId,
          mode: route.name === 'hall-settings' ? 'settings' : route.name === 'seating-rules' ? 'rules' : 'work'
        })
      case 'tables':
        return renderVenueTablesScreen({ root: screenRoot, backendUrl, isDebug, venueId, access })
      case 'my-profile':
      case 'staff': {
        const key = photoKey(access, route.name)
        const retained = photoSessions.get(key)
        if (retained) {
          photoSessions.delete(key); currentPhotos = retained
          refs.content.replaceChildren(retained.root)
          canLeaveScreen = retained.controller.guard
          retained.controller.refresh()
          return retained.dispose
        }
        let controller: StaffPhotoNavigation = { guard: () => true, hasPending: () => false, refresh: () => undefined }
        const setPhotoNavigation = (value: StaffPhotoNavigation) => { controller = value; canLeaveScreen = value.guard }
        const dispose = route.name === 'my-profile'
          ? renderOwnStaffPhotoScreen(screenRoot, backendUrl, isDebug, venueId, setPhotoNavigation, updateDraftNotice)
          : renderVenueStaffScreen({ root: screenRoot, backendUrl, isDebug, venueId, access,
              position: positionFor(access),
              onDetailsReady: update => teamReads.set(screenRoot, update),
              onOpenRecords: dutyPanel ? target => {
                if (sameAccount() && currentPhotos?.root === screenRoot) dutyPanel?.openRecords(target)
              } : undefined,
              onShiftAccess: dutyPanel ? target => {
                if (sameAccount() && currentPhotos?.root === screenRoot) dutyPanel?.openShiftAccess(target)
              } : undefined,
              onOpenAccess: access.role === 'OWNER' && dutyPanel ? () => {
                if (sameAccount() && currentPhotos?.root === screenRoot) dutyPanel?.openSettings()
              } : undefined,
              onPreview: canAccessRoute('guest-preview') ? () => navigate('#/guest-preview') : undefined,
              currentUserId: currentUserId ?? 0, setPhotoNavigation, onPhotoChange: updateDraftNotice,
              onAssignShift: (id, version) => {
                if (currentPhotos?.root !== screenRoot || !sameAccount() || !canAccessRoute('shifts')) return
                pendingAssignment = { key: scheduleKey(access), id, version }
                navigate('#/shifts')
                if (window.location.hash !== '#/shifts') pendingAssignment = undefined
              },
              onOpenVenuePublication: access.role === 'OWNER' ? () => navigate('#/settings/card') : undefined,
              onOpenStaffModuleSettings: isShiftManager(access) && access.teamScheduleModuleEnabled === false ? undefined : () => navigate('#/settings/team') })
        currentPhotos = { key, venueId, route: route.name, root: screenRoot, controller, dispose }
        return dispose
      }
      case 'shifts': {
        const key = scheduleKey(access)
        const assignment = pendingAssignment
        pendingAssignment = undefined
        const activate = (controller: ScheduleNavigation) => {
          controller.updateDuty(access.duty)
          controller.applyRoute()
          if (assignment?.key === key) controller.openAssignment(assignment.id, assignment.version)
        }
        const retained = scheduleSessions.get(key)
        if (retained) {
          scheduleSessions.delete(key)
          currentSchedule = retained
          refs.content.replaceChildren(retained.root)
          canLeaveScreen = retained.controller.guard
          activate(retained.controller)
          return retained.dispose
        }
        const panelSession = crypto.randomUUID()
        const panelEntries = new Map<string, { depth: number; url: string; navigationKey?: string }>()
        const navigationKey = () => (window as Window & { navigation?: { currentEntry?: { key?: string } } }).navigation?.currentEntry?.key
        let exitingEntry: string | null = null
        let controller: ScheduleNavigation | null = null
        const dispose = renderVenueStaffScheduleScreen({
          onShiftAction: dutyPanel ? (action, target) => {
            if (!sameAccount() || currentSchedule?.root !== screenRoot || currentSchedule.key !== key) return
            if (action === 'records') dutyPanel?.openRecords(target)
            else dutyPanel?.openShiftAccess(target)
          } : undefined,
          onPlanSaved: () => {
            if (planningKey !== key || !sameAccount() || currentSchedule?.root !== screenRoot ||
                selectedAccess()?.role !== 'OWNER' || selectedVenueId !== venueId) return
            planningKey = undefined
            dutyPanel?.afterPlanning()
          },
          onOpenProfile: canAccessRoute('staff') ? (id, target) => {
            if (!sameAccount() || currentSchedule?.root !== screenRoot || !canAccessRoute('staff')) return
            positionFor(access).profileId = id
            positionFor(access).target = target
            navigate('#/staff')
          } : undefined,
          viewerUserId: currentUserId ?? undefined,
          root: screenRoot, backendUrl, isDebug, venueId, access,
          setNavigation: (value) => {
            controller = { ...value, applyRoute: () => {
              // A completed traversal must not suppress a later Forward to the expired panel.
              if (window.history.state?.hookahSchedulePanel?.id !== exitingEntry) exitingEntry = null
              value.applyRoute()
            } }
            canLeaveScreen = value.guard
          },
          onDraftChange: () => queueMicrotask(updateDraftNotice),
          navigatePanel: (hash, replace) => {
            if (disposed || currentSchedule?.root !== screenRoot || !screenRoot.isConnected) return
            const marker = window.history.state?.hookahSchedulePanel
            const entry = marker?.session === panelSession ? panelEntries.get(marker.id) : undefined
            const owned = entry && entry.url === window.location.href && (!entry.navigationKey || entry.navigationKey === navigationKey()) ? entry : undefined
            if (replace) {
              if (hash === '#/shifts' && owned) {
                if (exitingEntry !== marker.id) {
                  exitingEntry = marker.id
                  // Only traverse entries created by this live editor. Unknown history is never repaired.
                  window.history.go(-owned.depth)
                }
              } else {
                window.history.replaceState(window.history.state, '', hash)
                renderedUrl = window.location.href
              }
            } else if (window.location.hash !== hash) {
              if (canLeaveScreen && !canLeaveScreen(new URL(hash, window.location.href).href)) return
              const id = crypto.randomUUID()
              const state = window.history.state
              // Keep the original root entry and unrelated state intact; mark only our new panels.
              window.history.pushState({ ...(state && typeof state === 'object' ? state : {}), hookahSchedulePanel: { session: panelSession, id } }, '', hash)
              panelEntries.set(id, { depth: (owned?.depth ?? 0) + 1, url: window.location.href, navigationKey: navigationKey() })
              exitingEntry = null
              onHashChange()
            }
          },
          onOpenStaffModuleSettings: () => navigate('#/settings/team')
        })
        if (controller) {
          const activeController = controller as ScheduleNavigation
          currentSchedule = { key, venueId, root: screenRoot, controller: activeController, dispose }
          activate(activeController)
        }
        return dispose
      }
      case 'accounting':
        return renderVenueAccountingScreen({ root: screenRoot, backendUrl, isDebug, venueId, access, userId: currentUserId, monitor: eventMonitor })
      case 'assistant':
      case 'stats': {
        const options = { root: screenRoot, backendUrl, isDebug, venueId, access,
          onAccessLost: (reason: 'denied' | 'changed') => {
            if (reason === 'denied' && currentUserId) revokedContexts.add(accessContextKey(currentUserId, access))
            invalidateVenueContext()
            void loadAccess()
          }
        }
        return route.name === 'assistant'
          ? renderVenueAssistant({ ...options, userId: currentUserId })
          : renderVenueStatsScreen(options)
      }
      case 'feedback':
        return renderVenueFeedbackScreen({ root: screenRoot, backendUrl, isDebug, venueId, access })
      case 'settings':
        if (!route.settingsSection) {
          const dispose = renderVenueSettingsCatalog(screenRoot, access)
          if (new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('fromMore') === '1') {
            const back = el('a', { className: 'button-secondary', text: '← К разделам' }); back.href = '#/more'
            screenRoot.prepend(back)
          }
          return dispose
        }
        if (route.settingsSection && !SETTINGS_SECTIONS.includes(route.settingsSection)) {
          append(screenRoot, el('h2', { text: 'Раздел не найден' }))
          return () => undefined
        }
        if (route.settingsSection === 'notifications') {
          return renderVenueNotificationSettings(screenRoot, backendUrl, isDebug, access)
        }
        const key = settingsDraftKey(access, route.settingsSection)
        const retained = drafts.get(key)
        if (retained) {
          drafts.delete(key)
          currentSettings = retained
          retained.state.resume(access.duty, eventMonitor)
          const workMode = retained.root.querySelector<HTMLElement>('[data-work-mode]')
          if (workMode) {
            workMode.hidden = !access.duty
            if (access.duty) workMode.textContent = modeTitle(access.duty)
          }
          canLeaveScreen = retained.guard
          refs.content.replaceChildren(retained.root)
          return retained.dispose
        }
        let state: VenueSettingsDraftState | null = null
        let guard = () => true
        const dispose = renderVenueSettingsScreen({
          root: screenRoot,
          backendUrl,
          isDebug,
          venueId,
          access,
          section: route.settingsSection, monitor: eventMonitor,
          onOpenAccess: () => dutyPanel?.openSettings(),
          setLeaveGuard: (value) => { guard = value; canLeaveScreen = value },
          setDraftState: (value) => { state = value },
          onDraftChange: updateDraftNotice,
          onBack: () => navigate('#/dashboard'),
          onCardSaved: (card) => {
            const item = accessList.find(venue => venue.venueId === card.venueId)
            if (disposed || !item) return
            item.venueName = card.name
            item.venueCity = card.city
            const option = Array.from(refs.venueSelect.options).find(entry => entry.value === String(card.venueId))
            if (option) option.text = venueSelectorLabel(item)
            if (selectedVenueId === card.venueId) updateAccessState()
          },
          onPublicationStatusChanged: (venueStatus) => {
            if (disposed || selectedVenueId !== venueId) return
            const venue = selectedAccess()
            if (!venue) return
            publicationPending = venueStatus == null ? venueId : undefined
            showPublication(venue, venueStatus)
            eventMonitor?.publicationChanged(venueStatus)
          },
          onOpenPreview: () => navigate(`#/guest-preview?from=settings${route.settingsSection ? `&section=${route.settingsSection}` : ''}`),
          onStaffModuleSettingsSaved: (settings) => {
            if (disposed) return
            const index = accessList.findIndex((item) => item.venueId === venueId)
            if (index < 0) return
            accessList[index] = {
              ...accessList[index],
              teamScheduleModuleEnabled: settings.teamScheduleModuleEnabled
            }
            if (selectedVenueId === venueId) updateNavVisibility()
          }
        })
        if (state) currentSettings = { key, venueId, userId: currentUserId, role: access.role, section: route.settingsSection, root: screenRoot, state, guard, dispose }
        return dispose
      case 'subscription':
        return renderVenueSubscriptionScreen({ root: screenRoot, backendUrl, isDebug, venueId, access })
      case 'chat':
        return renderVenueChatLinkScreen({ root: screenRoot, backendUrl, isDebug, venueId, access })
      case 'support':
        return renderVenueMessagesScreen({
          root: screenRoot,
          backendUrl,
          isDebug,
          venueId,
          access,
          screenMode: 'supportTickets'
        })
      default:
        return () => undefined
    }
  }

  const navigate = (hash: string) => {
    if (window.location.hash !== hash && (!canLeaveScreen || canLeaveScreen(new URL(hash, window.location.href).href))) {
      window.location.hash = hash
    }
  }

  const disposables: Array<() => void> = []
  disposables.push(on(refs.moreButton, 'click', () => navigate('#/more')))
  disposables.push(on(refs.backButton, 'click', () => router.back()))
  disposables.push(on(refs.navButtons.overview, 'click', () => navigate(overviewTarget())))
  disposables.push(on(refs.navButtons.accounting, 'click', () => navigate('#/accounting')))
  disposables.push(on(refs.navButtons.dashboard, 'click', () => navigate('#/dashboard')))
  disposables.push(on(refs.navButtons.ownership, 'click', () => navigate('#/ownership')))
  disposables.push(on(refs.navButtons.orders, 'click', () => navigate('#/orders')))
  disposables.push(on(refs.navButtons.bookings, 'click', () => navigate('#/bookings')))
  disposables.push(on(refs.navButtons.messages, 'click', () => navigate('#/messages')))
  disposables.push(on(refs.navButtons.hall, 'click', () => navigate('#/hall')))
  disposables.push(on(refs.navButtons.calls, 'click', () => navigate('#/calls')))
  disposables.push(on(refs.navButtons.extensions, 'click', () => navigate('#/extensions')))
  disposables.push(on(refs.navButtons['guest-preview'], 'click', () => navigate('#/guest-preview')))
  disposables.push(on(refs.navButtons.menu, 'click', () => navigate('#/menu')))
  disposables.push(on(refs.navButtons.promotions, 'click', () => navigate('#/promotions')))
  disposables.push(on(refs.navButtons.tables, 'click', () => navigate('#/tables')))
  disposables.push(on(refs.navButtons.staff, 'click', () => navigate('#/staff')))
  disposables.push(on(refs.navButtons.shifts, 'click', () => navigate('#/shifts')))
  disposables.push(on(refs.navButtons.stats, 'click', () => navigate('#/stats')))
  disposables.push(on(refs.navButtons.feedback, 'click', () => navigate('#/feedback')))
  disposables.push(on(refs.navButtons.settings, 'click', () => navigate('#/settings')))
  disposables.push(on(refs.navButtons.subscription, 'click', () => navigate('#/subscription')))
  disposables.push(on(refs.navButtons.chat, 'click', () => navigate('#/chat')))
  disposables.push(on(refs.navButtons.support, 'click', () => navigate('#/support')))
  disposables.push(
    on(refs.venueSelect, 'change', () => {
      if (canLeaveScreen && !canLeaveScreen()) {
        refs.venueSelect.value = String(selectedVenueId)
        return
      }
      overviewHash = '#/overview'; overviewPosition = 0
      if (selectedAccess()?.duty || options.browser || accessList.find(item => item.venueId === Number(refs.venueSelect.value))?.duty) {
        switchWorkplace(Number(refs.venueSelect.value))
        return
      }
      updateAccessFromSelection()
      persistSelectedVenue(true)
      render()
      notifyRouteChange()
    })
  )

  let currentDispose: (() => void) | null = null
  let currentRoute = resolveRoute()
  let ownProfileOrigin: 'staff' | 'more' = 'more'
  let ownerSectionOrigin = ['ownership', 'assistant', 'stats', 'feedback', 'subscription', 'support'].includes(currentRoute.name) ? 'more'
    : ['staff', 'chat'].includes(currentRoute.name) ? 'settings/team'
      : ['menu', 'tables', 'promotions'].includes(currentRoute.name) ? 'settings' : 'dashboard'

  const routeListeners = new Set<() => void>()
  const notifyRouteChange = () => {
    routeListeners.forEach((listener) => listener())
  }

  const router = {
    getRouteName: () => location.hash === startForSelection() ? 'catalog' : currentRoute.name,
    navigate,
    back: () => {
      if (currentSchedule?.controller.back()) return
      if (currentRoute.name === 'overview') {
        const q = new URLSearchParams(location.hash.split('?')[1] ?? '')
        if (q.has('day')) { q.delete('day'); navigate('#/overview?' + q); return }
        navigate(startForSelection())
        return
      }
      if (currentRoute.name === 'dashboard' && canAccessRoute('overview')) { navigate(overviewTarget()); return }
      if (currentRoute.name === 'stats' && ownerSectionOrigin === 'overview' && canAccessRoute('overview')) {
        navigate(overviewTarget()); return
      }
      if (currentRoute.name === 'settings' && !currentRoute.settingsSection &&
        new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('fromMore') === '1') {
        navigate('#/more')
        return
      }
      if (currentRoute.name === 'order') {
        navigate(orderBackTarget(currentRoute).hash)
        return
      }
      if (currentRoute.name === 'hall' && selectedVenueId != null && canAccessRoute('hall')) {
        const target = hallWorkspaceBack(new URLSearchParams(window.location.hash.split('?')[1] ?? ''), selectedVenueId, eventMonitor?.eventOrigin())
        if (target) {
          navigate(target.hash)
          if (target.reopenEvents) eventMonitor?.reopenEvents()
          return
        }
      }
      if (currentRoute.name === 'bookings' || currentRoute.name === 'calls') {
        const target = tableBackTarget(currentRoute)
        if (target) { navigate(target.hash); return }
      }
      if (currentRoute.name === 'accounting') {
        const query = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
        const settlement = hallSettlementBack(query)
        if (settlement) { navigate(settlement.hash); return }
        if (query.has('sale') || query.has('view')) {
          query.delete('sale'); query.delete('view')
          navigate(`#/accounting?${query}`)
        } else navigate('#/dashboard')
        return
      }
      if (currentRoute.homeVenue != null && currentRoute.homeVenue === selectedVenueId) {
        navigate('#/dashboard')
        return
      }
      if ((currentRoute.name === 'messages' || currentRoute.name === 'hall') &&
        currentRoute.bookingVenue === selectedVenueId && currentRoute.linkedBookingId != null &&
        canAccessRoute('bookings')) {
        const target = new URLSearchParams({ bookingId: String(currentRoute.linkedBookingId), bookingVenue: String(selectedVenueId) })
        if (currentRoute.bookingQueue) target.set('queue', currentRoute.bookingQueue)
        const bookingHome = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('bookingHomeVenue')
        if (parsePositiveInt(bookingHome) === selectedVenueId) {
          target.set('homeVenue', String(selectedVenueId))
        }
        navigate(`#/bookings?${target}`)
        return
      }
      if (currentRoute.name === 'hall' && currentRoute.bookingVenue === selectedVenueId &&
        currentRoute.bookingQueue && new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('addBooking') === '1' &&
        canAccessRoute('bookings')) {
        navigate(`#/bookings?queue=${encodeURIComponent(currentRoute.bookingQueue)}`)
        return
      }
      if (currentRoute.name === 'my-profile') {
        navigate(canAccessRoute(ownProfileOrigin) ? `#/${ownProfileOrigin}` : '#/more')
        return
      }
      if (currentRoute.showPlacements) {
        navigate(canAccessRoute('promotions') ? '#/promotions' : '#/dashboard')
        return
      }
      if (currentRoute.name === 'guest-preview' && currentRoute.previewOrigin === 'settings') {
        navigate(canAccessRoute('settings') ? `#/settings${currentRoute.previewSection ? `/${currentRoute.previewSection}` : ''}` : '#/more')
        return
      }
      if (currentRoute.name === 'hall-settings' || currentRole !== null && currentRoute.name === 'settings' && currentRoute.settingsSection) {
        navigate(canAccessRoute('settings') ? '#/settings' : '#/more')
        return
      }
      if (currentRole !== null && !['dashboard', 'more', 'orders', 'settings', 'ownership'].includes(currentRoute.name)) {
        const parent = ownerSectionOrigin.split('/')[0] as RouteName
        navigate(`#/${canAccessRoute(parent) && parent !== currentRoute.name ? ownerSectionOrigin : 'more'}`)
        return
      }
      navigate('#/dashboard')
    },
    canGoBack: () => currentRoute.name === 'overview' ? location.hash.includes('day=') || startForSelection() !== '#/overview' : '#/' + currentRoute.name !== startForSelection(),
    subscribe: (handler: () => void) => {
      routeListeners.add(handler)
      return () => routeListeners.delete(handler)
    }
  }

  function syncDesktopNav() {
    if (refs.ownerNav.hidden) return
    const b = refs.navButtons
    const primary = currentRole === 'OWNER' ? [b.overview, b.dashboard, b.hall, b.orders]
      : [b.dashboard, b.hall, b.orders, b.bookings]
    const service = [b.hall, b.orders, b.bookings, b.calls, b.messages, b.accounting]
    const management = [b.menu, canAccessRoute('staff') ? b.staff : b.shifts, b.settings]
    const visible = desktop.matches ? [b.overview, b.dashboard, ...service, ...management] : primary
    const activeRoute = currentRoute.name === 'order' ? 'orders'
      : currentRoute.name === 'shifts' && canAccessRoute('staff') ||
        currentRoute.name === 'settings' && currentRoute.settingsSection === 'team' ? 'staff'
      : ['hall-settings', 'seating-rules'].includes(currentRoute.name) ? 'settings'
      : currentRoute.name
    const selected = visible.find(item => !item.hidden && item.dataset.navRoute === activeRoute) ?? refs.moreButton
    const place = (el: HTMLElement, index: number) => {
      const before = refs.ownerNav.children[index] ?? null
      if (before !== el) refs.ownerNav.insertBefore(el, before)
    }
    const controls = [...visible, refs.moreButton]
    for (const section of refs.navSections) {
      for (const button of section.buttons) {
        if (refs.ownerNav.contains(button) && !visible.includes(button)) {
          section.element.querySelector('.venue-nav-section-actions')?.append(button)
        }
      }
    }
    serviceGroup.hidden = !desktop.matches || service.every(button => button.hidden)
    manageGroup.hidden = !desktop.matches || management.every(button => button.hidden)
    let index = 0
    if (desktop.matches) place(brand, index++)
    else { brand.remove(); serviceGroup.remove(); manageGroup.remove() }
    for (const button of controls) {
      if (desktop.matches && button === b.hall) place(serviceGroup, index++)
      if (desktop.matches && button === b.menu) place(manageGroup, index++)
      place(button, index++)
      navIcon(button)
      button.dataset.active = String(button === selected)
      if (button === selected) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    }
    // Resize in place. The directory can hold an open account menu or a focused preference.
    refs.content.querySelectorAll<HTMLElement>('.venue-owner-more [data-directory-route]').forEach(link => {
      const personalSchedule = link.dataset.directoryRoute === 'shifts' && !dutyRoot.hidden &&
        !!dutyRoot.querySelector('.duty-links a[href="#/shifts"]')
      link.hidden = personalSchedule || visible.some(button => !button.hidden && button.dataset.navRoute === link.dataset.directoryRoute)
    })
    refs.content.querySelectorAll<HTMLElement>('.venue-owner-more .venue-work-links').forEach(group => {
      if (!group.querySelector('[data-directory-route]')) return
      group.hidden = !group.querySelector('[data-directory-route]:not([hidden])')
      if (group.previousElementSibling instanceof HTMLHeadingElement) group.previousElementSibling.hidden = group.hidden
    })
  }
  desktop.addEventListener('change', syncDesktopNav)
  disposables.push(() => desktop.removeEventListener('change', syncDesktopNav))
  const unbindBackButton = bindTelegramBackButton(router)

  const render = () => {
    if (logoutInProgress) return
    if (isStaffMonitorOnly()) { showMonitorOnly(); return }
    const route = resolveRoute()
    const previousRoute = currentRoute
    if (previousRoute.name === 'overview' && route.name !== 'overview' && !startPending) overviewPosition = window.scrollY
    if (route.name === 'overview' && canAccessRoute('overview')) overviewHash = location.hash
    currentRoute = route
    refs.app.dataset.route = route.name
    paintHomeEventBadge()
    if (route.name === 'my-profile' && previousRoute.name !== 'my-profile') {
      ownProfileOrigin = previousRoute.name === 'staff' ? 'staff' : 'more'
    }
    renderedUrl = window.location.href
    updateNav(refs.navButtons, route.name === 'order' ? 'orders' : route.name)
    const owner = currentRole !== null
    const routeChanged = previousRoute.name !== route.name || previousRoute.settingsSection !== route.settingsSection ||
      previousRoute.showPlacements !== route.showPlacements || previousRoute.showLoyalty !== route.showLoyalty
    if (owner && previousRoute.name !== route.name && ['dashboard', 'overview', 'more', 'settings'].includes(previousRoute.name)) {
      ownerSectionOrigin = previousRoute.name === 'settings' && previousRoute.settingsSection ? `settings/${previousRoute.settingsSection}` : previousRoute.name
    }
    accountMenu.open = false
    syncDesktopNav()
    refs.backButton.hidden = true
    if (accessAbort && !owner) return
    if (route.name !== 'shifts') { pendingAssignment = undefined; planningKey = undefined }
    const scheduleAccess = selectedAccess()
    if (currentSchedule && scheduleAccess && currentSchedule.key === scheduleKey(scheduleAccess) && route.name === 'shifts') {
      currentSchedule.controller.applyRoute()
      notifyRouteChange()
      return
    }
    releaseScreen()
    currentDispose = renderRouteContent(route, previousRoute)
    // Active service and its financial/seating warnings keep first place on the home screen.
    if (route.name === 'dashboard' && selectedAccess()?.duty?.canWork && !selectedAccess()?.duty?.unattended) {
      refs.content.after(dutyRoot)
    } else if (dutyRoot.nextElementSibling !== eventRoot) eventRoot.before(dutyRoot)
    const onTeam = route.name === 'staff' || route.name === 'shifts' ||
      (route.name === 'settings' && route.settingsSection === 'team')
    const teamAccess = selectedAccess()
    if (onTeam && teamAccess && canAccessRoute(route.name) && canAccessRoute('staff')) {
      const tabs = el('nav', { className: 'team-tabs' })
      tabs.setAttribute('aria-label', 'Команда и смены')
      const tab = (text: string, hash: string, active: boolean) => {
        const link = el('a', { text })
        link.href = hash
        if (active) link.setAttribute('aria-current', 'page')
        tabs.append(link)
      }
      tab('Люди', '#/staff', route.name === 'staff')
      if (canAccessRoute('shifts')) tab('График', '#/shifts', route.name === 'shifts')
      if (dutyPanel) {
        const records = el('button', { text: 'Табель', className: 'button-secondary' })
        records.onclick = () => dutyPanel?.openRecords()
        tabs.append(records)
      }
      if (canAccessRoute('settings') && hasPermission('STAFF_MODULE_SETTINGS_MANAGE')) {
        tab('Доступ', '#/settings/team', route.name === 'settings')
      }
      refs.content.prepend(tabs)
    }
    // Keep draft feedback below the hours editor so its first appearance cannot move the time input.
    if (route.name === 'settings' && route.settingsSection === 'hours') {
      if (draftNotice.previousElementSibling !== refs.content) refs.content.after(draftNotice)
    } else if (draftNotice.nextElementSibling !== refs.content) {
      refs.content.before(draftNotice)
    }
    updateDraftNotice()
    setConversationUnreadCount(conversationUnreadCount)
    const fromToday = route.homeVenue != null && route.homeVenue === selectedVenueId && route.name !== 'order'
    const manualBookingBack = fromToday && route.name === 'hall' && canAccessRoute('bookings')
      && refs.content.querySelector('.hall-manual-screen') != null
    const workspaceBack = route.name === 'hall' && selectedVenueId != null
      && hallWorkspaceBack(new URLSearchParams(window.location.hash.split('?')[1] ?? ''), selectedVenueId)
    const settlementBack = route.name === 'accounting'
      ? hallSettlementBack(new URLSearchParams(window.location.hash.split('?')[1] ?? '')) : null
    if (owner && !workspaceBack && !manualBookingBack && (fromToday || route.name === 'bookings' && tableBackTarget(route) ||
      !['dashboard', 'overview', 'bookings', 'orders', 'order', 'more', 'ownership', 'guest-preview', 'hall-settings'].includes(route.name) && (route.name !== 'settings' || route.settingsSection))) {
      const back = el('button', { className: 'button-secondary', text: settlementBack?.label ??
        ((route.name === 'bookings' || route.name === 'calls') && tableBackTarget(route) ? '← К столу'
          : fromToday ? '← К событиям'
            : route.name === 'settings' && route.settingsSection && canAccessRoute('settings') ? '← Настройки' : '← Назад') })
      back.addEventListener('click', () => router.back())
      refs.content.prepend(back)
    }
    void refreshConversationUnreadCount()
    if ((owner && routeChanged) || (previousRoute.name === 'ownership' && route.name === 'dashboard')) {
      if (owner) window.scrollTo(0, 0)
      const heading = owner && route.name === 'dashboard' ? refs.title : refs.content.querySelector<HTMLElement>(route.name === 'order' ? '.detail-pane h2' : 'h2')
      if (heading && !refs.content.querySelector('[role="alert"]')) {
        heading.tabIndex = -1
        heading.focus({ preventScroll: true })
      }
    }
  }

  let returning: { source: string; target: string } | null = null
  const onHashChange = () => {
    if (window.location.href === renderedUrl || (returning && navigation?.currentEntry?.key === returning.target)) return
    // Hash traversal in older engines does not fire beforeunload or a cancellable
    // navigate. Keep the live editor if the user declines. Do not guess a history delta.
    if (currentRoute.name === 'menu' && canLeaveScreen && sameAccount() && !logoutInProgress &&
        !canLeaveScreen(window.location.href)) {
      history.pushState(null, '', renderedUrl)
      return
    }
    // popstate/hashchange are notifications, not cancellation points. Follow the actual URL
    // even for unknown entries or overlapping traversals; retain dirty editors before unmount.
    const venueId = parsePositiveInt(new URLSearchParams(window.location.search).get('venueId'))
    if (venueId !== selectedVenueId) {
      if (options.browser || accessList.some(item => item.duty)) {
        // A browser history entry may point at a different or revoked workplace.
        // Ignore a second hashchange for this traversal. Bind the route only to a fresh /me.
        renderedUrl = window.location.href
        startPending = defaultEntry()
        revalidateVenueAccess()
        return
      }
      refs.venueSelect.value = venueId && accessList.some((item) => item.venueId === venueId) ? String(venueId) : ''
      updateAccessFromSelection()
    }
    render()
    notifyRouteChange()
  }
  const onNavigate = (event: Event) => {
    const next = event as NavigationEvent
    if (event.defaultPrevented) return
    if (returning && next.navigationType === 'traverse' && next.destination.key === returning.source &&
      next.destination.url === renderedUrl) return
    const source = returning?.source ?? navigation?.currentEntry?.key
    // During an interrupted return, location already belongs to the intermediate entry.
    const sourceUrl = returning ? renderedUrl : window.location.href
    if (!next.destination.sameDocument || next.destination.url === sourceUrl ||
      !event.cancelable || !canLeaveScreen || canLeaveScreen(next.destination.url)) {
      returning = null
      return
    }

    // WebKit advances the history cursor even after a cancelled traverse. Keep the editor
    // mounted and return to the exact entry without rewriting history or guessing a delta.
    const target = next.destination.key
    if ((currentSettings || currentRoute.name === 'menu') && navigator.vendor === 'Apple Computer, Inc.' && next.navigationType === 'traverse' &&
      next.canIntercept && source && target && source !== target && navigation?.traverseTo && typeof next.intercept === 'function') {
      const trip = { source, target }
      next.intercept({
        focusReset: 'manual', scroll: 'manual',
        handler: async () => {
          try {
            // Let any overlapping native traversal take ownership before scheduling a return.
            await new Promise<void>(resolve => window.setTimeout(resolve, 0))
            if (!disposed && returning === trip && navigation.currentEntry?.key === target) {
              const { committed, finished } = navigation.traverseTo(source)
              await Promise.all([committed, finished])
            }
          } catch {
            // If the entry disappeared, follow the actual route with the normal draft fallback.
          } finally {
            if (returning === trip) {
              returning = null
              if (!disposed) onHashChange()
            }
          }
        }
      })
      returning = trip
      return
    }
    // A blocked hash change or pushState must not cancel an earlier return to the editor.
    event.preventDefault()
  }
  const onEntryChange = () => {
    // replaceState during venue selection is synchronous; let the caller finish first.
    queueMicrotask(() => { if (!disposed) onHashChange() })
  }
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if ((currentSettings && needsRetention(currentSettings)) || [...drafts.values()].some(needsRetention) || currentSchedule?.controller.hasUnsavedChanges() || currentSchedule?.controller.isSaving() || [...scheduleSessions.values()].some((session) => session.controller.hasUnsavedChanges() || session.controller.isSaving())) {
      event.preventDefault()
      event.returnValue = ''
    }
  }

  const onLinkClick = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]')
    if (link && isStaffMonitorOnly()) { event.preventDefault(); return }
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
      event.altKey || (link.target && link.target !== '_self') || link.hasAttribute('download')) return
    if (link.hash !== window.location.hash && canLeaveScreen && !canLeaveScreen(link.href)) event.preventDefault()
  }
  root.addEventListener('click', onLinkClick)
  navigation?.addEventListener('navigate', onNavigate)
  navigation?.addEventListener('currententrychange', onEntryChange)
  window.addEventListener('beforeunload', beforeUnload)
  window.addEventListener('popstate', onHashChange)
  window.addEventListener('hashchange', onHashChange)
  disposables.push(onDutyRequired(id => {
    if (disposed || !sameAccount() || logoutInProgress || selectedVenueId !== id) return
    // A new shift could start before /me returns. Drop the denied venue's editors now.
    accessList = accessList.filter(access => access.venueId !== id)
    pruneDrafts()
    revalidateVenueAccess()
  }))
  const workWebApp = getTelegramContext().webApp
  if (managedWork) {
    document.addEventListener('visibilitychange', workLifecycle)
    window.addEventListener('online', workLifecycle)
    window.addEventListener('offline', workLifecycle)
    window.addEventListener('pageshow', workLifecycle)
    if (options.browser) window.addEventListener('pagehide', pauseBrowserWork)
    workWebApp?.onEvent?.('activated', workLifecycle)
    workWebApp?.onEvent?.('deactivated', workLifecycle)
  }
  // The event monitor already checks every 15 seconds. For staff screens without that
  // permission, an active access read still keeps the legitimate working session alive.
  const workHeartbeat = managedWork ? window.setInterval(() => {
    if (!sameAccount()) { handleStaffAccountChange(); return }
    if (hasStaffCredential() && ((!eventMonitor && selectedVenueId) || recoveryPending)) void recoverWork()
  }, 15000) : undefined
  void loadAccess()
  render()
  notifyRouteChange()

  return () => {
    disposed = true
    pendingAssignment = undefined
    teamPosition = undefined
    planningKey = undefined
    dutyPanel?.dispose()
    window.clearInterval(workHeartbeat)
    window.clearTimeout(recoveryTimer)
    document.removeEventListener('visibilitychange', workLifecycle)
    window.removeEventListener('online', workLifecycle)
    window.removeEventListener('offline', workLifecycle)
    window.removeEventListener('pageshow', workLifecycle)
    if (options.browser) window.removeEventListener('pagehide', pauseBrowserWork)
    workWebApp?.offEvent?.('activated', workLifecycle)
    workWebApp?.offEvent?.('deactivated', workLifecycle)
    disposeStaffSurface()
    disposeEventMonitor()
    accessAbort?.abort()
    accessAbort = null
    conversationUnreadAbort?.abort()
    conversationUnreadAbort = null
    root.removeEventListener('click', onLinkClick)
    navigation?.removeEventListener('navigate', onNavigate)
    navigation?.removeEventListener('currententrychange', onEntryChange)
    window.removeEventListener('beforeunload', beforeUnload)
    window.removeEventListener('popstate', onHashChange)
    window.removeEventListener('hashchange', onHashChange)
    currentDispose?.()
    drafts.forEach((draft) => draft.dispose())
    drafts.clear()
    scheduleSessions.forEach((session) => session.dispose())
    scheduleSessions.clear()
    photoSessions.forEach((session) => session.dispose())
    photoSessions.clear()
    unbindBackButton()
    disposables.forEach((dispose) => dispose())
  }
}
