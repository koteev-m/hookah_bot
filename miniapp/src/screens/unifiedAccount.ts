import { device, WebFailure, type Personal } from '../shared/api/webDevice'
import { supportsKey } from '../shared/api/passkey'
import { el } from '../shared/ui/dom'

type Action = () => void | Promise<void>
type Hooks = {
  telegram: boolean
  area: 'login' | 'methods' | 'guest'
  signal: AbortSignal
  post: <T>(action: string, data?: object) => Promise<T>
  run: (fn: (signal: AbortSignal) => Promise<void>, failed?: (error: unknown) => void) => Promise<void>
  accept: (p: Personal) => void
  recent: (action: Action) => void
  security: Action
  home: Action
  logout: Action
  join: Action
  register: Action
  registerPassword: Action
}
const labels = { PHONE: 'Телефон', YANDEX: 'Яндекс ID', EMAIL: 'Электронная почта', TELEGRAM: 'Telegram' }
type Provider = keyof typeof labels
type Entry = { time: number; venue: string }
type Profile = {
  userId: number; guestOnly: boolean; canEnroll: boolean; connected?: Provider[]; telegram?: boolean
  canBind?: boolean; orders: Entry[]; bookings: Entry[]; visits?: Entry[]
}
const info = (text: string) => el('p', { text, className: 'access-note' })
function button(text: string, action: Action, className = 'button-secondary') {
  const b = el('button', { text, className })
  b.type = 'button'
  b.onclick = () => void action()
  return b
}
function field(text: string, type: 'tel' | 'email' | 'text') {
  const label = el('label', { text })
  const input = el('input')
  input.type = type
  input.required = true
  if (type === 'text') {
    input.inputMode = 'numeric'
    input.autocomplete = 'one-time-code'
    input.pattern = '[0-9]{8}'
    input.maxLength = 8
  } else if (type === 'tel') {
    input.placeholder = '+7…'
    input.pattern = '[+][1-9][0-9]{7,14}'
  }
  label.append(input)
  return { label, input }
}

function reason(error: unknown) {
  if (error instanceof WebFailure) {
    if (error.status === 429) return 'Слишком частые запросы. Подождите перед новой попыткой.'
    switch (error.code) {
      case 'PROFILES_SEPARATE': return 'Этот способ уже связан с другим аккаунтом. Профили остаются раздельными. Выйдите и войдите нужным способом. История, роли и баллы не переносились.'
      case 'CHECK_TELEGRAM': return 'Сначала откройте диалог с ботом и нажмите «Запустить».'
      case 'PROVIDER_UNAVAILABLE': return 'Сервис сейчас недоступен. Попробуйте другой способ.'
      case 'NEW_PROFILE_REQUIRED': return 'Такого способа входа пока нет. Войдите привычным способом и подключите его в настройках или создайте новый аккаунт.'
      case 'INVALID_INPUT': return 'Проверьте адрес или номер с кодом страны.'
      case 'NETWORK': return 'Ответ не получен. Восстановите связь и обновите страницу, чтобы проверить результат.'
      case 'SETUP_CONFLICT': return 'Настройки аккаунта изменились. Обновите страницу и проверьте, кто вошёл.'
    }
  }
  return 'Подтверждение не удалось. Проверьте данные и начните заново.'
}

function proof() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

// The provider returns in a separate tab. Only the initiating document has the private proof.
export function completeRedirect(root: HTMLElement) {
  const params = new URLSearchParams(location.search)
  const state = params.get('state')
  if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state)) return false
  const code = params.get('code')
  history.replaceState(null, '', location.pathname)
  root.replaceChildren(info('Вернитесь на вкладку, где начали вход. Если вы её закрыли, начните заново.'))
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('ht-authorization-' + state)
    channel.postMessage(code)
    channel.close()
  }
  return true
}

function historyList(title: string, entries: Entry[]) {
  const list = el('details', { className: 'access-choice' })
  list.append(el('summary', { text: title }))
  if (!entries.length) list.append(info('Записей пока нет.'))
  for (const entry of entries) {
    list.append(info(entry.venue + ' · ' + new Date(entry.time * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })))
  }
  return list
}

