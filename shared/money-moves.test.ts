import { describe, expect, it } from 'vitest'
import {
  addLine,
  changeExtras,
  changeLine,
  importReceipt,
  moneyMoves,
  removeLine,
  takeReceiptOff,
} from './money-moves'
import type { MoneyBill, MoneyChange, SentPayment } from './money-moves'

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

describe('whose sum a change moves after they paid', () => {
  it('names only who paid, with what they still owe or get back', () => {
    // The tip doubles: Мария's part of it goes from 2 € to 4 €.
    expect(moves(changeExtras({ tipCents: 800 }))).toEqual([
      { seatId: 'maria', how: 'paid', kind: 'owesMore', cents: 200 },
    ])
    expect(moves(changeExtras({ discountCents: 1000 }))).toEqual([
      { seatId: 'maria', how: 'paid', kind: 'getsBack', cents: 500 },
    ])
    expect(moves(changeLine('steak', { unitPriceCents: 2500 }))).toMatchObject([
      { seatId: 'maria', kind: 'owesMore' },
    ])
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
      { seatId: 'maria', how: 'sent', kind: 'owesMore', cents: 200 },
      { seatId: 'petar', how: 'covered', kind: 'owesMore', cents: 100 },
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
    ).toEqual([{ seatId: 'maria', how: 'sent', kind: 'getsBack', cents: 1000 }])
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
      { seatId: 'maria', how: 'paid', kind: 'getsBack', cents: 500 },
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
    ).toEqual([{ seatId: 'maria', how: 'paid', kind: 'owesMore', cents: 200 }])
    expect(
      moves(importReceipt({ lines, printed, mode: 'replace' }), noTip),
    ).toEqual([{ seatId: 'maria', how: 'paid', kind: 'getsBack', cents: 2000 }])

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
    ).toEqual([{ seatId: 'maria', how: 'paid', kind: 'getsBack', cents: 200 }])
    // Only the photo goes: its lines, and so its service charge, stay.
    expect(moves(takeReceiptOff({ itemIds: [], receipt }), withSecond)).toEqual(
      [],
    )
  })
})
