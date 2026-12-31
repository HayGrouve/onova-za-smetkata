import { describe, expect, it } from 'vitest'
import {
  capitalizeNameWords,
  findSeatNamed,
  participantNameKey,
  parseParticipantName,
  validateParticipantAdd,
  validateParticipantRename,
} from './participant-schema'
import { BILL_PARTICIPANTS_MAX, PERSON_NAME_MAX } from './validation/constants'

describe('participant-schema', () => {
  it('participantNameKey collapses spacing, invisible marks, NFD, and NFKC compatibility lookalikes', () => {
    const key = participantNameKey('Иван Петров')
    for (const lookalike of [
      'Иван  Петров',
      'Иван\u00a0Петров',
      'Иван Петров\u200b',
      'Иван \u200dПетров',
    ]) {
      expect(participantNameKey(lookalike)).toBe(key)
    }
    expect(participantNameKey('Йордан'.normalize('NFD'))).toBe(
      participantNameKey('Йордан'),
    )
    expect(participantNameKey('Ｉｖａｎ')).toBe(participantNameKey('Ivan'))
    expect(participantNameKey('Ани　К.')).toBe(participantNameKey('Ани К.'))
    expect(participantNameKey('Мила ①')).toBe(participantNameKey('Мила 1'))
  })

  it('parseParticipantName strips direction overrides/zero-width marks, keeps joined emoji, and rejects empty/overlong', () => {
    const stripped = parseParticipantName('\u202Eнави\u202C И\u200Bван\u2066 ')
    expect(stripped.success && stripped.data).toBe('нави Иван')
    const family = '\u{1F468}\u200D\u{1F467}'
    expect(parseParticipantName(`Ани ${family}`)).toEqual({
      success: true,
      data: `Ани ${family}`,
    })
    expect(parseParticipantName('\u202E\u200B\u2066').success).toBe(false)
    expect(parseParticipantName('x'.repeat(PERSON_NAME_MAX + 1)).success).toBe(
      false,
    )
  })

  it('capitalizeNameWords capitalizes the start of every word after punctuation while keeping the rest as typed', () => {
    for (const [typed, saved] of [
      ['дани к', 'Дани К'],
      ['анна-мария петрова', 'Анна-Мария Петрова'],
      ['мария–луиза', 'Мария–Луиза'],
      ['и.к.', 'И.К.'],
      ['иван (ванката)', 'Иван (Ванката)'],
      ['„бебо“', '„Бебо“'],
      ['ДАНИ мcДоналд', 'ДАНИ МcДоналд'],
    ] as const) {
      expect(capitalizeNameWords(typed)).toBe(saved)
    }
  })

  it('validates add, rename, cap, and normalized seat lookup', () => {
    const seats = [
      { _id: 'a', name: 'Иван' },
      { _id: 'b', name: 'Мария К.' },
    ]
    expect(findSeatNamed(seats, ' иван ')?._id).toBe('a')
    expect(findSeatNamed(seats, 'Иван К.')).toBeUndefined()

    expect(
      validateParticipantAdd(
        { name: 'Георги' },
        { existingNames: ['Иван'], participantCount: 1 },
      ),
    ).toEqual({ ok: true, name: 'Георги' })
    expect(
      validateParticipantAdd(
        { name: 'иван' },
        { existingNames: ['Иван'], participantCount: 1 },
      ).ok,
    ).toBe(false)
    expect(
      validateParticipantAdd(
        { name: 'Петър' },
        { existingNames: [], participantCount: BILL_PARTICIPANTS_MAX },
      ).ok,
    ).toBe(false)

    expect(
      validateParticipantRename('ИВАН', { otherNames: ['Мария'] }),
    ).toEqual({ ok: true, name: 'ИВАН' })
    expect(
      validateParticipantRename('мария', { otherNames: ['Мария'] }).ok,
    ).toBe(false)
    expect(validateParticipantRename('  ', { otherNames: [] }).ok).toBe(false)
  })
})
