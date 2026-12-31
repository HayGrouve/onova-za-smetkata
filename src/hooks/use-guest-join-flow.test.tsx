// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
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
    Object.fromEntries(Object.keys(queries).map((id) => [id, false])),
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

beforeEach(() => {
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
})

async function renderJoin() {
  const view = renderHook(() => useGuestJoinFlow(BILL as Id<'bills'>, 'link'))
  await waitFor(() => expect(view.result.current.gate).toBe('ready'))
  return view
}

describe('the news above the names', () => {
  beforeEach(() => {
    joinNoticeStore.write(BILL, NEWS)
  })

  it('stays when a typed name is refused', async () => {
    flow.addSelf.mockResolvedValue({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.selfAddFull,
    })
    const { result } = await renderJoin()
    await act(() => result.current.addSelf('Мими'))
    expect(result.current.notice).toBe(NEWS)
    expect(joinNoticeStore.read(BILL)).toEqual({ message: NEWS })
  })

  it('stays when the name is already on the bill and the page asks „Ти ли си…?“', async () => {
    flow.addSelf.mockResolvedValue({ to: 'same-name', participantId: 'ani' })
    const { result } = await renderJoin()
    await act(() => result.current.addSelf('Ани'))
    expect(result.current.notice).toBe(NEWS)
  })

  it('goes once an added seat is taken', async () => {
    flow.addSelf.mockResolvedValue({ to: 'claim' })
    const { result } = await renderJoin()
    await act(() => result.current.addSelf('Мими'))
    expect(result.current.notice).toBeNull()
    expect(joinNoticeStore.read(BILL)).toBeNull()
  })

  it('stays when a picked seat is refused, and goes once one is taken', async () => {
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

describe('a seat the Host freed for another phone', () => {
  beforeEach(() => {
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
  })

  it('asks to pick again while the seat is free', async () => {
    const { result } = await renderJoin()
    expect(result.current.notice).toBe(GUEST_FLOW_MESSAGES.seatFreedByHost)
    expect(result.current.takenSeats.has('ani')).toBe(false)
  })

  it('once the other phone holds it, shows it taken and does not ask to pick it', async () => {
    activeSeats = [{ participantId: 'ani' }]
    const { result } = await renderJoin()
    await waitFor(() =>
      expect(result.current.notice).toBe(
        GUEST_FLOW_MESSAGES.seatFreedByHostTaken,
      ),
    )
    expect(result.current.takenSeats.has('ani')).toBe(true)
  })

  it('still knows which seat after a reload', async () => {
    joinNoticeStore.write(BILL, GUEST_FLOW_MESSAGES.seatFreedByHost, 'ani')
    // Nothing stored any more: nothing to resume.
    localSeatStore.clear(BILL)
    flow.resume.mockResolvedValue(null)
    activeSeats = [{ participantId: 'ani' }]
    const { result } = await renderJoin()
    expect(result.current.notice).toBe(GUEST_FLOW_MESSAGES.seatFreedByHostTaken)
  })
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
