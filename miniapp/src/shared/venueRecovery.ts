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
