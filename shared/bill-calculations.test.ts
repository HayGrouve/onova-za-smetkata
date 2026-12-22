import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { buildParticipantShareLines } from './participant-share-view'
import { ROUNDING_OVERPAY_CENTS } from './overpay'
import {
  billFoodCents,
  calculateBillTotals,
  calculateParticipantBreakdown,
  extrasBySeat,
  extrasForFood,
  extrasSumCents,
  validateBillForFinalize,
} from './bill-calculations'
import type {
  BillBreakdownInput,
  BillCalculationInput,
} from './bill-calculations'

describe('payment status for a zero Share', () => {
  it('counts a Participant who owes nothing as paid', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [],
    })
    expect(totals.byParticipant.p2).toMatchObject({
      owedCents: 0,
      balanceCents: 0,
      status: 'paid',
    })
    expect(totals.byParticipant.p1.status).toBe('unpaid')
  })
})

describe('calculateBillTotals', () => {
  it('uses per-unit membership rows for share totals', () => {
    const input: BillCalculationInput = {
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
        { id: 'p3', sortOrder: 2 },
      ],
      items: [{ id: 'i1', unitPriceCents: 229, quantity: 4 }],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p1', unitIndex: 1 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 2 },
        { itemId: 'i1', participantId: 'p3', unitIndex: 3 },
      ],
      payments: [],
    }
    const totals = calculateBillTotals(input)
    expect(totals.byParticipant.p1.owedCents).toBe(458)
    expect(totals.byParticipant.p2.owedCents).toBe(229)
    expect(totals.byParticipant.p3.owedCents).toBe(229)
  })

  it('computes owed, paid, and balance per participant', () => {
    const input: BillCalculationInput = {
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
      ],
      items: [
        { id: 'i1', unitPriceCents: 1000, quantity: 1 },
        { id: 'i2', unitPriceCents: 2000, quantity: 1 },
      ],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i2', participantId: 'p2', unitIndex: 0 },
      ],
      payments: [{ participantId: 'p1', amountCents: 1000 }],
    }
    const totals = calculateBillTotals(input)
    expect(totals.billTotalCents).toBe(3000)
    expect(totals.byParticipant.p1).toMatchObject({
      owedCents: 1000,
      paidCents: 1000,
      balanceCents: 0,
      status: 'paid',
    })
    expect(totals.byParticipant.p2).toMatchObject({
      owedCents: 2000,
      paidCents: 0,
      balanceCents: 2000,
      status: 'unpaid',
    })
  })

  it('splits the tip by food: a seat with no food owes no tip', () => {
    const input: BillCalculationInput = {
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
        { id: 'p3', sortOrder: 2 },
      ],
      items: [{ id: 'i1', unitPriceCents: 900, quantity: 1 }],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
      ],
      payments: [],
      tipCents: 300,
    }
    const totals = calculateBillTotals(input)
    expect(totals.billTotalCents).toBe(1200)
    expect(totals.byParticipant.p1.owedCents).toBe(600)
    expect(totals.byParticipant.p2.owedCents).toBe(600)
    expect(totals.byParticipant.p3).toMatchObject({
      owedCents: 0,
      status: 'paid',
    })
  })

  it('gives each seat its food ÷ bill food × tip', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
      ],
      items: [
        { id: 'i1', unitPriceCents: 3000, quantity: 1 },
        { id: 'i2', unitPriceCents: 1000, quantity: 1 },
      ],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i2', participantId: 'p2', unitIndex: 0 },
      ],
      payments: [],
      tipCents: 400,
    })
    expect(totals.byParticipant.p1.owedCents).toBe(3300)
    expect(totals.byParticipant.p2.owedCents).toBe(1100)
  })

  it('gives equal eaters equal tips; the Host takes the leftover cents', () => {
    // 4 people, 21,85 € food each, 10 % tip of 87,40 €: 2,185 € each exactly.
    const seats = ['h', 'a', 'b', 'c']
    const totals = calculateBillTotals({
      participants: seats.map((id, sortOrder) => ({ id, sortOrder })),
      items: [{ id: 'i1', unitPriceCents: 2185, quantity: 4 }],
      assignments: seats.map((participantId, unitIndex) => ({
        itemId: 'i1',
        participantId,
        unitIndex,
      })),
      payments: [],
      tipCents: 874,
      hostParticipantId: 'h',
    })
    for (const id of ['a', 'b', 'c']) {
      expect(totals.byParticipant[id].owedCents).toBe(2185 + 219)
    }
    expect(totals.byParticipant.h.owedCents).toBe(2185 + 874 - 3 * 219)
  })

  it("keeps Guests' tips equal while they claim beers one by one", () => {
    // „Бира 3,20 × 8“, tip 1,75 €; two Guests take a beer each in turn.
    const tipOf = (aUnits: number, bUnits: number) => {
      const assignments = [
        ...Array.from({ length: aUnits }, (_, i) => ({
          itemId: 'beer',
          participantId: 'a',
          unitIndex: i,
        })),
        ...Array.from({ length: bUnits }, (_, i) => ({
          itemId: 'beer',
          participantId: 'b',
          unitIndex: 4 + i,
        })),
      ]
      const totals = calculateBillTotals({
        participants: [
          { id: 'h', sortOrder: 0 },
          { id: 'a', sortOrder: 1 },
          { id: 'b', sortOrder: 2 },
        ],
        items: [{ id: 'beer', unitPriceCents: 320, quantity: 8 }],
        assignments,
        payments: [],
        tipCents: 175,
        hostParticipantId: 'h',
      })
      return {
        a: totals.byParticipant.a.owedCents - aUnits * 320,
        b: totals.byParticipant.b.owedCents - bUnits * 320,
      }
    }
    for (let n = 1; n <= 4; n++) {
      const even = tipOf(n, n)
      expect(even.a).toBe(even.b)
      // A's tip does not move when B claims.
      expect(tipOf(n, n - 1).a).toBe(even.a)
    }
    expect(tipOf(4, 4)).toEqual({ a: 88, b: 88 })
  })

  it('leaves the tip of unclaimed food with that food, not the Host', () => {
    // Ани has a 3,00 € beer, a 7,00 € salad is unclaimed, tip 1,00 €.
    const totals = calculateBillTotals({
      participants: [
        { id: 'h', sortOrder: 0 },
        { id: 'a', sortOrder: 1 },
      ],
      items: [
        { id: 'beer', unitPriceCents: 300, quantity: 1 },
        { id: 'salad', unitPriceCents: 700, quantity: 1 },
      ],
      assignments: [{ itemId: 'beer', participantId: 'a', unitIndex: 0 }],
      payments: [],
      tipCents: 100,
      hostParticipantId: 'h',
    })
    expect(totals.byParticipant.a.owedCents).toBe(330)
    // The salad's 0,70 € tip is in Outstanding; the Host owes none of it.
    expect(totals.byParticipant.h.owedCents).toBe(0)
  })

  it('keeps the tip of unclaimed food out of the Quick bill seats too', () => {
    // No Host seat: 3,33 € and 1,67 € claimed, 5,00 € unclaimed, tip 1,00 €.
    const totals = calculateBillTotals({
      participants: [
        { id: 'a', sortOrder: 0 },
        { id: 'b', sortOrder: 1 },
      ],
      items: [
        { id: 'x', unitPriceCents: 333, quantity: 1 },
        { id: 'y', unitPriceCents: 167, quantity: 1 },
        { id: 'z', unitPriceCents: 500, quantity: 1 },
      ],
      assignments: [
        { itemId: 'x', participantId: 'a', unitIndex: 0 },
        { itemId: 'y', participantId: 'b', unitIndex: 0 },
      ],
      payments: [],
      tipCents: 100,
    })
    // 0,50 € rides on the free 5,00 €; the seats split the other 0,50 €.
    expect(totals.byParticipant.a.owedCents - 333).toBe(33)
    expect(totals.byParticipant.b.owedCents - 167).toBe(17)
  })

  it('puts a tip on a bill with no priced food on the Host seat', () => {
    const input: BillCalculationInput = {
      participants: [
        { id: 'h', sortOrder: 0 },
        { id: 'a', sortOrder: 1 },
      ],
      items: [{ id: 'free', unitPriceCents: 0, quantity: 1 }],
      assignments: [{ itemId: 'free', participantId: 'a', unitIndex: 0 }],
      payments: [],
      tipCents: 300,
      hostParticipantId: 'h',
    }
    const totals = calculateBillTotals(input)
    expect(totals.billTotalCents).toBe(300)
    expect(totals.byParticipant.h.owedCents).toBe(300)
    expect(totals.byParticipant.a.owedCents).toBe(0)
    expect(
      calculateParticipantBreakdown(
        { ...input, items: [{ ...input.items[0], name: 'Вода' }] },
        'h',
      ).extras.tipCents,
    ).toBe(300)
  })

  it('never gives a Host who ate nothing a Share below 0', () => {
    // Two Guests round up to 0,88 € each on a 1,75 € tip; the Host ate nothing.
    const totals = calculateBillTotals({
      participants: [
        { id: 'h', sortOrder: 0 },
        { id: 'a', sortOrder: 1 },
        { id: 'b', sortOrder: 2 },
      ],
      items: [{ id: 'beer', unitPriceCents: 320, quantity: 8 }],
      assignments: Array.from({ length: 8 }, (_, unitIndex) => ({
        itemId: 'beer',
        participantId: unitIndex < 4 ? 'a' : 'b',
        unitIndex,
      })),
      payments: [],
      tipCents: 175,
      hostParticipantId: 'h',
    })
    expect(totals.byParticipant.h.owedCents).toBe(0)
    expect(totals.byParticipant.a.owedCents).toBe(1280 + 88)
  })

  it("takes the Guests' rounding cents off the Host's tip, so the total is exact", () => {
    // 10 Guests and the Host at 1,00 € each, tip 0,06 €.
    const seats = ['h', ...Array.from({ length: 10 }, (_, i) => `g${i}`)]
    const roundingUp = calculateBillTotals({
      participants: seats.map((id, sortOrder) => ({ id, sortOrder })),
      items: [{ id: 'x', unitPriceCents: 100, quantity: 11 }],
      assignments: seats.map((participantId, unitIndex) => ({
        itemId: 'x',
        participantId,
        unitIndex,
      })),
      payments: [],
      // Each Guest: round(100 × 6 ÷ 1100) = round(0,545) = 1 cent, 10 in all.
      tipCents: 6,
      hostParticipantId: 'h',
    })
    const shares = Object.values(roundingUp.byParticipant).reduce(
      (sum, seat) => sum + seat.owedCents,
      0,
    )
    expect(shares).toBe(roundingUp.billTotalCents)
    // The Host's tip is 6 − 10 = −4 cents, taken off the Host's food.
    expect(roundingUp.byParticipant.g0.owedCents).toBe(101)
    expect(roundingUp.byParticipant.h.owedCents).toBe(96)
  })

  it("shows the Host's negative tip as a rounding line, so its lines add up", () => {
    // The Host has 0,10 € water; 3 Guests a 1,50 € beer each; tip 0,05 €.
    const input: BillBreakdownInput = {
      participants: ['h', 'a', 'b', 'c'].map((id, sortOrder) => ({
        id,
        sortOrder,
      })),
      items: [
        { id: 'water', name: 'Вода', unitPriceCents: 10, quantity: 1 },
        { id: 'beer', name: 'Бира', unitPriceCents: 150, quantity: 3 },
      ],
      assignments: [
        { itemId: 'water', participantId: 'h', unitIndex: 0 },
        { itemId: 'beer', participantId: 'a', unitIndex: 0 },
        { itemId: 'beer', participantId: 'b', unitIndex: 1 },
        { itemId: 'beer', participantId: 'c', unitIndex: 2 },
      ],
      tipCents: 5,
      hostParticipantId: 'h',
    }
    const totals = calculateBillTotals({ ...input, payments: [] })
    // Each Guest: round(150 × 5 ÷ 460) = round(1,63) = 2 cents.
    expect(totals.byParticipant.a.owedCents).toBe(152)
    expect(totals.byParticipant.h.owedCents).toBe(9)

    const host = calculateParticipantBreakdown(input, 'h')
    expect(host.extras.tipCents).toBe(-1)
    expect(host.lines).toEqual([
      expect.objectContaining({ kind: 'item', amountCents: 10 }),
      { kind: 'tip', amountCents: -1 },
    ])
    expect(host.lines.reduce((sum, line) => sum + line.amountCents, 0)).toBe(9)
    expect(
      buildParticipantShareLines({
        breakdownInput: input,
        participantId: 'h',
      }).map((line) => line.label),
    ).toEqual(['Вода', 'Закръгляне на бакшиша'])
  })

  it('with no Host seat gives the leftover cents to the largest remainders', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
        { id: 'p3', sortOrder: 2 },
      ],
      items: [
        { id: 'i1', unitPriceCents: 1000, quantity: 1 },
        { id: 'i2', unitPriceCents: 1000, quantity: 1 },
        { id: 'i3', unitPriceCents: 1010, quantity: 1 },
      ],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i2', participantId: 'p2', unitIndex: 0 },
        { itemId: 'i3', participantId: 'p3', unitIndex: 0 },
      ],
      payments: [],
      tipCents: 100,
    })
    // Exact: 33,22 / 33,22 / 33,55 cents. Floors make 99; the spare cent
    // goes to the largest remainder, p3.
    expect(totals.byParticipant.p1.owedCents).toBe(1000 + 33)
    expect(totals.byParticipant.p2.owedCents).toBe(1000 + 33)
    expect(totals.byParticipant.p3.owedCents).toBe(1010 + 34)
  })

  it("keeps a Guest's tip when other seats join, claim or pay", () => {
    const base: BillCalculationInput = {
      participants: [
        { id: 'h', sortOrder: 0 },
        { id: 'p1', sortOrder: 1 },
        { id: 'p2', sortOrder: 2 },
      ],
      items: [
        { id: 'i1', unitPriceCents: 1234, quantity: 1 },
        { id: 'i2', unitPriceCents: 777, quantity: 3 },
      ],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [],
      tipCents: 357,
      hostParticipantId: 'h',
    }
    const before = calculateBillTotals(base).byParticipant.p1.owedCents
    const after = calculateBillTotals({
      ...base,
      participants: [...base.participants, { id: 'p3', sortOrder: 3 }],
      assignments: [
        ...base.assignments,
        { itemId: 'i2', participantId: 'p2', unitIndex: 0 },
        { itemId: 'i2', participantId: 'p3', unitIndex: 1 },
        { itemId: 'i2', participantId: 'h', unitIndex: 2 },
      ],
      payments: [{ participantId: 'p2', amountCents: 500 }],
    }).byParticipant.p1.owedCents
    expect(after).toBe(before)
  })
})

