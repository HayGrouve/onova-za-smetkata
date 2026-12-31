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
const HICCUP = new Error('[CONVEX M(guestSessions:heartbeat)] Server Error')
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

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

function renderChecked(sessionToken: string, seatMissing = false) {
  const session = { ...SESSION, sessionToken }
  const onSessionLost = vi.fn()
  const view = renderHook(
    (props: { seatMissing: boolean }) =>
      useGuestSessionHeartbeat(session, onSessionLost, props.seatMissing),
    { initialProps: { seatMissing } },
  )
  return { ...view, onSessionLost }
}

it('checks in on mount, 30s interval, visibility wake, and seatMissing without overlapping pings', async () => {
  const { rerender, onSessionLost } = renderChecked('wake-1')
  await settle()
  expect(heartbeat).toHaveBeenCalledTimes(1)

  // Hidden does not ping; visible wakes immediately; 30s interval pings; seatMissing pings immediately.
  await phoneBecomes('hidden')
  expect(heartbeat).toHaveBeenCalledTimes(1)
  await phoneBecomes('visible')
  expect(heartbeat).toHaveBeenCalledTimes(2)
  await settle(30_000)
  expect(heartbeat).toHaveBeenCalledTimes(3)
  rerender({ seatMissing: true })
  await settle()
  expect(heartbeat).toHaveBeenCalledTimes(4)

  // An in-flight ping serializes repeated wake/interval triggers into one follow-up check-in.
  let resolveInFlight: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (resolveInFlight = resolve)),
  )
  await phoneBecomes('visible')
  expect(heartbeat).toHaveBeenCalledTimes(5)
  for (let i = 0; i < 3; i++) {
    await phoneBecomes('hidden')
    await phoneBecomes('visible')
  }
  await settle(30_000)
  expect(heartbeat).toHaveBeenCalledTimes(5)

  heartbeat.mockRejectedValueOnce(
    new ConvexError(GUEST_FLOW_MESSAGES.sessionExpired),
  )
  await act(() => {
    resolveInFlight({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(heartbeat).toHaveBeenCalledTimes(6)
  expect(onSessionLost).toHaveBeenCalledTimes(1)
})

it('treats sessionExpired/participantNotOnBill as session-lost, but retries transient hiccups and rate limits in 5s', async () => {
  // Transient errors keep the guest on the page, stay unconfirmed, and retry in 5s.
  heartbeat
    .mockRejectedValueOnce(HICCUP)
    .mockRejectedValueOnce(
      new ConvexError('Твърде много заявки. Опитай отново след малко.'),
    )
  const retryView = renderChecked('transient-1')
  await settle()
  expect(retryView.onSessionLost).not.toHaveBeenCalled()
  expect(retryView.result.current).toBe('unconfirmed')

  await settle(5_000)
  expect(retryView.result.current).toBe('unconfirmed')
  await settle(5_000)
  expect(retryView.result.current).toBe('checked')
  expect(retryView.onSessionLost).not.toHaveBeenCalled()
  retryView.unmount()

  // A failed check-in is never cached as checked for a remount.
  heartbeat.mockRejectedValueOnce(HICCUP)
  const failedOnce = renderChecked('transient-2')
  await settle()
  failedOnce.unmount()
  const remount = renderChecked('transient-2')
  expect(remount.result.current).toBe('checking')
  remount.unmount()

  // Terminal errors immediately notify session lost.
  for (const reason of [
    GUEST_FLOW_MESSAGES.sessionExpired,
    GUEST_FLOW_MESSAGES.participantNotOnBill,
  ]) {
    heartbeat.mockRejectedValueOnce(new ConvexError(reason))
    const terminal = renderChecked(`terminal-${reason}`)
    await settle()
    expect(terminal.onSessionLost).toHaveBeenCalledTimes(1)
    terminal.unmount()
  }
})

it('tracks 90s freshness across remounts, sleep past TTL, and stale offline answers', async () => {
  const first = renderChecked('fresh-1')
  expect(first.result.current).toBe('checking')
  await settle()
  expect(first.result.current).toBe('checked')
  first.unmount()

  // Cached within TTL for same token, not for another token; short look away keeps checked.
  const same = renderChecked('fresh-1')
  expect(same.result.current).toBe('checked')
  await phoneBecomes('hidden')
  heartbeat.mockImplementationOnce(() => new Promise(() => undefined))
  await phoneBecomes('visible')
  expect(same.result.current).toBe('checked')
  same.unmount()

  const other = renderChecked('fresh-other')
  expect(other.result.current).toBe('checking')
  other.unmount()

  const sleeping = renderChecked('fresh-2')
  await settle()
  await phoneBecomes('hidden')
  vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
  let afterSleep: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (afterSleep = resolve)),
  )
  await phoneBecomes('visible')
  expect(sleeping.result.current).toBe('checking')
  await act(() => {
    afterSleep({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(sleeping.result.current).toBe('checked')
  sleeping.unmount()

  // Open page offline past 90s TTL turns unconfirmed and ignores stale pre-TTL answer.
  const offline = renderChecked('fresh-3')
  await settle()
  let staleAnswer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (staleAnswer = resolve)),
  )
  await settle(GUEST_SESSION_TTL_MS - 1)
  expect(offline.result.current).toBe('checked')
  await settle(1)
  expect(offline.result.current).toBe('unconfirmed')

  await settle(60_000)
  let freshAnswer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (freshAnswer = resolve)),
  )
  await act(() => {
    staleAnswer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(offline.result.current).toBe('unconfirmed')
  await act(() => {
    freshAnswer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(offline.result.current).toBe('checked')
})

it('marks a hanging check-in unconfirmed after 8s, while keeping checked during transient failures within TTL', async () => {
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  const { result } = renderChecked('hang-1')
  await settle(7_999)
  expect(result.current).toBe('checking')
  await settle(1)
  expect(result.current).toBe('unconfirmed')
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current).toBe('checked')

  // Once checked, transient failures while last check-in still holds do not flip state.
  heartbeat.mockRejectedValueOnce(HICCUP).mockRejectedValueOnce(HICCUP)
  await settle(30_000)
  expect(result.current).toBe('checked')
  await settle(30_000)
  expect(result.current).toBe('checked')
})

it('stops timers, visibility listeners, and in-flight follow-ups on unmount', async () => {
  let answer: (value: unknown) => void = () => undefined
  heartbeat.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  const { unmount, onSessionLost } = renderChecked('cleanup-1')
  await settle()
  await phoneBecomes('visible')
  unmount()
  await phoneBecomes('visible')
  await act(() => {
    answer({ ok: true })
    return vi.advanceTimersByTimeAsync(30_000)
  })
  expect(heartbeat).toHaveBeenCalledTimes(1)
  expect(onSessionLost).not.toHaveBeenCalled()
})
