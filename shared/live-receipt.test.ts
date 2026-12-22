import { describe, expect, it } from 'vitest'
import { calculateBillTotals } from './bill-calculations'
import {
  buildLiveReceipt,
  buildSeatLedger,
  seatPresenceLabel,
  seatStatus,
} from './live-receipt'
import type { LiveReceiptInput } from './live-receipt'

/** Host, Ани and Боби; two „Бира“ lines (one group) and a shared „Салата“. */
const bill = {
  hostParticipantId: 'host',
  tipCents: 0,
  participants: [
    { _id: 'host', name: 'Цвети', sortOrder: 0 },
    { _id: 'ani', name: 'Ани', sortOrder: 1 },
    { _id: 'bobi', name: 'Боби', sortOrder: 2 },
  ],
  items: [
    {
      _id: 'beer1',
      name: 'Бира',
      quantity: 2,
      sortOrder: 0,
      unitPriceCents: 300,
    },
    {
      _id: 'salad',
      name: 'Салата',
      quantity: 1,
      sortOrder: 1,
      unitPriceCents: 800,
    },
    {
      _id: 'beer2',
      name: 'бира ',
      quantity: 1,
      sortOrder: 2,
      unitPriceCents: 300,
    },
  ],
  assignments: [
    { itemId: 'beer1', participantId: 'ani', unitIndex: 0 },
    { itemId: 'salad', participantId: 'ani', unitIndex: 0 },
    { itemId: 'salad', participantId: 'bobi', unitIndex: 0 },
    { itemId: 'beer2', participantId: 'host', unitIndex: 0 },
  ],
}

function totalsWith(
  payments: Array<{ participantId: string; amountCents: number }>,
  assignments = bill.assignments,
) {
  return calculateBillTotals({
    participants: bill.participants.map((p) => ({
      id: p._id,
      sortOrder: p.sortOrder,
    })),
    items: bill.items.map((i) => ({
      id: i._id,
      unitPriceCents: i.unitPriceCents,
      quantity: i.quantity,
    })),
    assignments,
    payments,
    tipCents: bill.tipCents,
    hostParticipantId: bill.hostParticipantId,
  })
}

function receipt(overrides: Partial<LiveReceiptInput> = {}) {
  return buildLiveReceipt({
    ...bill,
    seatMoney: buildSeatLedger({ totals: totalsWith([]), sentRequests: [] }),
    joinedSeatIds: [],
    ...overrides,
  })
}

describe('the lines and the foot of the receipt', () => {
  it('groups identical lines and counts what nobody has taken', () => {
    const live = receipt()

    expect(live.lines.map((line) => [line.name, line.units.length])).toEqual([
      ['Бира', 3],
      ['Салата', 1],
    ])
    expect(live.membersOf({ itemId: 'salad', unitIndex: 0 })).toEqual([
      'ani',
      'bobi',
    ])
    expect(live.subtotalCents).toBe(1700)
    expect(live).toMatchObject({ totalUnits: 4, freeUnits: 1, freeCents: 300 })
  })
})

