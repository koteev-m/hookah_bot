import { mountBookingReminders } from './venueBookingReminders'
import { mountVenueBranding } from './venueBranding'
import { mountVenuePublicLink } from './venuePublicLink'
import { mountVenuePublication } from './venuePublication'
import { createVenueInfoMediaEditor } from './venueInfoMedia'
import type { VenueSettingsSection } from './venueSettingsCatalog'
import { REQUEST_ABORTED_CODE } from '../shared/api/abort'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { isShiftManager } from '../shared/api/venueDuty'
import { normalizeErrorCode } from '../shared/api/errorMapping'
import {
  venueDeleteScheduleOverrideRange,
  venueClearPublicReviewUrl,
  venueGetBookingSettings,
  venueGetPublicCardSettings,
  venueGetPublicReviewUrl,
  venueGetScheduleSettings,
  venueGetShiftExtensionSettings,
  venueGetStaffModuleSettings,
  venueReplaceScheduleOverrideRange,
  venueUpdateScheduleDay,
  venueUpdateScheduleOverrideRange,
  venueUpdateBookingSettings,
  venueUpdatePublicCardSettings,
  venueUpdatePublicReviewUrl,
  venueUpdateShiftExtensionSettings,
  venueUpdateStaffModuleSettings
} from '../shared/api/venueApi'
import { ApiErrorCodes, type ApiErrorInfo } from '../shared/api/types'
import type {
  ShiftExtensionSettingsDto,
  VenueAccessDto,
  VenueBookingSettingsResponse,
  VenuePublicCardSettingsResponse,
  VenuePublicReviewUrlResponse,
  VenueScheduleDayDto,
  VenueScheduleOverrideDto,
  VenueScheduleSettingsResponse,
  VenueStaffModuleSettingsDto,
  VenueTodayStaffSource
} from '../shared/api/venueDtos'
import { countryName, filterCities, filterCountries, type LocalCityOption } from '../shared/location/localLocationData'
import { append, el, on } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'
import { showToast } from '../shared/ui/toast'

export type VenueSettingsDraftState = {
  refreshWorkMode: (duty: VenueAccessDto['duty']) => void
  hasFormDraft: () => boolean
  hasPendingMedia: () => boolean
  isSaving: () => boolean
}

export type VenueSettingsOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  section?: Exclude<VenueSettingsSection, 'notifications'>
  setLeaveGuard?: (guard: () => boolean) => void
  setDraftState?: (state: VenueSettingsDraftState) => void
  onDraftChange?: () => void
  onOpenAccess?: () => void
  onOpenRecords?: () => void
  onBack?: () => void
  onOpenPreview?: () => void
  onCardSaved?: (card: VenuePublicCardSettingsResponse) => void
  onPublicationStatusChanged?: (status: string | null) => void
  onStaffModuleSettingsSaved?: (settings: VenueStaffModuleSettingsDto) => void
}

type VenueSettingsRefs = {
  status: HTMLParagraphElement
  staffModuleCard: HTMLElement
  describeMode: (scheduled: boolean) => void
  staffModuleForm: HTMLDivElement
  staffModuleMasterInput: HTMLInputElement
  staffModuleNested: HTMLDivElement
  staffModuleGuestVisibleInput: HTMLInputElement
  staffModuleManualInput: HTMLInputElement
  staffModuleScheduleInput: HTMLInputElement
  staffModuleStatus: HTMLParagraphElement
  staffModuleSaveButton: HTMLButtonElement
  staffModuleRefreshButton: HTMLButtonElement
  staffModuleRetryButton: HTMLButtonElement
  staffModuleConfirmation: HTMLDivElement
  staffModuleConfirmButton: HTMLButtonElement
  staffModuleCancelButton: HTMLButtonElement
  publicCard: HTMLElement
  nameInput: HTMLInputElement
  cardFeedback: HTMLParagraphElement
  countryInput: HTMLInputElement
  countryOptions: HTMLDivElement
  cityInput: HTMLInputElement
  citySuggestions: HTMLDivElement
  addressInput: HTMLInputElement
  addressSuggestions: HTMLDivElement
  manualAddressButton: HTMLButtonElement
  locationHint: HTMLParagraphElement
  guestContactInput: HTMLInputElement
  cardDescriptionInput: HTMLTextAreaElement
  publicCardSaveButton: HTMLButtonElement
  publicCardPreviewButton: HTMLButtonElement
  publicCardForm: HTMLDivElement
  reviewLinkCard: HTMLElement
  reviewLinkCurrent: HTMLParagraphElement
  reviewLinkInput: HTMLInputElement
  reviewLinkSaveButton: HTMLButtonElement
  reviewLinkClearButton: HTMLButtonElement
  reviewLinkForm: HTMLDivElement
  scheduleCard: HTMLElement
  scheduleSummary: HTMLParagraphElement
  weeklyScheduleList: HTMLDivElement
  overrideActions: HTMLDivElement
  closePeriodButton: HTMLButtonElement
  changeHoursPeriodButton: HTMLButtonElement
  showOverridesButton: HTMLButtonElement
  overrideForm: HTMLDivElement
  overrideFormTitle: HTMLParagraphElement
  overrideFromDateInput: HTMLInputElement
  overrideToDateInput: HTMLInputElement
  overrideNoteLabel: HTMLParagraphElement
  overrideNoteInput: HTMLTextAreaElement
  overrideHelper: HTMLParagraphElement
  overrideOpensLabel: HTMLParagraphElement
  overrideOpensInput: HTMLInputElement
  overrideClosesLabel: HTMLParagraphElement
  overrideClosesInput: HTMLInputElement
  overrideSaveButton: HTMLButtonElement
  overrideCancelButton: HTMLButtonElement
  overrideList: HTMLDivElement
  bookingCard: HTMLElement
  bookingSummary: HTMLParagraphElement
  bookingExample: HTMLParagraphElement
  bookingPresetActions: HTMLDivElement
  holdInput: HTMLInputElement
  bookingSaveButton: HTMLButtonElement
  bookingForm: HTMLDivElement
  extensionCard: HTMLElement
  extensionSummary: HTMLParagraphElement
  extensionHint: HTMLParagraphElement
  enabledInput: HTMLInputElement
  durationSelect: HTMLSelectElement
  priceInput: HTMLInputElement
  extensionSaveButton: HTMLButtonElement
  extensionForm: HTMLDivElement
  backButton: HTMLButtonElement
}

const PUBLIC_CARD_CITY_MAX_LENGTH = 120
const PUBLIC_CARD_ADDRESS_MAX_LENGTH = 300
const PUBLIC_CARD_GUEST_CONTACT_MAX_LENGTH = 300
const PUBLIC_CARD_DESCRIPTION_MAX_LENGTH = 500
const PUBLIC_REVIEW_URL_MAX_LENGTH = 2048
const DEFAULT_COUNTRY_CODE = 'RU'
const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const UNSAVED_PREVIEW_MESSAGE =
  'Есть несохранённые изменения. Сначала сохраните их, затем откройте предпросмотр.'

type PublicCardDraft = {
  name: string
  city: string | null
  address: string | null
  countryCode: string | null
  formattedAddress: string | null
  latitude: number | null
  longitude: number | null
  guestContact: string | null
  cardDescription: string | null
}

type StaffModuleSettingsDraft = {
  teamScheduleModuleEnabled: boolean
  guestTeamVisible: boolean
  todayStaffSource: VenueTodayStaffSource
}

function buildApiDeps(isDebug: boolean) {
  return { isDebug, getAccessToken, clearSession }
}

