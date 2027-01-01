// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useQuery } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { useGuestPayment } from './use-guest-payment.ts'
import { useGuestTransfers } from './use-guest-transfers.ts'

/** Whether the server has a payment this phone marked, when asked. */
let arrived: { coveredByName?: string } | null | Error | undefined = null
vi.mock('convex/react', () => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  useConvex: () => ({ url: 'https://happy-animal-123.convex.cloud' }),
  useQueries: (queries: object) =>
    Object.fromEntries(Object.keys(queries).map((id) => [id, arrived])),
}))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))
const copy = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('#/lib/copy-to-clipboard.ts', () => ({ copyToClipboard: copy }))

const seat = (id: string) => id as Id<'participants'>
/** The payments that left the phone, as the server gets them. */
const call = vi.fn<(args: Record<string, unknown>) => void>()
/** Whether each request asked the browser to outlive the page. */
let keptAlive: Array<boolean | undefined> = []
const stubFetch = (_url: string, init: RequestInit) => {
  keptAlive.push(init.keepalive)
  call(
    (JSON.parse(init.body as string) as { args: [Record<string, unknown>] })
      .args[0],
  )
  return Promise.resolve(Response.json({ status: 'success', value: null }))
}
const openWindow = vi.fn()
/** This phone's own pending request, as the server has it. */
let pending: Record<string, unknown> | null = null

function resetPaymentState() {
  cleanup()
  pending = null
  arrived = null
  keptAlive = []
  localStorage.clear()
  vi.clearAllMocks()
  openWindow.mockReturnValue({})
  vi.stubGlobal('open', openWindow)
  vi.stubGlobal('fetch', stubFetch)
  vi.mocked(useQuery).mockImplementation(((
    query: FunctionReference<'query'>,
  ) => {
    const name = getFunctionName(query)
    if (name === 'paymentSettings:getForGuest') {
      return { revolutUsername: 'tsveti', iban: 'BG80BNBG96611020345678' }
    }
    return name === 'combinedPayments:getPendingForGuest' ? pending : false
  }) as typeof useQuery)
}

beforeEach(resetPaymentState)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const PHONE = {
  billId: 'bill',
  participantId: 'bobi',
  sessionToken: 'token',
  shareToken: 'link',
}

/** Боби's phone, covering Ани; Вики is at the table too. Each owes 3,00 €. */
function payStep(
  waitingSeatIds: string[] | undefined,
  aniOwes = 300,
  locked = false,
) {
  return renderHook(() => {
    const transfers = useGuestTransfers({
      billId: 'bill' as Id<'bills'>,
      session: PHONE,
      bill: undefined,
      closed: false,
    })
    return useGuestPayment({
      billId: 'bill' as Id<'bills'>,
      shareToken: 'link',
      sessionToken: 'token',
      payerId: seat('bobi'),
      coveredSeatIds: [seat('ani')],
      balances: [
        { participantId: seat('bobi'), name: 'Боби', remainingCents: 300 },
        { participantId: seat('ani'), name: 'Ани', remainingCents: aniOwes },
        { participantId: seat('viki'), name: 'Вики', remainingCents: 300 },
      ],
      labels: {},
      restaurantName: 'Механа',
      locked,
      waitingSeatIds,
      transfers,
    })
  }).result
}

