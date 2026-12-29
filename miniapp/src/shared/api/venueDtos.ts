import type { Duty } from './venueDuty'
import type { SupportMessageDto, SupportThreadDto } from './supportDtos'
import type {
  VenueDto,
  VenueInfoSectionDto
} from './guestDtos'

export type GuestVenueRestriction =
  | 'VENUE_NOT_AVAILABLE'
  | 'PUBLICATION_PLATFORM_MANUAL'
  | 'PUBLICATION_SUSPENSION_UNKNOWN'
  | 'SUBSCRIPTION_BLOCKED'
  | 'SUBSCRIPTION_BILLING_RULES'
  | 'SUBSCRIPTION_SUSPENSION_UNKNOWN'
  | 'GUEST_ACCESS_RESTRICTED'
  | 'MAINTENANCE'

export type GuestVenueAvailabilityDto = {
  available: boolean
  reason?: GuestVenueRestriction | null
  restrictions?: GuestVenueRestriction[]
}

export type VenueAccessDto = {
  duty?: Duty | null
  venueId: number
  venueName?: string | null
  venueCity?: string | null
  venueStatus?: string | null
  role: 'OWNER' | 'MANAGER' | 'STAFF'
  permissions: string[]
  teamScheduleModuleEnabled?: boolean
}

export type VenueMeResponse = {
  userId: number
  venues: VenueAccessDto[]
}

export type VenueConnectionApplicationStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export type VenueOwnershipVenueDto = {
  venueId: number
  venueName?: string | null
  venueCity?: string | null
  venueStatus?: string | null
}

export type VenueConnectionApplicationDto = {
  id: number
  venueName: string
  city: string
  contact: string
  comment?: string | null
  status: VenueConnectionApplicationStatus
  createdAt: string
  linkedVenueId?: number | null
}

export type VenueOwnershipResponse = {
  userId: number
  venues: VenueOwnershipVenueDto[]
  applications: VenueConnectionApplicationDto[]
}

export type VenueConnectionApplicationWriteRequest = {
  venueName: string
  city: string
  contact: string
  comment?: string | null
}

export type VenueConnectionApplicationWriteResponse = {
  application: VenueConnectionApplicationDto
  created?: boolean | null
}

export type VenueTodayStaffSource = 'MANUAL' | 'SCHEDULE'

export type VenueStaffModuleSettingsDto = {
  teamScheduleModuleEnabled: boolean
  guestTeamVisible: boolean
  todayStaffSource: VenueTodayStaffSource
  updatedAt: string
}

export type VenueStaffModuleSettingsUpdateRequest = {
  teamScheduleModuleEnabled: boolean
  guestTeamVisible: boolean
  todayStaffSource: VenueTodayStaffSource
  expectedUpdatedAt: string
}

export type VenueGuestPreviewMode = 'PUBLISHED_PUBLIC' | 'PRIVATE_DRAFT'

export type VenueGuestPreviewResponse = {
  mode: VenueGuestPreviewMode
  venueAvailabilityLabel?: string | null
  venue: VenueDto
  infoSections: VenueInfoSectionDto[]
  source: 'SAVED_STATE'
}

export type VenuePromotionStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED'

export type VenuePromotionTemplateType = 'TEXT_ONLY' | 'HAPPY_HOURS_PERCENT' | 'GIFT_WITH_ITEM'

export type VenuePromotionWeekdayWindowDto = {
  weekday: number
  startLocal: string
  endLocal: string
}

export type VenuePromotionTargetDto = {
  type: 'MENU_ITEM' | 'MENU_CATEGORY'
  menuItemId?: number | null
  menuCategoryId?: number | null
  label?: string | null
}

export type VenuePromotionRewardMode = 'FIXED_ITEM' | 'CHOICE_ITEMS'

export type VenuePromotionRewardItemDto = {
  menuItemId: number
  name: string
  priceMinor?: number | null
  currency?: string | null
  isAvailable?: boolean
  requiresOptionSelection?: boolean
}

export type VenuePromotionRewardDto = {
  mode: VenuePromotionRewardMode
  fixedItem?: VenuePromotionRewardItemDto | null
  allowlist: VenuePromotionRewardItemDto[]
  maxRewardsPerBatch?: number
}

export type VenuePromotionRuleSummaryDto = {
  schedule: string
  trigger: string
  reward: string
  maximum?: string
  explanation?: string
}

export type VenuePromotionRuleDto = {
  id: number
  version: number
  windows: VenuePromotionWeekdayWindowDto[]
  target?: VenuePromotionTargetDto | null
  discountPercent?: number | null
  reward?: VenuePromotionRewardDto | null
  summary?: VenuePromotionRuleSummaryDto | null
  readyForActivation: boolean
  validationIssues: string[]
}

