import { describe, expect, it } from 'vitest'
import { calculateBillTotals } from './bill-calculations'
import type { BillTotals } from './bill-calculations'
import {
  ROUNDING_OVERPAY_CENTS,
  giveBackOf,
  moneyBackByPerson,
  moneyStillToGiveBack,
  overpayBySeat,
  seatOverpay,
  sentBySeat,
} from './overpay'
import type { PaymentRecord } from './overpay'

const cash = (cents: number, paidAt: number): PaymentRecord => ({
  participantId: 'x',
  amountCents: cents,
  paidAt,
})
const coveredBy = (
  sender: string,
  cents: number,
  paidAt: number,
): PaymentRecord => ({
  participantId: 'x',
  amountCents: cents,
  paidAt,
  paidByParticipantId: sender,
})
const refund = (to: string, cents: number, paidAt: number): PaymentRecord => ({
  participantId: 'x',
  amountCents: -cents,
  paidAt,
  refundToParticipantId: to,
})
/** Totals with only the Shares the overpay rule reads. */
const owing = (byId: Record<string, number>) =>
  ({
    byParticipant: Object.fromEntries(
      Object.entries(byId).map(([id, owedCents]) => [id, { owedCents }]),
    ),
  }) as unknown as BillTotals

describe('seatOverpay', () => {
  it('is nothing while the seat paid at most its Share', () => {
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [cash(500, 1)] }),
    ).toEqual({ open: [], returned: [], paidCents: 500 })
  })

  it('splits the overpay by sender, newest payment first', () => {
    // X paid 5 € cash, then B covered X for 15 €; X's Units moved away.
    const payments = [cash(500, 1), coveredBy('b', 1500, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 0, payments }).open).toEqual([
      { toId: 'b', cents: 1500 },
      { toId: 'x', cents: 500 },
    ])
    // With 6 € of Share left, only the newest money goes back.
    expect(seatOverpay({ seatId: 'x', owedCents: 600, payments }).open).toEqual(
      [{ toId: 'b', cents: 1400 }],
    )
  })

  it('takes a refund off the person it went to', () => {
    const payments = [
      cash(500, 1),
      coveredBy('b', 1500, 2),
      refund('b', 1500, 3),
    ]
    expect(seatOverpay({ seatId: 'x', owedCents: 0, payments })).toEqual({
      open: [{ toId: 'x', cents: 500 }],
      returned: [{ toId: 'b', cents: 1500 }],
      paidCents: 2000,
    })
  })

  it('has nothing open once everything went back', () => {
    const payments = [cash(1100, 1), refund('x', 800, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 300, payments })).toEqual({
      open: [],
      returned: [{ toId: 'x', cents: 800 }],
      paidCents: 1100,
    })
  })

  it('ignores other seats and breaks paidAt ties by creation time', () => {
    const payments: PaymentRecord[] = [
      { ...coveredBy('a', 300, 5), _creationTime: 1 },
      { ...coveredBy('b', 300, 5), _creationTime: 2 },
      { participantId: 'y', amountCents: 999, paidAt: 9 },
    ]
    expect(seatOverpay({ seatId: 'x', owedCents: 400, payments }).open).toEqual(
      [{ toId: 'b', cents: 200 }],
    )
  })
})

