import type { MenuCategoryDto, MenuItemDto, MenuItemOptionDto } from '../api/guestDtos'
import { append, el } from './dom'
import { formatPrice } from './price'

const MAX_ITEM_QTY = 50
const HOOKAH_ITEM_NOTE_PLACEHOLDER = 'Например: покрепче, полегче, больше мяты, без ментола'
const DEFAULT_ITEM_NOTE_PLACEHOLDER = 'Например: без сахара, без льда, потеплее'

export type MenuItemRefs = {
  item: MenuItemDto
  row: HTMLElement
  openButton: HTMLButtonElement
  favoriteButton: HTMLButtonElement | null
  orderControls: HTMLDivElement
  qtyLabel: HTMLSpanElement
  addButton: HTMLButtonElement
  minusButton: HTMLButtonElement
  plusButton: HTMLButtonElement
  qtyControls: HTMLDivElement
  isAvailable: boolean
  hasOptions: boolean
}

export function renderMenuCategory(
  category: Pick<MenuCategoryDto, 'name' | 'items'>,
  itemRefs: Map<number, MenuItemRefs>,
  renderThumbnail: (item: MenuItemDto) => HTMLElement | null,
  showFavorite: boolean
) {
  const categorySection = el('section', { className: 'menu-category' })
  const title = el('h4', { text: category.name })
  const list = el('div', { className: 'menu-items' })

  category.items.forEach((item) => {
    const itemOptions = getAvailableItemOptions(item)
    const row = el('div', { className: 'menu-item' })
    row.dataset.menuItemId = String(item.id)
    const summary = el('div', { className: 'menu-item-summary' })
    const text = el('div', { className: 'menu-item-summary-text' })
    const openButton = el('button', { className: 'menu-item-open' })
    openButton.type = 'button'
    openButton.setAttribute('aria-label', `Открыть позицию «${item.name}»`)
    const info = el('span', { className: 'menu-item-info' })
    const name = el('strong', { text: item.name })
    const price = el('strong', { id: `guest-menu-price-${item.id}`, text: formatPrice(item.priceMinor, item.currency) })
    openButton.setAttribute('aria-describedby', price.id)
    const priceLine = el('div', { className: 'menu-item-price-line' })
    priceLine.appendChild(price)
    append(info, name)
    if (item.description) info.appendChild(el('span', { className: 'menu-item-description', text: item.description }))
    openButton.appendChild(info)
    append(text, openButton, priceLine)
    append(summary, text, renderThumbnail(item))

    const controls = el('div', { className: 'menu-item-controls' })
    controls.hidden = true
    const addButton = el('button', {
      className: 'button-small',
      text: itemOptions.length > 0 ? 'Выбрать' : 'Добавить'
    }) as HTMLButtonElement
    const qtyControls = el('div', { className: 'qty-controls' }) as HTMLDivElement
    const minusButton = el('button', { className: 'button-small', text: '−' }) as HTMLButtonElement
    const qtyLabel = el('span', { className: 'qty-label', text: '0' }) as HTMLSpanElement
    const plusButton = el('button', { className: 'button-small', text: '+' }) as HTMLButtonElement
    append(qtyControls, minusButton, qtyLabel, plusButton)
    append(controls, addButton, qtyControls)
    const favoriteButton = showFavorite && item.isAvailable
      ? el('button', { className: 'button-small button-secondary favorite-toggle menu-item-favorite', text: '♡' })
      : null
    if (favoriteButton) {
      favoriteButton.type = 'button'
      favoriteButton.hidden = true
      favoriteButton.dataset.testid = `favorite-menu-item-${item.id}`
      priceLine.appendChild(favoriteButton)
    }

    if (!item.isAvailable) {
      const badge = el('span', { className: 'menu-item-badge', text: 'Нет в наличии' })
      info.appendChild(badge)
      addButton.disabled = true
      plusButton.disabled = true
    }

    itemRefs.set(item.id, {
      item,
      row,
      openButton,
      favoriteButton,
      orderControls: controls,
      qtyLabel,
      addButton,
      minusButton,
      plusButton,
      qtyControls,
      isAvailable: item.isAvailable,
      hasOptions: itemOptions.length > 0
    })

    append(row, summary, controls)
    list.appendChild(row)
  })

  append(categorySection, title, list)
  return categorySection
}

