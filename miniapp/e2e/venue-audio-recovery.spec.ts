import { expect, test, type Page } from '@playwright/test'

type ResumeBehavior = 'run' | 'reject' | 'hold'
type AudioHarness = {
  resumes: number
  contexts: number
  closed: number
  tones: number
  behavior: ResumeBehavior
  finish: (() => void) | null
  suspend: () => void
  emit: (event: string) => void
  dispose: () => void
}

declare global {
  interface Window {
    venueAudio: AudioHarness
  }
}

async function fixture(page: Page, preference: { enabled: boolean; volume: number }) {
  await page.addInitScript(preference => {
    const key = `hookah:venue-audio:v1:${JSON.stringify([location.origin, 103])}`
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(preference))
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:103`,
      JSON.stringify({ token: 'synthetic', expiresAtEpochSeconds: 4102444800 }))
    const handlers = new Map<string, Set<() => void>>()
    const harness: AudioHarness = {
      contexts: 0, resumes: 0, closed: 0, tones: 0, behavior: 'run', finish: null,
      suspend() {}, emit(event) { handlers.get(event)?.forEach(handler => handler()) }, dispose() {}
    }
    window.venueAudio = harness
    class AudioMock {
      state = 'suspended'
      currentTime = 0
      destination = {}
      onstatechange: (() => void) | null = null
      constructor() {
        harness.contexts++
        harness.suspend = () => { this.state = 'suspended'; this.onstatechange?.() }
      }
      async resume() {
        harness.resumes++
        if (harness.behavior === 'reject') throw new Error('autoplay')
        if (harness.behavior === 'hold') await new Promise<void>(resolve => { harness.finish = resolve })
        this.state = 'running'
        this.onstatechange?.()
      }
      async close() { harness.closed++; this.state = 'closed' }
      createGain() {
        return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }
      }
      createOscillator() {
        return {
          frequency: { setValueAtTime() {} }, connect() {}, disconnect() {},
          start() { harness.tones++ },
          stop() { queueMicrotask(() => this.onended?.()) },
          onended: null as (() => void) | null
        }
      }
    }
    Object.assign(window, { AudioContext: AudioMock, Telegram: { WebApp: {
      initDataUnsafe: { user: { id: 103 } },
      onEvent(event: string, handler: () => void) {
        if (!handlers.has(event)) handlers.set(event, new Set())
        handlers.get(event)!.add(handler)
      },
      offEvent(event: string, handler: () => void) { handlers.get(event)?.delete(handler) }
    } } })
  }, preference)
  await page.route('**/miniapp/audio-recovery*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <main class="venue-owner-shell">
      <button id="work">Рабочее действие</button><output id="actions">0</output><div id="monitor"></div>
    </main>
    <script type="module">
      import { mountVenueEventMonitor } from '/miniapp/src/shared/venueEventMonitor.ts'
      const monitor = mountVenueEventMonitor({
        root: document.querySelector('#monitor'), backendUrl: location.origin,
        isDebug: false, access: { venueId: 1, role: 'OWNER', permissions: ['ORDER_QUEUE_VIEW'] },
        userId: 103, onAccessChanged() {},
      })
      monitor.setCompact(true)
      window.venueAudio.dispose = monitor.dispose
      const actions = document.querySelector('#actions')
      document.querySelector('#work').addEventListener('click', () => { actions.value = String(Number(actions.value) + 1) })
    </script>
  ` }))
  await page.route('**/api/venue/1/dashboard*', route => route.fulfill({ json: {
    venueId: 1, userId: 103, role: 'OWNER', permissions: ['ORDER_QUEUE_VIEW'], monitoringVersion: 3,
    eventCapacity: 256, attentionComplete: true, attentionTotalAtLeast: 1,
    attention: [{ id: 'call:1', kind: 'STAFF_CALL_CREATED', callId: 1, tableNumber: 1, createdAt: new Date().toISOString() }]
  } }))
  await page.goto('audio-recovery')
  await expect(page.locator('.venue-alert-status')).toContainText('Связь есть.')
}

const state = (page: Page) => page.locator('.venue-alerts')
const work = (page: Page) => page.getByRole('button', { name: 'Рабочее действие' })
const sound = (page: Page) => page.getByRole('button', { name: /^События и звук/ })
const counters = (page: Page) => page.evaluate(() => {
  const { contexts, resumes, closed, tones } = window.venueAudio
  return { contexts, resumes, closed, tones }
})
const storedSound = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem(
  `hookah:venue-audio:v1:${JSON.stringify([location.origin, 103])}`
) ?? '{}'))

