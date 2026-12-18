import { getAccessToken, getVenueEntryToken, type AuthScope } from './api/auth'
import { hasStaffRecord } from './api/staffSession'
import { boundSessionActor } from './api/sessionBinding'
import type { ApiErrorInfo } from './api/types'
import { isDebugEnabled } from './debug'
import { getTelegramContext } from './telegram'
import { append, el } from './ui/dom'
import { presentApiError } from './ui/apiErrorPresenter'

export type AuthGateOptions = {
  root: HTMLDivElement | null
  onReady: () => void
  scope?: AuthScope
}

type AuthGateRefs = {
  title: HTMLHeadingElement
  message: HTMLParagraphElement
  actions: HTMLDivElement
  debug: HTMLParagraphElement
}

function buildAuthGateDom(root: HTMLDivElement): AuthGateRefs {
  const main = el('main', { className: 'container' })
  const card = el('section', { className: 'card' })
  const title = el('h1', { text: 'Hookah Mini App' })
  const message = el('p', { text: 'Подготовка...' })
  const actions = el('div', { className: 'error-actions' })
  const debug = el('p', { className: 'auth-debug' })
  append(card, title, message, actions, debug)
  append(main, card)
  root.replaceChildren(main)
  return { title, message, actions, debug }
}

function renderActions(container: HTMLElement, actions: Array<{ label: string; onClick: () => void }>) {
  container.replaceChildren()
  actions.forEach((action) => {
    const button = document.createElement('button')
    button.textContent = action.label
    button.addEventListener('click', action.onClick)
    container.appendChild(button)
  })
}

export function mountAuthGate(options: AuthGateOptions) {
  const { root, onReady } = options
  if (!root) return () => undefined
  const refs = buildAuthGateDom(root)
  const isDebug = isDebugEnabled()
  let disposed = false
  let running = false
  let retryTimer: number | undefined

  const renderError = (error: ApiErrorInfo) => {
    const presentation = presentApiError(error, { isDebug })
    refs.title.textContent = presentation.title
    refs.message.textContent = presentation.message
    refs.debug.textContent = presentation.debugLine ?? ''
    const actions = presentation.actions.map((action) => {
      if (action.label === 'Повторить') {
        return { ...action, onClick: () => void runAuth() }
      }
      return action
    })
    if (!actions.length) {
      actions.push({ label: 'Повторить', onClick: () => void runAuth() })
    }
    renderActions(refs.actions, actions)
  }

  const renderLoading = () => {
    refs.title.textContent = 'Hookah Mini App'
    refs.message.textContent = 'Авторизация...'
    refs.actions.replaceChildren()
    refs.debug.textContent = ''
  }

  const renderTelegramRequired = () => {
    refs.title.textContent = 'Нет Telegram-авторизации'
    refs.message.textContent = 'Mini App открыт без Telegram-авторизации. Откройте его через кнопку бота.'
    refs.actions.replaceChildren()
    const ctx = getTelegramContext()
    refs.debug.textContent = isDebug
      ? [
          `isTelegram=${String(ctx.isTelegram)}`,
          `hasWebApp=${String(Boolean(ctx.webApp))}`,
          `hasInitData=${Boolean(ctx.initData)}`
        ].join('\n')
      : ''
  }

  const runAuth = async () => {
    if (disposed || running) return
    window.clearTimeout(retryTimer)
    const ctx = getTelegramContext()
    if (!ctx.initData && !(ctx.telegramUserId && boundSessionActor() === ctx.telegramUserId)) {
      renderTelegramRequired()
      return
    }
    running = true
    renderLoading()
    const result = await (options.scope === 'venue' ? getVenueEntryToken() : getAccessToken())
    running = false
    if (disposed) return
    if (!result.ok) {
      if (options.scope === 'venue' && hasStaffRecord() &&
          (result.error.status === 0 || result.error.status >= 500 || result.error.status === 429)) {
        refs.title.textContent = 'Восстанавливаем связь'
        refs.message.textContent = 'Рабочий кабинет откроется автоматически после восстановления соединения.'
        refs.actions.replaceChildren()
        retryTimer = window.setTimeout(() => { if (!document.hidden && navigator.onLine) void runAuth() }, 3000)
      } else renderError(result.error)
      return
    }
    onReady()
  }

  const recover = () => { if (options.scope === 'venue' && hasStaffRecord() && !document.hidden && navigator.onLine) void runAuth() }
  if (options.scope === 'venue') {
    window.addEventListener('online', recover)
    document.addEventListener('visibilitychange', recover)
    getTelegramContext().webApp?.onEvent?.('activated', recover)
  }
  void runAuth()

  return () => {
    disposed = true
    window.clearTimeout(retryTimer)
    window.removeEventListener('online', recover)
    document.removeEventListener('visibilitychange', recover)
    getTelegramContext().webApp?.offEvent?.('activated', recover)
  }
}
