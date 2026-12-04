import { formatEur } from '#/lib/format-currency.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { TIP_SHARE_RULE_TEXT } from '../../shared/participant-share-view.ts'
import type { QuickBill, QuickBillSummary } from '../../shared/quick-bill.ts'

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
    const withTip = summary.tipCents > 0 ? ' с бакшиша' : ''
    lines.push(
      `Ничии бройки: ${formatEur(summary.unassignedWithTipCents)}${withTip}. Някой трябва да ги поеме.`,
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
        ? 'закръглено, без ничиите'
        : 'закръглено'
    lines.push(`Събирате: ${formatEur(summary.amountsTotalCents)} (${note})`)
  }
  return lines.join('\n')
}
