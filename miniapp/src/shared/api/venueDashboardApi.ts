import type { Duty } from './venueDuty'
import type { GuestVenueAvailabilityDto } from './venueDtos'
import { requestApi, type RequestDependencies } from './request'

export type AttentionEvent = {
  id: string
  kind: 'ORDER_CREATED' | 'BATCH_ADDED' | 'STAFF_CALL_CREATED' | 'BOOKING_PENDING' | 'BOOKING_MESSAGE' | 'ORDER_SEND_UNKNOWN'
  createdAt: string
  orderId: number | null
  callId: number | null
  batchId?: number | null
  bookingId?: number | null
  threadId?: number | null
  scheduledAt?: string | null
  billRequest?: boolean
  tableId?: number | null
  tableNumber: number | null
}

export type DashboardSnapshot = {
  orderRevision?: string
  duty?: Duty | null
  venueId: number
  userId: number
  role: string
  permissions: string[]
  monitoringVersion: 2 | 3
  eventCapacity: number
  attentionComplete: boolean
  attentionTotalAtLeast: number
  attention: AttentionEvent[]
  activeOrders: number
  callsInWork: number
  bookingsPending: number | null
  bookingsUpcoming?: number | null
  occupiedTables: number | null
  activeTables: number | null
  unavailableItems: number | null
  unavailableOptions: number | null
  accountingOpenedAt: string | null
  accountingOpenedAtDisplay?: string | null
  staffChatLinked: boolean | null
  venueStatus: string
  subscriptionStatus: string | null
  guestAvailability?: GuestVenueAvailabilityDto | null
  refreshedAt: string
}

export async function venueGetDashboard(backendUrl: string, venueId: number, deps: RequestDependencies, signal: AbortSignal) {
  let orderRevision: string | undefined
  const result = await requestApi<DashboardSnapshot>(backendUrl, `/api/venue/${venueId}/dashboard?monitoringVersion=3`,
    { signal, cache: 'no-store' }, { ...deps, onOrderRevision: value => { orderRevision = value } }, 131072)
  if (result.ok && orderRevision) result.data.orderRevision = orderRevision
  return result
}
