import { describe, expect, it } from 'vitest'
import { nextSyncedAuthName, resolveHostParticipantName } from './host-profile'

describe('host-profile', () => {
  it('resolves Host Auth name (trimming, bounding, invisible fallback) and syncs changes without clearing', () => {
    expect(resolveHostParticipantName({ authName: '  Иван Петров  ' })).toBe(
      'Иван Петров',
    )
    expect(
      resolveHostParticipantName({ authName: `Иван\u0007${'я'.repeat(80)}` }),
    ).toBe(`Иван${'я'.repeat(46)}`)
    expect(resolveHostParticipantName({ authName: '\u200b\u3164' })).toBe(
      'домакин',
    )
    expect(resolveHostParticipantName({ authName: null })).toBe('домакин')

    expect(nextSyncedAuthName(undefined, 'Иван Петров')).toBe('Иван Петров')
    expect(nextSyncedAuthName('  Иван Петров  ', 'Иван Петров')).toBeUndefined()
    expect(nextSyncedAuthName('Старо', 'Ново')).toBe('Ново')
    expect(nextSyncedAuthName('Иван', '  ')).toBeUndefined()
  })
})
