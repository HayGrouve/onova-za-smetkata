// @vitest-environment jsdom
import { createBrowserHistory } from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createLayerHistory } from './layer-history.ts'
import type { LayerHistory } from './layer-history.ts'

/** The phone's own buttons: past every wrapper the page put on `history`. */
const press = (button: 'back' | 'forward') =>
  History.prototype[button].call(window.history)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const settled = () => wait(60)

let layers: LayerHistory
let router: RouterHistory
/** What the router was told, e.g. „BACK /home“. */
let told: Array<string>

function start() {
  layers = createLayerHistory(window)
  router = createBrowserHistory()
  told = []
  router.subscribe(({ location, action }) =>
    told.push(`${action.type} ${location.pathname}`),
  )
}

function stop() {
  router.destroy()
  layers.destroy()
}

/** A layer that closes when asked; a slow phone takes `delay` ms to do it. */
function openSheet(delay = 0) {
  const sheet = { isOpen: true, close: () => {} }
  const closed = layers.open(() => {
    if (delay) setTimeout(sheet.close, delay)
    else sheet.close()
  })
  sheet.close = vi.fn(() => {
    sheet.isOpen = false
    closed()
  })
  return sheet
}

/** The browser's own `go`, as the code under test calls it from now on. */
function watchGo() {
  stop()
  const go = vi.spyOn(window.history, 'go')
  start()
  return go
}

const depth = () => window.history.state?.__layerDepth ?? 0

/** Taps a link; jsdom has nowhere to go, so it stops there. */
function tapLink(href: string) {
  const link = document.createElement('a')
  link.href = href
  document.body.append(link)
  window.addEventListener('click', (tap) => tap.preventDefault(), {
    once: true,
  })
  link.click()
  link.remove()
  // Chrome says this even for a mail link.
  window.dispatchEvent(new Event('beforeunload'))
}

/** As after Back from another site: the document was kept, as it was. */
function comeBack() {
  const shown = new Event('pageshow')
  Object.defineProperty(shown, 'persisted', { value: true })
  window.dispatchEvent(shown)
}

beforeEach(async () => {
  start()
  router.push('/home')
  await settled()
  router.push('/bill')
  await settled()
  told = []
})
afterEach(() => {
  vi.useRealTimers()
  stop()
  vi.restoreAllMocks()
})

