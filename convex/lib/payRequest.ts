/**
 * The Pay request lifecycle. A Guest phone asks to pay its own Share — plus
 * its Covered seats and any other Guests it picks — and the Host settles it:
 *
 *   Reservation  pending, nothing sent yet; holds the other seats while the
 *                phone stays on the bill
 *   Sent         pending with a transfer — or cash the Guest will hand over
 *                (`method: 'cash'`) — recorded („Чака“) until the Host
 *                confirms (payments recorded) or rejects it
 *
 * Any pending request may also be cancelled. A phone has at most one pending
 * request. Other modules report what happens to sessions, seats and bills
 * through the `on…` events instead of editing requests themselves.
 */
import { ConvexError } from 'convex/values'
import type { WithoutSystemFields } from 'convex/server'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { calculateBillTotals } from '../../shared/bill-calculations'
import type { BillTotals } from '../../shared/bill-calculations'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot'
import {
  INTENT_LIFETIME_MS,
  getCoveredAmountsFromRequest,
  getCoveredParticipantIds,
  holdsCoveredSeats,
  isAwaitingHostConfirmation,
  participantRemainingCents,
  payableCents,
  pricePayRequest,
} from '../../shared/combined-payment'
import type { MarkedCents } from '../../shared/combined-payment'
import { COMBINED_PAYMENT_MESSAGES } from '../../shared/combined-payment-messages'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages'
import { validateReceivedTransfer } from '../../shared/payment-amount-schema'
import { assertBillDraft } from './assertBillDraft'
import { loadBillRelations } from './billListSummary'
import { isGuestSessionLive } from './guestSession'
import {
  billTotalsOf,
  isRejectionSettled,
  openRejections,
} from './rejectionNotice'
import { byHandCents, payerInstead } from '../../shared/covering-payment'
import { tapOnArrival } from '../../shared/marked-tap'
import type { TapNow } from '../../shared/marked-tap'
import { mergeChain } from '../../shared/seat-merges'
import { BILL_PARTICIPANTS_MAX } from '../../shared/validation/constants'
import { isValidSessionToken } from '../../shared/guest-claim-schema'
import { hashSessionToken } from './sessionTokenHash'
import type { GuestActor } from './guestSession'
import { assertRateLimit } from './rateLimit'
import { touchBill } from './touchBill'
import { seatAmountsOf } from './waitingSeats'

type PayRequest = Doc<'combinedPaymentRequests'>
/** „Ще дам в брой“; a transfer has no method. */
type PayMethod = PayRequest['method']

async function pendingForBill(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
): Promise<PayRequest[]> {
  return await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_status', (q) =>
      q.eq('billId', billId).eq('status', 'pending'),
    )
    .collect()
}

async function resolve(
  ctx: MutationCtx,
  request: PayRequest,
  status: 'confirmed' | 'rejected' | 'cancelled',
): Promise<void> {
  await ctx.db.patch(request._id, { status, resolvedAt: Date.now() })
}

async function loadBillTotals(
  ctx: QueryCtx | MutationCtx,
  bill: Doc<'bills'>,
): Promise<BillTotals> {
  const relations = await loadBillRelations(ctx, bill._id)
  const { calculationInput } = toBillCalculationSnapshot(
    relations,
    billContextOf(bill),
  )
  return calculateBillTotals(calculationInput)
}

/**
 * Pending requests that still hold their seats: every Sent one, and
 * Reservations whose phone is still on the bill. A phone that left (released
 * or expired) no longer keeps the covered Guest from paying.
 *
 * `isLive` decides whether a phone is within its TTL. Mutations pass the real
 * check; queries pass nothing and count every session that still exists as
 * alive, since a query must not read the clock or a heartbeat's presence row
 * (the minute sweep ends quiet sessions soon enough).
 */
async function loadSeatHoldingRequests(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
  isLive: (session: Doc<'guestSessions'>) => Promise<boolean> = () =>
    Promise.resolve(true),
): Promise<PayRequest[]> {
  const holding: PayRequest[] = []
  for (const request of await pendingForBill(ctx, billId)) {
    const session = await ctx.db.get(request.guestSessionId)
    const alive = session !== null && (await isLive(session))
    if (holdsCoveredSeats(request, alive)) holding.push(request)
  }
  return holding
}

// ── Reads ────────────────────────────────────────────────────────────────

/**
 * A session's pending requests, by its session and status index.
 */
async function pendingForSession(
  ctx: QueryCtx | MutationCtx,
  sessionId: Id<'guestSessions'>,
): Promise<PayRequest[]> {
  return await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_guestSessionId_status', (q) =>
      q.eq('guestSessionId', sessionId).eq('status', 'pending'),
    )
    .collect()
}

