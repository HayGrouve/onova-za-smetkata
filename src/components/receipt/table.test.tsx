// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LONG_PRESS_MS } from '#/hooks/use-long-press.ts'
import { SeatsRail } from './table.tsx'
import type { RailSeat } from './table.tsx'

const dani: RailSeat = {
  seat: {
    id: 'dani',
    label: 'Дани',
    name: 'Дани',
    initials: 'Д',
    hue: 1,
    isHost: false,
    addedByGuest: true,
  },
  joined: false,
  status: 'empty',
  presence: 'линкът е затворен',
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderRail(markSelfAdded = false) {
  const onSeat = vi.fn()
  const onSeatHold = vi.fn()
  render(
    <SeatsRail
      seats={[dani]}
      onSeat={onSeat}
      onSeatHold={onSeatHold}
      markSelfAdded={markSelfAdded}
    />,
  )
  return { onSeat, onSeatHold, seat: screen.getByRole('button') }
}

describe('holding a seat on the rail', () => {
  it('a tap picks the seat; holding it opens the seat instead', () => {
    const { onSeat, onSeatHold, seat } = renderRail()

    fireEvent.click(seat)
    expect(onSeat).toHaveBeenCalledWith('dani')

    fireEvent.pointerDown(seat)
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
    fireEvent.pointerUp(seat)
    fireEvent.click(seat)
    expect(onSeatHold).toHaveBeenCalledWith('dani')
    // The click that ends the hold is not also a tap.
    expect(onSeat).toHaveBeenCalledTimes(1)
  })

  it('a finger lifted early is a tap, not a hold', () => {
    const { onSeat, onSeatHold, seat } = renderRail()

    fireEvent.pointerDown(seat)
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 100))
    fireEvent.pointerUp(seat)
    fireEvent.click(seat)
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS))

    expect(onSeatHold).not.toHaveBeenCalled()
    expect(onSeat).toHaveBeenCalledTimes(1)
  })

  it('the context-menu key or a right click opens it too, once', () => {
    const { onSeatHold, seat } = renderRail()
    fireEvent.contextMenu(seat)
    expect(onSeatHold).toHaveBeenCalledTimes(1)

    // A phone fires the menu event after its own long-press: still once.
    fireEvent.pointerDown(seat)
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
    fireEvent.contextMenu(seat)
    expect(onSeatHold).toHaveBeenCalledTimes(2)
  })

  it('tells screen readers the seat can be held', () => {
    const { seat } = renderRail()
    expect(seat.getAttribute('aria-description')).toBe(
      'Задръж, за да отвориш мястото.',
    )
  })

  it('names a seat added from the link once, without „never opened“', () => {
    const { seat } = renderRail(true)
    expect(seat.getAttribute('aria-label')).toBe(
      'Избери Дани, влезе от линка. линкът е затворен',
    )
  })
})
