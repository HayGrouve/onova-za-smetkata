// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { createGuestFlowSession } from '#/lib/guest-flow-session/guest-flow-session.ts'
import type {
  FlowOutcome,
  SeatServer,
} from '#/lib/guest-flow-session/guest-flow-session.ts'
import {
  joinNoticeStore,
  localSeatStore,
} from '#/lib/guest-flow-session/local-seat-store.ts'
import { useGuestSessionHeartbeat } from './use-guest-session-heartbeat.ts'
import { useGuestBillSession } from './use-guest-bill-session.ts'

/** Whether the server has a payment this phone marked, when asked. */
let arrived:
  { coveredByName?: string; sentCents?: number } | null | Error | undefined =
  null
vi.mock('convex/react', () => ({
  useQuery: vi.fn(),
  useConvex: () => ({ url: 'https://happy-animal-123.convex.cloud' }),
  useQueries: (queries: object) =>
    Object.fromEntries(Object.keys(queries).map((id) => [id, arrived])),
}))
const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))
const confirm = vi.hoisted(() => vi.fn())
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm }),
}))
vi.mock('#/hooks/use-guest-session-heartbeat.ts', () => ({
  useGuestSessionHeartbeat: vi.fn(() => 'checked'),
}))

const flow = {
  rememberCoveredSeats: vi.fn((covers: string[]) => {
    const stored = localSeatStore.read(BILL)
    if (stored)
      localSeatStore.write({ ...stored, coveredParticipantIds: covers })
  }),
  sessionLost: vi.fn((): FlowOutcome => ({ to: 'picker', message: '' })),
  leaveClaimPage: vi.fn((): FlowOutcome => ({ to: 'picker', message: '' })),
  switchIdentity: vi.fn(() => ({ to: 'join', shareToken: 'link' })),
}
vi.mock('#/lib/guest-flow-session/use-guest-flow-session.ts', () => ({
  useGuestFlowSession: () => flow,
}))

const BILL = 'bill-1'

/** What the server says about the bill: the phone covers `covers`. */
function billFromServer(covers: string[]) {
  return {
    bill: { status: 'draft', guestsMayAdd: true },
    mayRenameSelf: false,
    participants: [
      { _id: 'ani', name: 'Ани', sortOrder: 1 },
      { _id: 'bobi', name: 'Боби', sortOrder: 2 },
      { _id: 'carl', name: 'Карл', sortOrder: 3 },
    ],
    hostParticipantId: undefined,
    mySeatIds: ['ani', ...covers],
    seatMerges: [],
    participantBalances: [],
  }
}

let bill = billFromServer([])
/** The arguments of every `bills.getForGuest` subscription, in order. */
let billQueries: Array<Record<string, unknown>> = []

beforeEach(() => {
  arrived = null
  localStorage.clear()
  sessionStorage.clear()
  billQueries = []
  bill = billFromServer([])
  vi.mocked(useQuery).mockImplementation(((
    query: FunctionReference<'query'>,
    args: Record<string, unknown> | 'skip',
  ) => {
    if (getFunctionName(query) !== 'bills:getForGuest') return undefined
    if (args !== 'skip') billQueries.push(args)
    return bill
  }) as typeof useQuery)
  localSeatStore.write({
    billId: BILL,
    participantId: 'ani',
    sessionToken: 'ani-token',
    shareToken: 'link',
    coveredParticipantIds: ['bobi'],
  })
})

afterEach(() => {
  flow.rememberCoveredSeats.mockClear()
  flow.leaveClaimPage.mockClear()
  flow.switchIdentity.mockClear()
  confirm.mockReset()
  navigate.mockClear()
})

function renderSession() {
  return renderHook(() => useGuestBillSession(BILL as Id<'bills'>, 'link'))
}

