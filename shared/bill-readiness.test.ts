import { describe, expect, it } from 'vitest'
import {
  hasPricedItems,
  isAllocationReady,
  isPreparedBill,
  isPreparedBillFromParticipants,
} from './bill-readiness'

describe('bill-readiness', () => {
  it('asks for priced items and full unit coverage, and for no restaurant name', () => {
    const priced = { id: 'i1', unitPriceCents: 500, quantity: 1 }
    const free = { id: 'i2', unitPriceCents: 0, quantity: 1 }
    const a1 = { itemId: 'i1', participantId: 'g1', unitIndex: 0 }

    expect(hasPricedItems([free])).toBe(false)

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
        items: [priced],
        assignments: [a1],
      }),
    ).toBe(true)
    expect(
      isPreparedBill({
        items: [free],
        assignments: [{ itemId: 'i2', participantId: 'g1', unitIndex: 0 }],
      }),
    ).toBe(false)
    // Host-only bill without Guest seats is still prepared
    expect(
      isPreparedBillFromParticipants({
        participants: [{ id: 'host', sortOrder: 0 }],
        items: [priced],
        assignments: [{ ...a1, participantId: 'host' }],
        hostParticipantId: 'host',
      }),
    ).toBe(true)
  })
})
