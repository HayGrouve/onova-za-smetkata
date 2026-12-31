import { describe, expect, it } from 'vitest'
import { diffActivity, receivedBySeat } from './bill-activity.ts'
import type { ActivitySnapshot } from './bill-activity.ts'

const names: Record<string, string> = { a: 'Деси', b: 'Явор', c: 'Мила' }
const labelOf = (id: string) => names[id] ?? id

function snapshot(overrides: Partial<ActivitySnapshot> = {}): ActivitySnapshot {
  return {
    unitMembers: new Map(),
    itemNames: new Map([
      ['i1', 'Шопска салата'],
      ['i2', 'Бира'],
    ]),
    itemQuantities: new Map([
      ['i1', 1],
      ['i2', 3],
    ]),
    activeSeatIds: new Set(),
    paidCents: new Map(),
    ...overrides,
  }
}

describe('bill-activity', () => {
  it('reports takes, shared Units (naming all seatIds), joins, and payments without firing on no-op or refund undo', () => {
    expect(
      diffActivity(
        snapshot(),
        snapshot({ unitMembers: new Map([['i1:0', ['a']]]) }),
        labelOf,
        1,
      ).map((e) => e.text),
    ).toEqual(['Деси взе Шопска салата'])

    const [shared] = diffActivity(
      snapshot({ unitMembers: new Map([['i2:1', ['a']]]) }),
      snapshot({ unitMembers: new Map([['i2:1', ['a', 'b']]]) }),
      labelOf,
      1,
    )
    expect(shared).toMatchObject({
      kind: 'shared',
      text: 'Деси и Явор делят Бира',
      seatIds: ['a', 'b'],
    })

    const joinAndPay = diffActivity(
      snapshot({ paidCents: new Map([['b', 0]]) }),
      snapshot({
        activeSeatIds: new Set(['c']),
        paidCents: new Map([['b', 1240]]),
      }),
      labelOf,
      1,
    )
    expect(joinAndPay.map((e) => e.kind)).toEqual(['joined', 'paid'])

    // Undoing a refund is not a new payment; identical snapshot is quiet
    const paid = { participantId: 'b', amountCents: 1210 }
    const refund = { participantId: 'b', amountCents: -880 }
    expect(
      diffActivity(
        snapshot({ paidCents: receivedBySeat([paid, refund]) }),
        snapshot({ paidCents: receivedBySeat([paid]) }),
        labelOf,
        1,
      ),
    ).toEqual([])
  })

  it('reports returned Units but ignores Units removed via item deletion or quantity cut', () => {
    const prev = snapshot({
      unitMembers: new Map([
        ['i1:0', ['a']],
        ['i2:0', ['b']],
      ]),
    })
    const deletedLine = snapshot({
      itemNames: new Map([['i1', 'Шопска салата']]),
      itemQuantities: new Map([['i1', 1]]),
      unitMembers: new Map(),
    })
    expect(
      diffActivity(prev, deletedLine, labelOf, 1).map((e) => e.text),
    ).toEqual(['Деси върна Шопска салата'])

    expect(
      diffActivity(
        snapshot({ unitMembers: new Map([['i2:2', ['a']]]) }),
        snapshot({
          itemQuantities: new Map([
            ['i1', 1],
            ['i2', 2],
          ]),
        }),
        labelOf,
        1,
      ),
    ).toEqual([])
  })
})
