import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
} from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import schema, {
  extractedItemValidator,
  foreignReadValidator,
  importedLineValidator,
} from './schema'
import { assertBillDraft } from './lib/assertBillDraft'
import { importLines, linesOfBill } from './lib/importLines'
import { requireBillOwner } from './lib/auth'
import {
  isCurrencyCode,
  isUsableRate,
  knownRate,
  rateOfRead,
  toEurCents,
} from '../shared/receipt-currency'
import type { ReceiptRate } from '../shared/receipt-currency'
import { restaurantNameSchema } from '../shared/validation/fields'
import { BILL_ITEMS_MAX } from '../shared/validation/constants'
import { validateReceiptImportItems } from '../shared/receipt-import-schema'
import { assertRateLimit } from './lib/rateLimit'
import { touchBill } from './lib/touchBill'
import { sentPayRequestsForBill } from './lib/payRequest'
import { assertHostMayStartOcr, recordOcrStart } from './lib/ocrStart'
import { takeReceiptExtrasOff, UNREAD_RECEIPT } from './lib/receiptExtras'
import { sha256Hex } from './lib/sessionTokenHash'
import { isUsableList } from './lib/receiptRate'
import { receiptsOfBill, receiptsWithWaitingReads } from './lib/billReceipts'
import {
  BILL_RECEIPT_MESSAGES,
  MAX_RECEIPTS_PER_BILL,
  linesFromNoReceipt,
} from '../shared/bill-receipts'
import {
  RECEIPT_IMAGE_MESSAGES,
  receiptScanProblem,
} from '../shared/receipt-image'
import {
  checkFirstCopy,
  lineChangedSinceImport,
  readHeldBy,
  readNeedsNoCheck,
} from '../shared/receipt-scan-status'

/**
 * A scan still pending/processing after this long is dead: `expireScan`
 * marks it failed then, so it never holds the bill's other reads for good.
 */
export const SCAN_IN_FLIGHT_MS = 3 * 60 * 1000

const editedItemValidator = v.object({
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
})

export const startScan = mutation({
  args: {
    billId: v.id('bills'),
    receiptId: v.id('billReceipts'),
    /**
     * A read that leaves nothing to check goes onto the bill by itself, with
     * no phone there (`markDone`). Only for lines added from an unread photo,
     * on a bill whose other lines all came from receipts.
     */
    byItself: v.optional(v.boolean()),
    /**
     * The lines from no receipt the Host chose „Добави“ beside: any other one
     * (the phone may not know of it) leaves the read for their check.
     */
    besideLines: v.optional(v.array(v.id('items'))),
  },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)

    const owner = await ctx.db.get(bill.ownerId)
    if (!owner) {
      throw new ConvexError('Потребителят не е намерен.')
    }

    const latest = await ctx.db
      .query('receiptScans')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .order('desc')
      .first()
    const unfinished =
      latest?.status === 'pending' || latest?.status === 'processing'
    const age = latest ? Date.now() - latest.createdAt : 0
    if (unfinished && age >= 2 * SCAN_IN_FLIGHT_MS) {
      // Long dead, with no `expireScan` to end it (started before reads
      // had one): fail it now, as that job would have, and go on.
      await failUnfinishedScan(ctx, latest._id)
    } else if (
      unfinished &&
      (age < SCAN_IN_FLIGHT_MS || latest.receiptId !== args.receiptId)
    ) {
      // A second tap must not pay for (or count against quota) a second
      // scan. A scan whose action died is stale after a while: a read of its
      // own photo may replace it. Another photo's read waits until
      // `expireScan` ends it, since a slow read that lands later would make
      // a second check.
      throw new ConvexError('Бележката вече се разпознава.')
    }

    const receipt = await ctx.db.get(args.receiptId)
    if (receipt?.billId !== bill._id) {
      throw new ConvexError(BILL_RECEIPT_MESSAGES.notFound)
    }
    // At most one read waits for its check per bill: another photo's read
    // waiting holds this one (it would end as a second check).
    const held = readHeldBy({
      receipts: await receiptsWithWaitingReads(ctx, bill._id),
      receiptId: receipt._id,
    })
    if (held) throw new ConvexError(checkFirstCopy(held.number))

    // A photo the scanner cannot read fails here, before it costs an OCR call
    // or counts against the quota: the phone reads every upload by itself.
    const photo = await ctx.db.system.get('_storage', receipt.storageId)
    const problem = photo
      ? receiptScanProblem({
          size: photo.size,
          type: photo.contentType ?? 'image/jpeg',
        })
      : null
    if (problem) {
      return await replaceScans(ctx, bill._id, {
        receiptId: receipt._id,
        storageId: receipt.storageId,
        status: 'failed',
        errorMessage: problem,
      })
    }

    const now = Date.now()
    await assertHostMayStartOcr(ctx, owner, now)
    // Room to read every receipt of a full bill and retry each once.
    await assertRateLimit(
      ctx,
      `ocr:${args.billId}`,
      2 * MAX_RECEIPTS_PER_BILL,
      3_600_000,
    )

    const mayGoIn =
      args.byItself === true &&
      receipt.importedAt === undefined &&
      linesFromNoReceipt(
        await receiptsOfBill(ctx, bill._id),
        await linesOfBill(ctx, bill._id),
      ).every((line) => args.besideLines?.includes(line._id))
    const scanId = await replaceScans(ctx, bill._id, {
      receiptId: receipt._id,
      storageId: receipt.storageId,
      status: 'pending',
      ...(mayGoIn ? { importIfUnchanged: await billStateKey(ctx, bill) } : {}),
    })
    // Read again: no longer a photo whose read was dropped.
    if (receipt.dismissedAt !== undefined) {
      await ctx.db.patch(receipt._id, { dismissedAt: undefined })
    }

    await ctx.scheduler.runAfter(0, internal.receiptScanAction.runScan, {
      scanId,
    })
    await ctx.scheduler.runAfter(
      SCAN_IN_FLIGHT_MS,
      internal.receiptScan.expireScan,
      { scanId },
    )

    await recordOcrStart(ctx, owner, now)

    return scanId
  },
})

