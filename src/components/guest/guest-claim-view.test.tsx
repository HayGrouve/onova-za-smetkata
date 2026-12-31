// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

it('the total and „Откъсни и плати“ show also on a phone that once folded the dock', () => {
  render(
    <GuestClaimView
      billId={'bill' as Props['billId']}
      shareToken="link"
      sessionToken="session"
      data={data}
      participantId={'Ани' as Props['participantId']}
      mySeatIds={['Ани'] as Props['mySeatIds']}
      labels={{ host: 'Цвети', Ани: 'Ани' }}
      readOnly={false}
      pendingCover={null}
      activeSeats={[]}
      onSwitchIdentity={vi.fn()}
    />,
  )
  for (const element of [
    screen.getByTestId('claim-pay-bar-amount'),
    screen.getByRole('button', { name: 'Откъсни и плати' }),
  ]) {
    expect(element.closest('[class~="max-md:hidden"]')).toBeNull()
  }
})
