import { ConvexError } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  assertOcrStartQuota,
  formatUsageMonthKey,
  getUsageCount,
  incrementUsageCount,
} from './hostTier'
import { hostCounterKey } from './hostCounters'
import { assertRateLimit } from './rateLimit'

const OCR_SCANS_PER_HOST_PER_HOUR = 20

/**
 * Receipt scans all Hosts together may start in a day (UTC): the one limit
 * that bounds the Gemini bill however many accounts there are. Generous on
 * purpose: 25 Hosts could each use up their hourly cap. Raise it here if real
 * tables ever reach it.
 */
export const OCR_SCANS_PER_DAY = 25 * OCR_SCANS_PER_HOST_PER_HOUR

export const OCR_DAY_LIMIT_MESSAGE =
  'Днес са прочетени твърде много бележки. Добави редовете ръчно или опитай пак утре.'

/**
 * The shared day counter. It starts with `usage:` so the cleanup cron keeps it
 * past the two hours other buckets live, and drops it after two months.
 */
function ocrDayKey(nowMs: number): string {
  return `usage:all-hosts:ocr:${new Date(nowMs).toISOString().slice(0, 10)}`
}

/**
 * Every receipt scan a Host starts, on a bill or a quick bill, spends one
 * Gemini call: the monthly OCR quota, the day's shared limit and an hourly cap
 * apply to both.
 */
export async function assertHostMayStartOcr(
  ctx: MutationCtx,
  owner: Doc<'users'>,
  nowMs: number,
): Promise<void> {
  await assertOcrStartQuota(ctx, owner, nowMs)
  if ((await getUsageCount(ctx, ocrDayKey(nowMs))) >= OCR_SCANS_PER_DAY) {
    throw new ConvexError(OCR_DAY_LIMIT_MESSAGE)
  }
  // Bills are free to create and quick bills are not bills at all, so a
  // per-bill cap alone does not bound Gemini spend while every Host has Pro
  // limits.
  await assertRateLimit(
    ctx,
    hostCounterKey.ocr(owner),
    OCR_SCANS_PER_HOST_PER_HOUR,
    3_600_000,
  )
}

export async function recordOcrStart(
  ctx: MutationCtx,
  owner: Doc<'users'>,
  nowMs: number,
): Promise<void> {
  await incrementUsageCount(
    ctx,
    hostCounterKey.usage(owner, 'ocr', formatUsageMonthKey(nowMs)),
    nowMs,
  )
  await incrementUsageCount(ctx, ocrDayKey(nowMs), nowMs)
}
