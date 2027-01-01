// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { toast } from 'sonner'
import { useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import type { SessionCheck } from '#/hooks/use-guest-session-heartbeat.ts'
import { useGuestTransfers } from '#/hooks/use-guest-transfers.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import { GuestPayView } from './guest-pay-view.tsx'

/** Whether the server has a payment this phone marked, when asked. */
let arrived: { sentCents: number } | null = null
vi.mock('convex/react', () => ({
  useQuery: vi.fn(),
  useMutation: () => vi.fn(),
  useConvex: () => ({ url: 'https://happy-animal-123.convex.cloud' }),
  useQueries: (queries: object) =>
    Object.fromEntries(Object.keys(queries).map((id) => [id, arrived])),
}))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useCanGoBack: () => false,
  useRouter: () => ({ state: { location: { state: {} } }, history: {} }),
}))

type Props = ComponentProps<typeof GuestPayView>

const BOBI = 'bobi' as Id<'participants'>
/** This phone's own request, as the server has it. */
let pending: Record<string, unknown> | null
let paidCents: number
const send = vi.fn<() => Promise<Response>>()
const answer = (body: object) => Response.json(body)

beforeEach(() => {
  pending = null
  paidCents = 0
  arrived = null
  localStorage.clear()
  send
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve(answer({ status: 'success', value: null })),
    )
  vi.stubGlobal('fetch', send)
  vi.mocked(useQuery).mockImplementation(((
    query: FunctionReference<'query'>,
  ) => {
    const name = getFunctionName(query)
    if (name === 'paymentSettings:getForGuest') {
      return { revolutUsername: 'tsveti', iban: 'BG80BNBG96611020345678' }
    }
    return name === 'combinedPayments:getPendingForGuest' ? pending : null
  }) as typeof useQuery)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Боби owes 3,00 € at a table with the Host. */
function props(sessionCheck: SessionCheck): Omit<Props, 'transfers'> {
  return {
    billId: 'bill' as Id<'bills'>,
    shareToken: 'link',
    sessionToken: 'token',
    payerId: BOBI,
    mySeatIds: [BOBI],
    activeSeats: [],
    labels: { host: 'Цвети', bobi: 'Боби' },
    readOnly: false,
    sessionCheck,
    pendingCover: null,
    heldElsewhereIds: [],
    data: {
      bill: { restaurantName: 'Механа', status: 'draft' },
      hostParticipantId: 'host',
      participants: [
        { _id: 'host', name: 'Цвети', sortOrder: 0 },
        { _id: BOBI, name: 'Боби', sortOrder: 1 },
      ],
      items: [
        {
          _id: 'soup',
          name: 'Супа',
          quantity: 1,
          unitPriceCents: 300,
          sortOrder: 0,
        },
      ],
      assignments: [{ itemId: 'soup', participantId: BOBI, unitIndex: 0 }],
      participantBalances: [
        {
          participantId: BOBI,
          name: 'Боби',
          owedCents: 300,
          paidCents,
          remainingCents: 300 - paidCents,
          sent: null,
          overpaid: [],
          overpaidCents: 0,
          returned: [],
          holdsMoney: false,
        },
      ],
      waitingTransferSeatIds: [],
      sentByMeCents: paidCents,
    } as unknown as Props['data'],
  }
}

const PHONE = {
  billId: 'bill',
  participantId: BOBI,
  sessionToken: 'token',
  shareToken: 'link',
}

function Page(page: Omit<Props, 'transfers'>) {
  const transfers = useGuestTransfers({
    billId: page.billId,
    session: PHONE,
    bill: { ...page.data, seatMerges: [] },
    closed: false,
  })
  return <GuestPayView {...page} transfers={transfers} />
}

function payPage(sessionCheck: SessionCheck) {
  cleanup()
  const view = render(<Page {...props(sessionCheck)} />)
  return (next: SessionCheck) => view.rerender(<Page {...props(next)} />)
}

const amount = () => screen.queryByTestId('pay-total')
const button = (name: string) => screen.queryByRole('button', { name })
const waits = () => screen.queryByText(PAY_COPY.waitsForConnection)
const undelivered = () => screen.queryByTestId('payment-undelivered')

it('gates payment controls on check-in freshness, while keeping marked transfers and paid slips visible offline', () => {
  const becomes = payPage('checking')
  expect(amount()).toBeNull()
  expect(waits()).toBeNull()
  becomes('unconfirmed')
  expect(amount()).toBeNull()
  expect(button('Плати с Revolut')).toBeNull()
  expect(button(PAY_COPY.cash)).toBeNull()
  // Calm, and never a dead end.
  expect(waits()).not.toBeNull()
  expect(button('Обратно към бележката')).not.toBeNull()
  expect(button('Презареди')).not.toBeNull()
  becomes('checked')
  expect(amount()?.textContent).toContain('3,00')
  expect(button('Плати с Revolut')).not.toBeNull()

  // Marked transfer keeps amount and bank details visible when offline.
  pending = {
    _id: 'request',
    transferInitiatedAt: 1,
    totalCents: 300,
    allocations: [{ participantId: BOBI, amountCents: 300 }],
    payerParticipantId: BOBI,
  }
  const marked = payPage('checked')
  marked('unconfirmed')
  expect(waits()).toBeNull()
  expect(amount()?.textContent).toContain('3,00')
  expect(screen.queryByText('BG80 BNBG 9661 1020 3456 78')).not.toBeNull()

  // Paid slip stays visible offline and asks for nothing.
  pending = null
  paidCents = 300
  payPage('unconfirmed')
  expect(waits()).toBeNull()
  expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Платено')
})

it('a payment on its way when the connection goes stays locked against double-pay, then shows „Чака“', async () => {
  let recorded: (value: Response) => void = () => undefined
  send.mockImplementationOnce(
    () => new Promise((resolve) => (recorded = resolve)),
  )
  const becomes = payPage('checked')
  fireEvent.click(button(PAY_COPY.cash)!)
  becomes('unconfirmed')
  expect(waits()).not.toBeNull()
  becomes('checked')
  // Not offered a second time while the first one is being sent.
  expect(button(PAY_COPY.cash)).toHaveProperty('disabled', true)
  expect(button('Плати с Revolut')).toHaveProperty('disabled', true)
  expect(send).toHaveBeenCalledOnce()
  // The server has it: „Чака“, also before the page's live queries say so.
  await act(async () => {
    recorded(answer({ status: 'success', value: null }))
    await Promise.resolve()
  })
  await vi.waitFor(() =>
    expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Чака'),
  )
})

it('keeps undelivered and server-refused cash warnings visible (including offline) with retry, cancel, and Host guidance', async () => {
  send.mockRejectedValue(new TypeError('Failed to fetch'))
  const becomes = payPage('checked')
  fireEvent.click(button(PAY_COPY.cash)!)
  await vi.waitFor(() => expect(undelivered()).not.toBeNull())
  // Neither the ways to pay (it may be paid) nor „Чака“ (nobody was told).
  expect(button('Плати с Revolut')).toBeNull()
  expect(screen.queryByTestId('pay-stamp')).toBeNull()
  becomes('unconfirmed')
  expect(waits()).toBeNull()
  expect(undelivered()).not.toBeNull()
  expect(button(PAY_COPY.retryNow)).not.toBeNull()
  fireEvent.click(button(PAY_COPY.cancelCash)!)
  becomes('checked')
  expect(undelivered()).toBeNull()
  expect(button('Плати с Revolut')).not.toBeNull()

  // Server refusal keeps the reason and tells the Guest to talk to the Host.
  localStorage.clear()
  const why = COMBINED_PAYMENT_MESSAGES.payerCoveredByOther
  send
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve(
        answer({ status: 'error', errorMessage: 'refused', errorData: why }),
      ),
    )
  payPage('checked')
  fireEvent.click(button(PAY_COPY.cash)!)
  await vi.waitFor(() => expect(undelivered()?.textContent).toContain(why))
  expect(undelivered()?.textContent).toContain(
    'Ако вече даде парите, кажи на Цвети.',
  )
  expect(button(PAY_COPY.retryNow)?.dataset.variant).toBe('outline')
  expect(send).toHaveBeenCalledOnce()
})

