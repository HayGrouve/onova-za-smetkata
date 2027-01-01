// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { GIVE_BACK_ATTR, scrollToFirstGiveBack } from './scroll-to-give-back.ts'

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('takes the focus only after the dialog that led there has given it back', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  document.body.innerHTML = `<button id="menu"></button><button ${GIVE_BACK_ATTR}></button><div role="alertdialog"></div>`
  const menu = document.getElementById('menu')!
  const target = document.querySelector<HTMLElement>(`[${GIVE_BACK_ATTR}]`)!
  target.getClientRects = () => [{}] as unknown as DOMRectList
  target.scrollIntoView = () => {}

  scrollToFirstGiveBack()
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(document.activeElement).not.toBe(target)

  document.querySelector('[role="alertdialog"]')!.remove()
  menu.focus()
  await vi.waitFor(() => expect(document.activeElement).toBe(target))
})
