// Existing mounted screens retain their state. They re-read only their normal server
// projections after the shell has confirmed that the same staff context is still valid.
const readers = new Set<() => void | boolean | Promise<void | boolean>>()

export function registerVenueRecovery(reader: () => void | boolean | Promise<void | boolean>): () => void {
  readers.add(reader)
  return () => { readers.delete(reader) }
}

export async function recoverVenueViews(): Promise<boolean> {
  for (const reader of [...readers]) {
    if (readers.has(reader) && await reader() === false) return false
  }
  return true
}

// A shift can finish in the other client while an operational read or write is in flight.
// Only the mounted surface for this venue may handle that denial. Never replay the operation.
const dutyReaders = new Set<(venueId: number) => void>()

export function onDutyRequired(reader: (venueId: number) => void) {
  dutyReaders.add(reader)
  return () => { dutyReaders.delete(reader) }
}

export function reportDutyRequired(path: string) {
  const url = new URL(path, location.origin)
  const venueId = Number(url.pathname.match(/^\/api\/venue\/(\d+)\//)?.[1] ?? url.searchParams.get('venueId'))
  if (Number.isSafeInteger(venueId) && venueId > 0) {
    for (const reader of [...dutyReaders]) reader(venueId)
  }
}
