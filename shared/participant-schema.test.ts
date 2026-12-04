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

describe('participantNameKey', () => {
  it('treats names that only differ in spacing or invisible marks as one', () => {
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
  })

  it('treats full-width and other compatibility lookalikes as one', () => {
    expect(participantNameKey('Ｉｖａｎ')).toBe(participantNameKey('Ivan'))
    expect(participantNameKey('Ани　К.')).toBe(participantNameKey('Ани К.'))
    expect(participantNameKey('Мила ①')).toBe(participantNameKey('Мила 1'))
  })

  it('normalizes case and trim', () => {
    expect(participantNameKey('  Иван ')).toBe('иван')
  })
})

describe('parseParticipantName', () => {
  it('accepts valid names', () => {
    const result = parseParticipantName('  Мария ')
    expect(result.success).toBe(true)
    if (result.success) expect(result.data).toBe('Мария')
  })

  it('rejects empty names', () => {
    expect(parseParticipantName('  ').success).toBe(false)
  })

  it('saves names without direction overrides or invisible marks', () => {
    const result = parseParticipantName('\u202Eнави\u202C И\u200Bван\u2066 ')
    expect(result.success).toBe(true)
    if (result.success) expect(result.data).toBe('нави Иван')
  })

  it('keeps emoji joined together', () => {
    const family = '\u{1F468}\u200D\u{1F467}'
    const result = parseParticipantName(`Ани ${family}`)
    expect(result.success).toBe(true)
    if (result.success) expect(result.data).toBe(`Ани ${family}`)
  })

  it('rejects a name made only of invisible marks', () => {
    expect(parseParticipantName('\u202E\u200B\u2066').success).toBe(false)
  })

  it('rejects overlong names', () => {
    expect(parseParticipantName('x'.repeat(PERSON_NAME_MAX + 1)).success).toBe(
      false,
    )
  })
})

describe('validateParticipantAdd', () => {
  const baseContext = {
    existingNames: ['Иван'],
    participantCount: 1,
  }

  it('rejects duplicates case-insensitively', () => {
    const result = validateParticipantAdd({ name: 'иван' }, baseContext)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toBe('Този участник вече е на сметката')
    }
  })

  it('rejects when cap reached', () => {
    const result = validateParticipantAdd(
      { name: 'Петър' },
      { existingNames: [], participantCount: BILL_PARTICIPANTS_MAX },
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toBe('Максимум 50 участника на сметка')
    }
  })

  it('accepts a new valid name', () => {
    const result = validateParticipantAdd({ name: 'Георги' }, baseContext)
    expect(result).toEqual({ ok: true, name: 'Георги' })
  })
})

describe('findSeatNamed', () => {
  const seats = [
    { _id: 'a', name: 'Иван' },
    { _id: 'b', name: 'Мария К.' },
  ]

  it('finds the seat whose name looks the same', () => {
    expect(findSeatNamed(seats, ' иван ')?._id).toBe('a')
    expect(findSeatNamed(seats, 'мария  к.')?._id).toBe('b')
  })

  it('finds nothing for a different name', () => {
    expect(findSeatNamed(seats, 'Иван К.')).toBeUndefined()
  })
})

describe('validateParticipantRename', () => {
  it('lets a seat respell its own name', () => {
    expect(
      validateParticipantRename('ИВАН', { otherNames: ['Мария'] }),
    ).toEqual({ ok: true, name: 'ИВАН' })
  })

  it('refuses a name another seat has', () => {
    const result = validateParticipantRename('мария', {
      otherNames: ['Мария'],
    })
    expect(result.ok).toBe(false)
  })

  it('refuses an invalid name', () => {
    expect(validateParticipantRename('  ', { otherNames: [] }).ok).toBe(false)
  })
})

describe('a name a Guest typed', () => {
  it.each([
    ['дани к', 'Дани К'],
    ['анна-мария петрова', 'Анна-Мария Петрова'],
    ['мария–луиза', 'Мария–Луиза'],
    ['и.к.', 'И.К.'],
    ['иван (ванката)', 'Иван (Ванката)'],
    ['„бебо“', '„Бебо“'],
    ['van der berg', 'Van Der Berg'],
    ['ДАНИ мcДоналд', 'ДАНИ МcДоналд'],
    ['ivan  i.', 'Ivan  I.'],
  ])(
    '„%s“ → „%s“: a capital starts each word, the rest stays as typed',
    (typed, saved) => {
      expect(capitalizeNameWords(typed)).toBe(saved)
    },
  )
})