/** This phone's pending request — a Reservation or Sent — if it has one. */
export async function pendingPayRequestOf(
  ctx: QueryCtx | MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<PayRequest | null> {
  const requests = await pendingForSession(ctx, session._id)
  return requests.find((request) => request.billId === session.billId) ?? null
}

/** Sent requests the Host still has to confirm or reject. */
export async function sentPayRequestsForBill(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
): Promise<PayRequest[]> {
  return (await pendingForBill(ctx, billId)).filter(isAwaitingHostConfirmation)
}

/**
 * The seats a pending request pays for. A Sent transfer that holds nothing for
 * its payer (their own Share was settled, they only paid for others) leaves
 * that seat free: what it owes later is not on its way. A Reservation always
 * keeps its payer, since it is priced again when sent.
 */
function seatsPaidBy(request: PayRequest): Id<'participants'>[] {
  const covered = getCoveredParticipantIds(request) as Id<'participants'>[]
  return isAwaitingHostConfirmation(request) && request.payerAmountCents <= 0
    ? covered
    : [request.payerParticipantId, ...covered]
}

/**
 * Seats a Sent transfer from another phone already pays for, until the Host
 * confirms or rejects it. The Pay step locks on these before Revolut opens;
 * `priceForPhone` refuses the same seats. Seat ids only, never the amount.
 */
export async function seatsWaitingElsewhere(
  ctx: QueryCtx | MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<string[]> {
  const sent = (await sentPayRequestsForBill(ctx, session.billId)).filter(
    (request) => request.guestSessionId !== session._id,
  )
  return [...new Set(sent.flatMap(seatsPaidBy))]
}

/** The live request another phone holds that pays for `participantId`. */
export async function payRequestCovering(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
  participantId: Id<'participants'>,
): Promise<PayRequest | null> {
  const holding = await loadSeatHoldingRequests(ctx, billId)
  return (
    holding.find((request) =>
      getCoveredParticipantIds(request).includes(participantId),
    ) ?? null
  )
}

/**
 * „<Host> не вижда превода ти“: the Host rejected the latest transfer this
 * phone sent. Only the phone whose session token sent it sees it — never a
 * new phone on the same seat. It goes away when the phone sends again, closes
 * it, or once every seat it paid for owes nothing or got money after the
 * rejection (cash, a cover, a resend from elsewhere).
 */
export async function rejectionForPhone(
  ctx: QueryCtx | MutationCtx,
  guest: GuestActor,
): Promise<PayRequest | null> {
  const senderTokenHash = await hashSessionToken(guest.session.sessionToken)
  const sent = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_senderTokenHash', (q) =>
      q.eq('billId', guest.bill._id).eq('senderTokenHash', senderTokenHash),
    )
    .collect()
  const latest = sent.reduce<PayRequest | null>(
    (newest, request) =>
      !newest ||
      (request.transferInitiatedAt ?? 0) >= (newest.transferInitiatedAt ?? 0)
        ? request
        : newest,
    null,
  )
  if (
    !latest ||
    latest.status !== 'rejected' ||
    latest.rejectionSeenAt != null
  ) {
    return null
  }

  const relations = await loadBillRelations(ctx, guest.bill._id)
  const totals = billTotalsOf(guest.bill, relations)
  return isRejectionSettled(latest, totals, relations.payments) ? null : latest
}

/** The phone read „<Host> не вижда превода ти“: do not show it again. */
export async function dismissPayRequestRejection(
  ctx: MutationCtx,
  guest: GuestActor,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<void> {
  const request = await ctx.db.get(requestId)
  if (
    !request ||
    request.billId !== guest.bill._id ||
    request.senderTokenHash !==
      (await hashSessionToken(guest.session.sessionToken)) ||
    request.status !== 'rejected'
  ) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotFound)
  }
  if (request.rejectionSeenAt == null) {
    await ctx.db.patch(requestId, { rejectionSeenAt: Date.now() })
  }
}

