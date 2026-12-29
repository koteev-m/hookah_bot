import { dutyTime, type DutyDetails, type DutyChange, type TimeEntry, type TimeChange } from '../shared/api/venueDuty'
import { append, el } from '../shared/ui/dom'

// Shift IDs are unique within the venue. Never infer a person's records from their display name.
export type ShiftTarget = { shiftId: number; day: string; userId?: number }
export type LedgerFocus = ShiftTarget | 'disputed'
const dayLabel = (day: string) => day.split('-').reverse().join('.')

export function selectedRecord(d: DutyDetails, target: ShiftTarget) {
  return d.records.find(r => r.shiftId === target.shiftId && !r.unscheduled &&
    localTime(r.planStart, d.zone).slice(0, 10) === target.day)
}

const status = {
  PLANNED: 'В графике', PRELIMINARY: 'Предварительно', CONFIRMED: 'Подтверждено',
  DISPUTED: 'Есть расхождение', CANCELED: 'Отменена'
}
const event = {
  ASSIGN: 'Назначение', CHANGE: 'Изменение графика', CANCEL: 'Отмена смены', REPORT: 'Сообщение сотрудника',
  CORRECT: 'Корректировка', RESOLVE: 'Решение по расхождению', STOP: 'Доступ прекращён'
}
const actions = {
  REPORT: 'Сообщить о расхождении', CORRECT: 'Уточнить время', RESOLVE: 'Рассмотреть', STOP: 'Прекратить доступ'
}
const submitLabel = {
  REPORT: 'Отправить на рассмотрение', CORRECT: 'Сохранить время', RESOLVE: 'Сохранить решение', STOP: 'Прекратить доступ к работе'
}

const text = (content: string) => el('p', { text: content })
const action = (label: string, run: () => void) => {
  const b = el('button', { className: 'button-secondary', text: label })
  b.type = 'button'
  b.onclick = run
  return b
}
const elapsed = (start: string, end: string) => Date.parse(end) - Date.parse(start)
function duration(ms: number) {
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor(ms / 60000) % 60
  const seconds = ms % 60000 / 1000
  return [hours && hours + ' ч', minutes && minutes + ' мин', seconds && String(seconds).replace('.', ',') + ' с']
    .filter(Boolean).join(' ') || '0 мин'
}

const deviations = [
  'Раннее начало работы', 'Позднее начало работы', 'Раннее окончание работы', 'Позднее окончание работы'
] as const

// Compare both ends independently. A schedule edit is not a time correction.
function differences(entry: TimeEntry) {
  if (entry.status !== 'CONFIRMED' || entry.absent || entry.unscheduled || !entry.actualStart || !entry.actualEnd) return []
  const start = elapsed(entry.planStart, entry.actualStart)
  const end = elapsed(entry.planEnd, entry.actualEnd)
  return [-start, start, -end, end].map((delta, index) => ({ label: deviations[index], delta })).filter(d => d.delta > 0)
}

// Form values are civil times of the venue. Avoid browser-local conversion on both read and write.
let civilClock: Intl.DateTimeFormat | undefined
function localTime(instant: string, timeZone: string) {
  if (civilClock?.resolvedOptions().timeZone !== timeZone) civilClock = new Intl.DateTimeFormat('en-GB', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  })
  const date = new Date(instant)
  const parts = civilClock.formatToParts(date)
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  const millis = date.getUTCMilliseconds()
  const seconds = millis || values.second !== '00' ? ':' + values.second : ''
  const fraction = millis ? '.' + String(millis).padStart(3, '0').replace(/0+$/, '') : ''
  return values.year + '-' + values.month + '-' + values.day + 'T' + values.hour + ':' + values.minute + seconds + fraction
}

function interval(start: string, end: string, zone: string) {
  const from = localTime(start, zone)
  const to = localTime(end, zone)
  const same = from.slice(0, 10) === to.slice(0, 10)
  return dutyTime(start, zone) + from.slice(16) + ' — ' + (same ? to.slice(11) : dutyTime(end, zone) + to.slice(16))
}

const span = (start: string, end: string, zone: string) =>
  interval(start, end, zone) + ' · ' + duration(elapsed(start, end))

