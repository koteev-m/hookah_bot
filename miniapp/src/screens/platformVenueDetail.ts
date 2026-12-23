import './platformVenueCockpit.css'
import { browserInvitation } from './browserInvitation'
import { getTelegramContext } from '../shared/telegram'
import { mountPlatformInvoiceCorrection, pendingInvoiceCorrectionIds } from './platformInvoiceCorrection'
import { mountPlatformVenueHistory } from './platformVenueHistory'
import { mountVenuePublicLink } from './venuePublicLink'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  platformAddCourtesyDays,
  platformAssignOwner,
  platformChangeVenueStatus,
  platformCreateOwnerInvite,
  platformEnsureBillingCheckout,
  platformGetBilling,
  platformGetSubscription,
  platformGetVenue,
  platformMarkInvoicePaid,
  platformResumeSubscription,
  platformRevokeOwner,
  platformSearchUsers,
  platformUpdatePriceSchedule,
  platformUpdateSubscription
} from '../shared/api/platformApi'
import type { OwnerBillingInvoiceDto, OwnerBillingOverviewResponse } from '../shared/api/billingDtos'
import type {
  PlatformOwnerInviteResponse,
  PlatformPriceScheduleItemDto,
  PlatformSubscriptionSettingsResponse,
  PlatformUserDto,
  PlatformVenueDetailResponse
} from '../shared/api/platformDtos'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import { append, el, on } from '../shared/ui/dom'
import { presentApiError, type ApiErrorAction } from '../shared/ui/apiErrorPresenter'
import { renderErrorDetails } from '../shared/ui/errorDetails'
import { renderBillingInvoices } from '../shared/ui/billingInvoices'
import { currentPayableInvoice, invoiceStatusLabel, subscriptionBlocksGuest, subscriptionStatusLabel } from '../shared/ui/billingStatus'
import { guestAvailabilityRows, publicationRow } from '../shared/ui/venueAvailability'
import { billingCoverage, formatBillingDate, freePeriodGuidance } from '../shared/ui/billingDates'
import { formatPrice } from '../shared/ui/price'
import { showToast } from '../shared/ui/toast'

export type PlatformVenueDetailOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  focusHeadingOnLoad?: boolean
  section?: PlatformVenueSection
  onSectionChange: (section?: PlatformVenueSection) => void
  onBack: () => void
  pipelineBack?: () => void
  pipelineBackLabel?: string
  bindSectionNavigation: (show: (section?: PlatformVenueSection) => void) => void
}

const sectionLabels = {
  details: 'Основные сведения',
  access: 'Владельцы и доступ',
  billing: 'Подписка и счета',
  publication: 'Публикация и гостевая ссылка',
  history: 'История операций'
}

export type PlatformVenueSection = keyof typeof sectionLabels

export function parsePlatformVenueSection(value?: string): PlatformVenueSection | undefined {
  return value && Object.hasOwn(sectionLabels, value) ? value as PlatformVenueSection : undefined
}

