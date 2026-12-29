import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import {
  CLOSE_BLOCKED_COPY,
  getCloseBlockedCopy,
} from '#/lib/destructive-action-copy.ts'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot.ts'
import {
  calculateBillTotals,
  validateBillForFinalize,
} from '../../shared/bill-calculations.ts'
import type { ValidationError } from '../../shared/bill-calculations.ts'
import { buildSeatLedger, seatStatus } from '../../shared/live-receipt.ts'
import type { SeatStatus } from '../../shared/live-receipt.ts'
import { countFreeUnits } from '../../shared/unit-coverage.ts'

export interface CloseSeat {
  label: string
  status: SeatStatus
  balanceCents: number
  /** The Sent transfer that waits on this seat. */
  requestId?: string
}

export interface CloseBlockers {
  /** For the footer, without who waits: the payment above it says that. */
  glimpse: string[]
  /** Free Units are among the reasons: „Покажи“ leads to На масата. */
  leadsToTable: boolean
  /** „Още не можеш да приключиш“, with every reason. */
  copy: ConfirmOptions
}

/**
 * Why „Приключи“ cannot close yet, one sentence each: free Units first,
 * counted as the receipt counts them, then what the bill misses, then the
 * people. Null when nothing blocks; money to give back never does.
 */
export function buildCloseBlockers(input: {
  freeUnits: number
  validationErrors: readonly ValidationError[]
  /** In table order. */
  seats: readonly CloseSeat[]
}): CloseBlockers | null {
  const leadsToTable = input.freeUnits > 0
  const missing = [
    ...(leadsToTable ? [CLOSE_BLOCKED_COPY.freeUnits(input.freeUnits)] : []),
    // Unpaid people and free Units have sentences of their own.
    ...input.validationErrors
      .filter(
        (error) =>
          error.code !== 'unpaid_participants' && error.code !== 'empty_units',
      )
      .map((error) => error.message),
  ]
  const owes = (seat: CloseSeat) =>
    CLOSE_BLOCKED_COPY.owes(
      seat.label,
      formatEur(Math.max(0, seat.balanceCents)),
    )
  const unpaid = input.seats.filter(
    (seat) => seat.status === 'owes' || seat.status === 'pending',
  )
  const all = [
    ...missing,
    ...unpaid.map((seat) =>
      seat.status === 'pending'
        ? CLOSE_BLOCKED_COPY.waits(seat.label)
        : owes(seat),
    ),
  ]
  if (all.length === 0) return null
  return {
    glimpse: [
      ...missing,
      ...unpaid.filter((seat) => seat.status === 'owes').map(owes),
    ],
    leadsToTable,
    copy: getCloseBlockedCopy({
      open: all,
      leadsToFix: leadsToTable,
      waiting: new Set(
        unpaid.flatMap((seat) =>
          seat.status === 'pending' && seat.requestId ? [seat.requestId] : [],
        ),
      ).size,
    }),
  }
}

type SnapshotSource = Parameters<typeof toBillCalculationSnapshot>[0]

/** The same reasons from the bill as stored, for the header menu. */
export function closeBlockersOfBill(input: {
  bill: Parameters<typeof billContextOf>[0] & { restaurantName: string }
  participants: ReadonlyArray<{ _id: string; name: string; sortOrder: number }>
  items: SnapshotSource['items']
  assignments: SnapshotSource['assignments']
  payments: SnapshotSource['payments']
  sentRequests: Parameters<typeof buildSeatLedger>[0]['sentRequests']
}): CloseBlockers | null {
  const participants = [...input.participants].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  )
  const { calculationInput } = toBillCalculationSnapshot(
    {
      participants,
      items: input.items,
      assignments: input.assignments,
      payments: input.payments,
    },
    billContextOf(input.bill),
  )
  const totals = calculateBillTotals(calculationInput)
  const hostId = calculationInput.hostParticipantId
  const ledger = buildSeatLedger({
    totals,
    sentRequests: input.sentRequests,
    payments: input.payments,
    hostParticipantId: hostId,
  })
  const labels = buildParticipantLabels(participants)
  return buildCloseBlockers({
    freeUnits: countFreeUnits(
      calculationInput.items,
      calculationInput.assignments,
    ),
    validationErrors: validateBillForFinalize({
      ...calculationInput,
      restaurantName: input.bill.restaurantName,
    }),
    seats: participants.map(({ _id, name }) => ({
      label: labels[_id] ?? name,
      status: seatStatus({ isHost: _id === hostId, money: ledger[_id] }),
      balanceCents: totals.byParticipant[_id].balanceCents,
      requestId: ledger[_id].sent?.requestId,
    })),
  })
}
