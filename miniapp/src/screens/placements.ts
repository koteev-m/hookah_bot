import { clearSession, getAccessToken } from '../shared/api/auth'
import {
  fetchPlacements, moderatePlacement, requestPlacement,
  type EligiblePlacementPromotion, type Placement, type PlacementAction, type PlacementBucket,
  type PlacementModeration, type PlacementRequest, type PlacementSurface
} from '../shared/api/placementsApi'
import type { ApiErrorInfo } from '../shared/api/types'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'
import { telegramUsernameUrl } from '../shared/validation/telegramUsername'
import './placements.css'

type PlacementOptions = {
  root: HTMLDivElement | null
  backendUrl: string
  isDebug: boolean
  venueId?: number
}

const buckets: Record<PlacementBucket, string> = {
  PENDING: 'На проверке',
  ACTIVE: 'Активные',
  FINISHED: 'Завершённые / Архив'
}

const surfaces: Record<PlacementSurface, string> = {
  GLOBAL_PROMOTIONS_TOP: 'Общий раздел «Акции»',
  VENUE_PROMOTIONS_TOP: 'Акции на странице заведения'
}

const statuses: Record<Placement['status'], string> = {
  PENDING: 'На проверке',
  APPROVED: 'Одобрено',
  ACTIVE: 'Период идёт',
  PAUSED: 'Приостановлено',
  REJECTED: 'Отклонено',
  ARCHIVED: 'В архиве'
}

const actionLabels: Record<PlacementAction, string> = {
  APPROVE: 'Одобрить', REJECT: 'Отклонить', PAUSE: 'Приостановить', ARCHIVE: 'В архив'
}

const moderationConfirmations = {
  REJECT: 'Отклонить заявку? Размещение по этой заявке не начнётся.',
  PAUSE: 'Приостановить размещение? Оно перестанет показываться гостям.',
  ARCHIVE: 'Отправить размещение в архив? Оно больше не будет показываться гостям.'
}

const actionResults: Record<PlacementAction, string> = {
  APPROVE: 'Размещение одобрено.',
  REJECT: 'Размещение отклонено.',
  PAUSE: 'Размещение приостановлено.',
  ARCHIVE: 'Размещение отправлено в архив.'
}

const requesterRoles: Record<string, string> = {
  OWNER: 'владелец', ADMIN: 'администратор', MANAGER: 'управляющий', STAFF: 'сотрудник'
}

function requesterContact(requester: Placement['requester']) {
  const role = requesterRoles[requester?.role?.trim().toUpperCase() ?? '']
  const identity = [requester?.name?.trim(), role].filter(Boolean).join(' · ')
  const telegramUrl = telegramUsernameUrl(requester?.username)
  const contact = el('p', { text: telegramUrl ? 'Контакт: ' : 'Контакт в Telegram не указан.' })
  if (telegramUrl) {
    const telegram = el('a', { text: `@${telegramUrl.slice('https://t.me/'.length)}` })
    telegram.href = telegramUrl
    telegram.target = '_blank'
    telegram.rel = 'noopener noreferrer'
    telegram.onclick = event => {
      const webApp = getTelegramContext().webApp
      if (!webApp?.openTelegramLink) return
      try {
        webApp.openTelegramLink(telegramUrl)
        event.preventDefault()
      } catch {
        // Let the link open normally when the WebView cannot open a Telegram link.
      }
    }
    contact.append(telegram)
  }
  return [identity ? el('p', { text: `Заявитель: ${identity}` }) : null, contact]
}

function placementDateFormatter(timezone: string) {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  }
  let formatter: Intl.DateTimeFormat
  try {
    formatter = new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: timezone || 'UTC' })
  } catch {
    formatter = new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' })
  }
  return (value?: string | null) => {
    const timestamp = value ? Date.parse(value) : NaN
    return Number.isFinite(timestamp) ? formatter.format(timestamp) : null
  }
}

function field(label: string, control: HTMLInputElement | HTMLSelectElement) {
  return append(el('label', { className: 'ownership-field', text: label }), control)
}

function option(value: string, text: string) {
  const node = el('option', { text })
  node.value = value
  return node
}

function button(text: string, type: 'button' | 'submit' = 'button') {
  const node = el('button', { text })
  node.type = type
  return node
}

