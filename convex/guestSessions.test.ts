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
  GUEST_SESSION_TTL_MS,
} from '../shared/validation/constants'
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

describe('picking a seat', () => {
  it('belongs to one phone, allows same-phone re-claim, and frees the old seat when switching', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const phone = await joinAsGuest(t, bill, bill.seats['Ани'])

    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        ...phone,
      }),
    ).resolves.toEqual({ ok: true, coveredParticipantIds: [] })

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

  it('rejects wrong share links, malformed session tokens, the Host seat, and cross-bill seats', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const other = await seedBill(t, { guests: ['Чужд'] })

    await expect(
      joinAsGuest(t, { ...bill, shareToken: 'guessed' }, bill.seats['Ани']),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)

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

    await expect(joinAsGuest(t, bill, bill.hostSeat)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.hostSeatNotJoinable,
    )
    await expect(joinAsGuest(t, bill, other.seats['Чужд'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.participantNotOnBill,
    )
    expect(await activeSeats(t, bill)).toEqual([])
  })

  it('rotating the share link invalidates the old link, signs every phone off, and cancels unsent reservations', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики'] })
    const oldLink = { ...bill }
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

    await expect(joinAsGuest(t, oldLink, bill.seats['Вики'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.invalidShareLink,
    )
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
})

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

  it('heartbeat, identical re-claim, and identical cover save leave the session row alone, and new sessions are never legacy', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
    ])
    expect(await legacyRows(t)).toEqual([])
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

    vi.setSystemTime(Date.now() + 10_000)
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: bill.seats['Ани'],
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [bill.seats['Боби']],
    })
    expect(await sessionRows(t)).toEqual(before.sessions)
    expect(await presenceRows(t)).toHaveLength(1)

    vi.setSystemTime(Date.now() + 10_000)
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [bill.seats['Боби']],
    })
    expect(await sessionRows(t)).toEqual(before.sessions)

    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [],
    })
    expect((await sessionRows(t))[0].coveredParticipantIds).toEqual([])
  })

  it('a phone that keeps checking in outlives the TTL across sweeps and keeps acting', async () => {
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

  it('a quiet phone stops acting at TTL, stops blocking covered payments, loses its seat on takeover or sweep, and release/sweep clear presence', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики', 'Габи'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 4 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const bobi = await joinAsGuest(t, bill, bill.seats['Боби'])
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])
    const gabi = await joinAsGuest(t, bill, bill.seats['Габи'])
    const reservation = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
    expect(await presenceRows(t)).toHaveLength(4)

    // Explicit release drops presence immediately.
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: viki.sessionToken,
    })
    expect(await presenceRows(t)).toHaveLength(3)

    // Боби keeps beating; Ани and Габи go quiet past TTL.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      ...bobi,
    })
    vi.setSystemTime(Date.now() + 2_000)

    // Pre-sweep: queries do not read the clock, but expired phones cannot act,
    // another phone can take a lapsed seat immediately, and lapsed Reservations
    // no longer block the covered Guest from paying for themselves.
    expect(await activeSeats(t, bill)).toHaveLength(3)
    expect((await guestView(t, bill, ani.sessionToken)).mySeatIds).toEqual([
      bill.seats['Ани'],
    ])
    await expect(
      t.mutation(api.assignments.takeUnit, { itemIds: bill.itemIds, ...ani }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    await expect(
      t.mutation(api.guestSessions.heartbeat, { billId: bill.billId, ...ani }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    await expect(joinAsGuest(t, bill, bill.seats['Боби'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    await expect(joinAsGuest(t, bill, gabi.participantId)).resolves.toBeTruthy()
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: bobi.sessionToken,
        otherParticipantIds: [],
      }),
    ).resolves.toMatchObject({ requestId: expect.anything() })

    // Running the sweep drops Ани's session & presence and cancels her reservation.
    await t.mutation(internal.guestSessions.endQuiet, {})
    expect(
      (await activeSeats(t, bill)).map((s) => s.participantId).sort(),
    ).toEqual([bill.seats['Боби'], bill.seats['Габи']].sort())
    expect((await guestView(t, bill, ani.sessionToken)).mySeatIds).toEqual([])
    expect(await presenceRows(t)).toHaveLength(2)
    expect(
      await t.run((ctx) => ctx.db.get(reservation.requestId)),
    ).toMatchObject({ status: 'cancelled' })
    await expect(joinAsGuest(t, bill, bill.seats['Ани'])).resolves.toBeTruthy()

    // Once everyone goes quiet, the sweep leaves no sessions or presence rows behind.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)
    await t.mutation(internal.guestSessions.endQuiet, {})
    expect(await presenceRows(t)).toEqual([])
    expect(await sessionRows(t)).toEqual([])
  })

  it('legacy sessions without presence survive until TTL, gain presence on heartbeat or idempotent backfill, and sweep on expiry', async () => {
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

    // Backfill path: gives legacy rows presence once (idempotent) preserving old lastSeenAt.
    const t2 = setupConvex()
    const bill2 = await seedBill(t2)
    await insertLegacySession(t2, bill2, bill2.seats['Ани'], LEGACY_ANI)
    vi.setSystemTime(Date.now() + 30_000)
    await insertLegacySession(t2, bill2, bill2.seats['Боби'], LEGACY_BOBI)
    const sessionsBefore = await sessionRows(t2)
    expect(await legacyRows(t2)).toHaveLength(2)

    await t2.mutation(internal.backfill.guestSessionPresence, {})
    await t2.mutation(internal.backfill.guestSessionPresence, {})

    expect(await legacyRows(t2)).toEqual([])
    expect((await presenceRows(t2)).map((row) => row.lastSeenAt)).toEqual(
      sessionsBefore.map((row) => row.lastSeenAt),
    )

    // Ани's time runs out first, measured from the session's old check-in.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 15_000)
    await t2.mutation(internal.guestSessions.endQuiet, {})
    expect((await sessionRows(t2)).map((row) => row.sessionToken)).toEqual([
      LEGACY_BOBI,
    ])
  })
})

