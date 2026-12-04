/** One overpay line on a Guest phone, attributed by who sent the money. */
export interface PhoneOverpay {
  cents: number
  /** Whose Share it was, when not the phone's own seat. */
  forName: string | null
  /** Who sent the money, when not this phone (a Covered seat's own cash). */
  fromName: string | null
}

/**
 * Overpay on this phone. The server sends only the money that goes back to
 * the phone's seats, each line with who sent it (`toId`): this phone's own
 * money reads „Даде …“, a Covered seat's own money names that seat.
 */
export function moneyBackForPhone(
  seats: ReadonlyArray<{
    id: string
    name: string
    overpaid: ReadonlyArray<{ toId: string; cents: number }>
    returned: ReadonlyArray<{ toId: string; cents: number }>
    kept: ReadonlyArray<{ toId: string; cents: number }>
  }>,
  ownSeatId: string,
): {
  overpaidCents: number
  /** What the Host gave back to this phone's own seat. */
  returnedCents: number
  /** This phone's own overpay it left with the Host („Задръж ги“). */
  keptCents: number
  overpaid: PhoneOverpay[]
} {
  const nameOf = (id: string) =>
    seats.find((seat) => seat.id === id)?.name ?? 'Участник'
  let overpaidCents = 0
  let returnedCents = 0
  let keptCents = 0
  const overpaid: PhoneOverpay[] = []
  for (const seat of seats) {
    for (const back of seat.overpaid) {
      if (back.cents <= 0) continue
      overpaidCents += back.cents
      overpaid.push({
        cents: back.cents,
        forName: seat.id === back.toId ? null : seat.name,
        fromName: back.toId === ownSeatId ? null : nameOf(back.toId),
      })
    }
    for (const back of seat.returned) {
      if (back.toId === ownSeatId) returnedCents += back.cents
    }
    for (const back of seat.kept) {
      if (back.toId === ownSeatId) keptCents += back.cents
    }
  }
  return { overpaidCents, returnedCents, keptCents, overpaid }
}

/**
 * The Pay step's big number once settled: what this phone paid, for itself
 * and others, after what the Host gave back, and never below its own Share.
 */
export function settledPaidCents(input: {
  sentByMeCents: number
  returnedCents: number
  owedCents: number
}): number {
  return Math.max(input.sentByMeCents - input.returnedCents, input.owedCents)
}