function mutationError(error: ApiErrorInfo) {
  switch (error.status) {
    case 400: return 'Проверьте данные и период размещения.'
    case 401:
    case 403: return 'Доступ к размещениям закрыт. Проверьте выбранное заведение и права.'
    case 404:
    case 409: return 'Размещение или заявка изменились. Список обновлён, проверьте текущий статус.'
    default: return 'Не удалось подтвердить действие. Проверьте обновлённый список перед повтором.'
  }
}

function buildVenueRequests(submit: (body: PlacementRequest) => void) {
  const container = el('div', { className: 'placement-requests' })
  const banner = el('form', { className: 'card placement-form' })
  banner.dataset.testid = 'placement-request-promotion'
  const bannerSelect = el('select', { className: 'venue-select' })
  bannerSelect.required = true
  const surfaceSelect = el('select', { className: 'venue-select' })
  for (const surface of Object.keys(surfaces) as PlacementSurface[]) {
    surfaceSelect.append(option(surface, surfaces[surface]))
  }
  const noPromotions = el('p', { text: 'Для заявки нужна акция в формате баннера вне архива.' })
  noPromotions.hidden = true
  const sendBanner = button('Отправить заявку', 'submit')
  append(banner, el('h3', { text: 'Запросить размещение баннера' }),
    field('Акция', bannerSelect), field('Где показать баннер', surfaceSelect), noPromotions, sendBanner)
  banner.onsubmit = (event) => {
    event.preventDefault()
    if (sendBanner.disabled || !bannerSelect.value) return
    submit({ kind: 'PROMOTION', promotionId: Number(bannerSelect.value), surface: surfaceSelect.value as PlacementSurface })
  }

  const top = el('form', { className: 'card placement-form' })
  top.dataset.testid = 'placement-request-venue'
  const sendTop = button('Отправить заявку', 'submit')
  append(top, el('h3', { text: 'Запросить Топ в Акциях' }),
    el('p', { text: 'В согласованный период заведение может появиться в блоке «Рекомендуем», если оно опубликовано, доступно гостям и у него есть действующая акция.' }), sendTop)
  top.onsubmit = (event) => {
    event.preventDefault()
    if (!sendTop.disabled && window.confirm('Отправить заявку на показ заведения в блоке «Рекомендуем»?')) {
      submit({ kind: 'VENUE', surface: 'GLOBAL_PROMOTIONS_TOP' })
    }
  }
  append(container, banner, top)

  return {
    container,
    setEligible(promotions: EligiblePlacementPromotion[]) {
      const previous = bannerSelect.value
      bannerSelect.replaceChildren(option('', 'Выберите баннер'), ...promotions.map(({ id, title }) =>
        option(String(id), title)))
      if (promotions.some(({ id }) => String(id) === previous)) bannerSelect.value = previous
      noPromotions.hidden = promotions.length > 0
    },
    setDisabled(disabled: boolean) {
      bannerSelect.disabled = surfaceSelect.disabled = sendBanner.disabled = disabled || bannerSelect.options.length < 2
      sendTop.disabled = disabled
    }
  }
}

function buildApproval(placement: Placement, apply: (body: PlacementModeration) => void) {
  const form = el('form', { className: 'placement-form' })
  form.hidden = true
  const venueTop = placement.kind === 'VENUE'
  const period = el('select', { className: 'venue-select' })
  period.required = true
  period.append(option('', 'Выберите срок'), option('1', '1 день'), option('7', '7 дней'), option('30', '30 дней'),
    option('manual', venueTop ? 'Указать даты' : 'Указать дату окончания'))
  const manualHint = el('p', { text: 'Даты указаны по часовому поясу заведения.' })
  const start = el('input', { className: 'venue-input' })
  const end = el('input', { className: 'venue-input' })
  start.type = end.type = 'date'
  const startField = field('Дата начала', start)
  const endField = field('Дата окончания включительно', end)
  const submit = button('Подтвердить одобрение', 'submit')
  const cancel = button('Отмена')
  cancel.className = 'button-secondary'
  const error = el('p', { className: 'placement-message' })
  error.setAttribute('aria-live', 'assertive')
  const instructions = el('p')
  append(form, field('Срок размещения', period), instructions, manualHint, startField, endField, error,
    append(el('div', { className: 'venue-inline-actions' }), submit, cancel))
  const showFields = () => {
    const manual = period.value === 'manual'
    instructions.textContent = venueTop
      ? manual ? 'Период размещения начнётся в указанную дату.' : 'При выборе 1, 7 или 30 дней период начнётся завтра по времени заведения.'
      : 'Период размещения баннера начнётся сразу после одобрения.'
    startField.hidden = !(manual && venueTop)
    start.required = manual && venueTop
    endField.hidden = manualHint.hidden = !manual
    end.required = manual
    error.textContent = ''
  }
  period.onchange = showFields
  showFields()
  form.onsubmit = (event) => {
    event.preventDefault()
    const durationDays = Number(period.value)
    if (durationDays === 1 || durationDays === 7 || durationDays === 30) {
      apply({ action: 'APPROVE', durationDays })
      return
    }
    const startDate = venueTop ? start.value : undefined
    const endDate = end.value
    if (period.value !== 'manual' || !endDate || (venueTop && !startDate)) return
    if (startDate && endDate <= startDate) {
      error.textContent = 'Дата окончания должна быть позже даты начала.'
      end.focus()
      return
    }
    error.textContent = ''
    apply({ action: 'APPROVE', startDate, endDate })
  }
  return { form, period, cancel }
}

