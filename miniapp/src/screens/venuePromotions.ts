import { mountPromotionCompatibility } from './venuePromotionCompatibility'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  venueArchivePromotion,
  venueCreatePromotion,
  venueGetPromotions,
  venueSetPromotionStatus,
  venueUpdatePromotion
} from '../shared/api/venueApi'
import type {
  VenueAccessDto,
  VenuePromotionDto,
  VenuePromotionMenuCategoryDto,
  VenuePromotionMenuItemDto,
  VenuePromotionMutationRequest,
  VenuePromotionTemplateType,
  VenuePromotionTargetDto,
  VenuePromotionWeekdayWindowDto
} from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'

const TITLE_MAX_LENGTH = 80
const DESCRIPTION_MAX_LENGTH = 1000
const TERMS_MAX_LENGTH = 1000
const DEFAULT_WEEKDAY_WINDOW: VenuePromotionWeekdayWindowDto = {
  weekday: 1,
  startLocal: '12:00',
  endLocal: '18:00'
}
const WEEKDAYS = [
  { value: 1, title: 'Понедельник', rangeTitle: 'понедельник' },
  { value: 2, title: 'Вторник', rangeTitle: 'вторник' },
  { value: 3, title: 'Среда', rangeTitle: 'среда' },
  { value: 4, title: 'Четверг', rangeTitle: 'четверг' },
  { value: 5, title: 'Пятница', rangeTitle: 'пятница' },
  { value: 6, title: 'Суббота', rangeTitle: 'суббота' },
  { value: 7, title: 'Воскресенье', rangeTitle: 'воскресенье' }
] as const

type VenuePromotionsOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
}

type PromotionRefs = {
  status: HTMLParagraphElement
  createButton: HTMLButtonElement
  formCard: HTMLElement
  formTitle: HTMLHeadingElement
  titleInput: HTMLInputElement
  descriptionInput: HTMLTextAreaElement
  termsInput: HTMLTextAreaElement
  startsAtInput: HTMLInputElement
  endModeSelect: HTMLSelectElement
  endModeField: HTMLElement
  endsAtField: HTMLElement
  endsAtInput: HTMLInputElement
  templateTypeSelect: HTMLSelectElement
  ruleFields: HTMLElement
  timezoneHint: HTMLParagraphElement
  windowsList: HTMLDivElement
  addWindowButton: HTMLButtonElement
  targetTypeSelect: HTMLSelectElement
  targetValueSelect: HTMLSelectElement
  discountField: HTMLElement
  discountPercentInput: HTMLInputElement
  giftFields: HTMLElement
  rewardModeSelect: HTMLSelectElement
  fixedRewardField: HTMLElement
  fixedRewardSelect: HTMLSelectElement
  allowlistField: HTMLElement
  rewardAllowlist: HTMLDivElement
  ruleSummary: HTMLDivElement
  formError: HTMLParagraphElement
  saveButton: HTMLButtonElement
  cancelButton: HTMLButtonElement
  currentTab: HTMLButtonElement
  archivedTab: HTMLButtonElement
  currentPanel: HTMLElement
  archivedPanel: HTMLElement
  currentList: HTMLDivElement
  archivedList: HTMLDivElement
  currentEmpty: HTMLElement
  archivedEmpty: HTMLElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
}

type PromotionGroup = {
  key: string
  title: string
  items: PromotionCardItem[]
}

type PromotionTab = 'current' | 'archived'

type PromotionEffectiveState =
  | 'DRAFT'
  | 'PAUSED'
  | 'ARCHIVED'
  | 'SCHEDULED'
  | 'ACTIVE_NOW'
  | 'EXPIRED'
  | 'INVALID_PERIOD'

type PromotionEffectivePresentation = {
  state: PromotionEffectiveState
  badge: string
  groupKey: string
  groupTitle: string
  explanatoryCopy?: string
  canPause: boolean
  canPublish: boolean
  canExtend: boolean
  nextChangeAt?: number
}

type PromotionCardItem = {
  promotion: VenuePromotionDto
  effective: PromotionEffectivePresentation
}

type PromotionLoadResult =
  | { ok: true }
  | { ok: false; error?: ApiErrorInfo }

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

