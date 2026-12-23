// Invoked by GuestTableResolveAvailabilityPostgresTest against its disposable fixture.
const { chromium, webkit, expect } = require('@playwright/test')
const { storedPointer, seedCart, storedCart } = require('./visit-record.cjs')
const { createHmac, randomUUID } = require('node:crypto')

const origin = new URL('http://127.0.0.1')
origin.port = process.argv[2]
const withBill = process.argv[3] === 'true'

function signedLaunch(id, startParam) {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: randomUUID(),
    ...(startParam ? { start_param: startParam } : {}),
    user: JSON.stringify({ id, first_name: 'Test' })
  }
  const key = createHmac('sha256', 'WebAppData').update('123456:local-visit-test').digest()
  const check = Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n')
  const hash = createHmac('sha256', key).update(check).digest('hex')
  return new URLSearchParams({ ...fields, hash }).toString()
}

async function newWebView(browser, storageState, id = 501) {
  const context = await browser.newContext({ storageState })
  await context.route(url => url.origin !== origin.origin, route => route.abort())
  await context.addInitScript(({initData, id}) => {
    window.Telegram = { WebApp: {
      initData, initDataUnsafe: { user: { id } }, ready() {}, expand() {},
      showScanQrPopup(_options, scan) { scan('availability-token') }
    } }
  }, { initData: signedLaunch(id), id })
  return context
}

async function checkBotLinkRetry(browser) {
  const key = 'hookah_guest_table_session_context:user:501'
  const previous = JSON.stringify({ tableToken: 'availability-token', tableSessionId: 301 })
  const next = JSON.stringify({ tableToken: 'confirmed-b', tableSessionId: 302 })
  const drafts = [
    { name: 'hookah_guest_cart_draft:user:501:availability-token:session:301:visit:0', value: '{"items":[],"commentDraft":"Table A"}' },
    { name: 'hookah_guest_cart_draft:user:502:confirmed-b:session:302:visit:0', value: '{"items":[],"commentDraft":"Other guest"}' }
  ]
  const context = await newWebView(browser, { cookies: [], origins: [
    { origin: origin.origin, localStorage: [{ name: key, value: previous }, ...drafts] }
  ] })
  let retained
  try {
    const page = await context.newPage()
    await page.addInitScript(([key, value]) => sessionStorage.setItem(key, value), [key, previous])
    const path = '/api/guest/table/resolve'
    const exactB = response => {
      const url = new URL(response.url())
      return url.pathname === path && url.searchParams.get('tableToken') === 'confirmed-b' &&
        url.searchParams.get('tableSessionId') === '302' && !url.searchParams.has('resolveMode')
    }
    // Inject only the first failure. The retry and the next WebView use Ktor and PostgreSQL.
    await page.route('**/api/guest/table/resolve?**', route => route.fulfill({ status: 503 }), { times: 1 })
    const failed = page.waitForResponse(response => exactB(response) && response.status() === 503)
    await page.goto(new URL('/miniapp/?mode=guest&screen=menu&table_token=confirmed-b&tableSessionId=302', origin).href)
    await failed
    const retry = page.getByRole('button', { name: 'Повторить загрузку стола' })
    await expect(retry).toBeVisible()
    const pointers = () => Promise.all([page.evaluate(k => sessionStorage.getItem(k), key), storedPointer(page, key)])
    expect(await pointers()).toEqual([previous, previous])
    const verified = page.waitForResponse(response => exactB(response) && response.ok())
    await retry.click()
    await verified
    await expect(page.getByText('Вы за столом №2 · Other', { exact: true })).toBeVisible()
    expect(await pointers()).toEqual([next, next])
    retained = await context.storageState({ indexedDB: true })
  } finally {
    await context.close()
  }
  const reopened = await newWebView(browser, retained)
  try {
    const page = await reopened.newPage()
    const restore = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/api/guest/table/restore' && url.searchParams.get('tableToken') === 'confirmed-b' &&
        url.searchParams.get('tableSessionId') === '302' && response.ok()
    })
    await page.goto(new URL('/miniapp/?mode=home', origin).href)
    await restore
    await expect(page.getByText('Вы за столом №2 · Other', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Завершить визит' })).toBeEnabled()
    expect(await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), drafts.map(d => d.name)))
      .toEqual(drafts.map(d => d.value))
  } finally {
    await reopened.close()
  }
}

