// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { GuestClaimView } from './guest-claim-view.tsx'

vi.mock('convex/react', () => ({
  useMutation: () =>
    Object.assign(vi.fn(), { withOptimisticUpdate: () => vi.fn() }),
  useQuery: () => null,
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

beforeEach(() => {
  // A phone that once folded the dock keeps the key; folding is gone.
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'onova-dock-collapsed' ? '1' : null),
    setItem() {},
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Props = ComponentProps<typeof GuestClaimView>

const data = {
  bill: { _id: 'bill', status: 'draft', date: 0, restaurantName: 'Механа' },
  hostParticipantId: 'host',
  participants: ['host', 'Ани'].map((id, sortOrder) => ({
    _id: id,
    name: id === 'host' ? 'Цвети' : id,
    sortOrder,
  })),
  mayRenameSelf: false,
  items: [
    {
      _id: 'beer',
      name: 'Бира',
      quantity: 1,
      sortOrder: 0,
      unitPriceCents: 300,
    },
  ],
  assignments: [
    { _id: 'a0', itemId: 'beer', participantId: 'Ани', unitIndex: 0 },
  ],
  myPayments: [],
  mySeatIds: ['Ани'],
  participantBalances: [
    {
      participantId: 'Ани',
      name: 'Ани',
      owedCents: 300,
      remainingCents: 300,
      sent: null,
      holdsMoney: false,
      overpaid: [],
      returned: [],
    },
  ],
} as unknown as Props['data']

/** A payment this phone marked for Ани, with no answer yet. */
const intent = {
  intentId: 'tap',
  billId: 'bill',
  seatId: 'Ани',
  otherIds: [],
  amountCents: 300,
  at: 0,
}

function claimPage(
  transfers: Partial<Props['transfers']> = {},
  bill: Props['data'] = data,
) {
  cleanup()
  render(
    <GuestClaimView
      billId={'bill' as Props['billId']}
      shareToken="link"
      sessionToken="session"
      data={bill}
      participantId={'Ани' as Props['participantId']}
      mySeatIds={['Ани'] as Props['mySeatIds']}
      labels={{ host: 'Цвети', Ани: 'Ани' }}
      readOnly={false}
      pendingCover={null}
      activeSeats={[]}
      onSwitchIdentity={vi.fn()}
      transfers={{ intent: null, lost: [], ...transfers } as Props['transfers']}
    />,
  )
}

it('the total and „Откъсни и плати“ show also on a phone that once folded the dock', () => {
  claimPage()
  for (const element of [
    screen.getByTestId('claim-pay-bar-amount'),
    screen.getByRole('button', { name: 'Откъсни и плати' }),
  ]) {
    expect(element.closest('[class~="max-md:hidden"]')).toBeNull()
  }
})

it('a payment the Host does not know of: says so in the page and asks for no other', () => {
  vi.useFakeTimers()
  const retry = vi.fn()
  claimPage({ intent: { ...intent, late: true }, retry })
  expect(screen.queryByRole('button', { name: 'Откъсни и плати' })).toBeNull()
  screen.getByRole('button', { name: 'Виж плащането' })
  expect(screen.queryByText('Чака')).toBeNull()
  // The page has just opened and is sending it: usually nothing to say.
  expect(screen.queryByTestId('undelivered-notice')).toBeNull()
  act(() => vi.advanceTimersByTime(2_000))
  expect(screen.getByTestId('undelivered-notice').textContent).toContain(
    PAY_COPY.undelivered('Цвети', false),
  )
  fireEvent.click(screen.getByRole('button', { name: PAY_COPY.retryNow }))
  expect(retry).toHaveBeenCalledOnce()
})

it('shows dismissible lost-payment, partial-seen, and covered-by warnings (suppressing refusal once settled)', () => {
  // Lost seat payment stays in view until dismissed.
  const dismiss = vi.fn()
  claimPage({ lost: [intent], dismiss })
  expect(screen.getByTestId('lost-payment').textContent).toBe(
    PAY_COPY.lost('Цвети', '3,00\u00a0€', false),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Разбрах, скрий' }))
  expect(dismiss).toHaveBeenCalledWith('tap')

  // Partial-seen payment says how much the Host sees vs what was marked.
  claimPage({ lost: [{ ...intent, amountCents: 600, arrivedCents: 300 }] })
  expect(screen.getByTestId('lost-payment').textContent).toBe(
    'Отбеляза превод 6,00\u00a0€, но Цвети вижда само 3,00\u00a0€. Ако прати 6,00\u00a0€, кажи на Цвети.',
  )

  // Once settled by someone else, names who paid and hides the refusal notice.
  vi.useFakeTimers()
  const paid = {
    ...data,
    participantBalances: data.participantBalances.map((seat) => ({
      ...seat,
      remainingCents: 0,
    })),
  }
  claimPage(
    {
      intent: { ...intent, refused: 'Друг гост вече плаща за теб.' },
      lost: [{ ...intent, coveredBy: 'Боби' }],
    },
    paid,
  )
  act(() => vi.advanceTimersByTime(2_000))
  expect(screen.queryByTestId('undelivered-notice')).toBeNull()
  expect(screen.getByTestId('lost-payment').textContent).toBe(
    'Боби вече плати вместо теб. Ако и ти прати 3,00\u00a0€, кажи на Цвети.',
  )
})
