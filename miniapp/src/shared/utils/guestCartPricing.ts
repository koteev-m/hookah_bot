import { getItemMeta } from '../state/itemCache'
import type { CartLine } from '../state/cartStore'
import { formatPrice } from '../ui/price'

export function isLoyaltyDiscount(ruleType: string | null | undefined, label: string): boolean {
  if (ruleType?.trim()) return ruleType.toUpperCase() === 'LOYALTY_NTH_HOOKAH'
  return label.toLowerCase().includes('лояльность')
}

export function guestCartLinePrice(line: CartLine) {
  const item = getItemMeta(line.itemId)
  if (!item) return null
  const option = item.options?.find(candidate => candidate.id === line.selectedOptionId)
  const delta = line.priceDeltaMinor ?? option?.priceDeltaMinor
  if (line.selectedOptionId != null && delta == null) return null
  return { amountMinor: item.priceMinor + (delta ?? 0), currency: item.currency }
}

export function formatGuestCartEstimate(lines: Iterable<CartLine>): string | null {
  const totals = new Map<string, number>()
  for (const line of lines) {
    const price = guestCartLinePrice(line)
    if (!price) return null
    totals.set(price.currency, (totals.get(price.currency) ?? 0) + price.amountMinor * line.qty)
  }
  return Array.from(totals, ([currency, total]) => formatPrice(total, currency)).join(' + ') || null
}
