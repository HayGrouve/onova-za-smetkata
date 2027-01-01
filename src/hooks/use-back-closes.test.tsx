// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog.tsx'
import { Sheet, SheetContent, SheetTitle } from '#/components/ui/sheet.tsx'
import { closeLayersLeftBehind } from './use-back-closes.ts'

/** The live watchers, oldest first, as the browser keeps them. */
let watchers: Array<FakeCloseWatcher> = []

class FakeCloseWatcher {
  onclose: (() => void) | null = null
  constructor() {
    watchers.push(this)
  }
  destroy() {
    watchers = watchers.filter((other) => other !== this)
  }
}

/** Back goes to the newest watcher, which is then spent. */
function pressBack() {
  const watcher = watchers.at(-1)
  if (!watcher) throw new Error('Back leaves the page')
  watcher.destroy()
  act(() => watcher.onclose?.())
}

const asked = vi.fn()
let busy = false

/** A question over a sheet; while `busy`, the question will not close. */
function Page() {
  const [sheet, setSheet] = useState(false)
  const [question, setQuestion] = useState(false)
  return (
    <>
      <button onClick={() => setSheet(true)}>sheet</button>
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle>Sheet</SheetTitle>
          <button onClick={() => setQuestion(true)}>question</button>
          <AlertDialog
            open={question}
            onOpenChange={(next) => {
              asked(next)
              if (!busy) setQuestion(next)
            }}
          >
            <AlertDialogContent aria-describedby={undefined}>
              <AlertDialogTitle>Question</AlertDialogTitle>
              <button onClick={() => setQuestion(false)}>no</button>
            </AlertDialogContent>
          </AlertDialog>
        </SheetContent>
      </Sheet>
    </>
  )
}

const tap = (name: string) => act(() => screen.getByText(name).click())
const open = () =>
  [screen.queryByText('Sheet'), screen.queryByText('Question')].map(Boolean)

function openBoth() {
  const page = render(<Page />, { wrapper: StrictMode })
  expect(watchers).toHaveLength(0)
  tap('sheet')
  tap('question')
  expect(open()).toEqual([true, true])
  return page
}

beforeEach(() => {
  watchers = []
  busy = false
  asked.mockClear()
  vi.stubGlobal('CloseWatcher', FakeCloseWatcher)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('Back closes the newest layer first, then leaves nothing in its way', () => {
  openBoth()
  expect(watchers).toHaveLength(2)
  pressBack()
  expect(open()).toEqual([true, false])
  pressBack()
  expect(open()).toEqual([false, false])
  expect(watchers).toHaveLength(0)
})

it('a layer that refuses to close lets the next Back through, unless tapped first', () => {
  openBoth()
  busy = true
  pressBack()
  expect(asked.mock.calls).toEqual([[false]])
  expect(open()).toEqual([true, true])
  expect(watchers).toHaveLength(1)

  busy = false
  tap('Question')
  tap('Question')
  expect(watchers).toHaveLength(2)
  pressBack()
  expect(open()).toEqual([true, false])
  expect(watchers).toHaveLength(1)
})

it('a layer closed by its button or gone with its page leaves no watcher', () => {
  const page = openBoth()
  tap('no')
  expect(watchers).toHaveLength(1)
  page.unmount()
  expect(watchers).toHaveLength(0)
})

it('Escape closes one layer and is kept from the browser, which would close another', () => {
  openBoth()
  const escape = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  })
  act(() => void document.body.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(asked).toHaveBeenCalledOnce()
  expect(open()).toEqual([true, false])
  expect(watchers).toHaveLength(1)
})

it('a layer above the pages closes when its page is left, not within it', () => {
  window.history.replaceState(null, '', '/bill?step=3')
  openBoth()
  window.history.replaceState(null, '', '/bill?step=4')
  act(closeLayersLeftBehind)
  expect(open()).toEqual([true, true])

  window.history.replaceState(null, '', '/')
  act(closeLayersLeftBehind)
  expect(open()).toEqual([false, false])
  expect(asked).toHaveBeenCalledExactlyOnceWith(false)
})

it('works as before in a browser without CloseWatcher', () => {
  vi.stubGlobal('CloseWatcher', undefined)
  openBoth()
  tap('no')
  expect(open()).toEqual([true, false])
})
