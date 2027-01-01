import {
  billFoodCents,
  calculateBillTotals,
  countedExtras,
  extrasForFood,
  extrasSumCents,
} from './bill-calculations'
import type {
  BillBreakdownInput,
  BillCalculationInput,
  BillExtras,
  BillTotals,
  ParticipantInput,
} from './bill-calculations'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import {
  buildClaimGroupSeatView,
  groupClaimItems,
  indexUnitMembers,
  unitKey,
} from './claim-groups'
import type { ClaimGroup, ClaimGroupSeatView, UnitRef } from './claim-groups'
import { getCoveredParticipantIds } from './combined-payment'
import { overpayBySeat } from './overpay'
import type { MoneyBack, PaymentRecord } from './overpay'

/** A seat's state on the rail and its Slip. */
export type SeatStatus = 'host' | 'paid' | 'pending' | 'owes' | 'empty'

/** A Sent Pay request that pays for a seat and awaits the Host. */
export interface SentTransfer {
  requestId: string
  totalCents: number
  /** Who sent it; a covered seat's Slip points at them. */
  payerId: string
  /** Cash the payer will hand over; absent for a transfer. */
  cash?: true
}

/** What a seat owes and has left, as one phone may know it. */
export interface SeatMoney {
  owedCents: number
  remainingCents: number
  sent: SentTransfer | null
  /** Paid above the Share, still to give back, by who sent it. */
  overpaid: MoneyBack[]
  /** Sum of `overpaid`. */
  overpaidCents: number
  /** Overpay the Host already gave back („Върнах ги“), by recipient. */
  returned: MoneyBack[]
  /**
   * The Share is 0 but the seat got money (given back, or a few cents of
   * rounding): the seat reads paid. Says no more than „paid“ does.
   */
  holdsMoney: boolean
  /**
   * Every payment the seat got, before refunds. Only the Host and the seat's
   * own phone know it; another Guest phone never sees what someone paid.
   */
  paidCents?: number
}

/**
 * Per-seat money from the bill's totals and the Sent Pay requests a phone may
 * see: the Host sees every one, a Guest phone only its own. Payment details
 * work the same way: a Guest phone (`phoneSeatIds`) sees only the overpay
 * that goes back to one of its seats, and only its own seats' payments. The
 * Host is never overpaid.
 */
export function buildSeatLedger(input: {
  totals: BillTotals
  sentRequests: ReadonlyArray<{
    _id: string
    totalCents: number
    method?: 'cash'
    payerParticipantId: string
    coveredParticipantIds?: string[]
    coveredParticipantId?: string
  }>
  payments?: readonly PaymentRecord[]
  /** A Guest phone's seats; the Host's phone leaves it out and sees all. */
  phoneSeatIds?: readonly string[]
  hostParticipantId?: string
}): Record<string, SeatMoney> {
  const sentBySeat = new Map<string, SentTransfer>()
  for (const request of input.sentRequests) {
    const sent: SentTransfer = {
      requestId: request._id,
      totalCents: request.totalCents,
      payerId: request.payerParticipantId,
      ...(request.method === 'cash' ? { cash: true as const } : {}),
    }
    sentBySeat.set(request.payerParticipantId, sent)
    for (const id of getCoveredParticipantIds(request)) {
      sentBySeat.set(id, sent)
    }
  }

  const knows = (seatId: string) =>
    input.phoneSeatIds === undefined || input.phoneSeatIds.includes(seatId)
  const visible = (back: MoneyBack) => knows(back.toId)

  // Rounding counts per sender across the whole bill, before any filter.
  const overpay = overpayBySeat({
    totals: input.totals,
    payments: input.payments ?? [],
    hostParticipantId: input.hostParticipantId,
  })
  const ledger: Record<string, SeatMoney> = {}
  for (const [id, totals] of Object.entries(input.totals.byParticipant)) {
    const money = overpay.get(id) ?? {
      open: [],
      returned: [],
      paidCents: totals.paidCents,
    }
    const overpaid = money.open.filter(visible)
    ledger[id] = {
      owedCents: totals.owedCents,
      // Every seat's remaining, also on a Guest phone: paying for others and
      // the seat picker need it. It is what is left, not who paid what; the
      // payments themselves (`paidCents`, overpay) stay with the seat's phone.
      remainingCents: Math.max(0, totals.balanceCents),
      sent: sentBySeat.get(id) ?? null,
      overpaid,
      overpaidCents: overpaid.reduce((sum, back) => sum + back.cents, 0),
      returned: money.returned.filter(visible),
      holdsMoney:
        id !== input.hostParticipantId &&
        totals.owedCents === 0 &&
        totals.paidCents > 0,
      ...(knows(id) ? { paidCents: money.paidCents } : {}),
    }
  }
  return ledger
}

