import type { OptimisticLocalStore } from 'convex/browser'
import type { FunctionReturnType } from 'convex/server'
import { calculateBillTotals } from '../../shared/bill-calculations.ts'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot.ts'
import { groupClaimItems, unitKey } from '../../shared/claim-groups.ts'
import type { UnitRef } from '../../shared/claim-groups.ts'
import {
  planReleaseUnit,
  planShareUnit,
  planTakeUnit,
} from '../../shared/unit-claim-plan.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

export type GuestBillData = FunctionReturnType<typeof api.bills.getForGuest>

/** One tap on the claim page, as its mutation gets it. */
export type ClaimChange =
  | { kind: 'take'; itemIds: string[]; participantId: string }
  | { kind: 'release'; itemIds: string[]; participantId: string }
  | {
      kind: 'share'
      itemIds: string[]
      participantId: string
      withParticipantIds: string[]
      unit?: UnitRef
    }
  | { kind: 'join'; unit: UnitRef; participantId: string }
  | { kind: 'leave'; unit: UnitRef; participantId: string }

interface Edit {
  unit: UnitRef
  add: string[]
  remove: string[]
}

/** What the server will do with the change; null when it would refuse it. */
function planEdit(data: GuestBillData, change: ClaimChange): Edit | null {
  const { participantId } = change
  if (change.kind === 'join') {
    return { unit: change.unit, add: [participantId], remove: [] }
  }
  if (change.kind === 'leave') {
    return { unit: change.unit, add: [], remove: [participantId] }
  }
  const units = groupClaimItems(
    data.items.map((item) => ({ ...item, id: item._id })),
  )
    .flatMap((group) => group.units)
    .filter((unit) => change.itemIds.includes(unit.itemId))
  const { assignments } = data
  if (change.kind === 'take') {
    const plan = planTakeUnit({ units, assignments })
    return plan.ok
      ? { unit: plan.unit, add: [participantId], remove: [] }
      : null
  }
  if (change.kind === 'release') {
    const plan = planReleaseUnit({ units, assignments, participantId })
    return plan.ok
      ? { unit: plan.unit, add: [], remove: [participantId] }
      : null
  }
  const plan = planShareUnit({
    units,
    assignments,
    actorId: participantId,
    withParticipantIds: change.withParticipantIds,
    unit: change.unit,
  })
  return plan.ok ? plan : null
}

/** Each seat's Share; payments never change it. */
function sharesOf(data: GuestBillData): Record<string, number> {
  const { byParticipant } = calculateBillTotals(
    toBillCalculationSnapshot(
      { ...data, payments: [] },
      billContextOf({
        ...data.bill,
        hostParticipantId: data.hostParticipantId,
      }),
    ).calculationInput,
  )
  return Object.fromEntries(
    Object.entries(byParticipant).map(([id, totals]) => [id, totals.owedCents]),
  )
}

/**
 * The bill as it will read once the server has the tap: the same plans pick
 * the Unit, and every seat's Share moves with it. The server's answer
 * replaces it, so it only has to be right while the tap is on its way.
 */
export function applyClaim(
  data: GuestBillData,
  change: ClaimChange,
): GuestBillData {
  const edit = planEdit(data, change)
  if (!edit) return data
  const key = unitKey(edit.unit)
  const itemId = edit.unit.itemId as Id<'items'>
  const kept = data.assignments.filter(
    (row) => unitKey(row) !== key || !edit.remove.includes(row.participantId),
  )
  const present = new Set(
    kept.filter((row) => unitKey(row) === key).map((row) => row.participantId),
  )
  const added = (edit.add as Id<'participants'>[])
    .filter((id) => !present.has(id))
    .map((participantId) => ({
      _id: `optimistic:${key}:${participantId}` as Id<'itemAssignments'>,
      _creationTime: 0,
      billId: data.bill._id,
      itemId,
      participantId,
      unitIndex: edit.unit.unitIndex,
    }))
  const next = { ...data, assignments: [...kept, ...added] }
  const before = sharesOf(data)
  const after = sharesOf(next)
  return {
    ...next,
    participantBalances: data.participantBalances.map((row) => {
      const moved = after[row.participantId] - before[row.participantId]
      return {
        ...row,
        owedCents: row.owedCents + moved,
        remainingCents: Math.max(0, row.remainingCents + moved),
      }
    }),
  }
}

/** Shows a tap at once; Convex takes it back by itself if the server refuses. */
export function claimOptimistically(
  store: OptimisticLocalStore,
  change: ClaimChange,
): void {
  for (const { args, value } of store.getAllQueries(api.bills.getForGuest)) {
    if (value) {
      store.setQuery(api.bills.getForGuest, args, applyClaim(value, change))
    }
  }
}