function buildPromotionsDom(root: HTMLDivElement): PromotionRefs {
  const wrapper = el('div', { className: 'venue-promotions' })
  const header = el('section', { className: 'card venue-promotions-header' })
  const title = el('h2', { text: 'Акции' })
  const subtitle = el('p', {
    className: 'venue-dashboard-subtitle',
    text: 'Создавайте информационные акции, скидки по расписанию и подарки при покупке.'
  })
  const notice = el('p', {
    className: 'venue-promotion-notice',
    text: 'Акция носит информационный характер. Скидки и промокоды автоматически к заказу не применяются.'
  })
  const happyHoursNotice = el('p', {
    className: 'venue-promotion-notice',
    text: 'Для «Счастливых часов» скидка рассчитывается сервером по актуальным ценам при оформлении заказа.'
  })
  const giftNotice = el('p', {
    className: 'venue-promotion-notice',
    text: 'Гость сам выбирает или подтверждает подарок. Подарок автоматически в заказ не добавляется.'
  })
  const createButton = el('button', { text: 'Создать акцию' }) as HTMLButtonElement
  const placements = el('a', { className: 'venue-owner-action', text: 'Размещения' })
  placements.href = '#/promotions/placements'
  const headerActions = append(el('div', { className: 'venue-inline-actions' }), createButton, placements)
  append(header, title, subtitle, notice, happyHoursNotice, giftNotice, headerActions)

  const status = el('p', { className: 'status', text: '' })
  status.setAttribute('role', 'status')
  const error = el('div', { className: 'error-card' }) as HTMLDivElement
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  const formCard = el('section', { className: 'card venue-promotion-form' })
  formCard.hidden = true
  const formTitle = el('h3', { text: 'Новая акция' })
  const templateTypeSelect = document.createElement('select')
  appendSelectOption(templateTypeSelect, 'TEXT_ONLY', 'Информационная акция')
  appendSelectOption(templateTypeSelect, 'HAPPY_HOURS_PERCENT', 'Счастливые часы — скидка %')
  appendSelectOption(templateTypeSelect, 'GIFT_WITH_ITEM', 'Подарок при покупке')
  const titleInput = document.createElement('input')
  titleInput.type = 'text'
  titleInput.maxLength = TITLE_MAX_LENGTH
  titleInput.placeholder = 'Название акции'
  const descriptionInput = document.createElement('textarea')
  descriptionInput.rows = 4
  descriptionInput.maxLength = DESCRIPTION_MAX_LENGTH
  descriptionInput.placeholder = 'Описание'
  const termsInput = document.createElement('textarea')
  termsInput.rows = 3
  termsInput.maxLength = TERMS_MAX_LENGTH
  termsInput.placeholder = 'Условия (необязательно)'
  const startsAtInput = document.createElement('input')
  startsAtInput.type = 'datetime-local'
  const endModeSelect = document.createElement('select')
  appendSelectOption(endModeSelect, 'dated', 'С датой окончания')
  appendSelectOption(endModeSelect, 'open', 'Без даты окончания')
  const endModeField = buildField('Срок действия', endModeSelect)
  const endsAtInput = document.createElement('input')
  endsAtInput.type = 'datetime-local'
  const endsAtField = buildField('Окончание', endsAtInput)
  const ruleFields = el('section', { className: 'venue-promotion-rule-fields' })
  ruleFields.hidden = true
  const timezoneHint = el('p', {
    className: 'venue-promotion-timezone',
    text: ''
  }) as HTMLParagraphElement
  const windowsHeading = el('div', { className: 'venue-promotion-rule-heading' })
  const addWindowButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Добавить окно'
  }) as HTMLButtonElement
  append(windowsHeading, el('span', { className: 'field-label', text: 'Дни недели и временные окна' }), addWindowButton)
  const windowsList = el('div', { className: 'venue-promotion-windows' }) as HTMLDivElement
  const targetTypeSelect = document.createElement('select')
  appendSelectOption(targetTypeSelect, 'MENU_CATEGORY', 'Категория')
  appendSelectOption(targetTypeSelect, 'MENU_ITEM', 'Конкретная позиция')
  const targetValueSelect = document.createElement('select')
  const discountPercentInput = document.createElement('input')
  discountPercentInput.type = 'number'
  discountPercentInput.min = '1'
  discountPercentInput.max = '100'
  discountPercentInput.step = '1'
  discountPercentInput.inputMode = 'numeric'
  discountPercentInput.placeholder = 'Например, 50'
  const discountField = buildField('Скидка, %', discountPercentInput)
  discountField.appendChild(
    el('small', {
      text: 'Скидка рассчитывается автоматически по актуальным ценам при оформлении заказа.'
    })
  )
  const giftFields = el('section', { className: 'venue-promotion-gift-fields' })
  giftFields.hidden = true
  const rewardModeSelect = document.createElement('select')
  appendSelectOption(rewardModeSelect, 'FIXED_ITEM', 'Конкретный подарок')
  appendSelectOption(rewardModeSelect, 'CHOICE_ITEMS', 'Подарок на выбор')
  rewardModeSelect.setAttribute('aria-label', 'Тип подарка')
  const fixedRewardSelect = document.createElement('select')
  fixedRewardSelect.setAttribute('aria-label', 'Подарок')
  const fixedRewardField = buildField('Подарок', fixedRewardSelect)
  const rewardAllowlist = el('div', {
    className: 'venue-promotion-reward-allowlist'
  }) as HTMLDivElement
  rewardAllowlist.setAttribute('role', 'group')
  rewardAllowlist.setAttribute('aria-label', 'Разрешённые подарки')
  const allowlistField = buildField('Разрешённые подарки', rewardAllowlist, 'Выберите одну или несколько позиций.')
  append(
    giftFields,
    buildField('Тип подарка', rewardModeSelect),
    fixedRewardField,
    allowlistField,
    el('p', {
      className: 'venue-promotion-rule-helper',
      text: 'Гость сам выбирает или подтверждает подарок. Подарок автоматически в заказ не добавляется.'
    })
  )
  const ruleSummary = el('div', { className: 'venue-promotion-rule-summary' }) as HTMLDivElement
  append(
    ruleFields,
    timezoneHint,
    windowsHeading,
    windowsList,
    buildField('Скидка действует на', targetTypeSelect),
    buildField('Категория или позиция', targetValueSelect),
    discountField,
    giftFields,
    el('p', {
      className: 'venue-promotion-rule-helper',
      text: 'Расписание применяется в часовом поясе заведения.'
    }),
    ruleSummary
  )
  const formError = el('p', { className: 'field-error', text: '' }) as HTMLParagraphElement
  formError.hidden = true
  const saveButton = el('button', { text: 'Сохранить черновик' }) as HTMLButtonElement
  const cancelButton = el('button', { className: 'button-secondary', text: 'Отмена' }) as HTMLButtonElement
  const actions = el('div', { className: 'button-row' })
  append(actions, saveButton, cancelButton)
  append(
    formCard,
    formTitle,
    buildField('Тип акции', templateTypeSelect),
    buildField('Название акции', titleInput),
    buildField('Описание', descriptionInput),
    buildField('Условия', termsInput, 'Необязательно'),
    buildField('Начало', startsAtInput),
    endModeField,
    endsAtField,
    ruleFields,
    formError,
    actions
  )

  const tabs = el('div', { className: 'venue-promotion-tabs' })
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', 'Списки акций')
  const currentTab = el('button', {
    id: 'venue-promotions-current-tab',
    className: 'button-secondary',
    text: 'Текущие'
  }) as HTMLButtonElement
  currentTab.type = 'button'
  currentTab.setAttribute('role', 'tab')
  currentTab.setAttribute('aria-controls', 'venue-promotions-current-panel')
  const archivedTab = el('button', {
    id: 'venue-promotions-archived-tab',
    className: 'button-secondary',
    text: 'Архив'
  }) as HTMLButtonElement
  archivedTab.type = 'button'
  archivedTab.setAttribute('role', 'tab')
  archivedTab.setAttribute('aria-controls', 'venue-promotions-archived-panel')
  append(tabs, currentTab, archivedTab)

  const currentPanel = el('section', {
    id: 'venue-promotions-current-panel',
    className: 'venue-promotion-panel'
  })
  currentPanel.setAttribute('role', 'tabpanel')
  currentPanel.setAttribute('aria-labelledby', currentTab.id)
  currentPanel.tabIndex = 0
  const currentEmpty = el('div', { className: 'venue-promotion-empty' })
  currentEmpty.hidden = true
  append(
    currentEmpty,
    el('p', { className: 'venue-empty', text: 'Текущих акций пока нет.' }),
    el('p', {
      className: 'venue-empty',
      text: 'Создайте акцию, чтобы подготовить или опубликовать предложение для гостей.'
    })
  )
  const currentList = el('div', { className: 'venue-promotion-groups' }) as HTMLDivElement
  append(currentPanel, currentEmpty, currentList)

  const archivedPanel = el('section', {
    id: 'venue-promotions-archived-panel',
    className: 'venue-promotion-panel'
  })
  archivedPanel.setAttribute('role', 'tabpanel')
  archivedPanel.setAttribute('aria-labelledby', archivedTab.id)
  archivedPanel.tabIndex = 0
  const archivedEmpty = el('p', {
    className: 'venue-empty',
    text: 'Архивных акций пока нет.'
  })
  const archivedList = el('div', { className: 'venue-promotion-groups' }) as HTMLDivElement
  archivedEmpty.hidden = true
  append(archivedPanel, archivedEmpty, archivedList)

  append(wrapper, header, status, error, formCard, tabs, currentPanel, archivedPanel)
  root.replaceChildren(wrapper)

  return {
    status,
    createButton,
    formCard,
    formTitle,
    titleInput,
    descriptionInput,
    termsInput,
    startsAtInput,
    endModeSelect,
    endModeField,
    endsAtField,
    endsAtInput,
    templateTypeSelect,
    ruleFields,
    timezoneHint,
    windowsList,
    addWindowButton,
    targetTypeSelect,
    targetValueSelect,
    discountField,
    discountPercentInput,
    giftFields,
    rewardModeSelect,
    fixedRewardField,
    fixedRewardSelect,
    allowlistField,
    rewardAllowlist,
    ruleSummary,
    formError,
    saveButton,
    cancelButton,
    currentTab,
    archivedTab,
    currentPanel,
    archivedPanel,
    currentList,
    archivedList,
    currentEmpty,
    archivedEmpty,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails
  }
}

function appendSelectOption(select: HTMLSelectElement, value: string, label: string) {
  const option = document.createElement('option')
  option.value = value
  option.textContent = label
  select.appendChild(option)
}

function buildField(label: string, control: HTMLElement, helper?: string) {
  const field = el('label', { className: 'venue-promotion-field' })
  field.appendChild(el('span', { className: 'field-label', text: label }))
  field.appendChild(control)
  if (helper) {
    field.appendChild(el('small', { text: helper }))
  }
  return field
}

function promotionTemplateType(promotion: VenuePromotionDto): VenuePromotionTemplateType | null {
  const templateType = (promotion as VenuePromotionDto & { templateType?: string }).templateType
  if (templateType === 'TEXT_ONLY' || templateType === 'HAPPY_HOURS_PERCENT' || templateType === 'GIFT_WITH_ITEM') {
    return templateType
  }
  return templateType == null ? 'TEXT_ONLY' : null
}

