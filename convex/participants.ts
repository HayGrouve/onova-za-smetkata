import { mutation, query } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireAuth, requireBillOwner } from './lib/auth'
import {
  participantNameKey,
  validateParticipantAdd,
} from '../shared/participant-schema'
import { touchBill } from './lib/touchBill'
import { dropSeatFromGuestSessions } from './lib/guestSession'
import { onSeatRemoved } from './lib/payRequest'
import { shouldClearHostParticipantId } from '../shared/host-bill-participant'
import { nextSortOrder } from '../shared/sort-order'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'

const RECENT_NAMES_BILL_SCAN_LIMIT = 24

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

  const payments = await ctx.db
    .query('payments')
    .withIndex('by_participantId', (q) => q.eq('participantId', participantId))
    .collect()
  for (const p of payments) {
    await ctx.db.delete(p._id)
  }
  // Money this seat sent for others, or got back, stays on those seats as
  // the seat's own: no Slip may name someone who is no longer on the bill.
  const billPayments = await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', bill._id))
    .collect()
  for (const p of billPayments) {
    if (
      p.paidByParticipantId === participantId ||
      p.refundToParticipantId === participantId
    ) {
      await ctx.db.patch(p._id, {
        ...(p.paidByParticipantId === participantId
          ? { paidByParticipantId: undefined }
          : {}),
        ...(p.refundToParticipantId === participantId
          ? { refundToParticipantId: p.participantId }
          : {}),
      })
    }
  }

  await onSeatRemoved(ctx, bill._id, participantId)
  await dropSeatFromGuestSessions(ctx, bill._id, participantId)
  await ctx.db.delete(participantId)

  if (shouldClearHostParticipantId(participantId, bill.hostParticipantId)) {
    await ctx.db.patch(bill._id, { hostParticipantId: undefined })
  }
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

    for (const guest of guests) {
      await deleteParticipantWithRelations(ctx, guest._id, bill)
    }

    await touchBill(ctx, args.billId)
    return { removedCount: guests.length }
  },
})
