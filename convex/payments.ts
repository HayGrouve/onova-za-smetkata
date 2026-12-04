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
import { seatOverpay } from '../shared/overpay'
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

    await ctx.db.delete(lastPayment._id)
    await touchBill(ctx, args.billId)
    return lastPayment._id
  },
})

/** The overpay on `participantId` still open for `toParticipantId`, as seen now. */
async function openOverpay(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    participantId: Id<'participants'>
    toParticipantId: Id<'participants'>
    amountCents: number
  },
): Promise<number> {
  const bill = await requireBillOwner(ctx, args.billId)
  assertBillDraft(bill)
  const participant = await ctx.db.get(args.participantId)
  if (!participant || participant.billId !== args.billId) {
    throw new ConvexError('Участникът не принадлежи на тази сметка.')
  }

  const relations = await loadBillRelations(ctx, args.billId)
  const { calculationInput } = toBillCalculationSnapshot(relations, {
    tipCents: bill.tipCents ?? 0,
    hostParticipantId: bill.hostParticipantId,
  })
  const totals = calculateBillTotals(calculationInput)
  const open = seatOverpay({
    seatId: args.participantId,
    owedCents: totals.byParticipant[args.participantId].owedCents,
    payments: relations.payments,
  }).open.find((back) => back.toId === args.toParticipantId)
  if (!open || args.participantId === bill.hostParticipantId) {
    throw new ConvexError(PAYMENT_MESSAGES.nothingToReturn)
  }
  // The Host's tap carries the amount it showed; refuse if it moved since.
  if (open.cents !== args.amountCents) {
    throw new ConvexError(PAYMENT_MESSAGES.refundAmountChanged)
  }
  return open.cents
}

const overpayArgs = {
  billId: v.id('bills'),
  participantId: v.id('participants'),
  toParticipantId: v.id('participants'),
  /** What the Host saw on the slip; refused if it changed since. */
  amountCents: v.number(),
}

/**
 * „Върнах ги“: the Host gave a seat's overpay back to one person. Recorded as
 * a negative payment on the seat naming who got the money, so balances,
 * finalize and home summaries net it out; it is never more than is still
 * open for that person.
 */
export const refund = mutation({
  args: overpayArgs,
  handler: async (ctx, args) => {
    const cents = await openOverpay(ctx, args)
    const id = await ctx.db.insert('payments', {
      billId: args.billId,
      participantId: args.participantId,
      amountCents: -cents,
      note: PAYMENT_MESSAGES.refundNote,
      paidAt: Date.now(),
      refundToParticipantId: args.toParticipantId,
    })
    await touchBill(ctx, args.billId)
    return { id, amountCents: cents }
  },
})

/**
 * „Задръж ги“: the person left the overpay with the Host (keep the change).
 * The money stays paid; a row of its own marks it kept, so it is no longer
 * money to give back and finalize does not wait for it. Undo („Отмени“)
 * removes that row like any newest row.
 */
export const keep = mutation({
  args: overpayArgs,
  handler: async (ctx, args) => {
    const cents = await openOverpay(ctx, args)
    const id = await ctx.db.insert('payments', {
      billId: args.billId,
      participantId: args.participantId,
      amountCents: 0,
      note: PAYMENT_MESSAGES.keptNote,
      paidAt: Date.now(),
      keptFromParticipantId: args.toParticipantId,
      keptCents: cents,
    })
    await touchBill(ctx, args.billId)
    return { id, amountCents: cents }
  },
})