function promotionTemplateLabel(templateType: VenuePromotionTemplateType): string {
  switch (templateType) {
    case 'HAPPY_HOURS_PERCENT':
      return 'Счастливые часы — скидка %'
    case 'GIFT_WITH_ITEM':
      return 'Подарок при покупке'
    case 'TEXT_ONLY':
      return 'Информационная акция'
  }
}

function weekdayTitle(weekday: number): string {
  return WEEKDAYS.find((item) => item.value === weekday)?.title ?? `День ${weekday}`
}

function formatWeekdaySequence(days: number[]): string {
  const sorted = [...new Set(days)].sort((left, right) => left - right)
  const ranges: Array<[number, number]> = []
  sorted.forEach((day) => {
    const last = ranges[ranges.length - 1]
    if (last && day === last[1] + 1) {
      last[1] = day
    } else {
      ranges.push([day, day])
    }
  })
  return ranges
    .map(([start, end], index) => {
      const startDay = WEEKDAYS.find((day) => day.value === start)
      const endDay = WEEKDAYS.find((day) => day.value === end)
      const startTitle = index === 0 ? startDay?.title : startDay?.rangeTitle
      if (start === end) return startTitle ?? weekdayTitle(start)
      return `${startTitle ?? weekdayTitle(start)}–${endDay?.rangeTitle ?? weekdayTitle(end).toLowerCase()}`
    })
    .join(', ')
}

function formatWindowSummary(windows: VenuePromotionWeekdayWindowDto[]): string[] {
  const byTime = new Map<string, number[]>()
  windows.forEach((window) => {
    if (!window.startLocal || !window.endLocal) return
    const key = `${window.startLocal}–${window.endLocal}`
    const days = byTime.get(key) ?? []
    days.push(window.weekday)
    byTime.set(key, days)
  })
  return Array.from(byTime.entries()).map(([time, days]) => `${formatWeekdaySequence(days)}, ${time}`)
}

function formatDateTime(value: string | null | undefined, timezone: string): string {
  const time = promotionTime(value)
  if (time === null) return 'не указано'
  if (!time) return 'некорректная дата'
  try {
    return new Date(time.milliseconds).toLocaleString('ru-RU', {
      timeZone: timezone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return 'не удалось отобразить дату'
  }
}

function toVenueLocalInput(value: string | null | undefined, timezone: string): string {
  const time = promotionTime(value)
  if (!time) return ''
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(time.milliseconds))
    const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
    return `${byType.year}-${byType.month}-${byType.day}T${byType.hour}:${byType.minute}`
  } catch {
    return ''
  }
}

type PromotionTime = { milliseconds: number; nanosAfterMillisecond: number }

// null is a missing date; undefined is a malformed value received from the API.
function promotionTime(value: string | null | undefined): PromotionTime | null | undefined {
  if (value == null) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,9}))?(?:Z|[+-][0-2]\d:[0-5]\d)$/.exec(value)
  if (!match) return undefined
  const [, yearText, monthText, dayText, fraction = ''] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return undefined
  const wholeMilliseconds = fraction.padEnd(3, '0').slice(0, 3)
  const iso = fraction ? value.replace(/\.\d+/, `.${wholeMilliseconds}`) : value
  const milliseconds = Date.parse(iso)
  if (!Number.isFinite(milliseconds)) return undefined
  return { milliseconds, nanosAfterMillisecond: Number(fraction.slice(3).padEnd(6, '0')) }
}

function comparePromotionTime(left: PromotionTime, right: PromotionTime): number {
  return left.milliseconds - right.milliseconds || left.nanosAfterMillisecond - right.nanosAfterMillisecond
}

function derivePromotionEffectiveState(
  promotion: VenuePromotionDto,
  now: number
): PromotionEffectivePresentation {
  switch (promotion.status) {
    case 'DRAFT':
      return {
        state: 'DRAFT',
        badge: 'Черновик',
        groupKey: 'drafts',
        groupTitle: 'Черновики',
        canPause: false,
        canPublish: true,
        canExtend: false
      }
    case 'PAUSED':
      return {
        state: 'PAUSED',
        badge: 'Приостановлена',
        groupKey: 'paused',
        groupTitle: 'Приостановлены',
        canPause: false,
        canPublish: true,
        canExtend: false
      }
    case 'ARCHIVED':
      return {
        state: 'ARCHIVED',
        badge: 'Архив',
        groupKey: 'archived',
        groupTitle: 'Архив',
        canPause: false,
        canPublish: false,
        canExtend: false
      }
    case 'ACTIVE': {
      const startsAt = promotionTime(promotion.startsAt)
      const endsAt = promotionTime(promotion.endsAt)
      if (
        startsAt === undefined ||
        endsAt === undefined ||
        (startsAt !== null && endsAt !== null && comparePromotionTime(startsAt, endsAt) >= 0) ||
        (promotionTemplateType(promotion) !== 'TEXT_ONLY' && (startsAt === null || endsAt === null))
      ) {
        return {
          state: 'INVALID_PERIOD',
          badge: 'Проверьте период',
          groupKey: 'invalid-period',
          groupTitle: 'Требуют проверки',
          explanatoryCopy: 'Не удалось определить период акции. Проверьте даты в настройках акции.',
          canPause: true,
          canPublish: false,
          canExtend: false
        }
      }
      const firstActiveMs = startsAt ? startsAt.milliseconds + Number(startsAt.nanosAfterMillisecond > 0) : undefined
      // The server treats the end as inclusive, so the next whole clock tick is the first expired instant.
      const firstExpiredMs = endsAt ? endsAt.milliseconds + 1 : undefined
      if (firstActiveMs != null && firstActiveMs > now) {
        return {
          state: 'SCHEDULED',
          badge: 'Запланирована',
          groupKey: 'scheduled',
          groupTitle: 'Запланированы',
          explanatoryCopy: 'Акция начнёт показываться гостям в указанный период.',
          canPause: true,
          canPublish: false,
          canExtend: false,
          nextChangeAt: firstActiveMs
        }
      }
      if (firstExpiredMs != null && firstExpiredMs <= now) {
        return {
          state: 'EXPIRED',
          badge: 'Период завершён',
          groupKey: 'expired',
          groupTitle: 'Период завершён',
          explanatoryCopy: 'Акция сейчас не показывается гостям. Измените даты, чтобы она снова начала действовать.',
          canPause: false,
          canPublish: false,
          canExtend: true
        }
      }
      return {
        state: 'ACTIVE_NOW',
        badge: 'Действует сейчас',
        groupKey: 'active',
        groupTitle: 'Действуют сейчас',
        canPause: true,
        canPublish: false,
        canExtend: false,
        nextChangeAt: firstExpiredMs
      }
    }
  }
}

function groupPromotions(items: VenuePromotionDto[], now: number): PromotionGroup[] {
  const groups = new Map<string, PromotionGroup>()
  items.forEach((promotion) => {
    const effective = derivePromotionEffectiveState(promotion, now)
    const group = groups.get(effective.groupKey) ?? {
      key: effective.groupKey,
      title: effective.groupTitle,
      items: []
    }
    group.items.push({ promotion, effective })
    groups.set(group.key, group)
  })
  return ['active', 'scheduled', 'drafts', 'paused', 'expired', 'invalid-period', 'archived']
    .map((key) => groups.get(key))
    .filter((group): group is PromotionGroup => group != null)
}