describe('validateBillForFinalize', () => {
  it('returns missing_restaurant when restaurant name is empty', () => {
    const errors = validateBillForFinalize({
      restaurantName: '   ',
      participants: [{ id: 'p1', sortOrder: 0 }],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
    })
    expect(errors).toContainEqual({
      code: 'missing_restaurant',
      message: 'Въведи име на ресторант.',
    })
  })

  it('blocks finalize when any item is unassigned, including zero-price items', () => {
    const errors = validateBillForFinalize({
      restaurantName: 'Механа',
      participants: [{ id: 'p1', sortOrder: 0 }],
      items: [
        { id: 'i1', unitPriceCents: 1000, quantity: 1 },
        { id: 'i2', unitPriceCents: 0, quantity: 1 },
      ],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
    })
    expect(errors).toContainEqual({
      code: 'empty_units',
      message: 'Има 1 неразпределен артикул.',
    })
  })

  it('reports plural unassigned item count', () => {
    const errors = validateBillForFinalize({
      restaurantName: 'Механа',
      participants: [{ id: 'p1', sortOrder: 0 }],
      items: [
        { id: 'i1', unitPriceCents: 1000, quantity: 1 },
        { id: 'i2', unitPriceCents: 500, quantity: 1 },
      ],
      assignments: [],
    })
    expect(errors).toContainEqual({
      code: 'empty_units',
      message: 'Има 2 неразпределени артикула.',
    })
  })

  it('blocks finalize when a participant is not marked paid', () => {
    const errors = validateBillForFinalize({
      restaurantName: 'Механа',
      participants: [{ id: 'p1', sortOrder: 0 }],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [],
    })
    expect(errors).toContainEqual({
      code: 'unpaid_participants',
      message:
        'Маркирай всички участници като платили, преди да завършиш сметката.',
    })
  })

  it('allows finalize when every participant is paid', () => {
    const errors = validateBillForFinalize({
      restaurantName: 'Механа',
      participants: [{ id: 'p1', sortOrder: 0 }],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [{ participantId: 'p1', amountCents: 1000 }],
    })
    expect(errors.some((e) => e.code === 'unpaid_participants')).toBe(false)
  })

  it('does not wait on a Guest with no Share (nothing to collect)', () => {
    const errors = validateBillForFinalize({
      restaurantName: 'Механа',
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [{ participantId: 'p1', amountCents: 1000 }],
    })
    expect(errors.some((e) => e.code === 'unpaid_participants')).toBe(false)
  })
})

