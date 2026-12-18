import { getExplicitVenueBrowsePayload } from './shared/state/venueBrowseContext'
import './style.css'
import './theme.css'
import { bindAppTheme } from './shared/ui/appTheme'
import { mountHomeApp } from './screens/homeApp'
import { mountPlatformApp } from './screens/platformApp'
import { mountVenueApp } from './screens/venueApp'
import { getBackendBaseUrl } from './shared/api/backend'
import { mountAuthGate } from './shared/authGate'
import { getTelegramContext } from './shared/telegram'

bindAppTheme(document.documentElement)

const root = document.querySelector<HTMLDivElement>('#app')
const backendUrl = getBackendBaseUrl()
const searchParams = new URLSearchParams(window.location.search)
const mode = searchParams.get('mode')
const screen = searchParams.get('screen')
const venueEntry = mode === 'venue' && screen !== 'catalog' || searchParams.get('entry') === 'venue'
let dispose: (() => void) | null = null

const telegramContext = getTelegramContext()
try {
  telegramContext.webApp?.ready?.()
} catch {
  // ignore WebApp readiness errors
}
try {
  telegramContext.webApp?.expand?.()
} catch {
  // ignore WebApp expand errors
}

if (!mode || !['guest', 'venue', 'platform'].includes(mode) ||
    getExplicitVenueBrowsePayload() !== null || (mode !== 'guest' && telegramContext.tableTokenAutoResolve)) {
  dispose = mountAuthGate({
    root,
    scope: venueEntry && !telegramContext.tableTokenAutoResolve && getExplicitVenueBrowsePayload() === null ? 'venue' : 'general',
    onReady: () => {
      dispose?.()
      dispose = mountHomeApp({ root, backendUrl })
    }
  })
} else if (mode === 'platform') {
  dispose = mountAuthGate({
    root,
    onReady: () => {
      dispose?.()
      dispose = mountPlatformApp({ root, backendUrl })
    }
  })
} else if (mode === 'venue' && screen !== 'catalog') {
  dispose = mountAuthGate({
    root,
    scope: 'venue',
    onReady: () => {
      dispose?.()
      dispose = mountVenueApp({ root, backendUrl })
    }
  })
} else {
  dispose = mountAuthGate({
    root,
    onReady: () => {
      dispose?.()
      dispose = mountHomeApp({ root, backendUrl, directGuest: true })
    }
  })
}
