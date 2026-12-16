import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  BILL_RECEIPT_MESSAGES,
  MAX_RECEIPTS_PER_BILL,
} from '../../shared/bill-receipts'
import { waitingReadOf } from '../../shared/receipt-scan-status'
import { assertFreshUpload, deleteStoredPhoto } from './receiptStorage'

/** The bill's receipt photos, oldest first. At most a cap's worth. */
export async function receiptsOfBill(
  ctx: QueryCtx,
  billId: Id<'bills'>,
): Promise<Doc<'billReceipts'>[]> {
  return await ctx.db
    .query('billReceipts')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
}

/**
 * The bill's receipt photos, oldest first, each naming its finished read
 * still waiting for the Host's check (`waitingReadOf`), if any.
 */
export async function receiptsWithWaitingReads(
  ctx: QueryCtx,
  billId: Id<'bills'>,
): Promise<
  Array<Doc<'billReceipts'> & { waitingScanId?: Id<'receiptScans'> }>
> {
  const receipts = await receiptsOfBill(ctx, billId)
  // A bill keeps one scan per receipt, so this reads a handful of rows.
  const scans = await ctx.db
    .query('receiptScans')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .order('desc')
    .take(2 * MAX_RECEIPTS_PER_BILL)
  return receipts.map((receipt) => {
    const waitingScanId = waitingReadOf({ receipt, scans })
    return waitingScanId ? { ...receipt, waitingScanId } : receipt
  })
}

/**
 * Attach a fresh upload to the bill as one more receipt. Callers check the
 * Host owns the draft bill.
 */
export async function addBillReceipt(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  storageId: Id<'_storage'>,
): Promise<Id<'billReceipts'>> {
  const now = Date.now()
  const held = await ctx.db
    .query('billReceipts')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .take(MAX_RECEIPTS_PER_BILL)
  if (held.length >= MAX_RECEIPTS_PER_BILL) {
    throw new ConvexError(BILL_RECEIPT_MESSAGES.tooMany)
  }
  const problem = await assertFreshUpload(ctx, storageId, now)
  if (problem) throw new ConvexError(problem)
  return await ctx.db.insert('billReceipts', {
    billId,
    storageId,
    createdAt: now,
  })
}

/** Delete every receipt row of a bill being deleted, with its photo. */
export async function deleteReceiptsOfBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<void> {
  for (const receipt of await receiptsOfBill(ctx, billId)) {
    await ctx.db.delete(receipt._id)
    await deleteStoredPhoto(ctx, receipt.storageId)
  }
}