function summary(entries: TimeEntry[]) {
  const current = entries.filter(r => r.status !== 'CANCELED')
  const confirmed = current.filter(r => r.status === 'CONFIRMED')
  const attended = confirmed.filter(r => !r.absent && r.actualStart && r.actualEnd)
  const planned = (items: TimeEntry[]) => items.filter(r => !r.unscheduled).reduce((sum, r) => sum + elapsed(r.planStart, r.planEnd), 0)
  const deltas = attended.flatMap(differences)
  const board = el('div', { className: 'duty-totals' })
  const figures = [
    ['План', duration(planned(current))],
    ['Предварительно', duration(planned(current.filter(r => r.status === 'PRELIMINARY')))],
    ['Подтверждено', duration(attended.reduce((sum, r) => sum + elapsed(r.actualStart!, r.actualEnd!), 0))]
  ]
  const metric = ([label, value]: string[]) => append(el('div'), el('small', { text: label }), el('strong', { text: value }))
  board.append(...figures.map(metric))
  const extra = el('details', { className: 'duty-facts' })
  const metrics = [
    ...deviations.map(label => {
      const items = deltas.filter(d => d.label === label)
      return [label, items.length ? items.length + ' · ' + duration(items.reduce((sum, d) => sum + d.delta, 0)) : '0']
    }),
    ['Вне графика', String(attended.filter(r => r.unscheduled).length)],
    ['Невыходы', String(confirmed.filter(r => r.absent).length)],
    ['Корректировки', String(entries.reduce((n, r) => n + r.history.filter(h => h.kind === 'CORRECT').length, 0))],
    ['Без решения', String(current.filter(r => r.status === 'DISPUTED').length)]
  ]
  extra.append(el('summary', { text: 'Отклонения и корректировки' }),
    append(el('div', { className: 'duty-totals' }), ...metrics.map(metric)),
    text('Начало и окончание подтверждённой работы сравниваются с текущим планом отдельно. Спорные часы в итог не входят.'))
  return [board, extra]
}

function history(entry: TimeEntry, zone: string) {
  const timeline = el('ol', { className: 'duty-history' })
  if (!entry.unscheduled) timeline.append(append(el('li'), el('strong', { text: 'Исходный план' }), text(interval(entry.originalStart, entry.originalEnd, zone))))
  for (const h of entry.history) {
    const label = h.absent ? 'Невыход' : h.start && h.end ? interval(h.start, h.end, zone) : ''
    const previous = h.previousAbsent ? 'Невыход' : h.previousStart && h.previousEnd ? interval(h.previousStart, h.previousEnd, zone) : ''
    timeline.append(append(el('li'), el('strong', { text: event[h.kind] + (label ? ' · ' + label : '') }),
      previous && h.kind !== 'STOP' ? text('До изменения · ' + previous) : null,
      text(h.actor + ' · Запись внесена ' + dutyTime(h.at, zone)), h.reason ? el('span', { text: h.reason }) : null))
  }
  return timeline
}

