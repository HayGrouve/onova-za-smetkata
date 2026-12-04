import { describe, expect, it } from 'vitest'
import {
  ROUNDING_OVERPAY_CENTS,
  giveBackFirstText,
  lastRowOf,
  moneyStillToGiveBack,
  routeGiveBack,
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
const kept = (from: string, cents: number, paidAt: number): PaymentRecord => ({
  participantId: 'x',
  amountCents: 0,
  paidAt,
  keptFromParticipantId: from,
  keptCents: cents,
})

describe('seatOverpay', () => {
  it('is nothing while the seat paid at most its Share', () => {
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [cash(500, 1)] }),
    ).toEqual({ open: [], returned: [], kept: [], paidCents: 500 })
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
      kept: [],
      paidCents: 2000,
    })
  })

  it('has nothing open once everything went back', () => {
    const payments = [cash(1100, 1), refund('x', 800, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 300, payments })).toEqual({
      open: [],
      returned: [{ toId: 'x', cents: 800 }],
      kept: [],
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

describe('kept overpay („Задръж ги“)', () => {
  it('is no longer open, and is listed as kept', () => {
    const payments = [cash(1100, 1), kept('x', 800, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 300, payments })).toEqual({
      open: [],
      returned: [],
      kept: [{ toId: 'x', cents: 800 }],
      paidCents: 1100,
    })
  })

  it('counts against that sender only, like a refund', () => {
    // B covered X for 15 €, X paid 5 € cash, X's Units moved away; X
    // left their 5 € with the Host. B still gets 15 € back.
    const payments = [cash(500, 1), coveredBy('b', 1500, 2), kept('x', 500, 3)]
    expect(seatOverpay({ seatId: 'x', owedCents: 0, payments }).open).toEqual([
      { toId: 'b', cents: 1500 },
    ])
  })

  it('takes kept money off the newest payment of whoever kept it', () => {
    // B kept their 15 €; X's own 5 € is still to give back.
    const payments = [cash(500, 1), coveredBy('b', 1500, 2), kept('b', 1500, 3)]
    expect(seatOverpay({ seatId: 'x', owedCents: 0, payments }).open).toEqual([
      { toId: 'x', cents: 500 },
    ])
  })

  it('opens again when the Share grows back and shrinks again', () => {
    // Kept 2 €, then the seat owes 3 € less: 3 € more is open.
    const payments = [cash(1000, 1), kept('x', 200, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 500, payments }).open).toEqual(
      [{ toId: 'x', cents: 300 }],
    )
  })

  it('is left out of what finalize waits for', () => {
    const totals = {
      byParticipant: {
        x: { owedCents: 300 },
        y: { owedCents: 200 },
      },
    } as unknown as Parameters<typeof moneyStillToGiveBack>[0]['totals']
    const payments: PaymentRecord[] = [
      cash(1100, 1),
      kept('x', 800, 2),
      { participantId: 'y', amountCents: 500, paidAt: 1 },
    ]
    expect(moneyStillToGiveBack({ totals, payments })).toEqual([
      { toId: 'y', cents: 300 },
    ])
    expect(
      moneyStillToGiveBack({
        totals,
        payments: payments.filter((p) => p.keptCents === undefined),
      }),
    ).toEqual([
      { toId: 'x', cents: 800 },
      { toId: 'y', cents: 300 },
    ])
  })
})

describe('a few cents over is rounding', () => {
  it.each([
    ['0,09 € over', [cash(509, 1)], []],
    ['0,10 € over', [cash(510, 1)], [{ toId: 'x', cents: 10 }]],
    [
      'two senders, one under the limit',
      [cash(509, 1), coveredBy('b', 50, 2)],
      [{ toId: 'b', cents: 50 }],
    ],
    [
      'two senders, the newest under the limit',
      [cash(520, 1), coveredBy('b', 5, 2)],
      [{ toId: 'x', cents: 20 }],
    ],
    [
      'two senders, both under the limit',
      [cash(505, 1), coveredBy('b', 8, 2)],
      [],
    ],
  ] as const)('%s', (_, payments, open) => {
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [...payments] })
        .open,
    ).toEqual(open)
  })

  it('is one limit, and finalize does not wait for it', () => {
    expect(ROUNDING_OVERPAY_CENTS).toBe(10)
    const totals = {
      byParticipant: { x: { owedCents: 500 }, y: { owedCents: 300 } },
    } as unknown as Parameters<typeof moneyStillToGiveBack>[0]['totals']
    const payments: PaymentRecord[] = [
      cash(509, 1),
      { participantId: 'y', amountCents: 309, paidAt: 1 },
    ]
    expect(moneyStillToGiveBack({ totals, payments })).toEqual([])
  })
})

describe('kept money follows the Share', () => {
  it('shrinks when the tip goes back up after a keep', () => {
    const payments = [cash(1210, 1), kept('x', 880, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 340, payments })).toEqual({
      open: [],
      returned: [],
      kept: [{ toId: 'x', cents: 870 }],
      paidCents: 1210,
    })
  })

  it('is gone once the Share grows past what was paid', () => {
    // Ани paid 20,00 €, Share 11,20 €, kept 8,80 €; Share becomes 25,00 €.
    const payments = [cash(2000, 1), kept('x', 880, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 2500, payments })).toEqual({
      open: [],
      returned: [],
      kept: [],
      paidCents: 2000,
    })
  })

  it('is capped by sender, newest keep first', () => {
    const payments = [
      cash(500, 1),
      coveredBy('b', 1500, 2),
      kept('x', 500, 3),
      kept('b', 1500, 4),
    ]
    // 12,00 € of Share now: 8,00 € above it, all of it B's newer keep.
    expect(
      seatOverpay({ seatId: 'x', owedCents: 1200, payments }).kept,
    ).toEqual([{ toId: 'b', cents: 800 }])
  })
})

