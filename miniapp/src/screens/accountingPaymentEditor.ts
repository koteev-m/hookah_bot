import { accountingDecimal, accountingMinor } from './accountingSaleEditor'
import type { AccountingCommand } from '../shared/api/accounting'
import type { ApiErrorInfo } from '../shared/api/types'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'

export const paymentNames: Record<string, string> = { CASH: 'Наличные', CARD: 'Карта', TRANSFER: 'Перевод' }
const methodLabels = { CASH: 'Наличными', CARD: 'Картой', SPLIT: 'Смешанная', TRANSFER: 'Переводом' } as const
const money = (v: number) => formatPrice(v, 'RUB')
export type PaymentDraft = { version: number; method: string; partial: boolean; amount: string; components: Record<string, string>; acknowledge: boolean }
export function accountingPaymentEditor(options: {
  remaining: number; draft: PaymentDraft; save: () => void; submit: (body: Partial<AccountingCommand>) => void
  inferPartial?: boolean
  table?: { allowDeparture: boolean; leaving: (enabled: boolean) => void; frozen: boolean }
}) {
  const { remaining, draft, table, inferPartial = false } = options
  const form = el('form', { className: 'card accounting-payment-form' }); form.noValidate = true
  const errors = new Map<string, string>()
  let attempted = false
  const messages = new Map<string, HTMLParagraphElement>()
  const fields = new Map<string, HTMLInputElement | HTMLSelectElement>()
  const add = (label: string, node: HTMLInputElement | HTMLSelectElement, key: string) => {
    node.id = `payment-${crypto.randomUUID()}`; const title = el('label', { text: label }); title.htmlFor = node.id
    const error = el('p', { className: 'accounting-field-error' }); error.id = `${node.id}-error`; error.hidden = true
    node.setAttribute('aria-describedby', error.id); node.setAttribute('aria-invalid', 'false'); fields.set(key, node); messages.set(key, error)
    return append(el('div', { className: 'accounting-field' }), title, node, error)
  }
  const error = el('p', { className: 'error-card accounting-submit-error' }); error.hidden = true; error.setAttribute('role', 'alert')
  const progress = el('p'); progress.setAttribute('role', 'status')
  const methods = el('fieldset', { className: 'accounting-payment-methods' })
  const choices = el('div')
  append(methods, el('legend', { text: 'Как оплатили гости?' }), choices)
  for (const [value, label] of Object.entries(methodLabels)) {
    const radio = el('input'); radio.type = 'radio'; radio.name = 'accounting-method'; radio.value = value
    radio.checked = draft.method === value
    radio.onchange = () => { draft.method = value; changed() }
    choices.append(append(el('label'), radio, el('span', { text: label })))
  }
  const partial = el('input'); partial.type = 'checkbox'; partial.checked = draft.partial
  const amount = el('input'); amount.inputMode = 'decimal'; amount.value = draft.amount
  const amountRow = add('Получено, ₽', amount, 'amount')
  const components = el('div', { className: 'accounting-payment-components' })
  const transfer = el('button', { className: 'button-secondary', text: 'Добавить перевод' })
  transfer.type = 'button'
  const transferVisible = Boolean(draft.components.TRANSFER)
  for (const key of Object.keys(paymentNames)) {
    const node = el('input'); node.inputMode = 'decimal'; node.value = draft.components[key] ?? ''; node.placeholder = '0'
    const row = add(`${paymentNames[key]}, ₽`, node, key)
    if (key === 'TRANSFER') {
      row.hidden = !transferVisible
      transfer.hidden = transferVisible
      transfer.onclick = () => { row.hidden = false; transfer.hidden = true; node.focus() }
    }
    components.append(row)
    node.oninput = () => { draft.components[key] = node.value; changed() }
  }
  components.append(transfer)
  const summary = el('div', { className: 'accounting-payment-preview' }); summary.setAttribute('aria-live', 'polite')
  const written = el('dd'), balance = el('dd')
  const figures = append(el('dl', { className: 'accounting-totals' }),
    el('dt', { text: 'Записать сейчас' }), written, el('dt', { text: 'Останется после оплаты' }), balance)
  const badFigures = el('p', { text: 'Проверьте суммы оплаты.' })
  append(summary, figures, badFigures)
  const totalError = el('p', { className: 'accounting-field-error' }); totalError.id = `payment-total-${crypto.randomUUID()}`; totalError.hidden = true
  const total = append(el('div', { className: 'accounting-field accounting-payment-total' }), summary, totalError)
  total.setAttribute('role', 'group'); total.setAttribute('aria-label', 'Итог оплаты'); total.setAttribute('aria-describedby', totalError.id); total.tabIndex = -1
  const ack = el('input'); ack.type = 'checkbox'; ack.checked = draft.acknowledge
  const ackRow = add('Подтверждаю частичную оплату: неоплаченный остаток останется', ack, 'ack')
  const send = el('button', { text: 'Записать оплату' }); send.type = 'submit'
  const departure = el('fieldset', { className: 'service-departure' })
  departure.append(el('legend', { text: 'После оплаты' }))
  const stay = el('input'), leave = el('input')
  stay.checked = true
  const updateChoice = () => {
    const leaving = !departure.hidden && leave.checked
    table?.leaving(leaving)
    send.textContent = leaving ? 'Записать оплату и освободить стол' : 'Записать оплату'
  }
  for (const input of [stay, leave]) {
    input.type = 'radio'; input.name = 'departure'
    input.onchange = updateChoice
    departure.append(append(el('label'), input, el('span', { text: input === stay ? 'Гости остаются' : 'Гости уходят' })))
  }
  const more = el('button', { className: 'service-link', text: 'Другая сумма или способ' })
  more.type = 'button'
  let expanded = false
  more.onclick = () => { expanded = true; update(); amount.focus(); amount.select() }
  let busy = false
  const split = () => draft.method === 'SPLIT'
  const validation = () => {
    const parts: { method: string; amountMinor: number }[] = []
    const problems = new Map<string, string>()
    for (const key of split() ? Object.keys(paymentNames) : ['amount']) {
      const text = key === 'amount' ? draft.amount : draft.components[key] ?? ''
      if (split() && !text.trim()) continue
      try { parts.push({ method: key === 'amount' ? draft.method : key, amountMinor: key === 'amount' && !draft.partial && !inferPartial ? remaining : accountingMinor(text) }) }
      catch { problems.set(key, 'Введите допустимую сумму: рубли и не более двух знаков после запятой.') }
    }
    // An incomplete/invalid component makes the total unknown, never a valid zero.
    const sum = problems.size ? null : parts.reduce((value, part) => value + part.amountMinor, 0)
    const totals: string[] = []
    if (sum == null) totals.push('Итог пока нельзя проверить: исправьте суммы оплаты.')
    else {
      if (split() && (parts.length < 2 || parts.some(part => part.amountMinor <= 0))) totals.push('Укажите минимум два способа с положительными суммами. Неиспользуемые поля оставьте пустыми.')
      if (sum <= 0 || sum > remaining) totals.push('Сумма должна быть больше нуля и не превышать остаток.')
    }
    if (totals.length) problems.set('total', totals.join(' '))
    const partialNeeded = sum != null && sum > 0 && sum < remaining
    if (!inferPartial && !draft.partial && (partialNeeded || (sum == null && errors.has('partial')))) problems.set('partial', 'Включите частичную оплату и подтвердите оставшийся неоплаченный остаток.')
    if ((inferPartial || draft.partial) && !draft.acknowledge && (partialNeeded || (!inferPartial && sum == null && errors.has('ack')))) problems.set('ack', 'Для частичной оплаты подтвердите оставшийся неоплаченный остаток.')
    return { parts, sum, problems }
  }
  const syncErrors = () => {
    const aggregate = errors.get('total')
    total.setAttribute('aria-invalid', String(Boolean(aggregate))); totalError.textContent = aggregate ?? ''; totalError.hidden = !aggregate
    fields.forEach((node, key) => {
      const message = errors.get(key)
      const participates = split() ? key in paymentNames : key === 'amount'
      node.setAttribute('aria-invalid', String(Boolean(message || (!split() && key === 'amount' && aggregate))))
      node.setAttribute('aria-describedby', [messages.get(key)!.id, ...(participates ? [totalError.id] : [])].join(' '))
      const p = messages.get(key)!
      p.textContent = message ?? ''; p.hidden = !message
    })
    error.textContent = [...errors.values()].join(' '); error.hidden = errors.size === 0
  }
  const focusError = (key: string) => {
    const node = key === 'total' ? total : fields.get(key) ?? error
    if (node === error) node.tabIndex = -1
    node.focus(); node.scrollIntoView({ block: 'nearest' })
  }
  const showError = (info: ApiErrorInfo | Error, key = 'server') => {
    errors.set(key, info instanceof Error ? info.message : info.message ?? 'Оплата не записана. Проверьте актуальную продажу.'); syncErrors(); focusError(key)
  }
  const update = () => {
    components.hidden = !split(); amountRow.hidden = split(); amount.readOnly = !inferPartial && !draft.partial
    if (amount.readOnly) amount.value = accountingDecimal(remaining)
    const state = validation(), { sum } = state
    if (table) {
      expanded ||= split() || draft.method === 'TRANSFER' || sum !== remaining
      more.hidden = expanded
      amountRow.hidden = split() || !expanded
      for (const label of Array.from(choices.children).slice(2)) (label as HTMLElement).hidden = !expanded
      total.hidden = !expanded
      departure.hidden = !table.allowDeparture || sum !== remaining || state.problems.size > 0
      if (departure.hidden) stay.checked = true
      updateChoice()
    }
    ackRow.hidden = inferPartial ? !(sum != null && sum > 0 && sum < remaining) : !draft.partial
    if (attempted) {
      // Reconcile dependent local constraints; keep independent server errors intact.
      for (const key of ['amount', 'CASH', 'CARD', 'TRANSFER', 'total', 'partial', 'ack']) {
        const message = state.problems.get(key)
        if (message) errors.set(key, message); else errors.delete(key)
      }
    }
    syncErrors()
    badFigures.hidden = sum != null; figures.hidden = sum == null
    written.textContent = sum == null ? '' : money(sum)
    balance.textContent = sum == null || sum > remaining ? '—' : money(remaining - sum)
    send.disabled = busy || sum === 0 || (attempted && state.problems.has('total'))
    return state
  }
  const changed = () => {
    draft.acknowledge = false; ack.checked = false
    options.save(); update()
  }
  partial.onchange = () => { draft.partial = partial.checked; draft.amount = accountingDecimal(remaining); amount.value = draft.amount; changed() }
  amount.oninput = () => { draft.amount = amount.value; changed() }
  ack.onchange = () => { draft.acknowledge = ack.checked; options.save(); update() }
  if (table) {
    form.classList.add('service-payment')
    for (const [index, label] of ['Наличные','Карта'].entries()) choices.children[index].querySelector('span')!.textContent = label
  }
  append(form, methods, table ? more : null, amountRow, components)
  if (inferPartial) append(form, total, ackRow)
  else append(form, add('Частичная оплата', partial, 'partial'), ackRow, total)
  if (table) {
    form.append(departure)
    if (!table.frozen) form.append(el('small', { text: 'При подтверждении состав счёта фиксируется.' }))
  }
  append(form, error, progress, send,
    el('p', { className: 'muted', text: table
      ? 'Запишите только полученные деньги. Без списания, сверки с банком и чека.'
      : 'Запись фактически полученных денег. Без списания, банковской сверки и фискализации.' }))
  form.onsubmit = event => {
    event.preventDefault(); if (busy) return
    attempted = true
    const state = update()
    if (state.problems.size) { focusError(state.problems.keys().next().value!); return }
    const { parts, sum } = state
    options.submit(split() ? { action: 'PAY_SPLIT', paymentComponents: parts, ...(sum! < remaining ? { acknowledgePartial: true } : {}) } : { action: 'PAY', amountMinor: sum!, paymentMethod: draft.method })
  }
  update()
  return { form, showError, setSaving(value: boolean) { busy = value; progress.textContent = value ? 'Записываем оплату…' : ''; form.setAttribute('aria-busy', String(value)); update() } }
}
