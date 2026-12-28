import { v } from 'convex/values'
import { internal } from './_generated/api'
import { action, internalMutation, internalQuery } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { ecbRatesValidator } from './schema'
import { requireHost } from './lib/auth'
import { hostCounterKey } from './lib/hostCounters'
import { assertRateLimit } from './lib/rateLimit'
import { usableEcbRates } from './lib/receiptRate'
import type { EcbRates } from '../shared/receipt-currency'

/**
 * The ECB's daily euro rates, one row, for receipts in another currency.
 * Fetched when one is read or its currency picked by hand (`lib/receiptRate.ts`),
 * never on a timer.
 */
async function storedRates(ctx: QueryCtx) {
  return await ctx.db.query('exchangeRates').first()
}

/**
 * For the Host picking a receipt's currency: the same list, as old at most,
 * as a read uses. Null when there is none: they type the rate.
 */
export const forHost = action({
  args: {},
  returns: v.union(v.null(), v.object(ecbRatesValidator.fields)),
  handler: async (ctx): Promise<EcbRates | null> => {
    await ctx.runMutation(internal.exchangeRates.countAsk, {})
    return await usableEcbRates(ctx)
  },
})

export const countAsk = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const host = await requireHost(ctx)
    await assertRateLimit(ctx, hostCounterKey.rates(host), 60, 60 * 60 * 1000)
    return null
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
