import type { LiveReceiptSeat } from './live-receipt'
import type { MoneyBack } from './overpay'

/** A seat as the dock needs it. */
export type DockSeat = Pick<LiveReceiptSeat, 'id' | 'status' | 'remainingCents'>

/**
 * The one thing the Host does next on „Маса“ and „Плащане“. One at a time,
 * with one button; see `tableDock` for the order.
 */
export type TableDock =
  /** Money the Host has to confirm. */
  | { kind: 'waits' }
  /**
   * Somebody paid more than their Share, and nothing else is left to do.
   * `canClose`: a bill whose lines were all deleted cannot be closed.
   */
  | { kind: 'giveBack'; to: MoneyBack[]; canClose: boolean }
  /** Somebody took something and has not paid. */
  | { kind: 'owes'; seatIds: string[]; cents: number; unitsFree: boolean }
  /**
   * Everybody who took something paid, and Units are free. `emptyIds`: who
   * took nothing, whether or not their phone is there.
   */
  | { kind: 'leftovers'; paidIds: string[]; emptyIds: string[] }
  /** Nothing is free and nobody owes, waits or is owed. */
  | { kind: 'close' }
  /** People are still choosing. */
  | { kind: 'choosing' }

/**
 * Which one it is. Money comes first, then people who owe, then the leftovers,
 * then closing. Money to give back waits for all of that, so „Да върнеш“ and
 * „Чакаме“ are never up together.
 */
export function tableDock(input: {
  /** Payments the Host has to confirm. */
  waiting: number
  seats: readonly DockSeat[]
  freeUnits: number
  /** Overpay still to give back, summed per person. */
  moneyBack: readonly MoneyBack[]
  /** There is something on the bill to pay for. */
  hasLines: boolean
}): TableDock {
  const { seats, freeUnits } = input
  if (input.waiting > 0) return { kind: 'waits' }

  const owing = seats.filter((seat) => seat.status === 'owes')
  if (input.moneyBack.length > 0 && owing.length === 0 && freeUnits === 0) {
    return {
      kind: 'giveBack',
      to: [...input.moneyBack],
      canClose: input.hasLines,
    }
  }
  if (owing.length > 0) {
    return {
      kind: 'owes',
      seatIds: owing.map((seat) => seat.id),
      cents: owing.reduce((sum, seat) => sum + seat.remainingCents, 0),
      unitsFree: freeUnits > 0,
    }
  }
  const idsOf = (wanted: (seat: DockSeat) => boolean) =>
    seats.filter(wanted).map((seat) => seat.id)
  const paidIds = idsOf((seat) => seat.status === 'paid')
  const hasHost = seats.some((seat) => seat.status === 'host')
  if (freeUnits > 0 && paidIds.length > 0 && hasHost) {
    return {
      kind: 'leftovers',
      paidIds,
      emptyIds: idsOf((seat) => seat.status === 'empty'),
    }
  }
  return freeUnits === 0 && input.hasLines
    ? { kind: 'close' }
    : { kind: 'choosing' }
}
