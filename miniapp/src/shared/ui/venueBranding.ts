import type { VenueTodayScheduleDto } from '../api/guestDtos'
import type { VenueBranding } from '../api/venueBranding'
import { el } from './dom'
import '../../venueBranding.css'

export const brandingAccents = { neutral: 'Нейтральный', warm: 'Тёплый', pine: 'Хвойный' } as const

export function setBrandingAccent(element: HTMLElement, branding?: VenueBranding | null) {
  if (branding) element.dataset.venueBranding = branding.accent && branding.accent in brandingAccents ? branding.accent : 'neutral'
  else delete element.dataset.venueBranding
}

export function venueInitials(title: string) {
  return title.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0] ?? '').join('').toLocaleUpperCase() || '•'
}

export function setBrandingTitle(element: HTMLElement, title: string) {
  element.textContent = title
  element.dataset.brandingTitleSize = title.length > 46 ? 'small' : title.length > 28 ? 'medium' : 'large'
}

export function brandingArtwork(title: string, cropX: number, cropY: number) {
  const cover = el('div', { className: 'venue-brand-cover' })
  const mark = el('div', { className: 'venue-brand-mark', text: venueInitials(title) })
  mark.setAttribute('aria-hidden', 'true')
  cover.style.setProperty('--brand-crop-x', `${cropX}%`)
  cover.style.setProperty('--brand-crop-y', `${cropY}%`)
  return { cover, mark }
}

export function showBrandingArtwork(container: HTMLElement, url: string) {
  const image = new Image()
  image.alt = ''
  image.draggable = false
  image.onload = () => { container.replaceChildren(image) }
  image.src = url
}

export function formatVenueTodaySchedule(schedule: VenueTodayScheduleDto | null | undefined): string {
  if (!schedule) return ''
  if (schedule.isConfigured === false) return schedule.statusLabel || 'График не указан'
  const timeLabel = schedule.timeLabel?.trim()
  return timeLabel ? `${schedule.statusLabel} · ${timeLabel}` : schedule.statusLabel
}
