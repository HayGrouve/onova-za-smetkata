import { describe, expect, it } from 'vitest'
import { payerInstead } from './covering-payment'

const paid = (participantId: string, by?: string, amountCents = 300) => ({
  participantId,
  amountCents,
  ...(by ? { paidByParticipantId: by } : {}),
})

describe('payerInstead', () => {
  it('returns the external Guest who paid for the seat, taking the last payer when several paid', () => {
    expect(payerInstead([paid('ani', 'bobi')], 'ani', ['ani', 'mimi'])).toBe(
      'bobi',
    )
    expect(
      payerInstead(
        [paid('ani', 'viki', 100), paid('ani', 'bobi', 200)],
        'ani',
        ['ani', 'mimi'],
      ),
    ).toBe('bobi')
  })

  it('returns undefined for manual Host payments, own-phone covered seats, refunds, and other seats', () => {
    expect(payerInstead([paid('ani')], 'ani', ['ani', 'mimi'])).toBeUndefined()
    expect(
      payerInstead([paid('ani', 'mimi')], 'ani', ['ani', 'mimi']),
    ).toBeUndefined()
    expect(
      payerInstead([paid('ani', 'bobi', -300)], 'ani', ['ani', 'mimi']),
    ).toBeUndefined()
    expect(
      payerInstead([paid('viki', 'bobi')], 'ani', ['ani', 'mimi']),
    ).toBeUndefined()
  })
})
