import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query } from './_generated/server'
import { requireBillOwner } from './lib/auth'
import { findGuest, requireGuest } from './lib/guestSession'
import {
  cancelPayRequest,
  confirmPayRequest,
  deliverPayIntent,
  dismissPayRequestRejection,
  findPayIntent,
  payRequestCovering,
  pendingPayRequestOf,
  rejectPayRequest,
  reservePayRequest,
  sendPayRequest,
  sentPayRequestsForBill,
  rejectionForPhone,
  withdrawPayIntent,
} from './lib/payRequest'
import {
  getCoveredAmountsFromRequest,
  isAwaitingHostConfirmation,
  getCoveredParticipantIds,
} from '../shared/combined-payment'
import { seatAmountsOf } from './lib/waitingSeats'

const priced = v.object({
  requestId: v.id('combinedPaymentRequests'),
  totalCents: v.number(),
})

/** What a screen shows of a pending request. */
const shownRequest = v.object({
  _id: v.id('combinedPaymentRequests'),
  coveredParticipantIds: v.array(v.id('participants')),
  totalCents: v.number(),
  method: v.optional(v.literal('cash')),
  transferInitiatedAt: v.optional(v.number()),
})

function toShownRequest(
  request: Doc<'combinedPaymentRequests'>,
): Infer<typeof shownRequest> {
  return {
    _id: request._id,
    coveredParticipantIds: getCoveredParticipantIds(
      request,
    ) as Id<'participants'>[],
    totalCents: request.totalCents,
    method: request.method,
    transferInitiatedAt: request.transferInitiatedAt,
  }
}

export const getPendingForGuest = query({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
  },
  returns: v.union(
    shownRequest.extend({
      /** What it pays for each of its seats, the sender's own included. */
      amountBySeat: v.record(v.string(), v.number()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const guest = await findGuest(ctx, args)
    if (!guest) return null
    const pending = await pendingPayRequestOf(ctx, guest.session)
    return (
      pending && {
        ...toShownRequest(pending),
        amountBySeat: {
          ...getCoveredAmountsFromRequest(pending),
          [pending.payerParticipantId]: pending.payerAmountCents,
        },
      }
    )
  },
})

/** The Host rejected this phone's last transfer and the phone was not told yet. */
export const getRejectedForGuest = query({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
  },
  returns: v.union(
    v.object({
      requestId: v.id('combinedPaymentRequests'),
      totalCents: v.number(),
      method: v.optional(v.literal('cash')),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const guest = await findGuest(ctx, args)
    if (!guest) return null
    const rejected = await rejectionForPhone(ctx, guest)
    return rejected
      ? {
          requestId: rejected._id,
          totalCents: rejected.totalCents,
          ...(rejected.method ? { method: rejected.method } : {}),
        }
      : null
  },
})

export const dismissRejection = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    requestId: v.id('combinedPaymentRequests'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const guest = await requireGuest(ctx, args)
    await dismissPayRequestRejection(ctx, guest, args.requestId)
    return null
  },
})

export const listPendingForBill = query({
  args: { billId: v.id('bills') },
  returns: v.array(
    shownRequest.extend({
      payerParticipantId: v.id('participants'),
      /** What each seat gets once the Host confirms it. */
      seats: v.array(
        v.object({ participantId: v.id('participants'), cents: v.number() }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    await requireBillOwner(ctx, args.billId)
    const sent = await sentPayRequestsForBill(ctx, args.billId)
    return sent.map((request) => ({
      ...toShownRequest(request),
      payerParticipantId: request.payerParticipantId,
      seats: seatAmountsOf(request),
    }))
  },
})

export const getPendingCoverForGuest = query({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
  },
  returns: v.union(
    v.object({
      payerName: v.string(),
      coveredAmountCents: v.number(),
      /** Sent: what this Guest takes from now on is not in it. */
      sent: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const guest = await findGuest(ctx, args)
    if (!guest) return null
    const { participantId } = guest.session
    const cover = await payRequestCovering(ctx, args.billId, participantId)
    if (!cover) return null

    const payer = await ctx.db.get(cover.payerParticipantId)
    const coveredAmounts = getCoveredAmountsFromRequest(cover)
    return {
      payerName: payer?.name ?? 'Участник',
      coveredAmountCents:
        coveredAmounts[participantId] ?? cover.coveredAmountCents,
      sent: isAwaitingHostConfirmation(cover),
    }
  },
})

/** Pick the other Guests this phone pays for; nobody drops the Reservation. */
export const reserve = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    otherParticipantIds: v.array(v.id('participants')),
  },
  returns: v.union(priced, v.null()),
  handler: async (ctx, args) => {
    const guest = await requireGuest(ctx, args)
    const request = await reservePayRequest(
      ctx,
      guest,
      args.otherParticipantIds,
    )
    return request
      ? { requestId: request._id, totalCents: request.totalCents }
      : null
  },
})

/**
 * Revolut opened, the IBAN was copied, or the Guest will hand over cash
 * (`method`): price the request and mark it Sent. The phone repeats this with
 * the same `intentId` until it hears an answer; one tap sends at most once.
 */
export const deliverTransfer = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    intentId: v.string(),
    otherParticipantIds: v.array(v.id('participants')),
    method: v.optional(v.literal('cash')),
    /** Earlier taps the Guest took back, not known to have been heard. */
    withdrawnIntentIds: v.optional(v.array(v.string())),
    /** What the slip read at the tap, per seat; a page of before has a total. */
    markedCents: v.optional(
      v.union(v.number(), v.record(v.id('participants'), v.number())),
    ),
    /** How long ago that was, by the phone's own clock. */
    markedMsAgo: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const guest = await requireGuest(ctx, args)
    await deliverPayIntent(ctx, guest, {
      intentId: args.intentId,
      otherSeatIds: args.otherParticipantIds,
      method: args.method,
      withdrawnIds: args.withdrawnIntentIds,
      markedCents: args.markedCents,
      markedMsAgo: args.markedMsAgo,
    })
    return null
  },
})