/**
 * Make `scan` its receipt's only scan. Another receipt's scan stays: a read
 * waiting for the Host's check is not lost when the next photo is read.
 * Scans that name no receipt (from before several receipts) go too.
 */
async function replaceScans(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  scan: {
    receiptId: Id<'billReceipts'>
    storageId: Id<'_storage'>
    status: 'pending' | 'failed'
    importIfUnchanged?: string
    errorMessage?: string
  },
): Promise<Id<'receiptScans'>> {
  const earlier = await ctx.db
    .query('receiptScans')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  for (const old of earlier) {
    if (old.receiptId === undefined || old.receiptId === scan.receiptId) {
      await ctx.db.delete(old._id)
    }
  }
  return await ctx.db.insert('receiptScans', {
    billId,
    ...scan,
    createdAt: Date.now(),
  })
}

export const getLatestScan = query({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    await requireBillOwner(ctx, args.billId)
    return await ctx.db
      .query('receiptScans')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .order('desc')
      .first()
  },
})

const scanDocValidator = v.object({
  ...schema.tables.receiptScans.validator.fields,
  _id: v.id('receiptScans'),
  _creationTime: v.number(),
})

/** One scan of the bill, for its review (a later scan may be the latest). */
export const getScan = query({
  args: { scanId: v.id('receiptScans') },
  returns: v.union(v.null(), scanDocValidator),
  handler: async (ctx, args) => {
    const scan = await ctx.db.get(args.scanId)
    if (!scan) return null
    await requireBillOwner(ctx, scan.billId)
    return scan
  },
})

/**
 * The printed total in euro, and the rate it was made with, to stay with the
 * receipt. Where a rate comes from is worked out here, not told by the phone.
 */
