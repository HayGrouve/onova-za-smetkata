import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, mutation, query } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import {
  buildClaimActorKey,
  isValidSessionToken,
  parseGuestClaimInput,
} from '../shared/guest-claim-schema'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import {
  sessionSeatIds,
  validateCoveredSeatSelection,
} from '../shared/guest-seat-selection'
import { assertBillDraft } from './lib/assertBillDraft'
import {
  endExpiredGuestSessions,
  endGuestSession,
  endQuietGuestSessions,
  findGuest,
  liveSessionsForBill,
  requireGuest,
  sessionsForBill,
  touchGuestPresence,
} from './lib/guestSession'
import {
  hasSentPayRequest,
  onCoveredSeatsChanging,
  onSeatClaimed,
} from './lib/payRequest'
import { requireBillOwner } from './lib/auth'
import { assertRateLimit } from './lib/rateLimit'
import { assertShareToken, billIdFromLink } from './lib/guestAccess'
import {
  endCreatorRights,
  isSeatCreator,
  isUntouchedSeat,
  removeSeat,
  renameSeat,
} from './lib/seats'
import { hashSessionToken } from './lib/sessionTokenHash'
import { touchBill } from './lib/touchBill'
import {
  assertNotFreedByHost,
  freedFromToken,
  findReleasedSeat,
  forgetReleasedSeat,
  rememberFreedSessions,
  rememberReleasedSeat,
} from './lib/seatHandoff'
import type { FreedFromPhone } from './lib/seatHandoff'
import {
  capitalizeNameWords,
  findSeatNamed,
  participantNameKey,
  validateParticipantAdd,
} from '../shared/participant-schema'
import { nextSortOrder } from '../shared/sort-order'
import {
  GUEST_ADDED_SEATS_MAX,
  GUEST_ADD_BILL_RATE_MAX,
  GUEST_ADD_BILL_RATE_WINDOW_MS,
  GUEST_ADD_RATE_MAX,
  GUEST_ADD_RATE_WINDOW_MS,
} from '../shared/validation/constants'

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

async function assertParticipantOnBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  participantId: Id<'participants'>,
) {
  const participant = await ctx.db.get(participantId)
  if (!participant || participant.billId !== billId) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
  }
  return participant
}

/**
 * Validate Covered seats against the bill and other phones' active sessions.
 * A seat the Host just freed from this phone's covers is refused when the
 * Guest ticks it again, and dropped silently when a tab re-joins with the
 * covers it had stored.
 */
async function resolveCoveredSeats(
  ctx: MutationCtx,
  args: {
    bill: Doc<'bills'>
    ownParticipantId: Id<'participants'>
    coveredParticipantIds: Id<'participants'>[]
    otherSessions: Doc<'guestSessions'>[]
    sessionToken: string
    now: number
    freedByHost: 'refuse' | 'drop'
  },
): Promise<Id<'participants'>[]> {
  const freed = (await freedFromToken(args.bill, args.sessionToken, args.now))
    .seats
  const asked = args.coveredParticipantIds.filter((id) => !freed.has(id))
  if (
    args.freedByHost === 'refuse' &&
    asked.length < args.coveredParticipantIds.length
  ) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.coverFreedByHost)
  }
  const participants = await ctx.db
    .query('participants')
    .withIndex('by_billId', (q) => q.eq('billId', args.bill._id))
    .collect()
  const takenByOtherSessions = new Set<string>(
    args.otherSessions.flatMap((session) => sessionSeatIds(session)),
  )
  const validated = validateCoveredSeatSelection({
    ownParticipantId: args.ownParticipantId,
    coveredParticipantIds: asked,
    billParticipantIds: participants.map((participant) => participant._id),
    hostParticipantId: args.bill.hostParticipantId,
    takenByOtherSessions,
  })
  if (!validated.ok) {
    throw new ConvexError(validated.message)
  }
  return validated.coveredParticipantIds as Id<'participants'>[]
}

async function assertClaimRateLimits(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  sessionToken: string,
  deviceId?: string,
) {
  const actor = buildClaimActorKey(sessionToken, deviceId)
  await assertRateLimit(
    ctx,
    `claim:actor:${actor}:bill:${billId}`,
    10,
    60_000,
    GUEST_FLOW_MESSAGES.claimRateLimitActor,
  )
  await assertRateLimit(
    ctx,
    `claim:bill:${billId}`,
    100,
    60_000,
    GUEST_FLOW_MESSAGES.claimRateLimitBill,
  )
}

