/**
 * The Pay request lifecycle. A Guest phone asks to pay its own Share — plus
 * its Covered seats and any other Guests it picks — and the Host settles it:
 *
 *   Reservation  pending, nothing sent yet; holds the other seats while the
 *                phone stays on the bill
 *   Sent         pending with a transfer recorded („Чака“) until the Host
 *                confirms (payments recorded) or rejects it
 *
 * Any pending request may also be cancelled. A phone has at most one pending
 * request. Other modules report what happens to sessions, seats and bills
 * through the `on…` events instead of editing requests themselves.
 */
import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { calculateBillTotals } from '../../shared/bill-calculations'
import type { BillTotals } from '../../shared/bill-calculations'
import { toBillCalculationSnapshot } from '../../shared/bill-calculation-snapshot'
import {
  getCoveredAmountsFromRequest,
  getCoveredParticipantIds,
  holdsCoveredSeats,
  isAwaitingHostConfirmation,
  isSoloPaymentRequest,
  participantRemainingCents,
  pricePayRequest,
} from '../../shared/combined-payment'
import { COMBINED_PAYMENT_MESSAGES } from '../../shared/combined-payment-messages'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages'
import { validateReceivedTransfer } from '../../shared/payment-amount-schema'
import { assertBillDraft } from './assertBillDraft'
import { loadBillRelations } from './billListSummary'
import { isGuestSessionLive } from './guestSession'
import type { GuestActor } from './guestSession'
import { assertRateLimit } from './rateLimit'
import { touchBill } from './touchBill'

type PayRequest = Doc<'combinedPaymentRequests'>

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
  const { calculationInput } = toBillCalculationSnapshot(relations, {
    tipCents: bill.tipCents ?? 0,
    hostParticipantId: bill.hostParticipantId,
  })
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

