import { describe, expect, it } from 'vitest'
import { byHandCents, payerInstead } from './covering-payment'
import { COMBINED_PAYMENT_MESSAGES } from './combined-payment-messages'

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

describe('byHandCents', () => {
  const received = (paidAt: number, amountCents = 300) => ({
    ...paid('ani', undefined, amountCents),
    paidAt,
    note: 'Получено',
  })
  const givenBack = (amountCents: number, paidAt = 9) => ({
    ...paid('ani', undefined, -amountCents),
    paidAt,
    refundToParticipantId: 'ani',
  })

  it('is what the Host marked for the seat, never a confirmed Pay request or another seat', () => {
    expect(
      byHandCents(
        [
          received(1),
          { ...received(2, 50), note: undefined },
          { ...received(3), note: COMBINED_PAYMENT_MESSAGES.cashPaymentNote },
          {
            ...received(4),
            note: COMBINED_PAYMENT_MESSAGES.combinedPaymentNote,
          },
          { ...received(5), paidByParticipantId: 'bobi' },
          { ...received(6), participantId: 'viki' },
        ],
        'ani',
      ),
    ).toBe(350)
  })

  it('counts from a moment on, and less what was given back, newest money first', () => {
    const before = received(1, 500)
    const after = received(5, 300)
    expect(byHandCents([before, after], 'ani', 5)).toBe(300)
    expect(byHandCents([before, after], 'ani', 6)).toBe(0)
    expect(byHandCents([before, after, givenBack(100)], 'ani', 5)).toBe(200)
    expect(byHandCents([before, after, givenBack(400)], 'ani', 5)).toBe(0)
    expect(byHandCents([before, after, givenBack(400)], 'ani')).toBe(400)
  })

  it('a refund takes back only money that was there before it', () => {
    const old = received(1)
    const back = givenBack(300, 2)
    const fresh = received(5)
    for (const rows of [
      [old, back, fresh],
      [fresh, back, old],
    ]) {
      expect(byHandCents(rows, 'ani', 5)).toBe(300)
      expect(byHandCents(rows, 'ani')).toBe(300)
    }
    // Each refund is replayed at its own time.
    expect(
      byHandCents([old, back, fresh, givenBack(100, 6), received(7)], 'ani', 5),
    ).toBe(500)
    // More than was there is nobody's later money.
    expect(byHandCents([old, givenBack(500, 2), fresh], 'ani')).toBe(300)
  })

  it('at one moment the row written first was there first', () => {
    const row = <T extends object>(one: T, _creationTime: number) => ({
      ...one,
      _creationTime,
    })
    const back = row(givenBack(300, 5), 2)
    expect(byHandCents([row(received(5), 1), back], 'ani')).toBe(0)
    expect(byHandCents([row(received(5), 3), back], 'ani')).toBe(300)
  })

  it('a refund takes back the money of whom it went to', () => {
    const bobis = { ...received(1), paidByParticipantId: 'bobi' }
    const toBobi = { ...givenBack(300, 6), refundToParticipantId: 'bobi' }
    expect(byHandCents([bobis, received(5), toBobi], 'ani', 5)).toBe(300)
    expect(byHandCents([bobis, received(5), givenBack(300, 6)], 'ani')).toBe(0)
  })
})
