// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type {
  ActiveGuestSeat,
  FlowOutcome,
} from '#/lib/guest-flow-session/guest-flow-session.ts'
import {
  joinNoticeStore,
  localSeatStore,
} from '#/lib/guest-flow-session/local-seat-store.ts'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'
import { useGuestJoinFlow } from './use-guest-join-flow.ts'

vi.mock('convex/react', () => ({
  useQuery: vi.fn(),
  useQueries: (queries: object) =>
    Object.fromEntries(Object.keys(queries).map((id) => [id, null])),
  useConvex: () => ({ url: 'https://happy-animal-123.convex.cloud' }),
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), dismiss: vi.fn() }),
}))

let activeSeats: ActiveGuestSeat[] = []
vi.mock('#/hooks/use-active-seats.ts', () => ({
  useActiveSeats: () => activeSeats,
}))

const flow = {
  resume: vi.fn(async (): Promise<FlowOutcome | null> => Promise.resolve(null)),
  pickSeat: vi.fn(),
  addSelf: vi.fn(),
  isOwnPendingName: vi.fn(() => false),
}
vi.mock('#/lib/guest-flow-session/use-guest-flow-session.ts', () => ({
  useGuestFlowSession: () => flow,
}))

const BILL = 'bill-1'
const NEWS = 'Домакинът те записа като „Ани“.'

const bill = {
  bill: { status: 'draft' },
  participants: [
    { _id: 'ani', name: 'Ани', sortOrder: 1 },
    { _id: 'bobi', name: 'Боби', sortOrder: 2 },
  ],
  hostParticipantId: undefined,
  mySeatIds: [],
  seatMerges: [],
  participantBalances: [],
}

function resetJoinState() {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  activeSeats = []
  flow.resume.mockReset().mockResolvedValue(null)
  flow.pickSeat.mockReset()
  flow.addSelf.mockReset()
  vi.mocked(useQuery).mockImplementation(((
    query: FunctionReference<'query'>,
  ) =>
    getFunctionName(query) === 'bills:getForGuest'
      ? bill
      : undefined) as typeof useQuery)
}

beforeEach(resetJoinState)

async function renderJoin() {
  const view = renderHook(() => useGuestJoinFlow(BILL as Id<'bills'>, 'link'))
  await waitFor(() => expect(view.result.current.gate).toBe('ready'))
  return view
}

describe('the news above the names', () => {
  it('stays when addSelf is refused or prompts „Ти ли си…?“, and clears once a seat is claimed', async () => {
    joinNoticeStore.write(BILL, NEWS)
    flow.addSelf.mockResolvedValue({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.selfAddFull,
    })
    let view = await renderJoin()
    await act(() => view.result.current.addSelf('Мими'))
    expect(view.result.current.notice).toBe(NEWS)
    expect(joinNoticeStore.read(BILL)).toEqual({ message: NEWS })

    resetJoinState()
    joinNoticeStore.write(BILL, NEWS)
    flow.addSelf.mockResolvedValue({ to: 'same-name', participantId: 'ani' })
    view = await renderJoin()
    await act(() => view.result.current.addSelf('Ани'))
    expect(view.result.current.notice).toBe(NEWS)

    resetJoinState()
    joinNoticeStore.write(BILL, NEWS)
    flow.addSelf.mockResolvedValue({ to: 'claim' })
    view = await renderJoin()
    await act(() => view.result.current.addSelf('Мими'))
    expect(view.result.current.notice).toBeNull()
    expect(joinNoticeStore.read(BILL)).toBeNull()
  })

  it('stays when a picked seat is refused, and goes once one is taken', async () => {
    joinNoticeStore.write(BILL, NEWS)
    flow.pickSeat.mockResolvedValueOnce({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.nameTaken,
    })
    const { result } = await renderJoin()
    await act(() => result.current.join('bobi' as Id<'participants'>))
    expect(result.current.notice).toBe(NEWS)

    flow.pickSeat.mockResolvedValueOnce({ to: 'claim' })
    await act(() => result.current.join('bobi' as Id<'participants'>))
    expect(result.current.notice).toBeNull()
    expect(joinNoticeStore.read(BILL)).toBeNull()
  })
})

it('tracks a Host-freed seat from free to taken and remembers which seat after a reload', async () => {
  const seedFreedResume = () => {
    localSeatStore.write({
      billId: BILL,
      participantId: 'ani',
      sessionToken: 'ani-token',
      shareToken: 'link',
    })
    // The server refuses the old session; the flow lets the seat go.
    flow.resume.mockImplementation(() => {
      localSeatStore.clear(BILL)
      return Promise.resolve({
        to: 'picker',
        message: GUEST_FLOW_MESSAGES.seatFreedByHost,
        notice: true,
      })
    })
  }

  seedFreedResume()
  let view = await renderJoin()
  expect(view.result.current.notice).toBe(GUEST_FLOW_MESSAGES.seatFreedByHost)
  expect(view.result.current.takenSeats.has('ani')).toBe(false)

  resetJoinState()
  seedFreedResume()
  activeSeats = [{ participantId: 'ani' }]
  view = await renderJoin()
  await waitFor(() =>
    expect(view.result.current.notice).toBe(
      GUEST_FLOW_MESSAGES.seatFreedByHostTaken,
    ),
  )
  expect(view.result.current.takenSeats.has('ani')).toBe(true)

  resetJoinState()
  joinNoticeStore.write(BILL, GUEST_FLOW_MESSAGES.seatFreedByHost, 'ani')
  // Nothing stored any more: nothing to resume.
  activeSeats = [{ participantId: 'ani' }]
  view = await renderJoin()
  expect(view.result.current.notice).toBe(
    GUEST_FLOW_MESSAGES.seatFreedByHostTaken,
  )
})

it('a payment marked for a seat this phone lost is told about, and asked after in merges', async () => {
  localStorage.setItem(
    'onova-guest-marked-payments',
    JSON.stringify([
      {
        intentId: 'tap',
        billId: BILL,
        seatId: 'gone',
        otherIds: [],
        amountCents: 300,
        at: Date.now(),
      },
    ]),
  )
  const { result } = await renderJoin()
  expect(result.current.lostPayments.lost).toEqual([
    expect.objectContaining({ intentId: 'tap' }),
  ])
  expect(useQuery).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ seatIds: ['gone'] }),
  )
})
