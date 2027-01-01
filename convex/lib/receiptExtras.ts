import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { extraAfterImport, extraAfterUndo } from '../../shared/receipt-extras'
import type { ReceiptExtraPart } from '../../shared/receipt-extras'
import { receiptsOfBill } from './billReceipts'

/**
 * The bill's discount and service charge next to the part each receipt has in
 * them; `shared/receipt-extras.ts` holds the rules.
 */
const KINDS = {
  discount: { cents: 'discountCents', typed: 'discountTyped' },
  service: { cents: 'serviceCents', typed: 'serviceTyped' },
} as const

const KIND_NAMES = ['discount', 'service'] as const

/** What a receipt whose lines are off the bill no longer has. */
export const UNREAD_RECEIPT = {
  importedAt: undefined,
  receiptTotalCents: undefined,
  discountCents: undefined,
  serviceCents: undefined,
  discountTyped: undefined,
  serviceTyped: undefined,
  foreign: undefined,
  linesByItself: undefined,
} as const

function partOf(
  receipt: Doc<'billReceipts'> | null,
  kind: keyof typeof KINDS,
): ReceiptExtraPart {
  return {
    cents: receipt?.[KINDS[kind].cents] ?? 0,
    typed: receipt?.[KINDS[kind].typed] === true,
  }
}

/**
 * Put what the receipt prints on the bill, as its lines go in. Returns the
 * receipt's new part, for the caller to store with its import.
 */
export async function importReceiptExtras(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  receipt: Doc<'billReceipts'> | null,
  {
    printed,
    replaceAll,
    onlyReceipt,
  }: {
    /** Undefined from a phone that knows neither amount: nothing changes. */
    printed: Record<keyof typeof KINDS, number | undefined>
    replaceAll: boolean
    onlyReceipt: boolean
  },
): Promise<
  Partial<
    Pick<
      Doc<'billReceipts'>,
      'discountCents' | 'serviceCents' | 'discountTyped' | 'serviceTyped'
    >
  >
> {
  const receiptPatch: Awaited<ReturnType<typeof importReceiptExtras>> = {}
  const billPatch: Partial<
    Pick<Doc<'bills'>, 'discountCents' | 'serviceCents'>
  > = {}
  for (const kind of KIND_NAMES) {
    const cents = printed[kind]
    if (cents === undefined && !replaceAll) continue
    const { cents: centsKey, typed: typedKey } = KINDS[kind]
    const next = extraAfterImport({
      onBill: bill[centsKey] ?? 0,
      part: partOf(receipt, kind),
      printed: readCents(cents),
      replaceAll,
      onlyReceipt,
    })
    if (next.onBill !== (bill[centsKey] ?? 0)) {
      billPatch[centsKey] = next.onBill
    }
    receiptPatch[centsKey] = next.part.cents > 0 ? next.part.cents : undefined
    receiptPatch[typedKey] = next.part.typed ? true : undefined
  }
  await ctx.db.patch(bill._id, billPatch)
  return receiptPatch
}

function readCents(cents: number | undefined): number {
  return cents !== undefined && Number.isFinite(cents)
    ? Math.max(0, Math.round(cents))
    : 0
}

/** The receipt's lines are off the bill: its part of the amounts goes too. */
export async function takeReceiptExtrasOff(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  receipt: Doc<'billReceipts'>,
): Promise<void> {
  const anyLine = await ctx.db
    .query('items')
    .withIndex('by_billId', (q) => q.eq('billId', bill._id))
    .first()
  for (const kind of KIND_NAMES) {
    const key = KINDS[kind].cents
    const onBill = bill[key] ?? 0
    const next = extraAfterUndo({
      onBill,
      part: partOf(receipt, kind),
      linesLeft: anyLine !== null,
    })
    if (next !== onBill) await ctx.db.patch(bill._id, { [key]: next })
  }
}

/**
 * The Host typed the bill's amount: it stands for every receipt whose lines
 * are on the bill now, so reading one of them again adds nothing to it.
 */
export async function markExtrasTyped(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  typed: { discountCents?: number; serviceCents?: number },
): Promise<void> {
  const changed = KIND_NAMES.filter((kind) => {
    const cents = typed[KINDS[kind].cents]
    return cents !== undefined && cents !== (bill[KINDS[kind].cents] ?? 0)
  })
  if (changed.length === 0) return
  for (const receipt of await receiptsOfBill(ctx, bill._id)) {
    if (receipt.importedAt === undefined) continue
    for (const kind of changed) {
      await ctx.db.patch(receipt._id, { [KINDS[kind].typed]: true })
    }
  }
}
