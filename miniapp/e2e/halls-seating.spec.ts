import { expect, test, type Page } from '@playwright/test'
import wire from './fixtures/seating-http.json' with { type: 'json' }
import type { HallState, SeatingCommand } from '../src/shared/api/seating'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
const initial = () => structuredClone(wire.empty) as HallState
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64')
async function mount(page: Page, mode = 'work', role = 'OWNER', venue = 1, navigate = true, user = 1001, hash = '',
  permissions = ['TABLE_VIEW', 'BOOKING_VIEW', 'BOOKING_MANUAL_CREATE', 'SEATING_OPERATE', 'ORDER_QUEUE_VIEW', 'ORDER_STATUS_UPDATE']) {
  await page.route('**/miniapp/hall-test', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/miniapp/src/style.css"><link rel="stylesheet" href="/miniapp/src/theme.css"></head><body><div id="test-root"></div></body></html>' }))
  if (navigate) await page.goto(`hall-test${hash}`)
  await page.evaluate(async ({ mode, role, venue, user, permissions }) => {
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:unknown`, JSON.stringify({ token: 'synthetic', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 }))
    const themePath = '/miniapp/src/shared/ui/appTheme.ts'
    const { bindAppTheme } = await import(themePath)
    Reflect.get(window, 'themeDispose')?.()
    Reflect.set(window, 'themeDispose', bindAppTheme(document.documentElement))
    const path = '/miniapp/src/screens/venueHall.ts'
    const module = await import(path)
    Reflect.get(window, 'hallDispose')?.()
    Reflect.set(window, 'hallDispose', module.renderVenueHall({ root: document.querySelector('#test-root'), backendUrl: location.origin, venueId: venue, userId: user, mode,
      access: { venueId: venue, role, permissions } }))
  }, { mode, role, venue, user, permissions })
}
async function api(page: Page, state: HallState, mutate?: (cmd: SeatingCommand) => void) {
  const commands: SeatingCommand[] = []
  await page.route('**/api/venue/*/hall', r => r.fulfill({ json: state }))
  await page.route('**/api/venue/*/hall/booking-availability/*', route => {
    const bookingId = Number(new URL(route.request().url()).pathname.split('/').at(-1))
    const booking = state.bookings.find(item => item.id === bookingId)!
    if (booking.agreedEndAt == null && booking.tableId == null && state.rules.limitDuration) {
      return route.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'У этой записи нет сохранённого окончания.' } } })
    }
    return route.fulfill({ json: {
      venueId: state.venueId, timezone: state.timezone, bookingRevision: booking.revision,
      agreedEndAt: booking.agreedEndAt, halls: state.halls,
      tables: state.tables.filter(table => table.active).map(table => ({ ...table, state: 'AVAILABLE', reason: null }))
    } })
  })
  await page.route('**/api/venue/*/hall/commands', async r => { const cmd = r.request().postDataJSON(); commands.push(cmd); mutate?.(cmd); await r.fulfill({ json: { id: cmd.id ?? 10, revision: (cmd.revision ?? -1) + 1 } }) })
  await page.route('**/api/venue/*/hall/*/plans/*', r => r.fulfill({ contentType: 'image/png', body: image }))
  return commands
}

function seatedHall() {
  const state = initial()
  const table = state.tables[1]
  table.state = 'OCCUPIED'
  table.seating = { id: 41, tableId: 2, visitId: 42, tableSessionId: 73, bookingId: null, partySize: 2,
    startedAt: '2030-01-07T15:00:00Z', agreedEndAt: null, revision: 0 }
  state.visits = [{ id: 42, bookingId: null, bookingNumber: null, guestName: null, partySize: 2,
    arrivedAt: table.seating.startedAt, reservedTableId: null, seating: table.seating, activeOrderId: null, activeCallIds: [] }]
  return state
}

test('browser guest code stays out of drafts and only confirms the displayed seating once', async ({ page }) => {
  const commands = await api(page, seatedHall())
  const requests: unknown[] = []
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/visits/42/tabs?*', r => r.fulfill({ json: { tabs: [] } }))
  await page.route('**/api/venue/1/hall/browser-guest', async route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().headers().authorization).toBe('Bearer synthetic')
    requests.push(route.request().postDataJSON())
    if (requests.length === 1) return route.fulfill({ status: 409, json: { error: { code: 'CONFLICT' } } })
    await pending
    await route.fulfill({ json: { confirmed: true } })
  })
  await mount(page, 'work', 'STAFF', 1, true, 1001, '#/hall?work=table&tableVenue=1&tableId=2&workVisitId=42')
  const panel = page.locator('[data-work-table="2"] .venue-guest-confirmation')
  await panel.getByText('Подключить гостя по коду').click()
  await expect(panel).toContainText('гость за столом №3')
  const field = panel.getByLabel('6 цифр с экрана гостя')
  const confirm = panel.getByRole('button', { name: 'Подтвердить гостя' })
  for (const invalid of ['12345', '123a56', '0000001']) {
    await field.fill(invalid)
    await expect(confirm).toBeDisabled()
  }
  await field.fill('012345')
  expect(requests).toEqual([])
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain('012345')
  await confirm.click()
  await expect(panel.getByRole('status')).toContainText('Сверьте стол')
  await expect(field).toHaveValue('')
  await field.fill('056789')
  await confirm.click()
  await expect(field).toBeDisabled()
  await expect(confirm).toBeDisabled()
  await expect.poll(() => requests.length).toBe(2)
  release()
  await expect(panel.getByRole('status')).toHaveText('Гость подключён к столу №3.')
  await expect(field).toHaveValue('')
  expect(requests).toEqual([{ tableId: 2, sessionId: 73, code: '012345' }, { tableId: 2, sessionId: 73, code: '056789' }])
  expect(commands).toEqual([])
  expect(page.url()).not.toMatch(/012345|056789/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('browser guest confirmation requires a physical seating and seating permission, revocation removes access', async ({ page }) => {
  const state = seatedHall()
  await api(page, state)
  await page.route('**/api/venue/1/hall/browser-guest', r => r.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } }))
  const open = page.getByText('Подключить гостя по коду')
  await mount(page, 'work', 'STAFF', 1, true, 1001, '#/hall?work=table&tableVenue=1&tableId=2', ['TABLE_VIEW'])
  await expect(page.locator('[data-work-table="2"]')).toBeVisible()
  await expect(open).toHaveCount(0)
  await mount(page, 'work', 'STAFF')
  await page.locator('[data-hall-table-id="1"]').getByText('Действия со столом').click()
  await expect(page.getByText('Посадить без брони')).toBeVisible()
  await expect(open).toHaveCount(0)
  await page.locator('[data-hall-table-id="2"]').getByText('Действия со столом').click()
  await open.click()
  await page.getByLabel('6 цифр с экрана гостя').fill('011223')
  await page.getByRole('button', { name: 'Подтвердить гостя' }).click()
  await expect(page.getByText(/Нет доступа к подтверждению гостей/)).toBeVisible()
  await expect(open).toHaveCount(0)
})

test('real wire defaults show unknown values and separate future reserve from occupied state', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  state.tables[0].capacity = null
  state.tables[2].state = 'PREPARING'; state.tables[2].reason = 'Стол освобождён. Подготовка до 20:10.'
  await api(page, state); await mount(page)
  await expect(page.getByText('Мест: неизвестно · Свободен сейчас')).toBeVisible()
  await expect(page.getByText('Мест: 4 · Подготовка стола')).toBeVisible()
  await expect(page.getByText('Создана сотрудником', { exact: false })).toBeVisible()
  await expect(page.getByText('+70000000000', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Добавить бронь', exact: true })).toBeVisible()
})

test('targeted booking and first middle last table reveal the matching editor on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  const state = structuredClone(wire.booked) as HallState
  const booking = state.bookings[0]
  booking.tableId = null
  state.unresolvedBookings = 1
  state.rules.guestTableChoice = false
  state.tables = Array.from({ length: 5 }, (_, i) => ({
    ...state.tables[0], id: i + 1, number: i + 101, capacity: null
  }))
  const commands = await api(page, state, command => {
    if (command.action === 'ASSIGN_BOOKING_TABLE') {
      booking.tableId = command.tableId ?? null
      booking.revision++
    }
  })
  await mount(page, 'work', 'OWNER', 1, true, 1001, `#/hall?bookingId=${booking.id}&bookingVenue=1`)
  await expect(page.getByText('Будущая бронь не означает занятость сейчас.', { exact: false })).toBeVisible()
  const target = page.locator(`[data-hall-booking-id="${booking.id}"]`)
  await expect(target).toHaveClass(/order-send-highlight/)
  const editor = page.locator('.hall-editor')
  await target.getByRole('link', { name: 'Назначить или изменить стол' }).click()
  await expect(page).toHaveURL(/bookingAction=assign$/)
  await mount(page, 'work', 'OWNER', 1, false)
  await expect(editor.getByRole('heading', { name: 'Назначение стола' })).toBeInViewport()
  await expect(editor.getByRole('heading')).toBeFocused()
  await expect(page.getByRole('button', { name: 'Добавить бронь' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Действия со столом' })).toHaveCount(0)
  await expect(editor.locator('input')).toHaveCount(0)
  await expect(editor).toContainText('До 07.01.2030, 22:00 · гостей: 2')
  await expect(editor.getByRole('button', { name: 'Сохранить назначение' })).toBeDisabled()
  await editor.getByLabel('Стол для гостей').selectOption('1')
  await expect(editor.getByText('Вместимость не настроена.', { exact: true })).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Сохранить назначение' })).toBeEnabled()
  await expect(editor.getByRole('link', { name: 'Открыть настройки столов' })).toHaveCount(0)
  await editor.getByLabel('Стол для гостей').selectOption('3')
  await editor.getByRole('button', { name: 'Сохранить назначение' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0]).toEqual({ requestId: expect.any(String), action: 'ASSIGN_BOOKING_TABLE', id: booking.id, revision: 0, tableId: 3 })
  await expect(page).toHaveURL(/#\/bookings\?bookingId=1&bookingVenue=1$/)
  await mount(page, 'work', 'OWNER', 1, true, 1001, '#/hall?bookingId=1&bookingVenue=1&bookingAction=assign')
  await expect(editor).toContainText('Назначен стол №103')
  await editor.getByLabel('Стол для гостей').selectOption('5')
  await editor.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(page).toHaveURL(/#\/bookings\?bookingId=1&bookingVenue=1$/)
  expect(commands).toHaveLength(1)
  await mount(page)
  for (const id of [1, 3, 5]) {
    const row = page.locator(`[data-hall-table-id="${id}"]`)
    const trigger = row.getByRole('button', { name: 'Действия со столом' })
    await trigger.click()
    expect(await row.evaluate(el => el.nextElementSibling?.classList.contains('hall-editor'))).toBe(true)
    await expect(editor.getByRole('heading', { name: new RegExp(`Стол №${id + 100}`) })).toBeInViewport()
    await expect(editor.getByRole('heading')).toBeFocused()
    await expect(editor.getByText('Бронь №', { exact: false })).toHaveCount(0)
    await editor.getByRole('button', { name: 'К списку столов' }).click()
    await expect(trigger).toBeFocused()
  }
  await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click()
  await expect(editor.getByRole('heading', { name: 'Добавить согласованную бронь' })).toBeInViewport()
  await expect(editor.getByLabel('Имя или обозначение гостя')).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Создать подтверждённую бронь' })).toBeEnabled()
  state.bookings.push({ ...booking, id: 99, tableId: null })
  await mount(page, 'rules')
  await expect(page.getByRole('link', { name: 'Открыть зал и назначить столы' })).toHaveAttribute('href', '#/hall')
  expect(commands).toHaveLength(1)
})

test('table assignment permits low capacity and still handles period conflicts and missing legacy terms', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const booking = state.bookings[0]
  booking.tableId = null
  state.tables[0].capacity = 1
  const hash = `#/hall?bookingId=${booking.id}&bookingVenue=1&bookingAction=assign`
  const sent: SeatingCommand[] = []
  await api(page, state)
  await page.route('**/api/venue/1/hall/commands', async route => {
    const command = route.request().postDataJSON() as SeatingCommand
    sent.push(command)
    if (sent.length === 1) {
      await route.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'Стол зарезервирован на этот интервал. Выберите другой стол.' } } })
      return
    }
    booking.tableId = command.tableId ?? null
    booking.revision++
    await route.fulfill({ json: { id: booking.id, revision: booking.revision } })
  })
  await mount(page, 'work', 'OWNER', 1, true, 1001, hash)
  const editor = page.locator('.hall-editor')
  const table = editor.getByLabel('Стол для гостей')
  const save = editor.getByRole('button', { name: 'Сохранить назначение' })
  await table.selectOption(String(state.tables[0].id))
  await expect(editor).toContainText('Гостей больше, чем указано мест: 2 / 1.')
  await expect(save).toBeEnabled()
  await save.click()
  await expect(page.getByText('Стол зарезервирован на этот интервал.', { exact: false })).toBeVisible()
  await expect(save).toBeDisabled()
  await page.getByRole('button', { name: 'Проверил изменения, продолжить' }).click()
  await table.selectOption(String(state.tables[2].id))
  await save.click()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  expect(sent.map(command => command.tableId)).toEqual([state.tables[0].id, state.tables[2].id])
  await mount(page, 'work', 'STAFF', 1, true, 1002, hash)
  await expect(page.getByText('Это действие недоступно для выбранной брони.', { exact: false })).toBeVisible()
  await expect(save).toHaveCount(0)
  state.tables.forEach(table => { table.capacity = null })
  await mount(page, 'work', 'OWNER', 1, true, 1001, hash)
  await editor.getByLabel('Стол для гостей').selectOption(String(state.tables[0].id))
  await expect(editor.getByText('Вместимость не настроена.', { exact: true })).toBeVisible()
  await expect(save).toBeEnabled()
  booking.tableId = null
  booking.agreedEndAt = null
  await mount(page, 'work', 'OWNER', 1, true, 1001, hash)
  await expect(editor).toContainText('Условия окончания неизвестны')
  await expect(editor.getByRole('link', { name: 'Открыть условия брони' })).toHaveAttribute('href', /bookingAction=terms$/)
  await expect(save).toHaveCount(0)
  state.tables[2].capacity = 4
  await editor.getByRole('link', { name: 'Открыть условия брони' }).click()
  await mount(page, 'work', 'OWNER', 1, false)
  await expect(editor.getByRole('heading', { name: 'Условия брони' })).toBeFocused()
  await expect(editor.getByLabel('Согласованное окончание', { exact: true })).toBeVisible()
  await editor.getByLabel('Стол для гостей').selectOption(String(state.tables[2].id))
  await expect(editor.getByText('Укажите согласованное время окончания.')).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Сохранить условия и стол' })).toBeDisabled()
  expect(sent).toHaveLength(2)
})

test('assigned booking arrival works with no capacity or fewer places than guests', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const booking = state.bookings[0]
  booking.tableId = state.tables[0].id
  const editor = page.locator('.hall-editor')
  const hash = `#/hall?bookingId=${booking.id}&bookingVenue=1&bookingAction=seat`
  const sent = await api(page, state)
  for (const capacity of [null, 1]) {
    state.tables[0].capacity = capacity
    await mount(page, 'work', 'STAFF', 1, true, 1002, hash)
    await expect(editor.getByRole('heading', { name: 'Посадка гостей' })).toBeInViewport()
    await expect(editor.getByLabel('Стол для гостей')).toHaveValue(String(booking.tableId))
    await expect(editor).toContainText(capacity == null ? 'Вместимость не настроена.' : 'Гостей больше, чем указано мест: 2 / 1.')
    await expect(editor.getByRole('link', { name: 'Открыть настройки столов' })).toHaveCount(0)
    const seat = editor.getByRole('button', { name: 'Подтвердить посадку' })
    await expect(seat).toBeEnabled()
    await seat.click()
    await expect(page).toHaveURL(/#\/hall\?bookingVenue=1&visitBookingId=1$/)
  }
  expect(sent).toHaveLength(2)
  for (const command of sent) {
    expect(command).toMatchObject({ action: 'SEAT', bookingId: booking.id, tableId: booking.tableId, revision: booking.revision })
    expect(command).not.toHaveProperty('partySize')
    expect(command).not.toHaveProperty('localEnd')
  }
})

test('current visit stays visible after arrival and can be seated or finished', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const booking = state.bookings[0]
  booking.status = 'CONFIRMED'
  const table = state.tables.find(t => t.id === booking.tableId)!
  table.capacity = null
  const arrivedAt = '2030-01-07T15:30:00Z'
  const commands = await api(page, state, command => {
    if (command.action === 'ARRIVE') {
      booking.status = 'SEATED'
      booking.revision++
      state.visits = [{
        id: 42, bookingId: booking.id, bookingNumber: booking.displayNumber ?? null, guestName: 'Гость',
        partySize: booking.partySize, arrivedAt, reservedTableId: booking.tableId,
        seating: null, activeOrderId: null, activeCallIds: []
      }]
    }
    if (command.action === 'SEAT') {
      state.visits![0].seating = {
        id: 35, tableId: table.id, visitId: 42, tableSessionId: 70, bookingId: booking.id,
        partySize: 2, startedAt: '2030-01-07T16:00:00Z', agreedEndAt: booking.agreedEndAt, revision: 0
      }
    }
    if (command.action === 'RELEASE') state.visits = []
  })
  const editor = page.locator('.hall-editor')
  await mount(page, 'work', 'STAFF', 1, true, 1002, `#/hall?bookingId=${booking.id}&bookingVenue=1&bookingAction=seat`)
  await editor.getByRole('button', { name: 'Отметить приход без посадки' }).click()
  await expect(page).toHaveURL(/visitBookingId=1$/)
  await mount(page, 'work', 'STAFF', 1, false, 1002)
  const visit = page.locator('[data-hall-visit-id="42"]')
  await expect(visit).toBeFocused()
  await expect(visit).toContainText('ожидает посадки')
  await visit.getByRole('button', { name: 'Посадить гостей' }).click()
  await expect(editor.getByRole('heading', { name: 'Посадка гостей' })).toBeFocused()
  await expect(visit.locator('xpath=following-sibling::*[1]')).toHaveClass(/hall-editor/)
  await expect(editor.getByRole('checkbox')).toHaveCount(0)
  await editor.getByLabel('Стол для гостей').selectOption(String(table.id))
  await editor.getByRole('button', { name: 'Подтвердить посадку' }).click()
  await expect(visit).toContainText('посадка:')
  await expect(visit).toContainText('Приход: 07.01.2030, 18:30')
  state.visits![0].activeOrderId = 71
  state.visits![0].activeCallIds = [9]
  await page.getByRole('button', { name: 'Обновить доступность' }).click()
  await expect(visit.getByRole('link', { name: 'Открыть заказ' })).toHaveAttribute('href', /orders\/71\?hallVisitId=42/)
  await expect(visit.getByRole('link', { name: 'Открыть вызов №9' })).toHaveAttribute('href',
    /#\/calls\?callId=9&callVenue=1&hallVisitId=42&hallVenue=1&.*hallTableId=/)
  await expect(visit.getByRole('button', { name: 'Гости ушли' })).toHaveCount(0)
  state.visits![0].activeOrderId = null
  state.visits![0].activeCallIds = []
  await page.getByRole('button', { name: 'Обновить доступность' }).click()
  page.once('dialog', dialog => dialog.accept())
  await visit.getByRole('button', { name: 'Гости ушли' }).click()
  await expect(visit).toHaveCount(0)
  expect(commands.map(command => command.action)).toEqual(['ARRIVE', 'SEAT', 'RELEASE'])
  expect(commands[1]).toMatchObject({ bookingId: booking.id, tableId: table.id, revision: booking.revision })
  expect(commands[1]).not.toHaveProperty('localEnd')
  expect(commands[1]).not.toHaveProperty('partySize')
})

test('uncertain departure can only retry the same visit', async ({ page }) => {
  const state = initial()
  state.visits = [42, 43].map(id => ({
    id, bookingId: null, bookingNumber: null, guestName: `Компания ${id}`, partySize: 2,
    arrivedAt: '2030-01-07T15:00:00Z', reservedTableId: null, seating: null, activeOrderId: null, activeCallIds: []
  }))
  await api(page, state)
  const sent: SeatingCommand[] = []
  await page.route('**/api/venue/1/hall/commands', async route => {
    const command: SeatingCommand = route.request().postDataJSON()
    sent.push(command)
    state.visits = state.visits!.filter(visit => visit.id !== command.id)
    if (sent.length === 1) await route.abort('failed')
    else await route.fulfill({ json: { id: command.id, revision: 0 } })
  })
  await mount(page, 'work', 'STAFF')
  const depart = async (id: number) => {
    const visit = page.locator(`[data-hall-visit-id="${id}"]`)
    await visit.getByText('Действия', { exact: true }).click()
    page.once('dialog', dialog => dialog.accept())
    await visit.getByRole('button', { name: 'Гости ушли' }).click()
  }
  await depart(42)
  const retry = page.getByRole('button', { name: 'Проверить результат повтором' })
  await expect(retry).toBeVisible()
  await depart(43)
  expect(sent).toHaveLength(1)
  await retry.click()
  await expect(page.locator('[data-hall-visit-id="42"]')).toHaveCount(0)
  await expect(page.locator('[data-hall-visit-id="43"]')).toBeVisible()
  expect(sent).toEqual([sent[0], sent[0]])
  expect(sent[0]).toMatchObject({ action: 'LEAVE_VISIT', id: 42 })
})

test('manual booking keeps input and uses one key after lost response and reload', async ({ page }) => {
  const state = initial(); state.tables[1].capacity = null; await api(page, state)
  const sent: SeatingCommand[] = []
  await page.route('**/api/venue/1/hall/commands', async r => { sent.push(r.request().postDataJSON()); if (sent.length === 1) await r.abort('failed'); else await r.fulfill({ json: { id: 9, revision: 0 } }) })
  await mount(page); await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click()
  await page.getByLabel('Имя или обозначение гостя').fill('Телефонный гость')
  await page.getByText('Дополнительные условия', { exact: true }).click()
  await page.getByLabel('Телефон (необязательно)', { exact: true }).fill('+70000000000')
  await page.getByLabel('Дата и время прихода', { exact: true }).fill('2030-01-07T20:00')
  await page.getByLabel('Стол для гостей').selectOption('2')
  await expect(page.locator('.hall-editor')).toContainText('Вместимость не настроена.')
  await page.getByRole('button', { name: 'Создать подтверждённую бронь' }).click()
  await expect(page.getByRole('button', { name: 'Проверить результат повтором' })).toBeVisible()
  await mount(page, 'work')
  await page.getByRole('button', { name: 'Проверить результат повтором' }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toEqual(sent[0])
  expect(sent[0]).toMatchObject({ action: 'MANUAL_BOOKING', tableId: 2, name: 'Телефонный гость', phone: '+70000000000', localStart: '2030-01-07T20:00' })
})

test('table basics preserve saved geometry and leave an unplaced table unplaced', async ({ page }) => {
  const state = initial(); state.halls = [{ id: 1, name: 'Главный', active: true, revision: 0, planId: 'synthetic', planWidth: 800, planHeight: 400 }]
  const layout = { x: .3, y: .4, width: .15, height: .2, rotation: 45, shape: 'ELLIPSE' } as const
  Object.assign(state.tables[0], { hallId: 1, layout })
  const commands = await api(page, state, cmd => {
    if (cmd.action !== 'TABLE') return
    const t = state.tables.find(t => t.id === cmd.id)!
    Object.assign(t, { layout: cmd.layout, hallId: cmd.hallId, capacity: cmd.capacity, revision: t.revision + 1 })
  })
  await mount(page, 'settings')
  const row = page.locator('[data-table-id="1"]')
  await row.getByRole('button', { name: 'Редактировать стол' }).click()
  await expect(row.getByLabel('Вместимость')).toBeVisible()
  await row.getByLabel('Вместимость').fill('5')
  await mount(page, 'settings')
  await expect(row.getByLabel('Вместимость')).toHaveValue('5')
  await expect(page.getByLabel('Поворот, градусы')).toHaveCount(0)
  await row.getByRole('button', { name: 'Сохранить стол' }).click()
  await expect(row.getByText('Сохранено.')).toBeVisible()
  expect(commands[0]).toMatchObject({ action: 'TABLE', id: 1, hallId: 1, capacity: 5, layout })

  const unplaced = page.locator('[data-table-id="2"]')
  await unplaced.getByRole('button', { name: 'Редактировать стол' }).click()
  await unplaced.getByLabel('Зал', { exact: true }).selectOption('1')
  await unplaced.getByRole('button', { name: 'Сохранить стол' }).click()
  await expect(unplaced.getByText('Сохранено.')).toBeVisible()
  expect(commands[1]).toMatchObject({ action: 'TABLE', id: 2, hallId: 1, layout: null })
})

test('manager manages inline cards in a long list and must acknowledge discarding a draft', async ({ page }) => {
  const state = initial()
  state.halls = [{ id: 1, name: 'Главный', active: true, revision: 0, planId: null, planWidth: null, planHeight: null }]
  state.tables = Array.from({ length: 40 }, (_, i) => ({ ...state.tables[0], id: i + 1, number: i + 101, hallId: 1 }))
  const commands = await api(page, state, cmd => {
    if (cmd.action === 'HALL') {
      const hall = state.halls.find(h => h.id === cmd.id)
      if (hall) Object.assign(hall, { name: cmd.name, revision: hall.revision + 1 })
      else state.halls.push({ id: 10, name: cmd.name!, active: true, revision: 0, planId: null, planWidth: null, planHeight: null })
    }
  })
  await mount(page, 'settings', 'MANAGER')
  await page.getByRole('button', { name: '+ Добавить зал', exact: true }).click()
  const create = page.getByText('Новый зал', { exact: true }).locator('..')
  await expect(create.getByLabel('Название зала')).toBeInViewport()
  await expect(create.getByRole('button', { name: 'Сохранить зал' })).toBeDisabled()
  await create.getByLabel('Название зала').fill('VIP-зал')
  await create.getByRole('button', { name: 'Сохранить зал' }).click()
  await expect(page.getByRole('heading', { name: 'VIP-зал' })).toBeVisible()
  const hall = page.locator('[data-hall-id="1"]')
  await hall.getByRole('button', { name: 'Редактировать зал: Главный' }).click()
  await hall.getByLabel('Название зала').fill('Основной зал')
  await hall.getByRole('button', { name: 'Сохранить зал' }).click()
  await expect(hall.getByRole('heading', { name: 'Основной зал' })).toBeVisible()
  expect(commands.map(cmd => [cmd.id, cmd.name])).toEqual([[undefined, 'VIP-зал'], [1, 'Основной зал']])

  const last = page.locator('[data-table-id="40"]')
  const previous = page.locator('[data-table-id="39"]')
  await last.getByRole('button', { name: 'Редактировать стол' }).click()
  await expect(last.getByLabel('Номер стола')).toBeInViewport()
  await last.getByLabel('Вместимость').fill('7')
  page.once('dialog', dialog => dialog.dismiss())
  await previous.getByRole('button', { name: 'Редактировать стол' }).click()
  await expect(last.getByLabel('Вместимость')).toHaveValue('7')
  await expect(previous.getByLabel('Вместимость')).toHaveCount(0)
  await last.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(last.getByRole('button', { name: 'Редактировать стол' })).toBeFocused()
  await expect(last.getByLabel('Вместимость')).toHaveCount(0)
  expect(commands).toHaveLength(2)
})

test('rule guidance false zero and staff boundary', async ({ page }) => {
  const state = initial(); const commands = await api(page, state)
  await mount(page, 'rules')
  await expect(page.getByText('Стол не освобождается автоматически по таймеру', { exact: false })).toBeVisible()
  await page.getByLabel('Использовать схему зала', { exact: true }).check()
  await page.getByLabel('Ограничивать длительность визита', { exact: true }).uncheck()
  await page.getByLabel('Перерыв между посадками, минут').fill('0')
  await page.getByRole('button', { name: 'Сохранить правила' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].rules).toMatchObject({ usePlan: true, limitDuration: false, bufferMinutes: 0 })
  await mount(page, 'rules', 'STAFF')
  await expect(page.getByRole('button', { name: 'Сохранить правила' })).toHaveCount(0)
})

test('upload previews before explicit confirmation and preserves old plan on upload failure', async ({ page }) => {
  const state = initial(); state.halls = [{ id: 1, name: 'Главный', active: true, revision: 3, planId: 'old', planWidth: 600, planHeight: 300 }]
  state.rules.usePlan = true
  state.tables[0].hallId = 1
  const commands = await api(page, state)
  let attempts = 0
  const keys: Array<string | undefined> = []
  await page.route('**/api/venue/1/hall/1/plans', async r => { attempts++; keys.push(r.request().headers()['idempotency-key']); if (attempts === 1) await r.fulfill({ status: 503, json: { error: { message: 'Хранилище недоступно' } } }); else await r.fulfill({ json: { id: 'new', width: 600, height: 300 } }) })
  await mount(page, 'settings')
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect(page.getByLabel('Стол для размещения')).toBeVisible()
  await page.getByRole('button', { name: 'Заменить', exact: true }).click()
  await expect(page.getByLabel('Стол для размещения')).toHaveCount(0)
  await page.getByLabel('Изображение плана').setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: image })
  await expect(page.getByAltText('Предпросмотр новой схемы')).toBeVisible()
  await page.getByRole('button', { name: 'Загрузить выбранный план' }).click()
  await expect(page.getByText('Хранилище недоступно')).toBeVisible(); expect(commands).toHaveLength(0)
  await page.getByRole('button', { name: 'Загрузить выбранный план' }).click()
  await expect(page.getByRole('button', { name: 'Подтвердить новую схему и разместить столы заново' })).toBeVisible(); expect(commands).toHaveLength(0)
  await page.getByRole('button', { name: 'Подтвердить новую схему и разместить столы заново' }).click()
  await expect.poll(() => commands.length).toBe(1); expect(commands[0]).toMatchObject({ action: 'PLAN', revision: 3, planId: 'new', confirmPlanReplacement: true })
  await expect(page.getByLabel('Стол для размещения')).toBeVisible()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
})

for (const theme of ['light', 'dark'] as const) test(`mobile ${theme} table operation conflict retains agreed end and release guidance`, async ({ page }) => {
  const state = initial(); const table = state.tables[0]; table.state = 'OCCUPIED'; table.seating = { id: 10, tableId: 1, visitId: 12, tableSessionId: 13, bookingId: null, partySize: 2, startedAt: '2030-01-07T15:00:00Z', agreedEndAt: '2030-01-07T17:00:00Z', revision: 0 }
  await api(page, state); await page.route('**/api/venue/1/hall/commands', r => r.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'Стол зарезервирован. Выберите другой стол.' } } }))
  await page.emulateMedia({ colorScheme: theme }); await mount(page, 'work', 'STAFF')
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme', theme)
  await page.getByRole('button', { name: 'Действия со столом' }).first().click()
  await page.getByLabel('Новое окончание (время заведения)').fill('2030-01-07T20:30')
  await page.getByRole('button', { name: 'Продлить посадку' }).click()
  await expect(page.getByText('Стол зарезервирован. Выберите другой стол.')).toBeVisible()
  await expect(page.getByLabel('Новое окончание (время заведения)')).toHaveValue('2030-01-07T20:30')
  await expect(page.getByText('Освобождение не является оплатой.', { exact: false })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('revoked access clears persisted drafts and ignores a disposed venue response', async ({ page }) => {
  const state = initial(); await api(page, state); await mount(page)
  await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click(); await page.getByLabel('Имя или обозначение гостя').fill('Private draft')
  await page.route('**/api/venue/1/hall', r => r.fulfill({ status: 403, json: { error: { message: 'Доступ отозван' } } }))
  await page.getByRole('button', { name: 'Обновить доступность' }).click(); await expect(page.getByText('Доступ отозван')).toBeVisible()
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('hookah:hall:1001:1:work'))).toBeNull()
  await mount(page, 'work', 'OWNER', 2); await expect(page.getByText('Private draft')).toHaveCount(0)
})

