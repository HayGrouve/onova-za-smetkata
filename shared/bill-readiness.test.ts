import { describe, expect, it } from 'vitest'
import {
  hasPricedItems,
  isAllocationReady,
  isBillDetailsStepReady,
  isPreparedBill,
  isPreparedBillFromParticipants,
  isRestaurantReady,
} from './bill-readiness'

describe('bill-readiness', () => {
  it('enforces restaurant, priced items, and full unit coverage across step and prepared predicates', () => {
    const priced = { id: 'i1', unitPriceCents: 500, quantity: 1 }
    const free = { id: 'i2', unitPriceCents: 0, quantity: 1 }
    const a1 = { itemId: 'i1', participantId: 'g1', unitIndex: 0 }

    expect(isRestaurantReady('')).toBe(false)
    expect(isRestaurantReady('  Механа  ')).toBe(true)
    expect(hasPricedItems([free])).toBe(false)
    expect(
      isBillDetailsStepReady({ restaurantName: 'Механа', items: [priced] }),
    ).toBe(true)
    expect(
      isBillDetailsStepReady({ restaurantName: ' ', items: [priced] }),
    ).toBe(false)

    expect(isAllocationReady({ items: [priced], assignments: [a1] })).toBe(true)
    expect(isAllocationReady({ items: [priced], assignments: [] })).toBe(false)
    expect(
      isAllocationReady({
        items: [free],
        assignments: [{ itemId: 'i2', participantId: 'g1', unitIndex: 0 }],
      }),
    ).toBe(false)

    expect(
      isPreparedBill({
        restaurantName: 'Механа',
        items: [priced],
        assignments: [a1],
      }),
    ).toBe(true)
    expect(
      isPreparedBill({
        restaurantName: 'Механа',
        items: [free],
        assignments: [{ itemId: 'i2', participantId: 'g1', unitIndex: 0 }],
      }),
    ).toBe(false)
    // Host-only bill without Guest seats is still prepared
    expect(
      isPreparedBillFromParticipants({
        restaurantName: 'Механа',
        participants: [{ id: 'host', sortOrder: 0 }],
        items: [priced],
        assignments: [{ ...a1, participantId: 'host' }],
        hostParticipantId: 'host',
      }),
    ).toBe(true)
  })
})