/** This phone has sent a transfer the Host has not confirmed or rejected yet. */
export async function hasSentPayRequest(
  ctx: QueryCtx | MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<boolean> {
  const pending = await pendingPayRequestOf(ctx, session)
  return pending !== null && isAwaitingHostConfirmation(pending)
}

// ── Guest intents ────────────────────────────────────────────────────────

/** Pay requests are rows: one phone must not grow them without bound. */
async function assertGuestIntentAllowed(
  ctx: MutationCtx,
  guest: GuestActor,
): Promise<void> {
  await assertRateLimit(
    ctx,
    `payRequest:${guest.session.sessionToken}`,
    30,
    60_000,
  )
  assertBillDraft(guest.bill)
}

/**
 * Who this phone pays for, priced now: its own seat, its Covered seats that
 * still owe something, and the other Guests it picked. `paidOthers` decides
 * whether a picked Guest with nothing left is refused or quietly left out.
 * `marked` is what a tap may still ask for each seat; the rest stays owed.
 * `ok: false` when there is nothing to pay for.
 */
async function priceForPhone(
  ctx: MutationCtx,
  guest: GuestActor,
  existing: PayRequest | null,
  otherSeatIds: Id<'participants'>[],
  paidOthers: 'refuse' | 'skip',
  marked?: MarkedCents,
) {
  const { bill, session } = guest
  for (const seatId of otherSeatIds) {
    const seat = await ctx.db.get(seatId)
    // Gone from the bill before the transfer got here: owes nothing any more.
    if (!seat && paidOthers === 'skip') continue
    if (!seat || seat.billId !== bill._id) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
    }
  }

  const totals = await loadBillTotals(ctx, bill)
  const now = Date.now()
  const holding = await loadSeatHoldingRequests(ctx, bill._id, (other) =>
    isGuestSessionLive(ctx, other, now),
  )
  // One payer per Share: a Guest another phone pays for cannot pay again.
  const coveredElsewhere = holding.some(
    (request) =>
      request.guestSessionId !== session._id &&
      getCoveredParticipantIds(request).includes(session.participantId),
  )
  if (coveredElsewhere) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.payerCoveredByOther)
  }

  const owes = (id: Id<'participants'>) =>
    participantRemainingCents(totals, id) > 0
  // The seat's transfer is on its way from a phone that has left since: a
  // new phone on the seat must not send the same Share again.
  const ownTransferWaiting = holding.some(
    (request) =>
      request.guestSessionId !== session._id &&
      request.payerParticipantId === session.participantId &&
      isAwaitingHostConfirmation(request) &&
      seatsPaidBy(request).includes(session.participantId),
  )
  if (ownTransferWaiting && owes(session.participantId)) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.ownTransferWaiting)
  }
  const pays = (id: Id<'participants'>) => payableCents(totals, id, marked) > 0
  const coveredSeats = guest.seatIds.filter(
    (id) => id !== session.participantId && pays(id),
  )
  const others =
    paidOthers === 'skip' ? otherSeatIds.filter(pays) : otherSeatIds
  const coveredParticipantIds = [...new Set([...coveredSeats, ...others])]

  const paidElsewhere = new Set<string>()
  for (const request of holding) {
    if (request._id === existing?._id) continue
    for (const id of seatsPaidBy(request)) paidElsewhere.add(id)
  }
  const priced = pricePayRequest({
    payerParticipantId: session.participantId,
    coveredParticipantIds,
    coveredPendingIds: paidElsewhere,
    totals,
    marked,
  })
  if (!priced.ok) {
    if (priced.message === COMBINED_PAYMENT_MESSAGES.payerNothingOwed) {
      return priced
    }
    throw new ConvexError(priced.message)
  }
  return { ...priced, coveredParticipantIds }
}

/** Cancelled rows cleared per new request; one phone leaves at most one. */
const CANCELLED_CLEARED = 100

/**
 * A new request takes the place of the ones this phone cancelled, so a bill
 * holds at most one cancelled request per session.
 */
async function clearCancelled(
  ctx: MutationCtx,
  sessionId: Id<'guestSessions'>,
): Promise<void> {
  const cancelled = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_guestSessionId_status', (q) =>
      q.eq('guestSessionId', sessionId).eq('status', 'cancelled'),
    )
    .take(CANCELLED_CLEARED)
  for (const request of cancelled) await ctx.db.delete(request._id)
}

/**
 * The phone sends again, so what it was told about an earlier transfer is
 * over: cancelling the new one does not bring the old notice back.
 */
async function forgetRejections(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  senderTokenHash: string,
): Promise<void> {
  const sent = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_senderTokenHash', (q) =>
      q.eq('billId', billId).eq('senderTokenHash', senderTokenHash),
    )
    .collect()
  for (const request of sent) {
    if (request.status === 'rejected' && request.rejectionSeenAt == null) {
      await ctx.db.patch(request._id, { rejectionSeenAt: Date.now() })
    }
  }
}

