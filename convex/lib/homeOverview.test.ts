import { describe, expect, it } from 'vitest'
import { buildHomeOverview, readStoredCollectionSummary } from './homeOverview'
import type { HomeOverviewDraft } from './homeOverview'

type Summary = HomeOverviewDraft['summary']

function draft(
  id: string,
  summary: Partial<Summary>,
  bill: Partial<HomeOverviewDraft['bill']> = {},
): HomeOverviewDraft {
  return {
    bill: {
      _id: id as never,
      restaurantName: 'Механа',
      date: 100,
      updatedAt: 200,
      ...bill,
    },
    summary: {
      listBillTotalCents: 0,
      listOutstandingCents: 0,
      listCollectedCents: 0,
      listGuestBalances: [],
      listPrepared: false,
      listFirstIncompleteStep: 1,
      listFreeUnitCount: 0,
      listHasPricedItems: false,
      ...summary,
    },
    waitingSeats: [],
  }
}

const owing = draft(
  'b1',
  {
    listBillTotalCents: 3000,
    listOutstandingCents: 1500,
    listCollectedCents: 500,
    listGuestBalances: [
      {
        participantId: 'p1' as never,
        name: 'Иван',
        owedCents: 1000,
        paidCents: 0,
      },
      {
        participantId: 'p2' as never,
        name: 'Мария',
        owedCents: 1000,
        paidCents: 500,
      },
    ],
    listPrepared: true,
    listFirstIncompleteStep: 4,
    listHasPricedItems: true,
  },
  { shareToken: 'tok' },
)

const settled = draft('b2', {
  listBillTotalCents: 2000,
  listOutstandingCents: 0,
  listCollectedCents: 1000,
  listGuestBalances: [
    {
      participantId: 'p3' as never,
      name: 'Иван',
      owedCents: 1000,
      paidCents: 1000,
    },
  ],
  listPrepared: true,
  listFirstIncompleteStep: 4,
  listHasPricedItems: true,
})

const unfinished = draft('b3', {
  listOutstandingCents: 800,
  listCollectedCents: 200,
  listGuestBalances: [
    {
      participantId: 'p4' as never,
      name: 'иван',
      owedCents: 1000,
      paidCents: 200,
    },
  ],
  listFirstIncompleteStep: 3,
  listFreeUnitCount: 2,
  listHasPricedItems: true,
})

describe('homeOverview', () => {
  it('aggregates owed/collected totals, debtors from collect bills only, and open-bill next actions', () => {
    expect(buildHomeOverview([], false)).toEqual({
      owedCents: 0,
      collectedCents: 0,
      owingBillCount: 0,
      debtors: [],
      openBills: [],
      truncated: false,
    })

    const overview = buildHomeOverview([owing, settled, unfinished], true)
    expect(overview).toMatchObject({
      owedCents: 1500,
      collectedCents: 1500,
      owingBillCount: 1,
      truncated: true,
    })
    expect(overview.debtors.map((d) => [d.name, d.outstandingCents])).toEqual([
      ['Иван', 1000],
      ['Мария', 500],
    ])
    expect(
      overview.openBills.map((b) => [b.billId, b.nextAction, b.missing]),
    ).toEqual([
      ['b1', 'collect', null],
      ['b2', 'close', null],
      ['b3', 'finish', '2 ничии'],
    ])

    // Zero-Share guests stay out of owingGuestCount denominator; empty draft hints missing lines, never the name
    const zeroShare = draft('b5', {
      listGuestBalances: [
        {
          participantId: 'p5' as never,
          name: 'Ани',
          owedCents: 0,
          paidCents: 0,
        },
      ],
      listPrepared: true,
      listFirstIncompleteStep: 4,
      listHasPricedItems: true,
    })
    expect(
      buildHomeOverview(
        [zeroShare, draft('b4', {}, { restaurantName: '' })],
        false,
      ).openBills,
    ).toMatchObject([
      {
        nextAction: 'close',
        guestCount: 1,
        owingGuestCount: 0,
        paidGuestCount: 0,
      },
      {
        nextAction: 'finish',
        firstIncompleteStep: 1,
        missing: 'Няма редове с цена',
      },
    ])
  })

  it('surfaces waiting transfers on unfinished bills (counting only waiting money as owed)', () => {
    const waiting = {
      ...unfinished,
      waitingSeats: [
        { participantId: 'p4' as never, cents: 300 },
        { participantId: 'gone' as never, cents: 50 },
      ],
    }
    const overview = buildHomeOverview([waiting], false)
    expect(overview).toMatchObject({
      owedCents: 300,
      collectedCents: 200,
      owingBillCount: 1,
    })
    expect(overview.debtors).toMatchObject([
      { key: 'иван', outstandingCents: 300, waitingCents: 300 },
    ])
    expect(overview.openBills[0]).toMatchObject({
      nextAction: 'finish',
      waitingCents: 350,
    })
  })

  it('readStoredCollectionSummary handles current, legacy-unassigned, and pre-summary rows', () => {
    expect(
      readStoredCollectionSummary({
        listBillTotalCents: 1000,
        listParticipantNames: [],
      } as never),
    ).toBeNull()

    const legacy = {
      listOutstandingCents: 0,
      listCollectedCents: 0,
      listGuestBalances: [],
      listPrepared: false,
      listFirstIncompleteStep: 3,
      listHasPricedItems: true,
    }
    expect(
      readStoredCollectionSummary({
        ...legacy,
        listUnassignedItemCount: 2,
      } as never),
    ).toBeNull()
    expect(
      readStoredCollectionSummary({
        ...legacy,
        listUnassignedItemCount: 0,
      } as never)?.listFreeUnitCount,
    ).toBe(0)

    expect(
      readStoredCollectionSummary({
        ...legacy,
        listBillTotalCents: 1000,
        listFreeUnitCount: 0,
      } as never),
    ).toMatchObject({ listBillTotalCents: 1000, listFreeUnitCount: 0 })
  })
})
