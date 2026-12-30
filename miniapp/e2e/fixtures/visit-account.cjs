// Same-origin TLS for the disposable Netty fixture. No persistent key or change to the trust store.
const { expect } = require('@playwright/test')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, createHmac } = require('node:crypto')

async function startTLS(upstream, port) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'visit-https-'))
  const key = path.join(dir, 'key.pem')
  const cert = path.join(dir, 'cert.pem')
  try {
    require('node:child_process').execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-keyout', key, '-out', cert
    ], { stdio: 'ignore' })
    const server = require('node:https').createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
      const proxy = require('node:http').request({
        hostname: '127.0.0.1', port: upstream.port, path: req.url, method: req.method,
        headers: { ...req.headers, connection: 'close' }
      }, response => {
        res.writeHead(response.statusCode, response.headers)
        response.pipe(res)
      })
      proxy.on('error', () => res.destroy())
      // A closed browser cannot consume the pending change feed. Do not
      // keep its upstream GET alive when the disposable HTTPS reader leaves.
      if (req.method === 'GET') res.once('close', () => {
        if (!res.writableFinished) proxy.destroy()
      })
      req.pipe(proxy)
    })
    await new Promise((resolve, reject) => server.once('error', reject).listen(Number(port), '127.0.0.1', resolve))
    return server
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

function authenticator(uri) {
  const bits = Array.from(new URL(uri).searchParams.get('secret').replace(/=/g, ''), c =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const h = createHmac('sha1', key).update(counter).digest()
  return ((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).toString().padStart(6, '0')
}

async function saveOwnVisit(page, origin, capture) {
  const action = (p, name) => p.getByRole('button', { name, exact: true }).first()
  const response = (p, name) => p.waitForResponse(r => r.url() === origin.origin + '/api/auth/web/' + name)
  const account = await page.context().newPage()
  await account.goto(new URL('/miniapp/web.html#/account', origin).href)
  await account.getByText('Создать личный аккаунт', { exact: true }).click()
  await action(account, 'Создать с паролем и кодом').click()
  await account.getByLabel('Логин', { exact: true }).fill('guest' + randomBytes(8).toString('hex'))
  await account.getByLabel('Новый пароль', { exact: true }).fill(randomBytes(20).toString('hex'))
  const seed = response(account, 'setup/start')
  await action(account, 'Настроить приложение для кодов').click()
  await account.getByLabel('Код из приложения', { exact: true }).fill(authenticator((await (await seed).json()).otpauth))
  const registered = response(account, 'setup/finish')
  await action(account, 'Создать аккаунт').click()
  const device = await (await registered).json()
  expect(!device.trusted && !device.hasVenue && !device.telegramUserId && device.userId >= 2 ** 52).toBe(true)
  const initial = response(account, 'identity/profile')
  await action(account, 'Коды сохранены').click()
  const empty = await (await initial).json()
  expect(empty.orders).toEqual([])
  expect(empty.visits).toEqual([])
  await page.bringToFront()
  await action(page, 'Сервис').click()
  await page.getByText('Сохранить визит в профиле', { exact: true }).click()
  await action(page, 'Проверить аккаунт').click()
  await expect(action(page, 'Сохранить мой визит')).toBeVisible()
  let committed
  await page.route('**/api/auth/web/visit/claim', async route => {
    committed = (await route.fetch()).status()
    await route.abort()
  }, { times: 1 })
  await action(page, 'Сохранить мой визит').click()
  await expect(page.getByText(/Не удалось подтвердить связь/)).toBeVisible()
  expect(committed).toBe(200)
  await action(page, 'Проверить аккаунт').click()
  await expect(page.getByText('Визит связан с вашим профилем.')).toBeVisible()
  await account.bringToFront()
  const fresh = response(account, 'identity/profile')
  await account.reload()
  const linked = await (await fresh).json()
  expect(linked.userId === device.userId).toBe(true)
  for (const field of ['visits', 'orders']) {
    expect(linked[field]).toEqual([{ venue: 'Микс', time: expect.any(Number) }])
  }
  await account.getByText('Сохранённые визиты', { exact: true }).click()
  await account.getByText('Последние заказы', { exact: true }).click()
  await expect(account.getByText(/^Микс ·/)).toHaveCount(2)
  await capture(account, 'profile')
}

module.exports = { startTLS, saveOwnVisit }
