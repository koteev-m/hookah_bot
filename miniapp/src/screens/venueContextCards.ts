import { guestAvailabilityRows } from '../shared/ui/venueAvailability'
import { scopedApiDeps } from '../shared/api/auth'
import { venueGetScheduleSettings, venueGetStaffModuleSettings } from '../shared/api/venueApi'
import type { VenueAccessDto, VenueScheduleSettingsResponse } from '../shared/api/venueDtos'
import type { DashboardSnapshot } from '../shared/api/venueDashboardApi'
import type { VenueMonitor } from '../shared/venueEventMonitor'
import { requestApi } from '../shared/api/request'
import { append, el } from '../shared/ui/dom'
import { calendarDateAt } from '../shared/ui/venueStatsFormat'
import { requirements, type Publication } from './venuePublication'

type Options = {
  access: VenueAccessDto
  backendUrl: string
  isDebug: boolean
  monitor?: VenueMonitor | null
  current: () => boolean
  disputes?: () => void
  operational?: boolean
  compactCash?: HTMLElement
}

const note = (text: string) => el('p', { className: 'work-note', text })
function row(name: string, url: string) {
  const label = el('strong')
  const link = el('a', { className: 'work-property' })
  link.href = url
  append(link, el('span', { text: name }), label)
  return { link, label }
}

function hours(data: VenueScheduleSettingsResponse | undefined, refreshed?: string, zone?: string | null) {
  if (!data || !refreshed || !zone) return 'Проверить часы'
  try {
    const date = calendarDateAt(refreshed, zone)
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay() || 7
    const entry = data.dateOverrides?.find(item => item.serviceDate === date) ??
      data.weeklyHours?.find(day => day.weekday === weekday && day.configured)
    if (!entry) return 'Не настроены'
    if (entry.isClosed) return 'Выходной'
    return entry.opensAt === entry.closesAt ? 'Круглосуточно' : entry.opensAt + '–' + entry.closesAt
  } catch { return 'Проверить часы' }
}

