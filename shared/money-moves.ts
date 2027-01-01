import { calculateBillTotals } from './bill-calculations'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from './bill-calculation-snapshot'
import type {
  BillCalculationContext,
  LoadedBillRelations,
} from './bill-calculation-snapshot'
import type { WaitingSeat } from './bill-collection'
import {
  coveringSenderOf,
  moneyStillToGiveBack,
  netSentBySeat,
} from './overpay'
import type { PaymentRecord } from './overpay'
import { extraAfterImport, extraAfterUndo } from './receipt-extras'
import { namesSeat } from './seat-removal'

/** A bill as its money is worked out. */
export interface MoneyBill extends LoadedBillRelations {
  bill: BillCalculationContext
  items: Array<LoadedBillRelations['items'][number] & { receiptId?: string }>
}

/** What the Host is about to change, as the bill would be after it. */
export type MoneyChange = (bill: MoneyBill) => MoneyBill

/** A Sent payment, as the Host would confirm it. */
export interface SentPayment {
  payerParticipantId: string
  /** Absent from an older server: then it is not counted at all. */
  seats?: readonly WaitingSeat[]
}

/** How one person stands after the change. Sums are whole, not differences. */
export interface MoneyMove {
  seatId: string
  /** Their own money, or somebody else's for them; in, or only marked. */
  how: 'paid' | 'sent' | 'covered' | 'coveredSent'
  /** Still to pay, besides what they gave. */
  owesCents: number
  backCents: number
  /** What was already to go back before the change. */
  hadBackCents: number
}

/** Under this a person's sum only rounds another way: not worth a question. */
const ASK_FROM_CENTS = 5

/** The payments there will be once the Host confirms every Sent one. */
function withSent(
  payments: LoadedBillRelations['payments'],
  sent: readonly SentPayment[],
): PaymentRecord[] {
  return [
    ...payments,
    ...sent.flatMap((request) =>
      (request.seats ?? []).map((seat) => ({
        participantId: seat.participantId,
        amountCents: seat.cents,
        // Confirmed after everything that is in now.
        paidAt: Number.MAX_SAFE_INTEGER,
        ...(seat.participantId !== request.payerParticipantId
          ? { paidByParticipantId: request.payerParticipantId }
          : {}),
      })),
    ),
  ]
}

/** What each seat owes and what each person gets back, by the one money rule. */
function positions(data: MoneyBill, payments: PaymentRecord[]) {
  const { calculationInput } = toBillCalculationSnapshot(
    { ...data, payments },
    billContextOf(data.bill),
  )
  const totals = calculateBillTotals(calculationInput)
  const back = moneyStillToGiveBack({
    totals,
    payments,
    hostParticipantId: data.bill.hostParticipantId,
  })
  return {
    owes: (id: string) => Math.max(0, totals.byParticipant[id].balanceCents),
    back: (id: string) => back.find((entry) => entry.toId === id)?.cents ?? 0,
  }
}

/**
 * Whose sum a change moves after they paid or marked it as sent, and by how
 * much. Empty when nobody's does: also when only people who have not paid get
 * another Share, or when it stays within rounding. In table order.
 */
export function moneyMoves(input: {
  bill: MoneyBill
  change: MoneyChange
  sent: readonly SentPayment[]
}): MoneyMove[] {
  const { bill } = input
  const payments = withSent(bill.payments, input.sent)
  const holders = peopleWithMoney(bill.participants, payments)
  holders.delete(bill.bill.hostParticipantId ?? '')
  if (holders.size === 0) return []

  const changed = input.change(bill)
  // Somebody removed takes every row that names them along, as on the server.
  const stays = new Set(changed.participants.map((seat) => seat._id))
  const gone = bill.participants.filter((seat) => !stays.has(seat._id))
  const before = positions(bill, payments)
  const after = positions(
    changed,
    payments.filter((row) => !gone.some((seat) => namesSeat(row, seat._id))),
  )
  const confirmed = peopleWithMoney(bill.participants, bill.payments)
  return [...changed.participants]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .filter(({ _id: id }) => holders.has(id))
    .flatMap(({ _id: seatId }) => {
      const net = (at: typeof before) => at.back(seatId) - at.owes(seatId)
      if (Math.abs(net(after) - net(before)) < ASK_FROM_CENTS) return []
      const coveredBy = (rows: typeof payments) =>
        coveringSenderOf(rows, seatId) !== null
      const how: MoneyMove['how'] = confirmed.has(seatId)
        ? coveredBy(bill.payments)
          ? 'covered'
          : 'paid'
        : coveredBy(payments)
          ? 'coveredSent'
          : 'sent'
      return [
        {
          seatId,
          how,
          owesCents: after.owes(seatId),
          backCents: after.back(seatId),
          hadBackCents: before.back(seatId),
        },
      ]
    })
}

/**
 * Who has money on the bill, less what went back to them: on their own seat,
 * or sent for somebody else's.
 */
function peopleWithMoney(
  participants: MoneyBill['participants'],
  payments: readonly PaymentRecord[],
): Set<string> {
  return new Set(
    participants
      .map((seat) => seat._id)
      .filter((id) => {
        const onSeat = payments
          .filter((payment) => payment.participantId === id)
          .reduce((sum, payment) => sum + payment.amountCents, 0)
        return onSeat > 0 || netSentBySeat(payments, id) > 0
      }),
  )
}

