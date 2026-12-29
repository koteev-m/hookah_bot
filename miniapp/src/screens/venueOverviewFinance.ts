import type { FinancialKpis, KpiValue, VenueKpiSnapshot } from '../shared/api/venueStatsApi'
import { calendarDateAt, exactMoney, shiftCalendarDate, validCalendarDate } from '../shared/ui/venueStatsFormat'

const fields = ['operatorConfirmed', 'accrued', 'sales', 'unpaid', 'cash', 'card', 'transfer'] as const
const closedBasis = 'SHIFT_CLOSED_AT_FROZEN_REPORT'
const openBasis = 'CURRENT_OPEN_SHIFT_PROVISIONAL'
const standardLimits = new Set(['RECORDED_DOMAIN_FACTS_ONLY', 'STATE_BREAKDOWNS_ARE_SNAPSHOT_NOT_TRANSITIONS',
  'CLOSED_SHIFTS_NOT_CALENDAR_CASH_FLOW', 'VOID_PAYMENT_NOT_REFUND', 'SEATINGS_NOT_UNIQUE_PEOPLE'])

type Values = Record<(typeof fields)[number], bigint>
export type Totals = Values & { currency: string; reports: number }
export type Week = { from: string; timezone: string; totals: Totals }
export type Comparison = { current: Week; previous: Week; days: { date: string; paid: bigint; prior: bigint; delta: bigint }[]; largest: number }

export function monday(date: string) {
  return shiftCalendarDate(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7))
}

export function weekDate(value: string): boolean {
  return validCalendarDate(value) && value >= '1000-01-08' && value < '9999-12-25' && monday(value) === value
}

export function money(amount: bigint, currency: string): string {
  const formatted = exactMoney(String(amount), currency)
  return currency === 'RUB' ? formatted.replace(/(,00)?\s*RUB$/, '\u00a0₽') : formatted
}

const abs = (n: bigint) => n < 0n ? -n : n
export function changePercent(current: bigint, previous: bigint): string | null {
  if (previous === 0n) return null
  const delta = current - previous
  if (!delta) return '0 %'
  const tenths = (abs(delta) * 1000n + previous / 2n) / previous
  const magnitude = tenths === 0n ? '<0,1' : String(tenths / 10n) + (tenths % 10n ? `,${tenths % 10n}` : '')
  return `${delta < 0n ? '−' : '+'}${magnitude} %`
}

function metric(kpi: KpiValue | undefined, basis: string, unit: string, samples?: number): bigint | null {
  if (!kpi || kpi.basis !== basis || kpi.unit !== unit || kpi.availability !== 'AVAILABLE' ||
      kpi.coverage !== 'COMPLETE_RECORDED_SOURCE' || kpi.unknown !== 0 || !Number.isSafeInteger(kpi.samples) ||
      (samples != null && kpi.samples !== samples) || typeof kpi.value !== 'string' || !/^\d+$/.test(kpi.value)) return null
  return BigInt(kpi.value)
}

function totals(group: FinancialKpis, basis: string): Totals | null {
  const reports = group?.metrics?.operatorConfirmed?.samples
  if (!reports || reports < 0 || typeof group.currency !== 'string' || exactMoney('0', group.currency) === 'Недостаточно данных') return null
  const result = {} as Values
  for (const key of fields) {
    const value = metric(group.metrics[key], basis, key === 'sales' ? 'COUNT' : 'MINOR_UNITS', reports)
    if (value == null) return null
    result[key] = value
  }
  if (result.cash + result.card + result.transfer !== result.operatorConfirmed) return null
  return { ...result, currency: group.currency, reports }
}

// The API groups all reports in the requested interval by ISO currency. An empty list
// means no shifts only when the authoritative report count confirms it.
export function summary(data: VenueKpiSnapshot, open = false): Totals[] | null {
  const basis = open ? openBasis : closedBasis
  const count = data.metrics[open ? 'finance.openReportCoverage' : 'finance.closedReports']
  const reports = metric(count, basis, 'COUNT')
  if (reports == null || reports !== BigInt(count.samples)) return null
  if (open && metric(data.metrics['finance.openShifts'], basis, 'COUNT') !== reports) return null
  const rows: Totals[] = []
  for (const group of open ? data.openShiftFinances : data.closedShiftFinances) {
    const row = totals(group, basis)
    if (!row || rows.some(existing => existing.currency === row.currency)) return null
    rows.push(row)
  }
  return rows.reduce((n, row) => n + row.reports, 0) === count.samples ? rows : null
}

export function limited(data: VenueKpiSnapshot, open = false) {
  const groups = open ? data.openShiftFinances : data.closedShiftFinances
  return data.limitations.some(key => !standardLimits.has(key)) ||
    groups.some(group => Object.values(group?.metrics ?? {}).some(value => value?.availability === 'PARTIAL' || value?.unknown > 0))
}

function fullInterval(data: VenueKpiSnapshot, from: string, length: number) {
  const { timezone } = data.period
  if (limited(data) || Date.parse(data.asOf) < Date.parse(data.period.to) ||
      calendarDateAt(data.period.from, timezone) !== from ||
      calendarDateAt(data.period.to, timezone) !== shiftCalendarDate(from, length)) return null
  const rows = summary(data)
  return rows?.length === 1 && rows[0].reports >= length ? rows[0] : null
}

export function fullWeek(data: VenueKpiSnapshot): Week | null {
  const timezone = data.period.timezone
  const from = calendarDateAt(data.period.from, timezone)
  const row = weekDate(from) && fullInterval(data, from, 7)
  return row ? { timezone, from, totals: row } : null
}

export function sameTotals(left: Totals, right: Totals) {
  return left.reports === right.reports && left.currency === right.currency && fields.every(key => left[key] === right[key])
}

function addDays(days: Totals[]): Totals {
  return days.reduce((sum, day) => {
    const result = { ...sum, reports: sum.reports + day.reports }
    for (const key of fields) result[key] += day[key]
    return result
  })
}

// No per-shift identifiers or timestamps in closedShiftFinances. Request at most two
// local dates concurrently, stop at the first gap and reconcile both complete weeks.
export async function compareDays(
  current: Week, previous: Week, read: (date: string) => Promise<VenueKpiSnapshot>
): Promise<Comparison | null> {
  if (previous.from !== shiftCalendarDate(current.from, -7) || previous.timezone !== current.timezone ||
      previous.totals.currency !== current.totals.currency) return null
  const rows: Totals[][] = [[], []]
  const days: Comparison['days'] = []
  let largest = 0
  for (let index = 0; index < 7; index++) {
    const date = shiftCalendarDate(current.from, index)
    const dates = [date, shiftCalendarDate(date, -7)]
    // A temporary error on one date must not mask an access denial on the other.
    const pair = await Promise.allSettled(dates.map(day => read(day)))
    for (const [side, result] of pair.entries()) {
      if (result.status === 'rejected') throw result.reason
      const snapshot = result.value
      if (snapshot.period.timezone !== current.timezone) return null
      const row = fullInterval(snapshot, dates[side], 1)
      if (!row || row.currency !== current.totals.currency) return null
      rows[side].push(row)
    }
    const paid = rows[0][index].operatorConfirmed
    const prior = rows[1][index].operatorConfirmed
    days.push({ date, paid, prior, delta: paid - prior })
    if (abs(paid - prior) > abs(days[largest].delta)) largest = index
  }
  if (!sameTotals(addDays(rows[0]), current.totals) || !sameTotals(addDays(rows[1]), previous.totals)) return null
  return { current, previous, days, largest }
}