describe('Covered seats', () => {
  it('locks Covered seats, rejects Host/own/taken covers, and drops removed participants from covers', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Вики', 'Габи'] })

    await expect(
      joinAsGuest(t, bill, bill.seats['Ани'], [bill.hostSeat]),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatIsHost)
    await expect(
      joinAsGuest(t, bill, bill.seats['Ани'], [bill.seats['Ани']]),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatIsOwn)

    await joinAsGuest(t, bill, bill.seats['Ани'], [
      bill.seats['Боби'],
      bill.seats['Вики'],
    ])

    expect(await activeSeats(t, bill)).toEqual([
      expect.objectContaining({ participantId: bill.seats['Ани'] }),
      expect.objectContaining({
        participantId: bill.seats['Боби'],
        heldByParticipantId: bill.seats['Ани'],
      }),
      expect.objectContaining({
        participantId: bill.seats['Вики'],
        heldByParticipantId: bill.seats['Ани'],
      }),
    ])
    await expect(joinAsGuest(t, bill, bill.seats['Вики'])).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameTaken,
    )
    await expect(
      joinAsGuest(t, bill, bill.seats['Габи'], [bill.seats['Вики']]),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatTaken)

    await bill.host.mutation(api.participants.remove, {
      participantId: bill.seats['Вики'],
    })
    expect(await activeSeats(t, bill)).toEqual([
      expect.objectContaining({ participantId: bill.seats['Ани'] }),
      expect.objectContaining({ participantId: bill.seats['Боби'] }),
    ])
  })

  it('cannot change Covered seats via updateCoveredSeats or re-claiming after a transfer is sent', async () => {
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

    await expect(
      t.mutation(api.guestSessions.updateCoveredSeats, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        coveredParticipantIds: [bill.seats['Вики']],
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.coveredSeatsLocked)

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
})

describe('coming back after the TTL', () => {
  it('handles Revolut return via senderTokenHash, isolates another phone, and blocks expired pay mutations', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, {
      guests: ['Ани', 'Боби', 'Вики'],
      items: [{ name: 'Бира', unitPriceCents: 300, quantity: 3 }],
    })
    await hostTakesUnits(bill, bill.itemIds[0], Object.values(bill.seats))
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    const viki = await joinAsGuest(t, bill, bill.seats['Вики'])

    // Ани sends a transfer; Вики only creates an unsent Reservation.
    const sent = await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [],
    })
    const { requestId: unsentId } = await reserve(t, {
      billId: bill.billId,
      sessionToken: viki.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })

    // Both phones sit past TTL.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)

    // Expired phone cannot send, change, or cancel a pay request.
    const asViki = { billId: bill.billId, sessionToken: viki.sessionToken }
    for (const attempt of [
      t.mutation(api.combinedPayments.recordTransfer, {
        ...asViki,
        otherParticipantIds: [bill.seats['Боби']],
      }),
      t.mutation(api.combinedPayments.cancel, {
        ...asViki,
        requestId: unsentId,
      }),
      reserve(t, { ...asViki, otherParticipantIds: [bill.seats['Ани']] }),
    ]) {
      await expect(attempt).rejects.toThrow(GUEST_FLOW_MESSAGES.sessionExpired)
    }
    expect(await t.run((ctx) => ctx.db.get(unsentId))).toMatchObject({
      status: 'pending',
      coveredParticipantIds: [bill.seats['Боби']],
    })
    expect(
      (await t.run((ctx) => ctx.db.get(unsentId)))?.transferInitiatedAt,
    ).toBeUndefined()

    // Ани comes back from Revolut on the same tab: still sees her transfer and cannot pay twice.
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
    await expect(
      t.mutation(api.combinedPayments.recordTransfer, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        otherParticipantIds: [],
      }),
    ).resolves.toEqual(sent)

    // Another phone taking Ани's seat after TTL does not inherit her sent transfer.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1_000)
    const other = await joinAsGuest(t, bill, bill.seats['Ани'])
    expect(
      await t.query(api.combinedPayments.getPendingForGuest, {
        billId: bill.billId,
        sessionToken: other.sessionToken,
      }),
    ).toBeNull()
    expect(await t.run((ctx) => ctx.db.get(sent.requestId))).toMatchObject({
      status: 'pending',
    })
  })
})

