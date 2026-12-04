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

function input(
  overrides: Partial<Parameters<typeof checkTypedName>[1]> = {},
): Parameters<typeof checkTypedName>[1] {
  return {
    participants: seats,
    hostParticipantId: 'host',
    takenSeatIds: new Set<string>(),
    declinedKeys: new Set<string>(),
    ownPending: false,
    ...overrides,
  }
}

describe('a typed name on the join page', () => {
  it('a new name goes to the server', () => {
    expect(checkTypedName('Мими', input())).toBeNull()
  })

  it('a free seat with that name is offered: „Ти ли си Ани?“', () => {
    expect(checkTypedName(' ани ', input())).toEqual({
      kind: 'offer',
      seatId: 'ani',
    })
  })

  it('a seat on another phone asks for a letter, saying whose phone has it', () => {
    expect(
      checkTypedName('дани', input({ takenSeatIds: new Set(['dani']) })),
    ).toEqual({ kind: 'letter', reason: 'other-phone', clashKey: 'дани' })
  })

  it('the Host’s name, or one answered „Не“, asks for a letter', () => {
    expect(checkTypedName('Цвети', input())).toEqual({
      kind: 'letter',
      reason: 'on-bill',
      clashKey: 'цвети',
    })
    expect(
      checkTypedName('Ани', input({ declinedKeys: new Set(['ани']) })),
    ).toEqual({ kind: 'letter', reason: 'on-bill', clashKey: 'ани' })
  })

  it('a name this phone may have added already goes to the server', () => {
    expect(checkTypedName('Ани', input({ ownPending: true }))).toBeNull()
  })

  it('the server’s „already on the bill“ answers the same way', () => {
    expect(answerSameName('ani', 'Ани', input())).toEqual({
      kind: 'offer',
      seatId: 'ani',
    })
    expect(answerSameName(null, 'Цвети', input())).toEqual({
      kind: 'letter',
      reason: 'on-bill',
      clashKey: 'цвети',
    })
  })
})

describe('the words for it', () => {
  it('keeps the name, with room for a letter', () => {
    expect(letterPrefill('  ани')).toBe('Ани ')
  })

  it('one message per case, the example kept on one line', () => {
    expect(nameHint('on-bill', 'ани')).toBe(
      'Ани вече е на масата. Добави буква от фамилията, напр. „Ани\u00a0К.“',
    )
    expect(nameHint('other-phone', 'Дани')).toBe(
      'Дани вече е отворено другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото. Друг човек? Добави буква: „Дани\u00a0К.“',
    )
    expect(nameHint('just-taken', 'Дани')).toBe(
      'Дани току-що се отвори другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото. Друг човек? Добави буква: „Дани\u00a0К.“',
    )
    expect(nameHint('free-now', 'дани')).toBe(
      'Мястото на Дани е свободно. Докосни го.',
    )
    expect(takenElsewhereNote('дани')).toBe(
      'Дани вече е отворено другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото.',
    )
    expect(nameHint('removed', 'дани')).toBe(
      'Дани вече не е на масата. Натисни „Влез“, за да влезеш с това име.',
    )
  })
})
