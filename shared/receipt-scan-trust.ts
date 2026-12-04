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
 * Whether the lines miss the total printed on the receipt, to the cent (as
 * the check under the lines on the bill). No printed total: nothing to miss.
 */
export function scanTotalsDiffer(
  linesCents: number,
  receiptTotalCents: number | undefined,
): boolean {
  return receiptTotalCents !== undefined && linesCents !== receiptTotalCents
}

/**
 * Whether a finished scan can go onto the bill without the Host checking it:
 * it read at least one line, every line is read with certainty and could be
 * added by hand as it stands (a name, a price above zero), and the lines add
 * up to the total printed on the receipt. Anything else opens the review.
 */
export function isScanTrustworthy(scan: {
  items: readonly ScannedLine[]
  receiptTotalCents?: number
}): boolean {
  const { items, receiptTotalCents } = scan
  if (items.length === 0) return false
  if (receiptTotalCents === undefined || receiptTotalCents <= 0) return false
  for (const item of items) {
    if (item.confidence !== 'high') return false
    if (item.unitPriceCents <= 0) return false
    if (!validateItemAddArgs(item).ok) return false
  }
  return !scanTotalsDiffer(scanLinesTotalCents(items), receiptTotalCents)
}

/**
 * The review row to show first: the first line still in that is uncertain or
 * cannot be added as it stands. Null when every line looks right (a totals
 * mismatch alone is shown at the top of the review).
 */
export function firstScanProblemIndex(
  rows: ReadonlyArray<{
    confidence: 'high' | 'low'
    invalid: boolean
    removed?: boolean
  }>,
): number | null {
  const index = rows.findIndex(
    (row) => !row.removed && (row.invalid || row.confidence === 'low'),
  )
  return index === -1 ? null : index
}
