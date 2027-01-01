import type {
  BillBreakdownInput,
  ParticipantTotals,
} from '../../shared/bill-calculations.ts'
import { extrasBySeat } from '../../shared/bill-calculations.ts'
import {
  readsAsDefaultBillName,
  shownBillName,
} from '../../shared/default-bill-name.ts'
import { copyToClipboard } from './copy-to-clipboard.ts'
import { formatEur } from './format-currency.ts'
import {
  buildParticipantShareView,
  formatBillItemsSectionText,
  formatParticipantShareSectionText,
} from '../../shared/participant-share-view.ts'

function formatShareAmount(cents: number): string {
  return formatEur(cents)
}

export interface ShareParticipantLine {
  id: string
  label: string
  sortOrder: number
  totals: ParticipantTotals
}

export interface BillShareInput {
  restaurantName: string
  date: Date
  note?: string
  billTotalCents: number
  breakdown: BillBreakdownInput
  participants: ShareParticipantLine[]
}

const dateFormatter = new Intl.DateTimeFormat('bg-BG', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

export function formatBillShareText(input: BillShareInput): string {
  const name = shownBillName({
    restaurantName: input.restaurantName,
    date: input.date.getTime(),
  })
  const labels = Object.fromEntries(
    input.participants.map((participant) => [
      participant.id,
      participant.label,
    ]),
  )
  const sortedParticipants = [...input.participants].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  )

  const sections: string[] = [
    // „Сметка 31.12“ says it already.
    readsAsDefaultBillName(name) ? name : `Сметка: ${name}`,
    dateFormatter.format(input.date),
  ]

  const trimmedNote = input.note?.trim()
  if (trimmedNote) {
    sections.push(`Коментар: ${trimmedNote}`)
  }

  sections.push('')
  sections.push(
    ...formatBillItemsSectionText(input.breakdown, labels, formatShareAmount),
  )
  sections.push('')
  sections.push(`Общо: ${formatShareAmount(input.billTotalCents)}`)
  sections.push('')
  sections.push('Участници')

  const extras = extrasBySeat(input.breakdown)
  for (const participant of sortedParticipants) {
    const view = buildParticipantShareView({
      breakdownInput: input.breakdown,
      extras,
      totals: participant.totals,
      participantId: participant.id,
      participantLabels: labels,
    })

    sections.push('')
    sections.push(
      ...formatParticipantShareSectionText(
        participant.label,
        view,
        formatShareAmount,
      ),
    )
  }

  return sections.join('\n')
}

/** Throws an `AbortError` when the share sheet is closed, any other error when the text went nowhere. */
export async function shareOrCopyText(
  text: string,
  title: string,
): Promise<'shared' | 'copied'> {
  if (typeof navigator !== 'undefined' && 'share' in navigator) {
    try {
      await navigator.share({ title, text })
      return 'shared'
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
    }
  }
  if (!(await copyToClipboard(text))) throw new Error('Copy failed')
  return 'copied'
}
