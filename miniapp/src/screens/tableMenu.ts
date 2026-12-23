import type { MenuCategoryDto, MenuItemDto, MenuItemOptionDto, MenuResponse } from '../shared/api/guestDtos'
import {
  addToCart, buildCartLineKey, getCartSnapshot, removeFromCart, replaceCartLineOption, setCartLineQty, subscribeCart
} from '../shared/state/cartStore'
import { updateItemCache } from '../shared/state/itemCache'
import { append, el } from '../shared/ui/dom'
import {
  formatOptionButtonText, getAvailableItemOptions, getOptionCopy,
  renderMenuCategory, updateItemControls, type MenuItemRefs
} from '../shared/ui/menuRows'
import { formatPrice } from '../shared/ui/price'
import { tableMenuPhotos } from './tableMenuPhotos'

type Options = {
  root: HTMLElement
  menu: MenuResponse
  token: string
  signal: AbortSignal
  view: 'menu' | 'cart'
  category: number
  select: (id: number) => void
  openCart: () => void
  replacement?: string
  confirmation?: HTMLElement
  telegram: HTMLElement | null
}

export function cacheMenu(menu: MenuResponse) {
  updateItemCache(menu.categories.flatMap(c => c.items).map(item => ({
    itemId: item.id, name: item.name, priceMinor: item.priceMinor, currency: item.currency,
    options: getAvailableItemOptions(item)
  })))
}

function action(text: string, click: () => void, className = 'button-secondary') {
  const node = el('button', { text, className })
  node.type = 'button'
  node.onclick = click
  return node
}

