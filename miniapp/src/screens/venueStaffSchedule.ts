import './venueStaffSchedule.css'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import type { ShiftTarget } from './venueTimesheet'
import { dutyTime, isShiftManager } from '../shared/api/venueDuty'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  venueBatchStaffScheduleShifts,
  venueCancelStaffScheduleShift,
  venueGetMyStaffSchedule,
  venueGetStaffProfiles,
  venueGetStaffSchedule,
  venueRestoreStaffScheduleShift,
  venueUpdateStaffScheduleShift
} from '../shared/api/venueApi'
import type {
  VenueAccessDto,
  VenueStaffProfileDto,
  VenueStaffProfileSubtype,
  VenueStaffScheduleAdminShiftDto,
  VenueStaffScheduleBatchAssignmentRequest,
  VenueStaffScheduleBatchOperation,
  VenueStaffScheduleColleagueDto,
  VenueStaffScheduleComputedStatus,
  VenueStaffScheduleConfirmationState,
  VenueStaffScheduleEffectiveHoursDto,
  VenueStaffScheduleOwnShiftDto
} from '../shared/api/venueDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { showToast } from '../shared/ui/toast'

export type ScheduleNavigation = {
  openAssignment: (staffProfileId: number, version: string) => void
  updateDuty: (duty: VenueAccessDto['duty'], recovering?: boolean) => void
  applyRoute: () => void
  back: () => boolean
  guard: (url?: string) => boolean
  hasUnsavedChanges: () => boolean
  isSaving: () => boolean
}

export type VenueStaffScheduleOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  viewerUserId?: number
  onOpenStaffModuleSettings?: () => void
  onOpenProfile?: (staffProfileId: number, target: ShiftTarget) => void
  onShiftAction?: (action: 'records' | 'access', target: ShiftTarget) => void
  onPlanSaved?: () => void
  setNavigation?: (controller: ScheduleNavigation) => void
  navigatePanel?: (hash: string, replace?: boolean) => void
  onDraftChange?: () => void
}

type AdminFormRefs = {
  addButton: HTMLButtonElement
  formCard: HTMLElement
  formTitle: HTMLHeadingElement
  profileField: HTMLElement
  profileSelect: HTMLSelectElement
  bulkControls: HTMLElement
  profileSearch: HTMLInputElement
  profileOptions: HTMLDivElement
  selectedAssignments: HTMLDivElement
  individualTimeButton: HTMLButtonElement
  applyCommonTimeButton: HTMLButtonElement
  dateInput: HTMLInputElement
  startInput: HTMLInputElement
  endInput: HTMLInputElement
  effectiveHoursStatus: HTMLParagraphElement
  manualTimeButton: HTMLButtonElement
  applyHoursButton: HTMLButtonElement
  overnightHint: HTMLParagraphElement
  presets: HTMLDivElement
  timing: HTMLDivElement
  draftError: HTMLParagraphElement
  previewButton: HTMLButtonElement
  closeFormButton: HTMLButtonElement
  confirmationCard: HTMLElement
  confirmationTitle: HTMLHeadingElement
  confirmationSummary: HTMLDivElement
  confirmButton: HTMLButtonElement
  closeConfirmationButton: HTMLButtonElement
}

type ScheduleRefs = {
  header: HTMLElement
  dates: HTMLDivElement
  search: HTMLInputElement
  title: HTMLHeadingElement
  weekLabel: HTMLSpanElement
  previousButton: HTMLButtonElement
  currentButton: HTMLButtonElement
  nextButton: HTMLButtonElement
  refreshButton: HTMLButtonElement
  timezoneCopy: HTMLParagraphElement
  status: HTMLParagraphElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
  list: HTMLDivElement
  admin: AdminFormRefs | null
}

type ShiftDraft = {
  staffProfileId: number
  shiftDate: string
  startsAt: string
  endsAt: string
}

type ShiftTimeSource = 'AUTO' | 'MANUAL'
type EffectiveHoursLookupState = 'LOADING' | 'ERROR'

type BulkAssignmentDraft = {
  staffProfileId: number
  startsAt: string
  endsAt: string
  timeSource: 'COMMON' | 'MANUAL' | 'RESTORE_SAVED'
  operation: VenueStaffScheduleBatchOperation | null
  existingShift: VenueStaffScheduleAdminShiftDto | null
  conflict: string | null
}

type PendingConfirmation =
  | { kind: 'batch'; assignments: VenueStaffScheduleBatchAssignmentRequest[] }
  | { kind: 'update'; shift: VenueStaffScheduleAdminShiftDto; draft: ShiftDraft }
  | { kind: 'restore'; shift: VenueStaffScheduleAdminShiftDto; draft: ShiftDraft }
  | { kind: 'cancel'; shift: VenueStaffScheduleAdminShiftDto }

type ScheduleReadback = {
  date: string
  reply: VenueStaffScheduleAdminShiftDto[] | null
  expected: ShiftDraft[]
  action: string
}

const STALE_COPY = 'График изменился. Обновите данные и повторите действие.'
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_BATCH_ASSIGNMENTS = 50

function buildApiDeps(isDebug: boolean) {
  return { isDebug, getAccessToken, clearSession }
}

function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return date
}

function toIsoDate(date: Date): string {
  return [
    String(date.getUTCFullYear()).padStart(4, '0'),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0')
  ].join('-')
}

function addIsoDays(value: string, days: number): string {
  const date = parseIsoDate(value)
  if (!date) return value
  return toIsoDate(new Date(date.getTime() + days * DAY_MS))
}

function startOfIsoWeek(value: string): string {
  const date = parseIsoDate(value)
  if (!date) return value
  const weekday = date.getUTCDay() || 7
  return addIsoDays(value, 1 - weekday)
}

function bootstrapUtcDate(): string {
  const now = new Date()
  return toIsoDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())))
}

function formatDate(value: string, withWeekday = false): string {
  const date = parseIsoDate(value)
  if (!date) return value
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    ...(withWeekday ? { weekday: 'short' as const } : {}),
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(date)
}

function formatWeekRange(from: string): string {
  return `${formatDate(from).slice(0, 5)} — ${formatDate(addIsoDays(from, 6))}`
}

function shortDate(value: string): string {
  const date = parseIsoDate(value)
  return date ? date.toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'short' }).replace(/\.$/, '') : value
}

function formatProfileSubtype(subtype: VenueStaffProfileSubtype): string {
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

function profileRoleLabel(profile: Pick<VenueStaffProfileDto, 'roleLabel' | 'subtype'>): string {
  return profile.roleLabel?.trim() || formatProfileSubtype(profile.subtype)
}

function profileLinkageLabel(profile: Pick<VenueStaffProfileDto, 'linkageClass'>): string {
  return profile.linkageClass === 'DISPLAY_ONLY' ? 'без привязки' : 'привязан к сотруднику'
}

function shiftRoleLabel(
  shift: Pick<VenueStaffScheduleAdminShiftDto, 'roleLabel' | 'subtype'> | VenueStaffScheduleColleagueDto
): string {
  return shift.roleLabel?.trim() || formatProfileSubtype(shift.subtype)
}

function statusLabel(status: VenueStaffScheduleComputedStatus | null | undefined): string {
  switch (status?.toLowerCase()) {
    case 'scheduled':
      return 'Запланирована'
    case 'active':
      return 'По плану сейчас'
    case 'completed':
      return 'Завершена'
    case 'canceled':
      return 'Отменена'
    default:
      return 'Статус недоступен'
  }
}

function statusTone(status: VenueStaffScheduleComputedStatus | null | undefined): string {
  switch (status?.toLowerCase()) {
    case 'active':
      return 'active'
    case 'completed':
      return 'completed'
    case 'canceled':
      return 'canceled'
    case 'scheduled':
      return 'scheduled'
    default:
      return 'warning'
  }
}

function formatInterval(startsAt: string, endsAt: string, endsNextDay: boolean): string {
  return `${startsAt}–${endsAt}${endsNextDay ? ', следующий день' : ''}`
}

function endsNextDay(startsAt: string, endsAt: string): boolean {
  return Boolean(startsAt && endsAt && endsAt <= startsAt)
}

type ScheduleInterval = Pick<ShiftDraft, 'shiftDate' | 'startsAt' | 'endsAt'> & {
  opensWindow?: boolean | null
  lateAssignmentAt?: string | null
  startsAtInstant?: string | null
  endsAtInstant?: string | null
}

// Only an unambiguous venue-local interval can be previewed. The server resolves offsets on save.
function intervalPreview(plan: ScheduleInterval, zone: string) {
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
  })
  const civil = (ms: number) => {
    const parts = Object.fromEntries(clock.formatToParts(ms).map(p => [p.type, p.value]))
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
  }
  const instant = (value: string, server?: string | null) => {
    if (server) return Date.parse(server)
    const wall = Date.parse(value + 'Z')
    if (!Number.isFinite(wall)) return NaN
    const matches = new Set<number>()
    for (const probe of [wall - DAY_MS, wall + DAY_MS]) {
      const offset = Date.parse(civil(probe) + 'Z') - probe
      if (civil(wall - offset) === value) matches.add(wall - offset)
    }
    return matches.size === 1 ? [...matches][0] : NaN
  }
  const endDay = endsNextDay(plan.startsAt, plan.endsAt) ? addIsoDays(plan.shiftDate, 1) : plan.shiftDate
  const start = instant(plan.shiftDate + 'T' + plan.startsAt, plan.startsAtInstant)
  const end = instant(endDay + 'T' + plan.endsAt, plan.endsAtInstant)
  const minutes = Math.round((end - start) / 60_000)
  const duration = minutes > 0 && minutes <= 1440
    ? [minutes >= 60 ? Math.floor(minutes / 60) + ' ч' : '', minutes % 60 ? (minutes % 60) + ' мин' : ''].filter(Boolean).join(' ')
    : ''
  return { start, end, civil, duration }
}

function accessWindow(plan: ScheduleInterval, zone: string, before: number, after: number): string {
  const { start, end, civil } = intervalPreview(plan, zone)
  if (!(end > start)) return 'Уточните время смены с учётом перевода часов.'
  const buffered = start - before * 60_000
  const from = civil(plan.lateAssignmentAt ? Math.max(buffered, Date.parse(plan.lateAssignmentAt)) : buffered)
  const to = civil(end + after * 60_000)
  if (from.startsWith(plan.shiftDate) && to.startsWith(plan.shiftDate)) return from.slice(11) + '–' + to.slice(11)
  const label = (date: string) => formatDate(date.slice(0, 10)).slice(0, 5) + ' ' + date.slice(11)
  return label(from) + ' — ' + label(to)
}

function renderField(labelText: string, control: HTMLElement, help?: string): HTMLElement {
  const field = el('label', { className: 'venue-schedule-field' })
  field.appendChild(el('span', { className: 'field-label', text: labelText }))
  field.appendChild(control)
  if (help) field.appendChild(el('span', { className: 'field-help', text: help }))
  return field
}

function renderErrorActions(container: HTMLElement, actions: ApiErrorAction[]) {
  container.replaceChildren()
  actions.forEach((action) => {
    const button = el('button', {
      className: action.kind === 'secondary' ? 'button-secondary' : '',
      text: action.label
    }) as HTMLButtonElement
    button.addEventListener('click', action.onClick)
    container.appendChild(button)
  })
}

function buildScheduleDom(root: HTMLDivElement, canManage: boolean): ScheduleRefs {
  const wrapper = el('div', { className: 'venue-staff-schedule' })
  const header = el('section', { className: 'card venue-schedule-header' })
  const headingRow = el('div', { className: 'venue-schedule-heading-row' })
  const title = el('h2') as HTMLHeadingElement
  const admin: AdminFormRefs | null = canManage ? buildAdminDom() : null
  append(headingRow, title)
  if (admin) headingRow.appendChild(admin.addButton)

  const weekNavigation = el('div', { className: 'venue-schedule-week-navigation' })
  const previousButton = el('button', {
    className: 'button-secondary button-small',
    text: '‹'
  }) as HTMLButtonElement
  const weekLabel = el('span', { className: 'venue-schedule-week-label' }) as HTMLSpanElement
  const nextButton = el('button', {
    className: 'button-secondary button-small',
    text: '›'
  }) as HTMLButtonElement
  const currentButton = el('button', {
    className: 'button-tertiary button-small',
    text: 'Текущая неделя'
  }) as HTMLButtonElement
  previousButton.setAttribute('aria-label', 'Предыдущая неделя')
  nextButton.setAttribute('aria-label', 'Следующая неделя')
  currentButton.classList.add('venue-schedule-current-week')
  currentButton.hidden = true
  append(weekNavigation, previousButton, weekLabel, nextButton)
  const dates = el('div', { className: 'venue-schedule-dates' })
  dates.setAttribute('role', 'group')
  dates.setAttribute('aria-label', 'Дни недели')
  const search = el('input', { className: 'venue-input venue-schedule-search' })
  search.type = 'search'
  search.placeholder = 'Найти в графике по имени'
  search.setAttribute('aria-label', search.placeholder)
  search.hidden = true
  const refreshButton = el('button', { className: 'button-tertiary button-small venue-schedule-refresh', text: 'Обновить' }) as HTMLButtonElement

  const timezoneCopy = el('p', {
    className: 'venue-order-sub venue-schedule-timezone',
    text: 'Часовой пояс заведения загружается…'
  }) as HTMLParagraphElement
  const footer = el('div', { className: 'venue-schedule-calendar-tools' })
  append(footer, timezoneCopy, currentButton, refreshButton)
  append(header, headingRow, weekNavigation, dates, footer, search)

  const status = el('p', { className: 'status venue-schedule-status' }) as HTMLParagraphElement
  status.setAttribute('aria-live', 'polite')
  const error = el('div', { className: 'error-card venue-schedule-error' }) as HTMLDivElement
  error.setAttribute('role', 'alert')
  error.hidden = true
  const errorTitle = el('h3') as HTMLHeadingElement
  const errorMessage = el('p') as HTMLParagraphElement
  const errorActions = el('div', { className: 'error-actions' }) as HTMLDivElement
  const errorDetails = el('div') as HTMLDivElement
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  const list = el('div', { className: 'venue-schedule-week' }) as HTMLDivElement
  append(wrapper, header, status, error)
  if (admin) append(wrapper, admin.formCard, admin.confirmationCard)
  wrapper.appendChild(list)
  root.replaceChildren(wrapper)

  return {
    header,
    dates,
    search,
    title,
    weekLabel,
    previousButton,
    currentButton,
    nextButton,
    refreshButton,
    timezoneCopy,
    status,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails,
    list,
    admin
  }
}