describe('the claim page’s bill subscription', () => {
  it('asks what became of the phone’s own seat only, not its Covered seats', () => {
    bill = billFromServer(['bobi'])
    renderSession()
    expect(billQueries.length).toBeGreaterThan(0)
    for (const args of billQueries) expect(args.seatIds).toEqual(['ani'])
  })

  it('saves the covers the server moved once, and keeps asking the same thing', () => {
    bill = billFromServer(['carl'])
    const view = renderSession()
    expect(flow.rememberCoveredSeats).toHaveBeenCalledTimes(1)
    expect(flow.rememberCoveredSeats).toHaveBeenCalledWith(['carl'])
    expect(localSeatStore.read(BILL)?.coveredParticipantIds).toEqual(['carl'])

    // The bill updates (a new object, the same covers): nothing to save.
    bill = billFromServer(['carl'])
    view.rerender()
    expect(flow.rememberCoveredSeats).toHaveBeenCalledTimes(1)
    expect(new Set(billQueries.map((args) => String(args.seatIds)))).toEqual(
      new Set(['ani']),
    )
  })
})

describe('a claim page whose seat leaves the bill', () => {
  it('stays, on the seat the phone took meanwhile, instead of clearing it', () => {
    const real = createGuestFlowSession({
      billId: BILL,
      store: localSeatStore,
      server: {} as SeatServer,
      newSessionToken: () => 'token',
      deviceId: () => 'device',
    })
    flow.leaveClaimPage.mockImplementation(((
      ...args: Parameters<typeof real.leaveClaimPage>
    ) => real.leaveClaimPage(...args)) as never)
    const view = renderSession()
    expect(view.result.current.participantId).toBe('ani')

    // Another seat is saved under the open page, then Ани leaves the bill.
    localSeatStore.write({
      billId: BILL,
      participantId: 'bobi',
      sessionToken: 'bobi-token',
      shareToken: 'link',
    })
    bill = {
      ...billFromServer([]),
      participants: bill.participants.filter((p) => p._id !== 'ani'),
      mySeatIds: ['bobi'],
    }
    view.rerender()

    expect(flow.leaveClaimPage).toHaveBeenCalledWith(
      'seat-removed',
      'link',
      expect.objectContaining({ removedSeatId: 'ani' }),
    )
    expect(navigate).not.toHaveBeenCalled()
    expect(localSeatStore.read(BILL)?.participantId).toBe('bobi')
    expect(view.result.current.participantId).toBe('bobi')
  })
})

describe('a claim or pay page that hands over to join', () => {
  // Back must not land on the page that just gave up: it would go to join
  // again, and the Guest could never leave.
  const toJoin = { to: '/bills/$billId/join', search: { t: 'link' } }

  function expectReplacedByJoin() {
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ ...toJoin, replace: true }),
    )
  }

  it('takes its place in the history when the phone holds no seat', () => {
    localSeatStore.clear(BILL)
    flow.leaveClaimPage.mockReturnValueOnce({
      to: 'join',
      shareToken: 'link',
    })
    renderSession()
    expect(flow.leaveClaimPage).toHaveBeenCalledWith(
      'missing-session',
      'link',
      expect.anything(),
    )
    expectReplacedByJoin()
  })

  it('takes its place when the seat left the bill, with the news kept', () => {
    flow.leaveClaimPage.mockReturnValueOnce({
      to: 'join',
      shareToken: 'link',
      message: 'Новина.',
      notice: true,
    })
    bill = {
      ...billFromServer([]),
      participants: bill.participants.filter((p) => p._id !== 'ani'),
      mySeatIds: [],
    }
    renderSession()
    expectReplacedByJoin()
    expect(joinNoticeStore.read(BILL)).toEqual({ message: 'Новина.' })
  })

  it('takes its place when a check-in finds the session lost', () => {
    flow.sessionLost.mockReturnValueOnce({ to: 'join', shareToken: 'link' })
    renderSession()
    const onSessionLost = vi.mocked(useGuestSessionHeartbeat).mock.lastCall?.[1]
    act(() => onSessionLost?.())
    expectReplacedByJoin()
  })
})