/**
 * The one rule for a seat's Slip: the Host never owes; a sent transfer waits;
 * a seat that paid its Share — or more — is paid.
 */
export function seatStatus(input: {
  isHost: boolean
  money: SeatMoney | undefined
}): SeatStatus {
  if (input.isHost) return 'host'
  const money = input.money
  if (!money) return 'empty'
  if (money.sent) return 'pending'
  if (money.overpaidCents > 0) return 'paid'
  if (money.owedCents > 0 && money.remainingCents === 0) return 'paid'
  if (money.holdsMoney) return 'paid'
  if (money.remainingCents > 0) return 'owes'
  return 'empty'
}

export interface LiveReceiptSeat {
  id: string
  name: string
  status: SeatStatus
  /** A phone holds this seat right now. */
  joined: boolean
  /** Units this seat is on; a shared Unit counts for each member. */
  unitCount: number
  owedCents: number
  remainingCents: number
  sent: SentTransfer | null
  overpaid: MoneyBack[]
  overpaidCents: number
  returned: MoneyBack[]
  /** Known to the Host and the seat's own phone only (see `SeatMoney`). */
  paidCents?: number
}

/**
 * One short line under a seat on the rail: „на масата, 3 бр.“. A seat a phone
 * added itself has opened the link, so away it is just closed.
 */
export function seatPresenceLabel(
  seat: Pick<LiveReceiptSeat, 'status' | 'joined' | 'unitCount'>,
  options: { addedByGuest?: boolean } = {},
): string {
  if (seat.status === 'host') return 'домакин'
  if (seat.status === 'paid') return 'платено'
  if (seat.status === 'pending') return 'чака потвърждение'
  if (seat.joined) return `на масата, ${seat.unitCount} бр.`
  return options.addedByGuest ? 'излезе' : 'линкът още не е отворен'
}

export interface LiveReceiptInput extends BillExtras {
  participants: ReadonlyArray<{ _id: string; name: string; sortOrder: number }>
  items: ReadonlyArray<{
    _id: string
    name: string
    quantity: number
    sortOrder: number
    unitPriceCents: number
  }>
  assignments: ReadonlyArray<{
    itemId: string
    participantId: string
    unitIndex: number
  }>
  hostParticipantId?: string
  /** What each seat owes and has left, as this phone may know it. */
  seatMoney: Partial<Record<string, SeatMoney>>
  /** Seats a phone holds right now. */
  joinedSeatIds: readonly string[]
}

export interface LiveReceipt {
  /** One line per Claim group, in receipt order. */
  lines: ClaimGroup[]
  /** Who is on a Unit. */
  membersOf: (unit: UnitRef) => string[]
  /** A line as one seat sees it: free Units, its own, shared ones. */
  lineFor: (line: ClaimGroup, seatId: string) => ClaimGroupSeatView
  subtotalCents: number
  /** Discount, service charge and tip, as they count on these lines. */
  extras: Required<BillExtras>
  totalUnits: number
  freeUnits: number
  freeCents: number
  /** What the Host would pay for the free Units (`freeUnitsShareCents`). */
  freeWithExtrasCents: number
  /** Seats in table order, for Unit splits and seat pickers. */
  seatOrder: ParticipantInput[]
  /** The people around the table, in table order. */
  seats: LiveReceiptSeat[]
  seat: (id: string) => LiveReceiptSeat | undefined
  /**
   * Outstanding: what is still to collect, Guests' balances plus the free
   * Units with their extras (somebody still has to pay those). The Host's own
   * seat never is Outstanding.
   */
  outstandingCents: number
  /** Input for one seat's Share lines. */
  breakdownInput: BillBreakdownInput
}

/**
 * The one sum of the free Units: what the Host's Share grows by when they take
 * them all, so the dock, „Остават“ and the closing question never differ by a
 * cent. A Host who has nothing yet may carry a cent or two of the others'
 * rounding; they count here, the first Units bring them along.
 */