async function checkModeSwitch(engine) {
  const browser = await engine.launch()
  try {
    const context = await newWebView(browser)
    const page = await context.newPage()
    page.on('dialog', dialog => dialog.accept())
    const modes = page.getByRole('navigation', { name: 'Режим приложения' })
    const table = page.getByText('Вы за столом №1 · Venue', { exact: true })
    await page.goto(new URL('/miniapp/?mode=home', origin).href)
    await expect(table).toBeVisible()
    const work = page.waitForResponse(r => new URL(r.url()).pathname === '/api/venue/102/dashboard' && r.ok())
    await modes.getByRole('button', { name: 'Заведение', exact: true }).click()
    await work
    await expect(page.locator('.venue-shell')).toBeVisible()
    const restore = page.waitForResponse(r => {
      const url = new URL(r.url())
      return url.pathname === '/api/guest/table/restore' && url.searchParams.get('tableSessionId') === '301' && r.ok()
    })
    await modes.getByRole('button', { name: 'Гость', exact: true }).click()
    await restore
    await expect(table).toBeVisible()
    await context.close()
  } finally {
    await browser.close()
  }
}

async function checkLaunch(engine) {
  const browser = await engine.launch()
  try {
    const context = await newWebView(browser)
    const page = await context.newPage()
    const reads = new Set()
    page.on('response', response => {
      const url = new URL(response.url())
      if (response.status() !== 200) return
      if (url.pathname === '/api/guest/staff-call/status' && url.searchParams.get('tableSessionId') === '302') reads.add('status')
      if (url.pathname === '/api/guest/tabs' && url.searchParams.get('table_session_id') === '302') reads.add('tabs')
      if (url.pathname === '/api/guest/order/active' && url.searchParams.get('tableSessionId') === '302' &&
          url.searchParams.get('tabId') === '403') reads.add('order')
    })
    await page.goto(new URL('/miniapp/?mode=home', origin).href)
    await expect(page.getByText('Вы за столом №2 · Other', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Завершить визит' })).toBeEnabled()
    expect([...reads].sort()).toEqual(withBill ? ['order', 'status', 'tabs'] : ['status', 'tabs'])
    await context.close()
    if (!withBill) await checkBotLinkRetry(browser)
  } finally {
    await browser.close()
  }
}

// route.fetch reaches the real loopback route. Drop only its response after Ktor
// reports success; the parent fixture independently checks PostgreSQL after each phase.
async function checkCommittedResponseLoss(phase, engine, stateFile) {
  const fs = require('node:fs/promises')
  const browser = await engine.launch()
  const saved = phase === 'lose-end' ? null : JSON.parse(await fs.readFile(stateFile, 'utf8'))
  const context = await newWebView(browser, saved?.browser)
  try {
    const page = await context.newPage()
    page.on('dialog', dialog => dialog.accept())
    const link = '/miniapp/?mode=guest&screen=menu&table_token=availability-token&tableSessionId=301'
    const key = 'hookah_guest_table_session_context:user:501'
    const baseline = 'hookah_guest_cart_draft:user:501:availability-token:session:301'
    const other = baseline.replace(':501:', ':502:') + ':visit:0'
    const rich = JSON.stringify({ items: [{ itemId: 1, qty: 2 }], commentDraft: 'prior participation' })
    let cartKey = saved?.cartKey
    if (phase === 'reopen') {
      const restored = page.waitForResponse(r => new URL(r.url()).pathname === '/api/guest/table/restore')
      await page.goto(new URL('/miniapp/?mode=guest', origin).href)
      const body = await (await restored).json()
      expect(body.context.tableSessionId).toBe(301)
      expect(BigInt(body.context.visitGeneration) > BigInt(saved.prior)).toBe(true)
      await expect(page.getByRole('button', { name: 'Завершить визит' })).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Корзина', exact: true })).toBeVisible()
      expect(await Promise.all([storedCart(page, cartKey), storedCart(page, other)])).toEqual([null, rich])
      return
    }
    const resolved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/guest/table/resolve')
    await page.goto(new URL(link, origin).href)
    const entry = await (await resolved).json()
    if (phase === 'lose-end') {
      expect(entry.tableSessionActive).toBe(true)
      await expect(page.getByRole('button', { name: 'Завершить визит' })).toBeEnabled()
      cartKey = baseline + ':visit:' + entry.visitGeneration
      await seedCart(page, cartKey, rich)
      await page.evaluate(([k,v]) => localStorage.setItem(k,v), [other,rich])
      await page.reload()
      await expect(page.getByRole('button', { name: 'Корзина (2)'})).toBeVisible()
    } else {
      expect(entry.tableSessionInactiveReason).toBe('TABLE_SESSION_EXITED')
      expect(JSON.parse(await storedCart(page, cartKey)).commentDraft).toBe('prior participation')
    }
    const path = '/api/guest/table/session/' + (phase === 'lose-end' ? 'end' : 'rejoin')
    let committed
    await page.route('**' + path, async route => {
      const command = route.request().postDataJSON()
      if (phase === 'lose-end') expect(command.expectedVisitGeneration).toBe(entry.visitGeneration)
      const response = await route.fetch()
      committed = { status: response.status(), body: await response.json() }
      if (phase === 'lose-rejoin') expect(committed.body.visitGeneration).toBe(command.exitEventId)
      await route.abort('failed')
    })
    const lost = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === path)
    await page.getByRole('button', { name: phase === 'lose-end' ? 'Завершить визит' : 'QR', exact: true }).click()
    await lost
    expect(committed.status).toBe(200)
    expect(phase === 'lose-end' ? committed.body.ended : committed.body.tableSessionActive).toBe(true)
    expect(await storedPointer(page, key)).toBeTruthy()
    await fs.writeFile(stateFile, JSON.stringify({ browser: await context.storageState({ indexedDB: true }), cartKey, prior: saved?.prior ?? entry.visitGeneration }))
  } finally {
    await browser.close()
  }
}

// Two independent synthetic Telegram launches on the same fixture table.
// Use the UI and real routes. Never attach an invitation or auth data to diagnostics.
async function checkPlainJoin(engine, browser) {
  const actor = engine === chromium ? 510 : 520
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  async function enter(id) {
    const context = await newWebView(browser, undefined, id)
    const page = await context.newPage()
    const checked = page.waitForResponse(r => new URL(r.url()).pathname === '/api/guest/table/resolve')
    await page.goto(new URL('/miniapp/?mode=guest', origin).href)
    await button(page, 'QR').click()
    const visit = await (await checked).json()
    expect(visit.tableSessionId).toBe(301)
    expect(visit.tableSessionActive).toBe(true)
    await button(page, 'Корзина').first().click()
    const accounts = page.locator('.cart-accounts')
    if (!await accounts.evaluate(node => node.open)) await accounts.locator('summary').click()
    return page
  }
  const host = await enter(actor)
  await button(host, 'Сделать счёт общим').click()
  await button(host, 'Сделать общим').click()
  const created = host.waitForResponse(r => /^\/api\/guest\/tabs\/\d+\/invite$/.test(new URL(r.url()).pathname))
  await button(host, 'Пригласить').click()
  const { tabId, token } = await (await created).json()
  if (!tabId || !/^\d{4}$/.test(token)) throw Error('Missing invitation')
  const guest = await enter(actor + 1)
  let joins = 0, inspections = 0, orders = 0
  guest.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/tabs/join')) joins++
    if (path.endsWith('/tabs/join-target')) inspections++
    if (path.endsWith('/order/add-batch')) orders++
  })
  await button(guest, 'Присоединиться по коду').click()
  await guest.getByPlaceholder('Код приглашения').fill(token)
  await expect(guest.getByRole('dialog')).toHaveAccessibleName('Общий счёт по приглашению')
  expect([inspections, joins, orders]).toEqual([1, 0, 0])
  await button(guest, 'Вступить').click()
  const choice = guest.getByLabel('Выберите счёт')
  await expect(choice).toHaveValue(String(tabId))
  await guest.reload()
  await expect(guest.locator('.cart-accounts').or(button(guest, 'Корзина')).first()).toBeVisible()
  if (!await choice.count()) await button(guest, 'Корзина').first().click()
  await expect(choice).toHaveValue(String(tabId))
  expect([inspections, joins, orders]).toEqual([1, 1, 0])
  await guest.context().close()
  await host.context().close()
}

