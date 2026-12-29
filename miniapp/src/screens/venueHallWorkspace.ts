import { parsePositiveInt } from '../shared/parse'

export function readHallWorkspace(query: URLSearchParams, venueId: number) {
  if (parsePositiveInt(query.get('tableVenue')) !== venueId) return null
  const work = query.get('work')
  const tableId = parsePositiveInt(query.get('tableId'))
  const visitId = parsePositiveInt(query.get('workVisitId'))
  if (work === 'order' && visitId != null) return { work, tableId, visitId }
  if (work === 'seat' || work === 'table' && tableId != null) {
    return { work, tableId, visitId }
  }
  return null
}

export const tableEventKeys = ['orderEvent', 'focusOrder', 'focusBatch', 'fromEvents'] as const

export function hallWorkspaceHref(query: URLSearchParams, venueId: number, work: 'table' | 'seat' | 'order', tableId?: number) {
  const next = new URLSearchParams({ work, tableVenue: String(venueId) })
  if (tableId != null) next.set('tableId', String(tableId))
  for (const key of ['homeVenue', 'view', 'scroll', 'fromHall']) {
    const value = query.get(key)
    if (value) next.set(key, value)
  }
  if (tableId && parsePositiveInt(query.get('tableId')) === tableId && query.get('orderEvent') === '1' &&
      (work !== 'table' || query.get('work') !== 'table')) {
    for (const key of [...tableEventKeys, 'checkOrder']) {
      const value = query.get(key)
      if (value) next.set(key, value)
    }
  }
  return `#/hall?${next}`
}

export function hallWorkspaceBack(query: URLSearchParams, venueId: number, eventOrigin?: string) {
  const workspace = readHallWorkspace(query, venueId)
  if (!workspace) return null
  if (workspace.work === 'order' && workspace.visitId && !workspace.tableId) {
    const next = new URLSearchParams({ bookingVenue: String(venueId), visitId: String(workspace.visitId),
      view: query.get('view') ?? 'list', scroll: query.get('scroll') ?? '0' })
    return { hash: `#/hall?${next}`, label: 'К посещению' }
  }
  if (workspace.work === 'order' || (workspace.work === 'seat' && query.get('fromTable') === '1' && workspace.tableId)) {
    const hash = hallWorkspaceHref(query, venueId, 'table', workspace.tableId!)
    const visit = workspace.visitId ? `&workVisitId=${workspace.visitId}` : ''
    return { hash: hash + visit, label: 'К столу' }
  }
  if (query.get('fromEvents') === '1' && eventOrigin) {
    return { hash: eventOrigin, label: 'К событиям', reopenEvents: true }
  }
  const fromHome = parsePositiveInt(query.get('homeVenue')) === venueId
  if (fromHome && query.get('fromHall') !== '1') return { hash: '#/dashboard', label: 'К событиям' }
  const base = new URLSearchParams({ tableVenue: String(venueId) })
  if (fromHome) base.set('homeVenue', String(venueId))
  for (const key of ['view', 'scroll']) {
    const value = query.get(key)
    if (value) base.set(key, value)
  }
  return { hash: `#/hall?${base}`, label: 'К столам' }
}

export const hallOrderContextKeys = ['hallVenue', 'hallTableId', 'hallVisitId', 'hallView', 'hallScroll', 'hallQueue', 'hallBookingId', 'homeVenue', 'checkOrder', ...tableEventKeys] as const
