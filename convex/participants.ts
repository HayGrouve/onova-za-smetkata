import { mutation, query } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireAuth, requireBillOwner } from './lib/auth'
import {
  participantNameKey,
  validateParticipantAdd,
} from '../shared/participant-schema'
import { touchBill } from './lib/touchBill'
import { PAYMENT_MESSAGES } from '../shared/payment-messages'
import { PARTICIPANT_MESSAGES } from '../shared/participant-messages'
import { dropSeatFromGuestSessions } from './lib/guestSession'
import { onSeatRemoved } from './lib/payRequest'
import { nextSortOrder } from '../shared/sort-order'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'

const RECENT_NAMES_BILL_SCAN_LIMIT = 24

/**
 * A seat with money still counted on the bill cannot be removed: its own
 * payments net of refunds, or money it sent for other seats net of what came
 * back to it. The Host undoes the payment or gives the money back first.
 * `othersToo`: the seats being removed together, whose money on each other
 * does not count (removing every Guest).
 */
function assertSeatHoldsNoMoney(
  participant: Doc<'participants'>,
  billPayments: readonly Doc<'payments'>[],
  othersToo: ReadonlySet<string> = new Set(),
) {
  let own = 0
  let sent = 0
  for (const p of billPayments) {
    if (p.participantId === participant._id) {
      own += p.amountCents
      continue
    }
    if (othersToo.has(p.participantId)) continue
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

async function billPaymentsOf(ctx: MutationCtx, billId: Id<'bills'>) {
  return await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
}

/**
 * Payment rows naming a leaving seat. assertSeatHoldsNoMoney ran first, so
 * they cancel out (paid and given back) and can go with the seats.
 */
async function deletePaymentsNaming(
  ctx: MutationCtx,
  billPayments: readonly Doc<'payments'>[],
  leaving: ReadonlySet<string>,
) {
  for (const p of billPayments) {
    if (
      leaving.has(p.participantId) ||
      (p.paidByParticipantId !== undefined &&
        leaving.has(p.paidByParticipantId)) ||
      (p.refundToParticipantId !== undefined &&
        leaving.has(p.refundToParticipantId))
    ) {
      await ctx.db.delete(p._id)
    }
  }
}

async function deleteParticipantWithRelations(
  ctx: MutationCtx,
  participantId: Id<'participants'>,
  bill: Doc<'bills'>,
) {
  const assignments = await ctx.db
    .query('itemAssignments')
    .withIndex('by_participantId', (q) => q.eq('participantId', participantId))
    .collect()
  for (const a of assignments) await ctx.db.delete(a._id)

  await onSeatRemoved(ctx, bill._id, participantId)
  await dropSeatFromGuestSessions(ctx, bill._id, participantId)
  await ctx.db.delete(participantId)
}

export const listRecentNames = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const max = args.limit ?? 12
    const bills = await ctx.db
      .query('bills')
      .withIndex('by_ownerId_updatedAt', (q) => q.eq('ownerId', userId))
      .order('desc')
      .take(RECENT_NAMES_BILL_SCAN_LIMIT)
    const seen = new Set<string>()
    const names: string[] = []
    for (const bill of bills) {
      // `touchBill` keeps the names on the bill, in seat order; only a bill
      // that predates the field reads its seats.
      const billNames =
        bill.listParticipantNames ??
        (
          await ctx.db
            .query('participants')
            .withIndex('by_billId', (q) => q.eq('billId', bill._id))
            .collect()
        ).map((participant) => participant.name)
      for (const name of billNames) {
        const key = participantNameKey(name)
        if (!key || seen.has(key)) continue
        seen.add(key)
        names.push(name.trim())
        if (names.length >= max) return names
      }
    }
    return names
  },
})

export const add = mutation({
  args: { billId: v.id('bills'), name: v.string() },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)

    const existing = await ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()

    const validated = validateParticipantAdd(
      { name: args.name },
      {
        existingNames: existing.map((participant) => participant.name),
        participantCount: existing.length,
      },
    )
    if (!validated.ok) {
      throw new ConvexError(validated.message)
    }

    const id = await ctx.db.insert('participants', {
      billId: args.billId,
      name: validated.name,
      sortOrder: nextSortOrder(existing),
    })
    await touchBill(ctx, args.billId)
    return id
  },
})

export const remove = mutation({
  args: { participantId: v.id('participants') },
  handler: async (ctx, args) => {
    const participant = await ctx.db.get(args.participantId)
    if (!participant) {
      throw new ConvexError('Участникът не е намерен.')
    }

    const bill = await requireBillOwner(ctx, participant.billId)
    assertBillDraft(bill)
    // The Host seat stays: a bill without it has nobody to own the tip of
    // unpriced food or the free Units once every Guest paid.
    if (participant._id === bill.hostParticipantId) {
      throw new ConvexError(PARTICIPANT_MESSAGES.hostSeatStays)
    }

    const billPayments = await billPaymentsOf(ctx, bill._id)
    assertSeatHoldsNoMoney(participant, billPayments)
    await deletePaymentsNaming(ctx, billPayments, new Set([participant._id]))
    await deleteParticipantWithRelations(ctx, args.participantId, bill)
    await touchBill(ctx, participant.billId)
  },
})

export const removeAllGuests = mutation({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)

    const participants = await ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()

    const guests = participants.filter(
      (participant) => participant._id !== bill.hostParticipantId,
    )
    if (guests.length === 0) {
      throw new ConvexError('Няма гости за премахване.')
    }

    const leaving = new Set<string>(guests.map((guest) => guest._id))
    const billPayments = await billPaymentsOf(ctx, bill._id)
    for (const guest of guests) {
      assertSeatHoldsNoMoney(guest, billPayments, leaving)
    }
    await deletePaymentsNaming(ctx, billPayments, leaving)
    for (const guest of guests) {
      await deleteParticipantWithRelations(ctx, guest._id, bill)
    }

    await touchBill(ctx, args.billId)
    return { removedCount: guests.length }
  },
})