async function mountGuestChoice(page: Page, navigate = true) {
  await page.route('**/miniapp/guest-hall-test', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><head><meta charset="utf-8"><link rel="stylesheet" href="/miniapp/src/style.css"><link rel="stylesheet" href="/miniapp/src/theme.css"></head><body><section id="form"><label>Дата<input id="date" type="date" value="2030-01-07"></label><label>Время<input id="time" type="time" value="20:00"></label><label>Гостей<input id="party" type="number" value="2"></label><label>Комментарий<textarea id="comment"></textarea></label><p id="status"></p></section><button id="submit">Отправить заявку</button></body></html>' }))
  if (navigate) await page.goto('guest-hall-test')
  await page.evaluate(async () => {
    Reflect.set(window, 'Telegram', { WebApp: { initData: 'synthetic', initDataUnsafe: { user: { id: 1003 } } } })
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:1003`, JSON.stringify({ userId: 1003, token: 'synthetic', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 }))
    const themePath = '/miniapp/src/shared/ui/appTheme.ts'
    const { bindAppTheme } = await import(themePath)
    bindAppTheme(document.documentElement)
    const path = '/miniapp/src/shared/ui/guestTableChoice.ts'
    const { guestTableChoice } = await import(path)
    const ui = guestTableChoice(location.origin, 1, { formCard: document.querySelector('#form'), dateInput: document.querySelector('#date'), timeInput: document.querySelector('#time'), partySizeInput: document.querySelector('#party'), commentInput: document.querySelector('#comment'), status: document.querySelector('#status') })
    Reflect.set(window, 'guestChoiceDispose', ui.dispose)
    document.querySelector('#submit')!.addEventListener('click', () => { void ui.submit() })
  })
}

const guestAvailability = () => ({ venueId: 1, timezone: 'Europe/Moscow', enabled: true, scheduledAt: '2030-01-07T17:00:00Z', agreedEndAt: '2030-01-07T19:00:00Z', reason: null, halls: [], tables: initial().tables.map(t => ({ ...t, state: t.id === 2 ? 'UNAVAILABLE' : 'AVAILABLE', reason: t.id === 2 ? 'Стол зарезервирован.' : null })) })

test('guest selection does not reserve and conflict preserves inputs and permits another table', async ({ page }) => {
  await page.route('**/api/guest/venues/1/table-availability?*', r => r.fulfill({ json: guestAvailability() }))
  const sent: SeatingCommand[] = []
  await page.route('**/api/guest/venues/1/table-bookings', async r => { sent.push(r.request().postDataJSON()); if (sent.length === 1) await r.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'Этот стол уже занят. Выберите другой.' } } }); else await r.fulfill({ json: { id: 20, revision: 0 } }) })
  await mountGuestChoice(page)
  await expect(page.getByText('Визит до', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: /Стол №3/ })).toBeDisabled()
  await page.getByLabel('Комментарий', { exact: true }).fill('Синтетический комментарий')
  await page.getByRole('button', { name: /Стол №1,/ }).click(); expect(sent).toHaveLength(0)
  await page.getByLabel('Условия времени и вместимости понятны').check()
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(page.getByText('Этот стол уже занят. Выберите другой.')).toBeVisible()
  await expect(page.getByLabel('Комментарий', { exact: true })).toHaveValue('Синтетический комментарий')
  await page.getByRole('button', { name: /Стол №5,/ }).click()
  await page.getByLabel('Условия времени и вместимости понятны').check()
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(page.getByText('Заявка на выбранный стол отправлена.', { exact: false })).toBeVisible()
  expect(sent[0].tableId).toBe(1); expect(sent[1].tableId).toBe(3)
})

test('guest choice lets the venue pick a table for an open period', async ({ page }) => {
  const sent: SeatingCommand[] = []
  await page.route('**/api/guest/venues/1/table-availability?*', r => r.fulfill({ json: { ...guestAvailability(), agreedEndAt: null } }))
  await page.route('**/api/guest/venues/1/table-bookings', route => {
    sent.push(route.request().postDataJSON())
    return route.fulfill({ json: { id: 21, revision: 0 } })
  })
  await mountGuestChoice(page)
  await page.getByRole('button', { name: 'Стол подберёт заведение' }).click()
  await expect(page.getByText(/Окончание визита не ограничено/)).toBeVisible()
  await expect(page.getByLabel('Условия времени и вместимости понятны')).toBeHidden()
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect(page.getByText('Заявка отправлена без гарантии конкретного стола.')).toBeVisible()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ action: 'GUEST_BOOKING', tableId: null, partySize: 2 })
})

test('unknown guest submit locks inputs and repeats original operation after reload even when feature was disabled', async ({ page }) => {
  let enabled = true
  await page.route('**/api/guest/venues/1/table-availability?*', r => r.fulfill({ json: { ...guestAvailability(), enabled } }))
  const sent: SeatingCommand[] = []
  await page.route('**/api/guest/venues/1/table-bookings', async r => { sent.push(r.request().postDataJSON()); if (sent.length === 1) await r.abort('failed'); else await r.fulfill({ json: { id: 20, revision: 0 } }) })
  await mountGuestChoice(page); await page.getByRole('button', { name: /Стол №1,/ }).click()
  await page.getByLabel('Условия времени и вместимости понятны').check(); await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect.poll(() => sent.length).toBe(1); await expect(page.getByLabel('Дата', { exact: true })).toBeDisabled()
  enabled = false
  await mountGuestChoice(page)
  await expect(page.getByLabel('Дата', { exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Отправить заявку' }).click()
  await expect.poll(() => sent.length).toBe(2); expect(sent[1]).toEqual(sent[0])
})

test('late response from disposed venue cannot restore another venues content', async ({ page }) => {
  const state = initial(); await api(page, state); await mount(page)
  let release!: () => void
  let entered!: () => void
  const enteredPromise = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/venue/1/hall', async r => { entered(); await gate; await r.fulfill({ json: { ...state, tables: [{ ...state.tables[0], number: 999 }] } }) })
  await page.getByRole('button', { name: 'Обновить доступность' }).click(); await enteredPromise
  await page.route('**/api/venue/2/hall', r => r.fulfill({ json: { ...state, venueId: 2, tables: [{ ...state.tables[0], number: 42 }] } }))
  await mount(page, 'work', 'OWNER', 2, false)
  await expect(page.getByRole('heading', { name: /Стол №42/ })).toBeVisible()
  release()
  await expect(page.getByRole('heading', { name: /Стол №999/ })).toHaveCount(0)
})

test('touch placement, shapes, zoomed drag and reopening use actual image coordinates and physical identity', async ({ page, browserName }) => {
  const state = initial()
  state.rules.usePlan = true
  state.halls = [{ id: 1, name: 'Длинный зал', active: true, revision: 0, planId: 'synthetic', planWidth: 800, planHeight: 400 }]
  Object.assign(state.tables[0], { hallId: 1, layout: { x: .25, y: .5, width: .12, height: .2, rotation: 0, shape: 'RECTANGLE' } })
  Object.assign(state.tables[1], { hallId: 1 })
  const commands = await api(page, state, cmd => {
    const t = state.tables.find(t => t.id === cmd.id)!
    Object.assign(t, { layout: cmd.layout, revision: t.revision + 1 })
  })
  await mount(page, 'settings')
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  const canvas = page.locator('.hall-plan-canvas')
  const marker = page.getByRole('button', { name: /^Стол №1,/ })
  await expect(marker).toBeVisible()
  const before = (await canvas.boundingBox())!, hit = (await marker.boundingBox())!
  expect(hit.width / before.width).toBeCloseTo(.12, 2)
  expect(hit.height / before.height).toBeCloseTo(.2, 2)
  const touch = await marker.evaluate(e => ({ width: parseFloat(getComputedStyle(e, '::before').width), height: parseFloat(getComputedStyle(e, '::before').height) }))
  expect(touch.width).toBeGreaterThanOrEqual(44); expect(touch.height).toBeGreaterThanOrEqual(44)

  const list = page.getByLabel('Стол для размещения')
  await list.selectOption('2')
  await expect(list.locator('option:checked')).toHaveText('Стол 3 · Не размещён')
  expect(commands).toHaveLength(0)
  await canvas.tap({ position: { x: before.width * .72, y: before.height * .68 } })
  const newMarker = page.getByRole('button', { name: /^Стол №3,/ })
  await expect(newMarker).toBeVisible()
  await page.getByRole('button', { name: /Круг$/ }).click()
  const circle = (await newMarker.boundingBox())!
  expect(circle.height).toBeCloseTo(circle.width, 0)
  await page.getByRole('button', { name: /Овал$/ }).click()
  const oval = (await newMarker.boundingBox())!
  expect(oval.width).toBeGreaterThan(oval.height)
  await page.getByRole('button', { name: 'Увеличить стол' }).click()
  await page.getByText('Поворот и точная настройка').click()
  await page.getByLabel('Поворот, градусы').fill('30')
  await page.getByRole('button', { name: 'Сдвинуть влево' }).click()
  await page.getByRole('button', { name: 'Сохранить расположение' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0]).toMatchObject({ id: 2, number: 3, hallId: 1, layout: { shape: 'ELLIPSE', rotation: 30 } })
  expect(commands[0].layout!.x).toBeCloseTo(.70, 2)

  await page.getByRole('button', { name: 'Развернуть схему' }).click()
  await page.getByLabel('Масштаб схемы').fill('1.3')
  const rect = (await canvas.boundingBox())!, start = (await newMarker.boundingBox())!
  const fromX = start.x + start.width / 2, fromY = start.y + start.height / 2
  const toX = rect.x + rect.width * .55, toY = rect.y + rect.height * .48
  if (browserName === 'chromium') {
    const session = await page.context().newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y: fromY }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: toX, y: toY }] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await session.detach()
  } else {
    await page.mouse.move(fromX, fromY); await page.mouse.down()
    await page.mouse.move(toX, toY, { steps: 8 }); await page.mouse.up()
  }
  await page.getByRole('button', { name: 'Свернуть схему' }).click()
  await expect.poll(() => newMarker.evaluate(e => parseFloat((e as HTMLElement).style.left))).toBeCloseTo(55, 0)
  // Restore the edited draft across reload before committing it.
  await mount(page, 'settings')
  await expect.poll(() => newMarker.evaluate(e => parseFloat((e as HTMLElement).style.top))).toBeCloseTo(48, 0)
  await page.getByRole('button', { name: 'Сохранить расположение' }).click()
  await expect.poll(() => commands.length).toBe(2)
  expect(commands[1].layout!.x).toBeCloseTo(.55, 2); expect(commands[1].layout!.y).toBeCloseTo(.48, 2)
  await page.setViewportSize({ width: 360, height: 760 })
  await page.getByRole('button', { name: 'Список', exact: true }).click()
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect.poll(() => newMarker.evaluate(e => parseFloat((e as HTMLElement).style.left))).toBeCloseTo(55, 0)
  await expect(page.locator('.hall-marker')).toHaveCount(2)
})

test('walk in draft stays separate from booking with the same numeric id after reload', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const commands = await api(page, state)
  await mount(page, 'work', 'STAFF')
  await page.getByRole('button', { name: 'Действия со столом' }).first().click()
  await page.getByRole('button', { name: 'Посадить без брони' }).click()
  await page.getByLabel('Количество гостей').fill('3')
  await page.getByLabel('Согласованное окончание (необязательно)', { exact: true }).fill('2030-01-07T20:00')
  await mount(page, 'work', 'STAFF')
  await expect(page.getByLabel('Количество гостей')).toHaveValue('3')
  await expect(page.getByLabel('Стол для гостей')).toHaveValue('1')
  await page.getByRole('button', { name: 'Подтвердить посадку' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0]).toMatchObject({ action: 'SEAT', tableId: 1, partySize: 3 })
  expect(commands[0].bookingId).toBeUndefined()
})


test('denied command wins over a late successful private hall refresh', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  await api(page, state); await mount(page)
  await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click()
  await page.getByLabel('Имя или обозначение гостя').fill('Private pending')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let started = false
  await page.route('**/api/venue/1/hall', async r => { started = true; await held; await r.fulfill({ json: state }) })
  await page.getByRole('button', { name: 'Обновить доступность' }).click()
  await expect.poll(() => started).toBe(true)
  await page.route('**/api/venue/1/hall/commands', r => r.fulfill({ status: 403, json: { error: { message: 'Доступ отозван' } } }))
  await page.getByRole('button', { name: 'Создать подтверждённую бронь' }).click()
  await expect(page.getByText('Доступ отозван')).toBeVisible()
  const response = page.waitForResponse(r => r.url().endsWith('/api/venue/1/hall'))
  release(); await response
  await expect(page.getByText('+70000000000')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Добавить бронь', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('hookah:hall:1001:1:work'))).toBeNull()
})

test('guest denied access clears its draft and cannot fall back to ordinary submission', async ({ page }) => {
  await page.route('**/api/guest/venues/1/table-availability?*', r => r.fulfill({ json: guestAvailability() }))
  await mountGuestChoice(page)
  await page.getByLabel('Комментарий', { exact: true }).fill('Private guest draft')
  await page.route('**/api/guest/venues/1/table-availability?*', r => r.fulfill({ status: 403, json: { error: { message: 'Доступ отозван' } } }))
  await page.getByRole('button', { name: 'Проверить доступные столы' }).click()
  await expect(page.getByLabel('Комментарий', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Комментарий', { exact: true })).toBeDisabled()
  expect(await page.evaluate(() => sessionStorage.getItem('hookah:guest-booking:1003:1'))).toBeNull()
})

test('booking conflict between two clients refreshes revision preserves draft and requires explicit new attempt', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const terms = `#/hall?bookingId=${state.bookings[0].id}&bookingVenue=1&bookingAction=terms`
  const sent: SeatingCommand[] = []
  const second = await page.context().newPage()
  for (const client of [page, second]) {
    await api(client, state)
    await client.route('**/api/venue/1/hall/commands', async r => {
      const cmd = r.request().postDataJSON() as SeatingCommand; sent.push(cmd)
      const booking = state.bookings.find(b => b.id === cmd.id)!
      if (cmd.revision !== booking.revision) {
        await r.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'Состояние изменилось. Обновите данные; введённые значения сохранены.' } } }); return
      }
      booking.revision++; booking.tableId = cmd.tableId!; booking.partySize = cmd.partySize!
      booking.scheduledAt = new Date(cmd.localStart! + '+03:00').toISOString()
      booking.agreedEndAt = new Date(cmd.localEnd! + '+03:00').toISOString()
      await r.fulfill({ json: { id: booking.id, revision: booking.revision } })
    })
    await mount(client, 'work', 'OWNER', 1, true, 1001, terms)
  }
  await second.getByLabel('Начало (время заведения)', { exact: true }).fill('2030-01-07T20:30')
  await second.getByLabel('Согласованное окончание (необязательно)').fill('2030-01-07T22:30')
  await second.getByLabel('Количество гостей').fill('3')
  await second.getByLabel('Стол для гостей').selectOption('3')
  await page.getByLabel('Начало (время заведения)', { exact: true }).fill('2030-01-07T21:00')
  await page.getByLabel('Согласованное окончание (необязательно)').fill('2030-01-07T23:00')
  await page.getByRole('button', { name: 'Сохранить условия и стол' }).click()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  const firstAccepted = structuredClone(state.bookings[0])
  await second.getByRole('button', { name: 'Сохранить условия и стол' }).click()
  await expect(second.getByRole('button', { name: 'Проверил изменения, продолжить' })).toBeVisible()
  await expect(second.getByRole('button', { name: 'Сохранить условия и стол' })).toBeDisabled()
  expect(state.bookings[0]).toEqual(firstAccepted)
  expect(sent).toHaveLength(2)
  // Reload/dispose does not silently acknowledge a conflict or send the rejected operation again.
  await mount(second, 'work', 'OWNER', 1, true, 1001, terms)
  await expect(second.getByLabel('Начало (время заведения)', { exact: true })).toHaveValue('2030-01-07T20:30')
  await expect(second.getByLabel('Согласованное окончание (необязательно)')).toHaveValue('2030-01-07T22:30')
  await expect(second.getByLabel('Количество гостей')).toHaveValue('3')
  await expect(second.getByLabel('Стол для гостей')).toHaveValue('3')
  await expect(second.getByText('Сейчас на сервере:', { exact: false })).toBeVisible()
  await second.getByRole('button', { name: 'Проверил изменения, продолжить' }).click()
  expect(sent).toHaveLength(2)
  await second.getByRole('button', { name: 'Сохранить условия и стол' }).click()
  await expect(second.getByText('Сохранено.', { exact: true })).toBeVisible()
  expect(sent).toHaveLength(3)
  expect(sent[2].revision).toBe(firstAccepted.revision)
  expect(sent[2].requestId).not.toBe(sent[1].requestId)
  expect(state.bookings[0]).toMatchObject({ tableId: 3, partySize: 3, scheduledAt: '2030-01-07T17:30:00.000Z', agreedEndAt: '2030-01-07T19:30:00.000Z' })
  expect(state.bookings[0].guestName).toBe(firstAccepted.guestName)
  expect(state.bookings[0].phone).toBe(firstAccepted.phone)
  await second.close()
})

