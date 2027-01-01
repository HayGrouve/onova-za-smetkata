import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INTENT_LIFETIME_MS } from '../../shared/combined-payment.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../shared/combined-payment-messages.ts'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'
import {
  ATTEMPT_MS,
  SLOW_ANSWER_MS,
  createTransferOutbox,
} from './transfer-outbox.ts'

const TAP = { billId: 'bill', seatId: 'ani', otherIds: [], amountCents: 300 }

/** A phone whose storage outlives its pages, and a server that may be away. */
function phone(initialRaw: string | null = null) {
  let raw: string | null = initialRaw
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
  it('leaves synchronously in the tap, survives reload with the same id, is not resent once delivered, and ignores corrupt storage', async () => {
    // Leaves before anything is awaited, and is not sent again once answered.
    {
      const { open, deliver } = phone()
      const page = open()
      page.send(page.keep(TAP), 'token')
      expect(deliver).toHaveBeenCalledOnce()
      await settle()
      page.resend(page.list(), 'token')
      expect(deliver).toHaveBeenCalledOnce()
    }

    // Survives page death without an answer and resends with the same intentId.
    {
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
      expect(after.list()).toEqual([
        expect.objectContaining({ delivered: true }),
      ])
    }

    // Corrupt storage falls back to an empty outbox.
    expect(phone('{not-json').open().list()).toEqual([])
  })

  it('handles slow answers, attempt timeouts, lapsed sessions, rate limits, and server refusals', async () => {
    // Marks slow answers late, avoids overlapping retries, and retries after ATTEMPT_MS.
    {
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
    }

    // Waits for a fresh session token on sessionExpired without marking refused.
    {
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
    }

    // Keeps refusal reason across reloads and retries only when explicitly asked.
    {
      const { open, deliver } = phone()
      const why = COMBINED_PAYMENT_MESSAGES.payerCoveredByOther
      deliver.mockRejectedValueOnce(new ConvexError(why))
      const page = open()
      page.send(page.keep(TAP), 'token')
      await settle()
      expect(open().list()[0].refused).toBe(why)
      page.resend(page.list(), 'token')
      expect(deliver).toHaveBeenCalledOnce()
      page.resend(page.list(), 'token', { asked: true })
      await settle()
      expect(page.list()[0]).toMatchObject({ delivered: true })
      expect(page.list()[0].refused).toBeUndefined()
    }

    // Rate limit is passing (late), not a refusal.
    {
      const { open, deliver } = phone()
      deliver.mockRejectedValueOnce(
        new ConvexError(GUEST_FLOW_MESSAGES.tooManyRequests),
      )
      const page = open()
      page.send(page.keep(TAP), 'token')
      await settle()
      expect(page.list()[0]).toMatchObject({ late: true })
      expect(page.list()[0].refused).toBeUndefined()
    }
  })

  it('expires taps after a day on both active and newly opened pages', () => {
    {
      const { open, deliver } = phone()
      const page = open()
      page.keep(TAP)
      vi.advanceTimersByTime(INTENT_LIFETIME_MS)
      page.resend(page.list(), 'token')
      expect(deliver).not.toHaveBeenCalled()
      expect(page.list()).toEqual([])
    }

    {
      const { open } = phone()
      open().keep(TAP)
      vi.advanceTimersByTime(INTENT_LIFETIME_MS)
      expect(open().list()).toEqual([])
    }
  })
})

