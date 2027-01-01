import { describe, expect, it } from 'vitest'
import {
  billMatchesHomeSearch,
  normalizeHomeBillSearch,
} from './billListSearch'

describe('billListSearch', () => {
  it('normalizes search queries and matches restaurant and participant names case-insensitively', () => {
    expect(normalizeHomeBillSearch('  MeZE  ')).toBe('meze')
    expect(normalizeHomeBillSearch('   ')).toBe('')
    expect(normalizeHomeBillSearch(undefined)).toBe('')

    const bill = {
      restaurantName: 'Meze Bar',
      date: Date.UTC(2026, 11, 31, 12),
      listParticipantNames: ['Иван', 'Мария'],
    }
    expect(billMatchesHomeSearch(bill, '')).toBe(true)
    expect(billMatchesHomeSearch(bill, 'meze')).toBe(true)
    expect(billMatchesHomeSearch(bill, 'мар')).toBe(true)
    expect(billMatchesHomeSearch(bill, 'pizza')).toBe(false)
    expect(
      billMatchesHomeSearch(
        { ...bill, restaurantName: 'X', listParticipantNames: undefined },
        'иван',
      ),
    ).toBe(false)
    expect(
      billMatchesHomeSearch({ ...bill, restaurantName: '' }, 'сметка 31.12'),
    ).toBe(true)
  })
})
