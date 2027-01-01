import { describe, expect, it } from 'vitest'
import {
  addLine,
  changeExtras,
  changeLine,
  importReceipt,
  moneyMoves,
  removeLine,
  removeSeat,
  takeReceiptOff,
} from './money-moves'
import type {
  MoneyBill,
  MoneyChange,
  MoneyMove,
  SentPayment,
} from './money-moves'

/** Мария has the steak (20 €), Петър the salad (10 €), the Host a beer (10 €). */
function bill(overrides: Partial<MoneyBill> = {}): MoneyBill {
  return {
    bill: { hostParticipantId: 'host', tipCents: 400 },
    participants: [
      { _id: 'host', sortOrder: 0 },
      { _id: 'maria', sortOrder: 1 },
      { _id: 'petar', sortOrder: 2 },
    ],
    items: [
      { _id: 'steak', name: 'Пържола', unitPriceCents: 2000, quantity: 1 },
      { _id: 'salad', name: 'Салата', unitPriceCents: 1000, quantity: 1 },
      { _id: 'beer', name: 'Бира', unitPriceCents: 500, quantity: 2 },
    ],
    assignments: [
      { itemId: 'steak', participantId: 'maria', unitIndex: 0 },
      { itemId: 'salad', participantId: 'petar', unitIndex: 0 },
      { itemId: 'beer', participantId: 'host', unitIndex: 0 },
      { itemId: 'beer', participantId: 'host', unitIndex: 1 },
    ],
    payments: [{ participantId: 'maria', amountCents: 2200, paidAt: 1 }],
    ...overrides,
  }
}

const moves = (
  change: MoneyChange,
  data: MoneyBill = bill(),
  sent: SentPayment[] = [],
) => moneyMoves({ bill: data, change, sent })

const move = (
  seatId: string,
  how: MoneyMove['how'],
  rest: Partial<MoneyMove>,
): MoneyMove => ({
  seatId,
  how,
  owesCents: 0,
  backCents: 0,
  hadBackCents: 0,
  ...rest,
})

