import { describe, expect, it } from 'vitest'
import {
  assertNonNegativeIntCents,
  assertPositiveIntCents,
  assertPositiveQuantity,
} from './money'

describe('money validators', () => {
  it('accepts valid integer cents/quantities and rejects negative, zero-positive, or fractional values', () => {
    expect(assertNonNegativeIntCents(0)).toBe(0)
    expect(assertPositiveIntCents(100)).toBe(100)
    expect(assertPositiveQuantity(1)).toBe(1)

    expect(() => assertNonNegativeIntCents(-1)).toThrow()
    expect(() => assertNonNegativeIntCents(1.5)).toThrow()
    expect(() => assertPositiveIntCents(0)).toThrow()
    expect(() => assertPositiveQuantity(0)).toThrow()
    expect(() => assertPositiveQuantity(1.2)).toThrow()
  })
})
