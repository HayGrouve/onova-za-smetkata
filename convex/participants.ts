import { mutation, query } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireAuth, requireBillOwner } from './lib/auth'
import {
  participantNameKey,
  validateParticipantAdd,
} from '../shared/participant-schema'
import { touchBill } from './lib/touchBill'
import {
  endCreatorRights,
  mergeSeats,
  removeSeat,
  renameSeat,
} from './lib/seats'
import { SEAT_MERGE_MESSAGES } from '../shared/guest-flow-messages'
import { nextSortOrder } from '../shared/sort-order'

const RECENT_NAMES_BILL_SCAN_LIMIT = 24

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
      // that predates the field reads its seats. Names Guests typed in
      // themselves stay out: strangers' spellings, jokes and „Иван К.“ do not
      // belong in the Host's own quick-add list.
      const billNames =
        bill.listParticipantNames ??
        (
          await ctx.db
            .query('participants')
            .withIndex('by_billId', (q) => q.eq('billId', bill._id))
            .collect()
        )
          .filter((participant) => !participant.addedByGuest)
          .map((participant) => participant.name)
      const guestAdded = new Set(
        (bill.listGuestAddedNames ?? []).map(participantNameKey),
      )
      for (const name of billNames) {
        const key = participantNameKey(name)
        if (!key || seen.has(key) || guestAdded.has(key)) continue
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

    await removeSeat(ctx, args.participantId, bill)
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
      await removeSeat(ctx, guest._id, bill)
    }

    await touchBill(ctx, args.billId)
    return { removedCount: guests.length }
  },
})

/** The Host renames any seat on the bill; no two seats share a name. */
export const rename = mutation({
  args: { participantId: v.id('participants'), name: v.string() },
  handler: async (ctx, args) => {
    const seat = await ctx.db.get(args.participantId)
    if (!seat) {
      throw new ConvexError('Участникът не е намерен.')
    }
    const bill = await requireBillOwner(ctx, seat.billId)
    assertBillDraft(bill)
    if (await renameSeat(ctx, seat, args.name)) {
      await endCreatorRights(ctx, seat)
    }
  },
})

/**
 * One person, two seats (e.g. the Host wrote „Иван“ and he added „Ванката“):
 * the Host merges `fromId` into `intoId`. The Host seat can take a seat in but
 * never goes away itself.
 */
export const merge = mutation({
  args: {
    fromId: v.id('participants'),
    intoId: v.id('participants'),
  },
  handler: async (ctx, args) => {
    const from = await ctx.db.get(args.fromId)
    const into = await ctx.db.get(args.intoId)
    if (!from || !into || from.billId !== into.billId) {
      throw new ConvexError('Участникът не е намерен.')
    }
    const bill = await requireBillOwner(ctx, from.billId)
    assertBillDraft(bill)
    if (from._id === into._id) {
      throw new ConvexError(SEAT_MERGE_MESSAGES.sameSeat)
    }
    if (from._id === bill.hostParticipantId) {
      throw new ConvexError(SEAT_MERGE_MESSAGES.hostSeatAway)
    }
    if (into._id === bill.hostParticipantId) {
      const payment = await ctx.db
        .query('payments')
        .withIndex('by_participantId', (q) => q.eq('participantId', from._id))
        .first()
      if (payment) {
        throw new ConvexError(SEAT_MERGE_MESSAGES.paidIntoHost(from.name))
      }
    }
    await mergeSeats(ctx, bill, from, into)
  },
})
