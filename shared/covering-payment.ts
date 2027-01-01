import { COMBINED_PAYMENT_MESSAGES } from './combined-payment-messages'
import { isRefund, newestFirst, senderOf } from './overpay'
import type { PaymentRecord } from './overpay'

/** A payment row, as far as who sent it goes. */
type SentPayment = {
  participantId: string
  amountCents: number
  /** Set only when another seat's Pay request paid for this one. */
  paidByParticipantId?: string
}

/**
 * Who paid for `seatId` with money that did not come from `phoneSeatIds`, the
 * last one when there are several. Money the Host marked by hand names nobody:
 * most likely it is the phone's own.
 */
export function payerInstead<TPayment extends SentPayment>(
  payments: readonly TPayment[],
  seatId: string,
  phoneSeatIds: readonly string[],
): TPayment['paidByParticipantId'] {
  return payments
    .filter(
      (payment) =>
        payment.participantId === seatId &&
        payment.amountCents > 0 &&
        payment.paidByParticipantId !== undefined &&
        !phoneSeatIds.includes(payment.paidByParticipantId),
    )
    .at(-1)?.paidByParticipantId
}

/** How a confirmed Pay request is noted; what the Host marks never is. */
const REQUEST_NOTES: ReadonlyArray<string | undefined> = [
  COMBINED_PAYMENT_MESSAGES.combinedPaymentNote,
  COMBINED_PAYMENT_MESSAGES.cashPaymentNote,
]

/**
 * What the Host marked by hand („Получих“) for a seat and did not give back;
 * with `since`, only from then on. Refunds are replayed in time: each takes
 * the newest money of its recipient that was there by then, never what came
 * later.
 */
export function byHandCents(
  payments: readonly (PaymentRecord & { note?: string })[],
  seatId: string,
  since = -Infinity,
): number {
  const rows = payments
    .filter((row) => row.participantId === seatId)
    .sort(newestFirst)
  const money = rows
    .filter((row) => row.amountCents > 0)
    .map((payment) => ({ payment, cents: payment.amountCents }))
  for (const refund of rows.filter(isRefund).reverse()) {
    let back = -refund.amountCents
    for (const part of money) {
      if (senderOf(part.payment) !== refund.refundToParticipantId) continue
      if (newestFirst(part.payment, refund) < 0) continue
      const taken = Math.min(back, part.cents)
      part.cents -= taken
      back -= taken
    }
  }
  return money
    .filter(
      ({ payment }) =>
        payment.paidByParticipantId === undefined &&
        !REQUEST_NOTES.includes(payment.note) &&
        (payment.paidAt ?? 0) >= since,
    )
    .reduce((sum, { cents }) => sum + cents, 0)
}
