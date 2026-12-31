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
