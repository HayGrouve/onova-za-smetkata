// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HostBillView } from './host-bill-view.tsx'
import type { Id } from '../../../convex/_generated/dataModel'

vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useQuery: () => [],
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('#/hooks/use-active-seats.ts', () => ({ useActiveSeats: () => [] }))
vi.mock('#/components/bills/payment-settings-provider.tsx', () => ({
  usePaymentSettings: () => ({ settings: null }),
  usePaymentSettingsSheet: () => ({ openPaymentSettings: vi.fn() }),
}))
vi.mock('#/components/host-onboarding/host-onboarding-provider.tsx', () => ({
  useHostOnboarding: () => ({ shareJoinLink: vi.fn() }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type Props = ComponentProps<typeof HostBillView>

const data = {
  bill: {
    _id: 'bill',
    status: 'draft',
    date: Date.UTC(2026, 11, 4),
    restaurantName: 'Механа',
    hostParticipantId: 'host',
    shareToken: 'link',
  },
  participants: ['host', 'Ани', 'Боби'].map((id, sortOrder) => ({
    _id: id,
    name: id === 'host' ? 'Цвети' : id,
    sortOrder,
  })),
  items: [
    {
      _id: 'beer',
      name: 'Бира',
      quantity: 3,
      sortOrder: 0,
      unitPriceCents: 300,
    },
  ],
  assignments: ['Ани', 'Ани', 'Боби'].map((participantId, unitIndex) => ({
    _id: `a${unitIndex}`,
    itemId: 'beer',
    participantId,
    unitIndex,
  })),
  payments: [],
} as unknown as Props['data']

const view = (phase: Props['phase']) => (
  <HostBillView billId={'bill' as Id<'bills'>} data={data} phase={phase} />
)
const lineName = () =>
  screen
    .getByRole('button', { name: /^Бира, / })
    .getAttribute('aria-label')
    ?.replace(/^.*свободни/, 'свободни')

it('the seat picked on На масата is one of the holders on Разплащане, never „твои“', () => {
  const page = render(view('table'))
  fireEvent.click(screen.getAllByRole('button', { name: /^Избери Ани/ })[0])
  expect(lineName()).toBe('свободни 0 от 3, за Ани 2, взето и от Боби')

  page.rerender(view('settle'))
  fireEvent.click(screen.getByRole('button', { name: /бройки.*Покажи/ }))
  expect(lineName()).toBe('свободни 0 от 3, взето от Ани, Боби')
})