describe('cent remainders', () => {
  it('splits €10.00 evenly among 3 participants (remainder cents)', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
        { id: 'p3', sortOrder: 2 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p3', unitIndex: 0 },
      ],
      payments: [],
    })
    expect(totals.byParticipant.p1.owedCents).toBe(334)
    expect(totals.byParticipant.p2.owedCents).toBe(333)
    expect(totals.byParticipant.p3.owedCents).toBe(333)
  })

  it('splits €10.01 evenly among 3 participants', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
        { id: 'p3', sortOrder: 2 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1001, quantity: 1 }],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p3', unitIndex: 0 },
      ],
      payments: [],
    })
    expect(totals.byParticipant.p1.owedCents).toBe(334)
    expect(totals.byParticipant.p2.owedCents).toBe(334)
    expect(totals.byParticipant.p3.owedCents).toBe(333)
  })
})

describe('always-paid Host collection rule', () => {
  it('treats Host with Share > 0 and no payment rows as paid with zero outstanding', () => {
    const totals = calculateBillTotals({
      hostParticipantId: 'host',
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'guest', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [
        { itemId: 'i1', participantId: 'host', unitIndex: 0 },
        { itemId: 'i1', participantId: 'guest', unitIndex: 0 },
      ],
      payments: [],
    })

    expect(totals.byParticipant.host).toMatchObject({
      owedCents: 500,
      paidCents: 500,
      balanceCents: 0,
      status: 'paid',
    })
    expect(totals.byParticipant.guest).toMatchObject({
      owedCents: 500,
      paidCents: 0,
      balanceCents: 500,
      status: 'unpaid',
    })
  })

  it('gives a Host with no claimed items no tip either', () => {
    const totals = calculateBillTotals({
      hostParticipantId: 'host',
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'guest1', sortOrder: 1 },
        { id: 'guest2', sortOrder: 2 },
      ],
      items: [{ id: 'i1', unitPriceCents: 900, quantity: 1 }],
      assignments: [
        { itemId: 'i1', participantId: 'guest1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'guest2', unitIndex: 0 },
      ],
      payments: [],
      tipCents: 300,
    })

    expect(totals.billTotalCents).toBe(1200)
    expect(totals.byParticipant.host.owedCents).toBe(0)
    expect(totals.byParticipant.host.status).toBe('paid')
    expect(totals.byParticipant.guest1.owedCents).toBe(600)
    expect(totals.byParticipant.guest2.owedCents).toBe(600)
  })

  it('keeps Host non-outstanding when Share grows without payment rows', () => {
    const before = calculateBillTotals({
      hostParticipantId: 'host',
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'guest', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'guest', unitIndex: 0 }],
      payments: [],
      tipCents: 0,
    })
    expect(before.byParticipant.host.owedCents).toBe(0)
    expect(before.byParticipant.host.status).toBe('paid')

    const after = calculateBillTotals({
      hostParticipantId: 'host',
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'guest', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [
        { itemId: 'i1', participantId: 'host', unitIndex: 0 },
        { itemId: 'i1', participantId: 'guest', unitIndex: 0 },
      ],
      payments: [],
      tipCents: 0,
    })
    expect(after.byParticipant.host.owedCents).toBe(500)
    expect(after.byParticipant.host).toMatchObject({
      paidCents: 500,
      balanceCents: 0,
      status: 'paid',
    })
    expect(after.byParticipant.guest.balanceCents).toBe(500)
  })

  it('splits a single unit evenly among multiple participants on that unit', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 101, quantity: 2 }],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 1 },
      ],
      payments: [],
    })

    expect(totals.byParticipant.p1.owedCents).toBe(51)
    expect(totals.byParticipant.p2.owedCents).toBe(151)
  })
})

