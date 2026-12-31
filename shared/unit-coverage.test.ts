import { describe, expect, it } from 'vitest'
import {
  countFreeUnits,
  itemHasEmptyUnit,
  itemHasFullUnitCoverage,
} from './unit-coverage'

describe('unit-coverage', () => {
  it('counts free Units, ignores shared duplicates, out-of-range indexes, and other items', () => {
    const item = { id: 'i1', unitPriceCents: 100, quantity: 3 }
    expect(itemHasEmptyUnit(item, [])).toBe(true)
    expect(countFreeUnits([item], [])).toBe(3)
    expect(
      countFreeUnits(
        [item],
        [
          { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
          { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
          { itemId: 'i1', participantId: 'p1', unitIndex: 7 },
          { itemId: 'other', participantId: 'p1', unitIndex: 1 },
        ],
      ),
    ).toBe(2)
    expect(
      itemHasFullUnitCoverage(item, [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p1', unitIndex: 1 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 2 },
      ]),
    ).toBe(true)
  })
})
