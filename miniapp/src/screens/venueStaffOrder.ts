import { staffTabs } from '../shared/utils/venueTabLabels'
import { venueGetMenu, venueGetOrderDetail, venueGetVisitTabs } from '../shared/api/venueApi'
import { ApiErrorCodes } from '../shared/api/types'
import { requestApi } from '../shared/api/request'
import { seatingDeps, type HallTable, type OperationalVisit } from '../shared/api/seating'
import type { VenueMenuCategoryDto, VenueVisitTabDto } from '../shared/api/venueDtos'
import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'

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
  const saved = read<Line[] | { items: Line[]; tabId: number | null }>(draftKey)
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
  let mustSelect = selectedTab != null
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
  const totals = el('p')
  const submitLabel = visit.activeOrderId ? 'Отправить дозаказ' : 'Отправить заказ'
  const send = button(submitLabel, () => void submit())
  send.className = 'button'
  const retryMenu = button('Обновить меню', () => void loadCatalog())
  retryMenu.hidden = true
  const target = el('div', { className: 'venue-staff-order-target' })
  const retryTabs = button('Обновить счета', () => void loadTabs())
  retryTabs.hidden = true
  const destination = el('p', { className: 'muted' })
  const jump = button('', () => { basket.scrollIntoView({ block: 'start' }); basket.focus({ preventScroll: true }) })
  jump.className = 'button venue-staff-review'
  basket.tabIndex = -1
  append(editor, target, search, filters, append(el('div'), products, jump), basket)
  append(basket, el('h4', { text: 'Выбранные позиции' }), destination, lines, totals)
  append(root, heading, summary, status, retryMenu, retryTabs, editor, send)

  if (conflictingAttempt) {
    editor.hidden = send.hidden = true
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
    write(draftKey, draft.length ? { items: draft, tabId } : null)
  }

  function paintBasket() {
    lines.replaceChildren()
    let subtotal = 0
    let currency = ''
    let known = true
    const items = categories.flatMap(category => category.items)
    draft.forEach((line, index) => {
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
        subtotal += (item.priceMinor + (option?.priceDeltaMinor ?? 0)) * line.qty
      }
      const change = (delta: number) => {
        if (delta > 0 && line.qty >= 100) return
        line.qty += delta
        if (!line.qty) draft.splice(index, 1)
        saveDraft(); paintBasket()
      }
      const controls = el('div', { className: 'venue-work-filters' })
      append(controls, button('−', () => change(-1)), button('+', () => change(1)),
        button('Убрать', () => { draft.splice(index, 1); saveDraft(); paintBasket() }))
      controls.children[0].setAttribute('aria-label', `Уменьшить количество: ${label}`)
      controls.children[1].setAttribute('aria-label', `Увеличить количество: ${label}`)
      row.append(controls); lines.append(row)
    })
    const quantity = draft.reduce((sum, line) => sum + line.qty, 0)
    totals.textContent = known && currency ? `Позиций: ${quantity} · ${formatPrice(subtotal, currency)}` : `Позиций: ${quantity}`
    const bill = targetTab()
    const needsTab = mustSelect || Boolean(visit.seating && tabs.length)
    destination.textContent = [table ? `Стол №${table.number}` : 'Без стола', bill?.label].filter(Boolean).join(' · ')
    jump.textContent = `К отправке · ${quantity}`
    jump.hidden = !quantity || !products.childElementCount
    basket.hidden = !quantity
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
    send.textContent = attempt ? 'Проверить отправку' : submitLabel
  }

  function paintCatalog() {
    products.replaceChildren()
    const term = search.value.trim().toLocaleLowerCase('ru')
    filters.replaceChildren()
    const sections = categories.filter(category => category.items.length)
    const overview = !term && categoryId == null && sections.length > 1
    jump.hidden = !draft.length || overview
    if (overview) {
      for (const category of sections) {
        const section = button('', () => { categoryId = category.id; paintCatalog() })
        section.className = 'menu-category-button'
        section.setAttribute('aria-label', category.name)
        append(section, el('strong', { text: category.name }), el('span', { className: 'muted', text: `${category.items.length} ›` }))
        filters.append(section)
      }
      filters.append(button('Всё меню', () => { categoryId = 'all'; paintCatalog() }))
      return
    }
    if (sections.length > 1) {
      filters.append(button('К разделам меню', () => { categoryId = null; search.value = ''; paintCatalog() }))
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
        append(product, el('strong', { text: item.name }), el('p', { text: formatPrice(item.priceMinor, item.currency) }))
        if (item.description) product.append(el('p', { text: item.description }))
        if (!item.isAvailable) {
          product.append(el('p', { text: 'Стоп-лист' }))
          group.append(product)
          continue
        }
        const variant = el('select', { className: 'venue-input' })
        variant.setAttribute('aria-label', `Вариант: ${item.name}`)
        variant.add(new Option('Без варианта', ''))
        for (const option of item.options) {
          const choice = new Option(`${option.name} · ${formatPrice(item.priceMinor + option.priceDeltaMinor, item.currency)}`, String(option.id))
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
        const add = button('Добавить', () => {
          const selectedOptionId = variant.value ? Number(variant.value) : undefined
          const preferenceNote = note.value.trim() || undefined
          const existing = draft.find(line => line.itemId === item.id && line.selectedOptionId === selectedOptionId && line.preferenceNote === preferenceNote)
          if (existing && existing.qty < 100) existing.qty++
          else if (!existing && draft.length < 100) draft.push({ itemId: item.id, qty: 1, selectedOptionId, preferenceNote })
          else { status.textContent = 'Достигнут предел количества в одной отправке.'; return }
          // Pin even an implicit single recipient when the draft is started.
          const bill = targetTab()
          if (bill && directTabId == null) {
            selectedTab = bill.tabId
            mustSelect = true
          }
          saveDraft(); paintBasket()
          status.textContent = `Добавлено: ${item.name}.`
        })
        add.setAttribute('aria-label', `Добавить: ${item.name}`)
        append(product, item.options.length || !targetTab() ? settings : null, add)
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
      selectedTab = targetTab()?.tabId ?? null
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
    if ([400, 401, 403, 404, 409, 422].includes(response.error.status)) {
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

  search.oninput = paintCatalog
  paintBasket()
  if (attempt) status.textContent = 'Проверьте результат предыдущей отправки.'
  else void loadCatalog()
  return () => controller.abort()
}
