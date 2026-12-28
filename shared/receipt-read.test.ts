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

describe('a line sold by weight', () => {
  const salmon = {
    name: 'Сьомга',
    quantity: 0.42,
    quantityUnit: 'кг',
    unitPrice: 38,
    lineTotal: 15.96,
  }

  it('is one Unit for what the receipt charges, the weight in its name', () => {
    expect(readLine(salmon)).toEqual({
      name: 'Сьомга 0,420 кг',
      unitPriceCents: 1596,
      quantity: 1,
      confidence: 'high',
    })
  })

  it('works the price out when the line total was not read', () => {
    expect(readLine({ ...salmon, lineTotal: undefined })).toMatchObject({
      unitPriceCents: 1596,
      quantity: 1,
    })
  })

  it('names no weight without a printed unit, nor one the name already has', () => {
    expect(readLine({ ...salmon, quantityUnit: undefined }).name).toBe('Сьомга')
    expect(readLine({ ...salmon, name: 'Сьомга 0,420 кг' }).name).toBe(
      'Сьомга 0,420 кг',
    )
  })

  it('takes the printed total but asks for a check when the numbers disagree', () => {
    expect(readLine({ ...salmon, unitPrice: 3.8 })).toMatchObject({
      unitPriceCents: 1596,
      confidence: 'low',
    })
    // The paper rounds a weight: a cent off is no mistake.
    expect(readLine({ ...salmon, lineTotal: 15.95 })).toMatchObject({
      unitPriceCents: 1595,
      confidence: 'high',
    })
  })

  it('counts more than one kilo as one Unit too', () => {
    expect(
      readLine({ ...salmon, quantity: 1.25, lineTotal: 47.5 }),
    ).toMatchObject({ unitPriceCents: 4750, quantity: 1 })
  })
})