describe('leaving the bill', () => {
  it('release frees seats, cancels unsent reservations, keeps sent transfers, and unknown tokens leave no trace', async () => {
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
    const unsent = await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [bill.seats['Боби']],
    })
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
    await expect(joinAsGuest(t, bill, bill.seats['Боби'])).resolves.toBeTruthy()

    const buckets = () =>
      t.run(
        async (ctx) =>
          (await ctx.db.query('rateLimitBuckets').collect()).length,
      )
    const beforeBuckets = await buckets()
    for (let index = 0; index < 5; index++) {
      await t.mutation(api.guestSessions.release, {
        billId: bill.billId,
        sessionToken: `unknown-token-${index}-padding`,
      })
    }
    expect(await buckets()).toBe(beforeBuckets)
  })
})

describe('adding yourself', () => {
  it('adds a trimmed, capitalized seat placed last, hides creatorTokenHash from Guest and Host queries, lets it act, and keeps it after lapse', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const dani = await addSelf(t, bill, '  дани к ')
    const ani = await seat(t, bill.seats['Ани'])

    expect(await seat(t, dani.participantId)).toMatchObject({
      name: 'Дани К',
      addedByGuest: true,
    })
    expect((await seat(t, dani.participantId))!.sortOrder).toBeGreaterThan(
      ani!.sortOrder,
    )

    // Neither Guest nor Host queries expose which phone created the seat.
    const forGuest = await t.query(api.bills.getForGuest, {
      billId: bill.billId,
      shareToken: bill.shareToken,
    })
    const guestShown = forGuest.participants.find(
      (p) => p._id === dani.participantId,
    )
    expect(guestShown).toBeDefined()
    expect(guestShown).not.toHaveProperty('creatorTokenHash')

    const forHost = await bill.host.query(api.bills.get, {
      billId: bill.billId,
    })
    const hostShown = forHost.participants.find(
      (p) => p._id === dani.participantId,
    )
    expect(hostShown).toMatchObject({ name: 'Дани К', addedByGuest: true })
    expect(hostShown).not.toHaveProperty('creatorTokenHash')

    expect(await activeSeats(t, bill)).toEqual([
      { participantId: dani.participantId },
    ])
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: dani.participantId,
      sessionToken: dani.sessionToken,
    })

    // Seat persists after the session lapses and is swept.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    expect(await activeSeats(t, bill)).toEqual([])
    expect(await seat(t, dani.participantId)).not.toBeNull()
  })

  it('same-token retries are idempotent (including after lapse), create a new seat for a different name, and hit the retry cap', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const first = await addSelf(t, bill, 'Ивн')
    const retry = await addSelf(t, bill, 'Ивн', first.sessionToken)

    expect(retry.participantId).toBe(first.participantId)
    const seats = await t.run((ctx) =>
      ctx.db
        .query('participants')
        .withIndex('by_billId', (q) => q.eq('billId', bill.billId))
        .collect(),
    )
    expect(seats.filter((p) => p.addedByGuest)).toHaveLength(1)

    // Retry after lapse reclaims the seat (case-insensitive) and keeps rename rights.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    const lapsedRetry = await addSelf(t, bill, 'ивн', first.sessionToken)
    expect(lapsedRetry.participantId).toBe(first.participantId)
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: first.participantId },
    ])
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: first.sessionToken,
      name: 'Иван',
    })
    expect((await seat(t, first.participantId))!.name).toBe('Иван')

    // A different name on the same token creates a distinct seat.
    const other = await addSelf(t, bill, 'Мария', first.sessionToken)
    expect(other.participantId).not.toBe(first.participantId)
    expect(await seat(t, other.participantId)).toMatchObject({ name: 'Мария' })

    // Retries on one token are rate-limited.
    const fresh = await addSelf(t, bill, 'Петър')
    for (let i = 0; i < 30; i++) {
      await addSelf(t, bill, 'Петър', fresh.sessionToken)
    }
    await expect(addSelf(t, bill, 'Петър', fresh.sessionToken)).rejects.toThrow(
      'Твърде много заявки',
    )
  })

  it('name clashes return nameOnBill with the matching Guest seat (never Host) and refuse a lapsed retry if another phone took it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const ivan = await addSelf(t, bill, 'Иван')
    const hostName = (await seat(t, bill.hostSeat))!.name

    // Clash with another phone's self-added seat.
    const clashSelf = await addSelf(t, bill, 'Иван').catch((e: unknown) => e)
    expect((clashSelf as ConvexError<{ message: string }>).data).toEqual({
      message: GUEST_FLOW_MESSAGES.nameOnBill,
      participantId: ivan.participantId,
    })

    // Case-insensitive clash with a Host-added seat.
    const clashHostAdded = await addSelf(t, bill, 'ани').catch(
      (e: unknown) => e,
    )
    expect(clashHostAdded).toBeInstanceOf(ConvexError)
    expect((clashHostAdded as ConvexError<{ message: string }>).data).toEqual({
      message: GUEST_FLOW_MESSAGES.nameOnBill,
      participantId: bill.seats['Ани'],
    })

    // Host's own name never offers the Host seat.
    const clashHost = await addSelf(t, bill, hostName).catch((e: unknown) => e)
    expect((clashHost as ConvexError<{ message: string }>).data).toEqual({
      message: GUEST_FLOW_MESSAGES.nameOnBill,
    })

    // Lapsed retry cannot reclaim while another phone holds the seat.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    await joinAsGuest(t, bill, ivan.participantId)
    await expect(addSelf(t, bill, 'Иван', ivan.sessionToken)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.nameOnBill,
    )
  })

  it('refuses self-add on wrong share link, when Host turns adding off (until re-enabled), or on a final bill', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })

    await expect(
      addSelf(t, { ...bill, shareToken: 'guessed' }, 'Иван'),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.invalidShareLink)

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

    await setBillStatus(t, bill.billId, 'final')
    await expect(addSelf(t, bill, 'Мария')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.billFinalNoEdit,
    )
  })

  it('enforces per-phone (ignoring refused tries, isolated per device) and per-bill (25 phones) rate limits, resetting after each window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })

    // Per-phone cap: refused tries cost nothing; releases still count; other phones unaffected; resets after window.
    const t1 = setupConvex()
    const bill1 = await seedBill(t1, { guests: ['Иван'] })
    for (let index = 0; index < GUEST_ADD_RATE_MAX; index++) {
      await addSelf(t1, bill1, 'Иван', undefined, 'dev-a').catch(
        () => undefined,
      )
    }
    for (let index = 0; index < GUEST_ADD_RATE_MAX; index++) {
      const added = await addSelf(
        t1,
        bill1,
        `Гост ${index}`,
        undefined,
        'dev-a',
      )
      await t1.mutation(api.guestSessions.release, {
        billId: bill1.billId,
        sessionToken: added.sessionToken,
      })
    }
    await expect(
      addSelf(t1, bill1, 'Още един', undefined, 'dev-a'),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.selfAddRateLimit)
    await expect(
      addSelf(t1, bill1, 'Още един', undefined, 'dev-b'),
    ).resolves.toBeTruthy()
    vi.setSystemTime(Date.now() + GUEST_ADD_RATE_WINDOW_MS)
    await expect(
      addSelf(t1, bill1, 'И още', undefined, 'dev-a'),
    ).resolves.toBeTruthy()

    // Per-bill cap: a whole table of 25 phones joins within a minute, refused tries cost nothing, cap resets after window.
    const t2 = setupConvex()
    const bill2 = await seedBill(t2, { guests: ['Иван'] })
    await addSelf(t2, bill2, 'Иван').catch(() => undefined)
    for (let index = 0; index < GUEST_ADD_BILL_RATE_MAX; index++) {
      await addSelf(t2, bill2, `Гост ${index}`, undefined, `dev-${index}`)
    }
    expect(await activeSeats(t2, bill2)).toHaveLength(GUEST_ADD_BILL_RATE_MAX)
    await expect(addSelf(t2, bill2, 'Още един')).rejects.toThrow(
      GUEST_FLOW_MESSAGES.selfAddBillRateLimit,
    )
    vi.setSystemTime(Date.now() + GUEST_ADD_BILL_RATE_WINDOW_MS)
    await expect(addSelf(t2, bill2, 'Още един')).resolves.toBeTruthy()
  })

  it('enforces both the bill participant cap and the 30 self-added seat cap (release frees a slot; Host still adds)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const tFull = setupConvex()
    const fullBill = await seedBill(tFull, {
      guests: Array.from(
        { length: BILL_PARTICIPANTS_MAX - 1 },
        (_, index) => `Гост ${index}`,
      ),
    })
    await expect(addSelf(tFull, fullBill, 'Още един')).rejects.toThrow(
      `Максимум ${BILL_PARTICIPANTS_MAX} участници`,
    )

    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })
    const added = []
    for (let index = 0; index < GUEST_ADDED_SEATS_MAX; index++) {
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
})