export type VenuePromotionDto = {
  id: number
  title: string
  description: string
  terms?: string | null
  startsAt?: string | null
  endsAt?: string | null
  status: VenuePromotionStatus
  templateType: VenuePromotionTemplateType
  rule?: VenuePromotionRuleDto | null
}

export type VenuePromotionMenuCategoryDto = {
  id: number
  name: string
}

export type VenuePromotionMenuItemDto = {
  id: number
  name: string
  categoryId: number
}

export type VenuePromotionListResponse = {
  venueId: number
  timezone: string
  items: VenuePromotionDto[]
  menuCategories: VenuePromotionMenuCategoryDto[]
  menuItems: VenuePromotionMenuItemDto[]
}

export type VenuePromotionResponse = {
  promotion: VenuePromotionDto
}

export type VenuePromotionMutationRequest = {
  title: string
  description: string
  terms?: string | null
  startsAt: string
  endsAt: string | null
  templateType: VenuePromotionTemplateType
  rule?: VenuePromotionRuleMutationRequest | null
}

export type VenuePromotionRuleMutationRequest = {
  windows: VenuePromotionWeekdayWindowDto[]
  target: VenuePromotionTargetDto
  discountPercent?: number | null
  reward?: VenuePromotionRewardMutationRequest | null
}

export type VenuePromotionRewardMutationRequest = {
  mode: VenuePromotionRewardMode
  fixedMenuItemId?: number | null
  allowlistMenuItemIds: number[]
}

export type VenuePromotionStatusRequest = {
  status: 'ACTIVE' | 'PAUSED'
}

export type VenueStatsPeriod = 'today' | '7d' | '30d'

export type VenueStatsTopItemDto = {
  itemName: string
  qty: number
}

export type VenueStatsResponse = {
  venueId: number
  period: VenueStatsPeriod
  periodTitle: string
  periodStart: string
  ordersCount: number
  revenueMinor: number
  averageCheckMinor: number
  discountMinor: number
  cancelledItemsCount: number
  currency: string
  topItems: VenueStatsTopItemDto[]
}

export type VenueFeedbackFilter = 'all' | 'low'

export type VenueFeedbackResponse = {
  venueId: number
  filter: VenueFeedbackFilter
  summary: VenueFeedbackSummaryDto
  items: VenueFeedbackItemDto[]
}

export type VenueFeedbackSummaryDto = {
  count: number
  averageRating?: number | null
  lowCount: number
}

export type VenueFeedbackItemDto = {
  feedbackId: number
  visitId: number
  occurredAt: string
  serviceDate?: string | null
  rating?: number | null
  tags?: string[]
  comment?: string | null
  guestLabel: string
  createdAt?: string | null
}

export type VenueFeedbackFollowUpResponse = {
  threadId: number
  threadType: 'VENUE_CHAT' | string
  message: string
}

export type VenuePublicReviewUrlResponse = {
  venueId: number
  publicReviewUrl?: string | null
}

export type VenuePublicReviewUrlUpdateRequest = {
  publicReviewUrl: string
}

export type StaffChatLinkCodeResponse = {
  code: string
  expiresAt: string
  ttlSeconds: number
  linkCommand?: string | null
  testCommand?: string | null
}

export type VenueStaffProfileLinkState =
  | 'NOT_LINKED'
  | 'LINKED'
  | 'DUPLICATE_LINK_DETECTED'
  | 'PROTECTED'

export type VenueStaffMemberDto = {
  userId: number
  displayName: string
  username?: string | null
  role: 'OWNER' | 'MANAGER' | 'STAFF'
  active: boolean
  linkedStaffProfileId?: number | null
  linkedStaffProfileDisplayName?: string | null
  profileLinkState: VenueStaffProfileLinkState
}

export type VenueStaffListResponse = {
  members: VenueStaffMemberDto[]
}

export type VenueStaffProfileSubtype = 'hookah_master' | 'waiter' | 'admin' | 'other' | string

export type VenueStaffProfileLinkageClass =
  | 'DISPLAY_ONLY'
  | 'STAFF_LINKED'
  | 'PROTECTED'
  | 'DUPLICATE_LINK_DETECTED'

export type VenueStaffShiftStatus = 'scheduled' | 'active' | 'completed' | 'canceled' | string

export type VenueStaffShiftDto = {
  id: number
  staffProfileId: number
  shiftDate: string
  startsAt?: string | null
  endsAt?: string | null
  status: VenueStaffShiftStatus
  isGuestVisible: boolean
  manuallyMarkedActive: boolean
  createdAt: string
  updatedAt: string
}

