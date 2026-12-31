import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMBINED_PAYMENT_MESSAGES } from '../../shared/combined-payment-messages.ts'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'
import {
  ATTEMPT_MS,
  INTENT_LIFETIME_MS,
  SLOW_ANSWER_MS,
  createTransferOutbox,
} from './transfer-outbox.ts'

const TAP = { billId: 'bill', seatId: 'ani', otherIds: [], amountCents: 300 }

/** A phone whose storage outlives its pages, and a server that may be away. */
function phone() {
  let raw: string | null = null
  let ids = 0
  const deliver = vi.fn<(args: unknown, signal: AbortSignal) => Promise<void>>()
  const withdraw =
    vi.fn<(args: unknown, signal: AbortSignal) => Promise<void>>()
  deliver.mockResolvedValue()
  withdraw.mockResolvedValue()
  return {
    deliver,
    withdraw,
    /** Opens the page: nothing but storage carries over. */
    open: () =>
      createTransferOutbox({
        kept: {
          read: () => raw,
          write: (next) => {
            raw = next
          },
        },
        server: { deliver, withdraw },
        newId: () => `tap-${++ids}`,
      }),
  }
}

/** A request the network swallowed: only giving up ends it. */
const swallowed = (_args: unknown, signal: AbortSignal) =>
  new Promise<void>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')))
  })

const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a marked payment', () => {
  it('leaves in the tap itself, before anything is awaited', () => {
    const { open, deliver } = phone()
    const page = open()
    page.send(page.keep(TAP), 'token')
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('is still there after the page died without an answer, and goes out as the same tap', async () => {
    const { open, deliver } = phone()
    deliver.mockImplementationOnce(swallowed)
    const before = open()
    const id = before.keep(TAP)
    before.send(id, 'token')

    const after = open()
    after.resend(after.list(), 'token')
    await settle()
    expect(deliver.mock.calls.map(([args]) => args)).toEqual([
      expect.objectContaining({ intentId: id }),
      expect.objectContaining({ intentId: id }),
    ])
    expect(after.list()).toEqual([expect.objectContaining({ delivered: true })])
  })

  it('is not sent again once the server answered', async () => {
    const { open, deliver } = phone()
    const page = open()
    page.send(page.keep(TAP), 'token')
    await settle()
    page.resend(page.list(), 'token')
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('tells the Guest when the answer is slow, and tries again after giving up', async () => {
    const { open, deliver } = phone()
    deliver.mockImplementationOnce(swallowed)
    const page = open()
    page.send(page.keep(TAP), 'token')
    expect(page.list()[0].late).toBeUndefined()
    await vi.advanceTimersByTimeAsync(SLOW_ANSWER_MS)
    expect(page.list()[0].late).toBe(true)

    page.resend(page.list(), 'token')
    expect(deliver).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(ATTEMPT_MS)
    page.resend(page.list(), 'token')
    await settle()
    expect(page.list()[0].delivered).toBe(true)
  })

  it('waits for the seat when the session lapsed, and goes out with the next one', async () => {
    const { open, deliver } = phone()
    deliver.mockRejectedValueOnce(
      new ConvexError(GUEST_FLOW_MESSAGES.sessionExpired),
    )
    const page = open()
    page.send(page.keep(TAP), 'old')
    await settle()
    expect(page.list()[0].refused).toBeUndefined()
    page.resend(page.list(), 'new')
    await settle()
    expect(deliver).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionToken: 'new' }),
      expect.anything(),
    )
    expect(page.list()[0].delivered).toBe(true)
  })

  it('the server refused keeps the reason, and is sent again only when asked', async () => {
    const { open, deliver } = phone()
    const why = COMBINED_PAYMENT_MESSAGES.payerCoveredByOther
    deliver.mockRejectedValueOnce(new ConvexError(why))
    const page = open()
    page.send(page.keep(TAP), 'token')
    await settle()
    // Also for a page opened later: the refusal may land while it is hidden.
    expect(open().list()[0].refused).toBe(why)
    page.resend(page.list(), 'token')
    expect(deliver).toHaveBeenCalledOnce()
    page.resend(page.list(), 'token', { asked: true })
    await settle()
    expect(page.list()[0]).toMatchObject({ delivered: true })
    expect(page.list()[0].refused).toBeUndefined()
  })

  it('a rate limit is not a refusal', async () => {
    const { open, deliver } = phone()
    deliver.mockRejectedValueOnce(
      new ConvexError(GUEST_FLOW_MESSAGES.tooManyRequests),
    )
    const page = open()
    page.send(page.keep(TAP), 'token')
    await settle()
    expect(page.list()[0]).toMatchObject({ late: true })
    expect(page.list()[0].refused).toBeUndefined()
  })

  it('is let go after a day', () => {
    const { open, deliver } = phone()
    const page = open()
    page.keep(TAP)
    vi.advanceTimersByTime(INTENT_LIFETIME_MS)
    page.resend(page.list(), 'token')
    expect(deliver).not.toHaveBeenCalled()
    expect(page.list()).toEqual([])
  })

  it('is not even listed on a page opened after a day', () => {
    const { open } = phone()
    open().keep(TAP)
    vi.advanceTimersByTime(INTENT_LIFETIME_MS)
    expect(open().list()).toEqual([])
  })
})

describe('taking it back', () => {
  it('the next payment says so too, until the server has heard it', async () => {
    const { open, deliver, withdraw } = phone()
    deliver.mockRejectedValueOnce(new TypeError('the answer was lost'))
    withdraw.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const page = open()
    const first = page.keep(TAP)
    page.send(first, 'token')
    page.withdraw(first, 'token')
    await settle()
    page.keep({ ...TAP, billId: 'another bill' })
    page.withdraw(page.list()[1].intentId, 'token')
    page.send(page.keep({ ...TAP, method: 'cash' }), 'token')
    expect(deliver).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'cash', withdrawnIntentIds: [first] }),
      expect.anything(),
    )

    page.resend(page.list(), 'token')
    await settle()
    page.send(page.keep(TAP), 'token')
    expect(deliver.mock.lastCall?.[0]).not.toHaveProperty('withdrawnIntentIds')
  })

  it('stops the attempt on its way and tells the server instead', async () => {
    const { open, deliver, withdraw } = phone()
    deliver.mockImplementationOnce(swallowed)
    const page = open()
    const id = page.keep(TAP)
    page.send(id, 'token')
    page.withdraw(id, 'token')
    expect(deliver.mock.calls[0][1].aborted).toBe(true)
    await settle()
    expect(withdraw).toHaveBeenCalledOnce()
    expect(page.list()).toEqual([])
  })

  it('is remembered until the server hears it, across a reload', async () => {
    const { open, deliver, withdraw } = phone()
    withdraw.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const page = open()
    page.withdraw(page.keep(TAP), 'token')
    await settle()
    const after = open()
    expect(after.list()).toEqual([expect.objectContaining({ withdrawn: true })])
    after.resend(after.list(), 'token')
    await settle()
    expect(deliver).not.toHaveBeenCalled()
    expect(after.list()).toEqual([])
  })
})
