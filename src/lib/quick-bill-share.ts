import { formatEur } from '#/lib/format-currency.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { TIP_SHARE_RULE_TEXT } from '../../shared/participant-share-view.ts'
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
    withTip: boolean,
    units: number,
  ): string {
    const tip = withTip ? ' с бакшиша' : ''
    const sum = names.length > 1 ? `общо ${amount}` : amount
    const list = `${QUICK_BILL_SHARE_COPY.freeNames(names)}, ${sum}${tip}.`
    return units === 1
      ? `Ничия: ${list} Някой трябва да я поеме.`
      : `Ничии: ${list} Някой трябва да ги поеме.`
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
  if (summary.tipCents > 0) {
    lines.push(`С бакшиш ${bill.tipPercent}%, ${TIP_SHARE_RULE_TEXT}`)
  }
  lines.push(`Общо: ${formatEur(summary.totalCents)}`)
  if (summary.unassignedWithTipCents > 0) {
    lines.push(
      QUICK_BILL_SHARE_COPY.free(
        summary.unassignedNames,
        formatEur(summary.unassignedWithTipCents),
        summary.tipCents > 0,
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
      summary.unassignedWithTipCents > 0
        ? QUICK_BILL_SHARE_COPY.roundedNote.withoutFree
        : QUICK_BILL_SHARE_COPY.roundedNote.plain
    lines.push(
      QUICK_BILL_SHARE_COPY.rounded(formatEur(summary.amountsTotalCents), note),
    )
  }
  return lines.join('\n')
}
