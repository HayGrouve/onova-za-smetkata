import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  giveBackBySender,
  mergeMovesOthersMoney,
  relationsAfterMerge,
  remapPaymentForMerge,
  thirdPartySettlement,
} from './seat-merge-money'
import { calculateBillTotals } from './bill-calculations'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import { overpayBySeat } from './overpay'
import type { LoadedBillRelations } from './bill-calculation-snapshot'

const context = { tipCents: 0, hostParticipantId: 'host' }

function bill(payments: LoadedBillRelations['payments']): LoadedBillRelations {
  return {
    participants: [
      { _id: 'host', sortOrder: 0 },
      { _id: 'k', sortOrder: 1 },
      { _id: 'm', sortOrder: 2 },
      { _id: 'bobi', sortOrder: 3 },
    ],
    items: [
      { _id: 'kItem', name: 'Пица', unitPriceCents: 1000, quantity: 1 },
      { _id: 'mItem', name: 'Паста', unitPriceCents: 1000, quantity: 1 },
    ],
    assignments: [
      { itemId: 'kItem', participantId: 'k', unitIndex: 0 },
      { itemId: 'mItem', participantId: 'm', unitIndex: 0 },
    ],
    payments,
  }
}

function balances(relations: LoadedBillRelations) {
  const { calculationInput } = toBillCalculationSnapshot(relations, context)
  return Object.fromEntries(
    Object.entries(calculateBillTotals(calculationInput).byParticipant).map(
      ([id, seat]) => [id, seat.balanceCents],
    ),
  )
}