describe('the sum marked for each seat', () => {
  const marked = { ani: 300, bobi: 690 }
  const FOR_TWO = {
    ...TAP,
    otherIds: ['bobi'],
    amountCents: 990,
    seatCents: marked,
  }

  it('is kept over a reload and sent; a tap saved before it existed sends its total', async () => {
    const { open, deliver } = phone()
    open().keep(FOR_TWO)
    open().keep(TAP)
    const page = open()
    page.resend(page.list(), 'token')
    await settle()
    expect(deliver.mock.calls.map(([args]) => args)).toEqual([
      expect.objectContaining({ markedCents: marked }),
      expect.objectContaining({ markedCents: 300 }),
    ])
  })

  const crash = () => new Error('[Request ID: 43139fba301371fd] Server Error')
  /** The deliveries so far, as „with the sums“ or not. */
  const withSums = (deliver: ReturnType<typeof phone>['deliver']) =>
    deliver.mock.calls.map(([args]) => 'markedCents' in (args as object))

  it('reaches a server that does not know it, once that is sure', async () => {
    const { open, deliver } = phone()
    deliver.mockImplementation((args) =>
      'markedCents' in (args as object)
        ? Promise.reject(crash())
        : Promise.resolve(),
    )
    const page = open()
    page.send(page.keep(FOR_TWO), 'token')
    await settle()
    // Twice in the same second may be one hiccup.
    page.resend(page.list(), 'token')
    await settle()
    expect(withSums(deliver)).toEqual([true, true])

    await vi.advanceTimersByTimeAsync(5_000)
    const after = open()
    after.resend(after.list(), 'token')
    await settle()
    expect(withSums(deliver)).toEqual([true, true, true, false])
    expect(after.list()[0].delivered).toBe(true)
  })

  it('stays as marked after one crash, or any other failure', async () => {
    for (const failures of [
      [crash()],
      [crash(), new TypeError('Failed to fetch'), crash()],
      [new Error('500 Internal Server Error'), new Error('503')],
      [new ConvexError(COMBINED_PAYMENT_MESSAGES.payerCoveredByOther)],
    ]) {
      const { open, deliver } = phone()
      for (const failure of failures) deliver.mockRejectedValueOnce(failure)
      const page = open()
      page.keep(FOR_TWO)
      for (const _ of [...failures, 'then it works']) {
        page.resend(page.list(), 'token', { asked: true })
        await vi.advanceTimersByTimeAsync(5_000)
      }
      expect(withSums(deliver)).toEqual([...failures.map(() => true), true])
      expect(page.list()[0].delivered).toBe(true)
    }
  })

  it('is not held back for ever by a clock set back, nor by a retry that got no answer', async () => {
    const oldServer = (args: unknown, signal: AbortSignal) =>
      'markedCents' in (args as object)
        ? Promise.reject(crash())
        : swallowed(args, signal)
    // An hour back after the first crash.
    {
      const { open, deliver } = phone()
      deliver.mockImplementation(oldServer)
      const page = open()
      page.send(page.keep(FOR_TWO), 'token')
      await settle()
      vi.setSystemTime(Date.now() - 60 * 60_000)
      page.resend(page.list(), 'token')
      await settle()
      expect(withSums(deliver)).toEqual([true, true, false])
    }

    // The attempt without the sums is given up unanswered: still two crashes.
    {
      const { open, deliver } = phone()
      deliver.mockImplementation(oldServer)
      const page = open()
      page.send(page.keep(FOR_TWO), 'token')
      for (const _ of ['second', 'third']) {
        await vi.advanceTimersByTimeAsync(ATTEMPT_MS)
        page.resend(page.list(), 'token')
        await settle()
      }
      expect(withSums(deliver)).toEqual([true, true, false, true, false])
    }
  })

  it('goes with its age, but not by a clock set back; a failed attempt is saved once', async () => {
    const { open, deliver } = phone()
    deliver.mockRejectedValue(new TypeError('Failed to fetch'))
    const page = open()
    const id = page.keep(FOR_TWO)
    const age = () =>
      (deliver.mock.lastCall?.[0] as { markedMsAgo?: number }).markedMsAgo
    await vi.advanceTimersByTimeAsync(7_000)
    page.send(id, 'token')
    expect(age()).toBe(7_000)
    const saved = vi.fn()
    page.subscribe(saved)
    await settle()
    expect(saved).toHaveBeenCalledOnce()
    vi.setSystemTime(Date.now() - 60 * 60_000)
    page.resend(page.list(), 'token')
    // „Just now“ would be a lie: then the server does not know it.
    expect(withSums(deliver).at(-1)).toBe(true)
    expect(deliver.mock.lastCall?.[0]).not.toHaveProperty('markedMsAgo')
  })

  it('cash goes without it', async () => {
    const { open, deliver } = phone()
    const page = open()
    page.send(page.keep({ ...FOR_TWO, method: 'cash' }), 'token')
    await settle()
    expect(withSums(deliver)).toEqual([false])
  })
})

describe('taking it back', () => {
  it('aborts an in-flight delivery, sends withdraw, and persists failed withdrawals across reload', async () => {
    // Aborts the active delivery and tells the server to withdraw instead.
    {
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
    }

    // Remembers a failed withdrawal across reload until the server hears it.
    {
      const { open, deliver, withdraw } = phone()
      withdraw.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const page = open()
      page.withdraw(page.keep(TAP), 'token')
      await settle()
      const after = open()
      expect(after.list()).toEqual([
        expect.objectContaining({ withdrawn: true }),
      ])
      after.resend(after.list(), 'token')
      await settle()
      expect(deliver).not.toHaveBeenCalled()
      expect(after.list()).toEqual([])
    }
  })

  it('piggybacks same-bill withdrawn intent ids onto the next payment until the server hears it', async () => {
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
})