function buildDom(root: HTMLDivElement, compact: boolean, bySchedule: boolean): VenueSettingsRefs {
  const wrapper = el('div', { className: 'venue-settings' })
  const header = el('section', { className: 'card' })
  const title = el('h2', { text: 'Настройки' })
  const status = el('p', { className: 'status', text: '' })
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  append(header, title, status)

  const staffModuleCard = el('section', { className: 'card venue-staff-module-settings' })
  staffModuleCard.dataset.testid = 'staff-module-settings'
  const staffModuleTitle = el('h3', { text: 'Карточки и график' })
  const staffModuleDescription = el('p')
  const staffModuleForm = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  const staffModuleMasterLabel = document.createElement('label')
  staffModuleMasterLabel.className = 'venue-settings-toggle'
  const staffModuleMasterInput = document.createElement('input')
  staffModuleMasterInput.type = 'checkbox'
  staffModuleMasterInput.dataset.testid = 'staff-module-master'
  const staffModuleMasterText = el('span', { text: 'Использовать карточки команды и график смен' })
  append(staffModuleMasterLabel, staffModuleMasterInput, staffModuleMasterText)

  const staffModuleNested = el('div', {
    className: 'venue-form-grid venue-staff-module-nested'
  }) as HTMLDivElement
  const staffModuleGuestVisibleLabel = document.createElement('label')
  staffModuleGuestVisibleLabel.className = 'venue-settings-toggle'
  const staffModuleGuestVisibleInput = document.createElement('input')
  staffModuleGuestVisibleInput.type = 'checkbox'
  staffModuleGuestVisibleInput.dataset.testid = 'staff-module-guest-visible'
  const staffModuleGuestVisibleText = el('span', { text: 'Показывать команду гостям' })
  append(staffModuleGuestVisibleLabel, staffModuleGuestVisibleInput, staffModuleGuestVisibleText)

  const staffModuleSourceLabel = el('p', { className: 'field-label', text: 'Кто сегодня работает' })
  const staffModuleSourceChoices = el('div', {
    className: 'venue-staff-source-options'
  }) as HTMLDivElement
  const staffModuleManualLabel = document.createElement('label')
  staffModuleManualLabel.className = 'venue-settings-toggle'
  const staffModuleManualInput = document.createElement('input')
  staffModuleManualInput.type = 'radio'
  staffModuleManualInput.name = 'venue-staff-today-source'
  staffModuleManualInput.value = 'MANUAL'
  staffModuleManualInput.checked = true
  staffModuleManualInput.dataset.testid = 'staff-module-source-manual'
  const staffModuleManualText = el('span', { text: 'Вручную' })
  append(staffModuleManualLabel, staffModuleManualInput, staffModuleManualText)
  const staffModuleScheduleLabel = document.createElement('label')
  staffModuleScheduleLabel.className = 'venue-settings-toggle'
  const staffModuleScheduleInput = document.createElement('input')
  staffModuleScheduleInput.type = 'radio'
  staffModuleScheduleInput.name = 'venue-staff-today-source'
  staffModuleScheduleInput.value = 'SCHEDULE'
  staffModuleScheduleInput.dataset.testid = 'staff-module-source-schedule'
  const staffModuleScheduleText = el('span', { text: 'По графику смен' })
  append(staffModuleScheduleLabel, staffModuleScheduleInput, staffModuleScheduleText)
  append(staffModuleSourceChoices, staffModuleManualLabel, staffModuleScheduleLabel)
  append(
    staffModuleNested,
    staffModuleGuestVisibleLabel,
    staffModuleSourceLabel,
    staffModuleSourceChoices,
    el('p', { className: 'field-help', text: 'Вручную — отметки в карточках команды. По графику — только активные смены по времени заведения. Публикация карточки и показ команды гостям включаются отдельно.' })
  )

  const staffModuleStatus = el('p', {
    className: 'venue-order-sub venue-staff-module-status',
    text: 'Загрузка настроек модуля…'
  })
  const staffModuleActions = el('div', { className: 'venue-inline-actions' })
  const staffModuleSaveButton = el('button', { text: 'Сохранить' }) as HTMLButtonElement
  staffModuleSaveButton.dataset.testid = 'staff-module-save'
  staffModuleSaveButton.disabled = true
  const staffModuleRefreshButton = el('button', {
    className: 'button-secondary',
    text: 'Обновить данные'
  }) as HTMLButtonElement
  staffModuleRefreshButton.hidden = true
  const staffModuleRetryButton = el('button', {
    className: 'button-secondary',
    text: 'Повторить сохранение'
  }) as HTMLButtonElement
  staffModuleRetryButton.hidden = true
  append(
    staffModuleActions,
    staffModuleSaveButton,
    staffModuleRefreshButton,
    staffModuleRetryButton
  )

  const staffModuleConfirmation = el('div', {
    className: 'venue-staff-module-confirmation'
  }) as HTMLDivElement
  staffModuleConfirmation.hidden = true
  staffModuleConfirmation.dataset.testid = 'staff-module-disable-confirmation'
  const staffModuleConfirmationTitle = el('h4', { text: 'Подтвердите отключение' })
  const staffModuleConfirmationSummary = el('p')
  const describeMode = (scheduled: boolean) => {
    staffModuleDescription.textContent = scheduled
      ? 'Если отключить график, работать смогут только владелец и управляющие с постоянным доступом. Показ команды гостям на доступ не влияет.'
      : 'Отключение графика сохранит карточки и смены. В свободном режиме доступ к работе не изменится.'
    staffModuleConfirmationSummary.textContent = scheduled
      ? 'Карточки и график будут скрыты. Доступ по назначениям сразу прекратится на всех устройствах. Касса, заказы и график сохранятся. Для работы без графика включите свободный режим.'
      : 'Карточки команды и график смен станут недоступны, а команда исчезнет из гостевого блока. ' +
      'Профили, смены, приглашения, роли и доступ сотрудников к рабочим разделам сохранятся.'
  }
  describeMode(bySchedule)
  const staffModuleConfirmationActions = el('div', { className: 'venue-inline-actions' })
  const staffModuleConfirmButton = el('button', {
    className: 'button-danger',
    text: 'Отключить модуль'
  }) as HTMLButtonElement
  const staffModuleCancelButton = el('button', {
    className: 'button-secondary',
    text: 'Отмена'
  }) as HTMLButtonElement
  append(staffModuleConfirmationActions, staffModuleConfirmButton, staffModuleCancelButton)
  append(
    staffModuleConfirmation,
    staffModuleConfirmationTitle,
    staffModuleConfirmationSummary,
    staffModuleConfirmationActions
  )
  append(
    staffModuleForm,
    staffModuleMasterLabel,
    staffModuleNested,
    staffModuleStatus,
    staffModuleActions,
    staffModuleConfirmation
  )
  append(staffModuleCard, staffModuleTitle, staffModuleDescription, staffModuleForm)

  const publicCard = el('section', { className: 'card' })
  const publicTitle = el('h3', { text: 'Публичная карточка' })
  const publicDescription = el('p', {
    text: 'Эти данные видят гости в каталоге и карточке заведения.'
  })
  const publicNameLabel = el('label', { className: 'field-label', text: 'Название заведения' })
  const publicCardForm = el('div', { className: 'venue-form-grid' }) as HTMLDivElement

  const nameInput = el('input', { className: 'venue-input' })
  publicNameLabel.appendChild(nameInput)
  nameInput.maxLength = 200
  nameInput.disabled = true
  const cardFeedback = el('p', { className: 'venue-card-save-status' })
  cardFeedback.setAttribute('role', 'status')

  const countryLabel = el('p', { className: 'field-label', text: 'Страна' })
  const countryField = el('div', { className: 'venue-combobox-field' }) as HTMLDivElement
  const countryInput = document.createElement('input')
  countryInput.className = 'venue-input'
  countryInput.type = 'text'
  countryInput.autocomplete = 'off'
  countryInput.placeholder = 'Россия'
  countryInput.setAttribute('role', 'combobox')
  countryInput.setAttribute('aria-expanded', 'false')
  const countryOptions = el('div', { className: 'venue-suggestion-list' }) as HTMLDivElement
  countryOptions.hidden = true
  countryField.appendChild(countryInput)
  countryField.appendChild(countryOptions)

  const cityLabel = el('p', { className: 'field-label', text: 'Город' })
  const cityField = el('div', { className: 'venue-combobox-field' }) as HTMLDivElement
  const cityInput = document.createElement('input')
  cityInput.className = 'venue-input'
  cityInput.type = 'text'
  cityInput.maxLength = PUBLIC_CARD_CITY_MAX_LENGTH
  cityInput.placeholder = 'Город, регион при необходимости'
  cityInput.autocomplete = 'off'
  const citySuggestions = el('div', { className: 'venue-suggestion-list' }) as HTMLDivElement
  citySuggestions.hidden = true
  cityField.appendChild(cityInput)
  cityField.appendChild(citySuggestions)

  const addressLabel = el('p', { className: 'field-label', text: 'Адрес' })
  const addressField = el('div', { className: 'venue-combobox-field' }) as HTMLDivElement
  const addressInput = document.createElement('input')
  addressInput.className = 'venue-input'
  addressInput.type = 'text'
  addressInput.maxLength = PUBLIC_CARD_ADDRESS_MAX_LENGTH
  addressInput.placeholder = 'Улица, дом'
  addressInput.autocomplete = 'off'
  const addressSuggestions = el('div', { className: 'venue-suggestion-list' }) as HTMLDivElement
  addressSuggestions.hidden = true
  addressField.appendChild(addressInput)
  addressField.appendChild(addressSuggestions)
  const manualAddressButton = el('button', {
    className: 'button-secondary button-small venue-manual-address',
    text: 'Ввести адрес вручную'
  }) as HTMLButtonElement
  const locationHint = el('p', { className: 'venue-order-sub venue-location-hint', text: '' })

  const guestContactLabel = el('p', { className: 'field-label', text: 'Контакт для гостей' })
  const guestContactInput = document.createElement('input')
  guestContactInput.className = 'venue-input'
  guestContactInput.type = 'text'
  guestContactInput.maxLength = PUBLIC_CARD_GUEST_CONTACT_MAX_LENGTH
  guestContactInput.placeholder = '+7 999 000-00-00'

  const cardDescriptionLabel = el('p', { className: 'field-label', text: 'Краткое описание' })
  const cardDescriptionInput = document.createElement('textarea')
  cardDescriptionInput.className = 'venue-textarea'
  cardDescriptionInput.maxLength = PUBLIC_CARD_DESCRIPTION_MAX_LENGTH
  cardDescriptionInput.rows = 4
  cardDescriptionInput.placeholder = 'Например: авторские чаши, спокойная посадка, чайная карта.'

  const publicCardSaveButton = el('button', { text: 'Сохранить' }) as HTMLButtonElement
  publicCardSaveButton.disabled = true
  // The initial GET supplies the draft baseline; it must not overwrite editable input.
  for (const input of [countryInput, cityInput, addressInput, manualAddressButton, guestContactInput, cardDescriptionInput]) {
    input.disabled = true
  }
  const publicCardPreviewButton = el('button', {
    className: 'button-secondary',
    text: 'Предпросмотр для гостя'
  }) as HTMLButtonElement
  const publicCardActions = el('div', { className: 'button-row' })
  append(publicCardActions, publicCardSaveButton, publicCardPreviewButton)
  const publicCardPreviewHint = el('p', {
    className: 'venue-order-sub',
    text: 'В предпросмотре отображаются только сохранённые данные.'
  })
  append(
    publicCardForm,
    publicNameLabel,
    countryLabel,
    countryField,
    cityLabel,
    cityField,
    addressLabel,
    addressField,
    manualAddressButton,
    locationHint,
    guestContactLabel,
    guestContactInput,
    cardDescriptionLabel,
    cardDescriptionInput,
    publicCardActions,
    cardFeedback,
    publicCardPreviewHint
  )
  append(publicCard, publicTitle, publicDescription, publicCardForm)
  const infoMedia = el('div')
  infoMedia.dataset.testid = 'venue-card-info-media'
  append(
    infoMedia,
    el('h4', { text: 'Фотографии и PDF' }),
    el('p', {
      text: 'Загружайте JPEG, PNG и PDF до 10 МБ в информационные разделы карточки. До 10 вложений в разделе. Это материалы для просмотра, отдельно от заказного меню и фотографий команды. Изменения материалов сохраняются сразу; гостям они доступны только при публикации заведения и разрешённой видимости.'
    })
  )
  const mediaGuide = el('details')
  const mediaSteps = el('ol')
  for (const text of [
    'Перед переходом в чат сохраните изменения карточки кнопкой «Сохранить». Открытие этой инструкции ничего не сохраняет и не закрывает Mini App. При закрытии или перезагрузке несохранённый черновик может потеряться.',
    'В личном чате этого же бота отправьте /menu. Владелец: «🏢 Мои заведения» → нужное заведение → «⚙️ Настройка заведения» → «🏢 Профиль / карточка». Менеджер: «🔄 Сменить заведение» → нужное заведение → «🏢 Заведение». Сверьте название и город с карточкой в Mini App: выбор заведения в боте может отличаться.',
    'Откройте «ℹ️ О заведении / Правила». Выберите раздел или «➕ Добавить свой раздел» и отправьте его название. Для плоского меню выберите «📖 Фото-меню».',
    'Нажмите «🖼 Добавить медиа». Отправляйте фотографии как фото, а PDF как документ. Можно отправить несколько файлов подряд, затем нажмите «Готово». В разделе также можно удалить отдельное вложение или скрыть и снова показать весь раздел.',
    'Вернитесь в Mini App: «Настройки» → «Карточка заведения» → «Предпросмотр для гостя». Если Mini App была закрыта, откройте её снова через «📱 Открыть панель заведения» в боте. Предпросмотр показывает сохранённые видимые материалы; до публикации карточка доступна только владельцу и менеджеру в закрытом предпросмотре.'
  ]) mediaSteps.appendChild(el('li', { text }))
  append(mediaGuide, el('summary', { text: 'Как добавить через Telegram-бота' }), mediaSteps)
  append(infoMedia, mediaGuide)
  publicCard.appendChild(infoMedia)
  if (compact) publicDescription.remove()

  const reviewLinkCard = el('section', { className: 'card' })
  const reviewLinkTitle = el('h3', { text: 'Ссылка для отзывов' })
  const reviewLinkDescription = el('p', {
    text: 'Эту кнопку покажем гостю только после оценки 5/5. Гость сам решает, переходить ли на Яндекс.Карты.'
  })
  const reviewLinkHelper = el('p', {
    className: 'venue-order-sub',
    text:
      'Где взять ссылку: откройте карточку заведения в Яндекс.Картах, нажмите «Поделиться» и скопируйте ссылку. Если у вас есть доступ к Яндекс Бизнесу, лучше взять ссылку на форму отзывов в разделе «О компании» → «Промоматериалы».'
  })
  const reviewLinkEthics = el('p', {
    className: 'venue-order-sub',
    text:
      'Не обещайте скидки или бонусы за отзыв и не просите поставить конкретную оценку. Просто предложите гостю поделиться впечатлением.'
  })
  const reviewLinkCurrent = el('p', { className: 'venue-order-sub', text: '' })
  const reviewLinkForm = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  const reviewLinkLabel = el('p', { className: 'field-label', text: 'Ссылка на Яндекс.Карты' })
  const reviewLinkInput = document.createElement('input')
  reviewLinkInput.className = 'venue-input'
  reviewLinkInput.type = 'url'
  reviewLinkInput.maxLength = PUBLIC_REVIEW_URL_MAX_LENGTH
  reviewLinkInput.placeholder = 'https://yandex.ru/maps/.../reviews'
  const reviewLinkActions = el('div', { className: 'venue-inline-actions' }) as HTMLDivElement
  const reviewLinkSaveButton = el('button', { text: 'Сохранить' }) as HTMLButtonElement
  const reviewLinkClearButton = el('button', { className: 'button-secondary', text: 'Очистить' }) as HTMLButtonElement
  reviewLinkSaveButton.disabled = true
  reviewLinkClearButton.disabled = true
  append(reviewLinkActions, reviewLinkSaveButton, reviewLinkClearButton)
  append(reviewLinkForm, reviewLinkLabel, reviewLinkInput, reviewLinkActions)
  append(reviewLinkCard, reviewLinkTitle, reviewLinkDescription, reviewLinkHelper, reviewLinkEthics, reviewLinkCurrent, reviewLinkForm)

  const scheduleCard = el('section', { className: 'card' })
  const scheduleTitle = el('h3', { text: 'Часы работы' })
  const scheduleDescription = el('p', {
    text: 'Настройте базовый недельный график и исключения для конкретных дат.'
  })
  const scheduleSummary = el('p', { className: 'venue-order-sub', text: '' })
  const weeklyScheduleList = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  const overridesTitle = el('h4', { text: 'Исключения по датам' })
  const overridesDescription = el('p', {
    className: 'venue-order-sub',
    text: 'Закрывайте отдельные даты или задавайте особые часы, например на праздники.'
  })
  const overrideActions = el('div', { className: 'button-row' }) as HTMLDivElement
  const closePeriodButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Закрыть период'
  }) as HTMLButtonElement
  const changeHoursPeriodButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Изменить часы на период'
  }) as HTMLButtonElement
  const showOverridesButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Показать исключения'
  }) as HTMLButtonElement
  append(overrideActions, closePeriodButton, changeHoursPeriodButton, showOverridesButton)
  const overrideForm = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  overrideForm.dataset.testid = 'schedule-exception-form'
  overrideForm.hidden = true
  const overrideFormTitle = el('p', { className: 'field-label', text: 'Закрыть период' })
  const overrideFromDateLabel = el('p', { className: 'field-label', text: 'С даты' })
  const overrideFromDateInput = document.createElement('input')
  overrideFromDateInput.className = 'venue-input'
  overrideFromDateInput.type = 'date'
  const overrideToDateLabel = el('p', { className: 'field-label', text: 'По дату' })
  const overrideToDateInput = document.createElement('input')
  overrideToDateInput.className = 'venue-input'
  overrideToDateInput.type = 'date'
  const overrideOpensLabel = el('p', { className: 'field-label', text: 'Открываемся' })
  const overrideOpensInput = document.createElement('input')
  overrideOpensInput.className = 'venue-input'
  overrideOpensInput.type = 'time'
  overrideOpensInput.dataset.venueHoursTime = ''
  overrideOpensInput.value = '18:00'
  const overrideClosesLabel = el('p', { className: 'field-label', text: 'Закрываемся' })
  const overrideClosesInput = document.createElement('input')
  overrideClosesInput.className = 'venue-input'
  overrideClosesInput.type = 'time'
  overrideClosesInput.dataset.venueHoursTime = ''
  overrideClosesInput.value = '00:00'
  const overrideNoteLabel = el('p', { className: 'field-label', text: 'Причина' })
  const overrideNoteInput = document.createElement('textarea')
  overrideNoteInput.className = 'venue-input'
  overrideNoteInput.rows = 2
  const overrideHelper = el('p', {
    className: 'venue-order-sub',
    text: 'Если выбрать одну и ту же дату, закроется только этот день.'
  })
  const overrideSaveButton = el('button', { text: 'Сохранить' }) as HTMLButtonElement
  overrideSaveButton.disabled = true
  const overrideCancelButton = el('button', {
    className: 'button-secondary',
    text: 'Отмена'
  }) as HTMLButtonElement
  append(
    overrideForm,
    overrideFormTitle,
    overrideFromDateLabel,
    overrideFromDateInput,
    overrideToDateLabel,
    overrideToDateInput,
    overrideOpensLabel,
    overrideOpensInput,
    overrideClosesLabel,
    overrideClosesInput,
    overrideNoteLabel,
    overrideNoteInput,
    overrideHelper,
    overrideSaveButton,
    overrideCancelButton
  )
  const overrideList = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  overrideList.dataset.testid = 'schedule-exception-list'
  overrideList.hidden = true
  append(
    scheduleCard,
    scheduleTitle,
    scheduleDescription,
    scheduleSummary,
    weeklyScheduleList,
    overridesTitle,
    overridesDescription,
    overrideActions,
    overrideForm,
    overrideList
  )

  const bookingCard = el('section', { className: 'card' })
  const bookingTitle = el('h3', { text: 'Настройки брони' })
  const bookingDescription = el('p', {
    text: 'Укажите, сколько времени после начала бронирования стол остаётся закреплён за гостем.'
  })
  const bookingSummary = el('p', { className: 'venue-order-sub', text: '' })
  const bookingExample = el('p', { className: 'venue-order-sub', text: '' })
  const bookingForm = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  const holdLabel = el('p', { className: 'field-label', text: 'Сколько минут держим бронь' })
  const bookingPresetActions = el('div', { className: 'venue-inline-actions' }) as HTMLDivElement
  const holdInput = document.createElement('input')
  holdInput.className = 'venue-input'
  holdInput.type = 'number'
  holdInput.inputMode = 'numeric'
  holdInput.placeholder = '15'
  const bookingSaveButton = el('button', { text: 'Сохранить' }) as HTMLButtonElement
  append(bookingForm, holdLabel, bookingPresetActions, holdInput, bookingSaveButton)
  append(bookingCard, bookingTitle, bookingDescription, bookingSummary, bookingExample, bookingForm)

  const extensionCard = el('section', { className: 'card' })
  const extensionTitle = el('h3', { text: 'Продление времени' })
  const description = el('p', {
    text: 'Гости смогут запросить платное продление. Персонал подтвердит возможность продления перед добавлением суммы в счёт.'
  })
  const extensionSummary = el('p', { className: 'venue-order-sub', text: '' })
  const extensionHint = el('p', { className: 'venue-order-sub', text: '' })

  const extensionForm = el('div', { className: 'venue-form-grid' }) as HTMLDivElement
  const enabledLabel = document.createElement('label')
  enabledLabel.className = 'venue-settings-toggle'
  const enabledInput = document.createElement('input')
  enabledInput.type = 'checkbox'
  const enabledText = el('span', { text: 'Показывать гостям возможность продления' })
  const enabledHelp = el('span', {
    className: 'venue-settings-toggle-help',
    text: 'Если выключено, гости не увидят продление, но цена и длительность сохранятся.'
  })
  append(enabledLabel, enabledInput, enabledText, enabledHelp)

  const durationLabel = el('p', { className: 'field-label', text: 'Длительность' })
  const durationSelect = document.createElement('select')
  durationSelect.className = 'venue-select'
  const durationPresets = [30, 60, 90, 120]
  durationPresets.forEach((minutes) => {
    durationSelect.appendChild(new Option(`${minutes} минут`, String(minutes)))
  })

  const priceLabel = el('p', { className: 'field-label', text: 'Цена, ₽' })
  const priceInput = document.createElement('input')
  priceInput.className = 'venue-input'
  priceInput.type = 'text'
  priceInput.inputMode = 'decimal'
  priceInput.placeholder = '3000'

  const extensionSaveButton = el('button', { text: 'Сохранить' }) as HTMLButtonElement
  append(extensionForm, enabledLabel, durationLabel, durationSelect, priceLabel, priceInput, extensionSaveButton)
  append(extensionCard, extensionTitle, description, extensionSummary, extensionHint, extensionForm)

  const backButton = el('button', { className: 'button-secondary', text: 'Вернуться в обзор' }) as HTMLButtonElement
  append(
    wrapper,
    header,
    staffModuleCard,
    publicCard,
    reviewLinkCard,
    scheduleCard,
    bookingCard,
    extensionCard,
    backButton
  )
  if (compact) {
    header.className = 'venue-settings-heading'
    scheduleDescription.remove()
  }
  root.replaceChildren(wrapper)

  return {
    status,
    staffModuleCard,
    describeMode,
    staffModuleForm,
    staffModuleMasterInput,
    staffModuleNested,
    staffModuleGuestVisibleInput,
    staffModuleManualInput,
    staffModuleScheduleInput,
    staffModuleStatus,
    staffModuleSaveButton,
    staffModuleRefreshButton,
    staffModuleRetryButton,
    staffModuleConfirmation,
    staffModuleConfirmButton,
    staffModuleCancelButton,
    publicCard,
    nameInput,
    cardFeedback,
    countryInput,
    countryOptions,
    cityInput,
    citySuggestions,
    addressInput,
    addressSuggestions,
    manualAddressButton,
    locationHint,
    guestContactInput,
    cardDescriptionInput,
    publicCardSaveButton,
    publicCardPreviewButton,
    publicCardForm,
    reviewLinkCard,
    reviewLinkCurrent,
    reviewLinkInput,
    reviewLinkSaveButton,
    reviewLinkClearButton,
    reviewLinkForm,
    scheduleCard,
    scheduleSummary,
    weeklyScheduleList,
    overrideActions,
    closePeriodButton,
    changeHoursPeriodButton,
    showOverridesButton,
    overrideForm,
    overrideFormTitle,
    overrideFromDateInput,
    overrideToDateInput,
    overrideNoteLabel,
    overrideNoteInput,
    overrideHelper,
    overrideOpensLabel,
    overrideOpensInput,
    overrideClosesLabel,
    overrideClosesInput,
    overrideSaveButton,
    overrideCancelButton,
    overrideList,
    bookingCard,
    bookingSummary,
    bookingExample,
    bookingPresetActions,
    holdInput,
    bookingSaveButton,
    bookingForm,
    extensionCard,
    extensionSummary,
    extensionHint,
    enabledInput,
    durationSelect,
    priceInput,
    extensionSaveButton,
    extensionForm,
    backButton
  }
}