describe('double-pay locks and IBAN / Revolut / cash flows', () => {
  it('blocks payment when another transfer waits for own or owed covered seat, but not otherwise', async () => {
    for (const waiting of ['bobi', 'ani']) {
      resetPaymentState()
      const payment = payStep([waiting])
      expect(payment.current.waitingIds).toEqual([waiting])
      expect(payment.current.canPay).toBe(false)
      expect(payment.current.canCopyAmount).toBe(false)
      await act(async () => {
        payment.current.payWithRevolut()
        await payment.current.copyIban()
        await payment.current.copyAmount()
      })
      expect(openWindow).not.toHaveBeenCalled()
      expect(copy).not.toHaveBeenCalled()
      expect(call).not.toHaveBeenCalled()
    }

    // Someone else at the table only leaves „Можеш да платиш и за“.
    resetPaymentState()
    const vikiWaiting = payStep(['viki'])
    expect(vikiWaiting.current.extraCandidates).toEqual([])
    expect(vikiWaiting.current.canPay).toBe(true)
    await act(async () => {
      vikiWaiting.current.payWithRevolut()
      await Promise.resolve()
    })
    expect(openWindow).toHaveBeenCalledOnce()

    // Zero-balance covered seat, own pending transfer, and absent list do not lock.
    resetPaymentState()
    expect(payStep(['ani'], 0).current.canPay).toBe(true)

    resetPaymentState()
    pending = { transferInitiatedAt: 1, totalCents: 600 }
    const ownPending = payStep(['ani'])
    expect(ownPending.current.waitingIds).toEqual([])
    expect(ownPending.current.transferInitiated).toBe(true)

    resetPaymentState()
    expect(payStep(undefined).current.canPay).toBe(true)
  })

  it('blocks IBAN copy when locked by another payer, but still copies for own marked transfer', async () => {
    const lockedPayment = payStep(undefined, 300, true)
    expect(lockedPayment.current.canCopyIban).toBe(false)
    await act(() => lockedPayment.current.copyIban())
    expect(copy).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()

    resetPaymentState()
    pending = { transferInitiatedAt: 1, totalCents: 600 }
    const ownPayment = payStep(undefined)
    expect(ownPayment.current.canCopyIban).toBe(true)
    await act(() => ownPayment.current.copyIban())
    expect(copy).toHaveBeenCalledOnce()
    expect(call).not.toHaveBeenCalled()
  })

  it('falls back to a plain or copyable link when the Revolut popup is blocked', async () => {
    const openBlocked = async () => {
      openWindow.mockReturnValue(null)
      const payment = payStep(undefined)
      expect(payment.current.revolutBlocked).toBe(false)
      await act(async () => {
        payment.current.payWithRevolut()
        await Promise.resolve()
      })
      expect(payment.current.revolutBlocked).toBe(true)
      expect(call).not.toHaveBeenCalled()
      return payment
    }

    const byFollow = await openBlocked()
    expect(byFollow.current.revolutUrl).toBe(openWindow.mock.lastCall?.[0])
    act(() => byFollow.current.followRevolutLink())
    expect(call).toHaveBeenCalledOnce()

    resetPaymentState()
    const byCopy = await openBlocked()
    copy.mockResolvedValueOnce(false)
    await act(() => byCopy.current.copyRevolutLink())
    expect(call).not.toHaveBeenCalled()
    await act(() => byCopy.current.copyRevolutLink())
    expect(copy).toHaveBeenLastCalledWith(byCopy.current.revolutUrl)
    expect(call).toHaveBeenCalledOnce()
  })

  it('copies IBAN synchronously within the tap before recording, and lets manual copy mark the transfer', async () => {
    const payment = payStep(undefined)
    let tap: Promise<void> | undefined
    act(() => {
      tap = payment.current.copyIban()
      // Still inside the tap: iOS refuses a write that comes any later.
      expect(copy).toHaveBeenCalledOnce()
      expect(call).not.toHaveBeenCalled()
    })
    await act(() => tap!)
    expect(call).toHaveBeenCalledOnce()
    expect(payment.current.copyFailed).toBe(false)

    resetPaymentState()
    copy.mockResolvedValueOnce(false)
    const fallback = payStep(undefined)
    await act(() => fallback.current.copyIban())
    expect(call).not.toHaveBeenCalled()
    expect(fallback.current.copyFailed).toBe(true)

    act(() => fallback.current.markTransfer())
    expect(call).toHaveBeenCalledOnce()
    expect(call).toHaveBeenCalledWith(
      expect.not.objectContaining({ method: 'cash' }),
    )
    expect(fallback.current.copyFailed).toBe(false)
  })

  it('marks cash promises without opening a window and ignores duplicate taps while pending', () => {
    const payment = payStep(undefined)
    act(() => payment.current.promiseCash())
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'cash', otherParticipantIds: [] }),
    )
    expect(openWindow).not.toHaveBeenCalled()

    resetPaymentState()
    pending = {
      _id: 'r1',
      transferInitiatedAt: 1,
      totalCents: 600,
      method: 'cash',
    }
    const waiting = payStep(undefined)
    expect(waiting.current.transferInitiated).toBe(true)
    expect(waiting.current.cashPromised).toBe(true)
    act(() => waiting.current.promiseCash())
    expect(call).not.toHaveBeenCalled()
  })

  it('opens Revolut again for what was sent, and records nothing', () => {
    // Ани took something since: owed 300 more than the payment that waits.
    pending = {
      transferInitiatedAt: 1,
      totalCents: 600,
      allocations: [
        { participantId: 'bobi', amountCents: 300 },
        { participantId: 'ani', amountCents: 300 },
      ],
      payerParticipantId: 'bobi',
      amountBySeat: { bobi: 300, ani: 300 },
    }
    const payment = payStep([], 600)
    expect(payment.current.revolutUrl).toContain('amount=600')
    expect(payment.current.notInTransferCents).toBe(300)
    act(() => payment.current.reopenRevolut())
    expect(copy).toHaveBeenCalledWith('6,00')
    expect(call).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()
  })
})