async function writePending(
  ctx: MutationCtx,
  guest: GuestActor,
  existing: PayRequest | null,
  priced: Extract<Awaited<ReturnType<typeof priceForPhone>>, { ok: true }>,
  sent: { method: PayMethod } | null,
): Promise<PayRequest> {
  const solo = priced.coveredParticipantIds.length === 0
  const senderTokenHash = await hashSessionToken(guest.session.sessionToken)
  if (sent) await forgetRejections(ctx, guest.bill._id, senderTokenHash)
  if (!existing) await clearCancelled(ctx, guest.session._id)
  const fields = {
    coveredParticipantIds: solo ? undefined : priced.coveredParticipantIds,
    coveredAmountsByParticipant: solo
      ? undefined
      : priced.coveredAmountsByParticipant,
    coveredAmountCents: priced.coveredAmountCents,
    payerAmountCents: priced.payerAmountCents,
    totalCents: priced.totalCents,
    ...(sent
      ? {
          transferInitiatedAt: Date.now(),
          method: sent.method,
          senderTokenHash,
        }
      : {}),
  }
  const requestId = existing
    ? existing._id
    : await ctx.db.insert('combinedPaymentRequests', {
        ...fields,
        billId: guest.bill._id,
        payerParticipantId: guest.session.participantId,
        status: 'pending',
        guestSessionId: guest.session._id,
        createdAt: Date.now(),
      })
  if (existing) await ctx.db.patch(requestId, fields)
  const request = await ctx.db.get(requestId)
  if (!request) throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotFound)
  return request
}

/**
 * Pick the other Guests this phone pays for, before sending anything. The
 * Reservation holds their seats so their phones show who is paying; picking
 * nobody drops it. Locked once the transfer is Sent.
 */
export async function reservePayRequest(
  ctx: MutationCtx,
  guest: GuestActor,
  otherSeatIds: Id<'participants'>[],
): Promise<PayRequest | null> {
  await assertGuestIntentAllowed(ctx, guest)
  const existing = await pendingPayRequestOf(ctx, guest.session)
  if (existing && isAwaitingHostConfirmation(existing)) {
    throw new ConvexError(
      COMBINED_PAYMENT_MESSAGES.selectionLockedAfterTransfer,
    )
  }
  if (otherSeatIds.length === 0) {
    if (existing) await resolve(ctx, existing, 'cancelled')
    return null
  }
  const priced = await priceForPhone(
    ctx,
    guest,
    existing,
    otherSeatIds,
    'refuse',
  )
  if (!priced.ok) throw new ConvexError(priced.message)
  return await writePending(ctx, guest, existing, priced, null)
}

/**
 * The phone opened Revolut, copied the IBAN or said „Ще дам в брой“: price the
 * request afresh and mark it Sent, in one step. Guests who paid in the meantime drop out; a
 * request that is already Sent stays as it is.
 */
export async function sendPayRequest(
  ctx: MutationCtx,
  guest: GuestActor,
  otherSeatIds: Id<'participants'>[],
  method?: PayMethod,
): Promise<PayRequest> {
  await assertGuestIntentAllowed(ctx, guest)
  const sent = await trySend(ctx, guest, otherSeatIds, { method })
  if (!sent) throw new ConvexError(COMBINED_PAYMENT_MESSAGES.payerNothingOwed)
  return sent
}

/** Null when nothing is owed, so there is nothing to send. */
async function trySend(
  ctx: MutationCtx,
  guest: GuestActor,
  otherSeatIds: Id<'participants'>[],
  { method, marked }: { method: PayMethod; marked?: MarkedCents },
): Promise<PayRequest | null> {
  const existing = await pendingPayRequestOf(ctx, guest.session)
  if (existing && isAwaitingHostConfirmation(existing)) return existing
  const priced = await priceForPhone(
    ctx,
    guest,
    existing,
    otherSeatIds,
    'skip',
    marked,
  )
  if (!priced.ok) {
    // Nothing will be sent for the people it was picked for: let them go.
    if (existing) await resolve(ctx, existing, 'cancelled')
    return null
  }
  const request = await writePending(ctx, guest, existing, priced, { method })
  // Home stops nagging these seats at once.
  await touchBill(ctx, guest.bill._id)
  return request
}

/** What became of one tap on a phone (`payIntents`), or null if we never heard of it. */
export async function findPayIntent(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
  intentId: string,
): Promise<Doc<'payIntents'> | null> {
  return await ctx.db
    .query('payIntents')
    .withIndex('by_billId_intentId', (q) =>
      q.eq('billId', billId).eq('intentId', intentId),
    )
    .first()
}

/** Taps one delivery may take back; a phone rarely has more than one unheard. */
const WITHDRAWN_PER_DELIVERY = 5

/**
 * Taps one bill remembers: ten for each of 50 people. Far below what one
 * transaction may read and write, so closing or deleting a bill always clears
 * them all at once, whatever someone with the link sends.
 */
export const PAY_INTENTS_PER_BILL = 500

