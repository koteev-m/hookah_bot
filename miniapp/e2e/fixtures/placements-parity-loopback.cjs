const { chromium, expect } = require('@playwright/test')
const { createHmac, randomUUID } = require('node:crypto')

const origin = 'http://127.0.0.1:' + process.argv[2]
const phase = process.argv[3]
const roleIds = { owner: 8601, manager: 8602, platform: 8605 }

function signedLaunch(id) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    user: JSON.stringify({ id, first_name: 'Fixture' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:placement-parity-fixture').digest()
  const data = Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n')
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', key).update(data).digest('hex') }).toString()
}

async function asRole(browser, role, scenario) {
  const id = roleIds[role]
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  try {
    await context.route(url => url.origin !== origin, route => route.abort())
    await context.addInitScript(({ initData, id }) => {
      window.Telegram = { WebApp: { initData, initDataUnsafe: { user: { id } }, ready() {}, expand() {} } }
    }, { initData: signedLaunch(id), id })
    const page = await context.newPage()
    await scenario(page)
  } finally {
    await context.close()
  }
}

async function requestPlacement(browser, role, surface) {
  await asRole(browser, role, async page => {
    await page.goto(origin + '/miniapp/?mode=venue&venueId=101#/promotions')
    const loaded = page.waitForResponse(response => response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/venue/101/placements')
    await page.getByRole('link', { name: 'Размещения', exact: true }).click()
    const snapshot = await loaded
    expect(snapshot.status()).toBe(200)
    expect((await snapshot.json()).eligiblePromotions.map(item => item.title)).toEqual(['Редакционный баннер'])
    const panel = page.getByTestId('placements-venue')
    await expect(panel).toBeVisible()
    const form = panel.getByTestId('placement-request-promotion')
    const promotion = form.getByLabel(/^Акция/)
    const placementSurface = form.getByLabel(/^Где показать баннер/)
    await expect(promotion.locator('option')).toHaveText(['Выберите баннер', 'Редакционный баннер'])
    await promotion.selectOption({ label: 'Редакционный баннер' })
    await placementSurface.selectOption(surface)
    const saved = page.waitForResponse(response => {
      const request = response.request()
      return request.method() === 'POST' && new URL(response.url()).pathname === '/api/venue/101/placements'
    })
    await form.getByRole('button', { name: 'Отправить заявку' }).click()
    const response = await saved
    expect(response.ok()).toBe(true)
    const placement = await response.json()
    await expect(panel.getByTestId('placements-entry-PROMOTION-' + placement.id)).toBeVisible()
  })
}

async function moderatePlacements(browser) {
  await asRole(browser, 'platform', async page => {
    await page.goto(origin + '/miniapp/?mode=platform#/placements')
    const panel = page.getByTestId('placements-platform')
    await expect(panel).toBeVisible()
    const local = panel.getByTestId('placements-entry-PROMOTION-2')
    const top = panel.getByTestId('placements-entry-VENUE-1')
    await expect(top).toContainText('Редакционное тестовое заведение')
    page.once('dialog', dialog => dialog.accept())
    await local.getByRole('button', { name: 'Отклонить', exact: true }).click()
    await top.getByRole('button', { name: 'Одобрить', exact: true }).click()
    const start = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
    const end = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10)
    await top.getByLabel('Срок размещения').selectOption('manual')
    await top.getByLabel('Дата начала', { exact: true }).fill(start)
    await top.getByLabel('Дата окончания включительно').fill(end)
    await top.getByRole('button', { name: 'Подтвердить одобрение', exact: true }).click()
    const active = panel.getByRole('region', { name: 'Активные', exact: true })
    const global = active.getByTestId('placements-entry-PROMOTION-1')
    await expect(global).toContainText('Редакционный баннер')
    page.once('dialog', dialog => dialog.accept())
    const paused = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/platform/placements/PROMOTION/1/moderate')
    await global.getByRole('button', { name: 'Приостановить', exact: true }).click()
    expect((await paused).ok()).toBe(true)
    const finished = panel.getByRole('region', { name: /Завершённые/ })
    await expect(finished.getByTestId('placements-entry-PROMOTION-2')).toBeVisible()
  })
}

async function requestTop(browser) {
  await asRole(browser, 'owner', async page => {
    await page.goto(origin + '/miniapp/?mode=venue&venueId=101#/promotions/placements')
    const panel = page.getByTestId('placements-venue')
    const form = panel.getByTestId('placement-request-venue')
    await expect(panel.getByTestId('placements-entry-VENUE-1')).toContainText('Запланировано')
    const saved = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/venue/101/placements')
    page.once('dialog', dialog => dialog.accept())
    await form.getByRole('button', { name: 'Отправить заявку' }).click()
    const response = await saved
    expect(response.ok()).toBe(true)
    const placement = await response.json()
    await expect(panel.getByTestId('placements-entry-VENUE-' + placement.id)).toContainText('На проверке')
  })
}

async function run() {
  const browser = await chromium.launch()
  try {
    if (phase === 'request') {
      await requestPlacement(browser, 'owner', 'GLOBAL_PROMOTIONS_TOP')
      await requestPlacement(browser, 'manager', 'VENUE_PROMOTIONS_TOP')
    } else if (phase === 'moderate') {
      await moderatePlacements(browser)
    } else if (phase === 'top') {
      await requestTop(browser)
    } else {
      throw new Error('Unknown placement phase')
    }
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