async function checkTableEntry(engine, direct) {
  const browser = await engine.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const external = []
    await context.route(url => url.origin !== origin.origin, route => {
      external.push(new URL(route.request().url()).hostname)
      return route.abort()
    })
    const page = await context.newPage()
    const button = name => page.getByRole('button', { name, exact: true }).first()
    const token = 'availability-token'
    const capture = async step => {
      if (!process.env.HT_QR_SHOTS) return
      await page.screenshot({ path: process.env.HT_QR_SHOTS + '/' + engine.name() + '-ktor-' + step + '.png' })
    }
    if (!direct) {
      await page.goto(new URL('/miniapp/table.html#' + token, origin).href)
      await expect(page.getByRole('link', { name: 'В Telegram' })).toHaveAttribute('href',
        'https://t.me/hookah_test_bot?startapp=' + token)
      await button('В браузере').click()
      await button('Добавить').click()
      await page.getByRole('button', { name: /Корзина/ }).click()
      await expect(page.getByText('Заказ ещё не отправлен')).toBeVisible()
      expect(external).toEqual([])
      await capture('public')
      return
    }
    const id = engine === chromium ? 511 : 512
    await page.addInitScript(({ first, next, id, token }) => {
      const initData = sessionStorage.getItem('testNextLaunch') ? next : first
      window.Telegram = { WebApp: {
        initData, initDataUnsafe: { user: { id }, start_param: token }, ready() {}, expand() {}
      } }
    }, { first: signedLaunch(id, token), next: signedLaunch(id, token), id, token })
    let admissions = 0
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/api/guest/table/resolve' && url.searchParams.get('resolveMode') === 'create') admissions++
    })
    const url = new URL('/miniapp/', origin)
    if (engine === chromium) url.searchParams.set('tgWebAppStartParam', token)
    await page.goto(url.href)
    await expect(page.getByText('Вы за столом №1 · Venue', { exact: true })).toBeVisible()
    expect(admissions).toBe(1)
    await page.reload()
    await expect(page.getByText('Вы за столом №1 · Venue', { exact: true })).toBeVisible()
    expect(admissions).toBe(1)
    await page.goto(url.href)
    await expect(page.getByText('Вы за столом №1 · Venue', { exact: true })).toBeVisible()
    expect(admissions).toBe(1)
    page.once('dialog', dialog => dialog.accept())
    const end = page.waitForResponse(r => new URL(r.url()).pathname === '/api/guest/table/session/end')
    await button('Завершить визит').click()
    expect((await end).status()).toBe(200)
    const rejoinPath = '/api/guest/table/session/rejoin'
    let rejoins = 0
    page.on('request', r => { if (new URL(r.url()).pathname === rejoinPath) rejoins++ })
    await page.evaluate(() => sessionStorage.setItem('testNextLaunch', 'yes'))
    url.searchParams.set('tgWebAppStartParam', token)
    await page.goto(url.href)
    await expect(button('Вернуться за стол')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(rejoins).toBe(0)
    await capture('rejoin')
    page.once('dialog', dialog => dialog.dismiss())
    await button('Вернуться за стол').click()
    await expect(button('Вернуться за стол')).toBeEnabled()
    expect(rejoins).toBe(0)
    page.once('dialog', dialog => dialog.accept())
    // Drop a request before delivery in Chromium and a committed response in WebKit.
    const committed = engine === webkit
    await page.route('**' + rejoinPath, async route => {
      if (committed) expect((await route.fetch()).status()).toBe(200)
      await route.abort('failed')
    }, { times: 1 })
    await button('Вернуться за стол').click()
    const retry = button('Повторить подключение по QR')
    await expect(retry).toBeVisible()
    await page.reload()
    await expect(retry).toBeVisible()
    expect(rejoins).toBe(1)
    const verified = page.waitForRequest(r => new URL(r.url()).pathname === '/api/guest/table/resolve')
    if (!committed) page.once('dialog', dialog => dialog.accept())
    await retry.click()
    const query = new URL((await verified).url()).searchParams
    expect(query.get('verifyOnly')).toBe('true')
    expect(query.has('tableSessionId')).toBe(true)
    expect(query.has('resolveMode')).toBe(false)
    await expect(page.getByText('Вы за столом №1 · Venue', { exact: true })).toBeVisible()
    expect(rejoins).toBe(committed ? 1 : 2)
    await page.getByRole('button', { name: /Напитки/ }).first().click()
    await button('Добавить').click()
    if (engine === webkit) await page.locator('.menu-item-controls').getByText('+', { exact: true }).click()
    await capture('menu')
    await button(engine === chromium ? 'Корзина (1)' : 'Корзина (2)').click()
    await expect(button('Отправить')).toBeEnabled()
    await capture('cart')
    const submits = r => new URL(r.url()).pathname === '/api/guest/order/add-batch'
    let commands = 0
    page.on('request', r => { if (submits(r)) commands++ })
    const sent = page.waitForResponse(submits)
    await button('Отправить').evaluate(node => { node.click(); node.click() })
    expect((await sent).status()).toBe(200)
    await expect(page.locator('.order-screen .order-bill-total')).toContainText(engine === chromium ? '200,00' : '400,00')
    await expect(page.locator('.order-screen .order-item')).toHaveCount(1)
    await expect(page.locator('.order-screen .order-batch-header')).toContainText('Ожидает подтверждения')
    expect(commands).toBe(1)
    expect(admissions).toBe(2)
    await capture('order')
  } finally {
    await browser.close()
  }
}

