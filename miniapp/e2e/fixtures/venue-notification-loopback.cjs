// Runs against the actual Netty listener and PostgreSQL fixture in VenueNotificationParityPostgresTest.
const { chromium, expect } = require('@playwright/test')
const { createHmac, randomUUID } = require('node:crypto')

const origin = 'http://127.0.0.1:' + process.argv[2]
const phase = process.argv[3]
const owner = 8101
const audioPreference = { enabled: false, volume: 0.27 }
const signedLaunch = userId => {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id: userId, first_name: 'Fixture' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:notification-fixture').digest()
  const data = Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n')
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(data).digest('hex') }).toString()
}

async function run() {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext()
    await context.route(url => url.origin !== origin, route => route.abort())
    await context.addInitScript(({ initData, owner, audioPreference }) => {
      window.Telegram = { WebApp: { initData, initDataUnsafe: { user: { id: owner } }, ready() {}, expand() {} } }
      const key = 'hookah:venue-audio:v1:' + JSON.stringify([location.origin, owner])
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(audioPreference))
    }, { initData: signedLaunch(owner), owner, audioPreference })
    const page = await context.newPage()
    const path = venue => `${origin}/miniapp/?mode=venue&venueId=${venue}#/settings`
    const link = page.getByRole('link', { name: 'Настроить доставку', exact: true })
    const orders = page.getByRole('checkbox', { name: /Заказы и дозаказы/ })
    const staff = page.getByRole('checkbox', { name: /Вызовы персонала и запросы счёта/ })
    const cancels = page.getByRole('checkbox', { name: /Отмены бронирований/ })

    await page.goto(path(101))
    await expect(link).toHaveCount(1)
    await link.click()
    await expect(orders).toBeVisible()
    await expect(page.getByText(/Звук.*устройства/)).toBeVisible()
    if (phase === 'verify-bot') {
      await expect(orders).toBeChecked()
      await expect(staff).not.toBeChecked()
      await expect(cancels).not.toBeChecked()
      return
    }

    await expect(orders).toBeChecked()
    await expect(staff).toBeChecked()
    await expect(cancels).toBeChecked()
    const orderWrite = page.waitForResponse(response =>
      response.url().endsWith('/notification-settings/orders') && response.request().method() === 'PUT' && response.ok()
    )
    await orders.uncheck()
    await orderWrite
    await expect(staff).toBeEnabled()
    let committed = false
    // Only the browser-facing response is lost. The PUT still goes through Ktor and commits to PostgreSQL.
    await page.route('**/notification-settings/cancellations', async route => {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      committed = true
      await route.abort()
    }, { times: 1 })
    await cancels.uncheck()
    await expect(page.getByText(/Не удалось подтвердить сохранение/)).toBeVisible()
    expect(committed).toBe(true)
    await page.getByRole('button', { name: /Загрузить настройки снова/ }).click()
    await expect(cancels).toBeVisible()
    await expect(cancels).not.toBeChecked()
    await expect(orders).not.toBeChecked()
    await expect(staff).toBeChecked()
    expect(await page.evaluate(owner => {
      const key = 'hookah:venue-audio:v1:' + JSON.stringify([location.origin, owner])
      return JSON.parse(localStorage.getItem(key))
    }, owner)).toEqual(audioPreference)
    await page.goto(path(102))
    await expect(link).toHaveCount(1)
    await link.click()
    await expect(orders).toBeChecked()
    await expect(staff).toBeChecked()
    await expect(cancels).toBeChecked()
    await page.goto(path(101) + '/notifications')
    await expect(cancels).toBeVisible()
    await expect(cancels).not.toBeChecked()
    await expect(orders).not.toBeChecked()
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
