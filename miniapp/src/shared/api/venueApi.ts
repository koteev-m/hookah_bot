import type { VenueNotificationSettingsDto, VenueVisitTabDto } from './venueDtos'
import type { MenuFeaturedResponse } from './venueDtos'
import { requestApi, requestBinary, type RequestDependencies } from './request'
import type { OwnerBillingOverviewResponse } from './billingDtos'
import type {
  VenueApplyBaseFlavorProfilesResponse,
  VenueAvailabilityRequest,
  VenueBookingChangeRequest,
  VenueBookingCancelRequest,
  VenueBookingListResponse,
  VenueBookingQueueParams,
  VenueBookingMessageRequest,
  VenueBookingMessageResponse,
  VenueBookingSettingsResponse,
  VenueBookingSettingsUpdateRequest,
  VenueBookingStatusResponse,
  VenueCreateCategoryRequest,
  VenueCreateItemRequest,
  VenueCreateOptionRequest,
  VenueLocationResolveRequest,
  VenueLocationResolveResponse,
  VenueLocationSuggestionKind,
  VenueLocationSuggestionsResponse,
  VenuePromotionListResponse,
  VenuePromotionMutationRequest,
  VenuePromotionResponse,
  VenuePromotionStatusRequest,
  VenueFeedbackFilter,
  VenueFeedbackFollowUpResponse,
  VenueFeedbackResponse,
  VenueTableBatchCreateRequest,
  VenueTableBatchCreateResponse,
  VenueTableRotateTokensRequest,
  VenueTableRotateTokensResponse,
  VenueTableTokenRotateResponse,
  VenueTablesResponse,
  VenueMenuCategoryDto,
  VenueMenuBootstrapResponse,
  VenueMenuItemDto,
  VenueMenuOptionDto,
  VenueMenuResponse,
  VenueMenuShiftCheckRequest,
  VenueMenuShiftCheckResponse,
  VenuePublicCardSettingsResponse,
  VenuePublicCardSettingsUpdateRequest,
  VenuePublicReviewUrlResponse,
  VenuePublicReviewUrlUpdateRequest,
  VenueReorderCategoriesRequest,
  VenueReorderItemsRequest,
  VenueScheduleDayUpdateRequest,
  VenueScheduleOverrideRangeUpdateRequest,
  VenueScheduleOverrideUpdateRequest,
  VenueScheduleSettingsResponse,
  VenueStatsPeriod,
  VenueStatsResponse,
  VenueUpdateCategoryRequest,
  VenueUpdateItemRequest,
  VenueUpdateOptionRequest,
  OrderAuditResponse,
  OrderBillItemAdjustmentResponse,
  OrderBillItemDiscountRequest,
  OrderBillItemExcludeRequest,
  OrderDetailResponse,
  OrdersQueueResponse,
  OrderRejectRequest,
  OrderStatusRequest,
  OrderStatusResponse,
  ShiftExtensionDecisionRequest,
  ShiftExtensionDecisionResponse,
  ShiftExtensionRequestsResponse,
  ShiftExtensionSettingsResponse,
  ShiftExtensionSettingsUpdateRequest,
  StaffChatLinkCodeResponse,
  StaffChatTestResponse,
  VenueStaffCallActionResponse,
  VenueStaffCallsResponse,
  VenueStaffCallHistoryResponse,
  VenueMeResponse,
  VenueOwnershipResponse,
  VenueConnectionApplicationWriteRequest,
  VenueConnectionApplicationWriteResponse,
  VenueStaffChatStatusResponse,
  VenueStaffInviteAcceptRequest,
  VenueStaffInviteAcceptResponse,
  VenueStaffInviteRevokeResponse,
  VenueStaffInviteRequest,
  VenueStaffInviteResponse,
  VenueStaffListResponse,
  VenueStaffPendingInvitesResponse,
  VenueStaffProfileCreateFromMemberRequest,
  VenueStaffProfileCreateRequest,
  VenueStaffProfileDto,
  VenueStaffProfilesResponse,
  VenueStaffProfileUpdateRequest,
  VenueStaffModuleSettingsDto,
  VenueStaffModuleSettingsUpdateRequest,
  VenueStaffScheduleBatchRequest,
  VenueStaffScheduleBatchResponse,
  VenueStaffScheduleCancelRequest,
  VenueStaffScheduleCreateRequest,
  VenueStaffScheduleListResponse,
  VenueStaffScheduleMutationResponse,
  VenueStaffScheduleOwnListResponse,
  VenueStaffScheduleRestoreRequest,
  VenueStaffScheduleUpdateRequest,
  VenueStaffShiftResponse,
  VenueStaffShiftUpsertRequest,
  VenueStaffUpdateRoleRequest,
  VenueGuestPreviewResponse
} from './venueDtos'
import type {
  BookingThreadReconciliationResponse,
  SupportMessageCreateRequest,
  SupportMessageCreateResponse,
  SupportThreadDetailResponse,
  SupportThreadFilter,
  SupportThreadType,
  SupportThreadListResponse,
  VenueConversationUnreadCountResponse
} from './supportDtos'

