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

beforeEach(() => {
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
})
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

describe('a transfer from another phone waits for the Host', () => {
  it.each([['bobi'], ['ani']])(
    'opens no Revolut and copies no IBAN while one waits for %s',
    async (waiting) => {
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
    },
  )

  it('someone else at the table only leaves „Можеш да платиш и за“', async () => {
    const payment = payStep(['viki'])
    expect(payment.current.extraCandidates).toEqual([])
    expect(payment.current.canPay).toBe(true)
    await act(async () => {
      payment.current.payWithRevolut()
      await Promise.resolve()
    })
    expect(openWindow).toHaveBeenCalledOnce()
  })

  it('a seat that owes nothing more does not lock the rest', () => {
    expect(payStep(['ani'], 0).current.canPay).toBe(true)
  })

  it('this phone’s own transfer reads „Чака“, not locked by another', () => {
    pending = { transferInitiatedAt: 1, totalCents: 600 }
    const payment = payStep(['ani'])
    expect(payment.current.waitingIds).toEqual([])
    expect(payment.current.transferInitiated).toBe(true)
  })

  it('a server that does not send the list yet locks nothing', () => {
    expect(payStep(undefined).current.canPay).toBe(true)
  })
})

describe('someone else is paying for this Guest', () => {
  it('copies no IBAN, like the other ways to pay', async () => {
    const payment = payStep(undefined, 300, true)
    expect(payment.current.canCopyIban).toBe(false)
    await act(() => payment.current.copyIban())
    expect(copy).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })

  it('still copies it for a transfer this phone already marked', async () => {
    pending = { transferInitiatedAt: 1, totalCents: 600 }
    const payment = payStep(undefined)
    expect(payment.current.canCopyIban).toBe(true)
    await act(() => payment.current.copyIban())
    expect(copy).toHaveBeenCalledOnce()
    expect(call).not.toHaveBeenCalled()
  })
})

describe('a phone that blocks the Revolut window', () => {
  async function blocked() {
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

  it('gets a plain link to the same payment, marked as sent when tapped', async () => {
    const payment = await blocked()
    expect(payment.current.revolutUrl).toBe(openWindow.mock.lastCall?.[0])
    act(() => payment.current.followRevolutLink())
    expect(call).toHaveBeenCalledOnce()
  })

  it('can copy the link instead; a failed copy marks nothing', async () => {
    const payment = await blocked()
    copy.mockResolvedValueOnce(false)
    await act(() => payment.current.copyRevolutLink())
    expect(call).not.toHaveBeenCalled()
    await act(() => payment.current.copyRevolutLink())
    expect(copy).toHaveBeenLastCalledWith(payment.current.revolutUrl)
    expect(call).toHaveBeenCalledOnce()
  })
})

describe('„Копирай IBAN“', () => {
  it('writes to the clipboard within the tap, before the server is asked', async () => {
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
  })

  it('marks nothing as sent when the copy failed', async () => {
    copy.mockResolvedValueOnce(false)
    const payment = payStep(undefined)
    await act(() => payment.current.copyIban())
    expect(call).not.toHaveBeenCalled()
    expect(payment.current.copyFailed).toBe(true)
  })

  it('a Guest who copied it by hand marks the transfer themselves', async () => {
    copy.mockResolvedValueOnce(false)
    const payment = payStep(undefined)
    await act(() => payment.current.copyIban())
    act(() => payment.current.markTransfer())
    expect(call).toHaveBeenCalledOnce()
    expect(call).toHaveBeenCalledWith(
      expect.not.objectContaining({ method: 'cash' }),
    )
    expect(payment.current.copyFailed).toBe(false)
  })
})

describe('„Ще дам в брой“', () => {
  it('marks the payment as cash and opens nothing', async () => {
    const payment = payStep(undefined)
    act(() => payment.current.promiseCash())
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'cash', otherParticipantIds: [] }),
    )
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('waits like a transfer but reads as cash', () => {
    pending = {
      _id: 'r1',
      transferInitiatedAt: 1,
      totalCents: 600,
      method: 'cash',
    }
    const payment = payStep(undefined)
    expect(payment.current.transferInitiated).toBe(true)
    expect(payment.current.cashPromised).toBe(true)
    act(() => payment.current.promiseCash())
    expect(call).not.toHaveBeenCalled()
  })
})

describe('a payment the Host may not know of', () => {
  it('leaves within the tap, in a request that outlives the page', () => {
    const payment = payStep(undefined)
    act(() => {
      payment.current.payWithRevolut()
      expect(call).toHaveBeenCalledOnce()
    })
    expect(keptAlive).toEqual([true])
  })

  it('is on the phone already when Revolut opens', () => {
    const payment = payStep(undefined)
    openWindow.mockImplementation(() => {
      expect(JSON.stringify({ ...localStorage })).toContain('tap')
      return {}
    })
    vi.stubGlobal('crypto', { randomUUID: () => 'tap-0000-0000' })
    act(() => payment.current.payWithRevolut())
    expect(openWindow).toHaveBeenCalledOnce()
  })

  it('goes out when the page opens again, as the same payment', async () => {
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

  it('marked again another way after „Отмени“ takes the first back with it', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const payment = payStep(undefined)
    await act(async () => {
      payment.current.payWithRevolut()
      await Promise.resolve()
    })
    await act(() => payment.current.cancelPending())
    vi.stubGlobal('fetch', stubFetch)
    act(() => payment.current.promiseCash())
    expect(call).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'cash',
        withdrawnIntentIds: [expect.any(String)],
      }),
    )
  })

  it('stays usable against functions from before the question „did it arrive?“', async () => {
    arrived = new Error('Could not find public function')
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const payment = payStep(undefined)
    await act(async () => {
      payment.current.payWithRevolut()
      await Promise.resolve()
    })
    expect(payment.current.undelivered).not.toBeNull()
  })

  it('„Отмени“ tells the server and offers the ways to pay again', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    const payment = payStep(undefined)
    await act(async () => {
      payment.current.payWithRevolut()
      await Promise.resolve()
    })
    vi.stubGlobal('fetch', stubFetch)
    await act(() => payment.current.cancelPending())
    expect(call).toHaveBeenCalledOnce()
    expect(call.mock.calls[0][0]).not.toHaveProperty('otherParticipantIds')
    expect(payment.current.canPay).toBe(true)
  })
})
