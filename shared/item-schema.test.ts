import { describe, expect, it } from 'vitest'
import {
  parseItemPriceInput,
  validateItemAddArgs,
  validateItemAddForm,
  validateItemUpdatePatch,
} from './item-schema'
import { PAYMENT_NOTE_MAX } from './validation/constants'

describe('item-schema', () => {
  it('validates price inputs, add forms, server args, and partial update patches', () => {
    expect(parseItemPriceInput('12,50')).toEqual({ ok: true, cents: 1250 })
    expect(parseItemPriceInput('0,00')).toEqual({ ok: true, cents: 0 })
    expect(parseItemPriceInput('abc').ok).toBe(false)

    expect(
      validateItemAddForm({
        name: '  Салата  ',
        priceInput: '12,50',
        quantityInput: '2',
      }),
    ).toEqual({
      ok: true,
      data: { name: 'Салата', unitPriceCents: 1250, quantity: 2 },
    })
    const badForm = validateItemAddForm({
      name: '',
      priceInput: 'abc',
      quantityInput: '0',
      note: 'x'.repeat(PAYMENT_NOTE_MAX + 1),
    })
    expect(badForm.ok).toBe(false)
    if (!badForm.ok) {
      expect(badForm.fieldErrors.name).toBeTruthy()
      expect(badForm.fieldErrors.price).toBeTruthy()
      expect(badForm.fieldErrors.quantity).toBeTruthy()
    }

    expect(validateItemAddArgs({ name: 'Вода', unitPriceCents: 200 })).toEqual({
      ok: true,
      data: { name: 'Вода', unitPriceCents: 200, quantity: 1 },
    })
    expect(validateItemAddArgs({ name: 'Вода', unitPriceCents: -1 }).ok).toBe(
      false,
    )

    expect(
      validateItemUpdatePatch({ name: '  Ново  ', quantity: '3', note: '   ' }),
    ).toEqual({
      ok: true,
      data: { name: 'Ново', quantity: 3, note: undefined },
    })
    expect(validateItemUpdatePatch({ unitPriceCents: -5 }).ok).toBe(false)
  })
})