function renderApiError(status: HTMLParagraphElement, error: ApiErrorInfo, isDebug: boolean) {
  const code = normalizeErrorCode(error)
  if (code === ApiErrorCodes.UNAUTHORIZED || code === ApiErrorCodes.INITDATA_INVALID) {
    clearSession(undefined, 'venue')
  }
  status.textContent = isDebug
    ? `${error.message || 'Ошибка'} (${error.code ?? error.status})`
    : error.message || 'Не удалось выполнить действие.'
}

function rubInputValue(priceMinor: number | null | undefined): string {
  if (priceMinor == null) return ''
  const rub = priceMinor / 100
  return Number.isInteger(rub) ? String(rub) : rub.toFixed(2)
}

function parsePriceMinor(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.')
  if (!normalized) return null
  const match = normalized.match(/^(\d+)(?:\.(\d{1,2}))?$/)
  if (!match) return null
  const rub = Number(match[1])
  const kop = Number((match[2] ?? '').padEnd(2, '0'))
  const minor = rub * 100 + kop
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null
}

function normalizeNullableText(raw: string | null | undefined): string | null {
  const normalized = raw?.trim() ?? ''
  return normalized.length ? normalized : null
}

function normalizeNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isEmptyLocation(settings: VenuePublicCardSettingsResponse): boolean {
  return !normalizeNullableText(settings.countryCode) &&
    !normalizeNullableText(settings.city) &&
    !normalizeNullableText(settings.address) &&
    !normalizeNullableText(settings.formattedAddress) &&
    normalizeNumber(settings.latitude) == null &&
    normalizeNumber(settings.longitude) == null
}

function settingsToDraft(settings: VenuePublicCardSettingsResponse): PublicCardDraft {
  const defaultCountryCode = isEmptyLocation(settings) ? DEFAULT_COUNTRY_CODE : null
  return {
    name: settings.name.trim(),
    city: [normalizeNullableText(settings.city), normalizeNullableText(settings.region)].filter(Boolean).join(', ') || null,
    address: normalizeNullableText(settings.address),
    countryCode: normalizeNullableText(settings.countryCode)?.toUpperCase() ?? defaultCountryCode,
    formattedAddress: normalizeNullableText(settings.formattedAddress),
    latitude: normalizeNumber(settings.latitude),
    longitude: normalizeNumber(settings.longitude),
    guestContact: normalizeNullableText(settings.guestContact),
    cardDescription: normalizeNullableText(settings.cardDescription)
  }
}

function sameDraft(a: PublicCardDraft, b: PublicCardDraft): boolean {
  return (
    a.name === b.name &&
    a.city === b.city &&
    a.address === b.address &&
    a.countryCode === b.countryCode &&
    a.formattedAddress === b.formattedAddress &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.guestContact === b.guestContact &&
    a.cardDescription === b.cardDescription
  )
}

function staffModuleSettingsToDraft(settings: VenueStaffModuleSettingsDto): StaffModuleSettingsDraft {
  return {
    teamScheduleModuleEnabled: settings.teamScheduleModuleEnabled,
    guestTeamVisible: settings.guestTeamVisible,
    todayStaffSource: settings.todayStaffSource
  }
}

function sameStaffModuleDraft(
  left: StaffModuleSettingsDraft,
  right: StaffModuleSettingsDraft
): boolean {
  return (
    left.teamScheduleModuleEnabled === right.teamScheduleModuleEnabled &&
    left.guestTeamVisible === right.guestTeamVisible &&
    left.todayStaffSource === right.todayStaffSource
  )
}

function staffModuleSavedSummary(settings: VenueStaffModuleSettingsDto): string {
  const moduleState = settings.teamScheduleModuleEnabled ? 'модуль включён' : 'модуль выключен'
  const guestState = settings.guestTeamVisible ? 'команда видна гостям' : 'команда скрыта от гостей'
  const source = settings.todayStaffSource === 'MANUAL' ? 'состав задаётся вручную' : 'состав определяется графиком'
  return `Сохранено: ${moduleState}, ${guestState}, ${source}.`
}

function deadlineExample(minutes: number): string {
  const total = 19 * 60 + minutes
  const hours = String(Math.floor(total / 60) % 24).padStart(2, '0')
  const mins = String(total % 60).padStart(2, '0')
  return `Например: если бронь на 19:00 и выбран срок ${minutes} минут, стол держим до ${hours}:${mins}.`
}

function renderBookingSettings(refs: VenueSettingsRefs, settings: VenueBookingSettingsResponse) {
  refs.holdInput.value = String(settings.holdMinutes)
  refs.holdInput.min = String(settings.minHoldMinutes)
  refs.holdInput.max = String(settings.maxHoldMinutes)
  refs.bookingSummary.textContent = `Держим бронь: ${settings.holdMinutes} минут`
  refs.bookingExample.textContent = deadlineExample(settings.holdMinutes)
  refs.bookingPresetActions.replaceChildren()
  settings.quickHoldMinutes
    .filter((minutes) => minutes >= settings.minHoldMinutes && minutes <= settings.maxHoldMinutes)
    .forEach((minutes) => {
      const button = el('button', {
        className: 'button-secondary button-small',
        text: `${minutes} минут`
      }) as HTMLButtonElement
      button.disabled = minutes === settings.holdMinutes
      button.addEventListener('click', () => {
        refs.holdInput.value = String(minutes)
      })
      refs.bookingPresetActions.appendChild(button)
    })
}

type ScheduleCallbacks = {
  compact?: boolean
  onSaveDay: (weekday: number, isClosed: boolean, opensAt: string, closesAt: string) => void
  onDayDirtyChange: (weekday: number, isDirty: boolean) => void
  onEditOverride: (group: ScheduleOverrideGroup) => void
  onDeleteOverrideRange: (fromDate: string, toDate: string) => void
}

type OverrideFormMode = 'closed' | 'hours'

type ScheduleOverrideGroup = {
  fromDate: string
  toDate: string
  opensAt: string
  closesAt: string
  isClosed: boolean
  guestNote?: string | null
}

type EditingOverrideRange = {
  fromDate: string
  toDate: string
}

function isValidScheduleTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim())
}

function formatScheduleLine(opensAt: string, closesAt: string, isClosed: boolean): string {
  if (isClosed) return 'Закрыто'
  if (opensAt === closesAt) return 'Круглосуточно'
  return `${opensAt}-${closesAt}`
}

function formatOverrideScheduleLine(opensAt: string, closesAt: string, isClosed: boolean): string {
  if (isClosed) return 'Закрыто'
  if (opensAt === closesAt) return 'Круглосуточно'
  return `${opensAt}–${closesAt}`
}

function formatScheduleDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return value
  return `${match[3]}.${match[2]}.${match[1]}`
}

function addIsoDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function sameOverrideGroup(left: ScheduleOverrideGroup, right: VenueScheduleOverrideDto): boolean {
  return (
    left.isClosed === right.isClosed &&
    left.opensAt === right.opensAt &&
    left.closesAt === right.closesAt &&
    (left.guestNote ?? '') === (right.guestNote ?? '')
  )
}

