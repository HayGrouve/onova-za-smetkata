import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, mutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import { requireAuth } from './lib/auth'
import { deleteBillWithRelations } from './lib/deleteBill'
import { noteAkauntDeleted } from './lib/deletedAkaunt'
import { deleteHostCounters } from './lib/hostCounters'
import { deleteStoredPhoto } from './lib/receiptStorage'

/** Cleanup drops quick scans after 24 h, every 6 h; nothing older can remain. */
const QUICK_SCAN_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000

/**
 * A Host deleted their Clerk account (verified `user.deleted` webhook).
 * Records the delivery once and starts erasing the Host's data. Returns false
 * for a repeated delivery.
 */
export const recordUserDeleted = internalMutation({
  args: { eventId: v.string(), clerkSubject: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const seen = await ctx.db
      .query('processedWebhookEvents')
      .withIndex('by_eventId', (q) => q.eq('eventId', args.eventId))
      .first()
    if (seen) return false

    await ctx.db.insert('processedWebhookEvents', {
      eventId: args.eventId,
      processedAt: Date.now(),
    })
    const user = await ctx.db
      .query('users')
      .withIndex('by_clerkSubject', (q) =>
        q.eq('clerkSubject', args.clerkSubject),
      )
      .unique()
    if (user) await startErasingHost(ctx, user)
    // The Акаунт is gone and its id never comes back, so its limits go too.
    await deleteHostCounters(ctx, { clerkSubject: args.clerkSubject })
    await noteAkauntDeleted(ctx, args.clerkSubject)
    return true
  },
})

/**
 * Изтрий данните: the signed in Host wipes everything Сметката holds about
 * them, except the counters behind the limits (`hostCounterKey`), which run
 * out by themselves. The Акаунт stays and they stay signed in. The `users`
 * row is swapped at once for a fresh one (a brand new Host) whose bills the
 * eraser never touches; the rest is erased in the background. In one step,
 * because the open page's live queries fail for a Host without a row.
 */
export const deleteMyData = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const userId = await requireAuth(ctx)
    const user = await ctx.db.get(userId)
    if (user) await startErasingHost(ctx, user)
    await requireAuth(ctx)
    return null
  },
})

/**
 * Starts erasing one Host by `users` id. Kept by this name as the cutover
 * runbook's fallback (`npx convex run accountDeletion:deleteHostData`). When
 * the row is already gone, erases whatever is left under that id.
 */
export const deleteHostData = internalMutation({
  args: { userId: v.id('users') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId)
    if (user) {
      await startErasingHost(ctx, user)
      await deleteHostCounters(ctx, user)
    } else {
      await ctx.scheduler.runAfter(0, internal.accountDeletion.eraseHostData, {
        userId: args.userId,
      })
    }
    return null
  },
})

/**
 * The one way a Host is erased (Изтрий данните and `user.deleted`): note the
 * Stripe customer, delete the `users` row now, erase the rest in the
 * background. The Host's current counters are the callers' to drop, and only when the
 * whole Акаунт is gone: while it lives, its limits do too.
 */
async function startErasingHost(ctx: MutationCtx, user: Doc<'users'>) {
  await ctx.db.delete(user._id)
  // Counters once had this row's id in their keys; no limit reads those now.
  await deleteHostCounters(ctx, { clerkSubject: user._id })
  await ctx.scheduler.runAfter(0, internal.accountDeletion.eraseHostData, {
    userId: user._id,
    ...(user.stripeCustomerId
      ? { stripeCustomerId: user.stripeCustomerId }
      : {}),
  })
}

/**
 * Erases what a deleted `users` row left behind: a bill (with its seats,
 * lines, payments, Guest sessions and receipt photo) per run so a big archive
 * stays inside transaction limits, then the Host's own rows, then ends
 * whatever the noted Stripe customer still pays for (at once, no refund).
 * Reschedules itself until done. Needs no `users` row.
 */
export const eraseHostData = internalMutation({
  args: {
    userId: v.id('users'),
    stripeCustomerId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const bill = await ctx.db
      .query('bills')
      .withIndex('by_ownerId_updatedAt', (q) => q.eq('ownerId', args.userId))
      .first()
    if (bill) {
      await deleteBillWithRelations(ctx, bill)
      await ctx.scheduler.runAfter(
        0,
        internal.accountDeletion.eraseHostData,
        args,
      )
      return null
    }

    await deleteHostRows(ctx, args.userId)

    // Stop charging a Host who no longer exists. The webhook that follows
    // finds no user for the customer and is ignored.
    if (args.stripeCustomerId) {
      await ctx.scheduler.runAfter(
        0,
        internal.billingStripe.endCustomerBilling,
        { customerId: args.stripeCustomerId },
      )
    }
    return null
  },
})

async function deleteHostRows(ctx: MutationCtx, userId: Id<'users'>) {
  for (const table of [
    'paymentSettings',
    'friendGroups',
    'hostOnboarding',
  ] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .collect()
    for (const row of rows) await ctx.db.delete(row._id)
  }

  const recentQuickScans = await ctx.db
    .query('quickScans')
    .withIndex('by_createdAt', (q) =>
      q.gte('createdAt', Date.now() - QUICK_SCAN_MAX_AGE_MS),
    )
    .collect()
  for (const scan of recentQuickScans) {
    if (scan.ownerId !== userId) continue
    if (scan.storageId) await deleteStoredPhoto(ctx, scan.storageId)
    await ctx.db.delete(scan._id)
  }
}
