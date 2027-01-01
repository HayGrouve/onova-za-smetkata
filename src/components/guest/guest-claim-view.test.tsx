// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLAIM_COPY } from '#/lib/claim-copy.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { GuestClaimView } from './guest-claim-view.tsx'

/** What the page asked the server to do, in order. */
const sent = vi.hoisted(() => [] as Array<[string, Record<string, unknown>]>)
vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  return {
    useMutation: (mutation: Parameters<typeof getFunctionName>[0]) => {
      const call = (args: Record<string, unknown>) => {
        sent.push([getFunctionName(mutation), args])
        return Promise.resolve({ itemId: 'beer', unitIndex: 0 })
      }
      return Object.assign(call, { withOptimisticUpdate: () => call })
    },
    useQuery: () => null,
  }
})
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

beforeEach(() => {
  sent.length = 0
  Element.prototype.scrollIntoView = () => undefined
  // A phone that once folded the dock keeps the key; folding is gone.
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('onova-dock-collapsed', '1')
  vi.stubGlobal('CSS', { escape: (text: string) => text })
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
  waitingTransferSeatIds: [],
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
  seatIds = ['Ани'],
  pendingCover: Props['pendingCover'] = null,
) {
  cleanup()
  const page = (now: Props['data']) => (
    <GuestClaimView
      billId={'bill' as Props['billId']}
      shareToken="link"
      sessionToken="session"
      data={now}
      participantId={'Ани' as Props['participantId']}
      mySeatIds={seatIds as Props['mySeatIds']}
      labels={{ host: 'Цвети', Ани: 'Ани', Мария: 'Мария' }}
      readOnly={false}
      pendingCover={pendingCover}
      activeSeats={[]}
      onSwitchIdentity={vi.fn()}
      transfers={{ intent: null, lost: [], ...transfers } as Props['transfers']}
    />
  )
  const { rerender } = render(page(bill))
  /** The same page after the Host changed the bill. */
  return (now: Props['data']) => rerender(page(now))
}

const toPay = () => screen.queryByRole('button', { name: /^Към плащане/ })

it('the total and „Към плащане“ show also on a phone that once folded the dock', () => {
  claimPage()
  for (const element of [
    screen.getByTestId('claim-pay-bar-amount'),
    screen.getByRole('button', { name: /^Към плащане/ }),
  ]) {
    expect(element.closest('[class~="max-md:hidden"]')).toBeNull()
  }
})

it('a payment the Host does not know of: says so in the page and asks for no other', () => {
  vi.useFakeTimers()
  const retry = vi.fn()
  claimPage({ intent: { ...intent, late: true }, retry })
  expect(toPay()).toBeNull()
  screen.getByRole('button', { name: /^Виж плащането/ })
  expect(screen.queryByText('Чака')).toBeNull()
  // The page has just opened and is sending it: usually nothing to say.
  expect(screen.queryByTestId('undelivered-notice')).toBeNull()
  act(() => vi.advanceTimersByTime(2_000))
  expect(screen.getByTestId('undelivered-notice').textContent).toContain(
    PAY_COPY.undelivered('Цвети', false),
  )
  // The notice may be off the screen: the slip says it too and leads there.
  const news = screen.getByText(CLAIM_COPY.notKnown('Цвети'))
  expect(screen.getByTestId('claim-dock').contains(news)).toBe(true)
  fireEvent.click(news)
  expect(
    document.activeElement?.contains(screen.getByTestId('undelivered-notice')),
  ).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: PAY_COPY.retryNow }))
  expect(retry).toHaveBeenCalledOnce()
})

it('shows dismissible lost-payment, partial-seen, and covered-by warnings (suppressing refusal once settled)', () => {
  // Lost seat payment stays in view until dismissed; nothing red meanwhile.
  const dismiss = vi.fn()
  claimPage({ lost: [intent], dismiss })
  expect(toPay()?.dataset.variant).toBe('outline')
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

it('a tap on a line with nothing free says what can be done, and the slip never has a dead button', () => {
  claimPage()
  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  // Mine already: the way back and „Делим“, no scolding.
  expect(screen.getByText(CLAIM_COPY.alreadyTaken(1, null))).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Махни: Бира' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Делим: Бира' })).toBeTruthy()

  // Nothing taken: the slip says what to do instead of offering to pay.
  const empty = {
    ...data,
    assignments: [
      { _id: 'a1', itemId: 'beer', participantId: 'host', unitIndex: 0 },
    ],
    participantBalances: data.participantBalances.map((seat) => ({
      ...seat,
      owedCents: 0,
      remainingCents: 0,
    })),
  } as Props['data']
  claimPage({}, empty)
  expect(screen.getByText(CLAIM_COPY.empty)).toBeTruthy()
  expect(toPay()).toBeNull()
  // Somebody else's: whose it is, and „Делим“, but nothing to take back.
  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  expect(screen.getByText(CLAIM_COPY.takenBy('Цвети'))).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Махни: Бира' })).toBeNull()
})