describe('„Не съм Ани“', () => {
  it('asks first when the seat would leave the bill; „Остави“ keeps it', async () => {
    bill = { ...billFromServer([]), mayRenameSelf: true }
    confirm.mockResolvedValue(false)
    const { result } = renderSession()
    await act(() => result.current.handleSwitchIdentity())
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Не си Ани?',
        description: 'Мястото ще бъде махнато и ще избереш отново.',
        confirmLabel: 'Да, махни го',
        cancelLabel: 'Остави',
      }),
    )
    expect(flow.switchIdentity).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('„Да, махни го“ lets go and goes to pick again', async () => {
    bill = { ...billFromServer([]), mayRenameSelf: true }
    confirm.mockResolvedValue(true)
    const { result } = renderSession()
    await act(() => result.current.handleSwitchIdentity())
    expect(flow.switchIdentity).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/bills/$billId/join', replace: true }),
    )
  })

  it('just lets go, without asking, when the seat stays on the bill', async () => {
    for (const next of [
      billFromServer([]),
      {
        ...billFromServer([]),
        mayRenameSelf: true,
        bill: { status: 'draft', guestsMayAdd: false },
      },
    ]) {
      bill = next
      const { result, unmount } = renderSession()
      await act(() => result.current.handleSwitchIdentity())
      unmount()
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(flow.switchIdentity).toHaveBeenCalledTimes(2)
  })
})

describe('whether the session was checked', () => {
  it('needs the server to confirm it and to still name the seat', () => {
    expect(renderSession().result.current.sessionCheck).toBe('checked')
    bill = { ...billFromServer([]), mySeatIds: [] }
    expect(renderSession().result.current.sessionCheck).toBe('checking')
    expect(vi.mocked(useGuestSessionHeartbeat).mock.lastCall?.[2]).toBe(true)
    bill = billFromServer([])
    vi.mocked(useGuestSessionHeartbeat).mockReturnValue('unconfirmed')
    expect(renderSession().result.current.sessionCheck).toBe('unconfirmed')
    vi.mocked(useGuestSessionHeartbeat).mockReturnValue('checked')
  })

  it('a closed bill needs no session', () => {
    bill = {
      ...billFromServer([]),
      mySeatIds: [],
      bill: { status: 'final', guestsMayAdd: true },
    }
    vi.mocked(useGuestSessionHeartbeat).mockReturnValue('unconfirmed')
    expect(renderSession().result.current.sessionCheck).toBe('checked')
    vi.mocked(useGuestSessionHeartbeat).mockReturnValue('checked')
  })
})