describe('lastRowOf', () => {
  it.each([
    ['nothing', [], null],
    ['a payment', [cash(500, 1)], { kind: 'payment', toId: null }],
    [
      'a refund',
      [cash(500, 1), refund('b', 200, 2)],
      { kind: 'refund', toId: 'b' },
    ],
    [
      'kept money',
      [cash(500, 1), kept('x', 200, 2)],
      { kind: 'kept', toId: 'x' },
    ],
    [
      'a newer payment',
      [kept('x', 200, 1), cash(500, 2)],
      { kind: 'payment', toId: null },
    ],
  ] as const)('after %s', (_, payments, last) => {
    expect(lastRowOf(payments, 'x')).toEqual(last)
  })

  it('reads only this seat and breaks ties by creation time', () => {
    const payments: PaymentRecord[] = [
      { ...refund('x', 100, 5), _creationTime: 2 },
      { ...cash(300, 5), _creationTime: 1 },
      { participantId: 'y', amountCents: 50, paidAt: 9 },
    ]
    expect(lastRowOf(payments, 'x')?.kind).toBe('refund')
    expect(lastRowOf(payments, 'y')?.kind).toBe('payment')
  })
})

describe('routeGiveBack', () => {
  const route = (
    seats: Array<{
      seatId: string
      open: Array<{ toId: string; cents: number }>
    }>,
  ) => routeGiveBack(seats)

  it.each([
    {
      name: 'own money stays on the seat',
      seats: [{ seatId: 'a', open: [{ toId: 'a', cents: 100 }] }],
      a: {
        open: [{ toId: 'a', cents: 100, onSenderSlip: false }],
        waitingForMe: [],
      },
      toGiveBack: [{ toId: 'a', cents: 100 }],
    },
    {
      name: 'a covering sender with a Slip gets the button',
      seats: [
        { seatId: 'a', open: [{ toId: 'b', cents: 330 }] },
        { seatId: 'b', open: [] },
      ],
      a: {
        open: [{ toId: 'b', cents: 330, onSenderSlip: true }],
        waitingForMe: [],
      },
      b: { open: [], waitingForMe: [{ onSeatId: 'a', cents: 330 }] },
      toGiveBack: [{ toId: 'b', cents: 330 }],
    },
    {
      name: 'a sender with no Slip keeps the button on the seat',
      seats: [{ seatId: 'a', open: [{ toId: 'gone', cents: 50 }] }],
      a: {
        open: [{ toId: 'gone', cents: 50, onSenderSlip: false }],
        waitingForMe: [],
      },
      toGiveBack: [{ toId: 'gone', cents: 50 }],
    },
    {
      name: 'one person, two seats: summed for the footer',
      seats: [
        { seatId: 'a', open: [{ toId: 'b', cents: 100 }] },
        { seatId: 'c', open: [{ toId: 'b', cents: 200 }] },
        { seatId: 'b', open: [{ toId: 'b', cents: 5 }] },
      ],
      b: {
        open: [{ toId: 'b', cents: 5, onSenderSlip: false }],
        waitingForMe: [
          { onSeatId: 'a', cents: 100 },
          { onSeatId: 'c', cents: 200 },
        ],
      },
      toGiveBack: [{ toId: 'b', cents: 305 }],
    },
  ])('$name', ({ seats, a, b, toGiveBack }) => {
    const routing = route(seats)
    if (a) expect(routing.bySeat.get('a')).toEqual({ settledForMe: [], ...a })
    if (b) expect(routing.bySeat.get('b')).toEqual({ settledForMe: [], ...b })
    expect(routing.toGiveBack).toEqual(toGiveBack)
  })

  it('shows money given back or kept on the sender’s Slip too', () => {
    const routing = routeGiveBack([
      {
        seatId: 'maria',
        open: [],
        returned: [{ toId: 'bobi', cents: 330 }],
        kept: [
          { toId: 'ani', cents: 120 },
          { toId: 'maria', cents: 40 },
        ],
      },
      { seatId: 'bobi', open: [] },
      { seatId: 'ani', open: [] },
    ])
    expect(routing.bySeat.get('bobi')?.settledForMe).toEqual([
      { onSeatId: 'maria', cents: 330, kind: 'refund' },
    ])
    expect(routing.bySeat.get('ani')?.settledForMe).toEqual([
      { onSeatId: 'maria', cents: 120, kind: 'kept' },
    ])
    // Мария's own money stays on her own Slip only.
    expect(routing.bySeat.get('maria')?.settledForMe).toEqual([])
    expect(routing.toGiveBack).toEqual([])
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

describe('giveBackFirstText', () => {
  it('names one, two or three people', () => {
    expect(giveBackFirstText([{ name: 'Ани', amount: '1,50 €' }])).toBe(
      'Първо върни 1,50 € на Ани.',
    )
    expect(
      giveBackFirstText([
        { name: 'Ани', amount: '1,50 €' },
        { name: 'Боби', amount: '3,30 €' },
      ]),
    ).toBe('Първо върни 1,50 € на Ани и 3,30 € на Боби.')
    expect(
      giveBackFirstText([
        { name: 'Ани', amount: '1 €' },
        { name: 'Боби', amount: '2 €' },
        { name: 'Вики', amount: '3 €' },
      ]),
    ).toBe('Първо върни 1 € на Ани, 2 € на Боби и 3 € на Вики.')
  })
})
