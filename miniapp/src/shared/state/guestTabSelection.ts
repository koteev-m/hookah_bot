import type { GuestTabDto } from '../api/guestDtos'
import { getTelegramContext } from '../telegram'

const STORAGE_KEY = 'hookahMiniAppGuestTabSelection'
const CONFIRMED_SELECTION_KEY = /^user:\d+:session:\d+:visit:\d+$/

type TabSelection = number | 'choose'
let memorySelection: Record<string, TabSelection> = {}
const sharedCreationAttempts = new Map<string, string>()

function normalizeId(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    return null
  }
  return value
}

function resolveUserStoragePart(): string {
  const userId = getTelegramContext().telegramUserId
  return userId ? `user:${userId}` : 'user:unknown'
}

const participation = new Map<string, string>()
export function bindGuestTabParticipation(sessionId: number, generation: string) {
  participation.set(resolveUserStoragePart() + ':' + sessionId, generation)
}

function resolveSelectionKey(tableSessionId: number): string {
  return `${resolveUserStoragePart()}:session:${tableSessionId}:visit:${participation.get(resolveUserStoragePart() + ':' + tableSessionId) ?? 'unconfirmed'}`
}

function readStorage(): Record<string, TabSelection> {
  if (typeof window === 'undefined') {
    return memorySelection
  }
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return memorySelection
    }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return memorySelection
    }
    const next: Record<string, TabSelection> = {}
    Object.entries(parsed).forEach(([key, value]) => {
      const tabId = typeof value === 'number' ? value : Number(value)
      const normalizedTabId = normalizeId(tabId)
      if (!normalizedTabId && value !== 'choose') {
        return
      }
      if (normalizeId(Number(key)) || /^user:(?:\d+|unknown):session:\d+:visit:\d+$/.test(key)) {
        next[key] = normalizedTabId ?? 'choose'
      }
    })
    memorySelection = next
    return next
  } catch {
    return memorySelection
  }
}

function writeStorage(selection: Record<string, TabSelection>): void {
  memorySelection = selection
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(selection))
  } catch {
    // Session storage is a convenience only; in-memory state still keeps navigation scoped.
  }
}

function readSelection(sessionId: number): TabSelection | undefined {
  const key = resolveSelectionKey(sessionId)
  const current = readStorage()[key]
  if (current !== undefined) return current
  if (!CONFIRMED_SELECTION_KEY.test(key)) return undefined
  try {
    const stored = normalizeId(Number(window.localStorage.getItem(`${STORAGE_KEY}:${key}`)))
    if (stored !== null) return stored
  } catch {
    // A draft without a readable account choice still requires an explicit choice.
  }
  return undefined
}

export function getSelectedGuestTabId(tableSessionId: number | null | undefined): number | null {
  const sessionId = normalizeId(tableSessionId)
  if (!sessionId) {
    return null
  }
  const value = readSelection(sessionId)
  return typeof value === 'number' ? normalizeId(value) : null
}

export function setSelectedGuestTabId(
  tableSessionId: number | null | undefined,
  tabId: number | null | undefined
): void {
  const sessionId = normalizeId(tableSessionId)
  if (!sessionId) {
    return
  }
  const selection = { ...readStorage() }
  const normalizedTabId = normalizeId(tabId)
  const selectionKey = resolveSelectionKey(sessionId)
  if (!normalizedTabId) {
    delete selection[selectionKey]
  } else {
    selection[selectionKey] = normalizedTabId
  }
  writeStorage(selection)
  if (!CONFIRMED_SELECTION_KEY.test(selectionKey)) return
  try {
    const key = `${STORAGE_KEY}:${selectionKey}`
    if (normalizedTabId) window.localStorage.setItem(key, String(normalizedTabId))
    else window.localStorage.removeItem(key)
  } catch {
    // Keep the current WebView selection when durable storage is unavailable.
  }
}

export function restoreGuestTabSelection(sessionId: number, hasDraft: boolean): void {
  const selection = readStorage()
  const key = resolveSelectionKey(sessionId)
  if (readSelection(sessionId) !== undefined) return
  if (hasDraft) writeStorage({ ...selection, [key]: 'choose' })
}

export function readGuestSharedCreation(sessionId: number): string | null {
  const scope = resolveSelectionKey(sessionId)
  if (!CONFIRMED_SELECTION_KEY.test(scope)) return null
  const key = `${STORAGE_KEY}:shared-create:${scope}`
  try {
    return window.sessionStorage.getItem(key) ?? sharedCreationAttempts.get(key) ?? null
  } catch {
    return sharedCreationAttempts.get(key) ?? null
  }
}

export function rememberGuestSharedCreation(sessionId: number, requestId: string | null): void {
  const scope = resolveSelectionKey(sessionId)
  if (!CONFIRMED_SELECTION_KEY.test(scope)) return
  const key = `${STORAGE_KEY}:shared-create:${scope}`
  if (requestId) sharedCreationAttempts.set(key, requestId)
  else sharedCreationAttempts.delete(key)
  try {
    if (requestId) window.sessionStorage.setItem(key, requestId)
    else window.sessionStorage.removeItem(key)
  } catch {
    // The in-memory key survives navigation if session storage is unavailable.
  }
}

export function guestReadableTabs(tabs: GuestTabDto[], tableSessionId: number | null): GuestTabDto[] {
  if (!tableSessionId) return []
  const actor = getTelegramContext().telegramUserId
  return tabs.filter(tab => tab.status === 'ACTIVE' && tab.tableSessionId === tableSessionId &&
    Number.isSafeInteger(tab.id) && tab.id > 0 &&
    (tab.type === 'SHARED' || (tab.type === 'PERSONAL' && (tab.ownerUserId == null || tab.ownerUserId === actor))))
}

export function guestWritableTabs(tabs: GuestTabDto[], tableSessionId: number | null): GuestTabDto[] {
  return guestReadableTabs(tabs, tableSessionId).filter(tab => tab.canAddItems !== false)
}

export function chooseGuestTab(
  tabs: GuestTabDto[],
  tableSessionId: number | null,
  purpose: 'read' | 'checkout' = 'read'
): GuestTabDto | null {
  const active = purpose === 'checkout' ? guestWritableTabs(tabs, tableSessionId)
    : guestReadableTabs(tabs, tableSessionId)
  const selected = tableSessionId ? readSelection(tableSessionId) : undefined
  if (selected === 'choose') return null
  if (selected !== undefined) return active.find(tab => tab.id === selected) ?? null
  return active.find(tab => tab.type === 'PERSONAL') ?? (purpose === 'read' && active.length === 1 ? active[0] : null)
}
