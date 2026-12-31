import { describe, expect, it } from 'vitest'
import { receiptFromRead } from './receipt-read'
import type { RawReceiptLine } from './receipt-read'
import { isScanTrustworthy } from './receipt-scan-trust'

function line(over: Partial<RawReceiptLine>): RawReceiptLine {
  return {
    name: 'Ред',
    quantity: 1,
    unitPrice: 10,
    confidence: 'high',
    ...over,
  }
}

const readLine = (over: Partial<RawReceiptLine>) =>
  receiptFromRead({ items: [line(over)] }).items[0]

describe('receipt-read', () => {
  it('turns fractional weighed lines into one Unit with weight in the name and cent rounding tolerance', () => {
    const salmon = {
      name: 'Сьомга',
      quantity: 0.42,
      quantityUnit: 'кг',
      unitPrice: 38,
      lineTotal: 15.96,
    }
    expect(readLine(salmon)).toEqual({
      name: 'Сьомга 0,420 кг',
      unitPriceCents: 1596,
      quantity: 1,
      confidence: 'high',
    })
    expect(readLine({ ...salmon, lineTotal: undefined })).toMatchObject({
      unitPriceCents: 1596,
      quantity: 1,
    })
    expect(readLine({ ...salmon, quantityUnit: undefined }).name).toBe('Сьомга')
    expect(readLine({ ...salmon, name: 'Сьомга 0,420 кг' }).name).toBe(
      'Сьомга 0,420 кг',
    )
    expect(readLine({ ...salmon, lineTotal: 15.95 })).toMatchObject({
      unitPriceCents: 1595,
      confidence: 'high',
    })
    expect(readLine({ ...salmon, unitPrice: 3.8 })).toMatchObject({
      unitPriceCents: 1596,
      confidence: 'low',
    })
    expect(
      readLine({ ...salmon, quantity: 1.25, lineTotal: 47.5 }),
    ).toMatchObject({ unitPriceCents: 4750, quantity: 1 })
  })

  it('treats explicit weight or volume units as one Unit across pricing bases', () => {
    const cases: Array<[number, string, number, number, string]> = [
      [200, 'г', 0.05, 10, 'Ред 200 г'], // per gram
      [150, 'гр.', 38, 5.7, 'Ред 150 гр'], // per kilo
      [250, 'g', 4, 10, 'Ред 250 g'], // per 100 g
      [330, 'мл', 3.5, 3.5, 'Ред 330 мл'], // per portion
      [2, 'кг', 9.9, 19.8, 'Ред 2 кг'],
      [0.5, 'л', 18, 9, 'Ред 0,500 л'],
      [75, 'cl', 24, 24, 'Ред 75 cl'],
    ]
    for (const [quantity, quantityUnit, unitPrice, total, name] of cases) {
      expect(
        readLine({ quantity, quantityUnit, unitPrice, lineTotal: total }),
      ).toEqual({
        name,
        unitPriceCents: Math.round(total * 100),
        quantity: 1,
        confidence: 'high',
      })
    }

    // Mismatch and missing total ask for a check
    expect(
      readLine({
        quantity: 350,
        quantityUnit: 'г',
        unitPrice: 0.03,
        lineTotal: 7,
      }),
    ).toEqual({
      name: 'Ред 350 г',
      unitPriceCents: 700,
      quantity: 1,
      confidence: 'low',
    })
    expect(
      readLine({ quantity: 200, quantityUnit: 'г', unitPrice: 0.05 }),
    ).toMatchObject({ unitPriceCents: 1000, confidence: 'low' })
    expect(
      readLine({
        name: 'Сьомга 200г',
        quantity: 200,
        quantityUnit: 'г',
        unitPrice: 0.05,
        lineTotal: 10,
      }).name,
    ).toBe('Сьомга 200г')
  })

  it('recognizes weights matching a size in the dish name without confusing them with portions', () => {
    for (const [name, quantity, price, total] of [
      ['Сирене 200 г', 200, 0.05, 10],
      ['Риба 1,5 кг', 1.5, 20, 30],
      ['Вино 750 мл', 750, 18, 18],
    ] as const) {
      expect(
        readLine({ name, quantity, unitPrice: price, lineTotal: total }),
      ).toEqual({
        name,
        unitPriceCents: total * 100,
        quantity: 1,
        confidence: 'low',
      })
    }

    // Partial match or count stays portions
    expect(
      readLine({
        name: 'Кола 330 мл',
        quantity: 30,
        unitPrice: 2,
        lineTotal: 60,
      }),
    ).toMatchObject({ quantity: 30 })
    expect(
      readLine({
        name: 'Водка 4 cl',
        quantity: 4,
        unitPrice: 3,
        lineTotal: 12,
      }),
    ).toEqual({
      name: 'Водка 4 cl',
      unitPriceCents: 300,
      quantity: 4,
      confidence: 'high',
    })
  })

  it('reads portion units copied off dish names as portions for review while keeping true weights as one Unit', () => {
    // Small counts or rounds of drinks with unit copied from name -> portions, low confidence
    for (const [name, quantity, quantityUnit, unitPrice] of [
      ['Кола 330 мл', 2, 'мл', 3.5],
      ['Кола 0,5 л', 2, 'л', 3],
      ['Водка 4 cl', 4, 'cl', 3],
      ['Кола 330 мл', 12, 'мл', 3.5],
      ['Хлебче 80 гр.', 24, 'гр.', 0.6],
    ] as const) {
      const total = Math.round(quantity * unitPrice * 100)
      expect(
        readLine({
          name,
          quantity,
          quantityUnit,
          unitPrice,
          lineTotal: total / 100,
        }),
      ).toEqual({
        name,
        unitPriceCents: total / quantity,
        quantity,
        confidence: 'low',
      })
    }

    // True weights beside another size or explicit weight stay 1 Unit
    expect(
      readLine({
        name: 'Сьомга 200 г',
        quantity: 250,
        quantityUnit: 'г',
        unitPrice: 38,
        lineTotal: 9.5,
      }),
    ).toMatchObject({ quantity: 1, unitPriceCents: 950 })
    expect(
      readLine({
        name: 'Картофи 2 кг',
        quantity: 2,
        quantityUnit: 'кг',
        unitPrice: 3,
        lineTotal: 6,
      }),
    ).toMatchObject({ quantity: 1 })
    expect(
      readLine({ quantity: 3, quantityUnit: 'бр', unitPrice: 2, lineTotal: 6 }),
    ).toMatchObject({ quantity: 3, unitPriceCents: 200 })
  })

  it('reconciles whole-portion totals and collapses indivisible splits to one Unit', () => {
    expect(readLine({ quantity: 3, unitPrice: 4.2, lineTotal: 12.6 })).toEqual({
      name: 'Ред',
      unitPriceCents: 420,
      quantity: 3,
      confidence: 'high',
    })
    expect(
      readLine({ quantity: 2, unitPrice: 12.6, lineTotal: 12.6 }),
    ).toMatchObject({ unitPriceCents: 630, quantity: 2, confidence: 'low' })
    expect(readLine({ quantity: 3, unitPrice: 3.33, lineTotal: 10 })).toEqual({
      name: 'Ред (3 бр.)',
      unitPriceCents: 1000,
      quantity: 1,
      confidence: 'low',
    })
  })

  it('extracts discount and service charge, ignores already-included ones, and drops blank lines', () => {
    const items = [
      line({ quantity: 2, unitPrice: 10, lineTotal: 20 }),
      line({ unitPrice: 20, lineTotal: 20 }),
    ]
    const read = receiptFromRead({
      items,
      discount: 4,
      service: 2,
      receiptTotal: 38,
    })
    expect(read).toMatchObject({ discountCents: 400, serviceCents: 200 })
    expect(isScanTrustworthy(read)).toBe(true)

    expect(
      receiptFromRead({ items, discount: -4, receiptTotal: 36 }).discountCents,
    ).toBe(400)
    const asLine = receiptFromRead({
      items: [...items, line({ name: 'Отстъпка 10%', unitPrice: -4 })],
      receiptTotal: 36,
    })
    expect(asLine.discountCents).toBe(400)
    expect(asLine.items).toHaveLength(2)

    expect(
      receiptFromRead({ items, discount: 4, receiptTotal: 40 }),
    ).toMatchObject({ discountCents: 0, serviceCents: 0 })

    expect(
      receiptFromRead({
        items: [line({ name: ' ' }), line({ unitPrice: 0 })],
      }).items,
    ).toEqual([])
  })
})