/**
 * A Self-added seat goes on the bill (`joinAsNew`, „Върни“): a valid name,
 * room under the cap, then the add limits — last, so a refused name uses no
 * try. The caller has already ruled out a seat with that name.
 */
async function insertSelfAddedSeat(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    participants: Doc<'participants'>[]
    name: string
    sessionToken: string
    deviceId: string | undefined
  },
): Promise<Id<'participants'>> {
  const validated = validateParticipantAdd(
    { name: args.name },
    {
      existingNames: args.participants.map((participant) => participant.name),
      participantCount: args.participants.length,
    },
  )
  if (!validated.ok) {
    throw new ConvexError(validated.message)
  }
  // Only seats still on the bill count: „Не съм …“ gives the place back,
  // so add-and-drop loops cannot lock a real table out.
  const guestAdded = args.participants.filter((p) => p.addedByGuest).length
  if (guestAdded >= GUEST_ADDED_SEATS_MAX) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.selfAddFull)
  }
  await assertSelfAddRateLimits(
    ctx,
    args.billId,
    args.sessionToken,
    args.deviceId,
  )
  return await ctx.db.insert('participants', {
    billId: args.billId,
    name: capitalizeNameWords(validated.name),
    sortOrder: nextSortOrder(args.participants),
    addedByGuest: true,
    creatorTokenHash: await hashSessionToken(args.sessionToken),
  })
}

/**
 * New seats from phones: per phone, then per bill (fresh tokens dodge the
 * first, never the second).
 */
async function assertSelfAddRateLimits(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  sessionToken: string,
  deviceId: string | undefined,
) {
  await assertRateLimit(
    ctx,
    `selfAdd:actor:${buildClaimActorKey(sessionToken, deviceId)}:bill:${billId}`,
    GUEST_ADD_RATE_MAX,
    GUEST_ADD_RATE_WINDOW_MS,
    GUEST_FLOW_MESSAGES.selfAddRateLimit,
  )
  await assertRateLimit(
    ctx,
    `selfAdd:bill:${billId}`,
    GUEST_ADD_BILL_RATE_MAX,
    GUEST_ADD_BILL_RATE_WINDOW_MS,
    GUEST_FLOW_MESSAGES.selfAddBillRateLimit,
  )
}

/**
 * Another live phone holds or covers `seatId`. A lapsed session the sweep has
 * not ended yet may still name the seat; it must not act over the new holder.
 */
async function seatHeldByAnotherPhone(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  seatId: Id<'participants'>,
  ownSessionId: Id<'guestSessions'> | null,
  now: number,
): Promise<boolean> {
  return (await liveSessionsForBill(ctx, billId, now)).some(
    (session) =>
      session._id !== ownSessionId && sessionSeatIds(session).includes(seatId),
  )
}

/**
 * This phone now holds `participantId` (plus Covered seats): a session token
 * names one session, so whatever it held before ends first.
 */
async function openGuestSession(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    participantId: Id<'participants'>
    coveredParticipantIds: Id<'participants'>[] | undefined
    sessionToken: string
    now: number
  },
) {
  const existingTokenSession = await ctx.db
    .query('guestSessions')
    .withIndex('by_sessionToken', (q) =>
      q.eq('sessionToken', args.sessionToken),
    )
    .first()
  if (existingTokenSession) {
    await endGuestSession(ctx, existingTokenSession)
  }

  const covered = args.coveredParticipantIds ?? []
  const sessionId = await ctx.db.insert('guestSessions', {
    billId: args.billId,
    participantId: args.participantId,
    ...(covered.length > 0 ? { coveredParticipantIds: covered } : {}),
    sessionToken: args.sessionToken,
    lastSeenAt: args.now,
    createdAt: args.now,
    hasPresence: true,
  })
  await touchGuestPresence(
    ctx,
    { _id: sessionId, billId: args.billId },
    args.now,
  )
  await onSeatClaimed(ctx, {
    billId: args.billId,
    participantId: args.participantId,
    sessionId,
  })
}

type ActiveSeat = {
  participantId: Id<'participants'>
  heldByParticipantId?: Id<'participants'>
}

