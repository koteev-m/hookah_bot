import type { GuestTabDto } from '../api/guestDtos'

export function formatGuestTabLabel(tab: GuestTabDto, tabs: GuestTabDto[] = []): string {
  if (tab.type === 'PERSONAL') {
    return 'Личный счёт'
  }
  const label = tab.label?.trim()
  if (label) return tab.type === 'SHARED' && !/^общий счёт/i.test(label) ? `Общий · ${label}` : label
  // A frozen bill keeps its number even when checkout no longer offers it.
  const sharedTabs = tabs.filter(candidate => candidate.type === 'SHARED' && candidate.status === 'ACTIVE' &&
    candidate.tableSessionId === tab.tableSessionId).sort((a, b) => a.id - b.id)
  if (sharedTabs.length <= 1) {
    return 'Общий счёт'
  }
  const index = sharedTabs.findIndex((candidate) => candidate.id === tab.id)
  return index >= 0 ? `Общий счёт ${index + 1}` : 'Общий счёт'
}
