import { el, append } from '../shared/ui/dom'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { isVenueAccessForUser, venueGetMe, venueGetStats } from '../shared/api/venueApi'
import { onDutyRequired } from '../shared/venueRecovery'
import { dutyPlan, dutyStatus, dutyWindow } from '../shared/api/venueDuty'
import type { VenueAccessDto, VenueStatsPeriod } from '../shared/api/venueDtos'
import { WebFailure, type Personal } from '../shared/api/webDevice'
import { calendarDateAt, exactMoney, formatCalendarDate, shiftCalendarDate } from '../shared/ui/venueStatsFormat'
import { accountControls, accountLabel, browserExitHelp } from './workAccess'
import { renderVenueStaffScheduleScreen } from './venueStaffSchedule'

export type AccountActions = {
  change: (id: number) => void
  start: (id: number, hash?: string) => void
  security: () => void
  join: () => void
  logout: () => void
}
const deps = { getAccessToken, clearSession, isDebug: false }

function action(text: string, handler: () => void, className = 'button-secondary') {
  const button = el('button', { text, className })
  button.type = 'button'
  button.onclick = handler
  return button
}

export async function renderPersonal(root: HTMLElement, account: Personal, selected: number | undefined,
  actions: AccountActions, signal: AbortSignal, linked = false) {
  const result = await venueGetMe(location.origin, deps, signal)
  signal.throwIfAborted()
  if (!result.ok) throw new WebFailure(result.error.status, result.error.code ?? '')
  if (!isVenueAccessForUser(result.data, account.userId)) throw new WebFailure(401, 'UNAUTHORIZED')
  const { venues } = result.data
  const access = selected ? venues.find(v => v.venueId === selected) : venues[0]
  const rail = el('div', { className: 'access-group' })
  const details = el('div', { className: 'personal-detail' })
  const profile = el('div', { className: 'access-group' })
  const actor = accountLabel(account.displayName)
  rail.append(el('strong', { className: 'access-actor', text: actor }),
    el('p', { className: 'access-note', text: account.trusted
      ? 'Сайт · Вход сохранён на этом устройстве до 90 дней с последнего использования'
      : 'Сайт · Временный вход в этом браузере' }))
  profile.append(el('h2', { text: 'Аккаунт и доступ' }),
    action('Мои брони', () => { location.hash = '#/bookings' }),
    action(accountControls.security, actions.security),
    el('p', { className: 'access-note', text: 'Настройка ключей, пароля и приложения для кодов.' }),
    action('Принять приглашение', actions.join),
    el('p', { className: 'access-note', text: 'Чтобы сменить пользователя, выйдите из аккаунта. ' + browserExitHelp }),
    action(accountControls.logout, actions.logout, 'access-link'))
  root.append(rail, profile, details)
  const name = (item: VenueAccessDto) => item.venueName?.trim() || 'Заведение №' + item.venueId
  if (!access && venues.length) {
    rail.append(el('h2', { text: 'Заведение недоступно' }),
      el('p', { text: 'Проверьте аккаунт или выберите другое заведение.' }))
    for (const item of venues) {
      rail.append(action([name(item), item.venueCity].filter(Boolean).join(' · '), () => actions.change(item.venueId)))
    }
    return () => {}
  }
  if (!access) {
    rail.append(el('h2', { text: 'Нет доступных заведений' }), el('p', { text: 'Попросите действующее приглашение и примите его в этом аккаунте.' }))
    return () => {}
  }
  if (venues.length > 1) {
    const picker = el('select')
    picker.setAttribute('aria-label', 'Заведение')
    for (const v of venues) picker.add(new Option([name(v), v.venueCity].filter(Boolean).join(' · '), String(v.venueId)))
    picker.value = String(access.venueId)
    picker.onchange = () => actions.change(Number(picker.value))
    rail.append(append(el('label', { text: 'Заведение' }), picker))
  } else rail.append(el('h2', { text: name(access) }))
  const role = { OWNER: 'Владелец', MANAGER: 'Управляющий', STAFF: 'Сотрудник' }[access.role]
  rail.append(el('strong', { text: role, className: 'access-role' }))
  const duty = access.duty
  if (duty?.mode === 'SHIFT') {
    rail.append(el('strong', { text: dutyStatus(duty) }))
    const plan = dutyPlan(duty)
    if (plan) rail.append(el('p', { className: 'access-note', text: 'По графику · ' + plan + ' · Время заведения' }))
    const window = dutyWindow(duty)
    if (window) rail.append(el('p', { className: 'access-note', text: 'Доступ · ' + window }))
    if (!plan && !duty.canWork) rail.append(el('p', { className: 'access-note', text: access.teamScheduleModuleEnabled === false
      ? 'График отключён. Обратитесь к владельцу заведения.'
      : 'Нет ближайшей смены. Попросите руководителя проверить назначение.' }))
  }
  if (linked) rail.append(el('p', { className: 'access-note', text: 'После входа проверим доступ к разделу по ссылке.' }))
  rail.append(action('Открыть рабочий кабинет', () => actions.start(access.venueId), 'button-primary'),
    el('p', { className: 'access-note', text: 'Для работы может понадобиться подтверждение. Работа в браузере завершится через 24 часа или после 4 часов без связи. Кассовая смена не откроется.' }))
  if (duty?.mode === 'SHIFT' && !duty.canWork) {
    rail.append(el('p', { className: 'access-note', text: 'В рабочем кабинете можно проверить табель и сообщить о расхождении. Доступ к работе откроется по графику.' }))
  }
  if (duty) {
    const update = () => { if (!signal.aborted && root.isConnected) actions.change(access.venueId) }
    const unbind = onDutyRequired(id => { if (id === access.venueId) update() })
    let checking = false
    const timer = window.setInterval(async () => {
      if (checking || signal.aborted || document.hidden || !navigator.onLine) return
      checking = true
      const fresh = await venueGetMe(location.origin, deps, signal)
      checking = false
      if (signal.aborted) return
      const next = fresh.ok && isVenueAccessForUser(fresh.data, account.userId)
        ? fresh.data.venues.find(v => v.venueId === access.venueId) : null
      if (!next || JSON.stringify(next) !== JSON.stringify(access)) update()
    }, 15000)
    signal.addEventListener('abort', () => { unbind(); window.clearInterval(timer) }, { once: true })
  }
  if (access.role !== 'STAFF' && duty?.canRead !== false) {
    // Keep the short summary beside the venue on desktop and before account settings on phones.
    root.insertBefore(details, profile)
    return stats(details, access.venueId, actions, duty?.zone)
  }
  if (access.role === 'MANAGER') rail.append(el('p', { className: 'access-note', text: 'Статистика доступна на смене.' }))
  if (access.permissions.includes('STAFF_SCHEDULE_VIEW_OWN') && access.teamScheduleModuleEnabled !== false) {
    return renderVenueStaffScheduleScreen({
      viewerUserId: account.userId, root: details, venueId: access.venueId, backendUrl: location.origin, isDebug: false,
      access: { ...access, permissions: ['STAFF_SCHEDULE_VIEW_OWN'] }
    })
  }
  details.append(el('h2', { text: 'Мои смены' }), el('p', { text: access.teamScheduleModuleEnabled === false
    ? 'График отключён в заведении. Вы можете открыть рабочий кабинет.' : 'Личный график пока недоступен.' }))
  return () => {}
}