it('a Covered seat picked for the next taps is still picked after a reload', () => {
  const table = {
    ...data,
    participants: [
      ...data.participants,
      { _id: 'Мария', name: 'Мария', sortOrder: 2 },
    ],
  } as Props['data']
  claimPage({}, table, ['Ани', 'Мария'])
  fireEvent.click(screen.getByRole('button', { name: 'Мария' }))
  claimPage({}, table, ['Ани', 'Мария'])
  expect(screen.getByRole('button', { name: /^За Мария: Бира/ })).toBeTruthy()
  // No longer covered from here: the taps are the Guest's own again.
  claimPage({}, table)
  expect(screen.getByRole('button', { name: /^Мое: Бира/ })).toBeTruthy()
})

const maria = {
  ...data,
  participants: [
    ...data.participants,
    { _id: 'Мария', name: 'Мария', sortOrder: 2 },
  ],
}
const change = () => sent.map(([name]) => name.split(':')[1])

it('a friend pays and the Guest took more after: says how much is left and when, without a red button', () => {
  const friend = { payerName: 'Боби', coveredAmountCents: 300, sent: true }
  claimPage({}, data, ['Ани'], friend)
  expect(screen.queryByText(/които не са в това плащане/)).toBeNull()
  // All of it is the friend's: no sum on the button.
  screen.getByRole('button', { name: 'Виж плащането' })
  const more = {
    ...data,
    participantBalances: data.participantBalances.map((seat) => ({
      ...seat,
      owedCents: 620,
      remainingCents: 620,
    })),
  }
  claimPage({}, more, ['Ани'], friend)
  // Only what is mine to pay, not the 6,20 € with the friend's part.
  screen.getByRole('button', { name: /^Виж плащането · 3,20\s€$/ })
  const left = PAY_COPY.notInFriends('3,20\u00a0€', 'Цвети')
  expect(left).toContain('Имаш още 3,20\u00a0€, които не са в това плащане.')
  // On the slip, so it is on the screen wherever the receipt is scrolled.
  expect(screen.getByTestId('claim-dock').textContent).toContain(left)
  expect(screen.queryByText(/Не е нужно/)).toBeNull()
  expect(
    screen
      .getAllByRole('button')
      .filter((one) => one.dataset.variant === 'default'),
  ).toEqual([])
})

it('whom the taps are for can be switched while a payment waits, as long as lines can be tapped', () => {
  const waiting = { intent, delivered: true } as Partial<Props['transfers']>
  const table = { ...maria, waitingTransferSeatIds: ['Ани'] } as Props['data']
  claimPage(waiting, table, ['Ани', 'Мария'])
  fireEvent.click(screen.getByRole('button', { name: 'Мария' }))
  expect(screen.getByRole('button', { name: /^За Мария: Бира/ })).toBeTruthy()
  // One seat: nobody to switch to.
  claimPage(waiting, table)
  expect(screen.queryByText('Отбелязваш за')).toBeNull()
})

it('a friend who has not paid yet, and nothing of mine left: no word of it and no payment to look at', () => {
  const friend = { payerName: 'Боби', coveredAmountCents: 300, sent: false }
  claimPage({}, data, ['Ани'], friend)
  expect(screen.getByText(/Боби ще плати и за теб/)).toBeTruthy()
  const nothing = {
    ...data,
    assignments: [],
    participantBalances: data.participantBalances.map((seat) => ({
      ...seat,
      owedCents: 0,
      remainingCents: 0,
    })),
  } as Props['data']
  claimPage({}, nothing, ['Ани'], friend)
  expect(screen.queryByText(/Боби ще плати/)).toBeNull()
  expect(screen.queryByText(/Виж плащането/)).toBeNull()
  expect(screen.getByText(CLAIM_COPY.empty)).toBeTruthy()
})

it('a take opens nothing on the receipt: the slip has the dish, „Махни“ once and „Делим“', async () => {
  const six = {
    ...data,
    items: [{ ...data.items[0], quantity: 6 }],
  }
  claimPage({}, six)
  const dock = screen.getByTestId('claim-dock')
  const receipt = document.querySelector('[data-line]')!
  const before = receipt.querySelectorAll('button').length
  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  expect(receipt.querySelectorAll('button')).toHaveLength(before)
  const giveBack = screen.getByRole('button', { name: 'Махни: Бира' })
  expect(dock.contains(giveBack)).toBe(true)
  giveBack.focus()
  fireEvent.click(giveBack)
  // Nothing is left there for the second tap of a double one.
  expect(screen.queryByRole('button', { name: 'Махни: Бира' })).toBeNull()
  expect(dock.contains(document.activeElement)).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Делим: Бира' }))
  expect(screen.getByRole('region', { name: 'Бира' })).toBeTruthy()
  expect(document.activeElement?.getAttribute('aria-expanded')).toBe('true')
  await act(() => Promise.resolve())
  expect(change().filter((name) => name === 'takeUnit')).toHaveLength(2)
})

