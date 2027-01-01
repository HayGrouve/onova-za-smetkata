import { countedExtras } from './bill-calculations'
import type { BillExtras } from './bill-calculations'
import type { ReceiptCurrency } from './receipt-currency'

/** Receipt photos one bill may hold (e.g. a few shops for one party). */
export const MAX_RECEIPTS_PER_BILL = 10

export const BILL_RECEIPT_MESSAGES = {
  tooMany: `Може да прикачиш до ${MAX_RECEIPTS_PER_BILL} бележки към една сметка.`,
  notFound: 'Бележката не е намерена.',
  noReceiptToReplace: 'Сканирането не е от прикачена бележка.',
} as const

/** What the Host's phone knows of a receipt photo on the bill. */
export interface ReceiptState {
  _id: string
  /** Set once this receipt's lines are imported. */
  importedAt?: number
  /** The total printed on the receipt, from the scan last imported. */
  receiptTotalCents?: number
  /** The discount and service charge printed on it, from that scan. */
  discountCents?: number
  serviceCents?: number
  /** Set when the Host turned its read down; cleared when it is read again. */
  dismissedAt?: number
  /** Its own currency and the rate, when it was not in euro. */
  foreign?: ReceiptCurrency
}

function isImported(receipt: ReceiptState): boolean {
  return receipt.importedAt !== undefined
}

/** Not read yet, and its read not turned down by the Host. */
export function isWaitingToRead(receipt: ReceiptState): boolean {
  return !isImported(receipt) && receipt.dismissedAt === undefined
}

/**
 * The receipt the main scan button reads: the oldest one whose lines are not
 * imported yet, past any whose read the Host turned down. Null once every
 * receipt is imported or turned down (or there is none).
 */
export function nextReceiptToScan<T extends ReceiptState>(
  receipts: readonly T[],
): { receipt: T; othersImported: boolean } | null {
  const receipt = receipts.find(isWaitingToRead)
  if (!receipt) return null
  return { receipt, othersImported: receipts.some(isImported) }
}

export type ReceiptScanStart =
  /** Append the read lines. */
  | { mode: 'add' }
  /** Swap only this receipt's lines; confirm first when some are assigned. */
  | { mode: 'replaceReceipt'; confirm: boolean }
  /** Ask the Host whether to add to the lines on the bill or replace them. */
  | { mode: 'ask' }

/**
 * How a scan of `receipt` should land on the bill. Scanning an imported
 * receipt again swaps its own lines; the first receipt read onto a bill that
 * already has lines asks; any further receipt just adds.
 */
export function chooseReceiptScanStart(input: {
  receipt: ReceiptState
  receipts: readonly ReceiptState[]
  lines: ReadonlyArray<{ _id: string; receiptId?: string }>
  assignments: ReadonlyArray<{ itemId: string }>
}): ReceiptScanStart {
  const { receipt, receipts, lines, assignments } = input
  if (isImported(receipt)) {
    const own = lines.filter((line) => line.receiptId === receipt._id)
    // A photo from before lines remembered their receipt: which lines are its
    // own is unknown, so the Host chooses as with a single receipt.
    if (
      own.length === 0 &&
      lines.some((line) => line.receiptId === undefined)
    ) {
      return { mode: 'ask' }
    }
    const ownIds = new Set(own.map((line) => line._id))
    return {
      mode: 'replaceReceipt',
      confirm: assignments.some((a) => ownIds.has(a.itemId)),
    }
  }
  if (lines.length > 0 && !receipts.some(isImported)) return { mode: 'ask' }
  return { mode: 'add' }
}

/**
 * The lines no imported receipt on the bill put there: typed by hand, or left
 * by a photo since removed. A read may hold the same things again, so beside
 * such lines it goes in only when the Host says so.
 */
export function linesFromNoReceipt<TLine extends { receiptId?: string }>(
  receipts: readonly ReceiptState[],
  lines: readonly TLine[],
): TLine[] {
  const imported = new Set(receipts.filter(isImported).map((r) => r._id))
  return lines.filter(
    (line) => line.receiptId === undefined || !imported.has(line.receiptId),
  )
}

