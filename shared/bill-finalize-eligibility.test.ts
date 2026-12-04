import { describe, expect, it } from 'vitest'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import { getBillFinalizeEligibility } from './bill-finalize-eligibility'

describe('getBillFinalizeEligibility', () => {
  it('treats unpaid guests separately from other validation errors', () => {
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
      restaurantName: 'Механа',
      snapshot,
      participants: [{ _id: 'host' }, { _id: 'guest' }],
      hostParticipantId: 'host',
    })

    expect(result.finalizeValidationPasses).toBe(true)
    expect(result.unpaidCount).toBe(1)
    expect(result.validationErrors).toEqual([])
  })

  it('reports validation failures without unpaid guest count', () => {
    const snapshot = toBillCalculationSnapshot(
      {
        participants: [{ _id: 'host', sortOrder: 0 }],
        items: [],
        assignments: [],
        payments: [],
      },
      { hostParticipantId: 'host' },
    )

    const result = getBillFinalizeEligibility({
      restaurantName: '',
      snapshot,
      participants: [{ _id: 'host' }],
      hostParticipantId: 'host',
    })

    expect(result.finalizeValidationPasses).toBe(false)
    expect(result.unpaidCount).toBe(0)
    expect(
      result.validationErrors.some((e) => e.code === 'missing_restaurant'),
    ).toBe(true)
  })
  it('names who gets overpaid money back before the bill can close', () => {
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
      restaurantName: 'Механа',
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
      text: 'Първо върни 3,30 € на Боби и 1,50 € на Ани.',
      names: ['Боби', 'Ани'],
    })
  })
})
