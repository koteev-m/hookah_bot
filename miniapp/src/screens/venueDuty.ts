import { scopedApiDeps } from '../shared/api/auth'
import { isStaffForeground, isStaffMonitorOnly } from '../shared/api/staffSession'
import type { ApiErrorInfo } from '../shared/api/types'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import { dutyKey, dutyPlan, dutyStatus, dutyTime, dutyWindow, venueDuty, type Duty, type DutyChange, type DutyDetails } from '../shared/api/venueDuty'
import { append, el } from '../shared/ui/dom'
import { timesheet, selectedRecord, shiftAccess, type ShiftTarget, type LedgerFocus } from './venueTimesheet'
import './venueDuty.css'

const paragraph = (text: string) => el('p', { text })
const button = (text: string, run: () => void, primary = false) => {
  const b = el('button', { className: primary ? 'duty-primary' : 'button-secondary', text })
  b.type = 'button'
  b.onclick = run
  return b
}
const timeErrors = new Set([
  'Невыход можно отметить только после начала смены.',
  'Время пересекается с другой подтверждённой записью. Сверьте табель.',
  'Проверьте время заведения при переводе часов.',
  'Укажите уже отработанное время в пределах суток.',
  'Укажите причину, до 500 символов.'
])
export const modeTitle = (d: Duty) => 'Доступ к работе · ' + (d.mode === 'SHIFT' ? 'По графику' : 'Свободный')
const policies = { SHIFT: 'Только по графику', VIEW: 'Просмотр вне графика', ALWAYS: 'Постоянный доступ' }

type Options = {
  root: HTMLElement
  backendUrl: string
  isDebug: boolean
  userId: number
  access: VenueAccessDto
  navigate: (hash: string) => void
  planBeforeSwitch: () => void
  current: () => boolean
  reload: (message?: string, reconsider?: Duty['mode']) => void
  denied: (error: ApiErrorInfo) => void
  message?: string
  onDetails: (d: DutyDetails) => void
}

const paths = {
  team: 'M3 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 6.5M18 14q3 1 3 5',
  week: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M7 3v4m10-4v4M3 10h18M8 14h2m4 0h2m-8 3h2',
  times: 'M8 5H5v16h14V5h-3M9 3h6v4H9zM9 12h6m-6 4h4',
  key: 'M10 14a6 6 0 1 1 3 2l-2 2H8v3H3v-4zM16 8h.1'
}

function shortcut(control: HTMLElement, kind: keyof typeof paths, short?: string) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(icon.namespaceURI, 'path')
  path.setAttribute('d', paths[kind])
  icon.appendChild(path)
  if (short) {
    control.setAttribute('aria-label', control.textContent!)
    control.textContent = short
  }
  control.prepend(icon)
  return control
}

function buffer(label: string, value: number) {
  const field = el('input')
  field.type = 'number'
  field.min = '0'
  field.max = '180'
  field.step = '1'
  field.required = true
  field.inputMode = 'numeric'
  field.value = String(value)
  return { field, row: append(el('label', { text: label }), field) }
}