describe('calculateParticipantBreakdown', () => {
  const baseInput: BillBreakdownInput = {
    participants: [
      { id: 'p1', sortOrder: 0 },
      { id: 'p2', sortOrder: 1 },
      { id: 'p3', sortOrder: 2 },
    ],
    items: [
      { id: 'i1', name: 'Пица', unitPriceCents: 1200, quantity: 1 },
      { id: 'i2', name: 'Кола', unitPriceCents: 229, quantity: 4 },
    ],
    assignments: [
      { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
      { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
      { itemId: 'i2', participantId: 'p1', unitIndex: 0 },
      { itemId: 'i2', participantId: 'p1', unitIndex: 1 },
      { itemId: 'i2', participantId: 'p2', unitIndex: 2 },
      { itemId: 'i2', participantId: 'p3', unitIndex: 3 },
    ],
    tipCents: 300,
  }

  it('returns item lines with correct amounts for unit and equal splits', () => {
    const p1 = calculateParticipantBreakdown(baseInput, 'p1')
    expect(p1.itemsSubtotalCents).toBe(1058)
    // 1058 of 2116 € food is half the food, so half the 3,00 € tip.
    expect(p1.extras.tipCents).toBe(150)
    expect(p1.owedCents).toBe(1208)
    expect(p1.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'item',
          label: 'Пица',
          amountCents: 600,
          sharedWithCount: 1,
          sharedWithParticipantIds: ['p2'],
        }),
        expect.objectContaining({
          kind: 'item',
          label: 'Кола',
          amountCents: 458,
          units: 2,
          totalUnits: 4,
        }),
        expect.objectContaining({ kind: 'tip', amountCents: 150 }),
      ]),
    )
  })

  it('includes shared-with metadata on multi-qty items when a unit is co-claimed', () => {
    const input: BillBreakdownInput = {
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
      ],
      items: [{ id: 'i1', name: 'Бира', unitPriceCents: 400, quantity: 3 }],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p1', unitIndex: 1 },
        { itemId: 'i1', participantId: 'p1', unitIndex: 2 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 2 },
      ],
    }

    const p1 = calculateParticipantBreakdown(input, 'p1')
    expect(p1.lines).toEqual([
      expect.objectContaining({
        kind: 'item',
        label: 'Бира',
        amountCents: 1000,
        units: 3,
        totalUnits: 3,
        sharedWithCount: 1,
        sharedWithParticipantIds: ['p2'],
      }),
    ])
  })
})