describe('seats around the table', () => {
  it('lists every seat in table order with its Units and presence', () => {
    const live = receipt({ joinedSeatIds: ['ani'] })

    expect(
      live.seats.map((seat) => [
        seat.name,
        seat.unitCount,
        seatPresenceLabel(seat),
      ]),
    ).toEqual([
      ['Цвети', 1, 'домакин'],
      ['Ани', 2, 'на масата, 2 бр.'],
      ['Боби', 1, 'линкът още не е отворен'],
    ])
  })

  it('a seat a phone added itself already opened the link: away, not „never opened“', () => {
    expect(
      seatPresenceLabel(
        { status: 'empty', joined: false, unitCount: 0 },
        { addedByGuest: true },
      ),
    ).toBe('излезе')
    expect(
      seatPresenceLabel(
        { status: 'owes', joined: true, unitCount: 1 },
        { addedByGuest: true },
      ),
    ).toBe('на масата, 1 бр.')
  })

  it('a Sent transfer marks its payer and every seat it covers as waiting', () => {
    const totals = totalsWith([])
    const ledger = buildSeatLedger({
      totals,
      sentRequests: [
        {
          _id: 'r1',
          totalCents: 1100,
          payerParticipantId: 'ani',
          coveredParticipantIds: ['bobi'],
        },
      ],
    })
    const live = receipt({ seatMoney: ledger })

    expect(live.seat('ani')).toMatchObject({
      status: 'pending',
      sent: { requestId: 'r1', payerId: 'ani' },
    })
    expect(live.seat('bobi')?.status).toBe('pending')
    expect(live.seat('host')?.status).toBe('host')
  })

  it('a paid seat is paid, a seat with nothing taken owes nothing', () => {
    const assignments = bill.assignments.filter(
      (a) => a.participantId !== 'bobi',
    )
    const live = receipt({
      assignments,
      seatMoney: buildSeatLedger({
        totals: totalsWith(
          [{ participantId: 'ani', amountCents: 1100 }],
          assignments,
        ),
        sentRequests: [],
      }),
    })

    expect(live.seat('ani')?.status).toBe('paid')
    expect(live.seat('bobi')?.status).toBe('empty')
    // Only the free „Бира“ is left to pay.
    expect(live.outstandingCents).toBe(300)
  })

  it('Outstanding counts the Guests and the free Units, never the Host', () => {
    const live = receipt()
    expect(live.seat('host')?.remainingCents).toBe(0)
    expect(live.freeWithExtrasCents).toBe(300)
    expect(live.outstandingCents).toBe(
      (live.seat('ani')?.remainingCents ?? 0) +
        (live.seat('bobi')?.remainingCents ?? 0) +
        300,
    )
  })

  it('counts the tip on free Units, so Outstanding is never 0 while one is left', () => {
    // 10% tip: the free 3,00 € beer carries 0,30 €.
    const tipped = { ...bill, tipCents: 170 }
    const payAll = [
      { participantId: 'ani', amountCents: 770 },
      { participantId: 'bobi', amountCents: 440 },
    ]
    const totals = calculateBillTotals({
      participants: tipped.participants.map((p) => ({
        id: p._id,
        sortOrder: p.sortOrder,
      })),
      items: tipped.items.map((i) => ({
        id: i._id,
        unitPriceCents: i.unitPriceCents,
        quantity: i.quantity,
      })),
      assignments: tipped.assignments,
      payments: payAll,
      tipCents: tipped.tipCents,
      hostParticipantId: tipped.hostParticipantId,
    })
    const live = buildLiveReceipt({
      ...tipped,
      seatMoney: buildSeatLedger({ totals, sentRequests: [] }),
      joinedSeatIds: [],
    })
    expect(live.seat('ani')?.remainingCents).toBe(0)
    expect(live.seat('bobi')?.remainingCents).toBe(0)
    expect(live.freeWithExtrasCents).toBe(330)
    expect(live.outstandingCents).toBe(330)
  })
})

describe('the Host and a Guest see the same receipt', () => {
  it('statuses agree except for transfers the Guest phone did not send', () => {
    const totals = totalsWith([{ participantId: 'ani', amountCents: 300 }])
    const sentByBobi = {
      _id: 'r2',
      totalCents: 400,
      payerParticipantId: 'bobi',
    }
    const host = receipt({
      seatMoney: buildSeatLedger({ totals, sentRequests: [sentByBobi] }),
    })
    // Ани's phone: the server tells it the money, but not Боби's transfer.
    const anisPhone = receipt({
      seatMoney: buildSeatLedger({ totals, sentRequests: [] }),
    })

    expect(host.seats.map((seat) => seat.status)).toEqual([
      'host',
      'owes',
      'pending',
    ])
    expect(anisPhone.seats.map((seat) => seat.status)).toEqual([
      'host',
      'owes',
      'owes',
    ])
    expect(anisPhone.outstandingCents).toBe(host.outstandingCents)
  })
})

describe('seatStatus', () => {
  it('needs money to owe anything', () => {
    expect(seatStatus({ isHost: false, money: undefined })).toBe('empty')
  })
})

