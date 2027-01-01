import type { BillTotals } from './bill-calculations'
import { COMBINED_PAYMENT_MESSAGES } from './combined-payment-messages'

export type CoveredPaymentRequest = {
  coveredParticipantIds?: string[]
  coveredParticipantId?: string
}

/** What a Pay request asks for: what the payer has left plus each covered seat's. */
export type PayRequestPrice = {
  payerAmountCents: number
  coveredAmountsByParticipant: Record<string, number>
  coveredAmountCents: number
  totalCents: number
}

export function getCoveredParticipantIds(
  request: CoveredPaymentRequest,
): string[] {
  if (
    request.coveredParticipantIds &&
    request.coveredParticipantIds.length > 0
  ) {
    return request.coveredParticipantIds
  }
  if (request.coveredParticipantId) {
    return [request.coveredParticipantId]
  }
  return []
}

function isCombinedPaymentRequest(request: CoveredPaymentRequest): boolean {
  return getCoveredParticipantIds(request).length > 0
}

export function isSoloPaymentRequest(request: CoveredPaymentRequest): boolean {
  return !isCombinedPaymentRequest(request)
}

export function isAwaitingHostConfirmation(request: {
  status: string
  transferInitiatedAt?: number
}): boolean {
  return request.status === 'pending' && request.transferInitiatedAt != null
}

/**
 * Whether a pay-for-others request still locks its Covered seats. A
 * reservation (transfer not started yet) only holds while the payer's guest
 * session is alive; a started transfer holds until the Host confirms or
 * rejects it.
 */
export function holdsCoveredSeats(
  request: { status: string; transferInitiatedAt?: number },
  payerSessionAlive: boolean,
): boolean {
  if (request.status !== 'pending') return false
  return isAwaitingHostConfirmation(request) || payerSessionAlive
}

export function participantRemainingCents(
  totals: BillTotals,
  participantId: string,
): number {
  if (!(participantId in totals.byParticipant)) return 0
  return Math.max(0, totals.byParticipant[participantId].balanceCents)
}

/** What a phone marked for each seat; a seat not in it was not marked. */
export type MarkedCents = ReadonlyMap<string, number>

/**
 * What a Pay request takes for a seat: all it owes now, but never more than
 * the phone marked for it, when it said.
 */
export function payableCents(
  totals: BillTotals,
  participantId: string,
  marked?: MarkedCents,
): number {
  const remaining = participantRemainingCents(totals, participantId)
  return marked
    ? Math.min(remaining, marked.get(participantId) ?? 0)
    : remaining
}

/**
 * A line may move between the people of one tap after it: what they need no
 * more of the marked total goes to the rest of their debt, `ownId` first.
 * `knownCents` of it the Host has by hand, so that is not told again.
 */
export function spreadMarked(
  totals: BillTotals,
  ownId: string,
  marked: MarkedCents,
  knownCents: number,
): MarkedCents {
  const spread = new Map<string, number>()
  for (const id of [ownId, ...marked.keys()]) {
    spread.set(id, payableCents(totals, id, marked))
  }
  const sum = (sums: MarkedCents) =>
    [...sums.values()].reduce((a, b) => a + b, 0)
  let left = Math.max(0, sum(marked) - sum(spread) - knownCents)
  for (const [id, cents] of spread) {
    const more = Math.min(left, participantRemainingCents(totals, id) - cents)
    spread.set(id, cents + more)
    left -= more
  }
  return spread
}

function validateCoveredParticipantIds(
  coveredParticipantIds: string[],
  payerParticipantId: string,
  coveredPendingIds: Set<string>,
  totals: BillTotals,
  marked: MarkedCents | undefined,
):
  | { ok: true; coveredAmountsByParticipant: Record<string, number> }
  | { ok: false; message: string } {
  const uniqueIds = [...new Set(coveredParticipantIds)]
  if (uniqueIds.length !== coveredParticipantIds.length) {
    return { ok: false, message: COMBINED_PAYMENT_MESSAGES.duplicateCovered }
  }

  if (uniqueIds.includes(payerParticipantId)) {
    return { ok: false, message: COMBINED_PAYMENT_MESSAGES.sameParticipant }
  }

  const coveredAmountsByParticipant: Record<string, number> = {}
  for (const coveredId of uniqueIds) {
    if (coveredPendingIds.has(coveredId)) {
      return {
        ok: false,
        message: COMBINED_PAYMENT_MESSAGES.coveredPendingExists,
      }
    }
    const coveredAmountCents = payableCents(totals, coveredId, marked)
    if (coveredAmountCents <= 0) {
      return {
        ok: false,
        message: COMBINED_PAYMENT_MESSAGES.coveredAlreadyPaid,
      }
    }
    coveredAmountsByParticipant[coveredId] = coveredAmountCents
  }

  return { ok: true, coveredAmountsByParticipant }
}

