import { expect, it } from 'vitest'
import { billExtraRows } from './bill-extras'

const tipLabel = (foodCents: number, tipCents: number, discountCents = 0) =>
  billExtraRows(foodCents, { tipCents, discountCents }).find(
    (row) => row.kind === 'tip',
  )?.label

it('names a tip’s percent only when it gives exactly this tip', () => {
  expect(tipLabel(11800, 1180)).toBe('Бакшиш 10%')
  // 9.83 %: „10%“ beside it would be 11,80 €.
  expect(tipLabel(11800, 1160)).toBe('Бакшиш')
  // To the cent, as the percent itself is rounded (10 % of 503,95 €).
  expect(tipLabel(50395, 5040)).toBe('Бакшиш 10%')
  // Of the lines after the discount.
  expect(tipLabel(12800, 1180, 1000)).toBe('Бакшиш 10%')
  // Too small a part to name, and nothing to take a percent of.
  expect(tipLabel(100000, 100)).toBe('Бакшиш')
  expect(tipLabel(0, 300)).toBe('Бакшиш')
})
