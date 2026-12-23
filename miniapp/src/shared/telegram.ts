import { captureDevice, isBrowserEntry } from './api/webDevice'
import { boundTelegramSubject, telegramActor } from './api/sessionBinding'
import { validateTableToken } from './validation/tableToken'

const tableTokenSessionStorageKey = 'hookah_guest_table_token'
const tableTokenLocalStorageKey = 'hookah_guest_table_token'

type TelegramInitDataUnsafe = {
  start_param?: string
  startParam?: string
  user?: {
    id?: number
    first_name?: string
  }
}

type TelegramScanQrPopupParams = {
  text?: string
}

type TelegramScanQrPopupCallback = (scannedText: string) => boolean | void
type TelegramScanQrPopup = (
  params: TelegramScanQrPopupParams,
  callback?: TelegramScanQrPopupCallback
) => void

export type TelegramWebAppLike = {
  isActive?: boolean
  colorScheme?: 'light' | 'dark'
  themeParams?: Partial<Record<'bg_color' | 'secondary_bg_color' | 'text_color' | 'hint_color' | 'button_color' | 'button_text_color', string>>
  initData?: string
  initDataUnsafe?: TelegramInitDataUnsafe
  ready?: () => void
  expand?: () => void
  showScanQrPopup?: TelegramScanQrPopup
  closeScanQrPopup?: () => void
  onEvent?: (event: 'scanQrPopupClosed' | 'themeChanged' | 'activated' | 'deactivated', callback: () => void) => void
  offEvent?: (event: 'scanQrPopupClosed' | 'themeChanged' | 'activated' | 'deactivated', callback: () => void) => void
  sendData?: (data: string) => void
  openLink?: (url: string) => void
  openTelegramLink?: (url: string) => void
  showAlert?: (message: string) => void
  close?: () => void
  BackButton?: {
    isVisible?: boolean
    show?: () => void
    hide?: () => void
    onClick?: (cb: () => void) => void
    offClick?: (cb: () => void) => void
  }
}

export type TelegramContext = {
  // SDK presence only; also true in an ordinary browser that loads Telegram's script.
  isTelegram: boolean
  // Raw launch data for the authenticated Mini App flow, not proof of authorization.
  // Keyboard-button/inline launches can have empty data and still expose SDK capabilities.
  hasTelegramLaunchData: boolean
  initData: string | null
  tableToken: string | null
  tableSessionId: number | null
  tableTokenStatus: 'missing' | 'invalid' | 'valid'
  tableTokenAutoResolve: boolean
  tableTokenFromUrl: boolean
  unboundBotTableButton: boolean
  startParam: string | null
  // Historical screen API. This is the internal actor once the server resolves a launch.
  telegramUserId: number | null
  telegramSubject?: number | null
  webApp: TelegramWebAppLike | null
}

type TelegramWindow = Window & {
  Telegram?: {
    WebApp?: TelegramWebAppLike
  }
}

function getWebApp(): TelegramWebAppLike | null {
  if (typeof window === 'undefined') {
    return null
  }
  return (window as TelegramWindow).Telegram?.WebApp ?? null
}

export function getTelegramQrScanner(webApp: TelegramWebAppLike | null): TelegramScanQrPopup | null {
  const scanner = webApp?.showScanQrPopup
  if (!webApp || typeof scanner !== 'function') {
    return null
  }
  return (params, callback) => {
    scanner.call(webApp, params, callback)
  }
}

function getSearchParams(): URLSearchParams | null {
  if (typeof window === 'undefined') {
    return null
  }
  return new URLSearchParams(window.location.search)
}

function setSessionStorageToken(token: string): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.sessionStorage.setItem(tableTokenSessionStorageKey, token)
  } catch {
    // ignore session storage errors
  }
}

function setLocalStorageToken(token: string): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(tableTokenLocalStorageKey, token)
  } catch {
    // ignore local storage errors
  }
}

export function rememberTableToken(token: string): void {
  const validation = validateTableToken(token)
  if (!validation.ok) {
    return
  }
  setSessionStorageToken(validation.value)
  setLocalStorageToken(validation.value)
}

function removeStoredToken(storage: Storage, key: string, token: string | null): void {
  const stored = storage.getItem(key)
  if (token && stored !== token) {
    return
  }
  storage.removeItem(key)
}

export function forgetTableToken(token?: string | null): void {
  if (typeof window === 'undefined') {
    return
  }
  const validation = token ? validateTableToken(token) : null
  const normalizedToken = validation?.ok ? validation.value : null
  try {
    removeStoredToken(window.sessionStorage, tableTokenSessionStorageKey, normalizedToken)
  } catch {
    // ignore session storage errors
  }
  try {
    removeStoredToken(window.localStorage, tableTokenLocalStorageKey, normalizedToken)
  } catch {
    // ignore local storage errors
  }
}

function normalizeNonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null
  }
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function getQueryParam(params: URLSearchParams | null, key: string): string | null {
  if (!params) {
    return null
  }
  const value = params.get(key)
  return value ? value : null
}

