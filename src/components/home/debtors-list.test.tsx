// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { Debtor } from '../../../shared/bill-collection.ts'
import { DEBTORS_COPY, DebtorsList } from './debtors-list.tsx'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string
    params: { billId: string }
    search: { step: number }
    children: ReactNode
  }) => (
    <a
      href={`${to.replace('$billId', params.billId)}?step=${search.step}`}
      {...props}
    >
      {children}
    </a>
  ),
}))

afterEach(cleanup)

const ani: Debtor = {
  key: 'ани',
  name: 'Ани',
  outstandingCents: 1500,
  bills: [
    { billId: 'b1', restaurantName: 'Механа', date: 1, outstandingCents: 1000 },
    { billId: 'b2', restaurantName: 'Бар', date: 2, outstandingCents: 500 },
  ],
}

describe('„Кой дължи“', () => {
  it('offers a reminder only for what is not on its way', () => {
    render(
      <DebtorsList
        debtors={[
          {
            ...ani,
            waitingCents: 1000,
            bills: [{ ...ani.bills[0], waitingCents: 1000 }, ani.bills[1]],
          },
        ]}
      />,
    )
    expect(
      screen.getByRole('button', { name: DEBTORS_COPY.remindAria('Ани') }),
    ).toBeTruthy()
    expect(screen.queryByText(DEBTORS_COPY.waits)).toBeNull()
    expect(screen.getByText(/10,00.*потвърждение/)).toBeTruthy()
  })

  it('leads to the bill to confirm when all of it is', () => {
    render(
      <DebtorsList
        debtors={[
          {
            ...ani,
            waitingCents: 1500,
            bills: ani.bills.map((bill) => ({
              ...bill,
              waitingCents: bill.outstandingCents,
            })),
          },
        ]}
      />,
    )
    expect(
      screen.queryByRole('button', { name: DEBTORS_COPY.remindAria('Ани') }),
    ).toBeNull()
    expect(
      screen
        .getByRole('link', { name: DEBTORS_COPY.waitsAria('Ани') })
        .getAttribute('href'),
    ).toBe('/bills/b1?step=4')
  })
})
