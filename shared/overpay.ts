import type { BillTotals } from './bill-calculations'

/**
 * Overpaid: a seat paid more than its Share — e.g. a transfer the Host
 * confirmed after the Share shrank. The money goes back to whoever sent it,
 * newest payment first: the seat itself, or the Guest whose Pay request
 * covered it. When the Host gives it back („Върнах ги“) a refund is recorded
 * on the seat as a negative payment naming who got the money
 * (`refundToParticipantId`), so every sum of payments — balances, finalize,
 * home summaries, the cash cap — already nets it out.
 */

/** A recorded payment row, as the overpay rule needs it. */
export interface PaymentRecord {
  participantId: string
  /** Negative for a refund. */
  amountCents: number
  paidAt: number
  /** Ties within one `paidAt` (one confirm writes several rows). */
  _creationTime?: number
  /** Who sent it, when a confirmed Pay request paid for another seat. */
  paidByParticipantId?: string
  /** A refund: who the Host gave the money back to. */
  refundToParticipantId?: string
}

/** Money to give back to (or given back to) one person. */
export interface MoneyBack {
  toId: string
  cents: number
}

export interface SeatOverpay {
  /** Still to give back, newest sender first. */
  open: MoneyBack[]
  /** Already given back, by recipient. */
  returned: MoneyBack[]
  /** Every payment the seat got, before refunds. */
  paidCents: number
}

export function isRefund(payment: PaymentRecord): boolean {
  return payment.refundToParticipantId !== undefined
}

/** Who sent a payment: the covering Guest, else the seat itself. */
export function senderOf(payment: PaymentRecord): string {
  return payment.paidByParticipantId ?? payment.participantId
}

function newestFirst(a: PaymentRecord, b: PaymentRecord): number {
  return b.paidAt - a.paidAt || (b._creationTime ?? 0) - (a._creationTime ?? 0)
}

function addTo(list: MoneyBack[], toId: string, cents: number) {
  const entry = list.find((item) => item.toId === toId)
  if (entry) entry.cents += cents
  else list.push({ toId, cents })
}

/**
 * One seat's overpay, split by who sent the money. Refunds first take back
 * the newest money of the person they went to; what the seat still has above
 * its Share then goes back newest payment first. So if X paid 5 € in cash,
 * then B covered X for 15 € and X's Units moved away, B gets 15 € back and X
 * gets 5 € — not 20 € to B.
 */
export function seatOverpay(input: {
  seatId: string
  owedCents: number
  /** Any payments; only this seat's rows count. */
  payments: readonly PaymentRecord[]
}): SeatOverpay {
  const rows = input.payments.filter(
    (payment) => payment.participantId === input.seatId,
  )
  const received = rows
    .filter((payment) => !isRefund(payment) && payment.amountCents > 0)
    .sort(newestFirst)
  const returned: MoneyBack[] = []
  for (const refund of rows.filter(isRefund)) {
    addTo(returned, refund.refundToParticipantId!, -refund.amountCents)
  }

  const paidCents = received.reduce((sum, p) => sum + p.amountCents, 0)
  const returnedCents = returned.reduce((sum, r) => sum + r.cents, 0)
  let over = Math.max(0, paidCents - returnedCents - input.owedCents)

  const refundLeft = new Map(returned.map((r) => [r.toId, r.cents]))
  const open: MoneyBack[] = []
  for (const payment of received) {
    if (over <= 0) break
    const sender = senderOf(payment)
    const refunded = Math.min(refundLeft.get(sender) ?? 0, payment.amountCents)
    refundLeft.set(sender, (refundLeft.get(sender) ?? 0) - refunded)
    const take = Math.min(over, payment.amountCents - refunded)
    if (take <= 0) continue
    addTo(open, sender, take)
    over -= take
  }
  return { open, returned, paidCents }
}

/**
 * What one person sent, before refunds: their own seat's payments and the
 * ones their Pay requests made for other seats. A Covered seat's own cash is
 * that seat's money, not the covering phone's.
 */
export function sentBySeat(
  payments: readonly PaymentRecord[],
  seatId: string,
): number {
  return payments
    .filter(
      (payment) =>
        !isRefund(payment) &&
        payment.amountCents > 0 &&
        senderOf(payment) === seatId,
    )
    .reduce((sum, payment) => sum + payment.amountCents, 0)
}

/**
 * Overpay still to give back across the bill, summed per person. Finalize
 * waits for it, like a Sent transfer: after finalize nobody could record it.
 */
export function moneyStillToGiveBack(input: {
  totals: BillTotals
  payments: readonly PaymentRecord[]
  hostParticipantId?: string
}): MoneyBack[] {
  const byPerson: MoneyBack[] = []
  for (const [seatId, seat] of Object.entries(input.totals.byParticipant)) {
    if (seatId === input.hostParticipantId) continue
    const { open } = seatOverpay({
      seatId,
      owedCents: seat.owedCents,
      payments: input.payments,
    })
    for (const back of open) addTo(byPerson, back.toId, back.cents)
  }
  return byPerson
}

/** Overpay still to give back, as the Host is told it. */
export interface GiveBack {
  /** „Първо върни 1,50 € на Ани и 3,30 € на Боби.“ */
  text: string
  /** Who gets money back: each has „Върнах ги“ on their own slip. */
  names: string[]
}

export function giveBackOf(
  lines: ReadonlyArray<{ name: string; amount: string }>,
): GiveBack | null {
  if (lines.length === 0) return null
  return {
    text: giveBackFirstText(lines),
    names: lines.map((line) => line.name),
  }
}

/** „Първо върни 1,50 € на Ани и 3,30 € на Боби.“ */
export function giveBackFirstText(
  lines: ReadonlyArray<{ name: string; amount: string }>,
): string {
  const parts = lines.map((line) => `${line.amount} на ${line.name}`)
  const joined =
    parts.length <= 1
      ? (parts[0] ?? '')
      : `${parts.slice(0, -1).join(', ')} и ${parts.at(-1)}`
  return `Първо върни ${joined}.`
}
