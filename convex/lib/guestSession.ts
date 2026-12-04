import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages'
import { sessionSeatIds } from '../../shared/guest-seat-selection'
import { getOptionalAuthUserId } from './auth'
import { isBillOwner } from './bill_ownership'
import { onGuestSessionEnded } from './payRequest'
import { freedFromToken } from './seatHandoff'

/** Session expires if no heartbeat within this window. */
export const GUEST_SESSION_TTL_MS = 90_000

/**
 * `now` is required on purpose: only mutations and sweeps may decide liveness.
 * A query that asked the clock would be stale the moment it was sent and would
 * pull a heartbeat's write into every subscription that reads it.
 */
export function isGuestSessionActive(lastSeenAt: number, now: number): boolean {
  return now - lastSeenAt < GUEST_SESSION_TTL_MS
}

// ── Presence ─────────────────────────────────────────────────────────────
//
// Liveness is `guestSessionPresence.lastSeenAt`, written by the heartbeat. The
// session row itself changes only on real events (a seat taken or changed, the
// phone leaving), so queries that read sessions — and the bill — stay quiet
// while phones merely check in. Queries therefore never decide who is alive:
// a phone that went quiet keeps its seat on screen until the minute sweep
// (`endQuietGuestSessions`) signs it off, while every mutation still refuses
// it the moment its TTL passes.

/** The session's presence row; there is at most one (`touchGuestPresence`). */
async function presenceOf(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'guestSessions'>,
) {
  return await ctx.db
    .query('guestSessionPresence')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .first()
}

/**
 * The liveness rule, in one place: when the phone last checked in. A session
 * opened before the presence table existed may have no row yet and falls back
 * to the time written on the session.
 */
function isLive(
  session: Doc<'guestSessions'>,
  presence: { lastSeenAt: number } | null | undefined,
  now: number,
): boolean {
  return isGuestSessionActive(presence?.lastSeenAt ?? session.lastSeenAt, now)
}

/** Mutations only: the phone checked in within the TTL. */
export async function isGuestSessionLive(
  ctx: MutationCtx,
  session: Doc<'guestSessions'>,
  now: number,
): Promise<boolean> {
  return isLive(session, await presenceOf(ctx, session._id), now)
}

/** The phone checks in: the one write a heartbeat makes. */
export async function touchGuestPresence(
  ctx: MutationCtx,
  session: Pick<Doc<'guestSessions'>, '_id' | 'billId'>,
  now: number,
): Promise<void> {
  const presence = await presenceOf(ctx, session._id)
  if (presence) {
    await ctx.db.patch(presence._id, { lastSeenAt: now })
    return
  }
  await ctx.db.insert('guestSessionPresence', {
    sessionId: session._id,
    billId: session.billId,
    lastSeenAt: now,
  })
}

/** Sessions on the bill that checked in within the TTL (mutations only). */
export async function liveSessionsForBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  now: number,
): Promise<Doc<'guestSessions'>[]> {
  const { live } = await partitionSessionsForBill(ctx, billId, now)
  return live
}

async function partitionSessionsForBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  now: number,
) {
  const sessions = await sessionsForBill(ctx, billId)
  const presence = await ctx.db
    .query('guestSessionPresence')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  const presenceBySession = new Map(presence.map((row) => [row.sessionId, row]))
  const live: Doc<'guestSessions'>[] = []
  const quiet: Doc<'guestSessions'>[] = []
  for (const session of sessions) {
    const row = presenceBySession.get(session._id)
    ;(isLive(session, row, now) ? live : quiet).push(session)
  }
  return { live, quiet }
}

/**
 * A Guest phone acting on a bill through its live session. A live session
 * implies the current share link — rotating the link, finalizing or deleting
 * the bill ends every session — so a phone that has one needs no share token.
 */
export type GuestActor = {
  kind: 'guest'
  session: Doc<'guestSessions'>
  bill: Doc<'bills'>
  /** Seats this phone handles: own seat first, then Covered seats. */
  seatIds: Id<'participants'>[]
}

/** Whoever acts for a seat: the signed-in Host, or a Guest phone holding it. */
export type SeatActor = { kind: 'host'; bill: Doc<'bills'> } | GuestActor

/**
 * The Guest phone behind `sessionToken` on this bill, or null. Reads no
 * clock and no presence, so it is safe in queries: a phone that went quiet is
 * still found until the minute sweep ends its session. Acting for a seat goes
 * through `requireGuest`, which also checks the TTL.
 */
