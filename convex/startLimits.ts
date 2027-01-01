import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import { query } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { getOptionalAuthUserId } from './lib/auth'
import {
  BILLS_HOUR_LIMIT_MESSAGE,
  billsPerHostPerHour,
  findUntouchedDraft,
} from './lib/createBill'
import { hostCounterKey } from './lib/hostCounters'
import {
  formatUsageMonthKey,
  getEntitledTier,
  getMonthlyBillLimit,
  getMonthlyOcrLimit,
  getUsageCount,
} from './lib/hostTier'
import {
  dayKey,
  HOST_OCR_DAY_LIMIT_MESSAGE,
  OCR_DAY_LIMIT_MESSAGE,
  OCR_SCANS_PER_DAY,
  OCR_SCANS_PER_HOST_PER_DAY,
  OCR_SCANS_PER_HOST_PER_HOUR,
  ocrDayKey,
} from './lib/ocrStart'
import { UPLOADS_PER_HOST_PER_HOUR } from './files'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import { SUBSCRIPTION_MESSAGES } from '../shared/subscription-messages'

const HOUR_MS = 3_600_000

const limitValidator = v.object({
  /** Set for a monthly quota: the paywall says it, not a toast. */
  quota: v.union(v.null(), v.literal('QUOTA_BILLS'), v.literal('QUOTA_OCR')),
  message: v.string(),
  /** When it frees up. A query has no clock to trust, so the phone checks. */
  until: v.number(),
})
type Limit = Infer<typeof limitValidator>

/** The hourly window of `key`, when it is used up (as `assertRateLimit`). */
async function usedUpHour(
  ctx: QueryCtx,
  key: string,
  max: number,
  message: string = GUEST_FLOW_MESSAGES.tooManyRequests,
): Promise<Limit[]> {
  const bucket = await ctx.db
    .query('rateLimitBuckets')
    .withIndex('by_key', (q) => q.eq('key', key))
    .first()
  return bucket && bucket.count >= max
    ? [{ quota: null, message, until: bucket.windowStart + HOUR_MS }]
    : []
}

/**
 * The limits the Host has used up, in the order the server would refuse at:
 * for a new bill, and for reading a receipt on it. Home asks before the
 * camera opens, so nobody takes a photo for nothing. The mutations still
 * decide.
 */
export const get = query({
  args: {},
  returns: v.object({
    bill: v.array(limitValidator),
    scan: v.array(limitValidator),
  }),
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx)
    const owner = userId ? await ctx.db.get(userId) : null
    if (!owner) return { bill: [], scan: [] }

    const now = Date.now()
    const date = new Date(now)
    const month = formatUsageMonthKey(now)
    const nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    const tomorrow = Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + 1,
    )
    const tier = getEntitledTier(owner, now)

    const bill: Limit[] = []
    const billLimit = getMonthlyBillLimit(tier)
    if (
      billLimit !== null &&
      (await getUsageCount(ctx, hostCounterKey.usage(owner, 'bills', month))) >=
        billLimit
    ) {
      bill.push({
        quota: 'QUOTA_BILLS',
        message: SUBSCRIPTION_MESSAGES.QUOTA_BILLS,
        until: nextMonth,
      })
    }
    bill.push(
      ...(await usedUpHour(
        ctx,
        hostCounterKey.newBill(owner),
        billsPerHostPerHour(),
        BILLS_HOUR_LIMIT_MESSAGE,
      )),
    )
    // An empty draft is opened again instead: that costs no new bill.
    const mayStart = bill.length === 0 || (await findUntouchedDraft(ctx, owner))

    const scan: Limit[] = []
    const ocrLimit = getMonthlyOcrLimit(tier)
    if (
      ocrLimit !== null &&
      (await getUsageCount(ctx, hostCounterKey.usage(owner, 'ocr', month))) >=
        ocrLimit
    ) {
      scan.push({
        quota: 'QUOTA_OCR',
        message: SUBSCRIPTION_MESSAGES.QUOTA_OCR,
        until: nextMonth,
      })
    }
    const today = dayKey(now)
    if (
      (await getUsageCount(ctx, hostCounterKey.ocrDay(owner, today))) >=
      OCR_SCANS_PER_HOST_PER_DAY
    ) {
      scan.push({
        quota: null,
        message: HOST_OCR_DAY_LIMIT_MESSAGE,
        until: tomorrow,
      })
    }
    if ((await getUsageCount(ctx, ocrDayKey(now))) >= OCR_SCANS_PER_DAY) {
      scan.push({
        quota: null,
        message: OCR_DAY_LIMIT_MESSAGE,
        until: tomorrow,
      })
    }
    scan.push(
      ...(await usedUpHour(
        ctx,
        hostCounterKey.ocr(owner),
        OCR_SCANS_PER_HOST_PER_HOUR,
      )),
      ...(await usedUpHour(
        ctx,
        hostCounterKey.upload(owner),
        UPLOADS_PER_HOST_PER_HOUR,
      )),
    )
    return { bill: mayStart ? [] : bill, scan }
  },
})
