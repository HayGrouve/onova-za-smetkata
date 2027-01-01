// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HostBillView } from './host-bill-view.tsx'
import { setTableQrChoice } from '#/lib/table-qr.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import type { Id } from '../../../convex/_generated/dataModel'

/** What `combinedPayments.listPendingForBill` answers. */
let waiting: unknown[] | undefined = []
let paymentDetails: 'loading' | 'configured' | 'unconfigured' = 'configured'
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(query) === 'bills:get' ? data : waiting,
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('#/hooks/use-active-seats.ts', () => ({ useActiveSeats: () => [] }))
vi.mock('#/components/bills/payment-settings-provider.tsx', () => ({
  usePaymentSettings: () => ({ settings: null, status: paymentDetails }),
  usePaymentSettingsSheet: () => ({ openPaymentSettings: vi.fn() }),
}))
vi.mock('#/components/host-onboarding/host-onboarding-provider.tsx', () => ({
  useHostOnboarding: () => ({
    shareJoinLink: vi.fn(),
    noteNoWayToPayShown: () => () => {},
  }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))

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
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
})
afterEach(() => {
  cleanup()
  waiting = []
  paymentDetails = 'configured'
  setTableQrChoice('bill', null)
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
  // By label: a role query names every button on the page, slowly.
  screen
    .getByLabelText(/^Бира, /)
    .getAttribute('aria-label')
    ?.replace(/^.*свободни/, 'свободни')

it('the seat picked on „Маса“ is one of the holders on „Плащане“, never „твои“', () => {
  const page = render(view('table'))
  fireEvent.click(screen.getByText('Виж редовете'))
  fireEvent.click(screen.getAllByLabelText(/^Избери Ани/)[0])
  expect(lineName()).toBe('свободни 0 от 3, за Ани 2, взето и от Боби')

  page.rerender(view('settle'))
  fireEvent.click(screen.getByText('Покажи'))
  expect(lineName()).toBe('свободни 0 от 3, взето от Ани, Боби')
})

const assemble: Props['assemble'] = {
  title: 'Механа',
  body: 'редове',
  primary: { label: 'Покажи QR кода', onClick: vi.fn(), ready: true },
  blockers: [],
}
const aniPays = {
  _id: 'request-Ани',
  payerParticipantId: 'Ани',
  coveredParticipantIds: [],
  totalCents: 600,
  transferInitiatedAt: 1,
}

/** Hidden on a phone, by itself or by what it sits in. */
const hiddenOnPhone = (element: HTMLElement) =>
  element.closest('[class~="max-md:hidden"], [class~="hidden"]') !== null

it('across assemble, table, and settle a waiting payment and the next step always show, even on a phone that once folded the dock', () => {
  waiting = [aniPays]
  const { confirm } = COMBINED_PAYMENT_MESSAGES
  for (const [phase, next] of [
    ['assemble', 'Покажи QR кода'],
    ['table', 'Към плащане'],
    ['settle', 'Приключи'],
  ] as const) {
    cleanup()
    render(
      <HostBillView
        billId={'bill' as Id<'bills'>}
        data={data}
        phase={phase}
        assemble={assemble}
      />,
    )
    // One „Потвърди“ per transfer.
    for (const name of [confirm, 'Не виждам превода', next]) {
      const buttons = screen.getAllByRole('button', { name })
      expect(buttons).toHaveLength(1)
      expect(hiddenOnPhone(buttons[0])).toBe(false)
    }
  }
})

it('„Маса“ goes on loading until it is known whether a payment waits, so the QR never gives way to the lines', () => {
  waiting = undefined
  const page = render(view('table'))
  const qr = () => screen.queryByRole('region', { name: 'QR код' })
  expect(screen.getByText('Зареждане.')).toBeTruthy()
  expect(qr()).toBeNull()

  waiting = [aniPays]
  page.rerender(view('table'))
  expect(qr()).toBeNull()
  expect(lineName()).toContain('Ани')
})

it('„Покажи QR кода“, „Виж редовете“ and „QR“ each take the keyboard to what they open', () => {
  const page = (phase: Props['phase']) => (
    <HostBillView
      billId={'bill' as Id<'bills'>}
      data={data}
      phase={phase}
      assemble={assemble}
    />
  )
  const { rerender } = render(page('assemble'))
  const tap = (name: string) =>
    fireEvent.click(screen.getAllByRole('button', { name })[0])
  const focused = () => document.activeElement?.getAttribute('aria-label')
  tap('Покажи QR кода')
  rerender(page('table'))
  expect(focused()).toBe('QR код')
  tap('Виж редовете')
  expect(focused()).toBe('Бележка')
  tap('Покажи QR кода')
  expect(focused()).toBe('QR код')
})

it('with adding off and nobody on the bill the next step is adding people, not the link', () => {
  const onAddPeople = vi.fn()
  render(
    <HostBillView
      billId={'bill' as Id<'bills'>}
      data={{
        ...data,
        bill: { ...data.bill, guestsMayAdd: false },
        participants: data.participants.slice(0, 1),
        assignments: [],
      }}
      phase="table"
      onAddPeople={onAddPeople}
    />,
  )
  expect(screen.queryByText(/избери име/)).toBeNull()
  const variant = (name: string) =>
    screen.getByRole('button', { name }).getAttribute('data-variant')
  expect(variant('Сподели линка')).toBe('outline')
  expect(variant('Добави хората')).toBe('default')
  fireEvent.click(screen.getByRole('button', { name: 'Добави хората' }))
  expect(onAddPeople).toHaveBeenCalledTimes(1)
})

it('says Guests cannot transfer money only once it is known that there is neither Revolut nor IBAN', () => {
  const warning = () => screen.queryByText('Няма как да ти преведат')
  for (const [status, shown] of [
    ['loading', false],
    ['configured', false],
    ['unconfigured', true],
  ] as const) {
    cleanup()
    paymentDetails = status
    render(view('table'))
    expect(warning() !== null).toBe(shown)
  }
})
