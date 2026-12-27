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
  Reflect.deleteProperty(document, 'visibilityState')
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

/** The Guest leaves for the bank app, or comes back from it. */
async function phoneBecomes(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    return vi.advanceTimersByTimeAsync(0)
  })
}

async function renderHeartbeat() {
  const onSessionLost = vi.fn()
  const view = renderHook(() =>
    useGuestSessionHeartbeat(SESSION, onSessionLost),
  )
  await act(() => vi.advanceTimersByTimeAsync(0))
  return { ...view, onSessionLost }
}

it('checks in as soon as the phone is back, not when it leaves', async () => {
  await renderHeartbeat()
  await phoneBecomes('hidden')
  expect(heartbeat).toHaveBeenCalledTimes(1)
  await phoneBecomes('visible')
  expect(heartbeat).toHaveBeenCalledTimes(2)
})

it('leaves at once when the session lapsed while the phone was away', async () => {
  const { onSessionLost } = await renderHeartbeat()
  await phoneBecomes('hidden')
  heartbeat.mockRejectedValueOnce(
    new ConvexError(GUEST_FLOW_MESSAGES.sessionExpired),
  )
  await phoneBecomes('visible')
  expect(onSessionLost).toHaveBeenCalledTimes(1)
})

it('coming back during a check-in asks once more after it, never at the same time', async () => {
  // Sent before the phone slept: its „ok“ says nothing about now.
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  const { onSessionLost } = await renderHeartbeat()
  for (let i = 0; i < 5; i++) {
    await phoneBecomes('hidden')
    await phoneBecomes('visible')
  }
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  expect(heartbeat).toHaveBeenCalledTimes(1)

  heartbeat.mockRejectedValueOnce(
    new ConvexError(GUEST_FLOW_MESSAGES.sessionExpired),
  )
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(heartbeat).toHaveBeenCalledTimes(2)
  expect(onSessionLost).toHaveBeenCalledTimes(1)
})

it('stops with the page: neither a return nor a waiting check-in pings', async () => {
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  const { unmount } = await renderHeartbeat()
  await phoneBecomes('visible')
  unmount()
  await phoneBecomes('visible')
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(30_000)
  })
  expect(heartbeat).toHaveBeenCalledTimes(1)
})
