import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import type { ItemAddData } from '../../shared/item-schema'
import { nextSortOrder } from '../../shared/sort-order'
import { assertLinesFit } from './billLines'
import { receiptsOfBill } from './billReceipts'
import { importReceiptExtras, UNREAD_RECEIPT } from './receiptExtras'
import { touchBill } from './touchBill'

export type ImportMode = 'add' | 'replace' | 'replaceReceipt'

export interface ImportedLine {
  itemId: Id<'items'>
  name: string
  unitPriceCents: number
  quantity: number
}

export async function linesOfBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<Doc<'items'>[]> {
  return await ctx.db
    .query('items')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
}

/**
 * Put a read's lines on the bill with what its receipt prints, mark the
 * receipt read and consume the scan, so the same lines cannot go in twice.
 * Callers check the bill is a draft and who may change it.
 */
export async function importLines(
  ctx: MutationCtx,
  {
    bill,
    scan,
    receipt,
    mode,
    items,
    printed,
    total,
    byItself = false,
  }: {
    bill: Doc<'bills'>
    scan: Doc<'receiptScans'>
    receipt: Doc<'billReceipts'> | null
    mode: ImportMode
    items: readonly ItemAddData[]
    printed: { discount: number | undefined; service: number | undefined }
    total: Pick<Doc<'billReceipts'>, 'receiptTotalCents' | 'foreign'>
    /** Nobody checked the read: the receipt keeps what it put in. */
    byItself?: boolean
  },
): Promise<ImportedLine[]> {
  const existing = await linesOfBill(ctx, bill._id)
  const replaced =
    mode === 'replace'
      ? existing
      : mode === 'replaceReceipt'
        ? existing.filter((item) => item.receiptId === receipt?._id)
        : []
  assertLinesFit(
    existing.length,
    existing.length - replaced.length + items.length,
  )
  for (const item of replaced) {
    const assignments = await ctx.db
      .query('itemAssignments')
      .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
      .collect()
    for (const a of assignments) await ctx.db.delete(a._id)
    await ctx.db.delete(item._id)
  }
  const replacedIds = new Set(replaced.map((item) => item._id))
  const sortOrderOffset = nextSortOrder(
    existing.filter((item) => !replacedIds.has(item._id)),
  )

  const lines: ImportedLine[] = []
  for (const [index, item] of items.entries()) {
    const line = {
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
    }
    const itemId = await ctx.db.insert('items', {
      billId: bill._id,
      ...line,
      sortOrder: sortOrderOffset + index,
      ...(receipt ? { receiptId: receipt._id } : {}),
    })
    lines.push({ itemId, ...line })
  }

  const others = (await receiptsOfBill(ctx, bill._id)).filter(
    (other) => other._id !== receipt?._id,
  )
  const part = await importReceiptExtras(ctx, bill, receipt, {
    printed,
    replaceAll: mode === 'replace',
    // Nobody else's lines, typed ones included.
    onlyReceipt: existing.length === replaced.length,
  })
  if (mode === 'replace') {
    // Every other receipt's lines are gone with the rest.
    for (const other of others) {
      if (
        other.importedAt === undefined &&
        other.receiptTotalCents === undefined
      ) {
        continue
      }
      await ctx.db.patch(other._id, UNREAD_RECEIPT)
    }
  }
  if (receipt) {
    await ctx.db.patch(receipt._id, {
      importedAt: Date.now(),
      ...total,
      ...part,
      dismissedAt: undefined,
      linesByItself: byItself ? lines : undefined,
    })
  }

  await ctx.db.delete(scan._id)
  await touchBill(ctx, bill._id)
  return lines
}
