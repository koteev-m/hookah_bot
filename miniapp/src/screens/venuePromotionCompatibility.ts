import { requestApi, type RequestDependencies } from '../shared/api/request'
import { append, el } from '../shared/ui/dom'
import './venuePromotionCompatibility.css'

type Policy = { mode: 'LEGACY' | 'EXCLUSIVE' | 'COMBINED', revision: string }
const labels = {
  LEGACY: 'Прежние правила',
  EXCLUSIVE: 'Скидка или подарок',
  COMBINED: 'Скидка и подарок'
}

export function mountPromotionCompatibility(
  before: HTMLElement, backendUrl: string, venueId: number, owner: boolean, deps: RequestDependencies
) {
  const path = `/api/venue/${venueId}/promotions/compatibility`
  const controller = new AbortController()
  const panel = el('details', { className: 'card promotion-policy' })
  const body = el('div')
  const summary = el('summary', { text: 'Скидки и подарки' })
  const status = el('p', { className: 'venue-dashboard-subtitle' })
  status.setAttribute('role', 'status')
  append(panel, summary, status, body)
  before.before(panel)

  function render(policy: Policy) {
    const mode = policy.mode
    const current = el('strong', { text: `Сейчас · ${labels[mode]}` })
    const rules = el('p', {
      text: mode === 'LEGACY'
        ? 'Пока действуют прежние правила акций. Новый расчёт включается только владельцем.'
        : 'На каждую позицию действует одна максимальная автоматическая скидка. На отправку — до одного подарка.'
    })
    const description = el('p')
    const example = el('p', { className: 'promotion-policy-example' })
    const explain = (combine: boolean) => {
      description.textContent = combine
        ? 'Гость получает и скидку, и подарок, если за позицию остаётся что-то заплатить.'
        : 'Выгодный подарок заменяет скидку на ту же позицию. Если гость откажется, скидка вернётся.'
      example.textContent = `Кальян за 1 000 ₽ со скидкой 20% и чай в подарок. С чаем — ${combine ? '800' : '1 000'} ₽, без чая — 800 ₽.`
    }
    body.replaceChildren(current, rules)
    if (!owner) {
      if (mode !== 'LEGACY') {
        explain(mode === 'COMBINED')
        append(body, description, example)
      }
      body.append(el('p', { text: 'Изменить правила может только владелец.' }))
      return
    }
    const label = el('label', { text: 'Для новых отправок гостей' })
    const select = el('select')
    select.append(new Option(labels.EXCLUSIVE, 'EXCLUSIVE'), new Option(labels.COMBINED, 'COMBINED'))
    select.value = mode === 'COMBINED' ? mode : 'EXCLUSIVE'
    label.append(select)
    const save = el('button', { text: 'Подтвердить правила' })
    save.type = 'button'
    const update = () => {
      explain(select.value === 'COMBINED')
      save.disabled = select.value === mode
    }
    select.onchange = () => {
      status.textContent = select.value === mode ? '' : 'Изменения ещё не сохранены'
      update()
    }
    update()
    save.onclick = () => {
      save.disabled = select.disabled = true
      void sync({ mode: select.value as Policy['mode'], revision: policy.revision })
    }
    append(body, label, description, example, el('p', {
      className: 'venue-dashboard-subtitle',
      text: 'Уже отправленные позиции, ручные скидки и награды лояльности не изменятся.'
    }), save)
  }

  async function sync(change?: Policy) {
    status.textContent = change ? 'Сохраняем…' : 'Загружаем правила…'
    const result = await requestApi<Policy>(backendUrl, path, {
      signal: controller.signal, cache: 'no-store',
      ...(change && { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) })
    }, deps)
    if (controller.signal.aborted) return
    if (result.ok && result.data?.revision && Object.hasOwn(labels, result.data.mode) &&
      (!change || change.mode === result.data.mode)) {
      status.textContent = change ? 'Правила сохранены' : ''
      render(result.data)
      return
    }
    status.textContent = !result.ok && result.error.status === 409
      ? 'Правила уже изменились. Загрузите актуальную версию перед подтверждением.'
      : change ? 'Сохранение не подтверждено. Проверьте действующие правила.' : 'Не удалось загрузить правила.'
    const reload = el('button', { className: 'button-secondary', text: 'Обновить правила' })
    reload.onclick = () => {
      reload.disabled = true
      void sync()
    }
    body.replaceChildren(reload)
  }

  panel.ontoggle = () => {
    if (panel.open && !body.childElementCount && !status.textContent) void sync()
  }
  return () => {
    controller.abort()
    panel.remove()
  }
}
