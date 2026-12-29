import type { VenueMonitor } from '../shared/venueEventMonitor'
import type { DashboardSnapshot } from '../shared/api/venueDashboardApi'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { requestApi } from '../shared/api/request'
import { append, el } from '../shared/ui/dom'

export const requirements = {
  NAME: ['Название', 'Сохраните название в карточке заведения.'],
  ADDRESS: ['Адрес', 'Укажите и сохраните адрес в карточке заведения.'],
  HOURS: ['Часы работы', 'В настройках «Часы работы» заполните все семь дней, включая выходные.'],
  DESCRIPTION: ['Краткое описание', 'Добавьте и сохраните краткое описание в карточке заведения.'],
  MENU: ['Меню', 'Добавьте хотя бы одну доступную позицию в активный раздел меню.']
} as const

const statuses: Record<string, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликовано',
  HIDDEN: 'Скрыто',
  PAUSED: 'На паузе',
  SUSPENDED: 'Заблокировано',
  ARCHIVED: 'Архив',
  DELETED: 'Удалено'
}

export type Publication = {
  name: string
  status: string | null
  ownerCanPublish: boolean
  missing?: Array<keyof typeof requirements> | null
  guestAccess: 'AVAILABLE' | 'UNAVAILABLE' | 'UNVERIFIED'
  outcome?: 'PUBLISHED' | 'ALREADY_PUBLISHED' | 'NOT_READY' | 'INVALID_STATUS'
}

