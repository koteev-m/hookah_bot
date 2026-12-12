import type { PlatformOnboardingRequestStatus, PlatformVenueOwnerDto } from './platformDtos'
import { requestApi, type RequestDependencies } from './request'
import type { GuestVenueAvailabilityDto } from './venueDtos'

export type PipelineSection = 'applications' | 'venues'
export type PipelineVenue = {
  id: number
  name: string
  city?: string | null
  owners: PlatformVenueOwnerDto[]
  missing: string[]
  publication?: string | null
  availability?: GuestVenueAvailabilityDto | null
  subscription?: string | null
  trialEnd?: string | null
  trialExpired: boolean
  confirmed: number
  lastPaidAt?: string | null
  overdue: number
  reconcile: number
}

export type PipelineRow = {
  id: number
  application?: {
    name: string
    city: string
    status: PlatformOnboardingRequestStatus
    createdAt: string
    linkedVenueId?: number | null
  } | null
  venue?: PipelineVenue | null
}

export type PipelinePage = { counts: Record<string, number>; rows: PipelineRow[]; beforeId?: number | null }

export function platformPipeline(
  backendUrl: string,
  params: { section: PipelineSection; filter: string; query: string; beforeId?: number },
  deps: RequestDependencies,
  signal: AbortSignal
) {
  const search = new URLSearchParams({ section: params.section, filter: params.filter })
  if (params.query) search.set('q', params.query)
  if (params.beforeId) search.set('beforeId', String(params.beforeId))
  return requestApi<PipelinePage>(backendUrl, `/api/platform/pipeline?${search}`, { signal, cache: 'no-store' }, deps)
}