async function rememberPayIntent(
  ctx: MutationCtx,
  intent: WithoutSystemFields<Doc<'payIntents'>>,
): Promise<void> {
  const known = await ctx.db
    .query('payIntents')
    .withIndex('by_billId_intentId', (q) => q.eq('billId', intent.billId))
    .take(PAY_INTENTS_PER_BILL)
  if (known.length >= PAY_INTENTS_PER_BILL) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.tooManyTaps)
  }
  await ctx.db.insert('payIntents', intent)
}

/**
 * `sendPayRequest` for a phone that repeats itself until it hears an answer:
 * one tap (`intentId`) sends at most once. Repeated after the Host confirmed
 * or rejected it, or after the Guest took it back, it does nothing. Neither
 * does a tap that got here after the Host had the money by hand.
 *
 * `withdrawnIds` are the taps the Guest took back before this one, as far as
 * the phone knows unheard. They go first, so this tap never finds the request
 * of one of them still waiting and passes for it.
 *
 * `markedCents` is what the phone showed at the tap. The bill may have moved
 * since (a line taken, a price or the tip raised) while the money that left is
 * that sum, so the Host is told no more than it. `markedMsAgo` is how long ago
 * that was: what the Host marked by hand since is the same money
 * (`tapOnArrival`). Cash is handed over later, for what the slip says then.
 *
 * When there is nothing to ask for, no request is made, and the phone hears who
 * paid instead or how much the Host has by hand: it must be able to say that
 * its money is on nobody's list.
 */
export async function deliverPayIntent(
  ctx: MutationCtx,
  guest: GuestActor,
  intent: {
    intentId: string
    otherSeatIds: Id<'participants'>[]
    method?: PayMethod
    withdrawnIds?: string[]
    markedCents?: TapCents
    markedMsAgo?: number
  },
): Promise<void> {
  const { intentId, method, markedCents, markedMsAgo } = intent
  await assertGuestIntentAllowed(ctx, guest)
  assertIntentId(intentId)
  assertTapCents(markedCents)
  for (const id of new Set(
    intent.withdrawnIds?.slice(-WITHDRAWN_PER_DELIVERY),
  )) {
    // A bad id takes nothing back; it must not stop the payment.
    if (id !== intentId && isValidSessionToken(id))
      await takeBack(ctx, guest, id)
  }
  if (await findPayIntent(ctx, guest.bill._id, intentId)) return
  const otherSeatIds = seatsNow(guest, intent.otherSeatIds)
  const seatIds = [...guest.seatIds, ...otherSeatIds]
  const payments = await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', guest.bill._id))
    .collect()
  const since = tapTime(markedMsAgo)
  const byHand = (seatId: string) => byHandCents(payments, seatId, since)
  const marked =
    method === 'cash' ? undefined : markedNow(guest, seatIds, markedCents)
  let tap: TapNow | undefined
  if (marked) {
    const { byParticipant } = await loadBillTotals(ctx, guest.bill)
    const seats = [...marked].map(([id, cents]) => ({
      id,
      marked: cents,
      byHand: byHand(id),
      balance: id in byParticipant ? byParticipant[id].balanceCents : 0,
    }))
    tap = tapOnArrival(seats, since !== undefined)
  }
  const sent = await trySend(ctx, guest, otherSeatIds, {
    method,
    marked: tap?.ask,
  })
  const coveredById =
    sent || tap?.whole
      ? undefined
      : paidInsteadBy(payments, seatIds, guest.seatIds)
  const knownCents = tap
    ? tap.knownCents
    : sent
      ? 0
      : [...new Set(seatIds)].reduce((sum, id) => sum + byHand(id), 0)
  await rememberPayIntent(ctx, {
    billId: guest.bill._id,
    intentId,
    ...(sent ? { requestId: sent._id } : {}),
    sentCents: (sent?.totalCents ?? 0) + knownCents,
    ...(method ? { method } : {}),
    ...(coveredById ? { coveredById } : {}),
  })
}

/**
 * Nothing is owed for the seats of a tap: the Guest who paid for one of them,
 * the phone's own first. Then the phone's money, if it was sent, is on nobody's
 * list, and only its Guest can tell the Host.
 */
function paidInsteadBy(
  payments: Doc<'payments'>[],
  seatIds: Id<'participants'>[],
  phoneSeatIds: Id<'participants'>[],
): Id<'participants'> | undefined {
  for (const seatId of seatIds) {
    const payerId = payerInstead(payments, seatId, phoneSeatIds)
    if (payerId) return payerId
  }
  return undefined
}

/**
 * What a phone says it marked, seat by seat; from a page opened before it kept
 * that, only the total.
 */
type TapCents = number | Record<Id<'participants'>, number>

