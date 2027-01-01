// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QUIET_MS, TAP_MS, whenTyped } from './when-typed.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const setUp = () => {
  const field = document.createElement('input')
  const done = vi.fn()
  return { field, done, stop: whenTyped(field, done) }
}

it('waits for quiet seconds after the last key, so typing is never interrupted', () => {
  const { field, done } = setUp()
  for (let key = 0; key < 5; key++) {
    vi.advanceTimersByTime(QUIET_MS - 1)
    field.dispatchEvent(new Event('input'))
  }
  expect(done).not.toHaveBeenCalled()
  vi.advanceTimersByTime(QUIET_MS)
  expect(done).toHaveBeenCalledExactlyOnceWith('quiet')
  field.dispatchEvent(new Event('blur'))
  vi.runAllTimers()
  expect(done).toHaveBeenCalledOnce()
})

it('comes soon after the field is left, unless told to stop', () => {
  const left = setUp()
  left.field.dispatchEvent(new Event('blur'))
  expect(left.done).not.toHaveBeenCalled()
  vi.advanceTimersByTime(TAP_MS)
  expect(left.done).toHaveBeenCalledExactlyOnceWith('left')

  const stopped = setUp()
  stopped.field.dispatchEvent(new Event('blur'))
  stopped.stop()
  vi.runAllTimers()
  expect(stopped.done).not.toHaveBeenCalled()
})
