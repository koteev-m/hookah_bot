import {
  platformCorrectInvoice, platformPreviewInvoiceCorrection,
  type InvoiceCorrectionRequest, type InvoiceCorrectionResult, type InvoiceCorrectionTerms
} from '../shared/api/platformApi'
import type { RequestDependencies } from '../shared/api/request'
import { getTelegramContext } from '../shared/telegram'
import { formatBillingDate } from '../shared/ui/billingDates'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'

type CorrectionOptions = {
  backendUrl: string
  venueId: number
  invoiceId: number
  actor: number | null
  deps: RequestDependencies
  isCurrent: () => boolean
  confirmationScope: () => number | null
  onApplied: (result: InvoiceCorrectionResult) => void
}

type PendingCorrection = { key: string; expected: InvoiceCorrectionRequest['expected']; courtesyDays: number }

function operationPrefix(options: Pick<CorrectionOptions, 'backendUrl' | 'actor' | 'venueId'>) {
  return `invoice-correction:${options.backendUrl}:${options.actor}:${options.venueId}:`
}

function operationSlot(options: CorrectionOptions) {
  return operationPrefix(options) + options.invoiceId
}

function pendingCorrection(options: CorrectionOptions): PendingCorrection | null {
  try {
    const value = sessionStorage.getItem(operationSlot(options))
    return value ? JSON.parse(value) as PendingCorrection : null
  } catch {
    return null
  }
}

export function pendingInvoiceCorrectionIds(options: Pick<CorrectionOptions, 'backendUrl' | 'actor' | 'venueId'>) {
  try {
    const prefix = operationPrefix(options)
    return Object.keys(sessionStorage).filter(key => key.startsWith(prefix))
      .map(key => Number(key.slice(prefix.length))).filter(id => Number.isSafeInteger(id) && id > 0)
  } catch {
    return []
  }
}

export function mountPlatformInvoiceCorrection(options: CorrectionOptions, menuButton: HTMLButtonElement) {
  const form = el('form', { className: 'venue-form-grid' }) as HTMLFormElement
  const reason = document.createElement('textarea')
  reason.className = 'venue-input'
  reason.required = true
  reason.maxLength = 500
  const days = document.createElement('input')
  days.type = 'number'
  days.min = '0'
  days.max = '2147483647'
  days.step = '1'
  days.value = '0'
  days.className = 'venue-input'
  const feedback = el('p', { className: 'venue-order-sub' })
  feedback.setAttribute('role', 'status')
  const submit = el('button', { text: 'Проверить исправление' }) as HTMLButtonElement
  submit.type = 'submit'
  const cancel = el('button', { className: 'button-secondary', text: 'Закрыть' }) as HTMLButtonElement
  cancel.type = 'button'
  cancel.addEventListener('click', () => {
    form.remove()
    menuButton.hidden = false
    menuButton.focus()
  })
  const reasonLabel = el('label', { text: 'Причина исправления' })
  const daysLabel = el('label', { text: 'Бесплатные дни при пересечении со счётом' })
  append(reasonLabel, reason)
  append(daysLabel, days)
  append(form, reasonLabel, daysLabel, feedback, submit, cancel)
  menuButton.after(form)
  menuButton.hidden = true
  reason.focus()

  let pending = pendingCorrection(options)
  const showPending = () => {
    if (!pending) return
    days.value = String(pending.courtesyDays)
    days.disabled = true
    feedback.textContent = 'Исход запроса неизвестен. Введите прежнюю причину и повторите то же исправление.'
    submit.textContent = 'Повторить исправление'
  }
  showPending()
  const terms = (value: InvoiceCorrectionTerms) =>
    `${formatBillingDate(value.periodStart)} — ${formatBillingDate(value.periodEnd)} · ${formatPrice(value.amountMinor, value.currency)}`

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const scope = options.confirmationScope()
    const stillCurrent = () =>
      scope != null && options.confirmationScope() === scope &&
      options.actor != null && getTelegramContext().telegramUserId === options.actor && options.isCurrent() && form.isConnected
    if (submit.disabled || !stillCurrent() || !reason.value.trim()) return
    const deps: RequestDependencies = {
      ...options.deps,
      getAccessToken: async () => {
        const session = await options.deps.getAccessToken()
        return stillCurrent()
          ? session
          : { ok: false, error: { status: 409, message: 'Контекст изменился. Откройте заведение заново.' } }
      }
    }
    const explanation = reason.value.trim()
    const requestedDays = pending?.courtesyDays ?? Number(days.value)
    submit.disabled = true
    days.disabled = true
    cancel.disabled = true
    reason.disabled = true
    try {
      if (!pending) {
        const preview = await platformPreviewInvoiceCorrection(
          options.backendUrl, options.venueId, options.invoiceId, requestedDays, deps
        )
        if (!stillCurrent()) return
        if (!preview.ok) {
          feedback.textContent = preview.error.message ?? 'Не удалось проверить исправление. Повторите запрос.'
          return
        }
        const { original, replacement, courtesyUntil } = preview.data
        const summary = [
          `Счёт #${options.invoiceId} будет аннулирован (${terms(original)}).`,
          replacement ? `Новый счёт: ${terms(replacement)}.` : 'Новый счёт не требуется: период бесплатный.',
          courtesyUntil ? `Добавить ${requestedDays} бесплатных дн. до ${formatBillingDate(courtesyUntil)} включительно.` : '',
          `Причина: ${explanation}`
        ].filter(Boolean).join('\n')
        if (!window.confirm(summary)) return
        const next = { key: crypto.randomUUID(), expected: preview.data, courtesyDays: requestedDays }
        sessionStorage.setItem(operationSlot(options), JSON.stringify(next))
        pending = next
      }
      const result = await platformCorrectInvoice(
        options.backendUrl, options.venueId, options.invoiceId,
        { reason: explanation, expected: pending.expected, courtesyDays: pending.courtesyDays },
        pending.key, deps
      )
      if (result.ok) {
        sessionStorage.removeItem(operationSlot(options))
        if (options.isCurrent() && getTelegramContext().telegramUserId === options.actor) options.onApplied(result.data)
        return
      }
      if (result.error.status === 409 && result.error.code === 'BILLING_INVOICE_CORRECTION_CONFLICT') {
        sessionStorage.removeItem(operationSlot(options))
        pending = null
        days.disabled = false
        submit.textContent = 'Проверить исправление'
      } else {
        showPending()
      }
      feedback.textContent = result.error.message || 'Не удалось подтвердить исход запроса. Повторите исправление.'
    } catch {
      showPending()
      feedback.textContent = pending
        ? 'Исход запроса неизвестен. Повторите исправление с той же причиной.'
        : 'Не удалось подготовить безопасный повтор. Откройте Mini App заново.'
    } finally {
      submit.disabled = false
      days.disabled = pending != null
      cancel.disabled = false
      reason.disabled = false
    }
  })
}