/**
 * Seats Guest phones hold. Reads only the sessions, never the clock or a
 * heartbeat's presence row, so the result changes when a seat is taken, changed
 * or freed — not every 30 seconds per phone. A phone that went quiet keeps its
 * seat here until `endQuiet` signs it off (within a few minutes).
 */
export const listActiveForBill = query({
  args: {
    // A string: a mangled link must still answer „invalid link“.
    billId: v.string(),
    shareToken: v.string(),
  },
  returns: v.array(
    v.object({
      participantId: v.id('participants'),
      /** Set for Covered seats: the holding session's own seat. */
      heldByParticipantId: v.optional(v.id('participants')),
    }),
  ),
  handler: async (ctx, args) => {
    const billId = billIdFromLink(ctx, args.billId)
    await assertShareToken(ctx, billId, args.shareToken)
    const sessions = await ctx.db
      .query('guestSessions')
      .withIndex('by_billId', (q) => q.eq('billId', billId))
      .collect()
    return sessions.flatMap((session): ActiveSeat[] => [
      { participantId: session.participantId },
      ...(session.coveredParticipantIds ?? []).map((participantId) => ({
        participantId,
        heldByParticipantId: session.participantId,
      })),
    ])
  },
})

export const claim = mutation({
  args: {
    billId: v.id('bills'),
    shareToken: v.string(),
    participantId: v.id('participants'),
    sessionToken: v.string(),
    deviceId: v.optional(v.string()),
    /** Covered seats this phone also claims and pays for. */
    coveredParticipantIds: v.optional(v.array(v.id('participants'))),
  },
  handler: async (ctx, args) => {
    const bill = await assertShareToken(ctx, args.billId, args.shareToken)
    if (!isValidSessionToken(args.sessionToken)) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.sessionRequired)
    }

    const parsedDevice = parseGuestClaimInput({ deviceId: args.deviceId })
    if (!parsedDevice.ok) {
      throw new ConvexError(parsedDevice.message)
    }

    await assertClaimRateLimits(
      ctx,
      args.billId,
      args.sessionToken,
      parsedDevice.deviceId,
    )

    const now = Date.now()
    await assertNotFreedByHost(bill, args.sessionToken, now, args.participantId)
    await assertParticipantOnBill(ctx, args.billId, args.participantId)
    if (args.participantId === bill.hostParticipantId) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.hostSeatNotJoinable)
    }
    const sessions = await endExpiredGuestSessions(ctx, args.billId, now)

    const holder = sessions.find((session) =>
      sessionSeatIds(session).includes(args.participantId),
    )
    if (holder && holder.sessionToken !== args.sessionToken) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.nameTaken)
    }

    const coveredParticipantIds =
      args.coveredParticipantIds === undefined
        ? undefined
        : await resolveCoveredSeats(ctx, {
            bill,
            ownParticipantId: args.participantId,
            coveredParticipantIds: args.coveredParticipantIds,
            otherSessions: sessions.filter(
              (session) => session.sessionToken !== args.sessionToken,
            ),
            sessionToken: args.sessionToken,
            now,
            freedByHost: 'drop',
          })

    if (holder && holder.participantId === args.participantId) {
      // Covered seats lock once a transfer for them is sent — re-joining must
      // not slip past the lock `updateCoveredSeats` enforces.
      const changeCovered =
        coveredParticipantIds !== undefined &&
        !(await hasSentPayRequest(ctx, holder))
      await touchGuestPresence(ctx, holder, now)
      // The session row changes only when the seats do.
      if (
        changeCovered &&
        !sameIds(coveredParticipantIds, holder.coveredParticipantIds ?? [])
      ) {
        await ctx.db.patch(holder._id, { coveredParticipantIds })
      }
      return { ok: true as const }
    }

    await openGuestSession(ctx, {
      billId: args.billId,
      participantId: args.participantId,
      coveredParticipantIds,
      sessionToken: args.sessionToken,
      now,
    })
    return { ok: true as const }
  },
})

/**
 * The Guest is not on the list and adds their own seat (a Self-added seat),
 * then holds it like a picked one. Same link and limits as `claim`, plus: the
 * bill is a draft, the Host allows it, and no seat has the name already — that
 * answer carries the seat so the phone can ask „Ти ли си Иван?“. Sending the
 * same session token and name again returns the seat it already made — also
 * after the session lapsed, unless another phone holds the seat by then.
 */
