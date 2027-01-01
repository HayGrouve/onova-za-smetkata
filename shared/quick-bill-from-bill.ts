import { billFoodCents } from './bill-calculations'
import { centsFromPercent, percentBaseCents } from './bill-extras'
import { receiptsCheckTotal } from './bill-receipts'
import type { ReceiptState } from './bill-receipts'
import { createQuickBill, QUICK_BILL_SEATS_MAX } from './quick-bill'
import type { QuickBill } from './quick-bill'
import { TIP_PRESETS } from './tip-calculations'

/**
 * „Без линк, подаваме си телефона“: a draft bill goes on as a Бърза сметка.
 * What it takes along, what it cannot hold, and what both sides compare
 * before the draft is deleted.
 */
export interface MovableBill {
  bill: {
    restaurantName: string
    restaurantNameIsDefault?: boolean
    date: number
    note?: string
    tipCents?: number
    discountCents?: number
    serviceCents?: number
  }
  participants: ReadonlyArray<{ _id: string; name: string; sortOrder: number }>
  items: ReadonlyArray<{
    _id: string
    name: string
    unitPriceCents: number
    quantity: number
    sortOrder: number
    note?: string
    receiptId?: string
  }>
  /** Oldest first. */
  receipts: readonly ReceiptState[]
}

function inOrder<T extends { _id: string; sortOrder: number }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort(
    (a, b) => a.sortOrder - b.sortOrder || a._id.localeCompare(b._id),
  )
}

/**
 * Everything the move copies, in one string. The phone sends the one of what
 * it wrote down; the server deletes the draft only if its own is the same, so
 * a change made on another phone in between is never thrown away.
 */
export function movedContentKey({
  bill,
  participants,
  items,
  receipts,
}: MovableBill): string {
  return JSON.stringify([
    bill.restaurantNameIsDefault ? '' : bill.restaurantName,
    bill.date,
    bill.note ?? '',
    bill.tipCents ?? 0,
    bill.discountCents ?? 0,
    bill.serviceCents ?? 0,
    inOrder(participants).map((p) => p.name),
    inOrder(items).map((item) => [
      item.name,
      item.unitPriceCents,
      item.quantity,
      item.note ?? '',
    ]),
    // A photo is not copied, but one added since must not go unseen.
    receipts.map((receipt) => [receipt._id, receipt.receiptTotalCents ?? null]),
  ])
}

export function quickBillFromBill({
  bill,
  participants,
  items,
  receipts,
  now,
}: MovableBill & { now: number }): QuickBill {
  const lines = inOrder(items).map((item, index) => ({
    id: `l${index + 1}`,
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    quantity: item.quantity,
    forEveryone: false,
  }))
  const extras = {
    discountCents: bill.discountCents ?? 0,
    serviceCents: bill.serviceCents ?? 0,
  }
  const tipCents = bill.tipCents ?? 0
  const tipBase = percentBaseCents('tip', billFoodCents(lines), extras)
  const preset = TIP_PRESETS.find(
    (percent) => centsFromPercent(tipBase, percent) === tipCents,
  )
  // The Host alone is no table: as many seats as a Бърза сметка starts with.
  const named =
    participants.length > 1
      ? inOrder(participants).slice(0, QUICK_BILL_SEATS_MAX)
      : []
  const started = createQuickBill({
    now,
    ...(named.length > 0 ? { seatCount: named.length } : {}),
  })
  return {
    ...started,
    createdAt: bill.date,
    restaurantName: bill.restaurantNameIsDefault ? '' : bill.restaurantName,
    receiptTotalCents: receiptsCheckTotal(receipts, items)?.totalCents ?? null,
    ...extras,
    lines,
    lineSeq: lines.length + 1,
    seats: started.seats.map((seat, index) => ({
      ...seat,
      name: named.at(index)?.name ?? '',
    })),
    tipPercent: preset ?? 0,
    ...(preset === undefined ? { tipCents } : {}),
  }
}

/** What a Бърза сметка has no place for, when this draft has it. */
export interface LeftBehind {
  photos: number
  note: boolean
  lineNotes: boolean
  /** Who had what, marked before the link went out. */
  claims: boolean
  /** The rate of a receipt not in euro; its prices go along in euro. */
  rate: boolean
  /** Seats past `QUICK_BILL_SEATS_MAX`. */
  seats: number
}

export function leftBehindByMove({
  bill,
  participants,
  items,
  receipts,
  assignments,
}: MovableBill & { assignments: readonly unknown[] }): LeftBehind {
  return {
    photos: receipts.length,
    note: Boolean(bill.note?.trim()),
    lineNotes: items.some((item) => item.note?.trim()),
    claims: assignments.length > 0,
    rate: receipts.some((receipt) => receipt.foreign !== undefined),
    seats: Math.max(0, participants.length - QUICK_BILL_SEATS_MAX),
  }
}
