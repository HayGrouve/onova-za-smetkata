import { formatEur } from '#/lib/format-currency.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import {
  EXTRA_LABELS,
  EXTRA_SHARE_RULE_TEXT,
  withExtrasText,
} from '../../shared/bill-extras.ts'
import type { QuickBill, QuickBillSummary } from '../../shared/quick-bill.ts'

/** The share text's own words, so tests check which one was used. */
export const QUICK_BILL_SHARE_COPY = {
  /** „Хляб“, „Хляб и Бира“, „Хляб, Бира, Салата и още 2“. */
  freeNames(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? ''
    if (names.length <= 3) {
      return `${names.slice(0, -1).join(', ')} и ${names.at(-1)}`
    }
    return `${names.slice(0, 3).join(', ')} и още ${names.length - 3}`
  },
  /**
   * One free Unit reads singular („Ничия: Хляб … да я поеме.“). Several lines
   * share one amount, so it reads as their sum („… и още 2, общо 12,00 €“).
   */
  free(
    names: readonly string[],
    amount: string,
    /** „с отстъпката и бакшиша“, empty when there is nothing to name. */
    withExtras: string,
    units: number,
  ): string {
    const included = withExtras ? ` ${withExtras}` : ''
    const sum = names.length > 1 ? `общо ${amount}` : amount
    const list = `${QUICK_BILL_SHARE_COPY.freeNames(names)}, ${sum}${included}.`
    return units === 1
      ? `Ничия: ${list} Някой трябва да я поеме.`
      : `Ничии: ${list} Някой трябва да ги поеме.`
  },
  /** „С отстъпка 4,00 €, такса обслужване 3,00 € и бакшиш 10%, според …“. */
  extras(extras: readonly (readonly [label: string, amount: string])[]) {
    const named = extras.map(
      ([label, amount]) => `${label.toLowerCase()} ${amount}`,
    )
    const list =
      named.length > 1
        ? `${named.slice(0, -1).join(', ')} и ${named.at(-1)}`
        : named[0]
    return `С ${list}, ${EXTRA_SHARE_RULE_TEXT}`
  },
  roundedNote: {
    plain: 'закръглено',
    withoutFree: 'закръглено, без ничиите',
  },
  rounded(amount: string, note: string): string {
    return `Събирате: ${amount} (${note})`
  },
} as const

/**
 * The quick bill as a message for the group chat. The quick bill itself is
 * thrown away, so this text is all that is left of it.
 */
export function formatQuickBillShareText(
  bill: QuickBill,
  summary: QuickBillSummary,
): string {
  const labels = buildParticipantLabels(
    summary.seats.map((seat, index) => ({
      _id: seat.id,
      name: seat.label,
      sortOrder: index,
    })),
  )
  const restaurant = bill.restaurantName.trim()
  const lines = [restaurant ? `Бърза сметка: ${restaurant}` : 'Бърза сметка']
  lines.push('')
  for (const seat of summary.seats) {
    if (seat.amountCents === 0) continue
    lines.push(
      `${labels[seat.id] ?? seat.label}: ${formatEur(seat.amountCents)}`,
    )
  }
  lines.push('')
  const { discountCents, serviceCents, tipCents } = summary.extras
  const extras: [string, string][] = []
  if (discountCents > 0) {
    extras.push([EXTRA_LABELS.discount, formatEur(discountCents)])
  }
  if (serviceCents > 0) {
    extras.push([EXTRA_LABELS.service, formatEur(serviceCents)])
  }
  if (tipCents > 0) {
    const tip =
      bill.tipCents === undefined ? `${bill.tipPercent}%` : formatEur(tipCents)
    extras.push([EXTRA_LABELS.tip, tip])
  }
  if (extras.length > 0) lines.push(QUICK_BILL_SHARE_COPY.extras(extras))
  lines.push(`Общо: ${formatEur(summary.totalCents)}`)
  if (summary.unassignedWithExtrasCents > 0) {
    lines.push(
      QUICK_BILL_SHARE_COPY.free(
        summary.unassignedNames,
        formatEur(summary.unassignedWithExtrasCents),
        withExtrasText(summary.extras),
        summary.unassignedUnits,
      ),
    )
  }
  // What people hand over once rounded, only when rounding moved an amount;
  // money nobody took never counts here.
  const rounded = summary.seats.some(
    (seat) => seat.amountCents !== seat.shareCents,
  )
  if (bill.roundForCash && rounded) {
    const note =
      summary.unassignedWithExtrasCents > 0
        ? QUICK_BILL_SHARE_COPY.roundedNote.withoutFree
        : QUICK_BILL_SHARE_COPY.roundedNote.plain
    lines.push(
      QUICK_BILL_SHARE_COPY.rounded(formatEur(summary.amountsTotalCents), note),
    )
  }
  return lines.join('\n')
}
