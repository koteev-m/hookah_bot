import { el, append } from '../shared/ui/dom'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { isVenueAccessForUser, venueGetMe, venueGetStats } from '../shared/api/venueApi'
import { onDutyRequired } from '../shared/venueRecovery'
import { dutyPlan, dutyStatus, dutyWindow } from '../shared/api/venueDuty'
import type { VenueAccessDto, VenueStatsPeriod } from '../shared/api/venueDtos'
import { WebFailure, type Personal } from '../shared/api/webDevice'
import { exactMoney } from '../shared/ui/venueStatsFormat'
import { accountControls, accountLabel, browserExitHelp } from './workAccess'
import { renderVenueStaffScheduleScreen } from './venueStaffSchedule'

export type AccountActions = {
  change: (id: number) => void
  start: (id: number) => void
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
  actions: AccountActions, signal: AbortSignal) {
  const result = await venueGetMe(location.origin, deps, signal)
  signal.throwIfAborted()
  if (!result.ok) throw new WebFailure(result.error.status, result.error.code ?? '')
  if (!isVenueAccessForUser(result.data, account.userId)) throw new WebFailure(401, 'UNAUTHORIZED')
  const { venues } = result.data
  const access = venues.find(v => v.venueId === selected) ?? venues[0]
  const rail = el('div', { className: 'access-group' })
  const details = el('div', { className: 'personal-detail' })
  const profile = el('div', { className: 'access-group' })
  const actor = accountLabel(account.displayName)
  rail.append(el('strong', { className: 'access-actor', text: actor }),
    el('p', { className: 'access-note', text: account.trusted
      ? 'Сайт · Вход сохранён на этом устройстве до 90 дней с последнего использования'
      : 'Сайт · Временный вход в этом браузере' }))
  profile.append(el('h2', { text: 'Аккаунт и доступ' }),
    action(accountControls.security, actions.security),
    el('p', { className: 'access-note', text: 'Настройка ключей, пароля и приложения для кодов.' }),
    action('Принять приглашение', actions.join),
    el('p', { className: 'access-note', text: 'Чтобы сменить пользователя, выйдите из аккаунта. ' + browserExitHelp }),
    action(accountControls.logout, actions.logout, 'access-link'))
  root.append(rail, profile, details)
  if (!access) {
    rail.append(el('h2', { text: 'Нет доступных заведений' }), el('p', { text: 'Попросите действующее приглашение и примите его в этом аккаунте.' }))
    return () => {}
  }
  const name = (item: VenueAccessDto) => item.venueName?.trim() || 'Заведение №' + item.venueId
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
  if (access.role !== 'STAFF' && duty?.canRead !== false) return stats(details, access.venueId)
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
function stats(root: HTMLElement, venueId: number) {
  const periods = el('div', { className: 'access-period' })
  const report = el('div', { className: 'access-metrics' })
  report.setAttribute('aria-live', 'polite')
  root.append(el('h2', { text: 'Статистика' }), periods, report)
  let controller: AbortController | undefined
  const choices: [VenueStatsPeriod, string][] = [['today', 'Сегодня'], ['7d', '7 дней'], ['30d', '30 дней']]
  const buttons = choices.map(([period, text]) => action(text, () => void load(period)))
  periods.append(...buttons)
  async function load(period: VenueStatsPeriod) {
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(choices[i][0] === period)))
    report.replaceChildren(el('p', { text: 'Загружаем статистику…' }))
    const result = await venueGetStats(location.origin, { venueId, period }, deps, signal)
    if (signal.aborted) return
    if (!result.ok || result.data.venueId !== venueId || result.data.period !== period) {
      report.replaceChildren(el('p', { text: 'Сводка недоступна.' }), action('Повторить', () => void load(period)))
      return
    }
    const data = result.data
    const money = (n: number) => Number.isSafeInteger(n) ? exactMoney(String(n), data.currency) : 'Нет данных'
    report.replaceChildren()
    for (const [metric, value] of [['Выручка', money(data.revenueMinor)], ['Заказы', String(data.ordersCount)],
      ['Средний чек', money(data.averageCheckMinor)], ['Скидки', money(data.discountMinor)]]) {
      report.append(append(el('div'), el('small', { text: metric }), el('strong', { text: value })))
    }
  }
  void load('today')
  return () => controller?.abort()
}