export async function findGuest(
  ctx: QueryCtx | MutationCtx,
  args: { billId: Id<'bills'>; sessionToken: string },
): Promise<GuestActor | null> {
  const session = await ctx.db
    .query('guestSessions')
    .withIndex('by_sessionToken', (q) =>
      q.eq('sessionToken', args.sessionToken),
    )
    .first()
  if (!session || session.billId !== args.billId) return null
  const bill = await ctx.db.get(args.billId)
  if (!bill) return null
  return {
    kind: 'guest',
    session,
    bill,
    seatIds: sessionSeatIds(session) as Id<'participants'>[],
  }
}

/**
 * The Guest phone behind `sessionToken`. With `seatId`, the phone must also
 * hold that seat — its own or a Covered seat.
 */
export async function requireGuest(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    sessionToken: string
    seatId?: Id<'participants'>
  },
): Promise<GuestActor> {
  if (args.seatId !== undefined) {
    const seat = await ctx.db.get(args.seatId)
    if (!seat || seat.billId !== args.billId) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
    }
  }
  const guest = await findGuest(ctx, args)
  if (
    !guest ||
    !(await isGuestSessionLive(ctx, guest.session, Date.now())) ||
    (args.seatId !== undefined && !guest.seatIds.includes(args.seatId))
  ) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.sessionExpired)
  }
  return guest
}

/**
 * Who may act for `seatId`: the Host for any seat on their bill; anyone else —
 * including a signed-in user who is a Guest on a friend's bill — only through a
 * Guest session that holds the seat.
 */
export async function requireSeatActor(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    seatId: Id<'participants'>
    sessionToken?: string
  },
): Promise<SeatActor> {
  const bill = await ctx.db.get(args.billId)
  if (bill && isBillOwner(bill, await getOptionalAuthUserId(ctx))) {
    return { kind: 'host', bill }
  }
  if (!args.sessionToken) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.sessionRequired)
  }
  return await requireGuest(ctx, {
    billId: args.billId,
    sessionToken: args.sessionToken,
    seatId: args.seatId,
  })
}

