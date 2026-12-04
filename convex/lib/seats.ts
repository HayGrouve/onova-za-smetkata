import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { shouldClearHostParticipantId } from '../../shared/host-bill-participant'
import { validateParticipantRename } from '../../shared/participant-schema'
import {
  dropSeatFromGuestSessions,
  moveSeatInGuestSessions,
} from './guestSession'
import {
  onSeatRemoved,
  onSeatsMerging,
  seatHasPendingPayRequest,
} from './payRequest'
import { touchBill } from './touchBill'

/** A seat leaves the bill with its Units and payments; phones holding it let go. */
export async function removeSeat(
  ctx: MutationCtx,
  participantId: Id<'participants'>,
  bill: Doc<'bills'>,
) {
  const assignments = await ctx.db
    .query('itemAssignments')
    .withIndex('by_participantId', (q) => q.eq('participantId', participantId))
    .collect()
  for (const a of assignments) await ctx.db.delete(a._id)

  const payments = await ctx.db
    .query('payments')
    .withIndex('by_participantId', (q) => q.eq('participantId', participantId))
    .collect()
  for (const p of payments) {
    await ctx.db.delete(p._id)
  }

  await onSeatRemoved(ctx, bill._id, participantId)
  await dropSeatFromGuestSessions(ctx, bill._id, participantId)
  await ctx.db.delete(participantId)

  if (shouldClearHostParticipantId(participantId, bill.hostParticipantId)) {
    await ctx.db.patch(bill._id, { hostParticipantId: undefined })
  }
}

/**
 * Give a seat a new name no other seat on the bill has. True when the name
 * changed.
 */
export async function renameSeat(
  ctx: MutationCtx,
  seat: Doc<'participants'>,
  name: string,
  /** Applied to the validated name (a Guest's capitals). */
  finish: (validName: string) => string = (validName) => validName,
): Promise<boolean> {
  const others = await ctx.db
    .query('participants')
    .withIndex('by_billId', (q) => q.eq('billId', seat.billId))
    .collect()
  const validated = validateParticipantRename(name, {
    otherNames: others
      .filter((other) => other._id !== seat._id)
      .map((other) => other.name),
  })
  if (!validated.ok) {
    throw new ConvexError(validated.message)
  }
  const finished = finish(validated.name)
  if (finished === seat.name) return false
  await ctx.db.patch(seat._id, { name: finished })
  await touchBill(ctx, seat.billId)
  return true
}

/**
 * The Host took charge of a Self-added seat (renamed it, merged a seat into
 * it): the phone that made it may no longer rename or drop it.
 */
export async function endCreatorRights(
  ctx: MutationCtx,
  seat: Doc<'participants'>,
) {
  if (seat.creatorTokenHash !== undefined) {
    await ctx.db.patch(seat._id, { creatorTokenHash: undefined })
  }
}

/**
 * One person ended up with two seats: `from`'s Units and payments move to
 * `into` and `from` leaves the bill. A Unit both already share keeps `into`
 * once. Refused while a Sent transfer pays for either seat.
 */
export async function mergeSeats(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  from: Doc<'participants'>,
  into: Doc<'participants'>,
) {
  await onSeatsMerging(ctx, bill._id, from._id, into._id)

  const moving = await ctx.db
    .query('itemAssignments')
    .withIndex('by_participantId', (q) => q.eq('participantId', from._id))
    .collect()
  for (const row of moving) {
    const intoAlready = await ctx.db
      .query('itemAssignments')
      .withIndex('by_itemId_participantId_unitIndex', (q) =>
        q
          .eq('itemId', row.itemId)
          .eq('participantId', into._id)
          .eq('unitIndex', row.unitIndex),
      )
      .first()
    if (intoAlready) {
      await ctx.db.delete(row._id)
    } else {
      await ctx.db.patch(row._id, { participantId: into._id })
    }
  }

  const payments = await ctx.db
    .query('payments')
    .withIndex('by_participantId', (q) => q.eq('participantId', from._id))
    .collect()
  for (const payment of payments) {
    await ctx.db.patch(payment._id, { participantId: into._id })
  }

  await moveSeatInGuestSessions(ctx, bill, from._id, into._id, Date.now())
  await endCreatorRights(ctx, into)
  await ctx.db.delete(from._id)
  const seatMerges = [
    ...(bill.seatMerges ?? []),
    { fromId: from._id, fromName: from.name, intoId: into._id },
  ].slice(-SEAT_MERGES_KEPT)
  await ctx.db.patch(bill._id, { seatMerges })
  await touchBill(ctx, bill._id)
}

/** How many recent merges a bill remembers for phones that come back. */
const SEAT_MERGES_KEPT = 20

/**
 * A Self-added seat remembers the phone that made it by a hash of its
 * session token, so the seat list can be shown to every phone without
 * handing out a token.
 */
export async function hashSessionToken(sessionToken: string): Promise<string> {
  const bytes = new TextEncoder().encode(sessionToken)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** The seat holds nothing yet: no Units, payments or pay requests. */
export async function isUntouchedSeat(
  ctx: QueryCtx | MutationCtx,
  seat: Doc<'participants'>,
) {
  const unit = await ctx.db
    .query('itemAssignments')
    .withIndex('by_participantId', (q) => q.eq('participantId', seat._id))
    .first()
  if (unit) return false
  const payment = await ctx.db
    .query('payments')
    .withIndex('by_participantId', (q) => q.eq('participantId', seat._id))
    .first()
  if (payment) return false
  return !(await seatHasPendingPayRequest(ctx, seat.billId, seat._id))
}

/**
 * The phone behind `sessionToken` may fix this seat's name itself: it made
 * the seat, the Host has not taken it over, and it holds nothing yet.
 */
export async function maySeatCreatorRename(
  ctx: QueryCtx | MutationCtx,
  seat: Doc<'participants'>,
  sessionToken: string,
): Promise<boolean> {
  return (
    (await isSeatCreator(seat, sessionToken)) &&
    (await isUntouchedSeat(ctx, seat))
  )
}

/** This session token made this Self-added seat. */
export async function isSeatCreator(
  seat: Doc<'participants'>,
  sessionToken: string,
): Promise<boolean> {
  if (!seat.addedByGuest || !seat.creatorTokenHash) return false
  return seat.creatorTokenHash === (await hashSessionToken(sessionToken))
}
