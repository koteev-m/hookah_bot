import './venueOverview.css'
import { clearSession, getAccessToken } from '../shared/api/auth'
import { captureStaffSurface } from '../shared/api/staffSession'
import type { VenueAccessDto } from '../shared/api/venueDtos'
import { venueGetStatsV1, type VenueKpiSnapshot } from '../shared/api/venueStatsApi'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'
import { calendarDateAt, exactCount, shiftCalendarDate as offset } from '../shared/ui/venueStatsFormat'
import {
  changePercent, compareDays, fullWeek, limited, monday, money, sameTotals, summary, weekDate,
  type Comparison, type Totals, type Week
} from './venueOverviewFinance'

type Options = {
  root: HTMLDivElement
  backendUrl: string
  isDebug: boolean
  venueId: number
  access: VenueAccessDto
  query: URLSearchParams
  aside: HTMLElement
  onQuery: (query: URLSearchParams) => void
  onStats: (query: URLSearchParams) => void
  onAccessLost: () => void
}

type Report = { data: VenueKpiSnapshot; period: string; today: string; ready?: boolean; comparison?: Comparison; warning?: string }
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const weekday = ['В понедельник', 'Во вторник', 'В среду', 'В четверг', 'В пятницу', 'В субботу', 'В воскресенье']
const note = (text: string) => el('p', { className: 'ov-note', text })
const block = (name: string) => el('div', { className: 'ov-' + name })

function button(text: string, action: () => void, className = 'ov-action') {
  const node = el('button', { className, text })
  node.type = 'button'
  node.onclick = action
  return node
}

function dateLabel(date: string, year = false) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'short', year: year ? 'numeric' : undefined, timeZone: 'UTC'
  }).format(new Date(`${date}T00:00:00Z`))
}

function weekLabel(from: string, year = false) {
  const end = offset(from, 6)
  return from.slice(0, 7) === end.slice(0, 7)
    ? `${+from.slice(-2)}–${dateLabel(end, year)}`
    : `${dateLabel(from, year && from.slice(0, 4) !== end.slice(0, 4))} – ${dateLabel(end, year)}`
}

function periodPicker({ period, today }: Report, select: (value: string) => void) {
  const picker = el('select', { className: 'ov-period' })
  picker.setAttribute('aria-label', 'Период обзора')
  picker.add(new Option(`Сегодня · ${dateLabel(today)}`, 'today'))
  picker.add(new Option(`С ${dateLabel(monday(today))} по сегодня`, 'week'))
  picker.add(new Option('Открытая смена', 'current'))
  const weeks = new Set(Array.from({ length: 8 }, (_, index) => offset(monday(today), -7 * (index + 1))))
  if (weekDate(period)) weeks.add(period)
  for (const date of weeks) picker.add(new Option(weekLabel(date, date.slice(0, 4) !== today.slice(0, 4)), date))
  picker.value = period
  picker.onchange = () => select(picker.value)
  return picker
}

function pair(key: string, value: string) {
  return append(block('row'), el('span', { text: key }), el('strong', { text: value }))
}

function panel(title: string) {
  return append(el('section', { className: 'ov-panel' }), el('h3', { text: title }))
}

const labels = { operatorConfirmed: 'Получено по учёту', accrued: 'Сумма продаж', sales: 'Продаж' } as const
function cards(row: Totals, previous: Totals | undefined, showDetails: () => void) {
  const group = block('cards')
  for (const key of Object.keys(labels) as Array<keyof typeof labels>) {
    const render = (value: bigint) => key === 'sales' ? exactCount(String(value)) : money(value, row.currency)
    const card = button('', showDetails, 'ov-card')
    card.dataset.kpi = key
    append(card, el('span', { className: 'ov-title', text: labels[key] }), el('strong', { text: render(row[key]) }))
    if (previous) {
      const change = el('span', { className: 'ov-change' })
      const percent = changePercent(row[key], previous[key])
      if (percent) change.append(el('b', { className: row[key] < previous[key] ? 'ov-lower' : '', text: percent }))
      change.append(el('span', { text: `${render(previous[key])} ранее` }))
      card.append(change)
    }
    group.append(card)
  }
  return group
}

function proportion(value: bigint, total: bigint) {
  return total === 0n ? '0%' : `${Number(value * 10000n / total) / 100}%`
}

