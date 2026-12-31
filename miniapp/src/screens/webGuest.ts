import { append, el } from '../shared/ui/dom'
import { formatPrice } from '../shared/ui/price'
import { renderGuestSchedule } from '../shared/ui/guestVenueSchedule'
import { brandingArtwork, formatVenueTodaySchedule, setBrandingAccent, showBrandingArtwork } from '../shared/ui/venueBranding'
import type { VenueBranding } from '../shared/api/venueBranding'
import type { CatalogVenueDto, GuestVenueDateExceptionDto, GuestVenueScheduleDayDto, MenuResponse } from '../shared/api/guestDtos'

type Card = Omit<CatalogVenueDto, 'isFavorite'> & { slug: string; branding?: VenueBranding }
type Venue = Card & {
  publicUrl: string; telegramUrl?: string; timezone: string
  weeklyHours?: GuestVenueScheduleDayDto[]; dateExceptions?: GuestVenueDateExceptionDto[]
  todayStaff?: { displayName: string; roleLabel?: string; bio?: string; tags?: string[]; photoUrl?: string }[]
}

export function guestLink(text: string, href: string, className = '') {
  const link = el('a', { text, className })
  link.href = href
  return link
}

function action(text: string, run: () => void) {
  const button = el('button', { text, className: 'button-secondary' })
  button.type = 'button'
  button.onclick = run
  return button
}

export function guestHeader(back?: string, caption = 'Мои брони') {
  const bar = el('header', { className: 'visit-bar' })
  const name = guestLink('Hookah Tootah', '#/', 'visit-logo')
  const nav = el('nav')
  nav.setAttribute('aria-label', 'Разделы сайта')
  if (back) nav.append(guestLink(caption, back))
  nav.append(guestLink('Мой аккаунт', '#/account'))
  return append(bar, name, nav)
}

const route = (slug: string) => '/api/public/venues/' + encodeURIComponent(slug)
async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}
export async function readVenue(slug: string, signal: AbortSignal) {
  const result = await read<{ venue: Venue }>(route(slug), signal)
  if (!Number.isSafeInteger(result.venue?.id) || result.venue.id < 1) throw new Error('404')
  return result.venue
}

function home(root: HTMLElement) {
  const hero = el('section', { className: 'visit-hero' })
  append(hero, el('p', { className: 'visit-cap', text: 'Гостю' }), el('h1', { text: 'Где проведём вечер?' }),
    el('p', { text: 'Найдите заведение, посмотрите меню и забронируйте визит.' }),
    guestLink('Найти заведение', '#/guest', 'visit-primary'))
  const choices = el('nav', { className: 'visit-tiles' })
  choices.setAttribute('aria-label', 'Сервисы')
  for (const [href, title, detail] of [
    ['#/bookings', 'Мои брони', 'Статус, перенос визита и переписка с заведением'],
    ['#/table-guide', 'Уже за столом?', 'Как открыть меню и заказать через QR или NFC']
  ]) choices.append(append(guestLink('', href, 'visit-tile'), el('strong', { text: title }), el('span', { text: detail })))
  append(root, guestHeader(), hero, choices,
    append(el('footer', { className: 'visit-foot' }), guestLink('Персоналу · Кабинет заведения', '#/venue')))
}

function guide(root: HTMLElement) {
  const section = el('section', { className: 'visit-sheet' })
  const steps = el('ol')
  for (const text of [
    'Наведите камеру на QR-код своего стола или поднесите телефон к метке NFC.',
    'Откройте ссылку и выберите «В браузере». Сверьте заведение и номер стола.',
    'Покажите код сотруднику. После подтверждения можно отправить заказ прямо из браузера.'
  ]) steps.append(el('li', { text }))
  append(section, el('h1', { text: 'Заказ за столом' }), steps,
    el('p', { text: 'Код не открывается? Попросите сотрудника проверить метку. Бронь на будущее оформляется отдельно.' }),
    guestLink('Найти заведение', '#/guest', 'visit-primary'))
  append(root, guestHeader('#/bookings'), section)
}

function picture(v: Card, lazy?: IntersectionObserver) {
  const b = v.branding
  const { cover, mark } = brandingArtwork(v.name, b?.cropX ?? 50, b?.cropY ?? 50)
  function load(element: HTMLElement, url: string) {
    if (!lazy) return showBrandingArtwork(element, url)
    element.dataset.art = url
    lazy.observe(element)
  }
  if (b?.coverId) load(cover, route(v.slug) + '/branding/cover/' + encodeURIComponent(b.coverId))
  if (b?.logoId) load(mark, route(v.slug) + '/branding/logo/' + encodeURIComponent(b.logoId))
  return append(el('div', { className: 'visit-art' }), cover, mark)
}
function hours(v: Card) {
  const text = formatVenueTodaySchedule(v.todaySchedule) || 'График пока не указан'
  return el('p', { text, className: v.todaySchedule?.isOpenNow ? 'visit-open' : 'visit-time' })
}
function address(v: Card) {
  const address = v.displayAddress?.trim() || v.city?.trim()
  return address ? el('p', { text: address, className: 'visit-address' }) : null
}

