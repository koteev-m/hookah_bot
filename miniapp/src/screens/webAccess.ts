import './webAccess.css'
import { accountControls, accountLabel, browserExitHelp, requestBrowserSetup } from './workAccess'
import { mountIdentity } from './unifiedAccount'
import { append, el } from '../shared/ui/dom'
import { captureTelegramAccount, getTelegramContext } from '../shared/telegram'
import { clearToast } from '../shared/ui/toast'
import { logoutGuard, logoutKey, persistLogout, readHint, unsavedLogout, writeHint, type Logout } from '../shared/api/webLogout'
import { device, endDevice, forgetDevice, installDevice, onWebDenied, resumeDevice, webPost, WebFailure, type Methods, type Personal } from '../shared/api/webDevice'
import { encode, supportsKey, usePasskey, type Creation, type PasskeyLogin } from '../shared/api/passkey'
import { clearBrowserWork, installBrowserWork, type StaffCredential } from '../shared/api/staffSession'
import { pendingAttempt } from '../shared/passkeyAttempt'
import { mountPasskeyHandoff } from './passkeyHandoff'
import { renderPersonal, type AccountActions } from './webPersonal'

type Via = 'SESSION' | 'INVITE' | 'RECOVERY' | 'GUEST'
type Action = () => void | Promise<void>
const note = (text: string) => el('p', { text, className: 'access-note' })
function button(text: string, run: Action, tone = 'button-secondary') {
  const b = el('button', { text, className: tone })
  b.type = 'button'
  b.onclick = () => void run()
  return b
}
function field(label: string, type = 'text', autocomplete = 'off') {
  const input = el('input')
  input.type = type
  input.setAttribute('autocomplete', autocomplete)
  input.autocapitalize = 'none'
  input.spellcheck = false
  input.required = true
  input.maxLength = 256
  return { input, row: append(el('label', { text: label }), input) }
}
function otp() {
  const code = field('Код из приложения', 'text', 'one-time-code')
  code.input.inputMode = 'numeric'
  code.input.pattern = '[0-9]{6}'
  code.input.maxLength = 6
  code.input.placeholder = '6 цифр'
  return code
}
function trust() {
  const check = el('input')
  check.type = 'checkbox'
  const row = append(el('label', { className: 'access-trust' }), check,
    append(el('span', { text: 'Запомнить на этом устройстве' }), el('small', { text: 'Личный кабинет сохранится до 90 дней с последнего использования, даже после перезапуска браузера. На общем компьютере оставьте выключенным и выйдите из аккаунта перед уходом.' })))
  return { check, row }
}
function form(parent: HTMLElement, label: string, run: Action, ...fields: HTMLElement[]) {
  const form = el('form')
  const submit = el('button', { text: label })
  submit.type = 'submit'
  form.onsubmit = event => { event.preventDefault(); void run() }
  append(form, ...fields, submit)
  parent.append(form)
  return form
}
const messages: Record<string, string> = {
  INVALID_INPUT: 'Проверьте поля и попробуйте ещё раз.',
  INVALID_CREDENTIALS: 'Проверьте способ входа и используйте новый код из приложения.',
  INVITE_UNAVAILABLE: 'Приглашение недоступно. Попросите новое у того, кто его выдал.',
  CONFIRM_REQUIRED: 'Подтвердите вход ещё раз и повторите действие.',
  CHALLENGE_EXPIRED: 'Время подтверждения истекло. Начните настройку заново.',
  SETUP_CONFLICT: 'Данные изменились или логин занят. Проверьте способы входа и начните заново.',
  WORK_UNAVAILABLE: 'Рабочий кабинет не открылся. Проверьте доступ к заведению и другие открытые вкладки.',
  KEY_UNAVAILABLE: 'Откройте страницу в обычном браузере с поддержкой ключей доступа или используйте пароль.',
  KEY_INCOMPLETE: 'Ключ не подтверждён. Этот браузер может не поддерживать ключи для сайта. Повторите попытку или выберите пароль и код.',
  KEY_TIMEOUT: 'Время подтверждения ключа истекло. Повторите или выберите пароль и код.',
  KEY_EXISTS: 'Возможно, этот ключ уже есть на устройстве. Проверьте способы входа или выберите другой ключ.',
  KEY_NOT_FOUND: 'Ключ уже недоступен. Обновите список способов входа.',
  LAST_METHOD: 'Сначала добавьте другой способ входа, чтобы сохранить доступ.',
  NO_METHOD: 'Сначала настройте ключ доступа или пароль.',
  FORBIDDEN: 'Доступ ограничен. Проверьте выбранный аккаунт и права в заведении.',
  UNAUTHORIZED: 'Сессия завершена. Войдите снова.'
}
function explanation(error: unknown) {
  if (!(error instanceof WebFailure)) return 'Не удалось завершить действие. Проверьте доступ и попробуйте снова.'
  if (error.status === 429) return error.wait ? 'Слишком много попыток. Повторите через ' + error.wait + ' с.' : 'Слишком много попыток. Попробуйте позже.'
  return messages[error.code] ?? (error.status === 404 ? 'Вход через браузер пока не включён для этого адреса.'
    : error.status === 403 ? messages.FORBIDDEN : 'Ответ не получен. Проверьте соединение и состояние аккаунта перед повтором.')
}

