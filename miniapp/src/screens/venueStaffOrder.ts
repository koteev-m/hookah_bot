import { registerVenueRecovery } from '../shared/venueRecovery'
import { staffTabs } from '../shared/utils/venueTabLabels'
import { venueGetMenu, venueGetOrderDetail, venueGetVisitTabs } from '../shared/api/venueApi'
import { ApiErrorCodes } from '../shared/api/types'
import { requestApi } from '../shared/api/request'
import { seatingDeps, type HallTable, type OperationalVisit } from '../shared/api/seating'
import type { VenueMenuCategoryDto, VenueVisitTabDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'
import { serviceMoney } from './venueTableOrder'

type Line = { itemId: number; qty: number; selectedOptionId?: number; preferenceNote?: string }
type Submission = { requestId: string; items: Line[]; tabId?: number; openTableBillForSession?: number }
type Options = {
  root: HTMLElement; backendUrl: string; venueId: number; userId: number
  visit: OperationalVisit; table: HallTable | null; requestedTabId?: number; onSaved: (orderId: number) => void
}

export function renderVenueStaffOrder({ root, backendUrl, venueId, userId, visit, table, requestedTabId, onSaved }: Options) {
  const controller = new AbortController()
  const attemptKey = `hookah:staff-order:${userId}:${venueId}:${visit.id}`
  const tabKey = `${attemptKey}:tab`
  function read<T>(key: string): T | null {
    try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null } catch { return null }
  }
  function write(key: string, value: unknown) {
    try {
      if (value == null) sessionStorage.removeItem(key)
      else sessionStorage.setItem(key, JSON.stringify(value))
      return true
    } catch { return false }
  }
  const stored = read<Submission & { directTabId?: number }>(attemptKey)
  const directTabId = stored ? stored.directTabId : requestedTabId
  const draftKey = directTabId == null ? `${attemptKey}:draft` : `${attemptKey}:draft:${directTabId}`
  let attempt: Submission | null = null
  if (stored) {
    const { directTabId: _origin, ...command } = stored
    attempt = command
  }
  // Keep the same command across entry points, without moving an unsent draft to a different bill.
  const saved = read<Line[] | { items: Line[]; tabId: number | null; openTableBillForSession?: number }>(draftKey)
  const draft = attempt?.items ?? (Array.isArray(saved) ? saved : saved?.items) ?? []
  const conflictingAttempt = attempt && requestedTabId != null && requestedTabId !== attempt.tabId
  let sending = false
  let categories: VenueMenuCategoryDto[] = []
  let categoryId: number | 'all' | null = null
  let loaded = false
  let tabsReady = !visit.seating
  let tabs: VenueVisitTabDto[] = []
  const previousTab = Array.isArray(saved) ? read<number>(tabKey) : saved?.tabId
  let selectedTab = directTabId ?? attempt?.tabId ?? (draft.length ? previousTab ?? null : null)
  const restoredWithoutTab = !attempt && draft.length > 0 && selectedTab == null
  const savedSession = Array.isArray(saved) ? undefined : saved?.openTableBillForSession
  let mustSelect = selectedTab != null || (restoredWithoutTab && savedSession != null &&
    (visit.activeOrderId != null || savedSession !== visit.seating?.tableSessionId))
  const firstTableSession = () => tabsReady && !mustSelect && !tabs.length && !visit.activeOrderId
    ? visit.seating?.tableSessionId : undefined
  const writableTabs = () => tabs.filter(tab => tab.canAddItems)
  const targetTab = () => writableTabs().find(tab => tab.tabId === selectedTab)
    ?? (!mustSelect && selectedTab == null && writableTabs().length === 1 ? writableTabs()[0] : undefined)
  const heading = el('h2', { text: visit.activeOrderId ? 'Добавить позиции' : 'Принять заказ' })
  const summary = el('p', { text: `${table ? `Стол №${table.number}` : 'Без стола'} · гостей: ${visit.partySize ?? '—'}` })
  const status = el('p', { className: 'status' }); status.setAttribute('role', 'status')
  const editor = el('div', { className: 'venue-staff-catalog' })
  const search = el('input', { className: 'venue-input' })
  search.type = 'search'; search.placeholder = 'Найти в меню'; search.setAttribute('aria-label', 'Найти в меню')
  const filters = el('div', { className: 'menu-category-list' }); filters.setAttribute('aria-label', 'Категории меню')
  const products = el('div', { className: 'venue-staff-products' })
  const basket = el('section', { className: 'venue-staff-basket' })
  const lines = el('ul')
  const refreshCounts: Array<() => void> = []
  // Only the current editor remembers unsubmitted option controls across catalog redraws.
  const choices = new Map<number, Pick<Line, 'selectedOptionId' | 'preferenceNote'>>(
    draft.map(line => [line.itemId, line])
  )
  const send = button('Добавить в заказ', () => void submit())
  send.className = 'button'
  const retryMenu = button('Обновить меню', () => void loadCatalog())
  retryMenu.hidden = true
  const target = el('div', { className: 'venue-staff-order-target' })
  const retryTabs = button('Обновить счета', () => void loadTabs())
  retryTabs.hidden = true
  const destination = el('strong')
  const review = button('', () => {
    lines.hidden = !lines.hidden
    review.setAttribute('aria-expanded', String(!lines.hidden))
  })
  review.className = 'service-link'
  review.setAttribute('aria-expanded', 'false')
  lines.hidden = true
  const hint = el('p', { className: 'muted' })
  const tools = append(el('div', { className: 'venue-staff-tools' }), search, filters)
  append(editor, target, tools, products)
  append(basket, append(el('div', { className: 'venue-staff-summary' }), destination, review), lines, hint, send)
  append(root, heading, summary, status, retryMenu, retryTabs, editor, basket)

  if (conflictingAttempt) {
    editor.hidden = basket.hidden = true
    status.textContent = 'Сначала проверьте предыдущую отправку через «Добавить позиции» в карточке стола.'
    return () => controller.abort()
  }

  const orderId = visit.activeOrderId
  if (orderId != null) {
    void venueGetOrderDetail(backendUrl, { venueId, orderId }, seatingDeps, controller.signal).then(result => {
      if (controller.signal.aborted || !result.ok || result.data.order.venueId !== venueId || result.data.order.orderId !== orderId) return
      summary.append(` · заказ №${result.data.order.displayNumber ?? orderId}`)
    })
  }

  function button(text: string, onClick: () => void) {
    const item = el('button', { className: 'button-secondary', text })
    item.type = 'button'; item.onclick = onClick
    return item
  }

  function saveDraft() {
    // Keep the recipient and the lines in one storage entry, including an explicit missing choice.
    const tabId = selectedTab ?? (mustSelect || tabs.length ? -1 : null)
    const openTableBillForSession = tabId == null ? firstTableSession() ?? savedSession : undefined
    write(draftKey, draft.length ? { items: draft, tabId, openTableBillForSession } : null)
  }

  function adjust(line: Line, delta: number) {
    const index = draft.indexOf(line)
    if (index < 0 || attempt || line.qty + delta > 100) return
    line.qty += delta
    if (line.qty <= 0) draft.splice(index, 1)
    saveDraft()
    paintBasket()
  }

  function quantityButtons(line: Line, label: string) {
    const minus = button('−', () => adjust(line, -1))
    const plus = button('+', () => adjust(line, 1))
    minus.setAttribute('aria-label', `Уменьшить количество: ${label}`)
    plus.setAttribute('aria-label', `Увеличить количество: ${label}`)
    plus.disabled = line.qty >= 100
    return append(el('div', { className: 'venue-staff-count' }), minus, el('strong', { text: String(line.qty) }), plus)
  }

  function paintBasket() {
    const scroll = lines.scrollTop
    lines.replaceChildren()
    let subtotal = 0
    let currency = ''
    let known = true
    const items = categories.flatMap(category => category.items)
    draft.forEach(line => {
      const item = items.find(entry => entry.id === line.itemId)
      const option = item?.options.find(entry => entry.id === line.selectedOptionId)
      const label = [item?.name ?? `Позиция №${line.itemId}`, option?.name].filter(Boolean).join(' · ')
      const row = el('li')
      append(row, el('strong', { text: `${label} × ${line.qty}` }))
      if (line.preferenceNote) row.append(el('span', { text: line.preferenceNote }))
      if (!item?.isAvailable || line.selectedOptionId != null && !option?.isAvailable) {
        known = false
        row.append(el('span', { text: 'Проверьте доступность позиции или варианта.' }))
      } else {
        if (currency && currency !== item.currency) known = false
        currency = item.currency
        const price = (item.priceMinor + (option?.priceDeltaMinor ?? 0)) * line.qty
        subtotal += price
        row.append(el('span', { text: serviceMoney(price, currency) }))
      }
      const remove = button('Убрать', () => adjust(line, -line.qty))
      remove.className = 'service-link'
      const description = [label, line.preferenceNote].filter(Boolean).join(' · ')
      row.append(append(el('div', { className: 'venue-staff-summary' }), quantityButtons(line, description), remove))
      lines.append(row)
    })
    lines.scrollTop = scroll
    const quantity = draft.reduce((sum, line) => sum + line.qty, 0)
    const bill = targetTab()
    const needsTab = mustSelect || Boolean(visit.seating && tabs.length)
    destination.textContent = [table ? `Стол №${table.number}` : 'Без стола', bill?.label ?? (firstTableSession() ? 'Счёт «Стол»' : '')].filter(Boolean).join(' · ')
    review.textContent = `Состав · ${quantity}`
    review.setAttribute('aria-label', review.textContent)
    if (!quantity) {
      lines.hidden = true
      review.setAttribute('aria-expanded', 'false')
    }
    basket.hidden = !quantity || Boolean(attempt) || !editor.childElementCount
    refreshCounts.forEach(refresh => refresh())
    const hasNotes = Boolean(bill && draft.some(line => line.preferenceNote))
    target.replaceChildren()
    if (visit.seating && !tabsReady) target.append(el('p', { text: 'Проверяем доступные счета…' }))
    if (firstTableSession()) target.append(el('p', { text: 'Счёт «Стол» откроется при отправке.' }))
    if (tabsReady && needsTab) {
      if (bill) target.append(el('p', { text: `Счёт: ${bill.label}` }))
      if (directTabId == null && (writableTabs().length > 1 || !bill && writableTabs().length)) {
        const select = el('select', { className: 'venue-input' })
        select.setAttribute('aria-label', 'Счёт для отправки')
        select.add(new Option('Выберите счёт', ''))
        writableTabs().forEach(tab => select.add(new Option(tab.label, String(tab.tabId), false, bill?.tabId === tab.tabId)))
        select.onchange = () => {
          selectedTab = Number(select.value) || null
          mustSelect = true
          saveDraft()
          paintBasket()
          paintCatalog()
          target.querySelector('select')?.focus({ preventScroll: true })
        }
        target.append(select)
      }
      if (!bill) target.append(el('p', { text: directTabId != null
        ? 'Этот счёт недоступен для добавления. Вернитесь к столу и проверьте счета.'
        : writableTabs().length
        ? 'Выберите доступный счёт. Черновик сохранён.'
        : 'Нет счетов для новых позиций. Создайте счёт в карточке стола.' }))
      if (hasNotes) target.append(el('p', { text: 'Уберите позиции с заметками и добавьте их без заметок для отправки на счёт.' }))
    }
    send.disabled = sending || (!attempt && (!loaded || !known || !tabsReady || quantity === 0 || needsTab && !bill || hasNotes))
    editor.hidden = Boolean(attempt)
    hint.textContent = !loaded || !tabsReady ? 'Проверьте меню и счета выше.'
      : !known ? 'Откройте состав и проверьте позиции.'
      : needsTab && !bill ? (directTabId == null && writableTabs().length ? 'Выберите счёт в начале меню.' : 'Проверьте счета в карточке стола.')
      : hasNotes ? 'Уберите позиции с заметками из состава.'
      : draft.length >= 100 ? 'В одной отправке до 100 позиций.' : ''
    // A pending command can only be retried with its original request and recipient.
    if (attempt) root.append(send)
    else if (send.parentElement !== basket) basket.append(send)
    send.textContent = attempt ? 'Проверить отправку'
      : known && currency ? `Добавить в заказ · ${serviceMoney(subtotal, currency)}` : 'Добавить в заказ'
  }

  function paintCatalog() {
    refreshCounts.length = 0
    products.replaceChildren()
    const term = search.value.trim().toLocaleLowerCase('ru')
    filters.replaceChildren()
    const sections = categories.filter(category => category.items.length)
    const overview = !term && categoryId == null && sections.length > 1
    tools.classList.toggle('is-browsing', !overview)
    if (overview) {
      for (const category of sections) {
        const section = button('', () => { categoryId = category.id; browse() })
        section.className = 'menu-category-button'
        section.setAttribute('aria-label', category.name)
        append(section, el('strong', { text: category.name }), el('span', { className: 'muted', text: `${category.items.length} ›` }))
        filters.append(section)
      }
      filters.append(button('Всё меню', () => { categoryId = 'all'; browse() }))
      return
    }
    if (sections.length > 1) {
      filters.append(button('К разделам меню', () => { categoryId = null; search.value = ''; browse() }))
    }
    for (const category of sections) {
      if (!term && typeof categoryId === 'number' && category.id !== categoryId) continue
      const matches = category.items.filter(item =>
        `${item.name} ${item.description ?? ''} ${item.options.map(option => option.name).join(' ')}`.toLocaleLowerCase('ru').includes(term))
      if (!matches.length) continue
      const group = el('section', { className: 'card venue-staff-category' })
      group.append(el('h4', { text: category.name }))
      for (const item of matches) {
        const product = el('article')
        const price = el('span')
        const details = append(el('div'), el('strong', { text: item.name }), price)
        product.append(details)
        if (item.description) details.append(el('p', { text: item.description }))
        if (!item.isAvailable) {
          price.textContent = serviceMoney(item.priceMinor, item.currency)
          product.append(el('p', { text: 'Стоп-лист' }))
          group.append(product)
          continue
        }
        const variant = el('select', { className: 'venue-input' })
        variant.setAttribute('aria-label', `Вариант: ${item.name}`)
        variant.add(new Option('Без варианта', ''))
        for (const option of item.options) {
          const choice = new Option(`${option.name} · ${serviceMoney(item.priceMinor + option.priceDeltaMinor, item.currency)}`, String(option.id))
          choice.disabled = !option.isAvailable
          variant.add(choice)
        }
        const note = el('input', { className: 'venue-input' })
        note.maxLength = 300; note.setAttribute('aria-label', `Пожелание: ${item.name}`)
        const settings = el('details')
        settings.append(el('summary', { text: item.options.length ? 'Вариант и пожелание' : 'Пожелание' }))
        if (item.options.length) settings.append(variant)
        if (!targetTab()) append(settings, el('label', { text: 'Пожелание к позиции' }), note)
        note.id = `staff-note-${item.id}`
        const noteLabel = settings.querySelector('label')
        if (noteLabel) noteLabel.htmlFor = note.id
        const choice = choices.get(item.id)
        if (choice?.selectedOptionId && item.options.some(option => option.isAvailable && option.id === choice.selectedOptionId)) {
          variant.value = String(choice.selectedOptionId)
        }
        if (noteLabel && choice?.preferenceNote) note.value = choice.preferenceNote
        settings.open = Boolean(variant.value || note.value)
        const controls = el('div', { className: 'venue-staff-quantity' })
        const selection = () => ({
          itemId: item.id, selectedOptionId: variant.value ? Number(variant.value) : undefined,
          preferenceNote: note.value.trim() || undefined
        })
        const add = button('Добавить', () => {
          if (attempt || draft.length >= 100) return
          const selected = selection()
          choices.set(item.id, selected)
          draft.push({ ...selected, qty: 1 })
          // Pin even an implicit single recipient when the draft is started.
          const bill = targetTab()
          if (bill && directTabId == null) {
            selectedTab = bill.tabId
            mustSelect = true
          }
          saveDraft()
          paintBasket()
        })
        add.setAttribute('aria-label', `Добавить: ${item.name}`)
        let rendered = ''
        const refresh = () => {
          const { selectedOptionId, preferenceNote } = selection()
          const option = item.options.find(entry => entry.id === selectedOptionId)
          const line = draft.find(entry => entry.itemId === item.id &&
            entry.selectedOptionId === selectedOptionId && entry.preferenceNote === preferenceNote)
          const key = JSON.stringify([selectedOptionId, preferenceNote, line?.qty, draft.length >= 100])
          if (key === rendered) return
          rendered = key
          price.textContent = serviceMoney(item.priceMinor + (option?.priceDeltaMinor ?? 0), item.currency)
          const label = [item.name, option?.name, preferenceNote].filter(Boolean).join(' · ')
          add.disabled = draft.length >= 100
          controls.replaceChildren(line ? quantityButtons(line, label) : add)
        }
        variant.onchange = note.oninput = () => {
          choices.set(item.id, selection())
          refresh()
        }
        refreshCounts.push(refresh)
        refresh()
        append(product, controls, item.options.length || !targetTab() ? settings : null)
        group.append(product)
      }
      products.append(group)
    }
    if (!products.childElementCount) products.append(el('p', { text: 'Позиции не найдены.' }))
  }

  async function loadTabs() {
    if (!visit.seating) return
    tabsReady = false
    retryTabs.hidden = true
    paintBasket()
    const response = await venueGetVisitTabs(backendUrl, venueId, visit.id, seatingDeps, controller.signal)
    if (controller.signal.aborted) return
    if (!response.ok || !Array.isArray(response.data.tabs)) {
      status.textContent = (!response.ok && response.error.message) || 'Не удалось проверить счета. Черновик сохранён.'
      retryTabs.hidden = !response.ok && [401, 403].includes(response.error.status)
      return
    }
    tabs = staffTabs(response.data.tabs)
    tabsReady = true
    // Lines can be added while this read is pending. Persist the first displayed
    // recipient (or the need for a choice) before a reload can change the options.
    if (!attempt && draft.length && !mustSelect && tabs.length) {
      // A restored draft for a future table bill must not follow a newly arrived QR guest.
      selectedTab = restoredWithoutTab ? null : targetTab()?.tabId ?? null
      mustSelect = true
      saveDraft()
    }
    paintBasket()
    if (loaded) paintCatalog()
  }

  async function loadCatalog() {
    await loadMenu()
    if (!controller.signal.aborted) await loadTabs()
  }

  async function loadMenu() {
    loaded = false
    paintBasket()
    retryMenu.hidden = true
    status.textContent = 'Загружаем меню…'
    const response = await venueGetMenu(backendUrl, venueId, seatingDeps, controller.signal)
    if (controller.signal.aborted) return
    if (!response.ok) {
      status.textContent = response.error.message || 'Не удалось загрузить меню.'
      retryMenu.hidden = [401, 403].includes(response.error.status)
      return
    }
    categories = response.data.categories.filter(category => category.isActive !== false)
    loaded = true
    status.textContent = ''
    paintCatalog(); paintBasket()
  }

  async function submit() {
    if (sending || send.disabled) return
    const bill = targetTab()
    const next = attempt ?? { requestId: crypto.randomUUID(), items: draft.map(line => ({ ...line })),
      ...(bill ? { tabId: bill.tabId } : { openTableBillForSession: firstTableSession() }) }
    if (!write(attemptKey, { ...next, directTabId })) {
      status.textContent = 'Не удалось сохранить ключ отправки. Черновик остаётся на экране.'
      return
    }
    // Older clients kept a second copy of the submitted lines beside the pending command.
    if (!attempt || (Array.isArray(saved) && JSON.stringify(saved) === JSON.stringify(next.items))) write(draftKey, null)
    attempt = next
    sending = true; paintBasket()
    status.textContent = 'Отправляем…'
    const response = await requestApi<{ orderId: number }>(backendUrl,
      `/api/venue/visits/${visit.id}/order-submissions?venueId=${venueId}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next), signal: controller.signal },
      seatingDeps)
    if (controller.signal.aborted) return
    sending = false
    if (response.ok) {
      write(attemptKey, null)
      if (directTabId == null) write(tabKey, null)
      onSaved(response.data.orderId); return
    }
    if ([401, 403].includes(response.error.status)) {
      status.textContent = 'Доступ к заказу потерян. Исходная отправка сохранена для проверки после восстановления доступа.'
      editor.replaceChildren()
      paintBasket()
      return
    }
    if ([400, 404, 409, 422].includes(response.error.status)) {
      attempt = null
      const changedTarget = (next.tabId != null || next.openTableBillForSession != null) && [404, 409].includes(response.error.status)
      if (changedTarget) {
        selectedTab = directTabId ?? null
        mustSelect = true
      }
      saveDraft()
      write(attemptKey, null)
      if (changedTarget) {
        if (loaded) void loadTabs()
        else void loadCatalog()
      } else if ([401, 403, 404].includes(response.error.status)) {
        editor.replaceChildren()
        loaded = false
      } else if (response.error.status === 400 || response.error.code === ApiErrorCodes.CART_MENU_SELECTION_UNAVAILABLE) {
        loaded = false
        retryMenu.hidden = false
        paintBasket()
        status.textContent = 'Не удалось добавить позиции. Обновите меню и проверьте сохранённый черновик.'
        return
      } else if (!loaded) void loadCatalog()
    }
    paintBasket()
    status.textContent = attempt ? 'Результат неизвестен. Повтор использует тот же запрос.'
      : response.error.message || 'Не удалось отправить позиции.'
  }

  function browse() {
    paintCatalog()
    if (editor.getBoundingClientRect().top < 0) editor.scrollIntoView({ block: 'start' })
  }
  search.oninput = browse
  paintBasket()
  if (attempt) status.textContent = 'Проверьте результат предыдущей отправки.'
  else void loadCatalog()
  const unregisterRecovery = registerVenueRecovery(async () => {
    if (sending) return false
    if (!attempt) await loadCatalog()
    return Boolean(attempt) || loaded && tabsReady
  })
  return () => { unregisterRecovery(); controller.abort() }
}