type DetailRefs = {
  overview: HTMLElement
  overviewFacts: HTMLElement
  sectionLinks: Map<PlatformVenueSection, HTMLButtonElement>
  panes: Record<PlatformVenueSection, HTMLElement>
  sectionTitle: HTMLHeadingElement
  back: HTMLButtonElement
  publicationFacts: HTMLDivElement
  accessSubtext: HTMLElement
  billingSubtext: HTMLElement
  status: HTMLParagraphElement
  error: HTMLDivElement
  errorTitle: HTMLHeadingElement
  errorMessage: HTMLParagraphElement
  errorActions: HTMLDivElement
  errorDetails: HTMLDivElement
  summaryTitle: HTMLHeadingElement
  summaryInfo: HTMLDivElement
  ownersList: HTMLDivElement
  statusButtons: HTMLDivElement
  userSearch: HTMLInputElement
  userResults: HTMLDivElement
  selectedUserLabel: HTMLParagraphElement
  assignButton: HTMLButtonElement
  inviteDuration: HTMLSelectElement
  inviteButton: HTMLButtonElement
  inviteResult: HTMLDivElement
  inviteCode: HTMLSpanElement
  inviteExpires: HTMLSpanElement
  inviteInstructions: HTMLParagraphElement
  inviteLink: HTMLAnchorElement
  inviteCopyButton: HTMLButtonElement
  browserInvite: HTMLDivElement
  trialEndInput: HTMLInputElement
  paidStartInput: HTMLInputElement
  basePriceInput: HTMLInputElement
  overridePriceInput: HTMLInputElement
  currencyLabel: HTMLSpanElement
  saveSubscriptionButton: HTMLButtonElement
  scheduleList: HTMLDivElement
  addScheduleButton: HTMLButtonElement
  saveScheduleButton: HTMLButtonElement
  resumeForm: HTMLDivElement
  resumeReason: HTMLInputElement
  resumeButton: HTMLButtonElement
  resumeFeedback: HTMLParagraphElement
  billingSummary: HTMLDivElement
  billingRefreshButton: HTMLButtonElement
  billingEnsureCheckoutButton: HTMLButtonElement
  billingOpenCheckoutButton: HTMLButtonElement
  billingCourtesyDaysInput: HTMLInputElement
  billingCourtesyReasonInput: HTMLInputElement
  billingAddCourtesyButton: HTMLButtonElement
  billingInvoices: HTMLDivElement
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

function labeledField(labelText: string, input: HTMLInputElement, helperText?: string) {
  const label = document.createElement('label')
  label.className = 'venue-form-row'
  append(label, el('span', { className: 'field-label', text: labelText }), input)
  if (helperText) {
    label.appendChild(el('p', { className: 'venue-order-sub', text: helperText }))
  }
  return label
}

function buildDetailDom(root: HTMLDivElement): DetailRefs {
  const wrapper = el('div', { className: 'venue-settings platform-venue-cockpit' })
  const overview = el('section', { className: 'platform-venue-stack' })
  const overviewFacts = el('section', { className: 'card platform-venue-facts' })
  overviewFacts.hidden = true
  overviewFacts.setAttribute('aria-label', 'Состояние заведения')
  const sections = el('div', { className: 'platform-venue-sections' })
  const sectionLinks = new Map<PlatformVenueSection, HTMLButtonElement>()
  const accessSubtext = el('span', { className: 'platform-venue-muted', text: 'Назначения и приглашения' })
  const billingSubtext = el('span', { className: 'platform-venue-muted', text: 'Счета, оплата и тариф' })
  const labels = [
    ['billing', billingSubtext],
    ['details', null],
    ['access', accessSubtext],
    ['publication', null],
    ['history', null]
  ] as const
  for (const [section, subtitle] of labels) {
    const button = el('button', { className: 'button-secondary platform-venue-section-link' })
    const label = el('span')
    append(label, el('strong', { text: sectionLabels[section] }))
    if (subtitle) append(label, subtitle)
    append(button, label)
    button.dataset.section = section
    sectionLinks.set(section, button)
    append(sections, button)
  }
  append(overview, overviewFacts, sections)
  const panes = {
    details: el('section', { className: 'platform-venue-stack' }),
    access: el('section', { className: 'platform-venue-stack' }),
    billing: el('section', { className: 'platform-venue-stack' }),
    publication: el('section', { className: 'platform-venue-stack' }),
    history: el('section', { className: 'platform-venue-stack' })
  }
  const back = el('button', { className: 'button-small button-secondary platform-venue-back', text: '‹ Заведения' })
  const sectionTitle = el('h3', { className: 'platform-venue-section-title' })
  sectionTitle.id = 'platform-venue-section-heading'
  sectionTitle.tabIndex = -1
  for (const pane of Object.values(panes)) pane.setAttribute('aria-labelledby', sectionTitle.id)

  const summaryCard = el('div', { className: 'platform-venue-heading' })
  const summaryTitle = el('h2', { text: 'Заведение' })
  summaryTitle.id = 'platform-venue-detail-heading'
  summaryTitle.dataset.platformVenueDetailHeading = 'true'
  summaryTitle.tabIndex = -1
  const summaryInfo = el('div', { className: 'card platform-venue-facts' })
  const ownersTitle = el('h4', { text: 'Владельцы' })
  const ownersList = el('div', { className: 'venue-staff-list' })
  append(summaryCard, back, summaryTitle, sectionTitle)
  append(panes.details, summaryInfo)

  const statusCard = el('div', { className: 'card' })
  const statusTitle = el('h4', { text: 'Публикация заведения' })
  const publicationFacts = el('div', { className: 'platform-venue-facts' })
  const statusButtons = el('div', { className: 'venue-inline-actions' })
  append(statusCard, statusTitle, publicationFacts, statusButtons)
  append(panes.publication, statusCard)

  const ownersCard = el('div', { className: 'card' })
  append(ownersCard, ownersTitle, ownersList)
  const ownersHeader = el('h4', { text: 'Назначить владельца' })
  const searchRow = el('div', { className: 'venue-form-row' })
  const userSearch = document.createElement('input')
  userSearch.className = 'venue-input'
  userSearch.placeholder = 'Имя или @username'
  userSearch.setAttribute('aria-label', 'Поиск пользователя')
  const userResults = el('div', { className: 'venue-staff-list' })
  const selectedUserLabel = el('p', { className: 'venue-order-sub', text: 'Пользователь не выбран.' })
  append(searchRow, userSearch)

  const assignButton = el('button', { text: 'Назначить владельца' }) as HTMLButtonElement
  const assignRow = el('div', { className: 'venue-inline-actions' })
  append(assignRow, assignButton)
  append(ownersCard, ownersHeader, searchRow, selectedUserLabel, userResults, assignRow)

  const inviteCard = el('div', { className: 'card' })
  const inviteTitle = el('h4', { text: 'Приглашение владельца' })
  const inviteRow = el('div', { className: 'venue-form-row' })
  const durationField = el('div', { className: 'ownership-field' })
  const inviteDuration = el('select', { className: 'venue-input' })
  inviteDuration.setAttribute('aria-label', 'Срок действия приглашения')
  const durations = [
    { label: 'По умолчанию', value: '' },
    { label: '1 час', value: '3600' },
    { label: '1 день', value: '86400' },
    { label: '3 дня', value: '259200' },
    { label: '7 дней', value: '604800' },
    { label: '30 дней', value: '2592000' }
  ]
  for (const { label, value } of durations) inviteDuration.add(new Option(label, value))
  const durationLabel = el('label', { className: 'field-label', text: 'Срок действия' })
  inviteDuration.id = 'platform-owner-invite-duration'
  durationLabel.htmlFor = inviteDuration.id
  const inviteButton = el('button', { text: 'Создать приглашение' }) as HTMLButtonElement
  append(durationField, durationLabel, inviteDuration)
  append(inviteRow, durationField, inviteButton)
  const inviteResult = el('div', { className: 'venue-invite-result' })
  inviteResult.hidden = true
  const inviteCode = el('span')
  const inviteExpires = el('span')
  const inviteInstructions = el('p', { text: '' })
  const inviteLink = document.createElement('a')
  inviteLink.className = 'venue-link-code'
  inviteLink.target = '_blank'
  inviteLink.rel = 'noopener'
  const browserInvite = el('div')
  const inviteCopyButton = el('button', { className: 'button-small', text: 'Скопировать' }) as HTMLButtonElement
  append(
    inviteResult,
    el('p', { text: 'Код:' }),
    inviteCode,
    el('p', { text: 'Истекает:' }),
    inviteExpires,
    inviteInstructions,
    inviteLink,
    inviteCopyButton,
    browserInvite
  )
  append(inviteCard, inviteTitle,
    el('p', { className: 'field-help', text: 'Первый владелец может принять приглашение на сайте без Telegram. Передавайте код только будущему владельцу. После принятия он получит права владельца.' }),
    inviteRow, inviteResult)
  append(panes.access, ownersCard, inviteCard)

  const subscriptionCard = el('div', { className: 'card' })
  const subscriptionTitle = el('h4', { text: 'Подписка и цены' })
  const subscriptionForm = el('div', { className: 'venue-form-grid' })
  const trialEndInput = document.createElement('input')
  trialEndInput.className = 'venue-input'
  trialEndInput.type = 'date'
  const paidStartInput = document.createElement('input')
  paidStartInput.className = 'venue-input'
  paidStartInput.type = 'date'
  const basePriceInput = document.createElement('input')
  basePriceInput.className = 'venue-input'
  basePriceInput.type = 'number'
  basePriceInput.min = '1'
  basePriceInput.step = '1'
  basePriceInput.placeholder = '3000'
  const overridePriceInput = document.createElement('input')
  overridePriceInput.className = 'venue-input'
  overridePriceInput.type = 'number'
  overridePriceInput.min = '1'
  overridePriceInput.step = '1'
  overridePriceInput.placeholder = '3000'
  const currencyLabel = el('span', { text: '' })
  const saveSubscriptionButton = el('button', { text: 'Сохранить настройки' }) as HTMLButtonElement
  append(
    subscriptionForm,
    labeledField('Пробный период до', trialEndInput),
    labeledField(
      'Платный период с',
      paidStartInput,
      'После даты начала платного периода можно создать счёт за текущий период.'
    ),
    labeledField('Базовая цена, ₽/мес', basePriceInput),
    labeledField('Индивидуальная цена для этой кальянной, ₽/мес', overridePriceInput),
    currencyLabel,
    saveSubscriptionButton
  )

  const scheduleDetails = document.createElement('details')
  scheduleDetails.className = 'venue-advanced-section'
  const scheduleSummary = el('summary', { text: 'Расширенные настройки: будущие изменения цены' })
  const scheduleTitle = el('h4', { text: 'Расписание цен' })
  const scheduleHelp = el('p', {
    className: 'venue-order-sub',
    text: 'Расписание цен нужно только если цена должна измениться в будущем. Для обычной цены используйте поле индивидуальной цены.'
  })
  const scheduleList = el('div', { className: 'venue-menu-categories' })
  const scheduleActions = el('div', { className: 'venue-inline-actions' })
  const addScheduleButton = el('button', { text: 'Добавить строку' }) as HTMLButtonElement
  const saveScheduleButton = el('button', { text: 'Сохранить расписание' }) as HTMLButtonElement
  append(scheduleActions, addScheduleButton, saveScheduleButton)
  append(scheduleDetails, scheduleSummary, scheduleTitle, scheduleHelp, scheduleList, scheduleActions)
  append(subscriptionCard, subscriptionTitle, subscriptionForm, scheduleDetails)

  const billingCard = el('div', { className: 'card' })
  const billingTitle = el('h4', { text: 'Счета и оплата' })
  const billingSummary = el('div', { className: 'venue-summary' }) as HTMLDivElement
  const billingActions = el('div', { className: 'venue-inline-actions' })
  const billingRefreshButton = el('button', {
    className: 'button-small button-secondary',
    text: 'Обновить'
  }) as HTMLButtonElement
  const billingEnsureCheckoutButton = el('button', {
    className: 'button-small',
    text: 'Создать счёт/ссылку'
  }) as HTMLButtonElement
  const billingOpenCheckoutButton = el('button', {
    className: 'button-small button-secondary',
    text: 'Открыть оплату'
  }) as HTMLButtonElement
  const billingCourtesyDaysInput = document.createElement('input')
  billingCourtesyDaysInput.className = 'venue-input'
  billingCourtesyDaysInput.type = 'number'
  billingCourtesyDaysInput.min = '1'
  billingCourtesyDaysInput.step = '1'
  billingCourtesyDaysInput.placeholder = '3'
  const billingCourtesyReasonInput = document.createElement('input')
  billingCourtesyReasonInput.className = 'venue-input'
  billingCourtesyReasonInput.placeholder = 'Причина'
  const billingAddCourtesyButton = el('button', {
    className: 'button-small button-secondary',
    text: 'Добавить бесплатные дни'
  }) as HTMLButtonElement
  const courtesyForm = el('div', { className: 'venue-form-grid' })
  append(
    courtesyForm,
    labeledField('Бесплатные дни', billingCourtesyDaysInput),
    labeledField('Причина', billingCourtesyReasonInput),
    billingAddCourtesyButton
  )
  const resumeForm = document.createElement('div')
  resumeForm.hidden = true
  const resumeReason = document.createElement('input')
  resumeReason.className = 'venue-input'
  resumeReason.required = true
  const resumeButton = el('button', { className: 'button-small', text: 'Снять блокировку подписки' })
  const resumeFeedback = el('p')
  resumeFeedback.setAttribute('role', 'status')
  append(resumeForm, labeledField('Обоснование восстановления', resumeReason), resumeButton, resumeFeedback)
  const billingInvoices = el('div', { className: 'venue-staff-list' }) as HTMLDivElement
  append(billingActions, billingRefreshButton, billingEnsureCheckoutButton, billingOpenCheckoutButton)
  append(billingCard, billingTitle, billingActions, billingInvoices)
  const billingContext = el('div', { className: 'card' })
  append(billingContext, el('h4', { text: 'Состояние подписки' }), billingSummary, resumeForm, courtesyForm)
  append(panes.billing, billingCard, billingContext, subscriptionCard)

  const status = el('p', { className: 'status', text: '' })

  const error = el('div', { className: 'error-card' })
  error.hidden = true
  const errorTitle = el('h3')
  const errorMessage = el('p')
  const errorActions = el('div', { className: 'error-actions' })
  const errorDetails = el('div')
  append(error, errorTitle, errorMessage, errorActions, errorDetails)

  status.setAttribute('role', 'status')
  error.setAttribute('role', 'alert')
  append(wrapper, summaryCard, status, error, overview, ...Object.values(panes))
  root.replaceChildren(wrapper)

  return {
    overview, overviewFacts, sectionLinks, panes, sectionTitle, back, publicationFacts, accessSubtext, billingSubtext,
    status,
    error,
    errorTitle,
    errorMessage,
    errorActions,
    errorDetails,
    summaryTitle,
    summaryInfo,
    ownersList,
    statusButtons,
    userSearch,
    userResults,
    selectedUserLabel,
    assignButton,
    inviteDuration,
    inviteButton,
    inviteResult,
    inviteCode,
    inviteExpires,
    inviteInstructions,
    inviteLink,
    inviteCopyButton,
    browserInvite,
    trialEndInput,
    paidStartInput,
    basePriceInput,
    overridePriceInput,
    currencyLabel,
    saveSubscriptionButton,
    scheduleList,
    addScheduleButton,
    saveScheduleButton,
    resumeForm,
    resumeReason,
    resumeButton,
    resumeFeedback,
    billingSummary,
    billingRefreshButton,
    billingEnsureCheckoutButton,
    billingOpenCheckoutButton,
    billingCourtesyDaysInput,
    billingCourtesyReasonInput,
    billingAddCourtesyButton,
    billingInvoices
  }
}

function toDateInputValue(value: string | null | undefined) {
  if (!value) return ''
  return value.split('T')[0]
}

function mutationOutcomeUncertain(error: ApiErrorInfo) {
  return error.status === 0 || error.status === 408 || error.status >= 500
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString()
}

function formatMoney(amountMinor?: number | null, currency?: string | null) {
  if (amountMinor === null || amountMinor === undefined) return '—'
  return formatPrice(amountMinor, currency ?? 'RUB')
}

function minorToRublesInput(amountMinor?: number | null) {
  if (amountMinor === null || amountMinor === undefined || amountMinor < 0) return ''
  const rubles = amountMinor / 100
  return Number.isInteger(rubles) ? String(rubles) : String(rubles).replace('.', ',')
}

function paymentReasonLabel(reason?: string | null) {
  switch (reason) {
    case 'provider_not_configured':
      return 'Онлайн-оплата не подключена. Можно вести оплату вручную.'
    case 'external_checkout_unavailable':
      return 'Внешняя ссылка оплаты пока недоступна. Проверьте настройки оплаты или ведите оплату вручную.'
    case 'free_period':
      return 'Бесплатный период. Счёт за него не выставляется.'
    case 'missing_price':
      return 'Цена не задана. Укажите цену в блоке «Подписка и цены» и сохраните настройки.'
    case 'missing_billing_period':
      return 'Платный период не задан. Укажите дату начала платного периода.'
    case 'fake_provider_manual_only':
      return 'Онлайн-оплата не подключена. Можно вести оплату вручную.'
    case 'already_paid':
      return 'Текущий период уже оплачен.'
    case 'advance_window_not_open':
      return 'Следующий период ещё не в окне оплаты для владельца заведения.'
    default:
      return reason ? `Оплата недоступна: ${reason}` : 'Оплата недоступна.'
  }
}

function onlinePaymentStateLabel(overview: OwnerBillingOverviewResponse) {
  if (overview.paymentAvailable) {
    return 'Онлайн-оплата: доступна'
  }
  return `Онлайн-оплата: недоступна. ${paymentReasonLabel(overview.unavailableReason)}`
}

function billingNextStep(overview: OwnerBillingOverviewResponse) {
  const publicationSuspended = overview.venueStatus?.toUpperCase() === 'SUSPENDED'
  if (overview.subscriptionStatus.toLowerCase() === 'suspended_by_platform') {
    const step = 'Проверьте счета и основание ограничения. Для восстановления используйте «Снять блокировку подписки».'
    return publicationSuspended ? `${step} Ограничение публикации проверяется отдельно в разделе «Публикация и гостевая ссылка».` : step
  }
  if (subscriptionBlocksGuest(overview)) {
    return 'Проверьте настройки подписки и состояние счетов перед восстановлением доступа.'
  }
  if (publicationSuspended) return 'Проверьте доступные действия в разделе «Публикация и гостевая ссылка».'
  const free = freePeriodGuidance(overview)
  if (free) return free
  if (overview.priceMinor == null) {
    return paymentReasonLabel('missing_price')
  }
  if (!(overview.settingsPaidStartDate ?? overview.paidStartAt)) {
    return paymentReasonLabel('missing_billing_period')
  }
  const invoice = currentPayableInvoice(overview)
  if (invoice) {
    if (overview.paymentAvailable) {
      return 'Счёт создан. Можно открыть внешнюю ссылку оплаты.'
    }
    return `Счёт создан. ${paymentReasonLabel(overview.unavailableReason)}`
  }
  if (overview.basePaidThrough) {
    return 'Оплата за указанный период учтена.'
  }
  if (canEnsureCheckout(overview)) {
    return 'Настройки заполнены. Создайте счёт для текущего периода.'
  }
  return paymentReasonLabel(overview.unavailableReason)
}

function ensureResultToast(overview: OwnerBillingOverviewResponse) {
  if (overview.paymentAvailable) {
    return 'Ссылка оплаты готова'
  }
  if (currentPayableInvoice(overview)) {
    return 'Счёт создан для ручной оплаты'
  }
  return paymentReasonLabel(overview.unavailableReason)
}

function canEnsureCheckout(overview: OwnerBillingOverviewResponse | null) {
  if (!overview) return false
  if (!(overview.platformCheckoutEnsureAvailable ?? overview.checkoutEnsureAvailable)) return false
  if (!overview.priceMinor) return false
  if (!(overview.settingsPaidStartDate ?? overview.paidStartAt)) return false
  return true
}


function paidThroughRows(overview: OwnerBillingOverviewResponse) {
  return billingCoverage(overview).map(text => el('p', { text }))
}

function nextPeriodText(overview: OwnerBillingOverviewResponse) {
  if (!overview.nextInvoicePeriodStart || !overview.nextInvoicePeriodEnd) return null
  return `Следующий период: ${formatBillingDate(overview.nextInvoicePeriodStart)} — ${formatBillingDate(
    overview.nextInvoicePeriodEnd
  )}`
}

function safeCheckoutUrl(url?: string | null) {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

function formatOwnerName(owner: PlatformVenueDetailResponse['owners'][number]) {
  const name = [owner.firstName, owner.lastName].filter(Boolean).join(' ')
  if (name) return name
  if (owner.username) return owner.username
  return `User ${owner.userId}`
}

function renderScheduleRow(
  item: PlatformPriceScheduleItemDto,
  onRemove: () => void
): HTMLDivElement {
  const row = el('div', { className: 'venue-menu-item' })
  row.dataset.role = 'schedule-row'
  const info = el('div', { className: 'venue-menu-item-info' })
  const effectiveInput = document.createElement('input')
  effectiveInput.className = 'venue-input'
  effectiveInput.type = 'date'
  effectiveInput.value = toDateInputValue(item.effectiveFrom)
  effectiveInput.dataset.role = 'schedule-date'

  const priceInput = document.createElement('input')
  priceInput.className = 'venue-input'
  priceInput.type = 'number'
  priceInput.min = '1'
  priceInput.step = '1'
  priceInput.placeholder = '3000'
  priceInput.value = minorToRublesInput(item.priceMinor)
  priceInput.dataset.role = 'schedule-price'

  const currency = el('p', { className: 'venue-order-sub', text: item.currency })
  append(
    info,
    el('p', { className: 'field-label', text: 'Дата начала цены' }),
    effectiveInput,
    el('p', { className: 'field-label', text: 'Цена, ₽/мес' }),
    priceInput,
    currency
  )

  const actions = el('div', { className: 'venue-menu-item-actions' })
  const removeButton = el('button', { className: 'button-small button-secondary', text: 'Удалить' }) as HTMLButtonElement
  removeButton.addEventListener('click', onRemove)
  append(actions, removeButton)

  append(row, info, actions)
  return row
}

export function renderPlatformVenueDetailScreen(options: PlatformVenueDetailOptions) {
  const { root, backendUrl, isDebug, venueId, focusHeadingOnLoad = false } = options
  if (!root) return () => undefined
  const refs = buildDetailDom(root)
  const { dispose: disposePublicLink, refresh: refreshPublicLink } = mountVenuePublicLink(refs.panes.publication, backendUrl, isDebug, venueId, true)
  const deps = buildApiDeps(isDebug)
  const history = mountPlatformVenueHistory(refs.panes.history, backendUrl, venueId, deps)
  let currentSection: PlatformVenueSection | undefined
  let sectionVisit = 0
  const showSection = (section?: PlatformVenueSection, focus = true) => {
    const previous = currentSection
    currentSection = section
    if (previous === 'history' && section !== 'history') history.close()
    if (section === 'history' && previous !== 'history') history.open()
    sectionVisit++
    refs.overview.hidden = !!section
    refs.sectionTitle.hidden = !section
    refs.sectionTitle.textContent = section ? sectionLabels[section] : ''
    refs.back.textContent = options.pipelineBack && options.section === section
      ? `‹ ${options.pipelineBackLabel}`
      : section ? '‹ Обзор' : '‹ Заведения'
    for (const [name, pane] of Object.entries(refs.panes)) pane.hidden = name !== section
    if (focus) {
      window.scrollTo(0, 0)
      const target = section ? refs.sectionTitle : previous ? refs.sectionLinks.get(previous) : refs.summaryTitle
      target?.focus({ preventScroll: true })
    }
  }
  options.bindSectionNavigation(showSection)
  showSection(options.section, false)
  window.scrollTo(0, 0)
  const disposeNavigation = Array.from(refs.sectionLinks, ([section, button]) =>
    on(button, 'click', () => options.onSectionChange(section)))
  disposeNavigation.push(on(refs.back, 'click', () => {
    if (options.pipelineBack && options.section === currentSection) options.pipelineBack()
    else if (currentSection) options.onSectionChange()
    else options.onBack()
  }))

  let disposed = false
  let venueAbort: AbortController | null = null
  let subscriptionAbort: AbortController | null = null
  let billingAbort: AbortController | null = null
  let searchAbort: AbortController | null = null
  let loadSeq = 0
  let searchDebounce: ReturnType<typeof setTimeout> | null = null
  let selectedUser: PlatformUserDto | null = null
  let currentVenue: PlatformVenueDetailResponse | null = null
  let currentSubscription: PlatformSubscriptionSettingsResponse | null = null
  let currentBilling: OwnerBillingOverviewResponse | null = null
  let currentInvite: PlatformOwnerInviteResponse | null = null
  let scheduleItems: PlatformPriceScheduleItemDto[] = []
  let isLoading = false
  let isAssigning = false
  const unconfirmedAssignments = new Set<number>()
  let isUpdatingSettings = false
  let isUpdatingSchedule = false
  let isUpdatingStatus = false
  let isEnsuringCheckout = false
  let isResuming = false
  let isAddingCourtesyDays = false
  const courtesyActor = getTelegramContext().telegramUserId
  let isMarkingInvoicePaid = false
  let isInviting = false
  let isRevokingOwner = false
  let headingFocusFrame: number | null = null
  let headingFocused = false

  const focusHeadingAfterRender = () => {
    if (!focusHeadingOnLoad || headingFocused || disposed) return
    if (headingFocusFrame != null) window.cancelAnimationFrame(headingFocusFrame)
    headingFocusFrame = window.requestAnimationFrame(() => {
      headingFocusFrame = null
      if (disposed || headingFocused || !refs.summaryTitle.isConnected) return
      headingFocused = true
      const heading = currentSection ? refs.sectionTitle : refs.summaryTitle
      heading.focus({ preventScroll: true })
    })
  }

  const setStatus = (text: string) => {
    refs.status.textContent = text
  }

  const hideError = () => {
    refs.error.hidden = true
  }

  const showError = (error: ApiErrorInfo, retry?: () => void, hint?: string) => {
    const normalized = normalizeErrorCode(error)
    if (normalized === ApiErrorCodes.UNAUTHORIZED || normalized === ApiErrorCodes.INITDATA_INVALID) {
      clearSession()
    }
    const presentation = presentApiError(error, { isDebug, scope: 'venue' })
    refs.error.dataset.severity = presentation.severity
    refs.errorTitle.textContent = presentation.title
    refs.errorMessage.textContent = hint ?? presentation.message
    const retryFromError = () => {
      hideError()
      void retry?.()
    }
    const actions: ApiErrorAction[] = retry
      ? presentation.actions.length
        ? presentation.actions.map((action) => (action.label === 'Повторить' ? { ...action, onClick: retryFromError } : action))
        : [{ label: 'Повторить', kind: 'primary', onClick: retryFromError }]
      : presentation.actions.filter(action => action.label !== 'Повторить')
    renderErrorActions(refs.errorActions, actions)
    renderErrorDetails(refs.errorDetails, error, { isDebug })
    refs.error.hidden = false
  }

  const setLoadingState = (value: boolean) => {
    isLoading = value
    refs.assignButton.disabled = value || !currentVenue || !selectedUser || isAssigning
    refs.inviteButton.disabled = value || !currentVenue || isInviting
    refs.saveSubscriptionButton.disabled = value || !currentSubscription || isUpdatingSettings
    refs.addScheduleButton.disabled = value || !currentSubscription
    refs.saveScheduleButton.disabled = value || !currentSubscription || isUpdatingSchedule
    refs.resumeButton.disabled = value || isResuming
    refs.billingRefreshButton.disabled = value
    refs.billingEnsureCheckoutButton.disabled = value || isEnsuringCheckout || !canEnsureCheckout(currentBilling)
    refs.billingOpenCheckoutButton.disabled = value || !safeCheckoutUrl(currentBilling?.checkoutUrl)
    refs.billingAddCourtesyButton.disabled = value || isAddingCourtesyDays || !currentBilling?.paidThrough
    updateActionButtons()
  }

  const updateActionButtons = () => {
    refs.statusButtons.querySelectorAll('button').forEach((button) => {
      button.disabled = isLoading || isUpdatingStatus
    })
    const canRevokeOwner = (currentVenue?.owners.length ?? 0) > 1
    refs.ownersList.querySelectorAll<HTMLButtonElement>('[data-role="owner-revoke"]').forEach((button) => {
      button.disabled = isLoading || isRevokingOwner || !canRevokeOwner
    })
    refs.billingInvoices.querySelectorAll<HTMLButtonElement>('[data-role="mark-paid"]').forEach((button) => {
      button.disabled = isLoading || isMarkingInvoicePaid
    })
  }

  const publicationStatus = () => currentBilling?.venueStatus ?? currentVenue?.venue.status

  const renderOverview = () => {
    if (!currentVenue) return
    const status = publicationStatus()
    const availability = guestAvailabilityRows(currentBilling?.guestAvailability, status, currentBilling ?? undefined)
    const publication = [publicationRow(status), ...availability]
    refs.publicationFacts.replaceChildren(...publication)
    const invoice = currentBilling ? currentPayableInvoice(currentBilling) : null
    refs.overviewFacts.replaceChildren(
      publicationRow(status),
      ...guestAvailabilityRows(currentBilling?.guestAvailability, status, currentBilling ?? undefined),
      el('p', { text: currentBilling
        ? `Подписка: ${subscriptionStatusLabel(currentBilling.subscriptionStatus)}`
        : 'Подписка: не подтверждена' })
    )
    refs.overviewFacts.hidden = false
    refs.billingSubtext.textContent = invoice
      ? `К оплате #${invoice.id} · ${formatMoney(invoice.amountMinor, invoice.currency)}`
      : currentBilling ? 'Нет текущего счёта к оплате' : 'Счета, оплата и тариф'
    refs.accessSubtext.textContent = currentVenue.owners.length
      ? `Владельцев: ${currentVenue.owners.length}`
      : 'Владельцы не назначены'
  }

  const renderSummary = () => {
    if (!currentVenue) return
    refs.summaryTitle.textContent = currentVenue.venue.name
    refs.summaryInfo.replaceChildren(
      el('p', { text: `#${currentVenue.venue.id}` }),
      el('p', { text: `Создано: ${formatDateTime(currentVenue.venue.createdAt)}` }),
      el('p', { text: `Город: ${currentVenue.venue.city ?? '—'}` }),
      el('p', { text: `Адрес: ${currentVenue.venue.address ?? '—'}` })
    )
    renderOverview()
    refs.ownersList.replaceChildren()
    if (!currentVenue.owners.length) {
      refs.ownersList.appendChild(el('p', { className: 'venue-empty', text: 'Владельцы не назначены.' }))
    } else {
      const canRevokeOwner = currentVenue.owners.length > 1
      currentVenue.owners.forEach((owner) => {
        const row = el('div', { className: 'venue-staff-row' })
        const info = el('div', { className: 'venue-staff-info' })
        append(
          info,
          el('strong', { text: formatOwnerName(owner) }),
          el('p', { className: 'venue-order-sub', text: `User #${owner.userId} · ${owner.role}` })
        )
        const actions = el('div', { className: 'venue-staff-actions' })
        const revokeButton = el('button', {
          className: 'button-small button-danger',
          text: 'Отозвать'
        }) as HTMLButtonElement
        revokeButton.dataset.role = 'owner-revoke'
        revokeButton.disabled = isLoading || isRevokingOwner || !canRevokeOwner
        revokeButton.title = canRevokeOwner
          ? 'Отозвать OWNER доступ'
          : 'Нельзя отозвать последнего владельца'
        revokeButton.addEventListener('click', () => void handleRevokeOwner(owner))
        append(actions, revokeButton)
        append(row, info, actions)
        refs.ownersList.appendChild(row)
      })
    }
  }

  const renderInvite = () => {
    if (!currentInvite) {
      refs.browserInvite.replaceChildren()
      refs.inviteResult.hidden = true
      return
    }
    const invite = currentInvite
    refs.browserInvite.replaceChildren(browserInvitation(invite.code, 'Владелец', invite.expiresAt,
      () => !disposed && currentInvite === invite))
    refs.inviteCode.textContent = currentInvite.code
    refs.inviteExpires.textContent = formatDateTime(currentInvite.expiresAt)
    refs.inviteInstructions.textContent = currentInvite.instructions
    if (currentInvite.deepLink) {
      refs.inviteLink.textContent = currentInvite.deepLink
      refs.inviteLink.href = currentInvite.deepLink
      refs.inviteLink.hidden = false
    } else {
      refs.inviteLink.textContent = ''
      refs.inviteLink.href = '#'
      refs.inviteLink.hidden = true
    }
    refs.inviteResult.hidden = false
  }

  const renderSubscription = () => {
    if (!currentSubscription) return
    refs.trialEndInput.value = toDateInputValue(currentSubscription.settings.trialEndDate)
    refs.paidStartInput.value = toDateInputValue(currentSubscription.settings.paidStartDate)
    refs.basePriceInput.value = currentSubscription.settings.basePriceMinor != null
      ? minorToRublesInput(currentSubscription.settings.basePriceMinor)
      : ''
    refs.overridePriceInput.value = currentSubscription.settings.priceOverrideMinor != null
      ? minorToRublesInput(currentSubscription.settings.priceOverrideMinor)
      : ''
    refs.currencyLabel.textContent = `Валюта: ${currentSubscription.settings.currency}`
    scheduleItems = currentSubscription.schedule.map((item) => ({ ...item }))
    renderSchedule()
  }

  const renderBilling = () => {
    renderOverview()
    renderStatusButtons()
    refs.resumeForm.hidden = currentBilling?.subscriptionStatus !== 'suspended_by_platform'
    refs.billingEnsureCheckoutButton.hidden = currentBilling?.priceMinor === 0
    refs.billingOpenCheckoutButton.hidden = !safeCheckoutUrl(currentBilling?.checkoutUrl) &&
      (currentBilling?.priceMinor === 0 || currentBilling?.unavailableReason === 'fake_provider_manual_only')
    refs.billingSummary.replaceChildren()
    refs.billingInvoices.replaceChildren()
    refs.billingOpenCheckoutButton.disabled = isLoading || !safeCheckoutUrl(currentBilling?.checkoutUrl)
    refs.billingEnsureCheckoutButton.disabled = isLoading || isEnsuringCheckout || !canEnsureCheckout(currentBilling)
    refs.billingAddCourtesyButton.disabled = isLoading || isAddingCourtesyDays || !currentBilling?.paidThrough
    if (!currentBilling) {
      refs.billingSummary.appendChild(el('p', { className: 'venue-empty', text: 'Биллинг не загружен.' }))
      refs.billingInvoices.appendChild(el('p', { className: 'venue-empty', text: 'Счета не загружены.' }))
      return
    }

    const invoice = currentPayableInvoice(currentBilling)
    refs.billingSummary.replaceChildren(
      ...guestAvailabilityRows(currentBilling.guestAvailability, currentBilling.venueStatus, currentBilling),
      el('p', { text: `Статус подписки: ${subscriptionStatusLabel(currentBilling.subscriptionStatus)}` }),
      el('p', { text: `Цена: ${formatMoney(currentBilling.priceMinor, currentBilling.currency)}` }),
      el('p', {
        text: `Пробный период до: ${formatBillingDate(currentBilling.settingsTrialEndDate ?? currentBilling.trialEndAt)}`
      }),
      el('p', {
        text: `Платный период с: ${formatBillingDate(currentBilling.settingsPaidStartDate ?? currentBilling.paidStartAt)}`
      }),
      ...paidThroughRows(currentBilling),
      ...(subscriptionBlocksGuest(currentBilling) && currentBilling.lifecycleUpdatedAt
        ? [el('p', { text: `Статус подписки обновлён: ${formatBillingDate(currentBilling.lifecycleUpdatedAt)}` })]
        : []),
      ...(nextPeriodText(currentBilling) ? [el('p', { text: nextPeriodText(currentBilling)! })] : []),
      ...(currentBilling.courtesyDays ? [el('p', { text: `Бесплатные дни: ${currentBilling.courtesyDays}` })] : []),
      ...(!currentBilling.paidThrough
        ? [el('p', { text: 'Бесплатные дни можно добавить после оплаченного периода.' })]
        : []),
      el('p', { text: onlinePaymentStateLabel(currentBilling) }),
      el('p', {
        text: invoice
          ? `Текущий счёт к оплате: #${invoice.id} · ${invoiceStatusLabel(invoice.status)}`
          : 'Текущий счёт к оплате: нет'
      }),
      el('p', { text: `Что сделать дальше: ${billingNextStep(currentBilling)}` })
    )
    refs.billingEnsureCheckoutButton.textContent = currentBilling.paidThrough
      ? 'Создать счёт за следующий период'
      : 'Создать счёт/ссылку'
    refs.billingEnsureCheckoutButton.disabled = isLoading || isEnsuringCheckout || !canEnsureCheckout(currentBilling)
    refs.billingAddCourtesyButton.disabled = isLoading || isAddingCourtesyDays || !currentBilling.paidThrough

    for (const id of pendingInvoiceCorrectionIds({ backendUrl, venueId, actor: courtesyActor })) {
      append(refs.billingInvoices, correctionButton(id, true))
    }
    renderBillingInvoices(refs.billingInvoices, currentBilling, renderBillingInvoiceRow, afterId =>
      platformGetBilling(backendUrl, venueId, deps, undefined, afterId), invoice?.id)
    updateActionButtons()
  }

  const correctionButton = (invoiceId: number, pending: boolean) => {
    const correction = {
      backendUrl, venueId, invoiceId, actor: courtesyActor, deps,
      isCurrent: () => !disposed,
      confirmationScope: () => currentSection === 'billing' ? sectionVisit : null,
      onApplied: (result: { voidedInvoiceId: number; replacementInvoiceId?: number | null }) => {
        showToast(result.replacementInvoiceId
          ? `Счёт #${result.voidedInvoiceId} аннулирован. Новый счёт #${result.replacementInvoiceId}.`
          : `Счёт #${result.voidedInvoiceId} аннулирован. Новый счёт не выставлен.`)
        void loadBilling()
      }
    }
    const button = el('button', {
      className: 'button-small button-secondary',
      text: pending ? `Проверить исход исправления счёта #${invoiceId}` : 'Исправить счёт'
    }) as HTMLButtonElement
    button.addEventListener('click', () => mountPlatformInvoiceCorrection(correction, button))
    return button
  }

  const renderBillingInvoiceRow = (invoice: OwnerBillingInvoiceDto) => {
    const row = el('div', { className: 'venue-staff-row' })
    const info = el('div', { className: 'venue-staff-info' })
    append(
      info,
      el('strong', { text: `Счёт #${invoice.id} · ${invoiceStatusLabel(invoice.status)}` }),
      el('p', {
        className: 'venue-order-sub',
        text: `Период: ${formatBillingDate(invoice.periodStart)} — ${formatBillingDate(
          invoice.periodEnd
        )} включительно · ${formatMoney(
          invoice.amountMinor,
          invoice.currency
        )}`
      }),
      el('p', { className: 'venue-order-sub', text: `Срок оплаты: ${formatBillingDate(invoice.dueDate ?? invoice.dueAt)}` }),
      el('p', {
        className: 'venue-order-sub',
        text: invoice.paidAt ? `Оплачен: ${formatBillingDate(invoice.paidAt)}` : ''
      })
    )
    const actions = el('div', { className: 'venue-staff-actions' })
    const checkoutUrl = safeCheckoutUrl(invoice.checkoutUrl)
    if (checkoutUrl) {
      const openButton = el('button', {
        className: 'button-small button-secondary',
        text: 'Открыть оплату'
      }) as HTMLButtonElement
      openButton.addEventListener('click', () => window.open(checkoutUrl, '_blank', 'noopener'))
      append(actions, openButton)
    }
    const payable = invoice.status === 'OPEN' || invoice.status === 'PAST_DUE'
    if (payable) {
      const markPaidButton = el('button', {
        className: 'button-small',
        text: 'Отметить оплачено'
      }) as HTMLButtonElement
      markPaidButton.dataset.role = 'mark-paid'
      markPaidButton.addEventListener('click', () => void handleMarkInvoicePaid(invoice))
      append(actions, markPaidButton)
    }
    if (payable && currentBilling?.invoiceCorrectionAvailable === true &&
      !pendingInvoiceCorrectionIds({ backendUrl, venueId, actor: courtesyActor }).includes(invoice.id)) {
      append(info, correctionButton(invoice.id, false))
    }
    append(row, info, actions)
    return row
  }

  const renderSchedule = () => {
    refs.scheduleList.replaceChildren()
    if (!scheduleItems.length) {
      refs.scheduleList.appendChild(el('p', { className: 'venue-empty', text: 'Расписание пустое.' }))
    }
    scheduleItems.forEach((item, index) => {
      refs.scheduleList.appendChild(
        renderScheduleRow(item, () => {
          scheduleItems = scheduleItems.filter((_, itemIndex) => itemIndex !== index)
          renderSchedule()
        })
      )
    })
  }

  let renderedPublicationStatus: string | null | undefined
  const renderStatusButtons = () => {
    const status = publicationStatus()?.toUpperCase() ?? null
    if (renderedPublicationStatus === status) return
    renderedPublicationStatus = status
    refs.statusButtons.replaceChildren()
    if (!status || status === 'DELETED') {
      refs.statusButtons.appendChild(
        el('p', {
          className: 'venue-empty',
          text: status === 'DELETED' ? 'Заведение удалено. Действия недоступны.' : 'Статус не загружен.'
        })
      )
      return
    }
    const actions: Array<{ action: string; label: string; confirm: boolean }> = [
      ...(status === 'DRAFT' ? [{ action: 'publish', label: 'Опубликовать', confirm: false }] : []),
      ...(status === 'HIDDEN' ? [{ action: 'publish', label: 'Опубликовать', confirm: false }] : []),
      ...(status === 'PAUSED' ? [{ action: 'publish', label: 'Вернуть в работу', confirm: true }] : []),
      ...(status === 'SUSPENDED' ? [{ action: 'publish', label: 'Разблокировать и опубликовать', confirm: true }] : []),
      ...(status === 'ARCHIVED' ? [{ action: 'publish', label: 'Восстановить — сразу опубликует', confirm: true }] : []),
      ...(status === 'PUBLISHED' ? [{ action: 'hide', label: 'Скрыть', confirm: true }] : []),
      ...(status === 'PUBLISHED' ? [{ action: 'pause', label: 'Приостановить', confirm: true }] : []),
      ...(status !== 'SUSPENDED' && status !== 'ARCHIVED'
        ? [{ action: 'suspend', label: 'Заблокировать', confirm: true }]
        : []),
      ...(status !== 'ARCHIVED' ? [{ action: 'archive', label: 'Архивировать', confirm: true }] : []),
      { action: 'delete', label: 'Удалить', confirm: true }
    ]
    const dangerousActions = el('details', { className: 'platform-dangerous-actions' })
    const dangerousButtons = el('div', { className: 'venue-inline-actions' })
    append(dangerousActions, el('summary', { text: 'Опасные действия' }), dangerousButtons)
    actions.forEach((item) => {
      const dangerous = item.action === 'suspend' || item.action === 'archive' || item.action === 'delete'
      const button = el('button', {
        className: dangerous ? 'button-small button-danger' : 'button-small button-secondary',
        text: item.label
      })
      button.addEventListener('click', () => void handleStatusChange(item.action, item.confirm, item.label))
      const group = dangerous ? dangerousButtons : refs.statusButtons
      group.appendChild(button)
    })
    refs.statusButtons.appendChild(dangerousActions)
    updateActionButtons()
  }

  const loadVenue = async () => {
    venueAbort?.abort()
    venueAbort = new AbortController()
    const seq = ++loadSeq
    setStatus('Загрузка заведения...')
    hideError()
    const result = await platformGetVenue(backendUrl, venueId, deps, venueAbort.signal)
    if (disposed || seq !== loadSeq) return
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      setStatus('')
      showError(result.error, loadVenue)
      return
    }
    currentVenue = result.data
    renderSummary()
    focusHeadingAfterRender()
    renderStatusButtons()
    setLoadingState(isLoading)
    setStatus('')
  }

  const loadSubscription = async () => {
    subscriptionAbort?.abort()
    const controller = new AbortController()
    subscriptionAbort = controller
    const result = await platformGetSubscription(backendUrl, venueId, deps, controller.signal)
    if (disposed || subscriptionAbort !== controller) return
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      showError(result.error, loadSubscription)
      return
    }
    currentSubscription = result.data
    renderSubscription()
    setLoadingState(isLoading)
  }

  const loadBilling = async () => {
    billingAbort?.abort()
    const controller = new AbortController()
    billingAbort = controller
    const result = await platformGetBilling(backendUrl, venueId, deps, controller.signal)
    if (disposed || billingAbort !== controller) return false
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return false
      currentBilling = null
      renderBilling()
      showError(result.error, () => void loadBilling())
      return false
    }
    currentBilling = result.data
    renderBilling()
    return true
  }

  const loadAll = async () => {
    setLoadingState(true)
    await Promise.all([loadVenue(), loadSubscription(), loadBilling()])
    if (disposed) return
    setLoadingState(false)
  }

  const handleStatusChange = async (action: string, confirmAction: boolean, label: string) => {
    if (isUpdatingStatus) return
    if (confirmAction) {
      const ok = window.confirm(`Подтвердите действие: ${label}.`)
      if (!ok) return
    }
    isUpdatingStatus = true
    updateActionButtons()
    const result = await platformChangeVenueStatus(backendUrl, venueId, action, deps)
    isUpdatingStatus = false
    updateActionButtons()
    if (disposed) return
    if (!result.ok) {
      showError(result.error, () => void handleStatusChange(action, confirmAction, label))
      return
    }
    showToast('Статус обновлён')
    currentVenue = { ...currentVenue!, venue: result.data.venue }
    if (currentBilling) {
      currentBilling = { ...currentBilling, venueStatus: result.data.venue.status, guestAvailability: undefined }
    }
    renderSummary()
    renderBilling()
    updateActionButtons()
    await Promise.all([loadBilling(), refreshPublicLink()])
  }

  const renderUserResults = (users: PlatformUserDto[], query: string) => {
    refs.userResults.replaceChildren()
    if (!query) return
    if (!users.length) {
      refs.userResults.appendChild(el('p', { className: 'venue-empty', text: 'Пользователи не найдены.' }))
      return
    }
    users.forEach((user) => {
      const row = el('div', { className: 'venue-staff-row' })
      const info = el('div', { className: 'venue-staff-info' })
      append(
        info,
        el('strong', { text: user.displayName }),
        el('p', { className: 'venue-order-sub', text: `User #${user.userId}` }),
        el('p', { className: 'venue-order-sub', text: user.username ? `@${user.username}` : '' })
      )
      const actions = el('div', { className: 'venue-staff-actions' })
      const selectButton = el('button', { className: 'button-small', text: 'Выбрать' }) as HTMLButtonElement
      selectButton.addEventListener('click', () => {
        if (selectedUser?.userId !== user.userId) hideError()
        selectedUser = user
        refs.selectedUserLabel.textContent = `Выбран: ${user.displayName} (#${user.userId})`
        refs.assignButton.disabled = isLoading || isAssigning
      })
      append(actions, selectButton)
      append(row, info, actions)
      refs.userResults.appendChild(row)
    })
  }

  const clearSearchDebounce = () => {
    if (searchDebounce) {
      clearTimeout(searchDebounce)
      searchDebounce = null
    }
  }

  const searchUsers = async (query: string) => {
    if (query.length < 2) {
      searchAbort?.abort()
      searchAbort = null
      refs.userResults.replaceChildren()
      return
    }
    searchAbort?.abort()
    searchAbort = new AbortController()
    const result = await platformSearchUsers(backendUrl, query, deps, searchAbort.signal)
    if (disposed) return
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      showError(result.error, () => void searchUsers(query))
      return
    }
    renderUserResults(result.data.users, query)
  }

  const handleAssignOwner = async (user = selectedUser) => {
    if (!user || user.userId !== selectedUser?.userId || isAssigning) return
    isAssigning = true
    refs.assignButton.disabled = true
    hideError()
    const checkAssignment = () => platformGetVenue(backendUrl, venueId, deps)
    try {
      if (unconfirmedAssignments.has(user.userId)) {
        const current = await checkAssignment()
        if (disposed || selectedUser?.userId !== user.userId) return
        if (!current.ok) {
          showError(current.error, () => void handleAssignOwner(user))
          return
        }
        if (current.data.owners.some(owner => owner.userId === user.userId)) {
          unconfirmedAssignments.delete(user.userId)
          showToast(`${user.displayName} уже владелец заведения`)
          await loadVenue()
          return
        }
      }
      const result = await platformAssignOwner(backendUrl, venueId, { userId: user.userId, role: 'OWNER' }, deps)
      if (disposed) return
      if (!result.ok) {
        const uncertain = mutationOutcomeUncertain(result.error)
        if (uncertain) {
          unconfirmedAssignments.add(user.userId)
          const current = await checkAssignment()
          if (disposed) return
          if (current.ok && current.data.owners.some(owner => owner.userId === user.userId)) {
            unconfirmedAssignments.delete(user.userId)
            showToast(`Назначение владельца подтверждено: ${user.displayName}`)
            await loadVenue()
            return
          }
        }
        if (selectedUser?.userId !== user.userId) return
        showError(result.error, () => void handleAssignOwner(user), uncertain
          ? `Назначение ${user.displayName} пока не подтверждено. При повторе сначала проверим список владельцев.`
          : undefined)
        return
      }
      unconfirmedAssignments.delete(user.userId)
      showToast(result.data.alreadyMember ? `${user.displayName} уже владелец заведения` : `Владелец назначен: ${user.displayName}`)
      await loadVenue()
    } finally {
      isAssigning = false
      refs.assignButton.disabled = isLoading || !selectedUser
    }
  }

  const handleRevokeOwner = async (owner: PlatformVenueDetailResponse['owners'][number]) => {
    if (isRevokingOwner) return
    if ((currentVenue?.owners.length ?? 0) <= 1) {
      showToast('Нельзя отозвать последнего владельца')
      return
    }
    const ok = window.confirm(`Отозвать OWNER доступ у ${formatOwnerName(owner)} (#${owner.userId})?`)
    if (!ok) return
    isRevokingOwner = true
    updateActionButtons()
    hideError()
    const result = await platformRevokeOwner(backendUrl, venueId, owner.userId, deps)
    isRevokingOwner = false
    updateActionButtons()
    if (disposed) return
    if (!result.ok) {
      showError(result.error, () => void handleRevokeOwner(owner))
      return
    }
    showToast('Владелец отозван')
    await loadVenue()
  }

  const handleInvite = async () => {
    if (isInviting) return
    const ttl = refs.inviteDuration.value ? Number(refs.inviteDuration.value) : null
    isInviting = true
    refs.inviteButton.disabled = true
    hideError()
    const result = await platformCreateOwnerInvite(
      backendUrl,
      venueId,
      { ttlSeconds: ttl },
      deps
    )
    isInviting = false
    refs.inviteButton.disabled = isLoading
    if (disposed) return
    if (!result.ok) {
      const hint = mutationOutcomeUncertain(result.error)
        ? 'Результат создания неизвестен. Кнопка «Создать приглашение» выпустит новое приглашение.'
        : result.error.message?.startsWith('ttlSeconds must be <=')
          ? 'Этот срок превышает лимит. Выберите более короткий срок или «По умолчанию».'
          : undefined
      showError(result.error, undefined, hint)
      return
    }
    currentInvite = result.data
    renderInvite()
    showToast('Приглашение владельца создано')
  }

  const handleCopyInvite = async () => {
    if (!currentInvite) return
    try {
      await navigator.clipboard.writeText(currentInvite.copyText)
      showToast('Скопировано')
    } catch {
      showToast('Не удалось скопировать')
    }
  }

  const parseRublesToMinor = (value: string) => {
    if (!value.trim()) return null
    const parsed = Number(value.trim().replace(',', '.'))
    if (!Number.isFinite(parsed)) return null
    if (parsed <= 0) return null
    return Math.round(parsed * 100)
  }

  const handleSubscriptionSave = async () => {
    if (isUpdatingSettings) return
    if (!currentSubscription) return
    const basePriceMinor = parseRublesToMinor(refs.basePriceInput.value)
    const priceOverrideMinor = parseRublesToMinor(refs.overridePriceInput.value)
    const savedFreeBase = currentSubscription.settings.basePriceMinor === 0 && refs.basePriceInput.value.trim() === '0'
    const savedFreeOverride = currentSubscription.settings.priceOverrideMinor === 0 && refs.overridePriceInput.value.trim() === '0'
    if (!savedFreeBase && refs.basePriceInput.value.trim() && basePriceMinor === null) {
      showToast('Базовая цена в рублях должна быть больше 0')
      return
    }
    if (!savedFreeOverride && refs.overridePriceInput.value.trim() && priceOverrideMinor === null) {
      showToast('Индивидуальная цена в рублях должна быть больше 0')
      return
    }
    isUpdatingSettings = true
    refs.saveSubscriptionButton.disabled = true
    const result = await platformUpdateSubscription(
      backendUrl,
      venueId,
      {
        trialEndDate: refs.trialEndInput.value || null,
        paidStartDate: refs.paidStartInput.value || null,
        basePriceMinor,
        priceOverrideMinor,
        currency: currentSubscription.settings.currency
      },
      deps
    )
    isUpdatingSettings = false
    refs.saveSubscriptionButton.disabled = isLoading
    if (disposed) return
    if (!result.ok) {
      showError(result.error, handleSubscriptionSave)
      return
    }
    currentSubscription = result.data
    renderSubscription()
    await Promise.all([loadBilling(), loadVenue()])
    showToast('Настройки сохранены')
  }

  const handleScheduleSave = async () => {
    if (isUpdatingSchedule) return
    if (!currentSubscription) return
    const rows = Array.from(refs.scheduleList.querySelectorAll<HTMLDivElement>('[data-role="schedule-row"]'))
    const items: PlatformPriceScheduleItemDto[] = []
    for (const row of rows) {
      const dateInput = row.querySelector<HTMLInputElement>('[data-role="schedule-date"]')
      const priceInput = row.querySelector<HTMLInputElement>('[data-role="schedule-price"]')
      const effectiveFrom = dateInput?.value.trim() ?? ''
      const priceRaw = priceInput?.value.trim() ?? ''
      const price = parseRublesToMinor(priceRaw)
      if (!effectiveFrom) {
        showToast('Заполните даты в расписании')
        return
      }
      if (price === null) {
        showToast('Цена в расписании должна быть больше 0 ₽')
        return
      }
      items.push({
        effectiveFrom,
        priceMinor: price,
        currency: currentSubscription.settings.currency
      })
    }
    const sortedItems = [...items].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    for (let i = 1; i < sortedItems.length; i += 1) {
      if (sortedItems[i].effectiveFrom === sortedItems[i - 1].effectiveFrom) {
        showToast('Даты в расписании должны быть уникальными')
        return
      }
    }
    scheduleItems = sortedItems.map((item) => ({ ...item }))
    renderSchedule()
    isUpdatingSchedule = true
    refs.saveScheduleButton.disabled = true
    const result = await platformUpdatePriceSchedule(
      backendUrl,
      venueId,
      { items: sortedItems },
      deps
    )
    isUpdatingSchedule = false
    refs.saveScheduleButton.disabled = isLoading
    if (disposed) return
    if (!result.ok) {
      showError(result.error, handleScheduleSave)
      return
    }
    scheduleItems = result.data.items.map((item) => ({ ...item }))
    renderSchedule()
    await loadBilling()
    showToast('Расписание сохранено')
  }

  const handleAddScheduleRow = () => {
    if (!currentSubscription) return
    scheduleItems = [
      ...scheduleItems,
      {
        effectiveFrom: '',
        priceMinor: 0,
        currency: currentSubscription.settings.currency
      }
    ]
    renderSchedule()
  }

  const handleEnsureCheckout = async () => {
    if (isEnsuringCheckout) return
    isEnsuringCheckout = true
    refs.billingEnsureCheckoutButton.disabled = true
    hideError()
    const result = await platformEnsureBillingCheckout(backendUrl, venueId, deps)
    isEnsuringCheckout = false
    if (disposed) return
    if (!result.ok) {
      refs.billingEnsureCheckoutButton.disabled = isLoading
      showError(result.error, handleEnsureCheckout)
      return
    }
    currentBilling = result.data
    renderBilling()
    showToast(ensureResultToast(result.data))
  }

  const handleResumeSubscription = async () => {
    if (isResuming || currentBilling?.subscriptionStatus !== 'suspended_by_platform') return
    const expectedUpdatedAt = currentBilling.lifecycleUpdatedAt
    if (!expectedUpdatedAt) {
      refs.resumeFeedback.textContent = 'Обновите данные подписки перед подтверждением.'
      return
    }
    const reason = refs.resumeReason.value.trim()
    if (!reason) {
      refs.resumeFeedback.textContent = 'Укажите причину восстановления подписки.'
      refs.resumeReason.focus()
      return
    }
    if (!window.confirm(`Снять ограничение подписки? Действие не меняет публикацию. Другие ограничения гостевого доступа сохранятся. Причина: ${reason}`)) return
    isResuming = true
    refs.resumeButton.disabled = true
    refs.resumeFeedback.textContent = ''
    hideError()
    const result = await platformResumeSubscription(backendUrl, venueId, reason, expectedUpdatedAt, deps)
    isResuming = false
    if (disposed) return
    refs.resumeButton.disabled = isLoading
    if (!result.ok) {
      if (result.error.status === 409) {
        const detail = result.error.code === 'SUBSCRIPTION_RESUME_CONFLICT' ? result.error.message : ''
        refs.resumeFeedback.textContent = [detail, 'Проверьте статус подписки и действующее основание доступа. Обновите данные перед повтором.'].filter(Boolean).join(' ')
      } else {
        showError(result.error, loadBilling)
      }
      return
    }
    billingAbort?.abort()
    refs.resumeReason.value = ''
    currentBilling = result.data
    renderBilling()
    showToast('Ограничение подписки снято.')
    void refreshPublicLink()
  }

  const handleAddCourtesyDays = async () => {
    if (currentSection !== 'billing' || isAddingCourtesyDays || !currentBilling?.paidThrough) return
    const visit = sectionVisit
    const days = Number(refs.billingCourtesyDaysInput.value.trim())
    const reason = refs.billingCourtesyReasonInput.value.trim()
    if (!Number.isInteger(days) || days <= 0) {
      showToast('Укажите количество дней больше 0')
      return
    }
    if (!reason) {
      showToast('Укажите причину')
      return
    }
    if (!courtesyActor || getTelegramContext().telegramUserId !== courtesyActor) {
      showToast('Пользователь изменился. Откройте заведение заново.')
      return
    }
    isAddingCourtesyDays = true
    refs.billingAddCourtesyButton.disabled = true
    hideError()
    let slot: string
    let key: string
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([days, reason])))
      if (disposed || visit !== sectionVisit || getTelegramContext().telegramUserId !== courtesyActor) {
        isAddingCourtesyDays = false
        if (!disposed) setLoadingState(isLoading)
        return
      }
      const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      slot = `courtesy:${backendUrl}:${courtesyActor}:${venueId}:${fingerprint}`
      const pending = sessionStorage.getItem(slot)
      const question = pending
        ? `Повторить прежнее начисление на ${days} дн. с причиной «${reason}»? Если сервер уже принял его, количество дней сохранится.`
        : `Добавить ${days} бесплатных дн. для заведения? Причина: ${reason}`
      if (!window.confirm(question)) {
        isAddingCourtesyDays = false
        setLoadingState(isLoading)
        return
      }
      key = pending ?? crypto.randomUUID()
      sessionStorage.setItem(slot, key)
    } catch {
      isAddingCourtesyDays = false
      setLoadingState(isLoading)
      showToast('Не удалось сохранить операцию для безопасного повтора. Откройте Mini App заново.')
      return
    }
    const result = await platformAddCourtesyDays(backendUrl, venueId, { days, reason }, key, {
      ...deps,
      getAccessToken: async () => {
        const session = await deps.getAccessToken()
        if (disposed || visit !== sectionVisit || getTelegramContext().telegramUserId !== courtesyActor) {
          return { ok: false, error: { status: 409, message: 'Пользователь изменился. Откройте заведение заново.' } }
        }
        return session
      }
    })
    if (result.ok && sessionStorage.getItem(slot) === key) sessionStorage.removeItem(slot)
    isAddingCourtesyDays = false
    if (disposed) return
    if (getTelegramContext().telegramUserId !== courtesyActor) {
      showToast('Пользователь изменился. Откройте заведение заново.')
      return
    }
    if (!result.ok) {
      refs.billingAddCourtesyButton.disabled = isLoading || !currentBilling?.paidThrough
      if (result.error.status === 428) showToast('Обновите Mini App и повторите начисление льготы.')
      showError(result.error, handleAddCourtesyDays)
      return
    }
    refs.billingCourtesyDaysInput.value = ''
    refs.billingCourtesyReasonInput.value = ''
    showToast('Бесплатные дни добавлены')
    // An idempotent replay can return a receipt issued before the latest venue restriction.
    await loadBilling()
  }

  const handleBillingRefresh = async () => {
    setStatus('Обновление счетов...')
    const refreshed = await loadBilling()
    if (disposed) return
    setStatus('')
    if (refreshed) showToast('Счета обновлены')
  }

  const handleOpenCheckout = () => {
    const url = safeCheckoutUrl(currentBilling?.checkoutUrl)
    if (!url) {
      showToast(paymentReasonLabel(currentBilling?.unavailableReason))
      return
    }
    window.open(url, '_blank', 'noopener')
  }

  const handleMarkInvoicePaid = async (invoice: OwnerBillingInvoiceDto) => {
    if (isMarkingInvoicePaid) return
    const ok = window.confirm(
      `Отметить счёт #${invoice.id} оплаченным вручную? Сумма: ${formatMoney(invoice.amountMinor, invoice.currency)}.`
    )
    if (!ok) return
    isMarkingInvoicePaid = true
    updateActionButtons()
    hideError()
    const result = await platformMarkInvoicePaid(backendUrl, invoice.id, deps)
    isMarkingInvoicePaid = false
    updateActionButtons()
    if (disposed) return
    if (!result.ok) {
      showError(result.error, () => void handleMarkInvoicePaid(invoice))
      return
    }
    showToast(result.data.alreadyPaid ? 'Счёт уже был оплачен' : 'Счёт отмечен оплаченным')
    await Promise.all([loadBilling(), loadSubscription()])
  }

  const disposeSearch = on(refs.userSearch, 'input', () => {
    const query = refs.userSearch.value.trim()
    clearSearchDebounce()
    if (searchAbort) {
      searchAbort.abort()
      searchAbort = null
    }
    if (query.length < 2) {
      void searchUsers(query)
      return
    }
    searchDebounce = setTimeout(() => {
      if (disposed) return
      void searchUsers(query)
    }, 300)
  })

  const disposeAssign = on(refs.assignButton, 'click', () => void handleAssignOwner())
  const disposeInvite = on(refs.inviteButton, 'click', () => void handleInvite())
  const disposeCopyInvite = on(refs.inviteCopyButton, 'click', () => void handleCopyInvite())
  const disposeSaveSubscription = on(refs.saveSubscriptionButton, 'click', () => void handleSubscriptionSave())
  const disposeAddSchedule = on(refs.addScheduleButton, 'click', () => void handleAddScheduleRow())
  const disposeSaveSchedule = on(refs.saveScheduleButton, 'click', () => void handleScheduleSave())
  const disposeBillingRefresh = on(refs.billingRefreshButton, 'click', () => void handleBillingRefresh())
  const disposeBillingEnsureCheckout = on(refs.billingEnsureCheckoutButton, 'click', () => void handleEnsureCheckout())
  const disposeBillingOpenCheckout = on(refs.billingOpenCheckoutButton, 'click', () => handleOpenCheckout())
  const disposeResume = on(refs.resumeButton, 'click', () => void handleResumeSubscription())
  const disposeBillingAddCourtesy = on(refs.billingAddCourtesyButton, 'click', () => void handleAddCourtesyDays())

  void loadAll()

  return () => {
    disposePublicLink()
    history.close()
    disposeNavigation.forEach((dispose) => dispose())
    disposed = true
    if (headingFocusFrame != null) window.cancelAnimationFrame(headingFocusFrame)
    headingFocusFrame = null
    venueAbort?.abort()
    subscriptionAbort?.abort()
    billingAbort?.abort()
    searchAbort?.abort()
    venueAbort = null
    subscriptionAbort = null
    billingAbort = null
    searchAbort = null
    clearSearchDebounce()
    disposeSearch()
    disposeAssign()
    disposeInvite()
    disposeCopyInvite()
    disposeSaveSubscription()
    disposeAddSchedule()
    disposeSaveSchedule()
    disposeBillingRefresh()
    disposeBillingEnsureCheckout()
    disposeBillingOpenCheckout()
    disposeResume()
    disposeBillingAddCourtesy()
  }
}
