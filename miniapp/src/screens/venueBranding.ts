import { venueGetGuestPreview } from '../shared/api/venueApi'
import type { VenueTodayScheduleDto } from '../shared/api/guestDtos'
import {
  loadBrandingImage, loadVenueBranding, saveVenueBranding,
  type BrandingAccent, type BrandingFile, type BrandingImage, type VenueBranding
} from '../shared/api/venueBranding'
import type { RequestDependencies } from '../shared/api/request'
import { append, el } from '../shared/ui/dom'
import { brandingAccents, brandingArtwork, formatVenueTodaySchedule, setBrandingAccent, setBrandingTitle, showBrandingArtwork } from '../shared/ui/venueBranding'

type DraftFile = { source: string; upload: BrandingFile }
type DraftImages = Partial<Record<BrandingImage, DraftFile | null>>
type Appearance = { accent: BrandingAccent; cropX: number; cropY: number }

const fallback: Appearance = { accent: 'neutral', cropX: 50, cropY: 50 }
const kinds = { logo: 'Логотип', cover: 'Обложка' } as const

export function mountVenueBranding(
  root: HTMLElement, base: string, venue: number, deps: RequestDependencies,
  identity: () => { name: string; address: string }, changed: () => void
) {
  const lifetime = new AbortController()
  const opts = { signal: lifetime.signal }
  const urls: Partial<Record<BrandingImage, string>> = {}
  const urlIds: Partial<Record<BrandingImage, string>> = {}
  let saved: VenueBranding = {}
  let draft: Appearance = { ...fallback }
  let staged: DraftImages = {}
  let busy = false
  let theme = 'light'
  let todaySchedule: VenueTodayScheduleDto | null | undefined
  let scheduleKnown = false
  let imageGeneration = 0
  let coverAxis: 'cropX' | 'cropY' | null = null
  let coverTravel = 0
  let drag: { pointer: number; origin: number; value: number } | null = null

  root.classList.add('card', 'venue-brand-editor')
  root.hidden = true
  const title = el('h3', { text: 'Оформление заведения' })
  const status = el('p', { className: 'status' })
  status.setAttribute('role', 'status')
  const preview = el('div', { className: 'venue-brand-preview' })
  const previewTitle = el('h4', { className: 'venue-brand-title' })
  const previewAddress = el('p', { className: 'venue-brand-address' })
  const previewSchedule = el('p', { className: 'venue-brand-schedule' })
  const previewActions = append(el('div', { className: 'venue-brand-preview-actions' }),
    el('span', { className: 'venue-brand-example-primary', text: 'Меню' }),
    el('span', { text: 'Забронировать' }),
    el('span', { text: 'Задать вопрос' }),
    el('span', { text: 'В избранное' }))
  const directions = el('p', { className: 'venue-brand-directions', text: 'Как добраться' })
  previewActions.setAttribute('aria-hidden', 'true')
  directions.setAttribute('aria-hidden', 'true')
  const previewHeading = el('p', { text: 'Так будет выглядеть' })
  const themes = el('div', { className: 'venue-brand-choices' })
  themes.setAttribute('role', 'group')
  themes.setAttribute('aria-label', 'Тема предпросмотра')
  const themeButtons = (['light', 'dark'] as const).map((value) => {
    const button = el('button', { className: 'button-secondary', text: value === 'light' ? 'Светлая' : 'Тёмная' })
    button.type = 'button'
    button.onclick = () => { theme = value; paintPreview() }
    return button
  })
  append(themes, ...themeButtons)

  const uploads = el('div', { className: 'venue-brand-uploads' })
  const thumbnails = new Map<BrandingImage, HTMLElement>()
  const mutationControls: Array<HTMLButtonElement | HTMLInputElement> = []
  for (const kind of ['logo', 'cover'] as const) {
    const input = el('input') as HTMLInputElement
    input.type = 'file'
    input.accept = 'image/jpeg,image/png'
    input.hidden = true
    const choose = el('button', { className: 'button-secondary', text: 'Выбрать' })
    choose.type = 'button'
    choose.setAttribute('aria-label', `Выбрать: ${kinds[kind]}`)
    choose.onclick = () => input.click()
    const remove = el('button', { className: 'button-secondary', text: 'Убрать' })
    remove.type = 'button'
    remove.setAttribute('aria-label', `Убрать: ${kinds[kind]}`)
    remove.onclick = () => { staged[kind] = null; edit() }
    input.onchange = () => { void selectFile(kind, input) }
    const thumbnail = el('span', { className: 'venue-brand-upload-thumbnail' })
    thumbnail.setAttribute('aria-hidden', 'true')
    thumbnails.set(kind, thumbnail)
    mutationControls.push(input, choose, remove)
    append(uploads, append(el('div', { className: 'venue-brand-upload' }), thumbnail,
      el('strong', { text: kinds[kind] }), choose, remove, input))
  }

  const crop = el('div', { className: 'venue-brand-crop' })
  const cropFrame = el('div', { className: 'venue-brand-cover' })
  const cropImage = new Image()
  cropImage.alt = ''
  cropImage.draggable = false
  cropFrame.appendChild(cropImage)
  const sliderLabel = el('span')
  const slider = el('input') as HTMLInputElement
  slider.type = 'range'
  slider.min = '0'
  slider.max = '100'
  slider.oninput = () => { if (coverAxis) frameChange(coverAxis, Number(slider.value)) }
  const sliderRow = append(el('label'), sliderLabel, slider)
  append(crop, cropFrame, sliderRow)
  mutationControls.push(slider)

  const palette = el('div', { className: 'venue-brand-choices' })
  palette.setAttribute('role', 'group')
  palette.setAttribute('aria-label', 'Цветовой акцент')
  const colors = (Object.keys(brandingAccents) as BrandingAccent[]).map((accent) => {
    const button = el('button', { className: 'button-secondary', text: brandingAccents[accent] })
    button.type = 'button'
    button.dataset.brandingChoice = accent
    button.onclick = () => { draft.accent = accent; edit() }
    mutationControls.push(button)
    return [accent, button] as const
  })
  append(palette, ...colors.map(([, button]) => button))
  const actions = el('div', { className: 'venue-brand-actions' })
  const save = el('button', { text: 'Сохранить оформление' })
  const cancel = el('button', { className: 'button-secondary', text: 'Отменить правки' })
  const reset = el('button', { className: 'button-secondary', text: 'Сбросить оформление' })
  const reload = el('button', { className: 'button-secondary', text: 'Обновить данные' })
  for (const button of [save, cancel, reset, reload]) button.type = 'button'
  reload.hidden = true
  append(actions, save, cancel, reset)
  const form = append(el('div', { className: 'venue-brand-editor-form' }), previewHeading, themes, preview, uploads, crop,
    el('h4', { text: 'Акцент' }), palette, actions)
  form.hidden = true
  append(root, title, form, reload, status)
  mutationControls.push(save, cancel, reset, reload)

  function appearance(branding: VenueBranding): Appearance {
    return { accent: branding.accent ?? 'neutral', cropX: branding.cropX ?? 50, cropY: branding.cropY ?? 50 }
  }
  function savedId(kind: BrandingImage) { return kind === 'logo' ? saved.logoId : saved.coverId }
  function image(kind: BrandingImage) {
    const local = staged[kind]
    return local === null ? undefined : local?.source ?? urls[kind]
  }
  function dirty() {
    return Object.keys(staged).length > 0 || draft.accent !== (saved.accent ?? 'neutral')
      || draft.cropX !== (saved.cropX ?? 50) || draft.cropY !== (saved.cropY ?? 50)
  }
  function message(text: string) {
    status.textContent = text
    changed()
  }
  function paintPreview() {
    const venueIdentity = identity()
    const name = venueIdentity.name.trim() || 'Заведение'
    const artwork = brandingArtwork(name, draft.cropX, draft.cropY)
    const coverUrl = image('cover'), logoUrl = image('logo')
    if (coverUrl) showBrandingArtwork(artwork.cover, coverUrl)
    if (logoUrl) showBrandingArtwork(artwork.mark, logoUrl)
    for (const [kind, thumbnail] of thumbnails) {
      const frame = el('span', { text: kind === 'logo' ? artwork.mark.textContent ?? '' : '—' })
      thumbnail.replaceChildren(frame)
      const url = image(kind)
      if (url) showBrandingArtwork(frame, url)
    }
    setBrandingAccent(preview, draft)
    setBrandingTitle(previewTitle, name)
    previewAddress.textContent = venueIdentity.address
    previewAddress.hidden = !venueIdentity.address
    directions.hidden = !venueIdentity.address
    previewSchedule.textContent = scheduleKnown ? formatVenueTodaySchedule(todaySchedule) || 'График не указан' : 'Статус работы недоступен'
    previewSchedule.classList.toggle('venue-brand-is-open', todaySchedule?.isOpenNow === true)
    preview.dataset.brandingTheme = theme
    themeButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(theme === (index === 0 ? 'light' : 'dark'))))
    preview.replaceChildren(artwork.cover, artwork.mark, previewTitle, previewAddress, previewSchedule, previewActions, directions)
    crop.hidden = !coverUrl
    if (coverUrl && cropImage.getAttribute('src') !== coverUrl) {
      coverAxis = null
      cropImage.src = coverUrl
    }
    updateFrame()
    for (const [accent, button] of colors) button.setAttribute('aria-pressed', String(accent === draft.accent))
    save.disabled = busy || !dirty()
    cancel.disabled = busy || !dirty()
  }
  function updateFrame() {
    for (const target of [cropFrame, preview.querySelector<HTMLElement>('.venue-brand-cover')]) {
      target?.style.setProperty('--brand-crop-x', `${draft.cropX}%`)
      target?.style.setProperty('--brand-crop-y', `${draft.cropY}%`)
    }
    sliderRow.hidden = !coverAxis
    if (coverAxis) {
      sliderLabel.textContent = coverAxis === 'cropX' ? 'Левее / правее' : 'Выше / ниже'
      slider.value = String(draft[coverAxis])
    }
  }
  function measureCrop() {
    const w = cropFrame.clientWidth, h = cropFrame.clientHeight
    if (!w || !h || !cropImage.naturalWidth || !cropImage.naturalHeight) return
    const scale = Math.max(w / cropImage.naturalWidth, h / cropImage.naturalHeight)
    const x = cropImage.naturalWidth * scale - w, y = cropImage.naturalHeight * scale - h
    coverAxis = x > 1 ? 'cropX' : y > 1 ? 'cropY' : null
    coverTravel = Math.max(x, y)
    updateFrame()
  }
  cropImage.onload = measureCrop
  const resize = new ResizeObserver(measureCrop)
  resize.observe(cropFrame)
  cropFrame.onpointerdown = (event) => {
    if (busy || !coverAxis || !coverTravel || drag || event.button !== 0) return
    drag = { pointer: event.pointerId, origin: coverAxis === 'cropX' ? event.clientX : event.clientY, value: draft[coverAxis] }
    cropFrame.setPointerCapture(event.pointerId)
  }
  cropFrame.onpointermove = (event) => {
    if (!drag || drag.pointer !== event.pointerId || !coverAxis) return
    const position = coverAxis === 'cropX' ? event.clientX : event.clientY
    frameChange(coverAxis, drag.value + 100 * (drag.origin - position) / coverTravel)
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    cropFrame.addEventListener(type, () => { drag = null })
  }
  function frameChange(axis: 'cropX' | 'cropY', value: number) {
    draft[axis] = Math.max(0, Math.min(100, Math.round(value)))
    updateFrame()
    save.disabled = cancel.disabled = busy || !dirty()
    message('Есть несохранённые изменения.')
  }
  function edit() {
    paintPreview()
    message(dirty() ? 'Есть несохранённые изменения.' : '')
  }
  function setBusy(next: boolean) {
    busy = next
    for (const control of mutationControls) control.disabled = next
    save.disabled = cancel.disabled = next || !dirty()
    changed()
  }
  async function selectFile(kind: BrandingImage, input: HTMLInputElement) {
    const file = input.files?.[0]
    if (!file || busy) return
    if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      input.value = ''
      message('Выберите изображение JPEG или PNG до 5 МБ.')
      return
    }
    setBusy(true)
    try {
      const source = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = reject
        reader.readAsDataURL(file)
      })
      const check = new Image()
      check.src = source
      await check.decode()
      if (opts.signal.aborted) return
      staged[kind] = { source, upload: { mime: file.type, base64: source.slice(source.indexOf(',') + 1) } }
      if (kind === 'cover') draft.cropX = draft.cropY = 50
      edit()
    } catch {
      if (!opts.signal.aborted) message('Не удалось открыть изображение. Выберите другой файл.')
    } finally {
      input.value = ''
      if (!opts.signal.aborted) setBusy(false)
    }
  }
  function forget(kind: BrandingImage) {
    const url = urls[kind]
    if (url) URL.revokeObjectURL(url)
    delete urls[kind]
    delete urlIds[kind]
  }
  async function loadImages() {
    const generation = ++imageGeneration
    await Promise.all((['logo', 'cover'] as const).map(async (kind) => {
      const id = savedId(kind)
      if (id === urlIds[kind]) return
      forget(kind)
      if (!id) return
      const answer = await loadBrandingImage(base, venue, 'owner', kind, id, deps, opts.signal)
      if (!answer.ok || opts.signal.aborted || imageGeneration !== generation) return
      urls[kind] = URL.createObjectURL(answer.data.blob)
      urlIds[kind] = id
    }))
    if (!opts.signal.aborted && generation === imageGeneration) paintPreview()
  }
  async function load() {
    const result = await loadVenueBranding(base, venue, deps, opts.signal)
    if (opts.signal.aborted) return
    if (!result.ok) {
      root.hidden = false
      reload.hidden = false
      message('Не удалось загрузить оформление. Нажмите «Обновить данные», чтобы повторить.')
      return
    }
    if (!result.data.branding) { root.hidden = true; return }
    saved = result.data.branding
    draft = appearance(saved)
    staged = {}
    root.hidden = false
    form.hidden = false
    reload.hidden = true
    message('')
    paintPreview()
    await Promise.all([
      loadImages(),
      venueGetGuestPreview(base, venue, deps, opts.signal).then(result => {
        if (opts.signal.aborted) return
        scheduleKnown = result.ok
        todaySchedule = result.ok ? result.data.venue.todaySchedule : null
        paintPreview()
      })
    ])
  }
  cancel.onclick = () => { draft = appearance(saved); staged = {}; edit(); message('Несохранённые правки отменены.') }
  reset.onclick = () => {
    draft = { ...fallback }
    staged = {}
    if (saved.logoId) staged.logo = null
    if (saved.coverId) staged.cover = null
    edit()
    if (dirty()) message('Сброс подготовлен. Сохраните оформление, чтобы применить его.')
  }
  reload.onclick = async () => {
    if (dirty() && !window.confirm('Обновить данные? Ваши несохранённые правки будут удалены.')) return
    setBusy(true)
    try { await load() } finally { if (!opts.signal.aborted) setBusy(false) }
  }
  save.onclick = async () => {
    setBusy(true)
    message('Сохраняем оформление…')
    try {
      const result = await saveVenueBranding(base, venue, {
        revision: saved.revision ?? 0, ...draft,
        logo: staged.logo?.upload, cover: staged.cover?.upload,
        removeLogo: staged.logo === null, removeCover: staged.cover === null
      }, deps, opts.signal)
      if (opts.signal.aborted) return
      if (!result.ok && (result.error.status === 413 || result.error.code === 'VENUE_INFO_MEDIA_INVALID')) {
        message(result.error.status === 413
          ? 'Размер запроса превышает лимит. Выберите изображения до 5 МБ.'
          : result.error.message || 'Выберите JPEG или PNG до 5 МБ и 12,5 Мп.')
        return
      }
      if (!result.ok || !result.data.branding) {
        reload.hidden = false
        message('Не удалось подтвердить сохранение. Правки остались в редакторе. При конфликте нажмите «Обновить данные».')
        return
      }
      saved = result.data.branding
      draft = appearance(saved)
      staged = {}
      reload.hidden = true
      message('Оформление сохранено.')
      await loadImages()
    } finally {
      if (!opts.signal.aborted) setBusy(false)
    }
  }
  void load()
  return {
    dirty, busy: () => busy, updateIdentity: () => { if (!root.hidden) paintPreview() },
    dispose: () => { lifetime.abort(); resize.disconnect(); forget('logo'); forget('cover') }
  }
}
