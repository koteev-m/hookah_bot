import type { OwnerBillingOverviewResponse } from '../api/billingDtos'
import { visibleBillingInvoices } from './billingDates'

export function subscriptionStatusLabel(status?: string | null): string {
  switch (status?.trim().toLowerCase()) {
    case 'trial': return 'Пробный период'
    case 'active': return 'Активна'
    case 'past_due': return 'Просрочена'
    case 'canceled': return 'Отменена'
    case 'suspended': return 'Приостановлена'
    case 'suspended_by_platform': return 'Заблокирована платформой'
    case 'unknown': return 'Не подтверждена'
    default: return 'Не подтверждена'
  }
}

export function invoiceStatusLabel(status: string): string {
  switch (status.toUpperCase()) {
    case 'OPEN': return 'Открыт'
    case 'PAST_DUE': return 'Просрочен'
    case 'PAID': return 'Оплачен'
    case 'VOID': return 'Аннулирован'
    case 'DRAFT': return 'Черновик'
    default: return 'Статус не подтверждён'
  }
}

export function currentPayableInvoice(overview: OwnerBillingOverviewResponse) {
  return overview.payableInvoice
    ?? visibleBillingInvoices(overview).find(invoice => invoice.status === 'OPEN' || invoice.status === 'PAST_DUE')
    ?? null
}

export function subscriptionBlocksGuest(overview: OwnerBillingOverviewResponse) {
  return overview.subscriptionBlocksGuest ?? overview.guestAvailability?.reason === 'SUBSCRIPTION_BLOCKED'
}
