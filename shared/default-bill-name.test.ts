import { expect, it } from 'vitest'
import { billNameAndDate } from './default-bill-name'

it('says the date once on a bill that goes by it, named so or not', () => {
  const date = Date.UTC(2027, 0, 1, 12)
  expect(billNameAndDate({ restaurantName: 'Сметка 01.01', date })).toBe(
    'Сметка 01.01',
  )
  expect(billNameAndDate({ restaurantName: 'Чучура', date })).toMatch(
    /^Чучура, 0?1 \S+$/,
  )
  expect(billNameAndDate({ restaurantName: ' ', date })).toBe('Сметка 01.01')
})