async function importedTotal(
  ctx: MutationCtx,
  scan: Doc<'receiptScans'>,
  corrected: { currency: string; perEur: number } | undefined,
): Promise<Pick<Doc<'billReceipts'>, 'receiptTotalCents' | 'foreign'>> {
  // Read as euro, and the Host names another currency: what was read is in it.
  const foreign =
    scan.foreign ??
    (corrected && corrected.currency !== 'EUR'
      ? { currency: 'EUR', receiptTotal: scan.receiptTotalCents }
      : null)
  if (!foreign) {
    return { receiptTotalCents: scan.receiptTotalCents, foreign: undefined }
  }
  const { receiptTotal } = foreign
  const totalAt = (perEur: number) =>
    receiptTotal === undefined ? undefined : toEurCents(receiptTotal, perEur)
  if (corrected?.currency === 'EUR') {
    return { receiptTotalCents: totalAt(1), foreign: undefined }
  }
  if (
    corrected &&
    !(isCurrencyCode(corrected.currency) && isUsableRate(corrected.perEur))
  ) {
    throw new ConvexError('Невалиден курс.')
  }

  const own = rateOfRead(foreign)
  const asked: ReceiptRate | null = corrected
    ? { ...corrected, source: 'host' }
    : own
  const same = (rate: ReceiptRate | null) =>
    rate !== null &&
    rate.currency === asked?.currency &&
    rate.perEur === asked.perEur
  const list = await ctx.db.query('exchangeRates').first()
  const usable = list && isUsableList(list.fetchedAt, Date.now()) ? list : null
  const listed = asked ? knownRate(asked.currency, usable) : null
  const rate = same(own) ? own : same(listed) ? listed : asked
  return {
    receiptTotalCents: rate ? totalAt(rate.perEur) : undefined,
    foreign: {
      currency: rate?.currency ?? foreign.currency,
      ...(rate
        ? { perEur: rate.perEur, rateSource: rate.source, rateDate: rate.date }
        : {}),
      receiptTotal,
    },
  }
}

export const importScannedItems = mutation({
  args: {
    scanId: v.id('receiptScans'),
    /**
     * `add` appends the lines; `replace` swaps every line on the bill;
     * `replaceReceipt` swaps only the lines imported from this scan's receipt
     * (a receipt scanned again).
     */
    mode: v.union(
      v.literal('add'),
      v.literal('replace'),
      v.literal('replaceReceipt'),
    ),
    selectedIndexes: v.array(v.number()),
    updateRestaurantName: v.boolean(),
    restaurantName: v.optional(v.string()),
    items: v.optional(v.array(editedItemValidator)),
    /**
     * The receipt's discount and service charge as the Host saw them, 0 for
     * none. A phone from before them sends neither: „Добави“ then leaves the
     * bill's amounts as they are, „Замени“ clears them with the old lines.
     */
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
    /**
     * For a receipt not in euro: the currency and rate the Host saw the lines
     * in, when they are not the scan's own. „EUR“ when it was in euro after
     * all; also there when only the Host says a receipt is not in euro.
     */
    rate: v.optional(v.object({ currency: v.string(), perEur: v.number() })),
  },
  returns: v.object({ lines: v.array(importedLineValidator) }),
  handler: async (ctx, args) => {
    // The scan is consumed by its import: a second tap finds nothing, so the
    // same lines cannot be added twice.
    const scan = await ctx.db.get(args.scanId)
    if (!scan) throw new ConvexError('Сканирането не е намерено.')

    const bill = await requireBillOwner(ctx, scan.billId)
    assertBillDraft(bill)

    // Removing a receipt deletes its scans, so a scan's receipt is still here.
    const receipt = scan.receiptId ? await ctx.db.get(scan.receiptId) : null
    if (args.mode === 'replaceReceipt' && !receipt) {
      throw new ConvexError(BILL_RECEIPT_MESSAGES.noReceiptToReplace)
    }

    const selectedIndexSet = new Set(args.selectedIndexes)
    const itemsToImport =
      args.items ??
      (scan.extractedItems ?? []).filter((_, index) =>
        selectedIndexSet.has(index),
      )
    if (itemsToImport.length === 0) {
      // „Замени“ with nothing selected would silently wipe every line.
      throw new ConvexError('Избери поне един ред.')
    }

    const validated = validateReceiptImportItems(itemsToImport)
    if (!validated.ok) {
      throw new ConvexError(validated.message)
    }

    if (
      scan.foreign &&
      scan.foreign.perEur === undefined &&
      !args.rate &&
      validated.data.some((item) => item.unitPriceCents === 0)
    ) {
      throw new ConvexError(
        'Бележката не е в евро. Напиши курса или цените в евро.',
      )
    }
    const total = await importedTotal(ctx, scan, args.rate)

    const lines = await importLines(ctx, {
      bill,
      scan,
      receipt,
      mode: args.mode,
      items: validated.data,
      printed: { discount: args.discountCents, service: args.serviceCents },
      total,
    })

    if (args.updateRestaurantName) {
      const restaurantName = args.restaurantName ?? scan.extractedRestaurantName
      if (restaurantName !== undefined) {
        const parsed = restaurantNameSchema().safeParse(restaurantName)
        if (!parsed.success) {
          throw new ConvexError(
            parsed.error.issues[0]?.message ?? 'Невалидно име на ресторант',
          )
        }
        await ctx.db.patch(scan.billId, {
          restaurantName: parsed.data,
          restaurantNameIsDefault: undefined,
        })
      }
    }

    // What went in, so „Махни редовете“ can tell a line the Host changed since.
    return { lines }
  },
})

