import { describe, expect, it } from 'vitest'
import { calculateParticipantBreakdown } from './bill-calculations'
import {
  buildClaimGroupSeatView,
  groupClaimItems,
  normalizeItemName,
} from './claim-groups'

const participants = [
  { id: 'a', sortOrder: 0 },
  { id: 'b', sortOrder: 1 },
  { id: 'c', sortOrder: 2 },
]
const item = (
  id: string,
  name: string,
  unitPriceCents: number,
  quantity: number,
  sortOrder: number,
) => ({ id, name, unitPriceCents, quantity, sortOrder })

describe('claim-groups', () => {
  it('normalizes names and folds matching name+price lines in sortOrder while separating different prices', () => {
    expect(normalizeItemName('  Бира   Загорка ')).toBe('бира загорка')
    const groups = groupClaimItems([
      item('late', 'бира ', 150, 2, 5),
      item('diff', 'Бира', 250, 1, 2),
      item('early', 'Бира', 150, 1, 0),
    ])
    expect(groups.map((g) => [g.itemIds, g.units.length])).toEqual([
      [['early', 'late'], 3],
      [['diff'], 1],
    ])
  })

  it('buildClaimGroupSeatView partitions free/solo/shared/others, summarizes claimants, and lists join options', () => {
    const [beer] = groupClaimItems([item('beer', 'Бира', 150, 4, 0)])
    const view = buildClaimGroupSeatView({
      group: beer,
      assignments: [
        { itemId: 'beer', unitIndex: 0, participantId: 'a' },
        { itemId: 'beer', unitIndex: 1, participantId: 'a' },
        { itemId: 'beer', unitIndex: 1, participantId: 'b' },
        { itemId: 'beer', unitIndex: 2, participantId: 'c' },
      ],
      seatId: 'a',
      participants,
    })
    expect(view).toMatchObject({
      totalUnits: 4,
      myUnitCount: 2,
      claimedUnitCount: 3,
      myShareCents: 225,
      freeUnits: [{ itemId: 'beer', unitIndex: 3 }],
      mySoloUnits: [{ itemId: 'beer', unitIndex: 0 }],
      mySharedUnits: [
        {
          unit: { itemId: 'beer', unitIndex: 1 },
          coMemberIds: ['b'],
          myShareCents: 75,
        },
      ],
      othersUnits: [
        { unit: { itemId: 'beer', unitIndex: 2 }, memberIds: ['c'] },
      ],
      otherClaimantCounts: [{ participantId: 'c', units: 1 }],
      joinOptions: [
        {
          memberIds: ['c'],
          units: [{ itemId: 'beer', unitIndex: 2 }],
          joinedShareCents: 75,
        },
      ],
    })
  })

  it('claim preview per-unit split matches calculateParticipantBreakdown using sortOrder', () => {
    const seats = [
      { id: 'id_bbb', sortOrder: 0 },
      { id: 'id_aaa', sortOrder: 1 },
    ]
    const assignments = [
      { itemId: 'i1', participantId: 'id_aaa', unitIndex: 0 },
      { itemId: 'i1', participantId: 'id_bbb', unitIndex: 0 },
    ]
    const [salad] = groupClaimItems([item('i1', 'Salad', 1001, 1, 0)])
    for (const seatId of ['id_bbb', 'id_aaa']) {
      const view = buildClaimGroupSeatView({
        group: salad,
        assignments,
        seatId,
        participants: seats,
      })
      const breakdown = calculateParticipantBreakdown(
        {
          participants: seats,
          items: [
            { id: 'i1', name: 'Salad', unitPriceCents: 1001, quantity: 1 },
          ],
          assignments,
          tipCents: 0,
        },
        seatId,
      )
      expect(view.myShareCents).toBe(breakdown.lines[0]?.amountCents)
    }
  })
})
