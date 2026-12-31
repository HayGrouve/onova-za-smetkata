import { describe, expect, it } from 'vitest'
import { evenSplitSeats } from './even-split'

const seats = [
  { id: 'host', sortOrder: 0 },
  { id: 'maria', sortOrder: 2 },
  { id: 'ani', sortOrder: 1 },
  { id: 'bobi', sortOrder: 3 },
]
const owed = { host: 500, maria: 500, ani: 500, bobi: 500 }

describe('evenSplitSeats', () => {
  it('excludes seats with paid money or Sent transfers, keeps Host in, and orders by sortOrder', () => {
    expect(
      evenSplitSeats({
        participants: seats,
        owedCents: owed,
        hostParticipantId: 'host',
        payments: [
          { participantId: 'host', amountCents: 200 },
          { participantId: 'maria', amountCents: 1 },
        ],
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

  it('includes zero-Share seats holding overpay and fully refunded seats, and returns empty if all non-Host paid', () => {
    const zeroShare = evenSplitSeats({
      participants: seats,
      owedCents: { ...owed, maria: 0 },
      payments: [
        { participantId: 'maria', amountCents: 330 },
        { participantId: 'bobi', amountCents: 300 },
        { participantId: 'bobi', amountCents: -300 },
      ],
      sentRequests: [],
    })
    expect(zeroShare.includedIds).toEqual(['host', 'ani', 'maria', 'bobi'])

    const allPaid = evenSplitSeats({
      participants: [{ id: 'maria', sortOrder: 0 }],
      owedCents: owed,
      payments: [{ participantId: 'maria', amountCents: 500 }],
      sentRequests: [],
    })
    expect(allPaid).toEqual({
      includedIds: [],
      excluded: [{ id: 'maria', reason: 'paid' }],
    })
  })
})