function editor(entry: TimeEntry, zone: string, kind: TimeChange['action'], submit: (change: TimeChange) => void, cancel: () => void, deadline?: string) {
  const form = el('form', { className: 'duty-form' })
  const stop = kind === 'STOP'
  const report = kind === 'REPORT'
  const last = entry.history.slice().reverse().find(h => h.kind === 'REPORT')
  const start = el('input')
  const end = el('input')
  const absent = el('input')
  const reason = el('textarea')
  reason.required = true
  reason.rows = 3
  reason.maxLength = 500
  const error = text('')
  error.setAttribute('role', 'alert')
  const save = el('button', { text: submitLabel[kind] })
  save.type = 'submit'
  form.append(el('strong', { text: actions[kind] + ' · ' + entry.name }))
  if (stop) {
    if (deadline) form.append(text(deadline))
    form.append(text('Доступ по всем текущим назначениям этого сотрудника в заведении прекратится на всех устройствах. Если ранний доступ к следующей смене уже открыт, он тоже прекратится. Остальные смены сохранятся. Изменения табеля его не вернут. Касса, открытые заказы и личный кабинет сохранятся.'))
  } else {
    start.type = end.type = 'datetime-local'
    start.step = end.step = 'any'
    start.required = end.required = true
    start.value = localTime(entry.actualStart ?? entry.planStart, zone)
    end.value = localTime(entry.actualEnd ?? entry.planEnd, zone)
    absent.type = 'checkbox'
    const toggle = () => { start.disabled = end.disabled = absent.checked }
    if (report) form.append(text('Укажите время фактической работы, включая подготовку и завершение обслуживания. Владелец и руководители увидят сообщение в истории.'))
    else {
      if (kind === 'RESOLVE' && last?.start && last.end) {
        const from = last.start
        const to = last.end
        form.append(action('Взять время сотрудника', () => {
          start.value = localTime(from, zone)
          end.value = localTime(to, zone)
          error.textContent = ''
          absent.checked = false
          toggle()
        }))
      }
      absent.onchange = toggle
      form.append(append(el('label', { className: 'duty-check' }), absent, el('span', { text: 'Невыход' })))
    }
    form.append(append(el('div', { className: 'duty-fields' }),
      append(el('label', { text: 'Фактическое начало работы' }), start), append(el('label', { text: 'Фактическое окончание работы' }), end)),
      text('Время заведения · ' + zone + '. Изменения сохранятся в истории. График и доступ останутся прежними.'))
  }
  form.append(append(el('label', { text: report ? 'Что нужно исправить' : 'Причина' }), reason), error,
    append(el('div', { className: 'duty-actions' }), action('Отмена', cancel), save))
  form.oninput = () => { error.textContent = '' }
  form.onsubmit = e => {
    e.preventDefault()
    if (!reason.value.trim()) { error.textContent = 'Добавьте пояснение.'; reason.focus(); return }
    if (!stop && !absent.checked && end.value <= start.value) {
      error.textContent = 'Окончание работы должно быть позже начала. Для ночной смены укажите следующую дату.'
      end.focus()
      return
    }
    form.closest('dialog')?.querySelector('form[data-sending]')?.removeAttribute('data-sending')
    form.dataset.sending = ''
    submit({ action: kind, shiftId: entry.shiftId, version: entry.version, reason: reason.value.trim(),
      ...stop ? {} : absent.checked ? { absent: true } : { actualStart: start.value, actualEnd: end.value } })
  }
  return form
}

function offPlan(d: DutyDetails, userId: number, submit: (change: DutyChange) => void) {
  const area = el('details', { className: 'duty-facts' })
  const form = el('form', { className: 'duty-form' })
  const target = el('select')
  target.setAttribute('aria-label', 'Для кого')
  target.add(new Option('Для себя', String(userId)))
  if (d.canApprove) {
    for (const member of d.team) {
      if (member.userId !== userId) target.add(new Option(member.name, String(member.userId)))
    }
    form.append(target)
  }
  const start = el('input')
  const end = el('input')
  start.type = end.type = 'datetime-local'
  start.step = end.step = 'any'
  const reason = el('textarea')
  start.required = end.required = reason.required = true
  reason.rows = 2
  reason.maxLength = 500
  const error = text('')
  error.setAttribute('role', 'alert')
  const save = el('button')
  save.type = 'submit'
  const update = () => { save.textContent = Number(target.value) === userId ? 'Отправить на рассмотрение' : 'Подтвердить часы сотрудника' }
  target.onchange = update
  update()
  form.append(text('Только для работы без назначения в графике. Доступ к работе не откроется.'),
    append(el('div', { className: 'duty-fields' }), append(el('label', { text: 'Фактическое начало работы' }), start), append(el('label', { text: 'Фактическое окончание работы' }), end)),
    append(el('label', { text: 'Причина' }), reason), error, save)
  form.oninput = () => { error.textContent = '' }
  form.onsubmit = e => {
    e.preventDefault()
    if (!reason.value.trim()) { error.textContent = 'Добавьте пояснение.'; return }
    if (end.value <= start.value) { error.textContent = 'Окончание работы должно быть позже начала.'; return }
    form.closest('dialog')?.querySelector('form[data-sending]')?.removeAttribute('data-sending')
    form.dataset.sending = ''
    submit({ action: 'OFF_PLAN', userId: Number(target.value), version: d.version,
      actualStart: start.value, actualEnd: end.value, reason: reason.value.trim() })
  }
  area.append(el('summary', { text: 'Учесть работу без назначения' }), form)
  return area
}