/** Any bill: seats, lines, Unit memberships (empty Units allowed), tip, payments, maybe a Host. */
const arbitraryBill: fc.Arbitrary<BillCalculationInput> = fc
  .record({
    seatCount: fc.integer({ min: 1, max: 6 }),
    items: fc.array(
      fc.record({
        unitPriceCents: fc.integer({ min: 0, max: 20_000 }),
        quantity: fc.integer({ min: 1, max: 5 }),
      }),
      { maxLength: 6 },
    ),
  })
  .chain(({ seatCount, items }) => {
    const seatIds = Array.from({ length: seatCount }, (_, index) => `p${index}`)
    const unitCount = items.reduce((sum, item) => sum + item.quantity, 0)
    return fc
      .record({
        sortOrders: fc.shuffledSubarray(
          seatIds.map((_, index) => index),
          { minLength: seatCount, maxLength: seatCount },
        ),
        unitMembers: fc.array(fc.subarray(seatIds), {
          minLength: unitCount,
          maxLength: unitCount,
        }),
        tipCents: fc.integer({ min: 0, max: 5_000 }),
        payments: fc.array(
          fc.record({
            participantId: fc.constantFrom(...seatIds),
            amountCents: fc.integer({ min: 1, max: 30_000 }),
          }),
          { maxLength: 4 },
        ),
        hostParticipantId: fc.option(fc.constantFrom(...seatIds), {
          nil: undefined,
        }),
      })
      .map(({ sortOrders, unitMembers, ...rest }) => {
        const units = items.flatMap((item, itemIndex) =>
          Array.from({ length: item.quantity }, (_, unitIndex) => ({
            itemId: `i${itemIndex}`,
            unitIndex,
          })),
        )
        return {
          ...rest,
          participants: seatIds.map((id, index) => ({
            id,
            sortOrder: sortOrders[index],
          })),
          items: items.map((item, index) => ({ id: `i${index}`, ...item })),
          assignments: units.flatMap((unit, index) =>
            unitMembers[index].map((participantId) => ({
              ...unit,
              participantId,
            })),
          ),
        }
      })
  })

function sumOwed(input: BillCalculationInput) {
  const totals = calculateBillTotals(input)
  return Object.values(totals.byParticipant).reduce(
    (sum, participant) => sum + participant.owedCents,
    0,
  )
}

function claimedCents(input: BillCalculationInput) {
  return input.items.reduce((sum, item) => {
    const claimedUnits = new Set(
      input.assignments
        .filter((assignment) => assignment.itemId === item.id)
        .map((assignment) => assignment.unitIndex),
    ).size
    return sum + claimedUnits * item.unitPriceCents
  }, 0)
}

