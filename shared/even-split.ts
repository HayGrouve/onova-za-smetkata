import { getCoveredParticipantIds } from './combined-payment'

export type EvenSplitExclusion = 'paid' | 'sent'

export interface EvenSplitSeats {
  /** Seats that share the free Units, in table order. */
  includedIds: string[]
  /** Seats left out so nobody who paid gets a new debt, in table order. */
  excluded: Array<{ id: string; reason: EvenSplitExclusion }>
}

/**
 * Who „Раздели поравно“ splits the free Units among: every seat that has not
 * paid anything toward its Share and has no Sent transfer, so the split never
 * adds debt to someone who already paid. Only money up to the Share counts:
 * a seat with a Share of 0 holding someone else's overpay paid nothing, so
 * the set never depends on whether that overpay went back yet. The Host seat
 * is always in (the Host never pays the Host), so when every Guest paid the
 * free Units stay with the Host. The Host's dialog names both groups and the
 * server checks the same set.
 */
export function evenSplitSeats(input: {
  participants: ReadonlyArray<{ id: string; sortOrder: number }>
  hostParticipantId?: string
  payments: ReadonlyArray<{ participantId: string; amountCents: number }>
  /** Each seat's Share as it stands. */
  owedCents: Readonly<Record<string, number>>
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
    [...netPaid]
      .filter(([id, cents]) => Math.min(cents, input.owedCents[id] ?? 0) > 0)
      .map(([id]) => id),
  )

  const ordered = [...input.participants].sort(
    (a, b) => a.sortOrder - b.sortOrder,
  )
  const includedIds: string[] = []
  const excluded: EvenSplitSeats['excluded'] = []
  for (const { id } of ordered) {
    if (id === input.hostParticipantId) includedIds.push(id)
    else if (sent.has(id)) excluded.push({ id, reason: 'sent' })
    else if (paid.has(id)) excluded.push({ id, reason: 'paid' })
    else includedIds.push(id)
  }
  return { includedIds, excluded }
}

/** The Host's split matches the server's set (order does not matter). */
export function isSameSeatSet(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const left = new Set(a)
  return left.size === new Set(b).size && b.every((id) => left.has(id))
}