const filter = { q: '', city: '', scroll: 0 }
function catalog(root: HTMLElement, signal: AbortSignal) {
  const form = el('form', { className: 'visit-search' })
  const results = el('div', { className: 'visit-grid' })
  const status = el('p', { className: 'visit-feedback' })
  status.setAttribute('role', 'status')
  const query = el('input')
  const city = el('input')
  for (const [input, title, value] of [[query, 'Название заведения', filter.q], [city, 'Город', filter.city]] as const) {
    input.type = 'search'
    input.value = value
    input.placeholder = title
    input.setAttribute('aria-label', title)
    input.maxLength = 80
    form.append(input)
  }
  const reset = action('Сбросить', () => {
    query.value = city.value = ''
    void search()
  })
  form.append(el('button', { text: 'Найти' }), reset)
  append(root, guestHeader('#/bookings'), el('h1', { text: 'Заведения' }), form, status, results)
  const lazy = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      const item = entry.target as HTMLElement
      if (!entry.isIntersecting || !item.isConnected || !item.dataset.art) continue
      observer.unobserve(item)
      showBrandingArtwork(item, item.dataset.art)
      delete item.dataset.art
    }
  }, { rootMargin: '320px' })
  let active: AbortController | undefined
  let timer = 0
  signal.addEventListener('abort', () => {
    active?.abort()
    window.clearTimeout(timer)
    lazy?.disconnect()
    filter.scroll = window.scrollY
  })
  async function search(restore = false) {
    window.clearTimeout(timer)
    active?.abort()
    const request = active = new AbortController()
    filter.q = query.value.trim()
    filter.city = city.value.trim()
    const params = new URLSearchParams()
    if (filter.q) params.set('q', filter.q)
    if (filter.city) params.set('city', filter.city)
    reset.hidden = !params.size
    status.textContent = 'Ищем заведения…'
    try {
      const data = await read<{ venues: Card[] }>('/api/public/venues?' + params, request.signal)
      if (signal.aborted || request.signal.aborted) return
      lazy?.disconnect()
      results.replaceChildren()
      status.textContent = data.venues.length ? '' : params.size ? 'Ничего не нашли. Измените название или город.' : 'В каталоге пока нет доступных заведений.'
      for (const v of data.venues) {
        const link = guestLink('', '#/v/' + encodeURIComponent(v.slug), 'visit-card')
        setBrandingAccent(link, v.branding)
        const copy = append(el('div'), el('h2', { text: v.name }), address(v), hours(v))
        append(link, picture(v, lazy), copy)
        results.append(link)
      }
      if (restore && filter.scroll) requestAnimationFrame(() => {
        if (!signal.aborted && !request.signal.aborted) window.scrollTo(0, filter.scroll)
      })
    } catch {
      if (signal.aborted || request.signal.aborted) return
      lazy?.disconnect()
      results.replaceChildren()
      status.replaceChildren('Каталог не загрузился. ', action('Попробовать снова', () => void search()))
    }
  }
  form.onsubmit = event => { event.preventDefault(); void search() }
  form.oninput = () => {
    active?.abort()
    window.clearTimeout(timer)
    timer = window.setTimeout(() => void search(), 260)
  }
  void search(true)
}

function safeImage(url: string, alt: string) {
  const img = el('img')
  img.alt = alt
  img.loading = 'lazy'
  img.onerror = () => img.remove()
  if (url.startsWith('/api/public/')) img.src = url
  return img
}
function menu(section: HTMLElement, v: Venue, signal: AbortSignal) {
  const title = el('h2', { text: 'Меню' })
  section.replaceChildren(title, el('p', { text: 'Загружаем меню…' }))
  void read<MenuResponse>(route(v.slug) + '/menu', signal).then(data => {
    if (signal.aborted) return
    if (data.venueId !== v.id) throw new Error()
    section.replaceChildren(title)
    const cats = data.categories.filter(c => c.items.length)
    if (!cats.length) section.append(el('p', { text: 'Заведение пока не опубликовало меню.' }))
    const nav = el('div', { className: 'visit-actions' })
    if (cats.length > 1) section.append(nav)
    for (const category of cats) {
      const heading = el('h3', { text: category.name })
      heading.tabIndex = -1
      nav.append(action(category.name, () => { heading.focus(); heading.scrollIntoView({ block: 'start' }) }))
      const items = el('div', { className: 'visit-items' })
      section.append(heading, items)
      for (const item of category.items) {
        const row = el('article')
        const detail = el('div')
        detail.append(el('h4', { text: item.name }))
        if (item.description) detail.append(el('p', { text: item.description }))
        detail.append(el('strong', { text: formatPrice(item.priceMinor, item.currency) }))
        if (!item.isAvailable) detail.append(el('p', { text: 'Временно недоступно' }))
        if (item.options?.length) {
          const options = append(el('details'), el('summary', { text: 'Варианты' }))
          for (const opt of item.options) {
            const price = formatPrice(item.priceMinor + opt.priceDeltaMinor, item.currency)
            options.append(el('p', { text: opt.name + ' · ' + price + (opt.isAvailable === false ? ' · недоступно' : '') }))
          }
          detail.append(options)
        }
        row.append(detail)
        if (item.photoId) row.append(safeImage(`${route(v.slug)}/menu/items/${item.id}/photo/${encodeURIComponent(item.photoId)}/thumbnail`, item.name))
        items.append(row)
      }
    }
  }).catch(() => {
    if (!signal.aborted) section.replaceChildren(title, el('p', { text: 'Не удалось загрузить меню.' }), action('Обновить меню', () => menu(section, v, signal)))
  })
}

