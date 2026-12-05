import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  mergeMovesOthersMoney,
  relationsAfterMerge,
  remapPaymentForMerge,
  giveBackBySender,
  thirdPartySettlement,
} from './seat-merge-money'
import { calculateBillTotals } from './bill-calculations'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import { overpayBySeat } from './overpay'
import type { LoadedBillRelations } from './bill-calculation-snapshot'

const context = { tipCents: 0, hostParticipantId: 'host' }

/** Host, K, M (K's duplicate) and Боби, one 10 € line each for K and M. */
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

/** Each seat's balance (owed − paid, settled), by seat. */
function balances(relations: LoadedBillRelations) {
  const { calculationInput } = toBillCalculationSnapshot(relations, context)
  return Object.fromEntries(
    Object.entries(calculateBillTotals(calculationInput).byParticipant).map(
      ([id, seat]) => [id, seat.balanceCents],
    ),
  )
}

/**
 * The merge goes through, and nobody but K changes: every other sender's
 * give-back and every other seat's balance stay; K's seat ends up with both
 * seats' balance.
 */
function expectAllowedAndOthersUnchanged(relations: LoadedBillRelations) {
  expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBeNull()
  const after = relationsAfterMerge(relations, 'm', 'k')
  const backBefore = giveBackBySender(relations, context)
  const backAfter = giveBackBySender(after, context)
  for (const sender of new Set([...backBefore.keys(), ...backAfter.keys()])) {
    if (sender === 'k' || sender === 'm') continue
    expect(backAfter.get(sender) ?? 0).toBe(backBefore.get(sender) ?? 0)
  }
  const was = balances(relations)
  const now = balances(after)
  for (const seat of Object.keys(was)) {
    if (seat === 'k' || seat === 'm') continue
    expect(now[seat]).toBe(was[seat])
  }
  expect(now.k).toBe(was.k + was.m)
}

