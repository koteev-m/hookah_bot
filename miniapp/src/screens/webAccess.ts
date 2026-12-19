import './webAccess.css'
import { append, el } from '../shared/ui/dom'
import { captureTelegramAccount, getTelegramContext } from '../shared/telegram'
import { device, forgetDevice, installDevice, onWebDenied, resumeDevice, webPost, WebFailure, type Methods, type Personal } from '../shared/api/webDevice'
import { encode, supportsKey, usePasskey, type Creation, type PasskeyLogin } from '../shared/api/passkey'
import { clearBrowserWork, installBrowserWork, type StaffCredential } from '../shared/api/staffSession'
import { renderPersonal, type AccountActions } from './webPersonal'

type Via = 'SESSION' | 'INVITE' | 'RECOVERY'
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
    append(el('span', { text: 'Запомнить на этом устройстве' }), el('small', { text: 'До 90 дней. Только на личном устройстве.' })))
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
  WORK_UNAVAILABLE: 'Рабочая сессия недоступна. Проверьте доступ к заведению и подтвердите вход заново.',
  KEY_UNAVAILABLE: 'Откройте страницу в обычном браузере с поддержкой ключей доступа или используйте пароль.',
  KEY_CANCELLED: 'Вход с ключом отменён. Попробуйте снова или выберите пароль.',
  KEY_NOT_FOUND: 'Ключ уже недоступен. Обновите список способов входа.',
  LAST_METHOD: 'Сначала добавьте другой способ входа, чтобы сохранить доступ.',
  NO_METHOD: 'Сначала настройте ключ доступа или пароль.',
  FORBIDDEN: 'Доступ ограничен. Проверьте выбранный аккаунт и права в заведении.',
  UNAUTHORIZED: 'Сессия завершена. Войдите снова.'
}
function explanation(error: unknown) {
  if (error instanceof DOMException) return messages.KEY_CANCELLED
  if (!(error instanceof WebFailure)) return 'Не удалось завершить действие. Проверьте доступ и попробуйте снова.'
  if (error.status === 429) return error.wait ? 'Слишком много попыток. Повторите через ' + error.wait + ' с.' : 'Слишком много попыток. Попробуйте позже.'
  return messages[error.code] ?? (error.status === 404 ? 'Вход через браузер пока не включён для этого адреса.'
    : error.status === 403 ? messages.FORBIDDEN : 'Ответ не получен. Проверьте соединение и состояние аккаунта перед повтором.')
}