export const joinAsNew = mutation({
  args: {
    billId: v.id('bills'),
    shareToken: v.string(),
    name: v.string(),
    sessionToken: v.string(),
    deviceId: v.optional(v.string()),
  },
  returns: v.object({ participantId: v.id('participants') }),
  handler: async (ctx, args) => {
    const bill = await assertShareToken(ctx, args.billId, args.shareToken)
    if (!isValidSessionToken(args.sessionToken)) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.sessionRequired)
    }
    const parsedDevice = parseGuestClaimInput({ deviceId: args.deviceId })
    if (!parsedDevice.ok) {
      throw new ConvexError(parsedDevice.message)
    }
    const now = Date.now()
    await assertNotFreedByHost(bill, args.sessionToken, now)

    // A retry after a lost answer: this phone already made the seat. Cheap,
    // so it skips the claim limits; a token of its own keeps it bounded.
    const retried = await findGuest(ctx, args)
    if (retried) {
      await assertRateLimit(ctx, `joinRetry:${args.sessionToken}`, 30, 60_000)
      const seat = await ctx.db.get(retried.session.participantId)
      if (
        seat &&
        (await isSeatCreator(seat, args.sessionToken)) &&
        participantNameKey(seat.name) === participantNameKey(args.name) &&
        !(await seatHeldByAnotherPhone(
          ctx,
          args.billId,
          seat._id,
          retried.session._id,
          now,
        ))
      ) {
        await touchGuestPresence(ctx, retried.session, now)
        return { participantId: seat._id }
      }
    }

    assertBillDraft(bill)
    await assertClaimRateLimits(
      ctx,
      args.billId,
      args.sessionToken,
      parsedDevice.deviceId,
    )

    const participants = await ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    const sameName = findSeatNamed(participants, args.name)
    if (sameName && (await isSeatCreator(sameName, args.sessionToken))) {
      // A retry after the answer was lost and the session lapsed: the seat is
      // still this phone's, so it takes it again rather than being asked
      // „Ти ли си Иван?“ — and keeps the right to fix the name.
      await endExpiredGuestSessions(ctx, args.billId, now)
      if (
        !(await seatHeldByAnotherPhone(
          ctx,
          args.billId,
          sameName._id,
          null,
          now,
        ))
      ) {
        await openGuestSession(ctx, {
          billId: args.billId,
          participantId: sameName._id,
          coveredParticipantIds: undefined,
          sessionToken: args.sessionToken,
          now,
        })
        return { participantId: sameName._id }
      }
    }
    if (bill.guestsMayAdd === false) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.guestsMayNotAdd)
    }
    if (sameName) {
      throw new ConvexError({
        message: GUEST_FLOW_MESSAGES.nameOnBill,
        // The Host seat is never a Guest's to pick: the phone asks for a letter.
        ...(sameName._id !== bill.hostParticipantId
          ? { participantId: sameName._id }
          : {}),
      })
    }
    const participantId = await insertSelfAddedSeat(ctx, {
      billId: args.billId,
      participants,
      name: args.name,
      sessionToken: args.sessionToken,
      deviceId: parsedDevice.deviceId,
    })
    await endExpiredGuestSessions(ctx, args.billId, now)
    await openGuestSession(ctx, {
      billId: args.billId,
      participantId,
      coveredParticipantIds: undefined,
      sessionToken: args.sessionToken,
      now,
    })
    await touchBill(ctx, args.billId)
    return { participantId }
  },
})

/**
 * The Guest fixes the name of the seat they added themselves — only the phone
 * that made it, and only before it holds Units, payments or a Pay request
 * (after that the Host renames it).
 */
export const renameSelf = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const { session, bill } = await requireGuest(ctx, args)
    assertBillDraft(bill)
    await assertRateLimit(ctx, `renameSelf:${args.sessionToken}`, 10, 60_000)
    const seat = await ctx.db.get(session.participantId)
    if (!seat || !(await isSeatCreator(seat, args.sessionToken))) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.notSelfAdded)
    }
    if (!(await isUntouchedSeat(ctx, seat))) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.renameSelfTouched)
    }
    // Capitals after the name rules (and invisible marks) ran, as when adding.
    await renameSeat(ctx, seat, args.name, capitalizeNameWords)
  },
})