export type VenueStaffProfileDto = {
  id: number
  linkedUserId?: number | null
  linkageClass: VenueStaffProfileLinkageClass
  canManage: boolean
  isSelf: boolean
  displayName: string
  roleLabel?: string | null
  subtype: VenueStaffProfileSubtype
  photoRef?: string | null
  bio?: string | null
  tags?: string[]
  isGuestVisible: boolean
  publishedAt?: string | null
  disabledAt?: string | null
  createdAt: string
  updatedAt: string
  todayDate?: string
  todayShift?: VenueStaffShiftDto | null
}

export type VenueStaffProfilesResponse = {
  profiles: VenueStaffProfileDto[]
}

export type VenueStaffProfileCreateRequest = {
  displayName: string
  roleLabel?: string | null
  subtype?: VenueStaffProfileSubtype
  photoRef?: string | null
  bio?: string | null
  tags?: string[]
  isGuestVisible?: boolean
}

export type VenueStaffProfileCreateFromMemberRequest = {
  userId: number
  displayName?: string
  subtype: VenueStaffProfileSubtype
  roleLabel?: string
}

export type VenueStaffProfileUpdateRequest = {
  displayName?: string | null
  roleLabel?: string | null
  subtype?: VenueStaffProfileSubtype | null
  linkedUserId?: number | null
  unlinkUser?: boolean
  photoRef?: string | null
  bio?: string | null
  tags?: string[] | null
  isGuestVisible?: boolean | null
}

export type VenueStaffShiftUpsertRequest = {
  expectedDate?: string
  expectedProfileUpdatedAt?: string
  expectedUpdatedAt?: string | null
  status?: VenueStaffShiftStatus
  startsAt?: string | null
  endsAt?: string | null
  isGuestVisible?: boolean | null
}

export type VenueStaffShiftResponse = {
  shift: VenueStaffShiftDto
}

export type VenueStaffTodayShiftsResponse = {
  shifts: VenueStaffShiftDto[]
}

export type VenueStaffScheduleComputedStatus =
  | 'scheduled'
  | 'active'
  | 'completed'
  | 'canceled'
  | string

export type VenueStaffScheduleConfirmationState =
  | 'SCHEDULED'
  | 'ACTIVE'
  | 'INVALID_INTERVAL'
  | string

export type VenueStaffScheduleWarningDto = {
  code: string
  message: string
  allowedActions: string[]
}

export type VenueStaffScheduleAdminShiftDto = {
  opensWindow?: boolean | null
  lateAssignmentAt?: string | null
  startsAtInstant?: string | null
  endsAtInstant?: string | null
  id: number
  staffProfileId: number
  displayName: string
  roleLabel?: string | null
  subtype: VenueStaffProfileSubtype
  shiftDate: string
  startsAt: string
  endsAt: string
  endsNextDay: boolean
  computedStatus?: VenueStaffScheduleComputedStatus | null
  cancelConfirmationState?: VenueStaffScheduleConfirmationState | null
  updatedAt: string
  storedStatus: VenueStaffShiftStatus
  isGuestVisible: boolean
  manuallyMarkedActive: boolean
  canEdit?: boolean
  canChangeEnd?: boolean
  restrictionReason?: string | null
  restoreAllowed: boolean
  warning?: VenueStaffScheduleWarningDto | null
}

export type VenueStaffScheduleEffectiveHoursState = 'OPEN' | 'CLOSED' | 'NOT_CONFIGURED'

export type VenueStaffScheduleEffectiveHoursDto = {
  serviceDate: string
  state: VenueStaffScheduleEffectiveHoursState
  opensAt?: string | null
  closesAt?: string | null
  endsNextDay: boolean
}

export type VenueStaffScheduleListResponse = {
  serverNow?: string
  venueId: number
  venueName?: string | null
  timezone: string
  venueToday: string
  from: string
  to: string
  shifts: VenueStaffScheduleAdminShiftDto[]
  effectiveHours: VenueStaffScheduleEffectiveHoursDto[]
}

export type VenueStaffScheduleCreateRequest = {
  expectedProfileUpdatedAt?: string
  staffProfileId: number
  shiftDate: string
  startsAt: string
  endsAt: string
}

export type VenueStaffScheduleBatchOperation = 'CREATE' | 'RESTORE'

export type VenueStaffScheduleBatchAssignmentRequest = {
  expectedProfileUpdatedAt?: string
  staffProfileId: number
  shiftDate: string
  startsAt: string
  endsAt: string
  operation: VenueStaffScheduleBatchOperation
  expectedUpdatedAt?: string
}

export type VenueStaffScheduleBatchRequest = {
  assignments: VenueStaffScheduleBatchAssignmentRequest[]
}