function payments(row: Totals, open: boolean) {
  const node = panel('Получено по учёту')
  node.tabIndex = -1
  const meter = block('meter')
  meter.setAttribute('aria-hidden', 'true')
  if (row.operatorConfirmed > 0n) node.append(meter)
  for (const [key, name] of [['card', 'Картой'], ['cash', 'Наличными'], ['transfer', 'Переводом']] as const) {
    const segment = el('i', { className: `ov-method-${key}` })
    segment.style.width = proportion(row[key], row.operatorConfirmed)
    meter.append(segment)
    const item = pair(name, money(row[key], row.currency))
    item.classList.add(segment.className)
    node.append(item)
  }
  node.append(note('Записи сотрудников. Банковской сверки нет.'))
  const details = el('details', { className: 'ov-breakdown' })
  append(details, el('summary', { text: 'Продажи и остаток' }),
    pair(labels.accrued, money(row.accrued, row.currency)), pair(labels.sales, exactCount(String(row.sales))),
    pair(labels.operatorConfirmed, money(row.operatorConfirmed, row.currency)),
    pair(open ? 'Не оплачено сейчас' : 'Остаток при закрытии', money(row.unpaid, row.currency)),
    note(open ? 'До закрытия смены итог может измениться.' : 'Продажи учтены после скидок и подарков. Остаток при закрытии не означает текущий долг гостя.'))
  node.append(details)
  return { node, show: () => {
    details.open = true
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'center' })
  } }
}

function contribution(comparison: Comparison, index: number, go?: () => void) {
  const { current, previous, days } = comparison
  const { date, paid, prior, delta } = days[index]
  const total = current.totals.operatorConfirmed - previous.totals.operatorConfirmed
  const { currency } = current.totals
  const signed = (value: bigint) => (value > 0n ? '+' : '') + money(value, currency)
  if (!go) {
    const card = panel('Вклад дня в итог недели')
    card.classList.add('ov-detail')
    return append(card, el('strong', { text: signed(delta) }),
      note(`${weekdays[index]}, ${dateLabel(date)} · ${money(paid, currency)} против ${money(prior, currency)} за ${dateLabel(offset(date, -7))}`),
      pair('Другие шесть дней', signed(total - delta)), pair('За неделю', signed(total)),
      note('Это вклад дня. По оплатам нельзя установить причину изменения спроса.'))
  }
  if (days.every(day => day.delta === 0n)) return note('Суммы оплат совпали по всем семи дням.')
  const lead = total === 0n ? 'За неделю сумма оплат не изменилась.'
    : `За неделю поступления ${total > 0n ? 'выросли' : 'снизились'} на ${money(total < 0n ? -total : total, currency)}.`
  return append(button('', go, 'ov-insight'), el('strong', { text: lead }), document.createTextNode(
    ` ${weekday[index]} ${signed(delta)}, за остальные дни вместе ${signed(total - delta)}.`))
}

function chart(comparison: Comparison, index: number, go: (date: string) => void) {
  const { current, previous, days } = comparison
  const { currency } = current.totals
  const max = days.flatMap(day => [day.paid, day.prior]).reduce((a, b) => a > b ? a : b)
  const node = panel('Оплаты · по дате закрытия')
  const legend = block('legend')
  const columns = block('chart')
  const thousands = currency === 'RUB' && max >= 100000n &&
    days.every(day => day.paid % 100000n === 0n && day.prior % 100000n === 0n)
  append(legend, el('span', { text: weekLabel(current.from) }), el('span', { text: weekLabel(previous.from) }),
    el('span', { text: thousands ? 'тыс. ₽' : currency }))
  days.forEach(({ date, paid, prior }, i) => {
    const label = `${weekdays[i]} ${+date.slice(-2)}`
    const col = button('', () => go(date), 'ov-day')
    const value = money(paid, currency)
    col.setAttribute('aria-label', `${label}, ${value}, ранее ${money(prior, currency)}`)
    if (i === index) col.dataset.selected = 'true'
    const plot = el('span', { className: 'ov-plot' })
    for (const amount of [prior, paid]) {
      const bar = el('i')
      bar.style.height = proportion(amount, max)
      plot.append(bar)
    }
    const amount = thousands ? String(paid / 100000n) : value.replace(currency, '').replace('₽', '').trim()
    append(col, el('strong', { text: amount }), plot, el('span', { text: label }))
    columns.append(col)
  })
  return append(node, legend, columns, note('Выберите день для сравнения с предыдущей неделей.'))
}

