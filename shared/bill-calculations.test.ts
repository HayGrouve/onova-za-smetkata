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

describe('calculateBillTotals and breakdown', () => {
  it('allocates per-unit shares, cent remainders, payments, and zero-Share status', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'p2', sortOrder: 1 },
        { id: 'p3', sortOrder: 2 },
        { id: 'zero', sortOrder: 3 },
      ],
      items: [
        { id: 'i1', unitPriceCents: 1001, quantity: 1 },
        { id: 'i2', unitPriceCents: 229, quantity: 2 },
      ],
      assignments: [
        { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
        { itemId: 'i1', participantId: 'p3', unitIndex: 0 },
        { itemId: 'i2', participantId: 'p1', unitIndex: 0 },
        { itemId: 'i2', participantId: 'p2', unitIndex: 1 },
      ],
      payments: [{ participantId: 'p1', amountCents: 563 }],
    })
    expect(totals.billTotalCents).toBe(1459)
    expect(totals.byParticipant.p1).toMatchObject({
      owedCents: 563,
      paidCents: 563,
      balanceCents: 0,
      status: 'paid',
    })
    expect(totals.byParticipant.p2.owedCents).toBe(563)
    expect(totals.byParticipant.p3.owedCents).toBe(333)
    expect(totals.byParticipant.zero).toMatchObject({
      owedCents: 0,
      balanceCents: 0,
      status: 'paid',
    })
  })

  it('splits tip by food with Host absorbing rounding (including negative rounding line) and leaves unclaimed food tip off the Host', () => {
    // Host has 0,10 € water; 3 Guests a 1,50 € beer each; tip 0,05 € -> Host tip is -1c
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
    expect(totals.byParticipant.a.owedCents).toBe(152)
    expect(totals.byParticipant.h.owedCents).toBe(9)

    const host = calculateParticipantBreakdown(input, 'h')
    expect(host.extras.tipCents).toBe(-1)
    expect(
      buildParticipantShareLines({
        breakdownInput: input,
        participantId: 'h',
      }).map((line) => line.label),
    ).toEqual(['Вода', 'Закръгляне на бакшиша'])

    // Unclaimed food carries its own tip; tip with no priced food goes to Host
    const partial = calculateBillTotals({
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
    expect(partial.byParticipant.a.owedCents).toBe(330)
    expect(partial.byParticipant.h.owedCents).toBe(0)

    const noPriced = calculateBillTotals({
      participants: [
        { id: 'h', sortOrder: 0 },
        { id: 'a', sortOrder: 1 },
      ],
      items: [{ id: 'free', unitPriceCents: 0, quantity: 1 }],
      assignments: [{ itemId: 'free', participantId: 'a', unitIndex: 0 }],
      payments: [],
      tipCents: 300,
      hostParticipantId: 'h',
    })
    expect(noPriced.byParticipant.h.owedCents).toBe(300)
    expect(noPriced.byParticipant.a.owedCents).toBe(0)
  })

  it('uses largest-remainder tip without a Host (Quick bill) and excludes unclaimed food tip', () => {
    const quick = calculateBillTotals({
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
    expect(quick.byParticipant.p1.owedCents).toBe(1033)
    expect(quick.byParticipant.p2.owedCents).toBe(1033)
    expect(quick.byParticipant.p3.owedCents).toBe(1044)

    const partial = calculateBillTotals({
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
    expect(partial.byParticipant.a.owedCents - 333).toBe(33)
    expect(partial.byParticipant.b.owedCents - 167).toBe(17)
  })

  it('keeps Host always paid and builds breakdown lines with shared-with metadata', () => {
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
    expect(totals.byParticipant.guest.balanceCents).toBe(500)

    const breakdown = calculateParticipantBreakdown(
      {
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
      },
      'p1',
    )
    expect(breakdown.lines).toEqual([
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

  it('validateBillForFinalize enforces restaurant, zero-free-units (including 0€), and paid guests', () => {
    const missingAll = validateBillForFinalize({
      restaurantName: '   ',
      participants: [{ id: 'p1', sortOrder: 0 }],
      items: [
        { id: 'i1', unitPriceCents: 1000, quantity: 2 },
        { id: 'i2', unitPriceCents: 0, quantity: 1 },
      ],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [],
    })
    expect(missingAll.map((e) => e.code)).toEqual([
      'missing_restaurant',
      'empty_units',
      'unpaid_participants',
    ])

    const ready = validateBillForFinalize({
      restaurantName: 'Механа',
      participants: [
        { id: 'p1', sortOrder: 0 },
        { id: 'zero', sortOrder: 1 },
      ],
      items: [{ id: 'i1', unitPriceCents: 1000, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'p1', unitIndex: 0 }],
      payments: [{ participantId: 'p1', amountCents: 1000 }],
    })
    expect(ready).toEqual([])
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

function named(input: BillCalculationInput): BillBreakdownInput {
  return {
    ...input,
    items: input.items.map((item) => ({ ...item, name: item.id })),
  }
}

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

describe('bill invariants (fast-check)', () => {
  it('bill total is lines − capped discount + service + tip ≥ 0 and no seat owes < 0', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const lines = billFoodCents(input.items)
        const totals = calculateBillTotals(input)
        expect(totals.billTotalCents).toBe(
          lines -
            Math.min(lines, input.discountCents ?? 0) +
            (input.serviceCents ?? 0) +
            (input.tipCents ?? 0),
        )
        expect(totals.billTotalCents).toBeGreaterThanOrEqual(0)
        for (const seat of Object.values(totals.byParticipant)) {
          expect(seat.owedCents).toBeGreaterThanOrEqual(0)
        }
      }),
    )
  })

  it('a fully claimed bill adds up to the cent; only a tip on a Host with 0 food can overshoot by ≤ guests/2', () => {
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
      { numRuns: 300 },
    )
  })

  it('Shares plus unclaimed food with its extras equal the bill total', () => {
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
      { numRuns: 300 },
    )
  })

  it("Guest extras follow food within a cent, round in Guest's favour, equal food = equal parts, and never move when others claim", () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const food = billFoodCents(input.items)
        const host = input.hostParticipantId
        if (food === 0 || !host) return
        const extras = extrasBySeat(input)
        const discount = Math.min(food, input.discountCents ?? 0)
        const service = input.serviceCents ?? 0
        const tip = input.tipCents ?? 0
        const seen = new Map<number, unknown>()
        for (const { id } of input.participants) {
          if (id === host) continue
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
          const tipPart = part?.tipCents ?? 0
          const exactTip = (own.itemsSubtotalCents * tip) / food
          expect(Math.abs(tipPart - exactTip)).toBeLessThanOrEqual(1)
          if (own.itemsSubtotalCents === 0) expect(tipPart).toBe(0)
          const equal = seen.get(own.itemsSubtotalCents)
          if (equal === undefined) seen.set(own.itemsSubtotalCents, part)
          else expect(part).toEqual(equal)
        }

        // Invariant under others claiming
        const guest = input.participants.find((p) => p.id !== host)
        if (!guest) return
        const alone = {
          ...input,
          assignments: input.assignments.filter((a) =>
            input.assignments.some(
              (own) =>
                own.participantId === guest.id &&
                own.itemId === a.itemId &&
                own.unitIndex === a.unitIndex,
            ),
          ),
        }
        expect(
          calculateBillTotals(alone).byParticipant[guest.id].owedCents,
        ).toBe(calculateBillTotals(input).byParticipant[guest.id].owedCents)
      }),
    )
  })

  it('balance is Share minus payments (with rounding shortfall forgiveness) and Host is never Outstanding', () => {
    fc.assert(
      fc.property(arbitraryBill, (input) => {
        const totals = calculateBillTotals(input)
        for (const { id } of input.participants) {
          const seat = totals.byParticipant[id]
          if (id === input.hostParticipantId) {
            expect(seat).toMatchObject({ balanceCents: 0, status: 'paid' })
            continue
          }
          const paid = input.payments
            .filter((payment) => payment.participantId === id)
            .reduce((sum, payment) => sum + payment.amountCents, 0)
          expect(seat.paidCents).toBe(paid)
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

  it('participant breakdown lines always match and sum to bill totals', () => {
    fc.assert(
      fc.property(arbitraryBillWithExtras, (input) => {
        const totals = calculateBillTotals(input)
        const breakdownInput = named(input)
        for (const { id } of input.participants) {
          const { lines, owedCents } = calculateParticipantBreakdown(
            breakdownInput,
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
