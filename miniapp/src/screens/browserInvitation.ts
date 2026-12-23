import { el } from '../shared/ui/dom'

// The website receives only the code entered by the recipient, never a secret in the URL.
export function browserInvitation(code: string, role: string, expiresAt: string, usable: () => boolean) {
  const section = el('div', { className: 'venue-link-code' })
  const address = location.origin + '/miniapp/web.html#/venue'
  const steps = 'Выберите «У меня есть приглашение». Если аккаунт уже есть, войдите в него и выберите «Принять приглашение» в личном кабинете.'
  const copy = el('button', { className: 'button-small button-secondary', text: 'Скопировать приглашение на сайт' })
  copy.type = 'button'
  const feedback = el('p', { className: 'venue-invite-help' })
  feedback.setAttribute('aria-live', 'polite')
  const invitation = ['Приглашение · ' + role, address, steps, 'Код приглашения · ' + code].join('\n')
  copy.onclick = async () => {
    if (!copy.isConnected || !usable()) return
    if (!(Date.parse(expiresAt) > Date.now())) {
      feedback.textContent = 'Срок приглашения истёк. Создайте новое.'
      copy.disabled = true
      return
    }
    try {
      await navigator.clipboard.writeText(invitation)
      feedback.textContent = 'Приглашение скопировано. Передайте его лично получателю.'
    } catch {
      feedback.textContent = 'Не удалось скопировать автоматически. Скопируйте адрес и код вручную.'
    }
  }
  section.append(el('strong', { text: 'На сайте без Telegram' }),
    el('p', { className: 'venue-invite-help', text: 'Отправьте адрес и код только получателю. ' + steps }),
    el('code', { className: 'venue-link-code-value', text: address }),
    el('strong', { text: 'Код приглашения · ' + code }), copy, feedback)
  return section
}
