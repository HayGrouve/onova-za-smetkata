'use node'

import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { readReceiptPhoto } from './lib/readReceiptPhoto'
import { RECEIPT_IMAGE_MESSAGES } from '../shared/receipt-image'

export const runScan = internalAction({
  args: { scanId: v.id('receiptScans') },
  handler: async (ctx, args) => {
    const scan = await ctx.runQuery(internal.receiptScan.getScanInternal, {
      scanId: args.scanId,
    })
    if (!scan) return

    const reading = await readReceiptPhoto(ctx, {
      storageId: scan.storageId,
      photo: scan.photo,
      onProcessing: () =>
        ctx.runMutation(internal.receiptScan.markProcessing, {
          scanId: args.scanId,
        }),
    })

    // A photo with no lines on it is a failed read: nothing to review.
    if (!reading.ok || reading.items.length === 0) {
      await ctx.runMutation(internal.receiptScan.markFailed, {
        scanId: args.scanId,
        errorMessage: reading.ok
          ? RECEIPT_IMAGE_MESSAGES.noLines
          : reading.errorMessage,
      })
      return
    }
    await ctx.runMutation(internal.receiptScan.markDone, {
      scanId: args.scanId,
      extractedRestaurantName: reading.restaurantName,
      extractedItems: reading.items,
      receiptTotalCents: reading.receiptTotalCents,
      discountCents: reading.discountCents,
      serviceCents: reading.serviceCents,
      foreign: reading.foreign,
      itemsTotalCents: reading.itemsTotalCents,
      totalsMismatch: reading.totalsMismatch,
    })
  },
})
