import { mutation, query } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { requireAuth } from './lib/auth'
import { assertShareToken } from './lib/guestAccess'
import { parsePaymentSettingsInput } from '../shared/payment-settings-schema'

export const get = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx)
    const row = await ctx.db
      .query('paymentSettings')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .unique()
    return {
      revolutUsername: row?.revolutUsername,
      iban: row?.iban,
      recipientName: row?.recipientName,
    }
  },
})

/**
 * The Host's Revolut, IBAN and recipient name for the Pay step, while there is something to
 * pay: a closed bill has only paid Shares (`assertBillCanFinalize`), so its
 * link no longer shows them. Empty rather than an error, so a page that was
 * open when the bill closed goes on working.
 */
export const getForGuest = query({
  args: {
    billId: v.id('bills'),
    shareToken: v.string(),
  },
  handler: async (ctx, args) => {
    const bill = await assertShareToken(ctx, args.billId, args.shareToken)
    if (bill.status === 'final') {
      return {
        revolutUsername: undefined,
        iban: undefined,
        recipientName: undefined,
      }
    }

    const row = await ctx.db
      .query('paymentSettings')
      .withIndex('by_userId', (q) => q.eq('userId', bill.ownerId))
      .unique()

    return {
      revolutUsername: row?.revolutUsername,
      iban: row?.iban,
      // It is what a bank transfer asks for: with no IBAN nobody needs it.
      recipientName: row?.iban ? row.recipientName : undefined,
    }
  },
})

export const save = mutation({
  args: {
    revolutUsername: v.optional(v.string()),
    iban: v.optional(v.string()),
    /** Empty clears it; absent (an older page) keeps what is saved. */
    recipientName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)

    const parsed = parsePaymentSettingsInput({
      revolutUsername: args.revolutUsername ?? '',
      iban: args.iban ?? '',
      recipientName: args.recipientName,
    })
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]
      throw new ConvexError(firstIssue.message)
    }

    const data = {
      revolutUsername: parsed.data.revolutUsername,
      iban: parsed.data.iban,
      ...(parsed.data.recipientName === undefined
        ? {}
        : { recipientName: parsed.data.recipientName || undefined }),
      updatedAt: Date.now(),
    }

    const existing = await ctx.db
      .query('paymentSettings')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .unique()

    if (existing) {
      await ctx.db.patch(existing._id, data)
    } else {
      await ctx.db.insert('paymentSettings', { userId, ...data })
    }
  },
})
