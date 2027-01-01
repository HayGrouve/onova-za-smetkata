import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import {
  CLOSE_BLOCKED_COPY,
  getCloseBlockedCopy,
} from '#/lib/destructive-action-copy.ts'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { getCloseCopy } from '#/lib/table-dock-copy.ts'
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
import { coveringSenderOf } from '../../shared/overpay.ts'
import { countFreeUnits } from '../../shared/unit-coverage.ts'

export interface CloseSeat {
  label: string
  status: SeatStatus
  balanceCents: number
  /** The Sent transfer that waits on this seat. */
  requestId?: string
}

export interface CloseBlockers {
  /** Free Units are among the reasons: „Покажи“ leads to „Маса“. */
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

interface StoredBill {
  bill: Parameters<typeof billContextOf>[0]
  participants: ReadonlyArray<{ _id: string; name: string; sortOrder: number }>
  items: SnapshotSource['items']
  assignments: SnapshotSource['assignments']
  payments: SnapshotSource['payments']
  sentRequests: Parameters<typeof buildSeatLedger>[0]['sentRequests']
}

/** Every seat's money from the bill as stored, in table order. */
function seatsOfBill(input: StoredBill) {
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
  return {
    calculationInput,
    labelOf: (id: string) => labels[id] ?? 'Участник',
    seats: participants.map(({ _id }) => ({
      id: _id,
      label: labels[_id],
      status: seatStatus({ isHost: _id === hostId, money: ledger[_id] }),
      totals: totals.byParticipant[_id],
      requestId: ledger[_id].sent?.requestId,
    })),
  }
}

/** The same reasons from the bill as stored, for the header menu. */
export function closeBlockersOfBill(input: StoredBill): CloseBlockers | null {
  const { calculationInput, seats } = seatsOfBill(input)
  return buildCloseBlockers({
    freeUnits: countFreeUnits(
      calculationInput.items,
      calculationInput.assignments,
    ),
    validationErrors: validateBillForFinalize(calculationInput),
    seats: seats.map(({ label, status, totals, requestId }) => ({
      label,
      status,
      balanceCents: totals.balanceCents,
      requestId,
    })),
  })
}

/** „Приключваш ли?“, the one question before closing: dock and header menu. */
export function closeQuestionOfBill(input: StoredBill): ConfirmOptions {
  const { seats, labelOf } = seatsOfBill(input)
  return getCloseCopy(
    seats.map(({ id, label, status, totals }) => {
      const sender = coveringSenderOf(input.payments, id)
      return {
        id,
        label,
        status,
        units: input.assignments.filter((row) => row.participantId === id)
          .length,
        paidCents: totals.paidCents,
        paidByLabel: sender ? labelOf(sender) : null,
        owedCents: totals.owedCents,
      }
    }),
  )
}
