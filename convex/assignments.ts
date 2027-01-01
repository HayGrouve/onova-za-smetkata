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
  TAKE_ALL_UNITS_MAX,
  planReleaseUnit,
  planShareUnit,
  planTakeFreeUnits,
  planTakeUnit,
} from '../shared/unit-claim-plan'
import { GUEST_FLOW_MESSAGES } from '../shared/guest-flow-messages'
import { evenSplitSeats, isSameSeatSet } from '../shared/even-split'
import { unitKey } from '../shared/claim-groups'
import { freeUnits, isSameUnitSet } from '../shared/unit-coverage'
import { sentPayRequestsForBill } from './lib/payRequest'
import { loadBillRelations } from './lib/billListSummary'
import { calculateBillTotals } from '../shared/bill-calculations'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../shared/bill-calculation-snapshot'

/** Most identical lines a Claim group can span in one call. */
const CLAIM_GROUP_ITEMS_MAX = 50

const unitRefValidator = v.object({
  itemId: v.id('items'),
  unitIndex: v.number(),
})

/**
 * Who an even split goes to: seats that have paid nothing toward their Share
 * and have no Sent transfer (`shared/even-split.ts`), in table order.
 */
async function evenSplitParticipantIds(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
): Promise<Id<'participants'>[]> {
  const billId = bill._id
  const relations = await loadBillRelations(ctx, billId)
  const { participants, payments } = relations
  const { calculationInput } = toBillCalculationSnapshot(
    relations,
    billContextOf(bill),
  )
  const totals = calculateBillTotals(calculationInput)
  const { includedIds } = evenSplitSeats({
    participants: participants.map((p) => ({
      id: p._id,
      sortOrder: p.sortOrder,
    })),
    hostParticipantId: bill.hostParticipantId,
    payments,
    owedCents: Object.fromEntries(
      Object.entries(totals.byParticipant).map(([id, seat]) => [
        id,
        seat.owedCents,
      ]),
    ),
    sentRequests: await sentPayRequestsForBill(ctx, billId),
  })
  return includedIds as Id<'participants'>[]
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
  | 'joinUnit'
  | 'leaveUnit'
  | 'leaveUnits'
  | 'takeUnit'
  | 'takeFreeUnits'
  | 'releaseUnit'
  | 'shareUnit'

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
    throw new ConvexError('Редът не е намерен.')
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
      throw new ConvexError('Редът не е намерен.')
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

/** „Вземи всички“: `participantId` alone on every free Unit of a Claim group. */
export const takeFreeUnits = mutation({
  args: {
    itemIds: v.array(v.id('items')),
    participantId: v.id('participants'),
    sessionToken: v.optional(v.string()),
  },
  returns: v.array(unitRefValidator),
  handler: async (ctx, args) => {
    const { billId, units, assignments } = await loadClaimGroup(ctx, {
      ...args,
      action: 'takeFreeUnits',
    })

    const plan = planTakeFreeUnits({ units, assignments })
    if (!plan.ok) {
      throw new ConvexError(plan.message)
    }

    const taken = plan.units.map((unit) => ({
      itemId: unit.itemId as Id<'items'>,
      unitIndex: unit.unitIndex,
    }))
    for (const unit of taken) {
      await insertUnitMembership(ctx, {
        billId,
        ...unit,
        participantId: args.participantId,
      })
    }
    await touchBill(ctx, billId)
    return taken
  },
})

/**
 * Undo of a take: `participantId` leaves exactly the Units that take saved,
 * never one they had before it. A Unit they are no longer on is skipped.
 */
export const leaveUnits = mutation({
  args: {
    billId: v.id('bills'),
    units: v.array(unitRefValidator),
    participantId: v.id('participants'),
    sessionToken: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.units.length > TAKE_ALL_UNITS_MAX) {
      throw new ConvexError(CLAIM_MESSAGES.invalidItems)
    }
    const bill = await ctx.db.get(args.billId)
    if (!bill) {
      throw new ConvexError('Сметката не е намерена.')
    }
    await requireClaimActor(ctx, { ...args, action: 'leaveUnits' })
    const participant = await ctx.db.get(args.participantId)
    assertAssignmentEditable({
      billStatus: bill.status,
      itemBillId: args.billId,
      participantBillId: participant?.billId,
    })

    // Every row is the seat's own, so it is on this bill as the seat is.
    for (const unit of args.units) {
      const existing = await findMembership(
        ctx,
        unit.itemId,
        args.participantId,
        unit.unitIndex,
      )
      if (existing) await ctx.db.delete(existing._id)
    }
    await touchBill(ctx, args.billId)
    return null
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

/**
 * „Раздели поравно“. `participantIds` is who the Host's dialog said would
 * share — it must match the server's set (seats that have not paid and have
 * no Sent transfer), so a payment landing meanwhile never adds debt unseen.
 */
export const assignAll = mutation({
  args: {
    billId: v.id('bills'),
    /** Only free Units are split; kept so older clients still validate. */
    mode: v.optional(v.literal('unassigned_only')),
    participantIds: v.optional(v.array(v.id('participants'))),
  },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    // A client from before the split named its seats cannot show who shares.
    if (!args.participantIds) {
      throw new ConvexError(CLAIM_MESSAGES.splitNeedsReload)
    }
    const participantIds = await evenSplitParticipantIds(ctx, bill)
    if (!isSameSeatSet(args.participantIds, participantIds)) {
      throw new ConvexError(CLAIM_MESSAGES.splitSeatsChanged)
    }
    const items = await ctx.db
      .query('items')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()

    // Only free Units get the split's seats; Units someone already took stay
    // exactly as they are.
    for (const item of items) {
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

/** The owner's own seat on a draft: whose the leftovers become. */
async function requireHostSeatOnDraft(ctx: MutationCtx, billId: Id<'bills'>) {
  const bill = await requireBillOwner(ctx, billId)
  assertBillDraft(bill)
  if (!bill.hostParticipantId) {
    throw new ConvexError(CLAIM_MESSAGES.noHostSeat)
  }
  return bill.hostParticipantId
}

/**
 * „Те са мои“: the Host takes every free Unit of the bill. `units` is what the
 * Host saw as free; when it is not the same any more, nothing changes, so the
 * Host never pays for a Unit the button did not name. A Unit somebody has is
 * never touched.
 */
export const takeLeftovers = mutation({
  args: { billId: v.id('bills'), units: v.array(unitRefValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const hostSeatId = await requireHostSeatOnDraft(ctx, args.billId)
    const items = await ctx.db
      .query('items')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    const assignments = await ctx.db
      .query('itemAssignments')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    const free = freeUnits(
      items.map((item) => ({ id: item._id, quantity: item.quantity })),
      assignments,
    )
    if (free.length === 0 || !isSameUnitSet(free, args.units)) {
      throw new ConvexError(CLAIM_MESSAGES.leftoversChanged)
    }
    for (const unit of args.units) {
      await insertUnitMembership(ctx, {
        billId: args.billId,
        ...unit,
        participantId: hostSeatId,
      })
    }
    await touchBill(ctx, args.billId)
    return null
  },
})

/**
 * Undo of „Те са мои“: those Units are free again, except one that somebody
 * joined since; taking the Host off it would change what that person owes.
 * `kept` is how many stay with the Host for that reason.
 */
export const undoLeftovers = mutation({
  args: { billId: v.id('bills'), units: v.array(unitRefValidator) },
  returns: v.object({ kept: v.number() }),
  handler: async (ctx, args) => {
    const hostSeatId = await requireHostSeatOnDraft(ctx, args.billId)
    const assignments = await ctx.db
      .query('itemAssignments')
      .withIndex('by_billId', (q) => q.eq('billId', args.billId))
      .collect()
    const wanted = new Set(args.units.map(unitKey))
    const shared = new Set(
      assignments
        .filter((row) => row.participantId !== hostSeatId)
        .map(unitKey),
    )
    let kept = 0
    for (const row of assignments) {
      if (row.participantId !== hostSeatId || !wanted.has(unitKey(row))) {
        continue
      }
      if (shared.has(unitKey(row))) kept += 1
      else await ctx.db.delete(row._id)
    }
    await touchBill(ctx, args.billId)
    return { kept }
  },
})