function groupScheduleOverrides(overrides: VenueScheduleOverrideDto[]): ScheduleOverrideGroup[] {
  const groups: ScheduleOverrideGroup[] = []
  overrides
    .slice()
    .sort((left, right) => left.serviceDate.localeCompare(right.serviceDate))
    .forEach((override) => {
      const previous = groups[groups.length - 1]
      if (previous && addIsoDays(previous.toDate, 1) === override.serviceDate && sameOverrideGroup(previous, override)) {
        previous.toDate = override.serviceDate
        return
      }
      groups.push({
        fromDate: override.serviceDate,
        toDate: override.serviceDate,
        opensAt: override.opensAt,
        closesAt: override.closesAt,
        isClosed: override.isClosed,
        guestNote: override.guestNote
      })
    })
  return groups
}

function formatDateRange(fromDate: string, toDate: string): string {
  return fromDate === toDate ? formatScheduleDate(fromDate) : `${formatScheduleDate(fromDate)}–${formatScheduleDate(toDate)}`
}

function renderScheduleDay(
  day: VenueScheduleDayDto,
  callbacks: ScheduleCallbacks
): HTMLElement {
  const row = el('div', { className: callbacks.compact ? 'venue-schedule-day' : 'venue-form-grid' })
  row.dataset.weekday = String(day.weekday)
  const title = el('p', {
    className: 'field-label',
    text: `${WEEKDAY_LABELS[day.weekday - 1] ?? day.weekday} · ${day.configured ? formatScheduleLine(day.opensAt, day.closesAt, day.isClosed) : 'Не настроено'}`
  })
  const closedLabel = document.createElement('label')
  closedLabel.className = 'venue-settings-toggle'
  const closedInput = document.createElement('input')
  closedInput.type = 'checkbox'
  closedInput.checked = day.isClosed
  const closedText = el('span', { text: 'Закрыто' })
  append(closedLabel, closedInput, closedText)

  const opensInput = document.createElement('input')
  opensInput.className = 'venue-input'
  opensInput.type = 'time'
  opensInput.dataset.venueHoursTime = ''
  opensInput.value = day.opensAt
  opensInput.setAttribute('aria-label', 'Открываемся')
  const closesInput = document.createElement('input')
  closesInput.className = 'venue-input'
  closesInput.type = 'time'
  closesInput.dataset.venueHoursTime = ''
  closesInput.value = day.closesAt
  closesInput.setAttribute('aria-label', 'Закрываемся')
  const saveButton = el('button', {
    className: 'button-small',
    text: 'Сохранить день'
  }) as HTMLButtonElement

  const syncClosedState = () => {
    opensInput.disabled = closedInput.checked
    closesInput.disabled = closedInput.checked
  }
  const dirtyLabel = el('span', { className: 'venue-day-dirty', text: 'Не сохранено' })
  dirtyLabel.hidden = true
  let dirty = false
  const notifyDirtyState = () => {
    const nextDirty = closedInput.checked !== day.isClosed || opensInput.value !== day.opensAt || closesInput.value !== day.closesAt
    if (nextDirty === dirty) return
    dirty = nextDirty
    row.dataset.dirty = String(dirty)
    dirtyLabel.hidden = !dirty
    callbacks.onDayDirtyChange(day.weekday, dirty)
  }
  closedInput.addEventListener('change', () => {
    syncClosedState()
    notifyDirtyState()
  })
  opensInput.addEventListener('input', notifyDirtyState)
  closesInput.addEventListener('input', notifyDirtyState)
  opensInput.addEventListener('change', notifyDirtyState)
  closesInput.addEventListener('change', notifyDirtyState)
  saveButton.addEventListener('click', () => {
    callbacks.onSaveDay(day.weekday, closedInput.checked, opensInput.value, closesInput.value)
  })
  syncClosedState()
  if (callbacks.compact) {
    const toggle = el('button', { className: 'venue-day-toggle button-secondary' })
    toggle.setAttribute('aria-expanded', 'false')
    const summary = el('span', { text: title.textContent ?? '' })
    const editLabel = el('span', { text: 'Изменить' })
    append(toggle, summary, editLabel)
    const editor = el('div', { className: 'venue-form-grid venue-day-editor' })
    editor.id = `venue-day-editor-${day.weekday}`
    toggle.setAttribute('aria-controls', editor.id)
    editor.hidden = true
    append(editor, closedLabel, el('span', { text: 'Открываемся' }), opensInput, el('span', { text: 'Закрываемся' }), closesInput,
      el('p', { className: 'venue-order-sub', text: 'Одинаковое время — круглосуточно. Закрытие раньше открытия — на следующий день.' }), saveButton)
    toggle.addEventListener('click', () => {
      const open = editor.hidden
      row.parentElement?.querySelectorAll<HTMLElement>('.venue-day-editor').forEach((other) => { other.hidden = true })
      row.parentElement?.querySelectorAll<HTMLElement>('.venue-day-toggle').forEach((other) => {
        other.setAttribute('aria-expanded', 'false')
        other.lastElementChild!.textContent = 'Изменить'
      })
      editor.hidden = !open
      toggle.setAttribute('aria-expanded', String(open))
      editLabel.textContent = open ? 'Свернуть' : 'Изменить'
    })
    append(row, toggle, editor, dirtyLabel)
  } else {
    append(row, title, dirtyLabel, closedLabel, opensInput, closesInput, saveButton)
  }
  return row
}

function renderScheduleOverrideGroup(
  group: ScheduleOverrideGroup,
  callbacks: ScheduleCallbacks
): HTMLElement {
  const row = el('div', { className: 'venue-form-grid' })
  const summary = el('p', {
    className: 'venue-order-sub',
    text:
      `${formatDateRange(group.fromDate, group.toDate)} · ` +
      formatOverrideScheduleLine(group.opensAt, group.closesAt, group.isClosed)
  })
  row.appendChild(summary)
  if (group.guestNote) {
    row.appendChild(
      el('p', {
        className: 'venue-order-sub',
        text: `${group.isClosed ? 'Причина' : 'Комментарий'}: ${group.guestNote}`
      })
    )
  }
  const editButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Изменить'
  }) as HTMLButtonElement
  const deleteButton = el('button', {
    className: 'button-secondary button-small',
    text: 'Удалить'
  }) as HTMLButtonElement
  editButton.addEventListener('click', () => callbacks.onEditOverride(group))
  deleteButton.addEventListener('click', () => callbacks.onDeleteOverrideRange(group.fromDate, group.toDate))
  append(row, editButton, deleteButton)
  return row
}

function renderScheduleSettings(
  refs: VenueSettingsRefs,
  settings: VenueScheduleSettingsResponse,
  callbacks: ScheduleCallbacks
) {
  refs.scheduleSummary.textContent = `${settings.weeklyHours.length} дней · исключений: ${settings.dateOverrides.length}`
  refs.weeklyScheduleList.replaceChildren(
    ...settings.weeklyHours
      .slice()
      .sort((a, b) => a.weekday - b.weekday)
      .map((day) => refs.weeklyScheduleList.querySelector<HTMLElement>(`[data-weekday="${day.weekday}"][data-dirty="true"]`) ?? renderScheduleDay(day, callbacks))
  )
  refs.overrideList.replaceChildren(
    ...(settings.dateOverrides.length
      ? groupScheduleOverrides(settings.dateOverrides).map((group) => renderScheduleOverrideGroup(group, callbacks))
      : [el('p', { className: 'venue-order-sub', text: 'Исключения не настроены.' })])
  )
}

function renderPublicCardSettings(refs: VenueSettingsRefs, draft: PublicCardDraft) {
  refs.nameInput.value = draft.name
  refs.nameInput.disabled = false
  refs.countryInput.value = countryName(draft.countryCode)
  refs.cityInput.value = draft.city ?? ''
  refs.addressInput.value = draft.address ?? ''
  refs.guestContactInput.value = draft.guestContact ?? ''
  refs.cardDescriptionInput.value = draft.cardDescription ?? ''
  refs.countryInput.disabled = false
  refs.guestContactInput.disabled = false
  refs.cardDescriptionInput.disabled = false
  refs.cityInput.disabled = !draft.countryCode && !draft.city
  refs.addressInput.disabled = !draft.city
  refs.manualAddressButton.disabled = !draft.city
  refs.locationHint.textContent = draft.latitude != null && draft.longitude != null
    ? 'Сохранены координаты. Если изменить город или адрес, маршрут будет построен по тексту.'
    : 'Укажите улицу и номер дома. Маршрут будет построен по указанному адресу.'
}

function renderPublicReviewUrlSettings(refs: VenueSettingsRefs, settings: VenuePublicReviewUrlResponse) {
  const url = normalizeNullableText(settings.publicReviewUrl)
  refs.reviewLinkInput.value = url ?? ''
  refs.reviewLinkCurrent.textContent = url ? `Текущая ссылка: ${url}` : 'Ссылка пока не задана.'
  refs.reviewLinkClearButton.disabled = !url
}

function renderShiftExtensionSettings(refs: VenueSettingsRefs, settings: ShiftExtensionSettingsDto) {
  refs.enabledInput.checked = settings.enabled
  refs.durationSelect.value = String(settings.durationMinutes)
  if (refs.durationSelect.value !== String(settings.durationMinutes)) {
    refs.durationSelect.appendChild(new Option(`${settings.durationMinutes} минут`, String(settings.durationMinutes)))
    refs.durationSelect.value = String(settings.durationMinutes)
  }
  refs.priceInput.value = rubInputValue(settings.priceMinor)

  const price = settings.priceMinor == null ? 'цена не задана' : formatPrice(settings.priceMinor, settings.currency || 'RUB')
  const state = settings.enabled ? 'Включено' : 'Выключено'
  refs.extensionSummary.textContent = `${state} · ${settings.durationMinutes} мин · ${price}`
  refs.extensionHint.textContent = settings.configured
    ? 'Гости увидят продление в списке разделов активного счёта.'
    : 'Настройте цену и длительность, чтобы гости могли запросить продление.'
}

