import type { BillTotals } from './bill-calculations'

/**
 * Overpaid: a seat paid more than its Share — e.g. a transfer the Host
 * confirmed after the Share shrank. The money goes back to whoever sent it,
 * newest payment first: the seat itself, or the Guest whose Pay request
 * covered it. When the Host gives it back („Върнах ги“) a refund is recorded
 * on each seat the money sits on, as a negative payment naming who got it
 * (`refundToParticipantId`), so every sum of payments — balances, finalize,
 * home summaries, the cash cap — already nets it out.
 */

/**
 * Rounding, both ways, per sender across the bill (`settleBySender`): a
 * sender whose money comes out within this of what their seats owe is
 * settled. No phone asks for the overpay, and the shortfall counts as paid
 * (the Host absorbs it).
 */
export const ROUNDING_OVERPAY_CENTS = 10

/** A recorded payment row, as the overpay rule needs it. */
export interface PaymentRecord {
  participantId: string
  /** Negative for a refund. */
  amountCents: number
  /** Orders senders, newest first; rows without it count as oldest. */
  paidAt?: number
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

/** Of two rows of one moment, the one written later is the newer. */
export function newestFirst(a: PaymentRecord, b: PaymentRecord): number {
  return (
    (b.paidAt ?? 0) - (a.paidAt ?? 0) ||
    (b._creationTime ?? 0) - (a._creationTime ?? 0)
  )
}

function addTo(list: MoneyBack[], toId: string, cents: number) {
  const entry = list.find((item) => item.toId === toId)
  if (entry) entry.cents += cents
  else list.push({ toId, cents })
}

/**
 * One seat's overpay, split by who sent the money. Each refund took back the
 * newest money its recipient had on the seat when it was given; what the seat
 * still has above its Share goes back newest payment first. So if X paid 5 €
 * in cash, then B covered X for 15 € and X's Units moved away, B gets 15 €
 * back and X gets 5 €, not 20 € to B. Rounding and shortfalls are not taken
 * out here: they count per sender across the bill (`settleBySender`).
 */
export function seatOverpay(input: {
  seatId: string
  owedCents: number
  /** Any payments; only this seat's rows count. */
  payments: readonly PaymentRecord[]
}): SeatOverpay {
  const rows = rowsOf(input.payments, input.seatId)
  const returned: MoneyBack[] = []
  for (const refund of rows.filter(isRefund)) {
    addTo(returned, refund.refundToParticipantId!, -refund.amountCents)
  }
  const paidCents = rows
    .filter((payment) => !isRefund(payment) && payment.amountCents > 0)
    .reduce((sum, payment) => sum + payment.amountCents, 0)

  const money = moneyOnSeat(rows)
  let over = Math.max(
    0,
    money.reduce((sum, part) => sum + part.cents, 0) - input.owedCents,
  )
  const open: MoneyBack[] = []
  for (const part of money) {
    if (over <= 0) break
    const take = Math.min(over, part.cents)
    addTo(open, part.toId, take)
    over -= take
  }
  return { open, returned, paidCents }
}

function rowsOf(
  payments: readonly PaymentRecord[],
  seatId: string,
): PaymentRecord[] {
  return payments.filter((payment) => payment.participantId === seatId)
}

/**
 * The money still on a seat, one entry per payment, newest first. Refunds
 * are replayed in time order: each takes its recipient's newest money that
 * was on the seat by then, never what came later. Should a refund be larger
 * than that (no „Върнах ги“ writes one), the rest comes off the recipient's
 * next money, then off the newest of anyone's, so the entries always add up
 * to the seat's rows.
 */
function moneyOnSeat(rows: readonly PaymentRecord[]): MoneyBack[] {
  const sorted = [...rows].sort(newestFirst)
  const money = sorted
    .filter((row) => !isRefund(row) && row.amountCents > 0)
    .map((row) => ({ row, toId: senderOf(row), cents: row.amountCents }))
  for (const refund of sorted.filter(isRefund).reverse()) {
    const own = money.filter(
      (part) => part.toId === refund.refundToParticipantId,
    )
    const before = own.filter((part) => newestFirst(part.row, refund) >= 0)
    const after = own.filter((part) => newestFirst(part.row, refund) < 0)
    let left = -refund.amountCents
    for (const part of [...before, ...after.reverse(), ...money]) {
      const taken = Math.min(left, part.cents)
      part.cents -= taken
      left -= taken
    }
  }
  return money
    .filter((part) => part.cents > 0)
    .map(({ toId, cents }) => ({ toId, cents }))
}

/**
 * Who a seat's shortfall belongs to: the newest sender whose money is still
 * on the seat. Null when the seat is not short or has no money on it: a
 * seat that paid nothing simply owes.
 */
function seatShortfall(input: {
  seatId: string
  owedCents: number
  payments: readonly PaymentRecord[]
}): MoneyBack | null {
  const rows = rowsOf(input.payments, input.seatId)
  const short =
    input.owedCents - rows.reduce((sum, row) => sum + row.amountCents, 0)
  const newest = moneyOnSeat(rows).at(0)
  return short > 0 && newest ? { toId: newest.toId, cents: short } : null
}

/** One seat's money, settled per sender across the bill. */
export interface SeatSettlement extends SeatOverpay {
  /**
   * Shortfall on this seat that counts as paid: its sender's overpay on
   * other seats covers it, or the sender's net is rounding.
   */
  forgivenCents: number
  /** The seat's shortfall and the sender it belongs to, if it is short. */
  shortfall: MoneyBack | null
}

/**
 * The one money rule, per sender across every seat they paid on (sender:
 * the covering Guest, else the seat itself). Each seat's overpay goes to its
 * senders newest payment first (`seatOverpay`); its shortfall goes to the
 * newest sender whose money is on it. Then per sender, net = overpay −
 * shortfall:
 * - within `ROUNDING_OVERPAY_CENTS` either way: rounding. Nothing to give
 *   back, and the shortfall counts as paid (the Host absorbs it);
 * - above it: that net is the overpay to give back, and the shortfall is
 *   paid out of it („Върнах ги“ asks for 0,38 €, not 0,47 €);
 * - below it: no netting. Every short seat owes all of its shortfall and the
 *   whole overpay stays to give back, so paying the amount a seat shows
 *   never raises another seat's or the give-back. One phone 0,09 € short on
 *   twelve seats owes 1,08 €, not nothing.
 */
export function settleBySender(input: {
  seats: ReadonlyArray<{ seatId: string; owedCents: number }>
  payments: readonly PaymentRecord[]
}): Map<string, SeatSettlement> {
  const bySeat = new Map<string, SeatSettlement>()
  const shortfalls: Array<MoneyBack & { seatId: string }> = []
  for (const seat of input.seats) {
    const args = { ...seat, payments: input.payments }
    const short = seatShortfall(args)
    bySeat.set(seat.seatId, {
      ...seatOverpay(args),
      forgivenCents: 0,
      shortfall: short,
    })
    if (short) shortfalls.push({ ...short, seatId: seat.seatId })
  }
  const overBy = new Map(
    sumByPerson([...bySeat.values()]).map((back) => [back.toId, back.cents]),
  )
  const shortBy = new Map<string, number>()
  for (const short of shortfalls) {
    shortBy.set(short.toId, (shortBy.get(short.toId) ?? 0) + short.cents)
  }
  for (const sender of new Set([...overBy.keys(), ...shortBy.keys()])) {
    const over = overBy.get(sender) ?? 0
    const short = shortBy.get(sender) ?? 0
    const net = over - short
    // Rounding (|net| under the limit) settles both ways. Above it the
    // shortfall is paid out of the overpay and the net goes back. Below it
    // nothing nets: every short seat owes all of its shortfall and the whole
    // overpay stays to give back, so paying what a seat shows never raises
    // another number.
    const rounding = Math.abs(net) < ROUNDING_OVERPAY_CENTS
    let forgive = net > -ROUNDING_OVERPAY_CENTS ? short : 0
    for (const entry of shortfalls) {
      if (entry.toId !== sender || forgive <= 0) continue
      const take = Math.min(forgive, entry.cents)
      bySeat.get(entry.seatId)!.forgivenCents += take
      forgive -= take
    }
    // An overpay under the limit is rounding on its own, as it always was.
    let cut =
      rounding || over < ROUNDING_OVERPAY_CENTS
        ? over
        : net >= ROUNDING_OVERPAY_CENTS
          ? short
          : 0
    for (const seat of bySeat.values()) {
      if (cut <= 0) break
      for (const back of seat.open) {
        if (back.toId !== sender || cut <= 0) continue
        const take = Math.min(cut, back.cents)
        back.cents -= take
        cut -= take
      }
      seat.open = seat.open.filter((back) => back.cents > 0)
    }
  }
  return bySeat
}

/**
 * Every Guest seat's overpay on the bill, settled per sender
 * (`settleBySender`): a sender 5 cents over on each of ten seats (0,50 €)
 * still gets it back. The Host is never overpaid.
 */
export function overpayBySeat(input: {
  totals: BillTotals
  payments: readonly PaymentRecord[]
  hostParticipantId?: string
}): Map<string, SeatSettlement> {
  return settleBySender({
    seats: Object.entries(input.totals.byParticipant)
      .filter(([seatId]) => seatId !== input.hostParticipantId)
      .map(([seatId, seat]) => ({ seatId, owedCents: seat.owedCents })),
    payments: input.payments,
  })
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
 * What one person sent, less what was given back to them: the Host's
 * „даде общо“. Once a refund takes back what they paid for others, it falls
 * to their own seat's payments and the line goes.
 */
export function netSentBySeat(
  payments: readonly PaymentRecord[],
  seatId: string,
): number {
  const returned = payments
    .filter((payment) => payment.refundToParticipantId === seatId)
    .reduce((sum, payment) => sum - payment.amountCents, 0)
  return sentBySeat(payments, seatId) - returned
}

/**
 * Who paid a seat when all its money came from one other person (a Covered
 * seat): the Host's slip reads „платено от Боби“. Null when the seat paid
 * itself, nothing, or the money came from more than one person.
 */
export function coveringSenderOf(
  payments: readonly PaymentRecord[],
  seatId: string,
): string | null {
  const senders = new Set(
    payments
      .filter(
        (payment) =>
          payment.participantId === seatId &&
          !isRefund(payment) &&
          payment.amountCents > 0,
      )
      .map(senderOf),
  )
  const [only] = [...senders]
  return senders.size === 1 && only !== seatId ? only : null
}

/** Open overpay summed per person, across seats. */
function sumByPerson(
  seats: ReadonlyArray<{ open: readonly MoneyBack[] }>,
): MoneyBack[] {
  const byPerson: MoneyBack[] = []
  for (const seat of seats) {
    for (const back of seat.open) addTo(byPerson, back.toId, back.cents)
  }
  return byPerson
}

/**
 * Overpay still to give back across the bill, summed per person: what the
 * „Плащане“ footer and the close dialog list. Closing does not wait for it;
 * the Host is asked once.
 */
export function moneyStillToGiveBack(input: {
  totals: BillTotals
  payments: readonly PaymentRecord[]
  hostParticipantId?: string
}): MoneyBack[] {
  return sumByPerson([...overpayBySeat(input).values()])
}

/**
 * The newest „Върнах ги“ to one person: every refund row with its `paidAt`
 * (one tap writes one row per seat, all with one `paidAt`). „Отмени
 * връщането“ takes back exactly this.
 */
export function newestRefund(
  payments: readonly PaymentRecord[],
  toId: string,
): { paidAt: number; cents: number } | null {
  const refunds = payments.filter((row) => row.refundToParticipantId === toId)
  if (refunds.length === 0) return null
  const paidAt = Math.max(...refunds.map((row) => row.paidAt ?? 0))
  const cents = refunds
    .filter((row) => (row.paidAt ?? 0) === paidAt)
    .reduce((sum, row) => sum - row.amountCents, 0)
  return { paidAt, cents }
}

/** Part of one person's overpay, on the seat it sits on. */
export interface SeatCents {
  seatId: string
  cents: number
}

/** One person's overpay across the bill, seat by seat. */
export interface PersonMoneyBack {
  toId: string
  /** Still to give back: the sum gets one „Върнах ги“ on their own Slip. */
  open: SeatCents[]
  /** Already given back. */
  returned: SeatCents[]
}

/**
 * Overpay grouped by the person it goes back to, so their own Slip shows the
 * sum („Боби даде 3,30 € повече за Мария.“) with one „Върнах ги“, while each
 * seat it sits on only notes its part.
 */
export function moneyBackByPerson(
  seats: ReadonlyArray<{
    seatId: string
    open: readonly MoneyBack[]
    returned: readonly MoneyBack[]
  }>,
): PersonMoneyBack[] {
  const people = new Map<string, PersonMoneyBack>()
  const personOf = (toId: string) => {
    let person = people.get(toId)
    if (!person) {
      person = { toId, open: [], returned: [] }
      people.set(toId, person)
    }
    return person
  }
  for (const seat of seats) {
    for (const back of seat.open) {
      personOf(back.toId).open.push({ seatId: seat.seatId, cents: back.cents })
    }
    for (const back of seat.returned) {
      if (back.cents <= 0) continue
      personOf(back.toId).returned.push({
        seatId: seat.seatId,
        cents: back.cents,
      })
    }
  }
  return [...people.values()]
}

/** Overpay still to give back, as the Host is told it. */
export interface GiveBack {
  /** „8,80 € на Ани, 3,30 € на Боби“ */
  text: string
  /** Who gets money back: each has „Върнах ги“ on their own Slip. */
  names: string[]
}

export function giveBackOf(
  lines: ReadonlyArray<{ name: string; amount: string }>,
): GiveBack | null {
  if (lines.length === 0) return null
  return {
    text: lines.map((line) => `${line.amount} на ${line.name}`).join(', '),
    names: lines.map((line) => line.name),
  }
}
