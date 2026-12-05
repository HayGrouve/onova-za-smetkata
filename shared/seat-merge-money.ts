import { calculateBillTotals } from './bill-calculations'
import { toBillCalculationSnapshot } from './bill-calculation-snapshot'
import type {
  BillCalculationContext,
  LoadedBillRelations,
} from './bill-calculation-snapshot'
import { overpayBySeat } from './overpay'

/**
 * A Host merge („Слей с друг човек“) makes two seats one: `from` goes,
 * `into` stays. Money is settled per sender (`settleBySender`), newest
 * payment first, so pooling two seats' money can hand one sender's
 * give-back to another, or let it pay someone else's food. A merge is
 * refused while it would change anyone else's money to give back.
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

/**
 * Every sender's money still to give back, as the Slips show it. Only the
 * give-back counts: a seat's shortfall is that seat's debt, and which sender
 * it is attributed to matters only for netting against that sender's
 * overpay, which already shows here (the open amounts come out of
 * `settleBySender` after netting and rounding, so `forgivenCents` adds
 * nothing to compare).
 */
export function giveBackBySender(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
): Map<string, number> {
  const { calculationInput } = toBillCalculationSnapshot(relations, context)
  const settled = overpayBySeat({
    totals: calculateBillTotals(calculationInput),
    payments: relations.payments,
    hostParticipantId: context.hostParticipantId,
  })
  const bySender = new Map<string, number>()
  for (const seat of settled.values()) {
    for (const back of seat.open) {
      bySender.set(back.toId, (bySender.get(back.toId) ?? 0) + back.cents)
    }
  }
  return bySender
}

/**
 * The first sender, other than the merging person, whose money to give back
 * the merge would change; null when it changes nobody else's. Before the
 * merge, `from` counts as `into` (one person).
 *
 * It looks at money, not Shares: when K, M and X share a Unit, the merge
 * leaves K once on it and X's part of it grows (a 9 € beer: 3 € → 4,50 €).
 * That goes through, and X owes the difference, unless it changes what X is
 * to get back (X had paid more than the new part, say).
 */
export function mergeMovesOthersMoney(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
  fromId: string,
  intoId: string,
): string | null {
  const before = giveBackBySender(relations, context)
  const after = giveBackBySender(
    relationsAfterMerge(relations, fromId, intoId),
    context,
  )
  for (const sender of new Set([...before.keys(), ...after.keys()])) {
    if (sender === fromId || sender === intoId) continue
    if ((before.get(sender) ?? 0) !== (after.get(sender) ?? 0)) return sender
  }
  return null
}
