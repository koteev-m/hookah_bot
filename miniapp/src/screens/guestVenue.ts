import { loadBrandingImage, type BrandingImage } from '../shared/api/venueBranding'
import { brandingArtwork, formatVenueTodaySchedule, setBrandingAccent, setBrandingTitle, showBrandingArtwork } from '../shared/ui/venueBranding'
import { renderGuestPromotion } from './guestPromotions'
import { isPersonalVenueBrowse } from '../shared/state/venueBrowseContext'
import { createInfoMediaPreview, type InfoMediaLoader } from '../shared/ui/infoMediaPreview'
import { loadInfoMediaContent } from '../shared/api/infoMediaContent'
import { requestBinary } from '../shared/api/request'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  guestAddFavoriteVenue,
  guestGetStaffCallStatus,
  guestGetVenue,
  guestGetVenueInfoSections,
  guestGetVenueMenu,
  guestRemoveFavoriteVenue,
  guestStaffCall
} from '../shared/api/guestApi'
import type {
  GuestVenuePromotionDto,
  GuestVenueDateExceptionDto,
  GuestVenueScheduleDayDto,
  GuestTodayStaffDto,
  MenuCategoryDto,
  MenuItemDto,
  MenuItemOptionDto,
  MenuResponse,
  StaffCallStatusDto,
  VenueDto,
  VenueInfoSectionDto,
  VenueInfoSectionsResponse,
} from '../shared/api/guestDtos'
import { venueGetGuestPreview } from '../shared/api/venueApi'
import type {
  VenueGuestPreviewMode,
  VenueGuestPreviewResponse
} from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { parsePositiveInt } from '../shared/parse'
import { updateItemCache } from '../shared/state/itemCache'
import {
  addToCart,
  getCartSnapshot,
  removeFromCart,
  replaceCartLineOption,
  subscribeCart
} from '../shared/state/cartStore'
import {
  getTableContext,
  subscribe as subscribeTable,
  type TableContextSnapshot
} from '../shared/state/tableContext'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { guestRouteHash } from '../shared/guestNavigation'
import { guestMenuPhotos, type GuestPhotoMemory } from '../shared/ui/guestMenuPhotos'
import { menuPhotoId, menuPhotoImage } from '../shared/ui/menuPhoto'
import { formatPrice } from '../shared/ui/price'
import { formatGuestCartEstimate } from '../shared/utils/guestCartPricing'
import { showToast } from '../shared/ui/toast'
import { renderGuestShiftExtensionCard, type GuestShiftExtensionAvailability } from './guestShiftExtension'
import { createGuestMenuFavorites } from './guestMenuFavorites'

const MAX_ITEM_QTY = 50
const MAX_STAFF_COMMENT_LENGTH = 500
const MAX_ITEM_PREFERENCE_NOTE_LENGTH = 200
const STAFF_CALL_STATUS_POLL_MS = 10000
const HOOKAH_ITEM_NOTE_PLACEHOLDER = 'Например: покрепче, полегче, больше мяты, без ментола'
const DEFAULT_ITEM_NOTE_PLACEHOLDER = 'Например: без сахара, без льда, потеплее'

type VenueScreenOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number | null
  openStaffCall?: boolean
  focusHeading?: boolean
  replaceCartLineRef?: string | null
  onBookVenue?: (venueId: number) => void
  onAskVenue?: (venueId: number) => void
  onOpenCatalog?: () => void
  onOpenHelp?: (venueId: number) => void
  onBack?: () => void
  navigate?: (hash: string, options?: { replace?: boolean; parent?: string }) => void
  bindMenuItemRoute?: (sync: () => void) => void
  readOnlyPreview?: boolean
  photoMemory?: GuestPhotoMemory
  bookingSummary?: HTMLElement
  visitActions?: HTMLElement
  onPreviewLoaded?: (
    preview: Pick<VenueGuestPreviewResponse, 'mode' | 'venueAvailabilityLabel'>
  ) => void
}

type MenuItemRefs = {
  item: MenuItemDto
  row: HTMLElement
  openButton: HTMLButtonElement
  favoriteButton: HTMLButtonElement | null
  orderControls: HTMLDivElement
  qtyLabel: HTMLSpanElement
  addButton: HTMLButtonElement
  minusButton: HTMLButtonElement
  plusButton: HTMLButtonElement
  qtyControls: HTMLDivElement
  isAvailable: boolean
  hasOptions: boolean
}

type VenueRefs = {
  status: HTMLParagraphElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
  header: HTMLDivElement
  venueTitle: HTMLHeadingElement
  venueLocation: HTMLParagraphElement
  venueSchedule: HTMLParagraphElement
  previewRouteLink: HTMLAnchorElement | null
  maps: HTMLDetailsElement
  mapLinks: HTMLDivElement
  copyAddressButton: HTMLButtonElement
  favoriteButton: HTMLButtonElement
  bookingButton: HTMLButtonElement
  questionButton: HTMLButtonElement
  extensionSlot: HTMLDivElement
  promotionsSlot: HTMLDivElement
  todayStaffSlot: HTMLDivElement
  menuBody: HTMLDivElement
  message: HTMLParagraphElement
  retryButton: HTMLButtonElement
  staffSlot: HTMLDivElement
  staffStatusCard: HTMLElement
  staffStatusTitle: HTMLElement
  staffStatusReason: HTMLParagraphElement
  staffStatusMeta: HTMLParagraphElement
  staffStatusDetail: HTMLParagraphElement
  staffModalOverlay: HTMLDivElement
  staffCard: HTMLDivElement
  staffReason: HTMLSelectElement
  staffComment: HTMLTextAreaElement
  staffCounter: HTMLParagraphElement
  staffButton: HTMLButtonElement
  staffCloseButton: HTMLButtonElement
  staffMessage: HTMLParagraphElement
  staffError: HTMLDivElement
  staffErrorTitle: HTMLHeadingElement
  staffErrorMessage: HTMLParagraphElement
  staffErrorActions: HTMLDivElement
  staffErrorDetails: HTMLDivElement
  staffDisabledReason: HTMLParagraphElement
}

type StaffCallTone = 'pending' | 'success' | 'done' | 'error'

const EMPTY_PREVIEW_TABLE_CONTEXT: TableContextSnapshot = {
  status: 'missing',
  tableToken: null,
  tableId: null,
  tableSessionId: null,
  tableSessionStatus: null,
  tableSessionActive: false,
  tableSessionInactiveReason: null,
  tableNumber: null,
  venueName: null,
  venueId: null,
  available: null,
  unavailableReason: null,
  tableLabel: null,
  orderAllowed: false,
  blockReasonText: null,
  error: null
}

const GUEST_PREVIEW_UNAVAILABLE_MESSAGE = 'Заведение сейчас недоступно для гостевого просмотра.'
function buildApiDeps(isDebug: boolean) {
  return { isDebug, getAccessToken, clearSession }
}

function resolveTableHint(snapshot: ReturnType<typeof getTableContext>): string | null {
  switch (snapshot.status) {
    case 'missing':
      return 'Сначала отсканируйте QR'
    case 'invalid':
      return 'Некорректный QR. Обновите и попробуйте снова.'
    case 'notFound':
      return 'Стол не найден / обновите QR'
    case 'resolving':
      return 'Загрузка стола…'
    case 'error':
      return 'Не удалось загрузить стол. Попробуйте позже.'
    case 'resolved':
      if (!snapshot.tableToken) {
        return 'Сначала отсканируйте QR'
      }
      if (!snapshot.orderAllowed) {
        return snapshot.blockReasonText ?? 'Заказы временно недоступны.'
      }
      return null
    default:
      return null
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

function buildVenueDom(root: HTMLDivElement, readOnlyPreview: boolean): VenueRefs {
  const wrapper = el('div', { className: 'venue-screen' })
  const header = el('div', { className: 'venue-header' })
  const venueTitle = el(readOnlyPreview ? 'h3' : 'h1', { text: '' })
  const venueLocation = el('p', { className: 'venue-location' })
  const venueSchedule = el('p', { className: 'venue-location guest-today-schedule' })
  const maps = el('details', { className: 'guest-map-options' })
  maps.hidden = true
  const mapLinks = el('div', { className: 'guest-map-links' })
  const copyAddressButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Скопировать адрес'
  })
  append(maps, el('summary', { text: 'Как добраться' }), mapLinks)
  if (!readOnlyPreview) maps.appendChild(copyAddressButton)
  const previewRouteLink = readOnlyPreview ? el('a', {
    className: 'button-secondary button-small venue-route-link', text: 'Построить маршрут'
  }) : null
  if (previewRouteLink) {
    previewRouteLink.target = '_blank'
    previewRouteLink.rel = 'noopener noreferrer'
  }
  const favoriteButton = el('button', {
    className: 'button-secondary button-small favorite-toggle',
    text: 'В избранное'
  }) as HTMLButtonElement
  favoriteButton.setAttribute('aria-pressed', 'false')
  const bookingButton = el('button', { className: 'button-secondary button-small', text: 'Забронировать' }) as HTMLButtonElement
  const questionButton = el('button', { className: 'button-secondary button-small', text: 'Задать вопрос' }) as HTMLButtonElement
  const extras = el('div', { className: 'guest-venue-extras' })
  append(extras, questionButton, favoriteButton)
  append(header, venueTitle, venueLocation, venueSchedule, bookingButton, extras, maps,
    previewRouteLink, readOnlyPreview ? copyAddressButton : null)

  const status = el('p', { className: 'status', text: '' })
  status.setAttribute('role', 'status')
  const message = el('p', { className: 'status menu-message', text: '' })

  const retryButton = el('button', { className: 'button-secondary button-small guest-venue-refresh', text: 'Обновить' })

  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  const staffSlot = el('div', { className: 'staff-call-slot' }) as HTMLDivElement
  const promotionsSlot = el('div', { className: 'guest-venue-promotions-slot' }) as HTMLDivElement
  const todayStaffSlot = el('div', { className: 'guest-today-staff-slot' }) as HTMLDivElement
  const staffStatusCard = el('section', { className: 'card staff-call-status' })
  const staffStatusTitle = el('h4', { text: '' })
  const staffStatusReason = el('p', { className: 'staff-call-status-reason', text: '' })
  const staffStatusMeta = el('p', { className: 'staff-call-status-meta', text: '' })
  const staffStatusDetail = el('p', { className: 'staff-call-status-detail', text: '' })
  append(staffStatusCard, staffStatusTitle, staffStatusReason, staffStatusMeta, staffStatusDetail)
  const staffModalOverlay = el('div', { className: 'venue-modal-overlay staff-call-overlay' }) as HTMLDivElement
  staffModalOverlay.hidden = true
  const staffCard = el('div', { className: 'card venue-modal staff-call' }) as HTMLDivElement
  const staffTitle = el('h3', { text: 'Вызвать персонал' })
  const staffHelper = el('p', {
    className: 'staff-call-helper',
    text: 'Выберите причину и при необходимости добавьте комментарий.'
  })
  const staffCloseButton = el('button', { className: 'button-secondary', text: 'Отмена' }) as HTMLButtonElement
  const staffReasonLabel = el('p', { className: 'field-label', text: 'Причина' })
  const staffReason = document.createElement('select')
  staffReason.className = 'staff-select'
  staffReason.appendChild(new Option('Замена углей', 'COALS'))
  staffReason.appendChild(new Option('Консультация', 'COME'))
  staffReason.appendChild(new Option('Другое', 'OTHER'))
  const staffCommentLabel = el('p', { className: 'field-label', text: 'Комментарий (необязательно)' })
  const staffComment = document.createElement('textarea')
  staffComment.className = 'staff-comment'
  staffComment.maxLength = MAX_STAFF_COMMENT_LENGTH
  staffComment.rows = 2
  staffComment.placeholder = 'Комментарий для персонала'
  const staffCounter = el('p', { className: 'field-counter', text: `0/${MAX_STAFF_COMMENT_LENGTH}` })
  const staffMessage = el('p', { className: 'staff-message', text: '' })
  staffMessage.hidden = true
  const staffButton = el('button', { text: 'Вызвать персонал' }) as HTMLButtonElement
  const staffError = el('div', { className: 'error-card' })
  staffError.hidden = true
  const staffErrorTitle = el('h3')
  const staffErrorMessage = el('p')
  const staffErrorActions = el('div', { className: 'error-actions' })
  const staffErrorDetails = el('div')
  append(staffError, staffErrorTitle, staffErrorMessage, staffErrorActions, staffErrorDetails)
  const staffDisabledReason = el('p', { className: 'disabled-reason', text: '' })
  staffDisabledReason.hidden = true
  const staffActions = el('div', { className: 'staff-call-actions' })
  append(staffActions, staffButton, staffCloseButton)
  append(staffCard, staffTitle, staffHelper, staffReasonLabel, staffReason, staffCommentLabel, staffComment, staffCounter, staffMessage, staffError, staffActions, staffDisabledReason)
  staffModalOverlay.appendChild(staffCard)

  const menuBody = el('div', { className: 'menu-body' })
  const extensionSlot = el('div', { className: 'shift-extension-slot' }) as HTMLDivElement

  append(
    wrapper,
    header,
    promotionsSlot,
    staffSlot,
    status,
    message,
    error,
    menuBody,
    todayStaffSlot,
    retryButton,
    staffModalOverlay
  )
  root.replaceChildren(wrapper)

  return {
    status,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails,
    header,
    venueTitle,
    venueLocation,
    venueSchedule,
    previewRouteLink,
    maps,
    mapLinks,
    copyAddressButton,
    favoriteButton,
    bookingButton,
    questionButton,
    extensionSlot,
    promotionsSlot,
    todayStaffSlot,
    menuBody,
    message,
    retryButton,
    staffSlot,
    staffStatusCard,
    staffStatusTitle,
    staffStatusReason,
    staffStatusMeta,
    staffStatusDetail,
    staffModalOverlay,
    staffCard,
    staffReason,
    staffComment,
    staffCounter,
    staffButton,
    staffCloseButton,
    staffMessage,
    staffError,
    staffErrorTitle,
    staffErrorMessage,
    staffErrorActions,
    staffErrorDetails,
    staffDisabledReason
  }
}

