import type { GuestVenueAvailabilityDto } from './venueDtos'

export type OwnerBillingInvoiceDto = {
  id: number
  periodStart: string
  periodEnd: string
  dueAt: string
  dueDate?: string | null
  amountMinor: number
  currency: string
  status: string
  checkoutUrl?: string | null
  paidAt?: string | null
}

export type OutstandingInvoicePage = {
  items: OwnerBillingInvoiceDto[]
  hasMore: boolean
  nextAfterId?: number | null
}

export type OwnerBillingOverviewResponse = {
  venueId: number
  subscriptionStatus: string
  venueStatus?: string | null
  guestAvailability?: GuestVenueAvailabilityDto | null
  subscriptionBlocksGuest?: boolean | null
  trialEndAt?: string | null
  paidStartAt?: string | null
  lifecycleUpdatedAt?: string | null
  settingsTrialEndDate?: string | null
  settingsPaidStartDate?: string | null
  priceMinor?: number | null
  currency?: string | null
  basePaidThrough?: string | null
  paidThrough?: string | null
  nextPaymentDate?: string | null
  nextInvoicePeriodStart?: string | null
  nextInvoicePeriodEnd?: string | null
  courtesyUntil?: string | null
  courtesyDays?: number | null
  lastCourtesyDays?: number | null
  lastCourtesyReason?: string | null
  lastCourtesyCreatedAt?: string | null
  paymentAvailable: boolean
  invoiceCorrectionAvailable?: boolean
  platformCheckoutEnsureAvailable?: boolean
  checkoutEnsureAvailable: boolean
  unavailableReason?: string | null
  checkoutUrl?: string | null
  payableInvoice?: OwnerBillingInvoiceDto | null
  outstandingInvoices?: OutstandingInvoicePage | null
  invoices: OwnerBillingInvoiceDto[]
}
