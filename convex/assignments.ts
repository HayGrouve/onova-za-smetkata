import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { mutation } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { assertAssignmentEditable } from './lib/assertAssignmentEditable'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireSeatActor } from './lib/guestSession'
import { requireBillOwner } from './lib/auth'
import { touchBill } from './lib/touchBill'
import { assertRateLimit } from './lib/rateLimit'
import { CLAIM_MESSAGES } from '../shared/claim-messages'
import {
  planReleaseUnit,
  planShareUnit,
  planTakeUnit,
} from '../shared/unit-claim-plan'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import { evenSplitSeats, isSameSeatSet } from '../shared/even-split'
import { sentPayRequestsForBill } from './lib/payRequest'

/** Most identical lines a Claim group can span in one call. */
const CLAIM_GROUP_ITEMS_MAX = 50

const unitRefValidator = v.object({
  itemId: v.id('items'),
  unitIndex: v.number(),
})

async function getSortedParticipantIds(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  participantIds: Id<'participants'>[],
): Promise<Id<'participants'>[]> {
  const participants = await ctx.db
    .query('participants')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  const order = new Map(
    participants.map((participant) => [participant._id, participant.sortOrder]),
  )
  return [...participantIds].sort(
    (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
  )
}

/**
 * Who an even split goes to: seats that have not paid and have no Sent
 * transfer (`shared/even-split.ts`), in table order.
 */
async function evenSplitParticipantIds(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<Id<'participants'>[]> {
  const participants = await ctx.db
    .query('participants')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  const payments = await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  const { includedIds } = evenSplitSeats({
    participants: participants.map((p) => ({
      id: p._id,
      sortOrder: p.sortOrder,
    })),
    payments,
    sentRequests: await sentPayRequestsForBill(ctx, billId),
  })
  return includedIds as Id<'participants'>[]
}

async function deleteItemAssignments(ctx: MutationCtx, itemId: Id<'items'>) {
  const existing = await ctx.db
    .query('itemAssignments')
    .withIndex('by_itemId', (q) => q.eq('itemId', itemId))
    .collect()
  for (const assignment of existing) {
    await ctx.db.delete(assignment._id)
  }
}

async function insertUnitMembership(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    itemId: Id<'items'>
    participantId: Id<'participants'>
    unitIndex: number
  },
) {
  await ctx.db.insert('itemAssignments', {
    billId: args.billId,
    itemId: args.itemId,
    participantId: args.participantId,
    unitIndex: args.unitIndex,
  })
}

async function applyEvenSplitToItem(
  ctx: MutationCtx,
  item: { _id: Id<'items'>; billId: Id<'bills'>; quantity: number },
  participantIds: Id<'participants'>[],
) {
  await deleteItemAssignments(ctx, item._id)
  if (participantIds.length === 0) return

  const sortedIds = await getSortedParticipantIds(
    ctx,
    item.billId,
    participantIds,
  )

  for (let unitIndex = 0; unitIndex < item.quantity; unitIndex++) {
    for (const participantId of sortedIds) {
      await insertUnitMembership(ctx, {
        billId: item.billId,
        itemId: item._id,
        participantId,
        unitIndex,
      })
    }
  }
}

function assertUnitIndexInRange(item: { quantity: number }, unitIndex: number) {
  if (
    !Number.isInteger(unitIndex) ||
    unitIndex < 0 ||
    unitIndex >= item.quantity
  ) {
    throw new ConvexError('Невалиден номер на бройка.')
  }
}

async function findMembership(
  ctx: MutationCtx,
  itemId: Id<'items'>,
  participantId: Id<'participants'>,
  unitIndex: number,
) {
  return await ctx.db
    .query('itemAssignments')
    .withIndex('by_itemId_participantId_unitIndex', (q) =>
      q
        .eq('itemId', itemId)
        .eq('participantId', participantId)
        .eq('unitIndex', unitIndex),
    )
    .unique()
}

type ClaimAction =
  'joinUnit' | 'leaveUnit' | 'takeUnit' | 'releaseUnit' | 'shareUnit'

/** Caller may act for the seat; a Guest phone is rate-limited per action. */
async function requireClaimActor(
  ctx: MutationCtx,
  args: {
    billId: Id<'bills'>
    participantId: Id<'participants'>
    sessionToken?: string
    action: ClaimAction
  },
) {
  const actor = await requireSeatActor(ctx, {
    billId: args.billId,
    seatId: args.participantId,
    sessionToken: args.sessionToken,
  })
  if (actor.kind === 'guest') {
    await assertRateLimit(
      ctx,
      `assign:${args.action}:${actor.session.sessionToken}`,
      60,
      60_000,
    )
  }
}

async function mutateUnitMembership(
  ctx: MutationCtx,
  args: {
    itemId: Id<'items'>
    participantId: Id<'participants'>
    unitIndex: number
    sessionToken?: string
    join: boolean
    action: ClaimAction
  },
) {
  const item = await ctx.db.get(args.itemId)
  if (!item) {
    throw new ConvexError('Артикулът не е намерен.')
  }

  const bill = await ctx.db.get(item.billId)
  if (!bill) {
    throw new ConvexError('Сметката не е намерена.')
  }

  await assertUnitIndexInRange(item, args.unitIndex)

  await requireClaimActor(ctx, {
    billId: item.billId,
    participantId: args.participantId,
    sessionToken: args.sessionToken,
    action: args.action,
  })

  const participant = await ctx.db.get(args.participantId)
  assertAssignmentEditable({
    billStatus: bill.status,
    itemBillId: item.billId,
    participantBillId: participant?.billId,
  })

  const existing = await findMembership(
    ctx,
    args.itemId,
    args.participantId,
    args.unitIndex,
  )

  if (args.join) {
    if (!existing) {
      await insertUnitMembership(ctx, {
        billId: item.billId,
        itemId: args.itemId,
        participantId: args.participantId,
        unitIndex: args.unitIndex,
      })
    }
  } else if (existing) {
    await ctx.db.delete(existing._id)
  }

  await touchBill(ctx, item.billId)
}

export const joinUnit = mutation({
  args: {
    itemId: v.id('items'),
    participantId: v.id('participants'),
    unitIndex: v.number(),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await mutateUnitMembership(ctx, {
      ...args,
      join: true,
      action: 'joinUnit',
    })
  },
})

export const leaveUnit = mutation({
  args: {
    itemId: v.id('items'),
    participantId: v.id('participants'),
    unitIndex: v.number(),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await mutateUnitMembership(ctx, {
      ...args,
      join: false,
      action: 'leaveUnit',
    })
  },
})

/**
 * Shared prelude for Claim group mutations: every item on one bill, caller may
 * act for `participantId`, bill still draft. Returns Units in group order.
 */
async function loadClaimGroup(
  ctx: MutationCtx,
  args: {
    itemIds: Id<'items'>[]
    participantId: Id<'participants'>
    sessionToken?: string
    action: ClaimAction
  },
) {
  const itemIds = [...new Set(args.itemIds)]
  if (itemIds.length === 0 || itemIds.length > CLAIM_GROUP_ITEMS_MAX) {
    throw new ConvexError(CLAIM_MESSAGES.invalidItems)
  }

  const items: Doc<'items'>[] = []
  for (const itemId of itemIds) {
    const item = await ctx.db.get(itemId)
    if (!item) {
      throw new ConvexError('Артикулът не е намерен.')
    }
    items.push(item)
  }
  const billId = items[0].billId
  if (items.some((item) => item.billId !== billId)) {
    throw new ConvexError(CLAIM_MESSAGES.invalidItems)
  }

  const bill = await ctx.db.get(billId)
  if (!bill) {
    throw new ConvexError('Сметката не е намерена.')
  }

  await requireClaimActor(ctx, {
    billId,
    participantId: args.participantId,
    sessionToken: args.sessionToken,
    action: args.action,
  })

  const participant = await ctx.db.get(args.participantId)
  assertAssignmentEditable({
    billStatus: bill.status,
    itemBillId: billId,
    participantBillId: participant?.billId,
  })

  items.sort((a, b) => a.sortOrder - b.sortOrder)
  const units = items.flatMap((item) =>
    Array.from({ length: item.quantity }, (_, unitIndex) => ({
      itemId: item._id,
      unitIndex,
    })),
  )

  const assignments: Doc<'itemAssignments'>[] = []
  for (const item of items) {
    const rows = await ctx.db
      .query('itemAssignments')
      .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
      .collect()
    assignments.push(...rows)
  }

  return { billId, units, assignments }
}

async function assertParticipantsOnBill(
  ctx: MutationCtx,
  billId: Id<'bills'>,
  participantIds: Id<'participants'>[],
) {
  for (const participantId of participantIds) {
    const participant = await ctx.db.get(participantId)
    if (!participant || participant.billId !== billId) {
      throw new ConvexError(GUEST_FLOW_MESSAGES.participantNotOnBill)
    }
  }
}

/** Put `participantId` alone on the first free Unit of a Claim group. */
export const takeUnit = mutation({
  args: {
    itemIds: v.array(v.id('items')),
    participantId: v.id('participants'),
    sessionToken: v.optional(v.string()),
  },
  returns: unitRefValidator,
  handler: async (ctx, args) => {
    const { billId, units, assignments } = await loadClaimGroup(ctx, {
      ...args,
      action: 'takeUnit',
    })

    const plan = planTakeUnit({ units, assignments })
    if (!plan.ok) {
      throw new ConvexError(plan.message)
    }

    const itemId = plan.unit.itemId as Id<'items'>
    await insertUnitMembership(ctx, {
      billId,
      itemId,
      participantId: args.participantId,
      unitIndex: plan.unit.unitIndex,
    })
    await touchBill(ctx, billId)
    return { itemId, unitIndex: plan.unit.unitIndex }
  },
})

/** Remove `participantId` from the last Unit they hold alone in a Claim group. */
export const releaseUnit = mutation({
  args: {
    itemIds: v.array(v.id('items')),
    participantId: v.id('participants'),
    sessionToken: v.optional(v.string()),
  },
  returns: unitRefValidator,
  handler: async (ctx, args) => {
    const { billId, units, assignments } = await loadClaimGroup(ctx, {
      ...args,
      action: 'releaseUnit',
    })

    const plan = planReleaseUnit({
      units,
      assignments,
      participantId: args.participantId,
    })
    if (!plan.ok) {
      throw new ConvexError(plan.message)
    }

    const itemId = plan.unit.itemId as Id<'items'>
    const existing = await findMembership(
      ctx,
      itemId,
      args.participantId,
      plan.unit.unitIndex,
    )
    if (existing) {
      await ctx.db.delete(existing._id)
    }
    await touchBill(ctx, billId)
    return { itemId, unitIndex: plan.unit.unitIndex }
  },
})

/**
 * Explicit share: set who splits a Unit with `participantId`. Callers may add or
 * remove other Participants only on a Unit `participantId` is on (or takes here).
 */
export const shareUnit = mutation({
  args: {
    itemIds: v.array(v.id('items')),
    participantId: v.id('participants'),
    withParticipantIds: v.array(v.id('participants')),
    unit: v.optional(unitRefValidator),
    sessionToken: v.optional(v.string()),
  },
  returns: unitRefValidator,
  handler: async (ctx, args) => {
    const { billId, units, assignments } = await loadClaimGroup(ctx, {
      itemIds: args.itemIds,
      participantId: args.participantId,
      sessionToken: args.sessionToken,
      action: 'shareUnit',
    })

    await assertParticipantsOnBill(ctx, billId, args.withParticipantIds)

    const plan = planShareUnit({
      units,
      assignments,
      actorId: args.participantId,
      withParticipantIds: args.withParticipantIds,
      unit: args.unit,
    })
    if (!plan.ok) {
      throw new ConvexError(plan.message)
    }

    const itemId = plan.unit.itemId as Id<'items'>
    const unitIndex = plan.unit.unitIndex
    for (const participantId of plan.add) {
      await insertUnitMembership(ctx, {
        billId,
        itemId,
        participantId: participantId as Id<'participants'>,
        unitIndex,
      })
    }
    for (const participantId of plan.remove) {
      const existing = await findMembership(
        ctx,
        itemId,
        participantId as Id<'participants'>,
        unitIndex,
      )
      if (existing) {
        await ctx.db.delete(existing._id)
      }
    }
    await touchBill(ctx, billId)
    return { itemId, unitIndex }
  },
})

export const assignEven = mutation({
  args: { itemId: v.id('items') },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId)
    if (!item) {
      throw new ConvexError('Артикулът не е намерен.')
    }

    const bill = await requireBillOwner(ctx, item.billId)
    assertBillDraft(bill)

    const participantIds = await evenSplitParticipantIds(ctx, item.billId)
    await applyEvenSplitToItem(ctx, item, participantIds)
    await touchBill(ctx, item.billId)
  },
})