describe('lapsed self-added phone races before the sweep', () => {
  it('before the sweep, a lapsed creator token cannot reclaim or drop its seat once another phone claims or covers it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })

    // Case 1: another phone claimed the seat in the minute after lapse.
    const t1 = setupConvex()
    const bill1 = await seedBill(t1, { guests: [] })
    const ivan1 = await addSelf(t1, bill1, 'Иван')
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    const other = await joinAsGuest(t1, bill1, ivan1.participantId)

    await expect(
      addSelf(t1, bill1, 'Иван', ivan1.sessionToken),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.nameOnBill)
    await t1.mutation(api.guestSessions.release, {
      billId: bill1.billId,
      sessionToken: ivan1.sessionToken,
    })
    expect(await seat(t1, ivan1.participantId)).not.toBeNull()
    expect(await activeSeats(t1, bill1)).toEqual([
      { participantId: other.participantId },
    ])

    // Case 2: a live phone started covering the lapsed seat while the old session row still exists.
    const t2 = setupConvex()
    const bill2 = await seedBill(t2, { guests: ['Ани'] })
    const ivan2 = await addSelf(t2, bill2, 'Иван')
    const ani = await joinAsGuest(t2, bill2, bill2.seats['Ани'])
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS - 1_000)
    await t2.mutation(api.guestSessions.heartbeat, {
      billId: bill2.billId,
      participantId: ani.participantId,
      sessionToken: ani.sessionToken,
    })
    vi.setSystemTime(Date.now() + 2_000)
    await t2.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill2.billId,
      sessionToken: ani.sessionToken,
      coveredParticipantIds: [ivan2.participantId],
    })
    const sessions = await t2.run((ctx) =>
      ctx.db
        .query('guestSessions')
        .withIndex('by_billId', (q) => q.eq('billId', bill2.billId))
        .collect(),
    )
    expect(sessions.map((s) => s.sessionToken)).toContain(ivan2.sessionToken)

    await expect(
      addSelf(t2, bill2, 'Иван', ivan2.sessionToken),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.nameOnBill)
    await t2.mutation(api.guestSessions.release, {
      billId: bill2.billId,
      sessionToken: ivan2.sessionToken,
    })
    expect(await seat(t2, ivan2.participantId)).not.toBeNull()
  })
})

