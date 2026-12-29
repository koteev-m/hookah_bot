import { el } from '../shared/ui/dom'

const paths = {
  overview: 'M3 20h18M6 16V9m6 7V4m6 12v-5',
  dashboard: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  hall: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  orders: 'M5 21V3h14v18l-3-2-4 2-4-2zM9 8h6m-6 4h4',
  bookings: 'M4 5h16v15H4zM8 3v4m8-4v4M4 10h16m-12 5h3',
  calls: 'M4 17l2-4v-3a6 6 0 0 1 12 0v3l2 4zM10 20a3 3 0 0 0 4 0M12 3v1',
  messages: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h4',
  accounting: 'M20 9V6H4a2 2 0 0 1 2-2h10M4 6v14h16v-5M21 10h-7v4h7z',
  menu: 'M3 5q5-2 9 1 4-3 9-1v14q-4-2-9 1-5-3-9-1zM12 6v14M7 9h2m6 0h2M7 13h2',
  staff: 'M3 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3.5 3.5 0 0 1 0 6.5M18 14q3 1 3 5',
  shifts: 'M5 5h14v15H5zM8 3v4m8-4v4M9 14l2 2 4-4',
  settings: 'M3 7h5m4 0h9M3 17h11m4 0h3M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  more: 'M4 6h16M4 12h16M4 18h16'
}

export function navIcon(button: HTMLElement) {
  const name = button.dataset.navRoute as keyof typeof paths
  if (!Object.hasOwn(paths, name) || button.querySelector('svg')) return
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  button.prepend(svg)
}

export function railBrand() {
  const brand = el('span', { className: 'work-brand', text: 'Hookah Tootah' })
  brand.setAttribute('aria-hidden', 'true')
  const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  mark.setAttribute('viewBox', '0 0 36 36')
  const lines = document.createElementNS(mark.namespaceURI, 'path')
  lines.setAttribute('d', 'M10 10v16m16-16v16M10 20c8 0 8-5 16-5m-8 3v8')
  mark.append(lines)
  brand.prepend(mark)
  return brand
}

export function railGroup(title: string) {
  const label = el('span', { className: 'work-rail-label', text: title })
  label.setAttribute('aria-hidden', 'true')
  return label
}
