import { describe, expect, it } from 'vitest'
import { evenSplitSeats } from './even-split'

const seats = [
  { id: 'host', sortOrder: 0 },
  { id: 'maria', sortOrder: 2 },
  { id: 'ani', sortOrder: 1 },
  { id: 'bobi', sortOrder: 3 },
]

/** Everyone's Share is 5,00 €. */
const owed = { host: 500, maria: 500, ani: 500, bobi: 500 }

describe('who „Раздели поравно“ splits free Units among', () => {
  it.each([
    ['before the refund', []],
    [
      'after the refund',
      [{ participantId: 'maria', amountCents: -330, refundTo: 'bobi' }],
    ],
  ])(
    'keeps in a seat with a Share of 0 that only holds someone’s overpay (%s)',
    (_, refund) => {
      // Боби paid 3,30 € for Мария; her beer went back, so her Share is 0.
      const result = evenSplitSeats({
        participants: seats,
        owedCents: { ...owed, maria: 0 },
        payments: [{ participantId: 'maria', amountCents: 330 }, ...refund],
        sentRequests: [],
      })
      expect(result.includedIds).toContain('maria')
    },
  )

  it('counts a payment only up to the Share', () => {
    const result = evenSplitSeats({
      participants: seats,
      owedCents: { ...owed, maria: 200 },
      payments: [{ participantId: 'maria', amountCents: 330 }],
      sentRequests: [],
    })
    expect(result.excluded).toEqual([{ id: 'maria', reason: 'paid' }])
  })

  it('leaves out seats that paid or have a Sent transfer', () => {
    expect(
      evenSplitSeats({
        participants: seats,
        owedCents: owed,
        payments: [{ participantId: 'maria', amountCents: 500 }],
        sentRequests: [
          { payerParticipantId: 'ani', coveredParticipantIds: ['bobi'] },
        ],
      }),
    ).toEqual({
      includedIds: ['host'],
      excluded: [
        { id: 'ani', reason: 'sent' },
        { id: 'maria', reason: 'paid' },
        { id: 'bobi', reason: 'sent' },
      ],
    })
  })

  it('splits among everyone, in table order, when nobody paid', () => {
    expect(
      evenSplitSeats({
        participants: seats,
        owedCents: owed,
        payments: [],
        sentRequests: [],
      }),
    ).toEqual({
      includedIds: ['host', 'ani', 'maria', 'bobi'],
      excluded: [],
    })
  })

  it('always keeps the Host seat in, even if it shows a payment', () => {
    const result = evenSplitSeats({
      participants: seats,
      owedCents: owed,
      hostParticipantId: 'host',
      payments: [
        { participantId: 'host', amountCents: 200 },
        { participantId: 'ani', amountCents: 300 },
        { participantId: 'maria', amountCents: 300 },
        { participantId: 'bobi', amountCents: 300 },
      ],
      sentRequests: [],
    })
    expect(result.includedIds).toEqual(['host'])
  })

  it('leaves nobody to split among when every seat paid and none is the Host', () => {
    const result = evenSplitSeats({
      participants: [{ id: 'maria', sortOrder: 0 }],
      owedCents: owed,
      payments: [{ participantId: 'maria', amountCents: 500 }],
      sentRequests: [],
    })
    expect(result).toEqual({
      includedIds: [],
      excluded: [{ id: 'maria', reason: 'paid' }],
    })
  })

  it('counts a partial payment as paid', () => {
    const result = evenSplitSeats({
      participants: seats,
      owedCents: owed,
      payments: [{ participantId: 'bobi', amountCents: 1 }],
      sentRequests: [],
    })
    expect(result.excluded).toEqual([{ id: 'bobi', reason: 'paid' }])
  })

  it('counts a seat whose money all went back as not paid', () => {
    const result = evenSplitSeats({
      participants: seats,
      owedCents: owed,
      payments: [
        { participantId: 'bobi', amountCents: 300 },
        { participantId: 'bobi', amountCents: -300 },
      ],
      sentRequests: [],
    })
    expect(result.excluded).toEqual([])
  })
})
