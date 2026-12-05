import { describe, expect, it } from 'vitest'
import {
  mergeMovesOthersMoney,
  relationsAfterMerge,
  remapPaymentForMerge,
  giveBackBySender,
} from './seat-merge-money'
import { calculateBillTotals } from './bill-calculations'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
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
