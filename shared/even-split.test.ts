import { describe, expect, it } from 'vitest'
import { evenSplitSeats } from './even-split'

const seats = [
  { id: 'host', sortOrder: 0 },
  { id: 'maria', sortOrder: 2 },
  { id: 'ani', sortOrder: 1 },
  { id: 'bobi', sortOrder: 3 },
]

describe('who „Раздели поравно“ splits free Units among', () => {
  it('leaves out seats that paid or have a Sent transfer', () => {
    expect(
      evenSplitSeats({
        participants: seats,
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
      everyonePaid: false,
    })
  })

  it('splits among everyone, in table order, when nobody paid', () => {
    expect(
      evenSplitSeats({ participants: seats, payments: [], sentRequests: [] }),
    ).toEqual({
      includedIds: ['host', 'ani', 'maria', 'bobi'],
      excluded: [],
      everyonePaid: false,
    })
  })

  it('falls back to everyone when that would leave nobody', () => {
    const result = evenSplitSeats({
      participants: [{ id: 'maria', sortOrder: 0 }],
      payments: [{ participantId: 'maria', amountCents: 500 }],
      sentRequests: [],
    })
    expect(result).toEqual({
      includedIds: ['maria'],
      excluded: [],
      everyonePaid: true,
    })
  })

  it('counts a partial payment as paid', () => {
    const result = evenSplitSeats({
      participants: seats,
      payments: [{ participantId: 'bobi', amountCents: 1 }],
      sentRequests: [],
    })
    expect(result.excluded).toEqual([{ id: 'bobi', reason: 'paid' }])
  })

  it('counts a seat whose money all went back as not paid', () => {
    const result = evenSplitSeats({
      participants: seats,
      payments: [
        { participantId: 'bobi', amountCents: 300 },
        { participantId: 'bobi', amountCents: -300 },
      ],
      sentRequests: [],
    })
    expect(result.excluded).toEqual([])
  })
})