export function venueContextCards(options: Options) {
  const { access, backendUrl, monitor, operational, disputes } = options
  const { venueId } = access
  const root = el('aside', { className: 'work-context' })
  root.setAttribute('aria-label', 'Сейчас в заведении')
  const controller = new AbortController()
  const { signal } = controller
  const live = () => !signal.aborted && options.current()
  const deps = scopedApiDeps(options.isDebug, live)
  const owner = access.role === 'OWNER'
  const canManage = access.role !== 'STAFF' && access.duty?.canWork !== false
  const panel = (title: string) => {
    const section = el('section', { className: 'work-panel' })
    section.append(el('h3', { text: title }))
    root.append(section)
    return section
  }
  const availability = el('div', { className: 'work-panel venue-availability' })
  availability.hidden = true
  if (owner && !operational) root.append(availability)
  const cash = row('Кассовая смена', '#/accounting')
  const serving = row('Активные заказы', '#/orders?status=all')
  const occupied = row('Столы с посадкой', '#/hall')
  const calls = row('Вызовы в работе', '#/calls')
  const confirmedBookings = row('Предстоящие брони', '#/bookings?queue=expected')
  const unavailable = row('Стоп-лист · позиции', '#/menu?entry=read&availability=unavailable')
  const showCount = (target: ReturnType<typeof row>, permission: string, count?: number | null) => {
    target.link.hidden = !access.permissions.includes(permission) || !Number.isSafeInteger(count) || !(count && count > 0)
    target.label.textContent = target.link.hidden ? '' : String(count)
  }
  if (operational && access.duty?.canWork !== false) {
    const section = panel('Обслуживание')
    section.classList.add('work-service')
    const help = note('')
    append(cash.link, help)
    append(section, cash.link, serving.link, occupied.link, calls.link, confirmedBookings.link, unavailable.link)
    const small = window.matchMedia('(max-width: 759px)')
    const slot = options.compactCash
    if (slot) {
      const position = () => {
        if (small.matches) slot.append(cash.link)
        else section.insertBefore(cash.link, serving.link)
        cash.link.querySelector('span')!.textContent = small.matches ? 'Касса' : 'Кассовая смена'
      }
      position()
      small.addEventListener('change', position)
      signal.addEventListener('abort', () => small.removeEventListener('change', position), { once: true })
    }
  }
  const draft = panel('До публикации')
  draft.hidden = true
  draft.classList.add('work-readiness')
  const tables = panel('Заказы по QR')
  tables.hidden = true
  const tableLink = el('a', { className: 'work-main-link', text: 'Настроить столы и QR' })
  tableLink.href = '#/tables'
  const tableHint = note('')
  tables.append(tableHint, tableLink)
  let checking = false
  const setup = async () => {
    if (checking || !live()) return
    checking = true
    draft.hidden = false
    draft.replaceChildren(el('h3', { text: 'До публикации' }), note('Проверяем готовность…'))
    const result = await requestApi<Publication>(backendUrl, `/api/venue/${venueId}/publication?check=true`,
      { signal, cache: 'no-store' }, deps)
    if (!live()) return
    const data = result.ok ? result.data : null
    const list = el('div')
    draft.replaceChildren(el('h3', { text: 'До публикации' }), list)
    if (!data || data.status !== 'DRAFT' || !Array.isArray(data.missing)) {
      list.append(note('Уточните готовность в карточке заведения.'))
    } else if (data.missing.length === 0) {
      list.append(note(data.ownerCanPublish ? 'Всё готово. Проверьте карточку и опубликуйте заведение.' :
        'Карточка готова. Опубликовать её может владелец.'))
    } else {
      const links = new Set<string>()
      for (const key of data.missing) {
        if (!Object.hasOwn(requirements, key)) continue
        const target = key === 'HOURS' ? '#/settings/hours'
          : key === 'MENU' && access.permissions.includes('MENU_VIEW') ? '#/menu' : '#/settings/card'
        if (links.has(target)) continue
        links.add(target)
        const item = row(target === '#/settings/card' ? 'Карточка заведения' : requirements[key][0], target)
        item.label.textContent = target === '#/settings/card'
          ? data.missing.filter(k => k !== 'HOURS' && k !== 'MENU' && Object.hasOwn(requirements, k))
            .map(k => requirements[k][0]).join(', ') || 'Проверить' : 'Настроить'
        list.append(item.link)
      }
    }
    const link = el('a', { className: 'work-main-link', text: 'Проверить готовность' })
    link.href = '#/settings/card'
    list.append(link)
  }

  const ledger = panel('Сейчас в табеле')
  const show = el('button', { className: 'work-issue' })
  show.type = 'button'
  show.onclick = () => { if (live()) disputes?.() }
  const hint = note('Открытые расхождения за все даты')
  ledger.hidden = true
  append(ledger, hint, show)

  const schedule = row('Часы на сегодня', '#/settings/hours')
  const work = row('Рабочий доступ', '#/settings/team')
  const visibility = row('Команда для гостей', '#/settings/team')
  let scheduleData: VenueScheduleSettingsResponse | undefined
  let lastSnapshot: DashboardSnapshot | null = null
  const paintHours = () => { schedule.label.textContent = hours(scheduleData, lastSnapshot?.refreshedAt, access.duty?.zone) }
  if (!operational && owner) {
    const settings = panel('Настройки сейчас')
    settings.classList.add('work-settings')
    settings.append(schedule.link)
    if (access.duty) {
      work.label.textContent = access.duty.mode === 'SHIFT' ? 'По графику' : 'Свободный'
      settings.append(work.link)
    }
    if (access.permissions.includes('STAFF_MODULE_SETTINGS_MANAGE')) {
      visibility.label.textContent = 'Проверить'
      settings.append(visibility.link)
      void venueGetStaffModuleSettings(backendUrl, venueId, deps, signal).then(result => {
        if (!live() || !result.ok) return
        const data = result.data
        visibility.label.textContent = !data.teamScheduleModuleEnabled || !data.guestTeamVisible ? 'Скрыта'
          : data.todayStaffSource === 'SCHEDULE' ? 'По графику' : 'Вручную'
      })
    }
    paintHours()
    void venueGetScheduleSettings(backendUrl, { venueId }, deps, signal).then(result => {
      if (!live() || !result.ok || result.data?.venueId !== venueId) return
      scheduleData = result.data
      paintHours()
    })
  }

  const update = (snapshot: DashboardSnapshot | null, stale: boolean) => {
    if (!live()) return
    lastSnapshot = stale ? null : snapshot
    const duty = lastSnapshot?.duty ?? access.duty
    const status = lastSnapshot?.venueStatus ?? access.venueStatus
    if (owner && !operational) {
      const current = lastSnapshot?.guestAvailability
      availability.hidden = status === 'PUBLISHED' && current?.available !== false
      if (!availability.hidden) availability.replaceChildren(...guestAvailabilityRows(current, status,
        { subscriptionStatus: lastSnapshot?.subscriptionStatus }))
    }
    if (canManage && status === 'DRAFT') {
      if (!checking) void setup()
      else draft.hidden = false
    } else draft.hidden = true
    tables.hidden = !canManage || !access.permissions.includes('TABLE_MANAGE') ||
      !access.permissions.includes('TABLE_VIEW') || lastSnapshot?.activeTables !== 0 ||
      (status !== 'DRAFT' && status !== 'PUBLISHED')
    tableHint.textContent = status === 'DRAFT'
      ? 'Пока нет активных столов. Для публикации стол не обязателен.'
      : 'Карточка опубликована. Для заказа по QR нужен активный стол.'
    const count = duty?.openDisputes
    ledger.hidden = !canManage || !disputes || (!operational && !owner) || !Number.isSafeInteger(count) || !count
    show.textContent = stale ? 'Проверить расхождения' : 'Без решения · ' + count
    if (!operational) {
      paintHours()
      return
    }
    const confirmed = !!lastSnapshot && Object.hasOwn(lastSnapshot, 'accountingOpenedAt')
    const open = confirmed && !!lastSnapshot?.accountingOpenedAt
    cash.label.textContent = !confirmed ? 'Проверить' : open ? 'Открыта' : 'Закрыта'
    const cashHelp = cash.link.querySelector('p')
    if (cashHelp) cashHelp.textContent = !confirmed ? 'Учёт смены' : open
      ? access.role === 'STAFF' ? 'Предварительный итог' : 'Предварительный итог · Сверка и архив'
      : 'Откроется при первом заказе или записи продажи.'
    if (cashHelp) cash.link.setAttribute('aria-description', cashHelp.textContent || '')
    showCount(serving, 'ORDER_QUEUE_VIEW', lastSnapshot?.activeOrders)
    showCount(occupied, 'TABLE_VIEW', lastSnapshot?.occupiedTables)
    showCount(calls, 'ORDER_QUEUE_VIEW', lastSnapshot?.callsInWork)
    showCount(confirmedBookings, 'BOOKING_VIEW', lastSnapshot?.bookingsUpcoming)
    showCount(unavailable, 'MENU_VIEW', lastSnapshot?.unavailableItems)
  }
  update(null, false)
  const unsubscribe = monitor?.subscribe(update)
  return { root, dispose() { controller.abort(); unsubscribe?.() } }
}
