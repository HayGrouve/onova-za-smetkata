/**
 * Live activity on a bill ("Деси взе Пилешка пържола"), derived on the client
 * by diffing two successive reactive snapshots. There is no server-side log:
 * you see what happens while the receipt is open.
 */

export interface ActivitySnapshot {
  /** Unit key (`itemId:unitIndex`) to member seat ids. */
  unitMembers: Map<string, string[]>
  itemNames: Map<string, string>
  /** Item id to quantity: a Unit past the end went with a quantity edit. */
  itemQuantities: Map<string, number>
  /** Seats with a phone on the table right now. */
  activeSeatIds: Set<string>
  /**
   * Seat id to money received, before refunds (`receivedBySeat`). Hosts see
   * every seat; a guest phone sees only its own seats.
   */
  paidCents: Map<string, number>
}

/**
 * What each seat received: positive rows only. A refund (negative) or a
 * kept row (0) is not a payment, so undoing a refund never reads „платено“.
 */
export function receivedBySeat(
  payments: ReadonlyArray<{ participantId: string; amountCents: number }>,
): Map<string, number> {
  const received = new Map<string, number>()
  for (const payment of payments) {
    if (payment.amountCents <= 0) continue
    received.set(
      payment.participantId,
      (received.get(payment.participantId) ?? 0) + payment.amountCents,
    )
  }
  return received
}

export type ActivityKind = 'joined' | 'took' | 'released' | 'shared' | 'paid'

export interface ActivityEvent {
  id: string
  at: number
  kind: ActivityKind
  seatId: string
  /** Every seat the event is about (a Shared Unit names all its members). */
  seatIds: string[]
  text: string
}

function parseUnitKey(unitKeyValue: string): {
  itemId: string
  unitIndex: number
} {
  const separator = unitKeyValue.lastIndexOf(':')
  return separator === -1
    ? { itemId: unitKeyValue, unitIndex: 0 }
    : {
        itemId: unitKeyValue.slice(0, separator),
        unitIndex: Number(unitKeyValue.slice(separator + 1)),
      }
}

export function diffActivity(
  prev: ActivitySnapshot,
  next: ActivitySnapshot,
  labelOf: (seatId: string) => string,
  at: number,
): ActivityEvent[] {
  const events: ActivityEvent[] = []
  const push = (
    kind: ActivityKind,
    seatId: string,
    text: string,
    seatIds: string[] = [seatId],
  ) => {
    events.push({
      id: `${at}:${events.length}`,
      at,
      kind,
      seatId,
      seatIds,
      text,
    })
  }

  for (const seatId of next.activeSeatIds) {
    if (!prev.activeSeatIds.has(seatId)) {
      push('joined', seatId, `${labelOf(seatId)} седна на масата`)
    }
  }

  const keys = new Set([...prev.unitMembers.keys(), ...next.unitMembers.keys()])
  for (const key of keys) {
    const before = prev.unitMembers.get(key) ?? []
    const after = next.unitMembers.get(key) ?? []
    const { itemId, unitIndex } = parseUnitKey(key)
    const item = next.itemNames.get(itemId) ?? prev.itemNames.get(itemId)
    if (!item) continue
    const added = after.filter((id) => !before.includes(id))
    const removed = before.filter((id) => !after.includes(id))
    if (added.length > 0 && after.length > 1) {
      const names = after.map(labelOf)
      push(
        'shared',
        added[0],
        `${names.slice(0, -1).join(', ')} и ${names.at(-1)} делят ${item}`,
        after,
      )
    } else {
      for (const id of added) push('took', id, `${labelOf(id)} взе ${item}`)
    }
    // A Unit deleted with its line, or cut by a quantity edit, is not
    // "returned" by anyone.
    if (unitIndex < (next.itemQuantities.get(itemId) ?? 0)) {
      for (const id of removed) {
        push('released', id, `${labelOf(id)} върна ${item}`)
      }
    }
  }

  for (const [seatId, cents] of next.paidCents) {
    if (cents > (prev.paidCents.get(seatId) ?? 0)) {
      push('paid', seatId, `${labelOf(seatId)}: платено`)
    }
  }

  return events
}
