import './style.css'
import './web.css'
import { completeRedirect } from './screens/unifiedAccount'
import { enableBrowserEntry } from './shared/api/webDevice'
import { workTarget } from './screens/venueStart'
import { mountWebAccess } from './screens/webAccess'
import { bindAppTheme } from './shared/ui/appTheme'
import { append, el } from './shared/ui/dom'
import { getBackendBaseUrl } from './shared/api/backend'

enableBrowserEntry()
bindAppTheme(document.documentElement, null)
getBackendBaseUrl() // Same secure-origin requirement as the Mini App.

const root = document.querySelector<HTMLElement>('#app')!
const destinations = {
  guest: {
    title: 'Гостю',
    summary: 'Меню и заказ за столом',
    heading: 'Меню вашего стола',
    message: 'Заказ из браузера пока недоступен. Откройте меню по QR-коду на столе или обратитесь к сотруднику.'
  },
  venue: {
    title: 'Персоналу',
    summary: 'Зал, брони и заказы',
    heading: 'Кабинет заведения'
  }
}

let access: ReturnType<typeof mountWebAccess> | undefined
function render() {
  const hash = location.hash
  if (access?.working()) return
  access?.dispose()
  access = undefined
  if (hash === '#/account' || hash === '#/login') {
    access = mountWebAccess(root)
    return
  }
  if (hash.startsWith('#/connect/')) {
    // Do not discover a personal session or consume an invitation on link preview.
    access = mountWebAccess(root, false, hash.slice('#/connect/'.length))
    return
  }
  if (hash === '#/venue' || new URLSearchParams(location.search).get('work') === '1') {
    const target = workTarget(new URL(location.href))
    history.replaceState(null, '', location.pathname + '#/venue')
    access = mountWebAccess(root, false, undefined, target)
    return
  }
  root.className = 'browser-entry'
  const screen = hash === '#/guest' ? destinations.guest : null
  const brand = el('div', { className: 'web-brand', text: 'Hookah Tootah' })
  const heading = el('h1', { text: screen?.heading ?? 'Как вы хотите продолжить?' })
  heading.tabIndex = -1
  document.title = screen ? screen.heading + ' · Hookah Tootah' : 'Hookah Tootah'
  root.replaceChildren(brand, heading)
  if (screen) {
    const back = el('a', { text: '← К выбору входа' })
    back.href = '#/'
    const account = el('a', { text: 'Войти или создать аккаунт' })
    account.href = '#/account'
    append(root, el('p', { text: screen.message }), account, back)
  } else {
    const nav = el('nav')
    nav.setAttribute('aria-label', 'Выбор входа')
    for (const [path, item] of Object.entries(destinations)) {
      const link = el('a')
      link.href = '#/' + path
      append(link, el('strong', { text: item.title }), el('span', { text: item.summary }))
      nav.append(link)
    }
    root.append(nav)
  }
  heading.focus()
}

// A traversal across a sanitized query string can fire only popstate. Avoid handling
// the subsequent hashchange twice (and duplicating cookie discovery).
let handled = location.href
function navigate() {
  if (handled === location.href) return
  render()
  handled = location.href
}
window.addEventListener('popstate', navigate)
window.addEventListener('hashchange', navigate)
window.addEventListener('keydown', event => {
  if (!access?.working() && event.key === 'Escape' && !event.defaultPrevented && location.hash !== '#/') location.hash = '#/'
})
if (!completeRedirect(root)) render()
handled = location.href
