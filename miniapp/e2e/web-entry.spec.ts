import { expect, test } from '@playwright/test'

for (const [width, height] of [[320, 640], [390, 844], [820, 1024], [1366, 820]]) {
  test(`standalone web entry isolates host, storage and history at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    const unexpected: string[] = []
    page.on('pageerror', error => unexpected.push(error.message))
    await page.route('**/api/auth/web/session', async route => {
      const req = route.request()
      if (req.method() !== 'POST' || req.headers()['x-ht-web'] !== '1' || req.headers()['x-ht-device']) unexpected.push('session request')
      await route.fulfill({ status: 401, json: { code: 'UNAUTHORIZED' } })
    })
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.hostname !== '127.0.0.1' || (url.pathname.startsWith('/api/') && url.pathname !== '/api/auth/web/session')) unexpected.push(url.pathname)
    })
    await page.addInitScript(() => {
      Object.defineProperty(window, 'Telegram', { get() { throw new Error('Telegram accessed') } })
      sessionStorage.setItem('hookah_session_token:' + location.host + ':user:7', 'untouched')
    })
    await page.goto('web.html?mode=venue&venueId=1#/order/71')
    await expect(page.getByRole('heading', { name: 'Как вы хотите продолжить?' })).toBeVisible()
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', colorScheme)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      if (width === 390 && colorScheme === 'light') await page.screenshot({ path: info.outputPath('entry.png'), scale: 'css' })
    }
    await page.getByRole('link', { name: /Персоналу/ }).click()
    await expect(page.getByText('Войти с паролем и кодом')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Кабинет заведения' })).toBeFocused()
    await page.goBack()
    await page.getByRole('link', { name: /Гостю/ }).click()
    await expect(page.getByRole('heading', { name: 'Меню вашего стола' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('navigation')).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Меню вашего стола' })).toBeVisible()
    await page.getByRole('link', { name: /К выбору входа/ }).click()
    await expect(page.getByRole('navigation')).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('hookah_session_token:' + location.host + ':user:7'))).toBe('untouched')
    expect(unexpected).toEqual([])
  })
}