describe('whose sum a change moves after they paid', () => {
  it('names only who paid, with what they still owe or get back', () => {
    // The tip doubles: Мария's part of it goes from 2 € to 4 €.
    expect(moves(changeExtras({ tipCents: 800 }))).toEqual([
      move('maria', 'paid', { owesCents: 200 }),
    ])
    expect(moves(changeExtras({ discountCents: 1000 }))).toEqual([
      move('maria', 'paid', { backCents: 500 }),
    ])
    expect(
      moves(changeLine('steak', { unitPriceCents: 2500 })).map(
        ({ seatId }) => seatId,
      ),
    ).toEqual(['maria'])
  })

  it('counts a payment that waits for the Host, and who covered whom', () => {
    const sent = [
      {
        payerParticipantId: 'maria',
        seats: [
          { participantId: 'maria', cents: 2200 },
          { participantId: 'petar', cents: 1100 },
        ],
      },
    ]
    expect(
      moves(changeExtras({ tipCents: 800 }), bill({ payments: [] }), sent),
    ).toEqual([
      move('maria', 'sent', { owesCents: 200 }),
      move('petar', 'coveredSent', { owesCents: 100 }),
    ])
    // Петър's line goes: the money for it goes back to Мария, who sent it.
    expect(
      moves(
        removeLine('salad'),
        bill({ payments: [], bill: { hostParticipantId: 'host' } }),
        [
          {
            payerParticipantId: 'maria',
            seats: [
              { participantId: 'maria', cents: 2000 },
              { participantId: 'petar', cents: 1000 },
            ],
          },
        ],
      ),
    ).toEqual([move('maria', 'sent', { backCents: 1000 })])
  })

  it('a person who leaves a shared Unit leaves their part to who paid', () => {
    const shared = bill({
      bill: { hostParticipantId: 'host' },
      assignments: [
        { itemId: 'steak', participantId: 'maria', unitIndex: 0 },
        { itemId: 'steak', participantId: 'petar', unitIndex: 0 },
      ],
      payments: [
        { participantId: 'maria', amountCents: 1000, paidAt: 1 },
        // Money that came and went back leaves with the seat.
        { participantId: 'petar', amountCents: 300, paidAt: 2 },
        { participantId: 'petar', amountCents: -300, paidAt: 3 },
      ],
    })
    expect(moves(removeSeat('petar'), shared)).toEqual([
      move('maria', 'paid', { owesCents: 1000 }),
    ])
    // They had paid for Мария and got it all back, then she paid herself:
    // the payment and its return both leave with them.
    expect(
      moves(
        removeSeat('petar'),
        bill({
          bill: { hostParticipantId: 'host' },
          payments: [
            {
              participantId: 'maria',
              amountCents: 2000,
              paidAt: 1,
              paidByParticipantId: 'petar',
            },
            {
              participantId: 'maria',
              amountCents: -2000,
              paidAt: 2,
              refundToParticipantId: 'petar',
            },
            { participantId: 'maria', amountCents: 2000, paidAt: 3 },
          ],
        }),
      ),
    ).toEqual([])
    // Their own Units only become free.
    expect(moves(removeSeat('petar'), bill({ bill: {} }))).toEqual([])
  })

  it('is silent when nobody who paid is touched', () => {
    const noTip = bill({
      bill: { hostParticipantId: 'host' },
      payments: [{ participantId: 'maria', amountCents: 2000, paidAt: 1 }],
    })
    expect(
      moves(changeExtras({ tipCents: 800 }), bill({ payments: [] })),
    ).toEqual([])
    // Петър has not paid, and a new line has nobody on it.
    expect(moves(removeLine('salad'), noTip)).toEqual([])
    expect(moves(addLine({ unitPriceCents: 900, quantity: 2 }), noTip)).toEqual(
      [],
    )
    // A few cents are rounding: no phone would ask for them.
    expect(moves(changeExtras({ tipCents: 410 }))).toEqual([])
  })

  it('takes a Unit past the new count from its person', () => {
    const data = bill({
      bill: { hostParticipantId: 'host' },
      assignments: [{ itemId: 'beer', participantId: 'maria', unitIndex: 1 }],
      payments: [{ participantId: 'maria', amountCents: 500, paidAt: 1 }],
    })
    expect(moves(changeLine('beer', { quantity: 1 }), data)).toEqual([
      move('maria', 'paid', { backCents: 500 }),
    ])
  })

  it('follows a receipt read in and taken off again', () => {
    const lines = [{ unitPriceCents: 4000, quantity: 1 }]
    const printed = { discountCents: 0, serviceCents: 800 }
    const noTip = bill({
      bill: { hostParticipantId: 'host' },
      payments: [{ participantId: 'maria', amountCents: 2000, paidAt: 1 }],
    })
    // 8 € of service over 80 € of food: 2 € of it is Мария's.
    expect(
      moves(importReceipt({ lines, printed, mode: 'add' }), noTip),
    ).toEqual([move('maria', 'paid', { owesCents: 200 })])
    expect(
      moves(importReceipt({ lines, printed, mode: 'replace' }), noTip),
    ).toEqual([move('maria', 'paid', { backCents: 2000 })])

    const withSecond = bill({
      bill: { hostParticipantId: 'host', serviceCents: 800 },
      items: [
        ...noTip.items,
        {
          _id: 'fish',
          name: 'Риба',
          unitPriceCents: 4000,
          quantity: 1,
          receiptId: 'r2',
        },
      ],
      payments: [{ participantId: 'maria', amountCents: 2200, paidAt: 1 }],
    })
    const receipt = { _id: 'r2', serviceCents: 800 }
    expect(
      moves(takeReceiptOff({ itemIds: ['fish'], receipt }), withSecond),
    ).toEqual([move('maria', 'paid', { backCents: 200 })])
    // Only the photo goes: its lines, and so its service charge, stay.
    expect(moves(takeReceiptOff({ itemIds: [], receipt }), withSecond)).toEqual(
      [],
    )
  })

  it('leaves out somebody who got all their money back', () => {
    const returned = bill({
      payments: [
        { participantId: 'maria', amountCents: 2200, paidAt: 1 },
        {
          participantId: 'maria',
          amountCents: -2200,
          paidAt: 2,
          refundToParticipantId: 'maria',
        },
      ],
    })
    expect(moves(changeExtras({ tipCents: 800 }), returned)).toEqual([])
  })

  it('says the whole sum when money is already to go back', () => {
    // Мария's Share is 22 €; she gave 27 €.
    const over = bill({
      payments: [{ participantId: 'maria', amountCents: 2700, paidAt: 1 }],
    })
    expect(moves(changeExtras({ tipCents: 200 }), over)).toEqual([
      move('maria', 'paid', { hadBackCents: 500, backCents: 600 }),
    ])
    expect(moves(changeExtras({ tipCents: 1600 }), over)).toEqual([
      move('maria', 'paid', { hadBackCents: 500, owesCents: 100 }),
    ])
  })

  it('never counts a Sent payment an older server does not split by seat', () => {
    const sent: SentPayment[] = [{ payerParticipantId: 'petar' }]
    expect(
      moves(changeExtras({ tipCents: 800 }), bill({ payments: [] }), sent),
    ).toEqual([])
  })

  it('does not ask over a few cents', () => {
    const data = bill({
      payments: [{ participantId: 'maria', amountCents: 1000, paidAt: 1 }],
    })
    expect(moves(changeExtras({ tipCents: 406 }), data)).toEqual([])
  })
})