export function renderVenuePromotionsScreen(options: VenuePromotionsOptions) {
  const { root, backendUrl, isDebug, venueId, access } = options
  if (!root) return () => undefined

  const refs = buildPromotionsDom(root)
  const deps = buildApiDeps(isDebug)
  const canManage = access.role === 'OWNER' || access.role === 'MANAGER'
  let disposed = false
  let loadAbort: AbortController | null = null
  let mutationAbort: AbortController | null = null
  let inFlight = false
  let listReady = false
  let boundaryTimer: number | undefined
  let nextBoundary: number | undefined
  let renderedAt = Date.now()
  let mutationPending = false
  let activeTab: PromotionTab = 'current'
  let items: VenuePromotionDto[] = []
  let menuCategories: VenuePromotionMenuCategoryDto[] = []
  let menuItems: VenuePromotionMenuItemDto[] = []
  let timezone = 'Europe/Moscow'
  let editingPromotion: VenuePromotionDto | null = null
  let weekdayWindows: VenuePromotionWeekdayWindowDto[] = [{ ...DEFAULT_WEEKDAY_WINDOW }]
  const cardDisposables: Array<() => void> = []
  const dynamicFormDisposables: Array<() => void> = []

  const hideError = () => {
    refs.error.hidden = true
    refs.errorActions.replaceChildren()
    refs.errorDetails.replaceChildren()
  }

  const showError = (error: ApiErrorInfo, retry: () => void) => {
    const normalized = normalizeErrorCode(error)
    if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) {
      clearSession(undefined, 'venue')
    }
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.error.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = presentation.message
    const actions = presentation.actions.length
      ? presentation.actions.map((action) =>
          action.label === 'Повторить' ? { ...action, onClick: retry } : action
        )
      : [{ label: 'Повторить', kind: 'primary' as const, onClick: retry }]
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  const selectedRewardAllowlistIds = (): number[] =>
    Array.from(refs.rewardAllowlist.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked'))
      .map((input) => Number(input.value))
      .filter((value) => Number.isInteger(value) && value > 0)
      .sort((left, right) => left - right)

  const renderRuleSummary = () => {
    const templateType = refs.templateTypeSelect.value as VenuePromotionTemplateType
    refs.ruleSummary.replaceChildren(el('h4', { text: 'Краткое описание' }))
    const windowSummaries = formatWindowSummary(weekdayWindows)
    if (windowSummaries.length) {
      windowSummaries.forEach((summary) => {
        refs.ruleSummary.appendChild(el('p', { text: summary }))
      })
    } else {
      refs.ruleSummary.appendChild(el('p', { text: 'Временные окна не настроены.' }))
    }

    const targetId = Number(refs.targetValueSelect.value)
    if (refs.targetTypeSelect.value === 'MENU_ITEM') {
      const item = menuItems.find((candidate) => candidate.id === targetId)
      refs.ruleSummary.appendChild(
        el('p', {
          text:
            templateType === 'GIFT_WITH_ITEM'
              ? `При заказе: Позиция «${item?.name ?? 'не выбрана'}»`
              : `Позиция: ${item?.name ?? 'не выбрана'}`
        })
      )
    } else {
      const category = menuCategories.find((candidate) => candidate.id === targetId)
      refs.ruleSummary.appendChild(
        el('p', {
          text:
            templateType === 'GIFT_WITH_ITEM'
              ? `При заказе: Категория «${category?.name ?? 'не выбрана'}»`
              : `Категория: ${category?.name ?? 'не выбрана'}`
        })
      )
    }
    if (templateType === 'GIFT_WITH_ITEM') {
      if (refs.rewardModeSelect.value === 'FIXED_ITEM') {
        const item = menuItems.find((candidate) => candidate.id === Number(refs.fixedRewardSelect.value))
        refs.ruleSummary.appendChild(el('p', { text: `Подарок: ${item?.name ?? 'не выбран'}` }))
      } else {
        const selectedNames = selectedRewardAllowlistIds()
          .map((itemId) => menuItems.find((candidate) => candidate.id === itemId)?.name)
          .filter((name): name is string => Boolean(name))
        refs.ruleSummary.appendChild(
          el('p', {
            text: selectedNames.length ? `Подарок: на выбор — ${selectedNames.join(', ')}` : 'Подарок: не выбран'
          })
        )
      }
      refs.ruleSummary.appendChild(el('p', { text: 'Максимум: 1 подарок на заказ' }))
      refs.ruleSummary.appendChild(
        el('small', {
          text: 'Гость сам выбирает или подтверждает подарок. Подарок автоматически в заказ не добавляется.'
        })
      )
    } else {
      const discountPercent = Number(refs.discountPercentInput.value)
      refs.ruleSummary.appendChild(
        el('p', {
          text:
            Number.isInteger(discountPercent) && discountPercent >= 1 && discountPercent <= 100
              ? `Скидка: ${discountPercent}%`
              : 'Скидка: не указана'
        })
      )
    }
  }

  const renderTargetOptions = (selectedId?: number | null) => {
    const previousValue =
      selectedId === undefined ? refs.targetValueSelect.value : selectedId == null ? '' : String(selectedId)
    refs.targetValueSelect.replaceChildren()
    const isItemTarget = refs.targetTypeSelect.value === 'MENU_ITEM'
    appendSelectOption(
      refs.targetValueSelect,
      '',
      isItemTarget ? 'Выберите позицию' : 'Выберите категорию'
    )
    if (isItemTarget) {
      menuItems.forEach((item) => {
        const category = menuCategories.find((candidate) => candidate.id === item.categoryId)
        appendSelectOption(
          refs.targetValueSelect,
          String(item.id),
          category ? `${item.name} · ${category.name}` : item.name
        )
      })
    } else {
      menuCategories.forEach((category) => {
        appendSelectOption(refs.targetValueSelect, String(category.id), category.name)
      })
    }
    if (Array.from(refs.targetValueSelect.options).some((option) => option.value === previousValue)) {
      refs.targetValueSelect.value = previousValue
    }
    renderRuleSummary()
  }

  const renderRewardOptions = (fixedItemId?: number | null, allowlistIds?: number[]) => {
    const previousFixedItemId =
      fixedItemId === undefined ? Number(refs.fixedRewardSelect.value) || null : fixedItemId
    const previousAllowlistIds =
      allowlistIds === undefined ? new Set(selectedRewardAllowlistIds()) : new Set(allowlistIds)
    refs.fixedRewardSelect.replaceChildren()
    appendSelectOption(refs.fixedRewardSelect, '', 'Выберите подарок')
    refs.rewardAllowlist.replaceChildren()
    menuItems.forEach((item) => {
      const category = menuCategories.find((candidate) => candidate.id === item.categoryId)
      const label = category ? `${item.name} · ${category.name}` : item.name
      appendSelectOption(refs.fixedRewardSelect, String(item.id), label)
      const checkboxLabel = el('label', { className: 'venue-promotion-reward-option' })
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.value = String(item.id)
      checkbox.checked = previousAllowlistIds.has(item.id)
      append(checkboxLabel, checkbox, el('span', { text: label }))
      refs.rewardAllowlist.appendChild(checkboxLabel)
    })
    if (
      previousFixedItemId != null &&
      Array.from(refs.fixedRewardSelect.options).some((option) => option.value === String(previousFixedItemId))
    ) {
      refs.fixedRewardSelect.value = String(previousFixedItemId)
    }
    renderRuleSummary()
  }

  const syncRewardFields = () => {
    const isFixed = refs.rewardModeSelect.value === 'FIXED_ITEM'
    refs.fixedRewardField.hidden = !isFixed
    refs.allowlistField.hidden = isFixed
    renderRuleSummary()
  }

  const renderWeekdayWindows = () => {
    dynamicFormDisposables.splice(0).forEach((dispose) => dispose())
    refs.windowsList.replaceChildren()
    weekdayWindows.forEach((window, index) => {
      const row = el('div', { className: 'venue-promotion-window' })
      const weekdaySelect = document.createElement('select')
      weekdaySelect.setAttribute('aria-label', `День недели, окно ${index + 1}`)
      WEEKDAYS.forEach((weekday) => {
        appendSelectOption(weekdaySelect, String(weekday.value), weekday.title)
      })
      weekdaySelect.value = String(window.weekday)

      const startInput = document.createElement('input')
      startInput.type = 'time'
      startInput.value = window.startLocal
      startInput.setAttribute('aria-label', `Начало окна ${index + 1}`)
      const endInput = document.createElement('input')
      endInput.type = 'text'
      endInput.inputMode = 'numeric'
      endInput.maxLength = 5
      endInput.placeholder = 'ЧЧ:ММ'
      endInput.value = window.endLocal
      endInput.setAttribute('aria-label', `Окончание окна ${index + 1}`)
      const removeButton = el('button', {
        className: 'button-secondary button-small',
        text: 'Удалить'
      }) as HTMLButtonElement
      removeButton.type = 'button'
      removeButton.setAttribute('aria-label', `Удалить окно ${index + 1}`)
      append(
        row,
        buildField('День', weekdaySelect),
        buildField('С', startInput),
        buildField('До', endInput),
        removeButton
      )
      refs.windowsList.appendChild(row)

      dynamicFormDisposables.push(
        on(weekdaySelect, 'change', () => {
          weekdayWindows[index].weekday = Number(weekdaySelect.value)
          renderRuleSummary()
        }),
        on(startInput, 'input', () => {
          weekdayWindows[index].startLocal = startInput.value
          renderRuleSummary()
        }),
        on(endInput, 'input', () => {
          weekdayWindows[index].endLocal = endInput.value
          renderRuleSummary()
        }),
        on(removeButton, 'click', () => {
          weekdayWindows.splice(index, 1)
          renderWeekdayWindows()
          renderRuleSummary()
        })
      )
    })
    renderRuleSummary()
  }

  const isOpenEnded = () => refs.templateTypeSelect.value === 'TEXT_ONLY' && refs.endModeSelect.value === 'open'

  const syncPeriodFields = () => {
    refs.endModeField.hidden = refs.templateTypeSelect.value !== 'TEXT_ONLY'
    refs.endsAtField.hidden = isOpenEnded()
    refs.endsAtInput.disabled = isOpenEnded()
  }

  const syncTemplateFields = () => {
    syncPeriodFields()
    const isHappyHours = refs.templateTypeSelect.value === 'HAPPY_HOURS_PERCENT'
    const isGift = refs.templateTypeSelect.value === 'GIFT_WITH_ITEM'
    refs.ruleFields.hidden = !isHappyHours && !isGift
    refs.discountField.hidden = !isHappyHours
    refs.giftFields.hidden = !isGift
    const targetTypeLabel = refs.targetTypeSelect.closest('label')?.querySelector<HTMLElement>('.field-label')
    if (targetTypeLabel) {
      targetTypeLabel.textContent = isGift ? 'При заказе' : 'Скидка действует на'
    }
    refs.timezoneHint.textContent = `Часовой пояс заведения: ${timezone}`
    if (isHappyHours || isGift) {
      syncRewardFields()
      renderRuleSummary()
    }
  }

  const resetForm = () => {
    editingPromotion = null
    refs.formTitle.textContent = 'Новая акция'
    refs.saveButton.textContent = 'Сохранить черновик'
    refs.titleInput.value = ''
    refs.descriptionInput.value = ''
    refs.termsInput.value = ''
    refs.startsAtInput.value = ''
    refs.endModeSelect.value = 'dated'
    refs.endsAtInput.value = ''
    refs.templateTypeSelect.value = 'TEXT_ONLY'
    weekdayWindows = [{ ...DEFAULT_WEEKDAY_WINDOW }]
    refs.targetTypeSelect.value = 'MENU_CATEGORY'
    refs.discountPercentInput.value = ''
    refs.rewardModeSelect.value = 'FIXED_ITEM'
    renderTargetOptions()
    renderRewardOptions(null, [])
    renderWeekdayWindows()
    syncTemplateFields()
    refs.formError.textContent = ''
    refs.formError.hidden = true
    refs.formCard.hidden = true
  }

  const openCreateForm = () => {
    resetForm()
    refs.formCard.hidden = false
    refs.titleInput.focus()
  }

  const openEditForm = (promotion: VenuePromotionDto) => {
    const templateType = promotionTemplateType(promotion)
    if (!templateType) return
    editingPromotion = promotion
    refs.formTitle.textContent = 'Редактировать акцию'
    refs.saveButton.textContent = 'Сохранить изменения'
    refs.titleInput.value = promotion.title
    refs.descriptionInput.value = promotion.description
    refs.termsInput.value = promotion.terms ?? ''
    refs.startsAtInput.value = toVenueLocalInput(promotion.startsAt, timezone)
    refs.endModeSelect.value = templateType === 'TEXT_ONLY' && promotion.endsAt == null ? 'open' : 'dated'
    refs.endsAtInput.value = toVenueLocalInput(promotion.endsAt, timezone)
    refs.templateTypeSelect.value = templateType
    const rule = promotion.rule
    weekdayWindows = rule?.windows?.map((window) => ({ ...window })) ?? []
    refs.targetTypeSelect.value = rule?.target?.type ?? 'MENU_CATEGORY'
    const selectedTargetId =
      rule?.target?.type === 'MENU_ITEM' ? rule.target.menuItemId : rule?.target?.menuCategoryId
    renderTargetOptions(selectedTargetId)
    refs.discountPercentInput.value = rule?.discountPercent == null ? '' : String(rule.discountPercent)
    refs.rewardModeSelect.value = rule?.reward?.mode ?? 'FIXED_ITEM'
    renderRewardOptions(
      rule?.reward?.fixedItem?.menuItemId ?? null,
      rule?.reward?.allowlist?.map((item) => item.menuItemId) ?? []
    )
    renderWeekdayWindows()
    syncTemplateFields()
    refs.formError.textContent = ''
    refs.formError.hidden = true
    refs.formCard.hidden = false
    refs.formCard.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const buildPayload = (): VenuePromotionMutationRequest | null => {
    const title = refs.titleInput.value.trim()
    const description = refs.descriptionInput.value.trim()
    const terms = refs.termsInput.value.trim()
    const localStart = refs.startsAtInput.value
    const localEnd = isOpenEnded() ? null : refs.endsAtInput.value
    const templateType = refs.templateTypeSelect.value as VenuePromotionTemplateType
    const originalStart = templateType === 'TEXT_ONLY' ? editingPromotion?.startsAt : null
    const originalEnd = templateType === 'TEXT_ONLY' ? editingPromotion?.endsAt : null
    const keepStart = originalStart != null && localStart !== '' && localStart === toVenueLocalInput(originalStart, timezone)
    const keepEnd = originalEnd != null && localEnd !== '' && localEnd === toVenueLocalInput(originalEnd, timezone)
    const startsAt = keepStart ? originalStart : localStart
    const endsAt = keepEnd ? originalEnd : localEnd
    let error = ''
    if (!title) {
      error = 'Введите название акции.'
    } else if (!description) {
      error = 'Введите описание акции.'
    } else if (!startsAt) {
      error = 'Укажите начало акции.'
    } else if (endsAt === '') {
      error = 'Укажите окончание акции.'
    } else if (!keepStart && !keepEnd && localEnd !== null && localStart >= localEnd) {
      error = 'Начало акции должно быть раньше окончания.'
    } else if (templateType === 'HAPPY_HOURS_PERCENT' || templateType === 'GIFT_WITH_ITEM') {
      const discountPercent = Number(refs.discountPercentInput.value)
      const targetId = Number(refs.targetValueSelect.value)
      const targetExists =
        refs.targetTypeSelect.value === 'MENU_ITEM'
          ? menuItems.some((item) => item.id === targetId)
          : menuCategories.some((category) => category.id === targetId)
      const startTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
      const endTimePattern = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/
      const hasInvalidWindow = weekdayWindows.some(
        (window) =>
          !Number.isInteger(window.weekday) ||
          window.weekday < 1 ||
          window.weekday > 7 ||
          !startTimePattern.test(window.startLocal) ||
          !endTimePattern.test(window.endLocal) ||
          window.startLocal >= window.endLocal
      )
      let overlappingDay: number | null = null
      WEEKDAYS.forEach((weekday) => {
        const windowsForDay = weekdayWindows
          .filter((window) => window.weekday === weekday.value)
          .sort((left, right) => left.startLocal.localeCompare(right.startLocal))
        for (let index = 1; index < windowsForDay.length; index += 1) {
          if (windowsForDay[index].startLocal < windowsForDay[index - 1].endLocal) {
            overlappingDay = weekday.value
            break
          }
        }
      })
      if (!weekdayWindows.length) {
        error = 'Добавьте хотя бы одно временное окно.'
      } else if (hasInvalidWindow) {
        error = 'В каждом окне время начала должно быть раньше времени окончания.'
      } else if (overlappingDay != null) {
        error = `Окна в один день не должны пересекаться: ${weekdayTitle(overlappingDay)}.`
      } else if (!targetExists) {
        error =
          refs.targetTypeSelect.value === 'MENU_ITEM'
            ? 'Выберите позицию меню.'
            : 'Выберите категорию меню.'
      } else if (
        templateType === 'HAPPY_HOURS_PERCENT' &&
        (!Number.isInteger(discountPercent) || discountPercent < 1 || discountPercent > 100)
      ) {
        error = 'Укажите целый процент скидки от 1 до 100.'
      } else if (templateType === 'GIFT_WITH_ITEM' && refs.rewardModeSelect.value === 'FIXED_ITEM') {
        const fixedRewardItemId = Number(refs.fixedRewardSelect.value)
        if (!menuItems.some((item) => item.id === fixedRewardItemId)) {
          error = 'Выберите позицию подарка.'
        }
      } else if (templateType === 'GIFT_WITH_ITEM') {
        const allowlistIds = selectedRewardAllowlistIds()
        if (!allowlistIds.length || allowlistIds.some((itemId) => !menuItems.some((item) => item.id === itemId))) {
          error = 'Выберите хотя бы одну разрешённую позицию подарка.'
        }
      }
    }
    refs.formError.textContent = error
    refs.formError.hidden = !error
    if (error) return null
    if (templateType === 'TEXT_ONLY') {
      return { title, description, terms: terms || null, startsAt, endsAt, templateType, rule: null }
    }
    const targetId = Number(refs.targetValueSelect.value)
    const target: VenuePromotionTargetDto =
      refs.targetTypeSelect.value === 'MENU_ITEM'
        ? { type: 'MENU_ITEM', menuItemId: targetId }
        : { type: 'MENU_CATEGORY', menuCategoryId: targetId }
    const reward =
      templateType === 'GIFT_WITH_ITEM'
        ? refs.rewardModeSelect.value === 'FIXED_ITEM'
          ? {
              mode: 'FIXED_ITEM' as const,
              fixedMenuItemId: Number(refs.fixedRewardSelect.value),
              allowlistMenuItemIds: []
            }
          : {
              mode: 'CHOICE_ITEMS' as const,
              fixedMenuItemId: null,
              allowlistMenuItemIds: selectedRewardAllowlistIds()
            }
        : null
    return {
      title,
      description,
      terms: terms || null,
      startsAt,
      endsAt,
      templateType,
      rule: {
        windows: weekdayWindows
          .map((window) => ({ ...window }))
          .sort(
            (left, right) =>
              left.weekday - right.weekday ||
              left.startLocal.localeCompare(right.startLocal) ||
              left.endLocal.localeCompare(right.endLocal)
          ),
        target,
        discountPercent: templateType === 'HAPPY_HOURS_PERCENT' ? Number(refs.discountPercentInput.value) : null,
        reward
      }
    }
  }

  const setMutationState = (pending: boolean) => {
    mutationPending = pending
    refs.createButton.disabled = pending
    refs.saveButton.disabled = pending
    refs.cancelButton.disabled = pending
    ;[refs.currentList, refs.archivedList].forEach((list) => {
      list.querySelectorAll('button').forEach((button) => {
        ;(button as HTMLButtonElement).disabled = pending
      })
    })
  }

  const selectTab = (tab: PromotionTab, focus = false) => {
    activeTab = tab
    const currentSelected = tab === 'current'
    refs.currentTab.setAttribute('aria-selected', String(currentSelected))
    refs.currentTab.tabIndex = currentSelected ? 0 : -1
    refs.archivedTab.setAttribute('aria-selected', String(!currentSelected))
    refs.archivedTab.tabIndex = currentSelected ? -1 : 0
    refs.currentPanel.hidden = !currentSelected
    refs.archivedPanel.hidden = currentSelected
    if (focus) {
      ;(currentSelected ? refs.currentTab : refs.archivedTab).focus()
    }
  }

  const handleTabKeydown = (event: KeyboardEvent) => {
    let nextTab: PromotionTab | null = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      nextTab = activeTab === 'current' ? 'archived' : 'current'
    } else if (event.key === 'Home') {
      nextTab = 'current'
    } else if (event.key === 'End') {
      nextTab = 'archived'
    }
    if (!nextTab) return
    event.preventDefault()
    selectTab(nextTab, true)
  }

  const renderCard = ({ promotion, effective }: PromotionCardItem) => {
    const card = el('article', { className: 'card venue-promotion-card' })
    card.dataset.promotionId = String(promotion.id)
    card.dataset.effectiveState = effective.state
    const isArchived = effective.state === 'ARCHIVED'
    const heading = el('div', { className: 'venue-promotion-card-heading' })
    const badge = el('span', { className: 'venue-promotion-status', text: effective.badge })
    badge.dataset.effectiveState = effective.state
    append(
      heading,
      el('h4', { text: promotion.title }),
      badge
    )
    const period = el('p', {
      className: 'venue-order-sub',
      text: `${formatDateTime(promotion.startsAt, timezone)} — ${
        promotionTemplateType(promotion) === 'TEXT_ONLY' && promotion.endsAt == null
          ? 'без даты окончания'
          : formatDateTime(promotion.endsAt, timezone)
      }`
    })
    const description = el('p', { text: promotion.description })
    append(card, heading, period, description)
    if (effective.explanatoryCopy) {
      card.appendChild(
        el('p', {
          className: 'venue-promotion-effective-copy',
          text: effective.explanatoryCopy
        })
      )
    }
    const templateType = promotionTemplateType(promotion)
    card.appendChild(
      el('p', {
        className: 'venue-promotion-template-label',
        text: promotionTemplateLabel(templateType ?? 'TEXT_ONLY')
      })
    )
    if (promotion.terms?.trim()) {
      card.appendChild(el('p', { className: 'venue-promotion-terms', text: `Условия: ${promotion.terms.trim()}` }))
    }
    if (
      (templateType === 'HAPPY_HOURS_PERCENT' || templateType === 'GIFT_WITH_ITEM') &&
      (!isArchived || promotion.rule != null)
    ) {
      const rule = promotion.rule
      const ruleSummary = el('div', { className: 'venue-promotion-card-rule' })
      const windowSummaries = formatWindowSummary(rule?.windows ?? [])
      windowSummaries.forEach((summary) => ruleSummary.appendChild(el('p', { text: summary })))
      const target = rule?.target
      if (target?.type === 'MENU_ITEM') {
        const itemName = target.label ?? menuItems.find((item) => item.id === target.menuItemId)?.name
        ruleSummary.appendChild(
          el('p', {
            text:
              templateType === 'GIFT_WITH_ITEM'
                ? `При заказе: Позиция «${itemName ?? 'не настроена'}»`
                : `Позиция: ${itemName ?? 'не настроена'}`
          })
        )
      } else if (target?.type === 'MENU_CATEGORY') {
        const categoryName =
          target.label ?? menuCategories.find((category) => category.id === target.menuCategoryId)?.name
        ruleSummary.appendChild(
          el('p', {
            text:
              templateType === 'GIFT_WITH_ITEM'
                ? `При заказе: Категория «${categoryName ?? 'не настроена'}»`
                : `Категория: ${categoryName ?? 'не настроена'}`
          })
        )
      } else {
        ruleSummary.appendChild(el('p', { text: 'Категория или позиция: не настроена' }))
      }
      if (templateType === 'GIFT_WITH_ITEM') {
        const reward = rule?.reward
        if (reward?.mode === 'FIXED_ITEM') {
          ruleSummary.appendChild(
            el('p', { text: `Подарок: ${reward.fixedItem?.name ?? 'не настроен'}` })
          )
        } else {
          const rewardNames = reward?.allowlist?.map((item) => item.name).filter(Boolean) ?? []
          ruleSummary.appendChild(
            el('p', {
              text: rewardNames.length ? `Подарок: на выбор — ${rewardNames.join(', ')}` : 'Подарок: не настроен'
            })
          )
        }
        ruleSummary.appendChild(el('p', { text: 'Максимум: 1 подарок на заказ' }))
        ruleSummary.appendChild(
          el('small', {
            text: 'Гость сам выбирает или подтверждает подарок. Подарок автоматически в заказ не добавляется.'
          })
        )
      } else {
        ruleSummary.appendChild(
          el('p', {
            text: rule?.discountPercent == null ? 'Скидка: не настроена' : `Скидка: ${rule.discountPercent}%`
          })
        )
        ruleSummary.appendChild(
          el('small', {
            text: 'Скидка рассчитывается автоматически по актуальным ценам при оформлении заказа.'
          })
        )
      }
      const issues = rule?.validationIssues?.filter(Boolean) ?? []
      if (!isArchived && (!rule?.readyForActivation || issues.length)) {
        ruleSummary.appendChild(
          el('p', {
            className: 'venue-promotion-validation',
            text: !rule?.readyForActivation
                ? issues.length
                  ? `Нужно исправить перед публикацией: ${issues.join('; ')}`
                  : templateType === 'GIFT_WITH_ITEM'
                    ? 'Заполните расписание, условие покупки и подарок перед публикацией.'
                    : 'Заполните расписание, категорию или позицию и процент перед публикацией.'
              : issues.join('; ')
          })
        )
      }
      card.appendChild(ruleSummary)
    }
    if (isArchived) {
      card.appendChild(
        el('p', {
          className: 'venue-order-sub',
          text: 'Акция находится в архиве. Изменения и повторная публикация недоступны.'
        })
      )
    } else {
      const actions = el('div', { className: 'venue-inline-actions' })
      if (effective.canExtend) {
        const extendButton = el('button', {
          className: 'button-secondary button-small',
          text: 'Продлить период'
        }) as HTMLButtonElement
        actions.appendChild(extendButton)
        cardDisposables.push(on(extendButton, 'click', () => openEditForm(promotion)))
      }
      const editButton = el('button', {
        className: 'button-secondary button-small',
        text: 'Редактировать'
      }) as HTMLButtonElement
      actions.appendChild(editButton)
      cardDisposables.push(on(editButton, 'click', () => openEditForm(promotion)))

      if (effective.canPause || effective.canPublish) {
        const nextStatus = effective.canPause ? 'PAUSED' : 'ACTIVE'
        const statusButton = el('button', {
          className: 'button-secondary button-small',
          text: effective.canPause ? 'Приостановить' : 'Опубликовать'
        }) as HTMLButtonElement
        actions.appendChild(statusButton)
        cardDisposables.push(
          on(statusButton, 'click', () => {
            void changeStatus(promotion, nextStatus, statusButton)
          })
        )
      }

      const archiveButton = el('button', {
        className: 'button-danger button-small',
        text: 'Архивировать'
      }) as HTMLButtonElement
      actions.appendChild(archiveButton)
      cardDisposables.push(on(archiveButton, 'click', () => void archive(promotion, archiveButton)))
      card.appendChild(actions)
    }
    return card
  }

  const updateListStatus = () => {
    refs.currentPanel.setAttribute('aria-busy', String(inFlight))
    refs.archivedPanel.setAttribute('aria-busy', String(inFlight))
    refs.currentEmpty.hidden = !listReady || refs.currentList.childElementCount > 0
    refs.archivedEmpty.hidden = !listReady || refs.archivedList.childElementCount > 0
  }

  const recheckPromotionTime = () => {
    if (disposed) return
    const now = Date.now()
    if (now < renderedAt || (nextBoundary != null && now >= nextBoundary)) {
      renderList()
    } else {
      schedulePromotionBoundary(now)
    }
  }

  const schedulePromotionBoundary = (now: number) => {
    window.clearTimeout(boundaryTimer)
    boundaryTimer = nextBoundary == null
      ? undefined
      : window.setTimeout(recheckPromotionTime, Math.min(nextBoundary - now, 2_147_483_647))
  }

  const renderList = () => {
    const focused = document.activeElement
    const focusedCard = focused instanceof HTMLButtonElement && refs.currentList.contains(focused)
      ? focused.closest<HTMLElement>('[data-promotion-id]')
      : null
    cardDisposables.splice(0).forEach((dispose) => dispose())
    refs.currentList.replaceChildren()
    refs.archivedList.replaceChildren()
    renderedAt = Date.now()
    nextBoundary = undefined
    const currentItems = items.filter(
      (promotion) =>
        promotion.status === 'DRAFT' || promotion.status === 'ACTIVE' || promotion.status === 'PAUSED'
    )
    const archivedItems = items.filter((promotion) => promotion.status === 'ARCHIVED')
    groupPromotions(currentItems, renderedAt).forEach((group) => {
      const section = el('section', { className: 'venue-promotion-group' })
      section.dataset.group = group.key
      section.appendChild(el('h3', { text: group.title }))
      const cards = el('div', { className: 'venue-promotion-list' })
      group.items.forEach((item) => {
        const boundary = item.effective.nextChangeAt
        if (boundary != null && (nextBoundary == null || boundary < nextBoundary)) nextBoundary = boundary
        cards.appendChild(renderCard(item))
      })
      section.appendChild(cards)
      refs.currentList.appendChild(section)
    })
    if (archivedItems.length) {
      const section = el('section', { className: 'venue-promotion-group' })
      section.dataset.group = 'archived'
      const cards = el('div', { className: 'venue-promotion-list' })
      archivedItems.forEach((promotion) => cards.appendChild(renderCard({
        promotion,
        effective: derivePromotionEffectiveState(promotion, renderedAt)
      })))
      section.appendChild(cards)
      refs.archivedList.appendChild(section)
    }
    setMutationState(mutationPending)
    updateListStatus()
    schedulePromotionBoundary(Date.now())
    if (focusedCard && activeTab === 'current') {
      const card = refs.currentList.querySelector(`[data-promotion-id="${CSS.escape(focusedCard.dataset.promotionId ?? '')}"]`)
      const buttons = Array.from(card?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
      const target = buttons.find((button) => button.textContent === focused?.textContent)
        ?? buttons.find((button) => button.textContent === 'Редактировать')
        ?? refs.currentPanel
      target.focus()
    }
  }

  async function load(force = false): Promise<PromotionLoadResult> {
    if (disposed) return { ok: false }
    if (inFlight && !force) return { ok: false }
    if (!canManage) {
      refs.status.textContent = 'Раздел акций доступен владельцу или менеджеру.'
      refs.createButton.hidden = true
      return { ok: false }
    }
    inFlight = true
    listReady = false
    updateListStatus()
    refs.status.textContent = 'Загрузка...'
    hideError()
    loadAbort?.abort()
    const controller = new AbortController()
    loadAbort = controller
    const result = await venueGetPromotions(backendUrl, venueId, deps, controller.signal)
    if (disposed || loadAbort !== controller) return { ok: false }
    inFlight = false
    loadAbort = null
    if (!result.ok) {
      updateListStatus()
      refs.status.textContent = ''
      if (result.error.code !== REQUEST_ABORTED_CODE) {
        showError(result.error, () => void load())
      }
      return { ok: false, error: result.error }
    }
    timezone = result.data.timezone || timezone
    const byId = new Map<number, VenuePromotionDto>()
    for (const promotion of result.data.items) {
      if (promotionTemplateType(promotion) == null) continue
      // During a rolling upgrade the old two-query response can contain both versions.
      if (!byId.has(promotion.id) || promotion.status === 'ARCHIVED') byId.set(promotion.id, promotion)
    }
    items = Array.from(byId.values())
    menuCategories = result.data.menuCategories ?? []
    menuItems = result.data.menuItems ?? []
    refs.timezoneHint.textContent = `Часовой пояс заведения: ${timezone}`
    const editedPromotion = items.find((promotion) => promotion.id === editingPromotion?.id)
    if (editingPromotion && (!editedPromotion || editedPromotion.status === 'ARCHIVED')) {
      resetForm()
    } else if (!refs.formCard.hidden) {
      renderTargetOptions()
      renderRewardOptions()
      renderRuleSummary()
    }
    refs.status.textContent = ''
    listReady = true
    renderList()
    return { ok: true }
  }

  async function save() {
    if (mutationPending) return
    const payload = buildPayload()
    if (!payload) return
    const editingId = editingPromotion?.id
    setMutationState(true)
    hideError()
    refs.status.textContent = editingId == null ? 'Создаём черновик...' : 'Сохраняем...'
    mutationAbort?.abort()
    const controller = new AbortController()
    mutationAbort = controller
    const result =
      editingId == null
        ? await venueCreatePromotion(backendUrl, venueId, payload, deps, controller.signal)
        : await venueUpdatePromotion(backendUrl, venueId, editingId, payload, deps, controller.signal)
    if (disposed || mutationAbort !== controller) return
    mutationAbort = null
    if (!result.ok) {
      setMutationState(false)
      refs.status.textContent = ''
      if (result.error.code !== REQUEST_ABORTED_CODE) {
        showError(result.error, () => void save())
      }
      return
    }
    const wasCreate = editingId == null
    resetForm()
    await loadAfterMutation(wasCreate ? 'Черновик акции создан.' : 'Изменения сохранены.')
    setMutationState(false)
  }

  async function refreshAfterLifecycleStale(error: ApiErrorInfo) {
    refs.status.textContent = ''
    const refresh = await load(true)
    if (disposed) return
    if (!refresh.ok) {
      if (refresh.error?.code === REQUEST_ABORTED_CODE) return
      refs.status.textContent = presentApiError(error, { isDebug, scope: 'venue' }).message
      if (refresh.error) {
        showError(refresh.error, () => void refreshAfterLifecycleStale(error))
      } else {
        showError(error, () => void refreshAfterLifecycleStale(error))
      }
      return
    }
    showError(error, () => void refreshAfterLifecycleStale(error))
  }

  async function changeStatus(
    promotion: VenuePromotionDto,
    status: 'ACTIVE' | 'PAUSED',
    button: HTMLButtonElement
  ) {
    if (mutationPending) return
    setMutationState(true)
    refs.status.textContent = ''
    button.textContent = status === 'ACTIVE' ? 'Публикуем...' : 'Приостанавливаем...'
    hideError()
    mutationAbort?.abort()
    const controller = new AbortController()
    mutationAbort = controller
    const result = await venueSetPromotionStatus(
      backendUrl,
      venueId,
      promotion.id,
      { status },
      deps,
      controller.signal
    )
    if (disposed || mutationAbort !== controller) return
    mutationAbort = null
    if (!result.ok) {
      if (result.error.code === ApiErrorCodes.PROMOTION_LIFECYCLE_STALE) {
        await refreshAfterLifecycleStale(result.error)
        setMutationState(false)
        renderList()
        return
      }
      setMutationState(false)
      if (result.error.code !== REQUEST_ABORTED_CODE) {
        showError(result.error, () => void changeStatus(promotion, status, button))
      }
      renderList()
      return
    }
    await loadAfterMutation(status === 'ACTIVE' ? 'Акция опубликована.' : 'Акция приостановлена.')
    setMutationState(false)
  }

  async function archive(promotion: VenuePromotionDto, button: HTMLButtonElement) {
    if (mutationPending || !window.confirm(`Архивировать акцию «${promotion.title}»?`)) return
    setMutationState(true)
    refs.status.textContent = ''
    button.textContent = 'Архивируем...'
    hideError()
    mutationAbort?.abort()
    const controller = new AbortController()
    mutationAbort = controller
    const result = await venueArchivePromotion(backendUrl, venueId, promotion.id, deps, controller.signal)
    if (disposed || mutationAbort !== controller) return
    mutationAbort = null
    if (!result.ok) {
      if (result.error.code === ApiErrorCodes.PROMOTION_LIFECYCLE_STALE) {
        await refreshAfterLifecycleStale(result.error)
        setMutationState(false)
        renderList()
        return
      }
      setMutationState(false)
      if (result.error.code !== REQUEST_ABORTED_CODE) {
        showError(result.error, () => void archive(promotion, button))
      }
      renderList()
      return
    }
    if (editingPromotion?.id === promotion.id) resetForm()
    await loadAfterMutation('Акция архивирована.')
    setMutationState(false)
  }

  async function loadAfterMutation(successMessage: string) {
    const refresh = await load(true)
    if (!refresh.ok) return
    refs.status.textContent = successMessage
  }

  const disposables = [
    on(refs.currentTab, 'click', () => selectTab('current')),
    on(refs.archivedTab, 'click', () => selectTab('archived')),
    on(refs.currentTab, 'keydown', handleTabKeydown),
    on(refs.archivedTab, 'keydown', handleTabKeydown),
    on(refs.createButton, 'click', openCreateForm),
    on(refs.cancelButton, 'click', resetForm),
    on(refs.saveButton, 'click', () => void save()),
    on(refs.templateTypeSelect, 'change', syncTemplateFields),
    on(refs.endModeSelect, 'change', syncPeriodFields),
    on(refs.addWindowButton, 'click', () => {
      weekdayWindows.push({ ...DEFAULT_WEEKDAY_WINDOW })
      renderWeekdayWindows()
    }),
    on(refs.targetTypeSelect, 'change', () => renderTargetOptions(null)),
    on(refs.targetValueSelect, 'change', renderRuleSummary),
    on(refs.discountPercentInput, 'input', renderRuleSummary),
    on(refs.rewardModeSelect, 'change', syncRewardFields),
    on(refs.fixedRewardSelect, 'change', renderRuleSummary),
    on(refs.rewardAllowlist, 'change', renderRuleSummary)
  ]

  if (canManage) {
    disposables.push(mountPromotionCompatibility(refs.formCard, backendUrl, venueId, access.role === 'OWNER', deps))
  }
  selectTab('current')
  const recheckOnVisible = () => {
    if (document.visibilityState === 'visible') recheckPromotionTime()
  }
  document.addEventListener('visibilitychange', recheckOnVisible)
  window.addEventListener('focus', recheckPromotionTime)
  window.addEventListener('pageshow', recheckPromotionTime)
  void load()

  return () => {
    disposed = true
    window.clearTimeout(boundaryTimer)
    document.removeEventListener('visibilitychange', recheckOnVisible)
    window.removeEventListener('focus', recheckPromotionTime)
    window.removeEventListener('pageshow', recheckPromotionTime)
    loadAbort?.abort()
    mutationAbort?.abort()
    cardDisposables.splice(0).forEach((dispose) => dispose())
    dynamicFormDisposables.splice(0).forEach((dispose) => dispose())
    disposables.forEach((dispose) => dispose())
  }
}
