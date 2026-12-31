import { describe, expect, it } from 'vitest'
import {
  parseFriendGroupInput,
  summarizeAddMembersToBill,
} from './friend-group-schema'

describe('friend-group-schema', () => {
  it('validates group names and duplicate members and summarizes bill additions', () => {
    expect(
      parseFriendGroupInput({
        name: 'Колеги',
        memberNames: ['Иван', 'Мария'],
      }).success,
    ).toBe(true)
    expect(
      parseFriendGroupInput({ name: ' ', memberNames: ['Иван'] }).success,
    ).toBe(false)
    expect(
      parseFriendGroupInput({
        name: 'Колеги',
        memberNames: ['Иван', 'иван'],
      }).success,
    ).toBe(false)

    expect(summarizeAddMembersToBill({ added: 0, skipped: 2 })).toBe(
      'Всички от групата вече са добавени',
    )
    expect(summarizeAddMembersToBill({ added: 2, skipped: 1 })).toContain('2')
  })
})