describe('any weight or volume is one Unit', () => {
  it.each([
    // quantity, unit, price, line total, the name it gets
    [200, 'г', 0.05, 10, 'Ред 200 г'],
    [350, 'гр', 0.02, 7, 'Ред 350 гр'],
    [150, 'гр.', 38, 5.7, 'Ред 150 гр'], // priced per kilo
    [250, 'g', 4, 10, 'Ред 250 g'], // priced per 100 g
    [330, 'мл', 3.5, 3.5, 'Ред 330 мл'], // the price of the portion
    [62.5, 'г', 0.04, 2.5, 'Ред 62,5 г'],
    [2, 'кг', 9.9, 19.8, 'Ред 2 кг'],
    [1.5, 'кг', 12, 18, 'Ред 1,500 кг'],
    [1, 'л', 18, 18, 'Ред 1 л'],
    [0.5, 'л', 18, 9, 'Ред 0,500 л'],
    [75, 'cl', 24, 24, 'Ред 75 cl'],
  ])('%s %s × %s = %s', (quantity, quantityUnit, unitPrice, total, name) => {
    expect(
      readLine({ quantity, quantityUnit, unitPrice, lineTotal: total }),
    ).toEqual({
      name,
      unitPriceCents: Math.round(total * 100),
      quantity: 1,
      confidence: 'high',
    })
  })

  it('asks for a check when the numbers do not meet', () => {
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
  })

  it('without a line total takes the likelier price, for a check in grams', () => {
    const grams = { quantity: 200, quantityUnit: 'г' }
    expect(readLine({ ...grams, unitPrice: 0.05 })).toMatchObject({
      unitPriceCents: 1000,
      confidence: 'low',
    })
    expect(readLine({ ...grams, unitPrice: 8 })).toMatchObject({
      unitPriceCents: 800,
      confidence: 'low',
    })
  })

  it('does not repeat a weight the name already has', () => {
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

  it.each([
    ['Сирене 200 г', 200, 0.05, 10],
    ['Кашкавал пане 150гр.', 150, 0.04, 6],
    ['Риба 1,5 кг', 1.5, 20, 30],
    ['Вино 750 мл', 750, 18, 18],
  ])(
    '„%s“ × %s with no unit is that weight',
    (name, quantity, price, total) => {
      const read = { name, quantity, unitPrice: price }
      const oneUnit = { name, unitPriceCents: total * 100, quantity: 1 }
      expect(readLine({ ...read, lineTotal: total })).toEqual({
        ...oneUnit,
        confidence: 'low',
      })
      expect(readLine(read)).toEqual({ ...oneUnit, confidence: 'low' })
    },
  )

  it('takes only the very number for a weight, not part of it nor another', () => {
    const portions = (name: string, quantity: number) =>
      readLine({ name, quantity, unitPrice: 2, lineTotal: 2 * quantity })
    expect(portions('Кола 330 мл', 30)).toMatchObject({ quantity: 30 })
    expect(portions('Бира 0,5 л', 5)).toMatchObject({ quantity: 5 })
    expect(portions('Кюфте 2 броя', 2)).toMatchObject({ quantity: 2 })
    expect(portions('Кола 1 л', 1)).toMatchObject({ confidence: 'high' })
  })

  it.each(['мл', 'г', 'гр.'])(
    'a few „%s“ are portions: the unit is off the name',
    (quantityUnit) => {
      expect(
        readLine({
          name: 'Кола 330 мл',
          quantity: 2,
          quantityUnit,
          unitPrice: 3.5,
          lineTotal: 7,
        }),
      ).toEqual({
        name: 'Кола 330 мл',
        unitPriceCents: 350,
        quantity: 2,
        confidence: 'low',
      })
    },
  )

  it.each([
    ['Водка 4 cl', 4, 3],
    ['Ракия 2 cl', 2, 1.5],
    ['Кола 2 л', 2, 4],
    ['Мляко 3 г', 3, 1],
  ])('„%s“ × %s with no unit is a count', (name, quantity, price) => {
    const read = { name, quantity, unitPrice: price }
    const counted = { name, unitPriceCents: price * 100, quantity }
    expect(readLine({ ...read, lineTotal: price * quantity })).toEqual({
      ...counted,
      confidence: 'high',
    })
    expect(readLine(read)).toMatchObject(counted)
  })

  it.each([
    ['Кола 0,5 л', 2, 'л', 3],
    ['Водка 4 cl', 2, 'cl', 3],
    ['Водка 4 cl', 4, 'cl', 3],
  ])(
    '„%s“ × %s „%s“ is portions, for a check',
    (name, quantity, unit, price) => {
      expect(
        readLine({
          name,
          quantity,
          quantityUnit: unit,
          unitPrice: price,
          lineTotal: price * quantity,
        }),
      ).toEqual({
        name,
        unitPriceCents: price * 100,
        quantity,
        confidence: 'low',
      })
    },
  )

  it.each([
    ['Кола 330 мл', 12, 'мл', 3.5],
    ['Кола 330 мл', 12, 'г', 3.5],
    ['Хлебче 80 гр.', 24, 'гр.', 0.6],
    ['Бира 500 мл', 10, 'мл', 4.2],
  ])(
    'a round of „%s“ × %s „%s“ is portions too',
    (name, quantity, quantityUnit, unitPrice) => {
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
    },
  )

  it('grams beside another size stay a weight by their price or total', () => {
    const grams = (unitPrice: number, lineTotal?: number) =>
      readLine({
        name: 'Сьомга 200 г',
        quantity: 250,
        quantityUnit: 'г',
        unitPrice,
        lineTotal,
      })
    // Priced per gram, per kilo, per portion, and with no total to go by.
    expect(grams(0.05, 12.5)).toMatchObject({ quantity: 1 })
    expect(grams(38, 9.5)).toMatchObject({ quantity: 1, unitPriceCents: 950 })
    expect(grams(12, 12)).toMatchObject({ quantity: 1, unitPriceCents: 1200 })
    expect(grams(12)).toMatchObject({ quantity: 1, unitPriceCents: 1200 })
  })

  it('a whole weight stays a weight beside its own size or another price', () => {
    const weighed = (name: string, quantityUnit: string, total: number) =>
      readLine({
        name,
        quantity: 2,
        quantityUnit,
        unitPrice: 3,
        lineTotal: total,
      })
    expect(weighed('Картофи 2 кг', 'кг', 6)).toMatchObject({ quantity: 1 })
    expect(weighed('Наливно вино', 'л', 6)).toMatchObject({ quantity: 1 })
    expect(weighed('Вино 4 cl', 'cl', 3)).toMatchObject({
      unitPriceCents: 300,
      quantity: 1,
    })
  })

  it('leaves portions alone, whatever their unit is called', () => {
    expect(
      readLine({
        quantity: 3,
        quantityUnit: 'бр',
        unitPrice: 2,
        lineTotal: 6,
      }),
    ).toMatchObject({ quantity: 3, unitPriceCents: 200 })
  })
})

describe('a line of whole portions', () => {
  it('keeps its Units when quantity × price is the line total', () => {
    expect(readLine({ quantity: 3, unitPrice: 4.2, lineTotal: 12.6 })).toEqual({
      name: 'Ред',
      unitPriceCents: 420,
      quantity: 3,
      confidence: 'high',
    })
  })

  it('takes the price from the line total when the read price is the total', () => {
    expect(
      readLine({ quantity: 2, unitPrice: 12.6, lineTotal: 12.6 }),
    ).toMatchObject({ unitPriceCents: 630, quantity: 2, confidence: 'low' })
  })

  it('becomes one Unit when the total does not divide into whole cents', () => {
    expect(readLine({ quantity: 3, unitPrice: 3.33, lineTotal: 10 })).toEqual({
      name: 'Ред (3 бр.)',
      unitPriceCents: 1000,
      quantity: 1,
      confidence: 'low',
    })
  })
})

describe('discount and service charge', () => {
  const items = [
    line({ quantity: 2, unitPrice: 10, lineTotal: 20 }),
    line({ unitPrice: 20, lineTotal: 20 }),
  ]

  it('come off and on, so the read adds up to the printed total', () => {
    const read = receiptFromRead({
      items,
      discount: 4,
      service: 2,
      receiptTotal: 38,
    })
    expect(read).toMatchObject({ discountCents: 400, serviceCents: 200 })
    expect(isScanTrustworthy(read)).toBe(true)
  })

  it('reads a discount printed or returned below zero', () => {
    expect(
      receiptFromRead({ items, discount: -4, receiptTotal: 36 }).discountCents,
    ).toBe(400)
    const asLine = receiptFromRead({
      items: [...items, line({ name: 'Отстъпка 10%', unitPrice: -4 })],
      receiptTotal: 36,
    })
    expect(asLine.discountCents).toBe(400)
    expect(asLine.items).toHaveLength(2)
  })

  it('leaves out an amount the prices already include', () => {
    expect(
      receiptFromRead({ items, discount: 4, receiptTotal: 40 }),
    ).toMatchObject({ discountCents: 0, serviceCents: 0 })
  })
})

it('drops lines with no name or no price', () => {
  expect(
    receiptFromRead({
      items: [line({ name: ' ' }), line({ unitPrice: 0 })],
    }).items,
  ).toEqual([])
})
