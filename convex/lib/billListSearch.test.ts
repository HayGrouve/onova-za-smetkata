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
      listParticipantNames: ['Иван', 'Мария'],
    }
    expect(billMatchesHomeSearch(bill, '')).toBe(true)
    expect(billMatchesHomeSearch(bill, 'meze')).toBe(true)
    expect(billMatchesHomeSearch(bill, 'мар')).toBe(true)
    expect(billMatchesHomeSearch(bill, 'pizza')).toBe(false)
    expect(
      billMatchesHomeSearch(
        { restaurantName: 'X', listParticipantNames: undefined },
        'иван',
      ),
    ).toBe(false)
  })
})