function buildAdminDom(): AdminFormRefs {
  const addButton = el('button', { className: 'button-small', text: 'Назначить' })
  addButton.setAttribute('aria-label', 'Добавить смену')

  const formCard = el('section', { className: 'card venue-schedule-form' })
  formCard.hidden = true
  const formTitle = el('h3', { text: 'Новая смена' }) as HTMLHeadingElement
  formTitle.tabIndex = -1
  const profileSelect = document.createElement('select')
  profileSelect.className = 'venue-select'
  const profileField = renderField('Сотрудник', profileSelect)
  const dateInput = document.createElement('input')
  dateInput.className = 'venue-input'
  dateInput.type = 'date'
  dateInput.required = true
  dateInput.setAttribute('aria-label', 'Дата начала')
  const startInput = document.createElement('input')
  startInput.className = 'venue-input'
  startInput.type = 'time'
  startInput.required = true
  const endInput = document.createElement('input')
  endInput.className = 'venue-input'
  endInput.type = 'time'
  endInput.required = true
  const formGrid = el('div', { className: 'venue-schedule-form-grid' })
  append(
    formGrid,
    profileField,
    renderField('Дата начала', dateInput),
    renderField('Начало', startInput),
    renderField('Окончание', endInput)
  )
  const effectiveHoursStatus = el('p', {
    className: 'venue-order-sub venue-schedule-effective-hours',
    text: ''
  }) as HTMLParagraphElement
  effectiveHoursStatus.setAttribute('aria-live', 'polite')
  const manualTimeButton = el('button', {
    className: 'button-tertiary button-small',
    text: 'Указать время вручную'
  }) as HTMLButtonElement
  manualTimeButton.hidden = true
  const applyHoursButton = el('button', {
    className: 'button-tertiary button-small',
    text: 'Заполнить по часам заведения'
  }) as HTMLButtonElement
  applyHoursButton.hidden = true
  const effectiveHoursActions = el('div', { className: 'venue-profile-form-actions' })
  append(effectiveHoursActions, manualTimeButton, applyHoursButton)
  const overnightHint = el('p', {
    className: 'venue-order-sub venue-schedule-overnight-hint',
    text: 'Если окончание не позже начала, смена завершится на следующий день.'
  }) as HTMLParagraphElement
  const bulkControls = el('div', { className: 'venue-schedule-bulk-controls' })
  const presets = el('div', { className: 'venue-schedule-presets' })
  const timing = el('div', { className: 'venue-schedule-timing' })
  timing.setAttribute('aria-live', 'polite')
  const draftError = el('p', { className: 'venue-schedule-row-warning' })
  draftError.tabIndex = -1
  draftError.setAttribute('role', 'alert')
  draftError.hidden = true
  const profileOptionsTitle = el('h4', { text: 'Сотрудники' })
  const profileSearch = el('input', { className: 'venue-input' })
  profileSearch.type = 'search'
  profileSearch.placeholder = 'Имя или должность'
  profileSearch.setAttribute('aria-label', 'Поиск сотрудника')
  profileSearch.hidden = true
  const profileOptions = el('div', {
    className: 'venue-schedule-profile-options'
  }) as HTMLDivElement
  profileOptions.setAttribute('role', 'group')
  profileOptions.setAttribute('aria-label', 'Выбор сотрудников')
  const individualTimeButton = el('button', { className: 'button-tertiary button-small', text: 'Настроить время отдельно' }) as HTMLButtonElement
  const applyCommonTimeButton = el('button', {
    className: 'button-tertiary button-small',
    text: 'Применить общее время всем'
  }) as HTMLButtonElement
  const selectedAssignments = el('div', {
    className: 'venue-schedule-selected-assignments'
  }) as HTMLDivElement
  selectedAssignments.setAttribute('aria-live', 'polite')
  append(
    bulkControls,
    profileOptionsTitle,
    profileSearch,
    profileOptions,
    individualTimeButton,
    applyCommonTimeButton,
    selectedAssignments
  )
  const previewButton = el('button', { text: 'Проверить смену' }) as HTMLButtonElement
  const closeFormButton = el('button', {
    className: 'button-secondary',
    text: 'Закрыть'
  }) as HTMLButtonElement
  const formActions = el('div', { className: 'venue-profile-form-actions venue-schedule-actions' })
  append(formActions, previewButton, closeFormButton)
  append(
    formCard,
    formTitle,
    bulkControls,
    formGrid,
    presets,
    timing,
    effectiveHoursStatus,
    effectiveHoursActions,
    overnightHint,
    draftError,
    formActions
  )

  const confirmationCard = el('section', { className: 'card venue-schedule-confirmation' })
  confirmationCard.hidden = true
  const confirmationTitle = el('h3') as HTMLHeadingElement
  confirmationTitle.tabIndex = -1
  const confirmationSummary = el('div', { className: 'venue-schedule-confirmation-summary' }) as HTMLDivElement
  const confirmButton = el('button', { text: 'Подтвердить' }) as HTMLButtonElement
  const closeConfirmationButton = el('button', {
    className: 'button-secondary',
    text: 'Вернуться'
  }) as HTMLButtonElement
  const confirmationActions = el('div', { className: 'venue-profile-form-actions venue-schedule-actions' })
  append(confirmationActions, confirmButton, closeConfirmationButton)
  append(confirmationCard, confirmationTitle,
    el('p', { className: 'venue-order-sub', text: 'Проверьте данные. Изменения ещё не сохранены.' }),
    confirmationSummary, confirmationActions)

  return {
    addButton,
    formCard,
    formTitle,
    profileField,
    profileSelect,
    bulkControls,
    profileSearch,
    profileOptions,
    selectedAssignments,
    individualTimeButton,
    applyCommonTimeButton,
    dateInput,
    startInput,
    endInput,
    effectiveHoursStatus,
    manualTimeButton,
    applyHoursButton,
    overnightHint,
    presets,
    timing,
    draftError,
    previewButton,
    closeFormButton,
    confirmationCard,
    confirmationTitle,
    confirmationSummary,
    confirmButton,
    closeConfirmationButton
  }
}

function warningAllows(shift: VenueStaffScheduleAdminShiftDto, action: string): boolean {
  return shift.warning?.allowedActions.some((item) => item.toUpperCase() === action) === true
}

const restoreUnavailable = 'Восстановление недоступно. Проверьте табель или выберите другую дату.'

function canceledConflictCopy(error: ApiErrorInfo): string {
  const details = error.details as { canRestore?: boolean; restrictionReason?: unknown } | null
  if (details?.canRestore === true) return 'Обновите график и выберите «Восстановить» у отменённой смены.'
  return typeof details?.restrictionReason === 'string' && details.restrictionReason.trim()
    ? details.restrictionReason.trim()
    : restoreUnavailable
}

function canEditShift(shift: VenueStaffScheduleAdminShiftDto): boolean {
  if (shift.canEdit != null) return shift.canEdit === true
  if (shift.warning) return warningAllows(shift, 'UPDATE') || warningAllows(shift, 'REPAIR')
  return (
    shift.computedStatus?.toLowerCase() === 'scheduled' &&
    shift.storedStatus.toLowerCase() === 'scheduled' &&
    !shift.isGuestVisible &&
    !shift.manuallyMarkedActive
  )
}

function canCancelShift(shift: VenueStaffScheduleAdminShiftDto): boolean {
  if (shift.warning) return warningAllows(shift, 'CANCEL')
  const status = shift.computedStatus?.toLowerCase()
  return (status === 'scheduled' || status === 'active') && Boolean(shift.cancelConfirmationState)
}

function canRestoreShift(shift: VenueStaffScheduleAdminShiftDto): boolean {
  return (
    shift.restoreAllowed &&
    (shift.computedStatus?.toLowerCase() === 'canceled' ||
      shift.storedStatus.toLowerCase() === 'canceled')
  )
}

function confirmationStateFor(shift: VenueStaffScheduleAdminShiftDto): VenueStaffScheduleConfirmationState | null {
  if (shift.cancelConfirmationState) return shift.cancelConfirmationState
  if (shift.warning && warningAllows(shift, 'CANCEL')) return 'INVALID_INTERVAL'
  switch (shift.computedStatus?.toLowerCase()) {
    case 'scheduled':
      return 'SCHEDULED'
    case 'active':
      return 'ACTIVE'
    default:
      return null
  }
}

function sameDraft(shift: VenueStaffScheduleAdminShiftDto, draft: ShiftDraft): boolean {
  return (
    shift.staffProfileId === draft.staffProfileId &&
    shift.shiftDate === draft.shiftDate &&
    shift.startsAt === draft.startsAt &&
    shift.endsAt === draft.endsAt
  )
}

