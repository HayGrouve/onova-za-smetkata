import { describe, expect, it } from 'vitest'
import { tableDock } from './table-dock'
import type { DockSeat } from './table-dock'

const host: DockSeat = { id: 'host', status: 'host', remainingCents: 0 }
const seat = (
  id: string,
  status: DockSeat['status'],
  remainingCents = 0,
): DockSeat => ({ id, status, remainingCents })

const dock = (input: Partial<Parameters<typeof tableDock>[0]>) =>
  tableDock({
    waiting: 0,
    seats: [host],
    freeUnits: 0,
    moneyBack: [],
    hasLines: true,
    ...input,
  })

describe('what the Host does next', () => {
  it('confirms money before anything else', () => {
    expect(
      dock({
        waiting: 2,
        seats: [host, seat('maria', 'pending'), seat('petar', 'owes', 708)],
        freeUnits: 3,
        moneyBack: [{ toId: 'maria', cents: 120 }],
      }),
    ).toEqual({ kind: 'waits' })
  })

  it('waits for who took something and has not paid, also with Units free', () => {
    const seats = [
      host,
      seat('maria', 'paid'),
      seat('petar', 'owes', 708),
      seat('ivan', 'owes', 300),
    ]
    expect(dock({ seats, freeUnits: 2 })).toEqual({
      kind: 'owes',
      seatIds: ['petar', 'ivan'],
      cents: 1008,
      unitsFree: true,
    })
    expect(dock({ seats })).toMatchObject({ kind: 'owes', unitsFree: false })
  })

  it('offers the leftovers once everybody who took something paid', () => {
    expect(
      dock({
        seats: [
          host,
          seat('maria', 'paid'),
          seat('petar', 'empty'),
          // Came and left, or never came: nothing taken is nothing taken.
          seat('ivan', 'empty'),
        ],
        freeUnits: 5,
      }),
    ).toEqual({
      kind: 'leftovers',
      paidIds: ['maria'],
      emptyIds: ['petar', 'ivan'],
    })
  })

  it('never offers the leftovers while nobody paid, or with no Host seat', () => {
    expect(
      dock({ seats: [host, seat('maria', 'empty')], freeUnits: 5 }),
    ).toEqual({ kind: 'choosing' })
    expect(dock({ seats: [seat('maria', 'paid')], freeUnits: 5 })).toEqual({
      kind: 'choosing',
    })
  })

  it('gives money back only when nothing else is left to do', () => {
    const moneyBack = [{ toId: 'maria', cents: 120 }]
    const maria = seat('maria', 'paid')
    expect(dock({ seats: [host, maria], moneyBack })).toEqual({
      kind: 'giveBack',
      to: moneyBack,
      canClose: true,
    })
    // Every line was deleted after they paid: no bill to close, only money.
    expect(
      dock({ seats: [host, maria], moneyBack, hasLines: false }),
    ).toMatchObject({ kind: 'giveBack', canClose: false })
    expect(dock({ seats: [host, maria], moneyBack, freeUnits: 1 }).kind).toBe(
      'leftovers',
    )
    expect(
      dock({ seats: [host, maria, seat('petar', 'owes', 5)], moneyBack }).kind,
    ).toBe('owes')
  })

  it('closes when nothing is free and nobody owes, but never an empty bill', () => {
    const seats = [host, seat('maria', 'paid'), seat('petar', 'empty')]
    expect(dock({ seats })).toEqual({ kind: 'close' })
    expect(dock({ seats: [host], hasLines: false })).toEqual({
      kind: 'choosing',
    })
  })
})
