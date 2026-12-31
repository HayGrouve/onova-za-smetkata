import { describe, expect, it } from 'vitest'
import { buildListSummaryFields } from './billListSummary'
import type { BillRelations } from './billListSummary'

function relations(input: {
  participants: Array<{ _id: string; name: string; sortOrder: number }>
  items: Array<{ _id: string; unitPriceCents: number; quantity: number }>
  assignments?: Array<{
    itemId: string
    participantId: string
    unitIndex: number
  }>
  payments?: Array<{ participantId: string; amountCents: number }>
}): BillRelations {
  return {
    participants: input.participants,
    items: input.items.map((item) => ({ name: 'Артикул', ...item })),
    assignments: input.assignments ?? [],
    payments: input.payments ?? [],
  } as never
}

describe('buildListSummaryFields', () => {
  it('computes totals, readiness, guest balances, and excludes Host from outstanding', () => {
    const empty = buildListSummaryFields(
      { restaurantName: '', tipCents: 200 },
      relations({
        participants: [{ _id: 'p1', name: 'Иван', sortOrder: 0 }],
        items: [{ _id: 'i1', unitPriceCents: 1000, quantity: 2 }],
      }),
    )
    expect(empty).toMatchObject({
      listBillTotalCents: 2200,
      listPrepared: false,
      listFirstIncompleteStep: 1,
      listFreeUnitCount: 2,
      listHasPricedItems: true,
    })

    const withHost = buildListSummaryFields(
      { restaurantName: 'Механа', tipCents: 0, hostParticipantId: 'p1' },
      relations({
        participants: [
          { _id: 'p1', name: 'Домакин', sortOrder: 0 },
          { _id: 'p2', name: 'Мария', sortOrder: 1 },
        ],
        items: [{ _id: 'i1', unitPriceCents: 1000, quantity: 2 }],
        assignments: [
          { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
          { itemId: 'i1', participantId: 'p2', unitIndex: 1 },
        ],
        payments: [{ participantId: 'p2', amountCents: 300 }],
      }),
    )
    expect(withHost).toEqual({
      listBillTotalCents: 2000,
      listOutstandingCents: 700,
      listParticipantNames: ['Домакин', 'Мария'],
      listCollectedCents: 300,
      listGuestBalances: [
        {
          participantId: 'p2',
          name: 'Мария',
          owedCents: 1000,
          paidCents: 300,
          balanceCents: 700,
        },
      ],
      listPrepared: true,
      listFirstIncompleteStep: 4,
      listFreeUnitCount: 0,
      listHasPricedItems: true,
    })
  })
})
