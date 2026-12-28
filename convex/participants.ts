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
  removeSeats,
  renameSeat,
  seatHasPaymentRows,
} from './lib/seats'
import { keepForUndo, restoreSeat, seatHoldings } from './lib/seatUndo'
import { SEAT_MERGE_MESSAGES } from '../shared/guest-flow-messages'
import { PARTICIPANT_MESSAGES } from '../shared/participant-messages'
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

/** A seat leaves the bill. `undoId` brings it back for a while (`restore`). */
export const remove = mutation({
  args: { participantId: v.id('participants') },
  returns: v.object({ undoId: v.id('removedSeats') }),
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

    const held = await seatHoldings(ctx, participant)
    await removeSeat(ctx, participant, bill)
    await touchBill(ctx, participant.billId)
    return { undoId: await keepForUndo(ctx, participant, held) }
  },
})

/**
 * „Отмени“ after `remove`: the person is back with everything they had, or —
 * when the time is up or the bill changed under it — nothing happens and the
 * Host is told why. Safe to repeat: every call answers with the same seat.
 */
export const restore = mutation({
  args: { undoId: v.id('removedSeats') },
  returns: v.object({ participantId: v.id('participants') }),
  handler: async (ctx, args) => {
    const removed = await ctx.db.get(args.undoId)
    if (!removed) throw new ConvexError(PARTICIPANT_MESSAGES.undoExpired)
    const bill = await requireBillOwner(ctx, removed.billId)
    if (removed.restoredAs) return { participantId: removed.restoredAs }
    assertBillDraft(bill)
    const participantId = await restoreSeat(ctx, bill, removed, Date.now())
    await touchBill(ctx, bill._id)
    return { participantId }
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

    await removeSeats(ctx, guests, bill)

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
    // Money on the Host seat is not „collected“, and the Host never sends
    // money for others or gets it back: any payment row naming `from` stops it.
    if (
      into._id === bill.hostParticipantId &&
      (await seatHasPaymentRows(ctx, from))
    ) {
      throw new ConvexError(SEAT_MERGE_MESSAGES.paidIntoHost(from.name))
    }
    await mergeSeats(ctx, bill, from, into)
  },
})
