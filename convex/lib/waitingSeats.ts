import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import {
  getCoveredAmountsFromRequest,
  isAwaitingHostConfirmation,
  isSoloPaymentRequest,
} from '../../shared/combined-payment'
import type { WaitingSeat } from '../../shared/bill-collection'

/** Pending requests read per bill: one per phone at the table, so plenty. */
const WAITING_REQUESTS_LIMIT = 100

/** What each seat gets once the Host confirms this request; no empty seats. */
export function seatAmountsOf(
  request: Doc<'combinedPaymentRequests'>,
): WaitingSeat<Id<'participants'>>[] {
  return [
    {
      participantId: request.payerParticipantId,
      cents: request.payerAmountCents,
    },
    ...(isSoloPaymentRequest(request)
      ? []
      : Object.entries(getCoveredAmountsFromRequest(request)).map(
          ([id, cents]) => ({
            participantId: id as Id<'participants'>,
            cents,
          }),
        )),
  ].filter((seat) => seat.cents > 0)
}

/**
 * Money already marked as sent (or promised in cash) that waits for the Host,
 * per seat. `touchBill` keeps it on the bill as `listWaitingSeats`, so home
 * reads no requests; only a bill not touched since that field exists is asked
 * for here, one bounded indexed read.
 */
export async function loadWaitingSeats(
  ctx: QueryCtx,
  billId: Id<'bills'>,
): Promise<WaitingSeat<Id<'participants'>>[]> {
  const pending = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_status', (q) =>
      q.eq('billId', billId).eq('status', 'pending'),
    )
    .take(WAITING_REQUESTS_LIMIT)
  return pending.filter(isAwaitingHostConfirmation).flatMap(seatAmountsOf)
}
