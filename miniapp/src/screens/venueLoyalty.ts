import { clearSession, getAccessToken } from '../shared/api/auth'
import { requestApi } from '../shared/api/request'
import { getTelegramContext } from '../shared/telegram'
import { append, el } from '../shared/ui/dom'
import { loyaltyAmount } from '../shared/ui/loyaltyAmount'
import './venueLoyalty.css'

type Program = {
  id: number
  status: string
  nthValue: number
  earnTargets: string[]
  rewardTargets: string[]
  earnedFromPayments: number
  available: number
  reserved: number
  issued: number
  expenses: { currency: string | null; amountMinor: number; count: number }[]
}

const states: Record<string, string> = {
  ACTIVE: 'Действует', DRAFT: 'Черновик', PAUSED: 'На паузе', ARCHIVED: 'В архиве'
}

const note = (text: string) => el('p', { className: 'status', text })

function programCard(program: Program) {
  const card = el('section', { className: 'card venue-loyalty-program' })
  append(card,
    el('strong', { text: `Программа №${program.id} · ${states[program.status] ?? 'Статус неизвестен'}` }),
    el('h3', { text: `Каждый ${program.nthValue}-й кальян бесплатно` }))
  if (program.status !== 'ACTIVE') card.append(note(program.status === 'DRAFT'
    ? 'Условия ещё не действуют.'
    : 'Накопления сохранены. Использовать награду сейчас нельзя.'))
  for (const [label, targets] of [['Для накопления', program.earnTargets], ['В награду', program.rewardTargets]] as const) {
    card.append(append(el('p'), el('strong', { text: label }), document.createTextNode(` · ${targets.join(', ') || 'Список не задан'}`)))
  }
  const stats = el('dl', { className: 'venue-loyalty-stats' })
  for (const [label, value] of [
    ['Заработано по оплатам', program.earnedFromPayments], ['Доступно гостям', program.available],
    ['В резерве', program.reserved], ['Выдано', program.issued]
  ] as const) {
    stats.append(append(el('div'), el('dt', { text: label }), el('dd', { text: String(value ?? '—') })))
  }
  append(card, stats,
    note('За всё время с учётом исправлений. В остатках возможны прежние награды. Резерв сохраняет скидку до подтверждения выдачи. Показатели не суммируются.'),
    el('h4', { text: 'Компенсации за счёт заведения' }))
  if (!program.expenses.length) card.append(note('Подтверждённых расходов нет.'))
  for (const expense of program.expenses) {
    const amount = loyaltyAmount(expense.amountMinor, expense.currency)
    card.append(el('strong', { text: `${amount} · выдач — ${expense.count}` }))
  }
  card.append(note('По скидке при выдаче, без снятых расходов. Денежные поступления и счёт гостя не меняются.'))
  return card
}

export function renderVenueLoyalty(
  root: HTMLElement, backendUrl: string, isDebug: boolean, venueId: number, userId: number | null
) {
  const { telegramUserId: actor, webApp } = getTelegramContext()
  let active: AbortController | undefined
  let suspended = document.hidden
  const wrapper = el('div', { className: 'venue-settings venue-loyalty' })
  const refresh = el('button', { className: 'button-secondary button-small', text: 'Обновить' })
  const status = note('')
  status.setAttribute('role', 'status')
  const list = el('div', { className: 'venue-settings' })
  append(wrapper, append(el('div', { className: 'venue-loyalty-heading' }), el('h2', { text: 'Лояльность' }), refresh),
    status, list)
  root.replaceChildren(wrapper)
  function checkActor() {
    if (userId && (actor == null || actor === userId) && getTelegramContext().telegramUserId === actor) return true
    dispose()
    wrapper.replaceChildren(note('Аккаунт изменился. Откройте кабинет заново.'))
    return false
  }
  const load = async () => {
    if (suspended || !checkActor()) return
    active?.abort()
    const controller = new AbortController()
    active = controller
    refresh.disabled = true
    list.replaceChildren()
    status.hidden = false
    status.textContent = 'Загружаем программы…'
    const result = await requestApi<{ venueId: number; programs: Program[] }>(
      backendUrl, `/api/venue/${venueId}/loyalty`, { signal: controller.signal, cache: 'no-store' }, { isDebug, clearSession, getAccessToken })
    if (controller.signal.aborted || !checkActor()) return
    active = undefined
    refresh.disabled = false
    if (!result.ok || result.data?.venueId !== venueId || !Array.isArray(result.data.programs) ||
      !result.data.programs.every(p => p && Array.isArray(p.earnTargets) && Array.isArray(p.rewardTargets) &&
        Array.isArray(p.expenses) && p.expenses.every(expense => expense != null))) {
      status.textContent = !result.ok && result.error.status === 403
        ? 'Сводка доступна владельцу и управляющему. Проверьте выбранное заведение.'
        : 'Не удалось получить сводку. Обновите данные.'
      return
    }
    if (!result.data.programs.length) {
      status.textContent = 'Программ пока нет. Настроить программу можно в разделе «Лояльность» бота.'
      return
    }
    status.hidden = true
    list.append(...result.data.programs.map(programCard),
      append(el('section', { className: 'card venue-loyalty-program' }),
        el('h3', { text: 'Как начисляется прогресс' }),
        el('p', { text: 'После выдачи и полной подтверждённой оплаты конкретного счёта. Частичной оплаты недостаточно. Другие счета могут оставаться открытыми.' }),
        note('Покупка учитывается у конкретного гостя. Общий счёт не распределяет прогресс между всеми за столом. Бесплатный кальян не участвует в накоплении.'),
        note('Начатые циклы и награды сохраняют свои условия. За визит гость может использовать одну награду программы. Начисления и исправления видны в соответствующем заказе.')))
  }
  function pause() {
    suspended = true
    active?.abort()
    active = undefined
    list.replaceChildren()
    status.hidden = true
    refresh.disabled = true
  }
  function resume() {
    if (!suspended || document.hidden) return
    suspended = false
    void load()
  }
  const visibility = () => document.hidden ? pause() : resume()
  function dispose() {
    pause()
    refresh.removeEventListener('click', load)
    document.removeEventListener('visibilitychange', visibility)
    webApp?.offEvent?.('activated', resume)
    webApp?.offEvent?.('deactivated', pause)
  }
  refresh.addEventListener('click', load)
  document.addEventListener('visibilitychange', visibility)
  webApp?.onEvent?.('activated', resume)
  webApp?.onEvent?.('deactivated', pause)
  void load()
  return dispose
}
