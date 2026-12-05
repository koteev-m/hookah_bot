// Runs against the real Ktor listener and disposable PostgreSQL in VenueAvailabilityUxPostgresTest.
const { chromium, expect } = require('@playwright/test')
const { createHmac, randomUUID } = require('node:crypto')

const origin = 'http://127.0.0.1:' + process.argv[2]
const unavailable = /^Доступность для гостей: Недоступно$/
const available = /^Доступность для гостей: Доступно$/
const published = /^Публикация: Опубликовано$/
const commercial = /Статус подписки:|Подписка заблокирована|Оплачено до:|₽/
const payment = /Оплатить|Перейти к оплате|Возобновить подписку|Снять блокировку подписки|Получить ссылку/
const fixtureOwner = 8101

function signedLaunch(id) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id, first_name: 'Fixture' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:billing-access-fixture').digest()
  const data = Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n')
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(data).digest('hex') }).toString()
}

async function withRole(browser, id, test) {
  const context = await browser.newContext()
  try {
    await context.route(url => url.origin !== origin, route => route.abort())
    await context.addInitScript(({ initData, id }) => {
      window.Telegram = { WebApp: { initData, initDataUnsafe: { user: { id } }, ready() {}, expand() {} } }
    }, { initData: signedLaunch(id), id })
    const page = await context.newPage()
    await test(page)
  } finally {
    await context.close()
  }
}

const venueUrl = (id, screen) => `${origin}/miniapp/?mode=venue&venueId=${id}#/${screen}`

async function run() {
  const browser = await chromium.launch()
  try {
    await withRole(browser, fixtureOwner, async page => {
      for (const id of [101, 102, 103]) {
        await page.goto(venueUrl(id, 'dashboard'))
        await expect(page.locator('.venue-header .app-subtitle')).toHaveText(/Опубликовано$/)
        await expect(page.getByText(available).first()).toBeVisible()
      }
      for (const id of [104, 106, 107, 108]) {
        await page.goto(venueUrl(id, 'dashboard'))
        await expect(page.getByText(unavailable).first()).toBeVisible()
      }
      await page.goto(venueUrl(105, 'dashboard'))
      await expect(page.locator('.venue-header .app-subtitle')).toHaveText(/Опубликовано$/)
      await expect(page.getByText('Доступность для гостей: Не подтверждена', { exact: true })).toBeVisible()
      await page.goto(venueUrl(104, 'subscription'))
      await expect(page.getByText(published).first()).toBeVisible()
      await expect(page.getByText(unavailable).first()).toBeVisible()
      await expect(page.getByText(/Причина: Подписка заблокирована платформой/)).toBeVisible()
      await expect(page.getByText(/Обратитесь в поддержку/).first()).toBeVisible()
      await expect(page.getByText(/Статус подписки:/).first()).toBeVisible()
      await expect(page.getByRole('link', { name: 'Открыть поддержку' })).toBeVisible()
    })

    for (const id of [8103, 8104]) {
      await withRole(browser, id, async page => {
        await page.goto(venueUrl(104, 'dashboard'))
        await expect(page.getByText(unavailable).first()).toBeVisible()
        await expect(page.getByText(/Обратитесь к владельцу заведения/).first()).toBeVisible()
        await expect(page.getByText(commercial)).toHaveCount(0)
        await expect(page.getByRole('button', { name: payment })).toHaveCount(0)
      })
    }

    await withRole(browser, 8105, async page => {
      await page.goto(`${origin}/miniapp/?mode=platform#/venue/104`)
      await expect(page.getByText(published).first()).toBeVisible()
      await expect(page.getByText(unavailable).first()).toBeVisible()
      await expect(page.getByText(/Причина: Подписка заблокирована платформой/).first()).toBeVisible()
      await expect(page.getByText('Счета и оплата', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Снять блокировку подписки' })).toBeEnabled()
      await expect(page.getByText('Платный период с: 01.09.2026', { exact: true })).toBeVisible()
      await expect(page.getByText(/Текущий счёт к оплате: #\d+ · Просрочен/)).toBeVisible()
      await page.locator('summary').filter({ hasText: /Счёт #\d+ · Просрочен/ }).click()
      await expect(page.getByText('Срок оплаты: 10.09.2026', { exact: true })).toBeVisible()
      await page.goto(`${origin}/miniapp/?mode=platform#/venue/108`)
      await expect(page.getByText('Публикация: Скрыто', { exact: true })).toBeVisible()
      await expect(page.getByText(/Для восстановления используйте «Снять блокировку подписки»/)).toBeVisible()
    })

    await withRole(browser, 8102, async page => {
      await page.goto(`${origin}/miniapp/?mode=guest#/venue/104`)
      await expect(page.getByText(/^(Заведение (временно )?недоступно|Заказы временно недоступны)$/).first()).toBeVisible()
      await expect(page.getByText(commercial)).toHaveCount(0)
      await expect(page.getByRole('button', { name: payment })).toHaveCount(0)
    })
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