describe('overpaid seats', () => {
  // Ани's Share is 3,00 beer + 4,00 half salad = 7,00 €.
  it('shows what a seat paid above its Share and counts it as paid', () => {
    const totals = totalsWith([{ participantId: 'ani', amountCents: 900 }])
    const ledger = buildSeatLedger({
      totals,
      sentRequests: [],
      payments: [{ participantId: 'ani', amountCents: 900, paidAt: 1 }],
    })
    expect(ledger.ani).toMatchObject({
      remainingCents: 0,
      overpaidCents: 200,
      overpaid: [{ toId: 'ani', cents: 200 }],
      paidCents: 900,
    })
    expect(seatStatus({ isHost: false, money: ledger.ani })).toBe('paid')
    expect(ledger.bobi.overpaidCents).toBe(0)
  })

  it("gives a covered seat's overpay back to whoever sent the transfer", () => {
    const payments = [
      { participantId: 'bobi', amountCents: 300, paidAt: 1 },
      {
        participantId: 'bobi',
        amountCents: 400,
        paidAt: 2,
        paidByParticipantId: 'ani',
      },
    ]
    const ledger = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
    })
    expect(ledger.bobi).toMatchObject({
      overpaidCents: 300,
      overpaid: [{ toId: 'ani', cents: 300 }],
    })
  })

  it('counts a seat with no Share left but money paid as paid', () => {
    const payments = [{ participantId: 'bobi', amountCents: 400, paidAt: 1 }]
    const ledger = buildSeatLedger({
      totals: totalsWith(
        payments,
        bill.assignments.filter((a) => a.participantId !== 'bobi'),
      ),
      sentRequests: [],
      payments,
    })
    expect(ledger.bobi.overpaidCents).toBe(400)
    expect(seatStatus({ isHost: false, money: ledger.bobi })).toBe('paid')
  })

  it('shows a Guest phone only the overpay it is owed', () => {
    const payments = [
      { participantId: 'ani', amountCents: 900, paidAt: 1 },
      {
        participantId: 'bobi',
        amountCents: 600,
        paidAt: 2,
        paidByParticipantId: 'ani',
      },
    ]
    const asBobi = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
      phoneSeatIds: ['bobi'],
    })
    expect(asBobi.ani.overpaidCents).toBe(0)
    expect(asBobi.bobi.overpaidCents).toBe(0)
    const asAni = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
      phoneSeatIds: ['ani'],
    })
    expect(asAni.ani.overpaidCents + asAni.bobi.overpaidCents).toBe(400)
  })

  it('never shows a Guest phone what another seat paid', () => {
    const payments = [
      { participantId: 'ani', amountCents: 900, paidAt: 1 },
      { participantId: 'bobi', amountCents: 300, paidAt: 2 },
    ]
    const asBobi = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
      phoneSeatIds: ['bobi'],
    })
    expect(asBobi.bobi.paidCents).toBe(300)
    expect(asBobi.ani).not.toHaveProperty('paidCents')
    const asHost = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
    })
    expect(asHost.ani.paidCents).toBe(900)
  })

  it.each([
    [6, 6],
    [4, 0],
  ])(
    'sums a sender’s cents over every seat on a Guest phone (%i each)',
    (over, shown) => {
      // Ани pays her own Share and Боби's, a few cents over on each.
      const owed = totalsWith([]).byParticipant
      const payments = [
        {
          participantId: 'ani',
          amountCents: owed.ani.owedCents + over,
          paidAt: 1,
        },
        {
          participantId: 'bobi',
          amountCents: owed.bobi.owedCents + over,
          paidAt: 1,
          paidByParticipantId: 'ani',
        },
      ]
      const asAni = buildSeatLedger({
        totals: totalsWith(payments),
        sentRequests: [],
        payments,
        phoneSeatIds: ['ani'],
        hostParticipantId: 'host',
      })
      expect(asAni.ani.overpaidCents).toBe(shown)
      expect(asAni.bobi.overpaidCents).toBe(shown)
    },
  )

  it('a seat with no Share that still holds money reads paid', () => {
    const payments = [{ participantId: 'bobi', amountCents: 5, paidAt: 1 }]
    const ledger = buildSeatLedger({
      totals: totalsWith(
        payments,
        bill.assignments.filter((a) => a.participantId !== 'bobi'),
      ),
      sentRequests: [],
      payments,
      phoneSeatIds: ['ani'],
    })
    expect(ledger.bobi).toMatchObject({ overpaidCents: 0, holdsMoney: true })
    expect(ledger.bobi).not.toHaveProperty('paidCents')
    expect(seatStatus({ isHost: false, money: ledger.bobi })).toBe('paid')
  })

  it('never makes the Host overpaid', () => {
    const payments = [{ participantId: 'host', amountCents: 5000, paidAt: 1 }]
    const ledger = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
      hostParticipantId: 'host',
    })
    expect(ledger.host.overpaidCents).toBe(0)
  })
})
