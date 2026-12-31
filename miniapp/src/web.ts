import './style.css'
import './web.css'
import { completeRedirect } from './screens/unifiedAccount'
import { enableBrowserEntry } from './shared/api/webDevice'
import { workTarget } from './screens/venueStart'
import { mountWebAccess } from './screens/webAccess'
import { bindAppTheme } from './shared/ui/appTheme'
import { mountGuestSite } from './screens/webGuest'
import { guestDestination } from './screens/webBookings'
import { getBackendBaseUrl } from './shared/api/backend'

enableBrowserEntry()
bindAppTheme(document.documentElement, null)
getBackendBaseUrl() // Same secure-origin requirement as the Mini App.

const root = document.querySelector<HTMLElement>('#app')!
let closePublic: (() => void) | undefined
let access: ReturnType<typeof mountWebAccess> | undefined
function render() {
  const hash = location.hash
  if (access?.working()) return
  closePublic?.()
  closePublic = undefined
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
  const destination = guestDestination(hash)
  if (destination) access = mountWebAccess(root, false, undefined, undefined, destination)
  else closePublic = mountGuestSite(root, hash)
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
