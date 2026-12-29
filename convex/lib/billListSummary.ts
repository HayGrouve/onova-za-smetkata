import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { calculateBillTotals } from '../../shared/bill-calculations'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot'
import type { BillCalculationContext } from '../../shared/bill-calculation-snapshot'
import { buildBillCollectionFields } from '../../shared/bill-collection'

/**
 * A seat as any browser may see it: which phone made a Self-added seat (a
 * hash of its session token) stays on the server.
 */
export function toPublicParticipant({
  creatorTokenHash: _creator,
  ...participant
}: Doc<'participants'>): Doc<'participants'> {
  return participant
}

/**
 * A bill as the Host’s browser sees it: freed sessions (hashes of Guest
 * session tokens) stay on the server.
 */
export function toHostBill({
  freedSessions: _freed,
  ...bill
}: Doc<'bills'>): Doc<'bills'> {
  return bill
}

/**
 * Everything on a bill, as the Host's and Guests' pages read it. Seats come
 * without `creatorTokenHash`; code checking who made a seat reads the seat
 * itself.
 */
export async function loadBillRelations(ctx: QueryCtx, billId: Id<'bills'>) {
  const participants = (
    await ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', billId))
      .collect()
  )
    // Not the order of the rows: a seat brought back („Отмени“) is a new one.
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(toPublicParticipant)

  const items = await ctx.db
    .query('items')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()

  const assignments = await ctx.db
    .query('itemAssignments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()

  const payments = await ctx.db
    .query('payments')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()

  return { participants, items, assignments, payments }
}

export type BillRelations = Awaited<ReturnType<typeof loadBillRelations>>

export interface StoredGuestBalance {
  participantId: Id<'participants'>
  name: string
  owedCents: number
  paidCents: number
  /** With settled shortfalls taken out; missing on older summaries. */
  balanceCents?: number
}

/** Denormalized list + collection fields written onto `bills` by `touchBill`. */
export interface BillListSummaryFields {
  listBillTotalCents: number
  listOutstandingCents: number
  listParticipantNames: string[]
  listCollectedCents: number
  listGuestBalances: StoredGuestBalance[]
  listPrepared: boolean
  listFirstIncompleteStep: number
  listFreeUnitCount: number
  /** Replaced by `listFreeUnitCount`; the patch removes the old count. */
  listUnassignedItemCount: undefined
  listHasPricedItems: boolean
  /** Unset (removed by the patch) when no Guest added a seat. */
  listGuestAddedNames: string[] | undefined
}

export function buildListSummaryFields(
  bill: BillCalculationContext & { restaurantName: string },
  relations: BillRelations,
): BillListSummaryFields {
  const { calculationInput } = toBillCalculationSnapshot(
    relations,
    billContextOf(bill),
  )
  const totals = calculateBillTotals(calculationInput)

  const collection = buildBillCollectionFields({
    ...calculationInput,
    restaurantName: bill.restaurantName,
    participants: relations.participants.map((participant) => ({
      id: participant._id,
      name: participant.name,
      sortOrder: participant.sortOrder,
    })),
  })

  const guestAddedNames = relations.participants
    .filter((participant) => participant.addedByGuest)
    .map((participant) => participant.name)

  return {
    listBillTotalCents: totals.billTotalCents,
    listOutstandingCents: collection.outstandingCents,
    listParticipantNames: relations.participants.map(
      (participant) => participant.name,
    ),
    listCollectedCents: collection.collectedCents,
    listGuestBalances: collection.guestBalances.map((balance) => ({
      // Balances are built from `relations.participants[]._id`.
      participantId: balance.participantId as Id<'participants'>,
      name: balance.name,
      owedCents: balance.owedCents,
      paidCents: balance.paidCents,
      balanceCents: totals.byParticipant[balance.participantId].balanceCents,
    })),
    listPrepared: collection.prepared,
    listFirstIncompleteStep: collection.firstIncompleteStep,
    listFreeUnitCount: collection.freeUnitCount,
    listUnassignedItemCount: undefined,
    listHasPricedItems: collection.hasPricedItems,
    listGuestAddedNames:
      guestAddedNames.length > 0 ? guestAddedNames : undefined,
  }
}

export async function computeBillListSummary(
  ctx: QueryCtx,
  billId: Id<'bills'>,
) {
  const bill = await ctx.db.get(billId)
  if (!bill) return null
  const relations = await loadBillRelations(ctx, billId)
  return buildListSummaryFields(bill, relations)
}