export function mountIdentity(box: HTMLElement, h: Hooks) {
  const methods = h.area === 'methods'
  const guest = h.area === 'guest'
  const content = el('section', { className: 'account-options' })
  const feedback = info('')
  feedback.setAttribute('role', 'status')
  const panel = el('div', { className: 'account-options' })
  content.append(panel, feedback)
  box.append(content)
  const failed = (error: unknown) => { feedback.textContent = reason(error) }
  let providers: Provider[] = []
  let profile: Profile | undefined
  let channel: BroadcastChannel | undefined
  h.signal.addEventListener('abort', () => channel?.close(), { once: true })
  const reset = () => { channel?.close(); feedback.textContent = ''; render() }

  function codeInput(title: string, send: (code: string) => Promise<void>) {
    const { label, input } = field(title, 'text')
    const form = el('form')
    form.onsubmit = e => { e.preventDefault(); void h.run(() => send(input.value), failed) }
    const submit = el('button', { text: 'Подтвердить', className: 'button-primary' })
    submit.type = 'submit'
    form.append(label, submit, button('Начать заново', reset, 'access-link'))
    panel.append(form)
  }

  function external(method: Provider, register: boolean) {
    panel.replaceChildren(el('h2', { text: labels[method] }))
    feedback.textContent = ''
    const via = methods ? 'LINK' : register ? 'REGISTER' : 'LOGIN'
    const destination = method === 'PHONE' ? field('Номер с кодом страны', 'tel')
      : method === 'EMAIL' ? field('Электронная почта', 'email') : null
    if (destination) panel.append(destination.label)
    panel.append(info(methods ? 'Подключайте только собственный способ входа. Он откроет гостевую часть этого аккаунта.'
      : register ? 'Если у вас уже есть профиль в Mini App, подключите этот способ из него. Иначе появится отдельный аккаунт.'
        : 'Откроется личная история. Для работы с заведением войдите с ключом или паролем и кодом.'))
    const start = () => {
      if (destination && !destination.input.reportValidity()) return
      const popup = destination ? null : window.open('about:blank', '_blank')
      if (!destination && !popup) { feedback.textContent = 'Разрешите открытие вкладки или выберите другой способ входа.'; return }
      if (popup) popup.opener = null
      void h.run(async () => {
        const initialProof = proof()
        const { redirect, challenge } = await h.post<{ challenge: string; redirect?: string }>('identity/start',
          { method, via, destination: destination?.input.value.trim(), initialProof })
        const finish = async (code: string) => {
          const result = await h.post<Personal & { ok?: boolean }>('identity/finish', { challenge, code, initialProof })
          if (methods && result.ok === true) await h.security()
          else if (!methods && result.guestOnly === true) h.accept(result)
          else throw new WebFailure(0, 'NETWORK')
        }
        panel.replaceChildren()
        if (popup && redirect) {
          channel = new BroadcastChannel('ht-authorization-' + challenge)
          channel.onmessage = event => {
            channel?.close()
            if (h.signal.aborted) return
            if (typeof event.data !== 'string' || !event.data) { reset(); feedback.textContent = 'Вход не подтверждён.'; return }
            void h.run(() => finish(event.data), failed)
          }
          popup.location.replace(redirect)
          panel.append(info('Подтвердите вход в новой вкладке и вернитесь сюда.'), button('Отменить', reset))
        } else {
          panel.append(info('Код действует пять минут и проверяется один раз.'))
          codeInput('Код из сообщения', finish)
        }
      }, error => { popup?.close(); failed(error) })
    }
    panel.append(button(destination ? 'Получить код' : 'Продолжить в новой вкладке', start), button('Назад', reset, 'access-link'))
  }

  function bind() {
    return h.run(async () => {
      const result = await h.post<{ url: string; attempt: string; expires: number }>('identity/telegram')
      const link = el('a', { text: 'Открыть бота в Telegram' })
      link.href = result.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      panel.replaceChildren(link, info('Откройте бота из этой ссылки, нажмите «Запустить» и вернитесь с кодом. Подключайте только свой Telegram.'),
        info('Подтверждение до ' + new Date(result.expires * 1000).toLocaleTimeString('ru-RU')))
      codeInput('Код из вашего Telegram', async code => {
        const response = await h.post<{ ok: boolean }>('identity/bind', { attempt: result.attempt, code })
        if (response.ok !== true) throw new WebFailure(0, 'NETWORK')
        await h.security()
      })
    }, failed)
  }

  function render() {
    panel.replaceChildren()
    if (guest) {
      if (!profile) return
      panel.append(el('h2', { text: 'Моя история' }), historyList('Последние заказы', profile.orders))
      if (profile.visits?.length) panel.append(historyList('Сохранённые визиты', profile.visits))
      panel.append(historyList('Бронирования', profile.bookings))
      if (profile.guestOnly) {
        panel.append(info('Вы вошли как гость. Для бронирования или работы нужен ключ либо пароль с кодом.'))
        if (profile.canEnroll) {
          if (supportsKey(true)) panel.append(button('Добавить ключ к аккаунту', h.register))
          panel.append(button('Добавить пароль и код', h.registerPassword))
        }
      } else {
        panel.append(button('Способы входа и устройства', h.security), button('Принять приглашение', h.join))
        if (device()?.hasVenue) panel.append(button('Кабинет заведения', () => { location.hash = '#/venue' }))
      }
      return
    }
    if (methods && !profile) return
    if (methods) {
      panel.append(el('h2', { text: 'Связанные способы входа' }))
      if (profile?.telegram) panel.append(info('Telegram подключён'))
      if (h.telegram && profile?.telegram) panel.append(info('Другие способы доступны в личном кабинете на сайте.'))
      if (profile?.canBind && !h.telegram) panel.append(button('Подключить Telegram', () => h.recent(bind)))
      for (const method of profile?.connected ?? []) {
        panel.append(button(labels[method] + ' · отключить', () => {
          panel.replaceChildren(info('Этот способ перестанет работать. Все гостевые входы этого аккаунта завершатся.'),
            button('Отключить', () => h.recent(() => h.run(async () => {
              await h.post('identity/remove', { method })
              await h.security()
            }, failed))), button('Оставить', reset))
        }))
      }
    } else if (providers.length) panel.append(el('h2', { text: 'Войти как гость' }))
    for (const method of providers) {
      if (methods && (method === 'TELEGRAM' || profile?.connected?.includes(method))) continue
      panel.append(button((methods ? 'Подключить · ' : '') + labels[method], () =>
        methods ? h.recent(() => external(method, false)) : external(method, false)))
    }
    if (!methods) {
      const more = el('details', { className: 'access-choice access-signup' })
      more.append(el('summary', { text: 'Создать личный аккаунт' }), info('Уже бронировали в Telegram? Настройте вход на сайте из Mini App, чтобы сохранить прежние брони.'))
      for (const method of providers) more.append(button('Продолжить · ' + labels[method], () => external(method, true)))
      if (supportsKey(true)) more.append(button('Создать с ключом доступа', h.register))
      more.append(button('Создать с паролем и кодом', h.registerPassword))
      panel.append(more)
    }
  }

  if (guest) content.append(button('Выйти из аккаунта в этом браузере', h.logout, 'access-link'))
  if (!guest && !methods) render()
  void (async () => {
    if (guest || methods) {
      const data = await h.post<Profile>('identity/profile')
      if (h.signal.aborted || data.userId !== device()?.userId) return
      profile = data
      render()
      if (guest) return
    }
    const result = await h.post<{ methods: Provider[] }>('identity/options')
    if (h.signal.aborted) return
    providers = (result.methods ?? []).filter(method => Object.prototype.hasOwnProperty.call(labels, method) &&
      (method === 'EMAIL' || method === 'PHONE' || (!h.telegram && typeof BroadcastChannel !== 'undefined')))
    if (!panel.querySelector('details[open], input')) render()
  })().catch(error => { if (!h.signal.aborted && guest) failed(error) })
}
