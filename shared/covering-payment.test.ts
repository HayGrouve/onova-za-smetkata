import { describe, expect, it } from 'vitest'
import { payerInstead } from './covering-payment'

const paid = (participantId: string, by?: string, amountCents = 300) => ({
  participantId,
  amountCents,
  ...(by ? { paidByParticipantId: by } : {}),
})

describe('payerInstead', () => {
  it.each([
    ['another Guest paid for the seat', [paid('ani', 'bobi')], 'bobi'],
    ['the Host marked it by hand', [paid('ani')], undefined],
    [
      'the phone itself paid for its Covered seat',
      [paid('ani', 'mimi')],
      undefined,
    ],
    ['it was given back', [paid('ani', 'bobi', -300)], undefined],
    ['the payment is for another seat', [paid('viki', 'bobi')], undefined],
    [
      'several paid: the last one',
      [paid('ani', 'viki', 100), paid('ani', 'bobi', 200)],
      'bobi',
    ],
  ])('%s', (_, payments, payer) => {
    expect(payerInstead(payments, 'ani', ['ani', 'mimi'])).toBe(payer)
  })
})