// Summary comes from existing access / dashboard reads. Load personal history only on explicit open.
export function mountVenueDuty(options: Options) {
  const { root, backendUrl, isDebug, access } = options
  const { duty, venueId } = access
  const owner = access.role === 'OWNER'
  if (!duty || isStaffMonitorOnly()) return
  const venue = access.venueName?.trim() || 'Заведение №' + venueId
  const notice = el('p', { text: options.message ?? '', className: 'duty-notice' })
  notice.setAttribute('role', 'status')
  const card = el('div', { className: 'duty-card' })
  const dialog = el('dialog', { className: 'duty-dialog' })
  dialog.setAttribute('aria-labelledby', 'duty-title')
  root.replaceChildren(notice, card, dialog)
  root.dataset.mode = duty.mode
  root.hidden = false
  let disposed = false
  let operation: AbortController | undefined
  let writing: DutyChange['action'] | undefined
  const verifyNotify = 'Изменение уведомлений не подтверждено. Откройте табель и проверьте настройку перед повтором.'
  let page: 'settings' | 'records' | 'access' = 'records'
  let expiry: number | undefined
  let last = ''
  const current = () => !disposed && options.current() && !isStaffMonitorOnly()
  const close = () => {
    dialog.close()
    dialog.replaceChildren()
    if (!writing) {
      operation?.abort()
      operation = undefined
    }
  }
  dialog.oncancel = close

  function present(title: string, ...children: HTMLElement[]) {
    dialog.replaceChildren(append(el('div', { className: 'duty-heading' }),
      el('h2', { id: 'duty-title', text: title }), button('Закрыть', close)), ...children)
    if (!dialog.open) dialog.showModal()
    dialog.scrollTop = 0
  }

  function settings(d: DutyDetails, reconsider?: Duty['mode'], planned = false) {
    if (!owner || !d.canApprove) return close()
    const shift = d.mode === 'SHIFT'
    const name = (mode: Duty['mode']) => mode === 'SHIFT' ? 'По графику' : 'Свободный'
    const modes = el('fieldset', { className: 'duty-modes' })
    const preview = el('div', { className: 'duty-preview' })
    preview.setAttribute('aria-live', 'polite')
    const extra = el('div', { className: 'duty-options' })
    const pick = (mode: Duty['mode']) => {
      preview.replaceChildren()
      extra.hidden = mode !== d.mode
      if (mode === 'SHIFT') {
        const off = !(d.scheduleEnabled ?? access.teamScheduleModuleEnabled ?? true)
        if (off || d.hasAssignments === false) {
          preview.append(el('p', { className: 'duty-warning', text: off
            ? 'График отключён. Без него работать смогут только владелец и управляющие с постоянным доступом.'
            : 'Нет текущих или будущих назначений для работы по графику. До назначения рабочие действия будут недоступны.' }))
          const canFix = access.permissions.includes(off ? 'STAFF_MODULE_SETTINGS_MANAGE' : 'STAFF_SCHEDULE_MANAGE')
          if (canFix && (off || mode === d.mode)) {
            const dest = off ? '#/settings/team' : '#/shifts'
            preview.append(button(off ? 'Настроить график' : 'Открыть график смен', () => {
              close()
              if (off && window.location.hash === dest) {
                document.querySelector<HTMLElement>('[data-testid="staff-module-settings"]')?.scrollIntoView({ block: 'start' })
              } else options.navigate(dest)
            }))
          }
        }
        preview.append(paragraph('Запас доступа · ' + d.beforeMinutes + ' мин до и ' + d.afterMinutes + ' мин после смены. В табель эти минуты не входят.'))
      }
      if (mode === d.mode) return
      const forecast = d.modePreview
      if (!forecast?.version || forecast.mode !== mode || !Array.isArray(forecast.people)) {
        preview.append(paragraph('Не удалось проверить доступ команды. Режим не изменён.'),
          button('Обновить прогноз', () => void request(undefined, mode, planned)))
        return
      }
      const loses = (p: typeof forecast.people[number]) => p.before === 'WORK' && p.after !== 'WORK'
      const loss = forecast.people.filter(loses)
      const kept = forecast.people.filter(p => !loses(p))
      const count = 'Потеряют доступ ' + forecast.losingAccess + ' из ' + forecast.people.length
      const restrictions = loss.length > 0
      const state = { WORK: 'Можно работать', VIEW: 'Только просмотр', OFF: 'Личный кабинет' }
      preview.append(el('h3', { text: 'После перехода · ' + name(mode) }))
      for (const group of [loss, kept]) {
        if (!group.length) continue
        const list = el('div', { className: 'duty-impact' })
        list.append(el('strong', { text: group === loss ? count : (mode === 'SHIFT' ? 'Сохранят доступ · ' : 'Смогут работать · ') + kept.length }))
        for (const person of group) {
          const role = person.role === 'OWNER' ? 'Владелец' : person.role === 'MANAGER' ? 'Управляющий' : 'Сотрудник'
          const reason = person.role === 'OWNER' ? 'Независимо от графика'
            : mode === 'FREE' ? 'Без обязательной смены'
            : person.role === 'MANAGER' && person.policy === 'ALWAYS' ? 'Постоянный доступ'
            : d.scheduleEnabled === false ? 'График отключён'
            : !person.linked ? 'Нет связанной карточки'
            : person.until ? 'Доступ до ' + dutyTime(person.until, d.zone)
            : person.nextStart ? 'Ближайшая смена · ' + dutyTime(person.nextStart, d.zone)
            : 'Нет действующего или ближайшего окна доступа'
          list.append(append(el('div'), el('strong', { text: person.name + ' · ' + role }),
            paragraph((person.before === person.after ? '' : state[person.before] + ' → ') + state[person.after]),
            paragraph(reason)))
        }
        preview.append(list)

      }
      if (loss.length !== forecast.losingAccess) {
        preview.append(paragraph('Данные расходятся. Обновите прогноз.'), button('Обновить прогноз', () => void request(undefined, mode, planned)))
        return
      }
      const changedAlerts = forecast.people.filter(p => p.alertsBefore !== p.alertsAfter)
      if (changedAlerts.length) {
        const alerts = append(el('details', { className: 'duty-facts' }),
          el('summary', { text: 'Личные оповещения · ' + changedAlerts.length }))
        for (const enabled of [false, true]) {
          const names = changedAlerts.filter(p => p.alertsAfter === enabled).map(p => p.name)
          if (names.length) alerts.append(paragraph((enabled ? 'Доступны по настройкам · ' : 'Пауза вне смены · ') + names.join(', ')))
        }
        alerts.append(paragraph((mode === 'SHIFT'
          ? 'Вне окна смены нет личных сигналов о заказах, вызовах и бронях, даже при постоянном доступе.'
          : 'В свободном режиме личные сигналы о заказах, вызовах и бронях не зависят от графика.') +
          ' Изменения графика и табеля, важные сообщения владельцу и общие чаты действуют по прежним правилам.'))
        alerts.toggleAttribute('open', mode === 'SHIFT' && kept.some(p => p.alertsBefore && !p.alertsAfter))
        preview.append(alerts)
      }
      preview.append(paragraph('Правила изменятся сразу на всех устройствах в этом заведении.' +
        (loss.length ? ' Передайте незавершённые дела.' : '')),
        paragraph('Личный вход, касса, табель и показ команды гостям не изменятся.'),
        el('strong', { text: count, className: 'duty-impact-count' }))
      if (restrictions && (d.scheduleEnabled ?? access.teamScheduleModuleEnabled ?? true) &&
          access.permissions.includes('STAFF_SCHEDULE_MANAGE')) {
        preview.append(button('Сначала назначить смены', () => { close(); options.planBeforeSwitch() }, true))
      }
      preview.append(button(restrictions ? 'Включить с ограничениями' : 'Применить режим «' + name(mode) + '»', () => void request({
        action: 'MODE', mode, version: d.version, previewVersion: forecast.version
      }), !restrictions))
    }
    modes.append(el('legend', { text: 'Сейчас действует · ' + name(d.mode) }))
    for (const mode of ['FREE', 'SHIFT'] as const) {
      const radio = el('input')
      radio.type = 'radio'
      radio.name = 'duty-mode'
      radio.checked = mode === (reconsider ?? d.mode)
      radio.value = mode
      radio.setAttribute('aria-label', name(mode))
      radio.onchange = () => { if (radio.checked) pick(mode) }
      modes.append(append(el('label', { className: 'duty-choice' }), radio,
        append(el('span'), el('strong', { text: name(mode) }), el('small', { text: mode === 'FREE'
          ? 'Можно работать без смены в пределах своей роли.'
          : 'Рабочие действия открываются автоматически на время смены с запасом.' }))))
    }
    pick(reconsider ?? d.mode)
    if (shift) {
      const before = buffer('До начала, мин', d.beforeMinutes)
      const after = buffer('После окончания, мин', d.afterMinutes)
      const save = button('Сохранить запас времени', () => {
        if (!before.field.reportValidity() || !after.field.reportValidity()) return
        void request({ action: 'BUFFER', version: d.version, beforeMinutes: before.field.valueAsNumber, afterMinutes: after.field.valueAsNumber })
      })
      const update = () => { save.disabled = before.field.valueAsNumber === d.beforeMinutes && after.field.valueAsNumber === d.afterMinutes }
      before.field.oninput = after.field.oninput = update
      update()
      extra.append(append(el('details'), el('summary', { text: 'Изменить запас доступа' }),
        paragraph('От 0 до 180 минут. Изменение затронет и текущие смены.'),
        append(el('div', { className: 'duty-fields' }), before.row, after.row), save))
      const managers = d.team.filter(member => member.role === 'MANAGER')
      if (managers.length) {
        const list = append(el('details'), el('summary', { text: 'Доступ управляющих' }),
          paragraph('Просмотр разрешает читать данные без изменений. Постоянный доступ сохраняет права роли. Рабочие оповещения приходят по графику.'))
        for (const member of managers) {
          const select = el('select')
          select.setAttribute('aria-label', 'Доступ · ' + member.name)
          for (const [value, label] of Object.entries(policies)) select.add(new Option(label, value))
          select.value = member.policy
          const save = button('Сохранить', () => void request({ action: 'POLICY', userId: member.userId,
            version: member.version, policy: select.value as typeof member.policy }))
          save.disabled = true
          select.onchange = () => { save.disabled = select.value === member.policy }
          list.append(append(el('div', { className: 'duty-row' }), el('strong', { text: member.name }), select, save))
        }
        extra.append(list)
      }
    }
    present('Доступ к работе', paragraph(venue), ...(planned ? [paragraph(d.mode === 'FREE' ? 'Назначение сохранено. Прогноз обновлён. Действует свободный режим.' : 'Назначение сохранено. Сверьте действующий режим.')] : reconsider ? [el('p', {
      className: 'duty-warning', text: 'Состав или условия изменились. Режим не переключён. Проверьте новый прогноз и подтвердите ещё раз.'
    })] : []), modes, preview, extra)
  }

  let focus: LedgerFocus | undefined
  function open(which: typeof page, target?: typeof focus, reconsider?: Duty['mode'], planned = false) {
    if (!current() || !isStaffForeground() || writing) return
    focus = target
    page = which
    present(which === 'settings' ? 'Доступ к работе' : which === 'access' ? 'Рабочий доступ' : 'Табель', paragraph('Загружаем данные…'))
    void request(undefined, reconsider, planned)
  }

  function refresh(next?: Duty | null) {
    if (!current() || !next || !duty || dutyKey(next) !== dutyKey(duty)) return
    const d = next
    const signature = JSON.stringify([d.nextStart, d.nextEnd, d.unattended, d.noticeVersion, d.latestNotice, d.openDisputes])
    if (signature === last) return
    last = signature
    card.replaceChildren()
    const links = el('div', { className: 'duty-links' })
    // Team administration has one home. Off-duty and personal users keep their own shortcuts.
    const personal = access.role === 'STAFF' || !d.canWork
    if (d.mode === 'SHIFT') {
      const plan = dutyPlan(d)
      const copy = append(el('div', { className: 'duty-copy' }), el('h2', { text: dutyStatus(d) }))
      if (plan) copy.append(paragraph('По графику · ' + plan))
      if (d.active && !d.permanent && d.since && d.nextStart && Date.parse(d.since) > Date.parse(d.nextStart)) {
        copy.append(paragraph('Смену добавили после начала. Доступ открылся с момента назначения.'))
      }
      const period = dutyWindow(d)
      if (period) copy.append(paragraph('Доступ · ' + period))
      if (d.permanent && d.active && d.until && d.zone) copy.append(paragraph('Личные оповещения до ' + dutyTime(d.until, d.zone)))
      if (d.permanent && !d.active && d.alerts === false) {
        copy.append(paragraph('Работать можно. Вне окна смены личные оповещения о заказах, вызовах и бронях на паузе.'))
      }
      if (!d.active && !d.canWork) copy.append(paragraph(plan
        ? 'Доступ откроется автоматически. Время заведения.'
        : access.teamScheduleModuleEnabled === false ? 'График отключён. Обратитесь к владельцу заведения.'
          : 'Ближайшая смена не назначена. За уточнением обратитесь к руководителю.'))
      card.append(copy)
    }
    if (personal && access.teamScheduleModuleEnabled !== false && access.permissions.some(p => ['STAFF_SCHEDULE_VIEW', 'STAFF_SCHEDULE_VIEW_OWN'].includes(p))) {
      const schedule = el('a', { text: access.permissions.includes('STAFF_SCHEDULE_VIEW') ? 'График смен' : 'Мои смены' })
      schedule.href = '#/shifts'
      links.append(shortcut(schedule, 'week', schedule.textContent === 'График смен' ? 'График' : undefined))
    }
    if (d.unattended && owner) card.append(el('p', { className: 'duty-warning',
      text: 'Ждут заказы или вызовы. По данным системы нет сотрудников с подходящим доступом. Проверьте график.' }))
    if (d.latestNotice && d.zone) {
      const update = el('p', { className: 'duty-update' })
      update.setAttribute('role', 'status')
      update.textContent = d.latestNotice.message + ' · Уведомление от ' + dutyTime(d.latestNotice.at, d.zone)
      card.append(update)
    }
    if (personal) {
      const table = button(d.openDisputes ? 'Табель · Без решения ' + d.openDisputes
        : d.noticeVersion ? 'Табель и изменения' : 'Табель', () => open('records'))
      links.append(shortcut(table, 'times'))
    }
    if (links.childElementCount) card.append(links)
    card.hidden = !card.childElementCount
  }

  async function request(change?: DutyChange, reconsider?: Duty['mode'], planned = false): Promise<void> {
    if (!current() || !isStaffForeground() || writing || !duty) return
    if (change) {
      writing = change.action
      dialog.inert = true
      card.inert = true
      notice.textContent = 'Сохраняем…'
    }
    operation?.abort()
    const controller = new AbortController()
    operation = controller
    const valid = () => current() && operation === controller && !controller.signal.aborted
    const deps = scopedApiDeps(isDebug, valid)
    const result = await venueDuty(backendUrl, venueId, deps, controller.signal, change)
    if (!valid()) return
    operation = undefined
    dialog.inert = card.inert = false
    writing = undefined
    const notify = change?.action === 'NOTIFY'
    if (!result.ok) {
      if (result.error.status === 401 || result.error.status === 403) return options.denied(result.error)
      if (notify) return options.reload(verifyNotify)
      if (change?.action === 'MODE' && result.error.status === 409 && dialog.open) {
        notice.textContent = ''
        present('Доступ к работе', paragraph('Изменения не применены. Обновляем прогноз…'))
        return request(undefined, change.mode)
      }
      if (result.error.status === 409) return options.reload('Данные уже изменились. Проверьте запись перед повтором.')
      if (change?.action === 'MODE') return options.reload('Смена режима не подтверждена. Проверьте действующий доступ.')
      if (change && result.error.status === 400 && dialog.open) {
        const error = dialog.querySelector<HTMLElement>('form[data-sending] [role="alert"]') ?? paragraph('')
        const { code, message } = result.error
        error.textContent = code === 'INVALID_INPUT' && message && timeErrors.has(message) ? message
          : 'Проверьте даты и время заведения. Допустим период до 24 часов, без будущих дат.'
        if (!error.isConnected) dialog.append(error)
        notice.textContent = ''
        error.scrollIntoView({ block: 'nearest' })
        return
      }
      if (change) return options.reload('Результат не подтверждён. Проверьте историю перед повтором.')
      present('Не удалось загрузить данные', paragraph('Проверьте соединение и попробуйте снова.'), button('Обновить', () => void request(undefined, reconsider, planned)))
      return
    }
    const d = result.data
    if (!deps.hasCurrentToken() || !d || !d.version || !d.zone || !Array.isArray(d.team) ||
        !Array.isArray(d.records) || !Array.isArray(d.notices)) return options.reload('Обновите данные перед повтором.')
    if (change?.action === 'MODE' && d.mode !== change.mode) return options.reload('Смена режима не подтверждена. Проверьте действующий доступ.')
    if (notify && ((change.enabled && d.telegramAvailable !== true) || d.telegramEnabled !== change.enabled)) return options.reload(verifyNotify)
    const response = notify
      ? (d.telegramEnabled ? 'Личные уведомления в Telegram включены.' : 'Личные уведомления в Telegram выключены.')
      : change?.action === 'MODE' ? 'Сохранено. ' + modeTitle(d) : change ? 'Изменения сохранены.' : ''
    if (dutyKey(d) !== dutyKey(duty)) {
      return options.reload(response || (reconsider ? 'Условия изменились. Проверьте действующий режим.' : undefined),
        reconsider && dialog.open && d.mode !== reconsider ? reconsider : undefined)
    }
    refresh(d)
    options.onDetails(d)
    notice.textContent = response
    if (!dialog.open) return
    if (page === 'settings') {
      if (change) close()
      else settings(d, reconsider === d.mode ? undefined : reconsider, planned)
      return
    }
    const selected = typeof focus === 'object' ? selectedRecord(d, focus) : undefined
    const submit = (command: DutyChange) => void request(command)
    const openAccess = (target: ShiftTarget) => open('access', target)
    if (typeof focus === 'object' && !selected) {
      present(page === 'access' ? 'Рабочий доступ' : 'Табель смены',
        paragraph('Запись за ' + focus.day.split('-').reverse().join('.') + ' недоступна. Сверьте график. В табеле видны назначения на 14 дней вперёд.'))
      return
    }
    if (page === 'access' && selected && typeof focus === 'object') {
      const target = focus
      present('Рабочий доступ', ...(response ? [paragraph(response)] : []),
        shiftAccess(d, target, selected, submit, () => open('records', target)))
      return
    }
    present(selected ? 'Табель · ' + selected.name : d.canApprove ? 'Табель команды' : 'Мой табель',
      ...(response ? [paragraph(response)] : []),
      ...timesheet(d, options.userId, owner, submit, openAccess, focus, change && 'shiftId' in change ? change.shiftId : undefined))
    if (!selected && change && 'shiftId' in change) dialog.querySelector('.duty-entry[open]')?.scrollIntoView({ block: 'nearest' })
  }

  refresh(duty)
  if (duty.active && duty.until) {
    const delay = Date.parse(duty.until) - Date.now()
    if (delay > 0 && delay < 2147483000) expiry = window.setTimeout(() => { if (current()) options.reload() }, delay + 10)
  }
  return {
    openSettings: (reconsider?: Duty['mode']) => {
      if (owner) open('settings', undefined, duty.mode !== reconsider ? reconsider : undefined)
    },
    afterPlanning: () => { if (owner) open('settings', undefined, 'SHIFT', true) },
    openShiftAccess: (target: ShiftTarget) => open('access', target),
    openRecords: (target?: typeof focus) => open('records', target),
    refresh,
    pause: () => {
      if (writing) notice.textContent = writing === 'NOTIFY' ? verifyNotify : 'Результат не подтверждён. Проверьте историю перед повтором.'
      writing = undefined
      dialog.inert = card.inert = false
      close()
    },
    dispose: () => {
      disposed = true
      close()
      operation?.abort()
      window.clearTimeout(expiry)
      root.hidden = true
      root.replaceChildren()
    }
  }
}
