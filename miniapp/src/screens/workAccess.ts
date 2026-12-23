export function accountLabel(displayName?: string) {
  const name = typeof displayName === 'string' ? displayName.trim() : ''
  return name && !/^(?:Аккаунт\s*)?[#№]?\s*\d+$/iu.test(name) ? name : 'Мой аккаунт'
}

export const accountControls = {
  setup: 'Настроить вход на сайте',
  security: 'Способы входа и устройства',
  personal: 'Вернуться в личный кабинет',
  endTelegram: 'Завершить работу в Mini App',
  logout: 'Выйти из аккаунта в этом браузере',
  watch: 'Показывать только события'
}

export const browserExitHelp = 'Закроются личный и рабочий кабинеты во всех вкладках этого браузера. Другие устройства и Mini App останутся подключены. Кассовая смена не закроется.'

// This hint only opens a chooser before the next signed launch is used for work.
export function requestBrowserSetup(userId: number) {
  try {
    const key = 'ht-connect-browser:' + userId
    const until = String(Date.now() + 600000)
    localStorage.setItem(key, until)
    return localStorage.getItem(key) === until
  } catch { return false }
}
