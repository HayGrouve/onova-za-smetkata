// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'
import { useGuestSessionHeartbeat } from './use-guest-session-heartbeat.ts'

vi.mock('convex/react', () => ({ useMutation: vi.fn() }))

const heartbeat = vi.fn<() => Promise<unknown>>()
const SESSION = {
  billId: 'bill1',
  participantId: 'ani',
  sessionToken: 'token',
  shareToken: 'link',
}

beforeEach(() => {
  vi.useFakeTimers()
  heartbeat.mockReset().mockResolvedValue({ ok: true })
  vi.mocked(useMutation).mockReturnValue(
    heartbeat as unknown as ReturnType<typeof useMutation>,
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function checkIn(error: unknown) {
  heartbeat.mockRejectedValueOnce(error)
  const onSessionLost = vi.fn()
  renderHook(() => useGuestSessionHeartbeat(SESSION, onSessionLost))
  await act(() => vi.advanceTimersByTimeAsync(0))
  return onSessionLost
}

it.each([
  [
    'a server hiccup',
    new Error('[CONVEX M(guestSessions:heartbeat)] Server Error'),
  ],
  [
    'a rate limit',
    new ConvexError('Твърде много заявки. Опитай отново след малко.'),
  ],
])(
  'keeps the Guest on the page after %s and checks in again',
  async (_, error) => {
    const onSessionLost = await checkIn(error)
    expect(onSessionLost).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(heartbeat).toHaveBeenCalledTimes(2)
    expect(onSessionLost).not.toHaveBeenCalled()
  },
)

it.each([
  GUEST_FLOW_MESSAGES.sessionExpired,
  GUEST_FLOW_MESSAGES.participantNotOnBill,
])('leaves once the server says the session is over: %s', async (reason) => {
  expect(await checkIn(new ConvexError(reason))).toHaveBeenCalledTimes(1)
})
