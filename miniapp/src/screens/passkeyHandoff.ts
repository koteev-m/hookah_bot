import { requestBrowserSetup } from './workAccess'
import { attemptFormat, forgetAttempt, rememberAttempt } from '../shared/passkeyAttempt'
import { supportsKey, usePasskey, type Creation } from '../shared/api/passkey'
import { WebFailure, webPost } from '../shared/api/webDevice'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'

type Host = {
  root: HTMLElement; box: HTMLElement; status: HTMLElement; signal: AbortSignal
  telegram: boolean; start: boolean; attempt: string
  active: () => boolean; closeTelegram: () => HTMLButtonElement; explanation: (error: unknown) => string
}
type State = {
  state: 'WAITING' | 'MATCH' | 'APPROVED' | 'DONE' | 'CANCELLED'
  expiresAt: number
  code?: string
  browser?: string
  recoveryCodes?: string[]
}
type Action = 'create' | 'claim' | 'approve' | 'cancel' | 'register' | 'refresh'

const note = (text: string) => el('p', { className: 'access-note', text })
const denied: Record<string, string> = {
  HANDOFF_ACCOUNT: 'В браузере открыт другой аккаунт. Откройте ссылку в своём профиле браузера или попросите владельца выйти. Затем повторите проверку.',
  HANDOFF_OTHER_KEY: 'В другой вкладке уже зарегистрирован ключ. Этот ключ не добавлен. Проверьте вход с зарегистрированным ключом.',
  HANDOFF_PROTECTED: 'У вас уже есть способ входа. Войдите в кабинет, откройте «Способы входа и устройства» и выберите «Добавить ключ доступа».',
  HANDOFF_BUSY: 'Уже идёт подключение. Завершите его или отмените в исходном окне Telegram. Через три минуты можно начать заново.',
  HANDOFF_TAKEN: 'Подключение начато в другом браузере. Вернитесь туда. Если это были не вы, отмените подключение в Telegram.',
  HANDOFF_EXPIRED: 'Срок ссылки истёк. Проверьте способы входа, если уже создавали ключ. Для новой попытки заново откройте Mini App из бота.',
  HANDOFF_FRESH: 'Нужен новый запуск из бота. Закройте Mini App и снова выберите вход в браузере до начала работы.',
  HANDOFF_COOKIE: 'Браузер не сохранил данные подключения. Разрешите cookie для этого сайта или откройте ссылку в обычном браузере.'
}

