import { guestModeExitIssue, openHomeMode, returnToGuestApplication } from '../shared/homeMode'
import { getExplicitVenueBrowsePayload } from '../shared/state/venueBrowseContext'
import { clearSession, getAccessToken, getStoredSession, getVenueEntryToken } from '../shared/api/auth'
import { hasStaffCredential, hasStaffRecord, shouldStartStaffSession } from '../shared/api/staffSession'
import { platformGetMe } from '../shared/api/platformApi'
import { isVenueAccessForUser, venueGetMe } from '../shared/api/venueApi'
import { isDebugEnabled } from '../shared/debug'
import { getTelegramContext } from '../shared/telegram'
import { checkGuestVisit, subscribe } from '../shared/state/tableContext'
import { append, el } from '../shared/ui/dom'
import { mountGuestApp } from './guestApp'
import { mountPlatformApp } from './platformApp'
import { mountVenueApp } from './venueApp'

type Mode = 'guest' | 'venue' | 'platform'
const labels: Record<Mode, string> = { guest: 'Гость', venue: 'Заведение', platform: 'Платформа' }

// This selector only chooses a surface. Each surface retains its own server access checks.
export function mountHomeApp({ root, backendUrl, directGuest = false }: { root: HTMLDivElement | null; backendUrl: string; directGuest?: boolean }) {
  if (!root) return () => undefined
  const controller = new AbortController()
  const deps = { isDebug: isDebugEnabled(), getAccessToken, clearSession }
  let disposeApp: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  let disposed = false
  let retryTimer: number | undefined
  let canLeaveMode = () => true
  const status = el('p', { text: 'Проверяем доступ и текущее посещение…' })
  const actions = el('nav', { className: 'home-modes' })
  actions.setAttribute('aria-label', 'Режим приложения')
  const content = el('div')
  const frame = el('div', { className: 'home-entry' })
  const params = new URLSearchParams(window.location.search)
  const requested = directGuest ? 'guest' : params.get('entry')
  const actor = getTelegramContext().telegramUserId
  const pendingVenueTitle = requested === 'venue' ? el('h1', { text: 'Панель заведения' }) : null
  if (pendingVenueTitle) {
    frame.classList.add('home-venue-pending')
    frame.append(pendingVenueTitle)
    status.setAttribute('role', 'status')
  }
  actions.hidden = true
  append(frame, status, actions)
  if (!directGuest) {
    frame.append(content)
    root.replaceChildren(frame)
  }

  const onVisitAccountChanged = () => {
    dispose()
    const card = el('section', { className: 'card' })
    card.setAttribute('role', 'status')
    append(card, el('h1', { text: 'Аккаунт изменился' }),
      el('p', { text: 'Чтобы открыть свой профиль и проверить посещение, закройте и откройте Mini App заново в Telegram.' }))
    root.replaceChildren(append(el('main', { className: 'container' }), card))
  }

  const fail = (message: string, retryAccess = false) => {
    status.hidden = false
    status.setAttribute('role', 'status')
    status.textContent = message
    const retry = el('button', { text: 'Повторить' })
    retry.addEventListener('click', () => {
      if (!directGuest || !retryAccess) return window.location.reload()
      retry.disabled = true
      status.textContent = 'Проверяем доступ к рабочим режимам…'
      void start()
    })
    actions.hidden = false
    actions.replaceChildren(retry)
    if (directGuest) {
      frame.classList.add('home-mode-bar')
      root.prepend(frame)
    }
  }
  const start = async () => {
    window.clearTimeout(retryTimer)
    const workResume = !directGuest && requested === 'venue' && hasStaffCredential() && !getStoredSession() &&
      !getTelegramContext().tableTokenAutoResolve && getExplicitVenueBrowsePayload() === null
    const [venue, platform, visit] = await Promise.all([
      venueGetMe(backendUrl, requested === 'venue' || (!requested && !directGuest) ? deps : { ...deps, authScope: 'general' }, controller.signal),
      workResume ? Promise.resolve({ ok: false, error: { status: 403 } } as const) : platformGetMe(backendUrl, deps, controller.signal),
      directGuest || workResume ? null : checkGuestVisit(backendUrl, controller.signal)
    ])
    if (disposed) return
    const launch = getTelegramContext()
    const explicitQr = launch.tableTokenStatus === 'valid' && launch.tableTokenAutoResolve
    if (workResume && !venue.ok && (venue.error.status === 0 || venue.error.status >= 500 || venue.error.status === 429)) {
      status.textContent = 'Восстанавливаем связь. Рабочий кабинет откроется автоматически.'
      retryTimer = window.setTimeout(() => void start(), 3000)
      return
    }
    if ((workResume && !venue.ok) || (visit === 'unknown' && !explicitQr && window.location.hash !== '#/account/venue-application' &&
        !window.history.state?.hookahGuestNavigation) || (!venue.ok && venue.error.status !== 403) || (!platform.ok && platform.error.status !== 403)) {
      if (directGuest) fail('Не удалось проверить доступ к рабочим режимам.', true)
      else fail('Не удалось проверить доступ или посещение. Повторите попытку; если сессия истекла, откройте приложение из Telegram заново.')
      return
    }
    const userId = launch.telegramUserId
    const venueAccessValid = !venue.ok || isVenueAccessForUser(venue.data, userId)
    const platformAccessValid = !platform.ok || (platform.data?.ok === true && platform.data.ownerUserId === userId)
    if (actor !== userId || !venueAccessValid || !platformAccessValid) {
      fail('Не удалось подтвердить доступные роли. Откройте приложение из Telegram заново.')
      return
    }
    const allowed: Mode[] = ['guest']
    const workCanOpen = hasStaffCredential() || !hasStaffRecord() ||
      Boolean(launch.initData && await shouldStartStaffSession(launch.initData))
    if (disposed || actor !== getTelegramContext().telegramUserId) return
    if (venue.ok && venue.data.venues.length && (requested === 'venue' || workCanOpen)) allowed.push('venue')
    if (platform.ok && platform.data.ok) allowed.push('platform')
    const explicitTable = getTelegramContext().tableTokenStatus !== 'missing'
    const activeVisit = visit === 'active'
    // Only a deliberate switch resumes work over an active visit. A fresh QR or
    // personal link still wins, even when an old work destination is in the URL.
    const resumeWork = params.get('visit') === 'restore' &&
      (requested === 'venue' || requested === 'platform') && allowed.includes(requested)
    if (requested === 'venue' && params.get('from') === 'venue-application' &&
        (!venue.ok || !venue.data.venues.some(item => item.role === 'OWNER' && String(item.venueId) === params.get('venueId')))) {
      returnToGuestApplication()
      return
    }
    const workModes = allowed.filter(mode => mode !== 'guest')
    const selected: Mode | null = workResume && allowed.includes('venue') ? 'venue' : visit === 'unknown' || explicitTable || (activeVisit && !resumeWork) || getExplicitVenueBrowsePayload() !== null ||
      window.location.hash === '#/account/venue-application' ? 'guest'
      : requested && allowed.includes(requested as Mode) ? requested as Mode
      : workModes.length > 1 ? null : workModes[0] ?? 'guest'
    status.textContent = ''
    status.hidden = true
    frame.classList.remove('home-venue-pending')
    pendingVenueTitle?.remove()
    let switching = false
    // Browser Back can restore an entire document without running the access bootstrap.
    window.addEventListener('pageshow', event => {
      if (event.persisted && (switching || selected === 'venue' || selected === 'platform')) {
        frame.hidden = true
        window.location.reload()
      }
    }, { signal: controller.signal })
    actions.replaceChildren()
    const buttons: HTMLButtonElement[] = []
    for (const mode of allowed) {
      const button = el('button', { text: labels[mode] })
      button.setAttribute('aria-pressed', String(mode === selected))
      button.disabled = mode === selected
      button.addEventListener('click', async () => {
        if (switching) return
        switching = true
        buttons.forEach(item => { item.disabled = true })
        // The authenticated check must succeed. Switching surfaces never ends the visit.
        const currentVisit = await checkGuestVisit(backendUrl, controller.signal)
        if (disposed) return
        const issue = currentVisit === 'unknown' || actor !== getTelegramContext().telegramUserId
          ? 'Не удалось проверить посещение. Повторите попытку.'
          : selected === 'guest' ? guestModeExitIssue() : null
        const prompt = selected === 'guest' && currentVisit === 'active'
          ? 'Перейти в рабочий кабинет? Посещение и корзина сохранятся. Несохранённые изменения формы будут потеряны.'
          : 'Перейти в другой режим? Несохранённые изменения на текущем экране будут потеряны.'
        if (issue || (selected !== null && (!window.confirm(prompt) || !canLeaveMode()))) {
          status.hidden = false
          status.textContent = issue ?? 'Переход отменён. Завершите текущую операцию или сохраните изменения перед сменой режима.'
          switching = false
          buttons.forEach((item, index) => { item.disabled = allowed[index] === selected })
          return
        }
        openHomeMode(mode)
      })
      buttons.push(button)
      append(actions, button)
    }
    actions.hidden = allowed.length === 1
    // Keep the return path visible during a visit. Ordinary Venue entry keeps
    // its existing compact header and the same controls.
    const pinnedModes = !actions.hidden && selected !== null && (selected !== 'venue' || activeVisit)
    if (pinnedModes) {
      status.setAttribute('role', 'status')
      if (directGuest) {
        frame.classList.add('home-mode-bar')
      } else {
        const bar = el('header', { className: 'home-mode-bar' })
        bar.append(status, actions)
        frame.prepend(bar)
      }
    }
    if (directGuest) {
      if (actions.hidden) frame.remove()
      else root.prepend(frame)
      return
    }
    if (requested && !allowed.includes(requested as Mode) && !explicitTable) {
      status.hidden = false
      status.textContent = 'Выбранный режим больше недоступен. Доступные режимы проверены заново.'
    }
    if (selected === null) {
      frame.classList.add('home-mode-picker')
      const choice = el('section', { className: 'home-mode-choice' })
      append(choice, el('h1', { text: 'Как открыть приложение?' }),
        el('p', { text: 'У вас несколько рабочих ролей. Выберите заведение или управление платформой. В гостевом режиме можно открыть меню и свой визит.' }))
      content.replaceChildren(choice)
      choice.appendChild(actions)
    } else if (selected === 'guest') {
      disposeApp = mountGuestApp({ root: content, onVisitAccountChanged })
    } else if (selected === 'venue') {
      if (!hasStaffCredential() && getStoredSession()?.staffSessionSupported) {
        const work = await getVenueEntryToken()
        if (disposed) return
        if (!work.ok || !work.data.staffSessionId) {
          fail('Для входа в рабочий кабинет откройте Mini App заново в Telegram.')
          return
        }
      }
      if (hasStaffCredential() && !params.has('entry')) {
        const destination = new URL(window.location.href)
        destination.searchParams.set('mode', 'home')
        destination.searchParams.set('entry', 'venue')
        destination.searchParams.set('visit', 'restore')
        window.history.replaceState(window.history.state, '', destination.href)
      }
      disposeApp = mountVenueApp({
        root: content, backendUrl,
        modeControls: pinnedModes ? undefined : actions,
        onAccountChanged: onVisitAccountChanged,
        registerModeExitGuard: guard => { canLeaveMode = guard }
      })
    } else {
      disposeApp = mountPlatformApp({ root: content, backendUrl })
    }
  }
  if (directGuest) {
    // Legacy Guest links open without waiting for optional work access checks.
    disposeApp = mountGuestApp({ root, onVisitAccountChanged })
    if (disposed) return dispose
    let checked = false
    unsubscribe = subscribe(snapshot => {
      if (!checked && snapshot.tableSessionActive) {
        checked = true
        void start()
      }
    })
  } else {
    void start()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    controller.abort()
    window.clearTimeout(retryTimer)
    unsubscribe?.()
    disposeApp?.()
  }
  return dispose
}
