import { v } from 'convex/values'
import { importedLineValidator, receiptCurrencyValidator } from './schema'
import { mutation, query } from './_generated/server'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireBillOwner } from './lib/auth'
import { addBillReceipt, receiptsWithWaitingReads } from './lib/billReceipts'
import { takeReceiptExtrasOff } from './lib/receiptExtras'
import { deleteStoredPhoto } from './lib/receiptStorage'
import { touchBill } from './lib/touchBill'

/** Attach one more receipt photo (a fresh upload) to a draft bill. */
export const addReceipt = mutation({
  args: { billId: v.id('bills'), storageId: v.id('_storage') },
  returns: v.id('billReceipts'),
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    const receiptId = await addBillReceipt(ctx, bill._id, args.storageId)
    await touchBill(ctx, bill._id)
    return receiptId
  },
})

/**
 * Take a receipt photo off the bill. Its lines stay on the bill as if typed
 * in; its scans go, so a read still running for it finds nothing to write to.
 * A second tap finds nothing and returns.
 */
export const removeReceipt = mutation({
  args: { receiptId: v.id('billReceipts') },
  returns: v.null(),
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get(args.receiptId)
    if (!receipt) return null
    const bill = await requireBillOwner(ctx, receipt.billId)
    assertBillDraft(bill)

    // Every scan of this receipt read its photo, legacy scans included.
    const scans = await ctx.db
      .query('receiptScans')
      .withIndex('by_storageId', (q) => q.eq('storageId', receipt.storageId))
      .collect()
    for (const scan of scans) await ctx.db.delete(scan._id)

    const lines = await ctx.db
      .query('items')
      .withIndex('by_receiptId', (q) => q.eq('receiptId', receipt._id))
      .collect()
    for (const line of lines) {
      await ctx.db.patch(line._id, { receiptId: undefined })
    }
    // Its lines stay and so does what came off them; with no line of it left,
    // its discount and service charge would be about nothing on the bill.
    if (lines.length === 0) await takeReceiptExtrasOff(ctx, bill, receipt)

    await ctx.db.delete(receipt._id)
    await deleteStoredPhoto(ctx, receipt.storageId)
    await touchBill(ctx, bill._id)
    return null
  },
})

/**
 * The bill's receipt photos, oldest first, for the Host. A photo whose
 * finished read waits for the Host's check (`waitingReadOf`: unread, or read
 * again since its import) names that read, even when a later read of another
 * photo is the latest scan (e.g. one that failed).
 */
export const listReceipts = query({
  args: { billId: v.id('bills') },
  returns: v.array(
    v.object({
      _id: v.id('billReceipts'),
      createdAt: v.number(),
      importedAt: v.optional(v.number()),
      receiptTotalCents: v.optional(v.number()),
      discountCents: v.optional(v.number()),
      serviceCents: v.optional(v.number()),
      /** The Host typed the bill's amount over this receipt's part. */
      discountTyped: v.optional(v.boolean()),
      serviceTyped: v.optional(v.boolean()),
      dismissedAt: v.optional(v.number()),
      foreign: v.optional(receiptCurrencyValidator),
      waitingScanId: v.optional(v.id('receiptScans')),
      linesByItself: v.optional(v.array(importedLineValidator)),
      url: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireBillOwner(ctx, args.billId)
    const receipts = await receiptsWithWaitingReads(ctx, args.billId)
    return await Promise.all(
      receipts.map(async (receipt) => ({
        _id: receipt._id,
        createdAt: receipt.createdAt,
        ...(receipt.importedAt !== undefined
          ? { importedAt: receipt.importedAt }
          : {}),
        ...(receipt.receiptTotalCents !== undefined
          ? { receiptTotalCents: receipt.receiptTotalCents }
          : {}),
        ...(receipt.discountCents !== undefined
          ? { discountCents: receipt.discountCents }
          : {}),
        ...(receipt.serviceCents !== undefined
          ? { serviceCents: receipt.serviceCents }
          : {}),
        ...(receipt.discountTyped ? { discountTyped: true } : {}),
        ...(receipt.serviceTyped ? { serviceTyped: true } : {}),
        ...(receipt.dismissedAt !== undefined
          ? { dismissedAt: receipt.dismissedAt }
          : {}),
        ...(receipt.foreign !== undefined ? { foreign: receipt.foreign } : {}),
        ...(receipt.waitingScanId !== undefined
          ? { waitingScanId: receipt.waitingScanId }
          : {}),
        ...(receipt.linesByItself !== undefined
          ? { linesByItself: receipt.linesByItself }
          : {}),
        url: await ctx.storage.getUrl(receipt.storageId),
      })),
    )
  },
})