export function isVenueAccessForUser(data: VenueMeResponse, userId: number | null) {
  return userId !== null && data?.userId === userId && Array.isArray(data.venues) &&
    data.venues.every(item => item != null && Number.isSafeInteger(item.venueId) && item.venueId > 0 &&
      ['OWNER', 'MANAGER', 'STAFF'].includes(item.role) && Array.isArray(item.permissions) &&
      item.permissions.every(permission => typeof permission === 'string'))
}

export async function venueGetMe(
  backendUrl: string,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueMeResponse>(backendUrl, '/api/venue/me', { signal }, deps)
}

export async function venueGetOwnership(
  backendUrl: string,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueOwnershipResponse>(backendUrl, '/api/venue/ownership', { signal }, deps)
}

export async function venueSubmitConnectionApplication(
  backendUrl: string,
  body: VenueConnectionApplicationWriteRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueConnectionApplicationWriteResponse>(
    backendUrl,
    '/api/venue/ownership/applications',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function venueUpdateConnectionApplication(
  backendUrl: string,
  requestId: number,
  body: VenueConnectionApplicationWriteRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueConnectionApplicationWriteResponse>(
    backendUrl,
    `/api/venue/ownership/applications/${requestId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function venueCancelConnectionApplication(
  backendUrl: string,
  requestId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueConnectionApplicationWriteResponse>(
    backendUrl,
    `/api/venue/ownership/applications/${requestId}/cancel`,
    { method: 'POST', signal },
    deps
  )
}

export function venueGetNotificationSettings(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal: AbortSignal
) {
  return requestApi<VenueNotificationSettingsDto>(
    backendUrl, `/api/venue/${venueId}/notification-settings`, { signal }, deps
  )
}

export function venueSetNotificationSetting(
  backendUrl: string,
  venueId: number,
  setting: keyof VenueNotificationSettingsDto,
  enabled: boolean,
  deps: RequestDependencies,
  signal: AbortSignal
) {
  return requestApi<VenueNotificationSettingsDto>(
    backendUrl,
    `/api/venue/${venueId}/notification-settings/${setting}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }), signal },
    deps
  )
}

export async function venueGetStaffModuleSettings(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffModuleSettingsDto>(
    backendUrl,
    `/api/venue/${venueId}/staff-module-settings`,
    { signal },
    deps
  )
}

