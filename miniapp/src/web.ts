import './web.css'
import { bindAppTheme } from './shared/ui/appTheme'
import { append, el } from './shared/ui/dom'
import { getBackendBaseUrl } from './shared/api/backend'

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
    heading: 'Кабинет заведения',
    message: 'Вход через браузер пока недоступен. Продолжайте работу в Mini App под своей учётной записью.'
  }
}

// This is a public destination, never an identity or a role. The browser identity
// flow will take over here before mounting the existing authenticated screens.
function render() {
  const hash = location.hash
  const screen = hash === '#/guest' ? destinations.guest : hash === '#/venue' ? destinations.venue : null
  const brand = el('div', { className: 'web-brand', text: 'Hookah Tootah' })
  const heading = el('h1', { text: screen?.heading ?? 'Как вы хотите продолжить?' })
  heading.tabIndex = -1
  document.title = screen ? screen.heading + ' · Hookah Tootah' : 'Hookah Tootah'
  root.replaceChildren(brand, heading)
  if (screen) {
    const back = el('a', { text: '← К выбору входа' })
    back.href = '#/'
    append(root, el('p', { text: screen.message }), back)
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

window.addEventListener('hashchange', render)
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented && location.hash !== '#/') location.hash = '#/'
})
render()