test('manual conflict keeps name phone comment and scoped draft across return and account switch', async ({ page }) => {
  const state = initial(); await api(page, state)
  const sent: SeatingCommand[] = []
  await page.route('**/api/venue/1/hall/commands', async r => {
    sent.push(r.request().postDataJSON())
    if (sent.length === 1) await r.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'Стол уже зарезервирован.' } } })
    else await r.fulfill({ json: { id: 50, revision: 0 } })
  })
  await mount(page)
  await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click()
  await page.getByLabel('Имя или обозначение гостя').fill('Synthetic draft')
  await page.getByText('Дополнительные условия', { exact: true }).click()
  await page.getByLabel('Телефон (необязательно)', { exact: true }).fill('+70000000001')
  await page.getByLabel('Комментарий (необязательно)', { exact: true }).fill('Synthetic comment')
  await page.getByLabel('Дата и время прихода', { exact: true }).fill('2030-01-07T20:00')
  await page.getByLabel('Согласованное окончание (необязательно)').fill('2030-01-07T22:00')
  await page.getByLabel('Количество гостей').fill('4')
  await page.getByLabel('Стол для гостей').selectOption('2')
  await page.getByRole('button', { name: 'Создать подтверждённую бронь' }).click()
  await expect(page.getByRole('button', { name: 'Проверил изменения, продолжить' })).toBeVisible()
  await mount(page, 'work', 'OWNER', 1, false, 1004)
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveCount(0)
  await mount(page, 'work', 'OWNER', 2, false)
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveCount(0)
  await mount(page, 'work', 'OWNER', 1, false)
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveValue('Synthetic draft')
  await expect(page.getByLabel('Телефон (необязательно)', { exact: true })).toHaveValue('+70000000001')
  await expect(page.getByLabel('Комментарий (необязательно)', { exact: true })).toHaveValue('Synthetic comment')
  await expect(page.getByLabel('Количество гостей')).toHaveValue('4')
  await expect(page.getByLabel('Стол для гостей')).toHaveValue('2')
  await page.getByRole('button', { name: 'Проверил изменения, продолжить' }).click()
  await page.getByLabel('Стол для гостей').selectOption('3')
  await page.getByRole('button', { name: 'Создать подтверждённую бронь' }).click()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  expect(sent[1]).toMatchObject({ ...sent[0], tableId: 3, requestId: sent[1].requestId })
  expect(sent[1].requestId).not.toBe(sent[0].requestId)
})