/** When a tap was; unknown without an age, or with one no phone can have. */
function tapTime(markedMsAgo: number | undefined): number | undefined {
  return markedMsAgo !== undefined &&
    markedMsAgo >= 0 &&
    markedMsAgo <= INTENT_LIFETIME_MS
    ? Date.now() - markedMsAgo
    : undefined
}

/** Too large a sum needs no limit: a seat never counts for more than it owes. */
function assertTapCents(marked: TapCents | undefined): void {
  if (marked === undefined) return
  const sums = typeof marked === 'number' ? [marked] : Object.values(marked)
  if (
    sums.length > BILL_PARTICIPANTS_MAX ||
    !sums.every((cents) => Number.isSafeInteger(cents) && cents >= 0)
  ) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.invalidMarked)
  }
}

/**
 * The marked sums by the seats the bill has on arrival: what was marked for a
 * merged seat goes with it. A sum for a seat the tap does not pay for is
 * ignored, not refused: the seat may have left the phone since (a Covered one
 * the Host removed), and that must not stop the payment. The Guest's own seat
 * comes first (`tapOnArrival`). A total says something only when the tap pays
 * for one seat; otherwise undefined, and the bill decides alone.
 */
function markedNow(
  { bill, session }: GuestActor,
  seatIds: Id<'participants'>[],
  marked: TapCents | undefined,
): Map<string, number> | undefined {
  if (marked === undefined) return undefined
  if (typeof marked === 'number') {
    return new Set(seatIds).size === 1
      ? new Map([[session.participantId, marked]])
      : undefined
  }
  const now = new Map<string, number>([[session.participantId, 0]])
  for (const [id, cents] of Object.entries(marked)) {
    const seatId = seatNow(bill, id as Id<'participants'>)
    if (!seatIds.includes(seatId)) continue
    now.set(seatId, (now.get(seatId) ?? 0) + cents)
  }
  return now
}

/** Where the Host merged a seat since, or the seat itself. */
function seatNow(
  bill: Doc<'bills'>,
  seatId: Id<'participants'>,
): Id<'participants'> {
  return mergeChain(bill.seatMerges ?? [], seatId).at(-1)?.intoId ?? seatId
}

/**
 * The other seats a tap pays for, as the bill has them on arrival: one the
 * Host merged since is the seat it went into, unless that is the Guest's own
 * (its Share is in already) or the Host's (nothing to pay).
 */
function seatsNow(
  { bill, session }: GuestActor,
  seatIds: Id<'participants'>[],
): Id<'participants'>[] {
  const now = seatIds
    .slice(0, BILL_PARTICIPANTS_MAX)
    .map((id) => seatNow(bill, id))
  return [...new Set(now)].filter(
    (id) => id !== session.participantId && id !== bill.hostParticipantId,
  )
}

/**
 * „Отмени“ on a tap the phone does not know arrived: takes the request back if
 * it did, and if it did not, makes sure it never counts when it gets here late.
 */
export async function withdrawPayIntent(
  ctx: MutationCtx,
  guest: GuestActor,
  intentId: string,
): Promise<void> {
  await assertGuestIntentAllowed(ctx, guest)
  assertIntentId(intentId)
  await takeBack(ctx, guest, intentId)
}

/** Made like a session token: a UUID from the phone. */
function assertIntentId(intentId: string): void {
  if (!isValidSessionToken(intentId)) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotFound)
  }
}

async function takeBack(
  ctx: MutationCtx,
  guest: GuestActor,
  intentId: string,
): Promise<void> {
  const billId = guest.bill._id
  const known = await findPayIntent(ctx, billId, intentId)
  if (!known) {
    await rememberPayIntent(ctx, { billId, intentId, withdrawn: true })
    return
  }
  if (known.withdrawn) return
  await ctx.db.patch(known._id, { withdrawn: true })
  const pending = await pendingPayRequestOf(ctx, guest.session)
  if (!pending || pending._id !== known.requestId) return

  // Another tap found this request waiting and stands for it too: it stays,
  // paid the way that tap said.
  const standing = await ctx.db
    .query('payIntents')
    .withIndex('by_requestId', (q) => q.eq('requestId', pending._id))
    .order('desc')
    .collect()
  const other = standing.find((intent) => !intent.withdrawn)
  if (other) await ctx.db.patch(pending._id, { method: other.method })
  else await cancelPending(ctx, pending)
}

async function cancelPending(
  ctx: MutationCtx,
  request: PayRequest,
): Promise<void> {
  await resolve(ctx, request, 'cancelled')
  if (isAwaitingHostConfirmation(request)) await touchBill(ctx, request.billId)
}