// ── The changes a Host can make ──────────────────────────────────────────

type ExtraCents = Pick<
  BillCalculationContext,
  'tipCents' | 'discountCents' | 'serviceCents'
>

/** Another tip, discount or service charge. */
export function changeExtras(extras: ExtraCents): MoneyChange {
  return (data) => ({ ...data, bill: { ...data.bill, ...extras } })
}

interface LineMoney {
  unitPriceCents: number
  quantity: number
}

/** A line's new price or count. Units past the count leave with their people. */
export function changeLine(
  itemId: string,
  next: Partial<LineMoney>,
): MoneyChange {
  return (data) => {
    const quantity =
      next.quantity ??
      data.items.find((item) => item._id === itemId)?.quantity ??
      0
    return {
      ...data,
      items: data.items.map((item) =>
        item._id === itemId
          ? {
              ...item,
              quantity,
              unitPriceCents: next.unitPriceCents ?? item.unitPriceCents,
            }
          : item,
      ),
      assignments: data.assignments.filter(
        (row) => row.itemId !== itemId || row.unitIndex < quantity,
      ),
    }
  }
}

function withLines(
  data: MoneyBill,
  lines: readonly LineMoney[],
  receiptId?: string,
): MoneyBill {
  return {
    ...data,
    items: [
      ...data.items,
      ...lines.map((line, index) => ({
        _id: `new-${index}`,
        name: '',
        unitPriceCents: line.unitPriceCents,
        quantity: line.quantity,
        receiptId,
      })),
    ],
  }
}

function withoutLines(data: MoneyBill, itemIds: ReadonlySet<string>) {
  return {
    ...data,
    items: data.items.filter((item) => !itemIds.has(item._id)),
    assignments: data.assignments.filter((row) => !itemIds.has(row.itemId)),
  }
}

/** One more line, nobody on it yet. */
export function addLine(line: LineMoney): MoneyChange {
  return (data) => withLines(data, [line])
}

export function removeLine(itemId: string): MoneyChange {
  return (data) => withoutLines(data, new Set([itemId]))
}

/** A person leaves, and their part of every Unit with them. */
export function removeSeat(seatId: string): MoneyChange {
  return (data) => ({
    ...data,
    participants: data.participants.filter((seat) => seat._id !== seatId),
    assignments: data.assignments.filter((row) => row.participantId !== seatId),
  })
}

/** A receipt and its part of the bill's discount and service charge. */
export interface ReceiptPart {
  _id: string
  discountCents?: number
  serviceCents?: number
  discountTyped?: boolean
  serviceTyped?: boolean
}

const PRINTED = [
  { cents: 'discountCents', typed: 'discountTyped' },
  { cents: 'serviceCents', typed: 'serviceTyped' },
] as const

/** A read receipt's lines go in, as `importScannedItems` puts them. */
export function importReceipt(input: {
  lines: readonly LineMoney[]
  printed: { discountCents: number; serviceCents: number }
  mode: 'add' | 'replace' | 'replaceReceipt'
  receipt?: ReceiptPart
}): MoneyChange {
  return (data) => {
    const { mode, receipt } = input
    const goes = data.items.filter(
      (item) =>
        mode === 'replace' ||
        (mode === 'replaceReceipt' &&
          receipt !== undefined &&
          item.receiptId === receipt._id),
    )
    const left = withoutLines(data, new Set(goes.map((item) => item._id)))
    const bill = { ...data.bill }
    for (const key of PRINTED) {
      bill[key.cents] = extraAfterImport({
        onBill: bill[key.cents] ?? 0,
        part: {
          cents: receipt?.[key.cents] ?? 0,
          typed: receipt?.[key.typed] === true,
        },
        printed: input.printed[key.cents],
        replaceAll: mode === 'replace',
        onlyReceipt: goes.length === data.items.length,
      }).onBill
    }
    return withLines({ ...left, bill }, input.lines, receipt?._id)
  }
}

/**
 * Lines of a receipt come off („Махни редовете“), or only its photo does
 * (no `itemIds`). Once no line of it is left its discount and service charge
 * go too. A line somebody is on stays, as on the server.
 */
export function takeReceiptOff(input: {
  itemIds: readonly string[]
  receipt: ReceiptPart | undefined
}): MoneyChange {
  return (data) => {
    const taken = new Set(data.assignments.map((row) => row.itemId))
    const goes = new Set(input.itemIds.filter((id) => !taken.has(id)))
    const left = withoutLines(data, goes)
    const { receipt } = input
    if (!receipt || left.items.some((item) => item.receiptId === receipt._id)) {
      return left
    }
    const bill = { ...data.bill }
    for (const key of PRINTED) {
      bill[key.cents] = extraAfterUndo({
        onBill: bill[key.cents] ?? 0,
        part: {
          cents: receipt[key.cents] ?? 0,
          typed: receipt[key.typed] === true,
        },
        linesLeft: left.items.length > 0,
      })
    }
    return { ...left, bill }
  }
}