async function venuePage(root: HTMLElement, slug: string, signal: AbortSignal) {
  const content = el('div')
  append(root, guestHeader('#/bookings'), guestLink('← Все заведения', '#/guest'), content)
  content.textContent = 'Загружаем заведение…'
  try {
    const v = await readVenue(slug, signal)
    if (signal.aborted) return
    document.title = v.name + ' · Hookah Tootah'
    content.replaceChildren()
    setBrandingAccent(content, v.branding)
    const info = el('section', { className: 'visit-info' })
    const list = el('section', { className: 'visit-menu' })
    const actions = el('div', { className: 'visit-actions' })
    const feedback = el('p')
    feedback.setAttribute('role', 'status')
    const share = action('Поделиться', async () => {
      const url = new URL(v.publicUrl, location.origin).href
      try {
        if (navigator.share) await navigator.share({ title: v.name, url })
        else { await navigator.clipboard.writeText(url); feedback.textContent = 'Ссылка скопирована' }
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) feedback.textContent = url
      }
    })
    append(actions, guestLink('Забронировать', '#/reserve/' + encodeURIComponent(v.slug), 'visit-primary'),
      action('Меню', () => list.scrollIntoView({ block: 'start' })), share)
    append(info, el('h1', { text: v.name }), hours(v), address(v), actions, feedback)
    if (v.cardDescription) info.append(el('p', { text: v.cardDescription }))
    if (v.guestContact) info.append(el('p', { text: v.guestContact }))
    const links = el('div', { className: 'visit-actions' })
    if (v.routeUrl?.startsWith('https://')) links.append(guestLink('На карте', v.routeUrl))
    if (v.telegramUrl?.startsWith('https://t.me/')) links.append(guestLink('Открыть в Telegram', v.telegramUrl))
    append(info, links, renderGuestSchedule(v.weeklyHours ?? [], v.dateExceptions ?? [], true))
    content.append(append(el('div', { className: 'visit-intro' }), picture(v), info))
    if (v.todayStaff?.length) {
      const staff = el('section', { className: 'visit-staff' })
      staff.append(el('h2', { text: 'Сегодня в заведении' }))
      for (const person of v.todayStaff) {
        const row = el('article')
        if (person.photoUrl) row.append(safeImage(person.photoUrl, ''))
        const desc = append(el('div'), el('strong', { text: person.displayName }))
        for (const text of [person.roleLabel, person.bio, person.tags?.join(' · ')]) if (text) desc.append(el('p', { text }))
        staff.append(append(row, desc))
      }
      content.append(staff)
    }
    content.append(list)
    menu(list, v, signal)
  } catch (e) {
    if (signal.aborted) return
    const missing = e instanceof Error && e.message === '404'
    content.replaceChildren(el('h1', { text: missing ? 'Заведение недоступно' : 'Нет связи с заведением' }),
      el('p', { text: missing ? 'Проверьте ссылку или выберите другое заведение.' : 'Проверьте подключение и попробуйте ещё раз.' }))
    if (!missing) content.append(action('Повторить', () => location.reload()))
  }
}

export function mountGuestSite(root: HTMLElement, hash: string) {
  const controller = new AbortController()
  root.className = 'visit-site'
  root.replaceChildren()
  document.title = 'Hookah Tootah'
  window.scrollTo(0, 0)
  const match = /^#\/v\/([a-zA-Z0-9_~-]+)$/.exec(hash)
  if (match) void venuePage(root, match[1], controller.signal)
  else if (hash === '#/guest') catalog(root, controller.signal)
  else if (hash === '#/table-guide') guide(root)
  else home(root)
  return () => controller.abort()
}
