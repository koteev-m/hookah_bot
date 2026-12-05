import { requestApi, type RequestDependencies } from './request'
import type { OwnerBillingOverviewResponse } from './billingDtos'
import type {
  SupportAssigneeScopeRequest,
  SupportMessageCreateRequest,
  SupportMessageCreateResponse,
  SupportStatusChangeRequest,
  SupportThreadDetailResponse,
  SupportThreadFilter,
  SupportThreadType,
  SupportThreadListResponse
} from './supportDtos'
import type {
  PlatformMeResponse,
  PlatformOwnerAssignRequest,
  PlatformOwnerAssignResponse,
  PlatformOwnerInviteRequest,
  PlatformOwnerInviteResponse,
  PlatformOwnerRevokeResponse,
  PlatformOnboardingCreateLinkResponse,
  PlatformOnboardingRequestListResponse,
  PlatformOnboardingRequestResponse,
  PlatformOnboardingTermsRequest,
  PlatformOperationalOwnerListResponse,
  PlatformOperationalOwnerResponse,
  PlatformPriceScheduleResponse,
  PlatformPriceScheduleUpdateRequest,
  PlatformSubscriptionSettingsResponse,
  PlatformSubscriptionSettingsUpdateRequest,
  PlatformUserListResponse,
  PlatformVenueCreateRequest,
  PlatformVenueDetailResponse,
  PlatformVenueHistoryResponse,
  PlatformVenueListResponse,
  PlatformVenueResponse,
  PlatformVenueStatusChangeRequest
} from './platformDtos'

export async function platformGetMe(
  backendUrl: string,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformMeResponse>(backendUrl, '/api/platform/me', { signal }, deps)
}

export async function platformGetSupportThreads(
  backendUrl: string,
  params: {
    filter?: SupportThreadFilter | 'all'
    assigneeScope?: 'VENUE' | 'PLATFORM' | null
    venueId?: number | null
    threadType?: SupportThreadType
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.filter) search.set('filter', params.filter)
  if (params.assigneeScope) search.set('assigneeScope', params.assigneeScope)
  if (params.venueId) search.set('venueId', String(params.venueId))
  if (params.threadType) search.set('threadType', params.threadType)
  const suffix = search.toString() ? `?${search.toString()}` : ''
  return requestApi<SupportThreadListResponse>(backendUrl, `/api/platform/support/threads${suffix}`, { signal }, deps)
}

export async function platformGetSupportThread(
  backendUrl: string,
  threadId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportThreadDetailResponse>(backendUrl, `/api/platform/support/threads/${threadId}`, { signal }, deps)
}

