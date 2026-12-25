import { scopedApiDeps } from '../shared/api/auth'
import { isStaffForeground, isStaffMonitorOnly } from '../shared/api/staffSession'
import type { ApiErrorInfo } from '../shared/api/types'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import { dutyKey, dutyPlan, dutyStatus, dutyTime, dutyWindow, venueDuty, type Duty, type DutyChange, type DutyDetails } from '../shared/api/venueDuty'
import { append, el } from '../shared/ui/dom'
import { timesheet } from './venueTimesheet'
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
  current: () => boolean
  reload: (message?: string) => void
  denied: (error: ApiErrorInfo) => void
  message?: string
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
  let page: 'settings' | 'records' = 'records'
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

  function settings(d: DutyDetails) {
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
          if (canFix) {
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
      preview.append(paragraph(mode === 'SHIFT'
        ? 'После применения персонал без смены потеряет рабочий доступ. Исключения для управляющих сохранятся. Рабочие оповещения — только по графику.'
        : 'После применения сотрудники смогут работать и получать оповещения без назначенной смены.'),
        paragraph('Личный вход, касса, табель и показ команды гостям не изменятся.'),
        button('Применить режим «' + name(mode) + '»', () => void request({ action: 'MODE', mode, version: d.version }), true))
    }
    modes.append(el('legend', { text: 'Сейчас действует · ' + name(d.mode) }))
    for (const mode of ['FREE', 'SHIFT'] as const) {
      const radio = el('input')
      radio.type = 'radio'
      radio.name = 'duty-mode'
      radio.checked = mode === d.mode
      radio.value = mode
      radio.setAttribute('aria-label', name(mode))
      radio.onchange = () => { if (radio.checked) pick(mode) }
      modes.append(append(el('label', { className: 'duty-choice' }), radio,
        append(el('span'), el('strong', { text: name(mode) }), el('small', { text: mode === 'FREE'
          ? 'Можно работать без смены в пределах своей роли.'
          : 'Рабочие действия открываются автоматически на время смены с запасом.' }))))
    }
    pick(d.mode)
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
    present('Доступ к работе', paragraph(venue), modes, preview, extra)
  }

  function open(which: typeof page) {
    if (!current() || !isStaffForeground() || writing) return
    page = which
    present(which === 'settings' ? 'Доступ к работе' : 'Табель', paragraph('Загружаем данные…'))
    void request()
  }

  function refresh(next?: Duty | null) {
    if (!current() || !next || !duty || dutyKey(next) !== dutyKey(duty)) return
    const d = next
    const signature = JSON.stringify([d.nextStart, d.nextEnd, d.unattended, d.noticeVersion, d.latestNotice, d.openDisputes])
    if (signature === last) return
    last = signature
    card.replaceChildren()
    const links = el('div', { className: 'duty-links' })
    if (d.mode === 'SHIFT') {
      const plan = dutyPlan(d)
      const copy = append(el('div', { className: 'duty-copy' }), el('h2', { text: dutyStatus(d) }))
      if (plan) copy.append(paragraph('По графику · ' + plan))
      const period = dutyWindow(d)
      if (period) copy.append(paragraph('Доступ · ' + period))
      if (d.permanent && d.active && d.until && d.zone) copy.append(paragraph('Личные оповещения до ' + dutyTime(d.until, d.zone)))
      if (!d.active && !d.canWork) copy.append(paragraph(plan
        ? 'Доступ откроется автоматически. Время заведения.'
        : access.teamScheduleModuleEnabled === false ? 'График отключён. Обратитесь к владельцу заведения.'
          : 'Ближайшая смена не назначена. За уточнением обратитесь к руководителю.'))
      card.append(copy)
      if (access.teamScheduleModuleEnabled !== false && access.permissions.some(p => ['STAFF_SCHEDULE_VIEW', 'STAFF_SCHEDULE_VIEW_OWN'].includes(p))) {
        const schedule = el('a', { text: access.permissions.includes('STAFF_SCHEDULE_VIEW') ? 'График смен' : 'Мои смены' })
        schedule.href = '#/shifts'
        links.append(schedule)
      }
    }
    if (d.unattended && owner) card.append(el('p', { className: 'duty-warning',
      text: 'Ждут заказы или вызовы. По данным системы нет сотрудников с подходящим доступом. Проверьте график.' }))
    if (d.latestNotice && d.zone) {
      const update = el('p', { className: 'duty-update' })
      update.setAttribute('role', 'status')
      update.textContent = d.latestNotice.message + ' · ' + dutyTime(d.latestNotice.at, d.zone)
      card.append(update)
    }
    const table = button(d.openDisputes ? 'Табель · Без решения ' + d.openDisputes
      : d.noticeVersion ? 'Табель и изменения' : 'Табель', () => open('records'))
    links.append(table)
    if (owner) links.append(button(modeTitle(d), () => open('settings')))
    card.append(links)
  }

  async function request(change?: DutyChange) {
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
      present('Не удалось загрузить данные', paragraph('Проверьте соединение и попробуйте снова.'), button('Обновить', () => void request()))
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
    if (dutyKey(d) !== dutyKey(duty)) return options.reload(response || undefined)
    refresh(d)
    notice.textContent = response
    if (!dialog.open) return
    if (page === 'settings') {
      if (change) close()
      else settings(d)
      return
    }
    present(d.canApprove ? 'Табель команды' : 'Мой табель', ...(response ? [paragraph(response)] : []),
      ...timesheet(d, options.userId, owner, command => void request(command), change && 'shiftId' in change ? change.shiftId : undefined))
  }

  refresh(duty)
  if (duty.active && duty.until) {
    const delay = Date.parse(duty.until) - Date.now()
    if (delay > 0 && delay < 2147483000) expiry = window.setTimeout(() => { if (current()) options.reload() }, delay + 10)
  }
  return {
    openSettings: () => { if (owner) open('settings') },
    openRecords: () => open('records'),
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