test('inline table conflict preserves the draft and resubmits only against an acknowledged fresh revision', async ({ page }) => {
  const state = initial()
  state.halls = [{ id: 1, name: 'Главный', active: true, revision: 0, planId: null, planWidth: null, planHeight: null }]
  const commands = await api(page, state)
  const originalRevision = state.tables[0].revision
  await page.route('**/api/venue/1/hall/commands', r => {
    if (r.request().postDataJSON().revision !== originalRevision) return r.fallback()
    state.tables[0].revision++; state.tables[0].capacity = 8; state.halls[0].active = false
    return r.fulfill({ status: 409, json: { error: { message: 'Стол изменился.' } } })
  })
  await mount(page, 'settings')
  const first = page.locator('[data-table-id="1"]')
  await first.getByRole('button', { name: 'Редактировать стол' }).click()
  await first.getByLabel('Номер стола', { exact: true }).fill('7')
  await first.getByLabel('Зал', { exact: true }).selectOption('1')
  await first.getByRole('button', { name: 'Сохранить стол' }).click()
  await expect(first.getByRole('button', { name: 'Проверил изменения, продолжить' })).toBeVisible()
  await expect(first.getByLabel('Номер стола', { exact: true })).toHaveValue('7')
  await expect(first.getByLabel('Вместимость', { exact: true })).toHaveValue('8')
  await expect(first.getByRole('button', { name: 'Сохранить стол' })).toBeDisabled()
  expect(commands).toHaveLength(0)
  await first.getByRole('button', { name: 'Проверил изменения, продолжить' }).click()
  await expect(first.getByLabel('Зал', { exact: true }).locator('option:checked')).toHaveText('Зал недоступен — выберите другой')
  await expect(first.getByRole('button', { name: 'Сохранить стол' })).toBeDisabled()
  await first.getByLabel('Зал', { exact: true }).selectOption('')
  await first.getByRole('button', { name: 'Сохранить стол' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0]).toMatchObject({ revision: originalRevision + 1, number: 7, capacity: 8, hallId: null })
})

