import { expect, it } from 'vitest'
import { joinLinkMessage } from './bill-join-url.ts'
import { formatBillShareText } from './bill-share.ts'

const date = Date.UTC(2027, 0, 7, 12)

it('messages name the bill once: by its restaurant, or „Сметка 07.01“ without one', () => {
  const link = (restaurantName: string) =>
    joinLinkMessage({ restaurantName, date, totalCents: 11600 })
  expect(link('Механа')).toMatch(/^Механа: 116,00\s€\. /)
  expect(link('')).toMatch(/^Сметка 07\.01: 116,00\s€\. /)

  const firstLine = (restaurantName: string) =>
    formatBillShareText({
      restaurantName,
      date: new Date(date),
      billTotalCents: 0,
      breakdown: { participants: [], items: [], assignments: [] },
      participants: [],
    }).split('\n')[0]
  expect(firstLine('Механа')).toBe('Сметка: Механа')
  expect(firstLine('Сметка 07.01')).toBe('Сметка 07.01')
  expect(firstLine(' ')).toBe('Сметка 07.01')
})
