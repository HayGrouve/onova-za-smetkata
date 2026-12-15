import { mutation } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { assertBillDraft } from './lib/assertBillDraft'
import { assertLinesFit } from './lib/billLines'
import { requireBillOwner } from './lib/auth'
import {
  validateItemAddArgs,
  validateItemUpdatePatch,
} from '../shared/item-schema'
import { touchBill } from './lib/touchBill'
import { nextSortOrder } from '../shared/sort-order'

export const add = mutation({
  args: {
    billId: v.id('bills'),
    name: v.string(),
    unitPriceCents: v.number(),
    quantity: v.optional(v.number()),
    note: v.optional(v.string()),
    /** The receipt this line belongs to (the line it was missing). */
    receiptId: v.optional(v.id('billReceipts')),
  },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    if (args.receiptId) {
      const receipt = await ctx.db.get(args.receiptId)
      if (!receipt || receipt.billId !== args.billId) {
        throw new ConvexError('Бележката не е в тази сметка.')
      }
      // Only a read receipt has a printed total for the line to make up.
      if (receipt.importedAt === undefined) {
        throw new ConvexError('Бележката още не е прочетена.')
      }
    }

    const validated = validateItemAddArgs({
      name: args.name,
      unitPriceCents: args.unitPriceCents,
      quantity: args.quantity,
      note: args.note,
    })
    if (!validated.ok) {
      throw new ConvexError(validated.message)
    }

    const existing = await ctx.db
      .query('items')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    assertLinesFit(existing.length, existing.length + 1)
    const id = await ctx.db.insert('items', {
      billId: args.billId,
      name: validated.data.name,
      unitPriceCents: validated.data.unitPriceCents,
      quantity: validated.data.quantity,
      note: validated.data.note,
      sortOrder: nextSortOrder(existing),
      ...(args.receiptId ? { receiptId: args.receiptId } : {}),
    })
    await touchBill(ctx, args.billId)
    return id
  },
})

export const update = mutation({
  args: {
    itemId: v.id('items'),
    name: v.optional(v.string()),
    unitPriceCents: v.optional(v.number()),
    quantity: v.optional(v.number()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId)
    if (!item) {
      throw new ConvexError('Артикулът не е намерен.')
    }

    const bill = await requireBillOwner(ctx, item.billId)
    assertBillDraft(bill)

    const validated = validateItemUpdatePatch({
      name: args.name,
      unitPriceCents: args.unitPriceCents,
      quantity: args.quantity,
      note: args.note,
    })
    if (!validated.ok) {
      throw new ConvexError(validated.message)
    }

    if (
      validated.data.quantity !== undefined &&
      validated.data.quantity < item.quantity
    ) {
      const assignments = await ctx.db
        .query('itemAssignments')
        .withIndex('by_itemId', (q) => q.eq('itemId', args.itemId))
        .collect()
      for (const assignment of assignments) {
        if (assignment.unitIndex >= validated.data.quantity) {
          await ctx.db.delete(assignment._id)
        }
      }
    }

    const patch = validated.data
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(args.itemId, patch)
    }
    await touchBill(ctx, item.billId)
  },
})

export const remove = mutation({
  args: { itemId: v.id('items') },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId)
    if (!item) {
      throw new ConvexError('Артикулът не е намерен.')
    }

    const bill = await requireBillOwner(ctx, item.billId)
    assertBillDraft(bill)

    const assignments = await ctx.db
      .query('itemAssignments')
      .withIndex('by_itemId', (q) => q.eq('itemId', args.itemId))
      .collect()
    for (const a of assignments) await ctx.db.delete(a._id)

    await ctx.db.delete(args.itemId)
    await touchBill(ctx, item.billId)
  },
})