function telegramSetting(enabled: boolean, version: string, owner: boolean, submit: (change: DutyChange) => void) {
  const panel = el('details', { className: 'duty-facts' })
  panel.append(el('summary', { text: 'Уведомления в Telegram · ' + (enabled ? 'Включены' : 'Выключены') }),
    text('Бот сможет писать вам лично об изменениях графика, табеля и решениях по расхождениям, в том числе вне смены.'))
  if (owner) panel.append(text('Также о спорах и об ожидающих заказах или вызовах, когда некому работать по данным о доступе.'))
  panel.append(text('Настройка действует только для вас в этом заведении. Уведомления в приложении останутся.'),
    action(enabled ? 'Выключить личные сообщения' : 'Разрешить личные сообщения', () =>
      submit({ action: 'NOTIFY', enabled: !enabled, version })))
  return panel
}

export function shiftAccess(d: DutyDetails, target: ShiftTarget, entry: TimeEntry, submit: (change: TimeChange) => void, openLedger: () => void) {
  const details = el('div', { className: 'duty-shift-access' })
  const member = d.team.find(m => m.userId === target.userId)
  const deadline = new Date(Date.parse(entry.planEnd) + d.afterMinutes * 60000).toISOString()
  const end = 'По этой смене доступ до ' + dutyTime(deadline, d.zone) + '.'
  details.append(el('strong', { text: entry.name }), text('План · ' + span(entry.planStart, entry.planEnd, d.zone)),
    text('Время заведения · ' + d.zone))
  if (d.mode === 'FREE') {
    details.append(text('Свободный режим. Смена не ограничивает время работы. Права определяются ролью.'))
  } else if (entry.stopped || entry.status === 'CANCELED') {
    details.append(text(entry.stopped ? 'Доступ к работе прекращён по этой смене. Часы и касса не изменились.' : 'Смена отменена. Она не даёт доступа к работе.'))
  } else if (member && (member.role === 'OWNER' || member.role === 'MANAGER' && member.policy === 'ALWAYS')) {
    details.append(text('Постоянный доступ по роли, независимо от графика.'))
  } else if (entry.canStop || member?.until) {
    details.append(text(member?.until ? 'Доступ открыт · ' +
      (member.since ? dutyTime(member.since, d.zone) + ' — ' : 'до ') + dutyTime(member.until, d.zone) : end))
  } else if (member) {
    details.append(text(member.policy === 'VIEW' ? 'Сейчас доступен только просмотр.' : 'Рабочий доступ сейчас закрыт.'))
  } else {
    details.append(text('Доступ по роли не проверен. Откройте профиль сотрудника.'))
  }
  if (d.mode === 'SHIFT' && !entry.stopped && entry.lateAssignment) {
    const assigned = entry.history.filter(h => h.kind === 'ASSIGN' && h.start && Date.parse(h.at) >= Date.parse(h.start)).at(-1)
    if (assigned) details.append(text('Назначили ' + dutyTime(assigned.at, d.zone) + '. Смена не даёт доступ задним числом.'))
  }
  if (d.mode === 'SHIFT' && !entry.mine && entry.canStop && !entry.stopped && d.canApprove) {
    const stop = action(actions.STOP, () => {
      const previous = Array.from(details.children)
      let deadlineNote = end
      if (!member?.until) deadlineNote += ' Общий срок по другим сменам не проверен. Сверьте его в профиле сотрудника.'
      else if (Date.parse(member.until) > Date.parse(deadline)) {
        deadlineNote += ' С учётом других смен доступ до ' + dutyTime(member.until, d.zone) + '.'
      }
      const form = editor(entry, d.zone, 'STOP', submit, () => {
        details.replaceChildren(...previous)
        stop.focus()
      }, deadlineNote)
      details.replaceChildren(form)
      form.scrollIntoView({ block: 'nearest' })
    })
    stop.classList.add('duty-stop')
    details.append(stop)
  }
  details.append(action('Смена в табеле', openLedger))
  return details
}