/** Change which Covered seats this phone claims and pays for. */
export const updateCoveredSeats = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    coveredParticipantIds: v.array(v.id('participants')),
  },
  handler: async (ctx, args) => {
    const { session, bill } = await requireGuest(ctx, args)
    assertBillDraft(bill)
    await assertRateLimit(ctx, `coveredSeats:${args.sessionToken}`, 30, 60_000)

    // The Pay step prices a new request for the new set of seats.
    await onCoveredSeatsChanging(ctx, session)

    const now = Date.now()
    const sessions = await liveSessionsForBill(ctx, args.billId, now)
    const coveredParticipantIds = await resolveCoveredSeats(ctx, {
      bill,
      ownParticipantId: session.participantId,
      coveredParticipantIds: args.coveredParticipantIds,
      otherSessions: sessions.filter((other) => other._id !== session._id),
      sessionToken: args.sessionToken,
      now,
      freedByHost: 'refuse',
    })

    // The session row changes only when the seats do.
    if (!sameIds(coveredParticipantIds, session.coveredParticipantIds ?? [])) {
      await ctx.db.patch(session._id, { coveredParticipantIds })
    }
    await touchGuestPresence(ctx, session, now)
    return { coveredParticipantIds }
  },
})

export const heartbeat = mutation({
  args: {
    billId: v.id('bills'),
    participantId: v.id('participants'),
    sessionToken: v.string(),
  },
  handler: async (ctx, args) => {
    const { session } = await requireGuest(ctx, {
      billId: args.billId,
      sessionToken: args.sessionToken,
      seatId: args.participantId,
    })
    await assertRateLimit(ctx, `heartbeat:${args.sessionToken}`, 120, 60_000)
    // Presence, not the session: a check-in must not wake the live queries.
    await touchGuestPresence(ctx, session, Date.now())
    return { ok: true as const }
  },
})

/** Sessions ended per sweep run; a full batch schedules another run. */
const END_QUIET_BATCH_SIZE = 100

/** The minute sweep: phones past the TTL leave and their seats free up. */
export const endQuiet = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const { more } = await endQuietGuestSessions(
      ctx,
      Date.now(),
      END_QUIET_BATCH_SIZE,
    )
    if (more) {
      await ctx.scheduler.runAfter(0, internal.guestSessions.endQuiet, {})
    }
    return null
  },
})

export const release = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
  },
  /** The seat's name when „Не съм …“ took the seat off the bill. */
  returns: v.object({ removedName: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const guest = await findGuest(ctx, args)
    if (!guest) return { removedName: null }
    // Rate-limit only real sessions: unknown tokens must not grow buckets.
    await assertRateLimit(ctx, `release:${args.sessionToken}`, 20, 60_000)
    const now = Date.now()
    // „Не съм Иван“ right after adding „Иван“: an untouched Self-added seat
    // goes with the phone that made it instead of lingering on everyone's
    // list. Another phone holding it only lets go; so does every phone while
    // the Host keeps adding off (the seat could not be put back).
    const seat = await ctx.db.get(guest.session.participantId)
    const dropSeat =
      seat !== null &&
      guest.bill.status === 'draft' &&
      guest.bill.guestsMayAdd !== false &&
      (await isSeatCreator(seat, args.sessionToken)) &&
      (await isUntouchedSeat(ctx, seat)) &&
      !(await seatHeldByAnotherPhone(
        ctx,
        args.billId,
        seat._id,
        guest.session._id,
        now,
      ))
    const covered = guest.session.coveredParticipantIds ?? []
    await endGuestSession(ctx, guest.session)
    if (!dropSeat) return { removedName: null }

    await removeSeat(ctx, seat._id, guest.bill)
    await rememberReleasedSeat(ctx, guest.bill, {
      creatorTokenHash: seat.creatorTokenHash!,
      name: seat.name,
      coveredParticipantIds: covered,
      releasedAt: now,
    })
    await touchBill(ctx, args.billId)
    return { removedName: seat.name }
  },
})

/**
 * „Върни“: the phone that just said „Не съм Иван“ gets „Иван“ back — the same
 * name, the right to fix it, and the Covered seats no other phone took since.
 * Only within SEAT_RESTORE_WINDOW_MS, only once, only while the name is still
 * free and the Host still allows adding (the Host's switch wins). It counts
 * as an add for the limits, so „Не съм“ and „Върни“ cannot loop.
 */
