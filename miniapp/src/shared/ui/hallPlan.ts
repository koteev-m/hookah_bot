import { hallPlan, tableStateLabel, type Hall, type HallTable, type Layout } from '../api/seating'
import { append, el } from './dom'

type PlanEditor = {
  layout: (table: HallTable) => Layout | null
  selectedId: () => number | undefined
  move: (table: HallTable, x: number, y: number) => void
  place: (x: number, y: number) => void
  onReady: (ready: boolean) => void
}

type PlanActivity = {
  marks: Array<{ short: string; label: string; count: number }>
  sampled: boolean
}

export function renderHallPlan(root: HTMLElement, options: {
  base: string; venue: number; hall: Hall; tables: HallTable[]; guest?: boolean
  selected?: number; onSelect: (table: HallTable) => void; editor?: PlanEditor
  statusLabel?: (table: HallTable) => string
  activity?: (table: HallTable) => PlanActivity
}) {
  const { hall, tables } = options
  const statusLabel = options.statusLabel ?? ((table: HallTable) => tableStateLabel(table.state))
  const controller = new AbortController()
  let disposed = false
  let url: string | null = null
  const controls = el('div', { className: 'button-row' })
  const zoom = document.createElement('input'); zoom.type = 'range'; zoom.min = '1'; zoom.max = '3'; zoom.step = '.1'; zoom.value = '1'; zoom.setAttribute('aria-label', 'Масштаб схемы')
  const fit = el('button', { text: 'Вписать схему', className: 'button-secondary' }) as HTMLButtonElement
  append(controls, zoom, fit)
  const scroll = el('div', { className: 'hall-plan-scroll' })
  const canvas = el('div', { className: 'hall-plan-canvas' })
  canvas.style.aspectRatio = `${hall.planWidth ?? 1} / ${hall.planHeight ?? 1}`
  const img = document.createElement('img'); img.alt = `Схема: ${hall.name}`; img.draggable = false
  img.hidden = Boolean(options.activity)
  canvas.append(img)
  const editor = options.editor
  const markers = new Map<number, HTMLButtonElement>()
  let ready = !editor && !options.activity
  const point = (event: PointerEvent | MouseEvent) => {
    const rect = canvas.getBoundingClientRect()
    const clamp = (value: number) => Math.min(1, Math.max(0, value))
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)] as const
  }

  function createMarker(table: HallTable) {
    const marker = el('button', { className: `hall-marker hall-marker-${table.state.toLowerCase()}` })
    marker.type = 'button'
    const label = el('span', { text: editor ? String(table.number) : `${table.number}
${statusLabel(table)}` })
    if (options.guest) {
      const state = el('span', { className: 'hall-marker-state', text: statusLabel(table) })
      label.replaceChildren(String(table.number), state)
    }
    label.className = 'hall-marker-label'
    marker.append(label)
    marker.setAttribute('aria-label', `Стол №${table.number}, ${table.capacity ?? 'неизвестно'} мест, ${statusLabel(table)}`)
    marker.disabled = Boolean(options.guest && table.state !== 'AVAILABLE')
    let drag: { id: number; x: number; y: number; offsetX: number; offsetY: number; moved: boolean } | undefined
    let suppressClick = false
    marker.addEventListener('pointerdown', event => {
      if (!editor || !ready || editor.selectedId() !== table.id || !event.isPrimary || event.button !== 0) return
      const layout = editor.layout(table)
      if (!layout) return
      const [x, y] = point(event)
      suppressClick = false
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, offsetX: layout.x - x, offsetY: layout.y - y, moved: false }
      marker.setPointerCapture(event.pointerId)
    })
    marker.addEventListener('pointermove', event => {
      if (!editor || !drag || drag.id !== event.pointerId) return
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) drag.moved = true
      if (!drag.moved) return
      const [x, y] = point(event)
      editor.move(table, x + drag.offsetX, y + drag.offsetY)
    })
    marker.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return
      suppressClick = drag.moved
      drag = undefined
    })
    marker.addEventListener('lostpointercapture', () => { drag = undefined })
    marker.addEventListener('click', event => {
      event.stopPropagation()
      if (!suppressClick || event.detail === 0) options.onSelect(table)
      suppressClick = false
    })
    return marker
  }

  function refresh() {
    if (options.activity) {
      const visible = new Set(tables.filter(table => table.hallId === hall.id).map(table => table.id))
      for (const [id, marker] of markers) {
        if (visible.has(id)) continue
        marker.remove()
        markers.delete(id)
      }
    }
    for (const table of tables) {
      if (table.hallId !== hall.id) continue
      const layout = editor ? editor.layout(table) : table.layout
      let marker = markers.get(table.id)
      if (!layout || !ready) {
        marker?.remove()
        markers.delete(table.id)
        continue
      }
      if (!marker) {
        marker = createMarker(table)
        markers.set(table.id, marker)
        canvas.append(marker)
      }
      const selected = editor ? editor.selectedId() : options.selected
      marker.setAttribute('aria-pressed', String(selected === table.id))
      marker.style.left = `${layout.x * 100}%`
      marker.style.top = `${layout.y * 100}%`
      marker.style.width = `${layout.width * 100}%`
      marker.style.height = `${layout.height * 100}%`
      marker.style.borderRadius = layout.shape === 'ELLIPSE' ? '50%' : '8px'
      marker.style.transform = `translate(-50%, -50%) rotate(${layout.rotation}deg)`
      const label = marker.firstElementChild as HTMLElement
      if (options.activity) {
        const status = statusLabel(table)
        const { marks, sampled } = options.activity(table)
        marker.className = `hall-marker hall-marker-${table.state.toLowerCase()}`
        const accessible = [`Стол №${table.number}`, status, ...marks.map(mark => `${mark.label}: ${mark.count}`)]
        if (sampled) accessible.push('Действия в полученной выборке')
        const description = accessible.join(', ')
        if (marker.getAttribute('aria-label') !== description) {
          marker.setAttribute('aria-label', description)
          const badges = el('span', { className: 'hall-marker-activity' })
          for (const mark of marks) {
            const badge = el('span', { text: mark.short })
            badge.append(el('span', { className: 'hall-marker-count', text: String(mark.count) }))
            badges.append(badge)
          }
          badges.setAttribute('aria-hidden', 'true')
          label.replaceChildren(el('span', { text: String(table.number) }),
            el('span', { className: 'hall-marker-state', text: status }), badges)
        }
      }
      label.style.transform = `rotate(${-layout.rotation}deg)`
    }
  }

  const message = el('div', { className: 'hall-plan-message' })
  message.setAttribute('role', 'status')
  let expanded = false
  const expand = el('button', { text: '⤢', className: 'hall-compact hall-icon' })
  expand.type = 'button'
  function setExpanded(value: boolean) {
    expanded = value
    root.classList.toggle('hall-canvas-expanded', value)
    expand.setAttribute('aria-label', value ? 'Свернуть схему' : 'Развернуть схему')
    expand.setAttribute('aria-expanded', String(value))
    if (!value) fit.click()
  }
  function closeOnEscape(event: KeyboardEvent) {
    if (!expanded || event.key !== 'Escape') return
    event.stopPropagation()
    setExpanded(false)
    expand.focus()
  }
  if (editor) {
    setExpanded(false)
    expand.addEventListener('click', () => setExpanded(!expanded))
    document.addEventListener('keydown', closeOnEscape, { capture: true })
    const toolbar = el('div', { className: 'hall-line' })
    append(toolbar, el('span', { text: 'Выберите стол и разместите его на схеме' }), expand)
    root.append(toolbar)
    canvas.addEventListener('click', event => { if (ready && event.target === canvas) editor.place(...point(event)) })
  }
  zoom.addEventListener('input', () => { canvas.style.width = `${Number(zoom.value) * 100}%` })
  fit.addEventListener('click', () => { zoom.value = '1'; canvas.style.width = '100%'; scroll.scrollTo(0, 0) })
  if (editor) controls.classList.add('hall-zoom')
  append(scroll, canvas)
  append(root, controls, editor || options.activity ? message : null, scroll, editor ? el('span', { text: 'Перетащите выбранный стол в нужное место.' }) : null)
  refresh()

  function showImageError() {
    if (disposed) return
    if (options.guest) {
      // The selectable list stays available even if the plan image cannot be delivered.
      controls.remove()
      message.setAttribute('role', 'status')
      message.textContent = 'Схема зала не загрузилась. Выберите стол из списка ниже.'
      scroll.replaceWith(message)
      return
    }
    if (!editor && !options.activity) { img.alt = 'Не удалось загрузить схему. Используйте список или обновите данные.'; return }
    ready = false
    editor?.onReady(false)
    refresh()
    scroll.hidden = true
    const retry = el('button', { text: 'Повторить', className: 'button-secondary hall-compact' })
    retry.type = 'button'
    retry.addEventListener('click', () => void loadImage())
    message.replaceChildren('Не удалось загрузить схему. ', retry)
  }
  img.addEventListener('load', () => {
    if ((!editor && !options.activity) || disposed) return
    ready = true
    message.replaceChildren()
    scroll.hidden = false
    img.hidden = false
    editor?.onReady(true)
    refresh()
  })
  img.addEventListener('error', showImageError)
  async function loadImage() {
    if (editor || options.activity) {
      message.textContent = 'Загружаем схему…'
      scroll.hidden = Boolean(editor)
    }
    const result = await hallPlan(options.base, options.venue, hall, Boolean(options.guest), controller.signal)
    if (disposed) return
    if (!result.ok) { showImageError(); return }
    if (url) URL.revokeObjectURL(url)
    url = URL.createObjectURL(result.data.blob)
    img.src = url
  }
  void loadImage()
  return Object.assign(() => {
    disposed = true
    controller.abort()
    document.removeEventListener('keydown', closeOnEscape, { capture: true })
    if (url) URL.revokeObjectURL(url)
  }, { refresh })
}
