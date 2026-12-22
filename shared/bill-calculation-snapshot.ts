import type {
  BillBreakdownInput,
  BillCalculationInput,
  BillExtras,
} from './bill-calculations'

/** The bill's own part of the money: its extras and who hosts it. */
export interface BillCalculationContext extends BillExtras {
  hostParticipantId?: string
}

/**
 * That part of a stored bill. Every caller goes through here, so no screen or
 * server rule can leave an extra out. Older bills lack the fields: 0.
 */
export function billContextOf(
  bill: BillCalculationContext,
): BillCalculationContext {
  return {
    discountCents: bill.discountCents ?? 0,
    serviceCents: bill.serviceCents ?? 0,
    tipCents: bill.tipCents ?? 0,
    hostParticipantId: bill.hostParticipantId,
  }
}

export interface LoadedBillRelations {
  participants: Array<{ _id: string; sortOrder: number }>
  items: Array<{
    _id: string
    name: string
    unitPriceCents: number
    quantity: number
  }>
  assignments: Array<{
    itemId: string
    participantId: string
    unitIndex: number
  }>
  payments: Array<{
    participantId: string
    amountCents: number
    paidAt?: number
    _creationTime?: number
    paidByParticipantId?: string
    refundToParticipantId?: string
  }>
}

export interface BillCalculationSnapshot {
  calculationInput: BillCalculationInput
  breakdownInput: BillBreakdownInput
}

export function toBillCalculationSnapshot(
  relations: LoadedBillRelations,
  context: BillCalculationContext,
): BillCalculationSnapshot {
  const participants = relations.participants.map((participant) => ({
    id: participant._id,
    sortOrder: participant.sortOrder,
  }))
  const items = relations.items.map((item) => ({
    id: item._id,
    unitPriceCents: item.unitPriceCents,
    quantity: item.quantity,
  }))
  const breakdownItems = relations.items.map((item) => ({
    id: item._id,
    name: item.name,
    unitPriceCents: item.unitPriceCents,
    quantity: item.quantity,
  }))
  const assignments = relations.assignments.map((assignment) => ({
    itemId: assignment.itemId,
    participantId: assignment.participantId,
    unitIndex: assignment.unitIndex,
  }))
  // Who sent each row and when: shortfalls settle per sender.
  const payments = relations.payments.map((payment) => ({
    participantId: payment.participantId,
    amountCents: payment.amountCents,
    paidAt: payment.paidAt,
    _creationTime: payment._creationTime,
    paidByParticipantId: payment.paidByParticipantId,
    refundToParticipantId: payment.refundToParticipantId,
  }))
  const ownContext = billContextOf(context)

  return {
    calculationInput: {
      participants,
      items,
      assignments,
      payments,
      ...ownContext,
    },
    breakdownInput: {
      participants,
      items: breakdownItems,
      assignments,
      ...ownContext,
    },
  }
}
