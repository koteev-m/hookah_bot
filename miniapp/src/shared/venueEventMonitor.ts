import { watchOrderChanges } from './api/orderChanges'
import { isStaffMonitorOnly } from './api/staffSession'
import { clearSession, getAccessToken } from './api/auth'
import { dutyKey } from './api/venueDuty'
import { venueGetDashboard, type AttentionEvent, type DashboardSnapshot } from './api/venueDashboardApi'
import type { VenueAccessDto } from './api/venueDtos'
import { captureTelegramAccount, getTelegramContext } from './telegram'
import { eventTableHref, tableSend } from './venueTableEvents'
import { append, el } from './ui/dom'
import { EVENT_CAPACITY, VenueEventLedger, VenueLedgerBusyError, VenueLedgerCapacityError, type DeliveryLease } from './venueEventLedger'

const POLL_MS = 15000
const AUDIO_RESUME_MS = 2000
export type VenueMonitor = {
  subscribe: (listener: (snapshot: DashboardSnapshot | null, stale: boolean) => void, options?: { refreshFirst: boolean }) => () => void
  setCompact: (compact: boolean) => void
  refresh: () => void
  refreshAfterChange: () => void
  stopOrderWait: () => void
  publicationChanged: (status: string | null) => void
  eventOrigin: () => string
  reopenEvents: () => void
  dispose: () => void
}

// Foreground loads may supersede one another. External notices must never cancel
// one of them or keep an editor permanently locked while other tables change.
export function serviceReads<Args extends unknown[], Result>(read: (...args: Args) => Promise<Result>) {
  let readers = 0
  let resumeAt = 0
  let queued: (() => void) | undefined
  let timer: number | undefined
  let disposed = false
  function flush() {
    if (disposed || readers || !queued || timer !== undefined) return
    const remaining = resumeAt - performance.now()
    if (remaining > 0) {
      timer = window.setTimeout(() => { timer = undefined; flush() }, Math.ceil(remaining))
      return
    }
    const run = queued
    queued = undefined
    if (!document.hidden && getTelegramContext().webApp?.isActive !== false) run()
  }
  async function load(...args: Args) {
    readers++
    try {
      return await read(...args)
    } finally {
      readers--
      resumeAt = performance.now() + 450
      flush()
    }
  }
  const background = (refresh: () => void) => () => {
    if (disposed) return
    queued = refresh
    flush()
  }
  function dispose() {
    disposed = true
    queued = undefined
    window.clearTimeout(timer)
  }
  return { load, background, dispose }
}

// Reuse the authenticated monitor on the active screen. A fresh periodic snapshot
// also reconciles missed signals, including when another process handled a write.
export function onServiceChange(monitor: Pick<VenueMonitor, 'subscribe'> | null | undefined, read: () => void) {
  if (!monitor) return () => {}
  let seeded = false
  let revision: string | undefined
  let at = 0
  let interrupted = false
  return monitor.subscribe((next, stale) => {
    if (stale || !next) interrupted = true
    if (!next || stale || next.duty?.canRead === false || !next.permissions.includes('ORDER_QUEUE_VIEW')) return
    const now = performance.now()
    const reconcile = (interrupted && (seeded || !!next.orderRevision)) ||
      (seeded && (next.orderRevision !== revision || now - at >= POLL_MS - 500))
    if (!seeded || reconcile) at = now
    seeded = true
    revision = next.orderRevision
    interrupted = false
    if (reconcile) read()
  })
}

// One owner in a document, even if the shell is mounted twice. Cross-window sound reservations
// additionally use Web Locks and the shared, account/venue-scoped device ledger.
let activeDispose: (() => void) | null = null

export function venueAttentionHref(event: AttentionEvent): string | null {
  if (event.kind === 'BOOKING_MESSAGE') {
    return Number.isSafeInteger(event.threadId) && (event.threadId ?? 0) > 0 ? `#/messages?threadId=${event.threadId}` : null
  }
  if (event.kind === 'BOOKING_PENDING') return event.bookingId ? `#/bookings?bookingId=${event.bookingId}` : null
  if (event.kind === 'STAFF_CALL_CREATED') return event.callId ? `#/calls?callId=${event.callId}` : null
  return event.orderId ? `#/orders/${event.orderId}${event.batchId ? `?batchId=${event.batchId}` : ''}` : null
}

