// @vitest-environment edge-runtime
import { ConvexError } from 'convex/values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  GUEST_FLOW_MESSAGES,
  SEAT_MERGE_MESSAGES,
} from '../shared/guest-flow-messages'
import {
  BILL_PARTICIPANTS_MAX,
  GUEST_ADDED_SEATS_MAX,
  GUEST_ADD_BILL_RATE_MAX,
  GUEST_ADD_BILL_RATE_WINDOW_MS,
  GUEST_ADD_RATE_MAX,
  GUEST_ADD_RATE_WINDOW_MS,
} from '../shared/validation/constants'
import { GUEST_SESSION_TTL_MS } from './lib/guestSession'
import { FREED_SESSION_MS } from './lib/seatHandoff'
import { hashSessionToken } from './lib/sessionTokenHash'
import { loadBillRelations } from './lib/billListSummary'
import {
  giveBackBySender,
  thirdPartySettlement,
} from '../shared/seat-merge-money'
import {
  hostTakesUnits,
  joinAsGuest,
  reserve,
  seedBill,
  setBillStatus,
  setupConvex,
} from './test.setup'
import type { SeededBill, TestConvex } from './test.setup'

afterEach(() => {
  vi.useRealTimers()
})

function activeSeats(t: TestConvex, bill: SeededBill) {
  return t.query(api.guestSessions.listActiveForBill, {
    billId: bill.billId,
    shareToken: bill.shareToken,
  })
}

describe('picking a seat', () => {
  it('a seat belongs to one phone; the same phone may pick it again', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        ...ani,
      }),
    ).resolves.toEqual({ ok: true, coveredParticipantIds: [] })
  })

  it('switching seats frees the old one', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const phone = await joinAsGuest(t, bill, bill.seats['Ани'])

    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Боби'],
      sessionToken: phone.sessionToken,
    })

    expect(await activeSeats(t, bill)).toEqual([
      expect.objectContaining({ participantId: bill.seats['Боби'] }),
    ])
    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).resolves.toBeTruthy()
  })

  it('a wrong or rotated share link does not let anyone in', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const oldLink = { ...bill }

    await expect(
      joinAsGuest(t, { ...bill, shareToken: 'guessed' }, bill.seats['Ани']),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)

    await bill.host.mutation(api.bills.rotateShareToken, {
      billId: bill.billId,
    })
    await expect(joinAsGuest(t, oldLink, bill.seats['Ани'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.invalidShareLink,
    )
  })

  it('the Host seat is never a Guest’s to pick', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)

    await expect(joinAsGuest(t, bill, bill.hostSeat)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.hostSeatNotJoinable,
    )
    expect(await activeSeats(t, bill)).toEqual([])
  })

  it('a phone needs a real session token', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    for (const sessionToken of ['', 'short', 'x'.repeat(10_000)]) {
      await expect(
        t.mutation(api.guestSessions.claim, {
          billId: bill.billId,
          shareToken: bill.shareToken,
          participantId: bill.seats['Ани'],
          sessionToken,
        }),
      ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionRequired)
    }
  })

  it('rotating the share link signs every phone off at once', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    await hostTakesUnits(bill, bill.itemIds[0], [
      bill.seats['Ани'],
      bill.seats['Боби'],
    ])
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const reservation = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    await bill.host.mutation(api.bills.rotateShareToken, {
      billId: bill.billId,
    })

    // Session calls carry no share link: the old phone is stopped because
    // rotating ended its session, not because it sent a stale link.
    await expect(
      t.mutation(api.assignments.takeUnit, {
        itemIds: bill.itemIds,
        ...ani,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    await expect(
      t.mutation(api.guestSessions.heartbeat, { billId: bill.billId, ...ani }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    expect(
      await t.run((ctx) => ctx.db.get(reservation.requestId)),
    ).toMatchObject({ status: 'cancelled' })
  })

  it('a seat from another bill cannot be picked through this link', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const other = await seedBill(t, { guests: ['Чужд'] })

    await expect(joinAsGuest(t, bill, other.seats['Чужд'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.participantNotOnBill,
    )
  })

  it('a quiet phone loses its seat after the TTL; a heartbeat keeps it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      ...bobi,
    })
    vi.setSystemTime(Date.now() + 2_000)

    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).resolves.toBeTruthy()
    await expect(joinAsGuest(t, bill, bill.seats['Боби'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    await expect(
      t.mutation(api.guestSessions.heartbeat, {
        billId: bill.billId,
        ...ani,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
  })
})

const LEGACY_ANI = 'legacy-session-token-ani'
const LEGACY_BOBI = 'legacy-session-token-bobi'

/** A session as written before presence existed: no presence row, no mark. */
function insertLegacySession(
  t: TestConvex,
  bill: SeededBill,
  participantId: SeededBill['hostSeat'],
  sessionToken: string,
) {
  return t.run((ctx) =>
    ctx.db.insert('guestSessions', {
      billId: bill.billId,
      participantId,
      sessionToken,
      lastSeenAt: Date.now(),
      createdAt: Date.now(),
    }),
  )
}

describe('keeping a seat alive', () => {
  const legacyRows = (t: TestConvex) =>
    t.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_hasPresence', (q) => q.eq('hasPresence', undefined))
        .collect(),
    )
  const sessionRows = (t: TestConvex) =>
    t.run((ctx) => ctx.db.query('guestSessions').collect())
  const presenceRows = (t: TestConvex) =>
    t.run((ctx) => ctx.db.query('guestSessionPresence').collect())
  const guestView = (t: TestConvex, bill: SeededBill, sessionToken: string) =>
    t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      sessionToken,
    })

  it('a heartbeat writes only presence: the session and what queries read stay as they were', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const before = {
      sessions: await sessionRows(t),
      seats: await activeSeats(t, bill),
      view: await guestView(t, bill, ani.sessionToken),
      presence: await presenceRows(t),
    }

    vi.setSystemTime(Date.now() + 30_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      ...ani,
    })

    expect(await sessionRows(t)).toEqual(before.sessions)
    expect(await activeSeats(t, bill)).toEqual(before.seats)
    expect(await guestView(t, bill, ani.sessionToken)).toEqual(before.view)
    const [presence] = await presenceRows(t)
    expect(presence.lastSeenAt).toBe(before.presence[0].lastSeenAt + 30_000)
  })

  it('re-opening the join link on the same phone leaves the session row alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
    ])
    const before = await sessionRows(t)

    vi.setSystemTime(Date.now() + 10_000)
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [bill.seats['Боби']],
    })

    expect(await sessionRows(t)).toEqual(before)
    expect(await presenceRows(t)).toHaveLength(1)
  })

  it('saving the same Covered seats leaves the session row alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
    ])
    const before = await sessionRows(t)

    vi.setSystemTime(Date.now() + 10_000)
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [bill.seats['Боби']],
    })
    expect(await sessionRows(t)).toEqual(before)

    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [],
    })
    expect((await sessionRows(t))[0].coveredParticipantIds).toEqual([])
  })

  it('a phone that keeps checking in outlives the TTL and keeps acting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    for (let beat = 0; beat < 8; beat++) {
      vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 30_000)
      await t.mutation(api.guestSessions.heartbeat, {
        billId: bill.billId,
        ...ani,
      })
      // The minute sweep running in between must not touch a live phone.
      await t.mutation(internal.guestSessions.endQuiet, {})
    }

    await expect(
      t.mutation(api.assignments.takeUnit, { itemIds: bill.itemIds, ...ani }),
    ).resolves.toMatchObject({ unitIndex: 0 })
    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    expect(await sessionRows(t)).toHaveLength(1)
  })

  it('a quiet phone stops acting at the TTL and loses its seat when the sweep runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const reservation = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      ...bobi,
    })
    vi.setSystemTime(Date.now() + 2_000)

    // Queries do not read the clock: the quiet phone's seat is still shown
    // (and its view still resolves) until the sweep, but it cannot act.
    expect(await activeSeats(t, bill)).toHaveLength(2)
    expect((await guestView(t, bill, ani.sessionToken)).mySeatIds).toEqual([
      bill.seats['Ани'],
    ])
    await expect(
      t.mutation(api.assignments.takeUnit, { itemIds: bill.itemIds, ...ani }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)

    await t.mutation(internal.guestSessions.endQuiet, {})

    expect(await activeSeats(t, bill)).toEqual([
      expect.objectContaining({ participantId: bill.seats['Боби'] }),
    ])
    expect((await guestView(t, bill, ani.sessionToken)).mySeatIds).toEqual([])
    expect(await presenceRows(t)).toHaveLength(1)
    expect(
      await t.run((ctx) => ctx.db.get(reservation.requestId)),
    ).toMatchObject({ status: 'cancelled' })
    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).resolves.toBeTruthy()
  })

  it('a quiet Covered-seat holder no longer blocks the Guest it paid for', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 2 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    // Ани goes quiet; Боби keeps checking in. No sweep has run yet.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      ...bobi,
    })
    vi.setSystemTime(Date.now() + 2_000)

    // Ани's Reservation lapsed with her phone, so Боби may pay for himself.
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      }),
    ).resolves.toMatchObject({ requestId: expect.anything() })
  })

  it('release and the sweep leave no presence rows behind', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await joinAsGuest(t, bill, bill.seats['Боби'])
    expect(await presenceRows(t)).toHaveLength(2)

    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
    })
    expect(await presenceRows(t)).toHaveLength(1)

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)
    await t.mutation(internal.guestSessions.endQuiet, {})
    expect(await presenceRows(t)).toEqual([])
    expect(await sessionRows(t)).toEqual([])
  })

  it('sessions from before presence existed are live until their TTL, then swept within the minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    await insertLegacySession(t, bill, bill.seats['Ани'], LEGACY_ANI)
    await insertLegacySession(t, bill, bill.seats['Боби'], LEGACY_BOBI)

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    // Ани's old tab beats once: the session works and gains a presence row.
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      participantId: bill.seats['Ани'],
      sessionToken: LEGACY_ANI,
    })
    expect(await presenceRows(t)).toHaveLength(1)

    vi.setSystemTime(Date.now() + 2_000)
    await t.mutation(internal.guestSessions.endQuiet, {})

    expect((await sessionRows(t)).map((row) => row.sessionToken)).toEqual([
      LEGACY_ANI,
    ])
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: bill.seats['Ани'] },
    ])
  })

  it('the backfill gives old sessions presence, after which the sweep has no legacy rows to read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    await insertLegacySession(t, bill, bill.seats['Ани'], LEGACY_ANI)
    vi.setSystemTime(Date.now() + 30_000)
    await insertLegacySession(t, bill, bill.seats['Боби'], LEGACY_BOBI)
    const sessionsBefore = await sessionRows(t)
    expect(await legacyRows(t)).toHaveLength(2)

    await t.mutation(internal.backfill.guestSessionPresence, {})
    await t.mutation(internal.backfill.guestSessionPresence, {})

    expect(await legacyRows(t)).toEqual([])
    const presence = await presenceRows(t)
    expect(presence.map((row) => row.lastSeenAt)).toEqual(
      sessionsBefore.map((row) => row.lastSeenAt),
    )

    // Ани's time runs out first, measured from the session's old check-in.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 15_000)
    await t.mutation(internal.guestSessions.endQuiet, {})
    expect((await sessionRows(t)).map((row) => row.sessionToken)).toEqual([
      LEGACY_BOBI,
    ])
  })

  it('a session opened now is never read as a legacy row', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    await joinAsGuest(t, bill, bill.seats['Ани'])
    await joinAsGuest(t, bill, bill.seats['Боби'])

    expect(await legacyRows(t)).toEqual([])
    expect(await presenceRows(t)).toHaveLength(2)
  })
})

