import { tableAvailability, tableBooking, tableStateLabel, venueDate, type TableAvailability, type SeatingCommand } from '../api/seating'
import { guestBookingScope, matchesGuestBookingScope } from '../guestBookingScope'
import { append, el } from './dom'
import { guestCount } from './guestCount'
import { renderHallPlan } from './hallPlan'

type Fields = { formCard: HTMLElement; submitButton?: HTMLButtonElement; refreshButton?: HTMLButtonElement; dateInput: HTMLInputElement; timeInput: HTMLInputElement; partySizeInput: HTMLInputElement; commentInput: HTMLTextAreaElement; status: HTMLParagraphElement }
export function guestTableChoice(base: string, venue: number, fields: Fields, venueName?: string) {
  const launch = guestBookingScope()
  const actor = launch.actor ? 'web:' + launch.actor : launch.telegramUserId
  const sameGuest = () => matchesGuestBookingScope(launch)
  const key = actor ? `hookah:guest-booking:${actor}:${venue}` : null
  let disposed = false
  let revoked = false
  let version = 0
  let selected: number | null = null
  let venueSelects = false
  let selectedNumber: number | null = null
  let created = 0
  let lastReceipt = ''
  const summary = el('div', { className: 'visit-receipt' })
  function receipt() {
    const [date, time] = attempt?.localStart?.split('T') ?? [fields.dateInput.value, fields.timeInput.value]
    const party = attempt?.partySize ?? Number(fields.partySizeInput.value)
    const table = attempt?.tableId != null ? (selectedNumber ? 'Стол №' + selectedNumber : 'Выбран конкретный стол') : 'Стол подберёт заведение'
    return [date.split('-').reverse().join('.') + ', ' + time, guestCount(party), table].join(' · ')
  }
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
  const retrying = () => Boolean(ordinaryId || (launch.actor && attempt))
  const canRestart = () => retrying() && !sending && !submitButton?.disabled && !disposed && !revoked && sameGuest()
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
    attempt = null
    selected = null
    venueSelects = false
    conditions.checked = false
    finishOrdinary()
    fields.status.textContent = ''
    fields.dateInput.focus()
  })
  append(panel, summary, hint, recovery, restart, warning, update, choices, conditionLabel)
  fields.formCard.append(panel)
  try {
    const stored = key ? JSON.parse(sessionStorage.getItem(key) ?? 'null') : null
    if (stored) { for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) if (typeof stored[name] === 'string') fields[name].value = stored[name]; selected = stored.selected ?? null; venueSelects = stored.venueSelects === true; attempt = stored.attempt ?? null }
    if (attempt?.tableId && Number.isSafeInteger(stored.selectedNumber)) selectedNumber = stored.selectedNumber
    if (!attempt && typeof stored?.ordinaryId === 'string' && stored.ordinaryId) ordinaryId = stored.ordinaryId
  } catch { storageReadable = false }
  function persist() {
    if (!key || revoked || disposed || !storageReadable || !sameGuest()) return false
    const data = { dateInput: fields.dateInput.value, timeInput: fields.timeInput.value, partySizeInput: fields.partySizeInput.value, commentInput: fields.commentInput.value, selected, selectedNumber, venueSelects, attempt, ordinaryId }
    try { sessionStorage.setItem(key, JSON.stringify(data)); return true } catch { return false }
  }
  function revokeAccess(message: string) {
    revoked = true; ++version; attempt = null; selected = null; venueSelects = false; availability = null
    summary.replaceChildren(); clearPlans(); choices.replaceChildren(); conditionLabel.hidden = true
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
    const recovering = retrying()
    summary.hidden = !recovering || !launch.actor
    if (!summary.hidden) {
      summary.replaceChildren(el('strong', { text: venueName }), el('p', { text: receipt() }))
    } else summary.replaceChildren()
    if (refreshButton && launch.actor) refreshButton.hidden = !recovering
    fields.formCard.classList.toggle('visit-recovering', recovering && !!launch.actor)
    warning.hidden = true
    restart.hidden = !recovering || sending
    recovery.hidden = !recovering
    if (submitButton && refreshButton && actions) {
      if (recovering && submitButton.parentElement !== recovery) {
        recovery.append(submitButton, refreshButton)
        refreshButton.textContent = 'Мои брони'
      } else if (!recovering && submitButton.parentElement === recovery) {
        actions.prepend(submitButton, refreshButton)
        refreshButton.textContent = '🔄 Обновить'
      }
    }
    if (fields.submitButton && !fields.submitButton.disabled) fields.submitButton.textContent = recovering ? 'Повторить отправку' : 'Отправить заявку'
    if (recovering && fields.status.nextElementSibling !== panel) fields.status.after(panel)
    if (!recovering && launch.actor && actions) {
      if (actions.previousElementSibling !== panel) actions.before(panel)
    } else if (!recovering && fields.formCard.lastElementChild !== panel) fields.formCard.append(panel)
    update.hidden = Boolean(recovering)
    if (recovering) {
      clearPlans()
      choices.replaceChildren()
      conditionLabel.hidden = true
      hint.textContent = sending ? 'Отправляем заявку…' : 'Результат пока неизвестен. Нажмите «Повторить отправку». Мы отправим те же данные без второй брони.'
    }
    for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) fields[name].disabled = Boolean(attempt || ordinaryId)
    if (attempt && !launch.actor) hint.textContent = 'Результат отправки ещё не подтверждён. Повторите отправку с прежними данными; новый резерв не создастся.'
  }
  function render() {
    lockFields()
    clearPlans(); choices.replaceChildren()
    if (!availability?.enabled) { conditionLabel.hidden = true; hint.textContent = availability?.reason ?? 'Заявка без гарантии конкретного стола. Заведение подтвердит условия.'; return }
    const start = fields.timeInput.value
    const end = availability.agreedEndAt && venueDate(availability.agreedEndAt, availability.timezone)
    const date = fields.dateInput.value.split('-').reverse().join('.')
    const period = end ? `с ${start} до ${end.startsWith(date + ', ') ? end.slice(date.length + 2) : end}`
      : availability.scheduledAt ? `с ${start}, без фиксированного окончания` : `с ${start}`
    const preview = launch.actor ? `Планируемый визит ${period}.`
      : end ? `Визит до ${end}.` : 'Окончание визита не ограничено.'
    hint.textContent = availability.reason ?? `${preview} После отправки заведение проверит заявку.`
    conditionLabel.hidden = Boolean(availability.reason) || venueSelects || (!!launch.actor && selected == null)
    if (availability.reason) return
    const updates: Array<() => void> = []
    const choose = (id: number | null) => {
      if (attempt) return
      venueSelects = id == null
      selected = id
      conditions.checked = false
      conditionLabel.hidden = venueSelects
      anyTable.setAttribute('aria-pressed', String(venueSelects))
      updates.forEach(updateChoice => updateChoice())
      persist()
    }
    const anyTable = el('button', { text: 'Стол подберёт заведение', className: 'button-secondary' })
    anyTable.type = 'button'
    anyTable.disabled = Boolean(attempt)
    anyTable.setAttribute('aria-pressed', String(venueSelects))
    anyTable.addEventListener('click', () => choose(null))
    choices.append(anyTable)
    for (const hall of availability.halls.filter(h => h.planId)) {
      const canvas = el('section', { className: 'card' }); canvas.append(el('h3', { text: hall.name })); choices.append(canvas)
      const plan = renderHallPlan(canvas, {
        base, venue, hall, tables: availability.tables, guest: true,
        get selected() { return selected ?? undefined },
        onSelect: table => choose(table.id)
      })
      planDisposers.push(plan)
      updates.push(plan.refresh)
    }
    for (const table of availability.tables) {
      const row = el('div', { className: 'card' })
      const button = el('button')
      button.type = 'button'
      button.disabled = table.state !== 'AVAILABLE' || Boolean(attempt)
      button.addEventListener('click', () => choose(table.id))
      row.append(button)
      const label = `Стол №${table.number}, ${table.capacity ?? 'неизвестно'} мест · ${tableStateLabel(table.state)}`
      const updateTable = () => {
        button.setAttribute('aria-pressed', String(selected === table.id))
        button.textContent = (selected === table.id ? 'Выбран · ' : '') + label
      }
      updates.push(updateTable)
      updateTable()
      if (table.reason) row.append(el('p', { text: table.reason }))
      choices.append(row)
    }
  }
  async function refresh() {
    if (retrying() || revoked || !sameGuest()) return
    if (!fields.dateInput.value || !fields.timeInput.value) {
      ++version
      clearPlans()
      choices.replaceChildren()
      conditionLabel.hidden = true
      hint.textContent = 'Выберите дату и время визита.'
      return
    }
    const token = ++version
    const result = await tableAvailability(base, venue, `${fields.dateInput.value}T${fields.timeInput.value}`, Number(fields.partySizeInput.value), controller.signal)
    if (disposed || revoked || !sameGuest() || token !== version) return
    loadError = !result.ok
    if (!result.ok && (result.error.status === 401 || result.error.status === 403)) { revokeAccess(result.error.message ?? 'Доступ недоступен. Откройте заведение заново.'); return }
    if (!result.ok) {
      clearPlans()
      choices.replaceChildren()
      conditionLabel.hidden = true
      hint.textContent = result.error.message ?? 'Не удалось проверить доступность. Повторите проверку. Данные сохранены.'
      return
    }
    availability = result.data
    if (selected != null && !availability.tables?.some(t => t.id === selected && t.state === 'AVAILABLE') && !attempt) {
      selected = null
      conditions.checked = false
      persist()
    }
    render()
  }
  const listeners: Array<() => void> = []
  for (const name of ['dateInput', 'timeInput', 'partySizeInput', 'commentInput'] as const) {
    const field = fields[name]
    const change = () => { if (retrying()) return; if (name !== 'commentInput') { selected = null; venueSelects = false; conditions.checked = false; availability = null; void refresh() }; persist() }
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
    retrying,
    createdId: () => created,
    receipt: () => lastReceipt,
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
      if (!attempt) {
        const snapshot = () => JSON.stringify([
          fields.dateInput.value, fields.timeInput.value, fields.partySizeInput.value, fields.commentInput.value,
          venueSelects, selected, conditions.checked
        ])
        const original = snapshot()
        const check = version + 1
        await refresh()
        if (disposed || revoked || !sameGuest()) return 'blocked'
        if (check !== version || snapshot() !== original) {
          fields.status.textContent = 'Условия изменились. Проверьте время, гостей и выбор стола перед отправкой.'
          return 'blocked'
        }
      }
      if (disposed || revoked || !sameGuest()) return 'blocked'
      // A missing legacy endpoint leaves the ordinary server-validated request available; it cannot reserve a table.
      if (!attempt && loadError && launch.actor) {
        fields.status.textContent = 'Не удалось проверить условия. Повторите проверку столов.'
        return 'blocked'
      }
      if (!attempt && !availability?.enabled) return 'ordinary'
      if (!attempt && (loadError || availability?.reason || (!venueSelects && (selected == null || !conditions.checked)))) {
        fields.status.textContent = availability?.reason ?? 'Выберите доступный стол и подтвердите условия визита или выберите «Стол подберёт заведение».'; return 'blocked'
      }
      const replay = !!attempt
      if (!replay) selectedNumber = availability?.tables.find(t => t.id === selected)?.number ?? null
      attempt ??= { requestId: crypto.randomUUID(), action: 'GUEST_BOOKING', tableId: selected, localStart: `${fields.dateInput.value}T${fields.timeInput.value}`, partySize, comment: fields.commentInput.value.trim() || null }
      if (!replay && !persist() && launch.actor) {
        attempt = null
        fields.status.textContent = 'Не удалось сохранить заявку для повтора. Проверьте доступ к хранилищу браузера.'
        return 'blocked'
      }
      sending = true
      lockFields()
      const result = await tableBooking(base, venue, attempt)
      sending = false
      if (disposed || revoked || !sameGuest()) return 'blocked'
      if (!launch.actor && !result.ok && (result.error.status === 401 || result.error.status === 403)) { revokeAccess(result.error.message ?? 'Доступ недоступен. Откройте заведение заново.'); return 'blocked' }
      if (!result.ok) {
        fields.status.textContent = result.error.message ?? 'Результат неизвестен. Повтор отправки использует прежний ключ.'
        const mismatch = (result.error.details as { reason?: string } | null)?.reason === 'IDEMPOTENCY_PAYLOAD_MISMATCH'
        const rejected = launch.actor ? [400, 409].includes(result.error.status) && !mismatch
          : result.error.status > 0 && result.error.status < 500
        if (rejected) { attempt = null; conditions.checked = false; void refresh() }
        persist(); lockFields(); return 'blocked'
      }
      if (!Number.isSafeInteger(result.data?.id) || result.data.id < 1) {
        fields.status.textContent = 'Нет подтверждения от сервера.'
        persist()
        lockFields()
        return 'blocked'
      }
      created = result.data.id
      lastReceipt = receipt()
      const addressed = attempt.tableId != null
      attempt = null; selected = null; venueSelects = false; conditions.checked = false; lockFields()
      try { if (key) sessionStorage.removeItem(key) } catch { /* The receipt remains replayable. */ }
      fields.status.textContent = addressed ? 'Заявка на выбранный стол отправлена. Ожидайте подтверждения заведения.'
        : 'Заявка отправлена без гарантии конкретного стола.'
      return addressed ? 'addressed' : 'venue-choice'
    },
    resetAvailability() {
      ++version
      availability = null
      conditions.checked = false
      conditionLabel.hidden = true
      clearPlans()
      choices.replaceChildren()
      hint.textContent = ''
      void refresh()
    },
    clear() {
      attempt = null; selected = null; venueSelects = false
      finishOrdinary()
      try { if (key) sessionStorage.removeItem(key) } catch { /* A retained receipt is safe to replay. */ }
    },
    dispose() { disposed = true; controller.abort(); clearPlans(); listeners.forEach(d => d()) }
  }
}