/**
 * The total printed on the imported receipts, to check the lines against.
 * Null until a receipt is imported, when one of them has no printed total, or
 * when the totals come to nothing. Also null when the bill mixes lines from a
 * receipt with lines from none: those may be typed in, or left by a receipt
 * photo since removed, so no total can be told apart from a mistake.
 */
export function receiptsCheckTotal(
  receipts: readonly ReceiptState[],
  lines: ReadonlyArray<{ receiptId?: string }>,
): { totalCents: number; receiptCount: number } | null {
  const linked = lines.filter((line) => line.receiptId !== undefined).length
  if (linked > 0 && linked < lines.length) return null
  const done = receipts.filter(isImported)
  if (done.length === 0) return null
  let totalCents = 0
  for (const receipt of done) {
    if (receipt.receiptTotalCents === undefined) return null
    totalCents += receipt.receiptTotalCents
  }
  if (totalCents <= 0) return null
  return { totalCents, receiptCount: done.length }
}

/** How many of the picked photos fit under the cap, and how many do not. */
export function planReceiptUploads(
  pickedCount: number,
  heldCount: number,
): { upload: number; overflow: number } {
  const room = Math.max(0, MAX_RECEIPTS_PER_BILL - heldCount)
  const upload = Math.min(pickedCount, room)
  return { upload, overflow: pickedCount - upload }
}

/**
 * The receipt being read right now: the one this phone asked for, else the
 * receipt of the scan in flight (e.g. after a reload).
 */
export function scanningReceiptId(input: {
  isScanning: boolean
  requestedReceiptId: string | null
  latestScan:
    | {
        status: 'pending' | 'processing' | 'done' | 'failed'
        receiptId?: string
      }
    | null
    | undefined
}): string | null {
  if (!input.isScanning) return null
  if (input.requestedReceiptId) return input.requestedReceiptId
  const scan = input.latestScan
  if (scan && (scan.status === 'pending' || scan.status === 'processing')) {
    return scan.receiptId ?? null
  }
  return null
}

/** „Бележка 2 от 3“: the receipt's place on the bill, oldest first. */
export function receiptPosition(
  receipts: readonly ReceiptState[],
  receiptId: string | undefined,
): { number: number; count: number } | null {
  if (receiptId === undefined) return null
  const index = receipts.findIndex((r) => r._id === receiptId)
  if (index === -1) return null
  return { number: index + 1, count: receipts.length }
}

/**
 * The import mode for a finished scan this phone did not start (a reload, or
 * another tab): its receipt's lines are swapped when already imported.
 */
export function importModeForUnrequestedScan(
  receipts: readonly ReceiptState[],
  receiptId: string | undefined,
): 'add' | 'replaceReceipt' {
  const receipt = receipts.find((r) => r._id === receiptId)
  return receipt && isImported(receipt) ? 'replaceReceipt' : 'add'
}

/** The discount and service charge on the bill; the tip is on no receipt. */
export type PrintedExtras = Pick<BillExtras, 'discountCents' | 'serviceCents'>

/** What the lines come to with the discount off and the service charge on. */
export function withPrintedExtras(
  linesCents: number,
  extras: PrintedExtras,
): number {
  const counted = countedExtras(linesCents, extras)
  return linesCents - counted.discountCents + counted.serviceCents
}

/**
 * How far the lines, with the bill's discount and service charge, miss the
 * totals printed on the receipts (negative: something is missing). Null when
 * they cannot be compared (`receiptsCheckTotal`).
 */
export function receiptsGapCents(
  receipts: readonly ReceiptState[],
  lines: ReadonlyArray<{
    receiptId?: string
    unitPriceCents: number
    quantity: number
  }>,
  extras: PrintedExtras,
): number | null {
  const check = receiptsCheckTotal(receipts, lines)
  if (!check) return null
  const linesCents = lines.reduce(
    (sum, line) => sum + line.unitPriceCents * line.quantity,
    0,
  )
  return withPrintedExtras(linesCents, extras) - check.totalCents
}

/**
 * How far an imported receipt's own lines miss the total printed on it
 * (negative: lines are missing), with its discount and service charge. Null
 * when it is not imported, no total was read, or a line on the bill belongs
 * to no receipt.
 */