describe('Covered seats', () => {
  it('locks Covered seats to the phone and shows who holds them', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    await joinAsGuest(t, bill, bill.seats['Ани'], [bill.seats['Вики']])

    expect(await activeSeats(t, bill)).toEqual([
      expect.objectContaining({ participantId: bill.seats['Ани'] }),
      expect.objectContaining({
        participantId: bill.seats['Вики'],
        heldByParticipantId: bill.seats['Ани'],
      }),
    ])
    await expect(joinAsGuest(t, bill, bill.seats['Вики'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    await expect(
      joinAsGuest(t, bill, bill.seats['Боби'], [bill.seats['Вики']]),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatTaken)
  })

  it('never covers the Host seat or the own seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)

    await expect(
      joinAsGuest(t, bill, bill.seats['Ани'], [bill.hostSeat]),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatIsHost)
    await expect(
      joinAsGuest(t, bill, bill.seats['Ани'], [bill.seats['Ани']]),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatIsOwn)
  })

  it('cannot change Covered seats after the transfer was sent', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    const [itemId] = bill.itemIds
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
    ])
    for (const participantId of [bill.seats['Ани'], bill.seats['Боби']]) {
      await t.mutation(api.assignments.takeUnit, {
        itemIds: [itemId],
        participantId,
        sessionToken: ani.sessionToken,
      })
    }
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    await expect(
      t.mutation(api.guestSessions.updateCoveredSeats, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        coveredParticipantIds: [bill.seats['Вики']],
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatsLocked)
  })

  it('re-joining cannot change Covered seats after the transfer was sent', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
    ])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [bill.seats['Вики']],
    })

    expect(await activeSeats(t, bill)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participantId: bill.seats['Боби'],
          heldByParticipantId: bill.seats['Ани'],
        }),
      ]),
    )
    await expect(joinAsGuest(t, bill, bill.seats['Вики'])).resolves.toBeTruthy()
  })

  it('removing a Participant drops them from every phone’s Covered seats', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
      bill.seats['Вики'],
    ])

    await bill.host.mutation(api.participants.remove, {
      participantId: bill.seats['Вики'],
    })

    expect(await activeSeats(t, bill)).toEqual([
      expect.objectContaining({ participantId: bill.seats['Ани'] }),
      expect.objectContaining({ participantId: bill.seats['Боби'] }),
    ])
  })
})

