import { v } from 'convex/values'
import { internalMutation, internalQuery, query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { ecbRatesValidator } from './schema'
import { getOptionalAuthUserId } from './lib/auth'

/**
 * The ECB's daily euro rates, one row, for receipts in another currency.
 * Fetched when such a receipt is read (`lib/receiptRate.ts`), never on a timer.
 */
async function storedRates(ctx: QueryCtx) {
  return await ctx.db.query('exchangeRates').first()
}

/** For the Host correcting a receipt's currency. */
export const latest = query({
  args: {},
  returns: v.union(v.null(), v.object(ecbRatesValidator.fields)),
  handler: async (ctx) => {
    if (!(await getOptionalAuthUserId(ctx))) return null
    const row = await storedRates(ctx)
    return row ? { date: row.date, rates: row.rates } : null
  },
})

export const getInternal = internalQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ ...ecbRatesValidator.fields, fetchedAt: v.number() }),
  ),
  handler: async (ctx) => {
    const row = await storedRates(ctx)
    return row
      ? { date: row.date, rates: row.rates, fetchedAt: row.fetchedAt }
      : null
  },
})

export const store = internalMutation({
  args: ecbRatesValidator.fields,
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await storedRates(ctx)
    const next = { ...args, fetchedAt: Date.now() }
    if (row) await ctx.db.replace(row._id, next)
    else await ctx.db.insert('exchangeRates', next)
    return null
  },
})
