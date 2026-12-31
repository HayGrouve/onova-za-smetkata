import { describe, expect, it } from 'vitest'
import { CLAIM_MESSAGES } from './claim-messages'
import { planReleaseUnit, planShareUnit, planTakeUnit } from './unit-claim-plan'

const units = [
  { itemId: 'i1', unitIndex: 0 },
  { itemId: 'i1', unitIndex: 1 },
  { itemId: 'i2', unitIndex: 0 },
]

describe('unit-claim-plan', () => {
  it('planTakeUnit takes the first free Unit and never joins an occupied one', () => {
    expect(
      planTakeUnit({
        units,
        assignments: [{ itemId: 'i1', unitIndex: 0, participantId: 'b' }],
      }),
    ).toEqual({ ok: true, unit: { itemId: 'i1', unitIndex: 1 } })
    expect(
      planTakeUnit({
        units,
        assignments: units.map((unit) => ({ ...unit, participantId: 'b' })),
      }),
    ).toEqual({ ok: false, message: CLAIM_MESSAGES.noFreeUnits })
  })

  it('planReleaseUnit releases the last solo Unit and never touches Shared Units', () => {
    expect(
      planReleaseUnit({
        units,
        participantId: 'a',
        assignments: [
          { itemId: 'i1', unitIndex: 0, participantId: 'a' },
          { itemId: 'i1', unitIndex: 1, participantId: 'a' },
          { itemId: 'i2', unitIndex: 0, participantId: 'a' },
          { itemId: 'i2', unitIndex: 0, participantId: 'b' },
        ],
      }),
    ).toEqual({ ok: true, unit: { itemId: 'i1', unitIndex: 1 } })
    expect(
      planReleaseUnit({
        units,
        participantId: 'a',
        assignments: [
          { itemId: 'i1', unitIndex: 0, participantId: 'a' },
          { itemId: 'i1', unitIndex: 0, participantId: 'b' },
        ],
      }),
    ).toEqual({ ok: false, message: CLAIM_MESSAGES.noSoloUnitToRelease })
  })

  it('planShareUnit shares a solo or free Unit, edits co-members of a given Unit, and enforces guardrails', () => {
    // Shares existing solo Unit
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        withParticipantIds: ['b'],
        assignments: [
          { itemId: 'i1', unitIndex: 0, participantId: 'c' },
          { itemId: 'i1', unitIndex: 1, participantId: 'a' },
        ],
      }),
    ).toEqual({
      ok: true,
      unit: { itemId: 'i1', unitIndex: 1 },
      add: ['b'],
      remove: [],
    })

    // Takes free Unit when actor has no solo Unit
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        withParticipantIds: ['b', 'c'],
        assignments: [{ itemId: 'i1', unitIndex: 0, participantId: 'c' }],
      }),
    ).toEqual({
      ok: true,
      unit: { itemId: 'i1', unitIndex: 1 },
      add: ['a', 'b', 'c'],
      remove: [],
    })

    // Rewrites co-members or stops sharing on a given Unit
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        unit: { itemId: 'i1', unitIndex: 0 },
        withParticipantIds: ['c'],
        assignments: [
          { itemId: 'i1', unitIndex: 0, participantId: 'a' },
          { itemId: 'i1', unitIndex: 0, participantId: 'b' },
        ],
      }),
    ).toEqual({
      ok: true,
      unit: { itemId: 'i1', unitIndex: 0 },
      add: ['c'],
      remove: ['b'],
    })
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        unit: { itemId: 'i1', unitIndex: 0 },
        withParticipantIds: [],
        assignments: [
          { itemId: 'i1', unitIndex: 0, participantId: 'a' },
          { itemId: 'i1', unitIndex: 0, participantId: 'b' },
        ],
      }),
    ).toEqual({
      ok: true,
      unit: { itemId: 'i1', unitIndex: 0 },
      add: [],
      remove: ['b'],
    })

    // Guardrails: no targets, no free units, not on unit, unit outside group
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        withParticipantIds: ['a'],
        assignments: [],
      }),
    ).toEqual({ ok: false, message: CLAIM_MESSAGES.noShareTargets })
    expect(
      planShareUnit({
        units: [{ itemId: 'i1', unitIndex: 0 }],
        actorId: 'a',
        withParticipantIds: ['b'],
        assignments: [{ itemId: 'i1', unitIndex: 0, participantId: 'c' }],
      }),
    ).toEqual({ ok: false, message: CLAIM_MESSAGES.noFreeUnits })
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        unit: { itemId: 'i1', unitIndex: 0 },
        withParticipantIds: ['c'],
        assignments: [{ itemId: 'i1', unitIndex: 0, participantId: 'b' }],
      }),
    ).toEqual({ ok: false, message: CLAIM_MESSAGES.notOnUnit })
    expect(
      planShareUnit({
        units,
        actorId: 'a',
        unit: { itemId: 'other', unitIndex: 0 },
        withParticipantIds: ['c'],
        assignments: [],
      }),
    ).toEqual({ ok: false, message: CLAIM_MESSAGES.unitNotInGroup })
  })
})
