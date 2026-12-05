import { calculateBillTotals } from './bill-calculations'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import type {
  BillCalculationContext,
  LoadedBillRelations,
} from './bill-calculation-snapshot'
import { overpayBySeat } from './overpay'
import type { MoneyBack, SeatSettlement } from './overpay'

/**
 * A Host merge („Слей с друг човек“) makes two seats one: `from` goes,
 * `into` stays. Money is settled per sender (`settleBySender`), newest
 * payment first, so pooling two seats' money can hand one sender's
 * give-back to another, or let it pay someone else's food. A merge is
 * refused while it would change anyone else's money: what any other sender
 * gets back, or any other seat's settlement (`thirdPartySettlement`).
 */

type PaymentRefs = {
  participantId: string
  paidByParticipantId?: string
  refundToParticipantId?: string
}

/**
 * Where a payment row points once `from` merged into `into`: every mention
 * of `from` names `into`. Money `into` sent for `from` becomes `into`'s own
 * (a sender is only named for someone else's seat).
 */
export function remapPaymentForMerge<TId extends string>(
  payment: {
    participantId: TId
    paidByParticipantId?: TId
    refundToParticipantId?: TId
  },
  fromId: TId,
  intoId: TId,
): {
  participantId: TId
  paidByParticipantId: TId | undefined
  refundToParticipantId: TId | undefined
} {
  const swap = (id: TId | undefined) => (id === fromId ? intoId : id)
  const participantId = swap(payment.participantId)!
  const paidBy = swap(payment.paidByParticipantId)
  return {
    participantId,
    paidByParticipantId: paidBy === participantId ? undefined : paidBy,
    refundToParticipantId: swap(payment.refundToParticipantId),
  }
}

/** The bill as it would be after the merge: Units once, payments remapped. */
export function relationsAfterMerge<TRelations extends LoadedBillRelations>(
  relations: TRelations,
  fromId: string,
  intoId: string,
): LoadedBillRelations {
  const seen = new Set<string>()
  const assignments: LoadedBillRelations['assignments'] = []
  for (const row of relations.assignments) {
    const participantId =
      row.participantId === fromId ? intoId : row.participantId
    const key = `${row.itemId}:${row.unitIndex}:${participantId}`
    if (seen.has(key)) continue
    seen.add(key)
    assignments.push({ ...row, participantId })
  }
  return {
    participants: relations.participants.filter((p) => p._id !== fromId),
    items: relations.items,
    assignments,
    payments: relations.payments.map((payment) => ({
      ...payment,
      ...remapPaymentForMerge<string>(payment as PaymentRefs, fromId, intoId),
    })),
  }
}

function settle(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
): Map<string, SeatSettlement> {
  const { calculationInput } = toBillCalculationSnapshot(relations, context)
  return overpayBySeat({
    totals: calculateBillTotals(calculationInput),
    payments: relations.payments,
    hostParticipantId: context.hostParticipantId,
  })
}

/** Every sender's money still to give back, as the Slips show it. */
export function giveBackBySender(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
): Map<string, number> {
  const bySender = new Map<string, number>()
  for (const seat of settle(relations, context).values()) {
    for (const back of seat.open) {
      bySender.set(back.toId, (bySender.get(back.toId) ?? 0) + back.cents)
    }
  }
  return bySender
}

/** One seat's settlement as a merge must leave it: money only, no Shares. */
interface SeatMoney {
  paidCents: number
  forgivenCents: number
  open: MoneyBack[]
  returned: MoneyBack[]
}

/** The bill's settlement outside the merging person (`thirdPartySettlement`). */
export interface ThirdPartySettlement {
  /** Money still to give back, per sender other than the merging person. */
  giveBack: Record<string, number>
  /** Every Guest seat other than the two merging ones. */
  seats: Record<string, SeatMoney>
}

/**
 * Everything the money rule (`settleBySender`) settles for people other than
 * the one merging (`from` and `into`, who count as one person): each other
 * sender's give-back, and each other seat's payments, forgiven shortfall
 * (rounding or someone's overpay paying it) and who gets its overpay back
 * or got it back. Mentions of `from` read as `into`, so the bill before and
 * after the merge compare as they are.
 *
 * Shares and amounts owed are left out on purpose: a shared Unit's Share
 * may change in a merge (see `mergeMovesOthersMoney`). A seat's shortfall
 * is its own debt and so follows its Share; what it does to anyone else's
 * money shows in `forgivenCents` and the give-backs.
 */
export function thirdPartySettlement(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
  fromId: string,
  intoId: string,
): ThirdPartySettlement {
  const merging = (id: string) => id === fromId || id === intoId
  const asPerson = (list: readonly MoneyBack[]) => {
    const byPerson = new Map<string, number>()
    for (const back of list) {
      const id = back.toId === fromId ? intoId : back.toId
      byPerson.set(id, (byPerson.get(id) ?? 0) + back.cents)
    }
    return [...byPerson]
      .filter(([, cents]) => cents !== 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([toId, cents]) => ({ toId, cents }))
  }
  const giveBack: Record<string, number> = {}
  for (const back of asPerson(
    [...giveBackBySender(relations, context)].map(([toId, cents]) => ({
      toId,
      cents,
    })),
  )) {
    if (!merging(back.toId)) giveBack[back.toId] = back.cents
  }
  const seats: Record<string, SeatMoney> = {}
  for (const [seatId, seat] of [...settle(relations, context)].sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  )) {
    if (merging(seatId)) continue
    seats[seatId] = {
      paidCents: seat.paidCents,
      forgivenCents: seat.forgivenCents,
      open: asPerson(seat.open),
      returned: asPerson(seat.returned),
    }
  }
  return { giveBack, seats }
}

function sameMoney(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * The first person, other than the one merging, whose money the merge would
 * change: a sender whose give-back moves, or a seat whose settlement does
 * (its forgiven shortfall, say: someone's rounding stops paying it). Null
 * when `thirdPartySettlement` is the same before and after.
 *
 * It looks at money, not Shares: when K, M and X share a Unit, the merge
 * leaves K once on it and X's part of it grows (a 9 € beer: 3 € → 4,50 €).
 * That goes through, and X owes the difference, unless it changes X's money
 * otherwise: X had paid more than the old part (a give-back that would shrink
 * or vanish, so 4,49 € is refused), or a few cents short of it (a shortfall
 * forgiven as rounding that would come back, so 2,95 € is refused).
 */
export function mergeMovesOthersMoney(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
  fromId: string,
  intoId: string,
): string | null {
  const before = thirdPartySettlement(relations, context, fromId, intoId)
  const after = thirdPartySettlement(
    relationsAfterMerge(relations, fromId, intoId),
    context,
    fromId,
    intoId,
  )
  if (sameMoney(before, after)) return null
  for (const sender of new Set([
    ...Object.keys(before.giveBack),
    ...Object.keys(after.giveBack),
  ])) {
    if (before.giveBack[sender] !== after.giveBack[sender]) return sender
  }
  for (const seatId of new Set([
    ...Object.keys(before.seats),
    ...Object.keys(after.seats),
  ])) {
    if (!sameMoney(before.seats[seatId], after.seats[seatId])) return seatId
  }
  return null
}
