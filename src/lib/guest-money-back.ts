import { GUEST_MONEY_COPY } from '#/lib/money-back-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'

/** One overpay line on a Guest phone: one per person who sent the money. */
export interface PhoneOverpay {
  cents: number
  /**
   * Whose Shares it was paid on, after „за“, when not only the sender's own
   * seat: „Мария“, „теб и Мария“ (this phone's money), „себе си и Мария“.
   */
  forName: string | null
  /** Who sent the money, when not this phone (a Covered seat's own cash). */
  fromName: string | null
}

/**
 * Overpay on this phone, one line per sender, summed over every seat it sits
 * on like the Host's slip: „Даде 3,33 € повече за теб и Мария.“, never a
 * separate few-cent line. The server sends only the money that goes back to
 * the phone's seats (`toId`): this phone's own money reads „Даде …“, a
 * Covered seat's own money names that seat.
 */
export function moneyBackForPhone(
  seats: ReadonlyArray<{
    id: string
    name: string
    overpaid: ReadonlyArray<{ toId: string; cents: number }>
    returned: ReadonlyArray<{ toId: string; cents: number }>
  }>,
  ownSeatId: string,
): {
  overpaidCents: number
  /** What the Host gave back to this phone's own seat. */
  returnedCents: number
  overpaid: PhoneOverpay[]
} {
  const nameOf = (id: string) =>
    seats.find((seat) => seat.id === id)?.name ?? 'Участник'
  let returnedCents = 0
  const bySender = new Map<string, { cents: number; seatIds: string[] }>()
  for (const seat of seats) {
    for (const back of seat.overpaid) {
      if (back.cents <= 0) continue
      const sender = bySender.get(back.toId) ?? { cents: 0, seatIds: [] }
      sender.cents += back.cents
      sender.seatIds.push(seat.id)
      bySender.set(back.toId, sender)
    }
    for (const back of seat.returned) {
      if (back.toId === ownSeatId) returnedCents += back.cents
    }
  }
  const overpaid: PhoneOverpay[] = [...bySender].map(([toId, sender]) => {
    const mine = toId === ownSeatId
    const others = sender.seatIds
      .filter((id) => id !== toId)
      .map((id) => nameOf(id))
    const self = sender.seatIds.includes(toId)
    return {
      cents: sender.cents,
      forName:
        others.length === 0
          ? null
          : joinLabels([
              ...(self ? [mine ? 'теб' : 'себе си'] : []),
              ...others,
            ]),
      fromName: mine ? null : nameOf(toId),
    }
  })
  const overpaidCents = overpaid.reduce((sum, line) => sum + line.cents, 0)
  return { overpaidCents, returnedCents, overpaid }
}

/**
 * The payment this phone marked is also for somebody not on it, and has not
 * arrived yet or waits for the Host. Then its own seats may be paid (by hand),
 * but its slip is not: „Чака“ and „Отмени“ stay until that is over.
 */
export function paysForOthersStill(
  /** The whole bill's; `sent` is only ever this phone's own request. */
  seats: ReadonlyArray<{ id: string; sent: unknown }>,
  mySeatIds: readonly string[],
  /** Marked here, and not known to have arrived. */
  intent: { otherIds: readonly string[] } | null,
): boolean {
  return (
    (intent !== null && intent.otherIds.length > 0) ||
    seats.some((seat) => seat.sent && !mySeatIds.includes(seat.id))
  )
}

/**
 * The Pay step's big number once settled. Once this phone has sent money it
 * is what the phone gave, net of what came back, so it always adds up with
 * the note under it: labelled „Ти даде“, or „Платено за теб и Мария“ only
 * when that is true: more than one of its seats owes something and the net
 * is exactly their Shares. A seat whose Share went to 0 (its money given
 * back) is not paid for. A phone that sent nothing (the Host took cash)
 * shows its Share as „Твоят дял“.
 */
export function settledBigNumber(input: {
  sentByMeCents: number
  returnedCents: number
  /** This phone's seats as the label names them („теб“, „Мария“). */
  seats: ReadonlyArray<{ name: string; owedCents: number }>
}): { cents: number; label: string } {
  const owedCents = input.seats.reduce((sum, seat) => sum + seat.owedCents, 0)
  if (input.sentByMeCents <= 0) {
    return { cents: owedCents, label: GUEST_MONEY_COPY.share }
  }
  const cents = input.sentByMeCents - input.returnedCents
  const owing = input.seats
    .filter((seat) => seat.owedCents > 0)
    .map((seat) => seat.name)
  const paidExactlyForThem = owing.length > 1 && cents === owedCents
  return {
    cents,
    label: paidExactlyForThem
      ? GUEST_MONEY_COPY.paidFor(owing)
      : GUEST_MONEY_COPY.gave,
  }
}