async function checkCheckout(engine) {
  const browser = await engine.launch()
  const requestPath = '**/api/guest/order/add-batch'
  const isSubmit = response => new URL(response.url()).pathname === '/api/guest/order/add-batch'
  const addItem = async page => {
    await page.goto(new URL('/miniapp/?mode=guest&screen=menu&table_token=availability-token&tableSessionId=301', origin).href)
    await page.getByRole('button', { name: /Кальянное меню/ }).first().click()
    await page.getByRole('button', { name: 'Добавить', exact: true }).first().click()
    await page.getByRole('button', { name: 'Корзина (1)', exact: true }).first().click()
  }
  const selectBill = async page => {
    const bill = page.getByRole('combobox', { name: 'Выберите счёт' })
    const send = page.getByRole('button', { name: 'Отправить', exact: true })
    await expect.poll(async () => await send.isEnabled() || (await bill.isVisible() && await bill.locator('option[value="402"]').count() > 0)).toBe(true)
    if (await bill.isVisible()) await bill.selectOption('402')
    await expect(send).toBeEnabled()
  }
  try {
    await checkPlainJoin(engine, browser)
    const firstView = await newWebView(browser)
    const page = await firstView.newPage()
    await addItem(page)
    await selectBill(page)
    let original, firstBatch, signalCommit, releaseReply
    const committed = new Promise(resolve => { signalCommit = resolve })
    const pendingReply = new Promise(resolve => { releaseReply = resolve })
    await page.route(requestPath, async route => {
      original = route.request().postDataJSON()
      const reply = await route.fetch()
      expect(reply.status()).toBe(200)
      firstBatch = (await reply.json()).batchId
      expect(firstBatch).toBeGreaterThan(0)
      signalCommit()
      await pendingReply
      await route.abort()
    })
    const lost = page.waitForEvent('requestfailed', isSubmit)
    await page.getByRole('button', { name: 'Отправить', exact: true }).click()
    await committed
    // A second live window can act before the authoring window knows the result.
    const peer = await firstView.newPage()
    await peer.goto(new URL('/miniapp/?mode=guest', origin).href)
    await peer.getByRole('button', { name: 'Корзина (1)', exact: true }).first().click()
    let peerBatch, peerPayload
    await peer.route(requestPath, async route => {
      peerPayload = route.request().postDataJSON()
      const response = await route.fetch()
      peerBatch = (await response.json()).batchId
      await route.abort()
    })
    const lostPeer = peer.waitForEvent('requestfailed', isSubmit)
    await peer.getByRole('button', { name: 'Повторить исходную отправку' }).click()
    await lostPeer
    expect(peerPayload).toEqual(original)
    expect(peerBatch).toBe(firstBatch)
    releaseReply()
    await lost
    const persisted = await firstView.storageState({ indexedDB: true })
    await firstView.close()
    const fresh = await newWebView(browser, persisted)
    const next = await fresh.newPage()
    const requests = []
    next.on('request', request => { if (isSubmit(request)) requests.push(request.postDataJSON()) })
    await next.goto(new URL('/miniapp/?mode=guest', origin).href)
    await next.getByRole('button', { name: 'Корзина (1)', exact: true }).first().click()
    const retry = next.getByRole('button', { name: 'Повторить исходную отправку' })
    await expect(retry).toBeEnabled()
    expect(requests).toHaveLength(0)
    const input = next.locator('.cart-item .qty-input')
    await input.fill('2')
    await input.press('Enter')
    await expect(input).toHaveValue('2')
    await expect(retry).toBeEnabled()
    const replay = next.waitForResponse(isSubmit)
    await retry.click()
    expect((await (await replay).json()).batchId).toBe(firstBatch)
    expect(requests).toEqual([original])
    await expect(retry).toBeHidden()
    // Acknowledging the first order must leave the extra item available as a new order.
    await next.goto(new URL('/miniapp/?mode=guest', origin).href)
    await next.getByRole('button', { name: 'Корзина (1)', exact: true }).first().click()
    await selectBill(next)
    const other = await fresh.newPage()
    await other.goto(new URL('/miniapp/?mode=guest', origin).href)
    await other.getByRole('button', { name: 'Корзина (1)', exact: true }).first().click()
    await selectBill(other)
    const deliveries = []
    let release, started
    const held = new Promise(resolve => { release = resolve })
    const submitted = new Promise(resolve => { started = resolve })
    await fresh.route(requestPath, async route => {
      const body = route.request().postDataJSON()
      const response = await route.fetch()
      deliveries.push({ body, batchId: (await response.json()).batchId })
      started()
      await held
      await route.fulfill({ response })
    })
    // Both tabs act on the same displayed preview before either can see an acknowledgment.
    await Promise.all([next, other].map(view =>
      view.getByRole('button', { name: 'Отправить', exact: true }).evaluate(button => button.click())))
    await submitted
    release()
    await expect.poll(async () => (await next.getByRole('button', { name: 'Корзина', exact: true }).first().isVisible()) ||
      (await other.getByRole('button', { name: 'Корзина', exact: true }).first().isVisible())).toBe(true)
    const [submittedOrder] = deliveries
    expect(submittedOrder.batchId).toBeGreaterThan(firstBatch)
    expect(submittedOrder.body.idempotencyKey).not.toBe(original.idempotencyKey)
    expect(submittedOrder.body.items).toEqual(original.items)
    for (const delivery of deliveries) expect(delivery).toEqual(submittedOrder)
    await next.goto(new URL('/miniapp/?mode=guest', origin).href)
    await expect(next.getByRole('button', { name: 'Корзина', exact: true }).first()).toBeVisible()
  } finally { await browser.close() }
}

