import { EUR_CENTS_MAX } from './validation/constants'

/**
 * The discount and the service charge each receipt prints, on a bill that may
 * hold several. The bill keeps one amount of each (what every calculation
 * reads); a receipt remembers its part of it, so reading it again swaps that
 * part and taking its lines off takes it back, never doubled, never left
 * behind. An amount the Host types covers every receipt on the bill at that
 * moment (`typed`): reading one of them again does not add to it, while a
 * receipt that comes later still adds its own.
 *
 * Each function works on one of the two amounts, in cents.
 */
export interface ReceiptExtraPart {
  /** What the receipt printed when its lines last went in. */
  cents: number
  /** The Host typed the bill's amount while this receipt was on it. */
  typed: boolean
}

export interface ExtraState {
  onBill: number
  part: ReceiptExtraPart
}

function clamp(cents: number, max = EUR_CENTS_MAX): number {
  return Math.min(max, Math.max(0, cents))
}

/** A receipt's lines go in, with the amount printed on it (0 for none). */
export function extraAfterImport({
  onBill,
  part,
  printed,
  replaceAll,
  onlyReceipt,
}: ExtraState & {
  printed: number
  /** „Замени“ swaps every line on the bill, so the old amount goes too. */
  replaceAll: boolean
  /** No lines but this receipt's are on the bill. */
  onlyReceipt: boolean
}): ExtraState {
  // The bill is this one receipt and it prints an amount: the paper settles
  // it, also over what the Host typed before.
  if (replaceAll || (onlyReceipt && printed > 0)) {
    return { onBill: clamp(printed), part: { cents: printed, typed: false } }
  }
  // With other lines on the bill nobody can tell whose part the Host typed.
  if (part.typed) return { onBill, part: { cents: printed, typed: true } }
  return {
    onBill: clamp(clamp(onBill - part.cents) + printed),
    part: { cents: printed, typed: false },
  }
}

/**
 * „Махни редовете“ took the receipt's lines off: its part goes with them. An
 * amount the Host typed over it stays as typed, since nobody can tell which
 * part of it was this receipt's, until no line is left on the bill.
 */
export function extraAfterUndo({
  onBill,
  part,
  linesLeft,
}: ExtraState & {
  /** Lines are left on the bill; with none, nothing is left to discount. */
  linesLeft: boolean
}): number {
  if (!linesLeft) return 0
  return part.typed ? onBill : clamp(onBill - part.cents)
}

/**
 * What a read says the receipt adds and takes off, checked against its own
 * numbers. A receipt may print a discount its line prices already include
 * („Спестихте 3,00“), or a charge it only mentions: an amount that keeps the
 * lines from giving the printed total, when leaving it out makes them match,
 * is left out. Otherwise the amounts stay as read and the check of the
 * totals speaks up.
 */
export function reconcileReceiptExtras(read: {
  linesCents: number
  discountCents: number
  serviceCents: number
  totalCents: number | undefined
  /** More than a bill in euro takes, for a receipt in another currency. */
  maxCents?: number
}): { discountCents: number; serviceCents: number } {
  const discountCents = clamp(read.discountCents, read.maxCents)
  const serviceCents = clamp(read.serviceCents, read.maxCents)
  if (read.totalCents === undefined) return { discountCents, serviceCents }
  const options = [
    { discountCents, serviceCents },
    { discountCents, serviceCents: 0 },
    { discountCents: 0, serviceCents },
    { discountCents: 0, serviceCents: 0 },
  ]
  return (
    options.find(
      (option) =>
        read.linesCents - option.discountCents + option.serviceCents ===
        read.totalCents,
    ) ?? options[0]
  )
}
