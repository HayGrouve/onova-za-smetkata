import { describe, expect, it } from 'vitest'
import {
  answerSameName,
  checkTypedName,
  letterPrefill,
  nameHint,
  takenElsewhereNote,
} from './self-add-name'

const seats = [
  { _id: 'host', name: 'Цвети' },
  { _id: 'ani', name: 'Ани' },
  { _id: 'dani', name: 'Дани' },
]
const makeInput = (
  overrides: Partial<Parameters<typeof checkTypedName>[1]> = {},
): Parameters<typeof checkTypedName>[1] => ({
  participants: seats,
  hostParticipantId: 'host',
  takenSeatIds: new Set<string>(),
  declinedKeys: new Set<string>(),
  ownPending: false,
  ...overrides,
})

describe('self-add-name', () => {
  it('offers free seats, asks for a letter on Host/declined/taken names, and passes through new or own-pending names', () => {
    expect(checkTypedName('Мими', makeInput())).toBeNull()
    expect(checkTypedName('Ани', makeInput({ ownPending: true }))).toBeNull()
    expect(checkTypedName(' ани ', makeInput())).toEqual({
      kind: 'offer',
      seatId: 'ani',
    })
    expect(
      checkTypedName('дани', makeInput({ takenSeatIds: new Set(['dani']) })),
    ).toEqual({ kind: 'letter', reason: 'other-phone', clashKey: 'дани' })
    expect(checkTypedName('Цвети', makeInput())).toEqual({
      kind: 'letter',
      reason: 'on-bill',
      clashKey: 'цвети',
    })
    expect(
      checkTypedName('Ани', makeInput({ declinedKeys: new Set(['ани']) })),
    ).toEqual({ kind: 'letter', reason: 'on-bill', clashKey: 'ани' })

    expect(answerSameName('ani', 'Ани', makeInput())).toEqual({
      kind: 'offer',
      seatId: 'ani',
    })
    expect(answerSameName(null, 'Цвети', makeInput())).toEqual({
      kind: 'letter',
      reason: 'on-bill',
      clashKey: 'цвети',
    })
    expect(letterPrefill('  ани')).toBe('Ани ')
    expect(nameHint('on-bill', 'ани')).toContain('Ани\u00a0К.')
    expect(takenElsewhereNote('дани')).toContain('Дани')
  })
})