export function timesheet(d: DutyDetails, userId: number, owner: boolean, submit: (change: DutyChange) => void,
  openAccess: (target: ShiftTarget) => void, focus?: LedgerFocus, focusId?: number) {
  const { records, zone, notices } = d
  const intro = text('Время заведения · ' + zone)
  const help = el('details', { className: 'duty-facts' })
  help.append(el('summary', { text: 'Как учитывается время' }),
    text('После смены часы по графику учитываются предварительно. Вход в приложение, время в заведении и запас доступа сами по себе не подтверждают работу.'),
    text('Если работали до или после смены, укажите фактическое время. Можно учесть подготовку и завершение обслуживания.'),
    text('Здесь смены за последние 30 дней и на 14 дней вперёд. Более ранние смены видны, если спор открыт или за последние 30 дней было решение или корректировка.'))
  if (typeof focus !== 'object' && d.mode === 'SHIFT' && d.active && !d.permanent && d.since && d.until) {
    intro.append(el('span', { className: 'duty-window', text: 'Мой доступ к работе · ' + interval(d.since, d.until, zone) }))
  }
  const list = el('div', { className: 'duty-sheets' })
  const controls = el('div', { className: 'duty-controls' })
  const filter = el('select')
  filter.setAttribute('aria-label', 'Показать смены')
  filter.add(new Option('Все смены', 'all'))
  if (d.canApprove) filter.add(new Option('Мои смены', 'own'))
  filter.add(new Option('Без решения · ' + d.openDisputes, 'disputed'))
  filter.add(new Option('С корректировками', 'edited'))
  if (focus === 'disputed') filter.value = 'disputed'
  const order = (r: TimeEntry) => r.status === 'DISPUTED' ? 0 : r.canStop ? 1 : r.status === 'PLANNED' ? 3 : 2
  const ordered = records.slice().sort((a, b) => order(a) - order(b) ||
    (order(a) === 3 ? 1 : -1) * (Date.parse(a.planStart) - Date.parse(b.planStart)))
  const name = el('input')
  name.type = 'search'
  name.placeholder = 'Имя сотрудника'
  name.setAttribute('aria-label', name.placeholder)
  controls.append(filter)
  if (d.canApprove) controls.append(name)
  const news = el('details', { className: 'duty-facts' })
  if (notices.length) {
    news.append(el('summary', { text: 'Изменения графика и табеля' }),
      ...notices.map(n => append(el('div'), el('strong', { text: 'Уведомление от ' + dutyTime(n.at, zone) }), text(n.message))))
  } else news.hidden = true
  const metrics = el('div', { className: 'duty-metrics' })
  const row = (r: TimeEntry) => {
    const item = el('details', { className: 'duty-entry' })
    item.dataset.status = r.status
    const head = el('summary')
    const title = [d.canApprove ? r.name : '', r.unscheduled ? 'Вне графика' : '', status[r.status]].filter(Boolean).join(' · ')
    const plan = r.unscheduled ? '' : span(r.planStart, r.planEnd, zone)
    const actual = r.absent ? 'Невыход' : r.actualStart && r.actualEnd ? span(r.actualStart, r.actualEnd, zone) : ''
    const report = r.history.slice().reverse().find(h => h.kind === 'REPORT')
    const content = el('div', { className: 'duty-entry-body' })
    head.append(el('strong', { text: title }))
    if (r.status === 'CONFIRMED' && actual) {
      head.append(el('strong', { className: 'duty-confirmed', text: actual }))
      if (plan) content.append(text('По графику · ' + plan))
      for (const { label, delta } of differences(r)) content.append(text(label + ' · ' + duration(delta)))
    } else if (plan) {
      head.append(text('По графику · ' + plan))
    }
    if (r.lateAssignment) content.append(text('Смена добавлена после начала. Само назначение не подтверждает отработанные часы.'))
    if (r.status === 'PRELIMINARY') content.append(text('Часы взяты из графика без запаса доступа. Фактическое время пока не подтверждено.'))
    if (actual && r.status === 'DISPUTED') content.append(el('strong', { text: 'Руководитель · ' + actual }))
    if (r.status === 'DISPUTED' && report?.start && report.end) {
      content.append(el('strong', { text: 'Сотрудник · ' + span(report.start, report.end, zone) }), text(report.reason))
    }
    if (r.status === 'DISPUTED' && !r.canResolve) {
      content.append(text(r.resolveBlockedReason || 'Решение принимает владелец или другой независимый руководитель.'))
    }
    if (r.stopped) content.append(text('Доступ к работе прекращён отдельно от табеля.'))
    if (r.firstAction || r.lastAction) {
      const activity = [...new Set([r.firstAction, r.lastAction])].filter(Boolean).map(at => dutyTime(at!, zone))
      content.append(text('Рабочие действия · ' + activity.join(' — ') + '. По этим действиям нельзя определить точное начало и окончание работы.'))
    }
    const trail = el('details', { className: 'duty-facts' })
    trail.append(el('summary', { text: 'История изменений' }))
    trail.ontoggle = () => { if (trail.open && trail.childElementCount === 1) trail.append(history(r, zone)) }
    const tools = el('div', { className: 'duty-actions' })
    const panel = el('div')
    function add(kind: TimeChange['action']) {
      tools.append(action(actions[kind], () => {
        tools.hidden = true
        const form = editor(r, zone, kind, submit, () => { panel.replaceChildren(); tools.hidden = false })
        panel.replaceChildren(form)
        form.scrollIntoView({ block: 'nearest' })
      }))
    }
    if (r.mine && r.canReport) add('REPORT')
    if (!r.mine && r.canCorrect) add('CORRECT')
    if (!r.mine && r.canResolve) add('RESOLVE')
    if (!r.mine && r.canStop) {
      content.append(action('Рабочий доступ', () => openAccess(typeof focus === 'object' ? focus :
        { shiftId: r.shiftId, day: localTime(r.planStart, zone).slice(0, 10) })))
    }
    content.append(trail, tools, panel)
    item.append(head, content)
    item.open = r.shiftId === focusId || typeof focus === 'object' && r.shiftId === focus.shiftId
    return item
  }
  if (typeof focus === 'object') {
    const selected = selectedRecord(d, focus)
    if (!selected) return [text('Запись за ' + dayLabel(focus.day) + ' недоступна. Обновите график и сверьте дату.')]
    intro.textContent = dayLabel(focus.day) + ' · ' + d.zone + ' · одна смена'
    metrics.append(...summary([selected]))
    list.append(row(selected))
    return [intro, metrics, list]
  }
  const render = () => {
    const query = name.value.trim().toLowerCase()
    const selected = ordered.filter(r => r.name.toLowerCase().includes(query) &&
      (filter.value === 'all' || filter.value === 'own' && r.mine || filter.value === 'disputed' && r.status === 'DISPUTED' ||
        filter.value === 'edited' && r.history.some(h => h.kind === 'CORRECT')))
    const scope = !d.canApprove || filter.value === 'own' ? 'Мои часы' : query ? 'Всего по результатам поиска' : 'Итого по команде'
    const days = selected.map(r => localTime(r.planStart, zone).slice(0, 10)).sort()
    const period = days.length ? ' · ' + dayLabel(days[0]) + (days[0] !== days.at(-1) ? ' — ' + dayLabel(days.at(-1)!) : '') : ''
    metrics.replaceChildren(el('strong', { text: scope + period }), ...summary(selected))
    list.replaceChildren(...selected.map(row))
    if (!selected.length) list.append(text('Нет смен по выбранным условиям.'))
  }
  name.oninput = filter.onchange = render
  render()
  const telegram = d.telegramAvailable === true && typeof d.telegramVersion === 'string' && d.telegramVersion.trim()
    ? [telegramSetting(d.telegramEnabled === true, d.telegramVersion, owner, submit)] : []
  return [intro, help, news, ...telegram,
    controls, metrics, offPlan(d, userId, submit), list]
}
