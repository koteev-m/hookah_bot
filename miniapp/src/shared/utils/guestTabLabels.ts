import type { GuestTabDto } from '../api/guestDtos'

export function formatGuestTabLabel(tab: GuestTabDto, tabs: GuestTabDto[] = []): string {
  if (tab.type === 'PERSONAL') return 'Личный счёт'
  // Frozen bills keep their number even when checkout no longer offers them.
  const shared = tabs.filter(other => other.type === 'SHARED' && other.status === 'ACTIVE' &&
    other.tableSessionId === tab.tableSessionId).sort((a, b) => a.id - b.id)
  const labelOf = (candidate: GuestTabDto, index: number) => {
    const label = candidate.label?.trim()
    if (label) return candidate.type === 'SHARED' && !/^общий счёт/i.test(label) ? `Общий · ${label}` : label
    return shared.length > 1 && index >= 0 ? `Общий счёт ${index + 1}` : 'Общий счёт'
  }
  const label = labelOf(tab, shared.findIndex(other => other.id === tab.id))
  const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  const same = shared.filter((other, index) => key(labelOf(other, index)) === key(label))
  const position = same.findIndex(other => other.id === tab.id)
  // Base labels always start with «Общий». A prefix cannot collide with a custom name.
  return same.length > 1 && position >= 0 ? `№${position + 1} · ${label}` : label
}
