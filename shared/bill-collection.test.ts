import { describe, expect, it } from 'vitest'
import {
  aggregateDebtors,
  buildBillCollectionFields,
  countPaidGuests,
  debtToRemind,
  deriveBillNextAction,
  describeMissingForBill,
  normalizeDebtorKey,
  toGuestBalance,
} from './bill-collection'
import type { BillCollectionInput, GuestBalance } from './bill-collection'

const host = { id: 'host', name: 'Домакин', sortOrder: 0 }
const ivan = { id: 'ivan', name: 'Иван', sortOrder: 1 }
const maria = { id: 'maria', name: 'Мария', sortOrder: 2 }

function preparedBill(
  overrides: Partial<BillCollectionInput> = {},
): BillCollectionInput {
  return {
    restaurantName: 'Механа',
    participants: [host, ivan, maria],
    items: [{ id: 'i1', unitPriceCents: 1000, quantity: 3 }],
    assignments: [
      { itemId: 'i1', participantId: 'host', unitIndex: 0 },
      { itemId: 'i1', participantId: 'ivan', unitIndex: 1 },
      { itemId: 'i1', participantId: 'maria', unitIndex: 2 },
    ],
    payments: [],
    hostParticipantId: 'host',
    ...overrides,
  }
}

function balance(
  participantId: string,
  name: string,
  outstandingCents: number,
): GuestBalance {
  return {
    participantId,
    name,
    owedCents: outstandingCents,
    paidCents: 0,
    outstandingCents,
  }
}