describe('fixing and releasing a Self-added seat', () => {
  function mayRename(t: TestConvex, bill: SeededBill, sessionToken?: string) {
    return t
      .query(api.bills.getForGuest, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        ...(sessionToken ? { sessionToken } : {}),
      })
      .then((data) => data.mayRenameSelf)
  }

  it('creator may fix its name (with capitalization and invisible-mark stripping) until taking a Unit or clashing, and resumes after lapse; Host-made seats are never renamable', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const dani = await addSelf(t, bill, 'дани к')
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])

    expect(await mayRename(t, bill, dani.sessionToken)).toBe(true)
    expect(await mayRename(t, bill, ani.sessionToken)).toBe(false)
    expect(await mayRename(t, bill)).toBe(false)
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: ani.sessionToken,
        name: 'Анна',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)

    // Capitalization, invisible-mark stripping, and clash guard.
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: dani.sessionToken,
      name: 'данаил петров',
    })
    expect((await seat(t, dani.participantId))!.name).toBe('Данаил Петров')
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: dani.sessionToken,
      name: '\u200bи.к.',
    })
    expect((await seat(t, dani.participantId))!.name).toBe('И.К.')
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: dani.sessionToken,
        name: 'ани',
      }),
    ).rejects.toThrow()

    // Lapsed session cannot rename until resuming with the stored token.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: dani.sessionToken,
        name: 'Иван',
      }),
    ).rejects.toThrow()
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: dani.participantId,
      sessionToken: dani.sessionToken,
    })
    await t.mutation(api.guestSessions.renameSelf, {
      billId: bill.billId,
      sessionToken: dani.sessionToken,
      name: 'Иван',
    })
    expect((await seat(t, dani.participantId))!.name).toBe('Иван')

    // Taking a Unit locks self-rename.
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: dani.participantId,
      sessionToken: dani.sessionToken,
    })
    expect(await mayRename(t, bill, dani.sessionToken)).toBe(false)
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: dani.sessionToken,
        name: 'Иванчо',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.renameSelfTouched)
  })

  it('creator loses rename and drop-on-release rights when another phone claims the seat, or when the Host renames or merges into it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: [] })

    // 1. Host renames the seat.
    const renamed = await addSelf(t, bill, 'Шегаджия')
    await bill.host.mutation(api.participants.rename, {
      participantId: renamed.participantId,
      name: 'Иван',
    })
    expect(await mayRename(t, bill, renamed.sessionToken)).toBe(false)
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: renamed.sessionToken,
        name: 'Шегаджия',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: renamed.sessionToken,
    })
    expect(await seat(t, renamed.participantId)).toMatchObject({ name: 'Иван' })

    // 2. Host merges another seat into it.
    const mergedInto = await addSelf(t, bill, 'Петър')
    const mergedFrom = await addSelf(t, bill, 'Пешо')
    await bill.host.mutation(api.participants.merge, {
      fromId: mergedFrom.participantId,
      intoId: mergedInto.participantId,
    })
    await expect(
      t.mutation(api.guestSessions.renameSelf, {
        billId: bill.billId,
        sessionToken: mergedInto.sessionToken,
        name: 'Пешо',
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.notSelfAdded)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: mergedInto.sessionToken,
    })
    expect(await seat(t, mergedInto.participantId)).toMatchObject({
      name: 'Петър',
    })

    // 3. Another phone takes a lapsed Self-added seat.
    const lapsed = await addSelf(t, bill, 'Мария')
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    await t.mutation(internal.guestSessions.endQuiet, {})
    const other = await joinAsGuest(t, bill, lapsed.participantId)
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
    expect(await seat(t, lapsed.participantId)).toMatchObject({ name: 'Мария' })
  })

  it('„Не съм …“ removes an untouched Self-added seat, never removes a Host seat, and keeps a Self-added seat when adding is off, bill is final, or it holds a Unit', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)

    // Untouched Self-added seat is deleted on release.
    const untouched = await addSelf(t, bill, 'Иван')
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: untouched.sessionToken,
    })
    expect(await seat(t, untouched.participantId)).toBeNull()

    // Host-made seat is never removed.
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
    })
    expect(await seat(t, bill.seats['Ани'])).not.toBeNull()

    // Self-added seat holding a Unit is kept.
    const withUnit = await addSelf(t, bill, 'Мария')
    await t.mutation(api.assignments.takeUnit, {
      itemIds: [bill.itemIds[0]],
      participantId: withUnit.participantId,
      sessionToken: withUnit.sessionToken,
    })
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: withUnit.sessionToken,
    })
    expect(await seat(t, withUnit.participantId)).not.toBeNull()
    expect(await activeSeats(t, bill)).toEqual([])

    // With adding turned off, release only lets go of the seat.
    const addingOff = await addSelf(t, bill, 'Петър')
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: false,
    })
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: addingOff.sessionToken,
    })
    expect(await seat(t, addingOff.participantId)).not.toBeNull()

    // On a final bill, release keeps the seat.
    await bill.host.mutation(api.bills.setGuestsMayAdd, {
      billId: bill.billId,
      allowed: true,
    })
    const onFinal = await addSelf(t, bill, 'Елена')
    await setBillStatus(t, bill.billId, 'final')
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: onFinal.sessionToken,
    })
    expect(await seat(t, onFinal.participantId)).not.toBeNull()
  })

  it('„Не съм …“ keeps a Self-added seat with a recorded payment, a payment it sent for someone else, or another phone’s Reservation', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })

    // 1. Host recorded a payment for the seat (even after Units are dropped).
    const paidOwn = await addSelf(t, bill, 'Иван')
    await hostTakesUnits(bill, bill.itemIds[0], [paidOwn.participantId])
    await bill.host.mutation(api.payments.add, {
      billId: bill.billId,
      participantId: paidOwn.participantId,
      amountCents: 300,
    })
    await dropUnitsOf(t, paidOwn.participantId)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: paidOwn.sessionToken,
    })
    expect(await seat(t, paidOwn.participantId)).not.toBeNull()

    // 2. Seat paid for someone else: seat and payment stay.
    const paidOther = await addSelf(t, bill, 'Мария')
    const paymentId = await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: bill.seats['Ани'],
        amountCents: 330,
        paidByParticipantId: paidOther.participantId,
        paidAt: Date.now(),
      }),
    )
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: paidOther.sessionToken,
    })
    expect(await seat(t, paidOther.participantId)).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(paymentId))).not.toBeNull()
    expect(await activeSeats(t, bill)).toEqual([])

    // 3. Another phone's Reservation pays for it (even after Units are dropped).
    const reservedSeat = await addSelf(t, bill, 'Петър')
    const ani = await joinAsGuest(t, bill, bill.seats['Ани'])
    await hostTakesUnits(bill, bill.itemIds[0], [reservedSeat.participantId])
    await reserve(t, {
      billId: bill.billId,
      sessionToken: ani.sessionToken,
      otherParticipantIds: [reservedSeat.participantId],
    })
    await dropUnitsOf(t, reservedSeat.participantId)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: reservedSeat.sessionToken,
    })
    expect(await seat(t, reservedSeat.participantId)).not.toBeNull()
  })
})

