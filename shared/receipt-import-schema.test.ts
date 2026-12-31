import { describe, expect, it } from 'vitest'
import {
  validateReceiptImportItems,
  validateReceiptImportRow,
  validateReceiptImportSelection,
} from './receipt-import-schema'

const validRow = { name: 'Салата', priceInput: '12,50', quantityInput: '2' }

describe('receipt-import-schema', () => {
  it('validates individual rows, selections (ignoring unchecked), and indexed batches', () => {
    expect(validateReceiptImportRow(validRow)).toEqual({
      ok: true,
      data: { name: 'Салата', unitPriceCents: 1250, quantity: 2 },
    })
    expect(
      validateReceiptImportRow({ ...validRow, priceInput: '0,00' }).ok,
    ).toBe(true)

    const bad = validateReceiptImportRow({
      name: '  ',
      priceInput: 'abc',
      quantityInput: '0',
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.fieldErrors.name).toBeTruthy()
      expect(bad.fieldErrors.price).toBeTruthy()
      expect(bad.fieldErrors.quantity).toBeTruthy()
    }

    // Selection ignores unchecked invalid rows and reports errors per checked index
    expect(
      validateReceiptImportSelection([
        { checked: false, ...validRow, name: '' },
        { checked: true, ...validRow },
      ]),
    ).toMatchObject({ ok: true, checkedIndexes: [1] })
    const badSel = validateReceiptImportSelection([
      { checked: true, ...validRow, name: '' },
      { checked: true, ...validRow },
    ])
    expect(badSel.ok).toBe(false)
    if (!badSel.ok) {
      expect(badSel.rowErrors[0].name).toBeTruthy()
      expect(badSel.rowErrors[1]).toBeUndefined()
    }

    // Batch validation reports 1-based row index
    const badBatch = validateReceiptImportItems([
      { name: 'Ок', unitPriceCents: 100, quantity: 1 },
      { name: '', unitPriceCents: 100, quantity: 1 },
    ])
    expect(badBatch.ok).toBe(false)
    if (!badBatch.ok) {
      expect(badBatch.index).toBe(1)
      expect(badBatch.message).toContain('Ред 2:')
    }
  })
})
