import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

/** The Host's Акаунт id (Clerk subject). */
type HostAkaunt = Pick<Doc<'users'>, 'clerkSubject'>

/**
 * Keys of the counters kept per Host in `rateLimitBuckets`. They belong to the
 * Акаунт, not to its `users` row: Изтрий данните gives the same person a new
 * row at once, and the limits must go on from where they were. The cleanup
 * cron drops them when they no longer matter (2 months at most).
 */
export const hostCounterKey = {
  upload: (host: HostAkaunt) => `upload:${host.clerkSubject}`,
  quickUpload: (host: HostAkaunt) => `upload:quick:${host.clerkSubject}`,
  newBill: (host: HostAkaunt) => `bill:new:${host.clerkSubject}`,
  ocr: (host: HostAkaunt) => `ocr:user:${host.clerkSubject}`,
  rates: (host: HostAkaunt) => `rates:${host.clerkSubject}`,
  checkout: (host: HostAkaunt) => `checkout:${host.clerkSubject}`,
  checkoutSync: (host: HostAkaunt) => `checkout-sync:${host.clerkSubject}`,
  /** Monthly usage, which the Free tier's quotas read. */
  usage: (host: HostAkaunt, kind: 'bills' | 'ocr', monthKey: string) =>
    `${usagePrefix(host)}${kind}:${monthKey}`,
  /** Receipt scans of one day (UTC, yyyy-mm-dd). */
  ocrDay: (host: HostAkaunt, dayKey: string) =>
    `${usagePrefix(host)}ocr-day:${dayKey}`,
}

function usagePrefix(host: HostAkaunt): string {
  return `usage:${host.clerkSubject}:`
}

/** The whole Акаунт is gone, and its id never comes back: drop its counters. */
export async function deleteHostCounters(
  ctx: MutationCtx,
  host: HostAkaunt,
): Promise<void> {
  const usage = await ctx.db
    .query('rateLimitBuckets')
    .withIndex('by_key', (q) =>
      q.gte('key', usagePrefix(host)).lt('key', `${usagePrefix(host)}￿`),
    )
    .collect()
  for (const counter of usage) await ctx.db.delete(counter._id)

  for (const key of [
    hostCounterKey.upload(host),
    hostCounterKey.quickUpload(host),
    hostCounterKey.newBill(host),
    hostCounterKey.ocr(host),
    hostCounterKey.rates(host),
    hostCounterKey.checkout(host),
    hostCounterKey.checkoutSync(host),
  ]) {
    const bucket = await ctx.db
      .query('rateLimitBuckets')
      .withIndex('by_key', (q) => q.eq('key', key))
      .first()
    if (bucket) await ctx.db.delete(bucket._id)
  }
}