/** The phone withdraws its pending request, Sent or not („Отмени“). */
export async function cancelPayRequest(
  ctx: MutationCtx,
  guest: GuestActor,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<void> {
  await assertGuestIntentAllowed(ctx, guest)
  const request = await ctx.db.get(requestId)
  if (
    !request ||
    request.billId !== guest.bill._id ||
    request.guestSessionId !== guest.session._id
  ) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotFound)
  }
  if (request.status !== 'pending') {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotPending)
  }
  await cancelPending(ctx, request)
}

// ── Host intents ─────────────────────────────────────────────────────────

async function requirePendingOnBill(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<PayRequest> {
  assertBillDraft(bill)
  const request = await ctx.db.get(requestId)
  if (!request || request.billId !== bill._id) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotFound)
  }
  if (request.status !== 'pending') {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.requestNotPending)
  }
  return request
}

/**
 * „Не виждам превода“ / „Парите не са при мен“: the Host did not get the
 * money; nothing is recorded.
 */
export async function rejectPayRequest(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<void> {
  const request = await requirePendingOnBill(ctx, bill, requestId)
  await resolve(ctx, request, 'rejected')
  // Settled already (cash came in while it waited): stamp it now, or a seat
  // owing again later would bring the notice back.
  await touchBill(ctx, bill._id)
}

/**
 * The Host received the money: record what the Guest sent — a payment for
 * the payer and one for each covered seat, at the request's amounts. A Share
 * that shrank since sending does not block it; that seat is Overpaid and the
 * Host gives the difference back to the payer.
 */
export async function confirmPayRequest(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<void> {
  const request = await requirePendingOnBill(ctx, bill, requestId)
  if (request.transferInitiatedAt == null) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.transferNotInitiated)
  }

  const note =
    request.method === 'cash'
      ? COMBINED_PAYMENT_MESSAGES.cashPaymentNote
      : COMBINED_PAYMENT_MESSAGES.combinedPaymentNote
  const now = Date.now()
  // A payer who already paid their own Share may still cover others.
  for (const entry of seatAmountsOf(request)) {
    const seat = await ctx.db.get(entry.participantId)
    if (!seat || seat.billId !== bill._id) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
    }
    const validated = validateReceivedTransfer({
      amountCents: entry.cents,
      note,
    })
    if (!validated.ok) throw new ConvexError(validated.message)
    await ctx.db.insert('payments', {
      billId: bill._id,
      participantId: entry.participantId,
      amountCents: validated.data.amountCents,
      note: validated.data.note,
      paidAt: now,
      ...(entry.participantId !== request.payerParticipantId
        ? { paidByParticipantId: request.payerParticipantId }
        : {}),
    })
  }

  await resolve(ctx, request, 'confirmed')
  await touchBill(ctx, bill._id)
}

// ── Events from sessions, seats and bills ────────────────────────────────

/** A phone left the bill: its Reservation goes, a Sent transfer stays for the Host. */
export async function onGuestSessionEnded(
  ctx: MutationCtx,
  sessionId: Id<'guestSessions'>,
): Promise<void> {
  for (const request of await pendingForSession(ctx, sessionId)) {
    if (!isAwaitingHostConfirmation(request)) {
      await resolve(ctx, request, 'cancelled')
    }
  }
}

/**
 * The phone is changing its Covered seats: the Pay step prices a new request
 * for the new seats, and once a transfer is Sent the seats are locked.
 */
export async function onCoveredSeatsChanging(
  ctx: MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<void> {
  const pending = await pendingPayRequestOf(ctx, session)
  if (!pending) return
  if (isAwaitingHostConfirmation(pending)) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.coveredSeatsLocked)
  }
  await resolve(ctx, pending, 'cancelled')
}

/**
 * A seat this phone covered is back on the bill („Отмени“): a request it has
 * not sent yet was priced without that seat, so it goes. A Sent one was
 * already there when the seat left, and stays.
 */
export async function onCoveredSeatRestored(
  ctx: MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<void> {
  const pending = await pendingPayRequestOf(ctx, session)
  if (pending && !isAwaitingHostConfirmation(pending)) {
    await resolve(ctx, pending, 'cancelled')
  }
}

/**
 * A phone took a seat: it inherits the seat's Sent transfer if that very phone
 * sent it (same session token) and its old session is gone. A phone that sat
 * in the Revolut app past the session TTL comes back with a new session, and
 * its transfer must still read „Чака“ there. Another phone taking the seat
 * never inherits it.
 */
export async function onSeatClaimed(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    participantId: Id<'participants'>
    session: Doc<'guestSessions'>
  },
): Promise<void> {
  const senderTokenHash = await hashSessionToken(args.session.sessionToken)
  for (const request of await pendingForBill(ctx, args.billId)) {
    if (request.payerParticipantId !== args.participantId) continue
    if (request.senderTokenHash !== senderTokenHash) continue
    if (request.guestSessionId === args.session._id) continue
    if ((await ctx.db.get(request.guestSessionId)) !== null) continue
    await ctx.db.patch(request._id, { guestSessionId: args.session._id })
  }
}

