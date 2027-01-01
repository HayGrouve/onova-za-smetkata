import { expect, it } from 'vitest'
import { buildTableReminder } from './payment-reminder.ts'

/** Amounts keep „€“ on their line with a non-breaking space. */
const plain = (text: string) => text.replaceAll('\u00a0', ' ')

it('names everybody who owes on this bill in one message, with its link', () => {
  const bill = {
    restaurantName: 'Механа',
    date: Date.UTC(2026, 11, 4, 12),
  }
  expect(
    plain(
      buildTableReminder({
        bill,
        owes: [
          { name: 'Петър', cents: 708 },
          { name: 'Мария', cents: 500 },
        ],
        joinUrl: 'https://x/j',
      }),
    ),
  ).toBe(
    'Здравейте! За сметката в „Механа“ (4 декември) остават: Петър 7,08 €, Мария 5,00 €. Може да платите от линка: https://x/j',
  )
  // A name the app gave the bill says nothing to anybody else.
  expect(
    plain(
      buildTableReminder({
        bill: { ...bill, restaurantName: 'Сметка 04.12' },
        owes: [{ name: 'Петър', cents: 708 }],
        joinUrl: null,
      }),
    ),
  ).toBe('Здрасти, Петър! За сметката от 4 декември остава 7,08 €.')
})
