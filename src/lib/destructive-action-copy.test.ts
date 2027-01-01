import { describe, expect, it } from 'vitest'
import { getMoveToPhoneCopy } from './destructive-action-copy.ts'

const nothing = {
  photos: 0,
  note: false,
  lineNotes: false,
  claims: false,
  rate: false,
  seats: 0,
}
const reasons = (left: Partial<typeof nothing>) =>
  JSON.stringify(
    getMoveToPhoneCopy({ left: { ...nothing, ...left }, replaces: false }),
  )

describe('getMoveToPhoneCopy', () => {
  it('speaks of one lost thing as one, and of several as several', () => {
    expect(reasons({ photos: 1 })).toContain(
      'Не минава и се изтрива: снимката.',
    )
    expect(reasons({ photos: 2 })).toContain(
      'Не минават и се изтриват: снимките.',
    )
    expect(reasons({ photos: 1, claims: true })).toContain(
      'Не минават и се изтриват: снимката, кой какво е взел.',
    )
    expect(reasons({})).not.toContain('изтрива')
  })
})