export function mountWebAccess(root: HTMLElement, telegram = false, connect?: string) {
  let page = new AbortController()
  let release = () => {}
  let connecting = false
  let concealCount = 0
  let busy = false
  let disposed = false
  let working = false
  let recovering = false
  let reconnectPersonal = false
  let proof: string | undefined
  let venueId: number | undefined
  let methods: Methods | undefined
  let panel: HTMLElement
  let status: HTMLElement
  let expiry: number | undefined
  let throttledUntil = 0
  let ending: Logout | undefined
  let retryTimer: number | undefined
  let retryDelay = 3000
  const sameLaunch = captureTelegramAccount()
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ht-browser-device') : null
  const changeKey = 'ht-device-changed'
  const changeStamp = () => {
    try { return readHint(changeKey) } catch { return null }
  }
  let seenChange = changeStamp()
  const announce = () => {
    const stamp = crypto.randomUUID()
    writeHint(changeKey, stamp, 90 * 86400)
    seenChange = changeStamp()
    channel?.postMessage(unsavedLogout() ? 'lock' : 'changed')
  }
  function active(signal: AbortSignal) {
    if (disposed || signal.aborted) return false
    if (!telegram || sameLaunch()) return true
    exit('Аккаунт изменился. Откройте Mini App заново.')
    return false
  }
  function resetPage() {
    window.clearTimeout(retryTimer)
    page.abort()
    release()
    clearToast()
    release = () => {}
    page = new AbortController()
    busy = false
    working = false
    reconnectPersonal = false
    root.hidden = false
    delete root.dataset.accountArea
    root.replaceChildren()
  }
  function screen(title: string, back?: Action, wide = false) {
    resetPage()
    root.className = 'web-access' + (wide ? ' access-wide' : '')
    const top = el('header', { className: 'access-bar' })
    top.append(el('strong', { text: 'Hookah Tootah' }))
    if (back) top.append(button('← Назад', back, 'access-link'))
    const heading = el('h1', { text: title })
    heading.tabIndex = -1
    panel = el('section', { className: 'access-panel' })
    status = el('p', { className: 'access-status' })
    status.setAttribute('role', 'alert')
    append(root, top, heading, status, panel)
    document.title = title + ' · Hookah Tootah'
    heading.focus()
    return panel
  }
  function clear() {
    window.clearTimeout(expiry)
    methods = undefined
    venueId = proof = undefined
    clearBrowserWork()
    forgetDevice()
    if (!telegram) history.replaceState(null, '', location.pathname + (location.hash === '#/account' ? '#/account' : '#/venue'))
  }
  function exit(message = '', confirmedLogout = false) {
    ending = undefined
    retryDelay = 3000
    clear()
    if (telegram) {
      screen('Вход через браузер').append(note(message || 'Настройка закрыта. Для работы заново откройте Mini App.'), closeTelegram())
    } else login(undefined, message, confirmedLogout)
  }
  function closeTelegram() {
    return button('Закрыть Mini App', () => getTelegramContext().webApp?.close?.())
  }
  function changed() {
    if (disposed) return
    seenChange = changeStamp()
    const guard = logoutGuard()
    if (guard && guard !== 'login') {
      if (ending?.id === guard.id && ending.all === guard.all) return
      blocked(guard)
    } else if (device() || connecting || busy || ending || !telegram) exit('В другой вкладке изменился аккаунт. Войдите заново.')
  }
  function storage(e: StorageEvent) {
    if (e.key === logoutKey || (e.key === changeKey && seenChange !== changeStamp())) changed()
  }
  if (channel) channel.onmessage = event => {
    if (event.data === 'lock' && !logoutGuard()) {
      try { sessionStorage.setItem(logoutKey, 'login') } catch { /* The active tab is still locked below. */ }
    }
    changed()
  }
  // With both a full store and no BroadcastChannel, the fallback cookie
  // produces no storage event. Check visible sessions locally, without HTTP.
  const fallbackTimer = channel ? undefined : window.setInterval(() => {
    if ((device() || connecting) && !document.hidden && sessionChanged()) changed()
  }, 200)
  window.addEventListener('storage', storage)
  async function post<T>(action: string, body: object = {}) {
    const signal = page.signal
    const result = await webPost<T>(action, body, signal)
    if (!active(signal)) throw new DOMException('', 'AbortError')
    return result
  }
  function watchExpiry() {
    clearTimeout(expiry)
    const current = device()
    if (!current) return
    expiry = window.setTimeout(() => {
      if (device() === current && current.expiresAt * 1000 <= Date.now()) exit('Срок входа истёк. Войдите заново.')
      else watchExpiry()
    }, Math.min(2_000_000_000, Math.max(0, current.expiresAt * 1000 - Date.now())))
  }
  async function run(task: (signal: AbortSignal) => Promise<void>, failure?: (error: unknown) => void, revoke = false) {
    if (busy || disposed || !active(page.signal)) return
    if (!revoke && Date.now() < throttledUntil) {
      const error = new WebFailure(429, 'LIMIT', Math.ceil((throttledUntil - Date.now()) / 1000))
      if (failure) failure(error)
      else status.textContent = explanation(error)
      return
    }
    const signal = page.signal
    busy = panel.inert = true
    panel.setAttribute('aria-busy', 'true')
    status.textContent = ''
    try { await task(signal) } catch (error) {
      if (!active(signal)) return
      if (error instanceof WebFailure) {
        if (error.status === 429 && !revoke) throttledUntil = Date.now() + 1000 * (error.wait || 1)
        if (error.status === 401 && error.code !== 'INVALID_CREDENTIALS' && device()) { exit(messages.UNAUTHORIZED); return }
        if (error.code === 'CONFIRM_REQUIRED') {
          proof = undefined
          confirmLogin(home, explanation(error))
          return
        }
      }
      if (failure) failure(error)
      else status.textContent = explanation(error)
    } finally {
      if (active(signal)) {
        busy = panel.inert = false
        panel.removeAttribute('aria-busy')
        if (root.hidden && !document.hidden) resume()
      }
    }
  }
  function confirmed() { return (device()?.confirmedUntil ?? 0) > Date.now() / 1000 + 2 }
  function recent(task: Action) {
    if (confirmed()) return task()
    confirmLogin(task)
  }
  function confirmLogin(next: Action, message = '') {
    if (telegram) {
      const ctx = getTelegramContext()
      const subject = ctx.telegramSubject ?? ctx.telegramUserId
      screen('Нужен новый запуск').append(note(subject && requestBrowserSetup(subject)
        ? 'Закройте Mini App и откройте её из бота в течение 10 минут. Выберите «Способы входа и устройства».'
        : 'Заново откройте Mini App из бота. В кабинете заведения выберите «Ещё» → «Настроить вход на сайте».'), closeTelegram())
    } else login(next, message)
  }
  function accept(identity: Personal, next: Action, issuedAt = concealCount) {
    const fresh = !device()
    const guard = logoutGuard()
    if (guard && guard !== 'login') return blocked(guard)
    installDevice(identity)
    watchExpiry()
    if (fresh) {
      if (!telegram && location.hash === '#/login') history.replaceState(null, '', location.pathname + '#/venue')
      if (guard === 'login') persistLogout(null)
      else try { sessionStorage.removeItem(logoutKey) } catch { /* No automatic discovery. */ }
      announce()
    }
    // A confirmation can hand off directly to a new request.
    busy = false
    if (identity.recoveryCodes?.length) codes(identity.recoveryCodes, issuedAt)
    else void next()
  }
  function identityOptions(box: HTMLElement, area: 'login' | 'methods' | 'guest') {
    const context = { area, telegram, signal: page.signal }
    mountIdentity(box, {
      ...context, post, run, accept: identity => accept(identity, home), security,
      // Re-authentication replaces the panel. A link must begin on the visible account screen.
      recent: action => {
        if (area !== 'methods' || confirmed()) return recent(action)
        confirmLogin(security, 'После подтверждения выберите способ ещё раз.')
      },
      logout: () => logout(false), home, join: () => recent(join),
      register: () => setup('GUEST', 'PASSKEY'), registerPassword: () => setup('GUEST', 'PASSWORD')
    })
  }
  function login(next?: Action, message = '', confirmedLogout = false) {
    const confirm = !!next
    const box = screen(confirm ? 'Подтвердите вход' : 'Вход на сайт', confirm ? home : undefined)
    if (confirmedLogout) {
      const success = el('p', { className: 'access-success', text: message })
      success.setAttribute('role', 'status')
      box.append(success)
    } else if (confirm && message) box.append(note(message))
    else status.textContent = message
    if (confirm) box.append(note('Вы уже в личном кабинете. Используйте ключ этого аккаунта или пароль и новый код из приложения.'))
    const remember = trust()
    const loginFailed = (error: unknown) => {
      if (error instanceof WebFailure && (error.code === 'NETWORK' || error.status >= 500)) {
        screen('Проверить вход').append(note('Сервер мог принять подтверждение. Сверьте состояние перед повторным входом.'),
          button('Проверить вход', () => discover()))
      } else status.textContent = explanation(error)
    }
    let passwordAttempt = 0
    if (!confirm) box.append(remember.row)
    if (supportsKey()) {
      // WebKit can limit subsequent modal requests outside the click handler.
      // Prepare only public options. Never open a prompt or replay a finish on a timer.
      const signal = page.signal
      const keyHint = 'По лицу, отпечатку, коду разблокировки или с аппаратным ключом.'
      const help = note(keyHint)
      help.setAttribute('aria-live', 'polite')
      let prepared: { options: PasskeyLogin; started: number } | undefined
      const keyLabel = confirm ? 'Подтвердить ключом доступа' : 'Войти с ключом доступа'
      const key = button(keyLabel, () => run(async () => {
        const attempt = prepared
        prepared = undefined
        // Leave at least a minute of the server's five minutes for the phone.
        const age = attempt ? Date.now() - attempt.started : 0
        if (!attempt || age >= 240_000 || age < 0) {
          await prepare(true)
          return
        }
        help.textContent = keyHint
        const credential = await usePasskey(attempt.options, signal)
        if (!active(signal)) return
        const identity = await post<Personal>('passkey/finish', {
          challenge: attempt.options.challenge, credential, confirm, trusted: remember.check.checked
        })
        accept(identity, next ?? home)
      }, error => {
        if (error instanceof WebFailure && error.code === 'KEY_INCOMPLETE') {
          status.textContent = 'Ключ не подтверждён. Повторите попытку в этой вкладке. Если ключ на телефоне, выберите его в окне браузера и подтвердите вход на телефоне.'
        } else if (error instanceof WebFailure && error.code === 'INVALID_CREDENTIALS') {
          status.textContent = confirm
            ? 'Не удалось подтвердить этот аккаунт. Выберите его ключ или введите пароль и новый код.'
            : 'Сайт не принял ключ. Выберите ключ этого сайта или войдите с паролем и кодом.'
        } else if (error instanceof WebFailure && error.code === 'CHALLENGE_EXPIRED') {
          status.textContent = 'Запрос устарел. Нажмите «' + keyLabel + '» ещё раз.'
        } else loginFailed(error)
        if (active(signal) && !(error instanceof WebFailure && error.status === 429)) void prepare()
      }), 'button-primary')
      async function prepare(explicit = false) {
        if (!active(signal) || key.disabled || Date.now() < throttledUntil) return
        const attempt = passwordAttempt
        key.disabled = true
        const started = Date.now()
        try {
          const options = await post<PasskeyLogin>('passkey/start', { confirm })
          if (attempt !== passwordAttempt) return
          if (!options?.challenge || !options.publicKey?.challenge) throw new WebFailure(0, 'NETWORK')
          prepared = { options, started }
          if (explicit) help.textContent = 'Готово. Нажмите «' + keyLabel + '», чтобы открыть окно браузера.'
        } catch (error) {
          if (!active(signal)) return
          if (error instanceof WebFailure && error.status === 429) {
            throttledUntil = Math.max(throttledUntil, Date.now() + 1000 * (error.wait || 1))
            help.textContent = explanation(error)
            return
          }
          // Password confirmation can rotate the cookie before its reply arrives.
          // A background check of the previous cookie must not cancel that request.
          if (attempt !== passwordAttempt) return
          if (error instanceof WebFailure && error.status === 401 && confirm) return exit(messages.UNAUTHORIZED)
          help.textContent = 'Не удалось подготовить вход с ключом. Проверьте связь и нажмите кнопку ещё раз.'
        } finally { key.disabled = false }
      }
      void prepare()
      const phone = el('details', { className: 'access-phone' })
      phone.append(el('summary', { text: 'Как войти с ключом на телефоне?' }),
        note('В диалоге браузера выберите другое устройство, если такой вариант есть. Включите Bluetooth, отсканируйте QR-код телефоном и подтвердите вход. Если вариант недоступен, используйте пароль и код из приложения.'))
      box.append(key, help, phone)
    } else box.append(note(messages.KEY_UNAVAILABLE))
    const account = field('Логин', 'text', 'username')
    if (next && methods?.login) account.input.value = methods.login
    const password = field('Пароль', 'password', 'current-password')
    const code = otp()
    const alternative = el('details', { className: 'access-choice' })
    alternative.open = !supportsKey()
    alternative.append(el('summary', { text: 'Войти с паролем и кодом' }))
    form(alternative, confirm ? 'Подтвердить вход' : 'Войти', () => run(async () => {
      passwordAttempt++
      const payload = { login: account.input.value.trim(), password: password.input.value, totp: code.input.value, confirm, trusted: remember.check.checked }
      code.input.value = password.input.value = ''
      accept(await post<Personal>('password', payload), next ?? home)
    }, loginFailed), account.row, password.row, code.row)
    box.append(alternative)
    if (!confirm) {
      const back = el('a', { text: '← К выбору входа' })
      back.href = '#/'
      const guestEntry = location.hash === '#/account'
      if (guestEntry) identityOptions(box, 'login')
      box.append(button('У меня есть приглашение', () => setup('INVITE')),
        note('Сотрудник или первый владелец может принять код и без Telegram.'),
        button('Восстановить доступ', () => setup('RECOVERY'), 'access-link'),
        note('Уже пользуетесь Mini App? В профиле гостя или в разделе «Ещё» заведения выберите «Настроить вход на сайте».'))
      if (!guestEntry) identityOptions(box, 'login')
      box.append(back)
    }
  }

  function setup(via: Via, preferred?: 'PASSWORD' | 'PASSKEY') {
    const existing = via === 'SESSION'
    const recovery = via === 'RECOVERY'
    const guest = via === 'GUEST'
    const upgrade = guest && device()?.guestOnly === true
    const back = existing ? security : upgrade ? home : () => login()
    const box = screen(existing || upgrade ? 'Настройка входа' : guest ? 'Создать аккаунт' : recovery ? 'Восстановить доступ' : 'Принять приглашение', back)
    const code = field(recovery ? 'Резервный код' : 'Код приглашения', 'password')
    const remember = trust()
    if (upgrade) box.append(note('Способ входа будет добавлен в ваш гостевой аккаунт. История сохранится. В других браузерах придётся войти заново. Для работы в заведении понадобится приглашение.'))
    else if (guest) box.append(note('Создайте личный аккаунт. Для доступа к заведению потребуется приглашение.'), remember.row)
    else if (!existing) box.append(note(recovery
      ? 'Новый способ входа заменит все прежние ключи, пароль и резервные коды. Телефон, почта и Яндекс ID будут отключены. Во всех браузерах завершатся вход и работа. Привязка Telegram, роли, история и кассовая смена сохранятся.'
      : 'Для нового сотрудника или владельца без Telegram. Если у вас уже есть аккаунт, войдите и примите приглашение в личном кабинете, чтобы сохранить историю.'), code.row, remember.row)
    const source = () => existing || guest ? {} : recovery ? { recoveryCode: code.input.value.trim() } : { inviteCode: code.input.value.trim() }
    const label = recovery ? 'Восстановить с ключом доступа' : existing || guest ? 'Создать ключ доступа' : 'Принять приглашение с ключом'
    const valid = () => existing || guest || code.input.reportValidity()
    let submitted = false
    const failed = (error: unknown) => {
      if (submitted && error instanceof WebFailure && (!error.status || error.status >= 500)) return unknownSetup()
      status.textContent = error instanceof WebFailure && error.code === 'KEY_INCOMPLETE'
        ? messages.KEY_INCOMPLETE
        : 'Регистрация ключа не подтверждена. ' + explanation(error)
      if (!preferred) content.open = true
    }
    if (preferred !== 'PASSWORD' && supportsKey(true)) {
      box.append(button(label, () => {
        if (!valid()) return
        void run(async signal => {
          submitted = false
          const input = source()
          const options = await post<Creation>('setup/start', { via, method: 'PASSKEY', ...input })
          const credential = await usePasskey(options, signal)
          if (!active(signal)) return
          submitted = true
          const issuedAt = concealCount
          const identity = await post<Personal>('setup/finish', { ...input, challenge: options.challenge, credential, trusted: remember.check.checked })
          accept(identity, home, issuedAt)
        }, failed)
      }, 'button-primary'))
    }
    if (preferred === 'PASSKEY' && supportsKey(true)) {
      if (guest) {
        box.append(button('Настроить пароль и приложение', () => setup('GUEST', 'PASSWORD')))
        return
      }
      box.append(button(methods?.login ? 'Вернуться к способам входа' : 'Настроить пароль и приложение',
        () => methods?.login ? security() : setup('SESSION', 'PASSWORD')))
      return
    }
    const loginName = field('Логин', 'text', 'username')
    loginName.input.pattern = '[a-zA-Z0-9][a-zA-Z0-9_.\\-]{3,63}'
    loginName.input.title = '4–64 символа. Латинские буквы, цифры, точка, дефис или подчёркивание.'
    loginName.input.maxLength = 64
    const password = field('Новый пароль', 'password', 'new-password')
    password.input.minLength = 12
    const content = el('details', { className: 'access-choice' })
    content.open = !!preferred || !supportsKey(true)
    content.append(el('summary', { text: 'Пароль и приложение для кодов' }))
    if (existing) content.append(note('Пароль и приложение для кодов заменят прежние, если они были. Другие браузеры выйдут из аккаунта, работа в них завершится. Mini App и кассовая смена останутся без изменений.'))
    content.append(note('Используйте приложение-аутентификатор. При каждом входе с паролем потребуется новый шестизначный код.'))
    box.append(content)
    form(content, 'Настроить приложение для кодов', () => {
      if (!valid()) return
      void run(async signal => {
        const input = source()
        const payload = { via, ...input, method: 'PASSWORD', login: loginName.input.value.trim(), password: password.input.value }
        password.input.value = ''
        const seed = await post<{ challenge: string; otpauth: string }>('setup/start', payload)
        const qr = (await import('qrcode-generator')).default(0, 'M')
        if (!active(signal)) return
        qr.addData(seed.otpauth)
        qr.make()
        const canvas = el('canvas')
        const size = qr.getModuleCount()
        canvas.width = canvas.height = (size + 8) * 6
        canvas.setAttribute('aria-label', 'QR-код для приложения-аутентификатора')
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.fillStyle = '#000'
        for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (qr.isDark(r, c)) ctx.fillRect((c + 4) * 6, (r + 4) * 6, 6, 6)
        const key = new URL(seed.otpauth).searchParams.get('secret')!
        const manual = append(el('details'), el('summary', { text: 'Ввести ключ вручную' }), el('code', { text: key }))
        const next = screen('Подключите приложение для кодов', () => setup(via, preferred))
        next.append(note('Отсканируйте QR в приложении-аутентификаторе. На этом телефоне можно ввести ключ вручную. Не сообщайте его другим.'), canvas, manual)
        const digits = otp()
        form(next, recovery ? 'Заменить доступ и выйти на других устройствах' : existing || upgrade ? 'Сохранить способ входа' : guest ? 'Создать аккаунт' : 'Принять приглашение', () => run(async () => {
          const issuedAt = concealCount
          const identity = await post<Personal>('setup/finish', { ...input, challenge: seed.challenge, totp: digits.input.value, trusted: remember.check.checked })
          accept(identity, home, issuedAt)
        }, error => {
          if (error instanceof WebFailure && (!error.status || error.status >= 500)) return unknownSetup()
          setup(via, preferred)
          status.textContent = explanation(error) + ' Для повторной настройки потребуется новый QR-код.'
        }), digits.row)
      })
    }, loginName.row, note(loginName.input.title), password.row, note('Не менее 12 символов.'))
  }
  function unknownSetup() {
    screen('Проверить результат настройки').append(note('Ответ потерян. Сначала проверьте вход. Если новые резервные коды не сохранились, замените их в личном кабинете.'),
      button('Проверить вход', () => void discover(true)))
  }
  function codes(items: string[], issuedAt: number) {
    const box = screen('Сохраните резервные коды')
    const expired = () => {
      const title = root.querySelector('h1')
      if (title) title.textContent = 'Резервные коды скрыты'
      box.replaceChildren(note('При сворачивании мы скрыли резервные коды. Если не успели их сохранить, выпустите новые в разделе «Способы входа и устройства».'), button(accountControls.security, security))
    }
    if (issuedAt !== concealCount || document.hidden) return expired()
    const remove = () => {
      if (box.isConnected) expired()
    }
    window.addEventListener('pagehide', remove, { signal: page.signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) remove() }, { signal: page.signal })
    const list = el('ul', { className: 'access-codes' })
    for (const item of items) list.append(el('li', { text: item }))
    box.append(note('Показываем их один раз. При сворачивании они исчезнут. Запишите коды и храните отдельно от устройства. Один код позволяет заменить все способы входа.'), list,
      button('Коды сохранены', () => { list.replaceChildren(); void home() }, 'button-primary'))
  }
  function ask(title: string, warning: string, label: string, action: Action) {
    screen(title, security).append(note(warning), button(label, () => recent(action), 'access-danger'))
  }
  function browserGuide(method: HTMLElement, configured: boolean) {
    method.append(note(configured
      ? 'Вход подключён. Для работы без Telegram войдите в обычном браузере.'
      : 'Вход ещё не подключён. Настройте пароль и приложение для кодов, затем войдите в обычном браузере.'))
    method.append(note('Telegram может не поддерживать ключи доступа. В обычном браузере откройте «Способы входа и устройства» → «Добавить ключ доступа».'))
    if (!configured) return
    const url = location.origin + '/miniapp/web.html#/venue'
    const app = getTelegramContext().webApp
    if (app?.openLink) method.append(button('Открыть вход в браузере', () => {
      try { app.openLink?.(url) } catch { status.textContent = 'Откройте адрес вручную в обычном браузере.' }
    }))
    method.append(note(url))
  }
  function security() {
    const box = screen(accountControls.security, telegram ? undefined : home)
    void run(async () => {
      const data = await post<Methods>('devices')
      methods = data
      const login = data.login
      const method = el('div', { className: 'access-group' })
      const actor = accountLabel(device()?.displayName)
      method.append(el('strong', { className: 'access-actor', text: actor }),
        note(telegram ? 'Настройка через Telegram · Рабочий кабинет здесь не открыт' : 'Личный кабинет · Сайт'),
        el('h2', { text: 'Способы входа' }))
      if (telegram) browserGuide(method, !!login || data.passkeyIds.length > 0)
      if (login) method.append(note('Логин — ' + login), note('Подключены пароль и приложение для одноразовых кодов.'))
      method.append(button(login ? 'Заменить пароль и приложение' : 'Настроить пароль и приложение', () => recent(() => setup('SESSION', 'PASSWORD'))))
      data.passkeyIds.forEach((keyId, i) => {
        const label = 'Ключ ' + (i + 1) + ' · …' + keyId.slice(-6)
        if (data.passkeyIds.length === 1 && !login) {
          method.append(el('span', { text: label }), note('Это последний способ входа с полным доступом. Чтобы удалить ключ, сначала добавьте другой ключ или пароль с приложением для кодов.'))
          return
        }
        const remove = button('Удалить', () => ask('Удалить ключ?', label + ' перестанет действовать. В других браузерах завершатся личный вход и работа. Mini App и кассовая смена останутся без изменений.', 'Удалить ключ', () => run(async () => {
          const reply = await post<{ ok: boolean }>('passkey/remove', { keyId })
          if (reply.ok !== true) throw new WebFailure(0, 'NETWORK')
          security()
        })), 'access-link')
        remove.setAttribute('aria-label', 'Удалить ' + label)
        method.append(append(el('div', { className: 'access-pair' }), el('span', { text: label }), remove))
      })
      if (!supportsKey(true)) method.append(note(messages.KEY_UNAVAILABLE))
      else if (data.passkeyIds.length < 10) method.append(button('Добавить ключ доступа', () => recent(() => setup('SESSION', 'PASSKEY'))))
      if (login || data.passkeyIds.length) method.append(button('Новые резервные коды', () => ask('Заменить резервные коды?', 'Все старые коды перестанут действовать. Сохраните новый комплект сразу.', 'Выпустить новые коды', () => run(async () => {
        const issuedAt = concealCount
        codes((await post<{ recoveryCodes: string[] }>('codes')).recoveryCodes, issuedAt)
      }))))
      const devices = el('div', { className: 'access-group' })
      devices.append(el('h2', { text: 'Устройства' }),
        note('Здесь показаны входы в браузерах. Один компьютер может встречаться несколько раз. Работу в Mini App завершайте отдельно в Telegram.'))
      const time = (s: number) => new Date(s * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'medium' })
      for (const [index, item] of data.devices.entries()) {
        const row = el('article')
        const label = item.current ? 'Это устройство' : 'Браузер №' + (index + 1) + ' · Вход ' + time(item.createdAt)
        row.setAttribute('aria-label', label)
        row.append(el('strong', { text: label }),
          note((item.trusted ? 'Вход сохранён' : 'Временный вход') + ' · до ' + time(item.expiresAt)),
          note('Последняя активность · ' + time(item.lastSeen)))
        if (!item.current) row.append(
          button('Отозвать доступ', () => ask('Отозвать доступ?', label + '. Только в выбранном браузере закроются личный и рабочий кабинеты. Войти снова можно прежним способом. Mini App и кассовая смена останутся без изменений.', 'Отозвать', () => run(async () => {
            const reply = await post<{ ok: boolean }>('devices/revoke', { deviceId: item.deviceId })
            if (reply.ok !== true) throw new WebFailure(0, 'NETWORK')
            security()
          }, error => {
            status.textContent = 'Отзыв не подтверждён. ' + explanation(error)
          }, true))))
        devices.append(row)
      }
      if (!telegram) devices.append(note(browserExitHelp), button(accountControls.logout, () => logout(false)))
      devices.append(button('Завершить все входы на сайте', () => ask('Выйти во всех браузерах?', 'Закроются личный и рабочий кабинеты во всех браузерах, включая этот. Незавершённое подключение ключа отменится. Отдельные входы в Mini App и кассовая смена сохранятся.', 'Выйти во всех браузерах', () => logout(true))))
      box.append(method)
      identityOptions(box, 'methods')
      box.append(devices)
      if (telegram) box.append(note('Закрытие настройки завершит этот вход. Для работы заново откройте Mini App из бота.'), button('Закрыть настройку', () => logout(false), 'button-primary'))
    }, error => {
      status.textContent = explanation(error)
      box.replaceChildren(button('Проверить снова', security), exitControl())
    })
  }
  function join() {
    const box = screen('Принять приглашение', home)
    const fieldCode = field('Код приглашения', 'password')
    box.append(note('Доступ будет добавлен к вашему текущему аккаунту. Рабочую сессию нужно будет открыть заново.'))
    form(box, 'Принять', () => run(async () => {
      const joined = await post<{ venueId: number }>('invites/accept', { inviteCode: fieldCode.input.value.trim() })
      venueId = joined.venueId
      proof = undefined
      clearBrowserWork()
      announce()
      if (location.hash === '#/account') history.replaceState(null, '', location.pathname + '#/venue')
      if (device()?.guestOnly || device()?.hasVenue === false) await discover()
      else home()
    }), fieldCode.row)
  }
  const storageWarning = 'Не удалось сохранить блокировку в браузере. Не передавайте устройство до подтверждения выхода. При необходимости отзовите доступ с другого устройства.'
  function exitControl() {
    if (device()) {
      if (telegram) return button('Закрыть настройку', () => logout(false))
      return append(el('div', { className: 'access-group' }), note(browserExitHelp), button(accountControls.logout, () => logout(false)))
    }
    return button('Заблокировать вход на этом устройстве', () => {
      if (logoutGuard()) return changed()
      const saved = persistLogout('login')
      exit(saved ? 'Автоматический вход заблокирован. Выход на сервере не подтверждён. После входа проверьте список устройств.' : storageWarning)
      announce()
    })
  }
  function logout(all: boolean) {
    const id = device()?.deviceId
    if (!id) return exit(messages.UNAUTHORIZED)
    const existing = logoutGuard()
    if (existing && existing !== 'login') return blocked(existing)
    const target = { id, all, retryAt: 0 }
    persistLogout(target)
    clear()
    announce()
    ending = target
    retryLogout()
  }

  function blocked(target: Logout, error?: unknown) {
    clear()
    ending = target
    const box = screen('Выход не подтверждён')
    if (unsavedLogout()) box.append(note(storageWarning))
    box.append(note(error ? explanation(error) : 'Выход начат в этом браузере. Кабинет скрыт до подтверждения.'),
      button(target.all ? 'Повторить выход на всех устройствах' : 'Повторить выход с устройства', () => retryLogout()))
    if (error) {
      const delay = Math.max(target.retryAt - Date.now(), 0) + retryDelay
      retryTimer = window.setTimeout(() => { if (navigator.onLine && !document.hidden) retryLogout() }, delay)
    }
  }

  function retryLogout() {
    if (!ending || busy || disposed) return
    const guard = logoutGuard()
    if (!guard || guard === 'login') return changed()
    const target = guard
    if (target.retryAt > Date.now()) {
      blocked(target, new WebFailure(429, 'LIMIT', Math.ceil((target.retryAt - Date.now()) / 1000)))
    } else void sendLogout(target)
  }

  async function sendLogout(target: Logout) {
    ending = target
    screen('Завершаем выход…')
    const signal = page.signal
    busy = true
    try {
      await endDevice(target, signal)
      if (!active(signal)) return
      persistLogout('login')
      exit(telegram ? '' : target.all ? 'Вы вышли из аккаунта во всех браузерах.' : 'Вы вышли из аккаунта в этом браузере.', true)
      announce()
    } catch (error) {
      if (!active(signal)) return
      if (error instanceof WebFailure && [401, 403].includes(error.status)) {
        const saved = persistLogout('login')
        exit(!saved ? storageWarning : target.all
          ? 'Выход на всех устройствах не подтверждён. Войдите заново в прежний аккаунт и повторите выход везде.'
          : 'Прежняя сессия недоступна. Для проверки устройств войдите заново.')
        announce()
        return
      }
      if (error instanceof DOMException && error.name === 'AbortError') return changed()
      const retryAt = error instanceof WebFailure && error.wait ? Date.now() + error.wait * 1000 : 0
      const next = { ...target, retryAt }
      if (retryAt && logoutGuard() !== 'login') persistLogout(next)
      blocked(next, error)
      retryDelay = Math.min(60000, 2 * retryDelay)
    }
  }
  function home(message = '') {
    if (telegram) { security(); return }
    const identity = device()
    if (!identity) { login(); return }
    const guest = identity.guestOnly || identity.hasVenue === false || location.hash === '#/account'
    const box = screen('Личный кабинет', undefined, !guest)
    if (guest) {
      status.textContent = message
      root.dataset.accountArea = 'guest'
      box.append(el('strong', { className: 'access-actor', text: accountLabel(identity.displayName) }),
        note(identity.guestOnly ? 'Сайт · Только гостевой доступ' : 'Сайт · Личный кабинет'))
      identityOptions(box, 'guest')
      box.append(note('Выход закроет этот аккаунт во всех вкладках браузера. Другие устройства, Mini App и кассовая смена останутся без изменений.'))
      return
    }
    const actions: AccountActions = {
      change: id => { venueId = id; home() },
      start: id => {
        venueId = id
        if (confirmed()) openWork()
        else confirmWork()
      },
      security, join: () => recent(join), logout: () => logout(false)
    }
    void run(async signal => {
      status.textContent = message
      methods = await post<Methods>('devices')
      const cleanup = await renderPersonal(box, identity, venueId, actions, signal)
      if (active(signal)) release = cleanup
      else cleanup()
    }, error => {
      status.textContent = explanation(error)
      box.replaceChildren(button('Обновить кабинет', () => home()), exitControl())
    })
  }
  function confirmWork() {
    proof = undefined
    confirmLogin(() => openWork(true), 'Подтверждение нужно для начала работы в этом браузере. Кассовая смена не изменится.')
  }
  function openWork(afterConfirmation = false) {
    screen('Открываем рабочий кабинет…')
    void run(async signal => {
      const { mountVenueApp } = await import('./venueApp')
      if (!active(signal)) return
      proof ??= encode(crypto.getRandomValues(new Uint8Array(32)).buffer)
      let work: StaffCredential
      try {
        work = await post<StaffCredential>('work', { initialProof: proof })
      } catch (error) {
        if (!(error instanceof WebFailure) || !['WORK_UNAVAILABLE', 'CONFIRM_REQUIRED'].includes(error.code)) throw error
        // An approval may already belong to a different work tab. Never reuse its
        // proof or loop through confirmation if access has disappeared.
        proof = undefined
        const current = await resumeDevice()
        if (!active(signal)) return
        if (afterConfirmation || current.hasVenue === false || current.guestOnly) return home(messages.WORK_UNAVAILABLE)
        return confirmWork()
      }
      installBrowserWork(work, proof)
      proof = undefined
      resetPage()
      working = true
      const target = new URL(location.pathname, location.origin)
      if (venueId) target.searchParams.set('venueId', String(venueId))
      target.searchParams.set('work', '1')
      target.hash = '#/dashboard'
      history.replaceState(null, '', target)
      root.className = ''
      const shell = el('div')
      root.append(shell)
      release = mountVenueApp({ root: shell, backendUrl: location.origin,
        browser: {
          name: accountLabel(device()?.displayName),
          switchAccount: () => logout(false),
          finish: target => {
            venueId = Number(new URL(location.href).searchParams.get('venueId')) || venueId
            clearBrowserWork()
            history.replaceState(null, '', location.pathname + '#/venue')
            void discover(false, target)
          }
        }, onAccountChanged: changed })
    }, error => {
      const retry = screen('Открытие рабочего кабинета', home)
      status.textContent = explanation(error)
      retry.append(button('Открыть рабочий кабинет', () => openWork(afterConfirmation), 'button-primary'), exitControl())
    })
  }

  async function discover(afterSetup = false, target?: 'security') {
    // Exiting a handoff must not load another person's existing device cookie.
    if (location.hash === '#/login') return login()
    const box = screen('Проверяем вход…')
    await run(async signal => {
      await resumeDevice()
      if (!active(signal)) return
      watchExpiry()
      if (target === 'security') return security()
      home(afterSetup ? 'Проверьте способы входа. Если коды не сохранились, выпустите новые.' : '')
    }, error => {
      if (error instanceof WebFailure && error.status === 401) exit(afterSetup ? 'Войдите настроенным способом, чтобы проверить результат.' : '')
      else {
        status.textContent = explanation(error)
        const back = el('a', { text: '← К выбору входа' })
        back.href = '#/'
        box.append(button('Проверить снова', () => discover(afterSetup, target)), exitControl(), back)
      }
    })
  }
  function handleDenial(statusCode: number) {
    if (recovering || disposed) return
    recovering = true
    clearBrowserWork()
    proof = undefined
    history.replaceState(null, '', location.pathname + '#/venue')
    const box = screen('Проверяем доступ…')
    const signal = page.signal
    void resumeDevice().then(() => {
      if (!active(signal)) return
      watchExpiry()
      // Do not retry the denied operation, including a write with an unknown outcome.
      const denied = screen('Доступ изменился')
      if (statusCode === 403) {
        venueId = undefined
        // The last membership may be gone. Device and invitation actions do not require /venue/me.
        denied.append(note('Проверьте доступные заведения в личном кабинете. Если вам выдали новое приглашение, примите его в этом аккаунте.'),
          button('Принять приглашение', () => recent(join), 'button-primary'), button(accountControls.security, security))
      } else denied.append(note('Вход проверен. Перед повтором действия проверьте его результат.'))
      denied.append(button(accountControls.personal, () => home()), exitControl())
    }).catch(error => {
      if (!active(signal)) return
      if (error instanceof WebFailure && [401, 403].includes(error.status)) exit(messages.UNAUTHORIZED)
      else box.append(note(explanation(error)), button('Проверить вход', () => discover()), exitControl())
    }).finally(() => { recovering = false })
  }
  function sessionChanged() {
    const guard = logoutGuard()
    return (guard && (!connecting || guard !== 'login')) || seenChange !== changeStamp()
  }
  let resuming = false
  let reconnect: HTMLElement | undefined
  function resume() {
    if (ending) { if (!document.hidden) retryLogout(); return }
    if ((device() || connecting) && sessionChanged()) { changed(); return }
    if (!active(page.signal) || !device() || recovering || busy || resuming || document.hidden) return
    const signal = page.signal
    window.clearTimeout(retryTimer)
    reconnect?.remove()
    clearToast()
    root.hidden = true
    resuming = true
    const remaining = Math.ceil((throttledUntil - Date.now()) / 1000)
    const check = remaining > 0 ? Promise.reject(new WebFailure(429, 'LIMIT', remaining)) : resumeDevice()
    void check.then(() => {
      if (!active(signal)) return
      watchExpiry()
      root.hidden = false
      if (!working && (reconnectPersonal || root.classList.contains('access-wide') || root.dataset.accountArea === 'guest')) home()
    }).catch(error => {
      if (!active(signal)) return
      if (error instanceof WebFailure && [401, 403].includes(error.status)) exit(messages.UNAUTHORIZED)
      else {
        const limited = error instanceof WebFailure && error.status === 429
        if (!working) {
          screen(limited ? 'Проверка входа отложена' : 'Нет связи').append(
            note(limited ? explanation(error) : 'Восстановите соединение и повторите проверку.'),
            button('Проверить вход', resume), exitControl())
          reconnectPersonal = true
        } else {
          reconnect = append(el('div'), button(limited ? explanation(error) : 'Нет связи · Проверить доступ', resume), exitControl())
          root.after(reconnect)
          signal.addEventListener('abort', () => reconnect?.remove(), { once: true })
        }
        if (limited && error.wait) {
          window.clearTimeout(retryTimer)
          retryTimer = window.setTimeout(resume, error.wait * 1000)
        }
      }
    }).finally(() => { resuming = false })
  }
  function hide() {
    concealCount++
    if (!device()) return
    clearToast()
    root.hidden = true
  }
  function visible() { if (document.hidden) hide(); else resume() }
  function shown(e: PageTransitionEvent) { if (e.persisted) resume() }
  function connectKey(attempt: string, start = false) {
    const box = screen('Ключ доступа')
    connecting = true
    const signal = page.signal
    signal.addEventListener('abort', () => { connecting = false }, { once: true })
    mountPasskeyHandoff({
      root, box, status, signal, telegram, attempt, start, explanation,
      active: () => active(signal), closeTelegram
    })
  }
  onWebDenied(handleDenial)
  window.addEventListener('online', resume)
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', shown)
  document.addEventListener('visibilitychange', visible)
  const guard = logoutGuard()
  if (guard && guard !== 'login') {
    blocked(guard)
    if (!document.hidden && navigator.onLine) retryLogout()
  } else if (connect !== undefined) {
    connectKey(connect)
  } else if (telegram) {
    const ctx = getTelegramContext()
    const subject = ctx.telegramSubject ?? ctx.telegramUserId
    const resumeAttempt = subject && pendingAttempt(subject)
    if (resumeAttempt) connectKey(resumeAttempt)
    else {
      const box = screen(accountControls.setup)
      const user = ctx.webApp?.initDataUnsafe?.user
      const firstName = user?.id === subject && typeof user?.first_name === 'string' ? user.first_name.trim() : ''
      box.append(el('strong', { className: 'access-actor', text: firstName ? accountLabel(firstName) : 'Ваш аккаунт Telegram' }),
        note('На сайте откроется тот же аккаунт. Для работы в Mini App после настройки заново откройте её из бота.'))
      if (ctx.webApp?.initData && typeof crypto.randomUUID === 'function') {
        box.append(button('Создать ключ в браузере', () => {
          if (active(page.signal)) connectKey(crypto.randomUUID(), true)
        }, 'button-primary'), note('Для первого входа без пароля откройте личный браузер, сверьте код в двух окнах и создайте ключ. На это есть три минуты.'))
      }
      box.append(el('h2', { text: 'Пароль и устройства' }), note('Здесь можно настроить пароль с приложением для кодов, проверить входы на сайт и отключить чужой браузер.'),
        button(accountControls.security, () => run(async () => {
          if (!ctx.initData || !sameLaunch()) throw new WebFailure(401, 'UNAUTHORIZED')
          const identity = await post<Personal>('telegram', { initData: ctx.initData })
          if (!sameLaunch() || !subject || (identity.telegramUserId ?? identity.userId) !== subject) { exit(messages.UNAUTHORIZED); return }
          accept(identity, security)
        }, error => {
          if (error instanceof WebFailure && error.status === 409 && subject && requestBrowserSetup(subject)) {
            status.textContent = 'Этот запуск уже использован. Закройте Mini App и откройте её из бота в течение 10 минут. Выберите настройку до начала работы.'
          } else status.textContent = explanation(error)
        })), button('Продолжить в Mini App', () => location.reload(), 'access-link'), closeTelegram())
    }
  } else {
    void discover()
  }
  return {
    working: () => working,
    dispose() {
      disposed = true
      resetPage()
      clearTimeout(expiry)
      onWebDenied(undefined)
      clearBrowserWork()
      forgetDevice()
      window.clearInterval(fallbackTimer)
      channel?.close()
      window.removeEventListener('storage', storage)
      window.removeEventListener('online', resume)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', shown)
      document.removeEventListener('visibilitychange', visible)
    }
  }
}
