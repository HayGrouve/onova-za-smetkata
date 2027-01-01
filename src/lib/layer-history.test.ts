// @vitest-environment jsdom
import { createBrowserHistory } from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createLayerHistory } from './layer-history.ts'
import type { LayerHistory } from './layer-history.ts'

/** The phone's own buttons: past every wrapper the page put on `history`. */
const press = (button: 'back' | 'forward') =>
  History.prototype[button].call(window.history)
const settled = () => new Promise((resolve) => setTimeout(resolve, 60))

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

/** A layer that closes when asked, as a sheet with `open` state does. */
function openSheet() {
  const sheet = { isOpen: true, close: () => {} }
  const closed = layers.open(() => sheet.close())
  sheet.close = vi.fn(() => {
    sheet.isOpen = false
    closed()
  })
  return sheet
}

beforeEach(async () => {
  start()
  router.push('/home')
  await settled()
  router.push('/bill')
  await settled()
  told = []
})
afterEach(stop)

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
  const close = vi.fn()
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

it('does not touch the history while a link leads out of the page', async () => {
  const menu = openSheet()
  await settled()
  const entry = window.history.state
  const link = document.createElement('a')
  link.href = 'mailto:pomosht@example.com'
  document.body.append(link)
  // jsdom has nowhere to go: stop it after the page has seen the tap.
  window.addEventListener('click', (tap) => tap.preventDefault(), {
    once: true,
  })
  menu.close()
  link.click()
  link.remove()
  await settled()
  expect(window.history.state).toEqual(entry)

  // It was only a mail link: the next tap tidies up.
  window.dispatchEvent(new Event('pointerdown'))
  await settled()
  expect(window.history.state).not.toEqual(entry)
  press('back')
  await settled()
  expect(told).toEqual(['BACK /home'])
})