test('saved sound restores at the first trusted work click and foreground resumes the same context', async ({ page }) => {
  await fixture(page, { enabled: true, volume: 0.5 })
  await page.reload()
  await expect(page.locator('.venue-alert-status')).toContainText('Связь есть.')
  await expect(sound(page)).toHaveAccessibleName('События и звук. Разрешить звук')
  await work(page).dispatchEvent('click')
  await expect(page.locator('#actions')).toHaveText('1')
  expect(await counters(page)).toEqual({ contexts: 0, resumes: 0, closed: 0, tones: 0 })
  await work(page).click()
  await expect(page.locator('#actions')).toHaveText('2')
  await expect(sound(page)).toHaveAccessibleName('События и звук. Звук включён')
  await work(page).click()
  expect(await counters(page)).toEqual({ contexts: 1, resumes: 1, closed: 0, tones: 0 })
  await page.evaluate(() => { window.venueAudio.emit('deactivated'); window.venueAudio.suspend() })
  await expect(state(page)).toHaveAttribute('data-sound', 'activation')
  await page.evaluate(() => window.venueAudio.emit('activated'))
  await expect(state(page)).toHaveAttribute('data-sound', 'ready')
  expect(await counters(page)).toEqual({ contexts: 1, resumes: 2, closed: 0, tones: 0 })
  expect(await storedSound(page)).toEqual({ enabled: true, volume: 0.5 })
})

for (const preference of [{ enabled: false, volume: 0.5 }, { enabled: true, volume: 0 }]) {
  test(`explicitly quiet sound preference ${JSON.stringify(preference)} stays quiet after reload and work clicks`, async ({ page }) => {
    await fixture(page, preference)
    await page.reload()
    await expect(state(page)).toHaveAttribute('data-sound', 'off')
    const label = preference.enabled ? 'Громкость звука 0' : 'Звук выключен'
    await expect(sound(page)).toHaveAccessibleName(`События и звук. ${label}`)
    await work(page).click()
    await page.evaluate(() => { window.venueAudio.emit('deactivated'); window.venueAudio.emit('activated') })
    expect(await counters(page)).toEqual({ contexts: 0, resumes: 0, closed: 0, tones: 0 })
    if (!preference.enabled) {
      await sound(page).click()
      await page.getByText('Оповещения на этом устройстве', { exact: true }).click()
      await page.getByRole('button', { name: 'Проверить звук' }).click()
      await expect.poll(async () => (await counters(page)).tones).toBe(1)
      await expect(state(page)).toHaveAttribute('data-sound', 'off')
    }
    expect(await storedSound(page)).toEqual(preference)
  })
}

test('rejected and stalled resume remain retryable without accepting late success', async ({ page }) => {
  await fixture(page, { enabled: true, volume: 0.5 })
  await page.evaluate(() => { window.venueAudio.behavior = 'reject' })
  await work(page).click()
  await expect.poll(async () => (await counters(page)).closed).toBe(1)
  await expect(state(page)).toHaveAttribute('data-sound', 'activation')
  await page.clock.install()
  await page.evaluate(() => { window.venueAudio.behavior = 'hold' })
  await sound(page).click()
  const resume = page.getByRole('dialog').getByRole('button', { name: 'Разрешить звук', exact: true })
  await expect(resume).toBeDisabled()
  await page.clock.runFor(2100)
  await expect(resume).toBeEnabled()
  await expect(page.getByRole('dialog').getByText(/Браузер не разрешил или прервал звук/)).toBeVisible()
  await page.evaluate(() => window.venueAudio.finish?.())
  await expect(state(page)).toHaveAttribute('data-sound', 'activation')
  expect(await counters(page)).toEqual({ contexts: 2, resumes: 2, closed: 2, tones: 0 })
  expect(await storedSound(page)).toEqual({ enabled: true, volume: 0.5 })
  await page.evaluate(() => { window.venueAudio.behavior = 'run' })
  await resume.click()
  await expect(state(page)).toHaveAttribute('data-sound', 'ready')
  expect(await counters(page)).toEqual({ contexts: 3, resumes: 3, closed: 2, tones: 1 })
})

for (const action of ['OFF', 'dispose', 'background']) {
  test(`${action} cancels a pending resume and ignores its late result`, async ({ page }) => {
    await fixture(page, { enabled: true, volume: 0.5 })
    await page.evaluate(() => { window.venueAudio.behavior = 'hold' })
    await sound(page).click()
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Разрешить звук', exact: true })).toBeDisabled()
    if (action === 'OFF') await page.getByRole('button', { name: 'Выключить звук' }).click()
    else if (action === 'dispose') await page.evaluate(() => window.venueAudio.dispose())
    else await page.evaluate(() => window.venueAudio.emit('deactivated'))
    await page.evaluate(() => window.venueAudio.finish?.())
    expect(await counters(page)).toEqual({ contexts: 1, resumes: 1, closed: 1, tones: 0 })
    if (action === 'dispose') await expect(state(page)).toHaveCount(0)
    else if (action === 'OFF') await expect(state(page)).toHaveAttribute('data-sound', 'off')
    else {
      await page.evaluate(() => window.venueAudio.emit('activated'))
      await expect(state(page)).toHaveAttribute('data-sound', 'activation')
    }
    expect((await storedSound(page)).enabled).toBe(action !== 'OFF')
  })
}
