// shared/combined-payment.test.ts
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { COMBINED_PAYMENT_MESSAGES } from './combined-payment-messages'
import {
  besideFriendPays,
  participantRemainingCents,
  pricePayRequest,
  isAwaitingHostConfirmation,
  holdsCoveredSeats,
  isSoloPaymentRequest,
  getCoveredParticipantIds,
  getCoveredAmountsFromRequest,
  notInRequestCents,
} from './combined-payment'
import type { BillTotals, ParticipantTotals } from './bill-calculations'

type ParticipantTotalsInput = Pick<ParticipantTotals, 'owedCents' | 'paidCents'>

function totals(overrides: Record<string, ParticipantTotalsInput>): BillTotals {
  const byParticipant: BillTotals['byParticipant'] = {}
  for (const [id, t] of Object.entries(overrides)) {
    byParticipant[id] = {
      owedCents: t.owedCents,
      paidCents: t.paidCents,
      balanceCents: t.owedCents - t.paidCents,
      status:
        t.paidCents <= 0
          ? 'unpaid'
          : t.paidCents >= t.owedCents
            ? 'paid'
            : 'partial',
    }
  }
  return { billTotalCents: 0, byParticipant }
}

describe('participantRemainingCents', () => {
  it('returns remaining balance for a known participant and 0 for an unknown one', () => {
    const t = totals({ p1: { owedCents: 1000, paidCents: 200 } })
    expect(participantRemainingCents(t, 'p1')).toBe(800)
    expect(participantRemainingCents(totals({}), 'x')).toBe(0)
  })
})

describe('pricePayRequest', () => {
  const base = {
    payerParticipantId: 'p1',
    coveredPendingIds: new Set<string>(),
    totals: totals({
      p1: { owedCents: 850, paidCents: 0 },
      p2: { owedCents: 1200, paidCents: 0 },
      p3: { owedCents: 650, paidCents: 0 },
    }),
  }
  const price = (input: Partial<Parameters<typeof pricePayRequest>[0]>) =>
    pricePayRequest({ ...base, coveredParticipantIds: [], ...input })
  const refusal = (message: string) => ({ ok: false, message })

  it('prices solo, covered, and already-paid payers at remaining balances', () => {
    expect(price({})).toEqual({
      ok: true,
      payerAmountCents: 850,
      coveredAmountsByParticipant: {},
      coveredAmountCents: 0,
      totalCents: 850,
    })
    expect(price({ coveredParticipantIds: ['p2', 'p3'] })).toEqual({
      ok: true,
      payerAmountCents: 850,
      coveredAmountsByParticipant: { p2: 1200, p3: 650 },
      coveredAmountCents: 1850,
      totalCents: 2700,
    })
    expect(
      price({
        coveredParticipantIds: ['p2'],
        totals: totals({
          p1: { owedCents: 850, paidCents: 850 },
          p2: { owedCents: 1200, paidCents: 0 },
        }),
      }),
    ).toMatchObject({ ok: true, payerAmountCents: 0, totalCents: 1200 })
  })

  it('refuses a paid solo payer, self-covering, duplicates, paid seats, or pending-covered seats', () => {
    const paidP1 = totals({ p1: { owedCents: 850, paidCents: 850 } })
    const paidP2 = totals({
      p1: { owedCents: 850, paidCents: 0 },
      p2: { owedCents: 1200, paidCents: 1200 },
    })
    expect(price({ totals: paidP1 })).toEqual(
      refusal(COMBINED_PAYMENT_MESSAGES.payerNothingOwed),
    )
    expect(price({ coveredParticipantIds: ['p1'] })).toEqual(
      refusal(COMBINED_PAYMENT_MESSAGES.sameParticipant),
    )
    expect(price({ coveredParticipantIds: ['p2', 'p2'] })).toEqual(
      refusal(COMBINED_PAYMENT_MESSAGES.duplicateCovered),
    )
    expect(price({ coveredParticipantIds: ['p2'], totals: paidP2 })).toEqual(
      refusal(COMBINED_PAYMENT_MESSAGES.coveredAlreadyPaid),
    )
    expect(
      price({
        coveredParticipantIds: ['p2', 'p3'],
        coveredPendingIds: new Set(['p3']),
      }),
    ).toEqual(refusal(COMBINED_PAYMENT_MESSAGES.coveredPendingExists))
  })

  it('a priced request is exactly what its seats have left, to the cent', () => {
    const seat = fc.record({
      owedCents: fc.integer({ min: 1, max: 50_000 }),
      paidFraction: fc.double({ min: 0, max: 0.99, noNaN: true }),
    })
    fc.assert(
      fc.property(seat, fc.array(seat, { maxLength: 6 }), (payer, others) => {
        const seats = [payer, ...others].map((entry, index) => ({
          id: `p${index}`,
          owedCents: entry.owedCents,
          paidCents: Math.floor(entry.owedCents * entry.paidFraction),
        }))
        const result = pricePayRequest({
          payerParticipantId: 'p0',
          coveredParticipantIds: seats.slice(1).map((entry) => entry.id),
          coveredPendingIds: new Set(),
          totals: totals(Object.fromEntries(seats.map((s) => [s.id, s]))),
        })
        if (!result.ok) throw new Error(result.message)
        const left = (s: { owedCents: number; paidCents: number }) =>
          s.owedCents - s.paidCents
        expect(result.totalCents).toBe(
          seats.reduce((sum, entry) => sum + left(entry), 0),
        )
        expect(result.payerAmountCents + result.coveredAmountCents).toBe(
          result.totalCents,
        )
      }),
    )
  })
})

