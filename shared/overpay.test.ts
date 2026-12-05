import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { calculateBillTotals } from './bill-calculations'
import type { BillTotals } from './bill-calculations'
import {
  ROUNDING_OVERPAY_CENTS,
  giveBackOf,
  moneyBackByPerson,
  moneyStillToGiveBack,
  coveringSenderOf,
  newestRefund,
  overpayBySeat,
  seatOverpay,
  settleBySender,
  netSentBySeat,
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

describe('coveringSenderOf', () => {
  it('names the one other person whose money paid the seat', () => {
    expect(coveringSenderOf([coveredBy('b', 330, 1)], 'x')).toBe('b')
    expect(coveringSenderOf([cash(330, 1)], 'x')).toBeNull()
    expect(
      coveringSenderOf([cash(100, 1), coveredBy('b', 230, 2)], 'x'),
    ).toBeNull()
    expect(
      coveringSenderOf([coveredBy('a', 100, 1), coveredBy('b', 230, 2)], 'x'),
    ).toBeNull()
    expect(coveringSenderOf([], 'x')).toBeNull()
  })
})

describe('netSentBySeat', () => {
  it('takes what was given back off what was sent', () => {
    // Боби pays his 3,30 € and 3,30 € for Мария, whose Share is 0; the Host
    // gives the 3,30 € back.
    const payments: PaymentRecord[] = [
      { participantId: 'bobi', amountCents: 330, paidAt: 1 },
      {
        participantId: 'maria',
        amountCents: 330,
        paidAt: 1,
        paidByParticipantId: 'bobi',
      },
    ]
    expect(netSentBySeat(payments, 'bobi')).toBe(660)
    const refunded: PaymentRecord[] = [
      ...payments,
      {
        participantId: 'maria',
        amountCents: -330,
        paidAt: 2,
        refundToParticipantId: 'bobi',
      },
    ]
    expect(netSentBySeat(refunded, 'bobi')).toBe(330)
    expect(netSentBySeat(refunded, 'maria')).toBe(0)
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

describe('shortfalls settle per sender, the mirror of overpay', () => {
  const settle = (owed: Record<string, number>, payments: PaymentRecord[]) =>
    settleBySender({
      seats: Object.entries(owed).map(([seatId, owedCents]) => ({
        seatId,
        owedCents,
      })),
      payments,
    })
  const own = (seatId: string, cents: number): PaymentRecord => ({
    participantId: seatId,
    amountCents: cents,
    paidAt: 1,
  })
  const by = (
    sender: string,
    seatId: string,
    cents: number,
  ): PaymentRecord => ({
    participantId: seatId,
    amountCents: cents,
    paidAt: 1,
    paidByParticipantId: sender,
  })

  it.each([
    ['0,01 € short', 101, 100, 1],
    ['0,09 € short', 109, 100, 9],
    ['0,10 € short', 110, 100, 0],
    ['nothing paid yet', 5, 0, 0],
    ['paid in full', 100, 100, 0],
  ])('one seat, its own money: %s', (_, owedCents, paidCents, forgiven) => {
    const payments = paidCents > 0 ? [own('x', paidCents)] : []
    expect(settle({ x: owedCents }, payments).get('x')?.forgivenCents).toBe(
      forgiven,
    )
  })

  it('does not forgive a seat whose money all went back', () => {
    const payments: PaymentRecord[] = [own('x', 100), refund('x', 100, 2)]
    expect(settle({ x: 5 }, payments).get('x')?.forgivenCents).toBe(0)
  })

  it('adds one sender’s shortfalls over every seat before the limit', () => {
    // A phone paid for itself and 11 Covered seats; then a 9,95 € line went
    // away and every seat is 0,09 € short: 1,08 € still owed, not nothing.
    const seats = ['p', ...Array.from({ length: 11 }, (_, i) => `c${i}`)]
    const owed = Object.fromEntries(seats.map((id) => [id, 509]))
    const payments = seats.map((id) => by('p', id, 500))
    const settled = settle(owed, payments)
    for (const id of seats) expect(settled.get(id)?.forgivenCents).toBe(0)
    // One sender 3 cents short on three seats (0,09 €) is rounding.
    const few = settle(
      { p: 503, c0: 503, c1: 503 },
      ['p', 'c0', 'c1'].map((id) => by('p', id, 500)),
    )
    expect([...few.values()].map((seat) => seat.forgivenCents)).toEqual([
      3, 3, 3,
    ])
  })

  it('nets a sender’s overpay against their shortfall', () => {
    // B paid for himself and X; a 0,50 € item moved off B: B is 0,47 € over,
    // X is 0,09 € short. „Върнах ги“ asks for 0,38 €, and X reads paid.
    const owed = { b: 453, x: 509 }
    const payments = [own('b', 500), by('b', 'x', 500)]
    const settled = settle(owed, payments)
    expect(settled.get('b')?.open).toEqual([{ toId: 'b', cents: 38 }])
    expect(settled.get('x')?.forgivenCents).toBe(9)
    expect(moneyStillToGiveBack({ totals: owing(owed), payments })).toEqual([
      { toId: 'b', cents: 38 },
    ])
    // After „Върнах ги“ for 0,38 €, B is 9 cents over and X 9 short: even.
    const after = settle(owed, [
      ...payments,
      { ...refund('b', 38, 2), participantId: 'b' },
    ])
    expect(after.get('b')?.open).toEqual([])
    expect(after.get('x')?.forgivenCents).toBe(9)
  })

  it('does not net a sender who still owes', () => {
    // B 0,20 € over on his seat, X 0,40 € short: X owes all 0,40 € and B
    // gets his 0,20 € back.
    const settled = settle({ b: 480, x: 540 }, [
      own('b', 500),
      by('b', 'x', 500),
    ])
    expect(settled.get('b')?.open).toEqual([{ toId: 'b', cents: 20 }])
    expect(settled.get('x')?.forgivenCents).toBe(0)
    // 0,05 € over is rounding on its own; X still owes all 0,40 €.
    const tiny = settle({ b: 495, x: 540 }, [own('b', 500), by('b', 'x', 500)])
    expect(tiny.get('b')?.open).toEqual([])
    expect(tiny.get('x')?.forgivenCents).toBe(0)
  })

  it('paying what a seat shows never moves the other numbers', () => {
    // Боби sent 30 € for himself (Share 20 €) and Мария (10 €). Then Боби
    // drops a 6 € item (Share 14 €: 6 € over) and Мария claims an 8 €
    // dessert (Share 18 €: 8 € short).
    const owed = { bobi: 1400, maria: 1800 }
    const sent = [own('bobi', 2000), by('bobi', 'maria', 1000)]
    const state = (payments: PaymentRecord[]) => {
      const settled = settle(owed, payments)
      const paid = (id: string) =>
        payments
          .filter((row) => row.participantId === id)
          .reduce((sum, row) => sum + row.amountCents, 0)
      return {
        mariaLeft:
          owed.maria - paid('maria') - settled.get('maria')!.forgivenCents,
        bobiBack: moneyStillToGiveBack({ totals: owing(owed), payments }),
      }
    }
    expect(state(sent)).toEqual({
      mariaLeft: 800,
      bobiBack: [{ toId: 'bobi', cents: 600 }],
    })
    // Мария pays 2,00 €: 6,00 € left, Боби still gets 6,00 € back.
    const two = [...sent, { ...own('maria', 200), paidAt: 2 }]
    expect(state(two)).toEqual({
      mariaLeft: 600,
      bobiBack: [{ toId: 'bobi', cents: 600 }],
    })
    // She pays the rest she was shown: nothing left, Боби's 6,00 € unchanged.
    expect(state([...two, { ...own('maria', 600), paidAt: 3 }])).toEqual({
      mariaLeft: 0,
      bobiBack: [{ toId: 'bobi', cents: 600 }],
    })
  })

  it('a refunded payment does not make its sender own the shortfall', () => {
    // X paid 10,00 €; Боби covered X for 5,00 € and got it back; X's Share
    // rose to 10,50 €. Боби is also 0,60 € over on his own seat.
    const payments: PaymentRecord[] = [
      own('x', 1000),
      { ...by('bobi', 'x', 500), paidAt: 2 },
      { ...refund('bobi', 500, 3), participantId: 'x' },
      own('bobi', 560),
    ]
    const settled = settle({ x: 1050, bobi: 500 }, payments)
    expect(settled.get('x')?.forgivenCents).toBe(0)
    expect(settled.get('bobi')?.open).toEqual([{ toId: 'bobi', cents: 60 }])
  })

  it('puts a shortfall on the newest sender with money on the seat', () => {
    // X paid 2,00 € cash, then B covered the rest: B is the one 0,20 € short.
    // B is also 0,15 € over on Y, so B nets 0,05 € short: rounding. Were the
    // shortfall X's, X would owe 0,20 € and B would get 0,15 € back.
    const payments: PaymentRecord[] = [
      own('x', 200),
      { ...by('b', 'x', 300), paidAt: 2 },
      by('b', 'y', 115),
    ]
    const settled = settle({ x: 520, y: 100 }, payments)
    expect(settled.get('x')?.forgivenCents).toBe(20)
    expect(settled.get('y')?.open).toEqual([])
  })

  it('reads paid with nothing left on the bill, and the Host absorbs it', () => {
    const totals = calculateBillTotals({
      participants: [
        { id: 'host', sortOrder: 0 },
        { id: 'ani', sortOrder: 1 },
        { id: 'bobi', sortOrder: 2 },
      ],
      items: [{ id: 'soup', unitPriceCents: 100, quantity: 2 }],
      assignments: [
        { itemId: 'soup', participantId: 'ani', unitIndex: 0 },
        { itemId: 'soup', participantId: 'bobi', unitIndex: 1 },
      ],
      payments: [
        { participantId: 'ani', amountCents: 99 },
        { participantId: 'bobi', amountCents: 90 },
      ],
      hostParticipantId: 'host',
    })
    expect(totals.byParticipant.ani).toMatchObject({
      owedCents: 100,
      balanceCents: 0,
      status: 'paid',
    })
    expect(totals.byParticipant.bobi).toMatchObject({
      balanceCents: 10,
      status: 'partial',
    })
    // The Host's Share does not change: it simply collects a cent less.
    expect(totals.byParticipant.host.owedCents).toBe(0)
  })
})

describe('newestRefund', () => {
  it('is the newest tap to that person, over every seat it wrote', () => {
    const back = (seat: string, to: string, cents: number, paidAt: number) => ({
      participantId: seat,
      amountCents: -cents,
      paidAt,
      refundToParticipantId: to,
    })
    const payments: PaymentRecord[] = [
      back('maria', 'bobi', 150, 1),
      back('maria', 'bobi', 200, 2),
      back('bobi', 'bobi', 30, 2),
      back('maria', 'ani', 999, 3),
    ]
    expect(newestRefund(payments, 'bobi')).toEqual({ paidAt: 2, cents: 230 })
    expect(newestRefund(payments, 'vicky')).toBeNull()
  })
})

describe('settleBySender, for any bill', () => {
  const SEATS = ['a', 'b', 'c', 'd']
  const arbitraryBill = fc.record({
    owed: fc.array(fc.integer({ min: 0, max: 2000 }), {
      minLength: SEATS.length,
      maxLength: SEATS.length,
    }),
    rows: fc.array(
      fc.record({
        seat: fc.integer({ min: 0, max: SEATS.length - 1 }),
        sender: fc.integer({ min: 0, max: SEATS.length - 1 }),
        cents: fc.integer({ min: 1, max: 1500 }),
      }),
      { maxLength: 8 },
    ),
    refundTo: fc.option(fc.integer({ min: 0, max: SEATS.length - 1 })),
    payAt: fc.integer({ min: 0, max: SEATS.length - 1 }),
  })
  const seatsOf = (owed: number[]) =>
    SEATS.map((seatId, i) => ({ seatId, owedCents: owed[i] }))
  const toPayments = (
    rows: Array<{ seat: number; sender: number; cents: number }>,
  ): PaymentRecord[] =>
    rows.map((row, i) => ({
      participantId: SEATS[row.seat],
      amountCents: row.cents,
      paidAt: i + 1,
      ...(row.sender === row.seat
        ? {}
        : { paidByParticipantId: SEATS[row.sender] }),
    }))
  const remainingOf = (
    owed: number[],
    payments: readonly PaymentRecord[],
    settled: ReturnType<typeof settleBySender>,
  ) =>
    SEATS.map(
      (id, i) =>
        owed[i] -
        payments
          .filter((row) => row.participantId === id)
          .reduce((sum, row) => sum + row.amountCents, 0) -
        settled.get(id)!.forgivenCents,
    )
  const giveBackOfAll = (settled: ReturnType<typeof settleBySender>) => {
    const by: Record<string, number> = {}
    for (const seat of settled.values()) {
      for (const back of seat.open)
        by[back.toId] = (by[back.toId] ?? 0) + back.cents
    }
    return by
  }
  /** The Host's „Върнах ги“: one refund row per seat for the open lines. */
  const giveBackTo = (
    to: string,
    settled: ReturnType<typeof settleBySender>,
    paidAt: number,
  ): PaymentRecord[] =>
    [...settled].flatMap(([seatId, seat]) =>
      seat.open
        .filter((back) => back.toId === to)
        .map((back) => ({
          participantId: seatId,
          amountCents: -back.cents,
          paidAt,
          refundToParticipantId: to,
        })),
    )

  it('keeps every rule', () => {
    fc.assert(
      fc.property(arbitraryBill, ({ owed, rows, refundTo, payAt }) => {
        let payments = toPayments(rows)
        let settled = settleBySender({ seats: seatsOf(owed), payments })
        if (refundTo !== null) {
          payments = [
            ...payments,
            ...giveBackTo(SEATS[refundTo], settled, rows.length + 1),
          ]
          settled = settleBySender({ seats: seatsOf(owed), payments })
          // Nothing stays open after a full refund.
          expect(giveBackOfAll(settled)[SEATS[refundTo]] ?? 0).toBe(0)
        }

        // No seat is forgiven more than it is short.
        const remaining = remainingOf(owed, payments, settled)
        for (const [i, id] of SEATS.entries()) {
          const seat = settled.get(id)!
          expect(seat.forgivenCents).toBeGreaterThanOrEqual(0)
          expect(seat.forgivenCents).toBeLessThanOrEqual(
            Math.max(0, remaining[i] + seat.forgivenCents),
          )
        }

        // Per sender, money hidden either way stays within ±9 cents.
        const rawOver: Record<string, number> = {}
        for (const { seatId, owedCents } of seatsOf(owed)) {
          for (const back of seatOverpay({ seatId, owedCents, payments }).open)
            rawOver[back.toId] = (rawOver[back.toId] ?? 0) + back.cents
        }
        const shown = giveBackOfAll(settled)
        for (const sender of SEATS) {
          const forgiven = [...settled.values()]
            .filter((seat) => seat.shortfall?.toId === sender)
            .reduce((sum, seat) => sum + seat.forgivenCents, 0)
          const hidden =
            (rawOver[sender] ?? 0) - (shown[sender] ?? 0) - forgiven
          expect(Math.abs(hidden)).toBeLessThan(ROUNDING_OVERPAY_CENTS)
        }

        // Paying exactly what a seat shows never raises another number.
        const due = remaining[payAt]
        if (due > 0) {
          const paid = [
            ...payments,
            {
              participantId: SEATS[payAt],
              amountCents: due,
              paidAt: rows.length + 2,
            },
          ]
          const after = settleBySender({ seats: seatsOf(owed), payments: paid })
          const left = remainingOf(owed, paid, after)
          expect(left[payAt]).toBe(0)
          for (const i of SEATS.keys()) {
            expect(left[i]).toBeLessThanOrEqual(Math.max(0, remaining[i]))
          }
          const back = giveBackOfAll(after)
          for (const sender of SEATS) {
            expect(back[sender] ?? 0).toBeLessThanOrEqual(shown[sender] ?? 0)
          }
        }
      }),
      { numRuns: 400 },
    )
  })
})
