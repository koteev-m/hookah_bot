import { expect, test } from '@playwright/test'
import { telegramLaunchInitData } from './fixtures/telegram-launch'

for (const mode of ['guest', 'venue'] as const) {
  test(`open ${mode} booking conversation follows changes without losing the draft or retry key`, async ({ page }) => {
    const guest = mode === 'guest'
    const actor = 7001
    const at = '2030-01-10T16:00:00Z'
    const permissions = ['BOOKING_VIEW', 'BOOKING_MANAGE', 'SUPPORT_VIEW', 'SUPPORT_MANAGE']
    const venue = { venueId: 1, venueName: 'Сад', venueStatus: 'PUBLISHED', role: 'MANAGER', permissions }
    const thread = {
      threadId: 92, bookingId: 21, venueId: 1, venueName: 'Сад', category: 'BOOKING', threadType: 'BOOKING_THREAD',
      assigneeScope: 'VENUE', status: 'OPEN', title: 'Бронь №21', lastMessageAt: at, unreadCount: 0,
      createdAt: at, updatedAt: at, booking: { bookingId: 21, displayLabel: 'Бронь №21 · 19:00', partySize: 2, status: 'pending' }
    }
    const messages = Array.from({ length: 24 }, (_, i) => ({
      messageId: i + 1, threadId: 92, authorRole: guest ? 'VENUE' : 'GUEST', source: guest ? 'VENUE_MINIAPP' : 'GUEST_MINIAPP',
      text: 'Сообщение №' + (i + 1), createdAt: at
    }))
    let checks = 0
    let opens = 0
    const writes: string[] = []
    const prefix = guest ? '/api/guest/support' : '/api/venue/1/support'
    await page.setViewportSize({ width: 390, height: 844 })
    await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({ body: '' }))
    await page.addInitScript(({ initData, actor }) => {
      Object.assign(window, { Telegram: { WebApp: {
        initData, initDataUnsafe: { user: { id: actor } }, ready() {}, expand() {}, onEvent() {}, offEvent() {}
      } } })
    }, { initData: telegramLaunchInitData, actor })
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const { pathname, searchParams } = new URL(route.request().url())
      switch (pathname) {
        case '/api/auth/telegram':
          return route.fulfill({ json: { token: 'synthetic', expiresAtEpochSeconds: 4102444800, user: { telegramUserId: actor } } })
        case '/api/platform/me': return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
        case '/api/guest/table/restore': return route.fulfill({ json: { visitProtocol: 1, context: null } })
        case '/api/venue/me': return route.fulfill({ json: { userId: actor, venues: guest ? [] : [venue] } })
        case '/api/venue/1/dashboard':
          return route.fulfill({ json: { ...venue, userId: actor, monitoringVersion: 3, eventCapacity: 256, attentionComplete: true,
            attentionTotalAtLeast: 0, attention: [], bookingsPending: 0, refreshedAt: at } })
        case prefix + '/threads': return route.fulfill({ json: { items: [thread] } })
        case prefix + '/booking-threads':
          expect(searchParams.get('bookingIds')).toBe('21')
          checks++
          return route.fulfill({ json: { items: [{ bookingId: 21, status: 'WITH_THREAD', thread }] } })
        case prefix + '/threads/92':
          if (guest) expect(searchParams.get('surface')).toBe('CONVERSATIONS')
          else expect(searchParams.get('bookingId')).toBe('21')
          thread.unreadCount = 0
          opens++
          return route.fulfill({ json: { thread, messages } })
        case prefix + '/threads/92/messages': {
          const body = route.request().postDataJSON()
          writes.push(body.clientMessageId)
          if (writes.length === 1) {
            messages.push({ ...messages[0], authorRole: guest ? 'GUEST' : 'VENUE', messageId: 26, text: body.message })
            thread.lastMessageAt = '2030-01-10T16:05:00Z'
            return route.abort('failed')
          }
          return route.fulfill({ json: { thread, message: messages[25], queued: false } })
        }
        default: return route.fulfill({ json: { items: [], unreadCount: 0 } })
      }
    })
    await page.goto(`?mode=${mode}#/messages?threadId=92${guest ? '' : '&bookingId=21&bookingVenue=1'}`)
    const detail = page.locator('.venue-messages-detail')
    const draft = detail.locator('[data-booking-composer]')
    const feed = detail.locator('.venue-support-messages')
    const send = detail.locator('[data-booking-send]')
    await draft.fill('Скоро будем.')
    await expect.poll(() => checks).toBeGreaterThan(0)
    expect(opens).toBe(1)
    await expect.poll(() => feed.evaluate(node => node.scrollTop)).toBeGreaterThan(55)
    expect(await feed.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(2)
    await feed.evaluate(node => { node.scrollTop = 55 })
    thread.booking = { ...thread.booking, displayLabel: 'Бронь №21 · 20:30', partySize: 3 }
    await expect(detail).toContainText('20:30')
    await expect(detail).toContainText('3 гостя')
    await expect(draft).toHaveValue('Скоро будем.')
    await expect(draft).toBeFocused()
    messages.push({ ...messages[0], messageId: 25, text: 'Поменялось время.' })
    thread.unreadCount = 1
    await expect(feed).toContainText('Поменялось время.')
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue('Скоро будем.')
    expect(thread.unreadCount).toBe(0)
    await send.click()
    await expect(detail).toContainText('повторите отправку без изменений')
    await expect(feed).toContainText('Скоро будем.')
    await expect(draft).toHaveValue('Скоро будем.')
    expect(await feed.evaluate(node => node.scrollTop)).toBeCloseTo(55, 0)
    await send.click()
    await expect(draft).toHaveValue('')
    expect(writes[0]).toBeTruthy()
    expect(writes).toEqual([writes[0], writes[0]])
    await expect(feed.getByText('Скоро будем.', { exact: false })).toHaveCount(1)
    const allowedOpens = opens
    thread.venueId = 2
    thread.unreadCount = 1
    await expect(page.getByText(/Переписка недоступна/)).toBeVisible()
    await expect(feed).toHaveCount(0)
    expect(opens).toBe(allowedOpens)
    if (guest) {
      thread.venueId = 1
      await detail.getByRole('button', { name: 'Обновить переписку' }).click()
      await draft.fill('Личный черновик')
      await page.evaluate(() => {
        const app = (window as any).Telegram.WebApp
        app.initDataUnsafe.user.id = 7002
        app.initData = new URLSearchParams({ user: JSON.stringify({ id: 7002 }) }).toString()
        window.dispatchEvent(new Event('pageshow'))
      })
      await expect(page.getByText('Откройте чаты из своего текущего профиля.')).toBeVisible()
      await expect(feed).toHaveCount(0)
      await expect(draft).toHaveCount(0)
    }
  })
}
