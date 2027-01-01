// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useQuery } from 'convex/react'
import { toast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../shared/combined-payment-messages.ts'
import { PAYMENT_MESSAGES } from '../../shared/payment-messages.ts'
import { changeExtras } from '../../shared/money-moves.ts'
import { useMoneyMoveGuard } from './use-money-move-guard.ts'
import { useAskSeatRemoval } from './use-seat-removal.ts'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('convex/react', () => ({ useMutation: vi.fn(), useQuery: vi.fn() }))

const confirm = vi.fn<(options: ConfirmOptions) => Promise<boolean>>()
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm }),
}))

const BILL = 'bill' as Id<'bills'>
const PETAR = 'petar' as Id<'participants'>

/** Мария and Петър share a steak of 20 €; the Host has a beer. */
const shared = (payments: Array<[string, number]>) => ({
  bill: { status: 'draft', hostParticipantId: 'host', tipCents: 0 },
  participants: [
    { _id: 'host', name: 'Аз', sortOrder: 0 },
    { _id: 'maria', name: 'Мария', sortOrder: 1 },
    { _id: 'petar', name: 'Петър', sortOrder: 2 },
  ],
  items: [
    { _id: 'steak', name: 'Пържола', unitPriceCents: 2000, quantity: 1 },
    { _id: 'beer', name: 'Бира', unitPriceCents: 500, quantity: 1 },
  ],
  assignments: [
    { itemId: 'steak', participantId: 'maria', unitIndex: 0 },
    { itemId: 'steak', participantId: 'petar', unitIndex: 0 },
    { itemId: 'beer', participantId: 'host', unitIndex: 0 },
  ],
  payments: payments.map(([participantId, amountCents], index) => ({
    participantId,
    amountCents,
    paidAt: index,
  })),
})

let data = shared([])
let sent: unknown[] = []
beforeEach(() => {
  confirm.mockReset()
  vi.mocked(toast.error).mockClear()
  sent = []
  vi.mocked(useQuery).mockImplementation(((ref: never) =>
    getFunctionName(ref) === 'bills:get'
      ? data
      : sent) as unknown as typeof useQuery)
})

const said = (call: number) => confirm.mock.calls[call][0].reasons

it('asks again, with the new sums, when a payment lands while the question is open', async () => {
  data = shared([['maria', 1000]])
  const { result, rerender } = renderHook(() => useMoneyMoveGuard(BILL))
  const answers: Array<(yes: boolean) => void> = []
  confirm.mockImplementation(
    () => new Promise((resolve) => answers.push(resolve)),
  )
  let allowed: boolean | undefined
  void result.current
    .allows(changeExtras({ tipCents: 500 }))
    .then((yes) => (allowed = yes))
  expect(said(0)).toHaveLength(1)

  data = shared([
    ['maria', 1000],
    ['petar', 1000],
  ])
  rerender()
  await act(async () => answers[0](true))
  expect(allowed).toBeUndefined()
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(said(1)).toHaveLength(2)

  // Nothing moved this time: one yes is enough.
  await act(async () => answers[1](true))
  expect(allowed).toBe(true)
  expect(confirm).toHaveBeenCalledTimes(2)
})

it('removing a person says in its one question what somebody who paid will owe', async () => {
  data = shared([['maria', 1000]])
  confirm.mockResolvedValue(true)
  const { result } = renderHook(() => useAskSeatRemoval(BILL))
  await act(async () => {
    expect(await result.current(PETAR, 'Петър')).toBe(true)
  })
  expect(confirm).toHaveBeenCalledOnce()
  expect(confirm.mock.calls[0][0].title).toBe('Премахване на участник?')
  expect(said(0)?.join(' ').replace(/\s/g, ' ')).toBe(
    'Мария вече плати. Ще дължи още 10,00 €. Каквото Петър дели, остава за другите. До 30 секунди след това можеш да отмениш.',
  )
})

it('a person who cannot be removed is refused at once, with no question about debts', async () => {
  confirm.mockResolvedValue(true)
  const ask = async () => {
    const { result } = renderHook(() => useAskSeatRemoval(BILL))
    await act(async () => {
      expect(await result.current(PETAR, 'Петър')).toBe(false)
    })
  }
  data = shared([
    ['maria', 1000],
    ['petar', 1000],
  ])
  await ask()
  expect(toast.error).toHaveBeenLastCalledWith(
    PAYMENT_MESSAGES.seatHasPayments('Петър'),
  )

  data = shared([['maria', 1000]])
  sent = [
    {
      payerParticipantId: 'petar',
      seats: [{ participantId: 'petar', cents: 1000 }],
    },
  ]
  await ask()
  expect(toast.error).toHaveBeenLastCalledWith(
    COMBINED_PAYMENT_MESSAGES.participantHasTransfer,
  )
  expect(confirm).not.toHaveBeenCalled()
})
