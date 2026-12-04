import type { BillTotals } from './bill-calculations'

/**
 * Overpaid: a seat paid more than its Share — e.g. a transfer the Host
 * confirmed after the Share shrank. The money goes back to whoever sent it,
 * newest payment first: the seat itself, or the Guest whose Pay request
 * covered it. When the Host gives it back („Върнах ги“) a refund is recorded
 * on the seat as a negative payment naming who got the money
 * (`refundToParticipantId`), so every sum of payments — balances, finalize,
 * home summaries, the cash cap — already nets it out. When the Guest leaves
 * it with the Host instead („Задръж ги“), a row of its own records that
 * (`keptFromParticipantId`, `keptCents`, amount 0): the money stays paid, so
 * totals stay honest, but it is no longer money to give back.
 */

/**
 * An overpay below this, per sender on a seat, is rounding: it does not
 * block closing, is not money to give back, and no phone asks for it.
 */
export const ROUNDING_OVERPAY_CENTS = 10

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
  /** „Задръж ги“: whose overpay the Host kept (the row's amount is 0). */
  keptFromParticipantId?: string
  /** How much of it the Host kept. */
  keptCents?: number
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
  /**
   * Left with the Host („Задръж ги“), by whose money it was: at most what the
   * seat still has above its Share, so a Share that grew takes it back.
   */
  kept: MoneyBack[]
  /** Every payment the seat got, before refunds. */
  paidCents: number
}

export function isRefund(payment: PaymentRecord): boolean {
  return payment.refundToParticipantId !== undefined
}

export function isKept(payment: PaymentRecord): boolean {
  return payment.keptFromParticipantId !== undefined
}

export type RowKind = 'payment' | 'refund' | 'kept'

/**
 * A seat's newest row: undo on a Slip takes that row back. `toId` is who a
 * refund went to, or whose money was kept.
 */
