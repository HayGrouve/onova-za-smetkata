import { describe, expect, it } from 'vitest'
import {
  calculateItemsSubtotalCents,
  formatEurInputValue,
} from './tip-calculations'

describe('calculateItemsSubtotalCents', () => {
  it('sums line totals', () => {
    expect(
      calculateItemsSubtotalCents([
        { id: 'a', unitPriceCents: 500, quantity: 2 },
        { id: 'b', unitPriceCents: 300, quantity: 1 },
      ]),
    ).toBe(1300)
  })
})

describe('formatEurInputValue', () => {
  it('formats cents for Bulgarian input', () => {
    expect(formatEurInputValue(1250)).toBe('12,50')
    expect(formatEurInputValue(0)).toBe('')
  })
})
