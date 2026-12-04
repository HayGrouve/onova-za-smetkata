import { mutation } from './_generated/server'
import type { MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { ConvexError, v } from 'convex/values'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireBillOwner } from './lib/auth'
import { calculateBillTotals } from '../shared/bill-calculations'
import { toBillCalculationSnapshot } from '../shared/bill-calculation-snapshot'
import { loadBillRelations } from './lib/billListSummary'
import { validatePaymentAdd } from '../shared/payment-amount-schema'
import { overpayBySeat } from '../shared/overpay'
import { PAYMENT_MESSAGES } from '../shared/payment-messages'
import { touchBill } from './lib/touchBill'

export const add = mutation({
  args: {
    billId: v.id('bills'),
    participantId: v.id('participants'),
    amountCents: v.number(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireBillOwner(ctx, args.billId)

    const participant = await ctx.db.get(args.participantId)
    if (!participant || participant.billId !== args.billId) {
      throw new ConvexError('Участникът не принадлежи на тази сметка.')
    }

    const relations = await loadBillRelations(ctx, args.billId)
    const { payments } = relations
    const bill = await ctx.db.get(args.billId)
    if (!bill) {
      throw new ConvexError('Сметката не е намерена.')
    }
    assertBillDraft(bill)

    if (
      bill.hostParticipantId &&
      args.participantId === bill.hostParticipantId
    ) {
      throw new ConvexError('Домакинът не се маркира като платил.')
    }

    const { calculationInput } = toBillCalculationSnapshot(relations, {
      tipCents: bill.tipCents ?? 0,
      hostParticipantId: bill.hostParticipantId,
    })
    const totals = calculateBillTotals(calculationInput)

    const owedCents = totals.byParticipant[args.participantId].owedCents
    const paidCents = payments
      .filter((payment) => payment.participantId === args.participantId)
      .reduce((sum, payment) => sum + payment.amountCents, 0)

    const validated = validatePaymentAdd(
      { amountCents: args.amountCents, note: args.note },
      { owedCents, paidCents },
    )
    if (!validated.ok) {
      throw new ConvexError(validated.message)
    }

    const id = await ctx.db.insert('payments', {
      billId: args.billId,
      participantId: args.participantId,
      amountCents: validated.data.amountCents,
      note: validated.data.note,
      paidAt: Date.now(),
    })
    await touchBill(ctx, args.billId)
    return id
  },
})

export const undoLast = mutation({
  args: {
    billId: v.id('bills'),
    participantId: v.id('participants'),
  },
  handler: async (ctx, args) => {
    await requireBillOwner(ctx, args.billId)

    const participant = await ctx.db.get(args.participantId)
    if (!participant || participant.billId !== args.billId) {
      throw new ConvexError('Участникът не принадлежи на тази сметка.')
    }

    const bill = await ctx.db.get(args.billId)
    if (!bill) {
      throw new ConvexError('Сметката не е намерена.')
    }
    assertBillDraft(bill)

    if (
      bill.hostParticipantId &&
      args.participantId === bill.hostParticipantId
    ) {
      throw new ConvexError('Домакинът не се маркира като платил.')
    }

    const payments = await ctx.db
      .query('payments')
      .withIndex('by_participantId', (q) =>
        q.eq('participantId', args.participantId),
      )
      .collect()

    if (payments.length === 0) {
      throw new ConvexError('Няма плащания за отмяна.')
    }

    // Same paidAt (one confirm records several rows at once): newest row wins.
    const lastPayment = payments.reduce((latest, payment) =>
      payment.paidAt > latest.paidAt ||
      (payment.paidAt === latest.paidAt &&
        payment._creationTime > latest._creationTime)
        ? payment
        : latest,
    )

    // A refund went out to several seats in one tap: take it all back.
    if (lastPayment.refundToParticipantId !== undefined) {
      await deleteRefundBatch(ctx, args.billId, {
        toId: lastPayment.refundToParticipantId,
        paidAt: lastPayment.paidAt,
      })
    } else {
      await ctx.db.delete(lastPayment._id)
    }
    await touchBill(ctx, args.billId)
    return lastPayment._id
  },
})

/** One „Върнах ги“: every refund row it wrote to that person, on any seat. */
async function deleteRefundBatch(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  batch: { toId: Id<'participants'>; paidAt: number },
) {
  const rows = await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  for (const row of rows) {
    if (
      row.refundToParticipantId === batch.toId &&
      row.paidAt === batch.paidAt
    ) {
      await ctx.db.delete(row._id)
    }
  }
}

/**
 * „Върнах ги“: the Host gave one person all their overpay back, across every
 * seat it sits on. Recorded as a negative payment on each of those seats
 * naming who got the money, all with one `paidAt`, so balances, finalize and
 * home summaries net it out and one undo takes it all back. The amount is
 * what the Host saw: refused if it moved since, or if it is only rounding.
 */
export const refund = mutation({
  args: {
    billId: v.id('bills'),
    toParticipantId: v.id('participants'),
    /** What the Host saw on the slip; refused if it changed since. */
    amountCents: v.number(),
  },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    const relations = await loadBillRelations(ctx, args.billId)
    const { calculationInput } = toBillCalculationSnapshot(relations, {
      tipCents: bill.tipCents ?? 0,
      hostParticipantId: bill.hostParticipantId,
    })
    const overpay = overpayBySeat({
      totals: calculateBillTotals(calculationInput),
      payments: relations.payments,
      hostParticipantId: bill.hostParticipantId,
    })
    const parts: Array<{ seatId: Id<'participants'>; cents: number }> = []
    for (const [seatId, seat] of overpay) {
      const back = seat.open.find((line) => line.toId === args.toParticipantId)
      if (back)
        parts.push({ seatId: seatId as Id<'participants'>, cents: back.cents })
    }
    const cents = parts.reduce((sum, part) => sum + part.cents, 0)
    if (cents === 0) {
      throw new ConvexError(PAYMENT_MESSAGES.nothingToReturn)
    }
    // The Host's tap carries the amount it showed; refuse if it moved since.
    if (cents !== args.amountCents) {
      throw new ConvexError(PAYMENT_MESSAGES.refundAmountChanged)
    }
    const paidAt = Date.now()
    for (const part of parts) {
      await ctx.db.insert('payments', {
        billId: args.billId,
        participantId: part.seatId,
        amountCents: -part.cents,
        note: PAYMENT_MESSAGES.refundNote,
        paidAt,
        refundToParticipantId: args.toParticipantId,
      })
    }
    await touchBill(ctx, args.billId)
    return { amountCents: cents }
  },
})

/** „Отмени връщането“: takes back the newest „Върнах ги“ to that person. */
export const undoRefund = mutation({
  args: {
    billId: v.id('bills'),
    toParticipantId: v.id('participants'),
  },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    const rows = await ctx.db
      .query('payments')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    const refunds = rows.filter(
      (row) => row.refundToParticipantId === args.toParticipantId,
    )
    if (refunds.length === 0) {
      throw new ConvexError('Няма връщане за отмяна.')
    }
    const paidAt = Math.max(...refunds.map((row) => row.paidAt))
    await deleteRefundBatch(ctx, args.billId, {
      toId: args.toParticipantId,
      paidAt,
    })
    await touchBill(ctx, args.billId)
  },
})
