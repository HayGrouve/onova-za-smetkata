import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { planHostParticipantOnBillCreate } from '../../shared/host-bill-participant'
import { createShareToken } from './shareToken'
import { isDevModeEnabled } from './devMode'
import { hostCounterKey } from './hostCounters'
import { assertRateLimit } from './rateLimit'
import { touchBill } from './touchBill'
import {
  assertBillCreateQuota,
  formatUsageMonthKey,
  incrementUsageCount,
} from './hostTier'

/** One a minute, all hour: no table gets near it. */
const BILLS_PER_HOST_PER_HOUR = 60
/** On the dev deployment all browser test runs share one Host. */
const DEV_BILLS_PER_HOST_PER_HOUR = 1000

export function billsPerHostPerHour(): number {
  return isDevModeEnabled()
    ? DEV_BILLS_PER_HOST_PER_HOUR
    : BILLS_PER_HOST_PER_HOUR
}

export const BILLS_HOUR_LIMIT_MESSAGE =
  'Твърде много нови сметки за един час. Опитай по-късно.'

/** How many of the Host's newest drafts a new bill looks through. */
const DRAFTS_TO_CHECK = 20

/**
 * The newest draft nobody has touched: no restaurant, note, lines, photos or
 * Guests. A new bill opens it again instead of leaving a nameless one behind
 * each time.
 */
export async function findUntouchedDraft(
  ctx: QueryCtx,
  owner: Doc<'users'>,
): Promise<Id<'bills'> | null> {
  const drafts = await ctx.db
    .query('bills')
    .withIndex('by_ownerId_status_updatedAt', (q) =>
      q.eq('ownerId', owner._id).eq('status', 'draft'),
    )
    .order('desc')
    .take(DRAFTS_TO_CHECK)
  for (const bill of drafts) {
    if (
      bill.restaurantName.trim() ||
      bill.note?.trim() ||
      bill.guestsMayAdd !== undefined ||
      bill.joinedFromLink ||
      bill.tipCents ||
      bill.discountCents ||
      bill.serviceCents
    ) {
      continue
    }
    const [line, photo, seats] = await Promise.all([
      ctx.db
        .query('items')
        .withIndex('by_billId', (q) => q.eq('billId', bill._id))
        .first(),
      ctx.db
        .query('billReceipts')
        .withIndex('by_billId', (q) => q.eq('billId', bill._id))
        .first(),
      ctx.db
        .query('participants')
        .withIndex('by_billId', (q) => q.eq('billId', bill._id))
        .take(2),
    ])
    if (!line && !photo && seats.length <= 1) return bill._id
  }
  return null
}

/**
 * The one way a bill comes to exist: an empty draft with a share link and the
 * Host's seat, counted against the Host's monthly bill quota. Every entry point
 * (Home's photo or „Въведи на ръка“, Напътствия first bill, guided bills) goes through here.
 */
export async function createBillForOwner(
  ctx: MutationCtx,
  owner: Doc<'users'>,
): Promise<Id<'bills'>> {
  const now = Date.now()
  await assertBillCreateQuota(ctx, owner, now)
  await assertRateLimit(
    ctx,
    hostCounterKey.newBill(owner),
    billsPerHostPerHour(),
    3_600_000,
    BILLS_HOUR_LIMIT_MESSAGE,
  )

  const billId = await ctx.db.insert('bills', {
    ownerId: owner._id,
    restaurantName: '',
    date: now,
    status: 'draft',
    shareToken: createShareToken(),
    listBillTotalCents: 0,
    listParticipantNames: [],
    createdAt: now,
    updatedAt: now,
  })

  const hostPlan = planHostParticipantOnBillCreate({ authName: owner.name })
  const hostParticipantId = await ctx.db.insert('participants', {
    billId,
    name: hostPlan.name,
    sortOrder: hostPlan.sortOrder,
  })
  await ctx.db.patch(billId, { hostParticipantId })
  await touchBill(ctx, billId)

  await incrementUsageCount(
    ctx,
    hostCounterKey.usage(owner, 'bills', formatUsageMonthKey(now)),
    now,
  )

  return billId
}