describe('seat-merge-money', () => {
  it('refuses merges that would shift a third party’s give-back', () => {
    expect(
      mergeMovesOthersMoney(
        bill([
          { participantId: 'k', amountCents: 1500, paidAt: 1 },
          {
            participantId: 'm',
            amountCents: 1000,
            paidAt: 2,
            paidByParticipantId: 'bobi',
          },
        ]),
        context,
        'm',
        'k',
      ),
    ).toBe('bobi')

    expect(
      mergeMovesOthersMoney(
        bill([
          {
            participantId: 'm',
            amountCents: 1500,
            paidAt: 1,
            paidByParticipantId: 'bobi',
          },
        ]),
        context,
        'm',
        'k',
      ),
    ).toBe('bobi')
  })

  it('refuses merges that would alter a third party’s forgiven rounding settlement', () => {
    const rounding = bill([
      {
        participantId: 'm',
        amountCents: 1500,
        paidAt: 1,
        paidByParticipantId: 'bobi',
      },
      {
        participantId: 'x',
        amountCents: 495,
        paidAt: 2,
        paidByParticipantId: 'bobi',
      },
    ])
    rounding.participants.push({ _id: 'x', sortOrder: 4 })
    rounding.items.push({
      _id: 'xItem',
      name: 'Салата',
      unitPriceCents: 1000,
      quantity: 1,
    })
    rounding.assignments.push({
      itemId: 'xItem',
      participantId: 'x',
      unitIndex: 0,
    })
    expect(
      thirdPartySettlement(rounding, context, 'm', 'k').seats.x.forgivenCents,
    ).toBe(505)
    expect(mergeMovesOthersMoney(rounding, context, 'm', 'k')).toBe('x')
  })

  it('allows exact covers, refunded overpay, and own money moving between merging seats', () => {
    for (const allowed of [
      bill([
        {
          participantId: 'm',
          amountCents: 1000,
          paidAt: 1,
          paidByParticipantId: 'bobi',
        },
        { participantId: 'k', amountCents: 400, paidAt: 2 },
      ]),
      bill([
        {
          participantId: 'm',
          amountCents: 1500,
          paidAt: 1,
          paidByParticipantId: 'bobi',
        },
        {
          participantId: 'm',
          amountCents: -500,
          paidAt: 2,
          refundToParticipantId: 'bobi',
        },
      ]),
      bill([{ participantId: 'k', amountCents: 1500, paidAt: 1 }]),
    ]) {
      expect(mergeMovesOthersMoney(allowed, context, 'm', 'k')).toBeNull()
    }
    expect(
      giveBackBySender(
        relationsAfterMerge(
          bill([
            {
              participantId: 'm',
              amountCents: 1000,
              paidAt: 1,
              paidByParticipantId: 'bobi',
            },
          ]),
          'm',
          'k',
        ),
        context,
      ).get('bobi'),
    ).toBeUndefined()
  })

  it('allows shared-Unit Share growth unless it takes someone else’s give-back', () => {
    const relations = bill([
      { participantId: 'x', amountCents: 300, paidAt: 1 },
    ])
    relations.participants.push({ _id: 'x', sortOrder: 4 })
    relations.items.push({
      _id: 'beer',
      name: 'Бира',
      unitPriceCents: 900,
      quantity: 1,
    })
    for (const participantId of ['k', 'm', 'x']) {
      relations.assignments.push({
        itemId: 'beer',
        participantId,
        unitIndex: 0,
      })
    }
    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBeNull()
    expect(balances(relationsAfterMerge(relations, 'm', 'k')).x).toBe(150)
    relations.payments[0].amountCents = 400
    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('x')
  })

  it('deduplicates merged assignments and remaps payment references cleanly', () => {
    const dup = bill([])
    dup.assignments.push({ itemId: 'kItem', participantId: 'm', unitIndex: 0 })
    const after = relationsAfterMerge(dup, 'm', 'k')
    expect(after.participants.map((p) => p._id)).toEqual(['host', 'k', 'bobi'])
    expect(after.assignments).toHaveLength(2)

    expect(
      remapPaymentForMerge(
        {
          participantId: 'x',
          paidByParticipantId: 'm',
          refundToParticipantId: 'm',
        },
        'm',
        'k',
      ),
    ).toEqual({
      participantId: 'x',
      paidByParticipantId: 'k',
      refundToParticipantId: 'k',
    })
    expect(
      remapPaymentForMerge(
        {
          participantId: 'm',
          paidByParticipantId: 'k',
          refundToParticipantId: undefined,
        },
        'm',
        'k',
      ),
    ).toEqual({
      participantId: 'k',
      paidByParticipantId: undefined,
      refundToParticipantId: undefined,
    })
  })

  it('allows a merge if and only if everyone else’s money stays unchanged (fast-check)', () => {
    interface BillSpec {
      seatCount: number
      lines: Array<{
        unitPriceCents: number
        units: Array<{ shares: number[] }>
      }>
      payments: Array<{ seat: number; sender: number; cents: number }>
      refunds: Array<{ payment: number; cents: number }>
      merge: { from: number; into: number }
    }
    const seatName = (index: number) => (index === 0 ? 'host' : `s${index}`)
    const specBill = (spec: BillSpec): LoadedBillRelations => {
      const seats = Array.from({ length: spec.seatCount }, (_, i) => i)
      const relations: LoadedBillRelations = {
        participants: seats.map((i) => ({ _id: seatName(i), sortOrder: i })),
        items: spec.lines.map((line, i) => ({
          _id: `item${i}`,
          name: `Ред ${i}`,
          unitPriceCents: line.unitPriceCents,
          quantity: line.units.length,
        })),
        assignments: spec.lines.flatMap((line, i) =>
          line.units.flatMap((unit, unitIndex) =>
            [...new Set(unit.shares)].map((seat) => ({
              itemId: `item${i}`,
              participantId: seatName(seat),
              unitIndex,
            })),
          ),
        ),
        payments: [],
      }
      spec.payments.forEach((payment, i) => {
        relations.payments.push({
          participantId: seatName(payment.seat),
          amountCents: payment.cents,
          paidAt: i + 1,
          ...(payment.sender === payment.seat
            ? {}
            : { paidByParticipantId: seatName(payment.sender) }),
        })
      })
      spec.refunds.forEach((refund, i) => {
        const paid = spec.payments.at(refund.payment)
        if (!paid) return
        relations.payments.push({
          participantId: seatName(paid.seat),
          amountCents: -Math.min(refund.cents, paid.cents),
          paidAt: spec.payments.length + i + 1,
          refundToParticipantId: seatName(paid.sender),
        })
      })
      return relations
    }
    const cents = fc.oneof(
      fc.constantFrom(5, 9, 10, 11, 495, 500, 505, 995, 1000, 1005, 1500),
      fc.integer({ min: 1, max: 2000 }),
    )
    const billSpec: fc.Arbitrary<BillSpec> = fc
      .integer({ min: 4, max: 6 })
      .chain((seatCount) => {
        const seat = fc.integer({ min: 0, max: seatCount - 1 })
        const guest = fc.integer({ min: 1, max: seatCount - 1 })
        return fc.record({
          seatCount: fc.constant(seatCount),
          lines: fc.array(
            fc.record({
              unitPriceCents: cents,
              units: fc.array(
                fc.record({
                  shares: fc.array(seat, { minLength: 1, maxLength: 3 }),
                }),
                { minLength: 1, maxLength: 2 },
              ),
            }),
            { minLength: 1, maxLength: 4 },
          ),
          payments: fc.array(
            fc
              .record({ seat: guest, other: guest, self: fc.boolean(), cents })
              .map((row) => ({
                seat: row.seat,
                sender: row.self ? row.seat : row.other,
                cents: row.cents,
              })),
            { maxLength: 6 },
          ),
          refunds: fc.array(
            fc.record({ payment: fc.integer({ min: 0, max: 5 }), cents }),
            { maxLength: 2 },
          ),
          merge: fc
            .tuple(guest, guest)
            .filter(([from, into]) => from !== into)
            .map(([from, into]) => ({ from, into })),
        })
      })
    const bobiRoundsForX: BillSpec = {
      seatCount: 5,
      lines: [
        { unitPriceCents: 1000, units: [{ shares: [1] }] },
        { unitPriceCents: 1000, units: [{ shares: [2] }] },
        { unitPriceCents: 1000, units: [{ shares: [4] }] },
      ],
      payments: [
        { seat: 2, sender: 3, cents: 1500 },
        { seat: 4, sender: 3, cents: 495 },
      ],
      refunds: [],
      merge: { from: 2, into: 1 },
    }
    const othersMoney = (
      relations: LoadedBillRelations,
      fromId: string,
      intoId: string,
    ) => {
      const { calculationInput } = toBillCalculationSnapshot(relations, context)
      const settled = overpayBySeat({
        totals: calculateBillTotals(calculationInput),
        payments: relations.payments,
        hostParticipantId: context.hostParticipantId,
      })
      const forgiven: Record<string, number> = {}
      const giveBack: Record<string, number> = {}
      const openOnSeat: Record<string, number> = {}
      for (const [seatId, seat] of settled) {
        for (const back of seat.open) {
          const to = back.toId === fromId ? intoId : back.toId
          if (to !== intoId) giveBack[to] = (giveBack[to] ?? 0) + back.cents
          if (seatId !== fromId && seatId !== intoId) {
            const key = `${seatId}→${to}`
            openOnSeat[key] = (openOnSeat[key] ?? 0) + back.cents
          }
        }
        if (seatId !== fromId && seatId !== intoId) {
          forgiven[seatId] = seat.forgivenCents
        }
      }
      return { forgiven, giveBack, openOnSeat }
    }

    fc.assert(
      fc.property(billSpec, (spec) => {
        const relations = specBill(spec)
        const fromId = seatName(spec.merge.from)
        const intoId = seatName(spec.merge.into)
        const moved = mergeMovesOthersMoney(relations, context, fromId, intoId)
        const before = othersMoney(relations, fromId, intoId)
        const after = othersMoney(
          relationsAfterMerge(relations, fromId, intoId),
          fromId,
          intoId,
        )
        if (moved === null) {
          expect(after).toEqual(before)
        } else {
          expect(moved).not.toBe(fromId)
          expect(moved).not.toBe(intoId)
          expect(after).not.toEqual(before)
        }
      }),
      { numRuns: 1000, seed: 20261205, examples: [[bobiRoundsForX]] },
    )
  })
})
