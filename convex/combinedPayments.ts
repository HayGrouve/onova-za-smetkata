import { v } from 'convex/values'
import { mutation, query } from './_generated/server'
import { requireBillOwner } from './lib/auth'
import { findGuest, requireGuest } from './lib/guestSession'
import {
  cancelPayRequest,
  confirmPayRequest,
  dismissPayRequestRejection,
  payRequestCovering,
  pendingPayRequestOf,
  rejectPayRequest,
  reservePayRequest,
  sendPayRequest,
  sentPayRequestsForBill,
  rejectionForPhone,
} from './lib/payRequest'
import { getCoveredAmountsFromRequest } from '../shared/combined-payment'

const priced = v.object({
  requestId: v.id('combinedPaymentRequests'),
  totalCents: v.number(),
})

export const getPendingForGuest = query({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
  },
  handler: async (ctx, args) => {
    const guest = await findGuest(ctx, args)
    if (!guest) return null
    return await pendingPayRequestOf(ctx, guest.session)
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
  handler: async (ctx, args) => {
    await requireBillOwner(ctx, args.billId)
    return await sentPayRequestsForBill(ctx, args.billId)
  },
})

export const getPendingCoverForGuest = query({
  args: {
    billId: v.id('bills'),
    sessionToken: v.string(),
  },
  handler: async (ctx, args) => {
    const guest = await findGuest(ctx, args)
    if (!guest) return null
    const { participantId } = guest.session
    const cover = await payRequestCovering(ctx, args.billId, participantId)
    if (!cover) return null

    const payer = await ctx.db.get(cover.payerParticipantId)
    const coveredAmounts = getCoveredAmountsFromRequest(cover)
    return {
      requestId: cover._id,
      payerParticipantId: cover.payerParticipantId,
      payerName: payer?.name ?? 'Участник',
      coveredAmountCents:
        coveredAmounts[participantId] ?? cover.coveredAmountCents,
      totalCents: cover.totalCents,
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
 * (`method`): price the request and mark it Sent.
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