export function renderPlacementsScreen(options: PlacementOptions) {
  const { root, backendUrl, isDebug, venueId = null } = options
  if (!root) return () => undefined
  const controller = new AbortController()
  const signal = controller.signal
  const deps = { getAccessToken, clearSession, isDebug }
  const platform = venueId == null
  const page = el('div', { className: 'placement-workspace' })
  page.dataset.testid = platform ? 'placements-platform' : 'placements-venue'
  const heading = el('h2', { text: 'Размещения' })
  const refresh = button('Обновить список')
  refresh.className = 'button-secondary'
  const backLink = el('a', { className: 'venue-owner-action', text: platform ? 'К заведениям' : 'К акциям' })
  backLink.href = platform ? '#/venues' : '#/promotions'
  const feedback = el('p', { className: 'status placement-message' })
  const warning = el('p', { className: 'status placement-message' })
  feedback.setAttribute('role', 'status')
  warning.setAttribute('aria-live', 'assertive')
  const controls = append(el('div', { className: 'venue-inline-actions' }), backLink, refresh)
  const header = append(el('section', { className: 'card placement-form' }), heading,
    el('p', { text: platform ? 'Проверяйте заявки на баннеры и показ заведений в блоке «Рекомендуем».'
      : 'Условия и срок размещения согласуются с владельцем платформы. Сначала заявка поступает на проверку.' }),
    controls, feedback, warning)
  const lists = el('div', { className: 'placement-workspace' })
  let ready = false
  let busy = false
  let currentApproval: HTMLFormElement | null = null
  const requests = venueId == null ? null : buildVenueRequests(body => void mutate(
    () => requestPlacement(backendUrl, venueId, body, deps, signal), 'Заявка отправлена на проверку.'))
  append(page, header, requests?.container, lists)
  root.replaceChildren(page)

  function updateControls() {
    refresh.disabled = busy
    requests?.setDisabled(busy || !ready)
    lists.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')
      .forEach(control => { control.disabled = busy })
  }

  function buildEntry(placement: Placement) {
    const title = placement.kind === 'PROMOTION' ? placement.promotionTitle || 'Баннер' : 'Топ в Акциях'
    const venue = placement.venueName || `Заведение №${placement.venueId}`
    const entry = el('article', { className: 'placement-entry' })
    entry.dataset.testid = `placements-entry-${placement.kind}-${placement.id}`
    const formatDate = placementDateFormatter(placement.timezone)
    const startsAt = formatDate(placement.startsAt)
    const endsAt = formatDate(placement.endsAt)
    const createdAt = formatDate(placement.createdAt)
    const venueTop = placement.kind === 'VENUE'
    const placementStatus = placement.bucket === 'FINISHED' && (placement.status === 'APPROVED' || placement.status === 'ACTIVE')
      ? 'Завершено' : placement.scheduled ? 'Запланировано' : statuses[placement.status]
    append(entry, el('h4', { text: title }), platform ? el('p', { text: venue }) : null,
      ...(platform && venueTop ? requesterContact(placement.requester) : []),
      el('p', { text: venueTop ? 'Блок «Рекомендуем» общего раздела «Акции»' : surfaces[placement.surface] }),
      el('p', { text: `Статус: ${placementStatus}` }),
      startsAt ? el('p', { text: `Начало: ${startsAt}` }) : null,
      endsAt ? el('p', { text: `Окончание: ${endsAt}` }) : null,
      createdAt ? el('p', { text: `Заявка от ${createdAt}` }) : null,
      venueTop && placement.activePromotionsCount != null ? el('p', { text: `Активных акций: ${placement.activePromotionsCount}` }) : null,
      placement.rejectedReason ? el('p', { text: `Причина отказа: ${placement.rejectedReason}` }) : null)
    if (!platform || !placement.allowedActions.length) return entry

    const actions = el('div', { className: 'venue-inline-actions' })
    entry.append(actions)
    const apply = (body: PlacementModeration) => void mutate(
      () => moderatePlacement(backendUrl, placement, body, deps, signal), actionResults[body.action])
    for (const action of placement.allowedActions) {
      const actionButton = button(actionLabels[action])
      actions.append(actionButton)
      if (action === 'APPROVE') {
        const { form, period, cancel } = buildApproval(placement, apply)
        actionButton.setAttribute('aria-expanded', 'false')
        form.id = `placement-approval-${placement.kind}-${placement.id}`
        actionButton.setAttribute('aria-controls', form.id)
        actionButton.onclick = () => {
          if (currentApproval) {
            const previous = currentApproval
            previous.hidden = true
            lists.querySelector(`[aria-controls="${previous.id}"]`)?.setAttribute('aria-expanded', 'false')
          }
          form.hidden = false
          currentApproval = form
          actionButton.setAttribute('aria-expanded', 'true')
          period.focus()
        }
        cancel.onclick = () => {
          currentApproval = null
          form.hidden = true
          actionButton.setAttribute('aria-expanded', 'false')
          actionButton.focus()
        }
        entry.append(form)
      } else {
        actionButton.className = 'button-secondary'
        actionButton.onclick = () => {
          if (window.confirm(moderationConfirmations[action])) apply({ action })
        }
      }
    }
    return entry
  }

  function renderLists(items: Placement[]) {
    currentApproval = null
    const sections = (Object.keys(buckets) as PlacementBucket[]).map(bucket => {
      const section = el('section', { className: 'card placement-group' })
      const title = el('h3', { text: buckets[bucket] })
      title.id = `placements-${bucket.toLowerCase()}`
      section.setAttribute('aria-labelledby', title.id)
      const entries = items.filter(item => item.bucket === bucket).map(buildEntry)
      return append(section, title, ...(entries.length ? entries : [el('p', { text: 'Пока пусто.' })]))
    })
    lists.replaceChildren(...sections)
  }

  async function load() {
    const result = await fetchPlacements(backendUrl, venueId, deps, signal)
    if (signal.aborted) return
    ready = result.ok
    if (result.ok) {
      warning.textContent = ''
      requests?.setEligible(result.data.eligiblePromotions ?? [])
      renderLists(result.data.items)
    } else {
      feedback.textContent = ''
      warning.textContent = result.error.status === 401 || result.error.status === 403
        ? 'Доступ к размещениям закрыт. Проверьте выбранное заведение и права.'
        : 'Не удалось загрузить размещения. Обновите список.'
      requests?.setEligible([])
      currentApproval = null
      lists.replaceChildren()
    }
  }

  async function reload() {
    if (busy) return
    busy = true
    updateControls()
    feedback.textContent = 'Загружаем размещения…'
    await load()
    if (signal.aborted) return
    feedback.textContent = ''
    busy = false
    updateControls()
  }

  async function mutate(send: () => ReturnType<typeof requestPlacement>, confirmation: string) {
    if (busy || !ready || signal.aborted) return
    busy = true
    updateControls()
    warning.textContent = ''
    feedback.textContent = 'Сохраняем…'
    const result = await send()
    if (signal.aborted) return
    if (!result.ok && (result.error.status === 401 || result.error.status === 403)) {
      ready = false
      requests?.setEligible([])
      lists.replaceChildren()
      currentApproval = null
    } else if (result.ok || result.error.status !== 400) {
      await load()
    }
    if (signal.aborted) return
    if (result.ok) feedback.textContent = confirmation
    else {
      feedback.textContent = ''
      if (ready || !warning.textContent) warning.textContent = mutationError(result.error)
    }
    busy = false
    updateControls()
  }

  refresh.onclick = () => void reload()
  void reload()
  return () => controller.abort()
}