export async function platformSendSupportThreadMessage(
  backendUrl: string,
  threadId: number,
  body: SupportMessageCreateRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportMessageCreateResponse>(
    backendUrl,
    `/api/platform/support/threads/${threadId}/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function platformAssignSupportThread(
  backendUrl: string,
  threadId: number,
  body: SupportAssigneeScopeRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportThreadDetailResponse>(
    backendUrl,
    `/api/platform/support/threads/${threadId}/assign`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function platformChangeSupportThreadStatus(
  backendUrl: string,
  threadId: number,
  body: SupportStatusChangeRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportThreadDetailResponse>(
    backendUrl,
    `/api/platform/support/threads/${threadId}/status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function platformListVenues(
  backendUrl: string,
  params: {
    status?: string | null
    subscription?: string | null
    q?: string | null
    limit?: number | null
    offset?: number | null
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.status) search.set('status', params.status)
  if (params.subscription) search.set('subscription', params.subscription)
  if (params.q) search.set('q', params.q)
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const suffix = search.toString()
  return requestApi<PlatformVenueListResponse>(
    backendUrl,
    `/api/platform/venues${suffix ? `?${suffix}` : ''}`,
    { signal },
    deps
  )
}

export async function platformListOnboardingRequests(
  backendUrl: string,
  params: { status?: string | null; q?: string | null; limit?: number; offset?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.status) search.set('status', params.status)
  if (params.q) search.set('q', params.q)
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const suffix = search.toString()
  return requestApi<PlatformOnboardingRequestListResponse>(
    backendUrl,
    `/api/platform/onboarding/requests${suffix ? `?${suffix}` : ''}`,
    { signal },
    deps
  )
}

export async function platformGetOnboardingRequest(
  backendUrl: string,
  requestId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformOnboardingRequestResponse>(
    backendUrl,
    `/api/platform/onboarding/requests/${requestId}`,
    { signal },
    deps
  )
}

export async function platformDecideOnboardingRequest(
  backendUrl: string,
  requestId: number,
  decision: 'approve' | 'reject' | 'close',
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformOnboardingRequestResponse>(
    backendUrl,
    `/api/platform/onboarding/requests/${requestId}/${decision}`,
    { method: 'POST', signal },
    deps
  )
}

export async function platformUpdateOnboardingTerms(
  backendUrl: string,
  requestId: number,
  body: PlatformOnboardingTermsRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformOnboardingRequestResponse>(
    backendUrl,
    `/api/platform/onboarding/requests/${requestId}/commercial-terms`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function platformCreateAndLinkOnboardingRequest(
  backendUrl: string,
  requestId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformOnboardingCreateLinkResponse>(
    backendUrl,
    `/api/platform/onboarding/requests/${requestId}/create-and-link`,
    { method: 'POST', signal },
    deps
  )
}

export async function platformListOperationalOwners(
  backendUrl: string,
  params: { status?: string | null; q?: string | null; limit?: number; offset?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.status) search.set('status', params.status)
  if (params.q) search.set('q', params.q)
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const suffix = search.toString()
  return requestApi<PlatformOperationalOwnerListResponse>(
    backendUrl,
    `/api/platform/owners${suffix ? `?${suffix}` : ''}`,
    { signal },
    deps
  )
}

export async function platformGetOperationalOwner(
  backendUrl: string,
  userId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformOperationalOwnerResponse>(
    backendUrl,
    `/api/platform/owners/${userId}`,
    { signal },
    deps
  )
}

export async function platformCreateVenue(
  backendUrl: string,
  body: PlatformVenueCreateRequest,
  deps: RequestDependencies
) {
  return requestApi<PlatformVenueResponse>(
    backendUrl,
    '/api/platform/venues',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    deps
  )
}

export async function platformGetVenue(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformVenueDetailResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}`,
    { signal },
    deps
  )
}

export async function platformChangeVenueStatus(
  backendUrl: string,
  venueId: number,
  action: string,
  deps: RequestDependencies
) {
  const body: PlatformVenueStatusChangeRequest = { action }
  return requestApi<PlatformVenueResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    deps
  )
}

export async function platformSearchUsers(
  backendUrl: string,
  q: string,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ q })
  return requestApi<PlatformUserListResponse>(
    backendUrl,
    `/api/platform/users?${search.toString()}`,
    { signal },
    deps
  )
}

export async function platformAssignOwner(
  backendUrl: string,
  venueId: number,
  params: PlatformOwnerAssignRequest,
  deps: RequestDependencies
) {
  return requestApi<PlatformOwnerAssignResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/owners`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    },
    deps
  )
}

export async function platformRevokeOwner(
  backendUrl: string,
  venueId: number,
  userId: number,
  deps: RequestDependencies
) {
  return requestApi<PlatformOwnerRevokeResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/owners/${userId}/revoke`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    },
    deps
  )
}

export async function platformCreateOwnerInvite(
  backendUrl: string,
  venueId: number,
  params: PlatformOwnerInviteRequest,
  deps: RequestDependencies
) {
  return requestApi<PlatformOwnerInviteResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/owner-invite`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params)
    },
    deps
  )
}