export function renderVenueStaffScheduleScreen(options: VenueStaffScheduleOptions) {
  const { root, backendUrl, isDebug, venueId, access, onOpenStaffModuleSettings } = options
  if (!root) return () => undefined

  const restricted = access.role === 'MANAGER'
  if (access.teamScheduleModuleEnabled === false) {
    const card = el('section', { className: 'card venue-module-disabled' })
    append(
      card,
      el('h2', { text: access.role === 'STAFF' ? 'Мои смены' : 'График смен' }),
      el('p', {
        className: 'venue-order-sub',
        text: 'Карточки команды и график смен отключены. Сохранённые смены не удалены и снова появятся после включения модуля.'
      })
    )
    if (isShiftManager(access)) {
      card.appendChild(el('p', { text: 'В посменном режиме модуль может включить владелец.' }))
    } else if (access.permissions.includes('STAFF_MODULE_SETTINGS_MANAGE') && onOpenStaffModuleSettings) {
      const enableButton = el('button', {
        className: 'button-small button-secondary',
        text: 'Включить в настройках'
      }) as HTMLButtonElement
      enableButton.addEventListener('click', onOpenStaffModuleSettings)
      card.appendChild(enableButton)
    }
    root.replaceChildren(card)
    return () => root.replaceChildren()
  }

  const canManage = access.permissions.includes('STAFF_SCHEDULE_MANAGE')
  const canViewAll = access.permissions.includes('STAFF_SCHEDULE_VIEW')
  const canViewOwn = access.permissions.includes('STAFF_SCHEDULE_VIEW_OWN')
  const isStaffView = !canManage && !canViewAll && canViewOwn
  const refs = buildScheduleDom(root, canManage)
  const deps = buildApiDeps(isDebug)

  refs.title.textContent = isStaffView ? 'Мои смены' : 'График смен'
  if (restricted && canManage) {
    refs.timezoneCopy.after(el('p', {
      className: 'venue-order-sub',
      text: 'Вы можете менять график коллег. Чтобы назначить или изменить свою смену, обратитесь к владельцу или другому управляющему.'
    }))
  }

  let disposed = false
  let loadAbort: AbortController | null = null
  let mutationAbort: AbortController | null = null
  let effectiveHoursAbort: AbortController | null = null
  let effectiveHoursRequestDate: string | null = null
  let loadSeq = 0
  let mutationSeq = 0
  let effectiveHoursSeq = 0
  let weekStart = startOfIsoWeek(bootstrapUtcDate())
  let venueToday: string | null = null
  let timezone: string | null = null
  let selectedDate = ''
  let serverNow = NaN
  let venueName = access.venueName?.trim() || `Заведение #${venueId}`
  let profiles: VenueStaffProfileDto[] = []
  let adminShifts: VenueStaffScheduleAdminShiftDto[] = []
  let ownShifts: VenueStaffScheduleOwnShiftDto[] = []
  let editingShift: VenueStaffScheduleAdminShiftDto | null = null
  let restoringShift: VenueStaffScheduleAdminShiftDto | null = null
  let pendingConfirmation: PendingConfirmation | null = null
  let mutationPending = false
  let requestedProfile: { id: number; version: string } | null = null
  let pinnedProfile: number | null = null
  let scheduleDuty = access.duty
  let weekExplicitlyChanged = false
  let timeSource: ShiftTimeSource = 'AUTO'
  let individualTimes = false
  let editorVersion = 0
  let previewPending = false
  const individualDrafts = new Map<number, { startsAt: string; endsAt: string }>()
  const expandedDates = new Set<string>()
  let editorId: string | null = null
  let editorDirty = false
  let panel: 'week' | 'form' | 'confirm' = 'week'
  const resumeDraft = el('button', { className: 'button-secondary', text: 'Продолжить черновик смены' })
  resumeDraft.hidden = true
  const draftHint = el('p', { className: 'venue-order-sub', text: 'Черновик сохранён только в памяти этого экрана. При закрытии или перезагрузке окна он потеряется.' })
  draftHint.hidden = true
  refs.list.before(resumeDraft, draftHint)
  const bulkAssignments = new Map<number, BulkAssignmentDraft>()
  const effectiveHoursByDate = new Map<string, VenueStaffScheduleEffectiveHoursDto>()
  const effectiveHoursLookupStates = new Map<string, EffectiveHoursLookupState>()
  const shiftsByDate = new Map<string, VenueStaffScheduleAdminShiftDto[]>()

  const weekEnd = () => addIsoDays(weekStart, 6)

  const setStatus = (text: string) => {
    refs.status.textContent = text
    refs.status.classList.toggle('venue-schedule-current', text === 'График обновлён.')
  }

  const hideError = () => {
    refs.error.hidden = true
    refs.errorTitle.textContent = ''
    refs.errorMessage.textContent = ''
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

  const resetEditor = () => {
    pinnedProfile = null
    editorVersion += 1
    editorId = null
    editorDirty = false
    panel = 'week'
    refs.list.hidden = false
    refs.header.hidden = false
    if (refs.admin) refs.admin.addButton.hidden = false
    resumeDraft.hidden = true
    draftHint.hidden = true
    options.onDraftChange?.()
    previewPending = false
    individualTimes = false
    individualDrafts.clear()
    editingShift = null
    restoringShift = null
    pendingConfirmation = null
    bulkAssignments.clear()
    const admin = refs.admin
    if (!admin) return
    admin.formCard.hidden = true
    admin.confirmationCard.hidden = true
    admin.previewButton.disabled = false
    admin.confirmationTitle.textContent = ''
    admin.confirmationSummary.replaceChildren()
    admin.profileSelect.disabled = false
    admin.profileField.hidden = false
    admin.bulkControls.hidden = true
    admin.profileSearch.value = ''
    admin.draftError.hidden = true
    admin.timing.replaceChildren()
    admin.profileSelect.value = profiles[0] ? String(profiles[0].id) : ''
    admin.dateInput.disabled = false
    admin.startInput.disabled = false
    admin.dateInput.value = ''
    admin.startInput.value = ''
    admin.endInput.value = ''
    admin.effectiveHoursStatus.textContent = ''
    admin.manualTimeButton.hidden = true
    admin.applyHoursButton.hidden = true
    admin.overnightHint.textContent = 'Если окончание не позже начала, смена завершится на следующий день.'
    admin.applyCommonTimeButton.disabled = true
    admin.selectedAssignments.replaceChildren()
    timeSource = 'AUTO'
    renderProfileOptions()
  }

  const panelHash = (next: 'form' | 'confirm') => `#/shifts?panel=${next}&editor=${editorId}`
  const syncPanel = () => {
    const admin = refs.admin
    if (!admin) return
    refs.list.hidden = panel !== 'week'
    refs.header.hidden = panel !== 'week'
    admin.addButton.hidden = panel !== 'week'
    admin.formCard.hidden = panel !== 'form'
    admin.confirmationCard.hidden = panel !== 'confirm'
    resumeDraft.hidden = panel !== 'week' || !editorId
    draftHint.hidden = resumeDraft.hidden
    options.onDraftChange?.()
  }
  const showPanel = (next: 'form' | 'confirm') => {
    if (refs.admin && next === 'confirm') {
      refs.admin.confirmButton.disabled = false
      refs.admin.closeConfirmationButton.textContent = pendingConfirmation?.kind === 'cancel' ? 'Вернуться' : 'Вернуться к редактированию'
      refs.admin.closeConfirmationButton.setAttribute('aria-label', 'Вернуться')
    }
    if (!editorId) editorId = crypto.randomUUID()
    panel = next
    syncPanel()
    options.navigatePanel?.(panelHash(next))
  }
  const applyRoute = () => {
    const query = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
    const requested = query.get('panel')
    panel = editorId && query.get('editor') === editorId && (requested === 'form' || requested === 'confirm')
      ? requested === 'confirm' && !pendingConfirmation ? 'form' : requested
      : 'week'
    if (panel === 'week' && pendingConfirmation?.kind === 'cancel') resetEditor()
    if (requested && panel === 'week') options.navigatePanel?.('#/shifts', true)
    if (panel === 'form' && requested === 'confirm') options.navigatePanel?.(panelHash('form'), true)
    if (panel === 'form') hideError()
    if (panel !== 'confirm') {
      editorVersion += 1
      previewPending = false
      if (refs.admin) refs.admin.previewButton.disabled = false
    }
    syncPanel()
    if (panel !== 'week' && refs.admin) focusPanel(panel === 'form' ? refs.admin.formTitle : refs.admin.confirmationTitle)
  }
  const hasUnsavedChanges = () => Boolean(editorId && editorDirty)
  const discardEditor = () => {
    if (mutationPending) { showToast('Дождитесь результата сохранения смены'); return false }
    if (hasUnsavedChanges() && !window.confirm('Отменить изменения смены? Несохранённый черновик будет потерян.')) return false
    resetEditor()
    return true
  }
  const guard = (url?: string) => {
    if (mutationPending) { showToast('Дождитесь результата сохранения смены'); return false }
    if (url) {
      const next = new URL(url, window.location.href)
      if (next.search === window.location.search && /^#\/shifts(?:\?|$)/.test(next.hash)) return true
    }
    return discardEditor()
  }
  const back = () => {
    if (panel === 'week') return false
    if (mutationPending) { showToast('Дождитесь результата сохранения смены'); return true }
    // Every live panel was pushed from this screen. Native and on-screen Back use
    // the same history entries as browser Back; the draft stays in this instance.
    window.history.back()
    return true
  }

  const showStaleError = (error: ApiErrorInfo) => {
    resetEditor()
    options.navigatePanel?.('#/shifts', true)
    refs.error.dataset.severity = 'warn'
    refs.errorTitle.textContent = 'График изменился'
    refs.errorMessage.textContent = STALE_COPY
    renderErrorActions(refs.errorActions, [
      {
        label: 'Обновить график',
        kind: 'primary',
        onClick: () => void load()
      }
    ])
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  const showMutationError = (error: ApiErrorInfo) => {
    const denied = (error.details as { canRestore?: boolean } | null)?.canRestore === false
    if (restoringShift && (denied || error.code === ApiErrorCodes.STAFF_SHIFT_IMMUTABLE ||
        error.code === ApiErrorCodes.STAFF_SHIFT_STALE || error.code === ApiErrorCodes.STAFF_SHIFT_CONFIRMATION_STALE ||
        error.code === ApiErrorCodes.STAFF_SHIFT_TODAY_OVERRIDE || error.status === 403 || error.status === 404)) {
      const id = restoringShift.id
      const restrictionReason = denied ? canceledConflictCopy(error) : 'Обновите график и проверьте доступные действия.'
      adminShifts = adminShifts.map(shift => shift.id === id ? { ...shift, restoreAllowed: false, restrictionReason } : shift)
      resetEditor()
      options.navigatePanel?.('#/shifts', true)
      renderWeek()
    }
    if (
      error.code === ApiErrorCodes.STAFF_SHIFT_STALE ||
      error.code === ApiErrorCodes.STAFF_SHIFT_CONFIRMATION_STALE
    ) {
      showStaleError(error)
      return
    }
    const messages: Partial<Record<string, { title: string; message: string }>> = {
      DUTY_MANAGER_LIMIT: {
        title: 'Смену нельзя изменить',
        message: error.message?.trim() || 'Чтобы изменить свою смену, обратитесь к владельцу или другому управляющему.'
      },
      [ApiErrorCodes.STAFF_SHIFT_CANCELED_CONFLICT]: {
        title: 'Смена была отменена',
        message: canceledConflictCopy(error)
      },
      [ApiErrorCodes.STAFF_SHIFT_DATE_CONFLICT]: {
        title: 'Смена уже существует',
        message: 'У этого сотрудника уже есть смена с такой датой начала. Обновите график.'
      },
      [ApiErrorCodes.STAFF_SHIFT_TODAY_OVERRIDE]: {
        title: 'Изменение смены недоступно',
        message: 'Обновите график и проверьте запись в табеле сотрудника.'
      },
      [ApiErrorCodes.STAFF_SHIFT_INVALID_INTERVAL]: {
        title: 'Проверьте время смены',
        message: error.message?.trim() || 'Дата или время смены недоступны в часовом поясе заведения.'
      },
      [ApiErrorCodes.STAFF_SHIFT_IMMUTABLE]: {
        title: 'Смену нельзя изменить',
        message: (error.details as { status?: string } | null)?.status === 'CANCELED'
          ? canceledConflictCopy(error)
          : error.message?.trim() || 'Проверьте план смены и фактическое время в табеле.'
      }
    }
    const copy = error.code ? messages[error.code] : undefined
    if (refs.admin) refs.admin.confirmButton.disabled = true
    if (!copy) {
      showError(error, () => void load())
      return
    }
    refs.error.dataset.severity = 'warn'
    refs.errorTitle.textContent = copy.title
    refs.errorMessage.textContent = copy.message
    renderErrorActions(refs.errorActions, [
      { label: 'Обновить график', kind: 'primary', onClick: () => void load() }
    ])
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  const updateWeekControls = () => {
    refs.weekLabel.textContent = formatWeekRange(weekStart)
    refs.currentButton.hidden = !venueToday || weekStart === startOfIsoWeek(venueToday)
    if (!venueToday) {
      refs.previousButton.disabled = true
      refs.nextButton.disabled = true
      refs.currentButton.disabled = true
      return
    }
    const minDate = addIsoDays(venueToday, -30)
    const maxDate = addIsoDays(venueToday, 90)
    refs.previousButton.disabled = addIsoDays(weekStart, -1) < minDate
    refs.nextButton.disabled = addIsoDays(weekStart, 7) > maxDate
    refs.currentButton.disabled = weekStart === startOfIsoWeek(venueToday)
  }

  const sortedProfiles = () =>
    profiles.slice().sort((left, right) => left.displayName.localeCompare(right.displayName, 'ru'))

  const profileNameFor = (profileId: number): string =>
    profiles.find((profile) => profile.id === profileId)?.displayName || `Профиль #${profileId}`

  const windowCopy = (plan: ScheduleInterval & { staffProfileId: number }) => {
    const duty = scheduleDuty
    if (!duty || !timezone) return ''
    const profile = profiles.find(p => p.id === plan.staffProfileId)
    if (profile?.linkageClass === 'DISPLAY_ONLY') return 'Нет привязки к аккаунту. Смена не откроет доступ к работе.'
    if (duty.mode === 'FREE') return 'Свободный доступ · без привязки к смене.'
    if (isStaffView && duty.permanent) return 'Доступ к работе · Постоянный по роли'
    if (plan.opensWindow === false) return 'Эта смена не даёт отдельного окна доступа.'
    if (duty.beforeMinutes == null || duty.afterMinutes == null) return ''
    if (!isStaffView && profile?.linkageClass !== 'STAFF_LINKED') return ''
    const window = accessWindow(plan, timezone, duty.beforeMinutes, duty.afterMinutes)
    if (!plan.lateAssignmentAt) return 'Доступ по плану · ' + window
    return 'Доступ по смене · ' + window + '. Назначили ' + dutyTime(plan.lateAssignmentAt, timezone) +
      '. Доступ начинается не раньше назначения.'
  }

  const addWindow = (target: HTMLElement, plan: ScheduleInterval & { staffProfileId: number }) => {
    const message = windowCopy(plan)
    if (message) target.appendChild(el('p', { className: 'venue-order-sub venue-schedule-access', text: message }))
  }

  const invalidateBatchConfirmation = () => {
    if (pendingConfirmation?.kind === 'batch') pendingConfirmation = null
  }

  const existingShiftFor = (
    staffProfileId: number,
    date: string
  ): VenueStaffScheduleAdminShiftDto | null =>
    shiftsByDate.get(date)?.find((shift) => shift.staffProfileId === staffProfileId) ?? null

  const existingShiftConflictCopy = (shift: VenueStaffScheduleAdminShiftDto): string => {
    if (shift.warning?.message) return shift.warning.message
    switch ((shift.computedStatus ?? shift.storedStatus).toLowerCase()) {
      case 'scheduled':
        return 'Смена уже запланирована на эту дату.'
      case 'active':
        return 'Смена на эту дату уже идёт и не может быть назначена повторно.'
      case 'completed':
        return 'Смена на эту дату уже завершена и не может быть изменена.'
      default:
        return 'У сотрудника уже есть смена на эту дату.'
    }
  }

  const reconcileBulkAssignment = (assignment: BulkAssignmentDraft, resetChoice: boolean) => {
    const admin = refs.admin
    if (!admin) return
    const existing = existingShiftFor(assignment.staffProfileId, admin.dateInput.value)
    const previous = assignment.existingShift
    assignment.existingShift = existing
    if (!existing) {
      if (assignment.timeSource === 'RESTORE_SAVED') {
        assignment.startsAt = admin.startInput.value
        assignment.endsAt = admin.endInput.value
        assignment.timeSource = 'COMMON'
      }
      assignment.operation = 'CREATE'
      assignment.conflict = null
      return
    }

    const status = (existing.computedStatus ?? existing.storedStatus).toLowerCase()
    if (status === 'canceled') {
      if (resetChoice || previous?.id !== existing.id || previous.updatedAt !== existing.updatedAt || !existing.restoreAllowed) {
        assignment.startsAt = existing.startsAt
        assignment.endsAt = existing.endsAt
        assignment.timeSource = 'RESTORE_SAVED'
        assignment.operation = null
      } else if (assignment.operation !== 'RESTORE') {
        assignment.operation = null
      }
      assignment.conflict = existing.restoreAllowed
        ? null
        : existing.restrictionReason?.trim() || restoreUnavailable
      return
    }

    assignment.operation = null
    assignment.conflict = existingShiftConflictCopy(existing)
  }

  const reconcileBulkAssignments = (resetChoices: boolean) => {
    bulkAssignments.forEach((assignment) => reconcileBulkAssignment(assignment, resetChoices))
    invalidateBatchConfirmation()
    renderSelectedAssignments()
    renderProfileOptions()
  }

  const selectProfile = (staffProfileId: number, admin: AdminFormRefs) => {
    const assignment: BulkAssignmentDraft = {
      staffProfileId, startsAt: admin.startInput.value, endsAt: admin.endInput.value,
      timeSource: 'COMMON', operation: 'CREATE', existingShift: null, conflict: null
    }
    reconcileBulkAssignment(assignment, true)
    bulkAssignments.set(staffProfileId, assignment)
  }

  const renderProfileOptions = () => {
    const admin = refs.admin
    if (!admin) return
    admin.profileOptions.replaceChildren()
    if (!profiles.length) {
      admin.profileOptions.appendChild(
        el('p', { className: 'venue-empty', text: 'Нет доступных карточек сотрудников.' })
      )
      return
    }

    admin.profileSearch.hidden = profiles.length < 7
    const query = admin.profileSearch.value.trim().toLocaleLowerCase('ru')
    const choices = sortedProfiles().filter(profile => bulkAssignments.has(profile.id) ||
      (profile.displayName + ' ' + profileRoleLabel(profile)).toLocaleLowerCase('ru').includes(query))
    if (!choices.length) admin.profileOptions.appendChild(el('p', { className: 'venue-empty', text: 'Сотрудник не найден. Измените запрос.' }))
    if (pinnedProfile != null) choices.sort((a, b) => Number(b.id === pinnedProfile) - Number(a.id === pinnedProfile))
    choices.forEach((profile) => {
      const option = el('label', { className: 'venue-schedule-profile-option' })
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = bulkAssignments.has(profile.id)
      checkbox.disabled = !checkbox.checked && bulkAssignments.size >= MAX_BATCH_ASSIGNMENTS
      checkbox.setAttribute('aria-label', `Выбрать ${profile.displayName}`)
      const copy = el('span')
      append(copy, el('strong', { text: profile.displayName }),
        el('small', { text: profileRoleLabel(profile) + (profile.linkageClass === 'DISPLAY_ONLY' ? ' · без привязки' : '') }))
      checkbox.addEventListener('change', () => {
        hideError()
        if (checkbox.checked) {
          if (bulkAssignments.size >= MAX_BATCH_ASSIGNMENTS) {
            checkbox.checked = false
            showToast(`Можно выбрать не больше ${MAX_BATCH_ASSIGNMENTS} сотрудников`)
            return
          }
          selectProfile(profile.id, admin)
        } else {
          bulkAssignments.delete(profile.id)
        }
        invalidateBatchConfirmation()
        renderProfileOptions()
        renderSelectedAssignments()
        admin.profileOptions.querySelector<HTMLInputElement>(`[data-profile-id="${profile.id}"]`)?.focus({ preventScroll: true })
      })
      checkbox.dataset.profileId = String(profile.id)
      append(option, checkbox, copy)
      admin.profileOptions.appendChild(option)
    })
  }

  const preserveIndividualTimes = () => {
    bulkAssignments.forEach((assignment) => {
      if (assignment.timeSource === 'MANUAL') individualDrafts.set(assignment.staffProfileId, {
        startsAt: assignment.startsAt, endsAt: assignment.endsAt
      })
    })
  }

  const useCommonTimes = () => {
    const admin = refs.admin
    if (!admin) return
    preserveIndividualTimes()
    individualTimes = false
    bulkAssignments.forEach((assignment) => {
      if (assignment.timeSource === 'RESTORE_SAVED') return
      assignment.timeSource = 'COMMON'
      assignment.startsAt = admin.startInput.value
      assignment.endsAt = admin.endInput.value
    })
  }

  const renderSelectedAssignments = () => {
    const admin = refs.admin
    if (!admin) return
    if (!admin.bulkControls.hidden) {
      admin.previewButton.textContent = bulkAssignments.size === 1 ? 'Проверить смену' : 'Проверить смены'
    }
    if (bulkAssignments.size < 2 && individualTimes) {
      const remaining = Array.from(bulkAssignments.values())[0]
      if (remaining?.timeSource === 'MANUAL') {
        admin.startInput.value = remaining.startsAt
        admin.endInput.value = remaining.endsAt
        timeSource = 'MANUAL'
        updateOvernightHint()
        syncEffectiveHoursForForm(false)
      }
      useCommonTimes()
    }
    admin.individualTimeButton.hidden = bulkAssignments.size < 2
    admin.individualTimeButton.textContent = individualTimes ? 'Вернуться к общему времени' : 'Настроить время отдельно'
    admin.individualTimeButton.setAttribute('aria-expanded', String(individualTimes))
    admin.applyCommonTimeButton.hidden = !individualTimes || bulkAssignments.size < 2
    admin.applyCommonTimeButton.disabled = !admin.startInput.value || !admin.endInput.value
    admin.selectedAssignments.replaceChildren()
    updateOvernightHint()
    if (!bulkAssignments.size) return
    const assignments = Array.from(bulkAssignments.values()).sort((a, b) =>
      profileNameFor(a.staffProfileId).localeCompare(profileNameFor(b.staffProfileId), 'ru'))
    const common = assignments.filter((item) => item.operation === 'CREATE' && !individualTimes)
    if (common.length) {
      admin.selectedAssignments.appendChild(el('p', {
        className: 'venue-schedule-draft-summary',
        text: `${common.map((item) => profileNameFor(item.staffProfileId)).join(', ')} · ${formatInterval(admin.startInput.value, admin.endInput.value, endsNextDay(admin.startInput.value, admin.endInput.value))}`
      }))
    }
    assignments.forEach((assignment) => {
      const existing = assignment.existingShift
      const canceled = existing && (existing.computedStatus ?? existing.storedStatus).toLowerCase() === 'canceled'
      if (!individualTimes && assignment.operation === 'CREATE') return
      const name = profileNameFor(assignment.staffProfileId)
      const row = el('article', { className: 'venue-schedule-assignment' })
      const heading = el('div', { className: 'venue-schedule-assignment-heading' })
      const remove = el('button', { className: 'button-tertiary button-small', text: 'Убрать' }) as HTMLButtonElement
      remove.setAttribute('aria-label', `Убрать ${name}`)
      remove.addEventListener('click', () => {
        bulkAssignments.delete(assignment.staffProfileId)
        invalidateBatchConfirmation()
        renderProfileOptions()
        renderSelectedAssignments()
      })
      append(heading, el('strong', { text: name }), remove)
      row.appendChild(heading)
      if (canceled) {
        row.appendChild(el('p', {
          className: 'venue-schedule-assignment-warning',
          text: `Ранее отменена. Прежнее время: ${formatInterval(existing.startsAt, existing.endsAt, existing.endsNextDay)}.`
        }))
        if (existing.restoreAllowed && assignment.operation !== 'RESTORE') {
          const restore = el('button', { className: 'button-secondary button-small', text: 'Восстановить смену' }) as HTMLButtonElement
          restore.setAttribute('aria-label', `Восстановить ${name}`)
          restore.addEventListener('click', () => {
            assignment.operation = 'RESTORE'
            assignment.conflict = null
            invalidateBatchConfirmation()
            renderSelectedAssignments()
          })
          row.appendChild(restore)
        } else if (existing.restoreAllowed && assignment.operation === 'RESTORE') {
          row.appendChild(el('p', { className: 'venue-schedule-assignment-ready', text: `Будет восстановлена · ${formatInterval(assignment.startsAt, assignment.endsAt, endsNextDay(assignment.startsAt, assignment.endsAt))}` }))
          const savedTime = assignment.timeSource === 'RESTORE_SAVED'
          const chooseTime = el('button', { className: 'button-tertiary button-small', text: savedTime ? 'Использовать общее время' : 'Вернуть прежнее время' }) as HTMLButtonElement
          chooseTime.addEventListener('click', () => {
            assignment.timeSource = savedTime ? 'COMMON' : 'RESTORE_SAVED'
            assignment.startsAt = savedTime ? admin.startInput.value : existing.startsAt
            assignment.endsAt = savedTime ? admin.endInput.value : existing.endsAt
            individualDrafts.delete(assignment.staffProfileId)
            invalidateBatchConfirmation()
            renderSelectedAssignments()
          })
          row.appendChild(chooseTime)
        }
      }
      if (individualTimes && !assignment.conflict && assignment.operation) {
        const grid = el('div', { className: 'venue-schedule-assignment-time' })
        const start = document.createElement('input')
        const end = document.createElement('input')
        for (const input of [start, end]) { input.type = 'time'; input.className = 'venue-input'; input.required = true }
        start.value = assignment.startsAt
        end.value = assignment.endsAt
        const hint = el('p', { className: 'venue-schedule-assignment-hint' })
        const updateHint = () => { hint.textContent = formatInterval(start.value, end.value, endsNextDay(start.value, end.value)) }
        const update = () => {
          assignment.startsAt = start.value
          assignment.endsAt = end.value
          assignment.timeSource = 'MANUAL'
          individualDrafts.set(assignment.staffProfileId, { startsAt: start.value, endsAt: end.value })
          invalidateBatchConfirmation()
          updateHint()
        }
        start.addEventListener('input', update)
        end.addEventListener('input', update)
        updateHint()
        append(grid, renderField(`Начало — ${name}`, start), renderField(`Окончание — ${name}`, end))
        append(row, grid, hint)
      }
      if (assignment.conflict) row.appendChild(el('p', { className: 'venue-schedule-assignment-warning', text: assignment.conflict }))
      admin.selectedAssignments.appendChild(row)
    })
  }

  const toggleIndividualTimes = () => {
    if (individualTimes) useCommonTimes()
    else {
      individualTimes = true
      bulkAssignments.forEach((assignment) => {
        const saved = individualDrafts.get(assignment.staffProfileId)
        if (saved && assignment.timeSource !== 'RESTORE_SAVED') {
          Object.assign(assignment, saved, { timeSource: 'MANUAL' })
        }
      })
    }
    invalidateBatchConfirmation()
    renderSelectedAssignments()
  }

  const syncCommonAssignments = () => {
    const admin = refs.admin
    if (!admin || admin.bulkControls.hidden) return
    bulkAssignments.forEach((assignment) => {
      if (assignment.timeSource !== 'COMMON') return
      assignment.startsAt = admin.startInput.value
      assignment.endsAt = admin.endInput.value
    })
    invalidateBatchConfirmation()
    renderSelectedAssignments()
  }

  const storeShiftSnapshots = (
    from: string,
    to: string,
    shifts: VenueStaffScheduleAdminShiftDto[]
  ) => {
    let date = from
    while (date <= to) {
      shiftsByDate.set(
        date,
        shifts.filter((shift) => shift.shiftDate === date)
      )
      date = addIsoDays(date, 1)
    }
  }

  const populateProfiles = () => {
    const admin = refs.admin
    if (!admin) return
    const selected = admin.profileSelect.value
    admin.profileSelect.replaceChildren()
    sortedProfiles().forEach((profile) => {
      const linkage = profileLinkageLabel(profile)
      admin.profileSelect.appendChild(
        new Option(
          `${profile.displayName} · ${profileRoleLabel(profile)} · ${linkage}`,
          String(profile.id)
        )
      )
    })
    admin.profileSelect.value = Array.from(admin.profileSelect.options).some(
      (option) => option.value === selected
    )
      ? selected
      : admin.profileSelect.options[0]?.value ?? ''
    renderProfileOptions()
    renderSelectedAssignments()
  }

  const renderAdminShift = (shift: VenueStaffScheduleAdminShiftDto): HTMLElement => {
    const row = el('article', { className: 'venue-schedule-shift' })
    const main = el('div', { className: 'venue-schedule-shift-main' })
    const title = el('strong', { text: shift.displayName })
    const role = el('p', { className: 'venue-order-sub', text: shiftRoleLabel(shift) })
    const interval = el('p', {
      className: 'venue-schedule-interval',
      text: formatInterval(shift.startsAt, shift.endsAt, shift.endsNextDay)
    })
    const status = el('span', {
      className: 'venue-schedule-lifecycle',
      text: statusLabel(shift.computedStatus)
    })
    status.dataset.tone = statusTone(shift.computedStatus)
    append(main, title, role, interval, status)
    if (!shift.warning && shift.computedStatus && shift.computedStatus !== 'canceled') addWindow(main, shift)

    if (shift.warning) {
      const warning = el('p', {
        className: 'venue-schedule-row-warning',
        text: shift.warning.message || 'Интервал смены требует проверки.'
      })
      main.appendChild(warning)
    }
    const actions = el('div', { className: 'venue-schedule-shift-actions' })
    const editable = canManage && (!restricted || profiles.some(profile => profile.id === shift.staffProfileId))
    const blockedRestore = shift.computedStatus === 'canceled' && !canRestoreShift(shift)
    if (editable && !shift.warning && (shift.restrictionReason || blockedRestore)) {
      main.appendChild(el('p', { className: 'field-help', text: shift.restrictionReason || restoreUnavailable }))
    }
    if (editable && canRestoreShift(shift)) {
      const restoreButton = el('button', {
        className: 'button-secondary button-small',
        text: 'Восстановить'
      }) as HTMLButtonElement
      restoreButton.addEventListener('click', () => openRestoreForm(shift))
      actions.appendChild(restoreButton)
    }
    if (editable && (shift.canChangeEnd || canEditShift(shift))) {
      const editButton = el('button', {
        className: 'button-secondary button-small',
        text: shift.canChangeEnd ? 'Изменить окончание' : shift.warning ? 'Исправить' : 'Редактировать'
      }) as HTMLButtonElement
      editButton.addEventListener('click', () => openEditForm(shift))
      actions.appendChild(editButton)
    }
    if (editable && canCancelShift(shift)) {
      const cancelButton = el('button', {
        className: 'button-secondary button-small',
        text: 'Отменить'
      }) as HTMLButtonElement
      cancelButton.addEventListener('click', () => openCancelConfirmation(shift))
      actions.appendChild(cancelButton)
    }
    append(row, main)
    if (actions.childElementCount) row.appendChild(actions)
    return row
  }

  const renderColleague = (colleague: VenueStaffScheduleColleagueDto): HTMLElement => {
    const row = el('li', { className: 'venue-schedule-colleague' })
    const copy = `${colleague.displayName} · ${shiftRoleLabel(colleague)} · ${formatInterval(
      colleague.startsAt,
      colleague.endsAt,
      colleague.endsNextDay
    )} · ${statusLabel(colleague.computedStatus)}`
    row.textContent = copy
    return row
  }

  const renderOwnShift = (shift: VenueStaffScheduleOwnShiftDto): HTMLElement => {
    const row = el('article', { className: 'venue-schedule-shift venue-schedule-own-shift' })
    const interval = el('p', {
      className: 'venue-schedule-interval',
      text: formatInterval(shift.startsAt, shift.endsAt, shift.endsNextDay)
    })
    const status = el('span', {
      className: 'venue-schedule-lifecycle',
      text: statusLabel(shift.computedStatus)
    })
    status.dataset.tone = statusTone(shift.computedStatus)
    append(row, el('strong', { text: shift.displayName || 'Моя смена' }), interval, status)
    if (shift.computedStatus !== 'canceled') addWindow(row, shift)
    const colleaguesTitle = el('p', { className: 'venue-order-sub', text: 'Коллеги в этой смене' })
    row.appendChild(colleaguesTitle)
    if (shift.colleagues.length) {
      const colleagues = el('ul', { className: 'venue-schedule-colleagues' })
      shift.colleagues.forEach((colleague) => colleagues.appendChild(renderColleague(colleague)))
      row.appendChild(colleagues)
    } else {
      row.appendChild(
        el('p', {
          className: 'venue-empty',
          text: 'Коллег с пересекающейся сменой нет.'
        })
      )
    }
    return row
  }

  type CalendarShift = VenueStaffScheduleAdminShiftDto | VenueStaffScheduleOwnShiftDto

  const renderSingleSummary = (shift: CalendarShift, compact: HTMLElement, selected: boolean) => {
    const status = el('span', { className: 'venue-schedule-lifecycle', text: statusLabel(shift.computedStatus) })
    status.dataset.tone = statusTone(shift.computedStatus)
    const name = shift.displayName || (isStaffView ? 'Моя смена' : venueName)
    const initials = el('span', { className: 'venue-schedule-initials', text: name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toLocaleUpperCase('ru') })
    initials.setAttribute('aria-hidden', 'true')
    const interval = el('span', { className: 'venue-schedule-interval', text: formatInterval(shift.startsAt, shift.endsAt, shift.endsNextDay) })
    append(compact, initials, el('strong', { text: name }), status, interval)
    if (!shift.computedStatus || shift.computedStatus === 'canceled' || ('warning' in shift && shift.warning)) return
    if (selected && timezone) {
      const { start, end, duration, civil } = intervalPreview(shift, timezone)
      if (duration) compact.appendChild(el('small', { className: 'venue-schedule-duration', text: duration }))
      if (shift.computedStatus === 'active' && start <= serverNow && serverNow < end) {
        const progress = el('progress')
        progress.max = end - start
        progress.value = serverNow - start
        progress.setAttribute('aria-label', 'Прошло по плану')
        append(compact, progress, el('small', { className: 'venue-schedule-clock', text: civil(serverNow).slice(11) + ' · время при обновлении' }))
      }
    }
    if (compact.tagName !== 'BUTTON') addWindow(compact, shift)
  }

  const renderWeek = () => {
    if (!venueToday) return
    const rows: CalendarShift[] = isStaffView ? ownShifts : adminShifts
    const days = Array.from({ length: 7 }, (_, index) => addIsoDays(weekStart, index))
    const minDate = addIsoDays(venueToday, -30)
    const maxDate = addIsoDays(venueToday, 90)
    const query = refs.search.value.trim().toLocaleLowerCase('ru')
    const visible = query ? rows.filter(row => row.displayName?.toLocaleLowerCase('ru').includes(query)) : rows
    refs.search.hidden = isStaffView || (!refs.search.value && rows.length < 6)
    if (!days.includes(selectedDate) || selectedDate < minDate || selectedDate > maxDate) {
      selectedDate = days.includes(venueToday) ? venueToday : days.find(date => date >= minDate) ?? weekStart
    }
    refs.list.replaceChildren()
    refs.dates.replaceChildren()
    const more = el('div', { className: 'venue-schedule-more' })
    const available = el('div', { className: 'venue-schedule-available' })
    for (const [index, date] of days.entries()) {
      const selected = date === selectedDate
      const outside = date < minDate || date > maxDate
      const shifts = visible.filter(row => row.shiftDate === date)
      const weekday = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'][index]
      const picker = el('button', { className: 'venue-schedule-date' })
      picker.disabled = outside
      picker.setAttribute('aria-pressed', String(selected))
      if (date === venueToday) picker.setAttribute('aria-current', 'date')
      picker.setAttribute('aria-label', [weekday, formatDate(date), date === venueToday ? 'Сегодня' : '',
        outside ? 'За пределами доступного периода' : 'Смен ' + shifts.length].filter(Boolean).join(' · '))
      append(picker, el('span', { text: weekday }), el('b', { text: String(Number(date.slice(-2))) }))
      picker.classList.toggle('has-shifts', shifts.length > 0)
      picker.addEventListener('click', () => {
        selectedDate = date
        renderWeek()
        refs.dates.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
      })
      refs.dates.appendChild(picker)

      const day = el('section', { className: 'card venue-schedule-day' })
      day.dataset.date = date
      day.classList.toggle('venue-schedule-selected-day', selected)
      day.classList.toggle('venue-schedule-day-empty', !shifts.length)
      const dayHeading = el('div', { className: 'venue-schedule-day-heading' })
      const dayTitle = el('h3', { text: (date === venueToday ? 'Сегодня' : weekday) + ', ' + shortDate(date) })
      dayHeading.appendChild(dayTitle)
      if (canManage && date >= venueToday && !outside && !query) {
        const add = el('button', { className: 'button-tertiary button-small', text: selected || shifts.length ? '+ Смена' : '+ ' + shortDate(date) })
        add.setAttribute('aria-label', `Добавить смену на ${formatDate(date)}`)
        add.addEventListener('click', () => openCreateForm(date))
        if (!selected && !shifts.length) dayHeading.replaceChildren(add)
        else dayHeading.appendChild(add)
      }
      day.appendChild(dayHeading)
      if (!shifts.length) {
        if (selected || outside) {
          day.appendChild(el('p', { className: 'venue-empty', text: outside ? 'За пределами доступного периода.'
            : query ? 'На этот день совпадений нет.' : 'Смен нет.' }))
        } else if (!dayHeading.querySelector('button')) continue
        if (!selected) {
          available.appendChild(day)
          continue
        }
      } else {
        const compact = el('div', { className: 'venue-schedule-day-summary' })
        const only = shifts.length === 1 ? shifts[0] : null
        if (only) renderSingleSummary(only, compact, selected)
        else {
          const buckets = new Map<string, number>()
          shifts.forEach(shift => {
            const status = shift.computedStatus?.toLowerCase() ?? 'unknown'
            buckets.set(status, (buckets.get(status) ?? 0) + 1)
          })
          const labels: Record<string, string> = { scheduled: 'Запланировано', active: 'Сейчас идут', completed: 'Завершено', canceled: 'Отменено' }
          compact.textContent = 'Смены — ' + [...buckets].map(([status, count]) => `${labels[status] ?? 'Статус недоступен'}: ${count}`).join(' · ')
        }
        const toggle = el('button', { className: 'button-tertiary button-small venue-schedule-details' })
        const body = el('div', { className: 'venue-schedule-day-body' })
        body.id = `schedule-${venueId}-${date}`
        toggle.setAttribute('aria-controls', body.id)
        const people = el('div', { className: 'venue-schedule-people' })
        const update = () => {
          const expanded = expandedDates.has(date)
          compact.hidden = !!only && expanded
          toggle.textContent = expanded ? 'Свернуть' : only ? 'Подробности смены' : 'Развернуть'
          toggle.setAttribute('aria-label', expanded ? 'Свернуть' : 'Развернуть')
          toggle.setAttribute('aria-expanded', String(expanded))
          people.hidden = expanded || !people.childElementCount
          body.hidden = !expanded
        }
        toggle.addEventListener('click', () => {
          if (expandedDates.has(date)) expandedDates.delete(date)
          else expandedDates.add(date)
          update()
          toggle.focus({ preventScroll: true })
        })
        for (const shift of shifts) {
          const row = isStaffView ? renderOwnShift(shift as VenueStaffScheduleOwnShiftDto)
            : renderAdminShift(shift as VenueStaffScheduleAdminShiftDto)
          body.appendChild(row)
          if (!selected || only) continue
          const button = el('button', { className: 'venue-schedule-person button-tertiary' })
          renderSingleSummary(shift, button, false)
          button.setAttribute('aria-controls', body.id)
          button.addEventListener('click', () => {
            expandedDates.add(date)
            update()
            row.tabIndex = -1
            focusPanel(row)
          })
          people.appendChild(button)
        }
        update()
        append(day, compact, people, toggle, body)
      }
      if (selected) refs.list.appendChild(day)
      else more.appendChild(day)
    }
    if (more.childElementCount) {
      more.prepend(el('h3', { text: 'Ещё на неделе' }))
    } else if (visible.length) {
      more.appendChild(el('p', { className: 'venue-order-sub', text: query ? 'Других совпадений на неделе нет.' : 'Других назначений на этой неделе нет.' }))
    } else {
      more.appendChild(el('section', {
        className: 'card venue-schedule-empty',
        text: query ? 'Сотрудник не найден. Измените запрос или очистите поиск.' : isStaffView
          ? 'На этой неделе у вас нет смен.'
          : scheduleDuty?.mode === 'SHIFT'
            ? 'На этой неделе смен нет. Для доступа по графику назначьте смену сотруднику с привязанным аккаунтом.'
            : 'На этой неделе смен нет. График необязателен и не блокирует текущую работу заведения.'
      }))
    }
    if (available.childElementCount) {
      if (available.querySelector('button')) available.prepend(el('h4', { text: 'Назначить на другой день' }))
      more.appendChild(available)
    }
    refs.list.appendChild(more)
  }

  const markHoursRange = (from: string, state: EffectiveHoursLookupState) => {
    for (let index = 0; index < 7; index += 1) {
      effectiveHoursLookupStates.set(addIsoDays(from, index), state)
    }
  }

  const storeEffectiveHours = (
    from: string,
    values: VenueStaffScheduleEffectiveHoursDto[]
  ) => {
    const valuesByDate = new Map(values.map((value) => [value.serviceDate, value]))
    for (let index = 0; index < 7; index += 1) {
      const date = addIsoDays(from, index)
      const value = valuesByDate.get(date)
      if (value) {
        effectiveHoursByDate.set(date, value)
        effectiveHoursLookupStates.delete(date)
      } else {
        effectiveHoursByDate.delete(date)
        effectiveHoursLookupStates.set(date, 'ERROR')
      }
    }
  }

  function syncEffectiveHoursForForm(applyAuto: boolean) {
    const admin = refs.admin
    if (!admin || !admin.dateInput.value) return
    const date = admin.dateInput.value
    updateOvernightHint()
    const hours = effectiveHoursByDate.get(date)
    const lookupState = effectiveHoursLookupStates.get(date)
    admin.manualTimeButton.hidden = true
    admin.applyHoursButton.hidden = true
    if (editingShift?.canChangeEnd) {
      admin.effectiveHoursStatus.textContent = 'Изменится время доступа по графику. Фактическое время указывается отдельно в табеле.'
      return
    }

    if (!hours) {
      if (applyAuto && timeSource === 'AUTO' && !editingShift) {
        admin.startInput.value = ''
        admin.endInput.value = ''
        updateOvernightHint()
        syncCommonAssignments()
      }
      admin.effectiveHoursStatus.textContent =
        lookupState === 'LOADING'
          ? 'Загружаем часы заведения для выбранной даты…'
          : lookupState === 'ERROR'
            ? 'Не удалось загрузить часы заведения. Время не подставлено; его можно указать вручную.'
            : 'Часы заведения для выбранной даты ещё не загружены.'
      admin.manualTimeButton.hidden = lookupState === 'LOADING'
      return
    }

    if (hours.state === 'OPEN' && hours.opensAt && hours.closesAt) {
      if (applyAuto && timeSource === 'AUTO' && !editingShift) {
        admin.startInput.value = hours.opensAt
        admin.endInput.value = hours.closesAt
        updateOvernightHint()
        syncCommonAssignments()
      }
      admin.effectiveHoursStatus.textContent = `По графику заведения: ${formatInterval(
        hours.opensAt,
        hours.closesAt,
        hours.endsNextDay
      )}.`
      admin.applyHoursButton.hidden = timeSource === 'AUTO' && !editingShift
      return
    }

    if (applyAuto && timeSource === 'AUTO' && !editingShift) {
      admin.startInput.value = ''
      admin.endInput.value = ''
      updateOvernightHint()
      syncCommonAssignments()
    }
    if (hours.state === 'CLOSED') {
      admin.effectiveHoursStatus.textContent = 'По графику заведение закрыто в этот день.'
    } else if (hours.state === 'NOT_CONFIGURED') {
      admin.effectiveHoursStatus.textContent =
        'Часы работы заведения на этот день не настроены. Укажите время смены вручную.'
    } else {
      admin.effectiveHoursStatus.textContent =
        'Часы заведения заполнены некорректно. Время не подставлено; его можно указать вручную.'
    }
    admin.manualTimeButton.hidden = false
  }

  async function loadEffectiveHoursForDate(
    date: string,
    applyAuto = true,
    resetChoices = false
  ): Promise<boolean> {
    const admin = refs.admin
    if (!admin || !date || disposed) return false
    const previousRequestDate = effectiveHoursRequestDate
    effectiveHoursAbort?.abort()
    if (
      previousRequestDate &&
      effectiveHoursLookupStates.get(previousRequestDate) === 'LOADING'
    ) {
      effectiveHoursLookupStates.delete(previousRequestDate)
    }
    effectiveHoursAbort = new AbortController()
    effectiveHoursRequestDate = date
    const controller = effectiveHoursAbort
    const seq = ++effectiveHoursSeq
    effectiveHoursByDate.delete(date)
    effectiveHoursLookupStates.set(date, 'LOADING')
    syncEffectiveHoursForForm(applyAuto)
    const result = await venueGetStaffSchedule(
      backendUrl,
      { venueId, from: date, to: date },
      deps,
      controller.signal
    )
    if (disposed || effectiveHoursAbort !== controller || effectiveHoursSeq !== seq) return false
    effectiveHoursAbort = null
    effectiveHoursRequestDate = null
    if (!result.ok) {
      if (result.error.code !== REQUEST_ABORTED_CODE) {
        effectiveHoursLookupStates.set(date, 'ERROR')
        if (admin.dateInput.value === date) syncEffectiveHoursForForm(applyAuto)
      }
      return false
    }
    if (!validRange(result.data, date, date) || result.data.timezone !== timezone) {
      effectiveHoursLookupStates.set(date, 'ERROR')
      if (admin.dateInput.value === date) syncEffectiveHoursForForm(false)
      return false
    }
    storeShiftSnapshots(date, date, result.data.shifts)
    const hours = result.data.effectiveHours?.find((value) => value.serviceDate === date)
    if (!hours) {
      effectiveHoursLookupStates.set(date, 'ERROR')
    } else {
      effectiveHoursByDate.set(date, hours)
      effectiveHoursLookupStates.delete(date)
    }
    if (admin.dateInput.value === date) {
      serverNow = Date.parse(result.data.serverNow ?? '')
      venueToday = result.data.venueToday
      syncEffectiveHoursForForm(applyAuto)
      if (!editingShift && !restoringShift) reconcileBulkAssignments(resetChoices)
    }
    return true
  }

  const setLoading = () => {
    if (refs.admin) refs.admin.addButton.disabled = true
    refs.dates.replaceChildren()
    refs.search.hidden = true
    hideError()
    setStatus('Загрузка графика…')
    refs.list.replaceChildren(
      el('section', { className: 'card venue-schedule-loading', text: 'Загружаем смены…' })
    )
  }

  function validRange(data: { venueId: number; from: string; to: string; venueToday: string; timezone: string; serverNow?: string; shifts: unknown[] }, from: string, to: string) {
    if (!data || data.venueId !== venueId || data.from !== from || data.to !== to ||
      !parseIsoDate(data.venueToday) || !data.timezone || !Array.isArray(data.shifts)) return false
    try {
      const clock = new Intl.DateTimeFormat('en-GB', { timeZone: data.timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
      if (data.serverNow != null) {
        const now = Date.parse(data.serverNow)
        if (!Number.isFinite(now) || !/(Z|[+-]\d\d:\d\d)$/.test(data.serverNow)) return false
        const civil = Object.fromEntries(clock.formatToParts(now).map(part => [part.type, part.value]))
        if ([civil.year, civil.month, civil.day].join('-') !== data.venueToday) return false
      }
    } catch { return false }
    return true
  }

  function finishReadback(check: ScheduleReadback) {
    const { reply, date, action } = check
    const matched = reply?.every(saved => Number.isSafeInteger(saved.id) && !!saved.updatedAt && !!saved.storedStatus && adminShifts.some(row =>
      row.id === saved.id && sameDraft(row, saved) && row.updatedAt === saved.updatedAt &&
      row.storedStatus === saved.storedStatus))
    const day = refs.list.querySelector<HTMLElement>(`[data-date="${date}"]`)
    if (matched && reply && day) {
      const first = reply[0]
      const result = reply.length === 1
        ? `${action} · ${first.displayName} · ${formatDate(date)} · ${formatInterval(first.startsAt, first.endsAt, first.endsNextDay)}`
        : `Смены сохранены · ${formatDate(date)} · ${reply.length}`
      const notice = el('div', { className: 'venue-schedule-receipt' })
      notice.tabIndex = -1
      notice.setAttribute('role', 'status')
      notice.appendChild(el('strong', { text: result }))
      if (reply.length === 1 && first.storedStatus !== 'canceled') {
        const row = adminShifts.find(shift => shift.id === first.id)!
        const details = el('div', { className: 'venue-schedule-saved-plan' })
        renderSingleSummary(row, details, true)
        notice.append(details)
        const profile = profiles.find(item => item.id === first.staffProfileId)
        const target = { shiftId: first.id, day: date, userId: profile?.linkedUserId ?? undefined }
        const linked = profile && profile.linkageClass !== 'DISPLAY_ONLY'
        if (linked && venueToday && date > addIsoDays(venueToday, 14)) {
          notice.append(el('p', { className: 'venue-order-sub', text: 'Запись появится в табеле ' +
            formatDate(addIsoDays(date, -14)) + ', за 14 дней до смены. Режим работы не изменён.' }))
        } else if (linked && options.onShiftAction) {
          const actions = el('div', { className: 'venue-schedule-links' })
          for (const key of ['access', 'records'] as const) {
            const link = el('button', { text: key === 'access' ? 'Рабочий доступ' : 'Смена в табеле' })
            link.onclick = () => options.onShiftAction?.(key, target)
            actions.append(link)
          }
          notice.append(actions)
        }
        if (profile && options.onOpenProfile) {
          const open = el('button', { className: 'button-secondary', text: 'Профиль · ' + profile.displayName })
          open.addEventListener('click', () => options.onOpenProfile?.(profile.id, target))
          notice.appendChild(open)
        }
      }
      day.prepend(notice)
      focusPanel(notice)
      if (first.storedStatus !== 'canceled') options.onPlanSaved?.()
      return
    }
    refs.error.dataset.severity = 'warn'
    refs.errorTitle.textContent = reply ? 'График изменился после записи' : 'Результат операции не подтверждён'
    refs.errorMessage.textContent = (reply ? '' : 'Изменение могло сохраниться. ') +
      `Перед повторной отправкой сверьте график на ${formatDate(date)}.`
    for (const draft of check.expected) refs.errorMessage.appendChild(el('span', {
      className: 'venue-schedule-check',
      text: profileNameFor(draft.staffProfileId) + ' · ' + formatInterval(draft.startsAt, draft.endsAt, endsNextDay(draft.startsAt, draft.endsAt))
    }))
    renderErrorActions(refs.errorActions, [{ label: 'Обновить график', kind: 'primary', onClick: () => void load() }])
    refs.error.hidden = false
    refs.errorTitle.tabIndex = -1
    focusPanel(refs.errorTitle)
  }

  async function load(check?: ScheduleReadback) {
    if (disposed || (!canViewAll && !canViewOwn)) return
    loadAbort?.abort()
    const controller = new AbortController()
    loadAbort = controller
    const seq = ++loadSeq
    setLoading()
    resetEditor()
    mutationAbort?.abort()
    mutationAbort = null
    mutationPending = false
    const from = venueToday && weekStart < addIsoDays(venueToday, -30) ? addIsoDays(venueToday, -30) : weekStart
    const to = venueToday && weekEnd() > addIsoDays(venueToday, 90) ? addIsoDays(venueToday, 90) : weekEnd()
    const fail = (error?: ApiErrorInfo) => {
      refs.list.replaceChildren()
      setStatus(check ? (check.reply ? 'Сервер принял изменение. Не удалось сверить график.' :
        'Результат операции не подтверждён. Сверьте график перед новым назначением.') : 'Не удалось загрузить график.')
      if (error) showError(error, () => void load(check))
      else {
        refs.error.dataset.severity = 'warn'
        refs.errorTitle.textContent = 'Данные графика устарели'
        refs.errorMessage.textContent = 'Проверьте выбранное заведение и обновите график.'
        renderErrorActions(refs.errorActions, [{ label: 'Обновить график', kind: 'primary', onClick: () => void load(check) }])
        refs.error.hidden = false
      }
    }

    effectiveHoursAbort?.abort()
    effectiveHoursAbort = null
    effectiveHoursRequestDate = null
    effectiveHoursSeq += 1
    effectiveHoursByDate.clear()
    effectiveHoursLookupStates.clear()
    shiftsByDate.clear()
    if (!isStaffView) markHoursRange(from, 'LOADING')

    if (isStaffView) {
      const result = await venueGetMyStaffSchedule(
        backendUrl,
        { venueId, from, to },
        deps,
        controller.signal
      )
      if (disposed || loadAbort !== controller || loadSeq !== seq) return
      loadAbort = null
      if (!result.ok) {
        return fail(result.error)
      }
      if (!validRange(result.data, from, to) ||
        (result.data.viewerUserId != null && result.data.viewerUserId !== options.viewerUserId)) return fail()
      timezone = result.data.timezone
      venueToday = result.data.venueToday
      serverNow = Date.parse(result.data.serverNow ?? '')
      venueName = result.data.venueName?.trim() || venueName
      const authoritativeWeek = startOfIsoWeek(venueToday)
      if (!weekExplicitlyChanged && authoritativeWeek !== weekStart) {
        weekStart = authoritativeWeek
        updateWeekControls()
        void load()
        return
      }
      ownShifts = result.data.shifts.filter(
        (shift) => shift.shiftDate >= from && shift.shiftDate <= to
      )
    } else {
      const [scheduleResult, profilesResult] = await Promise.all([
        venueGetStaffSchedule(backendUrl, { venueId, from, to }, deps, controller.signal),
        canManage ? venueGetStaffProfiles(backendUrl, venueId, deps, controller.signal)
          : { ok: true as const, data: { profiles: [] } }
      ])
      if (disposed || loadAbort !== controller || loadSeq !== seq) return
      loadAbort = null
      if (!scheduleResult.ok) return fail(scheduleResult.error)
      if (!profilesResult.ok) return fail(profilesResult.error)
      if (!validRange(scheduleResult.data, from, to) || !Array.isArray(profilesResult.data?.profiles)) return fail()
      timezone = scheduleResult.data.timezone
      venueToday = scheduleResult.data.venueToday
      serverNow = Date.parse(scheduleResult.data.serverNow ?? '')
      venueName = scheduleResult.data.venueName?.trim() || venueName
      const authoritativeWeek = startOfIsoWeek(venueToday)
      if (!weekExplicitlyChanged && authoritativeWeek !== weekStart) {
        weekStart = authoritativeWeek
        updateWeekControls()
        void load()
        return
      }
      adminShifts = scheduleResult.data.shifts.filter(
        (shift) => shift.shiftDate >= from && shift.shiftDate <= to
      )
      storeShiftSnapshots(from, to, adminShifts)
      storeEffectiveHours(from, scheduleResult.data.effectiveHours ?? [])
      profiles = profilesResult.data.profiles.filter(profile => !restricted || profile.isSelf === false)
      populateProfiles()
      syncEffectiveHoursForForm(true)
    }

    refs.timezoneCopy.textContent = isStaffView ? venueName + ' · ' + timezone : 'Время заведения · ' + timezone
    const dateLabel = refs.admin?.dateInput.labels?.[0]?.querySelector('.field-label')
    if (dateLabel) dateLabel.textContent = 'Дата начала · ' + timezone
    updateWeekControls()
    renderWeek()
    if (refs.admin) refs.admin.addButton.disabled = false
    setStatus('График обновлён.')
    if (check) finishReadback(check)
    if (requestedProfile != null) {
      const { id, version } = requestedProfile
      requestedProfile = null
      if (!profiles.some(p => p.id === id && p.updatedAt === version)) {
        setStatus('Карточка изменилась или недоступна для назначения. Проверьте привязку и права в разделе команды.')
        return
      }
      let date = venueToday
      // Only skip confirmed occupied dates. Canceled assignments still require an explicit restore.
      while (date <= weekEnd()) {
        const existing = existingShiftFor(id, date)
        if (!existing || existing.storedStatus === 'canceled') break
        date = addIsoDays(date, 1)
      }
      openCreateForm(date, id)
    }
  }

  const setWeek = (nextStart: string, explicit: boolean) => {
    if (!discardEditor()) return
    if (weekStart !== nextStart) expandedDates.clear()
    selectedDate = ''
    refs.search.value = ''
    options.navigatePanel?.('#/shifts', true)
    weekStart = nextStart
    weekExplicitlyChanged = explicit
    updateWeekControls()
    void load()
  }

  const focusPanel = (heading: HTMLElement) => {
    requestAnimationFrame(() => {
      if (disposed || !heading.isConnected || heading.closest('[hidden]')) return
      heading.focus({ preventScroll: true })
      heading.scrollIntoView({ block: 'start', behavior: 'auto' })
    })
  }

  const openCreateForm = (selectedDate?: string, profileId?: number) => {
    const admin = refs.admin
    if (!admin || !canManage || mutationPending) return
    if (!discardEditor()) return
    hideError()
    resetEditor()
    admin.formTitle.textContent = 'Новая смена · черновик'
    admin.previewButton.textContent = 'Проверить смены'
    admin.profileField.hidden = true
    admin.bulkControls.hidden = false
    admin.dateInput.min = venueToday ? addIsoDays(venueToday, -1) : ''
    admin.dateInput.max = venueToday ? addIsoDays(venueToday, 90) : ''
    admin.dateInput.value = selectedDate ?? (venueToday && weekStart < venueToday ? venueToday : weekStart)
    admin.startInput.value = ''
    admin.endInput.value = ''
    timeSource = 'AUTO'
    if (profileId) {
      // Keep the card's selection in view even in a large team.
      pinnedProfile = profileId
      selectProfile(profileId, admin)
      admin.profileSelect.value = String(profileId)
    }
    updateOvernightHint()
    admin.formCard.hidden = false
    renderProfileOptions()
    renderSelectedAssignments()
    if (
      !effectiveHoursByDate.has(admin.dateInput.value) &&
      !effectiveHoursLookupStates.has(admin.dateInput.value)
    ) {
      void loadEffectiveHoursForDate(admin.dateInput.value, true, true)
    } else {
      syncEffectiveHoursForForm(true)
      reconcileBulkAssignments(true)
    }
    setStatus('')
    showPanel('form')
    focusPanel(admin.formTitle)
  }

  const openAssignment = (staffProfileId: number, version: string) => {
    if (disposed || !canManage || !canViewAll || !refs.admin || !Number.isSafeInteger(staffProfileId) || staffProfileId <= 0) return
    if (!discardEditor()) return
    requestedProfile = { id: staffProfileId, version }
    weekExplicitlyChanged = false
    selectedDate = ''
    refs.search.value = ''
    if (!loadAbort) {
      void load()
    }
  }
  const updateDuty = (next: VenueAccessDto['duty'], recovering = false) => {
    if (disposed) return
    const assignmentChanged = isStaffView && (next?.nextStart !== scheduleDuty?.nextStart ||
      next?.nextEnd !== scheduleDuty?.nextEnd || next?.noticeVersion !== scheduleDuty?.noticeVersion)
    const rulesChanged = next?.mode !== scheduleDuty?.mode || next?.beforeMinutes !== scheduleDuty?.beforeMinutes ||
      next?.afterMinutes !== scheduleDuty?.afterMinutes || next?.zone !== scheduleDuty?.zone
    scheduleDuty = next
    if (mutationPending) return
    if (!editorId && (assignmentChanged || (recovering && (isStaffView || !loadAbort)))) {
      void load()
      return
    }
    if (!rulesChanged) return
    if (panel === 'form') updateOvernightHint()
    if (!loadAbort && refs.list.querySelector('.venue-schedule-day')) renderWeek()
    if (!pendingConfirmation) return
    const cancel = pendingConfirmation.kind === 'cancel'
    pendingConfirmation = null
    if (cancel) {
      resetEditor()
      options.navigatePanel?.('#/shifts', true)
    } else if (panel === 'confirm') {
      panel = 'form'
      syncPanel()
      options.navigatePanel?.(panelHash('form'), true)
    }
    setStatus('Правила доступа изменились. Проверьте смену ещё раз.')
  }
  options.setNavigation?.({ openAssignment, updateDuty, applyRoute, back, guard, hasUnsavedChanges, isSaving: () => mutationPending })

  function openEditForm(shift: VenueStaffScheduleAdminShiftDto) {
    const admin = refs.admin
    if (!admin || !canManage || mutationPending || (!canEditShift(shift) && !shift.canChangeEnd)) return
    if (!discardEditor()) return
    hideError()
    resetEditor()
    editingShift = shift
    admin.formTitle.textContent = shift.canChangeEnd ? 'Изменить окончание' : shift.warning ? 'Исправить смену' : 'Редактировать смену'
    admin.dateInput.disabled = admin.startInput.disabled = !!shift.canChangeEnd
    admin.previewButton.textContent = 'Проверить изменения'
    admin.profileField.hidden = false
    admin.bulkControls.hidden = true
    admin.profileSelect.value = String(shift.staffProfileId)
    admin.profileSelect.disabled = true
    admin.dateInput.min = shift.canChangeEnd ? shift.shiftDate : venueToday ?? ''
    admin.dateInput.max = venueToday ? addIsoDays(venueToday, 90) : ''
    admin.dateInput.value = shift.shiftDate
    admin.startInput.value = shift.startsAt
    admin.endInput.value = shift.endsAt
    timeSource = 'MANUAL'
    updateOvernightHint()
    admin.formCard.hidden = false
    if (
      !effectiveHoursByDate.has(admin.dateInput.value) &&
      !effectiveHoursLookupStates.has(admin.dateInput.value)
    ) {
      void loadEffectiveHoursForDate(admin.dateInput.value)
    } else {
      syncEffectiveHoursForForm(false)
    }
    showPanel('form')
    focusPanel(admin.formTitle)
  }

  function openRestoreForm(shift: VenueStaffScheduleAdminShiftDto) {
    const admin = refs.admin
    if (!admin || !canManage || mutationPending || !canRestoreShift(shift)) return
    if (!discardEditor()) return
    hideError()
    resetEditor()
    restoringShift = shift
    admin.formTitle.textContent = 'Восстановить смену'
    admin.previewButton.textContent = 'Проверить восстановление'
    admin.profileField.hidden = false
    admin.bulkControls.hidden = true
    admin.profileSelect.value = String(shift.staffProfileId)
    admin.profileSelect.disabled = true
    admin.dateInput.min = shift.shiftDate
    admin.dateInput.max = shift.shiftDate
    admin.dateInput.value = shift.shiftDate
    admin.dateInput.disabled = true
    admin.startInput.value = shift.startsAt
    admin.endInput.value = shift.endsAt
    timeSource = 'MANUAL'
    updateOvernightHint()
    admin.formCard.hidden = false
    if (
      !effectiveHoursByDate.has(shift.shiftDate) &&
      !effectiveHoursLookupStates.has(shift.shiftDate)
    ) {
      void loadEffectiveHoursForDate(shift.shiftDate, false)
    } else {
      syncEffectiveHoursForForm(false)
    }
    showPanel('form')
    focusPanel(admin.formTitle)
  }

  function updateOvernightHint() {
    const admin = refs.admin
    if (!admin) return
    const single = bulkAssignments.size === 1 ? bulkAssignments.values().next().value : null
    const saved = single?.timeSource === 'RESTORE_SAVED' ? single : null
    admin.presets.hidden = !!editingShift || !!restoringShift || !!saved || individualTimes
    const plan = { shiftDate: admin.dateInput.value, startsAt: saved?.startsAt ?? admin.startInput.value, endsAt: saved?.endsAt ?? admin.endInput.value }
    admin.timing.replaceChildren()
    for (const button of Array.from(admin.presets.querySelectorAll('button'))) {
      button.setAttribute('aria-pressed', String(button.textContent === plan.startsAt + '–' + plan.endsAt))
    }
    admin.overnightHint.hidden = individualTimes || !!single?.conflict
    if (single?.conflict) return
    admin.overnightHint.textContent = 'Если окончание не позже начала, смена завершится на следующий день.'
    if (!timezone || !parseIsoDate(plan.shiftDate) || !plan.startsAt || !plan.endsAt || individualTimes) return
    const { start, end, duration } = intervalPreview(plan, timezone)
    const overnight = endsNextDay(plan.startsAt, plan.endsAt)
    admin.overnightHint.hidden = !overnight
    if (overnight) admin.overnightHint.textContent =
      `${formatInterval(plan.startsAt, plan.endsAt, true)} · ${shortDate(addIsoDays(plan.shiftDate, 1))}`
    const line = el('div')
    append(line, el('span', { text: saved ? 'По прежнему времени' : 'По плану' }), el('strong', { text: duration || 'Время уточнит сервер' }))
    admin.timing.appendChild(line)
    if (start <= serverNow && !editingShift?.canChangeEnd) {
      const restore = restoringShift || saved || [...bulkAssignments.values()].some(item => item.operation === 'RESTORE' && item.timeSource === 'COMMON')
      const message = end <= serverNow ? 'Смена уже закончилась. Укажите другое время. Фактические часы можно внести в табель.'
        : restore || editingShift ? 'Укажите начало в будущем.'
        : 'Время начала уже наступило. Запишем только план. Отработанные часы подтверждаются отдельно в табеле.'
      admin.timing.appendChild(el('p', { className: 'venue-schedule-note', text: message }))
    }
  }

  function draftIssue(plan: ShiftDraft, operation: 'CREATE' | 'RESTORE' | 'UPDATE'): string | null {
    if (!timezone || !venueToday) return 'Обновите график, чтобы проверить время заведения.'
    const profile = profiles.find(item => item.id === plan.staffProfileId)
    if (!profile?.displayName?.trim() || (operation === 'CREATE' && !profile.updatedAt)) {
      return 'Проверьте имя и статус карточки сотрудника в разделе команды.'
    }
    if (!parseIsoDate(plan.shiftDate) || plan.shiftDate > addIsoDays(venueToday, 90) ||
        plan.shiftDate < addIsoDays(venueToday, -1)) return 'Выберите дату от вчерашнего дня до 90 дней вперёд.'
    if (!plan.startsAt || !plan.endsAt) return 'Заполните начало и окончание смены.'
    const { start, end } = intervalPreview(plan, timezone)
    if (end - start > DAY_MS) return 'Смена не может длиться больше 24 часов. Проверьте перевод часов в этом часовом поясе.'
    if (end <= serverNow) return 'Смена уже закончилась. Измените время или внесите фактические часы в табель.'
    if (start <= serverNow && !editingShift?.canChangeEnd) {
      if (operation !== 'CREATE') return 'Восстановить или перенести смену можно только на будущее время.'
      if (scheduleDuty?.mode === 'FREE' && profile.linkageClass === 'DISPLAY_ONLY') {
        return 'Для начавшейся смены нужен сотрудник с привязанным аккаунтом. Выберите сотрудника или укажите будущее время.'
      }
    }
    return null
  }

  function showDraftIssue(message: string) {
    const admin = refs.admin
    if (!admin) return
    admin.draftError.textContent = message
    admin.draftError.hidden = false
    focusPanel(admin.draftError)
  }

  const handleDateChange = () => {
    const admin = refs.admin
    if (!admin) return
    invalidateBatchConfirmation()
    updateOvernightHint()
    if (!admin.dateInput.validity.valid) return
    if (editingShift) timeSource = 'MANUAL'
    const date = admin.dateInput.value
    if (!effectiveHoursByDate.has(date) && !effectiveHoursLookupStates.has(date)) {
      void loadEffectiveHoursForDate(date, true, true)
      return
    }
    syncEffectiveHoursForForm(true)
    if (!editingShift && !restoringShift) reconcileBulkAssignments(true)
  }

  const markTimesManual = () => {
    timeSource = 'MANUAL'
    updateOvernightHint()
    syncEffectiveHoursForForm(false)
    syncCommonAssignments()
  }

  const enableManualTimes = () => {
    const admin = refs.admin
    if (!admin) return
    timeSource = 'MANUAL'
    syncEffectiveHoursForForm(false)
    admin.startInput.focus()
  }

  const applyVenueHours = () => {
    const admin = refs.admin
    if (!admin) return
    const hours = effectiveHoursByDate.get(admin.dateInput.value)
    if (!hours || hours.state !== 'OPEN' || !hours.opensAt || !hours.closesAt) return
    admin.startInput.value = hours.opensAt
    admin.endInput.value = hours.closesAt
    timeSource = 'AUTO'
    updateOvernightHint()
    syncEffectiveHoursForForm(false)
    syncCommonAssignments()
  }

  const applyCommonTimeToAll = () => {
    const admin = refs.admin
    if (!admin || !admin.startInput.value || !admin.endInput.value) return
    if (!window.confirm('Применить общее время всем? Индивидуальные интервалы и выбор прежнего времени будут сброшены.')) return
    individualDrafts.clear()
    bulkAssignments.forEach((assignment) => {
      assignment.startsAt = admin.startInput.value
      assignment.endsAt = admin.endInput.value
      assignment.timeSource = 'COMMON'
    })
    invalidateBatchConfirmation()
    renderSelectedAssignments()
  }

  const readDraft = (): ShiftDraft | null => {
    const admin = refs.admin
    if (!admin) return null
    if (!timezone?.trim()) {
      showToast('Дождитесь загрузки часового пояса заведения')
      return null
    }
    if (!admin.profileSelect.value || !admin.dateInput.value || !admin.startInput.value || !admin.endInput.value) {
      showDraftIssue('Заполните сотрудника, дату и время смены.')
      return null
    }
    const staffProfileId = Number(admin.profileSelect.value)
    if (!Number.isInteger(staffProfileId) || staffProfileId <= 0) {
      showToast('Выберите сотрудника')
      return null
    }
    return {
      staffProfileId,
      shiftDate: admin.dateInput.value,
      startsAt: admin.startInput.value,
      endsAt: admin.endInput.value
    }
  }

  const readBatchAssignments = (): VenueStaffScheduleBatchAssignmentRequest[] | null => {
    const admin = refs.admin
    if (!admin) return null
    if (!timezone?.trim()) {
      showToast('Дождитесь загрузки часового пояса заведения')
      return null
    }
    if (!admin.dateInput.value) {
      showDraftIssue('Выберите дату смен.')
      return null
    }
    if (!bulkAssignments.size) {
      showDraftIssue('Выберите хотя бы одного сотрудника.')
      return null
    }
    const normalized: VenueStaffScheduleBatchAssignmentRequest[] = []
    for (const assignment of bulkAssignments.values()) {
      const name = profileNameFor(assignment.staffProfileId)
      if (!assignment.startsAt || !assignment.endsAt) {
        showDraftIssue(`${name} · Укажите начало и окончание смены.`)
        return null
      }
      if (assignment.conflict) {
        showDraftIssue(`${name} · ${assignment.conflict}`)
        return null
      }
      if (!assignment.operation) {
        showDraftIssue(`${name} · Выберите «Восстановить» или уберите сотрудника.`)
        return null
      }
      if (assignment.operation === 'RESTORE' && (!assignment.existingShift?.restoreAllowed || !assignment.existingShift.updatedAt)) {
        showDraftIssue(`${name} · Обновите данные отменённой смены.`)
        return null
      }
      const issue = draftIssue({ ...assignment, shiftDate: admin.dateInput.value }, assignment.operation)
      if (issue) {
        showDraftIssue(name + ' · ' + issue)
        return null
      }
      normalized.push({
        staffProfileId: assignment.staffProfileId,
        expectedProfileUpdatedAt: profiles.find(profile => profile.id === assignment.staffProfileId)?.updatedAt,
        shiftDate: admin.dateInput.value,
        startsAt: assignment.startsAt,
        endsAt: assignment.endsAt,
        operation: assignment.operation,
        ...(assignment.operation === 'RESTORE'
          ? { expectedUpdatedAt: assignment.existingShift?.updatedAt }
          : {})
      })
    }
    return normalized
  }

  const openDraftConfirmation = async () => {
    const admin = refs.admin
    if (!admin || previewPending || mutationPending || admin.formCard.hidden) return
    const version = editorVersion

    if (!editingShift && !restoringShift) {
      if (!admin.dateInput.value || !bulkAssignments.size) {
        void readBatchAssignments()
        return
      }
      if (!admin.dateInput.validity.valid) {
        showDraftIssue('Проверьте дату смены. Её можно запланировать на 90 дней вперёд.')
        return
      }
      const checkedDate = admin.dateInput.value
      previewPending = true
      admin.previewButton.disabled = true
      setStatus(bulkAssignments.size === 1 ? 'Проверяем смену…' : 'Проверяем смены…')
      const refreshed = await loadEffectiveHoursForDate(checkedDate, true)
      if (disposed || version !== editorVersion) return
      previewPending = false
      admin.previewButton.disabled = false
      if (disposed || admin.dateInput.value !== checkedDate || editingShift || restoringShift) return
      setStatus('')
      if (!refreshed) {
        setStatus('Не удалось проверить график. Уточните дату и повторите проверку. Запрос на запись не отправлен.')
        focusPanel(refs.status)
        return
      }
      const assignments = readBatchAssignments()
      if (!assignments) return
      pendingConfirmation = { kind: 'batch', assignments }
      const single = assignments.length === 1 ? assignments[0] : null
      admin.confirmationTitle.textContent = single
        ? single.operation === 'CREATE' ? 'Проверьте назначение смены' : 'Проверьте восстановление смены'
        : 'Подтвердите назначение смен'
      const summary = el('div', { className: 'venue-schedule-summary-lines' })
      const createCount = assignments.filter((assignment) => assignment.operation === 'CREATE').length
      const restoreCount = assignments.length - createCount
      summary.appendChild(el('p', { text: formatDate(checkedDate, true) }))
      if (!single) append(
        summary,
        el('p', { text: `Будет создано: ${createCount}` }),
        el('p', { text: `Будет восстановлено: ${restoreCount}` })
      )
      assignments.forEach((assignment) => {
        const name = profileNameFor(assignment.staffProfileId)
        const work = formatInterval(assignment.startsAt, assignment.endsAt, endsNextDay(assignment.startsAt, assignment.endsAt))
        const preview = timezone ? intervalPreview(assignment, timezone) : null
        if (single) append(summary, el('strong', { text: name }), el('p', { className: 'venue-schedule-review-time', text: 'Время работы · ' + work }))
        else summary.appendChild(el('p', {
          text: `${name} · ${assignment.operation === 'CREATE' ? 'создание' : 'восстановление'} · ${work}`
        }))
        if (preview && preview.start <= serverNow && scheduleDuty?.mode === 'SHIFT' &&
            profiles.find(p => p.id === assignment.staffProfileId)?.linkageClass === 'STAFF_LINKED') {
          summary.appendChild(el('p', { text: 'Доступ по этой смене возможен только после сохранения, в пределах прав сотрудника.' }))
        } else addWindow(summary, assignment)
        if (preview?.duration) summary.appendChild(el('p', { className: 'venue-schedule-duration', text: 'По плану · ' + preview.duration }))
        if (preview && preview.start <= serverNow && serverNow < preview.end) summary.appendChild(el('p', {
          className: 'venue-schedule-note', text: 'Начало уже прошло. План не подтверждает отработанные часы.'
        }))
      })
      if (scheduleDuty?.mode === 'SHIFT') summary.appendChild(el('p', {
        className: 'venue-order-sub', text: 'Запас времени для доступа не увеличивает часы в табеле.'
      }))
      summary.appendChild(el('p', { text: `Часовой пояс: ${timezone}` }))
      admin.confirmationSummary.replaceChildren(summary)
      admin.confirmButton.textContent = single
        ? single.operation === 'CREATE' ? 'Сохранить смену' : 'Восстановить смену'
        : 'Создать смены'
      admin.confirmButton.className = ''
      admin.formCard.hidden = true
      admin.confirmationCard.hidden = false
      showPanel('confirm')
      focusPanel(admin.confirmationTitle)
      return
    }

    const draft = readDraft()
    if (!draft) return
    const issue = draftIssue(draft, editingShift ? 'UPDATE' : 'RESTORE')
    if (issue) return showDraftIssue(issue)
    if (editingShift && sameDraft(editingShift, draft)) {
      showToast('Изменений нет')
      resetEditor()
      options.navigatePanel?.('#/shifts', true)
      return
    }
    const targetShift = editingShift ?? restoringShift
    if (!targetShift) return
    pendingConfirmation = editingShift
      ? { kind: 'update', shift: editingShift, draft }
      : { kind: 'restore', shift: targetShift, draft }
    admin.confirmationTitle.textContent = editingShift
      ? 'Подтвердите изменения'
      : 'Подтвердите восстановление'
    const summary = el('div', { className: 'venue-schedule-summary-lines' })
    append(
      summary,
      el('p', { text: `Сотрудник: ${profileNameFor(draft.staffProfileId)}` }),
      el('p', {
        text: `${editingShift ? 'Было' : 'Отменённая смена'}: ${formatDate(
          targetShift.shiftDate
        )} · ${formatInterval(
          targetShift.startsAt,
          targetShift.endsAt,
          targetShift.endsNextDay
        )}`
      }),
      el('p', {
        text: `${editingShift ? 'Станет' : 'После восстановления'}: ${formatDate(
          draft.shiftDate
        )} · ${formatInterval(
          draft.startsAt,
          draft.endsAt,
          endsNextDay(draft.startsAt, draft.endsAt)
        )}`
      })
    )
    addWindow(summary, { ...draft, opensWindow: editingShift?.opensWindow, lateAssignmentAt: editingShift?.lateAssignmentAt })
    summary.appendChild(el('p', { text: `Часовой пояс: ${timezone}` }))
    admin.confirmationSummary.replaceChildren(summary)
    admin.confirmButton.textContent = editingShift ? 'Сохранить изменения' : 'Восстановить смену'
    admin.confirmButton.className = ''
    admin.formCard.hidden = true
    admin.confirmationCard.hidden = false
    showPanel('confirm')
    focusPanel(admin.confirmationTitle)
  }

  function openCancelConfirmation(shift: VenueStaffScheduleAdminShiftDto) {
    const admin = refs.admin
    if (!admin || !canManage || mutationPending || !canCancelShift(shift)) return
    const state = confirmationStateFor(shift)
    if (!state) return
    if (!discardEditor()) return
    hideError()
    resetEditor()
    pendingConfirmation = { kind: 'cancel', shift }
    admin.confirmationTitle.textContent =
      state === 'ACTIVE' ? 'Подтвердите отмену активной смены' : 'Подтвердите отмену смены'
    const summary = el('div', { className: 'venue-schedule-summary-lines' })
    append(
      summary,
      el('p', { text: `Сотрудник: ${shift.displayName}` }),
      el('p', { text: `Дата: ${formatDate(shift.shiftDate)}` }),
      el('p', {
        text: `Время: ${formatInterval(shift.startsAt, shift.endsAt, shift.endsNextDay)}`
      })
    )
    if (scheduleDuty?.mode === 'SHIFT') {
      summary.appendChild(el('p', {
        className: 'venue-schedule-active-warning',
        text: 'Это назначение сразу перестанет давать доступ к работе на всех устройствах. Другие назначения, касса, заказы и учтённое время сохранятся.'
      }))
    } else if (state === 'ACTIVE') {
      summary.appendChild(
        el('p', {
          className: 'venue-schedule-active-warning',
          text: 'Смена уже идёт. Отмена завершит её только в плане и требует явного подтверждения.'
        })
      )
    }
    if (shift.shiftDate === venueToday || state === 'ACTIVE') {
      summary.appendChild(el('p', {
        className: 'venue-order-sub',
        text: 'Ручной показ гостям не изменится. При показе по графику эта смена учитываться не будет.'
      }))
    }
    admin.confirmationSummary.replaceChildren(summary)
    admin.confirmButton.textContent = 'Отменить смену'
    admin.confirmButton.className = 'button-danger'
    admin.confirmationCard.hidden = false
    showPanel('confirm')
    focusPanel(admin.confirmationTitle)
  }

  const assignmentError = (error: ApiErrorInfo) => {
    const details = error.details && typeof error.details === 'object' ? error.details as Record<string, unknown> : {}
    switch (error.code) {
      case ApiErrorCodes.STAFF_SHIFT_IMMUTABLE:
        if (details.status === 'CANCELED') return canceledConflictCopy(error)
        if (details.startsAt === null && details.endsAt === null) {
          return 'На эту дату есть запись без времени. Проверьте график и табель или выберите другую дату.'
        }
        if (details.startsAt && details.endsAt && details.status === 'ACTIVE') {
          return 'Смена уже идёт. Откройте её в графике или выберите другую дату.'
        }
        if (details.startsAt && details.endsAt && details.status === 'COMPLETED') {
          return 'Смена на эту дату завершена. Проверьте табель или выберите другую дату.'
        }
        return 'На эту дату уже есть запись. Проверьте график сотрудника или выберите другую дату.'
      case ApiErrorCodes.STAFF_SHIFT_TODAY_OVERRIDE:
        return 'На эту дату уже есть запись с данными о смене. Проверьте график и табель сотрудника или выберите другую дату.'
      case ApiErrorCodes.STAFF_SHIFT_CANCELED_CONFLICT:
        return canceledConflictCopy(error)
      case ApiErrorCodes.STAFF_SHIFT_DATE_CONFLICT:
        return 'График изменился. На эту дату уже назначена смена. Проверьте её в графике или выберите другую дату.'
      default:
        return error.message?.trim() || 'Проверьте сотрудника, дату и время смены и повторите попытку.'
    }
  }

  const showBatchMutationError = (error: ApiErrorInfo) => {
    const admin = refs.admin
    if (!admin) return
    admin.confirmButton.disabled = true
    refs.error.dataset.severity = 'warn'
    const stale =
      error.code === ApiErrorCodes.STAFF_SHIFT_STALE ||
      error.code === ApiErrorCodes.STAFF_SHIFT_CONFIRMATION_STALE
    const single = bulkAssignments.size === 1
    refs.errorTitle.textContent = stale ? 'График изменился' : single ? 'Смена не сохранена' : 'Смены не созданы'
    const profileId = (error.details as { staffProfileId?: number } | null)?.staffProfileId
    const name = !single && profileId && bulkAssignments.has(profileId) ? profileNameFor(profileId) : ''
    refs.errorMessage.textContent = (name ? name + ' · ' : '') + assignmentError(error)
    renderErrorActions(refs.errorActions, stale ? [{
      label: 'Обновить график',
      kind: 'primary',
      onClick: () => {
        if (!discardEditor()) return
        options.navigatePanel?.('#/shifts', true)
        void load()
      }
    }] : [{ label: 'Вернуться к форме', kind: 'primary', onClick: back }])
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
    refs.errorTitle.tabIndex = -1
    focusPanel(refs.errorTitle)
    const date = admin.dateInput.value
    if (date) void loadEffectiveHoursForDate(date, false)
  }

  async function submitConfirmation() {
    const admin = refs.admin
    const confirmation = pendingConfirmation
    if (!admin || !confirmation || mutationPending || disposed || panel !== 'confirm' || admin.confirmButton.disabled) return
    hideError()
    mutationPending = true
    admin.confirmButton.disabled = true
    admin.closeConfirmationButton.disabled = true
    admin.confirmationCard.setAttribute('aria-busy', 'true')
    const progress = el('progress')
    progress.setAttribute('aria-label', 'Ждём подтверждения записи')
    admin.confirmationCard.appendChild(progress)
    setStatus(
      confirmation.kind === 'cancel'
        ? 'Отменяем смену…'
        : confirmation.kind === 'batch'
          ? confirmation.assignments.length === 1 ? 'Сохраняем смену…' : 'Сохраняем смены…'
          : confirmation.kind === 'restore'
            ? 'Восстанавливаем смену…'
            : 'Сохраняем изменения…'
    )
    mutationAbort?.abort()
    const controller = new AbortController()
    mutationAbort = controller
    const seq = ++mutationSeq

    const result =
      confirmation.kind === 'batch'
        ? await venueBatchStaffScheduleShifts(
            backendUrl,
            { venueId, body: { assignments: confirmation.assignments } },
            deps,
            controller.signal
          )
        : confirmation.kind === 'update'
          ? await venueUpdateStaffScheduleShift(
              backendUrl,
              {
                venueId,
                shiftId: confirmation.shift.id,
                body: {
                  shiftDate: confirmation.draft.shiftDate,
                  startsAt: confirmation.draft.startsAt,
                  endsAt: confirmation.draft.endsAt,
                  expectedUpdatedAt: confirmation.shift.updatedAt
                }
              },
              deps,
              controller.signal
            )
          : confirmation.kind === 'restore'
            ? await venueRestoreStaffScheduleShift(
                backendUrl,
                {
                  venueId,
                  shiftId: confirmation.shift.id,
                  body: {
                    expectedUpdatedAt: confirmation.shift.updatedAt,
                    startsAt: confirmation.draft.startsAt,
                    endsAt: confirmation.draft.endsAt
                  }
                },
                deps,
                controller.signal
              )
          : await venueCancelStaffScheduleShift(
              backendUrl,
              {
                venueId,
                shiftId: confirmation.shift.id,
                body: {
                  expectedUpdatedAt: confirmation.shift.updatedAt,
                  expectedConfirmationState:
                    confirmationStateFor(confirmation.shift) ?? 'SCHEDULED'
                }
              },
              deps,
              controller.signal
            )

    if (disposed || mutationAbort !== controller || mutationSeq !== seq) return
    progress.remove()
    admin.confirmationCard.removeAttribute('aria-busy')
    mutationAbort = null
    mutationPending = false
    admin.confirmButton.disabled = false
    admin.closeConfirmationButton.disabled = false
    if (!result.ok && result.error.status >= 400 && result.error.status < 500 && result.error.status !== 408) {
      setStatus('')
      if (confirmation.kind === 'batch') showBatchMutationError(result.error)
      else showMutationError(result.error)
      return
    }
    // Never resubmit a write to resolve a timeout or an incomplete response.
    const expected = confirmation.kind === 'batch' ? confirmation.assignments
      : [confirmation.kind === 'cancel' ? confirmation.shift : confirmation.draft]
    const date = expected[0].shiftDate
    const saved = result.ok && result.data && typeof result.data === 'object'
      ? 'shifts' in result.data ? result.data.shifts : [result.data.shift] : null
    const reply = Array.isArray(saved) && saved.length === expected.length &&
      expected.every(draft => saved.some(row => row && sameDraft(row, draft) &&
        (confirmation.kind === 'batch' || row.id === confirmation.shift.id) &&
        (confirmation.kind === 'cancel') === (row.storedStatus === 'canceled'))) ? saved : null
    const action = confirmation.kind === 'cancel' ? 'Смена отменена' : confirmation.kind === 'update' ? 'Смена обновлена'
      : confirmation.kind === 'restore' || confirmation.assignments[0].operation === 'RESTORE'
        ? 'Смена восстановлена' : 'Смена сохранена'
    if (weekStart !== startOfIsoWeek(date)) expandedDates.clear()
    weekStart = startOfIsoWeek(date)
    selectedDate = date
    refs.search.value = ''
    weekExplicitlyChanged = true
    expandedDates.add(date)
    resetEditor()
    options.navigatePanel?.('#/shifts', true)
    updateWeekControls()
    await load({ date, reply, action, expected })
  }

  const disposables: Array<() => void> = []
  disposables.push(
    on(refs.refreshButton, 'click', () => {
      if (!discardEditor()) return
      refs.refreshButton.focus({ preventScroll: true })
      options.navigatePanel?.('#/shifts', true)
      void load()
    }),
    on(refs.search, 'input', () => {
      if (!loadAbort) renderWeek()
    }),
    on(resumeDraft, 'click', () => { if (editorId) showPanel('form') }),
    on(refs.previousButton, 'click', () => setWeek(addIsoDays(weekStart, -7), true)),
    on(refs.nextButton, 'click', () => setWeek(addIsoDays(weekStart, 7), true)),
    on(refs.currentButton, 'click', () => {
      if (venueToday) setWeek(startOfIsoWeek(venueToday), false)
    })
  )
  if (refs.admin) {
    const admin = refs.admin
    for (const [start, end] of [['12:00', '23:30'], ['09:00', '16:00'], ['18:00', '04:00']]) {
      const preset = el('button', { className: 'button-secondary button-small', text: start + '–' + end })
      preset.addEventListener('click', () => {
        admin.startInput.value = start
        admin.endInput.value = end
        markTimesManual()
      })
      admin.presets.appendChild(preset)
    }
    const invalidatePreview = () => {
      admin.draftError.hidden = true
      editorDirty = true
      options.onDraftChange?.()
      editorVersion += 1
      previewPending = false
      admin.previewButton.disabled = false
      pendingConfirmation = null
    }
    disposables.push(
      on(admin.formCard, 'input', invalidatePreview),
      on(admin.formCard, 'change', invalidatePreview),
      on(admin.formCard, 'click', (event) => { if (event.target !== admin.previewButton) invalidatePreview() }),
      on(admin.addButton, 'click', () => openCreateForm(venueToday && selectedDate >= addIsoDays(venueToday, -1) ? selectedDate : undefined)),
      on(admin.profileSearch, 'input', renderProfileOptions),
      on(admin.closeFormButton, 'click', () => { if (discardEditor()) options.navigatePanel?.('#/shifts', true) }),
      on(admin.previewButton, 'click', () => void openDraftConfirmation()),
      on(admin.dateInput, 'input', handleDateChange),
      on(admin.startInput, 'input', markTimesManual),
      on(admin.endInput, 'input', markTimesManual),
      on(admin.manualTimeButton, 'click', enableManualTimes),
      on(admin.applyHoursButton, 'click', applyVenueHours),
      on(admin.individualTimeButton, 'click', toggleIndividualTimes),
      on(admin.applyCommonTimeButton, 'click', applyCommonTimeToAll),
      on(admin.closeConfirmationButton, 'click', back),
      on(admin.confirmButton, 'click', () => void submitConfirmation())
    )
  }

  updateWeekControls()
  if (!canViewAll && !canViewOwn) {
    refs.list.replaceChildren(
      el('section', { className: 'card', text: 'У вас нет доступа к графику смен.' })
    )
  } else {
    void load()
  }

  return () => {
    disposed = true
    loadSeq += 1
    mutationSeq += 1
    loadAbort?.abort()
    mutationAbort?.abort()
    effectiveHoursAbort?.abort()
    loadAbort = null
    mutationAbort = null
    effectiveHoursAbort = null
    effectiveHoursRequestDate = null
    adminShifts = []
    ownShifts = []
    profiles = []
    bulkAssignments.clear()
    effectiveHoursByDate.clear()
    effectiveHoursLookupStates.clear()
    shiftsByDate.clear()
    resetEditor()
    refs.list.replaceChildren()
    disposables.forEach((dispose) => dispose())
  }
}
