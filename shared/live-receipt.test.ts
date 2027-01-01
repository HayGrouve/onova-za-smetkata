import { describe, expect, it } from 'vitest'
import { calculateBillTotals } from './bill-calculations'
import {
  buildLiveReceipt,
  buildSeatLedger,
  seatPresenceLabel,
  seatStatus,
} from './live-receipt'
import type { LiveReceiptInput } from './live-receipt'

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
  tipCents = bill.tipCents,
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
    tipCents,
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

describe('live-receipt', () => {
  it('groups Claim groups, counts free Units, and excludes Host from Outstanding', () => {
    const live = receipt({ joinedSeatIds: ['ani'] })
    expect(live.lines.map((line) => [line.name, line.units.length])).toEqual([
      ['Бира', 3],
      ['Салата', 1],
    ])
    expect(live.membersOf({ itemId: 'salad', unitIndex: 0 })).toEqual([
      'ani',
      'bobi',
    ])
    expect(live).toMatchObject({
      subtotalCents: 1700,
      totalUnits: 4,
      freeUnits: 1,
      freeCents: 300,
      freeWithExtrasCents: 300,
    })
    expect(live.seat('host')?.remainingCents).toBe(0)
    expect(live.outstandingCents).toBe(
      (live.seat('ani')?.remainingCents ?? 0) +
        (live.seat('bobi')?.remainingCents ?? 0) +
        300,
    )
  })

  it('includes tip on free Units so Outstanding stays non-zero while free Units remain', () => {
    const tippedTotals = totalsWith(
      [
        { participantId: 'ani', amountCents: 770 },
        { participantId: 'bobi', amountCents: 440 },
      ],
      bill.assignments,
      170,
    )
    const tippedLive = buildLiveReceipt({
      ...bill,
      tipCents: 170,
      seatMoney: buildSeatLedger({ totals: tippedTotals, sentRequests: [] }),
      joinedSeatIds: [],
    })
    expect(tippedLive.freeWithExtrasCents).toBe(330)
    expect(tippedLive.outstandingCents).toBe(330)
  })

  it('asks for the free Units exactly what the Host pays once they are taken', () => {
    // Ани's and Боби's halves of a cent both round up, so 1 cent less is left.
    const items = [{ ...bill.items[0], quantity: 4 }]
    const atHost = (unitIndex: number) => ({
      itemId: 'beer1',
      participantId: 'host',
      unitIndex,
    })
    const taken = [
      { ...atHost(0), participantId: 'ani' },
      { ...atHost(1), participantId: 'bobi' },
    ]
    for (const tipCents of [100, 101, 102, 103]) {
      const live = receipt({ items, assignments: taken, tipCents })
      const { byParticipant } = calculateBillTotals({
        participants: live.seatOrder,
        items: live.breakdownInput.items,
        assignments: [...taken, atHost(2), atHost(3)],
        payments: [],
        tipCents,
        hostParticipantId: 'host',
      })
      expect(live.freeWithExtrasCents).toBe(byParticipant.host.owedCents)
    }
  })

  it('derives table presence labels (including self-added away) and empty status', () => {
    const live = receipt({ joinedSeatIds: ['ani'] })
    expect(live.seats.map((s) => [s.name, seatPresenceLabel(s)])).toEqual([
      ['Цвети', 'домакин'],
      ['Ани', 'на масата, 2 бр.'],
      ['Боби', 'линкът още не е отворен'],
    ])
    expect(
      seatPresenceLabel(
        { status: 'empty', joined: false, unitCount: 0 },
        { addedByGuest: true },
      ),
    ).toBe('излезе')
    expect(seatStatus({ isHost: false, money: undefined })).toBe('empty')
  })

  it('marks Sent transfer payer and covered seats pending on Host view while agreeing with Guest view otherwise', () => {
    const totals = totalsWith([{ participantId: 'ani', amountCents: 300 }])
    const host = receipt({
      seatMoney: buildSeatLedger({
        totals,
        sentRequests: [
          {
            _id: 'r1',
            totalCents: 1100,
            payerParticipantId: 'ani',
            coveredParticipantIds: ['bobi'],
          },
        ],
      }),
    })
    const anisPhone = receipt({
      seatMoney: buildSeatLedger({ totals, sentRequests: [] }),
    })
    expect(host.seats.map((s) => s.status)).toEqual([
      'host',
      'pending',
      'pending',
    ])
    expect(anisPhone.seats.map((s) => s.status)).toEqual([
      'host',
      'owes',
      'owes',
    ])
    expect(anisPhone.outstandingCents).toBe(host.outstandingCents)
  })

  it('tracks overpay per sender and never marks Host overpaid', () => {
    const payments = [
      { participantId: 'ani', amountCents: 900, paidAt: 1 },
      {
        participantId: 'bobi',
        amountCents: 600,
        paidAt: 2,
        paidByParticipantId: 'ani',
      },
      { participantId: 'host', amountCents: 5000, paidAt: 3 },
    ]
    const asHost = buildSeatLedger({
      totals: totalsWith(payments),
      sentRequests: [],
      payments,
      hostParticipantId: 'host',
    })
    expect(asHost.ani).toMatchObject({
      remainingCents: 0,
      overpaidCents: 200,
      paidCents: 900,
    })
    expect(asHost.bobi).toMatchObject({
      overpaidCents: 200,
      overpaid: [{ toId: 'ani', cents: 200 }],
    })
    expect(asHost.host.overpaidCents).toBe(0)
  })

  it('enforces Guest payment privacy: hides other seats’ paidCents and overpay, including zero-Share seats holding money', () => {
    const payments = [
      { participantId: 'ani', amountCents: 900, paidAt: 1 },
      {
        participantId: 'bobi',
        amountCents: 600,
        paidAt: 2,
        paidByParticipantId: 'ani',
      },
    ]
    const totals = totalsWith(payments)
    const asBobi = buildSeatLedger({
      totals,
      sentRequests: [],
      payments,
      phoneSeatIds: ['bobi'],
      hostParticipantId: 'host',
    })
    expect(asBobi.ani).not.toHaveProperty('paidCents')
    expect(asBobi.bobi.overpaidCents).toBe(0)

    const asAni = buildSeatLedger({
      totals,
      sentRequests: [],
      payments,
      phoneSeatIds: ['ani'],
      hostParticipantId: 'host',
    })
    expect(asAni.ani.overpaidCents + asAni.bobi.overpaidCents).toBe(400)

    const zeroSharePayments = [
      { participantId: 'bobi', amountCents: 5, paidAt: 1 },
    ]
    const zeroLedger = buildSeatLedger({
      totals: totalsWith(
        zeroSharePayments,
        bill.assignments.filter((a) => a.participantId !== 'bobi'),
      ),
      sentRequests: [],
      payments: zeroSharePayments,
      phoneSeatIds: ['ani'],
    })
    expect(zeroLedger.bobi).toMatchObject({
      overpaidCents: 0,
      holdsMoney: true,
    })
    expect(zeroLedger.bobi).not.toHaveProperty('paidCents')
    expect(seatStatus({ isHost: false, money: zeroLedger.bobi })).toBe('paid')
  })
})