export type VenueStaffScheduleUpdateRequest = {
  shiftDate: string
  startsAt: string
  endsAt: string
  expectedUpdatedAt: string
}

export type VenueStaffScheduleCancelRequest = {
  expectedUpdatedAt: string
  expectedConfirmationState: VenueStaffScheduleConfirmationState
}

export type VenueStaffScheduleRestoreRequest = {
  expectedUpdatedAt: string
  startsAt?: string
  endsAt?: string
}

export type VenueStaffScheduleMutationResponse = {
  shift: VenueStaffScheduleAdminShiftDto
}

export type VenueStaffScheduleBatchResponse = {
  shifts: VenueStaffScheduleAdminShiftDto[]
}

export type VenueStaffScheduleColleagueDto = {
  staffProfileId: number
  displayName: string
  roleLabel?: string | null
  subtype: VenueStaffProfileSubtype
  shiftDate: string
  startsAt: string
  endsAt: string
  endsNextDay: boolean
  computedStatus: VenueStaffScheduleComputedStatus
}

export type VenueStaffScheduleOwnShiftDto = {
  opensWindow?: boolean | null
  lateAssignmentAt?: string | null
  startsAtInstant?: string | null
  endsAtInstant?: string | null
  displayName?: string
  id: number
  staffProfileId: number
  shiftDate: string
  startsAt: string
  endsAt: string
  endsNextDay: boolean
  computedStatus: VenueStaffScheduleComputedStatus
  colleagues: VenueStaffScheduleColleagueDto[]
}

export type VenueStaffScheduleOwnListResponse = {
  serverNow?: string
  viewerUserId?: number
  venueId: number
  venueName?: string | null
  timezone: string
  venueToday: string
  from: string
  to: string
  shifts: VenueStaffScheduleOwnShiftDto[]
}

export type VenueStaffInviteRequest = {
  role: 'OWNER' | 'MANAGER' | 'STAFF'
  expiresIn?: number
}

export type VenueStaffInviteResponse = {
  handle?: string
  inviteCode: string
  expiresAt: string
  ttlSeconds: number
  instructions: string
  role?: 'OWNER' | 'MANAGER' | 'STAFF' | string
  venueName?: string
  startPayload?: string
  deepLink?: string | null
  fallbackCommand?: string
  copyText?: string
}

export type VenueStaffPendingInviteDto = {
  handle: string
  role: 'MANAGER' | 'STAFF'
  status: 'PENDING'
  createdAt: string
  expiresAt: string
}

export type VenueStaffPendingInvitesResponse = {
  invites: VenueStaffPendingInviteDto[]
}

export type VenueStaffInviteRevokeResponse = {
  ok: boolean
}

export type VenueStaffInviteAcceptRequest = {
  inviteCode: string
}

export type VenueStaffInviteAcceptResponse = {
  venueId: number
  member: VenueStaffMemberDto
  alreadyMember: boolean
}

export type VenueStaffUpdateRoleRequest = {
  role: 'OWNER' | 'MANAGER' | 'STAFF'
}

export type VenueStaffChatStatusResponse = {
  venueId: number
  isLinked: boolean
  chatId?: number | null
  maskedChatId?: string | null
  linkedAt?: string | null
  linkedByUserId?: number | null
  activeCodeHint?: string | null
  activeCodeExpiresAt?: string | null
  testCommand?: string | null
}

export type StaffChatTestResponse = {
  result: 'QUEUED' | 'NO_STAFF_CHAT' | 'TELEGRAM_INACTIVE' | 'FAILED' | string
  queued: boolean
  message: string
}

type CallTransitions = {
  acknowledgedAt?: string | null
  completedAt?: string | null
  cancelledAt?: string | null
  finishKind?: 'OPERATOR' | 'ORDER_CLOSED' | null
  acknowledgedBy?: string | null
  completedBy?: string | null
}

export type VenueStaffCallDto = CallTransitions & {
  id: number
  tableId?: number | null
  tableNumber: number
  reason: string
  reasonLabel: string
  comment?: string | null
  orderId?: number | null
  tabId?: number | null
  paymentMethod?: string | null
  paymentMethodLabel?: string | null
  orderDisplayLabel?: string | null
  tabDisplayLabel?: string | null
  status: 'NEW' | 'ACK' | 'DONE' | 'CANCELLED' | string
  statusLabel: string
  createdAt?: string | null
  guestDisplayName?: string | null
}

export type VenueStaffCallsResponse = {
  items: VenueStaffCallDto[]
  nextCursor?: string | null
}

export type VenueStaffCallHistoryItem = CallTransitions & {
  id: number
  tableNumber: number
  reasonLabel: string
  status: 'DONE' | 'CANCELLED'
  statusLabel: string
  createdAt: string
}