/** This phone's pending request — a Reservation or Sent — if it has one. */
export async function pendingPayRequestOf(
  ctx: QueryCtx | MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<PayRequest | null> {
  const requests = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_guestSessionId', (q) => q.eq('guestSessionId', session._id))
    .collect()
  return (
    requests.find(
      (request) =>
        request.billId === session.billId && request.status === 'pending',
    ) ?? null
  )
}

/** Sent requests the Host still has to confirm or reject. */
export async function sentPayRequestsForBill(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
): Promise<PayRequest[]> {
  return (await pendingForBill(ctx, billId)).filter(isAwaitingHostConfirmation)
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
 * The Host rejected this phone's latest Sent transfer („Не виждам превода“)
 * and the phone has not dismissed the notice yet. Only this phone sees it. A
 * Reservation the phone dropped since (never sent) does not hide it.
 */
export async function unseenRejectionOf(
  ctx: QueryCtx | MutationCtx,
  session: Doc<'guestSessions'>,
): Promise<PayRequest | null> {
  const requests = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_guestSessionId', (q) => q.eq('guestSessionId', session._id))
    .collect()
  const latestSent = requests
    .filter(
      (request) =>
        request.billId === session.billId &&
        request.transferInitiatedAt != null,
    )
    .reduce<PayRequest | null>(
      (newest, request) =>
        !newest || request.createdAt >= newest.createdAt ? request : newest,
      null,
    )
  if (
    !latestSent ||
    latestSent.status !== 'rejected' ||
    latestSent.rejectionSeenAt != null
  ) {
    return null
  }
  // „…плати пак“ is wrong once the seat paid another way: nothing left to
  // pay, or a payment landed on it after the rejection (cash, a cover).
  const payer = latestSent.payerParticipantId
  const paidSince = await ctx.db
    .query('payments')
    .withIndex('by_participantId', (q) => q.eq('participantId', payer))
    .collect()
  const rejectedAt = latestSent.resolvedAt ?? latestSent.createdAt
  if (
    paidSince.some(
      (payment) => payment.amountCents > 0 && payment.paidAt > rejectedAt,
    )
  ) {
    return null
  }
  const bill = await ctx.db.get(latestSent.billId)
  if (!bill) return null
  const totals = await loadBillTotals(ctx, bill)
  if (participantRemainingCents(totals, payer) <= 0) return null
  return latestSent
}

/** The seat sent a new transfer: its earlier rejections are old news. */
async function markRejectionsSeen(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  payerParticipantId: Id<'participants'>,
): Promise<void> {
  const rejected = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_status', (q) =>
      q.eq('billId', billId).eq('status', 'rejected'),
    )
    .collect()
  const now = Date.now()
  for (const request of rejected) {
    if (
      request.payerParticipantId === payerParticipantId &&
      request.rejectionSeenAt == null
    ) {
      await ctx.db.patch(request._id, { rejectionSeenAt: now })
    }
  }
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
    request.guestSessionId !== guest.session._id ||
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
async function startGuestIntent(ctx: MutationCtx, guest: GuestActor) {
  await assertRateLimit(
    ctx,
    `payRequest:${guest.session.sessionToken}`,
    30,
    60_000,
  )
  assertBillDraft(guest.bill)
  return await pendingPayRequestOf(ctx, guest.session)
}

/**
 * Who this phone pays for, priced now: its own seat, its Covered seats that
 * still owe something, and the other Guests it picked. `paidOthers` decides
 * whether a picked Guest with nothing left is refused or quietly left out.
 */
async function priceForPhone(
  ctx: MutationCtx,
  guest: GuestActor,
  existing: PayRequest | null,
  otherSeatIds: Id<'participants'>[],
  paidOthers: 'refuse' | 'skip',
) {
  const { bill, session } = guest
  for (const seatId of otherSeatIds) {
    const seat = await ctx.db.get(seatId)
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
  const coveredSeats = guest.seatIds.filter(
    (id) => id !== session.participantId && owes(id),
  )
  const others =
    paidOthers === 'skip' ? otherSeatIds.filter(owes) : otherSeatIds
  const coveredParticipantIds = [...new Set([...coveredSeats, ...others])]

  const paidElsewhere = new Set<string>()
  for (const request of holding) {
    if (request._id === existing?._id) continue
    paidElsewhere.add(request.payerParticipantId)
    for (const id of getCoveredParticipantIds(request)) paidElsewhere.add(id)
  }
  const priced = pricePayRequest({
    payerParticipantId: session.participantId,
    coveredParticipantIds,
    coveredPendingIds: paidElsewhere,
    totals,
  })
  if (!priced.ok) throw new ConvexError(priced.message)
  return { ...priced, coveredParticipantIds }
}

async function writePending(
  ctx: MutationCtx,
  guest: GuestActor,
  existing: PayRequest | null,
  priced: Awaited<ReturnType<typeof priceForPhone>>,
  sent: boolean,
): Promise<PayRequest> {
  const solo = priced.coveredParticipantIds.length === 0
  const fields = {
    coveredParticipantIds: solo ? undefined : priced.coveredParticipantIds,
    coveredAmountsByParticipant: solo
      ? undefined
      : priced.coveredAmountsByParticipant,
    coveredAmountCents: priced.coveredAmountCents,
    payerAmountCents: priced.payerAmountCents,
    totalCents: priced.totalCents,
    ...(sent ? { transferInitiatedAt: Date.now() } : {}),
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
  if (sent) {
    await markRejectionsSeen(ctx, guest.bill._id, guest.session.participantId)
  }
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
  const existing = await startGuestIntent(ctx, guest)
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
  return await writePending(ctx, guest, existing, priced, false)
}

/**
 * The phone opened Revolut or copied the IBAN: price the request afresh and
 * mark it Sent, in one step. Guests who paid in the meantime drop out; a
 * request that is already Sent stays as it is.
 */
export async function sendPayRequest(
  ctx: MutationCtx,
  guest: GuestActor,
  otherSeatIds: Id<'participants'>[],
): Promise<PayRequest> {
  const existing = await startGuestIntent(ctx, guest)
  if (existing && isAwaitingHostConfirmation(existing)) return existing
  const priced = await priceForPhone(ctx, guest, existing, otherSeatIds, 'skip')
  return await writePending(ctx, guest, existing, priced, true)
}

/** The phone withdraws its pending request, Sent or not („Отмени“). */
export async function cancelPayRequest(
  ctx: MutationCtx,
  guest: GuestActor,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<void> {
  await startGuestIntent(ctx, guest)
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
  await resolve(ctx, request, 'cancelled')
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

/** „Не виждам превода“: the Host did not receive it; nothing is recorded. */
export async function rejectPayRequest(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  requestId: Id<'combinedPaymentRequests'>,
): Promise<void> {
  const request = await requirePendingOnBill(ctx, bill, requestId)
  await resolve(ctx, request, 'rejected')
}

/**
 * The Host received the transfer: record what the Guest sent — a payment for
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

  const note = COMBINED_PAYMENT_MESSAGES.combinedPaymentNote
  const now = Date.now()
  const entries = [
    {
      participantId: request.payerParticipantId,
      amountCents: request.payerAmountCents,
    },
    ...(isSoloPaymentRequest(request)
      ? []
      : Object.entries(getCoveredAmountsFromRequest(request)).map(
          ([participantId, amountCents]) => ({
            participantId: participantId as Id<'participants'>,
            amountCents,
          }),
        )),
  ]
  for (const entry of entries) {
    // A payer who already paid their own Share may still cover others.
    if (entry.amountCents <= 0) continue
    const seat = await ctx.db.get(entry.participantId)
    if (!seat || seat.billId !== bill._id) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
    }
    const validated = validateReceivedTransfer({
      amountCents: entry.amountCents,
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
  const requests = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_guestSessionId', (q) => q.eq('guestSessionId', sessionId))
    .collect()
  for (const request of requests) {
    if (request.status === 'pending' && !isAwaitingHostConfirmation(request)) {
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
 * A phone took a seat: it inherits the seat's pending requests whose phone is
 * gone. A phone that sat in the Revolut app past the session TTL comes back
 * with a new session, and its Sent transfer must still read „Чака“ there
 * instead of inviting a second payment — or, if the Host rejected it in the
 * meantime, the phone must still be told.
 */
export async function onSeatClaimed(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    participantId: Id<'participants'>
    sessionId: Id<'guestSessions'>
  },
): Promise<void> {
  const onBill = await ctx.db
    .query('combinedPaymentRequests')
    .withIndex('by_billId_status', (q) => q.eq('billId', args.billId))
    .collect()
  for (const request of onBill) {
    if (request.payerParticipantId !== args.participantId) continue
    // Sending again marks older rejections seen, so an unseen one is the
    // seat's latest transfer.
    const carries =
      request.status === 'pending' ||
      (request.status === 'rejected' && request.rejectionSeenAt == null)
    if (!carries) continue
    if (request.guestSessionId === args.sessionId) continue
    if ((await ctx.db.get(request.guestSessionId)) !== null) continue
    await ctx.db.patch(request._id, { guestSessionId: args.sessionId })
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
  const involving = (await pendingForBill(ctx, billId)).filter(
    (request) =>
      request.payerParticipantId === participantId ||
      getCoveredParticipantIds(request).includes(participantId),
  )
  if (involving.some(isAwaitingHostConfirmation)) {
    throw new ConvexError(COMBINED_PAYMENT_MESSAGES.participantHasTransfer)
  }
  for (const request of involving) {
    await resolve(ctx, request, 'cancelled')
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
}
