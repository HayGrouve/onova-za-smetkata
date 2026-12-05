import {
  calculateBillTotals,
  validateBillForFinalize,
} from './bill-calculations'
import type { ValidationError } from './bill-calculations'
import { isHostParticipant } from './host-bill-participant'
import type { BillCalculationSnapshot } from './bill-calculation-snapshot'
import { giveBackOf, moneyStillToGiveBack } from './overpay'
import type { GiveBack, PaymentRecord } from './overpay'

export interface BillFinalizeEligibilityInput {
  restaurantName: string
  snapshot: BillCalculationSnapshot
  participants: Array<{ _id: string; name?: string }>
  hostParticipantId?: string
  /** Payment rows as stored, for overpay still to give back. */
  payments?: readonly PaymentRecord[]
  formatAmount?: (cents: number) => string
}

export interface BillFinalizeEligibility {
  validationErrors: ValidationError[]
  finalizeValidationPasses: boolean
  unpaidCount: number
  /** „8,80 € на Ани, 3,30 € на Боби“ while overpay is open; closing asks once. */
  giveBack: GiveBack | null
}

export function getBillFinalizeEligibility(
  input: BillFinalizeEligibilityInput,
): BillFinalizeEligibility {
  const validationErrors = validateBillForFinalize({
    ...input.snapshot.calculationInput,
    restaurantName: input.restaurantName,
  }).filter((error) => error.code !== 'unpaid_participants')

  const totals = calculateBillTotals(input.snapshot.calculationInput)
  const unpaidCount = input.participants.filter(
    (participant) =>
      !isHostParticipant(participant._id, input.hostParticipantId) &&
      totals.byParticipant[participant._id].status !== 'paid',
  ).length

  const toGiveBack = moneyStillToGiveBack({
    totals,
    payments: input.payments ?? [],
    hostParticipantId: input.hostParticipantId,
  })
  const names = new Map(input.participants.map((p) => [p._id, p.name]))
  const format = input.formatAmount ?? ((cents: number) => `${cents}`)
  const giveBack = giveBackOf(
    toGiveBack.map((back) => ({
      name: names.get(back.toId) ?? 'участника',
      amount: format(back.cents),
    })),
  )

  return {
    validationErrors,
    finalizeValidationPasses: validationErrors.length === 0,
    unpaidCount,
    giveBack,
  }
}
