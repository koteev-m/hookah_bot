import type { DutyDetails } from '../shared/api/venueDuty'
import type { VenueStaffMemberDto as Member, VenueStaffProfileDto as Profile,
  VenueStaffScheduleListResponse as Schedule } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'

import type { ShiftTarget } from './venueTimesheet'

export type TeamPosition = { target?: ShiftTarget; key: string; query: string; filter: string; profileId?: number }
export const teamRole = { OWNER: 'Владелец', MANAGER: 'Управляющий', STAFF: 'Сотрудник' }

type Person = { member: Member; profile?: Profile; title: string; create: boolean }
type Options = {
  position: TeamPosition
  open: (person: Person) => void
  disputes?: () => void
  mode?: () => void
  invite?: () => void
  self: number
  enabled: boolean
}

export function teamDirectory({ position, open, invite, disputes, mode, self, enabled }: Options) {
  const root = el('section', { className: 'team-directory' })
  const totals = el('div')
  const header = append(el('div', { className: 'team-summary' }), totals)
  const modeLabel = el(mode ? 'button' : 'span')
  if (mode) modeLabel.onclick = mode
  header.append(modeLabel)
  const search = el('input', { className: 'venue-input' })
  search.type = 'search'
  search.placeholder = 'Имя или должность'
  search.setAttribute('aria-label', search.placeholder)
  search.value = position.query
  const filters = el('div', { className: 'team-filters' })
  const list = el('div', { className: 'team-people' })
  const exceptions = el('button', { className: 'button-secondary' })
  exceptions.hidden = true
  if (disputes) exceptions.onclick = disputes
  const bar = append(el('div', { className: 'team-search' }), search)
  if (invite) {
    const button = el('button', { text: 'Пригласить', className: 'button-secondary' })
    button.onclick = invite
    bar.append(button)
  }
  root.append(header, bar, filters, exceptions, list)
  let people: Person[] = []
  let schedule: Schedule | null = null
  let duty: DutyDetails | null = null
  let ready = false
  function paint() {
    list.replaceChildren()
    for (const chip of Array.from(filters.querySelectorAll('button'))) {
      chip.setAttribute('aria-pressed', String(chip.value === position.filter))
    }
    totals.replaceChildren(el('strong', { text: ready ? 'В команде · ' + people.length : 'Проверяем команду…' }))
    modeLabel.hidden = !duty
    if (duty) modeLabel.textContent = (duty.mode === 'SHIFT' ? 'По графику' : 'Свободный режим') + (mode ? ' ›' : '')
    exceptions.hidden = !disputes || !duty?.openDisputes
    exceptions.textContent = 'Без решения · ' + (duty?.openDisputes ?? 0) + ' →'
    if (!ready) return
    const term = position.query.trim().toLocaleLowerCase('ru')
    const rows = (schedule?.shifts ?? []).filter(s => !s.manuallyMarkedActive && s.startsAt && s.endsAt &&
      (s.computedStatus === 'active' || s.computedStatus === 'scheduled'))
      .sort((a, b) => (a.shiftDate + a.startsAt).localeCompare(b.shiftDate + b.startsAt))
    const active = rows.filter(s => s.computedStatus === 'active')
    if (schedule) {
      const ids = new Set(active.map(s => s.staffProfileId))
      totals.append(el('small', { text: 'Сейчас по плану · ' + people.filter(p => p.profile && ids.has(p.profile.id)).length }))
    }
    for (const person of people) {
      const { member, profile, title, create } = person
      const subject = duty?.team.find(p => p.userId === member.userId)
      const working = !!subject && (duty?.mode === 'FREE' || subject.role === 'OWNER' ||
        subject.role === 'MANAGER' && subject.policy === 'ALWAYS' || !!subject.until)
      const now = active.find(s => s.staffProfileId === profile?.id)
      const next = rows.find(s => s.staffProfileId === profile?.id && s.computedStatus === 'scheduled')
      const shift = now ?? next
      const role = teamRole[member.role]
      const name = profile?.displayName ?? member.displayName
      if (![name, role, title, member.displayName, member.username].some(s => s?.toLocaleLowerCase('ru').includes(term))) continue
      if (position.filter === 'active' && !now || position.filter === 'next' && !next ||
          position.filter === 'blocked' && (!subject || working)) continue
      const row = el('button', { className: 'team-person button-secondary' })
      const detail = el('span')
      const sameName = people.some(other => other !== person && (other.profile?.displayName ?? other.member.displayName) === name)
      const who = member.userId === self ? 'Вы' : sameName ? member.username ? '@' + member.username : member.displayName : ''
      detail.append(el('strong', { text: name }), el('small', { text: [...new Set([title, role, who].filter(Boolean))].join(' · ') }))
      const plan = position.filter === 'next' ? next : shift
      const when = !enabled ? 'График отключён' : !profile ? (create ? 'Создать карточку →' : 'Проверить привязку')
        : plan ? (plan === now ? 'Сейчас' : plan.shiftDate === schedule?.venueToday ? 'Сегодня' :
          plan.shiftDate.slice(5).split('-').reverse().join('.')) + ' · ' + plan.startsAt + '–' + plan.endsAt + (plan.endsNextDay ? ' +1' : '')
        : schedule ? 'Нет предстоящих смен за 14 дней' : 'График не проверен'
      detail.append(el('small', { text: when }))
      const badge = el('span', { className: 'team-availability', text: !subject ? 'Не проверено' :
        working ? 'Доступ есть' : subject.policy === 'VIEW' ? 'Просмотр' : 'Нет доступа' })
      badge.dataset.granted = String(working)
      row.append(el('span', { className: 'venue-profile-avatar', text: name.slice(0, 1).toUpperCase() }), detail, badge)
      row.onclick = () => open(person)
      list.append(row)
    }
    if (!list.childElementCount) list.append(el('p', { text: !people.length ? 'Пригласите первого сотрудника.' :
      !schedule && ['active', 'next'].includes(position.filter) ? 'График недоступен. Обновите данные.' :
      !duty && position.filter === 'blocked' ? 'Доступ не проверен. Обновите данные.' : 'Нет совпадений. Измените запрос или фильтр.' }))
  }
  search.oninput = () => { position.query = search.value; paint() }
  for (const [value, label] of [['all', 'Все'], ['active', 'Сейчас'], ['next', 'Ближайшие'], ['blocked', 'Без доступа']]) {
    const chip = el('button', { text: label, className: 'button-secondary' })
    chip.value = value
    chip.onclick = () => { position.filter = value; paint() }
    filters.append(chip)
  }
  return { root, update(items: Person[], loaded: boolean, snapshot: { schedule: Schedule | null; duty: DutyDetails | null } | null) {
    people = items
    ready = loaded
    schedule = snapshot?.schedule ?? null
    duty = snapshot?.duty ?? null
    paint()
  } }
}
