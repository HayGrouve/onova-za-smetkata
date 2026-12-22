import { describe, expect, it } from 'vitest'
import { receiptFromRead } from './receipt-read'
import type { RawReceiptLine } from './receipt-read'
import { isScanTrustworthy } from './receipt-scan-trust'

function line(over: Partial<RawReceiptLine>): RawReceiptLine {
  return {
    name: 'Ред',
    quantity: 1,
    unitPriceEur: 10,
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
    unitPriceEur: 38,
    lineTotalEur: 15.96,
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
    expect(readLine({ ...salmon, lineTotalEur: undefined })).toMatchObject({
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
    expect(readLine({ ...salmon, unitPriceEur: 3.8 })).toMatchObject({
      unitPriceCents: 1596,
      confidence: 'low',
    })
    // The paper rounds a weight: a cent off is no mistake.
    expect(readLine({ ...salmon, lineTotalEur: 15.95 })).toMatchObject({
      unitPriceCents: 1595,
      confidence: 'high',
    })
  })

  it('counts more than one kilo as one Unit too', () => {
    expect(
      readLine({ ...salmon, quantity: 1.25, lineTotalEur: 47.5 }),
    ).toMatchObject({ unitPriceCents: 4750, quantity: 1 })
  })
})

describe('a line of whole portions', () => {
  it('keeps its Units when quantity × price is the line total', () => {
    expect(
      readLine({ quantity: 3, unitPriceEur: 4.2, lineTotalEur: 12.6 }),
    ).toEqual({
      name: 'Ред',
      unitPriceCents: 420,
      quantity: 3,
      confidence: 'high',
    })
  })

  it('takes the price from the line total when the read price is the total', () => {
    expect(
      readLine({ quantity: 2, unitPriceEur: 12.6, lineTotalEur: 12.6 }),
    ).toMatchObject({ unitPriceCents: 630, quantity: 2, confidence: 'low' })
  })

  it('becomes one Unit when the total does not divide into whole cents', () => {
    expect(
      readLine({ quantity: 3, unitPriceEur: 3.33, lineTotalEur: 10 }),
    ).toEqual({
      name: 'Ред (3 бр.)',
      unitPriceCents: 1000,
      quantity: 1,
      confidence: 'low',
    })
  })
})

describe('discount and service charge', () => {
  const items = [
    line({ quantity: 2, unitPriceEur: 10, lineTotalEur: 20 }),
    line({ unitPriceEur: 20, lineTotalEur: 20 }),
  ]

  it('come off and on, so the read adds up to the printed total', () => {
    const read = receiptFromRead({
      items,
      discountEur: 4,
      serviceEur: 2,
      receiptTotalEur: 38,
    })
    expect(read).toMatchObject({ discountCents: 400, serviceCents: 200 })
    expect(isScanTrustworthy(read)).toBe(true)
  })

  it('reads a discount printed or returned below zero', () => {
    expect(
      receiptFromRead({ items, discountEur: -4, receiptTotalEur: 36 })
        .discountCents,
    ).toBe(400)
    const asLine = receiptFromRead({
      items: [...items, line({ name: 'Отстъпка 10%', unitPriceEur: -4 })],
      receiptTotalEur: 36,
    })
    expect(asLine.discountCents).toBe(400)
    expect(asLine.items).toHaveLength(2)
  })

  it('leaves out an amount the prices already include', () => {
    expect(
      receiptFromRead({ items, discountEur: 4, receiptTotalEur: 40 }),
    ).toMatchObject({ discountCents: 0, serviceCents: 0 })
  })
})

it('drops lines with no name or no price', () => {
  expect(
    receiptFromRead({
      items: [line({ name: ' ' }), line({ unitPriceEur: 0 })],
    }).items,
  ).toEqual([])
})
