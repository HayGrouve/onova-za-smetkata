import { COMBINED_PAYMENT_MESSAGES } from './combined-payment-messages'

/** A payment row, as far as who sent it goes. */
type SentPayment = {
  participantId: string
  amountCents: number
  /** Set only when another seat's Pay request paid for this one. */
  paidByParticipantId?: string
  note?: string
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

/** What the Host marked by hand („Получих“) for these seats. */
export function byHandCents(
  payments: readonly SentPayment[],
  seatIds: readonly string[],
): number {
  return payments
    .filter(
      (payment) =>
        seatIds.includes(payment.participantId) &&
        payment.amountCents > 0 &&
        payment.paidByParticipantId === undefined &&
        !REQUEST_NOTES.includes(payment.note),
    )
    .reduce((sum, payment) => sum + payment.amountCents, 0)
}
