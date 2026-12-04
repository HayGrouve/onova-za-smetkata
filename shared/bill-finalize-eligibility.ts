import {
  calculateBillTotals,
  validateBillForFinalize,
} from './bill-calculations'
import type { ValidationError } from './bill-calculations'
import { isHostParticipant } from './host-bill-participant'
import type { BillCalculationSnapshot } from './bill-calculation-snapshot'
import { giveBackFirstText, moneyStillToGiveBack } from './overpay'
import type { PaymentRecord } from './overpay'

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
  /** „Първо върни 1,50 € на Ани.“ while overpay is open; finalize waits. */
  giveBackText: string | null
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
  const giveBackText =
    toGiveBack.length > 0
      ? giveBackFirstText(
          toGiveBack.map((back) => ({
            name: names.get(back.toId) ?? 'участника',
            amount: format(back.cents),
          })),
        )
      : null

  return {
    validationErrors,
    finalizeValidationPasses: validationErrors.length === 0,
    unpaidCount,
    giveBackText,
  }
}