export type VenueStaffCallHistoryResponse = {
  items: VenueStaffCallHistoryItem[]
  nextCursor?: string | null
}

export type VenueStaffCallActionResponse = {
  call: VenueStaffCallDto
  applied: boolean
}

export type VenueBookingDto = {
  tableId?: number | null
  tableNumber?: number | null
  agreedEndAtDisplay?: string | null
  source?: string
  bookingId: number
  displayNumber?: number | null
  displayLabel?: string | null
  status: 'pending' | 'confirmed' | 'changed' | 'canceled' | 'expired' | 'no_show' | 'seated' | string
  scheduledAt: string
  scheduledAtDisplay?: string | null
  scheduledLocalDate?: string | null
  scheduledLocalTime?: string | null
  serviceDate?: string | null
  arrivalDeadlineAt?: string | null
  arrivalDeadlineAtDisplay?: string | null
  partySize?: number | null
  comment?: string | null
  guestDisplayName?: string | null
  lastGuestConfirmationAt?: string | null
  canceledByRole?: string | null
  cancelReason?: string | null
  reminderHistory?: VenueBookingReminderDto[]
}

export interface VenueBookingReminderDto {
  status: string
  scheduledForDisplay: string
  processedAtDisplay: string | null
  current: boolean
}

export type VenueBookingSection = 'requests' | 'expected' | 'history'
export type VenueBookingOutcome = 'SEATED' | 'CANCELED' | 'NO_SHOW' | 'EXPIRED'

export type VenueBookingQueueParams = {
  section: VenueBookingSection
  date?: string
  outcome?: VenueBookingOutcome
  unread?: boolean
  cursor?: string
}

export type VenueBookingQueuePage = {
  nextCursor?: string | null
  pendingCount?: number | null
  venueToday: string
  asOf: string
}

export type VenueBookingListResponse = {
  items: VenueBookingDto[]
  guestTableChoice?: boolean
  page?: VenueBookingQueuePage | null
}

export type VenueBookingChangeRequest = {
  scheduledAt?: string | null
  scheduledLocalDate?: string | null
  scheduledLocalTime?: string | null
}

export type VenueBookingCancelRequest = {
  reasonText?: string | null
}

export type VenueBookingMessageRequest = {
  message: string
  clientMessageId: string
}

export type VenueBookingStatusResponse = {
  bookingId: number
  status: string
  scheduledAt?: string | null
}

export type VenueBookingMessageResponse = {
  bookingId: number
  queued: boolean
  thread: SupportThreadDto
  message: SupportMessageDto
}

export type VenueBookingSettingsResponse = {
  venueId: number
  holdMinutes: number
  defaultHoldMinutes: number
  minHoldMinutes: number
  maxHoldMinutes: number
  quickHoldMinutes: number[]
}

export type VenueBookingSettingsUpdateRequest = {
  holdMinutes: number
}

export type VenueScheduleDayDto = {
  weekday: number
  opensAt: string
  closesAt: string
  isClosed: boolean
  configured: boolean
}

export type VenueScheduleOverrideDto = {
  serviceDate: string
  opensAt: string
  closesAt: string
  isClosed: boolean
  guestNote?: string | null
}

export type VenueScheduleSettingsResponse = {
  venueId: number
  weeklyHours: VenueScheduleDayDto[]
  dateOverrides: VenueScheduleOverrideDto[]
}

export type VenueScheduleDayUpdateRequest = {
  opensAt?: string | null
  closesAt?: string | null
  isClosed?: boolean
}

export type VenueScheduleOverrideUpdateRequest = {
  opensAt?: string | null
  closesAt?: string | null
  isClosed?: boolean
  guestNote?: string | null
}

export type VenueScheduleOverrideRangeUpdateRequest = {
  fromDate: string
  toDate: string
  opensAt?: string | null
  closesAt?: string | null
  isClosed?: boolean
  guestNote?: string | null
}

export type VenuePublicCardSettingsResponse = {
  venueId: number
  name: string
  city?: string | null
  address?: string | null
  countryCode?: string | null
  formattedAddress?: string | null
  displayAddress?: string | null
  latitude?: number | null
  longitude?: number | null
  routeUrl?: string | null
  guestContact?: string | null
  cardDescription?: string | null
  region?: string | null
}

export type VenuePublicCardSettingsUpdateRequest = {
  name?: string
  city?: string | null
  address?: string | null
  countryCode?: string | null
  formattedAddress?: string | null
  latitude?: number | null
  longitude?: number | null
  guestContact?: string | null
  cardDescription?: string | null
  preserveAddress?: boolean
}

export type VenueLocationSuggestionKind = 'city' | 'address'

