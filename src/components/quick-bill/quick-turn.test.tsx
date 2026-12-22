// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuickTurn } from './quick-turn.tsx'
import { SeatsProvider } from '#/components/receipt/seats.tsx'
import {
  readQuickBill,
  subscribeQuickBill,
  writeQuickBill,
} from '#/lib/quick-bill-storage.ts'
import { createQuickBill } from '../../../shared/quick-bill.ts'

const line = (id: string, name: string, quantity: number) => ({
  id,
  name,
  unitPriceCents: 300,
  quantity,
  forEveryone: false,
})

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  Element.prototype.scrollIntoView = () => undefined
  writeQuickBill({
    bill: {
      ...createQuickBill({ now: Date.now(), seatCount: 2 }),
      lines: [line('l1', 'Бира', 3), line('l2', 'Салата', 1)],
    },
    scan: { phase: 'read' },
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  writeQuickBill(null)
})

function Turn() {
  const stored = useSyncExternalStore(subscribeQuickBill, () => readQuickBill())
  if (!stored) return null
  const { bill } = stored
  return (
    <SeatsProvider participants={[]} hostParticipantId={null}>
      <QuickTurn
        bill={bill}
        seat={bill.seats[0]}
        labels={{}}
        onDone={() => undefined}
        onNotMe={() => undefined}
      />
    </SeatsProvider>
  )
}

const press = (name: RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }))
const taken = () =>
  (readQuickBill()?.bill.claims ?? []).map((claim) => claim.itemId).sort()
const undo = () => screen.queryByRole('button', { name: /^Отмени/ })

describe('„Отмени“ on a turn', () => {
  it('gives back the last tap', () => {
    render(<Turn />)
    press(/^Мое: Бира/)
    press(/^Мое: Салата/)
    expect(undo()?.getAttribute('aria-label')).toBe('Отмени: Взе Салата')
    press(/^Отмени/)
    expect(taken()).toEqual(['l1'])
  })

  it.each([
    ['a Unit given back on the line', /^Върни бройка 1 от Бира/],
    ['the panel’s „−“', /^Една Бира по-малко/],
    ['the panel’s „+“', /^Още една Бира/],
  ])('goes with any other change: %s', (_, other) => {
    render(<Turn />)
    press(/^Мое: Бира/)
    press(/^Бройки на Бира/)
    press(/^Мое: Бира/)
    expect(undo()).not.toBeNull()
    press(other)
    expect(undo()).toBeNull()
  })
})
