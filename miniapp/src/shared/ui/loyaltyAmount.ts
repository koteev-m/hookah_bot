import { exactMoney } from './venueStatsFormat'

export function loyaltyAmount(amount: number | null, currency?: string | null) {
  const unknown = 'Сумма требует сверки'
  if (!currency || !Number.isSafeInteger(amount)) return unknown
  const value = exactMoney(String(amount), currency)
  if (value === 'Недостаточно данных') return unknown
  return value.replace(/RUB$/, '₽').replace(/EUR$/, '€').replace(/USD$/, '$')
}
