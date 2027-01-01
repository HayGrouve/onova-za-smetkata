import type {
  BillBreakdownInput,
  ItemBreakdownInput,
  ParticipantBreakdownLine,
  ParticipantTotals,
  PaymentStatus,
  SeatExtras,
} from './bill-calculations'
import {
  billFoodCents,
  calculateParticipantBreakdown,
  extrasBySeat,
  lineTotalCents,
} from './bill-calculations'
import {
  EXTRA_LABELS,
  EXTRA_SHARE_RULE_TEXT,
  billExtraRows,
} from './bill-extras'
import type { ExtraKind } from './bill-extras'
import { freeUnitsWord } from './unit-coverage'

/** The Host seat evening out the Guests' rounded parts. */
const ROUNDING_LABELS: Record<ExtraKind, string> = {
  discount: 'Закръгляне на отстъпката',
  service: 'Закръгляне на таксата',
  tip: 'Закръгляне на бакшиша',
}

const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  unpaid: 'неплатено',
  partial: 'частично',
  paid: 'платено',
}

export function paymentStatusLabel(status: PaymentStatus): string {
  return PAYMENT_STATUS_LABELS[status]
}

export function formatBreakdownLineLabel(
  line: ParticipantBreakdownLine,
): string {
  if (line.kind === 'item') return line.label
  // A seat's extras follow its food, so they need no „1/N“. One going the
  // wrong way is the Host seat evening out the Guests' rounding.
  const wrongWay =
    line.kind === 'discount' ? line.amountCents > 0 : line.amountCents < 0
  return (wrongWay ? ROUNDING_LABELS : EXTRA_LABELS)[line.kind]
}

export function formatBreakdownLineUnitsText(
  line: ParticipantBreakdownLine,
): string | undefined {
  if (line.kind !== 'item') return undefined
  if (line.units === undefined || line.totalUnits === undefined)
    return undefined
  if (line.totalUnits <= 1) return undefined
  return `${line.units} от ${line.totalUnits}`
}

export function formatBreakdownLineSharedText(
  line: ParticipantBreakdownLine,
  labels?: Record<string, string>,
): string | undefined {
  if (line.kind !== 'item') return undefined
  if (line.sharedWithCount === undefined || line.sharedWithCount <= 0) {
    return undefined
  }

  const ids = line.sharedWithParticipantIds ?? []
  if (labels && ids.length > 0) {
    const names = ids.map((id) => labels[id] ?? 'Участник')
    return `Споделено с ${names.join(', ')}`
  }
  return `Споделено с ${line.sharedWithCount}`
}

function formatBreakdownLineSharedSuffix(
  line: ParticipantBreakdownLine,
  labels?: Record<string, string>,
): string | undefined {
  if (line.kind !== 'item') return undefined
  if (line.sharedWithCount === undefined || line.sharedWithCount <= 0) {
    return undefined
  }

  const ids = line.sharedWithParticipantIds ?? []
  if (labels && ids.length > 0) {
    const names = ids.map((id) => labels[id] ?? 'Участник')
    return `споделено с ${names.join(', ')}`
  }
  return `споделено с ${line.sharedWithCount}`
}

export function formatBreakdownLineSuffix(
  line: ParticipantBreakdownLine,
  labels?: Record<string, string>,
): string {
  if (line.kind !== 'item') return ''

  const parts: string[] = []
  const unitsText = formatBreakdownLineUnitsText(line)
  if (unitsText) parts.push(unitsText)

  const sharedSuffix = formatBreakdownLineSharedSuffix(line, labels)
  if (sharedSuffix) parts.push(sharedSuffix)

  return parts.length > 0 ? ` · ${parts.join(' · ')}` : ''
}

export interface ParticipantShareLineView {
  key: string
  kind: ParticipantBreakdownLine['kind']
  label: string
  unitsText?: string
  sharedText?: string
  suffix: string
  amountCents: number
}

export interface ParticipantShareView {
  participantId: string
  totals: ParticipantTotals
  statusLabel: string
  remainingCents: number
  lines: ParticipantShareLineView[]
  isEmpty: boolean
  participantCount: number
}

export interface ParticipantShareViewInput {
  breakdownInput: BillBreakdownInput
  /** `extrasBySeat(breakdownInput)`, when the caller builds several seats. */
  extras?: ReadonlyMap<string, SeatExtras>
  totals: ParticipantTotals
  participantId: string
  participantLabels?: Record<string, string>
}