export function mountPasskeyHandoff(host: Host) {
  const { root, box, status, signal, telegram, attempt, active } = host
  const heading = root.querySelector('h1')!
  const context = getTelegramContext()
  const { webApp } = context
  const telegramUserId = context.telegramSubject ?? context.telegramUserId
  const login = location.origin + '/miniapp/web.html#/login'
  const link = location.origin + '/miniapp/web.html#/connect/' + attempt
  let inFlight: AbortController | undefined
  let checking = false
  let stopped = false
  let hidden = document.hidden
  let timer: number | undefined
  let checkAfter = 0
  let changeAfter = 0
  let concealed = 0
  let lastView = ''
  let keyError = ''

  function button(text: string, run: () => void, tone = 'button-secondary') {
    const b = el('button', { text, className: tone })
    b.type = 'button'
    b.onclick = () => { if (active() && !hidden && b.isConnected) run() }
    return b
  }
  function page(title: string) {
    box.replaceChildren()
    heading.textContent = title
    document.title = title + ' · Hookah Tootah'
    heading.focus()
  }
  function open(address: string) {
    try {
      if (webApp?.openLink) webApp.openLink(address)
      else window.open(address, '_blank', 'noopener,noreferrer')
    } catch { status.textContent = 'Откройте ссылку в обычном браузере вручную.' }
  }
  function enter() {
    return button('Перейти ко входу', () => {
      if (telegram) open(login)
      else location.replace(login)
    }, 'button-primary')
  }
  function copyHelp() {
    const details = el('details', { className: 'access-choice' })
    const address = el('code', { text: link })
    details.append(el('summary', { text: 'Как открыть вне Telegram?' }),
      note('В меню Telegram выберите «Открыть в браузере» или скопируйте ссылку в свой браузер. Не пересылайте её.'), address)
    if (navigator.clipboard?.writeText) {
      const copy = button('Скопировать ссылку', async () => {
        try {
          await navigator.clipboard.writeText(link)
          copy.textContent = 'Ссылка скопирована'
        } catch { copy.textContent = 'Выделите и скопируйте адрес выше' }
      }, 'access-link')
      details.append(copy)
    }
    return details
  }
  function stop() {
    stopped = true
    window.clearTimeout(timer)
    if (telegram && telegramUserId) forgetAttempt(telegramUserId, attempt)
  }
  function retrySetup() {
    return button('Настроить при следующем запуске', () => {
      if (telegramUserId && requestBrowserSetup(telegramUserId)) {
        box.replaceChildren(note('Закройте Mini App и откройте её из бота в течение 10 минут. Выберите первый ключ или настройте пароль с приложением для кодов.'), host.closeTelegram())
      } else status.textContent = 'Разрешите хранение настроек в приложении и повторите попытку.'
    })
  }
  function unavailable(message: string, showLogin = true) {
    stop()
    page('Подключение недоступно')
    box.append(note(message))
    if (message === denied.HANDOFF_ACCOUNT) {
      box.append(button('Проверить снова', () => location.reload()))
    } else if (showLogin) box.append(enter())
    if (telegram) {
      if (telegramUserId && (message === denied.HANDOFF_FRESH || message === denied.HANDOFF_EXPIRED)) {
        box.append(retrySetup())
      }
      box.append(host.closeTelegram())
    }
  }
  function done(codes?: string[]) {
    stop()
    page('Ключ доступа создан')
    box.append(note('Ключ добавлен в ваш аккаунт. Рабочая сессия не открыта.'))
    if (telegram) {
      box.append(note('Вернитесь в браузер, сохраните резервные коды и войдите с ключом. Если вы не создавали ключ, проверьте способы входа и устройства.'), host.closeTelegram())
    } else if (codes?.length && !hidden && !document.hidden) {
      const list = el('ul', { className: 'access-codes' })
      for (const item of codes) list.append(el('li', { text: item }))
      const saved = button('Коды сохранены', () => {
        page('Ключ доступа создан')
        box.append(note('Войдите с новым ключом. На общем компьютере не запоминайте вход.'), enter())
      }, 'button-primary')
      box.append(el('h2', { text: 'Сохраните резервные коды' }),
        note('Показываем их один раз. Храните отдельно от устройства. Один код позволяет заменить все способы входа.'), list, saved)
    } else {
      box.append(note('Войдите с новым ключом. Если не сохранили резервные коды, выпустите новые в разделе «Способы входа и устройства».'), enter())
    }
  }

  function render(data: State) {
    if (!Number.isSafeInteger(data.expiresAt)) throw new WebFailure(0, 'NETWORK')
    const { state, code } = data
    if (state === 'DONE') { done(data.recoveryCodes); return }
    if (state === 'CANCELLED') {
      stop()
      page('Подключение отменено')
      box.append(note('Для новой попытки откройте Mini App из бота и снова выберите вход в браузере.'),
        telegram ? retrySetup() : enter())
      if (telegram) box.append(host.closeTelegram())
      return
    }
    if (state !== 'WAITING' && state !== 'MATCH' && state !== 'APPROVED') throw new WebFailure(0, 'NETWORK')
    if (state === 'MATCH' && !/^\d{6}$/.test(code ?? '')) throw new WebFailure(0, 'NETWORK')
    const view = state + code + keyError
    if (view === lastView) return
    lastView = view
    if (state === 'WAITING' && telegram) {
      page('Откройте свой браузер')
      box.append(note('Продолжите на этом же устройстве и вернитесь сюда сверить код. На подключение есть три минуты.'),
        button('Открыть браузер', () => open(link), 'button-primary'), copyHelp())
    } else if (state === 'WAITING') {
      page('Подключение ключа')
      box.append(note('Продолжайте, только если сами начали подключение в Telegram. Не создавайте ключ по чужой ссылке.'))
      if (supportsKey(true)) {
        box.append(button('Продолжить в этом браузере', () => send('claim'), 'button-primary'),
          note('Используйте личное устройство. На общем компьютере выберите свой аппаратный ключ.'))
      } else box.append(note('Создание ключа недоступно. Откройте ссылку в обычном браузере или настройте пароль и коды в Telegram.'))
      box.append(copyHelp())
    } else if (state === 'MATCH') {
      page(telegram ? 'Сверьте код' : 'Вернитесь в Telegram')
      const digits = el('strong', { className: 'handoff-code', text: code })
      digits.dataset.handoffCode = ''
      box.append(note(telegram ? 'Сравните код с кодом на странице ' + location.host + ' в своём браузере.' :
        'Откройте Mini App на этом устройстве и сравните коды. Затем вернитесь сюда.'), digits)
      if (telegram) {
        if (data.browser) box.append(el('strong', { text: data.browser }))
        box.append(note('Подтверждайте только своё подключение. Если коды отличаются или вы не открывали страницу, отмените подключение.'),
          button('Коды совпадают, подтверждаю', () => send('approve', code), 'button-primary'))
      } else box.append(note('Никому не сообщайте этот код. Если вы не начинали подключение, закройте страницу.'))
    } else if (telegram) {
      page('Вернитесь в браузер')
      box.append(note('Подключение подтверждено. Осталось создать ключ в том же браузере.'),
        button('Открыть браузер', () => open(link), 'button-primary'))
    } else {
      page('Создайте ключ доступа')
      box.append(note('Продолжите, если сверили код и сами подтвердили подключение в Telegram. Выберите разблокировку устройства или свой аппаратный ключ.'))
      if (supportsKey(true)) box.append(button('Создать ключ доступа', () => send('register'), 'button-primary'))
      else box.append(note('Создание ключа недоступно. Отмените подключение в Telegram и настройте пароль с кодами.'))
      if (keyError) box.append(note(keyError))
    }
    const until = new Date(data.expiresAt * 1000).toLocaleTimeString('ru-RU')
    box.append(note('Подключение доступно до ' + until + '.'), button('Проверить состояние', () => send('refresh'), 'access-link'))
    if (telegram) box.append(button('Отменить подключение', () => send('cancel')))
  }

  async function command(action: Action, signal: AbortSignal, code?: string): Promise<State> {
    const post = <T>(name: string, body: object) => webPost<T>('handoff/' + name, body, signal)
    if (telegram) {
      if (!webApp?.initData || !telegramUserId) throw new WebFailure(401, 'HANDOFF_FRESH')
      if (action === 'create') rememberAttempt(telegramUserId, attempt)
      return post(action === 'refresh' ? 'status' : action, { attempt, initData: webApp.initData, code })
    }
    if (action === 'claim') {
      const result = await post<{ ok: boolean }>('prepare', {})
      if (result.ok !== true || !active()) throw new WebFailure(0, 'NETWORK')
      return post('claim', { attempt })
    }
    if (action === 'register') {
      const register = async () => {
        const options = await post<Creation>('start', { attempt })
        if (!active() || signal.aborted) throw new DOMException('', 'AbortError')
        const credential = await usePasskey(options, signal)
        if (!active() || signal.aborted) throw new DOMException('', 'AbortError')
        const before = concealed
        const receipt = await post<State>('finish', { attempt, challenge: options.challenge, credential })
        if (before !== concealed) delete receipt.recoveryCodes
        return receipt
      }
      if (!navigator.locks?.request) return register()
      return navigator.locks.request('ht-connect-' + attempt, { ifAvailable: true }, lock => {
        if (!lock) throw new WebFailure(409, 'HANDOFF_TAKEN')
        return register()
      })
    }
    return post('check', { attempt })
  }

  function schedule() {
    window.clearTimeout(timer)
    if (!stopped && !hidden && !signal.aborted) {
      timer = window.setTimeout(() => send('refresh'), Math.max(4500, checkAfter - Date.now()))
    }
  }
  async function send(action: Action, code?: string) {
    if (stopped || hidden || !active() || (inFlight && (!checking || action === 'refresh'))) return
    const retryAt = action === 'refresh' ? checkAfter : changeAfter
    if (retryAt > Date.now()) {
      status.textContent = host.explanation(new WebFailure(429, 'LIMIT', Math.ceil((retryAt - Date.now()) / 1000)))
      schedule()
      return
    }
    // Never swallow a cancellation or a deliberate click while a background check is outstanding.
    inFlight?.abort()
    const current = inFlight = new AbortController()
    checking = action === 'refresh'
    window.clearTimeout(timer)
    if (action !== 'refresh') {
      box.inert = true
      box.setAttribute('aria-busy', 'true')
    }
    try {
      const data = await command(action, current.signal, code)
      if (current.signal.aborted || !active()) return
      status.textContent = ''
      render(data)
    } catch (error) {
      if (current.signal.aborted || !active()) return
      const failure = error instanceof WebFailure ? error : null
      if (failure && (denied[failure.code] || [401, 403, 410].includes(failure.status))) {
        unavailable(denied[failure.code] ?? host.explanation(failure), failure.code !== 'HANDOFF_BUSY')
        return
      }
      if (failure?.status === 429) {
        const until = Date.now() + 1000 * (failure.wait || 5)
        if (action === 'refresh') checkAfter = until
        else changeAfter = until
      }
      keyError = failure?.code.startsWith('KEY_') ? host.explanation(failure) : ''
      status.textContent = failure?.status === 429 || keyError ? host.explanation(failure) :
        'Результат не подтверждён. Проверьте подключение и состояние перед повтором.'
      lastView = ''
      page('Проверка подключения')
      box.append(button('Проверить состояние', () => send('refresh')))
      if (telegram) box.append(button('Отменить подключение', () => send('cancel')))
    } finally {
      if (inFlight === current) {
        inFlight = undefined
        box.inert = false
        box.removeAttribute('aria-busy')
        schedule()
      }
    }
  }

  function pause() {
    hidden = true
    concealed++
    root.hidden = true
    // Recovery codes must not survive task switching or the back/forward cache.
    if (box.querySelector('.access-codes')) done()
    window.clearTimeout(timer)
  }
  function resume() {
    if (!active() || document.hidden) return
    hidden = false
    root.hidden = false
    void send('refresh')
  }
  function visibility() { if (document.hidden) pause(); else resume() }
  document.addEventListener('visibilitychange', visibility, { signal })
  window.addEventListener('pagehide', pause, { signal })
  window.addEventListener('pageshow', event => { if (event.persisted) resume() }, { signal })
  window.addEventListener('online', resume, { signal })
  webApp?.onEvent?.('activated', resume)
  webApp?.onEvent?.('deactivated', pause)
  signal.addEventListener('abort', () => {
    window.clearTimeout(timer)
    inFlight?.abort()
    webApp?.offEvent?.('activated', resume)
    webApp?.offEvent?.('deactivated', pause)
  }, { once: true })

  if (!attemptFormat.test(attempt)) return unavailable('Ссылка недействительна. Получите новую в Mini App.')
  box.append(note('Проверяем подключение…'))
  void send(host.start ? 'create' : 'refresh')
}