describe('the Host frees a seat („Освободи мястото“)', () => {
  function free(bill: SeededBill, participantId: Id<'participants'>) {
    return bill.host.mutation(api.guestSessions.freeSeat, { participantId })
  }

  it('freeing an own seat evicts the phone for FREED_SESSION_MS (blocking claim and self-add even after takeover), clears creatorTokenHash, and lets it return after cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Боби'] })
    const ivan = await addSelf(t, bill, 'Иван')
    await t.mutation(api.guestSessions.updateCoveredSeats, {
      billId: bill.billId,
      sessionToken: ivan.sessionToken,
      coveredParticipantIds: [bill.seats['Боби']],
    })

    expect(await free(bill, ivan.participantId)).toEqual({ freed: true })
    expect(await activeSeats(t, bill)).toEqual([])
    expect(
      (await seat(t, ivan.participantId))?.creatorTokenHash,
    ).toBeUndefined()

    // Old phone cannot reclaim or re-type its name during the 10-minute cooldown.
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ivan.participantId,
        sessionToken: ivan.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.seatFreedByHost)
    await expect(addSelf(t, bill, 'Иван', ivan.sessionToken)).rejects.toThrow(
      GUEST_FLOW_MESSAGES.seatFreedByHost,
    )

    // Another phone can take the seat; the freed phone still hears why, not just „taken“.
    const newcomer = await joinAsGuest(t, bill, ivan.participantId)
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: ivan.participantId },
    ])
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ivan.participantId,
        sessionToken: ivan.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.seatFreedByHost)

    // Once the seat is free and the 10-minute cooldown elapses, the old phone may join again.
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: newcomer.sessionToken,
    })
    vi.setSystemTime(Date.now() + FREED_SESSION_MS)
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: ivan.participantId,
        sessionToken: ivan.sessionToken,
      }),
    ).resolves.toEqual({ ok: true, coveredParticipantIds: [] })
  })

  it('freeing a Covered seat detaches only that cover, blocks claiming or re-covering it for FREED_SESSION_MS, drops it on reconnect, and never blocks an own seat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби', 'Дани'] })
    const { Ани: ani, Боби: bobi, Дани: dani } = bill.seats
    const phone = await joinAsGuest(t, bill, ani, [bobi, dani])

    await free(bill, bobi)
    expect(await activeSeats(t, bill)).toEqual([
      { participantId: ani },
      { participantId: dani, heldByParticipantId: ani },
    ])
    await t.mutation(api.guestSessions.heartbeat, {
      billId: bill.billId,
      participantId: ani,
      sessionToken: phone.sessionToken,
    })

    // Freed phone cannot claim the freed cover as its own seat or re-tick it while cooled down.
    await expect(
      t.mutation(api.guestSessions.claim, {
        billId: bill.billId,
        shareToken: bill.shareToken,
        participantId: bobi,
        sessionToken: phone.sessionToken,
      }),
    ).rejects.toThrow(GUEST_FLOW_MESSAGES.seatFreedByHost)
    const coverBobi = () =>
      t.mutation(api.guestSessions.updateCoveredSeats, {
        billId: bill.billId,
        sessionToken: phone.sessionToken,
        coveredParticipantIds: [bobi],
      })
    await expect(coverBobi()).rejects.toThrow(
      GUEST_FLOW_MESSAGES.coverFreedByHost,
    )

    // Live tab re-claiming with stored covers keeps its own seat and remaining covers; Боби is free.
    const liveBack = await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
      coveredParticipantIds: [bobi, dani],
    })
    expect(liveBack.coveredParticipantIds).toEqual([dani])
    const bobiPhone = await joinAsGuest(t, bill, bobi)
    await t.mutation(api.guestSessions.release, {
      billId: bill.billId,
      sessionToken: bobiPhone.sessionToken,
    })

    // Asleep past session TTL (within 10-minute cooldown), the phone still reclaims its own seat without Боби.
    vi.setSystemTime(Date.now() + GUEST_SESSION_TTL_MS + 1)
    const asleepBack = await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
      coveredParticipantIds: [bobi],
    })
    expect(asleepBack.coveredParticipantIds).toEqual([])
    expect(await activeSeats(t, bill)).toEqual([{ participantId: ani }])

    // Defensive check: a freed-cover record naming the phone's own held seat never blocks re-claim.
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

    // After the 10-minute cooldown, re-covering Боби succeeds again.
    vi.setSystemTime(Date.now() + FREED_SESSION_MS)
    await t.mutation(api.guestSessions.claim, {
      billId: bill.billId,
      shareToken: bill.shareToken,
      participantId: ani,
      sessionToken: phone.sessionToken,
    })
    await expect(coverBobi()).resolves.toEqual({
      coveredParticipantIds: [bobi],
    })
  })

  it('freeSeat refuses locked sent transfers, keeps seats with money, no-ops on empty seats, requires Host on a draft, and hides freedSessions', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани', 'Боби'] })
    const { Ани: ani, Боби: bobi } = bill.seats

    // Empty seat: nothing to free.
    expect(await free(bill, ani)).toEqual({ freed: false })

    // Covered seat with a sent transfer is locked from freeing.
    await hostTakesUnits(bill, bill.itemIds[0], [ani, bobi])
    const aniPhone = await joinAsGuest(t, bill, ani, [bobi])
    await t.mutation(api.combinedPayments.recordTransfer, {
      billId: bill.billId,
      sessionToken: aniPhone.sessionToken,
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

    // Non-Host cannot free a seat.
    const ivan = await addSelf(t, bill, 'Иван')
    await expect(
      t
        .withIdentity({ subject: 'user_stranger' })
        .mutation(api.guestSessions.freeSeat, {
          participantId: ivan.participantId,
        }),
    ).rejects.toThrow()

    // Freeing a Self-added seat with own/sent money keeps the seat and payments (and remove still rejects).
    const ownPay = await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: ivan.participantId,
        amountCents: 330,
        paidAt: Date.now(),
      }),
    )
    const sentPay = await t.run((ctx) =>
      ctx.db.insert('payments', {
        billId: bill.billId,
        participantId: ani,
        amountCents: 220,
        paidByParticipantId: ivan.participantId,
        paidAt: Date.now(),
      }),
    )
    expect(await free(bill, ivan.participantId)).toEqual({ freed: true })
    expect(await seat(t, ivan.participantId)).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(ownPay))).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(sentPay))).not.toBeNull()
    await expect(
      bill.host.mutation(api.participants.remove, {
        participantId: ivan.participantId,
      }),
    ).rejects.toThrow()

    // Host query never exposes freedSessions; final bill refuses freeSeat.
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

  async function owing(t: TestConvex, bill: SeededBill) {
    await bill.host.mutation(api.bills.update, {
      billId: bill.billId,
      restaurantName: 'Механа',
    })
    const row = await t.run((ctx) => ctx.db.get(bill.billId))
    return Object.fromEntries(
      (row?.listGuestBalances ?? []).map((b) => [
        b.participantId,
        b.balanceCents ?? Number.NaN,
      ]),
    )
  }

  async function balances(t: TestConvex, bill: SeededBill) {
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

  it('merging remaps sent payments and refunds onto the kept seat, converts covers of the merged seat to own, and refuses merging a payer into the Host seat', async () => {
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
    expect(await senders(t, bill)).toEqual({ [ivan.participantId]: 220 })
    const aniOwes = (await owing(t, bill))[bill.seats['Ани']]

    // A seat that sent money for others never merges into the Host seat.
    await expect(
      bill.host.mutation(api.participants.merge, {
        fromId: ivan.participantId,
        intoId: bill.hostSeat,
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.paidIntoHost('Иван'))

    // Merging into Боби carries sent payments & refunds over; Ани's balance stays.
    await bill.host.mutation(api.participants.merge, {
      fromId: ivan.participantId,
      intoId: bill.seats['Боби'],
    })
    expect(await senders(t, bill)).toEqual({ [bill.seats['Боби']]: 220 })
    expect((await owing(t, bill))[bill.seats['Ани']]).toBe(aniOwes)
    const [sentRow, backRow] = await t.run(async (ctx) => [
      await ctx.db.get(sent),
      await ctx.db.get(back),
    ])
    expect(sentRow?.paidByParticipantId).toBe(bill.seats['Боби'])
    expect(backRow?.refundToParticipantId).toBe(bill.seats['Боби'])

    // Money a seat sent for the merged-away seat becomes its own.
    const petar = await addSelf(t, bill, 'Петър')
    const coveredByAni = await addPaymentRow(t, bill, {
      participantId: petar.participantId,
      amountCents: 330,
      paidByParticipantId: bill.seats['Ани'],
    })
    const owedBefore = await owing(t, bill)
    await bill.host.mutation(api.participants.merge, {
      fromId: petar.participantId,
      intoId: bill.seats['Ани'],
    })
    expect((await senders(t, bill))[bill.seats['Ани']]).toBe(330)
    expect((await owing(t, bill))[bill.seats['Ани']]).toBe(
      owedBefore[bill.seats['Ани']] + owedBefore[petar.participantId],
    )
    const remapped = await t.run((ctx) => ctx.db.get(coveredByAni))
    expect(remapped?.participantId).toBe(bill.seats['Ани'])
    expect(remapped?.paidByParticipantId).toBeUndefined()
  })

  it('participants.merge enforces third-party money protection in the DB (refusing give-back or rounding shifts without mutating, and allowing safe merges)', async () => {
    async function twoSeatsOfOne(t: TestConvex) {
      const bill = await seedBill(t, {
        guests: ['Ани', 'Мария', 'Боби', 'Вики'],
        items: [
          { name: 'Пица', unitPriceCents: 1000, quantity: 1 },
          { name: 'Паста', unitPriceCents: 1000, quantity: 1 },
          { name: 'Салата', unitPriceCents: 1000, quantity: 1 },
        ],
        tipCents: 0,
      })
      await hostTakesUnits(bill, bill.itemIds[0], [bill.seats['Ани']])
      await hostTakesUnits(bill, bill.itemIds[1], [bill.seats['Мария']])
      await hostTakesUnits(bill, bill.itemIds[2], [bill.seats['Вики']])
      return bill
    }

    // Refused (give-back shift): Боби's 5 € overpay on Мария would pay Ани's food.
    const tRefuse1 = setupConvex()
    const bill1 = await twoSeatsOfOne(tRefuse1)
    await addPaymentRow(tRefuse1, bill1, {
      participantId: bill1.seats['Мария'],
      amountCents: 1500,
      paidAt: 1,
      paidByParticipantId: bill1.seats['Боби'],
    })
    const sendersBefore1 = await senders(tRefuse1, bill1)
    const owedBefore1 = await owing(tRefuse1, bill1)
    await expect(
      bill1.host.mutation(api.participants.merge, {
        fromId: bill1.seats['Мария'],
        intoId: bill1.seats['Ани'],
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.movesOthersMoney('Боби'))
    expect(await senders(tRefuse1, bill1)).toEqual(sendersBefore1)
    expect(await owing(tRefuse1, bill1)).toEqual(owedBefore1)
    expect(await seat(tRefuse1, bill1.seats['Мария'])).not.toBeNull()

    // Refused (rounding shortfall): Боби's rounding pays Вики's shortfall; merging stops it.
    const tRefuse2 = setupConvex()
    const bill2 = await twoSeatsOfOne(tRefuse2)
    await addPaymentRow(tRefuse2, bill2, {
      participantId: bill2.seats['Мария'],
      amountCents: 1500,
      paidAt: 1,
      paidByParticipantId: bill2.seats['Боби'],
    })
    await addPaymentRow(tRefuse2, bill2, {
      participantId: bill2.seats['Вики'],
      amountCents: 495,
      paidAt: 2,
      paidByParticipantId: bill2.seats['Боби'],
    })
    const settlementBefore = await othersSettlement(
      tRefuse2,
      bill2,
      bill2.seats['Мария'],
      bill2.seats['Ани'],
    )
    expect(settlementBefore.seats[bill2.seats['Вики']].forgivenCents).toBe(505)
    await expect(
      bill2.host.mutation(api.participants.merge, {
        fromId: bill2.seats['Мария'],
        intoId: bill2.seats['Ани'],
      }),
    ).rejects.toThrow(SEAT_MERGE_MESSAGES.movesOthersMoney('Вики'))
    expect(
      await othersSettlement(
        tRefuse2,
        bill2,
        bill2.seats['Мария'],
        bill2.seats['Ани'],
      ),
    ).toEqual(settlementBefore)
    expect(await seat(tRefuse2, bill2.seats['Мария'])).not.toBeNull()

    // Allowed: own money + unrelated third party stays untouched.
    const tAllow = setupConvex()
    const bill3 = await twoSeatsOfOne(tAllow)
    const { Ани: ani, Мария: maria, Боби: bobi, Вики: viki } = bill3.seats
    await addPaymentRow(tAllow, bill3, {
      participantId: ani,
      amountCents: 1500,
      paidAt: 1,
    })
    await addPaymentRow(tAllow, bill3, {
      participantId: maria,
      amountCents: 200,
      paidAt: 2,
    })
    await addPaymentRow(tAllow, bill3, {
      participantId: viki,
      amountCents: 1200,
      paidAt: 3,
      paidByParticipantId: bobi,
    })
    const owedBefore3 = await owing(tAllow, bill3)
    await bill3.host.mutation(api.participants.merge, {
      fromId: maria,
      intoId: ani,
    })
    expect(await senders(tAllow, bill3)).toEqual({ [bobi]: 200 })
    const owedAfter3 = await owing(tAllow, bill3)
    expect(owedAfter3[viki]).toBe(owedBefore3[viki])
    expect(owedAfter3[bobi]).toBe(owedBefore3[bobi])
    expect(owedAfter3[ani]).toBe(300)
  })
})
