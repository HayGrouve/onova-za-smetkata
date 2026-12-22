import { describe, expect, it } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { applyClaim } from './optimistic-claim.ts'
import type { ClaimChange, GuestBillData } from './optimistic-claim.ts'

const seat = (id: string) => id as Id<'participants'>
const item = (id: string) => id as Id<'items'>

/** Two Бири at 3,00 € and a Салата at 4,00 €, with a 1,00 € tip on 10,00 €. */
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

describe('a tap before the server answers', () => {
  it('puts the seat on the first free Unit and moves its Share, tip included', () => {
    const after = applyClaim(table([['beer', 0, 'bobi']]), take('beer'))
    expect(members(after)).toEqual([
      ['beer', 0, 'bobi'],
      ['beer', 1, 'ani'],
    ])
    expect(owed(after, 'ani')).toBe(330)
    expect(owed(after, 'bobi')).toBe(0)
  })

  it('two quick taps take two Units', () => {
    const after = applyClaim(applyClaim(table(), take('beer')), take('beer'))
    expect(members(after)).toHaveLength(2)
    expect(owed(after, 'ani')).toBe(660)
  })

  it('„Вземи всички“ takes every free Unit at once, and gives them all back', () => {
    const start = table([['beer', 0, 'bobi']])
    const all = applyClaim(start, {
      ...take('beer'),
      kind: 'takeAll',
      itemIds: ['beer', 'salad'],
    })
    expect(members(all)).toEqual([
      ['beer', 0, 'bobi'],
      ['beer', 1, 'ani'],
      ['salad', 0, 'ani'],
    ])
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
  })

  it('changes nothing when the server would refuse it', () => {
    const full = table([['salad', 0, 'bobi']])
    expect(applyClaim(full, take('salad'))).toBe(full)
  })

  it('giving it back ends where it started', () => {
    const start = table()
    const taken = applyClaim(start, take('salad'))
    for (const back of [
      { kind: 'release' as const, itemIds: ['salad'] },
      { kind: 'leave' as const, units: [{ itemId: 'salad', unitIndex: 0 }] },
    ]) {
      const after = applyClaim(taken, { ...back, participantId: 'ani' })
      expect(members(after)).toEqual([])
      expect(owed(after, 'ani')).toBe(0)
    }
  })

  it('sharing counts for everyone picked, and joining splits the price', () => {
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
