import type { OrderBatchDto, VenueVisitTabDto } from '../api/venueDtos'

// Browser and Mini App checkouts share the same persisted MINIAPP source.
export function venueOrderSource(source?: string) {
  switch (source) {
    case 'MINIAPP': return 'Цифровой заказ'
    case 'CHAT': return 'Telegram'
    case 'STAFF': return 'Заказ персонала'
    case 'MANUAL': return 'Запись совершённой продажи'
    case 'MIXED': return 'Смешанный заказ'
    case 'SERVICE_CHARGE': return 'Услуга в счёте'
    default: return 'Источник не указан'
  }
}

// One id can occur in many batches. Only distinct bills need a discriminator.
function distinctLabels(labels: Map<number, string>) {
  const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  if (new Set([...labels.values()].map(key)).size !== labels.size) {
    // Mark the whole list: a user label may already end in another bill's number.
    for (const [id, label] of labels) labels.set(id, `№${id} · ${label}`)
  }
  return labels
}

export function staffTabs(tabs: VenueVisitTabDto[]) {
  const labels = distinctLabels(new Map(tabs.map(tab => [tab.tabId, tab.label])))
  return tabs.map(tab => ({ ...tab, label: labels.get(tab.tabId)! }))
}

export function staffBatches(batches: OrderBatchDto[], tabs: VenueVisitTabDto[] = []) {
  const labels = new Map<number, string>()
  for (const batch of batches) {
    if (batch.tabId != null && batch.tabDisplayLabel) labels.set(batch.tabId, batch.tabDisplayLabel)
  }
  for (const tab of tabs) labels.set(tab.tabId, tab.label)
  distinctLabels(labels)
  return batches.map(batch => batch.tabId != null && labels.has(batch.tabId)
    ? { ...batch, tabDisplayLabel: labels.get(batch.tabId)! } : batch)
}