export function receiptLinesGapCents(
  receipt: ReceiptState,
  receipts: readonly ReceiptState[],
  lines: ReadonlyArray<{
    receiptId?: string
    unitPriceCents: number
    quantity: number
  }>,
  extras: PrintedExtras,
): number | null {
  if (!isImported(receipt) || receipt.receiptTotalCents === undefined) {
    return null
  }
  // The bill as a whole adds up: whatever the Host typed is right, also when
  // nobody can tell which of the receipts it belongs to.
  if (receiptsGapCents(receipts, lines, extras) === 0) return 0
  // A line typed by hand belongs to no receipt and may be the missing one:
  // no gap to show (or fill) until it is linked, as in receiptsCheckTotal.
  if (lines.some((line) => line.receiptId === undefined)) return null
  let cents = 0
  for (const line of lines) {
    if (line.receiptId === receipt._id)
      cents += line.unitPriceCents * line.quantity
  }
  // One receipt: its amounts are the bill's, typed ones included.
  const own = receipts.filter(isImported).length === 1 ? extras : receipt
  return withPrintedExtras(cents, own) - receipt.receiptTotalCents
}

/**
 * Each imported receipt whose own lines come to less than its printed total,
 * with how much is missing: one „Добави ред“ per receipt, linked to it.
 */
export function shortReceipts<TReceipt extends ReceiptState>(
  receipts: readonly TReceipt[],
  lines: ReadonlyArray<{
    receiptId?: string
    unitPriceCents: number
    quantity: number
  }>,
  extras: PrintedExtras,
): Array<{ receiptId: TReceipt['_id']; missingCents: number }> {
  return receipts.flatMap((receipt) => {
    const gap = receiptLinesGapCents(receipt, receipts, lines, extras)
    return gap !== null && gap < 0
      ? [{ receiptId: receipt._id, missingCents: -gap }]
      : []
  })
}

/** Fewer lines than this match another receipt by chance too easily. */
const SAME_RECEIPT_MIN_LINES = 3

/** Share of a read's lines that must match to call it the same receipt. */
const SAME_RECEIPT_LINE_SHARE = 0.8

/** Lines matched by what they cost (price × quantity), names aside. */
function matchingLineCount(
  read: ReadonlyArray<{ unitPriceCents: number; quantity: number }>,
  held: ReadonlyArray<{ unitPriceCents: number; quantity: number }>,
): number {
  const left = new Map<number, number>()
  for (const line of held) {
    const cents = line.unitPriceCents * line.quantity
    left.set(cents, (left.get(cents) ?? 0) + 1)
  }
  let matched = 0
  for (const line of read) {
    const cents = line.unitPriceCents * line.quantity
    const count = left.get(cents) ?? 0
    if (count > 0) {
      left.set(cents, count - 1)
      matched++
    }
  }
  return matched
}

/**
 * Another imported receipt on the bill that this read repeats (e.g. one photo
 * added twice): the same printed total, and at least 80 % of the lines cost
 * the same (price × quantity). Names are ignored: a second read may spell
 * them differently. Its id, or null.
 */
export function sameReceiptAlreadyAdded(
  read: {
    receiptId: string | undefined
    receiptTotalCents: number | undefined
    items: ReadonlyArray<{ unitPriceCents: number; quantity: number }>
  },
  receipts: readonly ReceiptState[],
  lines: ReadonlyArray<{
    receiptId?: string
    unitPriceCents: number
    quantity: number
  }>,
): string | null {
  if (
    read.receiptTotalCents === undefined ||
    read.items.length < SAME_RECEIPT_MIN_LINES
  ) {
    return null
  }
  for (const other of receipts) {
    if (other._id === read.receiptId || !isImported(other)) continue
    if (other.receiptTotalCents !== read.receiptTotalCents) continue
    const held = lines.filter((line) => line.receiptId === other._id)
    const out = Math.max(read.items.length, held.length)
    if (matchingLineCount(read.items, held) >= SAME_RECEIPT_LINE_SHARE * out) {
      return other._id
    }
  }
  return null
}
