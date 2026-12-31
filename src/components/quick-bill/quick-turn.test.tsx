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

function seedQuickBill() {
  writeQuickBill({
    bill: {
      ...createQuickBill({ now: Date.now(), seatCount: 2 }),
      lines: [line('l1', 'Бира', 3), line('l2', 'Салата', 1)],
    },
    scan: { phase: 'read' },
  })
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  Element.prototype.scrollIntoView = () => undefined
  seedQuickBill()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  writeQuickBill(null)
})

function Turn({
  onDone = () => undefined,
}: {
  onDone?: () => void
} = {}) {
  const stored = useSyncExternalStore(subscribeQuickBill, () => readQuickBill())
  if (!stored) return null
  const { bill } = stored
  return (
    <SeatsProvider participants={[]} hostParticipantId={null}>
      <QuickTurn
        bill={bill}
        seat={bill.seats[0]}
        labels={{}}
        onDone={onDone}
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

describe('QuickTurn', () => {
  it('claims lines and lets „Отмени“ give back the last tap', () => {
    render(<Turn />)
    press(/^Мое: Бира/)
    press(/^Мое: Салата/)
    expect(undo()?.getAttribute('aria-label')).toBe('Отмени: Взе Салата')
    press(/^Отмени/)
    expect(taken()).toEqual(['l1'])
  })

  it('clears „Отмени“ after any non-tap change (line unit release, panel „−“, or panel „+“)', () => {
    for (const other of [
      /^Върни бройка 1 от Бира/,
      /^Една Бира по-малко/,
      /^Още една Бира/,
    ]) {
      render(<Turn />)
      press(/^Мое: Бира/)
      press(/^Бройки на Бира/)
      press(/^Мое: Бира/)
      expect(undo()).not.toBeNull()
      press(other)
      expect(undo()).toBeNull()
      cleanup()
      seedQuickBill()
    }
  })
})
