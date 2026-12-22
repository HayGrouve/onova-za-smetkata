// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenBillsList } from './open-bills-list.tsx'
import type { OpenBillsListProps } from './open-bills-list.tsx'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
afterEach(cleanup)

type Bill = OpenBillsListProps['bills'][number]
const bill = (over: Partial<Bill>): Bill => ({
  billId: 'bill' as Bill['billId'],
  restaurantName: 'Механа',
  date: 0,
  updatedAt: 0,
  billTotalCents: 3000,
  outstandingCents: 1000,
  collectedCents: 0,
  guestCount: 2,
  owingGuestCount: 2,
  paidGuestCount: 0,
  nextAction: 'finish',
  firstIncompleteStep: 3,
  missing: '2 ничии',
  ...over,
})

describe('the phase an open bill is in', () => {
  it.each<[string, Partial<Bill>]>([
    ['На масата', {}],
    ['На масата', { firstIncompleteStep: 1, waitingCents: 330 }],
    ['Сглобяване', { guestCount: 0 }],
    ['Сглобяване', { firstIncompleteStep: 2 }],
    ['Разплащане', { nextAction: 'collect', firstIncompleteStep: 4 }],
    ['Разплащане', { nextAction: 'close', firstIncompleteStep: 4 }],
  ])('%s for %o', (phase, over) => {
    render(<OpenBillsList bills={[bill(over)]} truncated={false} />)
    // „На масата“ is the section's title too.
    const chips = screen.getAllByText(/^(Сглобяване|На масата|Разплащане)$/)
    expect(chips.at(-1)?.textContent).toBe(phase)
    expect(chips).toHaveLength(2)
  })
})