export async function venueUpdateStaffModuleSettings(
  backendUrl: string,
  params: { venueId: number; body: VenueStaffModuleSettingsUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffModuleSettingsDto>(
    backendUrl,
    `/api/venue/${params.venueId}/staff-module-settings`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetGuestPreview(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueGuestPreviewResponse>(
    backendUrl,
    `/api/venue/${venueId}/guest-preview`,
    { signal },
    deps
  )
}

export async function venueGetGuestPreviewMedia(
  backendUrl: string,
  path: string,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestBinary(
    backendUrl,
    path,
    { signal },
    deps
  )
}

export async function venueGetPromotions(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePromotionListResponse>(
    backendUrl,
    `/api/venue/${venueId}/promotions`,
    { signal },
    deps
  )
}

export async function venueCreatePromotion(
  backendUrl: string,
  venueId: number,
  payload: VenuePromotionMutationRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePromotionResponse>(
    backendUrl,
    `/api/venue/${venueId}/promotions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal
    },
    deps
  )
}

export async function venueUpdatePromotion(
  backendUrl: string,
  venueId: number,
  promotionId: number,
  payload: VenuePromotionMutationRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePromotionResponse>(
    backendUrl,
    `/api/venue/${venueId}/promotions/${promotionId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal
    },
    deps
  )
}

export async function venueSetPromotionStatus(
  backendUrl: string,
  venueId: number,
  promotionId: number,
  payload: VenuePromotionStatusRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePromotionResponse>(
    backendUrl,
    `/api/venue/${venueId}/promotions/${promotionId}/status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal
    },
    deps
  )
}

export async function venueArchivePromotion(
  backendUrl: string,
  venueId: number,
  promotionId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePromotionResponse>(
    backendUrl,
    `/api/venue/${venueId}/promotions/${promotionId}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueGetStats(
  backendUrl: string,
  params: { venueId: number; period: VenueStatsPeriod },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ period: params.period })
  return requestApi<VenueStatsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/stats?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueGetFeedback(
  backendUrl: string,
  params: { venueId: number; filter: VenueFeedbackFilter; limit?: number; offset?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({
    filter: params.filter,
    limit: String(params.limit ?? 20),
    offset: String(params.offset ?? 0)
  })
  return requestApi<VenueFeedbackResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/feedback?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueOpenFeedbackFollowUp(
  backendUrl: string,
  params: { venueId: number; feedbackId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueFeedbackFollowUpResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/feedback/${params.feedbackId}/follow-up`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueGetSubscription(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal,
  outstandingAfterId?: number
) {
  const query = outstandingAfterId === undefined ? '' : `?outstandingAfterId=${outstandingAfterId}`
  return requestApi<OwnerBillingOverviewResponse>(
    backendUrl,
    `/api/venue/${venueId}/subscription${query}`,
    { signal },
    deps
  )
}

export async function venueEnsureSubscriptionCheckout(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies
) {
  return requestApi<OwnerBillingOverviewResponse>(
    backendUrl,
    `/api/venue/${venueId}/subscription/checkout`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    },
    deps
  )
}

export async function venueGetMenu(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(venueId) })
  return requestApi<VenueMenuResponse>(
    backendUrl,
    `/api/venue/menu?${search.toString()}`,
    { signal },
    deps
  )
}

function venueMenuPhotoPath(venueId: number, itemId: number, photoId?: string) {
  const reference = photoId ? `/${encodeURIComponent(photoId)}` : ''
  return `/api/venue/menu/items/${itemId}/photo${reference}?${new URLSearchParams({ venueId: String(venueId) })}`
}

export function venueGetMenuItemPhoto(
  backendUrl: string, venueId: number, itemId: number, photoId: string,
  deps: RequestDependencies, signal: AbortSignal
) {
  return requestBinary(backendUrl, venueMenuPhotoPath(venueId, itemId, photoId), { signal, cache: 'no-store' }, deps)
}

export function venueUploadMenuItemPhoto(
  backendUrl: string, venueId: number, itemId: number,
  upload: { file: File; requestId: string; previousId: string | null },
  deps: RequestDependencies, signal: AbortSignal
) {
  const headers = new Headers({
    'Content-Type': upload.file.type || 'application/octet-stream',
    'X-Media-Request-Id': upload.requestId
  })
  if (upload.previousId) headers.set('X-Media-Previous-Id', upload.previousId)
  return requestApi<{ photoId: string | null }>(backendUrl, venueMenuPhotoPath(venueId, itemId), {
    method: 'PUT', headers, body: upload.file, signal
  }, deps)
}

export function venueDeleteMenuItemPhoto(
  backendUrl: string, venueId: number, itemId: number, photoId: string,
  deps: RequestDependencies, signal: AbortSignal
) {
  return requestApi<{ photoId: string | null }>(backendUrl, venueMenuPhotoPath(venueId, itemId, photoId), {
    method: 'DELETE', signal
  }, deps)
}

export async function venueBootstrapMenu(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(venueId) })
  return requestApi<VenueMenuBootstrapResponse>(
    backendUrl,
    `/api/venue/menu/bootstrap?${search.toString()}`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueCompleteMenuShiftCheck(
  backendUrl: string,
  params: { venueId: number; body: VenueMenuShiftCheckRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuShiftCheckResponse>(
    backendUrl,
    `/api/venue/menu/shift-check?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetBookings(
  backendUrl: string,
  params: { venueId: number; view?: 'history'; bookingId?: number; queue?: VenueBookingQueueParams },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  if (params.view) search.set('view', params.view)
  if (params.bookingId != null) search.set('bookingId', String(params.bookingId))
  if (params.queue) {
    const { section, date, outcome, unread, cursor } = params.queue
    search.set('section', section)
    if (date) search.set('date', date)
    if (outcome) search.set('outcome', outcome)
    if (unread) search.set('unread', '1')
    if (cursor) search.set('cursor', cursor)
  }
  return requestApi<VenueBookingListResponse>(
    backendUrl,
    `/api/venue/bookings?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueConfirmBooking(
  backendUrl: string,
  params: { venueId: number; bookingId: number; tableId?: number; seatingRevision?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  if (params.tableId != null) search.set('tableId', String(params.tableId))
  if (params.seatingRevision != null) search.set('seatingRevision', String(params.seatingRevision))
  return requestApi<VenueBookingStatusResponse>(
    backendUrl,
    `/api/venue/bookings/${params.bookingId}/confirm?${search.toString()}`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueCancelBooking(
  backendUrl: string,
  params: { venueId: number; bookingId: number; body?: VenueBookingCancelRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueBookingStatusResponse>(
    backendUrl,
    `/api/venue/bookings/${params.bookingId}/cancel?${search.toString()}`,
    {
      method: 'POST',
      headers: params.body ? { 'Content-Type': 'application/json' } : undefined,
      body: params.body ? JSON.stringify(params.body) : undefined,
      signal
    },
    deps
  )
}

export async function venueSeatBooking(
  backendUrl: string,
  params: { venueId: number; bookingId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueBookingStatusResponse>(
    backendUrl,
    `/api/venue/bookings/${params.bookingId}/seat?${search.toString()}`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueNoShowBooking(
  backendUrl: string,
  params: { venueId: number; bookingId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueBookingStatusResponse>(
    backendUrl,
    `/api/venue/bookings/${params.bookingId}/no-show?${search.toString()}`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueChangeBooking(
  backendUrl: string,
  params: { venueId: number; bookingId: number; body: VenueBookingChangeRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueBookingStatusResponse>(
    backendUrl,
    `/api/venue/bookings/${params.bookingId}/change?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueMessageBookingGuest(
  backendUrl: string,
  params: { venueId: number; bookingId: number; body: VenueBookingMessageRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueBookingMessageResponse>(
    backendUrl,
    `/api/venue/bookings/${params.bookingId}/message?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetBookingSettings(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueBookingSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/booking-settings`,
    { signal },
    deps
  )
}

export async function venueUpdateBookingSettings(
  backendUrl: string,
  params: { venueId: number; body: VenueBookingSettingsUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueBookingSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/booking-settings`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetScheduleSettings(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule`,
    { signal },
    deps
  )
}

export async function venueUpdateScheduleDay(
  backendUrl: string,
  params: { venueId: number; weekday: number; body: VenueScheduleDayUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule/weekly/${params.weekday}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateScheduleOverride(
  backendUrl: string,
  params: { venueId: number; serviceDate: string; body: VenueScheduleOverrideUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule/overrides/${encodeURIComponent(params.serviceDate)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateScheduleOverrideRange(
  backendUrl: string,
  params: { venueId: number; body: VenueScheduleOverrideRangeUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule/override-ranges`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueReplaceScheduleOverrideRange(
  backendUrl: string,
  params: { venueId: number; fromDate: string; toDate: string; body: VenueScheduleOverrideRangeUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule/override-ranges/${encodeURIComponent(
      params.fromDate
    )}/${encodeURIComponent(params.toDate)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueDeleteScheduleOverride(
  backendUrl: string,
  params: { venueId: number; serviceDate: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule/overrides/${encodeURIComponent(params.serviceDate)}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueDeleteScheduleOverrideRange(
  backendUrl: string,
  params: { venueId: number; fromDate: string; toDate: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueScheduleSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/schedule/override-ranges/${encodeURIComponent(
      params.fromDate
    )}/${encodeURIComponent(params.toDate)}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueGetPublicCardSettings(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePublicCardSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/public-card`,
    { signal },
    deps
  )
}

export async function venueUpdatePublicCardSettings(
  backendUrl: string,
  params: { venueId: number; body: VenuePublicCardSettingsUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePublicCardSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/public-card`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetPublicReviewUrl(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePublicReviewUrlResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/public-review-url`,
    { signal },
    deps
  )
}

export async function venueUpdatePublicReviewUrl(
  backendUrl: string,
  params: { venueId: number; body: VenuePublicReviewUrlUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePublicReviewUrlResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/public-review-url`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueClearPublicReviewUrl(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenuePublicReviewUrlResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/public-review-url`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueGetLocationSuggestions(
  backendUrl: string,
  params: {
    venueId: number
    kind: VenueLocationSuggestionKind
    query: string
    countryCode: string
    city?: string | null
    sessionToken?: string | null
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({
    kind: params.kind,
    query: params.query,
    countryCode: params.countryCode
  })
  if (params.city) {
    search.set('city', params.city)
  }
  if (params.sessionToken) {
    search.set('sessionToken', params.sessionToken)
  }
  return requestApi<VenueLocationSuggestionsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/location/suggestions?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueResolveLocation(
  backendUrl: string,
  params: { venueId: number; body: VenueLocationResolveRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueLocationResolveResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/location/resolve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetSupportThreads(
  backendUrl: string,
  params: {
    venueId: number
    bookingId?: number | null
    filter?: SupportThreadFilter
    threadType?: SupportThreadType
    threadTypes?: SupportThreadType[]
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.bookingId != null) {
    search.set('bookingId', String(params.bookingId))
  }
  if (params.filter) {
    search.set('filter', params.filter)
  }
  if (params.threadType) {
    search.set('threadType', params.threadType)
  }
  if (params.threadTypes?.length) {
    search.set('threadTypes', params.threadTypes.join(','))
  }
  const suffix = search.toString() ? `?${search.toString()}` : ''
  return requestApi<SupportThreadListResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/threads${suffix}`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueGetConversationUnreadCount(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueConversationUnreadCountResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/unread-count`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueGetBookingThreadReconciliation(
  backendUrl: string,
  params: { venueId: number; bookingIds: number[] },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  if (
    !Number.isSafeInteger(params.venueId) ||
    params.venueId <= 0 ||
    params.bookingIds.length === 0 ||
    params.bookingIds.length > 100 ||
    params.bookingIds.some((bookingId) => !Number.isSafeInteger(bookingId) || bookingId <= 0) ||
    new Set(params.bookingIds).size !== params.bookingIds.length
  ) {
    return {
      ok: false as const,
      error: {
        status: 400,
        code: 'INVALID_INPUT',
        message: 'venueId и bookingIds должны содержать корректные уникальные положительные числа'
      }
    }
  }
  const search = new URLSearchParams({ bookingIds: params.bookingIds.join(',') })
  return requestApi<BookingThreadReconciliationResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/booking-threads?${search.toString()}`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueGetSupportThread(
  backendUrl: string,
  params: { venueId: number; threadId: number; threadTypes?: SupportThreadType[]; bookingId?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.threadTypes?.length) {
    search.set('threadTypes', params.threadTypes.join(','))
  }
  if (params.bookingId != null) search.set('bookingId', String(params.bookingId))
  const suffix = search.toString() ? `?${search.toString()}` : ''
  return requestApi<SupportThreadDetailResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/threads/${params.threadId}${suffix}`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueSendSupportThreadMessage(
  backendUrl: string,
  params: { venueId: number; threadId: number; body: SupportMessageCreateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportMessageCreateResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/threads/${params.threadId}/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueResolveSupportThread(
  backendUrl: string,
  params: { venueId: number; threadId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportThreadDetailResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/threads/${params.threadId}/resolve`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueReopenSupportThread(
  backendUrl: string,
  params: { venueId: number; threadId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportThreadDetailResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/threads/${params.threadId}/reopen`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueEscalateSupportThread(
  backendUrl: string,
  params: { venueId: number; threadId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<SupportThreadDetailResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/support/threads/${params.threadId}/escalate`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueCreateCategory(
  backendUrl: string,
  params: { venueId: number; body: VenueCreateCategoryRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuCategoryDto>(
    backendUrl,
    `/api/venue/menu/categories?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateCategory(
  backendUrl: string,
  params: { venueId: number; categoryId: number; body: VenueUpdateCategoryRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuCategoryDto>(
    backendUrl,
    `/api/venue/menu/categories/${params.categoryId}?${search.toString()}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueDeleteCategory(
  backendUrl: string,
  params: { venueId: number; categoryId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/menu/categories/${params.categoryId}?${search.toString()}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueCreateItem(
  backendUrl: string,
  params: { venueId: number; body: VenueCreateItemRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuItemDto>(
    backendUrl,
    `/api/venue/menu/items?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateItem(
  backendUrl: string,
  params: { venueId: number; itemId: number; body: VenueUpdateItemRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuItemDto>(
    backendUrl,
    `/api/venue/menu/items/${params.itemId}?${search.toString()}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueDeleteItem(
  backendUrl: string,
  params: { venueId: number; itemId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/menu/items/${params.itemId}?${search.toString()}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueReorderCategories(
  backendUrl: string,
  params: { venueId: number; body: VenueReorderCategoriesRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/menu/reorder/categories?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueReorderItems(
  backendUrl: string,
  params: { venueId: number; body: VenueReorderItemsRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/menu/reorder/items?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueSetItemAvailability(
  backendUrl: string,
  params: { venueId: number; itemId: number; body: VenueAvailabilityRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuItemDto>(
    backendUrl,
    `/api/venue/menu/items/${params.itemId}/availability?${search.toString()}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueCreateOption(
  backendUrl: string,
  params: { venueId: number; body: VenueCreateOptionRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuOptionDto>(
    backendUrl,
    `/api/venue/menu/options?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueApplyBaseFlavorProfiles(
  backendUrl: string,
  params: { venueId: number; itemId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueApplyBaseFlavorProfilesResponse>(
    backendUrl,
    `/api/venue/menu/items/${params.itemId}/base-flavor-profiles?${search.toString()}`,
    {
      method: 'POST',
      signal
    },
    deps
  )
}

export async function venueUpdateOption(
  backendUrl: string,
  params: { venueId: number; optionId: number; body: VenueUpdateOptionRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuOptionDto>(
    backendUrl,
    `/api/venue/menu/options/${params.optionId}?${search.toString()}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueSetOptionAvailability(
  backendUrl: string,
  params: { venueId: number; optionId: number; body: VenueAvailabilityRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueMenuOptionDto>(
    backendUrl,
    `/api/venue/menu/options/${params.optionId}/availability?${search.toString()}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueDeleteOption(
  backendUrl: string,
  params: { venueId: number; optionId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/menu/options/${params.optionId}?${search.toString()}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueCreateStaffChatLinkCode(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<StaffChatLinkCodeResponse>(
    backendUrl,
    `/api/venue/${venueId}/staff-chat/link-code`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueCreateChatLinkCode(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return venueCreateStaffChatLinkCode(backendUrl, venueId, deps, signal)
}

export type StaffChatDeliveryStatus = 'QUEUED' | 'RETRY_PENDING' | 'TELEGRAM_ACCEPTED' | 'FAILED' | 'POLICY_SKIPPED' | 'UNKNOWN'
export type StaffChatDeliveryError = 'RATE_LIMIT' | 'TELEGRAM_REJECTED' | 'LOCAL_VALIDATION' | 'CHAT_AUTHORITY' | 'TRANSPORT_UNCERTAIN'
export type StaffChatNotificationEntry = {
  callId: number
  kind: 'BILL_REQUEST' | 'STAFF_CALL'
  createdAt: string
  deliveryStatus: StaffChatDeliveryStatus
  deliveryAt?: string | null
  errorCategory?: StaffChatDeliveryError | null
  callback?: { status: 'ACK_APPLIED' | 'DONE_APPLIED'; occurredAt: string } | null
}

export function venueGetStaffChatNotificationHistory(
  backendUrl: string,
  venueId: number,
  before: number | null,
  deps: RequestDependencies,
  signal: AbortSignal
) {
  const query = before == null ? '' : `?before=${before}`
  return requestApi<{ items: StaffChatNotificationEntry[]; nextBefore?: number | null }>(
    backendUrl, `/api/venue/${venueId}/staff-chat/notification-history${query}`, { signal }, deps
  )
}

export async function venueGetStaffChatStatus(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffChatStatusResponse>(
    backendUrl,
    `/api/venue/${venueId}/staff-chat`,
    { signal },
    deps
  )
}

export async function venueGetStaffCalls(
  backendUrl: string,
  params: { venueId: number; limit?: number; callId?: number; before?: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.callId) search.set('callId', String(params.callId))
  if (params.before) search.set('before', params.before)
  if (params.limit) {
    search.set('limit', String(params.limit))
  }
  const suffix = search.toString() ? `?${search.toString()}` : ''
  return requestApi<VenueStaffCallsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff-calls${suffix}`,
    { signal },
    deps
  )
}

export function venueGetStaffCallHistory(
  backendUrl: string,
  venueId: number,
  before: string | null,
  deps: RequestDependencies,
  signal: AbortSignal
) {
  const suffix = before ? `?${new URLSearchParams({ before })}` : ''
  return requestApi<VenueStaffCallHistoryResponse>(
    backendUrl, `/api/venue/${venueId}/staff-calls/history${suffix}`, { signal }, deps
  )
}

export async function venueAckStaffCall(
  backendUrl: string,
  params: { venueId: number; staffCallId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffCallActionResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff-calls/${params.staffCallId}/ack`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueDoneStaffCall(
  backendUrl: string,
  params: { venueId: number; staffCallId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffCallActionResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff-calls/${params.staffCallId}/done`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueGetChatLinkStatus(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return venueGetStaffChatStatus(backendUrl, venueId, deps, signal)
}

export async function venueUnlinkStaffChat(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/${venueId}/staff-chat/unlink`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueSendStaffChatTestMessage(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<StaffChatTestResponse>(
    backendUrl,
    `/api/venue/${venueId}/staff-chat/test`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueUnlinkChat(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return venueUnlinkStaffChat(backendUrl, venueId, deps, signal)
}

export async function venueGetStaff(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffListResponse>(
    backendUrl,
    `/api/venue/${venueId}/staff`,
    { signal },
    deps
  )
}

export async function venueGetStaffProfiles(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffProfilesResponse>(
    backendUrl,
    `/api/venue/${venueId}/staff/profiles`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueCreateStaffProfile(
  backendUrl: string,
  params: { venueId: number; body: VenueStaffProfileCreateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffProfileDto>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/profiles`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueCreateStaffProfileFromMember(
  backendUrl: string,
  params: { venueId: number; body: VenueStaffProfileCreateFromMemberRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffProfileDto>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/profiles/from-member`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateStaffProfile(
  backendUrl: string,
  params: { venueId: number; profileId: number; body: VenueStaffProfileUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffProfileDto>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/profiles/${params.profileId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venuePublishStaffProfile(
  backendUrl: string,
  params: { venueId: number; profileId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffProfileDto>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/profiles/${params.profileId}/publish`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueHideStaffProfile(
  backendUrl: string,
  params: { venueId: number; profileId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffProfileDto>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/profiles/${params.profileId}/hide`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueUpsertTodayStaffShift(
  backendUrl: string,
  params: { venueId: number; profileId: number; body: VenueStaffShiftUpsertRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffShiftResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/profiles/${params.profileId}/today-shift`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetStaffSchedule(
  backendUrl: string,
  params: { venueId: number; from: string; to: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ from: params.from, to: params.to })
  return requestApi<VenueStaffScheduleListResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts?${search.toString()}`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueGetMyStaffSchedule(
  backendUrl: string,
  params: { venueId: number; from: string; to: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ from: params.from, to: params.to })
  return requestApi<VenueStaffScheduleOwnListResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts/me?${search.toString()}`,
    { signal, cache: 'no-store' },
    deps
  )
}

export async function venueCreateStaffScheduleShift(
  backendUrl: string,
  params: { venueId: number; body: VenueStaffScheduleCreateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffScheduleMutationResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueBatchStaffScheduleShifts(
  backendUrl: string,
  params: { venueId: number; body: VenueStaffScheduleBatchRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffScheduleBatchResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts/batch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateStaffScheduleShift(
  backendUrl: string,
  params: {
    venueId: number
    shiftId: number
    body: VenueStaffScheduleUpdateRequest
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffScheduleMutationResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts/${params.shiftId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueCancelStaffScheduleShift(
  backendUrl: string,
  params: {
    venueId: number
    shiftId: number
    body: VenueStaffScheduleCancelRequest
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffScheduleMutationResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts/${params.shiftId}/cancel`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueRestoreStaffScheduleShift(
  backendUrl: string,
  params: {
    venueId: number
    shiftId: number
    body: VenueStaffScheduleRestoreRequest
  },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffScheduleMutationResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/shifts/${params.shiftId}/restore`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueCreateInvite(
  backendUrl: string,
  params: { venueId: number; body: VenueStaffInviteRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffInviteResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/invites`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetPendingStaffInvites(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffPendingInvitesResponse>(
    backendUrl,
    `/api/venue/${venueId}/staff/invites`,
    { signal },
    deps
  )
}

export async function venueReissueStaffInvite(
  backendUrl: string,
  params: { venueId: number; handle: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffInviteResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/invites/${encodeURIComponent(params.handle)}/reissue`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueRevokeStaffInvite(
  backendUrl: string,
  params: { venueId: number; handle: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffInviteRevokeResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/invites/${encodeURIComponent(params.handle)}/revoke`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueAcceptInvite(
  backendUrl: string,
  body: VenueStaffInviteAcceptRequest,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffInviteAcceptResponse>(
    backendUrl,
    '/api/venue/staff/invites/accept',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    },
    deps
  )
}

export async function venueUpdateRole(
  backendUrl: string,
  params: { venueId: number; userId: number; body: VenueStaffUpdateRoleRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<VenueStaffListResponse['members'][number]>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/${params.userId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueRemoveStaff(
  backendUrl: string,
  params: { venueId: number; userId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<{ ok: boolean }>(
    backendUrl,
    `/api/venue/${params.venueId}/staff/${params.userId}`,
    { method: 'DELETE', signal },
    deps
  )
}

export async function venueGetTables(
  backendUrl: string,
  venueId: number,
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(venueId) })
  return requestApi<VenueTablesResponse>(
    backendUrl,
    `/api/venue/tables?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueCreateTablesBatch(
  backendUrl: string,
  params: { venueId: number; body: VenueTableBatchCreateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueTableBatchCreateResponse>(
    backendUrl,
    `/api/venue/tables/batch-create?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueRotateTableToken(
  backendUrl: string,
  params: { venueId: number; tableId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueTableTokenRotateResponse>(
    backendUrl,
    `/api/venue/tables/${params.tableId}/rotate-token?${search.toString()}`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueRotateTableTokens(
  backendUrl: string,
  params: { venueId: number; body: VenueTableRotateTokensRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<VenueTableRotateTokensResponse>(
    backendUrl,
    `/api/venue/tables/rotate-tokens?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueExportQrPackage(
  backendUrl: string,
  params: { venueId: number; format: 'zip' | 'pdf' | 'png'; tableId?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({
    venueId: String(params.venueId),
    format: params.format
  })
  if (params.tableId != null) search.set('tableId', String(params.tableId))
  return requestBinary(
    backendUrl,
    `/api/venue/tables/qr-package?${search.toString()}`,
    { signal },
    deps
  )
}

export function venueGetTableLink(
  backendUrl: string,
  params: { venueId: number; tableId: number },
  deps: RequestDependencies
) {
  const search = new URLSearchParams({ venueId: String(params.venueId), format: 'link', tableId: String(params.tableId) })
  return requestApi<{ url: string }>(backendUrl, `/api/venue/tables/qr-package?${search}`, { cache: 'no-store' }, deps)
}

export async function venueSendQrToTelegram(
  backendUrl: string,
  params: { venueId: number; format: 'pdf' | 'png'; tableId?: number },
  deps: RequestDependencies
) {
  return requestApi<{ sent: boolean }>(
    backendUrl,
    `/api/venue/tables/qr-delivery?venueId=${params.venueId}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format: params.format, tableId: params.tableId }) },
    deps
  )
}

export async function venueGetOrdersQueue(
  backendUrl: string,
  params: { venueId: number; status?: string; limit?: number; cursor?: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  if (params.status) {
    search.set('status', params.status)
  }
  if (params.limit) {
    search.set('limit', String(params.limit))
  }
  if (params.cursor) {
    search.set('cursor', params.cursor)
  }
  return requestApi<OrdersQueueResponse>(
    backendUrl,
    `/api/venue/orders/queue?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueGetOrderDetail(
  backendUrl: string,
  params: { venueId: number; orderId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderDetailResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueGetOrderAudit(
  backendUrl: string,
  params: { venueId: number; orderId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderAuditResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/audit?${search.toString()}`,
    { signal },
    deps
  )
}

export async function venueUpdateOrderBatchStatus(
  backendUrl: string,
  params: { venueId: number; orderId: number; body: OrderStatusRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderStatusResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/status?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueRejectOrderBatch(
  backendUrl: string,
  params: { venueId: number; orderId: number; body: OrderRejectRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderStatusResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/reject?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueCloseOrder(
  backendUrl: string,
  params: { venueId: number; orderId: number; expectedBatchIds: number[]; expectedSessionId?: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderStatusResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/close?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedBatchIds: params.expectedBatchIds, expectedSessionId: params.expectedSessionId }),
      signal
    },
    deps
  )
}

export async function venueExcludeOrderItem(
  backendUrl: string,
  params: { venueId: number; orderId: number; batchItemId: number; body: OrderBillItemExcludeRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderBillItemAdjustmentResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/items/${params.batchItemId}/exclude?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueRestoreOrderItem(
  backendUrl: string,
  params: { venueId: number; orderId: number; batchItemId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderBillItemAdjustmentResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/items/${params.batchItemId}/restore?${search.toString()}`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueSetOrderItemDiscount(
  backendUrl: string,
  params: { venueId: number; orderId: number; batchItemId: number; body: OrderBillItemDiscountRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<OrderBillItemAdjustmentResponse>(
    backendUrl,
    `/api/venue/orders/${params.orderId}/items/${params.batchItemId}/discount?${search.toString()}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueGetShiftExtensionRequests(
  backendUrl: string,
  params: { venueId: number; status?: string },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  const search = new URLSearchParams()
  if (params.status) {
    search.set('status', params.status)
  }
  const suffix = search.toString() ? `?${search.toString()}` : ''
  return requestApi<ShiftExtensionRequestsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/shift-extension-requests${suffix}`,
    { signal },
    deps
  )
}

export async function venueGetShiftExtensionSettings(
  backendUrl: string,
  params: { venueId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<ShiftExtensionSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/shift-extension-settings`,
    { signal },
    deps
  )
}

export async function venueUpdateShiftExtensionSettings(
  backendUrl: string,
  params: { venueId: number; body: ShiftExtensionSettingsUpdateRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<ShiftExtensionSettingsResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/shift-extension-settings`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueApproveShiftExtensionRequest(
  backendUrl: string,
  params: { venueId: number; requestId: number },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<ShiftExtensionDecisionResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/shift-extension-requests/${params.requestId}/approve`,
    { method: 'POST', signal },
    deps
  )
}

export async function venueRejectShiftExtensionRequest(
  backendUrl: string,
  params: { venueId: number; requestId: number; body: ShiftExtensionDecisionRequest },
  deps: RequestDependencies,
  signal?: AbortSignal
) {
  return requestApi<ShiftExtensionDecisionResponse>(
    backendUrl,
    `/api/venue/${params.venueId}/shift-extension-requests/${params.requestId}/reject`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
      signal
    },
    deps
  )
}

export async function venueUpdateFeatured(
  backendUrl: string,
  params: { venueId: number; itemIds: number[]; expectedVersion: string; operationId: string },
  deps: RequestDependencies
) {
  const search = new URLSearchParams({ venueId: String(params.venueId) })
  return requestApi<MenuFeaturedResponse>(backendUrl, `/api/venue/menu/featured?${search}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemIds: params.itemIds, expectedVersion: params.expectedVersion, operationId: params.operationId })
  }, deps)
}

export function venueGetVisitTabs(url: string, venueId: number, visitId: number, deps: RequestDependencies, signal: AbortSignal) {
  return requestApi<{ tabs: VenueVisitTabDto[] }>(url, `/api/venue/visits/${visitId}/tabs?venueId=${venueId}`, { signal }, deps)
}

export function venueCreateVisitTab(url: string, venueId: number, visitId: number, body: { requestId: string; label?: string }, deps: RequestDependencies, signal: AbortSignal) {
  return requestApi<VenueVisitTabDto>(url, `/api/venue/visits/${visitId}/tabs?venueId=${venueId}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal
  }, deps)
}