/** „Отмени“ on a tap whose answer never came back; see `deliverTransfer`. */
export const withdrawTransfer = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    intentId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const guest = await requireGuest(ctx, args)
    await withdrawPayIntent(ctx, guest, args.intentId)
    return null
  },
})

/**
 * Whether a tap arrived, for a phone still waiting to hear; null when not.
 * `coveredByName` when it made no request because that Guest had already paid
 * for the seat; `sentCents` is what the Host knows of, less than the phone
 * marked when the bill changed meanwhile, 0 when they know of nothing. The id is a random UUID
 * only that phone has.
 */
export const getTransferArrival = query({
  args: { billId: v.id('bills'), intentId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      coveredByName: v.optional(v.string()),
      sentCents: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const intent = await findPayIntent(ctx, args.billId, args.intentId)
    if (!intent) return null
    if (!intent.coveredById) {
      return intent.sentCents === undefined
        ? {}
        : { sentCents: intent.sentCents }
    }
    const payer = await ctx.db.get(intent.coveredById)
    return { coveredByName: payer?.name ?? 'Друг гост' }
  },
})

/**
 * `deliverTransfer` without a tap id, as pages opened before it still call it.
 */
export const recordTransfer = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    otherParticipantIds: v.array(v.id('participants')),
    method: v.optional(v.literal('cash')),
  },
  returns: priced,
  handler: async (ctx, args) => {
    const guest = await requireGuest(ctx, args)
    const request = await sendPayRequest(
      ctx,
      guest,
      args.otherParticipantIds,
      args.method,
    )
    return { requestId: request._id, totalCents: request.totalCents }
  },
})

export const cancel = mutation({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
    requestId: v.id('combinedPaymentRequests'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const guest = await requireGuest(ctx, args)
    await cancelPayRequest(ctx, guest, args.requestId)
  },
})

export const reject = mutation({
  args: {
    billId: v.id('bills'),
    requestId: v.id('combinedPaymentRequests'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    await rejectPayRequest(ctx, bill, args.requestId)
  },
})

export const confirm = mutation({
  args: {
    billId: v.id('bills'),
    requestId: v.id('combinedPaymentRequests'),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    await confirmPayRequest(ctx, bill, args.requestId)
  },
})
