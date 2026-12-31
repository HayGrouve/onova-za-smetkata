import { describe, expect, it } from 'vitest'
import { GUEST_FLOW_MESSAGES } from './guest-flow-messages'
import {
  sessionSeatIds,
  validateCoveredSeatSelection,
} from './guest-seat-selection'

describe('guest-seat-selection', () => {
  it('validates covered seats (dedups free, rejects own/Host/foreign/taken) and lists session seats with own first', () => {
    const base = {
      ownParticipantId: 'me',
      billParticipantIds: ['host', 'me', 'partner', 'friend'],
      hostParticipantId: 'host',
      takenByOtherSessions: new Set<string>(['friend']),
    }
    expect(
      validateCoveredSeatSelection({
        ...base,
        coveredParticipantIds: ['partner', 'partner'],
      }),
    ).toEqual({ ok: true, coveredParticipantIds: ['partner'] })
    expect(
      validateCoveredSeatSelection({ ...base, coveredParticipantIds: [] }),
    ).toEqual({ ok: true, coveredParticipantIds: [] })
    expect(
      validateCoveredSeatSelection({ ...base, coveredParticipantIds: ['me'] }),
    ).toEqual({ ok: false, message: GUEST_FLOW_MESSAGES.coveredSeatIsOwn })
    expect(
      validateCoveredSeatSelection({
        ...base,
        coveredParticipantIds: ['host'],
      }),
    ).toEqual({ ok: false, message: GUEST_FLOW_MESSAGES.coveredSeatIsHost })
    expect(
      validateCoveredSeatSelection({
        ...base,
        coveredParticipantIds: ['stranger'],
      }),
    ).toEqual({ ok: false, message: GUEST_FLOW_MESSAGES.participantNotOnBill })
    expect(
      validateCoveredSeatSelection({
        ...base,
        coveredParticipantIds: ['friend'],
      }),
    ).toEqual({ ok: false, message: GUEST_FLOW_MESSAGES.coveredSeatTaken })

    expect(
      sessionSeatIds({
        participantId: 'me',
        coveredParticipantIds: ['partner', 'me'],
      }),
    ).toEqual(['me', 'partner'])
    expect(sessionSeatIds({ participantId: 'me' })).toEqual(['me'])
  })
})
