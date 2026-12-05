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
 * refused while it would move any money but the merging person's own.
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

/** What one sender has open: money to give back, and shortfall they owe. */
export interface SenderMoney {
  backCents: number
  shortCents: number
}

/** Every sender's open give-back and owed shortfall, as the Slips show it. */
export function senderMoney(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
): Map<string, SenderMoney> {
  const { calculationInput } = toBillCalculationSnapshot(relations, context)
  const settled = overpayBySeat({
    totals: calculateBillTotals(calculationInput),
    payments: relations.payments,
    hostParticipantId: context.hostParticipantId,
  })
  const bySender = new Map<string, SenderMoney>()
  const of = (id: string) => {
    let money = bySender.get(id)
    if (!money) {
      money = { backCents: 0, shortCents: 0 }
      bySender.set(id, money)
    }
    return money
  }
  for (const seat of settled.values()) {
    for (const back of seat.open) of(back.toId).backCents += back.cents
    if (seat.shortfall) {
      of(seat.shortfall.toId).shortCents +=
        seat.shortfall.cents - seat.forgivenCents
    }
  }
  return bySender
}

/**
 * The first sender, other than the merging person, whose give-back or
 * shortfall the merge would change; null when the merge moves nobody else's
 * money. Before the merge, `from` counts as `into` (one person).
 */
export function mergeMovesOthersMoney(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
  fromId: string,
  intoId: string,
): string | null {
  const before = senderMoney(relations, context)
  const after = senderMoney(
    relationsAfterMerge(relations, fromId, intoId),
    context,
  )
  const zero: SenderMoney = { backCents: 0, shortCents: 0 }
  for (const sender of new Set([...before.keys(), ...after.keys()])) {
    if (sender === fromId || sender === intoId) continue
    const was = before.get(sender) ?? zero
    const now = after.get(sender) ?? zero
    if (was.backCents !== now.backCents || was.shortCents !== now.shortCents) {
      return sender
    }
  }
  return null
}