export function getAvailableItemOptions(item: MenuItemDto): MenuItemOptionDto[] {
  return (item.options ?? []).filter((option) => option.isAvailable !== false)
}

function isKnownNonHookahMenuType(value: string | null | undefined) {
  return value === 'DRINK' || value === 'FOOD' || value === 'TEA'
}

function hasHookahContextText(value: string | null | undefined) {
  const normalized = value?.trim().toLocaleLowerCase('ru-RU') ?? ''
  return (
    normalized.includes('кальян') ||
    normalized.includes('hookah') ||
    normalized.includes('табак') ||
    normalized.includes('вкус') ||
    normalized.includes('чаша') ||
    normalized.includes('крепост') ||
    normalized.includes('мят') ||
    normalized.includes('ментол')
  )
}

function isHookahMenuContext(item: MenuItemDto, category?: MenuCategoryDto | null) {
  const itemType = item.effectiveItemType ?? item.itemType
  if (itemType === 'HOOKAH') return true
  if (isKnownNonHookahMenuType(itemType)) return false
  if (category?.categoryType === 'HOOKAH') return true
  if (isKnownNonHookahMenuType(category?.categoryType)) return false
  return [category?.name, item.name, ...(item.options ?? []).map((option) => option.name)].some(hasHookahContextText)
}

export function findMenuItemCategory(item: MenuItemDto, categories: MenuCategoryDto[]) {
  return categories.find((category) => category.items.some((candidate) => candidate.id === item.id)) ?? null
}

export function getOptionCopy(item: MenuItemDto, category?: MenuCategoryDto | null) {
  const isHookah = isHookahMenuContext(item, category)
  return {
    chooseTitle: isHookah ? 'Выберите вкус' : 'Выберите опцию',
    selectedLabel: isHookah ? 'Вкус' : 'Опция',
    backToChoice: isHookah ? '← К выбору вкуса' : '← К выбору опции',
    notePlaceholder: isHookah ? HOOKAH_ITEM_NOTE_PLACEHOLDER : DEFAULT_ITEM_NOTE_PLACEHOLDER
  }
}

export function formatOptionButtonText(option: MenuItemOptionDto, currency: string): string {
  if (option.priceDeltaMinor > 0) {
    return `${option.name} +${formatPrice(option.priceDeltaMinor, currency)}`
  }
  if (option.priceDeltaMinor < 0) {
    return `${option.name} ${formatPrice(option.priceDeltaMinor, currency)}`
  }
  return `${option.name} · Без доплаты`
}

export function updateItemControls(refs: MenuItemRefs, qty: number, canOrder: boolean) {
  refs.qtyLabel.textContent = String(qty)
  refs.orderControls.hidden = !canOrder
  if (!canOrder) {
    refs.addButton.hidden = true
    refs.qtyControls.style.display = 'none'
    refs.addButton.disabled = true
    refs.minusButton.disabled = true
    refs.plusButton.disabled = true
    return
  }
  if (refs.hasOptions) {
    refs.addButton.hidden = false
    refs.addButton.textContent = 'Выбрать'
    refs.qtyControls.style.display = 'none'
    refs.addButton.disabled = !refs.isAvailable
    refs.minusButton.disabled = true
    refs.plusButton.disabled = true
    return
  }
  refs.addButton.hidden = qty > 0
  refs.qtyControls.style.display = qty === 0 ? 'none' : 'inline-flex'
  refs.minusButton.disabled = qty <= 0
  refs.plusButton.disabled = qty >= MAX_ITEM_QTY || !refs.isAvailable
  refs.addButton.disabled = !refs.isAvailable
}