describe('a payment the Host may not know of', () => {
  it('persists the intent before opening Revolut and sends a keepalive request within the tap', () => {
    const payment = payStep(undefined)
    openWindow.mockImplementation(() => {
      expect(JSON.stringify({ ...localStorage })).toContain('tap')
      return {}
    })
    vi.stubGlobal('crypto', { randomUUID: () => 'tap-0000-0000' })
    act(() => {
      payment.current.payWithRevolut()
      expect(call).toHaveBeenCalledOnce()
    })
    expect(openWindow).toHaveBeenCalledOnce()
    expect(keptAlive).toEqual([true])
  })

  it('retries an undelivered payment on reopen and stays usable if the arrival query is absent', async () => {
    arrived = new Error('Could not find public function')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const olderBackend = payStep(undefined)
    await act(async () => {
      olderBackend.current.payWithRevolut()
      await Promise.resolve()
    })
    expect(olderBackend.current.undelivered).not.toBeNull()

    resetPaymentState()
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const before = payStep(undefined)
    await act(async () => {
      before.current.payWithRevolut()
      await Promise.resolve()
    })
    expect(before.current.undelivered).not.toBeNull()
    expect(before.current.canPay).toBe(false)
    cleanup()

    vi.stubGlobal('fetch', stubFetch)
    const after = payStep(undefined)
    expect(call).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionToken: 'token' }),
    )
    // The server answered; the page need not wait for its live queries.
    await vi.waitFor(() => expect(after.current.transferInitiated).toBe(true))
    expect(after.current.undelivered).toBeNull()
  })

  it('cancels an undelivered payment and attaches withdrawnIntentIds when re-paying another way', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const onlineCancel = payStep(undefined)
    await act(async () => {
      onlineCancel.current.payWithRevolut()
      await Promise.resolve()
    })
    vi.stubGlobal('fetch', stubFetch)
    await act(() => onlineCancel.current.cancelPending())
    expect(call).toHaveBeenCalledOnce()
    expect(call.mock.calls[0][0]).not.toHaveProperty('otherParticipantIds')
    expect(onlineCancel.current.canPay).toBe(true)

    resetPaymentState()
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const repay = payStep(undefined)
    await act(async () => {
      repay.current.payWithRevolut()
      await Promise.resolve()
    })
    await act(() => repay.current.cancelPending())
    vi.stubGlobal('fetch', stubFetch)
    act(() => repay.current.promiseCash())
    expect(call).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'cash',
        withdrawnIntentIds: [expect.any(String)],
      }),
    )
  })
})
