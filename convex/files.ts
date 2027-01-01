import { mutation } from './_generated/server'
import { v } from 'convex/values'
import { requireBillOwner, requireHost } from './lib/auth'
import { hostCounterKey } from './lib/hostCounters'
import { assertRateLimit } from './lib/rateLimit'

/** A few bills' worth of receipts (up to 10 photos each) an hour. */
export const UPLOADS_PER_HOST_PER_HOUR = 60

export const generateUploadUrl = mutation({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const host = await requireHost(ctx)
    await requireBillOwner(ctx, args.billId)
    await assertRateLimit(
      ctx,
      hostCounterKey.upload(host),
      UPLOADS_PER_HOST_PER_HOUR,
      60 * 60 * 1000,
    )
    return await ctx.storage.generateUploadUrl()
  },
})