describe('a few cents over is rounding, per sender across the bill', () => {
  it('keeps every cent on the seat itself', () => {
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [cash(505, 1)] })
        .open,
    ).toEqual([{ toId: 'x', cents: 5 }])
  })

  it.each([
    ['0,09 € over', { x: [cash(509, 1)] }, []],
    ['0,10 € over', { x: [cash(510, 1)] }, [{ toId: 'x', cents: 10 }]],
    [
      'two senders, one under the limit',
      { x: [cash(509, 1), coveredBy('b', 50, 2)] },
      [{ toId: 'b', cents: 50 }],
    ],
    [
      'two senders, both under the limit',
      { x: [cash(505, 1), coveredBy('b', 8, 2)] },
      [],
    ],
  ] as const)('%s', (_, rows, open) => {
    expect(
      moneyStillToGiveBack({
        totals: owing({ x: 500 }),
        payments: [...rows.x],
      }),
    ).toEqual(open)
  })

  it('sums a sender over every seat before the limit', () => {
    // B covered three seats, 5 cents over on each: 0,15 € to give back.
    const on = (seatId: string, cents: number): PaymentRecord => ({
      participantId: seatId,
      amountCents: cents,
      paidAt: 1,
      paidByParticipantId: 'b',
    })
    const totals = owing({ x: 500, y: 500, z: 500, b: 0 })
    const payments = [on('x', 505), on('y', 505), on('z', 505)]
    expect(moneyStillToGiveBack({ totals, payments })).toEqual([
      { toId: 'b', cents: 15 },
    ])
    // Each seat keeps its part, for the note on that seat.
    expect(overpayBySeat({ totals, payments }).get('y')?.open).toEqual([
      { toId: 'b', cents: 5 },
    ])
  })

  it('drops a sender just under the limit in total, on every seat', () => {
    // B: 3 + 3 + 3 cents is rounding; X's own 10 cents is not.
    const totals = owing({ x: 500, y: 500, z: 500, b: 0 })
    const payments: PaymentRecord[] = [
      cash(510, 1),
      coveredBy('b', 3, 2),
      {
        participantId: 'y',
        amountCents: 503,
        paidAt: 1,
        paidByParticipantId: 'b',
      },
      {
        participantId: 'z',
        amountCents: 503,
        paidAt: 1,
        paidByParticipantId: 'b',
      },
    ]
    const bySeat = overpayBySeat({ totals, payments })
    expect(bySeat.get('x')?.open).toEqual([{ toId: 'x', cents: 10 }])
    expect(bySeat.get('y')?.open).toEqual([])
    expect(moneyStillToGiveBack({ totals, payments })).toEqual([
      { toId: 'x', cents: 10 },
    ])
  })

  it('catches a Host drink that shrinks ten tips by 5 cents each', () => {
    // Боби paid for ten seats; then the Host adds a 10 € drink, so each
    // seat's tip drops from 0,15 € to 0,10 €: Боби is 0,50 € over.
    const guests = Array.from({ length: 10 }, (_, i) => `g${i}`)
    const input = {
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'bobi', sortOrder: 1 },
        ...guests.map((id, i) => ({ id, sortOrder: i + 2 })),
      ],
      items: guests.map((id) => ({
        id: `food-${id}`,
        unitPriceCents: 200,
        quantity: 1,
      })),
      assignments: guests.map((id) => ({
        itemId: `food-${id}`,
        participantId: id,
        unitIndex: 0,
      })),
      payments: guests.map((id) => ({
        participantId: id,
        amountCents: 215,
        paidAt: 1,
        paidByParticipantId: 'bobi',
      })),
      tipCents: 150,
      hostParticipantId: 'host',
    }
    const before = calculateBillTotals(input)
    expect(before.byParticipant.g0.owedCents).toBe(215)
    expect(
      moneyStillToGiveBack({
        totals: before,
        payments: input.payments,
        hostParticipantId: 'host',
      }),
    ).toEqual([])

    const after = calculateBillTotals({
      ...input,
      items: [
        ...input.items,
        { id: 'drink', unitPriceCents: 1000, quantity: 1 },
      ],
      assignments: [
        ...input.assignments,
        { itemId: 'drink', participantId: 'host', unitIndex: 0 },
      ],
    })
    expect(after.byParticipant.g0.owedCents).toBe(210)
    expect(
      moneyStillToGiveBack({
        totals: after,
        payments: input.payments,
        hostParticipantId: 'host',
      }),
    ).toEqual([{ toId: 'bobi', cents: 50 }])
  })

  it('is one limit, and the Host is never overpaid', () => {
    expect(ROUNDING_OVERPAY_CENTS).toBe(10)
    const payments: PaymentRecord[] = [
      { participantId: 'h', amountCents: 900, paidAt: 1 },
    ]
    expect(
      moneyStillToGiveBack({
        totals: owing({ h: 0 }),
        payments,
        hostParticipantId: 'h',
      }),
    ).toEqual([])
  })
})

describe('moneyBackByPerson', () => {
  it('groups each person’s money by the seats it sits on', () => {
    expect(
      moneyBackByPerson([
        {
          seatId: 'maria',
          open: [{ toId: 'bobi', cents: 330 }],
          returned: [{ toId: 'ani', cents: 120 }],
        },
        {
          seatId: 'bobi',
          open: [{ toId: 'bobi', cents: 50 }],
          returned: [],
        },
        { seatId: 'ani', open: [], returned: [{ toId: 'ani', cents: 0 }] },
      ]),
    ).toEqual([
      {
        toId: 'bobi',
        open: [
          { seatId: 'maria', cents: 330 },
          { seatId: 'bobi', cents: 50 },
        ],
        returned: [],
      },
      { toId: 'ani', open: [], returned: [{ seatId: 'maria', cents: 120 }] },
    ])
  })
})

describe('sentBySeat', () => {
  it('counts what the seats paid and covered, not refunds', () => {
    const payments: PaymentRecord[] = [
      { participantId: 'me', amountCents: 300, paidAt: 1 },
      {
        participantId: 'bobi',
        amountCents: 400,
        paidAt: 1,
        paidByParticipantId: 'me',
      },
      { participantId: 'bobi', amountCents: 200, paidAt: 2 },
      {
        participantId: 'bobi',
        amountCents: -200,
        paidAt: 3,
        refundToParticipantId: 'me',
      },
    ]
    expect(sentBySeat(payments, 'me')).toBe(700)
  })

  it("does not count a Covered seat's own cash as sent by the covering phone", () => {
    // Мария pays 2,00 € in cash; Боби transfers 8,00 € for her.
    const payments: PaymentRecord[] = [
      { participantId: 'maria', amountCents: 200, paidAt: 1 },
      {
        participantId: 'maria',
        amountCents: 800,
        paidAt: 2,
        paidByParticipantId: 'bobi',
      },
    ]
    expect(sentBySeat(payments, 'bobi')).toBe(800)
  })
})

describe('giveBackOf', () => {
  it('lists each person once, and is nothing when nobody waits', () => {
    expect(giveBackOf([])).toBeNull()
    expect(
      giveBackOf([
        { name: 'Ани', amount: '8,80 €' },
        { name: 'Боби', amount: '3,30 €' },
      ]),
    ).toEqual({
      text: '8,80 € на Ани, 3,30 € на Боби',
      names: ['Ани', 'Боби'],
    })
  })
})
