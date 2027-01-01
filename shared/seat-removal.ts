import { COMBINED_PAYMENT_MESSAGES } from './combined-payment-messages'
import type { PaymentRecord } from './overpay'
import { PAYMENT_MESSAGES } from './payment-messages'

type PaymentRow = Pick<
  PaymentRecord,
  | 'participantId'
  | 'paidByParticipantId'
  | 'refundToParticipantId'
  | 'amountCents'
>

interface Seat {
  _id: string
  name: string
}

/**
 * A payment row names the seat: on it, sent by it, or given back to it. Rows
 * naming a seat leave the bill with it.
 */
export function namesSeat(
  payment: Omit<PaymentRow, 'amountCents'>,
  seatId: string,
): boolean {
  return (
    payment.participantId === seatId ||
    payment.paidByParticipantId === seatId ||
    payment.refundToParticipantId === seatId
  )
}

/**
 * Why a seat with money still counted on the bill cannot be removed: its own
 * payments net of refunds, or money it sent for other seats net of what came
 * back to it. The Host undoes the payment or gives the money back first.
 */
export function moneyHoldsSeat(
  seat: Seat,
  payments: readonly PaymentRow[],
): string | null {
  let own = 0
  let sent = 0
  for (const p of payments) {
    if (p.participantId === seat._id) {
      own += p.amountCents
      continue
    }
    if (p.paidByParticipantId === seat._id) sent += p.amountCents
    if (p.refundToParticipantId === seat._id) sent += p.amountCents
  }
  if (own !== 0) return PAYMENT_MESSAGES.seatHasPayments(seat.name)
  if (sent !== 0) return PAYMENT_MESSAGES.seatPaidForOthers(seat.name)
  return null
}

/** What the server will answer to removing these seats, known before asking. */
export function seatRemovalRefusal(input: {
  seats: readonly Seat[]
  payments: readonly PaymentRow[]
  /** Sent payments the Host has not answered yet. */
  sent: ReadonlyArray<{
    payerParticipantId: string
    seats?: ReadonlyArray<{ participantId: string }>
  }>
}): string | null {
  for (const seat of input.seats) {
    const refusal = moneyHoldsSeat(seat, input.payments)
    if (refusal) return refusal
  }
  const waits = input.seats.some(({ _id }) =>
    input.sent.some(
      (request) =>
        request.payerParticipantId === _id ||
        request.seats?.some((seat) => seat.participantId === _id),
    ),
  )
  return waits ? COMBINED_PAYMENT_MESSAGES.participantHasTransfer : null
}
