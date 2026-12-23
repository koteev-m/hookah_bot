// Real release files and Ktor/PostgreSQL. Only transport loss is injected.
const { chromium, webkit, expect } = require('@playwright/test')

const { startTLS, saveOwnVisit } = require('./visit-account.cjs')

module.exports = async function browserTable(upstream, name, sessionId, staff, seating, tlsPort) {
  const origin = new URL('https://localhost:' + tlsPort)
  const proxy = await startTLS(upstream, tlsPort)
  const browser = await (name === 'webkit' ? webkit : chromium).launch()
  const external = []
  const button = (page, text) => page.getByRole('button', { name: text, exact: true }).first()
  const address = new URL('/miniapp/table.html#availability-token', origin).href
  const isBatch = response => new URL(response.url()).pathname === '/api/guest/order/add-batch'
  async function capture(page, step) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    if (process.env.HT_QR_SHOTS) await page.screenshot({
      path: process.env.HT_QR_SHOTS + '/' + name + '-visit-' + step + '.png', scale: 'css',
      fullPage: true, mask: [page.locator('.table-code')], maskColor: '#8793a2'
    })
  }
  async function enter(index, step) {
    const ctx = await browser.newContext({
      ignoreHTTPSErrors: true, viewport: { width: step === 'host' ? 390 : 320, height: 844 }, colorScheme: name === 'webkit' ? 'dark' : 'light'
    })
    await ctx.route(url => url.origin !== origin.origin, route => { external.push('blocked'); return route.abort() })
    const page = await ctx.newPage()
    page.on('response', r => {
      const path = new URL(r.url()).pathname
      if (r.status() >= 400 && path.startsWith('/api/')) console.log(name, 'HTTP', r.status(), path, r.request().headers().origin === origin.origin)
    })
    page.setDefaultTimeout(6500)
    await page.goto(address)
    await button(page, 'В браузере').click()
    if (index >= 0) {
      await page.getByRole('button', { name: 'Добавить', exact: true }).nth(index).click()
      await page.locator('.table-basket').click()
      await page.reload()
      await expect(page.locator('.table-line')).toHaveCount(1)
      await expect(button(page, 'Отправить')).toHaveCount(0)
    } else await page.getByText('Подтвердить визит', { exact: true }).click()
    await button(page, 'Получить код для сотрудника').click()
    await expect(page.locator('.table-code')).toBeVisible().catch(async error => {
      await capture(page, 'challenge-error')
      throw error
    })
    const code = await page.locator('.table-code').textContent()
    if (!/^\d{6}$/.test(code)) throw Error('No short-lived code')
    if (step === 'host') await capture(page, 'code')
    const approved = await ctx.request.post(new URL('/api/venue/101/hall/browser-guest', origin).href, {
      headers: { authorization: 'Bearer ' + staff }, data: { tableId: 201, sessionId: Number(sessionId), code }
    })
    expect(approved.status()).toBe(200)
    if (step !== 'host' && await button(page, 'Проверить подтверждение').isVisible()) {
      await button(page, 'Проверить подтверждение').click()
    }
    await expect(button(page, 'Сервис')).toBeVisible({ timeout: 12000 })
    if (index >= 0) await expect(button(page, 'Отправить')).toBeEnabled()
    return page
  }
  async function submit(page) {
    await expect(button(page, 'Отправить')).toBeEnabled()
    const sent = page.waitForResponse(isBatch)
    await button(page, 'Отправить').evaluate(node => { node.click(); node.click() })
    expect((await sent).status()).toBe(200)
    await expect(page.locator('.order-screen .order-bill-total')).toBeVisible()
  }
  try {
    const first = await enter(0, 'host')
    await capture(first, 'checkout')
    const rechecked = first.waitForResponse(r => r.url().endsWith('/api/public/table/visit/check') && r.ok())
    await first.evaluate(() => window.dispatchEvent(new Event('focus')))
    await rechecked
    await expect(button(first, 'Отправить')).toBeEnabled()
    // A maintenance response is not an end-of-visit event.
    await first.route('**/api/public/table/menu', r => r.fulfill({ status: 404 }), { times: 1 })
    await first.route('**/api/public/table/visit/locate', r => r.fulfill({ status: 404 }), { times: 1 })
    await first.reload()
    await button(first, 'Повторить').click()
    await expect(button(first, 'Отправить')).toBeEnabled()
    await first.route('**/api/public/table/menu', r => r.abort('internetdisconnected'), { times: 1 })
    await first.reload()
    await expect(button(first, 'Повторить')).toBeVisible()
    await first.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(button(first, 'Отправить')).toBeEnabled()
    const second = await enter(1, 'other')
    const leaver = await enter(-1, 'leaver')
    await button(leaver, 'Сервис').click()
    await leaver.getByText('Завершить визит', { exact: true }).click()
    let ended
    await leaver.route('**/api/guest/table/session/end', async route => {
      ended = (await route.fetch()).status()
      await route.abort()
    }, { times: 1 })
    await button(leaver, 'Завершить мой визит').click()
    await expect.poll(() => ended).toBe(200)
    await leaver.reload()
    await expect(leaver.getByText(/Визит завершён/)).toBeVisible()
    await expect(button(leaver, 'Сервис')).toHaveCount(0)
    await expect(button(second, 'Сервис')).toBeVisible()
    const bodies = []
    first.on('request', r => { if (isBatch(r)) bodies.push(r.postDataJSON()) })
    let committed
    await first.route('**/api/guest/order/add-batch', async route => {
      committed = (await route.fetch()).status()
      await route.abort()
    }, { times: 1 })
    await button(first, 'Отправить').click()
    await expect(button(first, 'Повторить исходную отправку')).toBeEnabled()
    expect(committed).toBe(200)
    await first.reload()
    await expect(button(first, 'Повторить исходную отправку')).toBeEnabled()
    expect(bodies.length).toBe(1)
    await button(first, 'Повторить исходную отправку').click()
    await expect(first.locator('.order-bill-total')).toContainText('200,00')
    expect(bodies.length).toBe(2)
    expect(bodies[0].idempotencyKey === bodies[1].idempotencyKey).toBe(true)
    for (const page of [first, second]) {
      const proof = await page.evaluate(() => JSON.parse(sessionStorage.getItem('hookah.table.browser.v1')).ticket.key)
      const check = await page.request.post(new URL('/api/public/table/visit/check', origin).href, {
        headers: { 'X-Table-Token': 'availability-token', 'X-Visit-Key': proof, 'X-Visit-Checkout': bodies[0].idempotencyKey }
      })
      expect((await check.json()).submitted).toBe(page === first)
    }
    await submit(second)
    await expect(second.locator('.order-bill-total')).toContainText('450,00')
    await expect(second.locator('.order-item')).not.toContainText('морс')
    await button(first, 'К меню').click()
    await button(first, 'Добавить').click()
    await expect(first.locator('.table-basket')).toContainText('Корзина (1)')
    await first.locator('.table-basket').click()
    await expect(button(first, 'Отправить')).toBeEnabled()
    await first.route('**/api/guest/order/add-batch', async route => {
      expect((await route.fetch()).status()).toBe(200)
      await route.abort()
    }, { times: 1 })
    await button(first, 'Отправить').click()
    await expect(button(first, 'Повторить исходную отправку')).toBeEnabled()
    const move = await first.request.post(new URL('/api/venue/101/hall/commands', origin).href, {
      headers: { authorization: 'Bearer ' + staff },
      data: { action: 'MOVE', id: Number(seating), revision: 0, tableId: 203, requestId: require('node:crypto').randomUUID() }
    })
    expect(move.status()).toBe(200)
    for (const page of [first, second]) {
      await page.reload()
      await button(page, 'Получить код для сотрудника').click()
      const code = await page.locator('.table-code').textContent()
      const ok = await page.request.post(new URL('/api/venue/101/hall/browser-guest', origin).href, {
        headers: { authorization: 'Bearer ' + staff }, data: { tableId: 203, sessionId: Number(sessionId), code }
      })
      expect(ok.status()).toBe(200)
      if (page === second) await button(page, 'Проверить подтверждение').click()
      await expect(page.getByText('Стол №106')).toBeVisible({ timeout: 12000 })
    }
    await expect(first.getByText('Заведение получило заказ до смены стола или QR.')).toBeVisible()
    await expect(first.locator('.table-basket')).toContainText('Корзина (0)')
    expect(bodies.length).toBe(3)
    for (const page of [first, second]) await button(page, 'Текущий заказ').click()
    await expect(second.locator('.order-bill-total')).toContainText('450,00')
    await expect(first.locator('.order-bill-total')).toContainText('400,00')
    await expect(first.locator('.order-batch-header')).toHaveCount(2)
    await expect(first.locator('.order-item').first()).not.toContainText('чай')
    await capture(first, 'order')
    await button(first, 'Сделать счёт общим').click()
    await button(first, 'Сделать общим').click()
    const invite = first.waitForResponse(r => /^\/api\/guest\/tabs\/\d+\/invite$/.test(new URL(r.url()).pathname))
    await button(first, 'Пригласить').click()
    const { token, tabId } = await (await invite).json()
    if (!tabId || !token) throw Error('Missing invitation')
    await button(second, 'Присоединиться по коду').click()
    await second.getByPlaceholder('Код приглашения').fill(token)
    await button(second, 'Вступить без переноса').click()
    await expect(second.getByLabel('Счёт для просмотра')).toBeVisible()
    await second.getByLabel('Счёт для просмотра').selectOption(String(tabId))
    await expect(second.locator('.order-bill-total')).toContainText('400,00')
    await capture(second, 'shared')
    await button(second, 'Сервис').click()
    await button(second, 'Вызвать сотрудника').click()
    await expect(second.getByText('Вызов отправлен сотруднику.')).toBeVisible()
    await capture(second, 'service')
    await button(first, 'Текущий заказ').click()
    await expect(first.getByText('Участников: 2')).toBeVisible()
    await button(first, 'Попросить счёт').click()
    const bill = first.waitForResponse(r => r.url().endsWith('/api/guest/order/bill-request'))
    await button(first, 'Картой на месте').click()
    expect((await bill).status()).toBe(200)
    await capture(first, 'bill')
    await saveOwnVisit(first, origin, capture)
    expect(external).toEqual([])
  } finally { await browser.close(); proxy.close() }
}