export const restoreSelf = mutation({
  args: {
    billId: v.id('bills'),
    shareToken: v.string(),
    sessionToken: v.string(),
    /** Counts toward the per-phone add limit, as in `joinAsNew`. */
    deviceId: v.optional(v.string()),
  },
  returns: v.object({
    participantId: v.id('participants'),
    coveredParticipantIds: v.array(v.id('participants')),
  }),
  handler: async (ctx, args) => {
    const bill = await assertShareToken(ctx, args.billId, args.shareToken)
    assertBillDraft(bill)
    if (!isValidSessionToken(args.sessionToken)) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.sessionRequired)
    }
    const parsedDevice = parseGuestClaimInput({ deviceId: args.deviceId })
    if (!parsedDevice.ok) {
      throw new ConvexError(parsedDevice.message)
    }
    if (bill.guestsMayAdd === false) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.restoreAddingOff)
    }
    const now = Date.now()
    // A phone the Host freed from its own seat waits, „Върни“ or not.
    await assertNotFreedByHost(bill, args.sessionToken, now)
    const tokenHash = await hashSessionToken(args.sessionToken)
    const released = findReleasedSeat(bill, tokenHash, now)
    if (!released) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.seatNotRestorable)
    }
    const participants = await ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    if (findSeatNamed(participants, released.name)) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.nameOnBill)
    }
    const participantId = await insertSelfAddedSeat(ctx, {
      billId: args.billId,
      participants,
      name: released.name,
      sessionToken: args.sessionToken,
      deviceId: parsedDevice.deviceId,
    })
    await endExpiredGuestSessions(ctx, args.billId, now)
    // Covers another phone took meanwhile, or that left the bill, stay out.
    const others = await liveSessionsForBill(ctx, args.billId, now)
    const heldByOthers = new Set(others.flatMap((s) => sessionSeatIds(s)))
    const onBill = new Set<string>(participants.map((p) => p._id))
    const freed = (await freedFromToken(bill, args.sessionToken, now)).seats
    const coveredParticipantIds = released.coveredParticipantIds.filter(
      (id) =>
        onBill.has(id) &&
        id !== bill.hostParticipantId &&
        !heldByOthers.has(id) &&
        !freed.has(id),
    )
    await openGuestSession(ctx, {
      billId: args.billId,
      participantId,
      coveredParticipantIds,
      sessionToken: args.sessionToken,
      now,
    })
    await forgetReleasedSeat(ctx, bill, released)
    await touchBill(ctx, args.billId)
    return { participantId, coveredParticipantIds }
  },
})

/**
 * „Освободи мястото“: the Host frees a seat a phone holds, so its person can
 * pick it on another phone. The phone holding it as its own seat leaves;
 * one covering it stops covering it. Units and payments stay with the seat,
 * and the freed phone may not take the seat back on its own for a while.
 */
export const freeSeat = mutation({
  args: { participantId: v.id('participants') },
  returns: v.object({ freed: v.boolean() }),
  handler: async (ctx, args) => {
    const seat = await ctx.db.get(args.participantId)
    if (!seat) throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
    const bill = await requireBillOwner(ctx, seat.billId)
    assertBillDraft(bill)
    const now = Date.now()
    const freedFrom: FreedFromPhone[] = []
    for (const session of await sessionsForBill(ctx, bill._id)) {
      const covered = session.coveredParticipantIds ?? []
      const tokenHash = await hashSessionToken(session.sessionToken)
      if (session.participantId === seat._id) {
        freedFrom.push({ tokenHash, seatId: seat._id })
        await endGuestSession(ctx, session)
      } else if (covered.includes(seat._id)) {
        if (await hasSentPayRequest(ctx, session)) {
          throw new ConvexError(GUEST_FLOW_MESSAGES.seatFreeLocked)
        }
        // Only this seat: the phone keeps its own and its other covers.
        freedFrom.push({ tokenHash, seatId: seat._id, covered: true })
        await onCoveredSeatsChanging(ctx, session)
        await ctx.db.patch(session._id, {
          coveredParticipantIds: covered.filter((id) => id !== seat._id),
        })
      }
    }
    if (freedFrom.length === 0) return { freed: false }
    // Like a Host rename or merge: the Host took charge of the seat, so the
    // phone that made it no longer renames or drops it.
    await endCreatorRights(ctx, seat)
    await rememberFreedSessions(ctx, bill, freedFrom, now)
    await touchBill(ctx, bill._id)
    return { freed: true }
  },
})
