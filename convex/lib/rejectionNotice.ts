/**
 * When „<Host> не вижда превода ти“ is settled for good. A rejected request is
 * settled once every seat it paid money to owes nothing or got a payment after
 * the rejection. `touchBill` stamps settled requests as seen, so a seat that
 * later owes again (its Unit came back) does not bring an old notice back.
 */
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { calculateBillTotals } from '../../shared/bill-calculations'
import type { BillTotals } from '../../shared/bill-calculations'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot'
import {
  getCoveredAmountsFromRequest,
  isSoloPaymentRequest,
  participantRemainingCents,
} from '../../shared/combined-payment'
import type { BillRelations } from './billListSummary'

type PayRequest = Doc<'combinedPaymentRequests'>

/** The seats a request pays money to. */
function paidSeatsOf(request: PayRequest): Id<'participants'>[] {
  const seats = [
    { id: request.payerParticipantId, cents: request.payerAmountCents },
    ...(isSoloPaymentRequest(request)
      ? []
      : Object.entries(getCoveredAmountsFromRequest(request)).map(
          ([id, cents]) => ({ id: id as Id<'participants'>, cents }),
        )),
  ]
  return seats.filter((seat) => seat.cents > 0).map((seat) => seat.id)
}

export function billTotalsOf(
  bill: Doc<'bills'>,
  relations: BillRelations,
): BillTotals {
  const { calculationInput } = toBillCalculationSnapshot(
    relations,
    billContextOf(bill),
  )
  return calculateBillTotals(calculationInput)
}

export function isRejectionSettled(
  request: PayRequest,
  totals: BillTotals,
  payments: BillRelations['payments'],
): boolean {
  const rejectedAt = request.resolvedAt ?? request.createdAt
  return paidSeatsOf(request).every(
    (seatId) =>
      participantRemainingCents(totals, seatId) <= 0 ||
      payments.some(
        (payment) =>
          payment.participantId === seatId &&
          payment.amountCents > 0 &&
          // Same millisecond counts as after: the reject was written first.
          payment.paidAt >= rejectedAt,
      ),
  )
}

/** Rejected requests whose sender may still see „не вижда превода ти“. */
export async function openRejections(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<PayRequest[]> {
  const rejected = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_status', (q) =>
      q.eq('billId', billId).eq('status', 'rejected'),
    )
    .collect()
  return rejected.filter((request) => request.rejectionSeenAt == null)
}

/** After any edit: settled rejections stay gone even if a seat owes again. */
export async function clearSettledRejections(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  relations: BillRelations,
): Promise<void> {
  const open = await openRejections(ctx, bill._id)
  if (open.length === 0) return
  const totals = billTotalsOf(bill, relations)
  const now = Date.now()
  for (const request of open) {
    if (isRejectionSettled(request, totals, relations.payments)) {
      await ctx.db.patch(request._id, { rejectionSeenAt: now })
    }
  }
}
