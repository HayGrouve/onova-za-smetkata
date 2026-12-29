import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { PAYMENT_MESSAGES } from '../../shared/payment-messages'
import { SEAT_MERGE_MESSAGES } from '../../shared/guest-flow-messages'
import {
  mergeMovesOthersMoney,
  remapPaymentForMerge,
} from '../../shared/seat-merge-money'
import { billContextOf } from '../../shared/bill-calculation-snapshot'
import { loadBillRelations } from './billListSummary'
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
import { forgetFreedSeats, rememberMerge } from './seatHandoff'
import { hashSessionToken } from './sessionTokenHash'
import { touchBill } from './touchBill'

/**
 * A seat with money still counted on the bill cannot be removed: its own
 * payments net of refunds, or money it sent for other seats net of what came
 * back to it. The Host undoes the payment or gives the money back first.
 */
function assertSeatHoldsNoMoney(
  participant: Doc<'participants'>,
  billPayments: readonly Doc<'payments'>[],
) {
  let own = 0
  let sent = 0
  for (const p of billPayments) {
    if (p.participantId === participant._id) {
      own += p.amountCents
      continue
    }
    if (p.paidByParticipantId === participant._id) sent += p.amountCents
    if (p.refundToParticipantId === participant._id) sent += p.amountCents
  }
  if (own !== 0) {
    throw new ConvexError(PAYMENT_MESSAGES.seatHasPayments(participant.name))
  }
  if (sent !== 0) {
    throw new ConvexError(PAYMENT_MESSAGES.seatPaidForOthers(participant.name))
  }
}

export async function billPaymentsOf(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
) {
  return await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
}

/** A payment row names the seat: on it, sent by it, or given back to it. */
export function namesSeat(payment: Doc<'payments'>, seatId: string) {
  return (
    payment.participantId === seatId ||
    payment.paidByParticipantId === seatId ||
    payment.refundToParticipantId === seatId
  )
}

/**
 * Seats leave the bill with their Units; phones holding them let go. Refused
 * while any of them holds money still counted (checked for all of them before
 * anything goes); the payment rows naming them cancel out, so they go too.
 */
export async function removeSeats(
  ctx: MutationCtx,
  seats: readonly Doc<'participants'>[],
  bill: Doc<'bills'>,
) {
  const billPayments = await billPaymentsOf(ctx, bill._id)
  for (const seat of seats) assertSeatHoldsNoMoney(seat, billPayments)
  const leaving = new Set<string>(seats.map((seat) => seat._id))
  for (const p of billPayments) {
    if ([...leaving].some((seatId) => namesSeat(p, seatId))) {
      await ctx.db.delete(p._id)
    }
  }

  for (const seat of seats) {
    const assignments = await ctx.db
      .query('itemAssignments')
      .withIndex('by_participantId', (q) => q.eq('participantId', seat._id))
      .collect()
    for (const a of assignments) await ctx.db.delete(a._id)

    await onSeatRemoved(ctx, bill._id, seat._id)
    await dropSeatFromGuestSessions(ctx, bill._id, seat._id)
    await ctx.db.delete(seat._id)
  }
}

/** One seat leaves the bill: see `removeSeats`. */
export async function removeSeat(
  ctx: MutationCtx,
  seat: Doc<'participants'>,
  bill: Doc<'bills'>,
) {
  await removeSeats(ctx, [seat], bill)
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
 * once. Refused while a Sent transfer pays for either seat, and while
 * pooling the two seats' money would change anyone else's money: another
 * sender's give-back or another seat's settlement (`mergeMovesOthersMoney`).
 * It checks money, not Shares: a third seat on a Unit both shared owes more
 * afterwards, and that is allowed.
 */
export async function mergeSeats(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  from: Doc<'participants'>,
  into: Doc<'participants'>,
) {
  await onSeatsMerging(ctx, bill._id, from._id, into._id)
  const relations = await loadBillRelations(ctx, bill._id)
  const moved = mergeMovesOthersMoney(
    relations,
    billContextOf(bill),
    from._id,
    into._id,
  )
  if (moved !== null) {
    const sender = relations.participants.find((p) => p._id === moved)
    throw new ConvexError(
      SEAT_MERGE_MESSAGES.movesOthersMoney(sender?.name ?? ''),
    )
  }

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

  // Every row naming `from` names `into` now (`remapPaymentForMerge`).
  for (const payment of relations.payments) {
    if (!namesSeat(payment, from._id)) continue
    await ctx.db.patch(
      payment._id,
      remapPaymentForMerge(payment, from._id, into._id),
    )
  }

  await forgetFreedSeats(ctx, bill, [from._id, into._id])
  await moveSeatInGuestSessions(ctx, bill, from._id, into._id, Date.now())
  await endCreatorRights(ctx, into)
  await ctx.db.delete(from._id)
  await rememberMerge(ctx, bill, {
    fromId: from._id,
    fromName: from.name,
    intoId: into._id,
  })
  await touchBill(ctx, bill._id)
}

/** Some payment row names the seat (on it, sent by it, or given back to it). */
export async function seatHasPaymentRows(
  ctx: QueryCtx | MutationCtx,
  seat: Doc<'participants'>,
) {
  const payments = await billPaymentsOf(ctx, seat.billId)
  return payments.some((payment) => namesSeat(payment, seat._id))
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
  if (await seatHasPaymentRows(ctx, seat)) return false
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
