/** One person of a tap, as the bill has them when it arrives. */
export type TapSeat = {
  id: string
  /** What the phone marked for them. */
  marked: number
  /** What the Host marked by hand („Получих“) for them and did not give back. */
  byHand: number
  /** What they owe now; below zero, what they have paid too much. */
  balance: number
}

export type TapNow = {
  /** What to ask the Host to confirm, by seat. */
  ask: Map<string, number>
  /** What the Host has by hand for it besides that. */
  knownCents: number
  /** The Host has or is asked for all of it: nobody has to be told anything. */
  whole: boolean
}

/**
 * What a tap is still to be asked for when it arrives. Its money left the
 * phone once, but meanwhile lines may have moved and the Host may have marked
 * a part of it by hand, perhaps on another of its seats.
 *
 * Each seat needs what was marked for it and is not by hand on it, and is asked
 * for as much of that as it still owes. What is `spare` follows the lines to
 * the rest of its people's debt, in the order of `seats` (the Guest's own
 * first). By hand above a seat's own mark is counted as spare money first.
 * What remains of it paid either a line that has gone back, and then lies there
 * unneeded and is not asked for again, or something new: then what was marked
 * for the others is still to come.
 *
 * Without `sinceTap` the money by hand may be from before the tap: it only
 * keeps the spare from moving, and stands for the tap when nothing is asked.
 */
export function tapOnArrival(
  seats: readonly TapSeat[],
  /** `byHand` is only what came after the tap. */
  sinceTap: boolean,
): TapNow {
  const sum = (of: (seat: TapSeat) => number) =>
    seats.reduce((cents, seat) => cents + of(seat), 0)
  const owed = (seat: TapSeat) => Math.max(0, seat.balance)
  const need = (seat: TapSeat) =>
    sinceTap ? Math.max(0, seat.marked - seat.byHand) : seat.marked
  const needOwed = (seat: TapSeat) => Math.min(need(seat), owed(seat))
  const lies = (seat: TapSeat) =>
    sinceTap ? Math.min(seat.byHand, Math.max(0, -seat.balance)) : 0

  const total = sum((seat) => seat.marked)
  // From before the tap, money of somebody it marked nothing for is not its.
  const byHand = sum((seat) => (sinceTap || seat.marked ? seat.byHand : 0))
  const elsewhere = byHand - (total - sum(need))
  const spare = sum(need) - sum(needOwed) - elsewhere

  const ask = new Map(seats.map((seat) => [seat.id, 0]))
  let left = sum(needOwed) + Math.max(spare, -sum(lies))
  for (const most of [needOwed, owed]) {
    for (const seat of seats) {
      const asked = ask.get(seat.id) ?? 0
      const more = Math.max(0, Math.min(left, most(seat) - asked))
      ask.set(seat.id, asked + more)
      left -= more
    }
  }

  const asked = [...ask.values()].reduce((cents, one) => cents + one, 0)
  const knownCents = sinceTap || !asked ? byHand : 0
  return { ask, knownCents, whole: sinceTap && asked + knownCents >= total }
}
