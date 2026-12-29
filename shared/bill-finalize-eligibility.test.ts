import { describe, expect, it } from 'vitest'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import { getBillFinalizeEligibility } from './bill-finalize-eligibility'

describe('getBillFinalizeEligibility', () => {
  it('counts the Guests who still owe, never the Host', () => {
    const snapshot = toBillCalculationSnapshot(
      {
        participants: [
          { _id: 'host', sortOrder: 0 },
          { _id: 'guest', sortOrder: 1 },
        ],
        items: [
          { _id: 'i1', name: 'Салата', unitPriceCents: 500, quantity: 1 },
        ],
        assignments: [{ itemId: 'i1', participantId: 'guest', unitIndex: 0 }],
        payments: [],
      },
      { hostParticipantId: 'host' },
    )

    const result = getBillFinalizeEligibility({
      snapshot,
      participants: [{ _id: 'host' }, { _id: 'guest' }],
      hostParticipantId: 'host',
    })

    expect(result.unpaidCount).toBe(1)
  })

  it('names who gets overpaid money back, for the close dialog', () => {
    const payments = [
      { participantId: 'ani', amountCents: 650, paidAt: 1 },
      {
        participantId: 'ani',
        amountCents: 330,
        paidAt: 2,
        paidByParticipantId: 'bobi',
      },
    ]
    const snapshot = toBillCalculationSnapshot(
      {
        participants: [
          { _id: 'host', sortOrder: 0 },
          { _id: 'ani', sortOrder: 1 },
          { _id: 'bobi', sortOrder: 2 },
        ],
        items: [
          { _id: 'i1', name: 'Салата', unitPriceCents: 500, quantity: 1 },
          { _id: 'i2', name: 'Бира', unitPriceCents: 300, quantity: 1 },
        ],
        assignments: [
          { itemId: 'i1', participantId: 'ani', unitIndex: 0 },
          { itemId: 'i2', participantId: 'bobi', unitIndex: 0 },
        ],
        payments,
      },
      { hostParticipantId: 'host' },
    )

    const result = getBillFinalizeEligibility({
      snapshot,
      participants: [
        { _id: 'host', name: 'Аз' },
        { _id: 'ani', name: 'Ани' },
        { _id: 'bobi', name: 'Боби' },
      ],
      hostParticipantId: 'host',
      payments,
      formatAmount: (cents) =>
        `${(cents / 100).toFixed(2).replace('.', ',')} €`,
    })

    // Ани owes 5,00 and got 9,80: Боби's 3,30 is newest, then 1,50 of hers.
    expect(result.giveBack).toEqual({
      text: '3,30 € на Боби, 1,50 € на Ани',
      names: ['Боби', 'Ани'],
    })
  })
})
