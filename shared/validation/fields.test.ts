import { describe, expect, it } from 'vitest'
import {
  BILL_DATE_MIN_MS,
  PERSON_NAME_MAX,
  RESTAURANT_NAME_MAX,
} from './constants'
import {
  billDateSchema,
  deviceIdSchema,
  groupNameSchema,
  itemNameSchema,
  nonNegativeCentsSchema,
  optionalNoteSchema,
  personNameSchema,
  positiveCentsSchema,
  quantityInputSchema,
  restaurantNameSchema,
} from './fields'

describe('validation/fields', () => {
  it('validates names, notes, quantities, cents, dates, and device ids', () => {
    expect(personNameSchema.safeParse('  Иван ').success).toBe(true)
    expect(personNameSchema.safeParse('  ').success).toBe(false)
    expect(
      personNameSchema.safeParse('x'.repeat(PERSON_NAME_MAX + 1)).success,
    ).toBe(false)

    expect(restaurantNameSchema().safeParse('').success).toBe(true)
    expect(restaurantNameSchema({ required: true }).safeParse('').success).toBe(
      false,
    )
    expect(
      restaurantNameSchema().safeParse('x'.repeat(RESTAURANT_NAME_MAX + 1))
        .success,
    ).toBe(false)
    expect(groupNameSchema().safeParse('').success).toBe(false)
    expect(groupNameSchema().safeParse('Работа').success).toBe(true)

    expect(optionalNoteSchema().safeParse('   ')).toEqual({
      success: true,
      data: undefined,
    })
    expect(optionalNoteSchema().safeParse('  бележка  ')).toEqual({
      success: true,
      data: 'бележка',
    })

    expect(quantityInputSchema.safeParse('3')).toEqual({
      success: true,
      data: 3,
    })
    for (const bad of ['0', '2.5', '2,5', '3abc', '1e2', '0x3']) {
      expect(quantityInputSchema.safeParse(bad).success).toBe(false)
    }

    expect(nonNegativeCentsSchema().safeParse(0).success).toBe(true)
    expect(nonNegativeCentsSchema().safeParse(-1).success).toBe(false)
    expect(positiveCentsSchema().safeParse(0).success).toBe(false)
    expect(positiveCentsSchema().safeParse(100).success).toBe(true)

    expect(billDateSchema.safeParse(Date.UTC(2024, 5, 1)).success).toBe(true)
    expect(billDateSchema.safeParse(BILL_DATE_MIN_MS - 1).success).toBe(false)

    expect(deviceIdSchema.safeParse(undefined)).toEqual({
      success: true,
      data: undefined,
    })
    expect(deviceIdSchema.safeParse('  device-1  ')).toEqual({
      success: true,
      data: 'device-1',
    })
  })

  it('refuses invisible-only names across all entities while allowing joined emoji', () => {
    for (const name of [
      '\u200b',
      '\u200e\u200f',
      '\u202e',
      '\u2060',
      '\u00ad',
      '\u3164',
      '\ufeff\u200b',
      '\u0085',
    ]) {
      expect(personNameSchema.safeParse(name).success).toBe(false)
      expect(itemNameSchema.safeParse(name).success).toBe(false)
      expect(groupNameSchema().safeParse(name).success).toBe(false)
      expect(
        restaurantNameSchema({ required: true }).safeParse(name).success,
      ).toBe(false)
    }
    expect(personNameSchema.safeParse('Мама 👩\u200d👧').success).toBe(true)
  })
})