/**
 * „Махни редовете“ on lines a scan added: take them off again and mark their receipt
 * unread. A line someone has taken a Unit of, or the Host has changed since,
 * stays (nobody's claim disappears behind their back); the result says how
 * many stayed. Lines already gone or on another bill are skipped, so a second
 * tap does nothing. The receipt stays read while any of its lines remain, and
 * a line added by hand is never in `lines`, so it is never taken off.
 */
export const undoImport = mutation({
  args: {
    billId: v.id('bills'),
    receiptId: v.optional(v.id('billReceipts')),
    lines: v.array(importedLineValidator),
  },
  returns: v.object({ removed: v.number(), kept: v.number() }),
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    let removed = 0
    let kept = 0
    for (const line of args.lines) {
      const item = await ctx.db.get(line.itemId)
      if (item?.billId !== bill._id) continue
      const claimed = await ctx.db
        .query('itemAssignments')
        .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
        .first()
      if (claimed || lineChangedSinceImport(item, line)) {
        kept++
        continue
      }
      await ctx.db.delete(item._id)
      removed++
    }
    const receipt = args.receiptId ? await ctx.db.get(args.receiptId) : null
    if (receipt?.billId === bill._id) {
      const left = await ctx.db
        .query('items')
        .withIndex('by_receiptId', (q) => q.eq('receiptId', receipt._id))
        .first()
      // Unread again only when this undo took its lines off: an undo that
      // found nothing (lines deleted by hand, or read again since) changes
      // nothing.
      if (!left && removed > 0) {
        await takeReceiptExtrasOff(ctx, bill, receipt)
        await ctx.db.patch(receipt._id, UNREAD_RECEIPT)
      } else if (receipt.linesByItself) {
        // Whatever it kept stays for good: no phone offers this undo again.
        await ctx.db.patch(receipt._id, { linesByItself: undefined })
      }
    }
    if (removed > 0) await touchBill(ctx, bill._id)
    return { removed, kept }
  },
})

export const dismissScan = mutation({
  args: { scanId: v.id('receiptScans') },
  handler: async (ctx, args) => {
    const scan = await ctx.db.get(args.scanId)
    if (!scan) return
    await requireBillOwner(ctx, scan.billId)
    await ctx.db.delete(args.scanId)
    // Its photo stays, but no longer counts as waiting to be read.
    const receipt = scan.receiptId ? await ctx.db.get(scan.receiptId) : null
    if (receipt && receipt.importedAt === undefined) {
      await ctx.db.patch(receipt._id, { dismissedAt: Date.now() })
    }
  },
})

export const getScanInternal = internalQuery({
  args: { scanId: v.id('receiptScans') },
  handler: async (ctx, args) => {
    const scan = await ctx.db.get(args.scanId)
    if (!scan) return null
    // Size and type let the action refuse a photo without downloading it.
    const photo = await ctx.db.system.get('_storage', scan.storageId)
    return {
      ...scan,
      photo: photo
        ? { size: photo.size, contentType: photo.contentType }
        : null,
    }
  },
})

/**
 * Still going: the read has not landed or been given up on. The Host may
 * dismiss the scan (or remove the receipt) mid-flight, and a read past
 * `SCAN_IN_FLIGHT_MS` is failed for good: a late result changes nothing.
 */
async function unfinishedScan(ctx: MutationCtx, scanId: Id<'receiptScans'>) {
  const scan = await ctx.db.get(scanId)
  return scan?.status === 'pending' || scan?.status === 'processing'
    ? scan
    : null
}

export const markProcessing = internalMutation({
  args: { scanId: v.id('receiptScans') },
  handler: async (ctx, args) => {
    if (!(await unfinishedScan(ctx, args.scanId))) return
    await ctx.db.patch(args.scanId, { status: 'processing' })
  },
})

/**
 * A read whose action died (or hangs) fails after `SCAN_IN_FLIGHT_MS`,
 * with the usual failure copy: every phone then offers the failed state's
 * ways forward, and the photos it held may be read.
 */
export const expireScan = internalMutation({
  args: { scanId: v.id('receiptScans') },
  handler: async (ctx, args) => {
    await failUnfinishedScan(ctx, args.scanId)
  },
})

