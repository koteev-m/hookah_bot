import type { RequestDependencies } from '../shared/api/request'
import type { ApiErrorInfo, ApiResult } from '../shared/api/types'
import { venueDeleteMenuItemPhoto, venueGetMenuItemPhoto, venueUploadMenuItemPhoto } from '../shared/api/venueApi'
import { append, el } from '../shared/ui/dom'
import { loadMenuPhoto, menuPhotoId, menuPhotoImage } from '../shared/ui/menuPhoto'

type MenuPhotoEditorOptions = {
  backendUrl: string
  venueId: number
  itemId: number
  deps: RequestDependencies
  onChange: (photoId: string | null) => void
  onRefresh: () => Promise<boolean>
}

const MAX_PHOTO_BYTES = 10 * 1024 * 1024

export function createVenueMenuPhotoEditor(options: MenuPhotoEditorOptions) {
  const { backendUrl, venueId, itemId, deps, onChange, onRefresh } = options
  const element = el('details', { className: 'venue-menu-photo-editor' })
  const summary = el('summary', { text: 'Фото позиции' })
  const body = el('div', { className: 'venue-menu-photo-body' })
  const preview = el('div')
  const fileField = el('label')
  const fileInput = el('input')
  fileInput.type = 'file'
  fileInput.accept = 'image/jpeg,image/png,.jpg,.jpeg,.png'
  append(fileField, el('span', { text: 'Выбрать фото' }), fileInput)
  const help = el('p', { className: 'status' })
  const save = el('button', { className: 'button-small', text: 'Сохранить фото' })
  const cancel = el('button', { className: 'button-small button-secondary', text: 'Отменить выбор фото' })
  const remove = el('button', { className: 'button-small button-danger', text: 'Удалить фото' })
  const refresh = el('button', { className: 'button-small button-secondary', text: 'Обновить состояние фото' })
  const status = el('p', { className: 'status', text: '' })
  status.setAttribute('aria-live', 'polite')
  const actions = el('div', { className: 'venue-inline-actions' })
  append(actions, save, cancel, remove, refresh)
  append(body, preview, help, fileField, actions, status)
  append(element, summary, body)

  let photoId: string | null = null
  let itemName = ''
  let uploadAvailable = false
  let attempt: { file: File; requestId: string; previousId: string | null } | null = null
  let readDispose: (() => void) | undefined
  let write: AbortController | null = null
  let refreshing = false
  let needsRefresh = false
  let uploadUnconfirmed = false
  let disposed = false

  const updateControls = () => {
    const busy = write !== null || refreshing
    fileField.hidden = save.hidden = !uploadAvailable
    fileInput.disabled = busy || needsRefresh || uploadUnconfirmed
    save.disabled = !attempt || busy || needsRefresh
    save.textContent = uploadUnconfirmed ? 'Повторить загрузку' : 'Сохранить фото'
    cancel.hidden = !attempt
    cancel.disabled = busy
    remove.hidden = !photoId
    remove.disabled = busy || needsRefresh || attempt !== null
    refresh.hidden = !needsRefresh && !uploadUnconfirmed && !refreshing
    refresh.disabled = busy
    help.textContent = uploadAvailable
      ? 'JPEG или PNG, до 10 МБ. При замене прежнее фото останется доступно до успешного сохранения нового.'
      : 'Загрузка фото временно недоступна.'
  }

  const updatePreview = () => {
    readDispose?.()
    preview.replaceChildren()
    if (!element.open) return
    const current = photoId
    if (!current) {
      preview.textContent = 'Фото не добавлено'
      return
    }
    const image = menuPhotoImage(itemName, 'full')
    preview.appendChild(image)
    // Observe the visible editor body because the image stays hidden until it loads.
    readDispose = loadMenuPhoto(body, [image],
      signal => venueGetMenuItemPhoto(backendUrl, venueId, itemId, current, deps, signal),
      () => { preview.textContent = 'Фото недоступно. Откройте этот раздел повторно, чтобы обновить изображение.' })
  }

  const clearSelection = () => {
    attempt = null
    uploadUnconfirmed = false
    fileInput.value = ''
  }

  const reportError = (error: ApiErrorInfo, uploading: boolean) => {
    if (uploading && (error.status === 0 || error.status >= 500)) {
      uploadUnconfirmed = true
      status.textContent = 'Результат загрузки не подтверждён. Повторите тот же запрос или проверьте состояние меню.'
      return
    }
    clearSelection()
    needsRefresh = error.status === 409 || error.status === 404 || (!uploading && (error.status === 0 || error.status >= 500))
    status.textContent = needsRefresh
      ? 'Состояние фото могло измениться. Обновите его перед следующей операцией.'
      : error.status === 403
        ? 'Недостаточно прав для изменения фото.'
        : 'Не удалось изменить фото. Проверьте файл или попробуйте позже.'
  }

  const mutate = async (uploading: boolean, send: (signal: AbortSignal) => Promise<ApiResult<{ photoId: string | null }>>) => {
    write = new AbortController()
    status.textContent = uploading ? 'Загрузка фото…' : 'Удаление фото…'
    updateControls()
    const result = await send(write.signal)
    if (disposed) return
    write = null
    if (result.ok) {
      const nextId = menuPhotoId(result.data.photoId)
      if (uploading ? nextId !== null : result.data.photoId === null) {
        clearSelection()
        photoId = nextId
        status.textContent = uploading ? 'Фото сохранено.' : 'Фото удалено из меню.'
        onChange(photoId)
        updatePreview()
      } else reportError({ status: 502 }, uploading)
    } else reportError(result.error, uploading)
    updateControls()
  }

  element.addEventListener('toggle', updatePreview)
  fileInput.addEventListener('change', () => {
    attempt = null
    status.textContent = ''
    const file = fileInput.files?.[0]
    if (file) {
      if (file.size === 0 || file.size > MAX_PHOTO_BYTES) {
        status.textContent = 'Выберите непустое фото размером до 10 МБ.'
        clearSelection()
      } else if (!['image/jpeg', 'image/png'].includes(file.type) &&
          !((!file.type || file.type === 'application/octet-stream') && /\.(?:jpe?g|png)$/i.test(file.name))) {
        status.textContent = 'Поддерживаются фотографии JPEG и PNG.'
        clearSelection()
      } else attempt = { file, requestId: crypto.randomUUID(), previousId: photoId }
    }
    updateControls()
  })
  save.addEventListener('click', () => {
    const selected = attempt
    if (!selected || write || needsRefresh || !uploadAvailable) return
    void mutate(true, signal => venueUploadMenuItemPhoto(backendUrl, venueId, itemId, selected, deps, signal))
  })
  cancel.addEventListener('click', () => {
    needsRefresh = uploadUnconfirmed
    clearSelection()
    status.textContent = needsRefresh
      ? 'Проверьте состояние. Отмена выбора файла не отменяет уже начатую загрузку.' : ''
    updateControls()
  })
  remove.addEventListener('click', () => {
    const current = photoId
    if (!current || write || needsRefresh || attempt) return
    if (!window.confirm('Удалить фото? Гости сразу перестанут его видеть. Очистка файла в хранилище запланирована через 7 дней.')) return
    void mutate(false, signal => venueDeleteMenuItemPhoto(backendUrl, venueId, itemId, current, deps, signal))
  })
  refresh.addEventListener('click', async () => {
    if (write || refreshing) return
    refreshing = true
    updateControls()
    const refreshed = await onRefresh()
    if (disposed) return
    refreshing = false
    if (refreshed) {
      needsRefresh = false
      status.textContent = uploadUnconfirmed
        ? 'Фото в меню ещё не изменилось. Можно повторить тот же запрос.' : 'Состояние фото обновлено.'
      updatePreview()
    }
    updateControls()
  })

  return {
    element,
    hasPending: () => !!attempt || !!write || uploadUnconfirmed,
    sync(nextName: string, nextId: string | null, canUpload: boolean) {
      const previewChanged = itemName !== nextName || photoId !== nextId
      if (photoId !== nextId && attempt && !write) {
        clearSelection()
        status.textContent = 'Фото изменилось. Выберите файл для текущей позиции ещё раз.'
      }
      itemName = nextName
      photoId = nextId
      uploadAvailable = canUpload
      updateControls()
      if (previewChanged) updatePreview()
    },
    dispose() {
      disposed = true
      readDispose?.()
      write?.abort()
    }
  }
}
