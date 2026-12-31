import { describe, expect, it } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { applyClaim } from './optimistic-claim.ts'
import type { ClaimChange, GuestBillData } from './optimistic-claim.ts'

const seat = (id: string) => id as Id<'participants'>
const item = (id: string) => id as Id<'items'>

function table(
  taken: Array<[itemId: string, unitIndex: number, seatId: string]> = [],
): GuestBillData {
  const people = ['host', 'ani', 'bobi']
  return {
    bill: { _id: 'bill', status: 'draft', tipCents: 100 },
    hostParticipantId: 'host',
    participants: people.map((id, sortOrder) => ({ _id: id, sortOrder })),
    items: [
      {
        _id: 'beer',
        name: 'Бира',
        unitPriceCents: 300,
        quantity: 2,
        sortOrder: 0,
      },
      {
        _id: 'salad',
        name: 'Салата',
        unitPriceCents: 400,
        quantity: 1,
        sortOrder: 1,
      },
    ],
    assignments: taken.map(([itemId, unitIndex, participantId]) => ({
      _id: `${itemId}${unitIndex}${participantId}`,
      itemId,
      unitIndex,
      participantId,
    })),
    participantBalances: people.map((participantId) => ({
      participantId,
      owedCents: 0,
      remainingCents: 0,
    })),
  } as unknown as GuestBillData
}

const owed = (data: GuestBillData, id: string) =>
  data.participantBalances.find((row) => row.participantId === id)?.owedCents
const members = (data: GuestBillData) =>
  data.assignments.map((row) => [row.itemId, row.unitIndex, row.participantId])
const take = (itemId: string, who = 'ani'): ClaimChange => ({
  kind: 'take',
  itemIds: [item(itemId)],
  participantId: seat(who),
})

describe('optimistic-claim', () => {
  it('applies take, takeAll, release, and leave optimistically with tip and no-ops when full', () => {
    const start = table([['beer', 0, 'bobi']])
    const one = applyClaim(start, take('beer'))
    expect(members(one)).toEqual([
      ['beer', 0, 'bobi'],
      ['beer', 1, 'ani'],
    ])
    expect(owed(one, 'ani')).toBe(330)

    const all = applyClaim(start, {
      ...take('beer'),
      kind: 'takeAll',
      itemIds: ['beer', 'salad'],
    })
    expect(owed(all, 'ani')).toBe(770)
    const back = applyClaim(all, {
      kind: 'leave',
      units: [
        { itemId: 'beer', unitIndex: 1 },
        { itemId: 'salad', unitIndex: 0 },
      ],
      participantId: 'ani',
    })
    expect(members(back)).toEqual(members(start))
    expect(owed(back, 'ani')).toBe(0)

    // Release returns solo unit; full line is a no-op returning same reference
    const taken = applyClaim(table(), take('salad'))
    expect(
      members(
        applyClaim(taken, {
          kind: 'release',
          itemIds: ['salad'],
          participantId: 'ani',
        }),
      ),
    ).toEqual([])
    const full = table([['salad', 0, 'bobi']])
    expect(applyClaim(full, take('salad'))).toBe(full)
  })

  it('splits prices evenly for optimistic share and join', () => {
    const shared = applyClaim(table(), {
      kind: 'share',
      itemIds: ['salad'],
      participantId: 'ani',
      withParticipantIds: ['bobi'],
    })
    expect([owed(shared, 'ani'), owed(shared, 'bobi')]).toEqual([220, 220])
    const joined = applyClaim(applyClaim(table(), take('salad')), {
      kind: 'join',
      unit: { itemId: 'salad', unitIndex: 0 },
      participantId: 'bobi',
    })
    expect([owed(joined, 'ani'), owed(joined, 'bobi')]).toEqual([220, 220])
  })
})