describe('bill invariants', () => {
  it('bill total is every line plus the tip', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const lines = input.items.reduce(
          (sum, item) => sum + item.unitPriceCents * item.quantity,
          0,
        )
        expect(calculateBillTotals(input).billTotalCents).toBe(
          lines + (input.tipCents ?? 0),
        )
      }),
    )
  })

  /** Guest seats: everyone but the Host, or everyone when there is none. */
  function guestIds(input: BillCalculationInput) {
    return input.participants
      .map((p) => p.id)
      .filter((id) => id !== input.hostParticipantId)
  }

  /** Most the Guests' rounded tips can overshoot the tip by (Host absorbs it). */
  function maxOvershoot(input: BillCalculationInput) {
    return input.hostParticipantId ? Math.floor(guestIds(input).length / 2) : 0
  }

  function seatFood(input: BillCalculationInput, id: string) {
    const breakdownInput: BillBreakdownInput = {
      ...input,
      items: input.items.map((item) => ({ ...item, name: item.id })),
    }
    return calculateParticipantBreakdown(breakdownInput, id).itemsSubtotalCents
  }

  function seatTip(input: BillCalculationInput, id: string) {
    return (
      calculateBillTotals(input).byParticipant[id].owedCents -
      seatFood(input, id)
    )
  }

  it('Shares are the claimed Units plus the tip, never more than a cent or two over', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const tipShared = sumOwed(input) - claimedCents(input)
        expect(tipShared).toBeGreaterThanOrEqual(0)
        expect(tipShared).toBeLessThanOrEqual(
          (input.tipCents ?? 0) + maxOvershoot(input),
        )
      }),
    )
  })

  it('a fully claimed bill is fully shared out, tip included', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const fullyClaimed = {
          ...input,
          assignments: input.items.flatMap((item) =>
            Array.from({ length: item.quantity }, (_, unitIndex) => ({
              itemId: item.id,
              unitIndex,
              participantId:
                input.assignments.find(
                  (a) => a.itemId === item.id && a.unitIndex === unitIndex,
                )?.participantId ?? input.participants[0].id,
            })),
          ),
        }
        // With no food at all only the Host carries the tip.
        const food = claimedCents(fullyClaimed)
        if (food === 0) {
          expect(sumOwed(fullyClaimed)).toBe(
            fullyClaimed.hostParticipantId ? (fullyClaimed.tipCents ?? 0) : 0,
          )
          return
        }
        const over =
          sumOwed(fullyClaimed) -
          calculateBillTotals(fullyClaimed).billTotalCents
        expect(over).toBeGreaterThanOrEqual(0)
        expect(over).toBeLessThanOrEqual(maxOvershoot(fullyClaimed))
        // With a Host who has food to absorb the rounding, the total is exact;
        // only a Host whose Share is already 0 can leave cents over.
        const host = fullyClaimed.hostParticipantId
        if (host) {
          const hostShare =
            calculateBillTotals(fullyClaimed).byParticipant[host].owedCents
          if (seatFood(fullyClaimed, host) >= maxOvershoot(fullyClaimed)) {
            expect(over).toBe(0)
          }
          if (over > 0) expect(hostShare).toBe(0)
        }
      }),
    )
  })

  it('with a Host who ate nothing, Shares are at most half a cent per Guest over the bill', () => {
    // Two Guests, 1,00 € each, tip 0,01 €: each tip is half a cent, rounds
    // up to 1 cent, and the Host has no food to take the cent back.
    const example: BillCalculationInput = {
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'a', sortOrder: 1 },
        { id: 'b', sortOrder: 2 },
      ],
      items: [{ id: 'i', unitPriceCents: 100, quantity: 2 }],
      assignments: [
        { itemId: 'i', unitIndex: 0, participantId: 'a' },
        { itemId: 'i', unitIndex: 1, participantId: 'b' },
      ],
      payments: [],
      tipCents: 1,
      hostParticipantId: 'host',
    }
    expect(sumOwed(example) - calculateBillTotals(example).billTotalCents).toBe(
      1,
    )

    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const host = input.hostParticipantId
        if (!host) return
        const guests = guestIds(input)
        if (guests.length === 0) return
        // Every Unit claimed by Guests only; the Host has no food.
        const noHostFood = {
          ...input,
          assignments: input.items.flatMap((item) =>
            Array.from({ length: item.quantity }, (_, unitIndex) => ({
              itemId: item.id,
              unitIndex,
              participantId:
                guests[(unitIndex + item.id.length) % guests.length],
            })),
          ),
        }
        if (claimedCents(noHostFood) === 0) return
        const over =
          sumOwed(noHostFood) - calculateBillTotals(noHostFood).billTotalCents
        expect(over).toBeGreaterThanOrEqual(0)
        expect(over * 2).toBeLessThanOrEqual(guests.length)
      }),
    )
  })

  it("a Guest's tip is within a cent of its food × tip ÷ bill food", () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const billFood = input.items.reduce(
          (sum, item) => sum + item.unitPriceCents * item.quantity,
          0,
        )
        const tip = input.tipCents ?? 0
        for (const id of guestIds(input)) {
          const food = seatFood(input, id)
          const exact = billFood > 0 ? (food * tip) / billFood : 0
          expect(Math.abs(seatTip(input, id) - exact)).toBeLessThanOrEqual(1)
          if (food === 0) expect(seatTip(input, id)).toBe(0)
        }
        const host = input.hostParticipantId
        if (host) {
          expect(seatTip(input, host)).toBeGreaterThanOrEqual(
            -seatFood(input, host),
          )
          expect(
            calculateBillTotals(input).byParticipant[host].owedCents,
          ).toBeGreaterThanOrEqual(0)
        }
      }),
    )
  })

  it('with a Host, Guests with equal food pay equal tip', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        if (!input.hostParticipantId) return
        const byFood = new Map<number, number>()
        for (const id of guestIds(input)) {
          const food = seatFood(input, id)
          const tip = seatTip(input, id)
          const seen = byFood.get(food)
          if (seen === undefined) byFood.set(food, tip)
          else expect(tip).toBe(seen)
        }
      }),
    )
  })

  it("with a Host, a Guest's tip never moves when others join or claim", () => {
    fc.assert(
      fc.property(arbitraryBill, fc.nat(), (input, pick) => {
        if (!input.hostParticipantId) return
        const guests = guestIds(input)
        if (guests.length === 0) return
        const watched = guests[pick % guests.length]
        const before = seatTip(input, watched)
        // A late seat joins and takes every Unit the watched seat is not on.
        const late = { id: 'late', sortOrder: -1 }
        const lateClaims = input.items.flatMap((item) =>
          Array.from({ length: item.quantity }, (_, unitIndex) => unitIndex)
            .filter(
              (unitIndex) =>
                !input.assignments.some(
                  (a) =>
                    a.itemId === item.id &&
                    a.unitIndex === unitIndex &&
                    a.participantId === watched,
                ),
            )
            .map((unitIndex) => ({
              itemId: item.id,
              unitIndex,
              participantId: late.id,
            })),
        )
        const after = seatTip(
          {
            ...input,
            participants: [...input.participants, late],
            assignments: [...input.assignments, ...lateClaims],
          },
          watched,
        )
        expect(after).toBe(before)
      }),
    )
  })

  it('balance is Share minus payments, and the Host is never Outstanding', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const totals = calculateBillTotals(input)
        for (const { id } of input.participants) {
          const seat = totals.byParticipant[id]
          expect(seat.owedCents).toBeGreaterThanOrEqual(0)
          if (id === input.hostParticipantId) {
            expect(seat).toMatchObject({ balanceCents: 0, status: 'paid' })
            continue
          }
          const paid = input.payments
            .filter((payment) => payment.participantId === id)
            .reduce((sum, payment) => sum + payment.amountCents, 0)
          expect(seat.paidCents).toBe(paid)
          // Each seat here pays only for itself: a few cents short after
          // paying is rounding (`settleBySender`), the Host absorbs it.
          const short = seat.owedCents - paid
          const forgiven =
            paid > 0 && short > 0 && short < ROUNDING_OVERPAY_CENTS ? short : 0
          expect(seat.balanceCents).toBe(short - forgiven)
          expect(seat.status === 'paid').toBe(
            seat.owedCents <= 0 || paid + forgiven >= seat.owedCents,
          )
        }
      }),
    )
  })

  it('a Participant Share breakdown always matches the bill totals', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const totals = calculateBillTotals(input)
        const breakdownInput: BillBreakdownInput = {
          ...input,
          items: input.items.map((item) => ({ ...item, name: item.id })),
        }
        for (const { id } of input.participants) {
          const breakdown = calculateParticipantBreakdown(breakdownInput, id)
          expect(breakdown.owedCents).toBe(totals.byParticipant[id].owedCents)
          expect(
            breakdown.lines.reduce((sum, line) => sum + line.amountCents, 0),
          ).toBe(breakdown.owedCents)
        }
      }),
    )
  })
})