function parsePositiveNumber(value: string | null | undefined): number | null {
  const normalized = normalizeNonEmpty(value)
  if (!normalized || !/^\d+$/.test(normalized)) {
    return null
  }
  const parsed = Number(normalized)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function parseTelegramUserIdFromInitData(initData: string | null): number | null {
  if (!initData) {
    return null
  }
  try {
    const rawUser = new URLSearchParams(initData).get('user')
    if (!rawUser) {
      return null
    }
    const parsed = JSON.parse(rawUser) as { id?: unknown }
    const rawId = parsed.id
    const userId = typeof rawId === 'number' ? rawId : typeof rawId === 'string' ? Number(rawId) : null
    return userId !== null && Number.isSafeInteger(userId) && userId > 0 ? userId : null
  } catch {
    return null
  }
}

// A launch can change before the WebView updates initDataUnsafe.user.
// This only guards stale UI work. Access is decided by the server.
export function captureTelegramAccount() {
  if (isBrowserEntry()) return captureDevice()
  const { telegramSubject, initData, webApp } = getTelegramContext()
  const launchId = parseTelegramUserIdFromInitData(initData)
  const hashOnly = !!initData && !webApp?.initData && launchId !== null
  return () => {
    const current = getTelegramContext()
    if (launchId !== null && launchId !== telegramSubject) return false
    if (current.telegramSubject !== telegramSubject) return false
    // Navigation consumes #tgWebAppData once. Only a still-bound session can replace it.
    return current.initData === initData || (hashOnly && !current.initData && boundTelegramSubject() === launchId)
  }
}

export function getTelegramContext(): TelegramContext {
  if (isBrowserEntry()) return {
    isTelegram: false, hasTelegramLaunchData: false, webApp: null, initData: null, telegramUserId: null,
    tableToken: null, tableSessionId: null, tableTokenStatus: 'missing', tableTokenAutoResolve: false,
    tableTokenFromUrl: false, unboundBotTableButton: false, startParam: null
  }
  const webApp = getWebApp()
  const params = getSearchParams()
  const initDataFromWebApp = webApp?.initData ? webApp.initData : null
  const initData =
    initDataFromWebApp ??
    (() => {
      if (typeof window === 'undefined') {
        return null
      }
      const rawHash = window.location.hash ?? ''
      const hash = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash
      if (!hash) {
        return null
      }
      const tgWebAppData = new URLSearchParams(hash).get('tgWebAppData')
      if (!tgWebAppData) {
        return null
      }
      // URLSearchParams already decoded the outer launch field. Preserve the signed
      // inner query, including escaped separators inside Telegram user details.
      if (tgWebAppData.includes('=')) return tgWebAppData
      try {
        return decodeURIComponent(tgWebAppData)
      } catch {
        return null
      }
    })()
  // A mode switch or completed visit restores server state. Telegram still exposes
  // the webview's original QR payload, while an explicit new launch URL wins below.
  const sdkLaunch = getQueryParam(params, 'visit') === 'restore' ? undefined : webApp?.initDataUnsafe
  const startParamCandidates: Array<{ value: string | null | undefined; source: string }> = [
    { value: getQueryParam(params, 'tableToken'), source: 'query_tableToken' },
    { value: getQueryParam(params, 'table_token'), source: 'query_table_token' },
    { value: getQueryParam(params, 'tgWebAppStartParam'), source: 'query_tgWebAppStartParam' },
    { value: getQueryParam(params, 'startapp'), source: 'query_startapp' },
    { value: getQueryParam(params, 'start_param'), source: 'query_start_param' },
    { value: sdkLaunch?.start_param, source: 'initDataUnsafe_start_param' },
    { value: sdkLaunch?.startParam, source: 'initDataUnsafe_startParam' }
  ]
  const selectedStartParam = startParamCandidates.find(candidate => normalizeNonEmpty(candidate.value))
  const startParamSource = selectedStartParam?.source ?? null
  const startParam = normalizeNonEmpty(selectedStartParam?.value)
  const screen = normalizeNonEmpty(getQueryParam(params, 'screen'))
  const hasExplicitStartSignal =
    startParamSource !== null &&
    startParamSource !== 'query_tableToken' &&
    startParamSource !== 'query_table_token'
  const isVenuePayload = startParam?.startsWith('venue_') === true && startParam.length <= 19
  const tableTokenAutoResolve = !isVenuePayload && Boolean(startParam) && (screen === 'menu' || hasExplicitStartSignal)
  let tableToken: string | null = null
  let tableTokenStatus: TelegramContext['tableTokenStatus'] = 'missing'
  if (!startParam || isVenuePayload) {
    tableTokenStatus = 'missing'
  } else {
    const validation = validateTableToken(startParam)
    if (!validation.ok) {
      tableTokenStatus = 'invalid'
    } else {
      tableTokenStatus = 'valid'
      tableToken = validation.value
    }
  }
  const tableSessionId =
    parsePositiveNumber(getQueryParam(params, 'tableSessionId')) ??
    parsePositiveNumber(getQueryParam(params, 'table_session_id'))
  const rawUserId = webApp?.initDataUnsafe?.user?.id
  const telegramSubject =
    typeof rawUserId === 'number' && rawUserId > 0 ? rawUserId : initData ? parseTelegramUserIdFromInitData(initData) : boundTelegramSubject()
  const telegramUserId = telegramActor(telegramSubject)
  return {
    isTelegram: Boolean(webApp),
    hasTelegramLaunchData: normalizeNonEmpty(initData) !== null,
    initData,
    tableToken,
    tableSessionId,
    tableTokenStatus,
    tableTokenAutoResolve,
    tableTokenFromUrl: startParamSource?.startsWith('query_') === true,
    unboundBotTableButton: tableSessionId === null && startParamSource === 'query_tableToken' &&
      getQueryParam(params, 'mode') === 'guest' && screen === 'menu',
    startParam,
    telegramUserId,
    telegramSubject,
    webApp
  }
}

export function getTelegramInitData(): string | null {
  return getTelegramContext().initData
}