export async function platformGetSubscription(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<PlatformSubscriptionSettingsResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/subscription`,
    { signal },
    deps
  )
}

export async function platformGetBilling(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal,
  outstandingAfterId?: number
) {
  const query = outstandingAfterId === undefined ? '' : `?outstandingAfterId=${outstandingAfterId}`
  return requestApi<OwnerBillingOverviewResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/billing${query}`,
    { signal },
    deps
  )
}

export async function platformEnsureBillingCheckout(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies
) {
  return requestApi<OwnerBillingOverviewResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/billing/checkout`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    },
    deps
  )
}

export async function platformAddCourtesyDays(
  backendUrl: string,
  venueId: number,
  body: { days: number; reason: string },
  operationKey: string,
  deps: RequestDependencies
) {
  return requestApi<OwnerBillingOverviewResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/billing/courtesy-days`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationKey },
      body: JSON.stringify(body)
    },
    deps
  )
}

export async function platformResumeSubscription(
  backendUrl: string,
  venueId: number,
  reason: string,
  expectedUpdatedAt: string,
  deps: RequestDependencies
) {
  return requestApi<OwnerBillingOverviewResponse>(backendUrl, `/api/platform/venues/${venueId}/billing/resume-subscription`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason, expectedUpdatedAt })
  }, deps)
}

export async function platformMarkInvoicePaid(
  backendUrl: string,
  invoiceId: number,
  deps: RequestDependencies
) {
  return requestApi<{ ok: boolean; alreadyPaid: boolean }>(
    backendUrl,
    `/api/platform/invoices/${invoiceId}/mark-paid`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    },
    deps
  )
}

export async function platformUpdateSubscription(
  backendUrl: string,
  venueId: number,
  body: PlatformSubscriptionSettingsUpdateRequest,
  deps: RequestDependencies
) {
  return requestApi<PlatformSubscriptionSettingsResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/subscription`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    deps
  )
}

export async function platformUpdatePriceSchedule(
  backendUrl: string,
  venueId: number,
  body: PlatformPriceScheduleUpdateRequest,
  deps: RequestDependencies
) {
  return requestApi<PlatformPriceScheduleResponse>(
    backendUrl,
    `/api/platform/venues/${venueId}/price-schedule`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    deps
  )
}

export type InvoiceCorrectionTerms = {
  periodStart: string
  periodEnd: string
  amountMinor: number
  currency: string
}

export type InvoiceCorrectionPreview = {
  invoiceId: number
  invoiceStatus: string
  original: InvoiceCorrectionTerms
  replacement: InvoiceCorrectionTerms | null
  courtesyUntil?: string | null
}

export type InvoiceCorrectionRequest = {
  reason: string
  expected: InvoiceCorrectionPreview
  courtesyDays: number
}

export type InvoiceCorrectionResult = {
  voidedInvoiceId: number
  replacementInvoiceId?: number | null
}

export function platformPreviewInvoiceCorrection(
  backendUrl: string, venueId: number, invoiceId: number, courtesyDays: number, deps: RequestDependencies
) {
  return requestApi<InvoiceCorrectionPreview>(
    backendUrl, `/api/platform/venues/${venueId}/billing/invoices/${invoiceId}/correction?courtesyDays=${courtesyDays}`, {}, deps
  )
}

export function platformCorrectInvoice(
  backendUrl: string, venueId: number, invoiceId: number, body: InvoiceCorrectionRequest, key: string, deps: RequestDependencies
) {
  return requestApi<InvoiceCorrectionResult>(
    backendUrl, `/api/platform/venues/${venueId}/billing/invoices/${invoiceId}/correction`,
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) },
    deps
  )
}


export function platformGetVenueHistory(
  backendUrl: string,
  venueId: number,
  beforeId: string | undefined,
  deps: RequestDependencies,
  signal: AbortSignal
) {
  const query = beforeId ? `?${new URLSearchParams({ beforeId })}` : ''
  return requestApi<PlatformVenueHistoryResponse>(
    backendUrl, `/api/platform/venues/${venueId}/history${query}`, { signal, cache: 'no-store' }, deps
  )
}