describe('coming back after the TTL', () => {
  it('a phone back from Revolut still sees its sent transfer and cannot pay twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })

    // Ани sits in the Revolut app long enough for the session to lapse, then
    // comes back on the same tab.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: ani.sessionToken,
    })
    const pending = await t.query(api.combinedPayments.getPendingForGuest, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
    })
    expect(pending?._id).toBe(sent.requestId)
    // Opening Revolut again records nothing new: the same transfer waits.
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      }),
    ).resolves.toEqual(sent)
  })

  it('another phone taking the seat does not inherit its sent transfer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)
    const other = await joinAsGuest(t, bill, bill.seats['Ани'])

    expect(
      await t.query(api.combinedPayments.getPendingForGuest, {
        billId: bill.billId,
        sessionToken: other.sessionToken,
      }),
    ).toBeNull()
    // The transfer still waits for the Host, on the phone that sent it.
    expect(await t.run((ctx) => ctx.db.get(sent.requestId))).toMatchObject({
      status: 'pending',
    })
  })

  it('an expired phone cannot send, change or cancel a pay request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const { requestId } = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)
    const asAni = { billId: bill.billId, sessionToken: ani.sessionToken }
    for (const attempt of [
      t.mutation(api.combinedPayments.recordTransfer, {
        ...asAni,
        otherParticipantIds: [bill.seats['Боби']],
      }),
      t.mutation(api.combinedPayments.cancel, { ...asAni, requestId }),
      reserve(t, { ...asAni, otherParticipantIds: [bill.seats['Вики']] }),
    ]) {
      await expect(attempt).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    }
    expect(await t.run((ctx) => ctx.db.get(requestId))).toMatchObject({
      status: 'pending',
      coveredParticipantIds: [bill.seats['Боби']],
    })
    expect(
      (await t.run((ctx) => ctx.db.get(requestId)))?.transferInitiatedAt,
    ).toBeUndefined()
  })
})

describe('leaving the bill', () => {
  it('release frees the seats and cancels unsent pay requests, but keeps sent transfers', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    const [itemId] = bill.itemIds
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const vicky = await joinAsGuest(t, bill, bill.seats['Вики'])
    for (const participantId of Object.values(bill.seats)) {
      await bill.host.mutation(api.assignments.takeUnit, {
        itemIds: [itemId],
        participantId,
      })
    }
    // Ани picks Боби to pay for but has not opened Revolut yet.
    const unsent = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    // Вики already sent a transfer for her own Share.
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: vicky.sessionToken,
      otherParticipantIds: [],
    })

    for (const phone of [ani, vicky]) {
      await t.mutation(api.guestSessions.release, {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
      })
    }

    expect(await activeSeats(t, bill)).toEqual([])
    const status = (id: typeof unsent.requestId) =>
      t.run(async (ctx) => (await ctx.db.get(id))?.status)
    expect(await status(unsent.requestId)).toBe('cancelled')
    expect(await status(sent.requestId)).toBe('pending')
    // Боби is free to pay for himself again.
    await expect(joinAsGuest(t, bill, bill.seats['Боби'])).resolves.toBeTruthy()
  })

  it('releasing with an unknown token leaves no trace', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const buckets = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query('rateLimitBuckets').collect()).length,
      )
    const before = await buckets()

    for (let index = 0; index < 5; index++) {
      await t.mutation(api.guestSessions.release, {
        billId: bill.billId,
        sessionToken: `unknown-token-${index}-padding`,
      })
    }

    expect(await buckets()).toBe(before)
  })
})

function addSelf(
  t: TestConvex,
  bill: Pick<SeededBill, 'billId' | 'shareToken'>,
  name: string,
  sessionToken = `session-${crypto.randomUUID()}`,
  deviceId?: string,
) {
  return t
    .mutation(api.guestSessions.joinAsNew, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      name,
      sessionToken,
      ...(deviceId ? { deviceId } : {}),
    })
    .then(({ participantId }) => ({ participantId, sessionToken }))
}

/** Only the payment or request is left to keep the seat (the Unit was needed to pay). */
async function dropUnitsOf(t: TestConvex, participantId: Id<'participants'>) {
  await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('itemAssignments')
      .withIndex('by_participantId', (q) =>
        q.eq('participantId', participantId),
      )
      .collect()
    for (const row of rows) await ctx.db.delete(row._id)
  })
}

async function seat(t: TestConvex, participantId: Id<'participants'>) {
  return await t.run((ctx) => ctx.db.get(participantId))
}