async function checkExtension(engine, staffToken) {
  const browser = await engine.launch()
  const endpoint = '**/api/guest/table/extension-requests'
  const openExtension = async (page, first) => {
    const url = first ? '/miniapp/?mode=guest&screen=menu&table_token=availability-token&tableSessionId=301' :
      '/miniapp/?mode=guest'
    await page.goto(new URL(url, origin).href)
    await page.getByRole('button', { name: /Продление работы заведения/ }).first().click()
  }
  try {
    const attempts = await Promise.all([0, 1].map(async () => {
      const view = await newWebView(browser)
      const page = await view.newPage()
      const attempt = { view, page }
      await page.route(endpoint, async route => {
        attempt.payload = route.request().postDataJSON()
        const committed = await route.fetch()
        expect(committed.status()).toBe(200)
        attempt.requestId = (await committed.json()).request.id
        expect(attempt.requestId).toBeGreaterThan(0)
        await route.abort()
      })
      await openExtension(page, true)
      await expect(page.getByRole('button', { name: 'Продлить на 1 час' })).toBeEnabled()
      return attempt
    }))
    await Promise.all(attempts.map(async attempt => {
      await attempt.page.getByRole('button', { name: 'Продлить на 1 час' }).click()
      await expect(attempt.page.getByRole('button', { name: 'Повторить исходный запрос' })).toBeEnabled()
      attempt.state = await attempt.view.storageState({ indexedDB: true })
      await attempt.view.close()
    }))
    const [first, second] = attempts
    expect(first.requestId).toBe(second.requestId)
    expect(first.payload.idempotencyKey).not.toBe(second.payload.idempotencyKey)

    const staff = await newWebView(browser)
    const approvalPath = `/api/venue/101/shift-extension-requests/${first.requestId}/approve`
    const approved = await staff.request.post(new URL(approvalPath, origin).href,
      { headers: { authorization: 'Bearer ' + staffToken } })
    expect(approved.status()).toBe(200)
    expect((await approved.json()).applied).toBe(true)
    await staff.close()
    await Promise.all(attempts.map(async attempt => {
      const reopened = await newWebView(browser, attempt.state)
      const next = await reopened.newPage()
      let calls = 0
      await next.route(endpoint, async route => {
        calls++
        expect(route.request().postDataJSON()).toEqual(attempt.payload)
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        const { request } = await response.json()
        expect(request.id).toBe(attempt.requestId)
        expect(request.status).toBe('approved')
        await route.fulfill({ response })
      })
      await openExtension(next, false)
      const retry = next.getByRole('button', { name: 'Повторить исходный запрос' })
      await expect(retry).toBeEnabled()
      expect(calls).toBe(0)
      await retry.click()
      await expect(next.getByText(/Сумма добавлена в счёт/)).toBeVisible()
      expect(calls).toBe(1)
      await reopened.close()
    }))
  } finally { await browser.close() }
}

;(async () => {
  if (process.argv[3] === 'browser-order') return require('./browser-table-loopback.cjs')(origin, ...process.argv.slice(4))
  if (process.argv[3] === 'switch') {
    await checkModeSwitch(chromium)
    await checkModeSwitch(webkit)
    return
  }
  if (process.argv[3] === 'extension') return checkExtension(process.argv[4] === 'webkit' ? webkit : chromium, process.argv[5])
  if (['public-table', 'direct-table'].includes(process.argv[3])) {
    return checkTableEntry(process.argv[4] === 'webkit' ? webkit : chromium, process.argv[3] === 'direct-table')
  }
  if (process.argv[3] === 'checkout') return checkCheckout(process.argv[4] === 'webkit' ? webkit : chromium)
  if (process.argv[4]) {
    await checkCommittedResponseLoss(process.argv[3], process.argv[4] === 'chromium' ? chromium : webkit, process.argv[5])
    return
  }
  await checkLaunch(chromium)
  await checkLaunch(webkit)
})().catch(error => {
  console.error(error)
  process.exitCode = 1
})