/** The same bills with a discount and a service charge, 0 as often as not. */
const arbitraryBillWithExtras: fc.Arbitrary<BillCalculationInput> = fc
  .tuple(
    arbitraryBill,
    fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 60_000 })),
    fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 5_000 })),
    fc.boolean(),
  )
  .map(([bill, discountCents, serviceCents, tipped]) => ({
    ...bill,
    discountCents,
    serviceCents,
    tipCents: tipped ? bill.tipCents : 0,
  }))

function named(input: BillCalculationInput): BillBreakdownInput {
  return {
    ...input,
    items: input.items.map((item) => ({ ...item, name: item.id })),
  }
}

/** Every Unit with someone on it: those nobody took go to the first seat. */
function claimEveryUnit(input: BillCalculationInput): BillCalculationInput {
  const free = input.items.flatMap((item) =>
    Array.from({ length: item.quantity }, (_, unitIndex) => ({
      itemId: item.id,
      unitIndex,
      participantId: input.participants[0].id,
    })).filter(
      (unit) =>
        !input.assignments.some(
          (a) => a.itemId === unit.itemId && a.unitIndex === unit.unitIndex,
        ),
    ),
  )
  return { ...input, assignments: [...input.assignments, ...free] }
}

describe('discount and service charge', () => {
  it('without them every Share is what it was before them', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        expect(
          calculateBillTotals({ ...input, discountCents: 0, serviceCents: 0 }),
        ).toEqual(calculateBillTotals(input))
      }),
    )
  })

  it('splits both by what each seat ordered', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'h', sortOrder: 0 },
        { id: 'a', sortOrder: 1 },
        { id: 'b', sortOrder: 2 },
      ],
      items: [
        { id: 'x', unitPriceCents: 1000, quantity: 1 },
        { id: 'y', unitPriceCents: 3000, quantity: 1 },
      ],
      assignments: [
        { itemId: 'x', participantId: 'a', unitIndex: 0 },
        { itemId: 'y', participantId: 'b', unitIndex: 0 },
      ],
      payments: [],
      discountCents: 400,
      serviceCents: 200,
      hostParticipantId: 'h',
    })
    expect(totals.billTotalCents).toBe(3800)
    expect(totals.byParticipant.a.owedCents).toBe(1000 - 100 + 50)
    expect(totals.byParticipant.b.owedCents).toBe(3000 - 300 + 150)
    expect(totals.byParticipant.h.owedCents).toBe(0)
  })

  it('the total is lines − discount + service charge + tip, never below 0', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const lines = billFoodCents(input.items)
        const total = calculateBillTotals(input).billTotalCents
        expect(total).toBe(
          lines -
            Math.min(lines, input.discountCents ?? 0) +
            (input.serviceCents ?? 0) +
            (input.tipCents ?? 0),
        )
        expect(total).toBeGreaterThanOrEqual(0)
      }),
    )
  })

  it('no seat ever owes less than 0', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        for (const seat of Object.values(
          calculateBillTotals(input).byParticipant,
        )) {
          expect(seat.owedCents).toBeGreaterThanOrEqual(0)
        }
      }),
    )
  })

  it('a fully claimed bill adds up to the cent; only a tip can leave cents over, and only on a Host with nothing left to take them', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (bill) => {
        const input = claimEveryUnit(bill)
        if (billFoodCents(input.items) === 0) return
        const totals = calculateBillTotals(input)
        const over = sumOwed(input) - totals.billTotalCents
        const host = input.hostParticipantId
        if (!host || (input.tipCents ?? 0) === 0) {
          expect(over).toBe(0)
          return
        }
        expect(over).toBeGreaterThanOrEqual(0)
        expect(over * 2).toBeLessThanOrEqual(input.participants.length - 1)
        if (over > 0) expect(totals.byParticipant[host].owedCents).toBe(0)
      }),
      { numRuns: 500 },
    )
  })

  it('Shares and what nobody took yet, with its extras, make the total', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const food = billFoodCents(input.items)
        const host = input.hostParticipantId
        if (food === 0 || !host) return
        const free = food - claimedCents(input)
        const freeWithExtras =
          free + extrasSumCents(extrasForFood(free, food, input))
        const totals = calculateBillTotals(input)
        const over = sumOwed(input) + freeWithExtras - totals.billTotalCents
        expect(freeWithExtras).toBeGreaterThanOrEqual(0)
        if (over !== 0) {
          expect(over).toBeGreaterThan(0)
          expect(input.tipCents).toBeGreaterThan(0)
          expect(totals.byParticipant[host].owedCents).toBe(0)
        }
      }),
      { numRuns: 500 },
    )
  })

  it("a Guest's parts follow the food within a cent, rounded in the Guest's favour, and equal food means equal parts", () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const food = billFoodCents(input.items)
        if (food === 0 || !input.hostParticipantId) return
        const extras = extrasBySeat(input)
        const discount = Math.min(food, input.discountCents ?? 0)
        const service = input.serviceCents ?? 0
        const seen = new Map<number, unknown>()
        for (const { id } of input.participants) {
          if (id === input.hostParticipantId) continue
          const own = calculateParticipantBreakdown(named(input), id)
          const part = extras.get(id)
          const off = part?.discountCents ?? 0
          const exactOff = (own.itemsSubtotalCents * discount) / food
          expect(off).toBeGreaterThanOrEqual(exactOff - 1e-6)
          expect(off).toBeLessThan(exactOff + 1)
          const on = part?.serviceCents ?? 0
          const exactOn = (own.itemsSubtotalCents * service) / food
          expect(on).toBeLessThanOrEqual(exactOn + 1e-6)
          expect(on).toBeGreaterThan(exactOn - 1)
          const equal = seen.get(own.itemsSubtotalCents)
          if (equal === undefined) seen.set(own.itemsSubtotalCents, part)
          else expect(part).toEqual(equal)
        }
      }),
    )
  })

  it("a Guest's Share does not move when others join or claim", () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const host = input.hostParticipantId
        const guest = input.participants.find((p) => p.id !== host)
        if (!host || !guest) return
        const isTheirs = (a: { itemId: string; unitIndex: number }) =>
          input.assignments.some(
            (own) =>
              own.participantId === guest.id &&
              own.itemId === a.itemId &&
              own.unitIndex === a.unitIndex,
          )
        const alone = {
          ...input,
          assignments: input.assignments.filter(isTheirs),
        }
        expect(
          calculateBillTotals(alone).byParticipant[guest.id].owedCents,
        ).toBe(calculateBillTotals(input).byParticipant[guest.id].owedCents)
      }),
    )
  })

  it('a seat’s breakdown lists each part and adds up to its Share', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const totals = calculateBillTotals(input)
        for (const { id } of input.participants) {
          const { lines, owedCents } = calculateParticipantBreakdown(
            named(input),
            id,
          )
          expect(owedCents).toBe(totals.byParticipant[id].owedCents)
          expect(lines.reduce((sum, line) => sum + line.amountCents, 0)).toBe(
            owedCents,
          )
        }
      }),
    )
  })
})
