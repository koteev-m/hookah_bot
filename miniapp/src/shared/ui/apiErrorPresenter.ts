import { normalizeErrorCode } from '../api/errorMapping'
import { ApiErrorCodes, type ApiErrorInfo } from '../api/types'

export type ApiErrorAction = {
  label: string
  kind?: 'primary' | 'secondary'
  onClick: () => void
}

export type ApiErrorPresentation = {
  title: string
  message: string
  severity: 'info' | 'warn' | 'error'
  actions: ApiErrorAction[]
  debugLine?: string
}

export type ApiErrorScope = 'table' | 'venue' | 'guest-venue' | 'generic'

const noop = () => undefined

function buildDebugLine(error: ApiErrorInfo, isDebug: boolean): string | undefined {
  if (!isDebug) {
    return undefined
  }
  const parts: string[] = []
  const code = error.code ?? normalizeErrorCode(error)
  if (code) {
    parts.push(`code: ${code}`)
  }
  if (Number.isFinite(error.status)) {
    parts.push(`status: ${error.status}`)
  }
  if (error.requestId) {
    parts.push(`requestId: ${error.requestId}`)
  }
  return parts.length ? parts.join(' · ') : undefined
}

export function presentApiError(
  error: ApiErrorInfo,
  opts: { isDebug: boolean; scope?: ApiErrorScope }
): ApiErrorPresentation {
  const code = normalizeErrorCode(error) ?? error.code
  const scope = opts.scope ?? 'generic'
  const actions: ApiErrorAction[] = []
  let title = 'Ошибка'
  let message = 'Попробуйте ещё раз.'
  let severity: ApiErrorPresentation['severity'] = 'error'

  switch (code) {
    case ApiErrorCodes.INITDATA_INVALID:
    case ApiErrorCodes.UNAUTHORIZED:
      title = 'Сессия истекла'
      message = 'Закройте и откройте Mini App заново в Telegram.'
      actions.push({ label: 'Перезапустить', kind: 'primary', onClick: () => window.location.reload() })
      break
    case ApiErrorCodes.NETWORK_ERROR:
      title = 'Нет соединения'
      message = 'Проверьте интернет и повторите.'
      severity = 'warn'
      actions.push({ label: 'Повторить', kind: 'primary', onClick: noop })
      break
    case ApiErrorCodes.DATABASE_UNAVAILABLE:
      title = 'Сервис временно недоступен'
      message = 'Попробуйте чуть позже.'
      severity = 'warn'
      actions.push({ label: 'Повторить', kind: 'primary', onClick: noop })
      break
    case ApiErrorCodes.SERVICE_SUSPENDED:
      title = 'Заведение временно недоступно'
      message = 'Попробуйте позже.'
      severity = 'warn'
      break
    case ApiErrorCodes.FORBIDDEN:
      title = scope === 'venue' ? 'Нет доступа' : 'Доступ запрещён'
      message =
        scope === 'venue'
          ? 'У вас нет доступа к режиму заведения. Обратитесь к администратору.'
          : 'У вас нет доступа к этой операции.'
      severity = 'warn'
      break
    case ApiErrorCodes.VISIT_VERSION_REQUIRED:
      title = 'Обновите Mini App'
      message = 'Закройте Mini App и заново откройте стол перед продолжением.'
      severity = 'warn'
      break
    case ApiErrorCodes.VISIT_GENERATION_CHANGED:
      title = 'Посещение изменилось'
      message = 'Заново откройте стол и проверьте текущую корзину.'
      severity = 'warn'
      break
    case ApiErrorCodes.SUBSCRIPTION_BLOCKED:
      title = 'Заказы временно недоступны'
      message = 'Попробуйте позже.'
      severity = 'warn'
      break
    case ApiErrorCodes.NOT_FOUND:
      if (scope === 'table') {
        title = 'Стол не найден'
        message = 'Обновите QR и попробуйте снова.'
      } else if (scope === 'venue' || scope === 'guest-venue') {
        title = scope === 'guest-venue' ? 'Заведение недоступно' : 'Заведение не найдено'
        message = 'Проверьте ссылку или выберите другое заведение в каталоге.'
      } else {
        title = 'Не найдено'
        message = 'Проверьте данные и попробуйте снова.'
      }
      severity = 'info'
      break
    case ApiErrorCodes.INVALID_INPUT:
      title = 'Проверьте ввод'
      message = error.message?.trim() ? error.message : 'Некорректные данные.'
      severity = 'warn'
      break
    case ApiErrorCodes.ORDER_IDEMPOTENCY_PAYLOAD_MISMATCH:
      if (error.status !== 409) {
        break
      }
      title = 'Корзина изменилась'
      message =
        'Этот ключ отправки уже использован для другого состава заказа. ' +
        'Обновите корзину и отправьте заказ ещё раз.'
      severity = 'warn'
      actions.push({ label: 'Повторить', kind: 'primary', onClick: noop })
      break
    case ApiErrorCodes.ORDER_IDEMPOTENCY_REPLAY_UNVERIFIABLE:
      if (error.status !== 409) {
        break
      }
      title = 'Проверьте активный заказ'
      message =
        'Не удалось безопасно повторить старую отправку. ' +
        'Проверьте активный заказ и отправьте корзину заново только при необходимости.'
      severity = 'warn'
      break
    case ApiErrorCodes.PROMOTION_LIFECYCLE_STALE:
      title = 'Статус акции изменился'
      message = 'Статус акции уже изменился. Обновите список и повторите действие.'
      severity = 'warn'
      break
    case ApiErrorCodes.MENU_ITEM_DELETE_BLOCKED_BY_FIXED_REWARD:
      title = 'Удаление недоступно'
      message =
        'Позицию нельзя удалить: она используется как фиксированный подарок в акции. ' +
        'Сначала замените подарок или измените акцию, затем повторите удаление.'
      severity = 'warn'
      break
    case ApiErrorCodes.VENUE_SCHEDULE_NOT_CONFIGURED:
      title = 'Бронирование недоступно'
      message = 'Заведение пока не настроило график бронирования.'
      severity = 'warn'
      break
    case ApiErrorCodes.VENUE_CLOSED_ON_SELECTED_DATE:
      title = 'Заведение не работает'
      message = error.message?.trim() || 'На выбранную дату заведение не работает. Выберите другую дату.'
      severity = 'warn'
      break
    case ApiErrorCodes.VENUE_BOOKING_OUTSIDE_HOURS:
      title = 'Время недоступно'
      message = error.message?.trim() || 'На выбранное время бронь недоступна. Выберите другое время или дату.'
      severity = 'warn'
      break
    default:
      title = 'Ошибка'
      message = 'Попробуйте ещё раз.'
      severity = 'error'
      break
  }

  return {
    title,
    message,
    severity,
    actions,
    debugLine: buildDebugLine(error, opts.isDebug)
  }
}