test('hall settings recovers unknown writes and a failed read without issuing a fresh command', async ({ page }) => {
  const state = initial()
  const sent: SeatingCommand[] = []
  let reads = 0
  await page.route('**/api/venue/1/hall', r => {
    reads++
    if (reads === 2) return r.fulfill({ status: 503, json: { error: { message: 'Список временно недоступен.' } } })
    return r.fulfill({ json: state })
  })
  await page.route('**/api/venue/1/hall/commands', r => {
    sent.push(r.request().postDataJSON())
    if (sent.length === 1) return r.abort()
    state.halls = [{ id: 10, name: 'VIP-зал', active: true, revision: 0, planId: null, planWidth: null, planHeight: null }]
    return r.fulfill({ json: { id: 10, revision: 0 } })
  })
  await mount(page, 'settings')
  await page.getByRole('button', { name: '+ Добавить зал' }).click()
  await page.getByLabel('Название зала').fill('VIP-зал')
  await page.getByRole('button', { name: 'Сохранить зал' }).click()
  const retryWrite = page.getByRole('button', { name: 'Проверить результат повтором' })
  await expect(retryWrite).toBeVisible()
  await page.getByRole('button', { name: 'Схема', exact: true }).click()
  await expect(retryWrite).toBeVisible()
  await retryWrite.click()
  await expect(page.getByText('Список временно недоступен.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Редактировать стол' }).first().click()
  await expect(page.getByLabel('Номер стола')).toHaveCount(0)
  await expect(page.getByLabel('Название зала')).toHaveCount(0)
  await page.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'VIP-зал' })).toBeInViewport()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Повторить', exact: true })).toHaveCount(0)
  expect(reads).toBe(3)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0])
})