/**
 * „Раздели поравно“. `participantIds` is who the Host's dialog said would
 * share — it must match the server's set (seats that have not paid and have
 * no Sent transfer), so a payment landing meanwhile never adds debt unseen.
 */
export const assignAll = mutation({
  args: {
    billId: v.id('bills'),
    mode: v.union(v.literal('all_items'), v.literal('unassigned_only')),
    participantIds: v.optional(v.array(v.id('participants'))),
  },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    const participantIds = await evenSplitParticipantIds(ctx, args.billId)
    if (
      !args.participantIds ||
      !isSameSeatSet(args.participantIds, participantIds)
    ) {
      throw new ConvexError(CLAIM_MESSAGES.splitSeatsChanged)
    }
    const items = await ctx.db
      .query('items')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()

    for (const item of items) {
      if (args.mode === 'all_items') {
        await applyEvenSplitToItem(ctx, item, participantIds)
        continue
      }
      // „Раздели неразпределеното поравно“: only free Units get the split's
      // seats; Units someone already took stay exactly as they are.
      const existing = await ctx.db
        .query('itemAssignments')
        .withIndex('by_itemId', (q) => q.eq('itemId', item._id))
        .collect()
      const takenUnits = new Set(existing.map((row) => row.unitIndex))
      for (let unitIndex = 0; unitIndex < item.quantity; unitIndex++) {
        if (takenUnits.has(unitIndex)) continue
        for (const participantId of participantIds) {
          await insertUnitMembership(ctx, {
            billId: args.billId,
            itemId: item._id,
            participantId,
            unitIndex,
          })
        }
      }
    }
    await touchBill(ctx, args.billId)
  },
})
