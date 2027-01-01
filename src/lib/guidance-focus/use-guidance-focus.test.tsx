// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GuidanceTarget } from './guidance-target.tsx'
import { useGuidanceFocus } from './use-guidance-focus.ts'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function Page() {
  const focus = useGuidanceFocus({
    enabled: true,
    activeStep: { id: 'share', step: 3, done: false },
    currentEditorStep: 3,
    editorStepGuidanceComplete: false,
  })
  return ['column', 'dock'].map((place) => (
    <GuidanceTarget key={place} stepId="share" focus={focus}>
      <span>{place}</span>
    </GuidanceTarget>
  ))
}

it('of a step’s targets the one on screen is brought into view, not a hidden copy', () => {
  // jsdom lays nothing out: only the side column is „on screen“.
  const inColumn = (element: Element) => element.textContent === 'column'
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (
    this: Element,
  ) {
    return (inColumn(this) ? [{}] : []) as unknown as DOMRectList
  })
  const scrolled: Array<string | null> = []
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.textContent)
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 5000,
    bottom: 5040,
  } as DOMRect)
  render(<Page />)
  act(() => void vi.runAllTimers())
  expect(screen.getByText('dock')).toBeTruthy()
  expect(new Set(scrolled)).toEqual(new Set(['column']))
})