export function mountWebAccess(root: HTMLElement, telegram = false) {
  let page = new AbortController()
  let release = () => {}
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
  const sameLaunch = captureTelegramAccount()
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ht-browser-device') : null
  const announce = () => {
    if (channel) channel.postMessage('changed')
    else try { localStorage.setItem('ht-device-changed', crypto.randomUUID()) } catch { /* Verified again on resume. */ }
  }
  function active(signal: AbortSignal) {
    if (disposed || signal.aborted) return false
    if (!telegram || sameLaunch()) return true
    exit('Аккаунт изменился. Откройте Mini App заново.')
    return false
  }
  function resetPage() {
    page.abort()
    release()
    release = () => {}
    page = new AbortController()
    busy = false
    working = false
    reconnectPersonal = false
    root.hidden = false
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
    if (!telegram) history.replaceState(null, '', location.pathname + '#/venue')
  }
  function exit(message = '') {
    clear()
    if (telegram) {
      screen('Вход через браузер').append(note(message || 'Настройка завершена. Для работы заново откройте Mini App.'), closeTelegram())
    } else login(undefined, message)
  }
  function closeTelegram() {
    return button('Закрыть Mini App', () => getTelegramContext().webApp?.close?.())
  }
  function changed() {
    if (device() || busy || !telegram) exit('В другой вкладке изменился аккаунт. Войдите заново.')
  }
  function storage(e: StorageEvent) { if (e.key === 'ht-device-changed') changed() }
  if (channel) channel.onmessage = changed
  else window.addEventListener('storage', storage)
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
  async function run(task: (signal: AbortSignal) => Promise<void>, failure?: (error: unknown) => void) {
    if (busy || disposed || !active(page.signal)) return
    if (Date.now() < throttledUntil) {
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
        if (error.status === 429) throttledUntil = Date.now() + 1000 * (error.wait || 1)
        if (error.status === 401 && error.code !== 'INVALID_CREDENTIALS' && device()) { exit(messages.UNAUTHORIZED); return }
        if (error.code === 'CONFIRM_REQUIRED' || error.code === 'WORK_UNAVAILABLE') {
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
      screen('Нужен свежий запуск').append(note('Закройте Mini App и снова выберите подключение входа в браузере.'), closeTelegram())
    } else login(next, message)
  }
  function accept(identity: Personal, next: Action) {
    const fresh = !device()
    installDevice(identity)
    watchExpiry()
    if (fresh) announce()
    // A confirmation can hand off directly to a new request.
    busy = false
    if (identity.recoveryCodes?.length) codes(identity.recoveryCodes)
    else void next()
  }
  function login(next?: Action, message = '') {
    const confirm = !!next
    const box = screen(confirm ? 'Подтвердите вход' : 'Кабинет заведения', confirm ? home : undefined)
    status.textContent = message
    if (confirm) box.append(note('Используйте ключ или пароль этого же аккаунта. Для нового кода дождитесь его смены в приложении.'))
    const remember = trust()
    const loginFailed = (error: unknown) => {
      if (error instanceof WebFailure && (error.code === 'NETWORK' || error.status >= 500)) {
        screen('Проверить вход').append(note('Сервер мог принять подтверждение. Сверьте состояние перед повторным входом.'),
          button('Проверить вход', () => discover()))
      } else status.textContent = explanation(error)
    }
    const key = button('Войти с ключом доступа', () => run(async signal => {
      const options = await post<PasskeyLogin>('passkey/start', { confirm })
      const credential = await usePasskey(options, signal)
      if (!active(signal)) return
      const identity = await post<Personal>('passkey/finish', { challenge: options.challenge, credential, confirm, trusted: remember.check.checked })
      accept(identity, next ?? home)
    }, loginFailed), 'button-primary')
    if (supportsKey()) box.append(key, note('По лицу, отпечатку или коду разблокировки устройства.'))
    else box.append(note(messages.KEY_UNAVAILABLE))
    const account = field('Логин', 'text', 'username')
    if (next && methods?.login) account.input.value = methods.login
    const password = field('Пароль', 'password', 'current-password')
    const code = otp()
    const alternative = el('details', { className: 'access-choice' })
    alternative.open = !supportsKey()
    alternative.append(el('summary', { text: 'Войти с паролем и кодом' }))
    form(alternative, confirm ? 'Подтвердить вход' : 'Войти', () => run(async () => {
      const payload = { login: account.input.value.trim(), password: password.input.value, totp: code.input.value, confirm, trusted: remember.check.checked }
      code.input.value = password.input.value = ''
      accept(await post<Personal>('password', payload), next ?? home)
    }, loginFailed), account.row, password.row, code.row)
    box.append(alternative)
    if (!confirm) {
      const back = el('a', { text: '← К выбору входа' })
      back.href = '#/'
      box.append(remember.row, button('У меня есть приглашение', () => setup('INVITE')),
        button('Восстановить доступ', () => setup('RECOVERY'), 'access-link'),
        note('Уже работаете в Telegram? В кабинете заведения откройте «Ещё» → «Вход в браузере».'), back)
    }
  }

  function setup(via: Via, preferred?: 'PASSWORD' | 'PASSKEY') {
    const existing = via === 'SESSION'
    const recovery = via === 'RECOVERY'
    const back = existing ? security : () => login()
    const box = screen(existing ? 'Настройка входа' : recovery ? 'Восстановить доступ' : 'Принять приглашение', back)
    const code = field(recovery ? 'Резервный код' : 'Код приглашения', 'password')
    const remember = trust()
    if (!existing) box.append(note(recovery
      ? 'Новый способ входа заменит все прежние ключи, пароль и резервные коды. Все браузеры выйдут из аккаунта, их рабочие сессии завершатся. Роли и история сохранятся.'
      : 'Для нового сотрудника или владельца без Telegram. Если у вас уже есть аккаунт, войдите и примите приглашение в личном кабинете, чтобы сохранить историю.'), code.row, remember.row)
    const source = () => existing ? {} : recovery ? { recoveryCode: code.input.value.trim() } : { inviteCode: code.input.value.trim() }
    const label = recovery ? 'Восстановить с ключом доступа' : existing ? 'Создать ключ доступа' : 'Принять приглашение с ключом'
    const valid = () => existing || code.input.reportValidity()
    const failed = (error: unknown) => {
      if (error instanceof WebFailure && (!error.status || error.status >= 500)) return unknownSetup()
      status.textContent = explanation(error)
    }
    if (preferred !== 'PASSWORD' && supportsKey()) {
      box.append(button(label, () => {
        if (!valid()) return
        void run(async signal => {
          const input = source()
          const options = await post<Creation>('setup/start', { via, method: 'PASSKEY', ...input })
          const credential = await usePasskey(options, signal)
          if (!active(signal)) return
          const identity = await post<Personal>('setup/finish', { ...input, challenge: options.challenge, credential, trusted: remember.check.checked })
          accept(identity, home)
        }, failed)
      }, 'button-primary'))
    }
    if (preferred === 'PASSKEY' && supportsKey()) return
    const loginName = field('Логин', 'text', 'username')
    loginName.input.pattern = '[a-zA-Z0-9][a-zA-Z0-9_.\\-]{3,63}'
    loginName.input.title = '4–64 символа. Латинские буквы, цифры, точка, дефис или подчёркивание.'
    loginName.input.maxLength = 64
    const password = field('Новый пароль', 'password', 'new-password')
    password.input.minLength = 12
    const content = el('details', { className: 'access-choice' })
    content.open = !!preferred || !supportsKey()
    content.append(el('summary', { text: 'Пароль и приложение для кодов' }))
    if (existing && methods?.login) content.append(note('Новый пароль и приложение для кодов заменят старые. На других устройствах потребуется войти заново.'))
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
        form(next, recovery ? 'Заменить доступ и выйти на других устройствах' : existing ? 'Сохранить способ входа' : 'Принять приглашение', () => run(async () => {
          const identity = await post<Personal>('setup/finish', { ...input, challenge: seed.challenge, totp: digits.input.value, trusted: remember.check.checked })
          accept(identity, home)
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
  function codes(items: string[]) {
    const box = screen('Сохраните резервные коды')
    const list = el('ul', { className: 'access-codes' })
    for (const item of items) list.append(el('li', { text: item }))
    box.append(note('Показываем их один раз. Запишите коды и храните отдельно от устройства. Один код позволяет заменить все способы входа.'), list,
      button('Коды сохранены', () => { list.replaceChildren(); void home() }, 'button-primary'))
  }
  function ask(title: string, warning: string, label: string, action: Action) {
    screen(title, security).append(note(warning), button(label, () => recent(action), 'access-danger'))
  }
  function security() {
    const box = screen('Вход и устройства', telegram ? undefined : home)
    void run(async () => {
      const data = await post<Methods>('devices')
      methods = data
      const login = data.login
      const method = el('div', { className: 'access-group' })
      method.append(el('h2', { text: 'Способы входа' }))
      if (telegram) method.append(note('Настройте вход для этого аккаунта. Затем откройте в браузере ' + location.origin + '/miniapp/web.html и выберите «Персоналу».'))
      if (login) method.append(note('Логин · ' + login))
      method.append(button(login ? 'Заменить пароль и приложение' : 'Настроить пароль и приложение', () => recent(() => setup('SESSION', 'PASSWORD'))))
      data.passkeyIds.forEach((keyId, i) => {
        const label = 'Ключ ' + (i + 1) + ' · …' + keyId.slice(-6)
        const remove = button('Удалить', () => ask('Удалить ключ?', label + ' перестанет действовать. Другие браузерные сессии завершатся.', 'Удалить ключ', () => run(async () => {
          await post('passkey/remove', { keyId })
          security()
        })), 'access-link')
        remove.setAttribute('aria-label', 'Удалить ' + label)
        method.append(append(el('div', { className: 'access-pair' }), el('span', { text: label }), remove))
      })
      if (!supportsKey()) method.append(note(messages.KEY_UNAVAILABLE))
      else if (data.passkeyIds.length < 10) method.append(button('Добавить ключ доступа', () => recent(() => setup('SESSION', 'PASSKEY'))))
      if (login || data.passkeyIds.length) method.append(button('Новые резервные коды', () => ask('Заменить резервные коды?', 'Все старые коды перестанут действовать. Сохраните новый комплект сразу.', 'Выпустить новые коды', () => run(async () => {
        codes((await post<{ recoveryCodes: string[] }>('codes')).recoveryCodes)
      }))))
      const devices = el('div', { className: 'access-group' })
      devices.append(el('h2', { text: 'Устройства' }))
      const time = (s: number) => new Date(s * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })
      for (const item of data.devices) {
        const row = el('article')
        const label = item.current ? 'Это устройство' : 'Вход ' + time(item.createdAt)
        row.append(el('strong', { text: label }), note((item.trusted ? 'Доверенное' : 'Временное') + ' · до ' + time(item.expiresAt)))
        if (!item.current) row.append(note('Последняя активность ' + time(item.lastSeen)),
          button('Отозвать доступ', () => ask('Отозвать доступ?', label + '. На этом устройстве закроются личный и рабочий кабинеты.', 'Отозвать', () => run(async () => {
            await post('devices/revoke', { deviceId: item.deviceId })
            security()
          }))))
        devices.append(row)
      }
      devices.append(button('Выйти на всех устройствах', () => ask('Завершить все входы?', 'Все браузерные сессии закроются, включая текущую. Кассовая смена останется без изменений.', 'Выйти везде', () => logout(true))))
      box.append(method, devices)
      if (telegram) box.append(button('Закончить настройку', () => logout(false), 'button-primary'))
    }, error => {
      status.textContent = explanation(error)
      box.replaceChildren(button('Проверить снова', security), button('Выйти', () => logout(false)))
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
      home()
    }), fieldCode.row)
  }
  function logout(all: boolean) {
    screen('Завершаем вход…')
    void run(async () => {
      await post(all ? 'logout-all' : 'logout')
      announce()
      exit()
    }, error => {
      const box = screen('Выход не подтверждён')
      box.append(note(explanation(error)), button(all ? 'Повторить выход на всех устройствах' : 'Повторить выход с устройства', () => logout(all)))
    })
  }
  function home(message = '') {
    if (telegram) { security(); return }
    const identity = device()
    if (!identity) { login(); return }
    const box = screen('Личный кабинет', undefined, true)
    const actions: AccountActions = {
      change: id => { venueId = id; home() },
      start: id => { venueId = id; return recent(openWork) },
      security, join: () => recent(join), logout: () => logout(false)
    }
    void run(async signal => {
      status.textContent = message
      methods = await post<Methods>('devices')
      const cleanup = await renderPersonal(box, identity, methods, venueId, actions, signal)
      if (active(signal)) release = cleanup
      else cleanup()
    }, error => {
      status.textContent = explanation(error)
      box.replaceChildren(button('Обновить кабинет', () => home()), button('Выйти', actions.logout))
    })
  }
  function openWork() {
    screen('Открываем рабочий кабинет…')
    void run(async signal => {
      const { mountVenueApp } = await import('./venueApp')
      if (!active(signal)) return
      proof ??= encode(crypto.getRandomValues(new Uint8Array(32)).buffer)
      const work = await post<StaffCredential>('work', { initialProof: proof })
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
          name: methods?.login ?? 'Рабочая сессия',
          switchAccount: () => logout(false),
          finish: () => {
            venueId = Number(new URL(location.href).searchParams.get('venueId')) || venueId
            clearBrowserWork()
            history.replaceState(null, '', location.pathname + '#/venue')
            void discover()
          }
        }, onAccountChanged: changed })
    }, error => {
      const retry = screen('Открытие рабочего кабинета', home)
      status.textContent = explanation(error)
      retry.append(button('Открыть рабочий кабинет', openWork, 'button-primary'), button('Выйти', () => logout(false)))
    })
  }

  async function discover(afterSetup = false) {
    const box = screen('Проверяем вход…')
    await run(async signal => {
      await resumeDevice()
      if (!active(signal)) return
      watchExpiry()
      home(afterSetup ? 'Проверьте способы входа. Если коды не сохранились, выпустите новые.' : '')
    }, error => {
      if (error instanceof WebFailure && error.status === 401) exit(afterSetup ? 'Войдите настроенным способом, чтобы проверить результат.' : '')
      else {
        status.textContent = explanation(error)
        const back = el('a', { text: '← К выбору входа' })
        back.href = '#/'
        box.append(button('Проверить снова', () => discover(afterSetup)), back)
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
          button('Принять приглашение', () => recent(join), 'button-primary'), button('Вход и устройства', security))
      } else denied.append(note('Вход проверен. Перед повтором действия проверьте его результат.'))
      denied.append(button('Личный кабинет', () => home()), button('Выйти', () => logout(false)))
    }).catch(error => {
      if (!active(signal)) return
      if (error instanceof WebFailure && [401, 403].includes(error.status)) exit(messages.UNAUTHORIZED)
      else box.append(note(explanation(error)), button('Проверить вход', () => discover()))
    }).finally(() => { recovering = false })
  }
  let resuming = false
  let reconnect: HTMLButtonElement | undefined
  function resume() {
    if (!active(page.signal) || !device() || recovering || busy || resuming || document.hidden) return
    const signal = page.signal
    if (Date.now() < throttledUntil) {
      window.setTimeout(() => { if (active(signal) && root.hidden) resume() }, throttledUntil - Date.now())
      return
    }
    reconnect?.remove()
    root.hidden = true
    resuming = true
    void resumeDevice().then(() => {
      if (!active(signal)) return
      watchExpiry()
      root.hidden = false
      if (!working && (reconnectPersonal || root.classList.contains('access-wide'))) home()
    }).catch(error => {
      if (!active(signal)) return
      if (error instanceof WebFailure && [401, 403].includes(error.status)) exit(messages.UNAUTHORIZED)
      else {
        root.hidden = false
        if (!working) {
          screen('Нет связи').append(note('Восстановите соединение и повторите проверку.'), button('Проверить вход', () => discover()))
          reconnectPersonal = true
        } else {
          root.hidden = true
          reconnect = button('Нет связи · Проверить доступ', resume)
          root.after(reconnect)
          signal.addEventListener('abort', () => reconnect?.remove(), { once: true })
        }
      }
    }).finally(() => { resuming = false })
  }
  function hide() { if (device()) root.hidden = true }
  function visible() { if (document.hidden) hide(); else resume() }
  function shown(e: PageTransitionEvent) { if (e.persisted) resume() }
  onWebDenied(handleDenial)
  window.addEventListener('online', resume)
  window.addEventListener('pagehide', hide)
  window.addEventListener('pageshow', shown)
  document.addEventListener('visibilitychange', visible)
  if (telegram) {
    const ctx = getTelegramContext()
    const box = screen('Вход в браузере')
    box.append(note('Настройте вход для своего аккаунта Telegram. Для работы в Mini App потребуется новый запуск.'),
      button('Подключить вход', () => run(async () => {
        if (!ctx.initData || !sameLaunch()) throw new WebFailure(401, 'UNAUTHORIZED')
        const identity = await post<Personal>('telegram', { initData: ctx.initData })
        if (!sameLaunch() || identity.userId !== ctx.telegramUserId) { exit(messages.UNAUTHORIZED); return }
        accept(identity, security)
      }, error => {
        status.textContent = error instanceof WebFailure && error.status === 409
          ? 'Этот запуск уже использован для работы. Закройте и заново откройте Mini App для подключения.' : explanation(error)
      }), 'button-primary'), button('Продолжить в Mini App', () => location.reload()), closeTelegram())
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
      channel?.close()
      window.removeEventListener('storage', storage)
      window.removeEventListener('online', resume)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', shown)
      document.removeEventListener('visibilitychange', visible)
    }
  }
}
