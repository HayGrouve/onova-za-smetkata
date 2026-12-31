import { describe, expect, it } from 'vitest'
import {
  parseBillMetadataPatch,
  parseExtraInputToCents,
  validateBillMetadataField,
} from './bill-metadata-schema'
import { RESTAURANT_NAME_MAX } from './validation/constants'

describe('bill-metadata-schema', () => {
  it('parses tip/extra inputs and validates save-gate fields', () => {
    expect(parseExtraInputToCents('')).toEqual({ ok: true, cents: 0 })
    expect(parseExtraInputToCents('12,50')).toEqual({ ok: true, cents: 1250 })
    expect(parseExtraInputToCents('abc').ok).toBe(false)

    expect(validateBillMetadataField('tip', 'abc').ok).toBe(false)
    expect(validateBillMetadataField('tip', '3,00')).toEqual({
      ok: true,
      patch: { tipCents: 300 },
    })
  })

  it('validates partial bill metadata patches (trim, length, blank note, negative tip, date bounds)', () => {
    expect(parseBillMetadataPatch({ restaurantName: '  Механа  ' })).toEqual({
      success: true,
      data: { restaurantName: 'Механа' },
    })
    expect(parseBillMetadataPatch({ restaurantName: '' }).success).toBe(true)
    expect(parseBillMetadataPatch({ note: '   ' })).toEqual({
      success: true,
      data: { note: undefined },
    })
    expect(
      parseBillMetadataPatch({
        restaurantName: 'x'.repeat(RESTAURANT_NAME_MAX + 1),
      }).success,
    ).toBe(false)
    expect(parseBillMetadataPatch({ tipCents: -1 }).success).toBe(false)
    expect(parseBillMetadataPatch({ date: Date.UTC(1999, 0, 1) }).success).toBe(
      false,
    )
  })
})
