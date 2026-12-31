// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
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

function resetSessionState() {
  cleanup()
  arrived = null
  localStorage.clear()
  sessionStorage.clear()
  billQueries = []
  bill = billFromServer([])
  flow.rememberCoveredSeats.mockClear()
  flow.leaveClaimPage.mockReset().mockReturnValue({ to: 'picker', message: '' })
  flow.sessionLost.mockReset().mockReturnValue({ to: 'picker', message: '' })
  flow.switchIdentity
    .mockReset()
    .mockReturnValue({ to: 'join', shareToken: 'link' })
  confirm.mockReset()
  navigate.mockClear()
  vi.mocked(useGuestSessionHeartbeat).mockReturnValue('checked')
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
}

beforeEach(resetSessionState)

function renderSession() {
  return renderHook(() => useGuestBillSession(BILL as Id<'bills'>, 'link'))
}

describe('the claim page’s bill subscription and seat lifecycle', () => {
  it('subscribes with own seat only and saves server-moved covers once', () => {
    bill = billFromServer(['bobi'])
    renderSession()
    expect(billQueries.length).toBeGreaterThan(0)
    for (const args of billQueries) expect(args.seatIds).toEqual(['ani'])

    resetSessionState()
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

  it('stays on the seat the phone took meanwhile instead of clearing it when the old seat leaves', () => {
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

  it('replaces history with join on missing session, seat removal with notice, and heartbeat session loss', () => {
    // Back must not land on the page that just gave up: it would go to join
    // again, and the Guest could never leave.
    const toJoin = { to: '/bills/$billId/join', search: { t: 'link' } }
    const expectReplacedByJoin = () => {
      expect(navigate).toHaveBeenCalledTimes(1)
      expect(navigate).toHaveBeenCalledWith(
        expect.objectContaining({ ...toJoin, replace: true }),
      )
    }

    localSeatStore.clear(BILL)
    flow.leaveClaimPage.mockReturnValueOnce({ to: 'join', shareToken: 'link' })
    renderSession()
    expect(flow.leaveClaimPage).toHaveBeenCalledWith(
      'missing-session',
      'link',
      expect.anything(),
    )
    expectReplacedByJoin()

    resetSessionState()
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

    resetSessionState()
    flow.sessionLost.mockReturnValueOnce({ to: 'join', shareToken: 'link' })
    renderSession()
    const onSessionLost = vi.mocked(useGuestSessionHeartbeat).mock.lastCall?.[1]
    act(() => onSessionLost?.())
    expectReplacedByJoin()
  })

  it('„Не съм Ани“ confirms when the seat would leave, and releases without asking when it stays', async () => {
    bill = { ...billFromServer([]), mayRenameSelf: true }
    confirm.mockResolvedValue(false)
    let view = renderSession()
    await act(() => view.result.current.handleSwitchIdentity())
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

    resetSessionState()
    bill = { ...billFromServer([]), mayRenameSelf: true }
    confirm.mockResolvedValue(true)
    view = renderSession()
    await act(() => view.result.current.handleSwitchIdentity())
    expect(flow.switchIdentity).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/bills/$billId/join', replace: true }),
    )

    resetSessionState()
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

  it('sessionCheck requires server membership and heartbeat confirmation unless the bill is closed', () => {
    expect(renderSession().result.current.sessionCheck).toBe('checked')

    bill = { ...billFromServer([]), mySeatIds: [] }
    expect(renderSession().result.current.sessionCheck).toBe('checking')
    expect(vi.mocked(useGuestSessionHeartbeat).mock.lastCall?.[2]).toBe(true)

    bill = billFromServer([])
    vi.mocked(useGuestSessionHeartbeat).mockReturnValue('unconfirmed')
    expect(renderSession().result.current.sessionCheck).toBe('unconfirmed')

    bill = {
      ...billFromServer([]),
      mySeatIds: [],
      bill: { status: 'final', guestsMayAdd: true },
    }
    expect(renderSession().result.current.sessionCheck).toBe('checked')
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

  it('sends on open, follows a Host merge, and scopes merge queries to the bill in view', () => {
    let sent = leftOver('ani')
    renderSession()
    expect(sent()).toEqual([
      expect.objectContaining({
        intentId: 'tap-ani',
        sessionToken: 'ani-token',
      }),
    ])

    resetSessionState()
    sent = leftOver('mimi')
    bill = {
      ...billFromServer(['bobi']),
      seatMerges: [{ fromId: 'mimi', fromName: 'Мими', intoId: 'ani' }],
    } as unknown as typeof bill
    renderSession()
    expect(billQueries.at(-1)?.seatIds).toEqual(['ani', 'mimi'])
    expect(sent()).toHaveLength(1)

    resetSessionState()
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

  it('for another seat is never sent for the current seat, warns until dismissed, and sends once that seat is regained', () => {
    const sent = leftOver('bobi')
    const page = renderSession()
    expect(sent()).toEqual([])
    expect(page.result.current.transfers.intent).toBeNull()
    expect(page.result.current.transfers.lost).toEqual([
      expect.objectContaining({ intentId: 'tap-bobi', amountCents: 300 }),
    ])

    act(() => page.result.current.transfers.dismiss('tap-bobi'))
    expect(page.result.current.transfers.lost).toEqual([])
    page.unmount()

    const reopened = renderSession()
    expect(reopened.result.current.transfers.lost).toEqual([])
    reopened.unmount()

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

  it('checks whether a lost payment arrived before warning', () => {
    const cases: Array<[string, typeof arrived, number]> = [
      ['not known yet', undefined, 0],
      ['yes', {}, 0],
      ['no', null, 1],
      ['no answer, the functions are older', new Error('no such query'), 1],
    ]
    for (const [known, answer, told] of cases) {
      resetSessionState()
      leftOver('bobi')
      arrived = answer
      const { result } = renderSession()
      expect(result.current.transfers.lost).toHaveLength(told)
      if (known === 'yes') expect(localStorage.length).toBe(1)
    }
  })

  it('warns until dismissed when the Host saw less than marked or someone else had already paid', () => {
    const partialCases: Array<[string, typeof arrived, object, number]> = [
      ['less', { sentCents: 100 }, {}, 1],
      ['all', { sentCents: 300 }, {}, 0],
      // Handed over later, for what the slip says then.
      ['cash', { sentCents: 100 }, { method: 'cash' }, 0],
    ]
    for (const [label, answer, more, told] of partialCases) {
      resetSessionState()
      const intentId = `tap-partial-${label}`
      leftOver('ani', { intentId, ...more })
      arrived = answer
      const { result, unmount } = renderSession()
      expect(result.current.transfers.intent).toBeNull()
      expect(result.current.transfers.lost).toHaveLength(told)
      if (told === 0) {
        expect(localStorage.length).toBe(1)
        continue
      }
      expect(result.current.transfers.lost[0].arrivedCents).toBe(100)
      unmount()
      const later = renderSession()
      act(() => later.result.current.transfers.dismiss(intentId))
      expect(later.result.current.transfers.lost).toEqual([])
    }

    resetSessionState()
    const sent = leftOver('ani', { intentId: 'tap-covered' })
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
    act(() => later.result.current.transfers.dismiss('tap-covered'))
    expect(later.result.current.transfers.lost).toEqual([])
  })

  it('refused while another payment waits retries by itself once that payment is confirmed or cleared', async () => {
    for (const [label, balance] of [
      ['confirmed', { owedCents: 300, remainingCents: 0 }],
      ['cleared', { owedCents: 300, remainingCents: 300 }],
    ] as const) {
      resetSessionState()
      const sent = leftOver('ani', { intentId: `tap-refused-${label}` })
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
    }
  })

  it('waits for bill load and does not poll-retry a refused payment while another waits for own seat or a friend', () => {
    vi.useFakeTimers()
    try {
      const cases: Array<[string, string[]]> = [
        ['ani', []],
        ['viki', ['viki']],
      ]
      for (const [waiting, otherIds] of cases) {
        resetSessionState()
        const sent = leftOver('ani', {
          intentId: `tap-wait-${waiting}`,
          otherIds,
          refused: 'Друг плаща.',
        })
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
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('is never sent to a closed bill and reports closed-bill seat outcomes', () => {
    const PAID = [{ participantId: 'ani', owedCents: 300, remainingCents: 0 }]
    const cases: Array<[unknown[], unknown[], unknown[], object | undefined]> =
      [
        [PAID, [], [], undefined],
        [
          PAID,
          [{ participantId: 'ani', payerName: 'Боби' }],
          [expect.objectContaining({ coveredBy: 'Боби' })],
          undefined,
        ],
        [
          [],
          [],
          [expect.not.objectContaining({ coveredBy: expect.anything() })],
          undefined,
        ],
        // The answer came, but the bill closed before the page heard what of it.
        [
          PAID,
          [{ participantId: 'ani', payerName: 'Боби' }],
          [expect.objectContaining({ coveredBy: 'Боби' })],
          { delivered: true },
        ],
        [
          [{ participantId: 'ani', owedCents: 300, remainingCents: 300 }],
          [],
          [],
          { delivered: true },
        ],
      ]
    for (const [participantBalances, coveredSeats, told, more] of cases) {
      resetSessionState()
      const sent = leftOver('ani', more)
      bill = {
        ...billFromServer([]),
        participantBalances,
        coveredSeats,
      } as unknown as typeof bill
      bill.bill.status = 'final'
      const { result } = renderSession()
      expect(sent()).toEqual([])
      expect(result.current.transfers.lost).toEqual(told)
    }
  })
})