function renderGuestPromotions(promotions: GuestVenuePromotionDto[], timezone?: string | null): HTMLElement | null {
  if (!promotions.length) return null
  const section = el('section', { className: 'card guest-venue-promotions' })
  section.appendChild(el('h4', { text: 'Акции' }))
  const list = el('div', { className: 'guest-venue-promotion-list' })
  promotions.forEach((promotion) => {
    list.appendChild(renderGuestPromotion(promotion, timezone))
  })
  section.appendChild(list)
  return section
}

function renderMenuCategory(
  category: Pick<MenuCategoryDto, 'name' | 'items'>,
  itemRefs: Map<number, MenuItemRefs>,
  renderThumbnail: (item: MenuItemDto) => HTMLElement | null,
  showFavorite: boolean
) {
  const categorySection = el('section', { className: 'menu-category' })
  const title = el('h4', { text: category.name })
  const list = el('div', { className: 'menu-items' })

  category.items.forEach((item) => {
    const itemOptions = getAvailableItemOptions(item)
    const row = el('div', { className: 'menu-item' })
    row.dataset.menuItemId = String(item.id)
    const summary = el('div', { className: 'menu-item-summary' })
    const text = el('div', { className: 'menu-item-summary-text' })
    const openButton = el('button', { className: 'menu-item-open' })
    openButton.type = 'button'
    openButton.setAttribute('aria-label', `Открыть позицию «${item.name}»`)
    const info = el('span', { className: 'menu-item-info' })
    const name = el('strong', { text: item.name })
    const price = el('strong', { id: `guest-menu-price-${item.id}`, text: formatPrice(item.priceMinor, item.currency) })
    openButton.setAttribute('aria-describedby', price.id)
    const priceLine = el('div', { className: 'menu-item-price-line' })
    priceLine.appendChild(price)
    append(info, name)
    if (item.description) info.appendChild(el('span', { className: 'menu-item-description', text: item.description }))
    openButton.appendChild(info)
    append(text, openButton, priceLine)
    append(summary, text, renderThumbnail(item))

    const controls = el('div', { className: 'menu-item-controls' })
    controls.hidden = true
    const addButton = el('button', {
      className: 'button-small',
      text: itemOptions.length > 0 ? 'Выбрать' : 'Добавить'
    }) as HTMLButtonElement
    const qtyControls = el('div', { className: 'qty-controls' }) as HTMLDivElement
    const minusButton = el('button', { className: 'button-small', text: '−' }) as HTMLButtonElement
    const qtyLabel = el('span', { className: 'qty-label', text: '0' }) as HTMLSpanElement
    const plusButton = el('button', { className: 'button-small', text: '+' }) as HTMLButtonElement
    append(qtyControls, minusButton, qtyLabel, plusButton)
    append(controls, addButton, qtyControls)
    const favoriteButton = showFavorite && item.isAvailable
      ? el('button', { className: 'button-small button-secondary favorite-toggle menu-item-favorite', text: '♡' })
      : null
    if (favoriteButton) {
      favoriteButton.type = 'button'
      favoriteButton.hidden = true
      favoriteButton.dataset.testid = `favorite-menu-item-${item.id}`
      priceLine.appendChild(favoriteButton)
    }

    if (!item.isAvailable) {
      const badge = el('span', { className: 'menu-item-badge', text: 'Нет в наличии' })
      info.appendChild(badge)
      addButton.disabled = true
      plusButton.disabled = true
    }

    itemRefs.set(item.id, {
      item,
      row,
      openButton,
      favoriteButton,
      orderControls: controls,
      qtyLabel,
      addButton,
      minusButton,
      plusButton,
      qtyControls,
      isAvailable: item.isAvailable,
      hasOptions: itemOptions.length > 0
    })

    append(row, summary, controls)
    list.appendChild(row)
  })

  append(categorySection, title, list)
  return categorySection
}

function getAvailableItemOptions(item: MenuItemDto): MenuItemOptionDto[] {
  return (item.options ?? []).filter((option) => option.isAvailable !== false)
}

function isKnownNonHookahMenuType(value: string | null | undefined) {
  return value === 'DRINK' || value === 'FOOD' || value === 'TEA'
}

function hasHookahContextText(value: string | null | undefined) {
  const normalized = value?.trim().toLocaleLowerCase('ru-RU') ?? ''
  return (
    normalized.includes('кальян') ||
    normalized.includes('hookah') ||
    normalized.includes('табак') ||
    normalized.includes('вкус') ||
    normalized.includes('чаша') ||
    normalized.includes('крепост') ||
    normalized.includes('мят') ||
    normalized.includes('ментол')
  )
}

function isHookahMenuContext(item: MenuItemDto, category?: MenuCategoryDto | null) {
  const itemType = item.effectiveItemType ?? item.itemType
  if (itemType === 'HOOKAH') return true
  if (isKnownNonHookahMenuType(itemType)) return false
  if (category?.categoryType === 'HOOKAH') return true
  if (isKnownNonHookahMenuType(category?.categoryType)) return false
  return [category?.name, item.name, ...(item.options ?? []).map((option) => option.name)].some(hasHookahContextText)
}

function findMenuItemCategory(item: MenuItemDto, categories: MenuCategoryDto[]) {
  return categories.find((category) => category.items.some((candidate) => candidate.id === item.id)) ?? null
}

function getOptionCopy(item: MenuItemDto, category?: MenuCategoryDto | null) {
  const isHookah = isHookahMenuContext(item, category)
  return {
    chooseTitle: isHookah ? 'Выберите вкус' : 'Выберите опцию',
    selectedLabel: isHookah ? 'Вкус' : 'Опция',
    backToChoice: isHookah ? '← К выбору вкуса' : '← К выбору опции',
    notePlaceholder: isHookah ? HOOKAH_ITEM_NOTE_PLACEHOLDER : DEFAULT_ITEM_NOTE_PLACEHOLDER
  }
}

function formatOptionButtonText(option: MenuItemOptionDto, currency: string): string {
  if (option.priceDeltaMinor > 0) {
    return `${option.name} +${formatPrice(option.priceDeltaMinor, currency)}`
  }
  if (option.priceDeltaMinor < 0) {
    return `${option.name} ${formatPrice(option.priceDeltaMinor, currency)}`
  }
  return `${option.name} · Без доплаты`
}

function isActiveStaffCallStatus(status: string | null | undefined) {
  return status === 'NEW' || status === 'ACK'
}

function staffCallStatusTone(status: string | null | undefined): StaffCallTone {
  if (status === 'NEW') return 'pending'
  if (status === 'ACK') return 'success'
  if (status === 'DONE') return 'done'
  return 'error'
}

function staffCallStatusTitle(status: string | null | undefined, fallback: string) {
  if (status === 'NEW') return '🟡 Вызов отправлен'
  if (status === 'ACK') return '🟢 Персонал принял вызов'
  if (status === 'DONE') return '✅ Вызов выполнен'
  if (status === 'CANCELLED') return 'Вызов отменён'
  return fallback
}

function staffCallStatusDetail(status: string | null | undefined, tableNumber: string | null | undefined) {
  if (status === 'NEW') return 'Ожидаем подтверждения персонала.'
  if (status === 'ACK') {
    return tableNumber ? `Сотрудник скоро подойдёт к столу №${tableNumber}.` : 'Сотрудник скоро подойдёт.'
  }
  if (status === 'DONE') return 'Можно снова вызвать персонал, если потребуется.'
  if (status === 'CANCELLED') return 'Если помощь всё ещё нужна, отправьте новый вызов.'
  return ''
}

function formatStaffCallTime(epochSeconds: number | null | undefined) {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return ''
  return new Date(epochSeconds * 1000).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit'
  })
}



function formatGuestScheduleDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value
}

function guestScheduleDayLabel(weekday: number): string {
  return ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'][weekday - 1] ?? String(weekday)
}

function guestScheduleHoursLabel(
  hours: Pick<GuestVenueScheduleDayDto, 'opensAt' | 'closesAt' | 'isClosed'>
): string {
  if (hours.isClosed) return 'Закрыто'
  if (hours.opensAt === hours.closesAt) return 'Круглосуточно'
  return `${hours.opensAt}–${hours.closesAt}`
}

function renderGuestSchedule(
  weeklyHours: GuestVenueScheduleDayDto[],
  dateExceptions: GuestVenueDateExceptionDto[],
  collapsible: boolean
): HTMLElement | null {
  if (!weeklyHours.length && !dateExceptions.length) return null

  const section = el(collapsible ? 'details' : 'section', { className: 'card venue-info-section guest-venue-schedule' })
  section.appendChild(el(collapsible ? 'summary' : 'h4', { text: 'График работы' }))

  if (weeklyHours.length) {
    const weeklyList = el('div', { className: 'guest-venue-schedule-list' })
    weeklyHours.forEach((day) => {
      weeklyList.appendChild(
        el('p', {
          text: `${guestScheduleDayLabel(day.weekday)} · ${guestScheduleHoursLabel(day)}`
        })
      )
    })
    section.appendChild(weeklyList)
  }

  if (dateExceptions.length) {
    section.appendChild(el('h5', { text: 'Исключения по датам' }))
    const exceptionList = el('div', { className: 'guest-venue-schedule-list' })
    dateExceptions.forEach((exception) => {
      const item = el('div', { className: 'guest-venue-schedule-exception' })
      item.appendChild(
        el('p', {
          text: `${formatGuestScheduleDate(exception.serviceDate)} · ${guestScheduleHoursLabel(exception)}`
        })
      )
      const guestNote = exception.guestNote?.trim()
      if (guestNote) {
        item.appendChild(el('p', { className: 'status', text: guestNote }))
      }
      exceptionList.appendChild(item)
    })
    section.appendChild(exceptionList)
  }

  return section
}

function formatStaffSubtype(subtype: string): string {
  switch (subtype) {
    case 'hookah_master':
      return 'Кальянный мастер'
    case 'waiter':
      return 'Официант'
    case 'admin':
      return 'Администратор'
    case 'other':
      return 'Сотрудник'
    default:
      return subtype
  }
}