export function mountVenueEventMonitor(options: {
  root: HTMLElement; backendUrl: string; isDebug: boolean; access: VenueAccessDto; userId: number
  onAccessChanged: (reason: 'denied' | 'changed') => void
}): VenueMonitor {
  activeDispose?.()
  const { root, backendUrl, isDebug, access, userId } = options
  const duty = access.duty
  const alerts = duty?.mode !== 'SHIFT' || (duty.alerts && duty.active && !!duty.since)
  // A new shift starts with a silent baseline, including work that arrived on the day off.
  const scope = duty?.mode === 'SHIFT' ? [backendUrl, userId, access.venueId, duty.since] : [backendUrl, userId, access.venueId]
  const ledger = new VenueEventLedger(JSON.stringify(scope))
  const pendingLeases = new Set<DeliveryLease>()
  const cancelTones = new Set<() => void>()
  let monitoringProblem = ''
  let uncertain = false
  const audioKey = `hookah:venue-audio:v1:${JSON.stringify([backendUrl, userId])}`
  const telegram = getTelegramContext()
  const sameAccount = captureTelegramAccount()
  const listeners = new Set<(snapshot: DashboardSnapshot | null, stale: boolean) => void>()
  let snapshot: DashboardSnapshot | null = null
  let disposed = false
  let denied = false
  let active = true
  let timer: number | undefined
  let controller: AbortController | null = null
  let lastSuccess: number | null = null
  let audio: AudioContext | null = null
  let audioAttempt: AbortController | null = null
  let soundWanted = false
  let audioReady = false
  let coordinationProblem = ''
  let volume = 0.5
  let desktop = false
  let muted: string[] = []
  let audioMessage = 'Звук выключен. Включите его на этом устройстве.'
  let showAudioMessage = false
  const hasLocks = Boolean(navigator.locks?.request)
  const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  try {
    const preferences = JSON.parse(localStorage.getItem(audioKey) ?? '{}')
    soundWanted = preferences.enabled === true
    if (Number.isFinite(preferences.volume)) volume = Math.max(0, Math.min(1, preferences.volume))
  } catch { /* explicit device controls remain usable */ }

  const panel = el('section', { className: 'venue-alerts' })
  panel.setAttribute('aria-label', 'Оперативные события')
  const heading = el('button', { className: 'button-secondary venue-alert-launcher' })
  const soundIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  soundIcon.classList.add('venue-alert-icon')
  soundIcon.setAttribute('viewBox', '0 0 24 24')
  soundIcon.setAttribute('width', '18')
  soundIcon.setAttribute('height', '18')
  soundIcon.setAttribute('aria-hidden', 'true')
  const speaker = document.createElementNS(soundIcon.namespaceURI, 'path')
  speaker.setAttribute('fill', 'none')
  speaker.setAttribute('stroke', 'currentColor')
  speaker.setAttribute('stroke-width', '1.5')
  speaker.setAttribute('stroke-linecap', 'round')
  speaker.setAttribute('stroke-linejoin', 'round')
  soundIcon.append(speaker)
  const headingLabel = el('span', { className: 'venue-alert-launcher-label' })
  heading.append(soundIcon, headingLabel)
  let compact = false
  let attentionLabel = 'Требуют внимания: —'
  const soundDisplay = {
    off: { label: 'Звук выключен', mark: 'M3 3l18 18' },
    muted: { label: 'Громкость звука 0', mark: 'M16 9l6 6m0-6-6 6' },
    ready: { label: 'Звук включён', mark: 'M16 9a5 5 0 0 1 0 6 M19 6a9 9 0 0 1 0 12' },
    activation: { label: 'Разрешить звук', mark: 'M18 5v9 M18 18v.5' },
    unavailable: { label: 'Звук недоступен', mark: 'M16 9l6 6m0-6-6 6' }
  } as const
  let soundMode: keyof typeof soundDisplay = 'off'
  const paintHeading = () => {
    const { label, mark } = soundDisplay[soundMode]
    headingLabel.textContent = compact ? label : attentionLabel
    heading.setAttribute('aria-label', compact ? `События и звук. ${label}` : attentionLabel)
    heading.title = compact ? `События и звук. ${label}` : ''
    speaker.setAttribute('d', `M3 9h4l5-4v14l-5-4H3z ${mark}`)
    soundIcon.toggleAttribute('hidden', !compact)
    if (compact) heading.setAttribute('aria-description', attentionLabel)
    else heading.removeAttribute('aria-description')
  }
  paintHeading()
  heading.setAttribute('aria-haspopup', 'dialog')
  const connection = el('p', { className: 'venue-alert-status', text: 'Обновление событий…' })
  connection.setAttribute('role', 'status')
  const soundState = el('p')
  soundState.className = 'venue-alert-sound'
  const dialogConnection = el('p', { className: 'venue-alert-help' })
  const dialogSound = el('p', { className: 'venue-alert-help' })
  dialogSound.setAttribute('role', 'status')
  const soundButton = el('button', { text: 'Включить звук' })
  const dialogResumeSound = el('button', { text: 'Разрешить звук' })
  const testButton = el('button', { className: 'button-secondary', text: 'Проверить звук' })
  const volumeInput = el('input')
  volumeInput.type = 'range'; volumeInput.min = '0'; volumeInput.max = '100'; volumeInput.value = String(volume * 100)
  const volumeLabel = el('label', { text: 'Громкость сигнала ' }); volumeLabel.append(volumeInput)
  const refresh = el('button', { className: 'button-secondary', text: 'Обновить события' })
  const notifications = el('button', { className: 'button-secondary', text: 'Включить системные уведомления' })
  const supportsNotifications = typeof window.Notification === 'function' && typeof Notification.requestPermission === 'function'
  notifications.hidden = !supportsNotifications
  const controls = el('div', { className: 'button-row' })
  append(controls, soundButton, dialogResumeSound, refresh)
  const settings = el('details')
  const settingsControls = el('div', { className: 'button-row' })
  append(settingsControls, testButton, volumeLabel, notifications)
  append(settings, el('summary', { text: 'Оповещения на этом устройстве' }), settingsControls,
    el('p', { className: 'venue-alert-help', text: 'Сигнал состоит из трёх тонов и длится около секунды; не более двух повторов с интервалом от минуты. Приглушение действует только на этом устройстве и не выполняет заказ или вызов. Системные уведомления доступны только в активном Mini App и не содержат данных гостей.' }))
  const details = el('details')
  details.open = true
  const summary = el('summary', { text: 'Список ожидающих событий' })
  const list = el('div', { className: 'venue-alert-list' }); append(details, summary, list)
  const recent = el('p')
  const dialog = document.createElement('dialog')
  dialog.className = 'venue-alert-dialog'
  dialog.setAttribute('aria-label', 'Задачи заведения')
  const close = el('button', { className: 'button-secondary', text: 'Закрыть задачи' })
  close.onclick = () => dialog.close()
  const dialogBody = el('div', { className: 'venue-alert-dialog-body' })
  append(dialogBody, el('h2', { text: 'Задачи заведения' }), close, dialogConnection, dialogSound, controls, details, recent, settings,
    el('p', { className: 'venue-alert-help', text: 'Счётчик отражает задачи: дозаказ и вызов одного стола — две задачи. Список показывает рабочие задачи независимо от отправки в чат персонала. Открытие и приглушение не принимают заказ. После действия состояние обновляется при следующей синхронизации, обычно до 15 секунд. Фоновый звук закрытого Mini App не гарантируется.' }))
  dialog.append(dialogBody)
  dialogConnection.textContent = connection.textContent
  let eventOrigin = '#/dashboard'
  list.addEventListener('click', event => {
    const link = (event.target as Element).closest('a')
    if (!link) return
    if (link.hasAttribute('data-event-table') && !new URLSearchParams(location.hash.split('?')[1]).has('fromEvents')) {
      eventOrigin = location.hash.startsWith('#/') ? location.hash : '#/dashboard'
    }
    dialog.close()
  })
  append(panel, heading, soundState, connection, dialog)
  root.replaceChildren(panel)

  const persistPreferences = () => {
    try { localStorage.setItem(audioKey, JSON.stringify({ volume, enabled: soundWanted })) } catch { /* no automatic audio without ledger */ }
  }
  const foreground = () => active && !document.hidden && navigator.onLine
  const currentIdentity = () => sameAccount() && getTelegramContext().telegramUserId === telegram.telegramUserId
  const pollingAllowed = () => !disposed && !denied && foreground() && currentIdentity()
  const audioAllowed = () => pollingAllowed() && alerts &&
    (duty?.mode !== 'SHIFT' || Boolean(duty.until && Date.parse(duty.until) > Date.now()))
  const canPlaySound = () => audioAllowed() && soundWanted && audioReady && volume > 0 && audio?.state === 'running' && hasLocks
  const paintAudio = () => {
    if (!alerts) {
      heading.hidden = settings.hidden = controls.hidden = true
      soundState.hidden = true
      dialogSound.textContent = 'Личные оповещения выключены вне смены.'
      return
    }
    soundButton.textContent = soundWanted ? 'Выключить звук' : 'Включить звук'
    soundButton.setAttribute('aria-pressed', String(soundWanted))
    const needsActivation = soundWanted && hasLocks && Boolean(Audio) && volume > 0 && !coordinationProblem && !canPlaySound()
    soundMode = !soundWanted ? 'off' : volume === 0 ? 'muted'
      : coordinationProblem || !hasLocks || !Audio ? 'unavailable'
        : needsActivation ? 'activation' : canPlaySound() ? 'ready' : 'off'
    panel.dataset.sound = soundMode === 'muted' ? 'off' : soundMode
    paintHeading()
    const state = !soundWanted ? 'выключен' : volume === 0 ? 'выключен — громкость сигнала 0'
      : !hasLocks ? 'недоступен — только визуальные оповещения'
        : coordinationProblem ? coordinationProblem
        : !Audio ? 'недоступен в этом браузере'
          : canPlaySound() ? 'включён'
            : audioAttempt ? 'восстанавливается'
              : !foreground() || audio ? 'приостановлен — нужно разрешить звук' : 'нужно разрешить звук после открытия Mini App'
    soundState.textContent = `Звук на этом устройстве: ${state}.`
    soundState.title = audioMessage
    soundState.dataset.normal = String(panel.dataset.sound === 'off' || panel.dataset.sound === 'ready')
    dialogSound.textContent = soundState.textContent + (showAudioMessage && !audioAttempt ? ` ${audioMessage}` : '')
    dialogResumeSound.hidden = !needsActivation
    dialogResumeSound.disabled = Boolean(audioAttempt)
  }
  const discardAudio = () => {
    const context = audio
    audio = null; audioReady = false
    if (context) {
      context.onstatechange = null
      void context.close().catch(() => undefined)
    }
  }
  const interruptAudio = (close: boolean) => {
    const interrupted = Boolean(audioAttempt)
    audioAttempt?.abort(); audioAttempt = null
    cancelTones.forEach(cancel => cancel())
    if (close || interrupted) discardAudio()
  }
  let playing = false
  const tone = async () => {
    const context = audio
    if (playing || volume === 0 || !audioAllowed() || context?.state !== 'running') return false
    playing = true
    try {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.frequency.setValueAtTime(660, context.currentTime)
      oscillator.frequency.setValueAtTime(880, context.currentTime + 0.3)
      oscillator.frequency.setValueAtTime(990, context.currentTime + 0.6)
      for (const offset of [0, 0.3, 0.6]) {
        gain.gain.setValueAtTime(0, context.currentTime + offset)
        gain.gain.linearRampToValueAtTime(volume * 0.12, context.currentTime + offset + 0.035)
        gain.gain.linearRampToValueAtTime(0, context.currentTime + offset + 0.26)
      }
      oscillator.connect(gain); gain.connect(context.destination)
      return await new Promise<boolean>(resolve => {
        let settled = false
        let timeout: number | undefined
        const finish = (success: boolean) => {
          if (settled) return
          settled = true; window.clearTimeout(timeout); cancelTones.delete(cancel)
          oscillator.onended = null
          if (!success) { try { oscillator.stop() } catch { /* already stopped */ } }
          oscillator.disconnect(); gain.disconnect(); resolve(success)
        }
        const cancel = () => finish(false)
        cancelTones.add(cancel)
        oscillator.onended = () => finish(audioAllowed() && audio === context && context.state === 'running')
        timeout = window.setTimeout(cancel, 2000)
        try { oscillator.start(); oscillator.stop(context.currentTime + 0.9) }
        catch { finish(false) }
      })
    } catch {
      return false
    } finally { playing = false }
  }
  const activateSound = async (purpose: 'recover' | 'enable' | 'test') => {
    const manualTest = purpose === 'test'
    if (!Audio || playing || audioAttempt || volume === 0 || !audioAllowed() ||
      (!manualTest && !soundWanted) || (purpose === 'recover' && (!hasLocks || coordinationProblem))) return
    const attempt = new AbortController()
    audioAttempt = attempt
    let succeeded = false
    let timeout: number | undefined
    try {
      if (!audio || audio.state === 'closed') {
        audio = new Audio()
        const context = audio
        context.onstatechange = () => { if (audio === context && !disposed) paintAudio() }
      }
      const context = audio
      const deadline = new Promise<boolean>(resolve => {
        attempt.signal.addEventListener('abort', () => resolve(false), { once: true })
        timeout = window.setTimeout(() => resolve(false), AUDIO_RESUME_MS)
      })
      // Call resume directly in the initiating click, before yielding to a promise.
      const resuming = context.resume()
      paintAudio()
      const resumed = await Promise.race([resuming.then(() => context.state === 'running'), deadline])
      if (resumed && audioAttempt === attempt && audioAllowed()) {
        succeeded = purpose === 'recover' || await tone()
      }
    } catch { /* denial remains retryable without changing preferences */ }
    finally { window.clearTimeout(timeout) }
    if (audioAttempt !== attempt) return
    audioAttempt = null
    if (!succeeded || !audioAllowed()) discardAudio()
    audioReady = succeeded && soundWanted && hasLocks && audioAllowed()
    showAudioMessage = !succeeded || manualTest
    audioMessage = !succeeded ? 'Браузер не разрешил или прервал звук. Повторите попытку.'
      : audioReady ? 'Звук включён на этом устройстве.' : 'Проверка звука выполнена. Автоматический звук выключен.'
    paintAudio()
    if (canPlaySound() && snapshot?.attentionComplete && !uncertain && snapshot.attention.length) {
      refreshAfterChange()
    }
  }
  soundButton.onclick = () => {
    soundWanted = !soundWanted
    persistPreferences()
    if (soundWanted) void activateSound('enable')
    else { interruptAudio(true); showAudioMessage = false; audioMessage = 'Звук выключен на этом устройстве.' }
    paintAudio()
  }
  heading.onclick = () => {
    if (compact && soundMode === 'activation') void activateSound('enable')
    if (!dialog.open) dialog.showModal()
  }
  dialogResumeSound.onclick = () => { void activateSound('enable') }
  testButton.onclick = () => { void activateSound('test') }
  volumeInput.oninput = () => { volume = Number(volumeInput.value) / 100; if (volume === 0) interruptAudio(false); persistPreferences(); paintAudio() }
  notifications.onclick = async () => {
    if (desktop) { desktop = false; notifications.textContent = 'Включить системные уведомления'; return }
    try {
      desktop = await Notification.requestPermission() === 'granted'
      notifications.textContent = desktop ? 'Выключить системные уведомления' : 'Системные уведомления запрещены'
    } catch { notifications.textContent = 'Системные уведомления недоступны' }
  }
  const notify = () => listeners.forEach(listener => listener(snapshot, uncertain))
  const status = (message: string, normal = false) => {
    connection.textContent = `${message} Последнее успешное обновление: ${lastSuccess ? new Date(lastSuccess).toLocaleTimeString('ru-RU') : 'ещё не было'}.`
    connection.dataset.normal = String(normal)
    dialogConnection.textContent = connection.textContent
  }
  let lastListSignature = ''
  const paintList = () => {
    attentionLabel = `Требуют внимания: ${uncertain ? 'неизвестно' : snapshot && !snapshot.attentionComplete ? `≥${snapshot.attentionTotalAtLeast}` : snapshot?.attention.length ?? '—'}`
    paintHeading()
    const signature = JSON.stringify([uncertain, snapshot?.attention, muted])
    if (signature === lastListSignature) {
      list.querySelectorAll<HTMLAnchorElement>('a[data-wait-since]').forEach(link => {
        const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(link.dataset.waitSince!)) / 60000))
        link.textContent = (link.textContent ?? '').replace(/ожидание \d+ мин$/, `ожидание ${minutes} мин`)
      })
      return
    }
    lastListSignature = signature
    const focused = document.activeElement as HTMLElement | null
    const focusedEvent = focused?.closest<HTMLElement>('.venue-alert-row')?.dataset.eventId
    const focusedTag = focused?.tagName.toLowerCase()
    list.replaceChildren()
    for (const event of snapshot?.attention ?? []) {
      const row = el('div', { className: 'venue-alert-row' }); row.dataset.eventId = event.id
      const labels = { ORDER_CREATED: 'Первый заказ', BATCH_ADDED: 'Дозаказ · новые позиции', STAFF_CALL_CREATED: 'Вызов персонала', BOOKING_PENDING: 'Заявка на бронь', BOOKING_MESSAGE: 'Сообщение по брони', ORDER_SEND_UNKNOWN: 'Новые позиции · счёт не определён' }
      const age = Math.max(0, Math.floor((Date.now() - Date.parse(event.createdAt)) / 60000))
      const link = el('a', { text: `${event.billRequest ? 'Запрос счёта' : labels[event.kind] ?? 'Операционная задача'} · ${event.scheduledAt ? `${new Date(event.scheduledAt).toLocaleString('ru-RU')} (время устройства)` : event.tableNumber ? `стол ${event.tableNumber}` : 'стол не назначен'} · ожидание ${age} мин` })
      link.dataset.waitSince = event.createdAt
      const href = venueAttentionHref(event)
      if (!uncertain && tableSend(event) && access.permissions.includes('TABLE_VIEW')) {
        link.href = `${eventTableHref(event, access.venueId, snapshot?.attention ?? [])}&fromEvents=1`
        link.dataset.eventTable = 'true'
      } else if (href) link.href = event.kind === 'STAFF_CALL_CREATED' ? `${href}&homeVenue=${access.venueId}` : href
      else link.setAttribute('aria-disabled', 'true')
      const mute = el('button', { className: 'button-secondary button-small', text: muted.includes(event.id) ? 'Приглушено' : 'Приглушить' })
      mute.setAttribute('aria-label', muted.includes(event.id) ? 'Приглушено на устройстве' : 'Приглушить на устройстве')
      mute.disabled = muted.includes(event.id)
      mute.onclick = () => {
        mute.disabled = true
        void ledger.mute(event.id).then(() => { if (!disposed) { muted = [...new Set([...muted, event.id])]; paintList() } }).catch(error => {
          if (disposed) return
          if (error instanceof VenueLedgerBusyError) audioMessage = 'Приглушение не сохранено: координация вкладок занята. Повторите действие.'
          else { audioMessage = 'Хранилище недоступно. Автоматические сигналы отключены.'; audioReady = false }
          paintAudio(); paintList()
        })
      }
      append(row, link, alerts ? mute : null); list.append(row)
    }
    if (uncertain) list.prepend(el('p', { text: 'Полнота списка не подтверждена. Откройте очередь заказов и вызовов.' }))
    else if (snapshot && !snapshot.attention.length) list.append(el('p', { text: 'Нет ожидающих событий.' }))
    if (focusedEvent && dialog.open) {
      const replacement = list.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(focusedEvent)}"] ${focusedTag === 'button' ? 'button' : 'a'}`)
      ;(replacement ?? close).focus({ preventScroll: true })
    }
  }
  const consume = async (next: DashboardSnapshot, isCurrentPoll: () => boolean) => {
    monitoringProblem = ''
    recent.textContent = ''
    if (!alerts) return
    if (!next.attentionComplete) {
      monitoringProblem = `Список событий неполный: больше ${EVENT_CAPACITY} необработанных событий. Автоматические сигналы приостановлены. Откройте очередь заказов и вызовов.`
      return
    }
    let lease: DeliveryLease | null = null
    try {
      const result = await ledger.observe(next.attention.map(event => event.id), canPlaySound() && !playing && !audioAttempt, desktop && hasLocks && audioAllowed())
      lease = result.lease
      if (!isCurrentPoll()) { if (lease) await ledger.release(lease); return }
      coordinationProblem = ''; paintAudio()
      muted = result.muted
      recent.textContent = result.created ? `Новых ожидающих событий после предыдущего обновления: ${result.created}.` : ''
      if (!lease) return
      pendingLeases.add(lease)
      const deliveryContext = audio
      const deliverAudio = lease.audio.length > 0 && canPlaySound() && !playing && !audioAttempt && Date.now() < lease.expires
      const audioSucceeded = deliverAudio && await tone()
      let desktopSucceeded = false
      if (lease.desktop.length && desktop && supportsNotifications && Notification.permission === 'granted' && isCurrentPoll() && audioAllowed() && Date.now() < lease.expires) {
        try {
          const notice = new Notification('Событие заведения', { body: 'Проверьте оперативный экран Mini App.', tag: 'hookah-venue-attention', silent: true })
          window.setTimeout(() => notice.close(), 5000)
          desktopSucceeded = true
        } catch { /* unsupported WebViews keep the visual list and pending desktop receipt */ }
      }
      await ledger.finish(lease, audioSucceeded, desktopSucceeded)
      if (!isCurrentPoll()) return
      if (deliverAudio && !audioSucceeded && deliveryContext === audio && audioAllowed() && soundWanted && volume > 0) {
        audioReady = false
        showAudioMessage = true
        audioMessage = 'Браузер не разрешил или прервал звук. Нажмите «Разрешить звук» для повторной попытки.'
        paintAudio()
      }
    } catch (error) {
      if (!isCurrentPoll()) return
      if (!(error instanceof VenueLedgerCapacityError)) { audioReady = false; desktop = false }
      monitoringProblem = error instanceof VenueLedgerCapacityError ? error.message : 'Хранилище недоступно или повреждено, либо синхронизация окон недоступна. Автоматический звук недоступен; список продолжает обновляться. Проверьте разрешения браузера.'
      coordinationProblem = 'недоступна координация — только визуальные оповещения'
      audioMessage = monitoringProblem; paintAudio()
    } finally { if (lease) pendingLeases.delete(lease) }
  }
  // Only a mutation invalidates an in-flight snapshot. Manual checks request one more
  // read without dropping events or cancelling delivery from a successful response.
  let stopChanges: (() => void) | undefined
  let dashboardOnly = false
  const canWait = () => pollingAllowed() && !dashboardOnly && !isStaffMonitorOnly()
  const stopOrderWait = () => {
    dashboardOnly = true
    stopChanges?.()
    stopChanges = undefined
  }
  let refreshPending = false
  let recheckRequested = false
  const clearSnapshot = () => { snapshot = null; muted = []; recent.textContent = ''; paintList(); notify() }
  const poll = async () => {
    if (disposed || denied || controller || !foreground()) return
    if (lastSuccess != null && Date.now() - lastSuccess > POLL_MS * 3) {
      uncertain = true; paintList(); notify()
    }
    if (!currentIdentity()) { denied = true; interruptAudio(true); clearSnapshot(); options.onAccessChanged('changed'); return }
    await (async () => {
      if (disposed || denied || controller || !foreground()) return
      const request = new AbortController(); controller = request
      const isCurrentPoll = () => controller === request && pollingAllowed()
      refresh.disabled = true
      let timeout: number | undefined
      try {
        const response = await Promise.race([
          venueGetDashboard(backendUrl, access.venueId, { isDebug, getAccessToken, clearSession }, request.signal),
          new Promise<null>(resolve => { timeout = window.setTimeout(() => { request.abort(); resolve(null) }, 10000) })
        ])
        if (!isCurrentPoll()) return
        if (!response) { uncertain = true; paintList(); notify(); status('Нет связи: превышено время ожидания. Повторим автоматически.'); return }
        if (!response.ok) {
          if (response.error.status === 401 || response.error.status === 403) {
            denied = true; interruptAudio(true); desktop = false; clearSnapshot(); paintAudio()
            status('Доступ потерян. Откройте выбор заведения или войдите заново.'); options.onAccessChanged('denied')
          } else {
            uncertain = true; paintList(); notify()
            status(response.error.code === 'MONITORING_CAPACITY'
              ? 'Мониторинг ограничен: ответ превышает 128 КиБ. Данные устарели; откройте очередь или обновите Mini App.'
              : 'Нет связи: данные могут быть устаревшими. Повторим обновление автоматически.')
          }
          return
        }
        const next = response.data
        if (![2, 3].includes(next.monitoringVersion) || next.eventCapacity !== EVENT_CAPACITY || !Array.isArray(next.attention) || next.attention.length > EVENT_CAPACITY || typeof next.attentionComplete !== 'boolean' || !Number.isInteger(next.attentionTotalAtLeast) || (next.attentionComplete ? next.attentionTotalAtLeast !== next.attention.length : next.attentionTotalAtLeast !== EVENT_CAPACITY + 1 || next.attention.length !== EVENT_CAPACITY) || !Number.isSafeInteger(next.venueId) || !Number.isSafeInteger(next.userId) || !['OWNER', 'MANAGER', 'STAFF'].includes(next.role)) throw new VenueLedgerCapacityError('Несовместимый или слишком большой ответ мониторинга. Обновите Mini App.')
        if (new Set(next.attention.map(event => event.id)).size !== next.attention.length || next.attention.some(event =>
          !['ORDER_CREATED', 'BATCH_ADDED', 'STAFF_CALL_CREATED', 'BOOKING_PENDING', 'BOOKING_MESSAGE', 'ORDER_SEND_UNKNOWN'].includes(event.kind) ||
          (event.kind === 'BOOKING_MESSAGE' && (!Number.isSafeInteger(event.threadId) || (event.threadId ?? 0) <= 0)) ||
          !Number.isFinite(Date.parse(event.createdAt)))) throw new VenueLedgerCapacityError('Неподдерживаемые задачи. Полнота списка не подтверждена.')
        if (next.userId !== userId || next.venueId !== access.venueId || next.role !== access.role) {
          denied = true; interruptAudio(true); clearSnapshot(); status('Доступ изменился. Обновляем разрешения.'); options.onAccessChanged('denied'); return
        }
        if (dutyKey(next.duty) !== dutyKey(duty)) {
          denied = true; interruptAudio(true); clearSnapshot()
          options.onAccessChanged(next.duty ? 'changed' : 'denied')
          return
        }
        if (refreshPending) return
        // Publish the validated snapshot once. An open queue must not wait for another tab's
        // delivery lease or for playback to finish. Muting and receipts stay in the monitor.
        snapshot = next; uncertain = false; lastSuccess = Date.now()
        if (!stopChanges && next.orderRevision && canWait()) {
          stopChanges = watchOrderChanges({
            backendUrl, scope: { venueId: access.venueId }, deps: { isDebug, getAccessToken, clearSession },
            revision: next.orderRevision, current: canWait, reconcile: recheck
          })
        }
        paintList()
        notify()
        if (!isCurrentPoll() || refreshPending) return
        await consume(next, () => isCurrentPoll() && !refreshPending)
        if (!isCurrentPoll() || refreshPending) return
        paintList()
        status(monitoringProblem ? `Связь есть. Мониторинг ограничен: ${monitoringProblem}` : 'Связь есть.', !monitoringProblem && next.attentionComplete)
      } catch (error) {
        if (isCurrentPoll()) {
          uncertain = true; paintList(); notify()
          status(error instanceof VenueLedgerCapacityError ? `Мониторинг ограничен: ${error.message}` : 'Нет связи: обновление не завершено. Повторим автоматически.')
        }
      }
      finally {
        window.clearTimeout(timeout)
        if (controller === request) {
          controller = null
          refresh.disabled = false
          if (refreshPending || recheckRequested) {
            refreshPending = recheckRequested = false
            refreshNow()
          }
        }
      }
    })()
  }
  const schedule = () => {
    window.clearTimeout(timer)
    if (disposed || denied || !foreground()) return
    timer = window.setTimeout(async () => { await poll(); schedule() }, POLL_MS)
  }
  const refreshNow = () => { void poll().finally(schedule) }
  const recheck = () => {
    if (controller) recheckRequested = true
    else refreshNow()
  }
  const refreshAfterChange = () => {
    if (controller) refreshPending = true
    else refreshNow()
  }
  const lifecycle = () => {
    if (!currentIdentity()) { denied = true; interruptAudio(true); clearSnapshot(); options.onAccessChanged('changed'); return }
    if (!foreground()) {
      interruptAudio(false)
      pendingLeases.forEach(lease => { void ledger.release(lease).catch(() => undefined) })
      window.clearTimeout(timer); controller?.abort(); controller = null; refreshPending = recheckRequested = false; refresh.disabled = false
      uncertain = true; paintList(); notify()
      status(navigator.onLine ? 'Mini App неактивен: обновление и звук приостановлены.' : 'Нет связи: устройство offline. Данные могут быть устаревшими.')
    } else {
      if (audio && audioReady && !['running', 'closed'].includes(audio.state)) void activateSound('recover')
      refreshNow()
    }
    paintAudio()
  }
  const shell = root.closest('.venue-owner-shell') ?? root
  const recoverOnGesture = (event: Event) => {
    if (!event.isTrusted || canPlaySound() || !(event.target instanceof Element)) return
    const control = event.target.closest('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), summary')
    // Refresh can be used to inspect availability without waking sound. Dedicated audio
    // controls manage their own activation and mode/venue switches can replace this monitor.
    if (!control || panel.contains(control) || control.closest('.venue-home-refresh, .home-modes, .venue-header .venue-select')) return
    void activateSound('recover')
  }
  const activated = () => { active = true; lifecycle() }
  const deactivated = () => { active = false; lifecycle() }
  refresh.onclick = refreshNow
  shell.addEventListener('click', recoverOnGesture, true)
  document.addEventListener('visibilitychange', lifecycle)
  window.addEventListener('online', lifecycle); window.addEventListener('offline', lifecycle)
  telegram.webApp?.onEvent?.('activated', activated); telegram.webApp?.onEvent?.('deactivated', deactivated)
  const audioPreferences = (event: StorageEvent) => {
    if (event.key !== audioKey) return
    try {
      const preferences = JSON.parse(event.newValue ?? '{}')
      soundWanted = preferences.enabled === true
      if (Number.isFinite(preferences.volume)) { volume = Math.max(0, Math.min(1, preferences.volume)); volumeInput.value = String(volume * 100) }
      if (!soundWanted || volume === 0) interruptAudio(!soundWanted)
    } catch { soundWanted = false; interruptAudio(true) }
    showAudioMessage = false
    paintAudio()
  }
  window.addEventListener('storage', audioPreferences)
  paintAudio(); refreshNow()
  const dispose = () => {
    if (disposed) return
    disposed = true; interruptAudio(true); window.clearTimeout(timer); controller?.abort()
    stopChanges?.()
    pendingLeases.forEach(lease => { void ledger.release(lease).catch(() => undefined) })
    snapshot = null; notify()
    document.removeEventListener('visibilitychange', lifecycle)
    shell.removeEventListener('click', recoverOnGesture, true)
    window.removeEventListener('online', lifecycle); window.removeEventListener('offline', lifecycle)
    telegram.webApp?.offEvent?.('activated', activated); telegram.webApp?.offEvent?.('deactivated', deactivated)
    window.removeEventListener('storage', audioPreferences)
    if (dialog.open) dialog.close()
    listeners.clear(); panel.remove()
    if (activeDispose === dispose) activeDispose = null
  }
  activeDispose = dispose
  return {
    subscribe(listener, options) {
      listeners.add(listener)
      if (options?.refreshFirst && !denied && foreground()) refreshAfterChange()
      else listener(snapshot, uncertain)
      return () => { listeners.delete(listener) }
    },
    stopOrderWait,
    setCompact(value) { compact = value; paintHeading() },
    eventOrigin: () => eventOrigin,
    reopenEvents: () => { if (!disposed && !denied && !dialog.open) dialog.showModal() },
    publicationChanged(status) {
      // A publication response supersedes both the cached availability and any earlier poll.
      // Keep the same attention ledger and never replay a signal just to update the draft label.
      if (disposed || denied) return
      if (snapshot) {
        snapshot = { ...snapshot, venueStatus: status ?? '', guestAvailability: undefined }
        notify()
      }
      refreshAfterChange()
    },
    refresh: recheck, refreshAfterChange, dispose
  }
}
