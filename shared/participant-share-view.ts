import type {
  BillBreakdownInput,
  ItemBreakdownInput,
  ParticipantBreakdownLine,
  ParticipantTotals,
  PaymentStatus,
} from './bill-calculations'
import {
  calculateParticipantBreakdown,
  lineTotalCents,
  tipBySeat,
} from './bill-calculations'

/** How the tip is shared, in one phrase for texts and hints. */
export const TIP_SHARE_RULE_TEXT = 'според консумацията'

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
  // A seat's tip follows its food, so it needs no „1/N“. Below 0 it is the
  // Host seat evening out the Guests' rounded tips.
  if (line.kind === 'tip') {
    return line.amountCents < 0 ? 'Закръгляне на бакшиша' : 'Бакшиш'
  }
  return line.label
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
  kind: 'item' | 'tip'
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
  /** `tipBySeat(breakdownInput)`, when the caller builds several seats. */
  tips?: ReadonlyMap<string, number>
  totals: ParticipantTotals
  participantId: string
  participantLabels?: Record<string, string>
}

/** One seat's Share as printed lines: items it is on, then its tip. */
export function buildParticipantShareLines(
  input: Omit<ParticipantShareViewInput, 'totals'>,
): ParticipantShareLineView[] {
  const { breakdownInput, participantId, participantLabels, tips } = input
  const breakdown = calculateParticipantBreakdown(
    breakdownInput,
    participantId,
    tips ?? tipBySeat(breakdownInput),
  )
  return breakdown.lines.map((line, index) => {
    const key =
      line.kind === 'item' ? `item-${line.itemId}-${index}` : `tip-${index}`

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

const NO_TIPS: ReadonlyMap<string, number> = new Map()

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
  if (itemAssignments.length === 0) return 'неразпределено'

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
      // Only the item lines are read here, so no tips are needed.
      const amountCents = calculateParticipantBreakdown(
        breakdown,
        assigneeId,
        NO_TIPS,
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
  const lines: string[] = ['Артикули']

  for (const item of breakdown.items) {
    const totalCents = lineTotalCents(item)
    if (totalCents <= 0) continue

    const quantitySuffix = item.quantity > 1 ? ` ×${item.quantity}` : ''
    lines.push(`• ${item.name}${quantitySuffix}: ${formatAmount(totalCents)}`)
    lines.push(
      `  ${formatItemAssigneesText(item, breakdown, labels, formatAmount)}`,
    )
  }

  const tipCents = breakdown.tipCents ?? 0
  if (tipCents > 0) {
    lines.push(`• Бакшиш: ${formatAmount(tipCents)} (${TIP_SHARE_RULE_TEXT})`)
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
    lines.push('  (няма разпределени артикули)')
  } else {
    for (const line of view.lines) {
      lines.push(
        `  • ${line.label}${line.suffix}: ${formatAmount(line.amountCents)}`,
      )
    }
  }

  const { owedCents, paidCents } = view.totals
  lines.push(
    `  Дължи ${formatAmount(owedCents)} · Платено ${formatAmount(paidCents)} · Остатък ${formatAmount(view.remainingCents)} · ${view.statusLabel}`,
  )

  return lines
}