function renderTodayStaff(staff: GuestTodayStaffDto[], loadPhoto: (person: GuestTodayStaffDto, avatar: HTMLElement) => void) {
  if (!staff.length) return null
  const section = el('section', { className: 'card guest-today-staff' })
  section.appendChild(el('h4', { text: 'Сегодня работают' }))
  const list = el('div', { className: 'guest-today-staff-list' })
  staff.forEach((person) => {
    const item = el('article', { className: 'guest-today-staff-item' })
    const avatar = el('div', {
      className: 'guest-today-staff-avatar',
      text: person.displayName.trim().charAt(0).toLocaleUpperCase('ru-RU') || '•'
    })
    loadPhoto(person, avatar)
    const body = el('div', { className: 'guest-today-staff-body' })
    body.appendChild(el('strong', { text: person.displayName }))
    body.appendChild(
      el('p', {
        className: 'venue-order-sub',
        text: person.roleLabel?.trim() || formatStaffSubtype(person.subtype)
      })
    )
    const tags = person.tags?.filter(Boolean) ?? []
    if (tags.length) {
      body.appendChild(el('p', { className: 'guest-today-staff-tags', text: tags.join(', ') }))
    }
    const bio = person.bio?.trim()
    if (bio) {
      body.appendChild(el('p', { className: 'guest-today-staff-bio', text: bio.length > 140 ? `${bio.slice(0, 137)}...` : bio }))
    }
    append(item, avatar, body)
    list.appendChild(item)
  })
  section.appendChild(list)
  return section
}

function normalizeInfoMedia(section: VenueInfoSectionDto) {
  return Array.isArray(section.media)
    ? section.media.filter((media) => typeof media.url === 'string' && media.url.trim().length > 0)
    : []
}

function resolveInfoMediaCount(section: VenueInfoSectionDto, mediaItems: ReturnType<typeof normalizeInfoMedia>) {
  return typeof section.mediaCount === 'number' && Number.isFinite(section.mediaCount)
    ? section.mediaCount
    : mediaItems.length
}

function renderInfoSection(
  section: VenueInfoSectionDto,
  loadMedia: (url: string) => InfoMediaLoader,
  disposables: Array<() => void>,
  initiallyOpen = false
) {
  const sectionCard = el('details', { className: 'card venue-info-section' })
  const title = section.displayTitle?.trim() || section.title?.trim() || 'Материалы заведения'
  const summary = el('summary')
  const pageCount = el('span', { className: 'venue-info-count' })
  append(summary, el('span', { text: title }), pageCount)
  const content = el('div', { className: 'venue-info-content' })
  append(sectionCard, summary, content)
  let previews: Array<() => void> = []
  let disposed = false
  let mounted = false
  const clear = () => { mounted = false; previews.forEach(dispose => dispose()); previews = []; content.replaceChildren() }
  const render = () => {
    if (disposed || sectionCard.open && mounted) return
    clear()
    if (!sectionCard.open) return
    mounted = true
    if (section.text?.trim()) content.appendChild(el('p', { text: section.text.trim() }))
    const mediaItems = normalizeInfoMedia(section)
    const list = el('div', { className: 'venue-info-media-list' })
    mediaItems.forEach((media, index) => {
      const type = media.mediaType?.toLowerCase() ?? ''
      const pdf = type === 'pdf' || type === 'application/pdf'
      if (!pdf && !['image', 'photo', 'image/jpeg', 'image/png'].includes(type)) {
        list.appendChild(el('p', { className: 'status', text: 'Этот материал нельзя показать. Обратитесь к заведению.' }))
        return
      }
      const label = mediaItems.length > 1 ? `${title} · ${index + 1}` : title
      const preview = createInfoMediaPreview(pdf ? 'pdf' : 'image', label, loadMedia(media.url!), 'inline')
      preview.element.dataset.mediaIndex = String(index)
      previews.push(preview.dispose)
      list.appendChild(preview.element)
    })
    if (!mediaItems.length && resolveInfoMediaCount(section, mediaItems) > 0) {
      list.appendChild(el('p', { className: 'status', text: 'Материал пока не удалось показать.' }))
    }
    content.appendChild(list)
  }
  const knownPages = new Map<number, number>()
  sectionCard.addEventListener('info-media-pages', event => {
    const count = (event as CustomEvent<number>).detail
    if (count > 0 && event.target instanceof HTMLElement) knownPages.set(Number(event.target.dataset.mediaIndex), count)
    const total = Math.max(0, ...knownPages.values())
    const form = new Intl.PluralRules('ru').select(total)
    pageCount.textContent = total > 1 ? `${total} ${form === 'one' ? 'страница' : form === 'few' ? 'страницы' : 'страниц'}` : ''
  })
  sectionCard.addEventListener('toggle', render)
  if (initiallyOpen) sectionCard.open = true
  disposables.push(() => { disposed = true; clear() })
  return sectionCard
}

function isVenueGuestPreviewMode(value: string): value is VenueGuestPreviewMode {
  return value === 'PUBLISHED_PUBLIC' || value === 'PRIVATE_DRAFT'
}

function isValidVenueGuestPreviewEnvelope(
  data: VenueGuestPreviewResponse,
  venueId: number
): boolean {
  return (
    isVenueGuestPreviewMode(data.mode) &&
    data.source === 'SAVED_STATE' &&
    data.venue?.id === venueId &&
    Array.isArray(data.infoSections)
  )
}

function scopedInfoMediaPath(
  backendUrl: string,
  venueId: number | null,
  mediaUrl: string,
  allowPrivate: boolean
): { path: string | null; blocked: boolean } {
  if (venueId == null || !Number.isSafeInteger(venueId) || venueId <= 0) {
    return { path: null, blocked: true }
  }
  try {
    const backend = new URL(backendUrl || window.location.origin, window.location.origin)
    const media = new URL(mediaUrl, backend)
    const privatePreviewPath = new RegExp(
      `^/api/venue/${venueId}/guest-preview/info-sections/\\d+/media/(?:\\d+|[a-f0-9-]{36})$`
    )
    const publishedPreviewPath = new RegExp(
      `^/api/guest/venue/${venueId}/info-sections/\\d+/media/(?:\\d+|[a-f0-9-]{36})$`
    )
    if (media.origin !== backend.origin || !media.pathname.startsWith('/api/')) {
      return { path: null, blocked: true }
    }
    const expectedPath = allowPrivate ? privatePreviewPath : publishedPreviewPath
    if (media.search || media.hash || media.username || media.password || !expectedPath.test(media.pathname)) {
      return { path: null, blocked: true }
    }
    return { path: media.pathname, blocked: false }
  } catch {
    return { path: null, blocked: true }
  }
}

function updateItemControls(refs: MenuItemRefs, qty: number, canOrder: boolean) {
  refs.qtyLabel.textContent = String(qty)
  refs.orderControls.hidden = !canOrder
  if (!canOrder) {
    refs.addButton.hidden = true
    refs.qtyControls.style.display = 'none'
    refs.addButton.disabled = true
    refs.minusButton.disabled = true
    refs.plusButton.disabled = true
    return
  }
  if (refs.hasOptions) {
    refs.addButton.hidden = false
    refs.addButton.textContent = 'Выбрать'
    refs.qtyControls.style.display = 'none'
    refs.addButton.disabled = !refs.isAvailable
    refs.minusButton.disabled = true
    refs.plusButton.disabled = true
    return
  }
  refs.addButton.hidden = qty > 0
  refs.qtyControls.style.display = qty === 0 ? 'none' : 'inline-flex'
  refs.minusButton.disabled = qty <= 0
  refs.plusButton.disabled = qty >= MAX_ITEM_QTY || !refs.isAvailable
  refs.addButton.disabled = !refs.isAvailable
}

