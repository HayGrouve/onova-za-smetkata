import { describe, expect, it } from 'vitest'
import { billTotalCents } from './bill-calculations'
import { parseQuickBill, summarizeQuickBill } from './quick-bill'
import {
  leftBehindByMove,
  movedContentKey,
  quickBillFromBill,
} from './quick-bill-from-bill'
import type { MovableBill } from './quick-bill-from-bill'

const NOW = 1_800_000_000_000

function draft(overrides: Partial<MovableBill['bill']> = {}): MovableBill {
  return {
    bill: { restaurantName: 'Чучура', date: NOW - 1000, ...overrides },
    participants: [{ _id: 'p1', name: 'Цвети', sortOrder: 0 }],
    items: [
      {
        _id: 'i2',
        name: 'Бира',
        unitPriceCents: 333,
        quantity: 3,
        sortOrder: 1,
        receiptId: 'r1',
      },
      {
        _id: 'i1',
        name: 'Шопска',
        unitPriceCents: 750,
        quantity: 1,
        sortOrder: 0,
        receiptId: 'r1',
      },
    ],
    receipts: [],
  }
}

describe('quickBillFromBill', () => {
  it('carries lines, extras, name and date, and the same total for a percent or a typed tip', () => {
    const extras = { discountCents: 149, serviceCents: 80 }
    // 10 % of 16,00 € is a percent; 2,37 € is none.
    for (const [tipCents, percent, kept] of [
      [160, 10, undefined],
      [237, 0, 237],
      [0, 0, undefined],
    ] as const) {
      const from = draft({ ...extras, tipCents })
      const quick = quickBillFromBill({
        ...from,
        receipts: [{ _id: 'r1', importedAt: 1, receiptTotalCents: 1680 }],
        now: NOW,
      })
      expect(quick.lines.map((line) => line.name)).toEqual(['Шопска', 'Бира'])
      expect(quick).toMatchObject({
        restaurantName: 'Чучура',
        createdAt: NOW - 1000,
        updatedAt: NOW,
        receiptTotalCents: 1680,
        tipPercent: percent,
        ...extras,
      })
      expect(quick.tipCents).toBe(kept)
      const summary = summarizeQuickBill(quick)
      expect(summary.totalCents).toBe(
        billTotalCents(1749, { ...extras, tipCents }),
      )
      expect(summary.receiptMismatch).toBeNull()
      // The phone must be able to read back what it writes.
      expect(parseQuickBill(JSON.parse(JSON.stringify(quick)))).toEqual(quick)
    }
  })

  it('seats the people already on the draft, and four unnamed when there is only the Host', () => {
    const alone = quickBillFromBill({ ...draft(), now: NOW })
    expect(alone.seats.map((seat) => seat.name)).toEqual(['', '', '', ''])
    const people = Array.from({ length: 22 }, (_, i) => ({
      _id: `p${i}`,
      name: `Гост ${i}`,
      sortOrder: i,
    }))
    const many = { ...draft(), participants: people }
    expect(quickBillFromBill({ ...many, now: NOW }).seats).toHaveLength(20)
    expect(leftBehindByMove({ ...many, assignments: [] }).seats).toBe(2)
  })

  it('drops the stand-in name and says what has no place', () => {
    const from = draft({
      restaurantName: 'Сметка 31.12',
      restaurantNameIsDefault: true,
      note: 'Рожден ден',
    })
    from.items[0].note = 'без лук'
    const receipts = [
      { _id: 'r1', importedAt: 1, foreign: { currency: 'BGN', perEur: 1.9 } },
    ]
    expect(
      quickBillFromBill({ ...from, receipts, now: NOW }).restaurantName,
    ).toBe('')
    expect(leftBehindByMove({ ...from, receipts, assignments: [{}] })).toEqual({
      photos: 1,
      note: true,
      lineNotes: true,
      claims: true,
      rate: true,
      seats: 0,
    })
  })
})

describe('movedContentKey', () => {
  it('is the same whatever order rows come in, and not once anything copied changes', () => {
    const from = draft({ tipCents: 100 })
    const key = movedContentKey(from)
    expect(movedContentKey({ ...from, items: [...from.items].reverse() })).toBe(
      key,
    )
    for (const changed of [
      draft({ tipCents: 101 }),
      draft({ tipCents: 100, restaurantName: 'Друга' }),
      { ...from, items: from.items.slice(1) },
      { ...from, receipts: [{ _id: 'r2' }] },
      {
        ...from,
        participants: [{ _id: 'p1', name: 'Ани', sortOrder: 0 }],
      },
    ]) {
      expect(movedContentKey(changed)).not.toBe(key)
    }
  })
})