/**
 * A seat is leaving the bill: cancel the unsent requests that pay for or cover
 * it. A Sent transfer is real money — the Host confirms or rejects it first,
 * or nobody could record it once the seat is gone.
 */
export async function onSeatRemoved(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  participantId: Id<'participants'>,
): Promise<void> {
  const involving = (await pendingForBill(ctx, billId)).filter((request) =>
    involvesSeat(request, participantId),
  )
  if (involving.some(isAwaitingHostConfirmation)) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.participantHasTransfer)
  }
  for (const request of involving) {
    await resolve(ctx, request, 'cancelled')
  }
}

function involvesSeat(request: PayRequest, participantId: Id<'participants'>) {
  return (
    request.payerParticipantId === participantId ||
    getCoveredParticipantIds(request).includes(participantId)
  )
}

/** Any pending request — a Reservation or Sent — pays for or covers the seat. */
export async function seatHasPendingPayRequest(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
  participantId: Id<'participants'>,
): Promise<boolean> {
  return (await pendingForBill(ctx, billId)).some((request) =>
    involvesSeat(request, participantId),
  )
}

/**
 * The Host merges seat `fromId` into `intoId`. A Sent transfer for either was
 * priced for the seats as they were: the Host confirms or rejects it first.
 * Unsent requests for `fromId` go, as when a seat is removed.
 */
export async function onSeatsMerging(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  fromId: Id<'participants'>,
  intoId: Id<'participants'>,
): Promise<void> {
  const sent = (await pendingForBill(ctx, billId)).filter(
    isAwaitingHostConfirmation,
  )
  if (
    sent.some(
      (request) =>
        involvesSeat(request, fromId) || involvesSeat(request, intoId),
    )
  ) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.participantHasTransfer)
  }
  await onSeatRemoved(ctx, billId, fromId)
  await moveRejectionsToSeat(ctx, billId, fromId, intoId)
}

/**
 * „<Host> не вижда превода ти“ is about money, so it follows the money: a
 * rejected request the phone has not dealt with yet names the kept seat.
 * Left on a seat that is gone, it would count as settled.
 */
export async function moveRejectionsToSeat(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  fromId: Id<'participants'>,
  intoId: Id<'participants'>,
): Promise<void> {
  for (const request of await openRejections(ctx, billId)) {
    if (!involvesSeat(request, fromId)) continue
    const payerId =
      request.payerParticipantId === fromId
        ? intoId
        : request.payerParticipantId
    let payerCents = request.payerAmountCents
    const covered: Record<Id<'participants'>, number> = {}
    for (const [id, cents] of Object.entries(
      getCoveredAmountsFromRequest(request),
    )) {
      const seatId = id === fromId ? intoId : (id as Id<'participants'>)
      if (seatId === payerId) payerCents += cents
      else covered[seatId] = (covered[seatId] ?? 0) + cents
    }
    const coveredIds = Object.keys(covered) as Id<'participants'>[]
    await ctx.db.patch(request._id, {
      payerParticipantId: payerId,
      payerAmountCents: payerCents,
      coveredParticipantId: undefined,
      coveredParticipantIds: coveredIds.length > 0 ? coveredIds : undefined,
      coveredAmountsByParticipant: coveredIds.length > 0 ? covered : undefined,
      coveredAmountCents: request.totalCents - payerCents,
    })
  }
}

/**
 * The bill is about to lock. A Sent transfer must be confirmed or rejected by
 * the Host first — after finalize nobody could; Reservations are dropped.
 */
export async function onBillFinalizing(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<void> {
  const pending = await pendingForBill(ctx, billId)
  if (pending.some(isAwaitingHostConfirmation)) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.transfersAwaitingHost)
  }
  for (const request of pending) {
    await resolve(ctx, request, 'cancelled')
  }
  // Nothing is taken on a closed bill, so a repeat needs no remembering.
  await forgetPayIntents(ctx, billId)
}

async function forgetPayIntents(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<void> {
  const intents = await ctx.db
    .query('payIntents')
    .withIndex('by_billId_intentId', (q) => q.eq('billId', billId))
    .collect()
  for (const intent of intents) await ctx.db.delete(intent._id)
}

/** The bill is being deleted: its requests go with it. */
export async function onBillDeleted(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<void> {
  const requests = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_status', (q) => q.eq('billId', billId))
    .collect()
  for (const request of requests) {
    await ctx.db.delete(request._id)
  }
  await forgetPayIntents(ctx, billId)
}