export function lastRowOf(
  payments: readonly PaymentRecord[],
  seatId: string,
): { kind: RowKind; toId: string | null } | null {
  let last: PaymentRecord | undefined
  for (const payment of payments) {
    if (payment.participantId !== seatId) continue
    if (!last || newestFirst(payment, last) < 0) last = payment
  }
  if (!last) return null
  if (isRefund(last))
    return { kind: 'refund', toId: last.refundToParticipantId! }
  if (isKept(last)) return { kind: 'kept', toId: last.keptFromParticipantId! }
  return { kind: 'payment', toId: null }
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
  const keptRows = rows.filter(isKept).sort(newestFirst)
  const stored: MoneyBack[] = []
  for (const row of keptRows) {
    addTo(stored, row.keptFromParticipantId!, row.keptCents ?? 0)
  }

  const paidCents = received.reduce((sum, p) => sum + p.amountCents, 0)
  const returnedCents = returned.reduce((sum, r) => sum + r.cents, 0)
  const storedCents = stored.reduce((sum, k) => sum + k.cents, 0)
  const aboveShare = Math.max(0, paidCents - returnedCents - input.owedCents)
  let over = Math.max(0, aboveShare - storedCents)

  // Kept as it stands now: never more than the seat has above its Share,
  // newest keep first, so a Share that grew back eats the kept money.
  const kept: MoneyBack[] = []
  let keptRoom = aboveShare
  for (const row of keptRows) {
    const cents = Math.min(keptRoom, row.keptCents ?? 0)
    if (cents <= 0) continue
    addTo(kept, row.keptFromParticipantId!, cents)
    keptRoom -= cents
  }

  // Money already given back or kept counts against that sender's newest
  // payments first, so it is not offered again.
  const refundLeft = new Map<string, number>()
  for (const back of [...returned, ...stored]) {
    refundLeft.set(back.toId, (refundLeft.get(back.toId) ?? 0) + back.cents)
  }
  const byPerson: MoneyBack[] = []
  for (const payment of received) {
    if (over <= 0) break
    const sender = senderOf(payment)
    const refunded = Math.min(refundLeft.get(sender) ?? 0, payment.amountCents)
    refundLeft.set(sender, (refundLeft.get(sender) ?? 0) - refunded)
    const take = Math.min(over, payment.amountCents - refunded)
    if (take <= 0) continue
    addTo(byPerson, sender, take)
    over -= take
  }
  // A few cents per sender is rounding, not money to give back.
  const open = byPerson.filter((back) => back.cents >= ROUNDING_OVERPAY_CENTS)
  return { open, returned, kept, paidCents }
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
 * Overpay still to give back across the bill, summed per person. Finalize
 * waits for it, like a Sent transfer: after finalize nobody could record it.
 * Kept money („Задръж ги“) is not in it.
 */
export function moneyStillToGiveBack(input: {
  totals: BillTotals
  payments: readonly PaymentRecord[]
  hostParticipantId?: string
}): MoneyBack[] {
  return sumByPerson(
    Object.entries(input.totals.byParticipant)
      .filter(([seatId]) => seatId !== input.hostParticipantId)
      .map(([seatId, seat]) =>
        seatOverpay({
          seatId,
          owedCents: seat.owedCents,
          payments: input.payments,
        }),
      ),
  )
}

/** One open overpay line on the Slip of the seat it sits on. */
export interface SlipOverpayLine extends MoneyBack {
  /**
   * Someone else's money that the sender's own Slip asks back („Чака … от
   * теб“): this Slip only notes it, with no second „Върнах ги“.
   */
  onSenderSlip: boolean
}

/** Money on another seat that goes back to this one. */
export interface WaitingBack {
  onSeatId: string
  cents: number
}

/** This person's money on another seat, already given back or kept. */
export interface SettledBack extends WaitingBack {
  kind: 'refund' | 'kept'
}

export interface GiveBackRouting {
  bySeat: Map<
    string,
    {
      open: SlipOverpayLine[]
      waitingForMe: WaitingBack[]
      settledForMe: SettledBack[]
    }
  >
  /** Summed per person: what the footer, the close dialog and finalize use. */
  toGiveBack: MoneyBack[]
}

/**
 * Where each overpay gets its one „Върнах ги“ / „Задръж ги“: on the Slip of
 * the person who gets the money back („Боби даде 3,30 € повече за Мария.“),
 * so the seat it sits on only notes it. A seat's own money, or money from
 * someone with no Slip, keeps its buttons on the seat itself. Once given
 * back or kept, the result shows on that person's Slip too (`settledForMe`).
 */
export function routeGiveBack(
  seats: ReadonlyArray<{
    seatId: string
    open: readonly MoneyBack[]
    returned?: readonly MoneyBack[]
    kept?: readonly MoneyBack[]
  }>,
): GiveBackRouting {
  const ids = new Set(seats.map((seat) => seat.seatId))
  const bySeat: GiveBackRouting['bySeat'] = new Map(
    seats.map((seat) => [
      seat.seatId,
      {
        open: seat.open.map((back) => ({
          ...back,
          onSenderSlip: back.toId !== seat.seatId && ids.has(back.toId),
        })),
        waitingForMe: [],
        settledForMe: [],
      },
    ]),
  )
  const elsewhere = (seatId: string, back: MoneyBack) =>
    back.toId !== seatId && ids.has(back.toId)
  for (const seat of seats) {
    for (const back of seat.open) {
      if (!elsewhere(seat.seatId, back)) continue
      bySeat
        .get(back.toId)!
        .waitingForMe.push({ onSeatId: seat.seatId, cents: back.cents })
    }
    for (const [kind, list] of [
      ['refund', seat.returned ?? []],
      ['kept', seat.kept ?? []],
    ] as const) {
      for (const back of list) {
        if (!elsewhere(seat.seatId, back)) continue
        bySeat
          .get(back.toId)!
          .settledForMe.push({ onSeatId: seat.seatId, cents: back.cents, kind })
      }
    }
  }
  return { bySeat, toGiveBack: sumByPerson(seats) }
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
