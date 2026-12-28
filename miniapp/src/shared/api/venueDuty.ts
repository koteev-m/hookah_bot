import { requestApi, type RequestDependencies } from './request'
import type { VenueAccessDto } from './venueDtos'

type Policy = 'SHIFT' | 'VIEW' | 'ALWAYS'
type Start = 'OFF' | 'ACTIVE' | 'FREE'

export type Duty = {
  mode: 'FREE' | 'SHIFT'
  canWork: boolean
  canRead: boolean
  active: boolean
  alerts: boolean
  since?: string | null
  until?: string | null
  version: string
  start: Start
  zone?: string | null
  nextStart?: string | null
  nextEnd?: string | null
  permanent?: boolean
  beforeMinutes?: number
  afterMinutes?: number
  openDisputes?: number
  unattended?: boolean
  noticeVersion?: string | null
  latestNotice?: { message: string; at: string } | null
}

export type TimeEntry = {
  shiftId: number
  version: string
  name: string
  mine: boolean
  unscheduled?: boolean
  originalStart: string
  originalEnd: string
  planStart: string
  planEnd: string
  status: 'PLANNED' | 'PRELIMINARY' | 'CONFIRMED' | 'DISPUTED' | 'CANCELED'
  actualStart?: string | null
  actualEnd?: string | null
  absent: boolean
  stopped: boolean
  canStop: boolean
  canReport: boolean
  canCorrect: boolean
  canResolve: boolean
  lateAssignment?: boolean
  resolveBlockedReason?: string | null
  firstAction?: string | null
  lastAction?: string | null
  history: {
    kind: 'ASSIGN' | 'CHANGE' | 'CANCEL' | 'REPORT' | 'CORRECT' | 'RESOLVE' | 'STOP'
    actor: string
    at: string
    reason: string
    start?: string | null
    end?: string | null
    previousStart?: string | null
    previousEnd?: string | null
    previousAbsent?: boolean
    absent: boolean
  }[]
}

export type DutyDetails = Duty & {
  name: string
  zone: string
  beforeMinutes: number
  afterMinutes: number
  modePreview?: {
    mode: Duty['mode']
    version: string
    losingAccess: number
    people: {
      userId: number
      name: string
      role: VenueAccessDto['role']
      policy: Policy
      linked: boolean
      before: 'WORK' | 'VIEW' | 'OFF'
      after: 'WORK' | 'VIEW' | 'OFF'
      alertsBefore: boolean
      alertsAfter: boolean
      nextStart?: string | null
      until?: string | null
    }[]
  } | null
  canApprove: boolean
  scheduleEnabled?: boolean
  hasAssignments?: boolean
  telegramAvailable?: boolean
  telegramEnabled?: boolean
  telegramVersion?: string
  day: string
  openDisputes: number
  records: TimeEntry[]
  notices: { message: string; at: string }[]
  team: {
    userId: number
    name: string
    role: 'OWNER' | 'MANAGER' | 'STAFF'
    policy: Policy
    since?: string | null
    nextStart?: string | null
    nextEnd?: string | null
    until?: string | null
    version: string
  }[]
}

export type TimeChange = {
  action: 'CORRECT' | 'REPORT' | 'RESOLVE' | 'STOP'
  shiftId: number
  version: string
  reason: string
  actualStart?: string
  actualEnd?: string
  absent?: boolean
}

export type DutyChange = TimeChange
  | { action: 'NOTIFY'; version: string; enabled: boolean }
  | { action: 'OFF_PLAN'; version: string; userId: number; actualStart: string; actualEnd: string; reason: string }
  | { action: 'MODE'; previewVersion: string; version: string; mode: Duty['mode'] }
  | { action: 'BUFFER'; version: string; beforeMinutes: number; afterMinutes: number }
  | { action: 'POLICY'; version: string; policy: Policy; userId: number }

export function isShiftManager(access: VenueAccessDto) {
  return access.role === 'MANAGER' && access.duty?.mode === 'SHIFT'
}

export function dutyKey(duty?: Duty | null) {
  return duty ? JSON.stringify([duty.mode, duty.version, duty.canRead, duty.canWork, duty.active, duty.alerts, duty.since, duty.until]) : ''
}

export function dutyStatus(duty: Duty) {
  if (duty.permanent) return 'Доступ по роли'
  if (duty.active && duty.until && duty.zone) return 'Доступ до ' + dutyTime(duty.until, duty.zone)
  if (duty.canWork) return 'Доступ по роли'
  if (duty.nextStart && duty.zone && duty.beforeMinutes != null) {
    const from = new Date(Date.parse(duty.nextStart) - duty.beforeMinutes * 60000).toISOString()
    return (duty.canRead ? 'Только просмотр' : 'Вне смены') + ' · Работа с ' + dutyTime(from, duty.zone)
  }
  return duty.canRead ? 'Вне смены · Только просмотр' : 'Вне смены'
}

let displayClock: Intl.DateTimeFormat | undefined
export function dutyTime(value: string, zone: string) {
  if (displayClock?.resolvedOptions().timeZone !== zone) displayClock = new Intl.DateTimeFormat('ru-RU', {
    timeZone: zone, day: 'numeric', month: 'short', hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
  })
  return displayClock.format(new Date(value))
}

export function dutyPlan(duty: Duty) {
  if (!duty.nextStart || !duty.nextEnd || !duty.zone) return ''
  return [dutyTime(duty.nextStart, duty.zone), dutyTime(duty.nextEnd, duty.zone)].join(' — ')
}

export function dutyWindow(d: Duty) {
  if (d.mode !== 'SHIFT' || d.permanent || !d.zone || !d.nextStart || !d.nextEnd ||
    d.beforeMinutes == null || d.afterMinutes == null) return ''
  const from = d.since ?? new Date(Date.parse(d.nextStart) - d.beforeMinutes * 60000).toISOString()
  const to = d.until ?? new Date(Date.parse(d.nextEnd) + d.afterMinutes * 60000).toISOString()
  return dutyTime(from, d.zone) + ' — ' + dutyTime(to, d.zone)
}

export function venueDuty(backendUrl: string, venueId: number, deps: RequestDependencies, signal: AbortSignal, change?: DutyChange) {
  return requestApi<DutyDetails>(backendUrl, `/api/venue/${venueId}/duty`, change ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change), signal
  } : { signal, cache: 'no-store' }, deps)
}
