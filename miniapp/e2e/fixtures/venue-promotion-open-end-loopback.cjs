// Runs against the actual Netty listener and PostgreSQL in VenuePromotionOpenEndPostgresTest.
const { chromium, expect } = require('@playwright/test')
const { createHmac, randomUUID } = require('node:crypto')

const [port, phase, start, end, future] = process.argv.slice(2)
const origin = 'http://127.0.0.1:' + port
const venuePath = origin + '/miniapp/?mode=venue&venueId=101#/promotions'
const guestPath = venueId => origin + '/miniapp/?mode=guest#/venue/' + venueId

async function openWebView(browser, userId) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id: userId, first_name: 'Fixture' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:promotion-fixture').digest()
  const data = Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n')
  const initData = new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(data).digest('hex') }).toString()
  const context = await browser.newContext()
  await context.route(url => url.origin !== origin, route => route.abort())
  await context.addInitScript(({ initData, userId }) => {
    window.Telegram = { WebApp: { initData, initDataUnsafe: { user: { id: userId } }, ready() {}, expand() {} } }
  }, { initData, userId })
  return context.newPage()
}

async function run() {
  const browser = await chromium.launch()
  try {
    const owner = await openWebView(browser, 8101)
    const guest = await openWebView(browser, 8102)
    await owner.goto(venuePath)
    await expect(owner.getByRole('heading', { name: 'Акции', exact: true })).toBeVisible()
    const form = owner.locator('.venue-promotion-form')
    const mode = form.getByLabel('Срок действия')
    const endInput = form.getByLabel('Окончание', { exact: true })
    const card = title => owner.locator('.venue-promotion-card').filter({
      has: owner.getByRole('heading', { name: title, exact: true })
    })
    const guestCard = title => guest.locator('.guest-venue-promotion').filter({
      has: guest.getByRole('heading', { name: title, exact: true })
    })
    const openGuest = async venueId => {
      await guest.goto(guestPath(venueId))
      await expect(guest.getByText(venueId === 101 ? 'Promotion fixture' : 'Other fixture', { exact: true }).first()).toBeVisible()
    }
    const activate = async title => {
      await card(title).getByRole('button', { name: 'Опубликовать' }).click()
      await expect(owner.getByText('Акция опубликована.')).toBeVisible()
    }

    async function create(title, startsAt, endsAt) {
      await owner.getByRole('button', { name: 'Создать акцию' }).click()
      await form.getByLabel('Название акции', { exact: true }).fill(title)
      await form.getByLabel('Описание', { exact: true }).fill('Описание акции для гостей.')
      await form.getByLabel('Начало', { exact: true }).fill(startsAt)
      if (endsAt === null) {
        await mode.selectOption({ label: 'Без даты окончания' })
        await expect(endInput).toBeHidden()
      } else {
        await endInput.fill(endsAt)
      }
      await form.getByRole('button', { name: 'Сохранить черновик' }).click()
      await expect(owner.getByText('Черновик акции создан.')).toBeVisible()
      await expect(form).toBeHidden()
    }

    const policy = owner.locator('.promotion-policy')
    await policy.locator('summary').click()
    const choice = policy.getByRole('combobox')
    const confirm = policy.getByRole('button', { name: 'Подтвердить правила' })
    if (phase === 'create') {
      await expect(policy).toContainText('Сейчас · Прежние правила')
      await expect(choice).toHaveValue('EXCLUSIVE')
      await confirm.click()
      await expect(policy).toContainText('Сейчас · Скидка или подарок')
      await choice.selectOption('COMBINED')
      await confirm.click()
    }
    await expect(policy).toContainText('Сейчас · Скидка и подарок')
    await expect(confirm).toBeDisabled()
    await policy.locator('summary').click()
    if (phase === 'create') {
      await create('Акция из Mini App', start, null)
      await openGuest(101)
      await expect(guestCard('Акция из Mini App')).toHaveCount(0)
      await activate('Акция из Mini App')
      await create('Срочная акция', start, end)
      await activate('Срочная акция')
      await create('Будущая бессрочная акция', future, null)
      await activate('Будущая бессрочная акция')
      await expect(card('Будущая бессрочная акция')).toContainText('Запланирована')
      await openGuest(101)
      await expect(guestCard('Акция из Mini App')).toContainText('Действует с')
      await expect(guestCard('Акция из Mini App')).not.toContainText(/\sпо\s|Действует до/)
      await expect(guestCard('Срочная акция')).toContainText(/\sпо\s/)
      await expect(guestCard('Будущая бессрочная акция')).toHaveCount(0)
      await openGuest(102)
      await expect(guest.locator('.guest-venue-promotion')).toHaveCount(0)

      const edited = card('Акция из Mini App')
      await edited.getByRole('button', { name: 'Редактировать' }).click()
      await expect(mode).toHaveValue('open')
      await mode.selectOption({ label: 'С датой окончания' })
      await endInput.fill(end)
      await mode.selectOption({ label: 'Без даты окончания' })
      await mode.selectOption({ label: 'С датой окончания' })
      await expect(endInput).toHaveValue(end)
      await form.getByRole('button', { name: 'Сохранить изменения' }).click()
      await expect(edited).not.toContainText('без даты окончания')
      await edited.getByRole('button', { name: 'Редактировать' }).click()
      await expect(endInput).toHaveValue(end)
      await mode.selectOption({ label: 'Без даты окончания' })
      await form.getByRole('button', { name: 'Сохранить изменения' }).click()
      await expect(edited).toContainText('без даты окончания')
      const precise = card('Акция с точным временем')
      await precise.getByRole('button', { name: 'Редактировать' }).click()
      await mode.selectOption({ label: 'Без даты окончания' })
      await form.getByRole('button', { name: 'Сохранить изменения' }).click()
      await expect(precise).toContainText('без даты окончания')
    } else if (phase === 'verify-telegram') {
      await expect(card('Акция из Telegram')).toContainText('без даты окончания')
      await openGuest(101)
      await expect(guestCard('Акция из Telegram')).toContainText('Действует с')
      await expect(guestCard('Акция из Mini App')).toHaveCount(0)
      await card('Акция из Telegram').getByRole('button', { name: 'Приостановить' }).click()
      await expect(owner.getByText('Акция приостановлена.')).toBeVisible()
      await openGuest(101)
      await expect(guestCard('Акция из Telegram')).toHaveCount(0)
      await expect(guestCard('Срочная акция')).toBeVisible()
    } else {
      throw new Error('Unknown phase ' + phase)
    }
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