describe('bill-collection', () => {
  it('excludes Host, sorts guests by sortOrder, and spreads tip into guest Shares', () => {
    const base = buildBillCollectionFields(
      preparedBill({ participants: [maria, host, ivan], tipCents: 300 }),
    )
    expect(
      base.guestBalances.map((b) => [b.participantId, b.owedCents]),
    ).toEqual([
      ['ivan', 1100],
      ['maria', 1100],
    ])
    expect(base.outstandingCents).toBe(2200)
    expect(base.prepared).toBe(true)

    expect(
      buildBillCollectionFields(preparedBill({ hostParticipantId: undefined }))
        .outstandingCents,
    ).toBe(3000)
  })

  it('tracks partial payments, caps overpayment at Share, and excludes zero-Share guests from paid count', () => {
    const paid = buildBillCollectionFields(
      preparedBill({
        participants: [
          host,
          ivan,
          maria,
          { id: 'zero', name: 'Петър', sortOrder: 3 },
        ],
        payments: [
          { participantId: 'ivan', amountCents: 1500 },
          { participantId: 'maria', amountCents: 400 },
        ],
      }),
    )
    expect(paid.collectedCents).toBe(1400)
    expect(paid.outstandingCents).toBe(600)
    expect(paid.guestCount).toBe(3)
    expect(paid.paidGuestCount).toBe(1)
  })

  it('tracks readiness steps, next actions, and missing labels', () => {
    expect(
      buildBillCollectionFields({
        restaurantName: '',
        participants: [host],
        items: [],
        assignments: [],
        payments: [],
        hostParticipantId: 'host',
      }),
    ).toMatchObject({
      prepared: false,
      firstIncompleteStep: 1,
      hasPricedItems: false,
      freeUnitCount: 0,
    })

    expect(
      buildBillCollectionFields(
        preparedBill({
          items: [
            { id: 'i1', unitPriceCents: 1000, quantity: 3 },
            { id: 'i2', unitPriceCents: 500, quantity: 1 },
          ],
        }),
      ),
    ).toMatchObject({
      prepared: false,
      firstIncompleteStep: 3,
      freeUnitCount: 1,
    })

    expect(
      deriveBillNextAction({
        status: 'final',
        prepared: true,
        outstandingCents: 0,
      }),
    ).toBe('done')
    expect(
      deriveBillNextAction({
        status: 'draft',
        prepared: false,
        outstandingCents: 500,
      }),
    ).toBe('finish')
    expect(
      deriveBillNextAction({
        status: 'draft',
        prepared: true,
        outstandingCents: 1,
      }),
    ).toBe('collect')
    expect(
      deriveBillNextAction({
        status: 'draft',
        prepared: true,
        outstandingCents: 0,
      }),
    ).toBe('close')

    expect(
      describeMissingForBill({
        restaurantName: ' ',
        hasPricedItems: false,
        freeUnitCount: 2,
      }),
    ).toBe('Липсва ресторант')
    expect(
      describeMissingForBill({
        restaurantName: 'Механа',
        hasPricedItems: false,
        freeUnitCount: 2,
      }),
    ).toBe('Няма редове с цена')
    expect(
      describeMissingForBill({
        restaurantName: 'Механа',
        hasPricedItems: true,
        freeUnitCount: 1,
      }),
    ).toBe('1 ничия')
    expect(
      describeMissingForBill({
        restaurantName: 'Механа',
        hasPricedItems: true,
        freeUnitCount: 0,
      }),
    ).toBeNull()
  })

  it('forgives rounding shortfalls per sender on home summaries and honors stored balanceCents', () => {
    const few = buildBillCollectionFields(
      preparedBill({
        payments: [{ participantId: 'ivan', amountCents: 995, paidAt: 1 }],
      }),
    )
    expect(few.guestBalances[0].outstandingCents).toBe(0)
    expect(few.paidGuestCount).toBe(1)

    const many = buildBillCollectionFields(
      preparedBill({
        payments: [
          { participantId: 'ivan', amountCents: 995, paidAt: 1 },
          {
            participantId: 'maria',
            amountCents: 995,
            paidAt: 1,
            paidByParticipantId: 'ivan',
          },
        ],
      }),
    )
    expect(many.guestBalances.map((b) => b.outstandingCents)).toEqual([5, 5])
    expect(many.paidGuestCount).toBe(0)

    expect(
      toGuestBalance({
        participantId: 'ivan',
        name: 'Иван',
        owedCents: 1000,
        paidCents: 995,
        balanceCents: 0,
      }).outstandingCents,
    ).toBe(0)
    expect(
      countPaidGuests([
        toGuestBalance({
          participantId: 'a',
          name: 'A',
          owedCents: 500,
          paidCents: 500,
        }),
        toGuestBalance({
          participantId: 'b',
          name: 'B',
          owedCents: 500,
          paidCents: 100,
        }),
        toGuestBalance({
          participantId: 'c',
          name: 'C',
          owedCents: 0,
          paidCents: 0,
        }),
      ]),
    ).toBe(1)
  })

  it('aggregateDebtors merges normalized names across and within bills and sorts by amount desc then name', () => {
    expect(normalizeDebtorKey('  Йоана '.normalize('NFD'))).toBe(
      normalizeDebtorKey('йоана'),
    )
    const debtors = aggregateDebtors([
      {
        billId: 'b1',
        restaurantName: 'Механа',
        date: 10,
        shareToken: 't1',
        guestBalances: [
          balance('p1', 'Иван', 500),
          balance('p2', 'ИВАН', 300),
          balance('p3', 'Мария', 500),
          balance('p4', 'Ангел', 500),
          {
            participantId: 'p5',
            name: 'Платил',
            owedCents: 1000,
            paidCents: 1000,
            outstandingCents: 0,
          },
        ],
      },
      {
        billId: 'b2',
        restaurantName: 'Пицария',
        date: 20,
        guestBalances: [balance('p6', '  иван ', 1500)],
      },
    ])
    expect(debtors.map((d) => [d.name, d.outstandingCents])).toEqual([
      ['Иван', 2300],
      ['Ангел', 500],
      ['Мария', 500],
    ])
    expect(debtors[0].bills.map((b) => [b.billId, b.outstandingCents])).toEqual(
      [
        ['b2', 1500],
        ['b1', 800],
      ],
    )
  })

  it('caps waiting transfers at seat debt and excludes waiting money from reminders', () => {
    const bill = (billId: string, sent: number, left: number) => ({
      billId,
      restaurantName: 'Механа',
      date: 1,
      guestBalances: [balance('p1', 'Иван', left)],
      waitingSeats: [{ participantId: 'p1', cents: sent }],
    })
    const [full] = aggregateDebtors([bill('b1', 900, 500)])
    expect(full.waitingCents).toBe(500)
    expect(debtToRemind(full)).toBeNull()

    const [partial] = aggregateDebtors([
      bill('b1', 500, 500),
      bill('b2', 200, 300),
    ])
    expect(partial).toMatchObject({ outstandingCents: 800, waitingCents: 700 })
    expect(
      debtToRemind(partial)?.bills.map((b) => [b.billId, b.outstandingCents]),
    ).toEqual([['b2', 100]])
  })
})
