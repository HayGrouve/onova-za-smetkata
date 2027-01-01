import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { calculateBillTotals } from './bill-calculations'
import type { BillTotals } from './bill-calculations'
import {
  ROUNDING_OVERPAY_CENTS,
  coveringSenderOf,
  giveBackOf,
  moneyBackByPerson,
  moneyStillToGiveBack,
  netSentBySeat,
  newestRefund,
  overpayBySeat,
  seatOverpay,
  sentBySeat,
  settleBySender,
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
const owing = (byId: Record<string, number>) =>
  ({
    byParticipant: Object.fromEntries(
      Object.entries(byId).map(([id, owedCents]) => [id, { owedCents }]),
    ),
  }) as unknown as BillTotals
const own = (seatId: string, cents: number): PaymentRecord => ({
  participantId: seatId,
  amountCents: cents,
  paidAt: 1,
})
const by = (sender: string, seatId: string, cents: number): PaymentRecord => ({
  participantId: seatId,
  amountCents: cents,
  paidAt: 1,
  paidByParticipantId: sender,
})

describe('overpay and refunds', () => {
  it('seatOverpay allocates overpay newest-payment-first, breaks ties by creationTime, and deducts refunds per recipient', () => {
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [cash(500, 1)] }),
    ).toEqual({ open: [], returned: [], paidCents: 500 })

    const payments = [cash(500, 1), coveredBy('b', 1500, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 600, payments }).open).toEqual(
      [{ toId: 'b', cents: 1400 }],
    )
    expect(
      seatOverpay({
        seatId: 'x',
        owedCents: 0,
        payments: [...payments, refund('b', 1500, 3)],
      }),
    ).toEqual({
      open: [{ toId: 'x', cents: 500 }],
      returned: [{ toId: 'b', cents: 1500 }],
      paidCents: 2000,
    })

    const tied: PaymentRecord[] = [
      { ...coveredBy('a', 300, 5), _creationTime: 1 },
      { ...coveredBy('b', 300, 5), _creationTime: 2 },
      { participantId: 'y', amountCents: 999, paidAt: 9 },
    ]
    expect(
      seatOverpay({ seatId: 'x', owedCents: 400, payments: tied }).open,
    ).toEqual([{ toId: 'b', cents: 200 }])
  })

  it.each<[string, number, PaymentRecord[], Record<string, number>]>([
    [
      'money sent after a refund goes back first',
      300,
      [
        coveredBy('b', 300, 1),
        refund('b', 300, 2),
        coveredBy('a', 300, 3),
        coveredBy('b', 300, 4),
      ],
      { b: 300 },
    ],
    [
      'inside one paidAt the row written first came first',
      300,
      [
        { ...coveredBy('b', 300, 1), _creationTime: 4 },
        { ...coveredBy('a', 300, 1), _creationTime: 3 },
        { ...refund('b', 300, 1), _creationTime: 2 },
        { ...coveredBy('b', 300, 1), _creationTime: 1 },
      ],
      { b: 300 },
    ],
    [
      'money without a paidAt was there before every refund',
      300,
      [
        coveredBy('b', 300, 4),
        coveredBy('a', 300, 3),
        refund('b', 300, 2),
        { ...coveredBy('b', 300, 1), paidAt: undefined },
      ],
      { b: 300 },
    ],
    [
      'a refund above its recipient’s money then takes their next money',
      100,
      [
        coveredBy('b', 100, 1),
        refund('b', 200, 2),
        coveredBy('b', 100, 3),
        coveredBy('a', 100, 4),
        coveredBy('b', 100, 5),
      ],
      { b: 100 },
    ],
    [
      'a refund above all its recipient’s money never adds money to the seat',
      0,
      [cash(500, 1), coveredBy('b', 100, 2), refund('b', 300, 3)],
      { x: 300 },
    ],
  ])('replays refunds in time order: %s', (_, owedCents, payments, open) => {
    const overpay = seatOverpay({ seatId: 'x', owedCents, payments })
    expect(
      Object.fromEntries(overpay.open.map((back) => [back.toId, back.cents])),
    ).toEqual(open)
  })

  it('leaves a shortfall to whoever paid last, not to a sender before an old refund', () => {
    const settled = settleBySender({
      seats: [
        { seatId: 'x', owedCents: 900 },
        { seatId: 'b', owedCents: 500 },
      ],
      payments: [
        coveredBy('a', 300, 1),
        refund('a', 300, 2),
        coveredBy('b', 300, 3),
        coveredBy('a', 300, 4),
        own('b', 800),
      ],
    })
    expect(settled.get('b')?.open).toEqual([{ toId: 'b', cents: 300 }])
    expect(settled.get('x')).toMatchObject({
      forgivenCents: 0,
      shortfall: { toId: 'a', cents: 300 },
    })
  })

  it('matches a cent-by-cent ledger for payments and refunds in any order (fast-check)', () => {
    const arbitrarySeat = fc.record({
      owedCents: fc.integer({ min: 0, max: 60 }),
      steps: fc.array(
        fc.record({
          person: fc.constantFrom('x', 'a', 'b'),
          cents: fc.integer({ min: 1, max: 20 }),
          back: fc.boolean(),
          sameMoment: fc.boolean(),
          /** Where the row lands in the list the rule is given. */
          place: fc.integer(),
        }),
        { maxLength: 12 },
      ),
    })
    fc.assert(
      fc.property(arbitrarySeat, ({ owedCents, steps }) => {
        // Who sent each cent on the seat, oldest first.
        const ledger: string[] = []
        const rows: Array<PaymentRecord & { place: number }> = []
        let paidAt = 1
        for (const [i, { person, back, place, ...step }] of steps.entries()) {
          const held = ledger.filter((sender) => sender === person).length
          const cents = back ? Math.min(step.cents, held) : step.cents
          if (cents === 0) continue
          if (!step.sameMoment) paidAt += 1
          for (let cent = 0; cent < cents; cent += 1) {
            if (back) ledger.splice(ledger.lastIndexOf(person), 1)
            else ledger.push(person)
          }
          rows.push({
            ...(back
              ? refund(person, cents, paidAt)
              : coveredBy(person, cents, paidAt)),
            _creationTime: i,
            place,
          })
        }
        const { open } = seatOverpay({
          seatId: 'x',
          owedCents,
          payments: rows.sort((a, b) => a.place - b.place),
        })
        const over = ledger.slice(owedCents)
        return ['x', 'a', 'b'].every(
          (person) =>
            (open.find((back) => back.toId === person)?.cents ?? 0) ===
            over.filter((sender) => sender === person).length,
        )
      }),
      { numRuns: 500 },
    )
  })

  it('drops rounding overpay under 10c per sender on a single seat, keeping raw cents on seatOverpay', () => {
    expect(ROUNDING_OVERPAY_CENTS).toBe(10)
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [cash(505, 1)] })
        .open,
    ).toEqual([{ toId: 'x', cents: 5 }])
    expect(
      moneyStillToGiveBack({
        totals: owing({ x: 500 }),
        payments: [cash(509, 1)],
      }),
    ).toEqual([])
    expect(
      moneyStillToGiveBack({
        totals: owing({ x: 500 }),
        payments: [cash(510, 1)],
      }),
    ).toEqual([{ toId: 'x', cents: 10 }])
  })

  it('sums a sender’s overpay across all seats before applying the 10c limit and never marks Host overpaid', () => {
    const totals = owing({ x: 500, y: 500, z: 500, b: 0 })
    const fifteen = [by('b', 'x', 505), by('b', 'y', 505), by('b', 'z', 505)]
    expect(moneyStillToGiveBack({ totals, payments: fifteen })).toEqual([
      { toId: 'b', cents: 15 },
    ])
    expect(overpayBySeat({ totals, payments: fifteen }).get('y')?.open).toEqual(
      [{ toId: 'b', cents: 5 }],
    )
    const nine = [by('b', 'x', 503), by('b', 'y', 503), by('b', 'z', 503)]
    expect(moneyStillToGiveBack({ totals, payments: nine })).toEqual([])

    expect(
      moneyStillToGiveBack({
        totals: owing({ h: 0 }),
        payments: [{ participantId: 'h', amountCents: 900, paidAt: 1 }],
        hostParticipantId: 'h',
      }),
    ).toEqual([])
  })

  it('groups open and returned money by person and formats giveBackOf', () => {
    expect(
      moneyBackByPerson([
        {
          seatId: 'maria',
          open: [{ toId: 'bobi', cents: 330 }],
          returned: [{ toId: 'ani', cents: 120 }],
        },
        { seatId: 'bobi', open: [{ toId: 'bobi', cents: 50 }], returned: [] },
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
    expect(giveBackOf([])).toBeNull()
    expect(giveBackOf([{ name: 'Ани', amount: '8,80 €' }])).toEqual({
      text: '8,80 € на Ани',
      names: ['Ани'],
    })
  })

  it('computes sentBySeat, netSentBySeat, newestRefund, and coveringSenderOf', () => {
    const payments: PaymentRecord[] = [
      { participantId: 'bobi', amountCents: 330, paidAt: 1 },
      {
        participantId: 'maria',
        amountCents: 330,
        paidAt: 1,
        paidByParticipantId: 'bobi',
      },
      {
        participantId: 'maria',
        amountCents: -200,
        paidAt: 2,
        refundToParticipantId: 'bobi',
      },
      {
        participantId: 'bobi',
        amountCents: -30,
        paidAt: 2,
        refundToParticipantId: 'bobi',
      },
    ]
    expect(sentBySeat(payments, 'bobi')).toBe(660)
    expect(netSentBySeat(payments, 'bobi')).toBe(430)
    expect(newestRefund(payments, 'bobi')).toEqual({ paidAt: 2, cents: 230 })
    expect(newestRefund(payments, 'vicky')).toBeNull()

    expect(coveringSenderOf([coveredBy('b', 330, 1)], 'x')).toBe('b')
    expect(
      coveringSenderOf([cash(100, 1), coveredBy('b', 230, 2)], 'x'),
    ).toBeNull()
  })

  it('settleBySender forgives rounding shortfalls under 10c but not unpaid or fully refunded seats', () => {
    const settle = (owed: Record<string, number>, payments: PaymentRecord[]) =>
      settleBySender({
        seats: Object.entries(owed).map(([seatId, owedCents]) => ({
          seatId,
          owedCents,
        })),
        payments,
      })

    expect(settle({ x: 109 }, [own('x', 100)]).get('x')?.forgivenCents).toBe(9)
    expect(settle({ x: 110 }, [own('x', 100)]).get('x')?.forgivenCents).toBe(0)
    expect(settle({ x: 5 }, []).get('x')?.forgivenCents).toBe(0)
    expect(
      settle({ x: 5 }, [own('x', 100), refund('x', 100, 2)]).get('x')
        ?.forgivenCents,
    ).toBe(0)
  })

  it('settleBySender nets sender overpay against their shortfall only when net overpaid', () => {
    const settle = (owed: Record<string, number>, payments: PaymentRecord[]) =>
      settleBySender({
        seats: Object.entries(owed).map(([seatId, owedCents]) => ({
          seatId,
          owedCents,
        })),
        payments,
      })

    const netted = settle({ b: 453, x: 509 }, [
      own('b', 500),
      by('b', 'x', 500),
    ])
    expect(netted.get('b')?.open).toEqual([{ toId: 'b', cents: 38 }])
    expect(netted.get('x')?.forgivenCents).toBe(9)

    const stillOwes = settle({ b: 480, x: 540 }, [
      own('b', 500),
      by('b', 'x', 500),
    ])
    expect(stillOwes.get('b')?.open).toEqual([{ toId: 'b', cents: 20 }])
    expect(stillOwes.get('x')?.forgivenCents).toBe(0)
  })

  it('integrates forgiven rounding shortfalls into calculateBillTotals without changing Host Share', () => {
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
      balanceCents: 0,
      status: 'paid',
    })
    expect(totals.byParticipant.bobi).toMatchObject({
      balanceCents: 10,
      status: 'partial',
    })
    expect(totals.byParticipant.host.owedCents).toBe(0)
  })

  it('settleBySender invariants hold for any bill (fast-check)', () => {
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
      const totalsBySender: Record<string, number> = {}
      for (const seat of settled.values()) {
        for (const back of seat.open)
          totalsBySender[back.toId] =
            (totalsBySender[back.toId] ?? 0) + back.cents
      }
      return totalsBySender
    }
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
          expect(giveBackOfAll(settled)[SEATS[refundTo]] ?? 0).toBe(0)
        }

        const remaining = remainingOf(owed, payments, settled)
        for (const [i, id] of SEATS.entries()) {
          const seat = settled.get(id)!
          expect(seat.forgivenCents).toBeGreaterThanOrEqual(0)
          expect(seat.forgivenCents).toBeLessThanOrEqual(
            Math.max(0, remaining[i] + seat.forgivenCents),
          )
        }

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
      { numRuns: 300 },
    )
  })
})
