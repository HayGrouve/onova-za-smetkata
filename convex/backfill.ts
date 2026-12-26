import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { computeBillListSummary } from './lib/billListSummary'
import { backfillGuestPresence } from './lib/guestSession'
import { createShareToken } from './lib/shareToken'
import { loadWaitingSeats } from './lib/waitingSeats'

const BILL_SUMMARY_BATCH_SIZE = 50

/**
 * Recomputes every `bills.list*` summary field (list + home collection), one
 * batch per run: all bills at once pass Convex's per-transaction limit on
 * index ranges at about 700. Reschedules itself until every bill is done;
 * `patched` counts this run's batch only. Idempotent. The cursor follows
 * creation time, which a patch does not change, so no bill repeats or is missed.
 * Run after deploying a change to those fields: npx convex run backfill:refreshBillListSummaries
 */
export const refreshBillListSummaries = internalMutation({
  args: {
    /** Set by the follow-up runs; leave it out to start from the first bill. */
    cursor: v.optional(v.string()),
  },
  returns: v.object({ patched: v.number() }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query('bills').paginate({
      numItems: BILL_SUMMARY_BATCH_SIZE,
      cursor: args.cursor ?? null,
    })
    let patched = 0
    for (const bill of page.page) {
      const summary = await computeBillListSummary(ctx, bill._id)
      if (!summary) continue
      await ctx.db.patch(bill._id, {
        ...summary,
        listWaitingSeats: await loadWaitingSeats(ctx, bill._id),
      })
      patched++
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.backfill.refreshBillListSummaries,
        { cursor: page.continueCursor },
      )
    }
    return { patched }
  },
})

/** Run once after Area E assignment index: npx convex run backfill:dedupeAssignments */
export const dedupeAssignments = internalMutation({
  args: {},
  handler: async (ctx) => {
    const assignments = await ctx.db.query('itemAssignments').collect()
    const seen = new Map<string, Id<'itemAssignments'>>()
    let removed = 0

    for (const assignment of assignments) {
      const key = `${assignment.itemId}:${assignment.participantId}:${assignment.unitIndex}`
      const existingId = seen.get(key)
      if (existingId) {
        await ctx.db.delete(assignment._id)
        removed++
        continue
      }
      seen.set(key, assignment._id)
    }

    return { removed }
  },
})

/** Run once after adding billId to itemAssignments: npx convex run backfill:assignmentBillIds */
export const assignmentBillIds = internalMutation({
  args: {},
  handler: async (ctx) => {
    const assignments = await ctx.db.query('itemAssignments').collect()
    let patched = 0
    for (const assignment of assignments) {
      const record = assignment as typeof assignment & { billId?: unknown }
      if (record.billId) continue
      const item = await ctx.db.get(assignment.itemId)
      if (!item) continue
      await ctx.db.patch(assignment._id, { billId: item.billId })
      patched++
    }
    return { patched }
  },
})

/** Run once after adding shareToken: npx convex run backfill:shareTokens */
export const shareTokens = internalMutation({
  args: {},
  handler: async (ctx) => {
    const bills = await ctx.db.query('bills').collect()
    let patched = 0
    for (const bill of bills) {
      if (bill.shareToken) continue
      await ctx.db.patch(bill._id, { shareToken: createShareToken() })
      patched++
    }
    return { patched }
  },
})

const GUEST_PRESENCE_BATCH_SIZE = 100

/**
 * After deploying `guestSessionPresence`: gives sessions opened before it a
 * presence row (from the time on the session) and marks them, so the minute
 * sweep stops reading them as legacy rows. Idempotent; reschedules itself
 * until every session is marked.
 * Run once per environment: npx convex run backfill:guestSessionPresence
 */
export const guestSessionPresence = internalMutation({
  args: {},
  returns: v.object({ marked: v.number() }),
  handler: async (ctx) => {
    const marked = await backfillGuestPresence(ctx, GUEST_PRESENCE_BATCH_SIZE)
    if (marked === GUEST_PRESENCE_BATCH_SIZE) {
      await ctx.scheduler.runAfter(
        0,
        internal.backfill.guestSessionPresence,
        {},
      )
    }
    return { marked }
  },
})