it('Back closes the open layers one at a time, newest first, then leaves', async () => {
  const detail = openSheet()
  await settled()
  const confirm = openSheet()
  await settled()

  press('back')
  await settled()
  expect([detail.isOpen, confirm.isOpen]).toEqual([true, false])

  press('back')
  await settled()
  expect(detail.isOpen).toBe(false)
  expect(location.pathname).toBe('/bill')
  expect(told).toEqual([])

  press('back')
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('a layer closed in the page leaves nothing for Back or Forward', async () => {
  const sheet = openSheet()
  await settled()
  sheet.close()
  await settled()

  press('forward')
  await settled()
  expect(told).toEqual([])

  press('back')
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('a layer that opens as another closes takes over its entry', async () => {
  const list = openSheet()
  await settled()
  const before = window.history.length
  list.close()
  const editor = openSheet()
  await settled()
  expect(window.history.length).toBe(before)

  press('back')
  await settled()
  expect(editor.isOpen).toBe(false)
  expect(told).toEqual([])
})

it('a page change from inside two layers lands on top of the page', async () => {
  const sheet = openSheet()
  const confirm = openSheet()
  await settled()
  confirm.close()
  router.push('/summary')
  sheet.close()
  await settled()
  expect(location.pathname).toBe('/summary')
  expect(told).toEqual(['PUSH /summary'])

  press('forward')
  await settled()
  press('back')
  await settled()
  expect(told).toEqual(['PUSH /summary', 'BACK /bill'])
})

it('a layer that stays open over a replaced page still closes on Back', async () => {
  const sheet = openSheet()
  await settled()
  router.replace('/bill?step=3')
  await settled()
  expect(sheet.isOpen).toBe(true)

  press('back')
  await settled()
  expect(sheet.isOpen).toBe(false)
  expect(location.search).toBe('?step=3')

  press('back')
  await settled()
  expect(told).toEqual(['REPLACE /bill', 'BACK /home'])
})

it('a layer that will not close keeps its entry, however often Back asks', async () => {
  const close = vi.fn((refused: () => void) => refused())
  const closed = layers.open(close)
  await settled()
  for (const times of [1, 2]) {
    press('back')
    await settled()
    expect(close).toHaveBeenCalledTimes(times)
  }
  expect(told).toEqual([])

  closed()
  await settled()
  press('back')
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('history.back() in code leaves the page, whatever is open', async () => {
  const sheet = openSheet()
  await settled()
  sheet.close()
  router.back()
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('a reload with a layer open takes its entry off', async () => {
  openSheet()
  await settled()
  stop()
  start()
  await settled()
  press('back')
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('two quick Backs close two layers, though the first is still closing', async () => {
  const detail = openSheet(20)
  const confirm = openSheet(20)
  await settled()
  press('back')
  await wait(8)
  press('back')
  await settled()
  expect([detail.isOpen, confirm.isOpen]).toEqual([false, false])
  expect(location.pathname).toBe('/bill')
  expect(told).toEqual([])
})

it('one jump back over two layers closes both', async () => {
  const detail = openSheet()
  const confirm = openSheet()
  await settled()
  History.prototype.go.call(window.history, -2)
  await settled()
  expect([detail.isOpen, confirm.isOpen]).toEqual([false, false])
  expect(told).toEqual([])
})

it('Back right after X is for the page, not for the closed layer', async () => {
  const sheet = openSheet()
  await settled()
  press('back')
  await wait(0)
  sheet.close()
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('history.back() and a push in one go leave the address where the page is', async () => {
  router.back()
  router.push('/claim')
  await settled()
  expect(location.pathname).toBe('/claim')
  expect(router.location.pathname).toBe('/claim')

  press('back')
  await settled()
  expect(router.location.pathname).toBe('/home')
})

it('never goes forward to where another site may be by now', async () => {
  const go = watchGo()
  const sheet = openSheet()
  await settled()
  sheet.close()
  await settled()
  comeBack()
  openSheet()
  await settled()
  expect(depth()).toBe(1)
  expect(go.mock.calls.filter(([delta]) => Number(delta) > 0)).toEqual([])
})

it('a layer entry with nothing under it does not hold up the next layer', async () => {
  openSheet()
  await settled()
  vi.useFakeTimers()
  watchGo().mockImplementation(() => {})
  await vi.advanceTimersByTimeAsync(3000)
  expect(depth()).toBe(0)
  openSheet()
  await vi.advanceTimersByTimeAsync(20)
  expect(depth()).toBe(1)
})

it('waits for a traversal that is late because the tab is hidden', async () => {
  watchGo().mockImplementation(() => {})
  const hidden = vi.spyOn(document, 'visibilityState', 'get')
  const sheet = openSheet()
  await settled()
  hidden.mockReturnValue('hidden')
  vi.useFakeTimers()
  sheet.close()
  await vi.advanceTimersByTimeAsync(5000)
  expect(depth()).toBe(1)
  hidden.mockReturnValue('visible')
  vi.useRealTimers()
  press('back')
  await settled()
  expect(depth()).toBe(0)
  expect(told).toEqual([])
})

it('a jump straight onto a closed layer of another page opens that page', async () => {
  const sheet = openSheet()
  await settled()
  sheet.close()
  await settled()
  press('back')
  await settled()
  told = []
  History.prototype.go.call(window.history, 2)
  await wait(0)
  const other = openSheet()
  await settled()
  expect(location.pathname).toBe('/bill')
  expect(told).toEqual(['FORWARD /bill'])
  other.close()
  await settled()
  expect(depth()).toBe(0)
})

it('does not call off a slow link out of the page, whatever is tapped', async () => {
  const go = watchGo()
  const menu = openSheet()
  await settled()
  menu.close()
  tapLink('https://example.com/')
  await settled()
  window.dispatchEvent(new Event('pointerdown'))
  await settled()
  expect(go).not.toHaveBeenCalled()
  expect(depth()).toBe(1)

  // It led nowhere (an app opened instead): nothing is lost by the wait.
  const sheet = openSheet()
  await settled()
  press('back')
  await settled()
  expect(sheet.isOpen).toBe(false)
  press('back')
  await settled()
  expect(told).toEqual(['BACK /home'])
})

it('a mail link leaves no dead Back behind', async () => {
  const menu = openSheet()
  await settled()
  vi.useFakeTimers()
  menu.close()
  tapLink('mailto:pomosht@example.com')
  await vi.advanceTimersByTimeAsync(100)
  // Not at once: that could call off the opening of the mail app.
  expect(depth()).toBe(1)
  await vi.advanceTimersByTimeAsync(1500)
  vi.useRealTimers()
  await settled()
  expect(depth()).toBe(0)
  expect(told).toEqual([])
})