export function mountVenuePublication(options: {
  root: HTMLElement
  backendUrl: string
  isDebug: boolean
  venueId: number
  initialStatus?: string | null
  isOwner: boolean
  canGetTableLink: boolean
  monitor?: VenueMonitor | null
  blocked: () => string
  onStatusChanged: (status: string | null) => void
  onBusyChanged: () => void
}) {
  const { root, backendUrl, isDebug, venueId, initialStatus, isOwner, blocked, onStatusChanged, onBusyChanged } = options
  const controller = new AbortController()
  const section = el('section', { className: 'card venue-publication' })
  section.dataset.testid = 'venue-publication'
  const title = el('h3', { text: 'Публикация заведения' })
  const status = el('p')
  const guestAccess = el('p')
  const service = el('p', { className: 'venue-service-status' })
  service.setAttribute('role', 'status')
  const browser = el('a', { className: 'work-main-link', text: 'Столы и QR · ссылка для заказа в браузере' })
  browser.href = '#/tables'
  const message = el('p', { text: 'Загружаем статус публикации…' })
  message.setAttribute('role', 'status')
  const issues = el('ul')
  issues.hidden = true
  const actions = el('div', { className: 'venue-settings-links' })
  const check = el('button', { className: 'venue-owner-action', text: 'Проверить готовность' })
  const publish = el('button', { className: 'venue-owner-action', text: 'Опубликовать заведение' })
  check.type = publish.type = 'button'
  check.hidden = publish.hidden = true
  append(actions, check, publish)
  append(section, title, status, guestAccess, service, message, issues, actions, browser)
  root.appendChild(section)

  const deps = { isDebug, getAccessToken, clearSession }
  const path = `/api/venue/${venueId}/publication`
  let data: Publication | null = null
  let reading: AbortController | undefined
  let busy = false
  let publishing = false
  let feedback = ''
  let needsReload = false
  let uncertain = false
  let revision = 0

  let availability: DashboardSnapshot | null = null
  // Publication and menu browsing can precede the separate check for taking orders.
  // The page shares the workplace monitor. A missing status is not proof of a trial in progress.
  function renderService() {
    const published = !uncertain && data?.status === 'PUBLISHED'
    browser.hidden = !published || !options.canGetTableLink
    service.hidden = !published || data?.guestAccess !== 'AVAILABLE'
    const current = !needsReload && availability?.venueStatus === 'PUBLISHED' ? availability : null
    const blocked = current?.guestAvailability?.available === false
    // A missing subscription produces no availability verdict. Only owners see raw status.
    const allowed = current?.guestAvailability?.available === true &&
      (!isOwner || ['trial', 'active', 'past_due'].includes(current.subscriptionStatus?.toLowerCase() ?? ''))
    const text = service.hidden ? '' : blocked
      ? isOwner ? 'Заказы сейчас недоступны. Проверьте ограничения заведения.' : 'Заказы сейчас недоступны. Обратитесь к владельцу.'
      : allowed ? current.activeTables === 0
        ? 'Нет активных столов. Настройте стол, чтобы гости смогли заказывать по QR.'
        : 'Приём заказов разрешён. Для заказа по QR нужна посадка за столом.'
        : isOwner ? 'Приём заказов пока не подтверждён. Обновите статус или проверьте подписку.'
          : 'Доступ к заказам уточните у владельца.'
    if (service.textContent !== text) service.textContent = text
  }

  function render() {
    const statusLabel = data?.status && Object.hasOwn(statuses, data.status) ? statuses[data.status] : 'Статус недоступен'
    status.textContent = data ? `Статус: ${statusLabel}` : ''
    guestAccess.textContent = !data ? '' : data.guestAccess === 'AVAILABLE'
      ? 'Гостевой доступ: открыт для просмотра карточки.'
      : data.guestAccess === 'UNVERIFIED'
        ? 'Не удалось проверить гостевой доступ. Обновите статус перед отправкой ссылки.'
        : data.status === 'PUBLISHED'
          ? isOwner
            ? 'Гостевой доступ закрыт. Проверьте раздел «Подписка» или обратитесь в поддержку платформы.'
            : 'Гостевой доступ закрыт. Обратитесь к владельцу заведения.'
          : 'Гостевой доступ: закрыт.'
    if (uncertain) {
      status.textContent = 'Статус публикации уточняется'
      guestAccess.textContent = ''
    }
    renderService()
    const isDraft = !uncertain && data?.status === 'DRAFT'
    const blockingMessage = isDraft ? blocked() : ''
    const missing = isDraft && !blockingMessage ? data?.missing : null
    const ready = missing?.length === 0
    const guidance = isDraft && !data?.ownerCanPublish ? 'Опубликовать заведение может только его владелец.' : ''
    const statusGuidance = data?.status && !isDraft && data.status !== 'PUBLISHED'
      ? 'Из этого статуса публикация в настройках недоступна. Обратитесь в поддержку платформы.'
      : ''
    message.textContent = feedback || blockingMessage || [
      ready ? 'Заведение готово к публикации.' : '',
      isDraft ? 'Проверьте сохранённую карточку через «Предпросмотр для гостя».' : '',
      guidance, statusGuidance
    ].filter(Boolean).join(' ')
    message.hidden = !message.textContent
    issues.replaceChildren(...(missing ?? []).flatMap(key => {
      if (!Object.hasOwn(requirements, key)) return []
      const [label, instruction] = requirements[key]
      const item = el('li', { text: `${label}: ${instruction}` })
      if (key === 'HOURS' || key === 'MENU') {
        const target = el('a', { text: key === 'HOURS' ? 'Настроить часы' : 'Открыть меню' })
        target.href = key === 'HOURS' ? '#/settings/hours' : '#/menu'
        item.append(' ', target)
      }
      return [item]
    }))
    issues.hidden = issues.childElementCount === 0
    check.hidden = !(isDraft || needsReload || data?.guestAccess === 'UNVERIFIED' || data?.status === 'PUBLISHED')
    check.textContent = needsReload || !isDraft ? 'Обновить статус' : 'Проверить готовность'
    check.disabled = busy || (!needsReload && Boolean(blockingMessage))
    publish.hidden = !(isDraft && ready && data?.ownerCanPublish && !needsReload)
    publish.disabled = busy || Boolean(blockingMessage)
  }

  function draftChanged() {
    if (data?.status !== 'DRAFT') return
    if (blocked()) {
      revision++
      data = { ...data, missing: null }
      if (!busy) feedback = ''
    }
    render()
  }

  async function load(checkReadiness: boolean) {
    if (busy) return
    if (checkReadiness && blocked()) { render(); return }
    const requestedRevision = revision
    busy = true
    feedback = checkReadiness ? 'Проверяем готовность…' : 'Загружаем статус публикации…'
    render()
    const reader = new AbortController()
    reading = reader
    const result = await requestApi<Publication>(backendUrl, path + (checkReadiness ? '?check=true' : ''), {
      signal: reader.signal, cache: 'no-store'
    }, deps)
    if (reader.signal.aborted) return
    reading = undefined
    busy = false
    needsReload = !result.ok
    if (result.ok) {
      const reconciled = uncertain
      uncertain = false
      const previousStatus = data ? data.status : initialStatus
      const changed = previousStatus !== result.data.status || (data && data.guestAccess !== result.data.guestAccess)
      data = requestedRevision === revision ? result.data : { ...result.data, missing: null }
      feedback = ''
      if (changed || reconciled) onStatusChanged(data.status)
    } else {
      if (data) data = { ...data, missing: null }
      feedback = 'Не удалось проверить статус публикации. Обновите статус и повторите.'
    }
    render()
  }

  async function confirmPublish() {
    if (busy || needsReload || blocked() || data?.status !== 'DRAFT' || !data.ownerCanPublish || data.missing?.length !== 0) return
    if (!window.confirm(`Опубликовать «${data.name}»? Будет опубликована сохранённая карточка. Гостевой доступ зависит от подписки и настроек платформы. Видимость в каталоге сохранится.`)) return
    const requestedRevision = revision
    busy = publishing = true
    onBusyChanged()
    feedback = 'Публикуем заведение…'
    render()
    const result = await requestApi<Publication>(backendUrl, path, {
      method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true })
    }, deps)
    if (controller.signal.aborted) return
    busy = publishing = false
    onBusyChanged()
    // A resumed draft must reconcile an in-flight POST, never replay it.
    if (uncertain && result.ok) return load(false)
    needsReload = !result.ok
    if (result.ok) {
      data = requestedRevision === revision ? result.data : { ...result.data, missing: null }
      feedback = data.outcome === 'PUBLISHED' ? 'Заведение опубликовано.'
        : data.outcome === 'ALREADY_PUBLISHED' ? 'Заведение уже опубликовано.'
          : data.outcome === 'NOT_READY' ? 'Данные изменились. Исправьте условия и повторите проверку готовности.'
            : 'Статус изменился. Публикация из текущего статуса недоступна.'
      if (data.status !== 'DRAFT') onStatusChanged(data.status)
    } else {
      data = { ...data, missing: null }
      uncertain = result.error.status !== 403
      if (uncertain) onStatusChanged(null)
      feedback = result.error.status === 403
        ? 'Публикация недоступна. Проверьте роль в выбранном заведении и обновите статус.'
        : 'Не удалось подтвердить результат публикации. Обновите статус перед повторной попыткой.'
    }
    render()
    // A lost acknowledgement is not a failed publication. Re-read once, never repeat the POST.
    if (uncertain && ![401, 403, 429].includes(result.ok ? 200 : result.error.status ?? 0)) await load(false)
  }

  let monitor: VenueMonitor | null = null
  let unsubscribe: (() => void) | undefined
  function bindMonitor(next: VenueMonitor | null) {
    if (monitor === next) return
    unsubscribe?.()
    availability = null
    monitor = next
    renderService()
    unsubscribe = monitor?.subscribe((snapshot, stale) => {
      availability = !stale && snapshot?.venueId === venueId ? snapshot : null
      renderService()
    })
  }
  bindMonitor(options.monitor ?? null)
  check.addEventListener('click', () => {
    if (!busy && data?.status === 'PUBLISHED') monitor?.refresh()
    void load(!needsReload && data?.status === 'DRAFT')
  })
  publish.addEventListener('click', () => void confirmPublish())
  void load(false)

  return {
    draftChanged,
    resume: (next: VenueMonitor | null) => {
      // A draft can outlive the previous venue's monitor. Keep the inputs, recheck publication.
      if (next && monitor === next) return false
      reading?.abort()
      reading = undefined
      busy = publishing
      needsReload = uncertain = true
      bindMonitor(next)
      if (publishing) render()
      else void load(false)
      return true
    },
    updateName: (name: string) => { if (data) data.name = name },
    isPublishing: () => publishing,
    dispose: () => { unsubscribe?.(); reading?.abort(); controller.abort(); section.remove() }
  }
}