export function renderGuestVenueScreen(options: VenueScreenOptions) {
  const { root, backendUrl, isDebug, venueId, onBookVenue, onAskVenue } = options
  const navigate: NonNullable<VenueScreenOptions['navigate']> = options.navigate ?? ((hash: string) => { window.location.hash = hash })
  if (!root) return () => undefined

  const readOnlyPreview = options.readOnlyPreview === true
  let privateMedia = false
  const refs = buildVenueDom(root, readOnlyPreview)
  const menuCart = el('button', { className: 'guest-menu-cart' })
  const menuCartCaption = el('span', { text: 'Корзина' })
  const menuCartEstimate = el('span', { className: 'guest-menu-cart-estimate' })
  menuCart.hidden = true
  menuCart.type = 'button'
  append(menuCart, menuCartCaption, menuCartEstimate)
  if (!readOnlyPreview) refs.menuBody.before(menuCart)
  menuCart.addEventListener('click', () => navigate('#/cart'))
  const venueLayoutStart = document.createComment('venue header position')
  refs.header.before(venueLayoutStart)
  const visitActionHome = options.visitActions?.parentElement
  const visitDetails = el('section', { className: 'guest-table-venue-details' })
  const visitInfo = el('div', { className: 'guest-table-venue-info' })
  visitDetails.hidden = true
  let visitLayoutInline = false
  if (!readOnlyPreview && options.bookingSummary) refs.header.after(options.bookingSummary)
  const routeParams = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
  const mediaKey = !readOnlyPreview ? routeParams.get('media') : null
  refs.bookingButton.disabled = !venueId
  refs.questionButton.disabled = !venueId
  refs.staffCounter.textContent = `${refs.staffComment.value.length}/${MAX_STAFF_COMMENT_LENGTH}`
  if (readOnlyPreview) {
    refs.favoriteButton.remove()
    refs.bookingButton.remove()
    refs.questionButton.remove()
    refs.staffSlot.remove()
    refs.staffModalOverlay.remove()
    refs.retryButton.textContent = 'Повторить'
    refs.retryButton.hidden = true
  }
  const menuButton = el('button', { className: 'guest-venue-menu-button', text: 'Меню' })
  const catalogButton = el('button', { className: 'button-secondary button-small', text: 'Другие заведения' })
  catalogButton.hidden = true
  const brandingActions = el('div', { className: 'guest-venue-brand-actions' })
  if (!readOnlyPreview && venueId) {
    refs.bookingButton.before(menuButton)
    refs.retryButton.before(catalogButton)
    catalogButton.addEventListener('click', () => options.onOpenCatalog?.())
  }
  let disposed = false
  const brandingSlot = el('div', { className: 'guest-venue-branding' })
  brandingSlot.hidden = true
  refs.venueTitle.before(brandingSlot)
  let brandingAbort: AbortController | null = null
  const brandingUrls: string[] = []
  const clearBranding = () => {
    brandingAbort?.abort()
    brandingAbort = null
    for (const url of brandingUrls.splice(0)) URL.revokeObjectURL(url)
    brandingSlot.replaceChildren()
    brandingSlot.hidden = true
    setBrandingAccent(refs.header.parentElement!)
    setBrandingAccent(itemDialog)
    refs.venueTitle.classList.remove('venue-brand-title')
  }
  let focusHeading = options.focusHeading === true
  let menuAbort: AbortController | null = null
  let favoriteAbort: AbortController | null = null
  let staffAbort: AbortController | null = null
  let staffStatusAbort: AbortController | null = null
  let staffStatusTimer: number | null = null
  let staffStatusLoadedForKey: string | null = null
  let isStaffCalling = false
  let isFavoriteMutationPending = false
  let currentIsFavorite = false
  let staffComposeOpen = false
  let staffOpenRequested = !readOnlyPreview && options.openStaffCall === true
  let latestStaffCall: StaffCallStatusDto | null = null
  let messageTimer: number | null = null
  let infoMediaDisposables: Array<() => void> = []
  const clearInfoMedia = () => { infoMediaDisposables.forEach((dispose) => dispose()); infoMediaDisposables = [] }
  const staffPhotoUrls = new Set<string>()
  let staffPhotoAbort: AbortController | null = null
  const clearStaffPhotos = () => { staffPhotoAbort?.abort(); staffPhotoUrls.forEach((url) => URL.revokeObjectURL(url)); staffPhotoUrls.clear() }
  const itemRefs = new Map<number, MenuItemRefs>()
  const favoriteItemStatus = el('p', { className: 'status guest-menu-favorite-status' })
  favoriteItemStatus.setAttribute('role', 'status')
  favoriteItemStatus.hidden = true
  const itemFavorites = !readOnlyPreview && venueId
    ? createGuestMenuFavorites(backendUrl, venueId, buildApiDeps(isDebug), syncMenuFavorites) : null
  if (itemFavorites) refs.menuBody.before(favoriteItemStatus)
  function syncFavoriteItemControls() {
    if (!itemFavorites) return
    favoriteItemStatus.textContent = shouldShowOrderMenu() ? itemFavorites.message() : ''
    favoriteItemStatus.hidden = !favoriteItemStatus.textContent
    for (const { item, favoriteButton } of itemRefs.values()) {
      if (!favoriteButton) continue
      const saved = itemFavorites.has(item.id)
      favoriteButton.textContent = saved ? '♥' : '♡'
      favoriteButton.setAttribute('aria-label', `Избранное · ${item.name}`)
      favoriteButton.setAttribute('aria-pressed', String(saved))
      favoriteButton.dataset.favorite = String(saved)
      favoriteButton.hidden = !itemFavorites.known()
      favoriteButton.disabled = !itemFavorites.enabled()
    }
  }
  let itemDisposables: Array<() => void> = []
  let tableSnapshot = readOnlyPreview ? EMPTY_PREVIEW_TABLE_CONTEXT : getTableContext()
  let renderedOrderMenuMode: boolean | null = null
  let selectedCategoryId: number | 'favorites' | null = null
  let renderedFavoriteItems = ''
  let selectedService: 'shift-extension' | null = null
  let selectedOptionItemId: number | null = null
  let selectedOptionChoice: MenuItemOptionDto | null = null
  const itemDialog = document.createElement('dialog')
  itemDialog.className = 'guest-menu-item-dialog'
  itemDialog.setAttribute('aria-labelledby', 'guest-menu-item-title')
  const itemClose = el('button', { className: 'button-secondary button-small', text: 'Закрыть' })
  itemClose.type = 'button'
  itemClose.autofocus = true
  const itemTitle = el('h2', { id: 'guest-menu-item-title' })
  const itemPrice = el('p', { className: 'menu-item-price' })
  const itemHero = el('div', { className: 'guest-menu-item-hero' })
  const itemControls = el('div')
  const itemFeedback = el('p', { className: 'status menu-item-dialog-feedback' })
  itemFeedback.setAttribute('role', 'status')
  append(itemDialog, append(el('div', { className: 'guest-menu-item-dialog-header' }), itemTitle, itemClose),
    itemHero, itemPrice, itemControls, itemFeedback)
  root.appendChild(itemDialog)
  let itemPhotoDispose: (() => void) | null = null
  let itemOpener: HTMLElement | null = null
  let itemOrderAllowed = false
  let replaceCartLineRef = options.replaceCartLineRef?.trim() || null
  const favoriteTargetId = replaceCartLineRef || readOnlyPreview ? null : parsePositiveInt(routeParams.get('favoriteItemId'))
  const favoriteTargetNotice = el('p', { className: 'status guest-menu-hint', text: 'Эта позиция сейчас недоступна. Выберите другую из меню.' })
  favoriteTargetNotice.setAttribute('role', 'status')
  favoriteTargetNotice.hidden = true
  if (favoriteTargetId != null) refs.menuBody.before(favoriteTargetNotice)
  let favoriteTargetInitialized = false
  let replacementInitialized = false
  let latestCategories: MenuCategoryDto[] = []
  let shiftExtensionAvailability: GuestShiftExtensionAvailability = {
    visible: false,
    enabled: false,
    pending: false,
    unavailableReason: null
  }
  let menuRendererReady = false
  const disposables: Array<() => void> = []
  const extensionDispose = readOnlyPreview
    ? () => undefined
    : renderGuestShiftExtensionCard({
        root: refs.extensionSlot,
        backendUrl,
        isDebug,
        venueId,
        mode: 'menuDetail',
        onAvailabilityChange: (availability) => {
          const wasVisible = shiftExtensionAvailability.visible
          shiftExtensionAvailability = availability
          const closeExtension = !availability.visible && selectedService === 'shift-extension'
          if (closeExtension) {
            selectedService = null
          }
          const categoryListChanged = (wasVisible || availability.visible) &&
            selectedCategoryId === null && selectedOptionItemId === null && selectedService === null
          if (menuRendererReady && renderedOrderMenuMode === true && (categoryListChanged || closeExtension)) {
            renderMenu(latestCategories)
          }
        }
      })

  const setStatus = (text: string) => {
    refs.status.textContent = text
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  const setMessage = (text: string) => {
    if (messageTimer) {
      window.clearTimeout(messageTimer)
      messageTimer = null
    }
    refs.message.textContent = text
    if (text) {
      messageTimer = window.setTimeout(() => {
        refs.message.textContent = ''
        messageTimer = null
      }, 2500)
    }
  }

  const loadInfoMedia = (mediaUrl: string): InfoMediaLoader => async (signal) => {
    const target = scopedInfoMediaPath(backendUrl, venueId, mediaUrl, privateMedia)
    if (disposed || target.blocked || !target.path) throw new Error('Media unavailable')
    return loadInfoMediaContent(backendUrl, target.path, signal, readOnlyPreview)
  }

  const updateFavoriteButton = () => {
    if (readOnlyPreview) return
    refs.favoriteButton.textContent = currentIsFavorite ? 'В избранном' : 'В избранное'
    refs.favoriteButton.dataset.favorite = String(currentIsFavorite)
    refs.favoriteButton.setAttribute('aria-pressed', String(currentIsFavorite))
    refs.favoriteButton.disabled = !venueId || isFavoriteMutationPending
  }

  const handleFavoriteToggle = async () => {
    if (!venueId || isFavoriteMutationPending) return
    const previousState = currentIsFavorite
    currentIsFavorite = !previousState
    isFavoriteMutationPending = true
    setMessage('')
    updateFavoriteButton()

    const controller = new AbortController()
    favoriteAbort = controller
    const result = currentIsFavorite
      ? await guestAddFavoriteVenue(backendUrl, venueId, buildApiDeps(isDebug), controller.signal)
      : await guestRemoveFavoriteVenue(backendUrl, venueId, buildApiDeps(isDebug), controller.signal)
    if (disposed || favoriteAbort !== controller) return
    favoriteAbort = null
    isFavoriteMutationPending = false
    if (!result.ok) {
      currentIsFavorite = previousState
      if (result.error.code !== REQUEST_ABORTED_CODE) {
        setMessage('Не удалось изменить избранное.')
      }
    }
    updateFavoriteButton()
  }

  const setStaffMessage = (text: string, tone: 'default' | 'success' = 'default') => {
    refs.staffMessage.textContent = text
    refs.staffMessage.hidden = !text
    refs.staffMessage.dataset.tone = tone
  }

  const hideStaffError = () => {
    refs.staffError.hidden = true
    refs.staffErrorActions.replaceChildren()
    refs.staffErrorDetails.replaceChildren()
  }

  const showError = (error: ApiErrorInfo) => {
    // requestApi invalidates only the rejected token. A sibling read may already have refreshed it.
    if (readOnlyPreview && normalizeErrorCode(error) === ApiErrorCodes.NOT_FOUND) {
      refs.errorTitle.textContent = 'Предпросмотр недоступен'
      refs.errorMessage.textContent = GUEST_PREVIEW_UNAVAILABLE_MESSAGE
      refs.error.dataset.severity = 'warn'
      renderErrorActions(refs.errorActions, [
        { label: 'Повторить', onClick: () => void loadVenue() }
      ])
      refs.errorDetails.replaceChildren()
      refs.error.hidden = false
      return
    }
    const presentation = presentApiError(error, { isDebug, scope: 'guest-venue' })
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    refs.error.dataset.severity = presentation.severity
    const actions = presentation.actions.map((action) => {
      if (action.label === 'Повторить') {
        return { ...action, onClick: () => void loadVenue() }
      }
      return action
    })
    if (!actions.length) {
      actions.push({
        label: readOnlyPreview ? 'Повторить' : 'Обновить',
        onClick: () => void loadVenue()
      })
    }

    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, {
      isDebug,
      extraNotes: presentation.debugLine ? [presentation.debugLine] : undefined
    })
    if (!readOnlyPreview && venueId && options.onOpenHelp) {
      actions.push({ label: 'Помощь', onClick: () => options.onOpenHelp?.(venueId) })
      renderErrorActions(refs.errorActions, actions)
    }
    refs.error.hidden = false
  }

  const canCallStaff = () =>
    !readOnlyPreview &&
    tableSnapshot.status === 'resolved' &&
    Boolean(tableSnapshot.tableToken) &&
    tableSnapshot.venueId === venueId &&
    tableSnapshot.tableSessionActive &&
    tableSnapshot.available === true
  const canPlaceOrders = () =>
    !readOnlyPreview &&
    tableSnapshot.status === 'resolved' &&
    Boolean(tableSnapshot.tableToken) &&
    tableSnapshot.venueId === venueId &&
    tableSnapshot.orderAllowed
  const isTableVenueContext = () =>
    !readOnlyPreview &&
    tableSnapshot.status === 'resolved' &&
    tableSnapshot.venueId === venueId &&
    tableSnapshot.tableSessionActive &&
    Boolean(tableSnapshot.tableToken) &&
    typeof tableSnapshot.tableSessionId === 'number' &&
    Number.isFinite(tableSnapshot.tableSessionId) &&
    tableSnapshot.tableSessionId > 0
  const updateQuestionAction = () => {
    refs.questionButton.hidden = !venueId || !onAskVenue || isTableVenueContext() || shouldShowOrderMenu()
    refs.questionButton.disabled = !venueId || isTableVenueContext()
  }
  const shouldShowOrderMenu = () => {
    if (readOnlyPreview) return false
    const explicitMenu = routeParams.get('browseMenu')
    return (explicitMenu === '1' || Boolean(replaceCartLineRef) ||
      parsePositiveInt(routeParams.get('menuItemId')) != null ||
      (explicitMenu !== '0' && !isPersonalVenueBrowse(venueId) && canPlaceOrders()))
  }

  const syncVisitLayout = () => {
    const inline = isTableVenueContext() && canPlaceOrders() && shouldShowOrderMenu()
    if (inline === visitLayoutInline) return
    visitLayoutInline = inline
    if (inline) {
      refs.menuBody.after(visitDetails)
      if (options.visitActions) visitDetails.before(options.visitActions, refs.staffSlot)
      append(visitDetails, refs.header, options.bookingSummary ?? null, refs.promotionsSlot, visitInfo, refs.todayStaffSlot)
      visitDetails.hidden = false
    } else {
      visitDetails.hidden = true
      if (options.visitActions && visitActionHome && options.visitActions.parentElement !== visitActionHome) {
        visitActionHome.append(options.visitActions)
      }
      venueLayoutStart.after(refs.header, ...(options.bookingSummary ? [options.bookingSummary] : []),
        refs.promotionsSlot, refs.staffSlot)
      refs.menuBody.after(refs.todayStaffSlot)
      visitDetails.remove()
      visitInfo.replaceChildren()
    }
  }

  const currentStaffStatusParams = () => {
    if (!canCallStaff()) return null
    const tableToken = tableSnapshot.tableToken
    const tableSessionId = tableSnapshot.tableSessionId
    if (!tableToken || typeof tableSessionId !== 'number' || !Number.isFinite(tableSessionId)) {
      return null
    }
    return {
      tableToken,
      tableSessionId,
      key: `${tableToken}:${tableSessionId}`
    }
  }

  const clearStaffRouteFlag = () => {
    if (typeof window === 'undefined' || !venueId) return
    if (!new URLSearchParams(window.location.hash.split('?')[1]).has('staff')) return
    const menu = `#/venue/${venueId}`
    if (options.navigate) options.navigate(menu, { replace: true })
    else window.history.replaceState(window.history.state, '', menu)
  }

  const dispatchStaffActionState = () => {
    if (readOnlyPreview || typeof window === 'undefined') return
    window.dispatchEvent(
      new CustomEvent('hookah:guest-staff-call-state', {
        detail: {
          venueId,
          active: canCallStaff() && isActiveStaffCallStatus(latestStaffCall?.status)
        }
      })
    )
  }

  const stopStaffStatusPolling = () => {
    staffStatusAbort?.abort()
    staffStatusAbort = null
    staffStatusLoadedForKey = null
    if (staffStatusTimer != null) {
      window.clearInterval(staffStatusTimer)
      staffStatusTimer = null
    }
  }

  const renderStaffStatusCard = () => {
    const latest = latestStaffCall
    if (!latest || !canCallStaff()) {
      refs.staffStatusCard.remove()
      dispatchStaffActionState()
      return
    }

    const timeLabel = formatStaffCallTime(latest.createdAtEpochSeconds)
    refs.staffStatusCard.dataset.tone = staffCallStatusTone(latest.status)
    refs.staffStatusTitle.textContent = staffCallStatusTitle(latest.status, latest.statusLabel)
    refs.staffStatusReason.textContent = latest.reasonLabel || 'Вызов персонала'
    refs.staffStatusMeta.textContent = timeLabel ? `Создан в ${timeLabel}` : ''
    refs.staffStatusDetail.textContent = staffCallStatusDetail(latest.status, tableSnapshot.tableNumber)
    if (!refs.staffStatusCard.isConnected) {
      refs.staffSlot.replaceChildren(refs.staffStatusCard)
    }
    dispatchStaffActionState()
  }

  const closeStaffCompose = (clearDraft = false) => {
    staffComposeOpen = false
    refs.staffModalOverlay.hidden = true
    hideStaffError()
    setStaffMessage('', 'default')
    if (clearDraft) {
      refs.staffReason.value = 'COALS'
      refs.staffComment.value = ''
      refs.staffCounter.textContent = `0/${MAX_STAFF_COMMENT_LENGTH}`
    }
    clearStaffRouteFlag()
  }

  const openStaffCompose = () => {
    if (!canCallStaff()) {
      setMessage(resolveTableHint(tableSnapshot) ?? 'Сначала отсканируйте QR')
      return
    }
    if (isActiveStaffCallStatus(latestStaffCall?.status)) {
      staffComposeOpen = false
      refs.staffModalOverlay.hidden = true
      renderStaffStatusCard()
      refs.staffStatusCard.scrollIntoView({ block: 'start', behavior: 'smooth' })
      clearStaffRouteFlag()
      return
    }
    staffComposeOpen = true
    refs.staffModalOverlay.hidden = false
    hideStaffError()
    setStaffMessage('', 'default')
    refs.staffReason.focus()
  }

  const handlePendingStaffOpenRequest = () => {
    if (!staffOpenRequested) return
    staffOpenRequested = false
    openStaffCompose()
  }

  const loadStaffCallStatus = async (silent = true) => {
    if (disposed) return
    const params = currentStaffStatusParams()
    if (!params) {
      latestStaffCall = null
      renderStaffStatusCard()
      return
    }
    staffStatusAbort?.abort()
    const controller = new AbortController()
    staffStatusAbort = controller
    const deps = buildApiDeps(isDebug)
    const result = await guestGetStaffCallStatus(
      backendUrl,
      { tableToken: params.tableToken, tableSessionId: params.tableSessionId },
      deps,
      controller.signal
    )
    if (disposed || controller.signal.aborted || staffStatusAbort !== controller) return
    staffStatusAbort = null
    if (currentStaffStatusParams()?.key !== params.key) return
    if (!result.ok) {
      if (!silent && result.error.code !== REQUEST_ABORTED_CODE) {
        setMessage('Не удалось обновить статус вызова.')
      }
      handlePendingStaffOpenRequest()
      return
    }
    latestStaffCall = result.data.items[0] ?? null
    renderStaffStatusCard()
    handlePendingStaffOpenRequest()
  }

  const syncStaffStatusPolling = () => {
    const params = currentStaffStatusParams()
    if (!params) {
      stopStaffStatusPolling()
      latestStaffCall = null
      renderStaffStatusCard()
      return
    }
    if (staffStatusLoadedForKey !== params.key) {
      staffStatusLoadedForKey = params.key
      void loadStaffCallStatus(true)
    }
    if (staffStatusTimer == null) {
      staffStatusTimer = window.setInterval(() => void loadStaffCallStatus(true), STAFF_CALL_STATUS_POLL_MS)
    }
  }

  const updateBookingButtonVisibility = () => {
    if (readOnlyPreview) return
    const inTableContext = isTableVenueContext()
    refs.bookingButton.hidden = inTableContext || shouldShowOrderMenu() || !onBookVenue
    refs.bookingButton.disabled = !venueId || inTableContext
    updateQuestionAction()
  }

  const updateStaffState = () => {
    if (disposed || readOnlyPreview) return
    updateBookingButtonVisibility()
    const canStaff = canCallStaff()
    if (!canStaff) {
      staffComposeOpen = false
      staffOpenRequested = false
      latestStaffCall = null
      refs.staffModalOverlay.hidden = true
    }
    const staffDisabledReason = canStaff ? null : resolveTableHint(tableSnapshot) ?? 'Сначала отсканируйте QR'
    refs.staffButton.textContent = tableSnapshot.tableNumber
      ? `Вызвать персонал к столу №${tableSnapshot.tableNumber}`
      : 'Вызвать персонал'
    refs.staffDisabledReason.textContent = staffDisabledReason ?? ''
    refs.staffDisabledReason.hidden = !staffDisabledReason
    refs.staffButton.disabled = isStaffCalling || !canStaff || isActiveStaffCallStatus(latestStaffCall?.status)
    refs.staffModalOverlay.hidden = !staffComposeOpen
    renderStaffStatusCard()
    syncStaffStatusPolling()
  }

  const updateMenuOrderState = (snapshot: ReturnType<typeof getCartSnapshot> = getCartSnapshot()) => {
    const canOrder = canPlaceOrders()
    menuCart.hidden = !isTableVenueContext() || !shouldShowOrderMenu()
    menuCartCaption.textContent = snapshot.totalQty ? `Корзина (${snapshot.totalQty})` : 'Корзина'
    const estimate = formatGuestCartEstimate(snapshot.items.values())
    menuCartEstimate.textContent = snapshot.totalQty
      ? estimate ? `Предварительно ${estimate}` : 'Сумма в корзине'
      : ''
    menuCart.setAttribute('aria-label', [`Открыть корзину`, snapshot.totalQty ? `Позиций: ${snapshot.totalQty}` : '',
      menuCartEstimate.textContent].filter(Boolean).join('. '))
    itemRefs.forEach((itemRefs, itemId) => {
      const qty = Array.from(snapshot.items.values()).reduce(
        (sum, line) => (line.itemId === itemId ? sum + line.qty : sum),
        0
      )
      updateItemControls(itemRefs, qty, canOrder)
    })
  }

  const showStaffError = (error: ApiErrorInfo) => {
    const presentation = presentApiError(error, { isDebug, scope: 'table' })
    refs.staffErrorTitle.textContent = presentation.title
    refs.staffErrorMessage.textContent = presentation.message
    refs.staffError.dataset.severity = presentation.severity
    const actions = presentation.actions.map((action) => {
      if (action.label === 'Повторить') {
        return { ...action, onClick: () => void handleStaffCall() }
      }
      return action
    })
    if (!actions.length) {
      actions.push({ label: 'Повторить', onClick: () => void handleStaffCall() })
    }
    renderErrorActions(refs.staffErrorActions, actions)
    renderErrorDetails(refs.staffErrorDetails, error, {
      isDebug,
      extraNotes: presentation.debugLine ? [presentation.debugLine] : undefined
    })
    refs.staffError.hidden = false
  }

  function renderBranding(venue: VenueDto, menuOpen: boolean) {
    clearBranding()
    const branding = venue.branding
    if (!branding) {
      if (brandingActions.parentElement) {
        brandingActions.before(menuButton, refs.bookingButton)
        brandingActions.remove()
      }
      return
    }
    if (!readOnlyPreview && venueId && !brandingActions.parentElement) {
      menuButton.before(brandingActions)
      append(brandingActions, menuButton, refs.bookingButton)
    }
    setBrandingAccent(refs.header.parentElement!, branding)
    setBrandingAccent(itemDialog, branding)
    refs.venueTitle.classList.add('venue-brand-title')
    setBrandingTitle(refs.venueTitle, venue.name)
    if (menuOpen) return
    const artwork = brandingArtwork(venue.name, branding.cropX ?? 50, branding.cropY ?? 50)
    brandingSlot.hidden = false
    append(brandingSlot, artwork.cover, artwork.mark)
    const controller = new AbortController()
    brandingAbort = controller
    for (const [kind, id, element] of [
      ['cover', branding.coverId, artwork.cover], ['logo', branding.logoId, artwork.mark]
    ] as const) {
      if (!id) continue
      void loadBrandingImage(backendUrl, venue.id, readOnlyPreview ? 'preview' : 'guest',
        kind as BrandingImage, id, buildApiDeps(isDebug), controller.signal).then(result => {
        if (!result.ok || disposed || controller.signal.aborted) return
        const url = URL.createObjectURL(result.data.blob)
        brandingUrls.push(url)
        showBrandingArtwork(element, url)
      })
    }
  }

  const renderVenueInfo = (venue: VenueDto) => {
    currentIsFavorite = venue.isFavorite
    updateFavoriteButton()
    refs.header.hidden = false
    refs.venueTitle.textContent = venue.name
    const menuOpen = shouldShowOrderMenu()
    syncVisitLayout()
    renderBranding(venue, menuOpen)
    menuButton.textContent = menuOpen ? 'Карточка заведения' : 'Меню'
    menuButton.classList.toggle('button-secondary', menuOpen)
    menuButton.onclick = () => {
      const previous = window.history.state?.hookahGuestPrevious
      const previousCard = previous === `#/venue/${venueId}?browseMenu=0` ||
        ((!canPlaceOrders() || isPersonalVenueBrowse(venueId)) && previous === `#/venue/${venueId}`)
      if (menuOpen && previousCard) navigate(`#/venue/${venueId}?browseMenu=0`, { parent: previous })
      else navigate(`#/venue/${venueId}?browseMenu=${menuOpen ? '0' : '1'}`, {
        replace: menuOpen && routeParams.get('browseMenu') === '1'
      })
    }
    refs.favoriteButton.hidden = menuOpen
    const fallbackParts = [venue.city, venue.address].filter(Boolean)
    const displayAddress = venue.displayAddress?.trim() || (fallbackParts.length ? fallbackParts.join(', ') : '')
    const inTableContext = isTableVenueContext()
    refs.venueLocation.hidden = inTableContext && menuOpen && visitDetails.hidden
    refs.venueLocation.textContent = displayAddress || 'Адрес не указан'
    const scheduleText = formatVenueTodaySchedule(venue.todaySchedule)
    refs.venueSchedule.textContent = scheduleText
    refs.venueSchedule.hidden = !scheduleText
    const latitude = venue.latitude
    const longitude = venue.longitude
    const hasCoordinates = typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
      typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180
    const mapQuery = hasCoordinates ? `${latitude},${longitude}` : displayAddress
    if (refs.previewRouteLink) {
      const route = venue.routeUrl?.trim()
      refs.previewRouteLink.hidden = !route
      if (route) refs.previewRouteLink.href = route
      else refs.previewRouteLink.removeAttribute('href')
    }
    refs.maps.hidden = readOnlyPreview || inTableContext || menuOpen || !mapQuery
    refs.mapLinks.replaceChildren()
    if (!refs.maps.hidden) {
      const yandex = new URL('https://yandex.ru/maps/')
      yandex.searchParams.set('rtext', `~${mapQuery}`)
      const apple = new URL('https://maps.apple.com/')
      apple.searchParams.set('daddr', mapQuery)
      for (const [label, url] of [['Яндекс Карты', yandex], ['Apple Maps', apple]] as const) {
        const link = el('a', { text: label, className: 'button-secondary button-small' })
        link.href = url.toString()
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        refs.mapLinks.appendChild(link)
      }
    }
    refs.copyAddressButton.hidden = !displayAddress
    refs.copyAddressButton.onclick = async () => {
      try {
        await navigator.clipboard.writeText(displayAddress)
        showToast('Адрес скопирован')
      } catch {
        showToast('Не удалось скопировать адрес. Его можно выделить в карточке.')
      }
    }
    const promotions = menuOpen && visitDetails.hidden ? null : renderGuestPromotions(venue.promotions ?? [], venue.timezone)
    refs.promotionsSlot.replaceChildren()
    refs.promotionsSlot.hidden = !promotions
    if (promotions) {
      refs.promotionsSlot.appendChild(promotions)
    }
    clearStaffPhotos()
    staffPhotoAbort = new AbortController()
    const photoSignal = staffPhotoAbort.signal
    const todayStaff = renderTodayStaff(venue.todayStaff ?? [], (person, avatar) => {
      const prefix = `/api/guest/venue/${venueId}/staff/${person.id}/photos/`
      if (!person.photoUrl?.startsWith(prefix) || !/^[a-f0-9-]{36}$/.test(person.photoUrl.slice(prefix.length))) return
      void requestBinary(backendUrl, person.photoUrl, { signal: photoSignal }, buildApiDeps(isDebug)).then((result) => {
        if (!result.ok || disposed || photoSignal.aborted) return
        const url = URL.createObjectURL(result.data.blob); staffPhotoUrls.add(url)
        const image = document.createElement('img'); image.src = url; image.alt = person.displayName
        avatar.replaceChildren(image)
      })
    })
    refs.todayStaffSlot.replaceChildren()
    refs.todayStaffSlot.hidden = !todayStaff
    if (todayStaff) {
      refs.todayStaffSlot.appendChild(todayStaff)
    }
    updateQuestionAction()
    if (focusHeading) {
      refs.venueTitle.tabIndex = -1
      refs.venueTitle.focus()
      focusHeading = false
    }
  }

  const renderPreQrInfo = (
    venue: VenueDto,
    sections: VenueInfoSectionDto[],
    target: HTMLElement = refs.menuBody
  ) => {
    clearInfoMedia()
    target.replaceChildren()
    if (target === refs.menuBody) {
      itemRefs.clear()
      itemDisposables.forEach((dispose) => dispose())
      itemDisposables = []
    }

    const description = venue.cardDescription?.trim()
    const contact = venue.guestContact?.trim()
    if (description || contact) {
      const intro = el('section', { className: 'card venue-info-section' })
      if (readOnlyPreview) intro.appendChild(el('h4', { text: 'ℹ️ Информация' }))
      if (description) intro.appendChild(el('p', { text: description }))
      if (contact) intro.appendChild(el('p', { className: 'status', text: `Контакт: ${contact}` }))
      target.appendChild(intro)
    }
    const schedule = renderGuestSchedule(venue.weeklyHours ?? [], venue.dateExceptions ?? [], !readOnlyPreview)
    if (schedule) target.appendChild(schedule)
    if (readOnlyPreview && !sections.length) {
      target.appendChild(el('p', { text: 'Информация пока не заполнена.' }))
    }
    sections.forEach((section, sectionIndex) => {
      // Existing saved media links reveal their section without a separate viewer.
      target.appendChild(renderInfoSection(section, loadInfoMedia, infoMediaDisposables,
        mediaKey?.split('.')[0] === String(sectionIndex)))
    })
  }

  const availableFavoriteItems = () => latestCategories.flatMap(category =>
    category.items.filter(item => item.isAvailable && itemFavorites?.has(item.id)))

  const favoriteSectionButton = el('button', { className: 'menu-category-button' })
  favoriteSectionButton.type = 'button'
  favoriteSectionButton.onclick = () => {
    selectedCategoryId = 'favorites'
    renderMenu(latestCategories)
    refs.menuBody.querySelector<HTMLButtonElement>('.menu-category-back')?.focus()
  }

  function syncMenuFavorites() {
    syncFavoriteItemControls()
    if (renderedOrderMenuMode !== true) return
    const items = availableFavoriteItems()
    favoriteSectionButton.hidden = !items.length
    favoriteSectionButton.textContent = `Избранное · ${items.length}`
    if (selectedCategoryId !== 'favorites' || renderedFavoriteItems === items.map(item => item.id).join(',') ||
      !refs.menuBody.querySelector('.menu-category-back')) return
    const restoreFocus = !itemDialog.open &&
      (document.activeElement === document.body || refs.menuBody.contains(document.activeElement))
    renderMenu(latestCategories)
    if (restoreFocus) {
      const target = refs.menuBody.querySelector<HTMLElement>(items.length
        ? '.menu-category-back' : '.menu-category-list h4')
      if (target instanceof HTMLHeadingElement) target.tabIndex = -1
      target?.focus()
    }
  }

  const renderMenuCategoryList = (categories: MenuCategoryDto[]) => {
    const list = el('section', { className: 'card menu-category-list' })
    list.appendChild(el('h4', { text: 'Выберите раздел меню' }))
    if (itemFavorites) {
      const count = availableFavoriteItems().length
      favoriteSectionButton.hidden = !count
      favoriteSectionButton.textContent = `Избранное · ${count}`
      list.appendChild(favoriteSectionButton)
    }
    categories.forEach((category) => {
      const availableCount = category.items.filter((item) => item.isAvailable).length
      const button = el('button', {
        className: 'menu-category-button',
        text: `${category.name} · ${category.items.length} позиций`
      }) as HTMLButtonElement
      if (availableCount === 0) {
        button.appendChild(el('span', { className: 'menu-category-note', text: 'Нет доступных позиций' }))
      }
      const handler = () => {
        selectedCategoryId = category.id
        selectedService = null
        selectedOptionItemId = null
        selectedOptionChoice = null
        renderMenu(categories)
      }
      button.addEventListener('click', handler)
      itemDisposables.push(() => button.removeEventListener('click', handler))
      list.appendChild(button)
    })
    if (shiftExtensionAvailability.visible) {
      const button = el('button', {
        className: 'menu-category-button',
        text: 'Продление работы заведения'
      }) as HTMLButtonElement
      const noteText = shiftExtensionAvailability.pending
        ? 'Ожидает подтверждения'
        : shiftExtensionAvailability.copy ?? shiftExtensionAvailability.unavailableText ?? ''
      if (noteText) {
        button.appendChild(el('span', { className: 'menu-category-note', text: noteText }))
      }
      const canOpenExtension = shiftExtensionAvailability.enabled || shiftExtensionAvailability.pending
      button.disabled = !canOpenExtension
      if (canOpenExtension) {
        const handler = () => {
          selectedCategoryId = null
          selectedService = 'shift-extension'
          selectedOptionItemId = null
          selectedOptionChoice = null
          renderMenu(categories)
          refs.extensionSlot.dispatchEvent(new Event('hookah:guest-venue-refresh'))
        }
        button.addEventListener('click', handler)
        itemDisposables.push(() => button.removeEventListener('click', handler))
      }
      list.appendChild(button)
    }
    return list
  }

  const findMenuItem = (itemId: number) =>
    latestCategories.flatMap((category) => category.items).find((item) => item.id === itemId) ?? null

  const photos = guestMenuPhotos(backendUrl, isDebug, options.photoMemory)
  const createItemPhoto = (item: MenuItemDto, size: 'thumbnail' | 'full') => {
    const photoId = menuPhotoId(item.photoId)
    if (!photoId || !venueId || !item.isAvailable) return null
    const frame = el(size === 'thumbnail' ? 'span' : 'div', { className: `menu-item-photo-frame menu-item-photo-${size}` })
    const image = menuPhotoImage(item.name, size)
    frame.appendChild(image)
    const dispose = photos.bind(frame, image, venueId, item.id, photoId, size, () => {
      frame.dataset.unavailable = 'true'
      if (size === 'full' && !frame.querySelector('p')) {
        frame.appendChild(el('p', { className: 'status', text: 'Фото недоступно.' }))
      }
    })
    return { frame, dispose, photoId }
  }

  // Retain the actual image node across a synchronous rebuild of the same rows.
  const thumbnails = new Map<number, NonNullable<ReturnType<typeof createItemPhoto>>>()
  const renderThumbnail = (item: MenuItemDto) => {
    const existing = thumbnails.get(item.id)
    if (existing && item.isAvailable && existing.photoId === item.photoId) return existing.frame
    existing?.dispose()
    thumbnails.delete(item.id)
    const photo = createItemPhoto(item, 'thumbnail')
    if (photo) thumbnails.set(item.id, photo)
    return photo?.frame ?? null
  }
  const releaseRemovedPhotos = () => {
    for (const [id, photo] of thumbnails) {
      if (!refs.menuBody.contains(photo.frame)) {
        photo.dispose()
        thumbnails.delete(id)
      }
    }
  }

  const renderOptionPicker = (item: MenuItemDto, categories: MenuCategoryDto[]) => {
    const section = el('section', { className: 'menu-option-picker' })
    const options = getAvailableItemOptions(item)
    const optionCopy = getOptionCopy(item, findMenuItemCategory(item, categories))
    const selectedOption = options.find((option) => option.id === selectedOptionChoice?.id) ?? null
    if (selectedOptionChoice && !selectedOption) {
      selectedOptionChoice = null
    }
    const canOrder = canPlaceOrders() && item.isAvailable
    if (!item.isAvailable) {
      section.appendChild(el('p', { className: 'menu-item-badge', text: 'Нет в наличии' }))
    } else if (!canOrder) {
      section.appendChild(el('p', { className: 'status guest-menu-hint', text: 'Для заказа отсканируйте QR на столе.' }))
    }
    itemPrice.textContent = formatPrice(item.priceMinor + (selectedOption?.priceDeltaMinor ?? 0), item.currency)
    if (!options.length && !replaceCartLineRef) {
      if (canOrder) {
        const add = el('button', { className: 'button-small', text: 'Добавить в корзину' })
        add.onclick = () => {
          if (!canPlaceOrders() || !findMenuItem(item.id)?.isAvailable) return
          const result = addToCart(item.id, { draftLabel: item.name })
          if (!result.ok) { itemFeedback.textContent = 'Не удалось добавить позицию. Проверьте корзину.'; return }
          closeItemRoute()
        }
        section.appendChild(add)
      }
      return section
    }
    if (selectedOption) {
      section.appendChild(el('p', { className: 'menu-option-selected', text: `${optionCopy.selectedLabel}: ${selectedOption.name}` }))
      const noteField = el('div', { className: 'menu-option-note-field' })
      const noteTitle = el('h3', { id: 'guest-menu-item-note-title', text: 'Пожелания к приготовлению' })
      const noteInput = document.createElement('input')
      noteInput.className = 'menu-option-note-input'
      noteInput.type = 'text'
      noteInput.setAttribute('aria-labelledby', noteTitle.id)
      noteInput.maxLength = MAX_ITEM_PREFERENCE_NOTE_LENGTH
      noteInput.placeholder = optionCopy.notePlaceholder
      if (replaceCartLineRef) {
        noteInput.value = getCartSnapshot().items.get(replaceCartLineRef)?.preferenceNote ?? ''
      }
      append(noteField, noteTitle, noteInput)
      const helper = el('p', {
        className: 'menu-option-note-helper',
        text: 'Если пожеланий нет, просто добавьте в корзину.'
      })
      const actions = el('div', { className: 'menu-option-actions' })
      const backButton = el('button', {
        className: 'button-small button-secondary',
        text: optionCopy.backToChoice
      }) as HTMLButtonElement
      const addButton = el('button', {
        className: 'button-small',
        text: replaceCartLineRef ? 'Сохранить новый вариант' : 'Добавить в корзину'
      }) as HTMLButtonElement
      const backHandler = () => {
        selectedOptionChoice = null
        renderItemOptions(item, true)
      }
      const addHandler = () => {
        if (!canPlaceOrders() || !findMenuItem(item.id)?.isAvailable) {
          itemFeedback.textContent = resolveTableHint(tableSnapshot) ?? 'Позиция недоступна для заказа.'
          return
        }
        const result = replaceCartLineRef
          ? replaceCartLineOption(replaceCartLineRef, selectedOption, noteInput.value)
          : addToCart(item.id, {
              draftLabel: item.name,
              selectedOptionId: selectedOption.id,
              selectedOptionName: selectedOption.name,
              priceDeltaMinor: selectedOption.priceDeltaMinor,
              preferenceNote: noteInput.value
            })
        if (!result.ok) {
          itemFeedback.textContent =
            result.reason === 'limit'
              ? 'Лимит: не более 50 позиций в корзине.'
              : result.reason === 'conflict'
                ? 'Такой вариант уже есть в корзине. Выберите другой вариант или удалите проблемную позицию.'
                : 'Не удалось обновить позицию. Вернитесь в корзину и повторите.'
          return
        }
        if (replaceCartLineRef && 'lineKey' in result) {
          navigate(`#/cart?focusLineRef=${encodeURIComponent(result.lineKey)}`)
          return
        }
        closeItemRoute()
      }
      backButton.onclick = backHandler
      addButton.onclick = addHandler
      actions.appendChild(backButton)
      if (canOrder) {
        actions.appendChild(addButton)
        append(section, noteField, helper)
      }
      section.appendChild(actions)
      return section
    }

    section.appendChild(el('h4', { text: optionCopy.chooseTitle }))
    const optionList = el('div', { className: 'menu-option-list' })
    options.forEach((option) => {
      const button = el('button', {
        className: 'menu-option-button',
        text: formatOptionButtonText(option, item.currency)
      }) as HTMLButtonElement
      button.disabled = !item.isAvailable
      button.onclick = () => {
        if (!findMenuItem(item.id)?.isAvailable) return
        selectedOptionChoice = option
        itemFeedback.textContent = ''
        renderItemOptions(item, true)
      }
      optionList.appendChild(button)
    })
    if (!options.length) {
      section.appendChild(el('p', { className: 'status', text: 'Для этой позиции сейчас нет доступных вариантов.' }))
    } else {
      section.appendChild(optionList)
    }
    return section
  }

  const renderItemOptions = (item: MenuItemDto, focus = false) => {
    itemOrderAllowed = canPlaceOrders()
    itemControls.replaceChildren(renderOptionPicker(item, latestCategories))
    if (focus) itemControls.querySelector<HTMLElement>('input, button:not(:disabled)')?.focus()
  }

  const closeItemDialog = () => {
    if (itemDialog.open) itemDialog.close()
    itemPhotoDispose?.()
    itemPhotoDispose = null
    itemHero.replaceChildren()
    itemControls.replaceChildren()
    if (!disposed && itemOpener) {
      const target = itemOpener.isConnected ? itemOpener :
        (selectedOptionItemId === null ? null : itemRefs.get(selectedOptionItemId)?.openButton) ??
        refs.menuBody.querySelector<HTMLElement>('.menu-category-back, .menu-category-list h4')
      if (target instanceof HTMLHeadingElement) target.tabIndex = -1
      target?.focus({ preventScroll: true })
    }
    selectedOptionItemId = null
    selectedOptionChoice = null
    itemOpener = null
  }

  const closeItemRoute = () => options.onBack?.()

  const openItemRoute = (itemId: number, opener: HTMLElement) => {
    itemOpener = opener
    const hash = guestRouteHash()
    navigate(`${hash}${hash.includes('?') ? '&' : '?'}menuItemId=${itemId}`)
  }

  const syncItemRoute = () => {
    const params = new URLSearchParams(guestRouteHash().split('?')[1])
    const favoriteId = parsePositiveInt(params.get('favoriteItemId'))
    const itemId = parsePositiveInt(params.get('menuItemId')) ??
      (replaceCartLineRef ? selectedOptionItemId : favoriteId)
    const item = itemId === null ? null : findMenuItem(itemId)
    if (!item || (favoriteId === itemId && !item.isAvailable)) {
      if (itemDialog.open) closeItemDialog()
      return
    }
    if (selectedOptionItemId !== item.id || !itemDialog.open) {
      selectedOptionChoice = null
      itemFeedback.textContent = ''
    }
    selectedOptionItemId = item.id
    itemTitle.textContent = item.name
    const existingPhoto = itemHero.querySelector<HTMLElement>('.menu-item-photo-full')
    const retained = item.isAvailable && existingPhoto?.dataset.photoKey === item.id + '/' + item.photoId
    if (retained && existingPhoto) itemHero.replaceChildren(existingPhoto)
    else {
      itemPhotoDispose?.()
      itemHero.replaceChildren()
      const photo = createItemPhoto(item, 'full')
      itemPhotoDispose = photo?.dispose ?? null
      if (photo) {
        photo.frame.dataset.photoKey = item.id + '/' + photo.photoId
        itemHero.appendChild(photo.frame)
      }
    }
    if (item.description) itemHero.appendChild(el('p', { className: 'menu-item-description-full', text: item.description }))
    renderItemOptions(item)
    if (!itemDialog.open) {
      itemDialog.showModal()
      itemDialog.scrollTop = 0
      if (replaceCartLineRef) itemControls.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    }
  }

  itemClose.onclick = closeItemRoute
  itemDialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    closeItemRoute()
  })
  options.bindMenuItemRoute?.(syncItemRoute)

  const renderMenu = (categories: MenuCategoryDto[]) => {
    try { renderMenuBody(categories) } finally { releaseRemovedPhotos() }
  }
  const renderMenuBody = (categories: MenuCategoryDto[]) => {
    if (!visitInfo.isConnected) clearInfoMedia()
    refs.menuBody.replaceChildren()
    itemRefs.clear()
    itemDisposables.forEach((dispose) => dispose())
    itemDisposables = []
    if (!canPlaceOrders()) {
      refs.menuBody.appendChild(el('p', {
        className: 'status guest-menu-hint',
        text: 'Для заказа отсканируйте QR на столе.'
      }))
    }
    if (!categories.length && !shiftExtensionAvailability.visible) {
      refs.menuBody.appendChild(el('p', { text: 'Меню заведения пока не загружено.' }))
      return
    }
    if (selectedService === 'shift-extension') {
      if (!shiftExtensionAvailability.visible) {
        selectedService = null
        selectedOptionChoice = null
        renderMenu(categories)
        return
      }
      const backButton = el('button', { className: 'button-small button-secondary', text: '← К разделам меню' }) as HTMLButtonElement
      const backHandler = () => {
        selectedService = null
        selectedOptionItemId = null
        selectedOptionChoice = null
        renderMenu(categories)
      }
      backButton.addEventListener('click', backHandler)
      itemDisposables.push(() => backButton.removeEventListener('click', backHandler))
      refs.menuBody.appendChild(backButton)
      refs.menuBody.appendChild(refs.extensionSlot)
      return
    }
    const favoriteItems = selectedCategoryId === 'favorites' ? availableFavoriteItems() : []
    renderedFavoriteItems = favoriteItems.map(item => item.id).join(',')
    const selectedCategory = selectedCategoryId === 'favorites'
      ? (favoriteItems.length ? { name: 'Избранное', items: favoriteItems } : null)
      : categories.find(category => category.id === selectedCategoryId)
    if (!selectedCategory) {
      selectedCategoryId = null
      const featured = categories.flatMap(c => c.items).filter(i => i.isAvailable && i.featuredOrder != null)
        .sort((a, b) => a.featuredOrder! - b.featuredOrder! || a.id - b.id).slice(0, 6)
      if (featured.length) {
        const section = renderMenuCategory({ name: 'Рекомендуем', items: featured }, itemRefs, renderThumbnail, Boolean(itemFavorites))
        section.classList.add('menu-featured')
        refs.menuBody.appendChild(section)
        updateMenuOrderState(getCartSnapshot())
      }
      refs.menuBody.appendChild(renderMenuCategoryList(categories))
      bindItemActions()
      return
    }

    const backButton = el('button', { className: 'button-small button-secondary menu-category-back', text: '← К разделам меню' })
    const backHandler = () => {
      const fromFavorites = selectedCategoryId === 'favorites'
      selectedCategoryId = null
      selectedService = null
      selectedOptionItemId = null
      selectedOptionChoice = null
      renderMenu(categories)
      if (fromFavorites) favoriteSectionButton.focus()
    }
    backButton.addEventListener('click', backHandler)
    itemDisposables.push(() => backButton.removeEventListener('click', backHandler))
    refs.menuBody.appendChild(backButton)
    refs.menuBody.appendChild(renderMenuCategory(selectedCategory, itemRefs, renderThumbnail, Boolean(itemFavorites)))
    const target = favoriteTargetId == null ? null : itemRefs.get(favoriteTargetId)
    if (target?.isAvailable) target.row.dataset.favoriteTarget = 'true'

    updateMenuOrderState(getCartSnapshot())
    bindItemActions()
  }

  menuRendererReady = true

  const bindItemActions = () => {
    syncFavoriteItemControls()
    itemRefs.forEach((refs, itemId) => {
      refs.openButton.onclick = () => openItemRoute(itemId, refs.openButton)
      if (refs.favoriteButton && itemFavorites) refs.favoriteButton.onclick = () => void itemFavorites.toggle(itemId)
      const addHandler = () => {
        if (!canPlaceOrders()) {
          setMessage(resolveTableHint(tableSnapshot) ?? 'Сначала отсканируйте QR')
          return
        }
        if (refs.hasOptions) {
          openItemRoute(itemId, refs.addButton.hidden ? refs.plusButton : refs.addButton)
          return
        }
        const result = addToCart(itemId, { draftLabel: findMenuItem(itemId)?.name })
        if (!result.ok) {
          if (result.reason === 'limit') {
            setMessage('Лимит: не более 50 позиций в корзине.')
          } else {
            setMessage('Не удалось добавить позицию.')
          }
          return
        }
        setMessage('')
      }
      const removeHandler = () => {
        if (!canPlaceOrders()) {
          setMessage(resolveTableHint(tableSnapshot) ?? 'Сначала отсканируйте QR')
          return
        }
        removeFromCart(itemId)
        setMessage('')
      }
      refs.addButton.addEventListener('click', addHandler)
      refs.plusButton.addEventListener('click', addHandler)
      refs.minusButton.addEventListener('click', removeHandler)
      itemDisposables.push(() => {
        refs.addButton.removeEventListener('click', addHandler)
        refs.plusButton.removeEventListener('click', addHandler)
        refs.minusButton.removeEventListener('click', removeHandler)
      })
    })
  }

  const handleStaffCall = async () => {
    if (isStaffCalling) return
    setStaffMessage('', 'default')
    hideStaffError()
    if (isActiveStaffCallStatus(latestStaffCall?.status)) {
      closeStaffCompose(false)
      renderStaffStatusCard()
      return
    }
    if (!canCallStaff()) {
      setStaffMessage(resolveTableHint(tableSnapshot) ?? 'Сначала отсканируйте QR')
      return
    }
    const tableToken = tableSnapshot.tableToken
    if (!tableToken) {
      setStaffMessage(resolveTableHint(tableSnapshot) ?? 'Сначала отсканируйте QR')
      return
    }
    const tableSessionId = tableSnapshot.tableSessionId
    if (typeof tableSessionId !== 'number' || !Number.isFinite(tableSessionId)) {
      setStaffMessage('Не удалось определить сессию стола. Обновите QR и попробуйте снова.')
      return
    }
    const commentValue = refs.staffComment.value.trim()
    if (commentValue.length > MAX_STAFF_COMMENT_LENGTH) {
      setStaffMessage('Комментарий должен быть не длиннее 500 символов.')
      return
    }
    const payload = {
      tableToken,
      tableSessionId,
      expectedVisitGeneration: tableSnapshot.visitGeneration!,
      reason: refs.staffReason.value,
      comment: commentValue ? commentValue : null
    }
    const reasonLabel = refs.staffReason.selectedOptions[0]?.textContent?.trim() || 'Вызов персонала'
    isStaffCalling = true
    updateStaffState()
    if (staffAbort) {
      staffAbort.abort()
    }
    const controller = new AbortController()
    staffAbort = controller
    const deps = buildApiDeps(isDebug)
    const result = await guestStaffCall(backendUrl, payload, deps, controller.signal)
    if (disposed) {
      return
    }
    if (controller.signal.aborted || staffAbort !== controller) {
      if (staffAbort === controller) {
        staffAbort = null
        isStaffCalling = false
        updateStaffState()
      }
      return
    }
    isStaffCalling = false
    staffAbort = null
    if (!result.ok) {
      const code = normalizeErrorCode(result.error)
      if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
        clearSession()
      }
      if (code === ApiErrorCodes.REQUEST_ABORTED) {
        updateStaffState()
        return
      }
      showStaffError(result.error)
      updateStaffState()
      return
    }
    latestStaffCall = {
      staffCallId: result.data.staffCallId,
      status: result.data.status,
      statusLabel: result.data.statusLabel,
      createdAtEpochSeconds: result.data.createdAtEpochSeconds,
      reason: payload.reason,
      reasonLabel,
      comment: payload.comment
    }
    closeStaffCompose(true)
    staffStatusLoadedForKey = null
    updateStaffState()
    showToast('Вызов отправлен')
  }

  function clearMenuRows() {
    latestCategories = []
    itemDisposables.forEach(dispose => dispose())
    itemDisposables = []
    itemRefs.clear()
    refs.menuBody.replaceChildren()
    releaseRemovedPhotos()
    if (itemDialog.open) closeItemDialog()
  }

  async function loadVenue() {
    if (disposed) return
    clearInfoMedia()
    const keepMenu = renderedOrderMenuMode === true && shouldShowOrderMenu() &&
      (thumbnails.size > 0 || itemPhotoDispose !== null)
    refs.menuBody.inert = keepMenu
    itemControls.inert = keepMenu
    if (!keepMenu) clearMenuRows()
    refs.venueTitle.textContent = ''
    refs.venueLocation.textContent = ''
    refs.venueSchedule.textContent = ''
    refs.header.hidden = true
    refs.maps.hidden = true
    refs.maps.open = false
    refs.retryButton.hidden = false
    refs.promotionsSlot.replaceChildren()
    refs.promotionsSlot.hidden = true
    refs.todayStaffSlot.replaceChildren()
    refs.todayStaffSlot.hidden = true
    favoriteItemStatus.hidden = true
    favoriteTargetNotice.hidden = true
    if (readOnlyPreview) {
      refs.retryButton.hidden = true
    }
    if (!venueId) {
      setStatus('')
      showError({ status: 404, code: ApiErrorCodes.NOT_FOUND, message: 'Venue not found' })
      return
    }

    const orderMenuMode = shouldShowOrderMenu()
    catalogButton.hidden = !options.onOpenCatalog || orderMenuMode
    updateBookingButtonVisibility()
    setStatus(
      readOnlyPreview
        ? 'Загрузка предпросмотра...'
        : orderMenuMode
          ? 'Загрузка меню...'
          : 'Загрузка информации...'
    )
    hideError()
    setMessage('')

    if (menuAbort) {
      menuAbort.abort()
    }
    const controller = new AbortController()
    menuAbort = controller

    const deps = buildApiDeps(isDebug)
    let didTimeout = false
    const timeoutId = window.setTimeout(() => {
      didTimeout = true
      controller.abort()
    }, 15000)
    if (readOnlyPreview) {
      const previewResult = await venueGetGuestPreview(
        backendUrl,
        venueId,
        deps,
        controller.signal
      )
      window.clearTimeout(timeoutId)
      if (disposed || menuAbort !== controller) return
      if (!previewResult.ok && previewResult.error.code === REQUEST_ABORTED_CODE) {
        if (didTimeout && menuAbort === controller) {
          setStatus('')
          refs.retryButton.hidden = false
          refs.menuBody.replaceChildren(
            el('p', {
              className: 'status',
              text: 'Не удалось загрузить предпросмотр. Нажмите «Повторить».'
            })
          )
        }
        return
      }
      if (!previewResult.ok) {
        setStatus('')
        showError(previewResult.error)
        return
      }
      if (!isValidVenueGuestPreviewEnvelope(previewResult.data, venueId)) {
        setStatus('')
        showError({
          status: 404,
          code: ApiErrorCodes.NOT_FOUND,
          message: 'Предпросмотр недоступен.'
        })
        return
      }
      setStatus('')
      try {
        const venue = previewResult.data.venue
        privateMedia = previewResult.data.mode === 'PRIVATE_DRAFT'
        renderVenueInfo(venue)
        updateBookingButtonVisibility()
        renderedOrderMenuMode = false
        renderPreQrInfo(
          venue,
          previewResult.data.infoSections
        )
        options.onPreviewLoaded?.({
          mode: previewResult.data.mode,
          venueAvailabilityLabel: previewResult.data.venueAvailabilityLabel
        })
      } catch {
        refs.menuBody.appendChild(
          el('p', {
            className: 'status',
            text: 'Не удалось показать часть информации. Нажмите «Повторить».'
          })
        )
      }
      return
    }
    const inVisitMenu = orderMenuMode && isTableVenueContext() && canPlaceOrders()
    const infoForVisit = inVisitMenu
      ? guestGetVenueInfoSections(backendUrl, venueId, deps, controller.signal)
      : null
    // An access denial or a changed photo is authoritative even while the sibling request is pending.
    const checkAccess = <T extends { ok: true } | { ok: false; error: ApiErrorInfo }>(result: T) => {
      if (!disposed && menuAbort === controller && !result.ok &&
        result.error.status !== 0 && result.error.status < 500) {
        clearMenuRows()
        options.photoMemory?.clear()
      }
      return result
    }
    const [venueResult, detailsResult] = await Promise.all([
      guestGetVenue(backendUrl, venueId, deps, controller.signal).then(checkAccess),
      orderMenuMode
        ? guestGetVenueMenu(backendUrl, venueId, deps, controller.signal).then(checkAccess).then(result => {
            if (keepMenu && !disposed && menuAbort === controller && result.ok) {
              const current = new Map((result.data.categories ?? []).flatMap(category =>
                category.items.map(item => [item.id, item.isAvailable ? item.photoId : null] as const)))
              for (const [id, photo] of thumbnails) {
                if (current.get(id) !== photo.photoId) {
                  photo.dispose()
                  thumbnails.delete(id)
                }
              }
              const hero = itemHero.querySelector<HTMLElement>('.menu-item-photo-full')
              if (hero && selectedOptionItemId !== null &&
                hero.dataset.photoKey !== selectedOptionItemId + '/' + current.get(selectedOptionItemId)) {
                itemPhotoDispose?.()
                itemPhotoDispose = null
                hero.remove()
              }
            }
            return result
          })
        : guestGetVenueInfoSections(backendUrl, venueId, deps, controller.signal).then(checkAccess)
    ])
    window.clearTimeout(timeoutId)

    if (disposed || menuAbort !== controller) {
      return
    }
    const stale = keepMenu && latestCategories.length > 0 && (!venueResult.ok || !detailsResult.ok)
    refs.menuBody.inert = stale
    itemControls.inert = stale
    const staleMessage = stale ? 'Меню не обновилось. Нажмите «Обновить», чтобы выбрать позиции.' : ''
    if (!venueResult.ok || !detailsResult.ok) {
      // Superseded and disposed requests already returned above. A transport abort
      // of this screen's own read must not leave it loading forever or mask a denial.
      const failures = [venueResult, detailsResult].flatMap(result => result.ok ? [] : [result.error])
      const failure = failures.find(error => [401, 403, 404].includes(error.status)) ??
        failures.find(error => error.code !== REQUEST_ABORTED_CODE)
      if (!failure) {
        setStatus(staleMessage || (orderMenuMode
          ? 'Не удалось загрузить меню. Нажмите «Обновить».'
          : 'Не удалось загрузить информацию. Нажмите «Обновить».'))
        return
      }
      setStatus(staleMessage)
      if (venueResult.ok) {
        renderVenueInfo(venueResult.data.venue)
        updateBookingButtonVisibility()
        if (!orderMenuMode) renderPreQrInfo(venueResult.data.venue, [])
      }
      showError(failure)
      if (!venueResult.ok && venueResult.error.status === 404 && failure === venueResult.error) {
        refs.errorTitle.textContent = 'Заведение недоступно'
        refs.errorMessage.textContent = 'Вернитесь в каталог, чтобы выбрать другое заведение.'
      }
      return
    }

    setStatus('')
    try {
      renderVenueInfo(venueResult.data.venue)
      updateBookingButtonVisibility()
      renderedOrderMenuMode = orderMenuMode
      if (orderMenuMode) {
        const menuData = detailsResult.data as MenuResponse
        const categories = menuData.categories ?? []
        latestCategories = categories
        const targetCategory = favoriteTargetId == null ? null : categories.find(category =>
          category.items.some(item => item.id === favoriteTargetId && item.isAvailable))
        favoriteTargetNotice.hidden = favoriteTargetId == null || Boolean(targetCategory)
        const openFavorite = targetCategory && !favoriteTargetInitialized
        if (openFavorite) {
          favoriteTargetInitialized = true
          selectedCategoryId = targetCategory.id
        }
        if (replaceCartLineRef && !replacementInitialized) {
          replacementInitialized = true
          const replacementLine = getCartSnapshot().items.get(replaceCartLineRef)
          const replacementCategory = replacementLine
            ? categories.find((category) => category.items.some((item) => item.id === replacementLine.itemId)) ?? null
            : null
          const replacementItem = replacementCategory?.items.find((item) => item.id === replacementLine?.itemId) ?? null
          if (replacementLine && replacementCategory && replacementItem?.isAvailable) {
            selectedCategoryId = replacementCategory.id
            selectedOptionItemId = replacementItem.id
            selectedOptionChoice = null
          } else {
            replaceCartLineRef = null
            setMessage('Позиция больше недоступна для выбора варианта. Вернитесь в корзину и удалите её или выберите другую позицию.')
          }
        }
        if (selectedCategoryId !== 'favorites' && !categories.some((category) => category.id === selectedCategoryId)) {
          selectedCategoryId = null
          selectedOptionItemId = null
          selectedOptionChoice = null
        }
        const selectedOptionItemExists =
          selectedOptionItemId == null ||
          categories.some((category) => category.items.some((item) => item.id === selectedOptionItemId))
        if (!selectedOptionItemExists) {
          selectedOptionItemId = null
          selectedOptionChoice = null
        }
        renderMenu(categories)
        if (infoForVisit) {
          renderPreQrInfo(venueResult.data.venue, [], visitInfo)
          void infoForVisit.then(result => {
            if (disposed || menuAbort !== controller || controller.signal.aborted || !visitInfo.isConnected) return
            if (result.ok) renderPreQrInfo(venueResult.data.venue, result.data.sections ?? [], visitInfo)
            else visitInfo.append(el('p', { className: 'status', text: 'Не удалось загрузить разделы заведения. Нажмите «Обновить».' }))
          })
        }
        syncItemRoute()
        if (keepMenu) photos.refresh()
        void itemFavorites?.load()

        const itemsToCache: MenuItemDto[] = categories.flatMap((category) => category.items)
        if (canPlaceOrders()) updateItemCache(
          itemsToCache.map((item) => ({
            itemId: item.id,
            name: item.name,
            priceMinor: item.priceMinor,
            currency: item.currency,
            options: getAvailableItemOptions(item).map((option) => ({
              id: option.id,
              name: option.name,
              priceDeltaMinor: option.priceDeltaMinor
            }))
          }))
        )
        updateMenuOrderState()
      } else {
        const infoData = detailsResult.data as VenueInfoSectionsResponse
        renderPreQrInfo(venueResult.data.venue, Array.isArray(infoData.sections) ? infoData.sections : [])
      }
    } catch {
      refs.menuBody.appendChild(
        el('p', {
          className: 'status',
          text: orderMenuMode
            ? 'Не удалось показать меню. Нажмите «Обновить».'
            : 'Не удалось показать часть информации. Нажмите «Обновить».'
        })
      )
    }
  }

  const cartSubscription = readOnlyPreview
    ? () => undefined
    : subscribeCart((snapshot) => {
        updateMenuOrderState(snapshot)
      })

  const tableSubscription = readOnlyPreview
    ? () => undefined
    : subscribeTable((snapshot) => {
        if (snapshot.tableToken !== tableSnapshot.tableToken || snapshot.tableSessionId !== tableSnapshot.tableSessionId) {
          stopStaffStatusPolling()
          latestStaffCall = null
          staffAbort?.abort()
        }
        tableSnapshot = snapshot
        updateStaffState()
        updateMenuOrderState()
        const openItem = selectedOptionItemId == null ? null : findMenuItem(selectedOptionItemId)
        if (itemDialog.open && openItem && itemOrderAllowed !== canPlaceOrders()) renderItemOptions(openItem)
        const nextOrderMenuMode = shouldShowOrderMenu()
        if (renderedOrderMenuMode !== null && nextOrderMenuMode !== renderedOrderMenuMode) {
          void loadVenue()
        }
      })

  disposables.push(
    on(refs.retryButton, 'click', () => {
      refs.extensionSlot.dispatchEvent(new Event('hookah:guest-venue-refresh'))
      void loadVenue()
    })
  )
  if (!readOnlyPreview) {
    disposables.push(
      on(refs.favoriteButton, 'click', () => void handleFavoriteToggle()),
      on(refs.bookingButton, 'click', () => {
        if (venueId) {
          onBookVenue?.(venueId)
        }
      }),
      on(refs.questionButton, 'click', () => {
        if (venueId) {
          onAskVenue?.(venueId)
        }
      }),
      on(refs.staffButton, 'click', () => void handleStaffCall()),
      on(refs.staffCloseButton, 'click', () => {
        closeStaffCompose(false)
        updateStaffState()
      }),
      on(refs.staffModalOverlay, 'click', (event) => {
        if (event.target === refs.staffModalOverlay) {
          closeStaffCompose(false)
          updateStaffState()
        }
      }),
      on(refs.staffComment, 'input', () => {
        if (refs.staffComment.value.length > MAX_STAFF_COMMENT_LENGTH) {
          refs.staffComment.value = refs.staffComment.value.slice(0, MAX_STAFF_COMMENT_LENGTH)
        }
        refs.staffCounter.textContent = `${refs.staffComment.value.length}/${MAX_STAFF_COMMENT_LENGTH}`
      })
    )
  }

  updateStaffState()
  void getAccessToken()
  void loadVenue()

  return () => {
    disposed = true
    clearBranding()
    closeItemDialog()
    thumbnails.forEach(photo => photo.dispose())
    photos.dispose()
    clearStaffPhotos()
    clearInfoMedia()
    latestStaffCall = null
    dispatchStaffActionState()
    menuAbort?.abort()
    favoriteAbort?.abort()
    itemFavorites?.dispose()
    staffAbort?.abort()
    stopStaffStatusPolling()
    extensionDispose()
    if (messageTimer) {
      window.clearTimeout(messageTimer)
    }
    itemDisposables.forEach((dispose) => dispose())
    cartSubscription()
    tableSubscription()
    disposables.forEach((dispose) => dispose())
  }
}