describe('adding yourself', () => {
  it('a Guest with no name on the list adds a seat and holds it at once', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, '  Иван ')

    expect(await seat(t, ivan.participantId)).toMatchObject({
      name: 'Иван',
      addedByGuest: true,
    })
    // Phones see the seat, never which phone made it.
    const forGuest = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
    })
    const shown = forGuest.participants.find(
      (p) => p._id === ivan.participantId,
    )
    expect(shown).toBeDefined()
    expect(shown).not.toHaveProperty('creatorTokenHash')
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: ivan.participantId },
    ])
    // The seat is theirs: they can take a Unit right away.
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: ivan.participantId,
      sessionToken: ivan.sessionToken,
    })
  })

  it('new seats go last, after the names the Host made', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const ani = await seat(t, bill.seats['Ани'])
    expect((await seat(t, ivan.participantId))!.sortOrder).toBeGreaterThan(
      ani!.sortOrder,
    )
  })

  it('a retry with the same session token returns the same seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Иван')
    const retry = await addSelf(t, bill, 'Иван', first.sessionToken)

    expect(retry.participantId).toBe(first.participantId)
    const seats = await t.run((ctx) =>
      ctx.db
        .query('participants')
        .withIndex('by_billId', (q) => q.eq('billId', bill.billId))
        .collect(),
    )
    expect(seats.filter((p) => p.addedByGuest)).toHaveLength(1)
  })

  it('retries of one token are limited, like a heartbeat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Иван')
    for (let i = 0; i < 30; i++) {
      await addSelf(t, bill, 'Иван', first.sessionToken)
    }
    await expect(addSelf(t, bill, 'Иван', first.sessionToken)).rejects.toThrow(
      'Твърде много заявки',
    )
  })

  it('a retry after the answer was lost and the session lapsed takes the seat again, rights kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Ивн')
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})

    const retry = await addSelf(t, bill, 'ивн', first.sessionToken)
    expect(retry.participantId).toBe(first.participantId)
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: first.participantId },
    ])
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: first.sessionToken,
      name: 'Иван',
    })
    expect((await seat(t, first.participantId))!.name).toBe('Иван')
  })

  it('a lapsed retry does not take the seat while another phone holds it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Иван')
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    await joinAsGuest(t, bill, first.participantId)

    await expect(addSelf(t, bill, 'Иван', first.sessionToken)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameOnBill,
    )
  })

  it('a retry with a different name never returns the old seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Иван')
    const other = await addSelf(t, bill, 'Мария', first.sessionToken)

    expect(other.participantId).not.toBe(first.participantId)
    expect(await seat(t, other.participantId)).toMatchObject({ name: 'Мария' })
  })

  it('the same name from a new session token is another phone: refused, not a second seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Иван')

    const error = await addSelf(t, bill, 'Иван').catch((e: unknown) => e)
    expect((error as ConvexError<{ message: string }>).data).toEqual({
      message: GUEST_FLOW_MESSAGES.nameOnBill,
      participantId: first.participantId,
    })
  })

  it('a name already on the bill is refused with that seat, so the phone can ask „Ти ли си…?“', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван'] })

    const error = await addSelf(t, bill, 'иван').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ConvexError)
    expect((error as ConvexError<{ message: string }>).data).toEqual({
      message: GUEST_FLOW_MESSAGES.nameOnBill,
      participantId: bill.seats['Иван'],
    })
  })

  it('the Host’s own name is refused without offering the Host seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const hostName = (await seat(t, bill.hostSeat))!.name

    const error = await addSelf(t, bill, hostName).catch((e: unknown) => e)
    expect((error as ConvexError<{ message: string }>).data).toEqual({
      message: GUEST_FLOW_MESSAGES.nameOnBill,
    })
  })

  it('is refused once the Host turns adding off, and allowed again after', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: false,
    })
    await expect(addSelf(t, bill, 'Иван')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.guestsMayNotAdd,
    )
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: true,
    })
    await expect(addSelf(t, bill, 'Иван')).resolves.toBeTruthy()
  })

  it('a final bill takes no new seats', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    await setBillStatus(t, bill.billId, 'final')
    await expect(addSelf(t, bill, 'Иван')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.billFinalNoEdit,
    )
  })

  it('a wrong link adds nobody', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    await expect(
      addSelf(t, { ...bill, shareToken: 'guessed' }, 'Иван'),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)
  })

  it('one phone adding name after name is capped, and the cap resets', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    // „Не съм …“ in between: the seat goes, the tries still count.
    for (let index = 0; index < GUEST_ADD_RATE_MAX; index++) {
      const added = await addSelf(t, bill, `Гост ${index}`, undefined, 'dev-a')
      await t.mutation(api.guestSessions.release, {
        billId: bill.billId,
        sessionToken: added.sessionToken,
      })
    }
    await expect(
      addSelf(t, bill, 'Още един', undefined, 'dev-a'),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.selfAddRateLimit)
    // Other phones at the table are not held back.
    await expect(
      addSelf(t, bill, 'Още един', undefined, 'dev-b'),
    ).resolves.toBeTruthy()
    vi.setSystemTime(Date.now() + GUEST_ADD_RATE_WINDOW_MS)
    await expect(
      addSelf(t, bill, 'И още', undefined, 'dev-a'),
    ).resolves.toBeTruthy()
  })

  it('a whole table of 25 phones joins within a minute', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    for (let index = 0; index < 25; index++) {
      await addSelf(t, bill, `Гост ${index}`, undefined, `dev-${index}`)
    }
    expect(await activeSeats(t, bill)).toHaveLength(25)
  })

  it('the bill caps new seats from any phones, counting only seats made', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван'] })
    // Refused names cost nothing.
    await addSelf(t, bill, 'Иван').catch(() => undefined)
    for (let index = 0; index < GUEST_ADD_BILL_RATE_MAX; index++) {
      // A fresh token and no device id each time: the per-phone cap never bites.
      await addSelf(t, bill, `Гост ${index}`)
    }
    await expect(addSelf(t, bill, 'Още един')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.selfAddBillRateLimit,
    )
    vi.setSystemTime(Date.now() + GUEST_ADD_BILL_RATE_WINDOW_MS)
    await expect(addSelf(t, bill, 'Още един')).resolves.toBeTruthy()
  })

  it('refused tries do not count against the per-phone cap', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Иван'] })
    for (let index = 0; index < GUEST_ADD_RATE_MAX; index++) {
      await addSelf(t, bill, 'Иван', undefined, 'dev-a').catch(() => undefined)
    }
    await expect(
      addSelf(t, bill, 'Мария', undefined, 'dev-a'),
    ).resolves.toBeTruthy()
  })

  it('a full bill takes no new seat from the link', async () => {
    const t = setupConvex()
    const guests = Array.from(
      { length: BILL_PARTICIPANTS_MAX - 1 },
      (_, index) => `Гост ${index}`,
    )
    const bill = await seedBill(t, { guests })
    await expect(addSelf(t, bill, 'Още един')).rejects.toThrow(
      `Максимум ${BILL_PARTICIPANTS_MAX} участника`,
    )
  })

  it('Guests add at most so many seats themselves; a seat dropped gives its place back', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    vi.useFakeTimers({ toFake: ['Date'] })
    const added = []
    for (let index = 0; index < GUEST_ADDED_SEATS_MAX; index++) {
      // Past the per-bill pace, which is another guard.
      if (index === GUEST_ADD_BILL_RATE_MAX) {
        vi.setSystemTime(Date.now() + GUEST_ADD_BILL_RATE_WINDOW_MS)
      }
      added.push(await addSelf(t, bill, `Гост ${index}`))
    }
    await expect(addSelf(t, bill, 'Още един')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.selfAddFull,
    )
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: added[added.length - 1].sessionToken,
    })
    await expect(addSelf(t, bill, 'Още един')).resolves.toBeTruthy()
    await expect(addSelf(t, bill, 'И още')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.selfAddFull,
    )
    // The Host can still seat people up to the bill's limit.
    await expect(
      bill.host.mutation(api.participants.add, {
        billId: bill.billId,
        name: 'Трети',
      }),
    ).resolves.toBeTruthy()
  })

  it('the seat stays when the phone goes quiet and its session lapses', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')

    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})

    expect(await activeSeats(t, bill)).toEqual([])
    expect(await seat(t, ivan.participantId)).not.toBeNull()
  })
})

describe('another phone in the minute after a lapse', () => {
  async function lapsedThenTaken(t: TestConvex) {
    vi.useFakeTimers({ toFake: ['Date'] })
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    // Past the TTL, before the minute sweep ends the session.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    const other = await joinAsGuest(t, bill, ivan.participantId)
    return { bill, ivan, other }
  }

  it('a retry with the old token does not take the seat back', async () => {
    const t = setupConvex()
    const { bill, ivan, other } = await lapsedThenTaken(t)
    await expect(addSelf(t, bill, 'Иван', ivan.sessionToken)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameOnBill,
    )
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: other.participantId },
    ])
  })

  it('„Не съм Иван“ from the old token does not remove the seat', async () => {
    const t = setupConvex()
    const { bill, ivan, other } = await lapsedThenTaken(t)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: other.participantId },
    ])
  })
})

