import { requestApi, type RequestDependencies } from './request'

export type PlacementKind = 'PROMOTION' | 'VENUE'
export type PlacementSurface = 'GLOBAL_PROMOTIONS_TOP' | 'VENUE_PROMOTIONS_TOP'
export type PlacementBucket = 'PENDING' | 'ACTIVE' | 'FINISHED'
export type PlacementAction = 'APPROVE' | 'REJECT' | 'PAUSE' | 'ARCHIVE'

export type Placement = {
  id: number
  kind: PlacementKind
  venueId: number
  venueName?: string | null
  promotionId?: number | null
  promotionTitle?: string | null
  surface: PlacementSurface
  status: 'PENDING' | 'APPROVED' | 'ACTIVE' | 'PAUSED' | 'REJECTED' | 'ARCHIVED'
  bucket: PlacementBucket
  timezone: string
  scheduled: boolean
  requester?: { name?: string | null; username?: string | null; role?: string | null } | null
  activePromotionsCount?: number | null
  rejectedReason?: string | null
  startsAt?: string | null
  endsAt?: string | null
  createdAt: string
  allowedActions: PlacementAction[]
}

export type EligiblePlacementPromotion = { id: number; title: string }

export type PlacementList = {
  items: Placement[]
  eligiblePromotions?: EligiblePlacementPromotion[]
}

export type PlacementRequest =
  | { kind: 'VENUE'; surface: 'GLOBAL_PROMOTIONS_TOP' }
  | { kind: 'PROMOTION'; surface: PlacementSurface; promotionId: number }

export type PlacementModeration =
  | { action: 'APPROVE'; durationDays: 1 | 7 | 30 }
  | { action: 'APPROVE'; startDate?: string; endDate: string }
  | { action: Exclude<PlacementAction, 'APPROVE'> }

export function fetchPlacements(backendUrl: string, venueId: number | null, deps: RequestDependencies, signal: AbortSignal) {
  const path = venueId == null ? '/api/platform/placements' : `/api/venue/${venueId}/placements`
  return requestApi<PlacementList>(backendUrl, path, { signal }, deps)
}

export function requestPlacement(backendUrl: string, venueId: number, body: PlacementRequest, deps: RequestDependencies, signal: AbortSignal) {
  return requestApi<Placement>(backendUrl, `/api/venue/${venueId}/placements`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }, deps)
}

export function moderatePlacement(backendUrl: string, placement: Placement, body: PlacementModeration, deps: RequestDependencies, signal: AbortSignal) {
  return requestApi<Placement>(backendUrl, `/api/platform/placements/${placement.kind}/${placement.id}/moderate`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }, deps)
}
