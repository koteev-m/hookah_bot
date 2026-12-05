export type PlatformMeResponse = {
  ok: boolean
  ownerUserId: number
}

export type PlatformUserDto = {
  userId: number
  username?: string | null
  displayName: string
  lastSeenAt: string
}

export type PlatformUserListResponse = {
  users: PlatformUserDto[]
}

export type PlatformVenueSummaryDto = {
  id: number
  name: string
  city?: string | null
  status: string
  createdAt: string
  ownersCount: number
  owners: PlatformVenueOwnerDto[]
  subscriptionSummary: PlatformSubscriptionSummaryDto | null
}

export type PlatformVenueListResponse = {
  venues: PlatformVenueSummaryDto[]
}

export type PlatformVenueCreateRequest = {
  name: string
  city?: string | null
  address?: string | null
}

export type PlatformVenueDetailDto = {
  id: number
  name: string
  city?: string | null
  address?: string | null
  status: string
  createdAt: string
  deletedAt?: string | null
}

export type PlatformVenueOwnerDto = {
  userId: number
  role: string
  username?: string | null
  firstName?: string | null
  lastName?: string | null
}

export type PlatformSubscriptionSummaryDto = {
  trialEndDate?: string | null
  paidStartDate?: string | null
  isPaid?: boolean | null
}

export type PlatformVenueResponse = {
  venue: PlatformVenueDetailDto
}

export type PlatformVenueDetailResponse = {
  venue: PlatformVenueDetailDto
  owners: PlatformVenueOwnerDto[]
  subscriptionSummary: PlatformSubscriptionSummaryDto | null
}

export type PlatformSubscriptionSettingsDto = {
  trialEndDate?: string | null
  paidStartDate?: string | null
  basePriceMinor?: number | null
  priceOverrideMinor?: number | null
  currency: string
}

export type PlatformPriceScheduleItemDto = {
  effectiveFrom: string
  priceMinor: number
  currency: string
}

export type PlatformEffectivePriceDto = {
  priceMinor: number
  currency: string
}

export type PlatformSubscriptionSettingsResponse = {
  settings: PlatformSubscriptionSettingsDto
  schedule: PlatformPriceScheduleItemDto[]
  effectivePriceToday?: PlatformEffectivePriceDto | null
}

export type PlatformSubscriptionSettingsUpdateRequest = {
  trialEndDate?: string | null
  paidStartDate?: string | null
  basePriceMinor?: number | null
  priceOverrideMinor?: number | null
  currency?: string | null
}

export type PlatformPriceScheduleUpdateRequest = {
  items: PlatformPriceScheduleItemInput[]
}

export type PlatformPriceScheduleItemInput = {
  effectiveFrom: string
  priceMinor: number
  currency: string
}

export type PlatformPriceScheduleResponse = {
  items: PlatformPriceScheduleItemDto[]
}

export type PlatformVenueStatusChangeRequest = {
  action: string
}

export type PlatformOwnerAssignRequest = {
  userId: number
  role?: string | null
}

export type PlatformOwnerAssignResponse = {
  ok: boolean
  alreadyMember: boolean
  role: string
}

export type PlatformOwnerRevokeResponse = {
  ok: boolean
  revokedUserId: number
  previousRole: string
  remainingOwnersCount: number
}

export type PlatformOwnerInviteRequest = {
  ttlSeconds?: number | null
}

export type PlatformOwnerInviteResponse = {
  code: string
  expiresAt: string
  instructions: string
  copyText: string
  deepLink?: string | null
}

export type PlatformOnboardingRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export type PlatformOnboardingApplicantDto = {
  userId: number
  username?: string | null
  firstName?: string | null
  lastName?: string | null
}

export type PlatformOnboardingRequestDto = {
  id: number
  applicant: PlatformOnboardingApplicantDto
  venueName: string
  city: string
  contact: string
  comment?: string | null
  status: PlatformOnboardingRequestStatus
  createdAt: string
  linkedVenueId?: number | null
  trialConfigured: boolean
  trialEndsOn?: string | null
  currentPriceRub?: number | null
  futurePriceRub?: number | null
  futurePriceEffectiveOn?: string | null
  commercialNote?: string | null
}

export type PlatformOnboardingRequestListResponse = {
  requests: PlatformOnboardingRequestDto[]
}

export type PlatformOnboardingRequestResponse = {
  request: PlatformOnboardingRequestDto
}

export type PlatformOnboardingTermsRequest = {
  trialConfigured: boolean
  trialEndsOn?: string | null
  currentPriceRub: number
  futurePriceRub?: number | null
  futurePriceEffectiveOn?: string | null
  commercialNote?: string | null
}

export type PlatformOnboardingCreateLinkResponse = {
  request: PlatformOnboardingRequestDto
  venueId: number
  created: boolean
}

export type PlatformOperationalOwnerDto = {
  userId: number
  username?: string | null
  firstName?: string | null
  lastName?: string | null
  venueCount: number
  venueStatusCounts: Record<string, number>
}

export type PlatformOperationalOwnerVenueDto = {
  id: number
  name: string
  city?: string | null
  status: string
  createdAt: string
}

export type PlatformOperationalOwnerListResponse = {
  owners: PlatformOperationalOwnerDto[]
}

export type PlatformOperationalOwnerResponse = {
  owner: PlatformOperationalOwnerDto
  venues: PlatformOperationalOwnerVenueDto[]
}

export type PlatformVenueHistoryEntry = {
  id: string
  occurredAt: string
  operation:
    | 'VENUE_CREATE' | 'VENUE_OWNER_ASSIGN' | 'VENUE_OWNER_REVOKE'
    | 'VENUE_OWNER_INVITE_CREATE' | 'VENUE_OWNER_INVITE_ACCEPT' | 'VENUE_STATUS_CHANGE' | 'VENUE_OWNER_ROLE_CHANGED'
    | 'BILLING_INVOICE_CORRECTED'
  actorUserId: string | null
  targetUserId?: string | null
  fromStatus?: string | null
  toStatus?: string | null
  inviteOutcome?: 'GRANTED' | 'ROLE_CHANGED' | 'UNCHANGED' | null
  gainedOwnerAccess?: boolean | null
  invoiceId?: string | null
  previousInvoiceStatus?: string | null
  invoiceStatus?: string | null
  replacementInvoiceId?: string | null
  replacementRecorded?: boolean | null
}

export type PlatformVenueHistoryResponse = {
  entries: PlatformVenueHistoryEntry[]
  nextBeforeId: string | null
}