describe('a live phone covering the seat of a lapsed one', () => {
  /**
   * Phone A added „Иван“ and slept past the TTL; phone B, still live, started
   * covering „Иван“ without anything ending A's session (the sweep has not
   * run, and changing covers does not end lapsed sessions).
   */
  async function coveredWhileLapsed(t: TestConvex) {
    vi.useFakeTimers({ toFake: ['Date'] })
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    // B keeps beating; A does not.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      participantId: ani.participantId,
      sessionToken: ani.sessionToken,
    })
    vi.setSystemTime(Date.now() + 2_000)
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [ivan.participantId],
    })
    // A's session is still there, lapsed.
    const sessions = await t.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_billId', (q) => q.eq('billId', bill.billId))
        .collect(),
    )
    expect(sessions.map((s) => s.sessionToken)).toContain(ivan.sessionToken)
    return { bill, ivan }
  }

  it('„Не съм Иван“ from the lapsed phone does not remove the covered seat', async () => {
    const t = setupConvex()
    const { bill, ivan } = await coveredWhileLapsed(t)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
  })

  it('a retry from the lapsed phone does not take the covered seat back', async () => {
    const t = setupConvex()
    const { bill, ivan } = await coveredWhileLapsed(t)
    await expect(addSelf(t, bill, 'Иван', ivan.sessionToken)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameOnBill,
    )
  })
})

describe('„Не съм …“ with adding off', () => {
  it('with adding off, „Не съм Иван“ only lets go of the seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: false,
    })
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
  })
})

describe('the phone may fix its own name', () => {
  function mayRename(t: TestConvex, bill: SeededBill, sessionToken?: string) {
    return t
      .query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        ...(sessionToken ? { sessionToken } : {}),
      })
      .then((data) => data.mayRenameSelf)
  }

  it('only the phone that made the seat, until the Host takes it over', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Ивн')
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    expect(await mayRename(t, bill, ivan.sessionToken)).toBe(true)
    expect(await mayRename(t, bill, ani.sessionToken)).toBe(false)
    expect(await mayRename(t, bill)).toBe(false)

    await bill.host.mutation(api.participants.rename, {
      participantId: ivan.participantId,
      name: 'Иван',
    })
    expect(await mayRename(t, bill, ivan.sessionToken)).toBe(false)
  })

  it('not once the seat holds a Unit', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Ивн')
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: ivan.participantId,
      sessionToken: ivan.sessionToken,
    })
    expect(await mayRename(t, bill, ivan.sessionToken)).toBe(false)
  })
})

describe('fixing a seat you added', () => {
  it('the Guest renames their own Self-added seat, never to a name already on the bill', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Ивн')

    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
      name: 'Иван',
    })
    expect((await seat(t, ivan.participantId))!.name).toBe('Иван')
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ivan.sessionToken,
        name: 'ани',
      }),
    ).rejects.toThrow()
  })

  it('the name is fixed only before the seat holds a Unit; then the Host renames it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Ивн')
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: ivan.participantId,
      sessionToken: ivan.sessionToken,
    })
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ivan.sessionToken,
        name: 'Иван',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.renameSelfTouched)
  })

  it('a lapsed session cannot rename until the phone takes its seat again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Ивн')
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})

    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ivan.sessionToken,
        name: 'Иван',
      }),
    ).rejects.toThrow()
    // The same phone resumes with its stored token and may fix the name.
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ivan.participantId,
      sessionToken: ivan.sessionToken,
    })
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
      name: 'Иван',
    })
    expect((await seat(t, ivan.participantId))!.name).toBe('Иван')
  })

  it('another phone holding a Self-added seat can neither rename nor drop it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    const other = await joinAsGuest(t, bill, ivan.participantId)

    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: other.sessionToken,
        name: 'Шегаджия',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: other.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).toMatchObject({ name: 'Иван' })
  })

  it('once the Host renames the seat, the phone that made it can neither rename nor drop it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Шегаджия')
    await bill.host.mutation(api.participants.rename, {
      participantId: ivan.participantId,
      name: 'Иван',
    })

    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ivan.sessionToken,
        name: 'Шегаджия',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).toMatchObject({ name: 'Иван' })
  })

  it('once the Host merges a seat into it, the phone that made it can neither rename nor drop it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    const vanka = await addSelf(t, bill, 'Ванката')
    await bill.host.mutation(api.participants.merge, {
      fromId: vanka.participantId,
      intoId: ivan.participantId,
    })

    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ivan.sessionToken,
        name: 'Ванката',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).toMatchObject({ name: 'Иван' })
  })

  it('the Host’s page never sees which phone made a seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    const forHost = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    const shown = forHost.participants.find((p) => p._id === ivan.participantId)
    expect(shown).toMatchObject({ name: 'Иван', addedByGuest: true })
    expect(shown).not.toHaveProperty('creatorTokenHash')
  })

  it('a seat the Host made cannot be renamed from a phone', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        name: 'Анна',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)
  })

  it('„Не съм Иван“ removes an untouched Self-added seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')

    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).toBeNull()
  })

  it('„Не съм Иван“ on a final bill keeps the seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    await setBillStatus(t, bill.billId, 'final')
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
  })

  it('„Не съм Иван“ keeps the seat once it holds a Unit', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: ivan.participantId,
      sessionToken: ivan.sessionToken,
    })

    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
    expect(await activeSeats(t, bill)).toEqual([])
  })

  it('„Не съм Ани“ never removes a seat the Host made', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
    })
    expect(await seat(t, bill.seats['Ани'])).not.toBeNull()
  })

  it('„Не съм Иван“ keeps the seat once the Host recorded a payment for it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    await hostTakesUnits(bill, bill.itemIds[0], [ivan.participantId])
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: ivan.participantId,
      amountCents: 300,
    })
    await dropUnitsOf(t, ivan.participantId)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
  })

  it('„Не съм Иван“ keeps the seat while another phone’s Reservation pays for it', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await hostTakesUnits(bill, bill.itemIds[0], [ivan.participantId])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [ivan.participantId],
    })
    await dropUnitsOf(t, ivan.participantId)

    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
  })
})

describe('a name a Guest types', () => {
  it('is saved with a capital at the start of each word', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const dani = await addSelf(t, bill, 'дани к')
    expect((await seat(t, dani.participantId))?.name).toBe('Дани К')
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: dani.sessionToken,
      name: 'данаил петров',
    })
    expect((await seat(t, dani.participantId))?.name).toBe('Данаил Петров')
    // After invisible marks go: the first letter shown is the one capitalised.
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: dani.sessionToken,
      name: '\u200bи.к.',
    })
    expect((await seat(t, dani.participantId))?.name).toBe('И.К.')
  })
})

