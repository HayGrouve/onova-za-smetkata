import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { planHostParticipantOnBillCreate } from '../../shared/host-bill-participant'
import { createShareToken } from './shareToken'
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

/**
 * The one way a bill comes to exist: an empty draft with a share link and the
 * Host's seat, counted against the Host's monthly bill quota. Every entry point
 * (home „Нова сметка“, Напътствия first bill, guided bills) goes through here.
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
    BILLS_PER_HOST_PER_HOUR,
    3_600_000,
    'Твърде много нови сметки за един час. Опитай по-късно.',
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