describe('a merge never moves anyone else’s money', () => {
  it('A: K’s own 5 € back would become Боби’s: refused', () => {
    const relations = bill([
      { participantId: 'k', amountCents: 1500, paidAt: 1 },
      {
        participantId: 'm',
        amountCents: 1000,
        paidAt: 2,
        paidByParticipantId: 'bobi',
      },
    ])
    expect(giveBackBySender(relations, context).get('k')).toBe(500)
    expect(giveBackBySender(relations, context).get('bobi')).toBeUndefined()
    // What a merge would make of it: 5 € to Боби, nothing to K.
    const after = giveBackBySender(
      relationsAfterMerge(relations, 'm', 'k'),
      context,
    )
    expect(after.get('bobi')).toBe(500)

    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('bobi')
  })

  it('B: Боби’s 5 € back would pay K’s debt: refused', () => {
    const relations = bill([
      {
        participantId: 'm',
        amountCents: 1500,
        paidAt: 1,
        paidByParticipantId: 'bobi',
      },
    ])
    expect(giveBackBySender(relations, context).get('bobi')).toBe(500)

    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('bobi')
  })

  it('Боби’s exact cover on M, K unpaid: allowed (K’s food is the seat’s debt, not Боби’s)', () => {
    expectAllowedAndOthersUnchanged(
      bill([
        {
          participantId: 'm',
          amountCents: 1000,
          paidAt: 1,
          paidByParticipantId: 'bobi',
        },
      ]),
    )
  })

  it('Боби’s exact cover on M, K paid 4 € himself: allowed whichever came first', () => {
    const bobiCovers = (paidAt: number) => ({
      participantId: 'm',
      amountCents: 1000,
      paidAt,
      paidByParticipantId: 'bobi',
    })
    const kPays = (paidAt: number) => ({
      participantId: 'k',
      amountCents: 400,
      paidAt,
    })
    for (const relations of [
      bill([bobiCovers(1), kPays(2)]),
      bill([kPays(1), bobiCovers(2)]),
    ]) {
      expectAllowedAndOthersUnchanged(relations)
      // K still owes 6 €; Боби gets nothing back.
      expect(balances(relationsAfterMerge(relations, 'm', 'k')).k).toBe(600)
      expect(
        giveBackBySender(relationsAfterMerge(relations, 'm', 'k'), context).get(
          'bobi',
        ),
      ).toBeUndefined()
    }
  })

  it('Боби overpaid M by 5 € and got it back, K unpaid: allowed', () => {
    expectAllowedAndOthersUnchanged(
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
    )
  })

  it('a shared Unit: the check looks at money, not Shares', () => {
    // K, M and X share a 9 € beer; X paid their 3 €. After the merge X's
    // part is 4,50 € and X owes 1,50 € more, but X had nothing to get back
    // before or after, so the merge goes through.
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
    // Had X paid 4 €, 1 € was X's to get back; the merge would take it.
    relations.payments[0].amountCents = 400
    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('x')
  })

  it('Боби’s rounding would stop paying X’s shortfall: refused', () => {
    // Боби overpaid M by 5 € and covered X (10 €) with 4,95 €. Net −0,05 €
    // is rounding, so Боби’s overpay pays X’s 5,05 € and X owes nothing.
    // Merged into K (unpaid), M’s 5 € pay K’s food instead and X would owe
    // 5,05 €. Nobody’s give-back changes; X’s forgiven amount does.
    const relations = bill([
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
    relations.participants.push({ _id: 'x', sortOrder: 4 })
    relations.items.push({
      _id: 'xItem',
      name: 'Салата',
      unitPriceCents: 1000,
      quantity: 1,
    })
    relations.assignments.push({
      itemId: 'xItem',
      participantId: 'x',
      unitIndex: 0,
    })
    const was = thirdPartySettlement(relations, context, 'm', 'k')
    expect(was.seats.x.forgivenCents).toBe(505)
    const now = thirdPartySettlement(
      relationsAfterMerge(relations, 'm', 'k'),
      context,
      'm',
      'k',
    )
    expect(now.seats.x.forgivenCents).toBe(0)
    expect(now.giveBack).toEqual(was.giveBack)

    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('x')
  })

  it('money only the merging person sent, each seat paid in full: allowed, nothing moves', () => {
    const relations = bill([
      { participantId: 'k', amountCents: 1000, paidAt: 1 },
      { participantId: 'm', amountCents: 1000, paidAt: 2 },
    ])
    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBeNull()
  })

  it('someone else’s exact cover on another seat stays out of it: allowed', () => {
    const relations = bill([
      { participantId: 'k', amountCents: 1500, paidAt: 1 },
    ])
    relations.participants.push({ _id: 'x', sortOrder: 4 })
    relations.items.push({
      _id: 'xItem',
      name: 'Бира',
      unitPriceCents: 400,
      quantity: 1,
    })
    relations.assignments.push({
      itemId: 'xItem',
      participantId: 'x',
      unitIndex: 0,
    })
    relations.payments.push({
      participantId: 'x',
      amountCents: 600,
      paidAt: 3,
      paidByParticipantId: 'bobi',
    })
    expectAllowedAndOthersUnchanged(relations)
  })

  it('K’s own money moving between K’s seats is fine', () => {
    // K overpaid on K, M owes and paid nothing: K’s 5 € now pay M’s food.
    const relations = bill([
      { participantId: 'k', amountCents: 1500, paidAt: 1 },
    ])
    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBeNull()
  })
})

describe('relationsAfterMerge', () => {
  it('moves the Units once and drops the merged seat', () => {
    const relations = bill([])
    relations.assignments.push({
      itemId: 'kItem',
      participantId: 'm',
      unitIndex: 0,
    })
    const after = relationsAfterMerge(relations, 'm', 'k')
    expect(after.participants.map((p) => p._id)).toEqual(['host', 'k', 'bobi'])
    expect(after.assignments).toEqual([
      { itemId: 'kItem', participantId: 'k', unitIndex: 0 },
      { itemId: 'mItem', participantId: 'k', unitIndex: 0 },
    ])
  })
})

describe('remapPaymentForMerge', () => {
  it('names the kept seat wherever the merged one was named', () => {
    expect(
      remapPaymentForMerge(
        {
          participantId: 'x',
          paidByParticipantId: 'm',
          refundToParticipantId: undefined,
        },
        'm',
        'k',
      ),
    ).toEqual({
      participantId: 'x',
      paidByParticipantId: 'k',
      refundToParticipantId: undefined,
    })
    expect(
      remapPaymentForMerge(
        {
          participantId: 'x',
          paidByParticipantId: undefined,
          refundToParticipantId: 'm',
        },
        'm',
        'k',
      ).refundToParticipantId,
    ).toBe('k')
  })

  it('money the kept seat sent for the merged one becomes its own', () => {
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
})

/** A random small bill, by seat index (seat 0 is the Host). */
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

function specBill(spec: BillSpec): LoadedBillRelations {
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

/** Rounding-size amounts around the limit, and whole amounts. */
const cents = fc.oneof(
  fc.constantFrom(5, 9, 10, 11, 495, 500, 505, 995, 1000, 1005, 1500),
  fc.integer({ min: 1, max: 2000 }),
)

const billSpec: fc.Arbitrary<BillSpec> = fc
  .integer({ min: 4, max: 6 }) // the Host and 3–5 Guest seats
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

/** The Боби/X rounding case: s1 = K, s2 = M, s3 = Боби, s4 = X. */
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

/**
 * Straight from `overpayBySeat`, independent of `thirdPartySettlement`: each
 * seat's forgiven amount and each sender's give-back, outside the merging
 * pair (`from` named as `into`).
 */
function othersMoney(
  relations: LoadedBillRelations,
  fromId: string,
  intoId: string,
) {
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

const PROPERTY_RUNS = 2000

describe('a merge the check allows leaves everyone else’s money as it was', () => {
  it('holds for random small bills', () => {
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
          expect(after.forgiven).toEqual(before.forgiven)
          expect(after.giveBack).toEqual(before.giveBack)
          expect(after.openOnSeat).toEqual(before.openOnSeat)
        } else {
          // Refused only for a real change to someone else's money.
          expect(moved).not.toBe(fromId)
          expect(moved).not.toBe(intoId)
          expect(after).not.toEqual(before)
        }
      }),
      {
        numRuns: PROPERTY_RUNS,
        seed: 20261205,
        examples: [[bobiRoundsForX]],
      },
    )
  })

  it('the seeded Боби/X case is refused', () => {
    expect(
      mergeMovesOthersMoney(specBill(bobiRoundsForX), context, 's2', 's1'),
    ).toBe('s4')
  })
})
