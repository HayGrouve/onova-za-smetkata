import { withPrintedExtras } from './bill-receipts'
import type { PrintedExtras } from './bill-receipts'
import { validateItemAddArgs } from './item-schema'

/** One line as the receipt scan read it. */
export interface ScannedLine {
  name: string
  unitPriceCents: number
  quantity: number
  confidence: 'high' | 'low'
}

export function scanLinesTotalCents(
  lines: ReadonlyArray<Pick<ScannedLine, 'unitPriceCents' | 'quantity'>>,
): number {
  return lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0)
}

/**
 * How far the lines, with the discount and service charge the receipt prints,
 * miss its total, to the cent (as the check under the lines on the bill). No
 * printed total: nothing to miss.
 */
export function scanTotalsGapCents(
  linesCents: number,
  receiptTotalCents: number | undefined,
  extras: PrintedExtras = {},
): number {
  return receiptTotalCents === undefined
    ? 0
    : withPrintedExtras(linesCents, extras) - receiptTotalCents
}

/**
 * Whether a finished scan can go onto the bill without the Host checking it:
 * it read at least one line, every line is read with certainty and could be
 * added by hand as it stands (a name, a price above zero), and the lines add
 * up to the total printed on the receipt, its discount and service charge
 * counted. Anything else opens the review, and so does a receipt in another
 * currency: the Host sees its amounts and the rate first.
 */
export function isScanTrustworthy(
  scan: PrintedExtras & {
    items: readonly ScannedLine[]
    receiptTotalCents?: number
    foreign?: object
  },
): boolean {
  const { items, receiptTotalCents } = scan
  if (scan.foreign) return false
  if (items.length === 0) return false
  if (receiptTotalCents === undefined || receiptTotalCents <= 0) return false
  for (const item of items) {
    if (item.confidence !== 'high') return false
    if (item.unitPriceCents <= 0) return false
    if (!validateItemAddArgs(item).ok) return false
  }
  return (
    scanTotalsGapCents(scanLinesTotalCents(items), receiptTotalCents, scan) ===
    0
  )
}
