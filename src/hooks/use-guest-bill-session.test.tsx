// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { localSeatStore } from '#/lib/guest-flow-session/local-seat-store.ts'
import { useGuestBillSession } from './use-guest-bill-session.ts'

vi.mock('convex/react', () => ({ useQuery: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))
vi.mock('#/hooks/use-guest-session-heartbeat.ts', () => ({
  useGuestSessionHeartbeat: vi.fn(),
}))

const flow = {
  rememberCoveredSeats: vi.fn((covers: string[]) => {
    const stored = localSeatStore.read(BILL)
    if (stored)
      localSeatStore.write({ ...stored, coveredParticipantIds: covers })
  }),
  sessionLost: vi.fn(() => ({ to: 'picker', message: '' })),
  leaveClaimPage: vi.fn(() => ({ to: 'picker', message: '' })),
  switchIdentity: vi.fn(),
}
vi.mock('#/lib/guest-flow-session/use-guest-flow-session.ts', () => ({
  useGuestFlowSession: () => flow,
}))

const BILL = 'bill-1'

/** What the server says about the bill: the phone covers `covers`. */
function billFromServer(covers: string[]) {
  return {
    bill: { status: 'draft' },
    participants: [
      { _id: 'ani', name: 'Ани', sortOrder: 1 },
      { _id: 'bobi', name: 'Боби', sortOrder: 2 },
      { _id: 'carl', name: 'Карл', sortOrder: 3 },
    ],
    hostParticipantId: undefined,
    mySeatIds: ['ani', ...covers],
    seatMerges: [],
  }
}

let bill = billFromServer([])
/** The arguments of every `bills.getForGuest` subscription, in order. */
let billQueries: Array<Record<string, unknown>> = []

beforeEach(() => {
  localStorage.clear()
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