/** One seat's Share as printed lines: items it is on, then its extras. */
export function buildParticipantShareLines(
  input: Omit<ParticipantShareViewInput, 'totals'>,
): ParticipantShareLineView[] {
  const { breakdownInput, participantId, participantLabels, extras } = input
  const breakdown = calculateParticipantBreakdown(
    breakdownInput,
    participantId,
    extras ?? extrasBySeat(breakdownInput),
  )
  return breakdown.lines.map((line, index) => {
    const key =
      line.kind === 'item'
        ? `item-${line.itemId}-${index}`
        : `${line.kind}-${index}`

    return {
      key,
      kind: line.kind,
      label: formatBreakdownLineLabel(line),
      unitsText:
        line.kind === 'item' ? formatBreakdownLineUnitsText(line) : undefined,
      sharedText:
        line.kind === 'item'
          ? formatBreakdownLineSharedText(line, participantLabels)
          : undefined,
      suffix:
        line.kind === 'item'
          ? formatBreakdownLineSuffix(line, participantLabels)
          : '',
      amountCents: line.amountCents,
    }
  })
}

export function buildParticipantShareView(
  input: ParticipantShareViewInput,
): ParticipantShareView {
  const { breakdownInput, totals, participantId } = input
  const lines = buildParticipantShareLines(input)
  const participantCount = breakdownInput.participants.length

  return {
    participantId,
    totals,
    statusLabel: paymentStatusLabel(totals.status),
    remainingCents: Math.max(0, totals.balanceCents),
    lines,
    isEmpty: lines.length === 0,
    participantCount,
  }
}

const NO_EXTRAS: ReadonlyMap<string, SeatExtras> = new Map()

function labelForParticipant(
  participantId: string,
  labels: Record<string, string>,
): string {
  return labels[participantId] ?? 'Участник'
}

function formatItemAssigneesText(
  item: ItemBreakdownInput,
  breakdown: BillBreakdownInput,
  labels: Record<string, string>,
  formatAmount: (cents: number) => string,
): string {
  const itemAssignments = breakdown.assignments.filter(
    (assignment) => assignment.itemId === item.id,
  )
  if (itemAssignments.length === 0) {
    return freeUnitsWord(item.quantity).toLowerCase()
  }

  const byParticipant = new Map<string, number>()
  for (const assignment of itemAssignments) {
    byParticipant.set(
      assignment.participantId,
      (byParticipant.get(assignment.participantId) ?? 0) + 1,
    )
  }

  const sorted = [...byParticipant.entries()].sort(
    (a, b) =>
      (breakdown.participants.find((participant) => participant.id === a[0])
        ?.sortOrder ?? 0) -
      (breakdown.participants.find((participant) => participant.id === b[0])
        ?.sortOrder ?? 0),
  )

  return sorted
    .map(([assigneeId, unitsJoined]) => {
      // Only the item lines are read here, so no extras are needed.
      const amountCents = calculateParticipantBreakdown(
        breakdown,
        assigneeId,
        NO_EXTRAS,
      )
        .lines.filter((line) => line.kind === 'item' && line.itemId === item.id)
        .reduce((sum, line) => sum + line.amountCents, 0)
      const name = labelForParticipant(assigneeId, labels)
      if (item.quantity > 1) {
        return `${name} ${unitsJoined} бр. (${formatAmount(amountCents)})`
      }
      return `${name} (${formatAmount(amountCents)})`
    })
    .join(' · ')
}

export function formatBillItemsSectionText(
  breakdown: BillBreakdownInput,
  labels: Record<string, string>,
  formatAmount: (cents: number) => string,
): string[] {
  const lines: string[] = ['Редове']

  for (const item of breakdown.items) {
    const totalCents = lineTotalCents(item)
    if (totalCents <= 0) continue

    const quantitySuffix = item.quantity > 1 ? ` ×${item.quantity}` : ''
    lines.push(`• ${item.name}${quantitySuffix}: ${formatAmount(totalCents)}`)
    lines.push(
      `  ${formatItemAssigneesText(item, breakdown, labels, formatAmount)}`,
    )
  }

  for (const row of billExtraRows(billFoodCents(breakdown.items), breakdown)) {
    lines.push(
      `• ${EXTRA_LABELS[row.kind]}: ${formatAmount(row.amountCents)} (${EXTRA_SHARE_RULE_TEXT})`,
    )
  }

  return lines
}

export function formatParticipantShareSectionText(
  participantLabel: string,
  view: ParticipantShareView,
  formatAmount: (cents: number) => string,
): string[] {
  const lines: string[] = [`▸ ${participantLabel}`]

  if (view.isEmpty) {
    lines.push('  (няма разпределени редове)')
  } else {
    for (const line of view.lines) {
      lines.push(
        `  • ${line.label}${line.suffix}: ${formatAmount(line.amountCents)}`,
      )
    }
  }

  const { owedCents, paidCents } = view.totals
  lines.push(
    `  Дължи ${formatAmount(owedCents)} · Платено ${formatAmount(paidCents)} · Остават ${formatAmount(view.remainingCents)} · ${view.statusLabel}`,
  )

  return lines
}