it('for an undelivered Revolut transfer, suppresses success toast and places actions before bank details', async () => {
  vi.stubGlobal('open', () => ({}))
  send.mockRejectedValue(new TypeError('Failed to fetch'))
  payPage('checked')
  fireEvent.click(button('Плати с Revolut')!)
  await vi.waitFor(() => expect(undelivered()).not.toBeNull())
  // A toast over the top of the page would hide the warning on the way back.
  expect(toast.success).not.toHaveBeenCalled()
  for (const name of [PAY_COPY.retryNow, PAY_COPY.cancelTransfer]) {
    expect(
      button(name)!.compareDocumentPosition(
        screen.getByTestId('bank-details'),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  }
})

it('a marked payment goes out with the sum on the slip, seat by seat', () => {
  vi.stubGlobal('open', () => ({}))
  payPage('checked')
  fireEvent.click(button('Плати с Revolut')!)
  const [, init] = send.mock.calls[0] as unknown as [string, { body: string }]
  expect(JSON.parse(init.body)).toMatchObject({
    args: [{ markedCents: { [BOBI]: 300 } }],
  })
})

it('a marked payment the Host sees nothing of is never dropped in silence', async () => {
  vi.stubGlobal('open', () => ({}))
  arrived = { sentCents: 0 }
  payPage('checked')
  fireEvent.click(button('Плати с Revolut')!)
  const notice = await screen.findByTestId('lost-payment')
  expect(notice.textContent).toMatch(
    /^Отбеляза превод 3,00\s€, но Цвети не го вижда/,
  )
  expect(notice.textContent).not.toContain(' 0,00')
})