/** A phone leaves the bill: unsent reservations go with it, sent transfers stay for the Host. */
export async function endGuestSession(
  ctx: MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<void> {
  await onGuestSessionEnded(ctx, session._id)
  const presence = await presenceOf(ctx, session._id)
  if (presence) await ctx.db.delete(presence._id)
  await ctx.db.delete(session._id)
}

export async function sessionsForBill(ctx: MutationCtx, billId: Id<'bills'>) {
  return await ctx.db
    .query('guestSessions')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
}

/** Sign every phone off the bill: the link rotated, or the bill was finalized or deleted. */
export async function endGuestSessionsForBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<void> {
  for (const session of await sessionsForBill(ctx, billId)) {
    await endGuestSession(ctx, session)
  }
}

/**
 * Phones on the bill that went quiet past the TTL leave, freeing their seats.
 * Returns the sessions that are left, all of them live.
 */
export async function endExpiredGuestSessions(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  now: number,
): Promise<Doc<'guestSessions'>[]> {
  const { live, quiet } = await partitionSessionsForBill(ctx, billId, now)
  for (const session of quiet) {
    await endGuestSession(ctx, session)
  }
  return live
}

/** Sessions opened before the presence table existed and not yet backfilled. */
function legacySessions(ctx: MutationCtx) {
  return ctx.db
    .query('guestSessions')
    .withIndex('by_hasPresence', (q) => q.eq('hasPresence', undefined))
}

/**
 * Sign off every phone that went quiet past the TTL, whatever the bill — the
 * only thing that frees a seat on screen, since queries do not read the clock.
 * Works through at most `limit` presence rows; `more` says a full batch is
 * left to the next run.
 *
 * Also checks sessions opened before the presence table existed, through
 * `by_hasPresence`: that range holds only those, so once they have ended or
 * `backfill:guestSessionPresence` has marked them it reads nothing.
 */
export async function endQuietGuestSessions(
  ctx: MutationCtx,
  now: number,
  limit: number,
): Promise<{ ended: number; more: boolean }> {
  const cutoff = now - GUEST_SESSION_TTL_MS
  let ended = 0

  const quiet = await ctx.db
    .query('guestSessionPresence')
    .withIndex('by_lastSeenAt', (q) => q.lte('lastSeenAt', cutoff))
    .take(limit)
  for (const presence of quiet) {
    const session = await ctx.db.get(presence.sessionId)
    if (session) {
      await endGuestSession(ctx, session)
      ended++
    } else {
      await ctx.db.delete(presence._id)
    }
  }
  let more = quiet.length === limit

  const legacy = await legacySessions(ctx).take(limit)
  let endedLegacy = 0
  for (const session of legacy) {
    if (isLive(session, await presenceOf(ctx, session._id), now)) continue
    await endGuestSession(ctx, session)
    endedLegacy++
  }
  ended += endedLegacy
  // Live rows stay behind: only a batch that made progress asks for more.
  more = more || (endedLegacy > 0 && legacy.length === limit)
  return { ended, more }
}

/**
 * Give sessions opened before the presence table existed a presence row (from
 * the time on the session) and mark them, a batch at a time. Afterwards the
 * sweep finds them through presence like any other session. Returns how many
 * it marked; a full batch means more are left.
 */
export async function backfillGuestPresence(
  ctx: MutationCtx,
  limit: number,
): Promise<number> {
  const legacy = await legacySessions(ctx).take(limit)
  for (const session of legacy) {
    if (!(await presenceOf(ctx, session._id))) {
      await ctx.db.insert('guestSessionPresence', {
        sessionId: session._id,
        billId: session.billId,
        lastSeenAt: session.lastSeenAt,
      })
    }
    await ctx.db.patch(session._id, { hasPresence: true })
  }
  return legacy.length
}

/**
 * A seat leaves the bill: the phone whose own seat it was leaves too, and every
 * other phone drops it from its Covered seats.
 */
export async function dropSeatFromGuestSessions(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  participantId: Id<'participants'>,
): Promise<void> {
  for (const session of await sessionsForBill(ctx, billId)) {
    if (session.participantId === participantId) {
      await endGuestSession(ctx, session)
      continue
    }
    const covered = session.coveredParticipantIds ?? []
    if (covered.includes(participantId)) {
      await ctx.db.patch(session._id, {
        coveredParticipantIds: covered.filter((id) => id !== participantId),
      })
    }
  }
}

/**
 * The Host merged seat `fromId` into `intoId`. The phone whose own seat was
 * `fromId` now holds `intoId` (and is told so) — unless `intoId` is the Host
 * seat or another live phone holds or covers it; then it lets go. A phone
 * covering `fromId` covers `intoId` instead, on the same terms, and never
 * when `intoId` is its own seat: otherwise the cover just goes. No phone ever
 * pays for the Host seat.
 */
export async function moveSeatInGuestSessions(
  ctx: MutationCtx,
  bill: Pick<Doc<'bills'>, '_id' | 'hostParticipantId' | 'freedSessions'>,
  fromId: Id<'participants'>,
  intoId: Id<'participants'>,
  now: number,
): Promise<void> {
  const sessions = await sessionsForBill(ctx, bill._id)
  const live = await liveSessionsForBill(ctx, bill._id, now)
  // Who already has `intoId`, apart from the phones that are moving to it.
  let intoTaken =
    intoId === bill.hostParticipantId ||
    live.some(
      (session) =>
        session.participantId !== fromId &&
        sessionSeatIds(session).includes(intoId),
    )

  for (const session of sessions) {
    if (session.participantId !== fromId) continue
    // The Host freed the kept seat from this phone: a merge does not hand it
    // back; the phone lets go.
    if (
      intoTaken ||
      (await freedFromToken(bill, session.sessionToken, now)).seats.has(intoId)
    ) {
      await endGuestSession(ctx, session)
      continue
    }
    intoTaken = true
    await ctx.db.patch(session._id, {
      participantId: intoId,
      coveredParticipantIds: (session.coveredParticipantIds ?? []).filter(
        (id) => id !== intoId,
      ),
    })
  }

  for (const session of sessions) {
    const covered = session.coveredParticipantIds ?? []
    if (session.participantId === fromId || !covered.includes(fromId)) continue
    const next = covered.filter((id) => id !== fromId)
    if (
      !intoTaken &&
      session.participantId !== intoId &&
      !next.includes(intoId) &&
      !(await freedFromToken(bill, session.sessionToken, now)).seats.has(intoId)
    ) {
      intoTaken = true
      next.push(intoId)
    }
    await ctx.db.patch(session._id, { coveredParticipantIds: next })
  }
}