test('late conflict refresh cannot restore disposed account and revoked refresh clears conflict draft', async ({ page }) => {
  const state = initial(); await api(page, state); await mount(page)
  await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click()
  await page.getByLabel('Имя или обозначение гостя').fill('Synthetic private')
  await page.route('**/api/venue/1/hall/commands', r => r.fulfill({ status: 409, json: { error: { message: 'Конфликт' } } }))
  let entered!: () => void; let release!: () => void
  const started = new Promise<void>(r => { entered = r }); const gate = new Promise<void>(r => { release = r })
  await page.route('**/api/venue/1/hall', async r => { entered(); await gate; await r.fulfill({ json: state }).catch(() => {}) })
  await page.getByRole('button', { name: 'Создать подтверждённую бронь' }).click(); await started
  await page.unroute('**/api/venue/1/hall')
  await page.route('**/api/venue/1/hall', r => r.fulfill({ json: state }))
  await mount(page, 'work', 'OWNER', 1, false, 1004)
  release()
  await expect(page.getByText('Synthetic private', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Проверил изменения, продолжить' })).toHaveCount(0)
  await page.route('**/api/venue/1/hall', r => r.fulfill({ status: 403, json: { error: { message: 'Доступ отозван' } } }))
  await mount(page, 'work', 'OWNER', 1, false, 1001)
  await expect(page.getByText('Доступ отозван')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('hookah:hall:1001:1:work'))).toBeNull()
})

test('hall conflict draft survives real Venue router Telegram BackButton and reload', async ({ page }) => {
  const state = initial()
  await page.addInitScript(() => {
    Object.assign(window, { Telegram: { WebApp: { initDataUnsafe: { user: { id: 1001 } }, ready() {}, expand() {} } } })
    sessionStorage.setItem(`hookah_session_token:${location.host}:user:1001`, JSON.stringify({ token: 'synthetic', expiresAtEpochSeconds: Math.floor(Date.now() / 1000) + 3600 }))
  })
  await page.route('**/miniapp/hall-app-test*', r => r.fulfill({ contentType: 'text/html', body: '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/miniapp/src/style.css"></head><body><div id="app"></div><script type="module">import {mountVenueApp} from "/miniapp/src/screens/venueApp.ts";mountVenueApp({root:document.querySelector("#app"),backendUrl:location.origin});</script></body></html>' }))
  let posts = 0
  await page.route('**/api/**', r => {
    const path = new URL(r.request().url()).pathname
    if (!path.startsWith('/api/')) return r.fallback()
    if (path === '/api/venue/me') return r.fulfill({ json: { userId: 1001, venues: [{ venueId: 1, venueName: 'Synthetic', venueStatus: 'PUBLISHED', role: 'OWNER', permissions: ['TABLE_VIEW', 'TABLE_MANAGE', 'BOOKING_VIEW', 'BOOKING_MANUAL_CREATE'] }] } })
    if (path === '/api/venue/1/hall') return r.fulfill({ json: state })
    if (path === '/api/venue/1/hall/commands') { posts++; return r.fulfill({ status: 409, json: { error: { message: 'Стол зарезервирован.' } } }) }
    return r.fulfill({ json: { unreadCount: 0, calls: [], items: [], linked: false } })
  })
  await page.goto('hall-app-test?venueId=1#/hall')
  await page.getByRole('button', { name: 'Добавить бронь', exact: true }).click()
  await page.getByLabel('Имя или обозначение гостя').fill('BackButton draft')
  await page.getByRole('button', { name: 'Создать подтверждённую бронь' }).click()
  await expect(page.getByRole('button', { name: 'Проверил изменения, продолжить' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('hookah:e2e-telegram-back')))
  await expect(page).not.toHaveURL(/#\/hall$/)
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveCount(0)
  await page.evaluate(() => { location.hash = '#/hall' })
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveValue('BackButton draft')
  await expect(page.getByRole('button', { name: 'Проверил изменения, продолжить' })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Имя или обозначение гостя')).toHaveValue('BackButton draft')
  await expect(page.getByRole('button', { name: 'Создать подтверждённую бронь' })).toBeDisabled()
  expect(posts).toBe(1)
})

test('booking SEAT never reuses consent for a different QR session at the same table', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const tableId = state.bookings[0].tableId!
  state.tables.find(table => table.id === tableId)!.state = 'RECONCILE'
  const session = { tableId, sessionId: 777, active: true, activeOrderIds: [], closedOrderIds: [], activeCallIds: [] }
  state.unseatedWork = [session]
  await api(page, state)
  await mount(page, 'bookings')
  await page.getByRole('button', { name: 'Посадить по брони', exact: true }).click()
  const checkbox = page.getByLabel('Лично сверил компанию', { exact: false })
  await checkbox.check()
  const seat = page.getByRole('button', { name: 'Подтвердить посадку', exact: true })
  await expect(seat).toBeEnabled()
  session.sessionId = 778
  await mount(page, 'bookings')
  await expect(checkbox).not.toBeChecked()
  await expect(seat).toBeDisabled()
  await expect(page.getByText('Сверьте компанию перед посадкой.')).toBeVisible()
})

for (const source of ['STAFF', 'GUEST'] as const) test(`stale ${source} booking SEAT preserves draft and requires explicit revision confirmation`, async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  state.bookings[0].source = source
  const assignedTable = state.bookings[0].tableId!
  state.tables.find(table => table.id === assignedTable)!.state = 'RECONCILE'
  state.unseatedWork = [{ tableId: assignedTable, sessionId: 777, active: true, activeOrderIds: [], closedOrderIds: [], activeCallIds: [] }]
  const sent: SeatingCommand[] = []
  const second = await page.context().newPage()
  for (const client of [page, second]) {
    await api(client, state)
    await client.route('**/api/venue/1/hall/commands', async r => {
      const command = r.request().postDataJSON() as SeatingCommand; sent.push(command)
      const booking = state.bookings[0]
      if (command.revision !== booking.revision) {
        await r.fulfill({ status: 409, json: { error: { code: 'SEATING_CONFLICT', message: 'Состояние изменилось. Обновите данные; введённые значения сохранены.' } } }); return
      }
      booking.revision++
      if (command.action === 'SEAT') booking.status = 'SEATED'
      else booking.agreedEndAt = new Date(command.localEnd! + '+03:00').toISOString()
      await r.fulfill({ json: { id: booking.id, revision: booking.revision } })
    })
    await mount(client, 'bookings')
  }
  await second.getByRole('button', { name: 'Посадить по брони', exact: true }).click()
  await expect(second.getByLabel('Количество гостей')).toHaveAttribute('readonly', '')
  await expect(second.getByLabel('Количество гостей')).toHaveValue('2')
  await expect(second.getByLabel('Стол для гостей')).toHaveValue(String(assignedTable))
  const reconcile = second.getByLabel('Лично сверил компанию', { exact: false })
  await reconcile.check()
  await expect(second.getByLabel('Согласованное окончание (необязательно)')).toHaveAttribute('readonly', '')
  await mount(page, 'work', 'OWNER', 1, true, 1001, `#/hall?bookingId=${state.bookings[0].id}&bookingVenue=1&bookingAction=terms`)
  await page.getByLabel('Согласованное окончание (необязательно)').fill('2030-01-07T23:00')
  await page.getByRole('button', { name: 'Сохранить условия и стол' }).click()
  await expect(page.getByText('Сохранено.', { exact: true })).toBeVisible()
  await expect(page.getByText(/уведомление доставлено|сообщение доставлено/i)).toHaveCount(0)
  const revision = state.bookings[0].revision
  expect(sent[0]).toMatchObject({ action: 'ASSIGN_BOOKING', tableId: assignedTable })
  await second.getByRole('button', { name: 'Подтвердить посадку' }).click()
  await expect(second.getByRole('button', { name: 'Проверил изменения, продолжить' })).toBeVisible()
  await expect(second.getByRole('button', { name: 'Подтвердить посадку' })).toBeDisabled()
  expect(state.bookings[0]).toMatchObject({ status: 'CONFIRMED', tableId: assignedTable, revision, agreedEndAt: '2030-01-07T20:00:00.000Z' })
  expect(sent[1]).toMatchObject({ action: 'SEAT', tableId: assignedTable, expectedSessionId: 777, reconcileLegacySession: true, revision: revision - 1 })
  await mount(second, 'bookings')
  await expect(second.getByLabel('Количество гостей')).toHaveValue('2')
  await expect(second.getByLabel('Стол для гостей')).toHaveValue(String(assignedTable))
  await expect(reconcile).toBeChecked()
  await expect(second.getByLabel('Согласованное окончание (необязательно)')).toHaveValue('2030-01-07T23:00')
  expect(sent).toHaveLength(2)
  await second.getByRole('button', { name: 'Проверил изменения, продолжить' }).click()
  expect(sent).toHaveLength(2)
  await second.getByRole('button', { name: 'Подтвердить посадку' }).click()
  await expect(second.getByText('Сохранено.', { exact: true })).toBeVisible()
  expect(sent[2]).toMatchObject({ action: 'SEAT', bookingId: state.bookings[0].id, revision, tableId: assignedTable, expectedSessionId: 777, reconcileLegacySession: true })
  expect(sent[2].partySize).toBeUndefined()
  expect(sent[2].localEnd).toBeUndefined()
  expect(sent[2].requestId).not.toBe(sent[1].requestId)
  expect(state.bookings[0].status).toBe('SEATED')
  await second.close()
})


test('booking SEAT shows authoritative read only terms and STAFF cannot change the agreement', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const commands = await api(page, state)
  await mount(page, 'bookings', 'STAFF')
  await page.getByRole('button', { name: 'Посадить по брони', exact: true }).click()
  const assigned = page.getByLabel('Стол для гостей')
  await expect(assigned).toHaveValue(String(state.bookings[0].tableId))
  await expect(assigned.locator('option')).toHaveCount(2)
  await expect(page.getByLabel('Количество гостей')).toHaveValue('2')
  await expect(page.getByLabel('Количество гостей')).toHaveAttribute('readonly', '')
  await expect(page.getByLabel('Согласованное окончание (необязательно)')).toHaveValue('2030-01-07T22:00')
  await expect(page.getByLabel('Согласованное окончание (необязательно)')).toHaveAttribute('readonly', '')
  await expect(page.getByText(/Посадка сохраняет условия брони: гостей 2/)).toBeVisible()
  await expect(page.getByText(/Изменить число гостей или окончание до посадки может владелец/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Изменить условия брони' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Подтвердить посадку' }).click()
  expect(commands[0]).toMatchObject({ action: 'SEAT', bookingId: 1, revision: 0, tableId: state.bookings[0].tableId })
  expect(commands[0].partySize).toBeUndefined()
  expect(commands[0].localEnd).toBeUndefined()
})

test('walk in SEAT keeps editable terms and manager changes booking through assignment', async ({ page }) => {
  const state = structuredClone(wire.booked) as HallState
  const commands = await api(page, state)
  await mount(page, 'bookings', 'MANAGER')
  await page.getByRole('button', { name: 'Посадить по брони', exact: true }).click()
  await page.getByRole('button', { name: 'Изменить условия брони' }).click()
  await expect(page.getByLabel('Количество гостей')).not.toHaveAttribute('readonly', '')
  await page.getByLabel('Количество гостей').fill('3')
  await page.getByLabel('Согласованное окончание (необязательно)').fill('2030-01-07T21:00')
  await page.getByRole('button', { name: 'Сохранить условия и стол' }).click()
  expect(commands[0]).toMatchObject({ action: 'ASSIGN_BOOKING', partySize: 3, localEnd: '2030-01-07T21:00' })
  await mount(page, 'work', 'STAFF')
  await page.getByRole('button', { name: 'Действия со столом' }).first().click()
  await page.getByRole('button', { name: 'Посадить без брони' }).click()
  await expect(page.getByLabel('Количество гостей')).not.toHaveAttribute('readonly', '')
  await page.getByLabel('Количество гостей').fill('3')
  await page.getByLabel('Согласованное окончание (необязательно)').fill('2030-01-07T21:00')
  await page.getByLabel('Гости предупреждены о сокращённом времени').check()
  await page.getByRole('button', { name: 'Подтвердить посадку' }).click()
  expect(commands[1]).toMatchObject({ action: 'SEAT', partySize: 3, localEnd: '2030-01-07T21:00', shorterVisitAcknowledged: true })
  expect(commands[1].bookingId).toBeUndefined()
})

test('walk-in staff order keeps its retry key and returns to the exact visit', async ({ page }) => {
  const state = initial()
  const venuePath = /\/api\/venue\/visits\/42\/order-submissions\?venueId=1$/
  const sent: unknown[] = []
  await api(page, state, command => {
    if (command.action === 'ARRIVE_WALK_IN') {
      state.visits = [{
        id: 42, bookingId: null, bookingDisplayNumber: null, guestName: null, partySize: command.partySize!,
        arrivedAt: '2030-01-07T15:00:00Z', reservedTableId: null, seating: null, activeOrderId: null, activeCallIds: []
      }]
    }
  })
  await page.route('**/api/venue/menu?venueId=1', route => route.fulfill({
    json: { categories: [{ id: 1, isActive: true, items: [{
      id: 7, name: 'Чай', priceMinor: 10000, currency: 'RUB', isAvailable: true,
      options: [{ id: 3, name: 'Большой чайник', priceDeltaMinor: 1000, isAvailable: true }]
    }] }] }
  }))
  await page.route(venuePath, route => {
    sent.push(route.request().postDataJSON())
    state.visits![0].activeOrderId = 71
    if (sent.length === 1) return route.abort()
    if (sent.length === 2) return route.fulfill({ status: 408, json: { error: { code: 'REQUEST_TIMEOUT' } } })
    return route.fulfill({ json: { orderId: 71, batchId: 72 } })
  })
  await mount(page)
  await page.getByText('Обслуживание без стола', { exact: true }).click()
  await page.getByRole('button', { name: 'Гости без брони' }).click()
  await page.getByLabel('Количество гостей').fill('2')
  await page.getByRole('button', { name: 'Отметить приход' }).click()
  const visit = page.locator('[data-hall-visit-id="42"]')
  await expect(visit).toContainText('Стол не указан')
  await visit.getByRole('link', { name: 'Принять заказ' }).click()
  await mount(page, 'work', 'OWNER', 1, false)
  const editor = page.locator('#test-root')
  await expect(editor.getByRole('heading', { name: 'Принять заказ' })).toBeInViewport()
  await editor.getByText('Вариант и пожелание', { exact: true }).click()
  await editor.getByLabel('Вариант: Чай', { exact: true }).selectOption('3')
  await editor.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  await editor.getByRole('button', { name: 'Увеличить количество: Чай · Большой чайник', exact: true }).click()
  await editor.getByRole('button', { name: 'Добавить в заказ · 220 ₽', exact: true }).click()
  await expect(editor).toContainText('Результат неизвестен')
  await editor.getByRole('button', { name: 'Проверить отправку' }).click()
  await expect.poll(() => sent.length).toBe(2)
  await expect(editor).toContainText('Результат неизвестен')
  await editor.getByRole('button', { name: 'Проверить отправку' }).click()
  await expect(page).toHaveURL(/#\/orders\/71\?hallVisitId=42&hallVenue=1/)
  expect(sent).toHaveLength(3)
  expect(sent[0]).toEqual(sent[1])
  expect(sent[1]).toEqual(sent[2])
  expect(sent[0]).toMatchObject({ items: [{ itemId: 7, selectedOptionId: 3, qty: 2 }] })
  await mount(page, 'work', 'OWNER', 1, true, 1001, '#/hall?visitId=42&bookingVenue=1')
  await expect(visit).toBeFocused()
  await expect(visit.getByRole('link', { name: 'Добавить в заказ' })).toBeVisible()
  await visit.getByRole('link', { name: 'Добавить в заказ' }).click()
  await mount(page, 'work', 'OWNER', 1, false)
  await editor.getByRole('button', { name: 'Добавить: Чай', exact: true }).click()
  await page.reload()
  await mount(page, 'work', 'OWNER', 1, false)
  await expect(editor).toContainText('Без стола')
  await expect(editor.getByLabel('Счёт для отправки')).toHaveCount(0)
  const send = editor.getByRole('button', { name: 'Добавить в заказ · 100 ₽', exact: true })
  await expect(send).toBeEnabled()
  await send.click()
  await expect.poll(() => sent.length).toBe(4)
  expect(sent[3]).toEqual({ requestId: expect.any(String), items: [{ itemId: 7, qty: 1 }] })
})

test('closing the visit order opens its exact accounting sale with the Hall context', async ({ page }) => {
  await api(page, initial())
  let status = 'delivered'
  await page.route('**/api/venue/orders/71?venueId=1', route => route.fulfill({
    json: { order: {
      supportsBatchActions: true, orderId: 71, accountingShiftId: 11, venueId: 1, tableId: null,
      tableLabel: 'Без стола', status, createdAt: '2030-01-07T15:00:00Z', updatedAt: '2030-01-07T15:00:00Z',
      batches: [{ batchId: 9, status: 'delivered', source: 'STAFF', createdAt: '2030-01-07T15:00:00Z',
        items: [], promotionDiscounts: [] }], bill: {
        currency: 'RUB', grossTotalMinor: 10000, manualDiscountTotalMinor: 0, promoDiscounts: [],
        promoDiscountTotalMinor: 0, loyaltyDiscounts: [], loyaltyDiscountTotalMinor: 0, finalPayableTotalMinor: 10000
      }
    } }
  }))
  await page.route('**/api/venue/orders/71/close?venueId=1', route => {
    status = 'closed'
    return route.fulfill({ json: { orderId: 71, status } })
  })
  await mount(page, 'work', 'STAFF', 1, true, 1001, '#/orders/71?hallVenue=1&hallVisitId=42&hallView=plan&hallScroll=200')
  await page.evaluate(async () => {
    const path = '/miniapp/src/screens/venueOrderDetail.ts'
    const { renderVenueOrderDetailScreen } = await import(path)
    Reflect.get(window, 'hallDispose')?.()
    renderVenueOrderDetailScreen({
      root: document.querySelector('#test-root'), backendUrl: location.origin, isDebug: false,
      venueId: 1, orderId: 71, access: { role: 'STAFF', permissions: ['ORDER_QUEUE_VIEW', 'ORDER_STATUS_UPDATE'] },
      onBack: () => undefined
    })
  })
  await expect(page.getByRole('heading', { name: 'Заказ №71' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть расчёт в смене' })).toHaveCount(0)
  page.once('dialog', dialog => void dialog.accept())
  await page.getByRole('button', { name: 'Завершить весь заказ' }).click()
  const settlement = page.getByRole('link', { name: 'Открыть расчёт в смене' })
  await expect(settlement).toBeInViewport()
  const href = await settlement.getAttribute('href')
  expect(Object.fromEntries(new URLSearchParams(href!.split('?')[1]))).toEqual({
    av: '1', shift: '11', sale: 'order:71', hallVenue: '1', hallVisitId: '42', hallView: 'plan', hallScroll: '200'
  })
})