export type VenueLocationSuggestionItem = {
  id: string
  title: string
  subtitle?: string | null
  countryCode?: string | null
  city?: string | null
  address?: string | null
  formattedAddress?: string | null
  providerUri?: string | null
}

export type VenueLocationSuggestionsResponse = {
  items: VenueLocationSuggestionItem[]
  unavailable?: boolean
  message?: string | null
}

export type VenueLocationResolveRequest = {
  providerUri?: string | null
  query?: string | null
  countryCode?: string | null
  city?: string | null
}

export type VenueLocationResolvedItem = {
  countryCode?: string | null
  city?: string | null
  address?: string | null
  formattedAddress?: string | null
  latitude?: number | null
  longitude?: number | null
}

export type VenueLocationResolveResponse = {
  location?: VenueLocationResolvedItem | null
  unavailable?: boolean
  message?: string | null
}

export type VenueTableDto = {
  tableId: number
  tableNumber: number
  tableLabel: string
  isActive: boolean
  activeTokenIssuedAt?: string | null
}

export type VenueTablesResponse = {
  tables: VenueTableDto[]
}

export type VenueTableBatchCreateRequest = {
  count: number
  startNumber?: number
  prefix?: string
  tableNumbers?: number[]
}

export type VenueTableCreatedDto = {
  tableId: number
  tableNumber: number
  tableLabel: string
  activeTokenIssuedAt: string
}

export type VenueTableBatchCreateResponse = {
  count: number
  tables: VenueTableCreatedDto[]
}

export type VenueTableTokenRotateResponse = {
  tableId: number
  tableNumber: number
  tableLabel: string
  activeTokenIssuedAt: string
}

export type VenueTableRotateTokensRequest = {
  tableIds?: number[]
}

export type VenueTableRotateTokensResponse = {
  rotatedCount: number
  tableIds: number[]
}

export type VenueMenuResponse = {
  featuredVersion?: string
  photoUploadAvailable?: boolean
  venueId: number
  categories: VenueMenuCategoryDto[]
}

export type VenueMenuBootstrapResponse = {
  venueId: number
}

export type VenueMenuShiftCheckItemChangeRequest = {
  itemId: number
  expectedIsAvailable: boolean
  desiredIsAvailable: boolean
}

export type VenueMenuShiftCheckOptionChangeRequest = {
  optionId: number
  itemId: number
  expectedIsAvailable: boolean
  desiredIsAvailable: boolean
}

export type VenueMenuShiftCheckRequest = {
  items: VenueMenuShiftCheckItemChangeRequest[]
  options: VenueMenuShiftCheckOptionChangeRequest[]
}

export type VenueMenuShiftCheckResponse = {
  venueId: number
  categories: VenueMenuCategoryDto[]
  changedItemCount: number
  changedOptionCount: number
  reviewedItemCount: number
  reviewedOptionCount: number
  availableItemCount: number
  availableOptionCount: number
}

export type VenueMenuCategoryDto = {
  id: number
  name: string
  sortOrder: number
  isActive?: boolean
  categoryType: MenuSemanticType
  items: VenueMenuItemDto[]
}

export type VenueMenuItemDto = {
  id: number
  categoryId: number
  name: string
  priceMinor: number
  currency: string
  isAvailable: boolean
  sortOrder: number
  itemType?: MenuSemanticType | null
  description?: string | null
  photoId?: string | null
  featuredOrder?: number | null
  effectiveItemType: MenuSemanticType
  supportsBaseFlavorProfiles?: boolean
  missingBaseFlavorProfilesCount?: number
  options: VenueMenuOptionDto[]
}

export type VenueMenuOptionDto = {
  id: number
  itemId: number
  name: string
  priceDeltaMinor: number
  isAvailable: boolean
  sortOrder: number
}

export type VenueApplyBaseFlavorProfilesResponse = {
  itemId: number
  addedCount: number
  existingCount: number
  options: VenueMenuOptionDto[]
}

export type VenueCreateCategoryRequest = {
  name: string
  categoryType?: MenuSemanticType | null
}

export type VenueUpdateCategoryRequest = {
  name?: string | null
  categoryType?: MenuSemanticType | null
}

export type VenueCreateItemRequest = {
  description?: string | null
  categoryId: number
  name: string
  priceMinor: number
  currency: string
  isAvailable: boolean
  itemType?: MenuSemanticType | null
}

export type VenueUpdateItemRequest = {
  description?: string | null
  clearDescription?: boolean
  categoryId?: number | null
  name?: string | null
  priceMinor?: number | null
  currency?: string | null
  isAvailable?: boolean | null
  itemType?: MenuSemanticType | null
}

