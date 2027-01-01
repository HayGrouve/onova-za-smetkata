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
import {
  BillHeaderTitleProvider,
  useBillHeaderSlot,
} from '#/components/layout/bill-header-title.tsx'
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

const REVOLUT = PAY_COPY.payRevolut('3,00\u00a0€')
const BOBI = 'bobi' as Id<'participants'>
/** This phone's own request, as the server has it. */
let pending: Record<string, unknown> | null
let paidCents: number
let owedCents: number
let settings: object
let rejection: object | null
/** Ани owes too, and nobody pays for her yet. */
let aniCents: number | null
let friend: Props['pendingCover']
const send = vi.fn<() => Promise<Response>>()
const answer = (body: object) => Response.json(body)

beforeEach(() => {
  pending = null
  paidCents = 0
  arrived = null
  owedCents = 300
  settings = { revolutUsername: 'tsveti', iban: 'BG80BNBG96611020345678' }
  rejection = null
  aniCents = null
  friend = null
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
      return settings
    }
    if (name === 'combinedPayments:getRejectedForGuest') return rejection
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
    labels: { host: 'Цвети', bobi: 'Боби', ani: 'Ани' },
    readOnly: false,
    sessionCheck,
    pendingCover: friend,
    heldElsewhereIds: [],
    data: {
      bill: { restaurantName: 'Механа', status: 'draft' },
      hostParticipantId: 'host',
      participants: [
        { _id: 'host', name: 'Цвети', sortOrder: 0 },
        { _id: BOBI, name: 'Боби', sortOrder: 1 },
        ...(aniCents === null
          ? []
          : [{ _id: 'ani', name: 'Ани', sortOrder: 2 }]),
      ],
      items: [
        {
          _id: 'soup',
          name: 'Супа',
          quantity: 1,
          unitPriceCents: owedCents,
          sortOrder: 0,
        },
        ...(aniCents === null
          ? []
          : [
              {
                _id: 'cake',
                name: 'Торта',
                quantity: 1,
                unitPriceCents: aniCents,
                sortOrder: 1,
              },
            ]),
      ],
      assignments: [
        { itemId: 'soup', participantId: BOBI, unitIndex: 0 },
        ...(aniCents === null
          ? []
          : [{ itemId: 'cake', participantId: 'ani', unitIndex: 0 }]),
      ],
      participantBalances: [
        {
          participantId: BOBI,
          name: 'Боби',
          owedCents,
          paidCents,
          remainingCents: owedCents - paidCents,
          sent: null,
          overpaid: [],
          overpaidCents: 0,
          returned: [],
          holdsMoney: false,
        },
        ...(aniCents === null
          ? []
          : [
              {
                participantId: 'ani',
                name: 'Ани',
                owedCents: aniCents,
                paidCents: 0,
                remainingCents: aniCents,
                sent: pending?.transferInitiatedAt
                  ? { requestId: 'request', payerId: BOBI }
                  : null,
                overpaid: [],
                overpaidCents: 0,
                returned: [],
                holdsMoney: false,
              },
            ]),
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

/** Where the page puts its way back. */
function Header() {
  return <header ref={useBillHeaderSlot().ref} />
}

function Page(page: Omit<Props, 'transfers'>) {
  const transfers = useGuestTransfers({
    billId: page.billId,
    session: PHONE,
    bill: { ...page.data, seatMerges: [] },
    closed: false,
  })
  return (
    <BillHeaderTitleProvider>
      <Header />
      <GuestPayView {...page} transfers={transfers} />
    </BillHeaderTitleProvider>
  )
}

function payPage(sessionCheck: SessionCheck) {
  cleanup()
  const view = render(<Page {...props(sessionCheck)} />)
  return (next: SessionCheck) => view.rerender(<Page {...props(next)} />)
}

const amount = () => screen.queryByTestId('pay-total')
const button = (name: string) => screen.queryByRole('button', { name })
const waits = () => screen.queryByText(PAY_COPY.waitsForConnection)
const ALL_SETTLED = /Сметката ти е чиста/
const undelivered = () => screen.queryByTestId('payment-undelivered')

it('gates payment controls on check-in freshness, while keeping marked transfers and paid slips visible offline', () => {
  const becomes = payPage('checking')
  expect(amount()).toBeNull()
  expect(waits()).toBeNull()
  becomes('unconfirmed')
  expect(amount()).toBeNull()
  expect(button(REVOLUT)).toBeNull()
  expect(button(PAY_COPY.cash)).toBeNull()
  // Calm, and never a dead end.
  expect(waits()).not.toBeNull()
  expect(button(PAY_COPY.back)).not.toBeNull()
  expect(button('Презареди')).not.toBeNull()
  becomes('checked')
  expect(amount()?.textContent).toContain('3,00')
  expect(button(REVOLUT)).not.toBeNull()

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
  expect(button(REVOLUT)).toHaveProperty('disabled', true)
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
  expect(button(REVOLUT)).toBeNull()
  expect(screen.queryByTestId('pay-stamp')).toBeNull()
  becomes('unconfirmed')
  expect(waits()).toBeNull()
  expect(undelivered()).not.toBeNull()
  expect(button(PAY_COPY.retryNow)).not.toBeNull()
  fireEvent.click(button(PAY_COPY.cancelCash)!)
  becomes('checked')
  expect(undelivered()).toBeNull()
  expect(button(REVOLUT)).not.toBeNull()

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

it('an undelivered transfer: no success toast, actions before bank details, and those only for the bank', async () => {
  vi.stubGlobal('open', () => ({}))
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: () => Promise.resolve() },
  })
  send.mockRejectedValue(new TypeError('Failed to fetch'))
  payPage('checked')
  fireEvent.click(button(REVOLUT)!)
  await vi.waitFor(() => expect(undelivered()).not.toBeNull())
  // A toast over the top of the page would hide the warning on the way back.
  expect(toast.success).not.toHaveBeenCalled()
  expect(screen.queryByTestId('bank-details')).toBeNull()

  fireEvent.click(button(PAY_COPY.cancelTransfer)!)
  fireEvent.click(button(PAY_COPY.copyIban)!)
  const details = await screen.findByTestId(
    'bank-details',
    {},
    { timeout: 4_000 },
  )
  for (const name of [PAY_COPY.retryNow, PAY_COPY.cancelTransfer]) {
    expect(
      button(name)!.compareDocumentPosition(details) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  }
})

it('a marked payment goes out with the sum on the slip, seat by seat', () => {
  vi.stubGlobal('open', () => ({}))
  payPage('checked')
  fireEvent.click(button(PAY_COPY.payRevolut('3,00\u00a0€'))!)
  const [, init] = send.mock.calls[0] as unknown as [string, { body: string }]
  expect(JSON.parse(init.body)).toMatchObject({
    args: [{ markedCents: { [BOBI]: 300 } }],
  })
})

it('a marked payment the Host sees nothing of is never dropped in silence', async () => {
  vi.stubGlobal('open', () => ({}))
  arrived = { sentCents: 0 }
  const becomes = payPage('checked')
  fireEvent.click(button(PAY_COPY.payRevolut('3,00\u00a0€'))!)
  const notice = await screen.findByTestId('lost-payment')
  expect(notice.textContent).toMatch(
    /^Отбеляза превод 3,00\s€, но Цвети не го вижда/,
  )
  expect(notice.textContent).not.toContain(' 0,00')
  paidCents = 300
  becomes('checked')
  expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Платено')
  expect(screen.queryByText(ALL_SETTLED)).toBeNull()
})

it('a paid slip does not say that all is settled while a payment is undelivered', async () => {
  paidCents = 300
  payPage('checked')
  expect(screen.queryByText(ALL_SETTLED)).not.toBeNull()

  paidCents = 0
  vi.stubGlobal('open', () => ({}))
  send.mockRejectedValue(new TypeError('Failed to fetch'))
  const becomes = payPage('checked')
  fireEvent.click(button(PAY_COPY.payRevolut('3,00\u00a0€'))!)
  await vi.waitFor(() => expect(undelivered()).not.toBeNull())
  // The Host marked it by hand before the message got there.
  paidCents = 300
  becomes('checked')
  expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Платено')
  expect(screen.queryByText(ALL_SETTLED)).toBeNull()
})

it('the first way the Host gave is the red one with the sum; a notice about sent money makes it quiet', () => {
  const red = () =>
    screen
      .getAllByRole('button')
      .filter((one) => one.dataset.variant === 'default')
      .map((one) => one.textContent)
  settings = { iban: 'BG80BNBG96611020345678' }
  payPage('checked')
  expect(red()).toEqual([PAY_COPY.copyIbanFor('3,00\u00a0€')])
  settings = {}
  payPage('checked')
  expect(screen.queryByText(PAY_COPY.noDetails('Цвети'))).not.toBeNull()
  expect(red()).toEqual([PAY_COPY.cashFor('3,00\u00a0€')])
  rejection = { requestId: 'old', totalCents: 300 }
  payPage('checked')
  expect(screen.queryByTestId('transfer-rejected')).not.toBeNull()
  expect(red()).toEqual([])
})

it('says so when the sum is not the one this phone showed for the same Units', () => {
  payPage('checked')
  const changed = () => screen.queryByTestId('pay-sum-changed')
  expect(changed()).toBeNull()
  owedCents = 350
  payPage('checked')
  expect(changed()?.textContent).toBe(
    PAY_COPY.sumChanged('3,00\u00a0€', '3,50\u00a0€'),
  )
})

it('a price changed for a picked person is said too; picking and dropping them is not news', () => {
  aniCents = 200
  const becomes = payPage('checked')
  const changed = () => screen.queryByTestId('pay-sum-changed')?.textContent
  /** The server keeps whom the Guest picked, before any money is sent. */
  const picked = (ids: string[]) => {
    pending = {
      _id: 'request',
      totalCents: 0,
      coveredParticipantIds: ids,
      payerParticipantId: BOBI,
    }
    becomes('checked')
  }
  picked(['ani'])
  expect(amount()?.textContent).toBe('5,00\u00a0€')
  expect(changed()).toBeUndefined()
  aniCents = 250
  becomes('checked')
  expect(changed()).toBe(PAY_COPY.sumChanged('5,00\u00a0€', '5,50\u00a0€'))
  picked([])
  expect(amount()?.textContent).toBe('3,00\u00a0€')
  expect(changed()).toBeUndefined()
})

it('a friend pays and the Guest took more after: what is left and when, not „Не е нужно“', () => {
  friend = { payerName: 'Ани', coveredAmountCents: 300, sent: true }
  owedCents = 620
  payPage('checked')
  expect(document.body.textContent).toContain(
    PAY_COPY.notInFriends('3,20\u00a0€', 'Цвети'),
  )
  expect(document.body.textContent).not.toContain('Не е нужно')
  expect(
    screen
      .getAllByRole('button')
      .filter((one) => one.dataset.variant === 'default'),
  ).toEqual([])
})

it('after paying and after cancelling the focus is on the sum, not lost', async () => {
  send.mockRejectedValue(new TypeError('Failed to fetch'))
  payPage('checked')
  const press = (name: string) => {
    button(name)!.focus()
    fireEvent.click(button(name)!)
  }
  const focused = () => document.activeElement?.getAttribute('aria-label')
  press(PAY_COPY.cash)
  await vi.waitFor(() => expect(undelivered()).not.toBeNull())
  expect(focused()).toBe(`${PAY_COPY.cashLabel('Цвети')}: 3,00\u00a0€`)
  press(PAY_COPY.cancelCash)
  expect(undelivered()).toBeNull()
  expect(focused()).toBe(`${PAY_COPY.toPay('Цвети')}: 3,00\u00a0€`)
})

it('a friend’s payment the Host confirmed is not a changed sum', () => {
  owedCents = 1921
  const becomes = payPage('checked')
  paidCents = 1731
  becomes('checked')
  expect(amount()?.textContent).toBe('1,90\u00a0€')
  expect(screen.queryByTestId('pay-sum-changed')).toBeNull()
})

it('a slip is not paid while the payment for somebody else is undelivered or waits for the Host', async () => {
  vi.stubGlobal('open', () => ({}))
  send.mockRejectedValue(new TypeError('Failed to fetch'))
  aniCents = 300
  // Ани is picked: the server keeps the pick, not sent yet.
  pending = { _id: 'pick', coveredParticipantIds: ['ani'], totalCents: 600 }
  const becomes = payPage('checked')
  expect(amount()?.textContent).toContain('6,00')
  fireEvent.click(button(PAY_COPY.payRevolut('6,00\u00a0€'))!)
  await vi.waitFor(() => expect(undelivered()).not.toBeNull())

  // The Host marks his own 3,00 by hand: hers are on nobody's list yet.
  paidCents = 300
  becomes('checked')
  expect(undelivered()).not.toBeNull()
  expect(amount()?.textContent).toContain('6,00')
  expect(button(PAY_COPY.retryNow)).not.toBeNull()
  expect(button(PAY_COPY.cancelTransfer)).not.toBeNull()
  expect(screen.queryByTestId('pay-stamp')).toBeNull()

  // It arrives, for her alone.
  localStorage.clear()
  pending = {
    _id: 'request',
    transferInitiatedAt: 1,
    coveredParticipantIds: ['ani'],
    totalCents: 300,
  }
  payPage('checked')
  expect(amount()?.textContent).toContain('3,00')
  expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Чака')
  expect(button(PAY_COPY.cancelTransfer)).not.toBeNull()
  expect(screen.queryByText(ALL_SETTLED)).toBeNull()

  // One for himself alone: the Host marked it by hand and still has it waiting.
  aniCents = null
  pending = { _id: 'request', transferInitiatedAt: 1, totalCents: 300 }
  payPage('checked')
  expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Платено')
  expect(screen.queryByText(ALL_SETTLED)).toBeNull()

  // The Host does not see it: a notice above says so.
  pending = null
  rejection = { requestId: 'request', totalCents: 300 }
  payPage('checked')
  expect(screen.queryByTestId('transfer-rejected')).not.toBeNull()
  expect(screen.queryByText(ALL_SETTLED)).toBeNull()
  rejection = null

  // The Host confirms it.
  aniCents = 300
  pending = null
  payPage('checked')
  expect(screen.queryByTestId('pay-stamp')?.textContent).toBe('Платено')
  expect(screen.queryByText(ALL_SETTLED)).not.toBeNull()
})
