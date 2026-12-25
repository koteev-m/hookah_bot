import './venueStaffSchedule.css'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { isShiftManager } from '../shared/api/venueDuty'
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
  previewButton: HTMLButtonElement
  closeFormButton: HTMLButtonElement
  confirmationCard: HTMLElement
  confirmationTitle: HTMLHeadingElement
  confirmationSummary: HTMLDivElement
  confirmButton: HTMLButtonElement
  closeConfirmationButton: HTMLButtonElement
}

type ScheduleRefs = {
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
      return 'Идёт сейчас'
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
  startsAtInstant?: string | null
  endsAtInstant?: string | null
}

// A draft contains venue-local wall times. Only a unique instant may be used for a preview.
function accessWindow(plan: ScheduleInterval, zone: string, before: number, after: number): string {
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
  if (!(end > start)) return 'Уточните время смены с учётом перевода часов.'
  const from = civil(start - before * 60_000)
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
  append(weekNavigation, previousButton, weekLabel, nextButton, currentButton)
  const refreshButton = el('button', { className: 'button-tertiary button-small venue-schedule-refresh', text: 'Обновить' }) as HTMLButtonElement
  weekNavigation.appendChild(refreshButton)

  const timezoneCopy = el('p', {
    className: 'venue-order-sub venue-schedule-timezone',
    text: 'Часовой пояс заведения загружается…'
  }) as HTMLParagraphElement
  append(header, headingRow, weekNavigation, timezoneCopy)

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
  const addButton = el('button', { className: 'button-small', text: 'Добавить смену' }) as HTMLButtonElement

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
  const profileOptionsTitle = el('h4', { text: 'Сотрудники' })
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
    formGrid,
    effectiveHoursStatus,
    effectiveHoursActions,
    overnightHint,
    bulkControls,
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

function canEditShift(shift: VenueStaffScheduleAdminShiftDto): boolean {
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
    refs.previousButton.parentElement!.hidden = false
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
    refs.previousButton.parentElement!.hidden = panel !== 'week'
    admin.addButton.hidden = panel !== 'week'
    admin.formCard.hidden = panel !== 'form'
    admin.confirmationCard.hidden = panel !== 'confirm'
    resumeDraft.hidden = panel !== 'week' || !editorId
    draftHint.hidden = resumeDraft.hidden
    options.onDraftChange?.()
  }
  const showPanel = (next: 'form' | 'confirm') => {
    if (refs.admin && next === 'confirm') refs.admin.confirmButton.disabled = false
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
        message: 'Обновите график и выберите явное восстановление отменённой смены.'
      },
      [ApiErrorCodes.STAFF_SHIFT_DATE_CONFLICT]: {
        title: 'Смена уже существует',
        message: 'У этого сотрудника уже есть смена с такой датой начала. Обновите график.'
      },
      [ApiErrorCodes.STAFF_SHIFT_TODAY_OVERRIDE]: {
        title: '«Сегодня на смене» управляет записью',
        message: '«Сегодня на смене» уже управляет этой записью. Время смены изменить нельзя.'
      },
      [ApiErrorCodes.STAFF_SHIFT_INVALID_INTERVAL]: {
        title: 'Проверьте время смены',
        message: error.message?.trim() || 'Дата или время смены недоступны в часовом поясе заведения.'
      },
      [ApiErrorCodes.STAFF_SHIFT_IMMUTABLE]: {
        title: 'Смену нельзя изменить',
        message: error.message?.trim() || 'Эта смена уже завершена или отменена.'
      }
    }
    const copy = error.code ? messages[error.code] : undefined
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
    if (duty.mode === 'FREE') return 'Свободный доступ к работе в пределах роли.'
    if (isStaffView && duty.permanent) return 'Доступ к работе · Постоянный по роли'
    if (plan.opensWindow === false) return 'Эта смена не даёт отдельного окна доступа.'
    if (duty.beforeMinutes == null || duty.afterMinutes == null) return ''
    if (!isStaffView && profile?.linkageClass !== 'STAFF_LINKED') return ''
    return 'Доступ по плану · ' + accessWindow(plan, timezone, duty.beforeMinutes, duty.afterMinutes)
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
    const previousExistingId = assignment.existingShift?.id ?? null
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
      if (resetChoice || previousExistingId !== existing.id) {
        assignment.startsAt = existing.startsAt
        assignment.endsAt = existing.endsAt
        assignment.timeSource = 'RESTORE_SAVED'
        assignment.operation = null
      } else if (assignment.operation !== 'RESTORE') {
        assignment.operation = null
      }
      assignment.conflict = existing.restoreAllowed
        ? null
        : 'Эту отменённую смену нельзя восстановить.'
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

    const choices = sortedProfiles()
    if (pinnedProfile != null) choices.sort((a, b) => Number(b.id === pinnedProfile) - Number(a.id === pinnedProfile))
    choices.forEach((profile) => {
      const option = el('label', { className: 'venue-schedule-profile-option' })
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = bulkAssignments.has(profile.id)
      checkbox.disabled = !checkbox.checked && bulkAssignments.size >= MAX_BATCH_ASSIGNMENTS
      checkbox.setAttribute('aria-label', `Выбрать ${profile.displayName}`)
      const copy = el('span', {
        text: `${profile.displayName} · ${profileRoleLabel(profile)}`
      })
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
      })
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
        } else if (assignment.operation === 'RESTORE') {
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
    const storedStatus = shift.storedStatus.toLowerCase()
    if (
      shift.isGuestVisible ||
      shift.manuallyMarkedActive ||
      storedStatus === 'active' ||
      storedStatus === 'completed'
    ) {
      main.appendChild(
        el('p', {
          className: 'venue-schedule-today-overlay',
          text: '«Сегодня на смене» управляет общей записью. Время нельзя переносить из графика.'
        })
      )
    }

    const actions = el('div', { className: 'venue-schedule-shift-actions' })
    const editable = canManage && (!restricted || profiles.some(profile => profile.id === shift.staffProfileId))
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

  const renderWeek = () => {
    refs.list.replaceChildren()
    for (let index = 0; index < 7; index += 1) {
      const date = addIsoDays(weekStart, index)
      const day = el('section', { className: 'card venue-schedule-day' })
      day.dataset.date = date
      const dayTitle = el('h3', {
        text: formatDate(date, true)
      })
      const shifts = isStaffView
        ? ownShifts.filter((shift) => shift.shiftDate === date)
        : adminShifts.filter((shift) => shift.shiftDate === date)
      const dayHeading = el('div', { className: 'venue-schedule-day-heading' })
      dayHeading.appendChild(dayTitle)
      if (canManage && venueToday && date >= venueToday && date <= addIsoDays(venueToday, 90)) {
        const add = el('button', { className: 'button-tertiary button-small', text: '+ Смена' }) as HTMLButtonElement
        add.setAttribute('aria-label', `Добавить смену на ${formatDate(date)}`)
        add.addEventListener('click', () => openCreateForm(date))
        dayHeading.appendChild(add)
      }
      day.appendChild(dayHeading)
      day.classList.toggle('venue-schedule-day-empty', !shifts.length)
      if (!shifts.length) {
        const outside = venueToday && (date < addIsoDays(venueToday, -30) || date > addIsoDays(venueToday, 90))
        day.appendChild(el('p', { className: 'venue-empty', text: outside ? 'За пределами доступного периода.' : 'Смен нет.' }))
      } else {
        const buckets = new Map<string, number>()
        shifts.forEach((shift) => {
          const status = shift.computedStatus?.toLowerCase() ?? 'unknown'
          buckets.set(status, (buckets.get(status) ?? 0) + 1)
        })
        const labels: Record<string, string> = { scheduled: 'Запланировано', active: 'Сейчас идут', completed: 'Завершено', canceled: 'Отменено' }
        const summary = [...buckets].map(([status, count]) => `${labels[status] ?? 'Статус недоступен'}: ${count}`).join(' · ')
        const compact = el('div', { className: 'venue-schedule-day-summary' })
        const only = shifts.length === 1 ? shifts[0] : null
        if (only) {
          const status = el('span', { className: 'venue-schedule-lifecycle', text: statusLabel(only.computedStatus) })
          status.dataset.tone = statusTone(only.computedStatus)
          append(compact,
            el('strong', { text: only.displayName || (isStaffView ? 'Моя смена' : venueName) }),
            el('span', { className: 'venue-schedule-interval', text: formatInterval(only.startsAt, only.endsAt, only.endsNextDay) }),
            status)
          if (only.computedStatus && only.computedStatus !== 'canceled' && !('warning' in only && only.warning)) addWindow(compact, only)
        } else compact.textContent = `Смены — ${summary}`
        day.appendChild(compact)
        const toggle = el('button', { className: 'button-tertiary button-small', text: 'Развернуть' })
        const body = el('div', { className: 'venue-schedule-day-body' })
        body.id = `schedule-${venueId}-${date}`
        toggle.setAttribute('aria-controls', body.id)
        const update = () => {
          const expanded = expandedDates.has(date)
          compact.hidden = !!only && expanded
          toggle.textContent = expanded ? 'Свернуть' : 'Развернуть'
          toggle.setAttribute('aria-expanded', String(expanded))
          body.hidden = !expanded
        }
        toggle.addEventListener('click', () => {
          if (expandedDates.has(date)) expandedDates.delete(date)
          else expandedDates.add(date)
          update()
          toggle.focus({ preventScroll: true })
        })
        if (isStaffView) (shifts as VenueStaffScheduleOwnShiftDto[]).forEach((shift) => body.appendChild(renderOwnShift(shift)))
        else (shifts as VenueStaffScheduleAdminShiftDto[]).forEach((shift) => body.appendChild(renderAdminShift(shift)))
        update()
        append(day, toggle, body)
      }
      refs.list.appendChild(day)
    }

    const total = isStaffView ? ownShifts.length : adminShifts.length
    if (!total) {
      refs.list.prepend(
        el('section', {
          className: 'card venue-schedule-empty',
          text: isStaffView
            ? 'На этой неделе у вас нет смен.'
            : scheduleDuty?.mode === 'SHIFT'
              ? 'На этой неделе смен нет. Добавьте смену, чтобы предоставить сотруднику доступ к работе.'
              : 'На этой неделе смен нет. График необязателен и не блокирует текущую работу заведения.'
        })
      )
    }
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
    if (result.data.timezone?.trim()) {
      timezone = result.data.timezone
      refs.timezoneCopy.textContent = `Все даты и время указаны в часовом поясе заведения: ${timezone}.`
    }
    if (admin.dateInput.value === date) {
      syncEffectiveHoursForForm(applyAuto)
      if (!editingShift && !restoringShift) reconcileBulkAssignments(resetChoices)
    }
    return true
  }

  const setLoading = () => {
    if (refs.admin) refs.admin.addButton.disabled = true
    hideError()
    setStatus('Загрузка графика…')
    refs.list.replaceChildren(
      el('section', { className: 'card venue-schedule-loading', text: 'Загружаем смены…' })
    )
  }

  function validRange(data: { venueId: number; from: string; to: string; venueToday: string; timezone: string; shifts: unknown[] }, from: string, to: string) {
    if (!data || data.venueId !== venueId || data.from !== from || data.to !== to ||
      !parseIsoDate(data.venueToday) || !data.timezone || !Array.isArray(data.shifts)) return false
    try { new Intl.DateTimeFormat('ru-RU', { timeZone: data.timezone }) } catch { return false }
    return true
  }

  function finishReadback(check: ScheduleReadback) {
    const { reply, date, action } = check
    const matched = reply?.every(saved => adminShifts.some(row =>
      row.id === saved.id && sameDraft(row, saved) && row.updatedAt === saved.updatedAt &&
      row.storedStatus === saved.storedStatus))
    const day = refs.list.querySelector<HTMLElement>(`[data-date="${date}"]`)
    if (matched && reply && day) {
      const first = reply[0]
      const result = reply.length === 1
        ? `${action} · ${first.displayName} · ${formatDate(date)} · ${formatInterval(first.startsAt, first.endsAt, first.endsNextDay)}`
        : `Смены сохранены · ${formatDate(date)} · ${reply.length}`
      const notice = el('p', { className: 'venue-schedule-receipt', text: result })
      notice.tabIndex = -1
      day.prepend(notice)
      focusPanel(notice)
      return
    }
    refs.error.dataset.severity = 'warn'
    refs.errorTitle.textContent = reply ? 'График изменился после записи' : 'Результат операции не подтверждён'
    refs.errorMessage.textContent = `Проверьте актуальный график на ${formatDate(date)}. Запрос на запись не повторялся.`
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

    refs.timezoneCopy.textContent = timezone
      ? isStaffView ? venueName + ' · Время заведения · ' + timezone : `Все даты и время указаны в часовом поясе заведения: ${timezone}.`
      : 'Часовой пояс заведения не загружен.'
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
      openCreateForm(venueToday, id)
    }
  }

  const setWeek = (nextStart: string, explicit: boolean) => {
    if (!discardEditor()) return
    if (weekStart !== nextStart) expandedDates.clear()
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
    admin.formTitle.textContent = profileId ? 'Назначить смену' : 'Добавить смены'
    admin.previewButton.textContent = 'Проверить смены'
    admin.profileField.hidden = true
    admin.bulkControls.hidden = false
    admin.dateInput.min = venueToday ?? ''
    admin.dateInput.max = venueToday ? addIsoDays(venueToday, 90) : ''
    admin.dateInput.value = selectedDate ?? (venueToday && weekStart < venueToday ? venueToday : weekStart)
    admin.startInput.value = ''
    admin.endInput.value = ''
    timeSource = 'AUTO'
    if (profileId) {
      // Keep the card's selection in view even in a large team.
      pinnedProfile = profileId
      selectProfile(profileId, admin)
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
    if (!loadAbort) {
      weekExplicitlyChanged = false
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
    if (!admin || !canManage || mutationPending) return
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
    admin.overnightHint.textContent = endsNextDay(admin.startInput.value, admin.endInput.value)
      ? `Предпросмотр: ${formatInterval(admin.startInput.value, admin.endInput.value, true)}.`
      : 'Если окончание не позже начала, смена завершится на следующий день.'
  }

  const handleDateChange = () => {
    const admin = refs.admin
    if (!admin || !admin.dateInput.value) return
    invalidateBatchConfirmation()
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
      showToast('Заполните сотрудника, дату и время смены')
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
      showToast('Выберите дату смен')
      return null
    }
    if (!bulkAssignments.size) {
      showToast('Выберите хотя бы одного сотрудника')
      return null
    }
    const normalized: VenueStaffScheduleBatchAssignmentRequest[] = []
    for (const assignment of bulkAssignments.values()) {
      const name = profileNameFor(assignment.staffProfileId)
      if (!assignment.startsAt || !assignment.endsAt) {
        showToast(`Укажите время для сотрудника: ${name}`)
        return null
      }
      if (assignment.conflict) {
        showToast(`${name}: ${assignment.conflict}`)
        return null
      }
      if (!assignment.operation) {
        showToast(`${name}: выберите «Восстановить» или уберите сотрудника`)
        return null
      }
      if (assignment.operation === 'RESTORE' && !assignment.existingShift?.updatedAt) {
        showToast(`${name}: обновите данные отменённой смены`)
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
        if (single) append(summary, el('strong', { text: name }), el('p', { text: 'Время работы · ' + work }))
        else summary.appendChild(el('p', {
          text: `${name} · ${assignment.operation === 'CREATE' ? 'создание' : 'восстановление'} · ${work}`
        }))
        addWindow(summary, assignment)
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
    addWindow(summary, { ...draft, opensWindow: editingShift?.opensWindow })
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
    if (!admin || !canManage || mutationPending) return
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
    if (shift.isGuestVisible) {
      summary.appendChild(
        el('p', {
          className: 'venue-schedule-active-warning',
          text: 'Сотрудник перестанет отображаться в «Сегодня работают», пока «Сегодня на смене» не будет отмечено снова.'
        })
      )
    }
    admin.confirmationSummary.replaceChildren(summary)
    admin.confirmButton.textContent = 'Отменить смену'
    admin.confirmButton.className = 'button-danger'
    admin.confirmationCard.hidden = false
    showPanel('confirm')
    focusPanel(admin.confirmationTitle)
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
    refs.errorMessage.textContent =
      error.message?.trim() ||
      (error.code === ApiErrorCodes.STAFF_SHIFT_CANCELED_CONFLICT
        ? 'Одна из смен была отменена. Выберите её явное восстановление.'
        : single ? 'Проверьте сотрудника и интервал ещё раз.' : 'Пакет отклонён целиком. Проверьте сотрудников и интервалы ещё раз.')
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
    weekExplicitlyChanged = true
    expandedDates.add(date)
    resetEditor()
    options.navigatePanel?.('#/shifts', true)
    updateWeekControls()
    await load({ date, reply, action })
  }

  const disposables: Array<() => void> = []
  disposables.push(
    on(refs.refreshButton, 'click', () => {
      if (!discardEditor()) return
      refs.refreshButton.focus({ preventScroll: true })
      options.navigatePanel?.('#/shifts', true)
      void load()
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
    const invalidatePreview = () => {
      editorDirty = true
      options.onDraftChange?.()
      editorVersion += 1
      previewPending = false
      admin.previewButton.disabled = false
      invalidateBatchConfirmation()
    }
    disposables.push(
      on(admin.formCard, 'input', invalidatePreview),
      on(admin.formCard, 'change', invalidatePreview),
      on(admin.formCard, 'click', (event) => { if (event.target !== admin.previewButton) invalidatePreview() }),
      on(admin.addButton, 'click', () => openCreateForm()),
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