describe('a payment marked before the page went away', () => {
  /** Marked on `seatId` with no answer, as an earlier page left it. */
  function leftOver(seatId: string, more: object = {}) {
    localStorage.setItem(
      'onova-guest-marked-payments',
      JSON.stringify([
        {
          intentId: `tap-${seatId}`,
          billId: BILL,
          seatId,
          otherIds: [],
          amountCents: 300,
          at: Date.now(),
          ...more,
        },
      ]),
    )
    const request = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(Response.json({ status: 'success', value: null })),
    )
    vi.stubGlobal('fetch', request)
    return () =>
      request.mock.calls.map(
        ([, init]) =>
          (JSON.parse(init.body as string) as { args: unknown[] }).args[0],
      )
  }
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('goes out as soon as the claim or pay page opens', () => {
    const sent = leftOver('ani')
    renderSession()
    expect(sent()).toEqual([
      expect.objectContaining({
        intentId: 'tap-ani',
        sessionToken: 'ani-token',
      }),
    ])
  })

  it('follows a Host merge to the seat this phone holds now', () => {
    const sent = leftOver('mimi')
    bill = {
      ...billFromServer(['bobi']),
      seatMerges: [{ fromId: 'mimi', fromName: 'Мими', intoId: 'ani' }],
    } as unknown as typeof bill
    renderSession()
    expect(billQueries.at(-1)?.seatIds).toEqual(['ani', 'mimi'])
    expect(sent()).toHaveLength(1)
  })

  it('for a seat this phone no longer has is never sent for another, but told to the Guest', () => {
    const sent = leftOver('bobi')
    const { result } = renderSession()
    expect(sent()).toEqual([])
    expect(result.current.transfers.intent).toBeNull()
    expect(result.current.transfers.lost).toEqual([
      expect.objectContaining({ intentId: 'tap-bobi', amountCents: 300 }),
    ])
    act(() => result.current.transfers.dismiss('tap-bobi'))
    expect(result.current.transfers.lost).toEqual([])
    expect(renderSession().result.current.transfers.lost).toEqual([])
  })

  it('closed by the Guest, still goes out once this phone has its seat again', () => {
    const sent = leftOver('bobi')
    const page = renderSession()
    act(() => page.result.current.transfers.dismiss('tap-bobi'))
    page.unmount()
    localSeatStore.write({
      billId: BILL,
      participantId: 'bobi',
      sessionToken: 'bobi-token',
      shareToken: 'link',
    })
    renderSession()
    expect(sent()).toEqual([
      expect.objectContaining({ sessionToken: 'bobi-token' }),
    ])
  })

  it.each([
    ['not known yet', undefined, 0],
    ['yes', {}, 0],
    ['no', null, 1],
    ['no answer, the functions are older', new Error('no such query'), 1],
  ])('asks whether it arrived first: %s', (known, answer, told) => {
    leftOver('bobi')
    arrived = answer
    const { result } = renderSession()
    expect(result.current.transfers.lost).toHaveLength(told)
    if (known === 'yes') expect(localStorage.length).toBe(1)
  })

  it.each([
    ['less than it marked', { sentCents: 100 }, {}, 1],
    ['all it marked', { sentCents: 300 }, {}, 0],
    // Handed over later, for what the slip says then.
    ['less, but cash', { sentCents: 100 }, { method: 'cash' }, 0],
  ])(
    'the Host was told of %s: only the first stays told until the Guest closes it',
    (_, answer, more, told) => {
      leftOver('ani', more)
      arrived = answer
      const { result, unmount } = renderSession()
      expect(result.current.transfers.intent).toBeNull()
      expect(result.current.transfers.lost).toHaveLength(told)
      if (told === 0) return expect(localStorage.length).toBe(1)
      expect(result.current.transfers.lost[0].arrivedCents).toBe(100)
      unmount()
      const later = renderSession()
      act(() => later.result.current.transfers.dismiss('tap-ani'))
      expect(later.result.current.transfers.lost).toEqual([])
    },
  )

  it('that arrived after someone else had paid stays told until the Guest closes it', () => {
    const sent = leftOver('ani')
    arrived = { coveredByName: 'Боби' }
    const page = renderSession()
    const told = [
      expect.objectContaining({ coveredBy: 'Боби', amountCents: 300 }),
    ]
    expect(page.result.current.transfers.intent).toBeNull()
    expect(page.result.current.transfers.lost).toEqual(told)
    page.unmount()

    // Also on a page opened later, which does not send it again.
    const before = sent().length
    const later = renderSession()
    expect(later.result.current.transfers.lost).toEqual(told)
    expect(sent()).toHaveLength(before)
    act(() => later.result.current.transfers.dismiss('tap-ani'))
    expect(later.result.current.transfers.lost).toEqual([])
  })

  it.each([
    ['confirmed', { owedCents: 300, remainingCents: 0 }],
    ['taken back or rejected', { owedCents: 300, remainingCents: 300 }],
  ])(
    'refused while someone else’s payment waits, goes again by itself once that one is %s',
    async (_, balance) => {
      const sent = leftOver('ani')
      vi.mocked(fetch).mockImplementation(() =>
        Promise.resolve(
          Response.json(
            { status: 'error', errorMessage: 'no', errorData: 'Друг плаща.' },
            { status: 560 },
          ),
        ),
      )
      const withWaiting = (seatIds: string[]) =>
        ({
          ...billFromServer([]),
          participantBalances: [{ participantId: 'ani', ...balance }],
          waitingTransferSeatIds: seatIds,
        }) as unknown as typeof bill
      bill = withWaiting(['ani'])
      const page = renderSession()
      await vi.waitFor(() =>
        expect(page.result.current.transfers.intent?.refused).toBe(
          'Друг плаща.',
        ),
      )
      page.rerender()
      expect(sent()).toHaveLength(1)

      bill = withWaiting([])
      page.rerender()
      expect(sent()).toHaveLength(2)
    },
  )

  it.each([
    ['its own seat', 'ani', []],
    ['a friend it also pays for', 'viki', ['viki']],
  ])(
    'refused, is not sent again every few seconds while another payment waits for %s',
    (_, waiting, otherIds) => {
      vi.useFakeTimers()
      const sent = leftOver('ani', { otherIds, refused: 'Друг плаща.' })
      const withWaiting = (seatIds: string[]) =>
        ({
          ...billFromServer([]),
          waitingTransferSeatIds: seatIds,
        }) as unknown as typeof bill
      bill = undefined as unknown as typeof bill
      const page = renderSession()
      expect(sent()).toHaveLength(0)
      bill = withWaiting([waiting])
      page.rerender()
      act(() => vi.advanceTimersByTime(20_000))
      expect(sent()).toHaveLength(0)
      bill = withWaiting([])
      page.rerender()
      expect(sent()).toHaveLength(1)
      page.unmount()
      vi.useRealTimers()
    },
  )

  it('asks after merges only for seats marked on the bill in view', () => {
    leftOver('mimi')
    const page = renderHook(
      ({ id }) => useGuestBillSession(id as Id<'bills'>, 'link'),
      { initialProps: { id: BILL } },
    )
    expect(billQueries.at(-1)?.seatIds).toEqual(['ani', 'mimi'])
    localSeatStore.write({
      billId: 'bill-2',
      participantId: 'carl',
      sessionToken: 'carl-token',
      shareToken: 'link',
    })
    page.rerender({ id: 'bill-2' })
    expect(billQueries.at(-1)?.seatIds).toEqual(['carl'])
  })

  it('is not sent to a closed bill', () => {
    const sent = leftOver('ani')
    bill = billFromServer([])
    bill.bill.status = 'final'
    renderSession()
    expect(sent()).toEqual([])
  })

  const PAID = [{ participantId: 'ani', owedCents: 300, remainingCents: 0 }]
  it.each([
    ['paid', PAID, [], []],
    [
      'paid by someone else',
      PAID,
      [{ participantId: 'ani', payerName: 'Боби' }],
      [expect.objectContaining({ coveredBy: 'Боби' })],
    ],
    [
      'gone from the bill',
      [],
      [],
      [expect.not.objectContaining({ coveredBy: expect.anything() })],
    ],
    // The answer came, but the bill closed before the page heard what of it.
    [
      'paid by someone else, and the payment is known to have arrived',
      PAID,
      [{ participantId: 'ani', payerName: 'Боби' }],
      [expect.objectContaining({ coveredBy: 'Боби' })],
      { delivered: true },
    ],
    [
      'not paid, and the payment is known to have arrived',
      [{ participantId: 'ani', owedCents: 300, remainingCents: 300 }],
      [],
      [],
      { delivered: true },
    ],
  ])('on a closed bill, its seat %s', (...row) => {
    const [, participantBalances, coveredSeats, told, more] = row
    leftOver('ani', more)
    bill = {
      ...billFromServer([]),
      participantBalances,
      coveredSeats,
    } as unknown as typeof bill
    bill.bill.status = 'final'
    expect(renderSession().result.current.transfers.lost).toEqual(told)
  })
})