describe('request status and covered-seat helpers', () => {
  it('checks awaiting-Host state and covered-seat holds across session and resolution states', () => {
    expect(
      isAwaitingHostConfirmation({
        status: 'pending',
        transferInitiatedAt: 99,
      }),
    ).toBe(true)
    expect(
      isAwaitingHostConfirmation({
        status: 'pending',
        transferInitiatedAt: undefined,
      }),
    ).toBe(false)

    expect(holdsCoveredSeats({ status: 'pending' }, true)).toBe(true)
    expect(holdsCoveredSeats({ status: 'pending' }, false)).toBe(false)
    expect(
      holdsCoveredSeats({ status: 'pending', transferInitiatedAt: 5 }, false),
    ).toBe(true)
    expect(
      holdsCoveredSeats({ status: 'cancelled', transferInitiatedAt: 5 }, true),
    ).toBe(false)
  })

  it('reads current multi-seat and legacy single-seat shapes for solo check, ids, and amounts', () => {
    expect(isSoloPaymentRequest({})).toBe(true)
    expect(isSoloPaymentRequest({ coveredParticipantIds: ['p2'] })).toBe(false)
    expect(isSoloPaymentRequest({ coveredParticipantId: 'p2' })).toBe(false)

    expect(getCoveredParticipantIds({ coveredParticipantId: 'p2' })).toEqual([
      'p2',
    ])
    expect(
      getCoveredParticipantIds({
        coveredParticipantIds: ['p2', 'p3'],
        coveredParticipantId: 'p9',
      }),
    ).toEqual(['p2', 'p3'])

    expect(
      getCoveredAmountsFromRequest({
        coveredAmountsByParticipant: { p2: 100, p3: 200 },
      }),
    ).toEqual({ p2: 100, p3: 200 })
    expect(
      getCoveredAmountsFromRequest({
        coveredParticipantId: 'p2',
        coveredAmountCents: 920,
      }),
    ).toEqual({ p2: 920 })
  })
})

describe('notInRequestCents', () => {
  it('counts per seat what was taken after sending, and lets a cheaper seat hide nothing', () => {
    const left = (owes: Record<string, number>) =>
      notInRequestCents(
        { amountBySeat: { ani: 350, bobi: 500 } },
        Object.keys(owes),
        (id) => owes[id],
      )
    expect(left({ ani: 350, bobi: 500 })).toBe(0)
    expect(left({ ani: 530, bobi: 500 })).toBe(180)
    // Боби gave a Unit back: Ани still owes what she took.
    expect(left({ ani: 530, bobi: 200 })).toBe(180)
    // A seat that owed nothing when it was sent is not in it at all.
    expect(left({ ani: 350, viki: 120 })).toBe(120)
  })
})

describe('besideFriendPays', () => {
  const owes =
    (own: number, mate = 0) =>
    (id: string) =>
      id === 'me' ? own : mate
  const of = (
    cover: { coveredAmountCents: number; sent?: boolean },
    remaining: (id: string) => number,
    waiting: string[] = [],
  ) =>
    besideFriendPays(
      { payerName: 'Ани', ...cover },
      'me',
      ['me', 'mate'],
      waiting,
      remaining,
    )

  it('a sent payment stays as it went; before that it has the whole Share', () => {
    const cover = { coveredAmountCents: 350 }
    expect(of({ ...cover, sent: true }, owes(670))).toEqual({
      paysCents: 350,
      leftCents: 320,
    })
    expect(of({ ...cover, sent: false }, owes(670))).toEqual({
      paysCents: 670,
      leftCents: 0,
    })
    // A Share that shrank leaves nothing, and an older server says nothing.
    expect(of({ ...cover, sent: true }, owes(100))?.leftCents).toBe(0)
    expect(of(cover, owes(670))).toEqual({ paysCents: 350, leftCents: 0 })
  })

  it('nothing owed any more: no word of a payment not sent yet, but a sent one stays', () => {
    const cover = { coveredAmountCents: 350 }
    expect(of({ ...cover, sent: false }, owes(0))).toBeNull()
    expect(of({ ...cover, sent: true }, owes(0))?.paysCents).toBe(350)
    // Only the Covered seat owes: the friend pays nothing of it.
    expect(of({ ...cover, sent: false }, owes(0, 200))).toEqual({
      paysCents: 0,
      leftCents: 200,
    })
  })

  it('a Covered seat of this phone is left to pay, unless its own payment waits', () => {
    const cover = { coveredAmountCents: 350, sent: true }
    expect(of(cover, owes(350, 200))?.leftCents).toBe(200)
    expect(of(cover, owes(350, 200), ['mate'])?.leftCents).toBe(0)
  })
})
