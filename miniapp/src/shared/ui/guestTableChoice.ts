import { tableAvailability, tableBooking, tableStateLabel, venueDate, type TableAvailability, type SeatingCommand } from '../api/seating'
import { guestBookingScope, matchesGuestBookingScope } from '../guestBookingScope'
import { append, el } from './dom'
import { renderHallPlan } from './hallPlan'

type Fields = { formCard: HTMLElement; submitButton?: HTMLButtonElement; refreshButton?: HTMLButtonElement; dateInput: HTMLInputElement; timeInput: HTMLInputElement; partySizeInput: HTMLInputElement; commentInput: HTMLTextAreaElement; status: HTMLParagraphElement }
export function guestTableChoice(base: string, venue: number, fields: Fields) {
  const launch = guestBookingScope()
  const actor = launch.telegramUserId
  const sameGuest = () => matchesGuestBookingScope(launch)
  const key = actor ? `hookah:guest-booking:${actor}:${venue}` : null
  let disposed = false
  let revoked = false
  let version = 0
  let selected: number | null = null
  let venueSelects = false
  let availability: TableAvailability | null = null
  let ordinaryId: string | null = null
  let sending = false
  let storageReadable = true
  let attempt: SeatingCommand | null = null
  let planDisposers: Array<() => void> = []
  let loadError = false
  const controller = new AbortController()
  const panel = el('section', { className: 'guest-table-choice' })
  const hint = el('p', { text: 'Выберите дату, время и количество гостей для проверки столов.' }); hint.setAttribute('role', 'status')
  const choices = el('div')
  const update = el('button', { text: 'Проверить доступные столы', className: 'button-secondary' }) as HTMLButtonElement; update.type = 'button'
  const conditionLabel = el('label', { className: 'hall-field' }); const conditions = document.createElement('input'); conditions.type = 'checkbox'
  append(conditionLabel, conditions, el('span', { text: 'Условия времени и вместимости понятны' })); conditionLabel.hidden = true
  const { submitButton, refreshButton } = fields
  const actions = submitButton?.parentElement
  const recovery = el('div', { className: 'button-row order-actions' })
  const restart = el('button', { text: 'Создать другую заявку', className: 'button-secondary' })
  const warning = el('div')
  const warningText = el('p', { text: 'Первая заявка могла сохраниться. Проверьте «Мои брони». Если отправите другую заявку, у вас могут появиться две брони.' })
  warningText.setAttribute('role', 'alert')
  const cancel = el('button', { text: 'Вернуться к повтору' })
  const confirm = el('button', { text: 'Да, создать другую', className: 'button-secondary' })
  for (const button of [restart, cancel, confirm]) button.type = 'button'
  append(warning, warningText, append(el('div', { className: 'button-row order-actions' }), cancel, confirm))
  const canRestart = () => ordinaryId && !sending && !submitButton?.disabled && !disposed && !revoked && sameGuest()
  restart.addEventListener('click', () => {
    if (!canRestart()) return
    restart.hidden = true
    warning.hidden = false
    cancel.focus()
  })
  cancel.addEventListener('click', () => {
    warning.hidden = true
    restart.hidden = false
    submitButton?.focus()
  })
  confirm.addEventListener('click', () => {
    if (warning.hidden || !canRestart()) return
    finishOrdinary()
    fields.status.textContent = ''
    fields.dateInput.focus()
  })
  append(panel, hint, recovery, restart, warning, update, choices, conditionLabel)
  fields.formCard.append(panel)
  try {
    const stored = key ? JSON.parse(sessionStorage.getItem(key) ?? 'null') : null
    if (stored) { for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) if (typeof stored[name] === 'string') fields[name].value = stored[name]; selected = stored.selected ?? null; venueSelects = stored.venueSelects === true; attempt = stored.attempt ?? null }
    if (!attempt && typeof stored?.ordinaryId === 'string' && stored.ordinaryId) ordinaryId = stored.ordinaryId
  } catch { storageReadable = false }
  function persist() {
    if (!key || revoked || disposed || !storageReadable || !sameGuest()) return false
    const data = { dateInput: fields.dateInput.value, timeInput: fields.timeInput.value, partySizeInput: fields.partySizeInput.value, commentInput: fields.commentInput.value, selected, venueSelects, attempt, ordinaryId }
    try { sessionStorage.setItem(key, JSON.stringify(data)); return true } catch { return false }
  }
  function revokeAccess(message: string) {
    revoked = true; ++version; attempt = null; selected = null; venueSelects = false; availability = null
    clearPlans(); choices.replaceChildren(); conditionLabel.hidden = true
    for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) { fields[name].value = ''; fields[name].disabled = true }
    if (key) sessionStorage.removeItem(key)
    hint.textContent = message; fields.status.textContent = message
  }
  function clearPlans() { planDisposers.forEach(d => d()); planDisposers = [] }
  function finishOrdinary() {
    sending = false
    ordinaryId = null
    lockFields()
    persist()
    hint.textContent = 'Заявка без гарантии конкретного стола. Заведение подтвердит условия.'
    void refresh()
  }
  function lockFields() {
    warning.hidden = true
    restart.hidden = !ordinaryId || sending
    recovery.hidden = !ordinaryId
    if (submitButton && refreshButton && actions) {
      if (ordinaryId && submitButton.parentElement !== recovery) {
        recovery.append(submitButton, refreshButton)
        refreshButton.textContent = 'Мои брони'
      } else if (!ordinaryId && submitButton.parentElement === recovery) {
        actions.prepend(submitButton, refreshButton)
        refreshButton.textContent = '🔄 Обновить'
      }
    }
    if (fields.submitButton && !fields.submitButton.disabled) fields.submitButton.textContent = ordinaryId ? 'Повторить отправку' : 'Отправить заявку'
    if (ordinaryId && fields.status.nextElementSibling !== panel) fields.status.after(panel)
    if (!ordinaryId && fields.formCard.lastElementChild !== panel) fields.formCard.append(panel)
    update.hidden = Boolean(ordinaryId)
    if (ordinaryId) {
      clearPlans()
      choices.replaceChildren()
      conditionLabel.hidden = true
      hint.textContent = sending ? 'Отправляем заявку…' : 'Результат пока неизвестен. Нажмите «Повторить отправку». Мы отправим те же данные без второй брони.'
    }
    for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) fields[name].disabled = Boolean(attempt || ordinaryId)
    if (attempt) hint.textContent = 'Результат отправки ещё не подтверждён. Повторите отправку с прежними данными; новый резерв не создастся.'
  }
  function render() {
    lockFields()
    clearPlans(); choices.replaceChildren()
    if (!availability?.enabled) { conditionLabel.hidden = true; hint.textContent = availability?.reason ?? 'Заявка без гарантии конкретного стола. Заведение подтвердит условия.'; return }
    const period = availability.agreedEndAt ? `Визит до ${venueDate(availability.agreedEndAt, availability.timezone)}.` : 'Окончание визита не ограничено.'
    hint.textContent = availability.reason ?? `Время заведения: ${availability.timezone}. ${period} Заявка ожидает подтверждения заведения.`
    conditionLabel.hidden = Boolean(availability.reason) || venueSelects
    if (availability.reason) return
    const choose = (id: number | null) => { if (attempt) return; venueSelects = id == null; selected = id; conditions.checked = false; persist(); render() }
    const anyTable = el('button', { text: 'Стол подберёт заведение', className: 'button-secondary' })
    anyTable.type = 'button'
    anyTable.disabled = Boolean(attempt)
    anyTable.setAttribute('aria-pressed', String(venueSelects))
    anyTable.addEventListener('click', () => choose(null))
    choices.append(anyTable)
    for (const hall of availability.halls.filter(h => h.planId)) {
      const canvas = el('section', { className: 'card' }); canvas.append(el('h3', { text: hall.name })); choices.append(canvas)
      planDisposers.push(renderHallPlan(canvas, { base, venue, hall, tables: availability.tables, guest: true, selected: selected ?? undefined, onSelect: table => choose(table.id) }))
    }
    for (const table of availability.tables) {
      const row = el('div', { className: 'card' })
      const button = el('button', { text: `${selected === table.id ? 'Выбран · ' : ''}Стол №${table.number}, ${table.capacity ?? 'неизвестно'} мест · ${tableStateLabel(table.state)}` }) as HTMLButtonElement
      button.type = 'button'; button.disabled = table.state !== 'AVAILABLE' || Boolean(attempt); button.setAttribute('aria-pressed', String(selected === table.id)); button.addEventListener('click', () => choose(table.id)); row.append(button)
      if (table.reason) row.append(el('p', { text: table.reason })); choices.append(row)
    }
  }
  async function refresh() {
    if (ordinaryId || revoked || !sameGuest() || !fields.dateInput.value || !fields.timeInput.value) return
    const token = ++version
    const result = await tableAvailability(base, venue, `${fields.dateInput.value}T${fields.timeInput.value}`, Number(fields.partySizeInput.value), controller.signal)
    if (disposed || revoked || !sameGuest() || token !== version) return
    loadError = !result.ok
    if (!result.ok && (result.error.status === 401 || result.error.status === 403)) { revokeAccess(result.error.message ?? 'Доступ недоступен. Откройте заведение заново.'); return }
    if (!result.ok) { hint.textContent = result.error.message ?? 'Не удалось проверить доступность. Повторите проверку; введённые данные сохранены.'; return }
    availability = result.data
    if (selected != null && !availability.tables?.some(t => t.id === selected && t.state === 'AVAILABLE') && !attempt) selected = null
    render()
  }
  const listeners: Array<() => void> = []
  for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) {
    const field = fields[name]
    const change = () => { if (name !== 'commentInput') { selected = null; venueSelects = false; conditions.checked = false; availability = null; void refresh() }; persist() }
    field.addEventListener('change', change); field.addEventListener('input', persist)
    listeners.push(() => { field.removeEventListener('change', change); field.removeEventListener('input', persist) })
  }
  update.addEventListener('click', () => void refresh())
  lockFields(); void refresh()
  return {
    setBusy(busy: boolean) {
      restart.disabled = busy
      confirm.disabled = busy
    },
    retrying() { return Boolean(ordinaryId) },
    startOrdinary() {
      if (disposed || revoked || !sameGuest()) return null
      // Persist once before POST. Losing write access on a retry must never rotate an existing key.
      if (!ordinaryId) {
        ordinaryId = globalThis.crypto?.randomUUID?.() ?? null
        if (!ordinaryId || !persist()) {
          ordinaryId = null
          fields.status.textContent = 'Не удалось сохранить заявку для повтора. Проверьте доступ к хранилищу и откройте приложение заново.'
          return null
        }
      }
      ++version
      sending = true
      lockFields()
      return ordinaryId
    },
    ordinaryFailed(rejected: boolean) {
      if (rejected) return finishOrdinary()
      sending = false
      lockFields()
    },
    async submit(): Promise<'ordinary' | 'addressed' | 'venue-choice' | 'blocked'> {
      if (disposed || revoked || !sameGuest()) return 'blocked'
      if (!storageReadable) {
        fields.status.textContent = 'Не удалось проверить прежнюю заявку. Проверьте «Мои брони» и откройте приложение заново.'
        return 'blocked'
      }
      if (ordinaryId) return 'ordinary'
      const partySize = Number(fields.partySizeInput.value)
      if (!attempt && (!Number.isInteger(partySize) || partySize < 1 || partySize > 30)) {
        fields.status.textContent = 'Количество гостей должно быть от 1 до 30.'
        return 'blocked'
      }
      if (attempt == null) await refresh()
      if (disposed || revoked || !sameGuest()) return 'blocked'
      // A missing legacy endpoint leaves the ordinary server-validated request available; it cannot reserve a table.
      if (!attempt && !availability?.enabled) return 'ordinary'
      if (!attempt && (loadError || availability?.reason || (!venueSelects && (selected == null || !conditions.checked)))) {
        fields.status.textContent = availability?.reason ?? 'Выберите доступный стол и подтвердите условия визита или выберите «Стол подберёт заведение».'; return 'blocked'
      }
      attempt ??= { requestId: crypto.randomUUID(), action: 'GUEST_BOOKING', tableId: selected, localStart: `${fields.dateInput.value}T${fields.timeInput.value}`, partySize, comment: fields.commentInput.value.trim() || null }
      persist(); lockFields()
      const result = await tableBooking(base, venue, attempt)
      if (disposed || revoked || !sameGuest()) return 'blocked'
      if (!result.ok && (result.error.status === 401 || result.error.status === 403)) { revokeAccess(result.error.message ?? 'Доступ недоступен. Откройте заведение заново.'); return 'blocked' }
      if (!result.ok) {
        fields.status.textContent = result.error.message ?? 'Результат неизвестен. Повтор отправки использует прежний ключ.'
        if (result.error.status > 0 && result.error.status < 500) { attempt = null; conditions.checked = false; void refresh() }
        persist(); lockFields(); return 'blocked'
      }
      const addressed = attempt.tableId != null
      attempt = null; selected = null; venueSelects = false; lockFields(); if (key) sessionStorage.removeItem(key)
      fields.status.textContent = addressed ? 'Заявка на выбранный стол отправлена. Ожидайте подтверждения заведения.'
        : 'Заявка отправлена без гарантии конкретного стола.'
      return addressed ? 'addressed' : 'venue-choice'
    },
    clear() {
      attempt = null; selected = null; venueSelects = false
      finishOrdinary()
      try { if (key) sessionStorage.removeItem(key) } catch { /* A retained receipt is safe to replay. */ }
    },
    dispose() { disposed = true; controller.abort(); clearPlans(); listeners.forEach(d => d()) }
  }
}