function show(report: Report, options: Options, refresh: () => void) {
  const { data, period, comparison, warning } = report
  const { query, onQuery, onStats, aside } = options
  const open = period === 'current'
  const { timezone } = data.period
  const rows = summary(data, open)
  const day = comparison?.days.findIndex(row => row.date === query.get('day')) ?? -1
  const detail = day >= 0
  const selected = detail ? day : comparison?.largest ?? 0
  const go = (value: string, days = false, date?: string) => {
    const next = new URLSearchParams({ period: value })
    if (days) next.set('compare', 'days')
    if (date) next.set('day', date)
    onQuery(next)
  }
  const chooseDay = (date: string) => go(period, true, date)
  const wrapper = el('div', { className: 'venue-overview' })
  const heading = block('heading')
  const title = el('div')
  const zone = timezone === 'Europe/Moscow' ? 'МСК' : timezone
  const caption = open ? 'Открытая смена · предварительные данные' : 'Закрытые смены · по дате закрытия'
  if (detail && comparison) {
    wrapper.append(button('← Назад · Обзор', () => go(period, true), 'ov-back'))
    append(title, el('h2', { text: `Оплаты · ${dateLabel(comparison.days[day].date)}` }),
      note(`${weekLabel(period)} против ${weekLabel(comparison.previous.from, true)} · ${zone}`))
  } else append(title, el('h2', { text: 'Обзор' }), note(`${caption} · ${zone}`))
  append(heading, title, periodPicker(report, value => go(value)))
  const grid = block('grid')
  const body = block('body')
  wrapper.append(heading)
  if (warning) wrapper.append(note(warning))
  if (!detail && comparison && query.has('day')) wrapper.append(note('День не входит в выбранную неделю. Выберите день на графике.'))
  if (data.limitations.includes('VENUE_TIMEZONE_FALLBACK')) wrapper.append(note('Сервер использует резервный часовой пояс. Уточните город заведения.'))
  if (rows == null) {
    const incomplete = panel('Данные неполные')
    incomplete.append(note('Не все отчёты удалось учесть. Итог и сравнение скрыты. Проверьте доступные данные в статистике.'))
    const coverage = data.metrics[open ? 'finance.openReportCoverage' : 'finance.closedReports']
    if (coverage?.availability === 'PARTIAL' && Number.isSafeInteger(coverage.samples) && Number.isSafeInteger(coverage.unknown) &&
        coverage.unknown > 0 && coverage.unknown <= coverage.samples) {
      incomplete.append(pair('Отчётов с неполными данными', `${coverage.unknown} из ${coverage.samples}`))
    }
    wrapper.append(incomplete)
  } else if (!rows.length) {
    const empty = panel(open ? 'Нет открытой смены' : 'Нет закрытых смен за период')
    empty.append(note(open ? 'Смену откроет первый заказ или отдельная продажа.' : 'Итог появится здесь после закрытия кассовой смены.'))
    body.append(empty)
  } else if (detail && comparison) {
    body.append(contribution(comparison, day))
  } else {
    if (limited(data, open)) wrapper.append(note('Есть ограничения в данных. Показаны подтверждённые итоги без сравнения. Подробности доступны в статистике.'))
    if (rows.length > 1) wrapper.append(note('Итоги по валютам показаны отдельно. Сравнение доступно для одной валюты.'))
    for (const row of rows) {
      const methods = payments(row, open)
      if (rows.length > 1) {
        wrapper.append(el('h3', { text: row.currency }))
        methods.node.prepend(el('b', { text: row.currency }))
      }
      wrapper.append(cards(row, comparison?.previous.totals, methods.show))
      body.append(methods.node)
    }
    if (comparison) {
      wrapper.append(contribution(comparison, selected, () => chooseDay(comparison.days[selected].date)))
    } else if (report.ready) {
      wrapper.append(button('Сравнить по дням', () => go(period, true), 'ov-insight'))
    } else if (rows.length === 1 && !open && !warning && !limited(data)) {
      wrapper.append(note('Для сравнения нужны две завершённые недели с отчётами за каждый день в одной валюте.'))
    }
  }
  if (comparison) body.insertBefore(chart(comparison, selected, chooseDay), detail ? null : body.firstChild)
  const current = summary(data, true)
  if (!open && current?.length) body.append(button('Открытая смена · предварительные данные', () => go('current')))
  else if (!open && !current) body.append(note('Данные открытой смены неполные. Она не включена в итоги закрытых смен.'))
  const when = new Intl.DateTimeFormat('ru-RU', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' })
  const methods = el('details', { className: 'ov-breakdown' })
  if (!open) {
    const from = calendarDateAt(data.period.from, timezone)
    const last = offset(calendarDateAt(data.period.to, timezone), -1)
    const dates = from === last ? dateLabel(from, true) : `${dateLabel(from, true)} – ${dateLabel(last, true)}`
    methods.append(note(`По датам закрытия · ${dates}.`))
  }
  methods.prepend(el('summary', { text: 'Как считали' }))
  append(methods,
    note(`Данные на ${when.format(new Date(data.asOf))} · ${timezone}.`),
    note(open ? (data.openShiftOpenedAt ? `С открытия смены ${when.format(new Date(data.openShiftOpenedAt))}.` : 'Время открытия смены неизвестно.')
      : 'Смена относится ко дню закрытия по времени заведения. Открытая касса не входит в итог. Суммы оплат отражают записи сотрудников.'),
    note('Учитываются сохранённые отчёты. По оплатам нельзя судить о прибыли или причинах изменения спроса.'))
  const links = block('links')
  const details = new URLSearchParams()
  if (open) details.set('period', 'current')
  else {
    const single = comparison && detail ? comparison.days[day].date : null
    details.set('from', single ?? calendarDateAt(data.period.from, timezone))
    details.set('to', single ?? offset(calendarDateAt(data.period.to, timezone), -1))
  }
  append(links, button('Подробная статистика', () => onStats(details)), button('Обновить', refresh))
  append(body, methods, links)
  append(grid, aside, body)
  if (detail) grid.classList.add('ov-day-view')
  wrapper.append(grid)
  return wrapper
}

// Reuse daily data only in the same short-lived access context. Each navigation
// still revalidates server access, timezone and both weekly totals.
const recent = new WeakMap<VenueAccessDto, { actor: number | null; expires: number; comparison: Comparison }>()
const matches = (a: Week, b: Week) => a.from === b.from && a.timezone === b.timezone && sameTotals(a.totals, b.totals)
type Read = (date: string, length?: number) => Promise<VenueKpiSnapshot>

async function loadReport(query: URLSearchParams, read: Read, access: VenueAccessDto, actor: number | null): Promise<Report> {
  const requested = query.get('period') ?? ''
  const explicit = weekDate(requested)
  // The device date only seeds the first request. The server determines local today.
  const seed = explicit ? requested : new Date().toISOString().slice(0, 10)
  const initial = await read(seed, explicit ? 7 : 1)
  const { timezone } = initial.period
  const today = calendarDateAt(initial.asOf, timezone)
  const start = monday(today)
  const lastWeek = offset(start, -7)
  if (requested === 'current') return { data: initial, period: requested, today }
  const range = async (from: string, length = 1) => {
    const result = from === seed && length === (explicit ? 7 : 1) ? initial : await read(from, length)
    if (result.period.timezone !== timezone || calendarDateAt(result.asOf, timezone) !== today) throw new Error('Period changed')
    return result
  }
  const thisWeek = () => range(start, (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7 + 1)
  if (requested === 'today') return { data: await range(today), period: requested, today }
  if (requested === 'week') return { data: await thisWeek(), period: requested, today }
  const valid = explicit && requested <= lastWeek
  const period = valid ? requested : lastWeek
  const data = await range(period, 7)
  if (!requested && summary(data)?.length === 0) {
    const day = await range(today)
    if (summary(day)?.length !== 0) return { data: day, period: 'today', today }
    if (today !== start) {
      const week = await thisWeek()
      if (summary(week)?.length !== 0) return { data: week, period: 'week', today }
    }
  }
  const report: Report = { data, period, today }
  if (requested && !valid) return { ...report, warning: 'Период недоступен. Показана последняя завершённая неделя.' }
  const current = fullWeek(data)
  const compare = query.get('compare') === 'days'
  if (!current) return report
  try {
    const previous = fullWeek(await range(offset(period, -7), 7))
    if (!previous || previous.totals.currency !== current.totals.currency) return report
    if (!compare) return { ...report, ready: true }
    const cache = recent.get(access)
    if (cache && cache.actor === actor && cache.expires > Date.now() &&
        matches(cache.comparison.current, current) && matches(cache.comparison.previous, previous)) {
      return { ...report, comparison: cache.comparison }
    }
    const comparison = await compareDays(current, previous, date => range(date))
    if (!comparison) return { ...report, warning: 'Не удалось сверить все дни с недельными итогами. Показана сводка без сравнения.' }
    recent.set(access, { actor, expires: Date.now() + 120000, comparison })
    return { ...report, comparison }
  } catch {
    return { ...report, warning: 'Не удалось загрузить сравнение. Показаны итоги выбранной недели. Попробуйте обновить данные.' }
  }
}

export function renderVenueOverview(options: Options): () => void {
  const { root, venueId, access, backendUrl, isDebug, query, aside } = options
  if (access.venueId !== venueId || access.role !== 'OWNER') {
    root.replaceChildren(note('Обзор доступен владельцу этого заведения. Проверьте выбранное заведение.'))
    return () => root.replaceChildren()
  }
  const { telegramUserId: actor, webApp } = getTelegramContext()
  const sameSurface = captureStaffSurface()
  let request: AbortController | null = null
  let active = true
  let stopped = false
  const cancel = () => { request?.abort(); request = null }
  const loseAccess = () => {
    if (stopped) return
    stopped = true
    cancel()
    recent.delete(access)
    root.replaceChildren(note('Доступ к обзору изменился. Обновите доступ к заведению.'))
    options.onAccessLost()
  }
  const sameActor = () => {
    if (!sameSurface() || getTelegramContext().telegramUserId !== actor || access.venueId !== venueId || access.role !== 'OWNER') loseAccess()
    return !stopped
  }
  const load = async () => {
    if (!sameActor() || !active || document.hidden) return
    cancel()
    const controller = new AbortController()
    request = controller
    const timeout = window.setTimeout(() => controller.abort(), 30000)
    const status = note(query.get('compare') === 'days' ? 'Сверяем отчёты двух недель…' : 'Загружаем обзор…')
    status.setAttribute('role', 'status')
    const slow = window.setTimeout(() => {
      if (request === controller) status.textContent = 'Отчёты загружаются дольше обычного. Дождитесь ответа или повторите запрос позже.'
    }, 8000)
    root.replaceChildren(status, aside)
    const current = () => request === controller && sameActor()
    const read: Read = async (from, length = 1) => {
      const result = await venueGetStatsV1(backendUrl, {
        venueId, from, to: offset(from, length), section: 'finance'
      }, { isDebug, getAccessToken, clearSession }, controller.signal)
      if (!current() || controller.signal.aborted) throw new Error('Cancelled')
      if (!result.ok) {
        if ([401, 403].includes(result.error.status) || ['UNAUTHORIZED', 'INITDATA_INVALID', 'FORBIDDEN'].includes(result.error.code ?? '')) loseAccess()
        throw new Error('Unavailable')
      }
      return result.data
    }
    try {
      const report = await loadReport(query, read, access, actor)
      if (current()) root.replaceChildren(show(report, options, refresh))
    } catch {
      if (!current()) return
      recent.delete(access)
      const error = panel('Не удалось загрузить обзор')
      error.setAttribute('role', 'alert')
      append(error, note('Проверьте соединение и повторите запрос.'), button('Повторить', refresh))
      root.replaceChildren(error, aside)
    } finally {
      window.clearTimeout(slow)
      window.clearTimeout(timeout)
      if (request === controller) request = null
    }
  }
  const refresh = () => { recent.delete(access); void load() }
  const resume = () => {
    if (!sameActor()) return
    if (document.hidden || !active) {
      cancel()
      recent.delete(access)
      root.replaceChildren(note('Данные скрыты до возвращения в обзор.'))
    } else if (!request) void load()
  }
  const activate = () => { active = true; resume() }
  const deactivate = () => { active = false; resume() }
  document.addEventListener('visibilitychange', resume)
  webApp?.onEvent?.('activated', activate)
  webApp?.onEvent?.('deactivated', deactivate)
  const identityWatch = window.setInterval(sameActor, 1000)
  void load()
  return () => {
    stopped = true
    cancel()
    window.clearInterval(identityWatch)
    document.removeEventListener('visibilitychange', resume)
    webApp?.offEvent?.('activated', activate)
    webApp?.offEvent?.('deactivated', deactivate)
    root.replaceChildren()
  }
}
