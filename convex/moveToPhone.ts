import { ConvexError, v } from 'convex/values'
import { mutation, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import type { Doc } from './_generated/dataModel'
import { requireAuth, requireBillOwner } from './lib/auth'
import { isBillOwner } from './lib/bill_ownership'
import { loadBillRelations } from './lib/billListSummary'
import type { BillRelations } from './lib/billListSummary'
import { deleteBillWithRelations } from './lib/deleteBill'
import { hostCounterKey } from './lib/hostCounters'
import { decrementUsageCount, formatUsageMonthKey } from './lib/hostTier'
import { movedContentKey } from '../shared/quick-bill-from-bill'

/**
 * „Без линк, подаваме си телефона“: the draft went on as a Бърза сметка on
 * the Host's phone. The phone writes it down first and then asks here for the
 * draft to go, so a crash in between leaves two copies, never none.
 */

/** Nobody came by the link yet and no money is written down. */
async function stillOnlyTheHosts(
  ctx: QueryCtx,
  bill: Doc<'bills'>,
  relations: BillRelations,
): Promise<boolean> {
  if (bill.status !== 'draft') return false
  if (relations.payments.length > 0) return false
  if (relations.participants.some((p) => p.addedByGuest)) return false
  const [session, request, intent] = await Promise.all([
    ctx.db
      .query('guestSessions')
      .withIndex('by_billId', (q) => q.eq('billId', bill._id))
      .first(),
    ctx.db
      .query('combinedPaymentRequests')
      .withIndex('by_billId_status', (q) => q.eq('billId', bill._id))
      .first(),
    ctx.db
      .query('payIntents')
      .withIndex('by_billId_intentId', (q) => q.eq('billId', bill._id))
      .first(),
  ])
  return !session && !request && !intent
}

/** Whether „Без линк“ is offered: the rule `finish` holds to. */
export const possible = query({
  args: { billId: v.id('bills') },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    return await stillOnlyTheHosts(
      ctx,
      bill,
      await loadBillRelations(ctx, bill._id),
    )
  },
})

/**
 * Delete the draft the phone has written down, photos included, and give the
 * month's bill back (its scans stay counted). `content` is what the phone
 * copied (`movedContentKey`): a draft that changed since stays. Asked again
 * once it is gone, it says so and gives nothing back twice.
 */
export const finish = mutation({
  args: { billId: v.id('bills'), content: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({
      ok: v.literal(false),
      reason: v.union(v.literal('joined'), v.literal('changed')),
    }),
  ),
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const bill = await ctx.db.get(args.billId)
    if (!bill) return { ok: true as const }
    if (!isBillOwner(bill, userId)) {
      throw new ConvexError('Сметката не е намерена.')
    }
    const relations = await loadBillRelations(ctx, bill._id)
    if (!(await stillOnlyTheHosts(ctx, bill, relations))) {
      return { ok: false as const, reason: 'joined' as const }
    }
    if (movedContentKey({ bill, ...relations }) !== args.content) {
      return { ok: false as const, reason: 'changed' as const }
    }
    const owner = await ctx.db.get(bill.ownerId)
    await deleteBillWithRelations(ctx, bill)
    if (owner) {
      await decrementUsageCount(
        ctx,
        hostCounterKey.usage(
          owner,
          'bills',
          formatUsageMonthKey(bill.createdAt),
        ),
      )
    }
    return { ok: true as const }
  },
})
