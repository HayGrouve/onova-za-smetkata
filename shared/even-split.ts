import { getCoveredParticipantIds } from './combined-payment'

export type EvenSplitExclusion = 'paid' | 'sent'

export interface EvenSplitSeats {
  /** Seats that share the free Units, in table order. */
  includedIds: string[]
  /** Seats left out so nobody who paid gets a new debt, in table order. */
  excluded: Array<{ id: string; reason: EvenSplitExclusion }>
  /** Everyone paid or sent already, so everyone shares and owes more. */
  everyonePaid: boolean
}

/**
 * Who „Раздели поравно“ splits the free Units among: every seat that has not
 * paid anything and has no Sent transfer, so the split never adds debt to
 * someone who already paid. If that leaves nobody, everyone shares. The Host's
 * dialog names both groups and the server checks the same set.
 */
export function evenSplitSeats(input: {
  participants: ReadonlyArray<{ id: string; sortOrder: number }>
  payments: ReadonlyArray<{ participantId: string; amountCents: number }>
  sentRequests: ReadonlyArray<{
    payerParticipantId: string
    coveredParticipantIds?: string[]
    coveredParticipantId?: string
  }>
}): EvenSplitSeats {
  const sent = new Set<string>()
  for (const request of input.sentRequests) {
    sent.add(request.payerParticipantId)
    for (const id of getCoveredParticipantIds(request)) sent.add(id)
  }
  // Net of refunds: a seat whose money all went back paid nothing.
  const netPaid = new Map<string, number>()
  for (const payment of input.payments) {
    netPaid.set(
      payment.participantId,
      (netPaid.get(payment.participantId) ?? 0) + payment.amountCents,
    )
  }
  const paid = new Set(
    [...netPaid].filter(([, cents]) => cents > 0).map(([id]) => id),
  )

  const ordered = [...input.participants].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  )
  const includedIds: string[] = []
  const excluded: EvenSplitSeats['excluded'] = []
  for (const { id } of ordered) {
    if (sent.has(id)) excluded.push({ id, reason: 'sent' })
    else if (paid.has(id)) excluded.push({ id, reason: 'paid' })
    else includedIds.push(id)
  }
  if (includedIds.length === 0) {
    return {
      includedIds: ordered.map((seat) => seat.id),
      excluded: [],
      everyonePaid: ordered.length > 0,
    }
  }
  return { includedIds, excluded, everyonePaid: false }
}

/** The Host's split matches the server's set (order does not matter). */
export function isSameSeatSet(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const left = new Set(a)
  return left.size === new Set(b).size && b.every((id) => left.has(id))
}