export function renderVenueSettingsScreen(options: VenueSettingsOptions) {
  const { root, backendUrl, isDebug, venueId, access } = options
  if (!root) return () => undefined

  let scheduled = access.duty?.mode === 'SHIFT'
  const refs = buildDom(root, true, scheduled)
  refs.publicCardPreviewButton.hidden = !options.onOpenPreview
  refs.publicCardPreviewButton.disabled = true
  const deps = buildApiDeps(isDebug)
  const section = options.section
  const inSection = (name: VenueSettingsSection) => !section || section === name
  const canManagePublicCard = inSection('card') && (access.role === 'OWNER' || access.role === 'MANAGER')
  const canManageReviewLink = inSection('card') && access.permissions.includes('VENUE_SETTINGS')
  const canManageSchedule = inSection('hours') && (access.role === 'OWNER' || access.role === 'MANAGER')
  const canManageBookingSettings = inSection('booking') && access.permissions.includes('BOOKING_MANAGE')
  const canManageShiftExtension = inSection('extension') && access.permissions.includes('SHIFT_EXTENSION_SETTINGS')
  const canManageStaffModuleSettings = inSection('team') && access.permissions.includes('STAFF_MODULE_SETTINGS_MANAGE')
  refs.backButton.remove()
  if (section) {
    const titles = { card: 'Карточка заведения', hours: 'Часы работы', team: 'Команда и доступ', booking: 'Бронирование', extension: 'Продление времени' }
    root.querySelector('h2')!.textContent = titles[section]
    // The section title replaces a duplicate card heading, while existing forms stay intact.
    const cards = { card: refs.publicCard, hours: refs.scheduleCard, team: refs.staffModuleCard, booking: refs.bookingCard, extension: refs.extensionCard }
    if (section !== 'card' && section !== 'team') cards[section].querySelector('h3')?.remove()
    if (section === 'hours') refs.scheduleCard.appendChild(refs.publicCardPreviewButton)
    if (section === 'team') {
      const links = el('div', { className: 'venue-task-list' })
      if (access.role === 'OWNER' && options.onOpenAccess && access.duty) {
        const mode = el('button')
        mode.type = 'button'
        mode.dataset.workMode = ''
        mode.textContent = access.duty.mode === 'SHIFT' ? 'Доступ к работе · По графику' : 'Доступ к работе · Свободный'
        mode.onclick = options.onOpenAccess
        links.append(mode)
      }
      if (access.role === 'OWNER' || access.role === 'MANAGER') {
        const staff = el('a', { className: 'venue-owner-action', text: 'Персонал и приглашения' })
        staff.href = '#/staff'
        links.appendChild(staff)
      }
      if (access.permissions.includes('STAFF_SCHEDULE_VIEW')) {
        const schedule = el('a', { text: 'График смен' })
        schedule.href = '#/shifts'
        schedule.hidden = access.teamScheduleModuleEnabled === false
        schedule.dataset.staffSchedule = ''
        links.append(schedule)
      }
      if (options.onOpenRecords && access.duty) {
        const ledger = el('button', { text: 'Табель команды' })
        ledger.type = 'button'
        ledger.onclick = options.onOpenRecords
        links.append(ledger)
      }
      if (access.permissions.includes('STAFF_CHAT_LINK')) {
        const chat = el('a', { className: 'venue-owner-action', text: 'Чат персонала' })
        chat.href = '#/chat'
        links.appendChild(chat)
      }
      refs.status.parentElement!.appendChild(links)
    }
  }
  const disposables: Array<() => void> = []
  const reminders = canManageBookingSettings && (access.role === 'OWNER' || access.role === 'MANAGER')
    ? mountBookingReminders(refs.bookingCard, backendUrl, venueId, access.role === 'OWNER', deps)
    : null
  if (reminders) disposables.push(reminders.dispose)
  let publication: ReturnType<typeof mountVenuePublication> | null = null
  let publicLink: ReturnType<typeof mountVenuePublicLink> | null = null
  let disposed = false
  let discarded = false
  const notifyDraftChange = () => queueMicrotask(() => {
    if (disposed) return
    publication?.draftChanged()
    options.onDraftChange?.()
  })
  const brandingSlot = el('section')
  const brandingEditor = canManagePublicCard
    ? mountVenueBranding(brandingSlot, backendUrl, venueId, buildApiDeps(isDebug), () => ({
      name: refs.nameInput.value,
      address: [refs.cityInput.value, refs.addressInput.value].filter(Boolean).join(', ')
    }), notifyDraftChange) : null
  if (brandingEditor) {
    refs.publicCardPreviewButton.after(brandingSlot)
    for (const field of [refs.nameInput, refs.cityInput, refs.addressInput]) {
      disposables.push(on(field, 'input', brandingEditor.updateIdentity))
    }
    disposables.push(brandingEditor.dispose)
  }
  const mediaEditor = canManagePublicCard ? createVenueInfoMediaEditor(backendUrl, isDebug, venueId, notifyDraftChange) : null
  if (mediaEditor) {
    const container = refs.publicCard.querySelector('[data-testid="venue-card-info-media"]')
    container?.querySelector('details')?.before(mediaEditor.element, mediaEditor.savedMaterials)
    disposables.push(mediaEditor.dispose)
  }


  let loadAbort: AbortController | null = null
  let publicCardSaveAbort: AbortController | null = null
  let reviewLinkSaveAbort: AbortController | null = null
  let scheduleSaveAbort: AbortController | null = null
  let bookingSaveAbort: AbortController | null = null
  let extensionSaveAbort: AbortController | null = null
  let staffModuleLoadAbort: AbortController | null = null
  let staffModuleSaveAbort: AbortController | null = null
  let publicCardSnapshot: PublicCardDraft | null = null
  let selectedCountryCode: string | null = 'RU'
  let selectedFormattedAddress: string | null = null
  let selectedLatitude: number | null = null
  let selectedLongitude: number | null = null
  let publicCardSaving = false
  let publicCardSaved = false
  let currentReviewLinkSettings: VenuePublicReviewUrlResponse | null = null
  let reviewLinkSaving = false
  let currentScheduleSettings: VenueScheduleSettingsResponse | null = null
  let settingsLoaded = false
  const dirtyScheduleWeekdays = new Set<number>()
  let overrideFormMode: OverrideFormMode | null = null
  let editingOverrideRange: EditingOverrideRange | null = null
  let overrideFormDirty = false
  let scheduleSaving = false
  let currentBookingSettings: VenueBookingSettingsResponse | null = null
  let currentShiftExtensionSettings: ShiftExtensionSettingsDto | null = null
  let currentStaffModuleSettings: VenueStaffModuleSettingsDto | null = null
  let staffModuleSnapshot: StaffModuleSettingsDraft | null = null
  let pendingStaffModuleDraft: StaffModuleSettingsDraft | null = null
  let staffModuleSaving = false
  let staffModuleRefreshing = false
  let staffModuleNeedsRefresh = false
  let staffModuleReadyToRetry = false

  const resetOverrideFormValues = () => {
    refs.overrideFromDateInput.value = ''
    refs.overrideToDateInput.value = ''
    refs.overrideOpensInput.value = '18:00'
    refs.overrideClosesInput.value = '00:00'
    refs.overrideNoteInput.value = ''
  }

  const updateOverrideSaveButton = () => {
    const label = scheduleSaving ? 'Сохраняем…' : 'Сохранить'
    if (refs.overrideSaveButton.textContent !== label) refs.overrideSaveButton.textContent = label
    const mode = overrideFormMode
    const fromDate = refs.overrideFromDateInput.value.trim()
    const toDate = refs.overrideToDateInput.value.trim()
    const datesValid =
      /^\d{4}-\d{2}-\d{2}$/.test(fromDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(toDate) &&
      toDate >= fromDate
    const timesValid =
      mode === 'closed' ||
      (mode === 'hours' && isValidScheduleTime(refs.overrideOpensInput.value) && isValidScheduleTime(refs.overrideClosesInput.value))
    const disabled = scheduleSaving || !mode || !datesValid || !timesValid
    if (refs.overrideSaveButton.disabled !== disabled) refs.overrideSaveButton.disabled = disabled
  }

  const syncOverrideFormMode = () => {
    const isHoursMode = overrideFormMode === 'hours'
    refs.overrideOpensLabel.hidden = !isHoursMode
    refs.overrideOpensInput.hidden = !isHoursMode
    refs.overrideClosesLabel.hidden = !isHoursMode
    refs.overrideClosesInput.hidden = !isHoursMode
    refs.overrideNoteLabel.textContent = isHoursMode ? 'Комментарий для гостей' : 'Причина'
    refs.overrideHelper.textContent = isHoursMode
      ? 'Эти часы заменят обычный график только на выбранные даты.'
      : 'Если выбрать одну и ту же дату, закроется только этот день.'
    updateOverrideSaveButton()
  }

  const openOverrideForm = (mode: OverrideFormMode, group: ScheduleOverrideGroup | null = null) => {
    if (overrideFormDirty) { announceUnsaved(); return }
    overrideFormMode = mode
    editingOverrideRange = group ? { fromDate: group.fromDate, toDate: group.toDate } : null
    overrideFormDirty = false
    refs.overrideForm.hidden = false
    refs.overrideFormTitle.textContent = mode === 'closed' ? 'Закрыть период' : 'Изменить часы на период'
    refs.overrideFromDateInput.disabled = false
    refs.overrideToDateInput.disabled = false
    if (group) {
      refs.overrideFromDateInput.value = group.fromDate
      refs.overrideToDateInput.value = group.toDate
      refs.overrideOpensInput.value = group.opensAt
      refs.overrideClosesInput.value = group.closesAt
      refs.overrideNoteInput.value = group.guestNote ?? ''
    } else {
      resetOverrideFormValues()
    }
    syncOverrideFormMode()
  }

  const closeOverrideForm = (saved = false) => {
    if (!saved && overrideFormDirty && !window.confirm('Отменить несохранённые изменения исключения? Сохранённое расписание не изменится.')) { announceUnsaved(); return }
    overrideFormMode = null
    editingOverrideRange = null
    overrideFormDirty = false
    refs.overrideForm.hidden = true
    refs.overrideFromDateInput.disabled = false
    refs.overrideToDateInput.disabled = false
    resetOverrideFormValues()
    updateOverrideSaveButton()
  }

  const toggleOverrideList = () => {
    refs.overrideList.hidden = !refs.overrideList.hidden
    refs.showOverridesButton.textContent = refs.overrideList.hidden ? 'Показать исключения' : 'Скрыть исключения'
  }

  if (!canManagePublicCard) {
    refs.publicCard.remove()
  }
  if (!canManageReviewLink) {
    refs.reviewLinkCard.remove()
  }
  if (!canManageSchedule) {
    refs.scheduleCard.remove()
  }
  if (!canManageBookingSettings) {
    refs.bookingCard.remove()
  }
  if (!canManageShiftExtension) {
    refs.extensionCard.remove()
  }
  if (!canManageStaffModuleSettings) {
    refs.staffModuleCard.remove()
  } else if (isShiftManager(access)) {
    refs.staffModuleForm.prepend(el('p', {
      className: 'venue-order-sub',
      text: 'В посменном режиме только владелец может включить или отключить модуль. Для изменения своего графика обратитесь к владельцу или другому управляющему.'
    }))
  }
  if (
    !canManagePublicCard &&
    !canManageReviewLink &&
    !canManageSchedule &&
    !canManageBookingSettings &&
    !canManageShiftExtension &&
    !canManageStaffModuleSettings
  ) {
    refs.status.textContent = 'У вас нет доступа к настройкам заведения.'
  }

  const currentStaffModuleDraft = (): StaffModuleSettingsDraft => ({
    teamScheduleModuleEnabled: refs.staffModuleMasterInput.checked,
    guestTeamVisible: refs.staffModuleGuestVisibleInput.checked,
    todayStaffSource: refs.staffModuleScheduleInput.checked ? 'SCHEDULE' : 'MANUAL'
  })

  const applyStaffModuleDraft = (draft: StaffModuleSettingsDraft) => {
    refs.staffModuleMasterInput.checked = draft.teamScheduleModuleEnabled
    refs.staffModuleGuestVisibleInput.checked = draft.guestTeamVisible
    refs.staffModuleManualInput.checked = draft.todayStaffSource === 'MANUAL'
    refs.staffModuleScheduleInput.checked = draft.todayStaffSource === 'SCHEDULE'
  }

  const staffModuleIsDirty = () => {
    if (!staffModuleSnapshot) return false
    return !sameStaffModuleDraft(currentStaffModuleDraft(), staffModuleSnapshot)
  }

  const closeStaffModuleConfirmation = () => {
    pendingStaffModuleDraft = null
    refs.staffModuleConfirmation.hidden = true
  }

  const updateStaffModuleControls = () => {
    if (!canManageStaffModuleSettings) return
    const loaded = currentStaffModuleSettings != null && staffModuleSnapshot != null
    const confirmationOpen = pendingStaffModuleDraft != null
    const busy = staffModuleSaving || staffModuleRefreshing
    refs.staffModuleMasterInput.disabled = isShiftManager(access) || !loaded || busy || confirmationOpen
    const nestedDisabled = !loaded || busy || confirmationOpen || !refs.staffModuleMasterInput.checked
    refs.staffModuleNested.dataset.disabled = String(nestedDisabled)
    refs.staffModuleNested.setAttribute('aria-disabled', String(nestedDisabled))
    refs.staffModuleGuestVisibleInput.disabled = nestedDisabled
    refs.staffModuleManualInput.disabled = nestedDisabled
    refs.staffModuleScheduleInput.disabled = nestedDisabled
    refs.staffModuleSaveButton.disabled =
      !loaded || busy || confirmationOpen || staffModuleNeedsRefresh || !staffModuleIsDirty()
    refs.staffModuleSaveButton.textContent = staffModuleSaving ? 'Сохраняем…' : 'Сохранить'
    refs.staffModuleRefreshButton.hidden = !staffModuleNeedsRefresh
    refs.staffModuleRefreshButton.disabled = busy
    refs.staffModuleRetryButton.hidden = !staffModuleReadyToRetry
    refs.staffModuleRetryButton.disabled = busy || !staffModuleIsDirty()
    refs.staffModuleConfirmButton.disabled = busy
    refs.staffModuleCancelButton.disabled = busy
  }

  const setStaffModuleAuthoritativeSettings = (
    settings: VenueStaffModuleSettingsDto,
    draftToKeep: StaffModuleSettingsDraft | null = null
  ) => {
    currentStaffModuleSettings = settings
    const link = root.querySelector<HTMLElement>('[data-staff-schedule]')
    if (link) link.hidden = !settings.teamScheduleModuleEnabled
    staffModuleSnapshot = staffModuleSettingsToDraft(settings)
    applyStaffModuleDraft(draftToKeep ?? staffModuleSnapshot)
  }

  const loadStaffModuleSettings = async (preserveDraft = false) => {
    if (!canManageStaffModuleSettings || staffModuleSaving) return
    const draftToKeep = preserveDraft && staffModuleSnapshot ? currentStaffModuleDraft() : null
    staffModuleRefreshing = true
    closeStaffModuleConfirmation()
    updateStaffModuleControls()
    refs.staffModuleStatus.textContent = preserveDraft
      ? 'Обновляем актуальные данные. Черновик останется в форме…'
      : 'Загрузка настроек модуля…'
    staffModuleLoadAbort?.abort()
    const controller = new AbortController()
    staffModuleLoadAbort = controller
    const result = await venueGetStaffModuleSettings(
      backendUrl,
      venueId,
      deps,
      controller.signal
    )
    if (disposed || staffModuleLoadAbort !== controller) return
    staffModuleLoadAbort = null
    staffModuleRefreshing = false
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      staffModuleNeedsRefresh = true
      renderApiError(refs.staffModuleStatus, result.error, isDebug)
      updateStaffModuleControls()
      return
    }
    setStaffModuleAuthoritativeSettings(result.data, draftToKeep)
    staffModuleNeedsRefresh = false
    staffModuleReadyToRetry = draftToKeep != null && staffModuleIsDirty()
    if (draftToKeep && staffModuleReadyToRetry) {
      refs.staffModuleStatus.textContent =
        'Актуальные данные загружены. Черновик сохранён — проверьте его и повторите сохранение.'
    } else if (draftToKeep) {
      refs.staffModuleStatus.textContent = 'Актуальные настройки уже совпадают с вашим черновиком.'
    } else {
      refs.staffModuleStatus.textContent = 'Настройки модуля загружены.'
    }
    updateStaffModuleControls()
  }

  const saveStaffModuleSettings = async (draft: StaffModuleSettingsDraft) => {
    const authoritative = currentStaffModuleSettings
    if (
      !canManageStaffModuleSettings ||
      !authoritative ||
      staffModuleSaving ||
      staffModuleRefreshing ||
      staffModuleNeedsRefresh
    ) return

    staffModuleSaving = true
    staffModuleReadyToRetry = false
    closeStaffModuleConfirmation()
    updateStaffModuleControls()
    staffModuleSaveAbort?.abort()
    const controller = new AbortController()
    staffModuleSaveAbort = controller
    const result = await venueUpdateStaffModuleSettings(
      backendUrl,
      {
        venueId,
        body: {
          teamScheduleModuleEnabled: draft.teamScheduleModuleEnabled,
          guestTeamVisible: draft.guestTeamVisible,
          todayStaffSource: draft.todayStaffSource,
          expectedUpdatedAt: authoritative.updatedAt
        }
      },
      deps,
      controller.signal
    )
    if (disposed || staffModuleSaveAbort !== controller) return
    staffModuleSaveAbort = null
    staffModuleSaving = false
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      if (normalizeErrorCode(result.error) === ApiErrorCodes.STAFF_MODULE_SETTINGS_STALE) {
        staffModuleNeedsRefresh = true
        refs.staffModuleStatus.textContent =
          'Настройки изменились. Обновите данные и повторите действие. Черновик сохранён.'
        updateStaffModuleControls()
        return
      }
      renderApiError(refs.staffModuleStatus, result.error, isDebug)
      updateStaffModuleControls()
      return
    }
    setStaffModuleAuthoritativeSettings(result.data)
    staffModuleNeedsRefresh = false
    refs.staffModuleStatus.textContent = staffModuleSavedSummary(result.data)
    updateStaffModuleControls()
    options.onStaffModuleSettingsSaved?.(result.data)
    showToast('Настройки команды и графика смен сохранены.')
  }

  const beginStaffModuleSave = () => {
    if (!staffModuleIsDirty() || staffModuleNeedsRefresh) return
    const draft = currentStaffModuleDraft()
    if (
      currentStaffModuleSettings?.teamScheduleModuleEnabled &&
      !draft.teamScheduleModuleEnabled
    ) {
      pendingStaffModuleDraft = draft
      refs.staffModuleConfirmation.hidden = false
      refs.staffModuleStatus.textContent = 'Проверьте последствия отключения и подтвердите действие.'
      updateStaffModuleControls()
      return
    }
    void saveStaffModuleSettings(draft)
  }

  const currentPublicCardDraft = (): PublicCardDraft => ({
    name: refs.nameInput.value.trim(),
    city: normalizeNullableText(refs.cityInput.value),
    address: normalizeNullableText(refs.addressInput.value),
    countryCode: normalizeNullableText(selectedCountryCode)?.toUpperCase() ?? null,
    formattedAddress: normalizeNullableText(selectedFormattedAddress),
    latitude: selectedLatitude,
    longitude: selectedLongitude,
    guestContact: normalizeNullableText(refs.guestContactInput.value),
    cardDescription: normalizeNullableText(refs.cardDescriptionInput.value)
  })

  const publicCardIsDirty = () => {
    if (!publicCardSnapshot) return false
    return !sameDraft(currentPublicCardDraft(), publicCardSnapshot)
  }

  const scheduleIsDirty = () => dirtyScheduleWeekdays.size > 0 || overrideFormDirty

  const updatePreviewButton = () => {
    refs.publicCardPreviewButton.disabled = !settingsLoaded || publicCardSaving || scheduleSaving
  }

  const updateScheduleControls = () => {
    const disabled = scheduleSaving || !settingsLoaded
    refs.overrideCancelButton.disabled = disabled
    refs.closePeriodButton.disabled = disabled
    refs.changeHoursPeriodButton.disabled = disabled
    refs.showOverridesButton.disabled = disabled
    refs.weeklyScheduleList.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      button.disabled = disabled
    })
    refs.overrideList.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      button.disabled = disabled
    })
  }

  const currentReviewLinkValue = () => normalizeNullableText(refs.reviewLinkInput.value)

  const reviewLinkIsDirty = () => {
    if (!currentReviewLinkSettings) return false
    return currentReviewLinkValue() !== normalizeNullableText(currentReviewLinkSettings.publicReviewUrl)
  }

  const updatePublicCardSaveButton = () => {
    if (publicCardSaving) {
      refs.publicCardSaveButton.disabled = true
      refs.publicCardSaveButton.textContent = 'Сохраняем…'
      return
    }
    const dirty = publicCardIsDirty()
    refs.publicCardSaveButton.disabled = !dirty
    refs.publicCardSaveButton.textContent = publicCardSaved && !dirty ? '✓ Сохранено' : 'Сохранить'
  }

  const updateReviewLinkButtons = () => {
    if (reviewLinkSaving) {
      refs.reviewLinkSaveButton.disabled = true
      refs.reviewLinkClearButton.disabled = true
      refs.reviewLinkSaveButton.textContent = 'Сохраняем…'
      return
    }
    refs.reviewLinkSaveButton.textContent = 'Сохранить'
    refs.reviewLinkSaveButton.disabled = !reviewLinkIsDirty()
    refs.reviewLinkClearButton.disabled = !normalizeNullableText(currentReviewLinkSettings?.publicReviewUrl)
  }

  const publicCardInputState = new Map<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement, boolean>()
  const setPublicCardBusy = (busy: boolean) => {
    publicCardSaving = busy
    if (busy) {
      refs.publicCardForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('input, textarea, button').forEach((input) => {
        if (brandingSlot.contains(input)) return
        publicCardInputState.set(input, input.disabled)
        input.disabled = true
      })
    } else {
      publicCardInputState.forEach((disabled, input) => { input.disabled = disabled })
      publicCardInputState.clear()
    }
    updatePublicCardSaveButton()
    updatePreviewButton()
  }

  const setReviewLinkBusy = (busy: boolean) => {
    reviewLinkSaving = busy
    refs.reviewLinkInput.disabled = busy
    updateReviewLinkButtons()
  }

  const setBookingBusy = (busy: boolean) => {
    refs.holdInput.disabled = busy
    refs.bookingPresetActions.querySelectorAll('button').forEach((button) => { button.disabled = busy })
    refs.bookingSaveButton.disabled = busy
    refs.bookingSaveButton.textContent = busy ? 'Сохраняем…' : 'Сохранить'
  }

  const scheduleInputState = new Map<HTMLInputElement | HTMLTextAreaElement, boolean>()
  const setScheduleBusy = (busy: boolean) => {
    if (busy) {
      refs.scheduleCard.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((input) => {
        scheduleInputState.set(input, input.disabled)
        input.disabled = true
      })
    } else {
      scheduleInputState.forEach((disabled, input) => { input.disabled = disabled })
      scheduleInputState.clear()
    }
    scheduleSaving = busy
    updatePreviewButton()
    updateOverrideSaveButton()
    updateScheduleControls()
  }

  const setExtensionBusy = (busy: boolean) => {
    refs.enabledInput.disabled = busy
    refs.durationSelect.disabled = busy
    refs.priceInput.disabled = busy
    refs.extensionSaveButton.disabled = busy
    refs.extensionSaveButton.textContent = busy ? 'Сохраняем…' : 'Сохранить'
  }

  const applyPublicCardSettings = (settings: VenuePublicCardSettingsResponse) => {
    const draft = settingsToDraft(settings)
    selectedCountryCode = draft.countryCode
    selectedFormattedAddress = draft.formattedAddress
    selectedLatitude = draft.latitude
    selectedLongitude = draft.longitude
    renderPublicCardSettings(refs, draft)
    // Text controls normalize line breaks, including in older records created by the bot.
    publicCardSnapshot = currentPublicCardDraft()
  }

  const load = async () => {
    if (
      !canManagePublicCard &&
      !canManageReviewLink &&
      !canManageSchedule &&
      !canManageBookingSettings &&
      !canManageShiftExtension
    ) return
    settingsLoaded = false
    updatePreviewButton()
    updateScheduleControls()
    refs.status.textContent = 'Загрузка…'
    loadAbort?.abort()
    const controller = new AbortController()
    loadAbort = controller
    if (canManagePublicCard) {
      const result = await venueGetPublicCardSettings(backendUrl, { venueId }, deps, controller.signal)
      if (disposed || loadAbort !== controller) return
      if (!result.ok) {
        if (result.error.code === REQUEST_ABORTED_CODE) return
        loadAbort = null
        renderApiError(refs.status, result.error, isDebug)
        return
      }
      applyPublicCardSettings(result.data)
      brandingEditor?.updateIdentity()
      updatePublicCardSaveButton()
    }
    if (canManageReviewLink) {
      const result = await venueGetPublicReviewUrl(backendUrl, { venueId }, deps, controller.signal)
      if (disposed || loadAbort !== controller) return
      if (!result.ok) {
        if (result.error.code === REQUEST_ABORTED_CODE) return
        loadAbort = null
        renderApiError(refs.status, result.error, isDebug)
        return
      }
      currentReviewLinkSettings = result.data
      renderPublicReviewUrlSettings(refs, currentReviewLinkSettings)
      updateReviewLinkButtons()
    }
    if (canManageSchedule) {
      const result = await venueGetScheduleSettings(backendUrl, { venueId }, deps, controller.signal)
      if (disposed || loadAbort !== controller) return
      if (!result.ok) {
        if (result.error.code === REQUEST_ABORTED_CODE) return
        loadAbort = null
        renderApiError(refs.status, result.error, isDebug)
        return
      }
      currentScheduleSettings = result.data
      dirtyScheduleWeekdays.clear()
      overrideFormDirty = false
      renderScheduleSettings(refs, currentScheduleSettings, scheduleCallbacks)
      updateScheduleControls()
    }
    if (canManageBookingSettings) {
      const result = await venueGetBookingSettings(backendUrl, { venueId }, deps, controller.signal)
      if (disposed || loadAbort !== controller) return
      if (!result.ok) {
        if (result.error.code === REQUEST_ABORTED_CODE) return
        loadAbort = null
        renderApiError(refs.status, result.error, isDebug)
        return
      }
      currentBookingSettings = result.data
      renderBookingSettings(refs, currentBookingSettings)
    }
    if (canManageShiftExtension) {
      const result = await venueGetShiftExtensionSettings(backendUrl, { venueId }, deps, controller.signal)
      if (disposed || loadAbort !== controller) return
      if (!result.ok) {
        if (result.error.code === REQUEST_ABORTED_CODE) return
        loadAbort = null
        renderApiError(refs.status, result.error, isDebug)
        return
      }
      currentShiftExtensionSettings = result.data.settings
      renderShiftExtensionSettings(refs, currentShiftExtensionSettings)
    }
    loadAbort = null
    settingsLoaded = true
    notifyDraftChange()
    updatePreviewButton()
    updateScheduleControls()
    refs.status.textContent = ''
  }

  const savePublicCardSettings = async () => {
    if (!canManagePublicCard || !publicCardSnapshot || publicCardSaving || publication?.isPublishing()) return
    if (!publicCardIsDirty()) return
    const draft = currentPublicCardDraft()
    if (!draft.name && draft.name !== publicCardSnapshot.name) {
      refs.cardFeedback.textContent = 'Введите название заведения.'
      refs.nameInput.focus()
      return
    }
    if (!draft.city && publicCardSnapshot.city) {
      refs.cardFeedback.textContent = 'Укажите город заведения.'
      refs.cityInput.focus()
      return
    }
    const baseline = publicCardSnapshot
    const localityChanged = draft.city !== baseline.city || draft.countryCode !== baseline.countryCode
    if (localityChanged && !draft.countryCode) {
      refs.cardFeedback.textContent = 'Выберите страну заведения.'
      refs.countryInput.focus()
      return
    }
    const preserveAddress = !localityChanged &&
      draft.address === baseline.address && draft.formattedAddress === baseline.formattedAddress &&
      draft.latitude === baseline.latitude && draft.longitude === baseline.longitude
    const city = draft.city ?? ''
    const address = draft.address ?? ''
    const guestContact = draft.guestContact ?? ''
    const cardDescription = draft.cardDescription ?? ''
    if (city.length > PUBLIC_CARD_CITY_MAX_LENGTH) {
      refs.cardFeedback.textContent = `Город должен быть не длиннее ${PUBLIC_CARD_CITY_MAX_LENGTH} символов.`
      return
    }
    if (address.length > PUBLIC_CARD_ADDRESS_MAX_LENGTH) {
      refs.cardFeedback.textContent = `Адрес должен быть не длиннее ${PUBLIC_CARD_ADDRESS_MAX_LENGTH} символов.`
      return
    }
    if (guestContact.length > PUBLIC_CARD_GUEST_CONTACT_MAX_LENGTH) {
      refs.cardFeedback.textContent =
        `Контакт для гостей должен быть не длиннее ${PUBLIC_CARD_GUEST_CONTACT_MAX_LENGTH} символов.`
      return
    }
    if (cardDescription.length > PUBLIC_CARD_DESCRIPTION_MAX_LENGTH) {
      refs.cardFeedback.textContent =
        `Описание должно быть не длиннее ${PUBLIC_CARD_DESCRIPTION_MAX_LENGTH} символов.`
      return
    }
    if ((draft.latitude == null) !== (draft.longitude == null)) {
      refs.cardFeedback.textContent = 'Координаты адреса неполные. Выберите адрес заново или сохраните вручную.'
      return
    }

    refs.cardFeedback.textContent = 'Сохраняем карточку…'
    setPublicCardBusy(true)
    notifyDraftChange()
    publicCardSaveAbort?.abort()
    const controller = new AbortController()
    publicCardSaveAbort = controller
    const result = await venueUpdatePublicCardSettings(
      backendUrl,
      {
        venueId,
        body: {
          ...(draft.name !== baseline.name ? { name: draft.name } : {}),
          ...(localityChanged ? { city: draft.city, countryCode: draft.countryCode } : {}),
          preserveAddress,
          ...(!preserveAddress ? {
            address: draft.address,
            formattedAddress: draft.formattedAddress,
            latitude: draft.latitude,
            longitude: draft.longitude
          } : {}),
          guestContact: draft.guestContact,
          cardDescription: draft.cardDescription
        }
      },
      deps,
      controller.signal
    )
    if (disposed || publicCardSaveAbort !== controller) return
    publicCardSaveAbort = null
    setPublicCardBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.cardFeedback, result.error, isDebug)
      return
    }
    applyPublicCardSettings(result.data)
    brandingEditor?.updateIdentity()
    options.onCardSaved?.(result.data)
    publication?.updateName(result.data.name)
    window.dispatchEvent(new CustomEvent('venue-public-card-saved', { detail: result.data }))
    refs.cardFeedback.textContent = 'Публичная карточка сохранена.'
    showToast('Публичная карточка сохранена.')
    publicCardSaved = true
    updatePublicCardSaveButton()
  }

  const saveReviewLinkSettings = async () => {
    if (!canManageReviewLink || reviewLinkSaving || publication?.isPublishing() || !reviewLinkIsDirty()) return
    const value = currentReviewLinkValue()
    if (!value) {
      refs.status.textContent = 'Введите ссылку или очистите текущую настройку.'
      return
    }
    if (value.length > PUBLIC_REVIEW_URL_MAX_LENGTH || !value.startsWith('https://')) {
      refs.status.textContent = 'Ссылка должна начинаться с https:// и быть короче 2048 символов.'
      return
    }

    setReviewLinkBusy(true)
    notifyDraftChange()
    reviewLinkSaveAbort?.abort()
    const controller = new AbortController()
    reviewLinkSaveAbort = controller
    const result = await venueUpdatePublicReviewUrl(
      backendUrl,
      { venueId, body: { publicReviewUrl: value } },
      deps,
      controller.signal
    )
    if (disposed || reviewLinkSaveAbort !== controller) return
    reviewLinkSaveAbort = null
    setReviewLinkBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentReviewLinkSettings = result.data
    renderPublicReviewUrlSettings(refs, currentReviewLinkSettings)
    updateReviewLinkButtons()
    refs.status.textContent = 'Ссылка для отзывов сохранена.'
    showToast('Ссылка для отзывов сохранена.')
  }

  const clearReviewLinkSettings = async () => {
    if (!canManageReviewLink || reviewLinkSaving || publication?.isPublishing() || !normalizeNullableText(currentReviewLinkSettings?.publicReviewUrl)) return
    setReviewLinkBusy(true)
    notifyDraftChange()
    reviewLinkSaveAbort?.abort()
    const controller = new AbortController()
    reviewLinkSaveAbort = controller
    const result = await venueClearPublicReviewUrl(backendUrl, { venueId }, deps, controller.signal)
    if (disposed || reviewLinkSaveAbort !== controller) return
    reviewLinkSaveAbort = null
    setReviewLinkBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentReviewLinkSettings = result.data
    renderPublicReviewUrlSettings(refs, currentReviewLinkSettings)
    updateReviewLinkButtons()
    refs.status.textContent = 'Ссылка для отзывов очищена.'
    showToast('Ссылка для отзывов очищена.')
  }

  const saveScheduleDay = async (weekday: number, isClosed: boolean, opensAt: string, closesAt: string) => {
    if (!canManageSchedule || !currentScheduleSettings) return
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
      refs.status.textContent = 'Некорректный день недели.'
      return
    }
    if (!isClosed && (!isValidScheduleTime(opensAt) || !isValidScheduleTime(closesAt))) {
      refs.status.textContent = 'Введите время в формате HH:mm.'
      return
    }

    setScheduleBusy(true)
    scheduleSaveAbort?.abort()
    const controller = new AbortController()
    scheduleSaveAbort = controller
    const result = await venueUpdateScheduleDay(
      backendUrl,
      {
        venueId,
        weekday,
        body: {
          isClosed,
          opensAt: isClosed ? null : opensAt,
          closesAt: isClosed ? null : closesAt
        }
      },
      deps,
      controller.signal
    )
    if (disposed || scheduleSaveAbort !== controller) return
    scheduleSaveAbort = null
    setScheduleBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentScheduleSettings = result.data
    dirtyScheduleWeekdays.delete(weekday)
    const savedRow = refs.weeklyScheduleList.querySelector<HTMLElement>(`[data-weekday="${weekday}"]`)
    if (savedRow) savedRow.dataset.dirty = 'false'
    renderScheduleSettings(refs, currentScheduleSettings, scheduleCallbacks)
    refs.status.textContent = 'Часы работы сохранены.'
    showToast('Часы работы сохранены.')
  }

  const saveScheduleOverride = async () => {
    if (!canManageSchedule || !currentScheduleSettings) return
    const mode = overrideFormMode
    const fromDate = refs.overrideFromDateInput.value.trim()
    const toDate = refs.overrideToDateInput.value.trim()
    const isClosed = mode === 'closed'
    const opensAt = refs.overrideOpensInput.value
    const closesAt = refs.overrideClosesInput.value
    const guestNote = refs.overrideNoteInput.value.trim() || null
    const originalRange = editingOverrideRange
    if (!mode) {
      refs.status.textContent = 'Выберите действие для исключения.'
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      refs.status.textContent = 'Выберите даты периода.'
      return
    }
    if (toDate < fromDate) {
      refs.status.textContent = 'Дата окончания должна быть не раньше даты начала.'
      return
    }
    if (!isClosed && (!isValidScheduleTime(opensAt) || !isValidScheduleTime(closesAt))) {
      refs.status.textContent = 'Введите время в формате HH:mm.'
      return
    }

    setScheduleBusy(true)
    scheduleSaveAbort?.abort()
    const controller = new AbortController()
    scheduleSaveAbort = controller
    const body = {
      fromDate,
      toDate,
      isClosed,
      opensAt: isClosed ? null : opensAt,
      closesAt: isClosed ? null : closesAt,
      guestNote
    }
    const result = originalRange
      ? await venueReplaceScheduleOverrideRange(
          backendUrl,
          {
            venueId,
            fromDate: originalRange.fromDate,
            toDate: originalRange.toDate,
            body
          },
          deps,
          controller.signal
        )
      : await venueUpdateScheduleOverrideRange(
          backendUrl,
          {
            venueId,
            body
          },
          deps,
          controller.signal
        )
    if (disposed || scheduleSaveAbort !== controller) return
    scheduleSaveAbort = null
    setScheduleBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentScheduleSettings = result.data
    renderScheduleSettings(refs, currentScheduleSettings, scheduleCallbacks)
    refs.overrideList.hidden = false
    refs.showOverridesButton.textContent = 'Скрыть исключения'
    closeOverrideForm(true)
    const successMessage = isClosed ? 'Исключение сохранено.' : 'Особые часы сохранены.'
    refs.status.textContent = successMessage
    showToast(successMessage)
  }

  const deleteScheduleOverrideRange = async (fromDate: string, toDate: string, announce = true) => {
    if (!canManageSchedule || !currentScheduleSettings) return
    setScheduleBusy(true)
    scheduleSaveAbort?.abort()
    const controller = new AbortController()
    scheduleSaveAbort = controller
    const result = await venueDeleteScheduleOverrideRange(
      backendUrl,
      { venueId, fromDate, toDate },
      deps,
      controller.signal
    )
    if (disposed || scheduleSaveAbort !== controller) return
    scheduleSaveAbort = null
    setScheduleBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentScheduleSettings = result.data
    renderScheduleSettings(refs, currentScheduleSettings, scheduleCallbacks)
    if (announce) {
      refs.status.textContent = 'Исключение удалено.'
      showToast('Исключение удалено.')
    }
  }

  const scheduleCallbacks: ScheduleCallbacks = {
    compact: true,
    onSaveDay: (weekday, isClosed, opensAt, closesAt) =>
      void saveScheduleDay(weekday, isClosed, opensAt, closesAt),
    onDayDirtyChange: (weekday, isDirty) => {
      if (isDirty) {
        dirtyScheduleWeekdays.add(weekday)
      } else {
        dirtyScheduleWeekdays.delete(weekday)
      }
    },
    onEditOverride: (group) => {
      openOverrideForm(group.isClosed ? 'closed' : 'hours', group)
      refs.overrideList.hidden = false
      refs.showOverridesButton.textContent = 'Скрыть исключения'
    },
    onDeleteOverrideRange: (fromDate, toDate) => void deleteScheduleOverrideRange(fromDate, toDate)
  }

  const saveBookingSettings = async () => {
    if (!canManageBookingSettings || !currentBookingSettings) return
    const raw = refs.holdInput.value.trim()
    const holdMinutes = Number(raw)
    if (
      !/^\d+$/.test(raw) ||
      !Number.isInteger(holdMinutes) ||
      holdMinutes < currentBookingSettings.minHoldMinutes ||
      holdMinutes > currentBookingSettings.maxHoldMinutes
    ) {
      refs.status.textContent =
        `Введите число от ${currentBookingSettings.minHoldMinutes} до ` +
        `${currentBookingSettings.maxHoldMinutes} минут.`
      return
    }

    setBookingBusy(true)
    bookingSaveAbort?.abort()
    const controller = new AbortController()
    bookingSaveAbort = controller
    const result = await venueUpdateBookingSettings(
      backendUrl,
      { venueId, body: { holdMinutes } },
      deps,
      controller.signal
    )
    if (disposed || bookingSaveAbort !== controller) return
    bookingSaveAbort = null
    setBookingBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentBookingSettings = result.data
    renderBookingSettings(refs, currentBookingSettings)
    refs.status.textContent = 'Настройки брони сохранены.'
    showToast('Настройки брони сохранены.')
  }

  const saveShiftExtensionSettings = async () => {
    if (!canManageShiftExtension || !currentShiftExtensionSettings) return
    const durationMinutes = Number(refs.durationSelect.value)
    const priceMinor = parsePriceMinor(refs.priceInput.value)
    if (!Number.isInteger(durationMinutes) || durationMinutes <= 0 || durationMinutes > 240) {
      refs.status.textContent = 'Выберите длительность от 1 до 240 минут.'
      return
    }
    if (refs.enabledInput.checked && priceMinor == null) {
      refs.status.textContent = 'Укажите цену, чтобы включить продление.'
      return
    }
    if (refs.priceInput.value.trim() && priceMinor == null) {
      refs.status.textContent = 'Цена должна быть положительным числом в рублях.'
      return
    }

    setExtensionBusy(true)
    extensionSaveAbort?.abort()
    const controller = new AbortController()
    extensionSaveAbort = controller
    const result = await venueUpdateShiftExtensionSettings(
      backendUrl,
      {
        venueId,
        body: {
          enabled: refs.enabledInput.checked,
          durationMinutes,
          priceMinor,
          currency: 'RUB',
          maxExtensionsPerSession: currentShiftExtensionSettings.maxExtensionsPerSession ?? null
        }
      },
      deps,
      controller.signal
    )
    if (disposed || extensionSaveAbort !== controller) return
    extensionSaveAbort = null
    setExtensionBusy(false)
    notifyDraftChange()
    if (!result.ok) {
      if (result.error.code === REQUEST_ABORTED_CODE) return
      renderApiError(refs.status, result.error, isDebug)
      return
    }
    currentShiftExtensionSettings = result.data.settings
    renderShiftExtensionSettings(refs, currentShiftExtensionSettings)
    refs.status.textContent = 'Настройки сохранены.'
    showToast('Настройки сохранены')
  }

  const markPublicCardChanged = () => {
    publicCardSaved = false
    refs.cardFeedback.textContent = ''
    updatePublicCardSaveButton()
  }

  const openPublicCardPreview = () => {
    if (!settingsLoaded || brandingEditor?.busy() || publicCardSaving || scheduleSaving) {
      refs.status.textContent = 'Дождитесь загрузки настроек.'
      return
    }
    if (hasUnsavedChanges()) {
      refs.status.textContent = UNSAVED_PREVIEW_MESSAGE
      showToast(UNSAVED_PREVIEW_MESSAGE)
      return
    }
    options.onOpenPreview?.()
  }

  const closeSuggestions = (container: HTMLDivElement) => {
    container.hidden = true
    container.replaceChildren()
  }

  const renderSuggestionMessage = (container: HTMLDivElement, message: string) => {
    container.replaceChildren(el('div', { className: 'venue-suggestion-message', text: message }))
    container.hidden = false
  }

  const renderCountryOptions = () => {
    const matches = filterCountries(refs.countryInput.value)
    refs.countryInput.setAttribute('aria-expanded', matches.length ? 'true' : 'false')
    if (!matches.length) {
      closeSuggestions(refs.countryOptions)
      return
    }
    refs.countryOptions.replaceChildren()
    matches.forEach((country) => {
      const button = el('button', {
        className: 'venue-suggestion-option',
        text: `${country.name} · ${country.code}`
      }) as HTMLButtonElement
      button.type = 'button'
      button.addEventListener('click', () => {
        const changed = selectedCountryCode !== country.code
        selectedCountryCode = country.code
        refs.countryInput.value = country.name
        refs.cityInput.disabled = false
        refs.addressInput.disabled = true
        refs.manualAddressButton.disabled = true
        if (changed) {
          refs.cityInput.value = ''
          refs.addressInput.value = ''
        selectedFormattedAddress = null
        selectedLatitude = null
        selectedLongitude = null
          refs.locationHint.textContent = 'Страна изменена: выберите город и укажите адрес заново.'
        }
        closeSuggestions(refs.countryOptions)
        refs.countryInput.setAttribute('aria-expanded', 'false')
        markPublicCardChanged()
      })
      refs.countryOptions.appendChild(button)
    })
    refs.countryOptions.hidden = false
  }

  const renderCityItems = (
    container: HTMLDivElement,
    items: LocalCityOption[],
    onSelect: (item: LocalCityOption) => void
  ) => {
    if (!items.length) {
      renderSuggestionMessage(container, 'Ничего не найдено. Можно ввести город вручную.')
      return
    }
    container.replaceChildren()
    items.slice(0, 7).forEach((item) => {
      const button = el('button', { className: 'venue-suggestion-option' }) as HTMLButtonElement
      button.type = 'button'
      button.appendChild(el('span', { text: item.name }))
      if (item.region) {
        button.appendChild(el('small', { text: item.region }))
      }
      button.addEventListener('click', () => onSelect(item))
      container.appendChild(button)
    })
    container.hidden = false
  }

  const renderCitySuggestions = () => {
    const countryCode = selectedCountryCode
    const query = refs.cityInput.value.trim()
    if (!countryCode || query.length < 2) {
      closeSuggestions(refs.citySuggestions)
      return
    }
    renderCityItems(refs.citySuggestions, filterCities(countryCode, query), (item) => {
      refs.cityInput.value = item.name
      refs.addressInput.disabled = false
      refs.manualAddressButton.disabled = false
      refs.addressInput.value = ''
      selectedFormattedAddress = null
      selectedLatitude = null
      selectedLongitude = null
      refs.locationHint.textContent = 'Укажите улицу и номер дома. Маршрут будет построен по указанному адресу.'
      closeSuggestions(refs.citySuggestions)
      markPublicCardChanged()
    })
  }

  const clearTrustedAddress = (message?: string) => {
    selectedFormattedAddress = null
    selectedLatitude = null
    selectedLongitude = null
    if (message) refs.locationHint.textContent = message
  }

  disposables.push(on(refs.staffModuleMasterInput, 'change', updateStaffModuleControls))
  disposables.push(on(refs.staffModuleGuestVisibleInput, 'change', updateStaffModuleControls))
  disposables.push(on(refs.staffModuleManualInput, 'change', updateStaffModuleControls))
  disposables.push(on(refs.staffModuleScheduleInput, 'change', updateStaffModuleControls))
  disposables.push(on(refs.staffModuleSaveButton, 'click', beginStaffModuleSave))
  disposables.push(on(refs.staffModuleRefreshButton, 'click', () => {
    void loadStaffModuleSettings(true)
  }))
  disposables.push(on(refs.staffModuleRetryButton, 'click', beginStaffModuleSave))
  disposables.push(on(refs.staffModuleConfirmButton, 'click', () => {
    const draft = pendingStaffModuleDraft
    if (!draft) return
    pendingStaffModuleDraft = null
    refs.staffModuleConfirmation.hidden = true
    void saveStaffModuleSettings(draft)
  }))
  disposables.push(on(refs.staffModuleCancelButton, 'click', () => {
    closeStaffModuleConfirmation()
    refs.staffModuleStatus.textContent = 'Отключение отменено. Черновик сохранён.'
    updateStaffModuleControls()
  }))
  disposables.push(on(refs.publicCardSaveButton, 'click', () => void savePublicCardSettings()))
  disposables.push(on(refs.publicCardPreviewButton, 'click', openPublicCardPreview))
  disposables.push(on(refs.reviewLinkInput, 'input', updateReviewLinkButtons))
  disposables.push(on(refs.reviewLinkSaveButton, 'click', () => void saveReviewLinkSettings()))
  disposables.push(on(refs.reviewLinkClearButton, 'click', () => void clearReviewLinkSettings()))
  disposables.push(on(refs.countryInput, 'input', () => {
    renderCountryOptions()
  }))
  disposables.push(on(refs.countryInput, 'keydown', (event) => {
    const keyboardEvent = event as KeyboardEvent
    const options = Array.from(refs.countryOptions.querySelectorAll<HTMLButtonElement>('button'))
    const active = document.activeElement as HTMLButtonElement | null
    const index = active ? options.indexOf(active) : -1
    if (keyboardEvent.key === 'Escape') {
      closeSuggestions(refs.countryOptions)
      refs.countryInput.setAttribute('aria-expanded', 'false')
    } else if (keyboardEvent.key === 'ArrowDown' && options.length) {
      keyboardEvent.preventDefault()
      options[Math.min(index + 1, options.length - 1)].focus()
    } else if (keyboardEvent.key === 'ArrowUp' && options.length) {
      keyboardEvent.preventDefault()
      options[Math.max(index - 1, 0)].focus()
    }
  }))
  disposables.push(on(refs.cityInput, 'input', () => {
    refs.addressInput.disabled = !refs.cityInput.value.trim()
    refs.manualAddressButton.disabled = !refs.cityInput.value.trim()
    refs.addressInput.value = ''
    clearTrustedAddress('Город изменён: укажите улицу и номер дома заново.')
    markPublicCardChanged()
    renderCitySuggestions()
  }))
  disposables.push(on(refs.cityInput, 'keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') closeSuggestions(refs.citySuggestions)
  }))
  disposables.push(on(refs.addressInput, 'input', () => {
    closeSuggestions(refs.addressSuggestions)
    clearTrustedAddress('Маршрут будет построен по указанному адресу.')
    markPublicCardChanged()
  }))
  disposables.push(on(refs.addressInput, 'keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape') closeSuggestions(refs.addressSuggestions)
  }))
  disposables.push(on(refs.manualAddressButton, 'click', () => {
    clearTrustedAddress('Маршрут будет построен по указанному адресу.')
    closeSuggestions(refs.addressSuggestions)
    markPublicCardChanged()
  }))
  ;[refs.nameInput, refs.guestContactInput, refs.cardDescriptionInput].forEach((input) => {
    disposables.push(on(input, 'input', markPublicCardChanged))
  })
  const handleDocumentClick = (event: MouseEvent) => {
    const target = event.target as Node | null
    if (!target) return
    if (!refs.countryOptions.contains(target) && target !== refs.countryInput) closeSuggestions(refs.countryOptions)
    if (!refs.citySuggestions.contains(target) && target !== refs.cityInput) closeSuggestions(refs.citySuggestions)
    if (!refs.addressSuggestions.contains(target) && target !== refs.addressInput) closeSuggestions(refs.addressSuggestions)
  }
  document.addEventListener('click', handleDocumentClick)
  disposables.push(() => document.removeEventListener('click', handleDocumentClick))
  disposables.push(on(refs.closePeriodButton, 'click', () => openOverrideForm('closed')))
  disposables.push(on(refs.changeHoursPeriodButton, 'click', () => openOverrideForm('hours')))
  disposables.push(on(refs.showOverridesButton, 'click', toggleOverrideList))
  ;[
    refs.overrideFromDateInput,
    refs.overrideToDateInput,
    refs.overrideOpensInput,
    refs.overrideClosesInput,
    refs.overrideNoteInput
  ].forEach((input) => {
    const update = () => {
      overrideFormDirty = true
      updateOverrideSaveButton()
    }
    disposables.push(on(input, 'input', update), on(input, 'change', update))
  })
  disposables.push(on(refs.overrideSaveButton, 'click', () => void saveScheduleOverride()))
  disposables.push(on(refs.overrideCancelButton, 'click', () => closeOverrideForm()))
  disposables.push(on(refs.bookingSaveButton, 'click', () => void saveBookingSettings()))
  disposables.push(on(refs.extensionSaveButton, 'click', () => void saveShiftExtensionSettings()))
  disposables.push(on(refs.backButton, 'click', () => {
    options.onBack?.()
  }))

  // Retention includes unfinished/raw text, even when the save contract normalizes whitespace
  // or a country search has not yet selected a structured value.
  const hasRawCardDraft = () => publicCardSnapshot !== null && (
    refs.nameInput.value !== publicCardSnapshot.name ||
    refs.countryInput.value !== countryName(publicCardSnapshot.countryCode) ||
    refs.cityInput.value !== (publicCardSnapshot.city ?? '') ||
    refs.addressInput.value !== (publicCardSnapshot.address ?? '') ||
    refs.guestContactInput.value !== (publicCardSnapshot.guestContact ?? '') ||
    refs.cardDescriptionInput.value !== (publicCardSnapshot.cardDescription ?? '')
  )
  const hasUnsavedChanges = () => !discarded && (brandingEditor?.dirty() || hasRawCardDraft() || publicCardIsDirty() || publicLink?.isDirty() || reviewLinkIsDirty() || (currentReviewLinkSettings !== null && refs.reviewLinkInput.value !== (currentReviewLinkSettings.publicReviewUrl ?? '')) || scheduleIsDirty() || staffModuleIsDirty() ||
    (currentBookingSettings !== null && refs.holdInput.value !== String(currentBookingSettings.holdMinutes)) ||
    (currentShiftExtensionSettings !== null && (
      refs.enabledInput.checked !== currentShiftExtensionSettings.enabled ||
      refs.durationSelect.value !== String(currentShiftExtensionSettings.durationMinutes) ||
      refs.priceInput.value !== rubInputValue(currentShiftExtensionSettings.priceMinor)
    )))
  const announceUnsaved = () => {
    const message = 'Есть несохранённые изменения. Можно остаться и сохранить их или подтвердить выход без сохранения.'
    refs.status.textContent = message
    showToast(message)
  }
  const isSaving = () => Boolean(reminders?.saving() || brandingEditor?.busy() || publication?.isPublishing() || publicLink?.isSaving() || mediaEditor?.busy() || publicCardSaving || reviewLinkSaving || scheduleSaving || bookingSaveAbort || extensionSaveAbort || staffModuleSaving)
  const canLeave = () => {
    if (isSaving()) {
      refs.status.textContent = 'Дождитесь завершения сохранения.'
      showToast('Дождитесь завершения сохранения.')
      return false
    }
    if (mediaEditor?.pending()) {
      showToast('Остались файлы для повторной загрузки. Завершите или отмените их в редакторе материалов.')
      return false
    }
    if (hasUnsavedChanges()) {
      announceUnsaved()
      if (!window.confirm('Выйти без сохранения? Несохранённые изменения этой формы будут удалены.')) return false
      discarded = true
      notifyDraftChange()
    }
    return true
  }
  if (canManagePublicCard) {
    const publicationSlot = el('div')
    const linkSlot = el('div')
    refs.publicCard.before(publicationSlot, linkSlot)
    const isOwner = access.role === 'OWNER'
    publicLink = mountVenuePublicLink(linkSlot, backendUrl, isDebug, venueId, isOwner, notifyDraftChange)
    publication = mountVenuePublication({
      root: publicationSlot, backendUrl, isDebug, venueId, initialStatus: access.venueStatus, isOwner,
      blocked: () => {
        if (!settingsLoaded) return 'Дождитесь загрузки карточки заведения.'
        if (brandingEditor?.busy() || publicCardSaving || reviewLinkSaving || publicLink?.isSaving() || mediaEditor?.busy()) return 'Дождитесь завершения сохранения.'
        if (hasUnsavedChanges() || mediaEditor?.pending()) return 'Сохраните изменения карточки или отмените их, затем повторите проверку готовности.'
        return ''
      },
      onStatusChanged: (status) => {
        options.onPublicationStatusChanged?.(status)
        void publicLink?.refresh()
      },
      onBusyChanged: notifyDraftChange
    })
    disposables.push(publication.dispose, publicLink.dispose)
  }
  options.setLeaveGuard?.(canLeave)
  const refreshWorkMode = (duty: VenueAccessDto['duty']) => {
    if (scheduled === (duty?.mode === 'SHIFT')) return
    scheduled = duty?.mode === 'SHIFT'
    refs.describeMode(scheduled)
    closeStaffModuleConfirmation()
    updateStaffModuleControls()
  }
  options.setDraftState?.({ refreshWorkMode, hasFormDraft: hasUnsavedChanges, hasPendingMedia: () => Boolean(mediaEditor?.pending()), isSaving })
  disposables.push(on(root, 'input', notifyDraftChange))
  disposables.push(on(root, 'change', notifyDraftChange))
  disposables.push(on(root, 'click', notifyDraftChange))

  void load()
  void loadStaffModuleSettings()

  return () => {
    disposed = true
    loadAbort?.abort()
    publicCardSaveAbort?.abort()
    reviewLinkSaveAbort?.abort()
    scheduleSaveAbort?.abort()
    bookingSaveAbort?.abort()
    extensionSaveAbort?.abort()
    staffModuleLoadAbort?.abort()
    staffModuleSaveAbort?.abort()
    disposables.forEach((dispose) => dispose())
  }
}