it('a dish that is no longer mine leaves the slip, without „Взето от“ nobody', () => {
  // The server's answer never comes here, so the Unit stays free.
  claimPage({}, { ...data, assignments: [] })
  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  expect(change()).toEqual(['takeUnit'])
  expect(screen.queryByText(/Взето от/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Махни: Бира' })).toBeNull()
})

it('„Махни“ in the panel: the focus goes to „Затвори“, not nowhere', () => {
  claimPage()
  fireEvent.click(screen.getByRole('button', { name: /^Бройки на Бира/ }))
  const giveBack = screen.getByRole('button', { name: 'Махни: Бира' })
  giveBack.focus()
  fireEvent.click(giveBack)
  expect(change()).toEqual(['releaseUnit'])
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Затвори')
})

it('„Махни“ on a Unit shared with a Covered seat gives back for the one marked for, and the panel names them', () => {
  const shared = {
    ...maria,
    assignments: ['Ани', 'Мария'].map((participantId) => ({
      _id: participantId,
      itemId: 'beer',
      participantId,
      unitIndex: 0,
    })),
  } as unknown as Props['data']
  const seats = ['Ани', 'Мария']
  for (const who of seats) {
    sent.length = 0
    sessionStorage.clear()
    claimPage({}, shared, seats)
    fireEvent.click(
      screen.getByRole('button', { name: who === 'Ани' ? 'теб' : who }),
    )
    fireEvent.click(screen.getByRole('button', { name: /: Бира/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Махни: Бира' }))
    expect(sent.map(([, args]) => args.participantId)).toEqual([who])
  }
  fireEvent.click(screen.getByRole('button', { name: /^Бройки на Бира/ }))
  const panel = screen.getByRole('region', {
    name: 'Бира, за Мария',
  }).textContent
  expect(panel).toContain('Мария дели с Ани, за Мария')
  expect(panel).not.toMatch(/твои|Делиш|ти плащаш/)
})

it('„Делим“ on a line only others hold offers to join their Unit, and no button that cannot be used', () => {
  const taken = {
    ...data,
    assignments: [
      { _id: 'a1', itemId: 'beer', participantId: 'host', unitIndex: 0 },
    ],
  } as unknown as Props['data']
  claimPage({}, taken)
  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Делим: Бира' }))
  const panel = screen.getByRole('region', { name: 'Бира' })
  expect(panel.querySelector('button:disabled')).toBeNull()
  expect(panel.textContent).toContain('При Цвети, ти ще платиш 1,50\u00a0€')
  fireEvent.click(screen.getByRole('button', { name: 'Споделихме я' }))
  expect(change()).toEqual(['joinUnit'])
})

it('the Host fixes the name and the price of the dish tapped last: „Махни“ and the open panel stay', async () => {
  const update = claimPage(
    {},
    {
      ...data,
      items: [{ ...data.items[0], quantity: 2 }],
    },
  )
  fireEvent.click(screen.getByRole('button', { name: /^Мое: Бира/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Делим: Бира' }))
  await act(() => Promise.resolve())
  const line = document.activeElement
  update({
    ...data,
    items: [
      { ...data.items[0], name: 'Бира 0.5', unitPriceCents: 350, quantity: 2 },
    ],
  })
  const dock = screen.getByTestId('claim-dock')
  expect(
    dock.contains(screen.getByRole('button', { name: 'Махни: Бира 0.5' })),
  ).toBe(true)
  expect(screen.getByRole('region', { name: 'Бира 0.5' })).toBeTruthy()
  // The same line, not a new one: the focus is still on it.
  expect(document.activeElement).toBe(line)
})

it('own seat paid by hand, the payment also for somebody else: not „Платено“ until the Host has all of it', () => {
  vi.useFakeTimers()
  const [own] = data.participantBalances
  const bill = (waiting: object | null): Props['data'] =>
    ({
      ...data,
      participants: [
        ...data.participants,
        { _id: 'Боби', name: 'Боби', sortOrder: 2 },
      ],
      participantBalances: [
        { ...own, remainingCents: 0, sent: waiting },
        { ...own, participantId: 'Боби', name: 'Боби', sent: waiting },
      ],
    }) as Props['data']

  claimPage(
    { intent: { ...intent, otherIds: ['Боби'], late: true } },
    bill(null),
  )
  act(() => vi.advanceTimersByTime(2_000))
  expect(screen.queryByTestId('undelivered-notice')).not.toBeNull()
  expect(screen.queryByText('Платено')).toBeNull()
  screen.getByRole('button', { name: /^Виж плащането · 3,00\s€$/ })

  claimPage({}, bill({ requestId: 'request', payerId: 'Ани', totalCents: 300 }))
  expect(screen.queryByText('Платено')).toBeNull()
  expect(screen.queryByText('Чака')).not.toBeNull()

  claimPage({}, bill(null))
  expect(screen.queryByText('Платено')).not.toBeNull()
})
