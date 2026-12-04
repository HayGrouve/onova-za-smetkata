import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { shouldClearHostParticipantId } from '../../shared/host-bill-participant'
import { validateParticipantRename } from '../../shared/participant-schema'
import { dropSeatFromGuestSessions } from './guestSession'
import { onSeatRemoved, onSeatsMerging } from './payRequest'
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

/** Give a seat a new name no other seat on the bill has. */
export async function renameSeat(
  ctx: MutationCtx,
  seat: Doc<'participants'>,
  name: string,
) {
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
  if (validated.name !== seat.name) {
    await ctx.db.patch(seat._id, { name: validated.name })
    await touchBill(ctx, seat.billId)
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

  await dropSeatFromGuestSessions(ctx, bill._id, from._id)
  await ctx.db.delete(from._id)
  await touchBill(ctx, bill._id)
}