async function failUnfinishedScan(
  ctx: MutationCtx,
  scanId: Id<'receiptScans'>,
) {
  if (!(await unfinishedScan(ctx, scanId))) return
  await ctx.db.patch(scanId, {
    status: 'failed',
    errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
  })
}

export const markDone = internalMutation({
  args: {
    scanId: v.id('receiptScans'),
    extractedRestaurantName: v.optional(v.string()),
    extractedItems: v.array(extractedItemValidator),
    receiptTotalCents: v.optional(v.number()),
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
    itemsTotalCents: v.number(),
    totalsMismatch: v.boolean(),
    foreign: v.optional(foreignReadValidator),
  },
  handler: async (ctx, args) => {
    const { scanId, ...rest } = args
    const scan = await unfinishedScan(ctx, scanId)
    if (!scan) return
    const read = { ...scan, status: 'done' as const, ...rest }
    if (await importByItself(ctx, read)) return
    await ctx.db.patch(scanId, { status: 'done', ...rest })
  },
})

/**
 * What a read must find as it was to go in by itself: the lines, which of them
 * came from no receipt (checked in `startScan`), and the amounts a receipt
 * prints (the tip is on none).
 */
async function billStateKey(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
): Promise<string> {
  const lines = await linesOfBill(ctx, bill._id)
  const fromNone = new Set(
    linesFromNoReceipt(await receiptsOfBill(ctx, bill._id), lines),
  )
  return await sha256Hex(
    JSON.stringify([
      bill.discountCents ?? 0,
      bill.serviceCents ?? 0,
      ...lines.map((line) => [
        line._id,
        line.name,
        line.unitPriceCents,
        line.quantity,
        line.note ?? '',
        fromNone.has(line),
      ]),
    ]),
  )
}

/** Money is in, or a Guest marked some as sent. */
async function somebodyPaid(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<boolean> {
  const payment = await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .first()
  return (
    payment !== null || (await sentPayRequestsForBill(ctx, billId)).length > 0
  )
}

/**
 * Put a read asked to go in by itself on the bill, in the same transaction
 * that lands it: once, whatever phones are open or none. False leaves it for
 * the Host's check, so nothing here may throw.
 */
async function importByItself(
  ctx: MutationCtx,
  scan: Doc<'receiptScans'>,
): Promise<boolean> {
  if (scan.importIfUnchanged === undefined) return false
  const bill = await ctx.db.get(scan.billId)
  if (bill?.status !== 'draft') return false
  const receipts = await receiptsOfBill(ctx, bill._id)
  const receipt = receipts.find((r) => r._id === scan.receiptId)
  const lines = await linesOfBill(ctx, bill._id)
  const items = scan.extractedItems ?? []
  if (
    !receipt ||
    !readNeedsNoCheck({ scan: { ...scan, items }, receipts, lines }) ||
    lines.length + items.length > BILL_ITEMS_MAX ||
    (await billStateKey(ctx, bill)) !== scan.importIfUnchanged ||
    // Somebody paid: new lines may move their sum, and the Host is asked first.
    (await somebodyPaid(ctx, bill._id))
  ) {
    return false
  }
  const validated = validateReceiptImportItems(items)
  if (!validated.ok) return false

  await importLines(ctx, {
    bill,
    scan,
    receipt,
    mode: 'add',
    items: validated.data,
    printed: {
      discount: scan.discountCents ?? 0,
      service: scan.serviceCents ?? 0,
    },
    total: { receiptTotalCents: scan.receiptTotalCents, foreign: undefined },
    byItself: true,
  })
  // „Сметка 31.12“ gives way to what the receipt says; a typed name stays.
  if (bill.restaurantNameIsDefault || !bill.restaurantName.trim()) {
    const name = restaurantNameSchema().safeParse(
      scan.extractedRestaurantName ?? '',
    )
    if (name.success && name.data) {
      await ctx.db.patch(bill._id, {
        restaurantName: name.data,
        restaurantNameIsDefault: undefined,
      })
    }
  }
  return true
}

export const markFailed = internalMutation({
  args: {
    scanId: v.id('receiptScans'),
    errorMessage: v.string(),
  },
  handler: async (ctx, args) => {
    if (!(await unfinishedScan(ctx, args.scanId))) return
    await ctx.db.patch(args.scanId, {
      status: 'failed',
      errorMessage: args.errorMessage,
    })
  },
})