export type MenuSemanticType = 'HOOKAH' | 'TEA' | 'DRINK' | 'FOOD' | 'OTHER' | string

export type VenueAvailabilityRequest = {
  isAvailable: boolean
}

export type VenueReorderCategoriesRequest = {
  categoryIds: number[]
}

export type VenueReorderItemsRequest = {
  categoryId: number
  itemIds: number[]
}

export type VenueCreateOptionRequest = {
  itemId: number
  name: string
  priceDeltaMinor: number
  isAvailable: boolean
}

export type VenueUpdateOptionRequest = {
  name?: string | null
  priceDeltaMinor?: number | null
  isAvailable?: boolean | null
}

export type OrderQueueItemDto = {
  /** Entire order, including posted services. Not a balance due. */
  orderTotalMinor?: number | null
  currency?: string | null
  orderId: number
  batchId: number
  displayNumber?: number | null
  activeBatchesCount?: number | null
  tableNumber: string
  tableLabel: string
  createdAt: string
  comment?: string | null
  itemsCount: number
  status: 'new' | 'accepted' | 'cooking' | 'delivering' | 'delivered' | 'closed'
  pendingShiftExtension?: OrderPendingShiftExtensionDto | null
}

export type OrdersQueueResponse = {
  items: OrderQueueItemDto[]
  nextCursor?: string | null
}

export type OrderBatchItemDto = {
  batchItemId: number
  itemId: number
  name: string
  qty: number
  selectedOption?: OrderItemSelectedOptionDto | null
  preferenceNote?: string | null
  priceMinor?: number | null
  currency?: string | null
  lineGrossMinor: number
  manualDiscountMinor: number
  promoDiscountMinor: number
  linePayableMinor: number
  isPromotionReward?: boolean
  hasActivePromotionReward?: boolean
  isExcluded: boolean
  excludedReasonText?: string | null
  discountPercent?: number | null
  itemStatus: 'active' | 'canceled'
  canceledReasonCode?: string | null
  canceledReasonText?: string | null
  canceledAt?: string | null
  canceledByUserId?: number | null
}

export type OrderBillDiscountDto = {
  label: string
  discountMinor: number
  currency: string
  ruleType?: string | null
}

export type OrderBillServiceChargeDto = {
  id: number
  source: string
  sourceRequestId?: number | null
  label: string
  qty: number
  unitPriceMinor: number
  totalMinor: number
  currency: string
}

export type OrderBillExcludedItemDto = {
  batchId: number
  batchLabel: string
  tabId?: number | null
  tabType?: 'PERSONAL' | 'SHARED' | string | null
  tabDisplayLabel?: string | null
  batchItemId: number
  itemId: number
  name: string
  qty: number
  selectedOption?: OrderItemSelectedOptionDto | null
  preferenceNote?: string | null
  lineGrossMinor: number
  currency: string
  status: 'excluded' | 'canceled' | 'rejected_batch'
  reason?: string | null
}

export type OrderItemSelectedOptionDto = {
  optionId?: number | null
  name: string
  priceDeltaMinor: number
}

export type OrderBillDto = {
  grossTotalMinor: number
  manualDiscountTotalMinor: number
  promoDiscountTotalMinor: number
  loyaltyDiscountTotalMinor: number
  excludedTotalMinor: number
  canceledTotalMinor: number
  rejectedTotalMinor: number
  finalPayableTotalMinor: number
  currency: string
  promoDiscounts: OrderBillDiscountDto[]
  loyaltyDiscounts: OrderBillDiscountDto[]
  excludedItems: OrderBillExcludedItemDto[]
  serviceCharges?: OrderBillServiceChargeDto[]
}

export type OrderBatchDto = {
  batchId: number
  tabId?: number | null
  tabType?: 'PERSONAL' | 'SHARED' | string | null
  tabDisplayLabel?: string | null
  status: 'new' | 'accepted' | 'cooking' | 'delivering' | 'delivered' | 'closed'
  source: string
  comment?: string | null
  createdAt: string
  updatedAt: string
  rejectedReasonCode?: string | null
  rejectedReasonText?: string | null
  promotionDiscounts: OrderBillDiscountDto[]
  items: OrderBatchItemDto[]
}

