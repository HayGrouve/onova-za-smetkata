// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'
import { GUEST_SESSION_TTL_MS } from '../../shared/validation/constants.ts'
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
  // Its own token: no earlier check-in vouches for it.
  const session = { ...SESSION, sessionToken: crypto.randomUUID() }
  renderHook(() => useGuestSessionHeartbeat(session, onSessionLost))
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
    expect(heartbeat).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(5_000))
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

/** A session token of its own: what one test checked in must not count here. */
function renderChecked(sessionToken: string, seatMissing = false) {
  const session = { ...SESSION, sessionToken }
  const onSessionLost = vi.fn()
  return renderHook(
    (props: { seatMissing: boolean }) =>
      useGuestSessionHeartbeat(session, onSessionLost, props.seatMissing),
    { initialProps: { seatMissing } },
  )
}

it('is not checked until the server answers, then stays so on the next page', async () => {
  const first = renderChecked('checked-1')
  expect(first.result.current).toBe('checking')
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(first.result.current).toBe('checked')
  first.unmount()
  expect(renderChecked('checked-1').result.current).toBe('checked')
  expect(renderChecked('checked-other').result.current).toBe('checking')
})

it('is unchecked again after a sleep longer than the session lives', async () => {
  const { result } = renderChecked('checked-2')
  await act(() => vi.advanceTimersByTimeAsync(0))
  await phoneBecomes('hidden')
  vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  await phoneBecomes('visible')
  expect(result.current).toBe('checking')
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current).toBe('checked')
})

it('a short look away keeps it checked', async () => {
  const { result } = renderChecked('checked-3')
  await act(() => vi.advanceTimersByTimeAsync(0))
  await phoneBecomes('hidden')
  heartbeat.mockImplementationOnce(() => new Promise(() => undefined))
  await phoneBecomes('visible')
  expect(result.current).toBe('checked')
})

it('checks in at once when the server stops naming the seat', async () => {
  const { rerender } = renderChecked('checked-4')
  await act(() => vi.advanceTimersByTimeAsync(0))
  rerender({ seatMissing: true })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(heartbeat).toHaveBeenCalledTimes(2)
})

const HICCUP = new Error('[CONVEX M(guestSessions:heartbeat)] Server Error')
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

it('a first check-in that fails confirms nothing; the next good one does', async () => {
  heartbeat.mockRejectedValueOnce(HICCUP).mockRejectedValueOnce(HICCUP)
  const { result } = renderChecked('checked-5')
  await settle()
  expect(result.current).toBe('unconfirmed')
  await settle(5_000)
  expect(result.current).toBe('unconfirmed')
  await settle(5_000)
  expect(result.current).toBe('checked')
})

it('a failure while the last check-in still holds changes nothing', async () => {
  const { result } = renderChecked('checked-6')
  await settle()
  heartbeat.mockRejectedValueOnce(HICCUP).mockRejectedValueOnce(HICCUP)
  await settle(30_000)
  expect(result.current).toBe('checked')
  await settle(30_000)
  expect(result.current).toBe('checked')
  await settle(30_000)
  expect(result.current).toBe('checked')
})

it('a page left open offline is unconfirmed once the session may have lapsed, until a new answer', async () => {
  const { result, unmount } = renderChecked('checked-7')
  await settle()
  // Offline, Convex holds the check-in until the network is back.
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  await settle(GUEST_SESSION_TTL_MS - 1)
  expect(result.current).toBe('checked')
  await settle(1)
  expect(result.current).toBe('unconfirmed')

  // Its answer is to a question from before: only the one after it counts.
  await settle(60_000)
  let second: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (second = resolve)),
  )
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current).toBe('unconfirmed')
  await act(() => {
    second({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current).toBe('checked')

  unmount()
  expect(renderChecked('checked-7').result.current).toBe('checked')
})

it('a failed check-in is not remembered as a good one by the next page', async () => {
  heartbeat.mockRejectedValue(HICCUP)
  const first = renderChecked('checked-8')
  await settle()
  first.unmount()
  expect(renderChecked('checked-8').result.current).toBe('checking')
})

it('says the first check-in waits when nothing answers it, as offline', async () => {
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  const { result } = renderChecked('checked-9')
  await settle(7_999)
  expect(result.current).toBe('checking')
  await settle(1)
  expect(result.current).toBe('unconfirmed')
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current).toBe('checked')
})

it('back while a check-in still hangs, says again that it waits', async () => {
  heartbeat.mockImplementationOnce(() => new Promise(() => undefined))
  const { result } = renderChecked('checked-10')
  await settle(8_000)
  expect(result.current).toBe('unconfirmed')
  await phoneBecomes('hidden')
  await phoneBecomes('visible')
  await settle(8_000)
  expect(result.current).toBe('unconfirmed')
})