describe('the Host frees a seat („Освободи мястото“)', () => {
  function free(bill: SeededBill, participantId: Id<'participants'>) {
    return bill.host.mutation(api.guestSessions.freeSeat, { participantId })
  }

  it('the phone leaves the seat and cannot take it back alone; another phone can', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = bill.seats['Ани']
    const oldPhone = await joinAsGuest(t, bill, ani, [bill.seats['Боби']])

    expect(await free(bill, ani)).toEqual({ freed: true })

    expect(await activeSeats(t, bill)).toEqual([])
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ani,
        sessionToken: oldPhone.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.seatFreedByHost)
    await joinAsGuest(t, bill, ani)
    expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])
  })

  it('a freed phone that wakes after another phone took its seat hears why, not just „taken“', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = bill.seats['Ани']
    const oldPhone = await joinAsGuest(t, bill, ani)
    await free(bill, ani)
    await joinAsGuest(t, bill, ani)

    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ani,
        sessionToken: oldPhone.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.seatFreedByHost)
  })

  it('a phone freed from a seat it covered may not take that seat as its own either', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { Ани: ani, Боби: bobi } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [bobi])
    await free(bill, bobi)
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: bobi,
        sessionToken: phone.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.seatFreedByHost)
  })

  it('a freed cover is not a freed own seat: the phone sleeps, comes back, and gets its seat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t)
    const { Ани: ani, Боби: bobi } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [bobi])
    await free(bill, bobi)
    // Asleep past the session's life, back well within the 10 minutes.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    const back = await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
      coveredParticipantIds: [bobi],
    })
    // Its own seat, without the freed cover; the answer says so.
    expect(back.coveredParticipantIds).toEqual([])
    expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])
  })

  it('a phone still on its seat hears which covers it kept', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Дани'] })
    const { Ани: ani, Боби: bobi, Дани: dani } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [bobi, dani])
    await free(bill, bobi)
    const back = await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
      coveredParticipantIds: [bobi, dani],
    })
    expect(back.coveredParticipantIds).toEqual([dani])
  })

  it('never holds back a phone already on that seat as its own', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = bill.seats['Ани']
    const phone = await joinAsGuest(t, bill, ani)
    // A freed record naming the seat this phone holds (none of today's paths
    // leave one; the claim must not trust that).
    const tokenHash = await hashSessionToken(phone.sessionToken)
    await t.run((ctx) =>
      ctx.db.patch(bill.billId, {
        freedSessions: [
          { tokenHash, freedAt: Date.now(), seatId: ani, covered: true },
        ],
      }),
    )
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
    })
    expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])
  })

  it('a Covered seat only leaves the covering phone, which keeps its own seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { Ани: ani, Боби: bobi } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [bobi])

    await free(bill, bobi)

    expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      participantId: ani,
      sessionToken: phone.sessionToken,
    })
  })

  describe('a Covered seat', () => {
    async function aniCoversBobiThenFreed(t: TestConvex) {
      vi.useFakeTimers({ toFake: ['Date'] })
      const bill = await seedBill(t)
      const { Ани: ani, Боби: bobi } = bill.seats
      const phone = await joinAsGuest(t, bill, ani, [bobi])
      await free(bill, bobi)
      return { bill, ani, bobi, phone }
    }

    it('ticked again on that phone: refused for a while, then allowed', async () => {
      const t = setupConvex()
      const { bill, ani, bobi, phone } = await aniCoversBobiThenFreed(t)
      const cover = () =>
        t.mutation(api.guestSessions.updateCoveredSeats, {
          billId: bill.billId,
          sessionToken: phone.sessionToken,
          coveredParticipantIds: [bobi],
        })
      await expect(cover()).rejects.toThrow(
        GUEST_FLOW_MESSAGES.coverFreedByHost,
      )
      // The phone keeps its own seat.
      expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])
      // Later, back on the bill (the session lapsed meanwhile).
      vi.setSystemTime(Date.now() + FREED_SESSION_MS)
      await t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ani,
        sessionToken: phone.sessionToken,
      })
      await expect(cover()).resolves.toEqual({ coveredParticipantIds: [bobi] })
    })

    it('a tab coming back with the covers it stored keeps its seat, without that one', async () => {
      const t = setupConvex()
      const { bill, ani, bobi, phone } = await aniCoversBobiThenFreed(t)
      await t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ani,
        sessionToken: phone.sessionToken,
        coveredParticipantIds: [bobi],
      })
      expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])
      // Боби is free for the phone the Host freed it for.
      await joinAsGuest(t, bill, bobi)
    })
  })

  it('the phone that made the seat loses its rights, as after a Host rename', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    await free(bill, ivan.participantId)
    expect(
      (await seat(t, ivan.participantId))?.creatorTokenHash,
    ).toBeUndefined()
  })

  it('a freed phone typing its name again is refused too', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const ivan = await addSelf(t, bill, 'Иван')
    await free(bill, ivan.participantId)
    await expect(addSelf(t, bill, 'Иван', ivan.sessionToken)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.seatFreedByHost,
    )
  })

  it('a Covered seat whose transfer is already sent stays with that phone', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const { Ани: ani, Боби: bobi } = bill.seats
    await hostTakesUnits(bill, bill.itemIds[0], [ani, bobi])
    const phone = await joinAsGuest(t, bill, ani, [bobi])
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: phone.sessionToken,
      otherParticipantIds: [bobi],
    })
    await expect(free(bill, bobi)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.seatFreeLocked,
    )
    expect(await activeSeats(t, bill)).toEqual(
      expect.arrayContaining([
        { participantId: ani },
        { participantId: bobi, heldByParticipantId: ani },
      ]),
    )
  })

  it('a seat no phone holds: nothing to free', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    expect(await free(bill, bill.seats['Ани'])).toEqual({ freed: false })
  })

  it('only the Host, only on a draft; the Host never sees the freed tokens', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const ani = bill.seats['Ани']
    await joinAsGuest(t, bill, ani)
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.guestSessions.freeSeat, { participantId: ani }),
    ).rejects.toThrow()
    await free(bill, ani)
    const { bill: hostBill } = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    expect(hostBill).not.toHaveProperty('freedSessions')
    await setBillStatus(t, bill.billId, 'final')
    await expect(free(bill, ani)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.billFinalNoEdit,
    )
  })
})