export type OrderDetailDto = {
  orderId: number
  timezone?: string | null
  hasUnsettledSplitBill?: boolean
  supportsBatchActions?: boolean
  displayNumber?: number | null
  displayDate?: string | null
  venueId: number
  accountingShiftId?: number | null
  accountingShiftClosed?: boolean
  tableId: number | null
  tableNumber: string
  tableLabel: string
  status: 'new' | 'accepted' | 'cooking' | 'delivering' | 'delivered' | 'closed'
  createdAt: string
  updatedAt: string
  bill: OrderBillDto
  batches: OrderBatchDto[]
  pendingShiftExtension?: OrderPendingShiftExtensionDto | null
  loyaltyRewards?: { id: number; batchItemId: number; status: string; origin: string; correctionAllowed: boolean; venueFunded?: boolean }[]
  loyaltyExpenses?: { currency?: string | null; amountMinor: number; reason: string; resolved: boolean; id?: number; recordedAt?: string; actorUserId?: number; issuedAt?: string; correctionId?: number }[]
  loyaltyUnits?: { currency?: string | null; active?: boolean; id: number; batchId: number; batchItemId: number; unitIndex: number; qty: number; name: string; priceMinor: number | null; guestUserId: number; paymentFact: string; earnedAt: string | null; canCorrect: boolean; correctedAt: string | null; correctedBy: number | null; correctedByLabel: string | null; correctionReason: string | null }[]
  loyaltyHistory?: { id: string; action: 'DELIVERY_CONFIRMED' | 'DELIVERY_CORRECTED' | 'COMPENSATION_CANCELED'; result: string; actorUserId: number; occurredAt: string; reason: string | null; redemptionId: number; batchItemId: number; itemName: string; compensationCancellation: boolean }[] | null
}

export type OrderPendingShiftExtensionDto = {
  requestId: number
  orderId: number
  tableSessionId: number
  tabId: number
  tableId: number
  tableNumber: string
  tableLabel: string
  durationMinutes: number
  priceMinor: number
  currency: string
  requestedAt: string
  status: string
}

export type OrderDetailResponse = {
  order: OrderDetailDto
}

export type OrderStatusRequest = {
  batchId: number
  expectedTabId: number | null
  expectedStatus: OrderBatchDto['status']
  nextStatus: 'accepted' | 'delivered'
}

export type OrderStatusResponse = {
  orderId: number
  batchId?: number | null
  status: OrderBatchDto['status'] | 'rejected'
  updatedAt: string
}

export type OrderRejectRequest = {
  batchId: number
  expectedTabId: number | null
  expectedStatus: 'new'
  reasonCode: string
  reasonText?: string
}

export type OrderBillItemExcludeRequest = {
  reasonText: string
}

export type OrderBillItemDiscountRequest = {
  discountPercent: number
}

export type OrderBillItemAdjustmentResponse = {
  order: OrderDetailDto
}

export type OrderAuditEntryDto = {
  orderId: number
  actorUserId: number
  actorRole: string
  action: string
  fromStatus: string
  toStatus: string
  reasonCode?: string | null
  reasonText?: string | null
  createdAt: string
}

export type OrderAuditResponse = {
  items: OrderAuditEntryDto[]
}

export type ShiftExtensionRequestDto = {
  id: number
  venueId: number
  tableSessionId: number
  tableId: number
  tableNumber?: string | null
  tabId: number
  orderId: number
  requestedByUserId: number
  status: string
  durationMinutes: number
  priceMinor: number
  currency: string
  currentOrderableUntil: string
  requestedUntil: string
  comment?: string | null
  decidedByUserId?: number | null
  decidedAt?: string | null
  rejectReason?: string | null
  createdAt: string
  updatedAt: string
}

export type ShiftExtensionRequestsResponse = {
  items: ShiftExtensionRequestDto[]
}

export type ShiftExtensionDecisionRequest = {
  reasonText?: string | null
}

export type ShiftExtensionDecisionResponse = {
  request: ShiftExtensionRequestDto
  applied: boolean
}

export type ShiftExtensionSettingsDto = {
  venueId: number
  enabled: boolean
  durationMinutes: number
  priceMinor?: number | null
  priceRub?: string | null
  currency: string
  maxExtensionsPerSession?: number | null
  configured: boolean
}

export type ShiftExtensionSettingsResponse = {
  settings: ShiftExtensionSettingsDto
}

export type ShiftExtensionSettingsUpdateRequest = {
  enabled: boolean
  durationMinutes: number
  priceMinor?: number | null
  priceRub?: string | null
  currency?: string | null
  maxExtensionsPerSession?: number | null
}

export type MenuFeaturedResponse = {
  venueId: number
  itemIds: number[]
  version: string
  operationId: string
  appliedVersion: string
  replayed: boolean
}


export type VenueNotificationSettingsDto = {
  orders: boolean
  staffCalls: boolean
  cancellations: boolean
}

export type VenueVisitTabDto = {
  transferredToShared?: boolean
  sharedWithoutItems?: boolean
  tabId: number
  type: 'PERSONAL' | 'SHARED' | 'ANONYMOUS'
  label: string
  status: string
  canAddItems: boolean
}