export function renderTableMenu({ root, menu, token, signal, view, replacement, category, select, openCart, telegram, confirmation }: Options) {
  const categories = menu.categories.filter(c => c.items.length)
  const items = new Map(categories.flatMap(c => c.items).map(item => [item.id, item]))
  const content = el('section', { className: 'table-content' })
  const feedback = el('p', { className: 'table-feedback' })
  feedback.setAttribute('role', 'status')
  append(root, content, feedback)

  function summary() {
    const { items: lines, totalQty } = getCartSnapshot()
    const totals = new Map<string, number>()
    const rows = [...lines.values()].map(line => {
      const item = items.get(line.itemId)
      const options = item ? getAvailableItemOptions(item) : []
      const option = options.find(o => o.id === line.selectedOptionId)
      const available = item?.isAvailable && (line.selectedOptionId != null ? Boolean(option) : !options.length)
      const name = [item?.name ?? line.draftLabel ?? 'Недоступная позиция', option?.name ?? line.selectedOptionName].filter(Boolean).join(' · ')
      const amount = available ? (item.priceMinor + (option?.priceDeltaMinor ?? 0)) * line.qty : null
      if (amount !== null && item) totals.set(item.currency, (totals.get(item.currency) ?? 0) + amount)
      const price = amount !== null && item ? formatPrice(amount, item.currency) : 'Недоступно'
      return { line, name, price, available }
    })
    const total = rows.some(row => !row.available) ? 'Проверьте позиции'
      : [...totals].map(([currency, amount]) => formatPrice(amount, currency)).join(' + ')
    return { rows, totalQty, total }
  }

  function cart() {
    const { rows, total } = summary()
    content.replaceChildren(el('h1', { text: 'Корзина' }))
    if (!rows.length) {
      content.append(el('p', { text: 'Корзина пуста. Вернитесь в меню, чтобы выбрать позиции.' }))
      if (confirmation) content.append(confirmation)
      return
    }
    for (const { line, name, price, available } of rows) {
      const row = el('div', { className: 'card table-line' })
      const controls = el('div', { className: 'qty-controls' })
      const change = (by: number) => {
        setCartLineQty(line.key, line.qty + by)
        cart()
      }
      const less = action('−', () => change(-1))
      const more = action('+', () => change(1))
      less.setAttribute('aria-label', 'Уменьшить количество · ' + name)
      more.setAttribute('aria-label', 'Увеличить количество · ' + name)
      more.disabled = !available || line.qty >= 50
      append(controls, less, el('strong', { text: String(line.qty) }), more)
      append(row, el('strong', { text: name }), controls, el('span', { text: price }))
      content.append(row)
    }
    const estimate = el('div', { className: 'table-total' })
    append(estimate, el('span', { text: 'Предварительно' }), el('strong', { text: total }))
    const note = el('div', { className: 'card table-note' })
    append(note, el('strong', { text: 'Заказ ещё не отправлен' }),
      confirmation ?? null)
    if (telegram) {
      const other = el('details')
      append(other, el('summary', { text: 'Открыть меню в Telegram' }), telegram,
        el('small', { text: 'В Telegram позиции нужно выбрать заново.' }))
      if (telegram.querySelector('.table-fallback')) other.open = true
      note.append(other)
    }
    append(content, estimate, note)
  }
  if (view === 'cart') return cart()

  const photos = tableMenuPhotos(token, signal)
  const refs = new Map<number, MenuItemRefs>()
  const basket = action('', openCart, 'table-basket')
  const dock = el('div', { className: 'table-dock' })
  dock.append(basket)
  root.append(dock)
  function sync() {
    const { totalQty, total } = summary()
    basket.hidden = !totalQty && !!confirmation
    basket.replaceChildren(el('span', { text: 'Корзина (' + totalQty + ')' }), el('strong', { text: total }))
    const lines = getCartSnapshot().items
    for (const [id, row] of refs) updateItemControls(row, lines.get(buildCartLineKey(id))?.qty ?? 0, true)
  }
  function add(item: MenuItemDto, option?: MenuItemOptionDto) {
    const added = addToCart(item.id, {
      draftLabel: item.name, selectedOptionId: option?.id, selectedOptionName: option?.name,
      priceDeltaMinor: option?.priceDeltaMinor
    })
    feedback.textContent = added.ok ? '' : added.reason === 'storage' ? 'Сначала восстановите корзину.' : 'В корзине уже 50 разных позиций. Уберите ненужные, чтобы добавить ещё.'
    sync()
    return added.ok
  }
  function showItem(item: MenuItemDto, group: MenuCategoryDto, replace?: string) {
    const dialog = el('dialog', { className: 'guest-menu-item-dialog' })
    dialog.setAttribute('aria-labelledby', 'table-item-name')
    const title = el('div', { className: 'guest-menu-item-dialog-header' })
    append(title, el('h2', { id: 'table-item-name', text: item.name }), action('Закрыть', () => dialog.close()))
    const photo = photos.details(item)
    append(dialog, title, photo?.frame, item.description ? el('p', { text: item.description }) : null)
    const options = getAvailableItemOptions(item)
    let selected: MenuItemOptionDto | undefined
    const issue = el('p', { className: 'table-feedback' })
    issue.setAttribute('role', 'status')
    const confirm = action('Добавить', () => {
      if (replace && selected) {
        const result = replaceCartLineOption(replace, selected)
        if (!result.ok) {
          issue.textContent = result.reason === 'conflict' ? 'Такой вариант уже есть в корзине. Выберите другой.'
            : 'Проверьте позицию в корзине и повторите выбор.'
          return
        }
        dialog.close()
        openCart()
      } else if (!replace && add(item, selected)) dialog.close()
    }, 'table-confirm')
    const update = () => {
      const qty = getCartSnapshot().items.get(buildCartLineKey(item.id, selected?.id))?.qty ?? 0
      confirm.disabled = !item.isAvailable || (options.length > 0 && !selected) || qty >= 50
      confirm.textContent = qty >= 50 ? 'Уже 50 в корзине' : (replace ? 'Заменить вариант · ' : 'Добавить · ') + formatPrice(item.priceMinor + (selected?.priceDeltaMinor ?? 0), item.currency)
    }
    if (options.length) {
      const picker = el('fieldset', { className: 'menu-option-picker' })
      picker.append(el('legend', { text: getOptionCopy(item, group).chooseTitle }))
      for (const option of options) {
        const choice = el('label')
        const input = el('input')
        input.type = 'radio'
        input.name = 'table-option'
        input.onchange = () => { selected = option; update() }
        append(choice, input, el('span', { text: formatOptionButtonText(option, item.currency) }))
        picker.append(choice)
      }
      dialog.append(picker)
    }
    update()
    dialog.onclose = () => { photo?.dispose(); dialog.remove() }
    dialog.append(issue, confirm)
    root.append(dialog)
    dialog.showModal()
  }
  content.append(el('h1', { text: 'Меню' }))
  const tabs = el('nav', { className: 'table-categories' })
  tabs.setAttribute('aria-label', 'Разделы меню')
  const list = el('div')
  function display(group: MenuCategoryDto) {
    select(group.id)
    refs.clear()
    for (const tab of Array.from(tabs.children)) tab.setAttribute('aria-pressed', String(tab.id === 'category-' + group.id))
    photos.clear()
    list.replaceChildren(renderMenuCategory(group, refs, photos.thumbnail, false))
    for (const row of refs.values()) {
      row.openButton.onclick = () => showItem(row.item, group)
      row.addButton.onclick = () => row.hasOptions ? showItem(row.item, group) : add(row.item)
      row.plusButton.onclick = () => add(row.item)
      row.minusButton.onclick = () => { removeFromCart(row.item.id); sync() }
      row.plusButton.setAttribute('aria-label', 'Добавить ещё · ' + row.item.name)
      row.minusButton.setAttribute('aria-label', 'Уменьшить количество · ' + row.item.name)
    }
    sync()
  }
  signal.addEventListener('abort', subscribeCart(sync), { once: true })
  if (!categories.length) {
    content.append(el('p', { text: 'Сейчас в меню нет доступных позиций.' }))
    sync()
    return
  }
  if (categories.length > 1) {
    for (const group of categories) {
      const tab = action(group.name, () => display(group))
      tab.id = 'category-' + group.id
      tabs.append(tab)
    }
    content.append(tabs)
  }
  content.append(list)
  const line = replacement && getCartSnapshot().items.get(replacement)
  const target = line && items.get(line.itemId)
  const group = (target && categories.find(c => c.items.includes(target))) || categories.find(c => c.id === category) || categories[0]
  display(group)
  if (replacement) {
    if (target && target.isAvailable && getAvailableItemOptions(target).length) showItem(target, group, replacement)
    else feedback.textContent = 'Замены сейчас нет. Уберите недоступную позицию из корзины.'
  }
}
