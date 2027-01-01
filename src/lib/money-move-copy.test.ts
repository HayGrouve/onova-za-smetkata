import { expect, it } from 'vitest'
import { moneyMoveLines } from './money-move-copy.ts'
import type { MoneyMove } from '../../shared/money-moves.ts'

const say = (how: MoneyMove['how'], rest: Partial<MoneyMove>) =>
  moneyMoveLines(
    [
      {
        seatId: 'm',
        how,
        owesCents: 0,
        backCents: 0,
        hadBackCents: 0,
        ...rest,
      },
    ],
    () => 'Мария',
  )[0].replaceAll('\u00a0', ' ')

it('says what each person will owe or get back in all', () => {
  expect(say('paid', { owesCents: 284 })).toBe(
    'Мария вече плати. Ще дължи още 2,84 €.',
  )
  expect(say('coveredSent', { owesCents: 284 })).toBe(
    'За Мария вече е отбелязано плащане. Ще дължи още 2,84 €.',
  )
  expect(say('paid', { hadBackCents: 300, backCents: 877 })).toBe(
    'Мария ще получи обратно 8,77 €.',
  )
  expect(say('paid', { hadBackCents: 186, owesCents: 14 })).toBe(
    'Мария няма да получи обратно 1,86 €, ще дължи 0,14 €.',
  )
  expect(say('paid', {})).toBe('Мария вече плати. Няма да дължи нищо повече.')
})