function freeUnitsShareCents(
  input: BillCalculationInput,
  free: readonly UnitRef[],
): number {
  const hostId = input.hostParticipantId
  const foodCents = billFoodCents(input.items)
  if (!input.participants.some((seat) => seat.id === hostId) || !hostId) {
    const priceOf = new Map(
      input.items.map((item) => [item.id, item.unitPriceCents]),
    )
    const freeCents = free.reduce(
      (sum, unit) => sum + (priceOf.get(unit.itemId) ?? 0),
      0,
    )
    return (
      freeCents + extrasSumCents(extrasForFood(freeCents, foodCents, input))
    )
  }
  const shareWith = (assignments: BillCalculationInput['assignments']) =>
    calculateBillTotals({ ...input, assignments }).byParticipant[hostId]
      .owedCents
  const hasSomething = input.assignments.some(
    (row) => row.participantId === hostId,
  )
  return (
    shareWith([
      ...input.assignments,
      ...free.map((unit) => ({ ...unit, participantId: hostId })),
    ]) - (hasSomething || foodCents <= 0 ? shareWith(input.assignments) : 0)
  )
}

/**
 * The Live receipt as one phone sees it. The Host's phone and a Guest's phone
 * build it from the same rules; only `seatMoney` differs, by what each may know.
 */
export function buildLiveReceipt(input: LiveReceiptInput): LiveReceipt {
  const lines = groupClaimItems(
    input.items.map((item) => ({
      id: item._id,
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      sortOrder: item.sortOrder,
    })),
  )
  const assignments = input.assignments.map((assignment) => ({
    itemId: assignment.itemId,
    participantId: assignment.participantId,
    unitIndex: assignment.unitIndex,
  }))
  const membersByUnit = indexUnitMembers(assignments)
  const membersOf = (unit: UnitRef) => membersByUnit.get(unitKey(unit)) ?? []

  let totalUnits = 0
  let freeCents = 0
  const free: UnitRef[] = []
  for (const line of lines) {
    for (const unit of line.units) {
      totalUnits += 1
      if (membersOf(unit).length === 0) {
        free.push(unit)
        freeCents += line.unitPriceCents
      }
    }
  }

  const { breakdownInput, calculationInput } = toBillCalculationSnapshot(
    {
      participants: [...input.participants],
      items: [...input.items],
      assignments,
      payments: [],
    },
    input,
  )
  const seatOrder = breakdownInput.participants
  const subtotalCents = billFoodCents(breakdownInput.items)
  const extras = countedExtras(subtotalCents, input)
  const freeWithExtrasCents =
    free.length > 0 ? freeUnitsShareCents(calculationInput, free) : 0

  const unitCounts = new Map<string, number>()
  for (const assignment of assignments) {
    unitCounts.set(
      assignment.participantId,
      (unitCounts.get(assignment.participantId) ?? 0) + 1,
    )
  }
  const joined = new Set(input.joinedSeatIds)
  const seats: LiveReceiptSeat[] = [...input.participants]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((participant) => {
      const money = input.seatMoney[participant._id]
      return {
        id: participant._id,
        name: participant.name,
        status: seatStatus({
          isHost: participant._id === input.hostParticipantId,
          money,
        }),
        joined: joined.has(participant._id),
        unitCount: unitCounts.get(participant._id) ?? 0,
        owedCents: money?.owedCents ?? 0,
        remainingCents: money?.remainingCents ?? 0,
        sent: money?.sent ?? null,
        overpaid: money?.overpaid ?? [],
        overpaidCents: money?.overpaidCents ?? 0,
        returned: money?.returned ?? [],
        paidCents: money?.paidCents,
      }
    })
  const seatsById = new Map(seats.map((seat) => [seat.id, seat]))

  return {
    lines,
    membersOf,
    lineFor: (line, seatId) =>
      buildClaimGroupSeatView({
        group: line,
        assignments,
        seatId,
        participants: seatOrder,
      }),
    subtotalCents,
    extras,
    totalUnits,
    freeUnits: free.length,
    freeCents,
    seatOrder,
    seats,
    seat: (id) => seatsById.get(id),
    freeWithExtrasCents,
    outstandingCents:
      freeWithExtrasCents +
      seats.reduce(
        (sum, seat) =>
          seat.status === 'host' ? sum : sum + seat.remainingCents,
        0,
      ),
    breakdownInput,
  }
}