// Personal access permits the existing /stats summary only. /stats/v1 and table filters require work.
function stats(root: HTMLElement, venueId: number, actions: AccountActions, zone?: string | null) {
  const periods = el('div', { className: 'access-period' })
  const report = el('div', { className: 'access-metrics' })
  report.setAttribute('aria-live', 'polite')
  let target = '#/stats?period=today'
  const dates = el('p', { className: 'access-note' })
  const open = action('Подробный отчёт', () => actions.start(venueId, target))
  root.append(el('h2', { text: 'Статистика' }), periods, dates, report,
    el('p', { className: 'access-note', text: 'Зарегистрированные оплаты учитываются отдельно. Для подробного отчёта нужен рабочий вход.' }),
    open)
  let controller: AbortController | undefined
  const choices: [VenueStatsPeriod, string][] = [['today', 'Сегодня'], ['7d', '7 дней'], ['30d', '30 дней']]
  const buttons = choices.map(([period, text]) => action(text, () => void load(period)))
  periods.append(...buttons)
  async function load(period: VenueStatsPeriod) {
    open.disabled = true
    target = '#/stats?period=' + period
    dates.textContent = ''
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(choices[i][0] === period)))
    report.replaceChildren(el('p', { text: 'Загружаем статистику…' }))
    const request = controller
    let timedOut = false
    const timeout = window.setTimeout(() => { timedOut = true; request.abort() }, 20000)
    const result = await venueGetStats(location.origin, { venueId, period }, deps, signal)
      .finally(() => clearTimeout(timeout))
    if (request !== controller || (signal.aborted && !timedOut) || !root.isConnected) return
    open.disabled = false
    if (timedOut || !result.ok || result.data.venueId !== venueId || result.data.period !== period) {
      report.replaceChildren(el('p', { text: 'Сводка недоступна.' }), action('Повторить', () => void load(period)))
      return
    }
    const data = result.data
    // /stats starts 7 (30) full dates ago and includes today, whereas the v1 shortcut
    // includes today among its 7 (30). Carry the server's calendar dates across work entry.
    const days = period === 'today' ? 0 : period === '7d' ? 7 : 30
    if (days) dates.textContent = `Сводка за предыдущие ${days} дней и сегодня. В подробном отчёте сегодня входит в ${days} дней.`
    if (zone && Number.isFinite(Date.parse(data.periodStart))) {
      try {
        const from = calendarDateAt(data.periodStart, zone)
        const to = shiftCalendarDate(from, days)
        dates.textContent = days
          ? `${formatCalendarDate(from)} — ${formatCalendarDate(to)} · ${days} дней и сегодня`
          : `Сегодня · ${formatCalendarDate(from)}`
        target = `#/stats?from=${from}&to=${to}`
      } catch { /* Keep the explicit scope difference when the venue zone is unavailable. */ }
    }
    const money = (n: number) => Number.isSafeInteger(n) ? exactMoney(String(n), data.currency) : 'Нет данных'
    report.replaceChildren()
    for (const [metric, value] of [['Выручка по выданным позициям', money(data.revenueMinor)], ['Заказы', String(data.ordersCount)],
      ['Средний чек', money(data.averageCheckMinor)], ['Скидки', money(data.discountMinor)]]) {
      report.append(append(el('div'), el('small', { text: metric }), el('strong', { text: value })))
    }
  }
  void load('today')
  return () => controller?.abort()
}
