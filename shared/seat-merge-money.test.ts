import { describe, expect, it } from 'vitest'
import {
  mergeMovesOthersMoney,
  relationsAfterMerge,
  remapPaymentForMerge,
  senderMoney,
} from './seat-merge-money'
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
    expect(senderMoney(relations, context).get('k')?.backCents).toBe(500)
    expect(senderMoney(relations, context).get('bobi')?.backCents ?? 0).toBe(0)
    // What a merge would make of it: 5 € to Боби, nothing to K.
    const after = senderMoney(relationsAfterMerge(relations, 'm', 'k'), context)
    expect(after.get('bobi')?.backCents).toBe(500)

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
    expect(senderMoney(relations, context).get('bobi')?.backCents).toBe(500)

    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('bobi')
  })

  it('Боби’s exact cover would come up short for K’s food: refused', () => {
    const relations = bill([
      {
        participantId: 'm',
        amountCents: 1000,
        paidAt: 1,
        paidByParticipantId: 'bobi',
      },
    ])
    expect(senderMoney(relations, context).get('bobi')).toBeUndefined()
    expect(
      senderMoney(relationsAfterMerge(relations, 'm', 'k'), context).get('bobi')
        ?.shortCents,
    ).toBe(1000)

    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBe('bobi')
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
    const before = senderMoney(relations, context)
    expect(mergeMovesOthersMoney(relations, context, 'm', 'k')).toBeNull()
    const after = senderMoney(relationsAfterMerge(relations, 'm', 'k'), context)
    expect(after.get('bobi')).toEqual(before.get('bobi'))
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
