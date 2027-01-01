import { countedExtras } from './bill-calculations'
import type { BillExtras } from './bill-calculations'

/**
 * How a bill's extras read and how a percent of one is worked out. The money
 * itself (who carries how much) is `extrasBySeat` in `bill-calculations.ts`.
 */

export type ExtraKind = 'discount' | 'service' | 'tip'

export const EXTRA_LABELS: Record<ExtraKind, string> = {
  discount: 'Отстъпка',
  service: 'Такса обслужване',
  tip: 'Бакшиш',
}

/** How every extra is shared, in one phrase for texts and hints. */
export const EXTRA_SHARE_RULE_TEXT = 'според консумацията'

/**
 * What a percent of each extra is taken of: a discount of the lines as
 * printed; the service charge and the tip of the lines after the discount
 * (what the food really costs), and never of each other.
 */
export function percentBaseCents(
  kind: ExtraKind,
  foodCents: number,
  extras: BillExtras,
): number {
  if (kind === 'discount') return Math.max(0, foodCents)
  return foodCents - countedExtras(foodCents, extras).discountCents
}

export function centsFromPercent(baseCents: number, percent: number): number {
  if (baseCents <= 0) return 0
  return Math.round((baseCents * percent) / 100)
}

/** The whole percent that gives exactly this much, to the cent; 0 when none does. */
function exactPercentOf(cents: number, baseCents: number): number {
  if (baseCents <= 0) return 0
  const percent = Math.round((cents / baseCents) * 100)
  return centsFromPercent(baseCents, percent) === cents ? percent : 0
}

export interface ExtraRow {
  kind: ExtraKind
  label: string
  /** What it does to the total: a discount is below 0. */
  amountCents: number
}

/** The extras a bill has, as rows between its lines and „Общо“. */
export function billExtraRows(
  foodCents: number,
  extras: BillExtras,
): ExtraRow[] {
  const counted = countedExtras(foodCents, extras)
  // „10%“ over a tap that gives another amount for 10% would be wrong twice.
  const tipPercent = exactPercentOf(
    counted.tipCents,
    percentBaseCents('tip', foodCents, extras),
  )
  const rows: ExtraRow[] = [
    {
      kind: 'discount',
      label: EXTRA_LABELS.discount,
      amountCents: -counted.discountCents,
    },
    {
      kind: 'service',
      label: EXTRA_LABELS.service,
      amountCents: counted.serviceCents,
    },
    {
      kind: 'tip',
      label:
        tipPercent > 0
          ? `${EXTRA_LABELS.tip} ${tipPercent}%`
          : EXTRA_LABELS.tip,
      amountCents: counted.tipCents,
    },
  ]
  return rows.filter((row) => row.amountCents !== 0)
}

/** „с бакшиша“, „с отстъпката и бакшиша“: what an amount already includes. */
export function withExtrasText(extras: BillExtras): string {
  const names = [
    ...((extras.discountCents ?? 0) > 0 ? ['отстъпката'] : []),
    ...((extras.serviceCents ?? 0) > 0 ? ['таксата'] : []),
    ...((extras.tipCents ?? 0) > 0 ? ['бакшиша'] : []),
  ]
  if (names.length === 0) return ''
  if (names.length === 1) return `с ${names[0]}`
  return `с ${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`
}