/**
 * Price a Pay request from the bill's current totals. Paying only for oneself,
 * the payer must still owe something; covering others, the payer may owe
 * nothing (e.g. already paid) and still pay for them.
 */
export function pricePayRequest(input: {
  payerParticipantId: string
  coveredParticipantIds: string[]
  /** Seats another live Pay request already pays for. */
  coveredPendingIds: Set<string>
  totals: BillTotals
  marked?: MarkedCents
}): ({ ok: true } & PayRequestPrice) | { ok: false; message: string } {
  const payerAmountCents = payableCents(
    input.totals,
    input.payerParticipantId,
    input.marked,
  )
  if (input.coveredParticipantIds.length === 0) {
    if (payerAmountCents <= 0) {
      return { ok: false, message: COMBINED_PAYMENT_MESSAGES.payerNothingOwed }
    }
    return {
      ok: true,
      payerAmountCents,
      coveredAmountsByParticipant: {},
      coveredAmountCents: 0,
      totalCents: payerAmountCents,
    }
  }

  const covered = validateCoveredParticipantIds(
    input.coveredParticipantIds,
    input.payerParticipantId,
    input.coveredPendingIds,
    input.totals,
    input.marked,
  )
  if (!covered.ok) return covered

  const coveredAmountCents = Object.values(
    covered.coveredAmountsByParticipant,
  ).reduce((sum, amount) => sum + amount, 0)
  return {
    ok: true,
    payerAmountCents,
    coveredAmountsByParticipant: covered.coveredAmountsByParticipant,
    coveredAmountCents,
    totalCents: payerAmountCents + coveredAmountCents,
  }
}

export function getCoveredAmountsFromRequest(
  request: CoveredPaymentRequest & {
    coveredAmountCents?: number
    coveredAmountsByParticipant?: Record<string, number>
  },
): Record<string, number> {
  if (
    request.coveredAmountsByParticipant &&
    Object.keys(request.coveredAmountsByParticipant).length > 0
  ) {
    return request.coveredAmountsByParticipant
  }
  const ids = getCoveredParticipantIds(request)
  if (ids.length === 1 && request.coveredAmountCents != null) {
    return { [ids[0]]: request.coveredAmountCents }
  }
  return {}
}

/**
 * What these seats still owe beyond a Sent request: Units taken after it went.
 * Seat by seat, so one that got cheaper does not hide what another took.
 */
export function notInRequestCents(
  request: { amountBySeat?: Partial<Record<string, number>> } | null,
  seatIds: readonly string[],
  remainingOf: (seatId: string) => number,
): number {
  const inIt = request?.amountBySeat
  // Nothing sent, or a server from before it said so.
  if (!inIt) return 0
  return seatIds.reduce(
    (sum, id) => sum + Math.max(0, remainingOf(id) - (inIt[id] ?? 0)),
    0,
  )
}

/** Somebody else's payment for this phone's Guest, as the phone hears of it. */
export interface FriendPays {
  payerName: string
  coveredAmountCents: number
  /** Absent from a server that does not say it yet. */
  sent?: boolean
}

/**
 * What a friend pays for this phone's Guest, and what the phone still owes
 * beside it. Until it is sent it is priced from the bill as it stands, so it
 * has all of the Guest's Share; then it stays as it went. The phone's Covered
 * seats are never in it, unless a payment of their own waits. Null when there
 * is nothing to say: not sent, and nothing owed any more.
 */
export function besideFriendPays(
  cover: FriendPays,
  ownId: string,
  seatIds: readonly string[],
  waitingIds: readonly string[],
  remainingOf: (seatId: string) => number,
): { paysCents: number; leftCents: number } | null {
  const own = remainingOf(ownId)
  const paysCents = cover.sent === false ? own : cover.coveredAmountCents
  const others = seatIds
    .filter((id) => id !== ownId && !waitingIds.includes(id))
    .reduce((sum, id) => sum + remainingOf(id), 0)
  if (cover.sent === false && own + others <= 0) return null
  return {
    paysCents,
    leftCents: (cover.sent ? Math.max(0, own - paysCents) : 0) + others,
  }
}