describe('a Self-added seat and the money rules', () => {
  function addPaymentRow(
    t: TestConvex,
    bill: SeededBill,
    row: {
      participantId: Id<'participants'>
      amountCents: number
      paidByParticipantId?: Id<'participants'>
      refundToParticipantId?: Id<'participants'>
      paidAt?: number
    },
  ) {
    return t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill.billId,
        paidAt: Date.now(),
        ...row,
      }),
    )
  }

  /** Every sender's money still to give back, as the Slips show it. */
  function senders(t: TestConvex, bill: SeededBill) {
    return t.run(async (ctx) => {
      const row = await ctx.db.get(bill.billId)
      const relations = await loadBillRelations(ctx, bill.billId)
      return Object.fromEntries(
        giveBackBySender(relations, {
          tipCents: row?.tipCents ?? 0,
          hostParticipantId: row?.hostParticipantId,
        }),
      )
    })
  }

  /** Who else's money a merge of `fromId` into `intoId` must leave alone. */
  function othersSettlement(
    t: TestConvex,
    bill: SeededBill,
    fromId: Id<'participants'>,
    intoId: Id<'participants'>,
  ) {
    return t.run(async (ctx) => {
      const row = await ctx.db.get(bill.billId)
      const relations = await loadBillRelations(ctx, bill.billId)
      return thirdPartySettlement(
        relations,
        {
          tipCents: row?.tipCents ?? 0,
          hostParticipantId: row?.hostParticipantId,
        },
        fromId,
        intoId,
      )
    })
  }

  /** What each Guest seat still owes, settled. */
  async function owing(t: TestConvex, bill: SeededBill) {
    await bill.host.mutation(api.bills.update, {
      billId: bill.billId,
      restaurantName: 'Механа',
    })
    const row = await t.run((ctx) => ctx.db.get(bill.billId))
    return Object.fromEntries(
      (row?.listGuestBalances ?? []).map((b) => [
        b.participantId,
        // Always written now; a missing one fails the comparisons loudly.
        b.balanceCents ?? Number.NaN,
      ]),
    )
  }

  async function balances(t: TestConvex, bill: SeededBill) {
    // Any Host edit refreshes the bill's own summary.
    await bill.host.mutation(api.bills.update, {
      billId: bill.billId,
      restaurantName: 'Механа',
    })
    const row = await t.run((ctx) => ctx.db.get(bill.billId))
    return Object.fromEntries(
      (row?.listGuestBalances ?? []).map((b) => [b.participantId, b.owedCents]),
    )
  }

  it('its tip follows its own food, and nobody else’s Share moves when it joins', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани'],
      items: [
        { name: 'Бира', unitPriceCents: 300, quantity: 2 },
        { name: 'Салата', unitPriceCents: 900, quantity: 1 },
      ],
      tipCents: 120,
    })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      ...ani,
    })
    // Bill food 15,00 €: Ани's 3,00 € carries round(300 × 120 ÷ 1500) = 24.
    expect((await balances(t, bill))[ani.participantId]).toBe(324)

    const ivan = await addSelf(t, bill, 'Иван')
    expect((await balances(t, bill))[ani.participantId]).toBe(324)
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[1]],
      ...ivan,
    })
    const after = await balances(t, bill)
    expect(after[ivan.participantId]).toBe(900 + 72)
    expect(after[ani.participantId]).toBe(324)
  })

  it('„Не съм“ on a seat that paid for someone only lets go: the seat and the money stay', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const paymentId = await addPaymentRow(t, bill, {
      participantId: bill.seats['Ани'],
      amountCents: 330,
      paidByParticipantId: ivan.participantId,
    })

    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
    })

    expect(await seat(t, ivan.participantId)).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(paymentId))).not.toBeNull()
    expect(await activeSeats(t, bill)).toEqual([])
  })

  it('freeing a seat with money on it, or money it sent, keeps the seat and the money', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const own = await addPaymentRow(t, bill, {
      participantId: ivan.participantId,
      amountCents: 330,
    })
    const sent = await addPaymentRow(t, bill, {
      participantId: bill.seats['Ани'],
      amountCents: 220,
      paidByParticipantId: ivan.participantId,
    })

    expect(
      await bill.host.mutation(api.guestSessions.freeSeat, {
        participantId: ivan.participantId,
      }),
    ).toEqual({ freed: true })

    expect(await seat(t, ivan.participantId)).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(own))).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(sent))).not.toBeNull()
    // And the Host cannot make it vanish either while that money counts.
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: ivan.participantId,
      }),
    ).rejects.toThrow()
  })

  it('a merge carries the money the seat sent and got back to the kept seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const sent = await addPaymentRow(t, bill, {
      participantId: bill.seats['Ани'],
      amountCents: 330,
      paidByParticipantId: ivan.participantId,
    })
    const back = await addPaymentRow(t, bill, {
      participantId: bill.seats['Ани'],
      amountCents: -110,
      refundToParticipantId: ivan.participantId,
    })
    // Ани owes nothing: 2,20 € of Иван's are still to give back to him.
    expect(await senders(t, bill)).toEqual({
      [ivan.participantId]: 220,
    })
    const aniOwes = (await owing(t, bill))[bill.seats['Ани']]

    await bill.host.mutation(api.participants.merge, {
      fromId: ivan.participantId,
      intoId: bill.seats['Боби'],
    })

    // Иван is Боби: the same 2,20 € go back to Боби; Ани's balance stays.
    expect(await senders(t, bill)).toEqual({
      [bill.seats['Боби']]: 220,
    })
    expect((await owing(t, bill))[bill.seats['Ани']]).toBe(aniOwes)

    const [sentRow, backRow] = await t.run(async (ctx) => [
      await ctx.db.get(sent),
      await ctx.db.get(back),
    ])
    expect(sentRow?.paidByParticipantId).toBe(bill.seats['Боби'])
    expect(backRow?.refundToParticipantId).toBe(bill.seats['Боби'])
  })

  it('money a seat sent for the merged-away seat becomes its own', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const sent = await addPaymentRow(t, bill, {
      participantId: ivan.participantId,
      amountCents: 330,
      paidByParticipantId: bill.seats['Ани'],
    })
    // Иван owes nothing: Ани's 3,30 € for him are hers to get back.
    expect(await senders(t, bill)).toEqual({
      [bill.seats['Ани']]: 330,
    })
    const owedBefore = await owing(t, bill)

    await bill.host.mutation(api.participants.merge, {
      fromId: ivan.participantId,
      intoId: bill.seats['Ани'],
    })

    expect(await senders(t, bill)).toEqual({
      [bill.seats['Ани']]: 330,
    })
    // The two seats' balances, now on one seat.
    expect((await owing(t, bill))[bill.seats['Ани']]).toBe(
      owedBefore[bill.seats['Ани']] + owedBefore[ivan.participantId],
    )

    const row = await t.run((ctx) => ctx.db.get(sent))
    expect(row?.participantId).toBe(bill.seats['Ани'])
    expect(row?.paidByParticipantId).toBeUndefined()
  })

  /** Ани (K) and Мария (her second seat) owe 10 € each; Боби, Вики too. */
  async function twoSeatsOfOne(t: TestConvex) {
    const bill = await seedBill(t, {
      guests: ['Ани', 'Мария', 'Боби', 'Вики'],
      items: [
        { name: 'Пица', unitPriceCents: 1000, quantity: 1 },
        { name: 'Паста', unitPriceCents: 1000, quantity: 1 },
        { name: 'Бира', unitPriceCents: 400, quantity: 1 },
      ],
      tipCents: 0,
    })
    await hostTakesUnits(bill, bill.itemIds[0], [bill.seats['Ани']])
    await hostTakesUnits(bill, bill.itemIds[1], [bill.seats['Мария']])
    await hostTakesUnits(bill, bill.itemIds[2], [bill.seats['Вики']])
    return bill
  }

  it('A: Ани’s 5 € back would go to Боби, who covered Мария: refused, nothing moves', async () => {
    const t = setupConvex()
    const bill = await twoSeatsOfOne(t)
    const { Ани: ani, Мария: maria, Боби: bobi } = bill.seats
    await addPaymentRow(t, bill, {
      participantId: ani,
      amountCents: 1500,
      paidAt: 1,
    })
    await addPaymentRow(t, bill, {
      participantId: maria,
      amountCents: 1000,
      paidAt: 2,
      paidByParticipantId: bobi,
    })
    const before = await senders(t, bill)
    expect(before[ani]).toEqual(500)
    expect(before[bobi]).toBeUndefined()
    const owedBefore = await owing(t, bill)

    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: maria,
        intoId: ani,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.movesOthersMoney('Боби'))

    expect(await senders(t, bill)).toEqual(before)
    expect(await owing(t, bill)).toEqual(owedBefore)
    expect(await seat(t, maria)).not.toBeNull()
  })

  it('B: Боби’s 5 € back would pay Ани’s food: refused, nothing moves', async () => {
    const t = setupConvex()
    const bill = await twoSeatsOfOne(t)
    const { Ани: ani, Мария: maria, Боби: bobi } = bill.seats
    await addPaymentRow(t, bill, {
      participantId: maria,
      amountCents: 1500,
      paidAt: 1,
      paidByParticipantId: bobi,
    })
    const before = await senders(t, bill)
    expect(before[bobi]).toEqual(500)
    const owedBefore = await owing(t, bill)

    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: maria,
        intoId: ani,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.movesOthersMoney('Боби'))

    expect(await senders(t, bill)).toEqual(before)
    expect(await owing(t, bill)).toEqual(owedBefore)
    expect(await seat(t, maria)).not.toBeNull()
  })

  it('Боби’s rounding pays Вики’s shortfall; a merge that would stop it is refused, nothing moves', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Мария', 'Боби', 'Вики'],
      items: [
        { name: 'Пица', unitPriceCents: 1000, quantity: 1 },
        { name: 'Паста', unitPriceCents: 1000, quantity: 1 },
        { name: 'Салата', unitPriceCents: 1000, quantity: 1 },
      ],
      tipCents: 0,
    })
    const { Ани: ani, Мария: maria, Боби: bobi, Вики: viki } = bill.seats
    await hostTakesUnits(bill, bill.itemIds[0], [ani])
    await hostTakesUnits(bill, bill.itemIds[1], [maria])
    await hostTakesUnits(bill, bill.itemIds[2], [viki])
    // Боби overpaid Мария by 5 € and covered Вики with 4,95 €: net −0,05 €
    // is rounding, so Боби's 5 € pay Вики's 5,05 €.
    await addPaymentRow(t, bill, {
      participantId: maria,
      amountCents: 1500,
      paidAt: 1,
      paidByParticipantId: bobi,
    })
    await addPaymentRow(t, bill, {
      participantId: viki,
      amountCents: 495,
      paidAt: 2,
      paidByParticipantId: bobi,
    })
    const before = await othersSettlement(t, bill, maria, ani)
    expect(before.seats[viki].forgivenCents).toBe(505)
    expect(before.giveBack).toEqual({})
    const owedBefore = await owing(t, bill)

    // Merged into Ани (unpaid), the 5 € would pay Ани's food and Вики
    // would owe 5,05 €.
    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: maria,
        intoId: ani,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.movesOthersMoney('Вики'))

    expect(await othersSettlement(t, bill, maria, ani)).toEqual(before)
    expect(await owing(t, bill)).toEqual(owedBefore)
    expect(await seat(t, maria)).not.toBeNull()
  })

  it('a merge that moves only the person’s own money goes through, and every other sender stays the same', async () => {
    const t = setupConvex()
    const bill = await twoSeatsOfOne(t)
    const { Ани: ani, Мария: maria, Боби: bobi, Вики: viki } = bill.seats
    await addPaymentRow(t, bill, {
      participantId: ani,
      amountCents: 1500,
      paidAt: 1,
    })
    await addPaymentRow(t, bill, {
      participantId: maria,
      amountCents: 200,
      paidAt: 2,
    })
    // Боби covered Вики with 6 €: 2 € to give back to him.
    await addPaymentRow(t, bill, {
      participantId: viki,
      amountCents: 600,
      paidAt: 3,
      paidByParticipantId: bobi,
    })
    const before = await senders(t, bill)
    expect(before[bobi]).toEqual(200)
    expect(before[ani]).toEqual(500)
    const owedBefore = await owing(t, bill)

    await bill.host.mutation(api.participants.merge, {
      fromId: maria,
      intoId: ani,
    })

    const after = await senders(t, bill)
    expect(after[bobi]).toEqual(before[bobi])
    // One person, one seat: 20 € owed, 17 € paid, 3 € still to pay.
    expect(after[ani]).toBeUndefined()
    const owedAfter = await owing(t, bill)
    expect(owedAfter[viki]).toBe(owedBefore[viki])
    expect(owedAfter[bobi]).toBe(owedBefore[bobi])
    expect(owedAfter[ani]).toBe(300)
  })

  /** The merge went through; nobody but Ани changed. */
  async function expectMergedOthersUnchanged(t: TestConvex, bill: SeededBill) {
    const { Ани: ani, Мария: maria } = bill.seats
    const backBefore = await senders(t, bill)
    const owedBefore = await owing(t, bill)
    await bill.host.mutation(api.participants.merge, {
      fromId: maria,
      intoId: ani,
    })
    const backAfter = await senders(t, bill)
    const owedAfter = await owing(t, bill)
    for (const id of new Set([
      ...Object.keys(backBefore),
      ...Object.keys(backAfter),
    ])) {
      if (id === ani || id === maria) continue
      expect(backAfter[id] ?? 0).toBe(backBefore[id] ?? 0)
    }
    for (const id of Object.keys(owedBefore)) {
      if (id === ani || id === maria) continue
      expect(owedAfter[id]).toBe(owedBefore[id])
    }
    expect(owedAfter[ani]).toBe(owedBefore[ani] + owedBefore[maria])
    return owedAfter[ani]
  }

  it('Боби covered Мария exactly and Ани paid 4 € herself: merges whichever came first', async () => {
    for (const bobiFirst of [true, false]) {
      const t = setupConvex()
      const bill = await twoSeatsOfOne(t)
      const { Ани: ani, Мария: maria, Боби: bobi } = bill.seats
      await addPaymentRow(t, bill, {
        participantId: maria,
        amountCents: 1000,
        paidAt: bobiFirst ? 1 : 2,
        paidByParticipantId: bobi,
      })
      await addPaymentRow(t, bill, {
        participantId: ani,
        amountCents: 400,
        paidAt: bobiFirst ? 2 : 1,
      })
      // Ани still owes 6 €; Боби gets nothing back.
      expect(await expectMergedOthersUnchanged(t, bill)).toBe(600)
      expect((await senders(t, bill))[bobi]).toBeUndefined()
    }
  })

  it('Боби overpaid Мария by 5 € and got it back, Ани unpaid: merges', async () => {
    const t = setupConvex()
    const bill = await twoSeatsOfOne(t)
    const { Мария: maria, Боби: bobi } = bill.seats
    await addPaymentRow(t, bill, {
      participantId: maria,
      amountCents: 1500,
      paidAt: 1,
      paidByParticipantId: bobi,
    })
    await addPaymentRow(t, bill, {
      participantId: maria,
      amountCents: -500,
      paidAt: 2,
      refundToParticipantId: bobi,
    })
    expect(await expectMergedOthersUnchanged(t, bill)).toBe(1000)
  })

  it('a seat that only sent money for others never merges into the Host seat', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    await addPaymentRow(t, bill, {
      participantId: bill.seats['Ани'],
      amountCents: 330,
      paidByParticipantId: ivan.participantId,
    })

    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: ivan.participantId,
        intoId: bill.hostSeat,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.paidIntoHost('Иван'))
  })
})
